"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const pdf = require("../site-fiscal/fiscal-nota-pdf-envio.js");

function envelope() {
  const p = {
    p_content: { header: { source: "pdf_import", source_import_id: "20000000-0000-4000-8000-000000000002" } },
    p_costs: [],
    p_irrf: [{
      import_row_id: "10000000-0000-4000-8000-000000000012",
      source_kind: "resumo", source_item_key: "pdf_clear:irrf_operacoes",
      withheld_value_cents: 0, tax_modality: "comum", net_treatment: "separado"
    }]
  };
  const keys = [
    "clearing:taxa_liquidacao","clearing:taxa_registro",
    "bolsa:taxa_termo_opcoes","bolsa:taxa_ana","bolsa:emolumentos",
    "bolsa:taxa_transferencia_ativos","custos_operacionais:taxa_operacional",
    "custos_operacionais:execucao","custos_operacionais:taxa_custodia",
    "custos_operacionais:impostos","custos_operacionais:outros"
  ];
  keys.forEach((key,i)=>p.p_costs.push({
    item_key:"pdf_clear:"+key, original_label:key, section:key.split(":")[0],
    amount_cents:i===0?90:0, direction:i===0?"D":null,
    import_row_id:"10000000-0000-4000-8000-"+String(i+1).padStart(12,"0")
  }));
  return p;
}

test("manifesto PDF cria 11 custos e IRRF separado com ids exatos do envelope",()=>{
  const p=envelope();
  const rows=pdf.montarLinhasImportacao(p);
  assert.equal(rows.length,12);
  assert.equal(rows.filter(r=>r.row_kind==="custo").length,11);
  assert.equal(rows.filter(r=>r.row_kind==="irrf").length,1);
  assert.equal(rows[0].normalized.component_key,"cost:clearing:taxa_liquidacao");
  assert.equal(rows[0].normalized.amount_cents,90);
  assert.equal(rows[11].normalized.component_key,"irrf:irrf_operacoes");
  assert.equal(rows[11].normalized.withheld_value_cents,0);
  assert.equal(rows[0].source_page,null);
});

test("envio PDF registra proveniencia antes da RPC V3 e nao repete chamadas",async()=>{
  const p=envelope();
  const rows=pdf.montarLinhasImportacao(p);
  const ordem=[];
  const resultado=await pdf.enviarNotaPdfClear({
    previewValido:true,ownerId:"30000000-0000-4000-8000-000000000001",
    envelope:p,
    registro:{
      file:{name:"nota.pdf",size:123},filename:"nota.pdf",
      documentId:"20000000-0000-4000-8000-000000000001",
      importId:"20000000-0000-4000-8000-000000000002",
      periodStart:"2026-12-08",periodEnd:"2026-12-08",
      report:{user_reviewed:true},rows:rows
    },
    bridge:{
      registrarPdfClear:async args=>{ordem.push("register");assert.equal(args.rows.length,12);return {data:{document_id:args.documentId,import_id:args.importId,storage_path:args.expectedUserId+"/"+args.documentId+"/nota.pdf",sha256:"a".repeat(64),byte_size:args.file.size},error:null};},
      createNoteV3:async()=>{throw new Error("nao deve ser chamado diretamente");}
    },
    rpc:{transmitirNotaFiscalV3:async()=>{ordem.push("note");return {status:"created",ok:true,id:"remote-note",client_id:"client"};}}
  });
  assert.deepEqual(ordem,["register","note"]);
  assert.equal(resultado.ok,true);
  assert.equal(resultado.document.document_id,"20000000-0000-4000-8000-000000000001");
});

test("envio PDF interrompe se proveniencia nao for registrada",async()=>{
  const p=envelope();
  const rows=pdf.montarLinhasImportacao(p);
  let rpcCalls=0;
  const resultado=await pdf.enviarNotaPdfClear({
    previewValido:true,ownerId:"30000000-0000-4000-8000-000000000001",
    envelope:p,
    registro:{file:{name:"nota.pdf",size:123},filename:"nota.pdf",documentId:"20000000-0000-4000-8000-000000000001",importId:"20000000-0000-4000-8000-000000000002",periodStart:"2026-12-08",periodEnd:"2026-12-08",report:{},rows},
    bridge:{registrarPdfClear:async()=>({data:null,error:{code:"STORAGE_DENIED",message:"negado"}}),createNoteV3:async()=>({})},
    rpc:{transmitirNotaFiscalV3:async()=>{rpcCalls++;return {ok:true,status:"created"};}}
  });
  assert.equal(resultado.status,"rejected");
  assert.equal(rpcCalls,0);
});

test("envio PDF para antes da RPC da nota quando o registro documental e indeterminado",async()=>{
  const p=envelope();
  const rows=pdf.montarLinhasImportacao(p);
  let rpcCalls=0;
  const resultado=await pdf.enviarNotaPdfClear({
    previewValido:true,ownerId:"30000000-0000-4000-8000-000000000001",
    envelope:p,
    registro:{file:{name:"nota.pdf",size:123},filename:"nota.pdf",documentId:"20000000-0000-4000-8000-000000000001",importId:"20000000-0000-4000-8000-000000000002",periodStart:"2026-12-08",periodEnd:"2026-12-08",report:{},rows},
    bridge:{registrarPdfClear:async()=>({data:null,error:{code:"PDF_REGISTER_INDETERMINATE",message:"sem resposta"},indeterminate:true,reconciliation:{import_id:"20000000-0000-4000-8000-000000000002"}}),createNoteV3:async()=>({})},
    rpc:{transmitirNotaFiscalV3:async()=>{rpcCalls++;return {ok:true,status:"created"};}}
  });
  assert.equal(resultado.status,"indeterminate");
  assert.equal(resultado.stage,"provenance");
  assert.equal(resultado.reconciliation.import_id,"20000000-0000-4000-8000-000000000002");
  assert.equal(rpcCalls,0);
});
test("envio PDF reutiliza proveniencia Clear ja registrada sem novo upload",async()=>{
  const p=envelope();
  const rows=pdf.montarLinhasImportacao(p);
  let registerCalls=0;
  let noteCalls=0;
  const documentId="20000000-0000-4000-8000-000000000031";
  const importId="20000000-0000-4000-8000-000000000002";
  const owner="30000000-0000-4000-8000-000000000001";
  const registro={
    file:{name:"nota.pdf",size:123},filename:"nota.pdf",
    documentId,importId,periodStart:"2026-12-08",periodEnd:"2026-12-08",
    report:{user_reviewed:true},rows,alreadyRegistered:true,
    documentData:{
      document_id:documentId,import_id:importId,
      storage_path:owner+"/"+documentId+"/nota.pdf",
      sha256:"b".repeat(64),byte_size:123
    }
  };
  const resultado=await pdf.enviarNotaPdfClear({
    previewValido:true,ownerId:owner,envelope:p,registro,
    bridge:{
      registrarPdfClear:async()=>{registerCalls++;throw new Error("nao pode reenviar");},
      createNoteV3:async()=>({})
    },
    rpc:{
      transmitirNotaFiscalV3:async()=>{noteCalls++;return {status:"rejected",ok:false,error:{message:"nota recusada"}};}
    }
  });
  assert.equal(registerCalls,0);
  assert.equal(noteCalls,1);
  assert.equal(resultado.document.import_id,importId);
  assert.equal(resultado.document.document_id,documentId);
});

test("envio PDF armazena em memoria a proveniencia depois do registro confirmado",async()=>{
  const p=envelope();
  const rows=pdf.montarLinhasImportacao(p);
  const owner="30000000-0000-4000-8000-000000000001";
  const registro={
    file:{name:"nota.pdf",size:123},filename:"nota.pdf",
    documentId:"20000000-0000-4000-8000-000000000041",
    importId:"20000000-0000-4000-8000-000000000002",
    periodStart:"2026-12-08",periodEnd:"2026-12-08",
    report:{user_reviewed:true},rows
  };
  const resultado=await pdf.enviarNotaPdfClear({
    previewValido:true,ownerId:owner,envelope:p,registro,
    bridge:{
      registrarPdfClear:async args=>({data:{
        document_id:args.documentId,import_id:args.importId,
        storage_path:owner+"/"+args.documentId+"/nota.pdf",
        sha256:"c".repeat(64),byte_size:args.file.size
      },error:null}),
      createNoteV3:async()=>({})
    },
    rpc:{
      transmitirNotaFiscalV3:async()=>({status:"rejected",ok:false,error:{message:"nota recusada"}})
    }
  });
  assert.equal(registro.alreadyRegistered,true);
  assert.equal(registro.documentData.import_id,registro.importId);
  assert.equal(resultado.document.import_id,registro.importId);
});

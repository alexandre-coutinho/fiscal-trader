/* Envio autenticado de nota PDF Clear A Vista com armazenamento/proveniencia.
 * O arquivo so sai do navegador apos confirmacao explicita na interface.
 * A funcao primeiro envia o PDF ao bucket privado e registra documentos/linhas
 * aceitas via RPC transacional; depois chama a RPC V3 de criacao da nota.
 */
(function(root,factory){
  "use strict";
  const api=factory(root);
  if(typeof module==="object"&&module.exports)module.exports=api;
  if(root)root.FiscalNotaPdfEnvio=api;
})(typeof globalThis!=="undefined"?globalThis:this,function(root){
  "use strict";
  const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  function rejeitado(code,message){return {status:"rejected",ok:false,retryable:false,error:{kind:"validacao_local",code:code,message:message}};}
  function montarLinhas(envelope, ids){
    if(!envelope||!envelope.p_content||!Array.isArray(envelope.p_costs)||!Array.isArray(envelope.p_irrf)||envelope.p_costs.length!==11||envelope.p_irrf.length!==1)throw new Error("Payload PDF Clear incompleto.");
    const rows=[];
    envelope.p_costs.forEach(function(c,i){
      if(!c.import_row_id||!UUID.test(c.import_row_id))throw new Error("import_row_id de custo ausente.");
      rows.push({
        id:c.import_row_id,row_number:i+1,row_kind:"custo",
        raw:{item_key:c.item_key,original_label:c.original_label,section:c.section,amount_cents:c.amount_cents,direction:c.direction},
        normalized:{component_key:"cost:"+c.item_key.slice(10),amount_cents:c.amount_cents,direction:c.direction},
        source_page:null,source_line:null
      });
    });
    const ir=envelope.p_irrf[0];
    if(!ir.import_row_id||!UUID.test(ir.import_row_id))throw new Error("import_row_id de IRRF ausente.");
    rows.push({
      id:ir.import_row_id,row_number:12,row_kind:"irrf",
      raw:{source_kind:ir.source_kind,source_item_key:ir.source_item_key,withheld_value_cents:ir.withheld_value_cents,tax_modality:ir.tax_modality},
      normalized:{component_key:"irrf:irrf_operacoes",withheld_value_cents:ir.withheld_value_cents,tax_modality:ir.tax_modality,net_treatment:ir.net_treatment},
      source_page:null,source_line:null
    });
    return rows;
  }
  async function enviarNotaPdfClear(opcoes){
    opcoes=opcoes||{};
    const bridge=opcoes.bridge, rpc=opcoes.rpc, registro=opcoes.registro;
    const envelope=opcoes.envelope, owner=opcoes.ownerId;
    if(opcoes.previewValido!==true)return rejeitado("PREVIEW_INVALIDO","A pre-visualizacao PDF precisa corresponder a nota e aos catalogos atuais.");
    if(!registro||!registro.file||!Array.isArray(registro.rows)||!UUID.test(registro.documentId)||!UUID.test(registro.importId))return rejeitado("PDF_MANIFESTO_INVALIDO","Arquivo e manifesto de proveniencia ausentes.");
    if(!bridge||typeof bridge.registrarPdfClear!=="function"||typeof bridge.createNoteV3!=="function")return rejeitado("PONTE_INDISPONIVEL","Ponte autenticada para Storage/proveniencia indisponivel.");
    if(!rpc||typeof rpc.transmitirNotaFiscalV3!=="function")return rejeitado("RPC_INDISPONIVEL","Cliente RPC V3 indisponivel.");
    if(!envelope||!envelope.p_content||envelope.p_content.header.source!=="pdf_import"||envelope.p_content.header.source_import_id!==registro.importId)return rejeitado("ENVELOPE_DIVERGENTE","Envelope nao corresponde a importacao PDF preparada.");
    let linhas;
    try{linhas=montarLinhas(envelope);}
    catch(e){return rejeitado("PDF_MANIFESTO_INVALIDO",e.message);}
    if(JSON.stringify(linhas)!==JSON.stringify(registro.rows))return rejeitado("PDF_MANIFESTO_DIVERGENTE","Linhas de proveniencia mudaram desde a pre-visualizacao.");
    const registrado=await bridge.registrarPdfClear({
      expectedUserId:owner,documentId:registro.documentId,importId:registro.importId,
      file:registro.file,filename:registro.filename,periodStart:registro.periodStart,
      periodEnd:registro.periodEnd,parser:"clear_avista_v1",parserVersion:"1.0.1",
      report:registro.report,rows:registro.rows
    },{expectedUserId:owner});
    if(registrado&&registrado.indeterminate)return {status:"indeterminate",stage:"provenance",ok:false,retryable:false,reconciliation:registrado.reconciliation||null,error:{kind:"proveniencia_indeterminada",code:(registrado.error&&registrado.error.code)||"PDF_REGISTER_INDETERMINATE",message:(registrado.error&&registrado.error.message)||"O registro do documento pode ter sido concluido; reconcilie antes de repetir."}};
    if(!registrado||registrado.error)return {status:"rejected",ok:false,retryable:false,error:{kind:"proveniencia",code:(registrado&&registrado.error&&registrado.error.code)||"PDF_REGISTER_FAILED",message:(registrado&&registrado.error&&registrado.error.message)||"Falha ao registrar documento."}};
    let enviado;
    try{
      enviado=await rpc.transmitirNotaFiscalV3({envelope:envelope,bridge:bridge,expectedUserId:owner});
    }catch(e){
      return {status:"indeterminate",ok:false,retryable:false,document:registrado.data||null,error:{kind:"indeterminado",code:"PDF_NOTE_RESULT_UNKNOWN",message:e&&e.message||"Proveniencia registrada; resultado da criacao da nota indeterminado. Reconciliar antes de repetir."}};
    }
    if(enviado&&enviado.ok===true)return Object.assign({},enviado,{document:registrado.data||null});
    if(enviado&&enviado.status==="indeterminate")return Object.assign({},enviado,{document:registrado.data||null});
    return Object.assign({},enviado||rejeitado("PDF_NOTE_FAILED","Falha ao criar nota apos registrar documento."),{document:registrado.data||null});
  }
  return Object.freeze({montarLinhasImportacao:montarLinhas,enviarNotaPdfClear:enviarNotaPdfClear});
});

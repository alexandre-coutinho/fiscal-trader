"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const adapter = require("../site-fiscal/fiscal-nota-v3.js");
const fixture = require("./fixtures/nota-v3-sintetica.js");

function uuid(n) {
  return "aaaaaaaa-aaaa-4aaa-8aaa-" + String(n).padStart(12, "0");
}

function campo(valor, dc) {
  return { valor: valor, dc: dc || null };
}

function resumoPdfClear() {
  return {
    negocios: {
      debentures: campo("0,00"),
      vendas_a_vista: campo("0,00"),
      compras_a_vista: campo("4.032,00"),
      opcoes_compras: campo("0,00"),
      opcoes_vendas: campo("0,00"),
      operacoes_a_termo: campo("0,00"),
      titulos_publicos: campo("0,00"),
      valor_operacoes: campo("4.032,00", "D")
    },
    clearing: {
      valor_liquido_operacoes: campo("4.032,00", "D"),
      taxa_liquidacao: campo("0,90", "D"),
      taxa_registro: campo("0,00"),
      total_cblc: campo("4.032,90", "D")
    },
    bolsa: {
      taxa_termo_opcoes: campo("0,00"),
      taxa_ana: campo("0,00"),
      emolumentos: campo("0,20", "D"),
      taxa_transferencia_ativos: campo("0,10", "D"),
      total_bovespa_soma: campo("0,30", "D")
    },
    custos_operacionais: {
      taxa_operacional: campo("0,00"),
      execucao: campo("0,00"),
      taxa_custodia: campo("0,00"),
      impostos: campo("0,00"),
      irrf_operacoes: campo("0,00"),
      outros: campo("0,00"),
      total_custos_despesas: campo("0,00")
    },
    liquidacao: {
      liquido_para: campo("4.033,20", "D"),
      data: "2026-12-10"
    }
  };
}

function notaPdf(overrides) {
  const nota = fixture.nota({
    id: "nota-clear-150704139",
    origem_dados: "pdf_import",
    modo: "acoes_a_vista",
    nr_nota: "150704139",
    folha: "1",
    data_pregao: "2026-12-08",
    linhas: [
      fixture.linha({
        id: "linha-clear-150704139-1",
        lado: "C",
        mercadoria: "PETR4",
        qtd: 100,
        preco: "40,32",
        tipo: "",
        modalidade: "common",
        valor: 403200,
        dc: "D",
        taxa: 0,
        valor_signed: -403200
      })
    ],
    resumo: {
      r: {
        valor_negocios: "4.032,00",
        total_custos: "0,00",
        total_liquido: "4.033,20",
        total_conferencia: "",
        irrf: "0,00",
        irrf_dt: "",
        irrf_operacional: "0,00",
        taxa_operacional: "0,00",
        taxa_registro: "0,00",
        taxas_bmf: "0,00",
        outros_custos: "0,00",
        impostos: "0,00",
        outros: "0,00",
        ajuste_posicao: "0,00",
        ajuste_dt: "0,00"
      },
      dc: {
        valor_negocios_dc: "D",
        total_liquido_dc: "D",
        total_conferencia_dc: ""
      },
      pdf_clear: resumoPdfClear()
    },
    total_liquido: -403320,
    total_conferencia: null
  });
  return Object.assign(nota, overrides || {});
}

function opcoesPdf(overrides) {
  const importRowIds = {};
  const keys = [
    "cost:clearing:taxa_liquidacao",
    "cost:clearing:taxa_registro",
    "cost:bolsa:taxa_termo_opcoes",
    "cost:bolsa:taxa_ana",
    "cost:bolsa:emolumentos",
    "cost:bolsa:taxa_transferencia_ativos",
    "cost:custos_operacionais:taxa_operacional",
    "cost:custos_operacionais:execucao",
    "cost:custos_operacionais:taxa_custodia",
    "cost:custos_operacionais:impostos",
    "cost:custos_operacionais:outros",
    "irrf:irrf_operacoes"
  ];
  keys.forEach(function (key, i) { importRowIds[key] = uuid(i + 1); });
  return Object.assign(fixture.opcoes(), {
    source: "pdf_import",
    sourceImportId: "bbbbbbbb-bbbb-4bbb-8bbb-000000000001",
    documentId: "cccccccc-cccc-4ccc-8ccc-000000000001",
    importRowIds: importRowIds,
    costSource: "pdf_clear",
    irrfStatus: "presente",
    irrfNetTreatment: "separado",
    lineExtras: {
      "linha-clear-150704139-1": {
        lot_type: "padrao",
        operational_strategy: "swing_trade"
      }
    }
  }, overrides || {});
}

test("PDF Clear V3: PETR4 à vista gera payload com proveniência e custos discriminados", function () {
  const resultado = adapter.adaptarNota(notaPdf(), opcoesPdf());
  assert.equal(resultado.ok, true, JSON.stringify(resultado.bloqueios));

  const payload = resultado.payload;
  assert.equal(payload.p_content.header.source, "pdf_import");
  assert.equal(payload.p_content.header.source_import_id, "bbbbbbbb-bbbb-4bbb-8bbb-000000000001");
  assert.equal(payload.p_content.header.market, "a_vista");
  assert.equal(payload.p_content.lines.length, 1);
  assert.equal(payload.p_content.lines[0].ticker, "PETR4");
  assert.equal(payload.p_content.lines[0].tax_modality, "comum");
  assert.equal(payload.p_content.lines[0].market, "a_vista");
  assert.equal(payload.p_content.lines[0].operational_strategy, "nao_informada");

  assert.equal(payload.p_content.summary.gross_value, 4032);
  assert.equal(payload.p_content.summary.total_costs, 1.2);
  assert.equal(payload.p_content.summary.total_net, -4033.2);

  assert.equal(payload.p_costs.length, 11);
  const custos = new Map(payload.p_costs.map(function (item) { return [item.normalized_code, item]; }));
  assert.equal(custos.get("clear.taxa_liquidacao").amount_cents, 90);
  assert.equal(custos.get("clear.emolumentos").amount_cents, 20);
  assert.equal(custos.get("clear.taxa_transferencia_ativos").amount_cents, 10);
  assert.equal(payload.p_costs.reduce(function (s, item) { return s + item.amount_cents; }, 0), 120);
  assert.ok(payload.p_costs.every(function (item) { return !!item.import_row_id; }));

  assert.equal(payload.p_irrf.length, 1);
  assert.equal(payload.p_irrf[0].document_value_cents, 0);
  assert.equal(payload.p_irrf[0].tax_modality, "comum");
  assert.equal(payload.p_irrf[0].evidence_document_id, "cccccccc-cccc-4ccc-8ccc-000000000001");
  assert.ok(payload.p_irrf[0].import_row_id);

  assert.deepEqual(payload.p_documents, [{
    document_id: "cccccccc-cccc-4ccc-8ccc-000000000001",
    role: "original",
    import_id: "bbbbbbbb-bbbb-4bbb-8bbb-000000000001",
    notes: "Origem documental Clear; arquivo original e importacao vinculados."
  }]);
  assert.equal(adapter.validarPayload(payload).irrf_section_status, "presente");
});

test("Clear manual V3: valida a nota 150800719 com campos vazios e fechamento exato", function () {
  const nota = notaPdf({ origem_dados: "manual" });
  const linha = nota.linhas[0];
  linha.lado = "V";
  linha.qtd = 100;
  linha.preco = "40,92";
  linha.valor = 409200;
  linha.valor_signed = 409200;
  linha.dc = "C";

  nota.resumo.r.valor_negocios = "4.092,00";
  delete nota.resumo.r.total_custos;
  nota.resumo.r.total_liquido = "4.090,79";
  nota.resumo.dc.valor_negocios_dc = "C";
  nota.resumo.dc.total_liquido_dc = "C";
  nota.total_liquido = 409079;

  const pdf = nota.resumo.pdf_clear;
  pdf.negocios.valor_operacoes = campo("4.092,00", "C");
  pdf.clearing.valor_liquido_operacoes = campo("4.092,00", "C");
  pdf.clearing.taxa_liquidacao = campo("0,91", "D");
  pdf.clearing.taxa_registro = null;
  pdf.clearing.total_cblc = campo("4.091,09", "C");
  pdf.bolsa.taxa_termo_opcoes = null;
  pdf.bolsa.taxa_ana = null;
  pdf.bolsa.emolumentos = campo("0,20", "D");
  pdf.bolsa.taxa_transferencia_ativos = campo("0,10", "D");
  pdf.bolsa.total_bovespa_soma = campo("0,30", "D");
  pdf.custos_operacionais.taxa_operacional = null;
  pdf.custos_operacionais.execucao = null;
  pdf.custos_operacionais.taxa_custodia = null;
  pdf.custos_operacionais.impostos = null;
  pdf.custos_operacionais.irrf_operacoes = campo("0,20", "D");
  pdf.custos_operacionais.outros = null;
  pdf.custos_operacionais.total_custos_despesas = null;
  pdf.liquidacao.liquido_para = campo("4.090,79", "C");

  const opcoes = opcoesPdf({
    source: "manual",
    costSource: "manual_clear"
  });
  delete opcoes.sourceImportId;
  delete opcoes.documentId;
  delete opcoes.importRowIds;

  const resultado = adapter.adaptarNota(nota, opcoes);
  assert.equal(resultado.ok, true, JSON.stringify(resultado.bloqueios));
  const payload = resultado.payload;
  assert.equal(payload.p_content.header.source, "manual");
  assert.equal(payload.p_content.header.source_import_id, null);
  assert.equal(payload.p_content.summary.gross_value, 4092);
  assert.equal(payload.p_content.summary.total_costs, 1.21);
  assert.equal(payload.p_content.summary.total_net, 4090.79);
  assert.equal(payload.p_costs.length, 3);
  assert.deepEqual(payload.p_costs.map(function (item) { return item.item_key; }), [
    "manual_clear:clearing:taxa_liquidacao",
    "manual_clear:bolsa:emolumentos",
    "manual_clear:bolsa:taxa_transferencia_ativos"
  ]);
  assert.equal(payload.p_costs.reduce(function (s, item) {
    return s + item.amount_cents;
  }, 0), 121);
  assert.equal(payload.p_irrf.length, 1);
  assert.equal(payload.p_irrf[0].withheld_value_cents, 20);
  assert.equal(payload.p_irrf[0].import_row_id, null);
  assert.equal(payload.p_irrf[0].evidence_document_id, null);
  assert.deepEqual(payload.p_documents, []);
});

test("Clear manual V3: aceita resumo estruturado sem atribuir proveniência de PDF", function () {
  const nota = notaPdf({ origem_dados: "manual" });
  delete nota.resumo.r.total_custos;

  const opcoes = opcoesPdf({
    source: "manual",
    costSource: "manual_clear"
  });
  delete opcoes.sourceImportId;
  delete opcoes.documentId;
  delete opcoes.importRowIds;

  const resultado = adapter.adaptarNota(nota, opcoes);
  assert.equal(resultado.ok, true, JSON.stringify(resultado.bloqueios));

  const payload = resultado.payload;
  assert.equal(payload.p_content.header.source, "manual");
  assert.equal(payload.p_content.header.source_import_id, null);
  assert.equal(payload.p_content.summary.total_costs, 1.2);
  assert.equal(payload.p_content.summary.total_net, -4033.2);
  assert.equal(payload.p_costs.length, 11);
  assert.ok(payload.p_costs.every(function (item) {
    return item.item_key.indexOf("manual_clear:") === 0 && item.import_row_id === null;
  }));
  assert.equal(payload.p_irrf.length, 1);
  assert.equal(payload.p_irrf[0].source_item_key, "manual_clear:irrf_operacoes");
  assert.equal(payload.p_irrf[0].withheld_value_cents, 0);
  assert.equal(payload.p_irrf[0].import_row_id, null);
  assert.equal(payload.p_irrf[0].evidence_document_id, null);
  assert.deepEqual(payload.p_documents, []);
  adapter.validarPayload(payload);
});

test("Clear manual V3: campo vazio não é inventado e o líquido ainda precisa fechar", function () {
  const nota = notaPdf({ origem_dados: "manual" });
  delete nota.resumo.r.total_custos;
  nota.resumo.pdf_clear.clearing.taxa_registro = null;
  nota.resumo.pdf_clear.custos_operacionais.total_custos_despesas = null;

  const opcoes = opcoesPdf({
    source: "manual",
    costSource: "manual_clear"
  });
  delete opcoes.sourceImportId;
  delete opcoes.documentId;
  delete opcoes.importRowIds;

  const resultado = adapter.adaptarNota(nota, opcoes);
  assert.equal(resultado.ok, true, JSON.stringify(resultado.bloqueios));
  const taxaRegistro = resultado.payload.p_costs.find(function (item) {
    return item.item_key === "manual_clear:clearing:taxa_registro";
  });
  assert.equal(taxaRegistro, undefined);
  assert.equal(resultado.payload.p_content.summary.total_costs, 1.2);
});

test("Clear manual V3: campo opcional vazio não encobre diferença no fechamento líquido", function () {
  const nota = notaPdf({ origem_dados: "manual" });
  delete nota.resumo.r.total_custos;
  nota.resumo.pdf_clear.clearing.taxa_registro = null;
  nota.resumo.pdf_clear.custos_operacionais.total_custos_despesas = null;
  nota.resumo.r.total_liquido = "4.033,25";
  nota.resumo.pdf_clear.liquidacao.liquido_para = campo("4.033,25", "D");
  nota.total_liquido = -403325;

  const opcoes = opcoesPdf({
    source: "manual",
    costSource: "manual_clear"
  });
  delete opcoes.sourceImportId;
  delete opcoes.documentId;
  delete opcoes.importRowIds;

  const resultado = adapter.adaptarNota(nota, opcoes);
  assert.equal(resultado.ok, false);
  assert.ok(resultado.bloqueios.some(function (item) {
    return item.codigo === "PDF_LIQUIDO_DIVERGENTE";
  }));
});

test("PDF Clear V3: não libera sem documento, importação e import_rows", function () {
  const missingImport = adapter.adaptarNota(notaPdf(), opcoesPdf({
    sourceImportId: null
  }));
  assert.equal(missingImport.ok, false);
  assert.ok(missingImport.bloqueios.some(function (x) {
    return x.codigo === "PDF_PROVENIENCIA_BLOQUEADA";
  }));

  const missingRows = adapter.adaptarNota(notaPdf(), opcoesPdf({
    importRowIds: null
  }));
  assert.equal(missingRows.ok, false);
  assert.ok(missingRows.bloqueios.some(function (x) {
    return x.codigo === "PDF_PROVENIENCIA_BLOQUEADA";
  }));
});

test("PDF Clear V3: import_row_id duplicado bloqueia a transmissão", function () {
  const opcoes = opcoesPdf();
  const primeiro = opcoes.importRowIds["cost:clearing:taxa_liquidacao"];
  opcoes.importRowIds["cost:clearing:taxa_registro"] = primeiro;
  const resultado = adapter.adaptarNota(notaPdf(), opcoes);
  assert.equal(resultado.ok, false);
  assert.ok(resultado.bloqueios.some(function (x) {
    return x.codigo === "PROVENIENCIA_DUPLICADA";
  }));
});

test("PDF Clear V3: divergência em taxa documental não fecha o líquido", function () {
  const nota = notaPdf();
  nota.resumo.pdf_clear.bolsa.emolumentos.valor = "0,21";
  const resultado = adapter.adaptarNota(nota, opcoesPdf());
  assert.equal(resultado.ok, false);
  assert.ok(resultado.bloqueios.some(function (x) {
    return x.codigo === "PDF_SUBTOTAL_DIVERGENTE" ||
      x.codigo === "PDF_LIQUIDO_DIVERGENTE";
  }));
});

test("PDF Clear V3: modalidade Swing Trade não é inferida do PDF", function () {
  const nota = notaPdf();
  nota.linhas[0].modalidade = "";
  const resultado = adapter.adaptarNota(nota, opcoesPdf());
  assert.equal(resultado.ok, false);
  assert.ok(resultado.bloqueios.some(function (x) {
    return x.codigo === "MODALIDADE_INVALIDA" ||
      x.codigo === "IRRF_MODALIDADE_NAO_CLASSIFICADA";
  }));
});

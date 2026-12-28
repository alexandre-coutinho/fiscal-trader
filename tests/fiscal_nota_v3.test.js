"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const adapter = require("../site-fiscal/fiscal-nota-v3.js");
const componentes = require("../site-fiscal/fiscal-componentes.js");
const fixture = require("./fixtures/nota-v3-sintetica.js");

const RAIZ = path.resolve(__dirname, "..");
const FONTE = fs.readFileSync(path.join(RAIZ, "site-fiscal", "fiscal-nota-v3.js"), "utf8");

function copiar(valor) {
  return JSON.parse(JSON.stringify(valor));
}

function aplicar(valor, mut) {
  if (typeof mut === "function") mut(valor);
  else if (mut) Object.assign(valor, mut);
  return valor;
}

function nota(mut) {
  return aplicar(fixture.nota(), mut);
}

function opcoes(mut) {
  return aplicar(fixture.opcoes(), mut);
}

function adaptar(n, o) {
  return adapter.adaptarNota(n || nota(), o || opcoes());
}

function codigos(resultado) {
  return (resultado.bloqueios || []).map(function (item) { return item.codigo; });
}

function exigirOk(resultado) {
  assert.equal(resultado.ok, true, JSON.stringify(resultado.bloqueios));
  adapter.validarPayload(resultado.payload);
  return resultado;
}

function payloadBase() {
  return exigirOk(adaptar()).payload;
}

test("adaptador: payload v3 valido e deterministico", function () {
  const entrada = nota();
  const antes = JSON.stringify(entrada);
  const primeiro = exigirOk(adaptar(entrada, opcoes()));
  const segundo = exigirOk(adaptar(entrada, opcoes()));
  assert.equal(JSON.stringify(primeiro.payload), JSON.stringify(segundo.payload));
  assert.equal(JSON.stringify(entrada), antes);
  assert.match(primeiro.payload.p_client_id, /^[0-9a-f-]{36}$/);
  assert.equal(primeiro.payload.p_content.schema, "fiscal-nota-v3");
  assert.equal(primeiro.payload.p_content.header.mode, "acoes_a_vista");
  assert.equal(primeiro.payload.p_content.header.market, "a_vista");
  assert.equal(primeiro.payload.p_content.header.source, "manual");
  assert.equal(primeiro.payload.p_content.header.source_import_id, null);
  assert.equal(primeiro.payload.p_content.lines.length, 2);
  assert.equal(primeiro.payload.p_content.summary.gross_value, 460);
  assert.equal(primeiro.payload.p_content.summary.total_purchases, 300);
  assert.equal(primeiro.payload.p_content.summary.total_sales, 160);
  assert.equal(primeiro.payload.p_content.summary.total_net, -140);
  assert.equal(primeiro.payload.p_content.summary.total_costs, 0);
  assert.equal(primeiro.payload.p_content.summary.total_conference, 10);
  assert.equal(primeiro.totalComponentes, 0);
  assert.deepEqual(primeiro.componentes, {
    p_costs: 0, p_irrf: 0, p_irrf_groups: 0, p_documents: 0,
    p_position_groups: 0, p_custody_transfers: 0, p_allocations: 0
  });
});

test("adaptador: mudanca de payload conserva client_id do retry", function () {
  const primeiro = exigirOk(adaptar(nota(), opcoes()));
  const alterada = nota();
  alterada.linhas[0].preco = "31,00";
  alterada.linhas[0].valor = 31000;
  alterada.linhas[0].valor_signed = -31000;
  alterada.resumo.r.valor_negocios = "150,00";
  alterada.resumo.r.total_liquido = "150,00";
  alterada.total_liquido = -15000;
  const segundo = exigirOk(adaptar(alterada, opcoes()));
  assert.equal(segundo.payload.p_client_id, primeiro.payload.p_client_id);
  assert.notEqual(
    JSON.stringify(segundo.payload.p_content),
    JSON.stringify(primeiro.payload.p_content)
  );
});

test("adaptador: schema e chaves exatas", function () {
  const payload = payloadBase();
  const extra = copiar(payload);
  extra.extra = true;
  assert.throws(function () { adapter.validarPayload(extra); }, /chaves/i);

  const semLinha = copiar(payload);
  delete semLinha.p_content.lines[0].ticker;
  assert.throws(function () { adapter.validarPayload(semLinha); }, /chaves/i);

  const schemaErrado = copiar(payload);
  schemaErrado.p_content.schema = "fiscal-nota-v2";
  assert.throws(function () { adapter.validarPayload(schemaErrado); }, /schema/i);
});

test("adaptador: centavos e reais sem conversao ambigua", function () {
  const resultado = exigirOk(adaptar(nota(), opcoes()));
  assert.equal(resultado.payload.p_content.lines[0].gross_value, 300);
  assert.equal(resultado.payload.p_content.lines[1].gross_value, 160);
  assert.equal(resultado.payload.p_content.lines[0].price, 30);
  assert.equal(resultado.payload.p_content.summary.total_net, -140);
  assert.equal(resultado.payload.p_content.summary.total_conference, 10);
  assert.equal(resultado.payload.p_costs.length, 0);
});

test("adaptador: D negativo, C positivo e conferencia independente", function () {
  const compra = nota();
  compra.linhas = [fixture.linha({ lado: "C", dc: "D", qtd: 1, preco: "100,00", valor: 10000, valor_signed: -10000, modalidade: "day_trade" })];
  compra.resumo.r.valor_negocios = "100,00";
  compra.resumo.dc.valor_negocios_dc = "D";
  compra.resumo.r.total_liquido = "100,00";
  compra.resumo.dc.total_liquido_dc = "D";
  compra.resumo.r.total_conferencia = "90,00";
  compra.resumo.dc.total_conferencia_dc = "D";
  compra.total_liquido = -10000;
  compra.total_conferencia = -9000;
  const resultado = exigirOk(adaptar(compra, opcoes()));
  assert.equal(resultado.payload.p_content.summary.total_net, -100);
  assert.equal(resultado.payload.p_content.summary.total_conference, -90);
  assert.equal(resultado.payload.p_content.summary.total_purchases, 100);
  assert.equal(resultado.payload.p_content.summary.total_sales, 0);
  assert.equal(resultado.payload.p_content.lines[0].tax_modality, "day_trade");
});

test("adaptador: preco fracionario usa arredondamento decimal", function () {
  function reais(centavos) {
    return (centavos / 100).toFixed(2).replace(".", ",");
  }
  const casos = [["0,145", 15], ["1,005", 101], ["0,285", 29]];
  for (const [preco, centavos] of casos) {
    const n = nota();
    n.linhas = [fixture.linha({
      id: "fracionaria", lado: "C", dc: "D", qtd: 1, preco: preco,
      valor: centavos, valor_signed: -centavos, modalidade: "common"
    })];
    n.resumo.r.valor_negocios = reais(centavos);
    n.resumo.r.total_liquido = reais(centavos);
    n.resumo.dc.valor_negocios_dc = "D";
    n.resumo.dc.total_liquido_dc = "D";
    n.resumo.r.total_conferencia = null;
    n.total_liquido = -centavos;
    n.total_conferencia = null;
    const resultado = exigirOk(adaptar(n, opcoes()));
    assert.equal(resultado.payload.p_content.lines[0].gross_value, centavos / 100);
    assert.equal(resultado.payload.p_content.summary.total_net, -centavos / 100);
  }

  const errada = nota();
  errada.linhas = [fixture.linha({
    id: "fracionaria", lado: "C", dc: "D", qtd: 1, preco: "0,145",
    valor: 14, valor_signed: -14, modalidade: "common"
  })];
  errada.resumo.r.valor_negocios = "0,14";
  errada.resumo.r.total_liquido = "0,14";
  errada.resumo.dc.valor_negocios_dc = "D";
  errada.resumo.dc.total_liquido_dc = "D";
  errada.resumo.r.total_conferencia = null;
  errada.total_liquido = -14;
  errada.total_conferencia = null;
  assert.ok(codigos(adaptar(errada, opcoes())).includes("VALOR_LINHA_DIVERGENTE"));
});

test("adaptador: tratamentos IRRF nao suportados bloqueiam", function () {
  for (const tratamento of ["ja_deduzido", "indeterminado"]) {
    const n = nota();
    n.resumo.r.irrf = "0,05";
    const resultado = adaptar(n, opcoes({
      irrfStatus: "presente", irrfNetTreatment: tratamento
    }));
    assert.equal(resultado.ok, false);
    assert.ok(codigos(resultado).includes("IRRF_TRATAMENTO_NAO_SUPORTADO"));
  }

  const semIrrf = adaptar(nota(), opcoes({ irrfNetTreatment: "indeterminado" }));
  assert.equal(semIrrf.ok, true);

  for (const tratamento of ["ja_deduzido", "indeterminado"]) {
    const payload = copiar(payloadBase());
    payload.p_content.header.irrf_section_status = "presente";
    payload.p_irrf = [{
      source_kind: "resumo", source_item_key: "resumo.irrf", tax_modality: "comum",
      read_status: "identificado", document_value_cents: 5, document_base_cents: null,
      calculated_value_cents: null, withheld_value_cents: 5, compensable_balance_cents: null,
      net_treatment: tratamento, group_key: null, import_row_id: null,
      evidence_document_id: null, trade_line_number: null
    }];
    assert.throws(function () { adapter.validarPayload(payload); }, /tratamento|separado/i);
  }
});

test("adaptador: total bruto zero bloqueia", function () {
  const n = nota();
  n.linhas = [fixture.linha({
    id: "zero", lado: "C", dc: "D", qtd: 1, preco: "0,000001",
    valor: 0, valor_signed: 0, modalidade: "common"
  })];
  n.resumo.r.valor_negocios = "0,00";
  n.resumo.r.total_liquido = "0,00";
  n.resumo.dc.valor_negocios_dc = "D";
  n.resumo.dc.total_liquido_dc = "D";
  n.resumo.r.total_conferencia = null;
  n.total_liquido = 0;
  n.total_conferencia = null;
  const resultado = adaptar(n, opcoes());
  assert.equal(resultado.ok, false);
  assert.ok(codigos(resultado).includes("VALOR_NAO_POSITIVO"));

  const payload = copiar(payloadBase());
  payload.p_content.lines[0].gross_value = 0;
  assert.throws(function () { adapter.validarPayload(payload); }, /positivo|gross/i);

  const semBruto = copiar(payloadBase());
  semBruto.p_content.summary.gross_value = 0;
  assert.throws(function () { adapter.validarPayload(semBruto); }, /positivo|bruto/i);
});

test("adaptador: custos do resumo fecham e nao duplicam taxas de linha", function () {
  const n = nota();
  n.resumo.r.total_custos = "2,00";
  n.resumo.r.taxa_operacional = "1,00";
  n.resumo.r.taxa_registro = "1,00";
  n.resumo.r.total_liquido = "142,00";
  n.total_liquido = -14200;
  n.linhas[0].taxa = 100;
  n.linhas[1].taxa = 100;
  const resultado = exigirOk(adaptar(n, opcoes({ costSource: "summary" })));
  assert.equal(resultado.payload.p_content.summary.total_costs, 2);
  assert.equal(resultado.payload.p_costs.length, 2);
  assert.equal(resultado.payload.p_costs.reduce(function (s, i) { return s + i.amount_cents; }, 0), 200);
  assert.ok(resultado.avisos.some(function (a) { return /Taxas por linha/.test(a); }));
});

test("adaptador: custos por linha fecham com total_custos", function () {
  const n = nota();
  n.resumo.r.total_custos = "2,00";
  n.resumo.r.total_liquido = "142,00";
  n.total_liquido = -14200;
  n.linhas[0].taxa = 100;
  n.linhas[1].taxa = 100;
  const resultado = exigirOk(adaptar(n, opcoes({ costSource: "line" })));
  assert.equal(resultado.payload.p_costs.length, 2);
  assert.equal(resultado.payload.p_costs[0].line_number, 1);
  assert.equal(resultado.payload.p_costs[1].line_number, 2);
  assert.equal(resultado.payload.p_costs.reduce(function (s, i) { return s + i.amount_cents; }, 0), 200);
});

test("adaptador: custos divergentes bloqueiam", function () {
  const n = nota();
  n.resumo.r.total_custos = "2,00";
  n.resumo.r.taxa_operacional = "1,00";
  n.resumo.r.total_liquido = "142,00";
  n.total_liquido = -14200;
  const resultado = adaptar(n, opcoes({ costSource: "summary" }));
  assert.equal(resultado.ok, false);
  assert.ok(codigos(resultado).includes("CUSTOS_NAO_CONCILIADOS"));
});

test("adaptador: IRRF ausente, zero explicito e positivo sao distintos", function () {
  const ausente = exigirOk(adaptar(nota(), opcoes({ irrfStatus: "nao_verificada" })));
  assert.equal(ausente.payload.p_irrf.length, 0);
  assert.equal(ausente.payload.p_content.header.irrf_section_status, "nao_verificada");

  const zero = nota();
  zero.resumo.r.irrf = "0,00";
  const zeroResultado = exigirOk(adaptar(zero, opcoes({
    irrfStatus: "presente", irrfNetTreatment: "separado"
  })));
  assert.equal(zeroResultado.payload.p_irrf.length, 1);
  assert.equal(zeroResultado.payload.p_irrf[0].withheld_value_cents, 0);

  const positivo = nota();
  positivo.resumo.r.irrf = "0,05";
  positivo.resumo.r.irrf_base = "100,00";
  const positivoResultado = exigirOk(adaptar(positivo, opcoes({
    irrfStatus: "presente", irrfNetTreatment: "separado"
  })));
  assert.equal(positivoResultado.payload.p_irrf[0].withheld_value_cents, 5);
  assert.equal(positivoResultado.payload.p_irrf[0].document_base_cents, 10000);
  assert.equal(positivoResultado.payload.p_content.header.irrf_section_status, "presente");
});

test("adaptador: custos e IRRF ficam separados sem dupla contagem", function () {
  const n = nota();
  n.resumo.r.total_custos = "2,00";
  n.resumo.r.taxa_operacional = "2,00";
  n.resumo.r.total_liquido = "142,00";
  n.resumo.r.irrf = "0,05";
  n.total_liquido = -14200;
  const resultado = exigirOk(adaptar(n, opcoes({
    irrfStatus: "presente", irrfNetTreatment: "separado"
  })));
  assert.equal(resultado.payload.p_costs.length, 1);
  assert.equal(resultado.payload.p_costs[0].amount_cents, 200);
  assert.equal(resultado.payload.p_irrf.length, 1);
  assert.equal(resultado.payload.p_irrf[0].withheld_value_cents, 5);
  assert.equal(resultado.payload.p_content.summary.total_costs, 2);
  assert.equal(resultado.payload.p_content.summary.total_net, -142);
});

test("adaptador: IRRF incoerente ou operacional bloqueia", function () {
  const presenteSemValor = adaptar(nota(), opcoes({ irrfStatus: "presente" }));
  assert.ok(codigos(presenteSemValor).includes("IRRF_STATUS_DIVERGENTE"));

  const positivoAusente = nota();
  positivoAusente.resumo.r.irrf = "0,05";
  const resultado = adaptar(positivoAusente, opcoes({ irrfStatus: "ausente" }));
  assert.ok(codigos(resultado).includes("IRRF_STATUS_DIVERGENTE"));

  const semTratamento = nota();
  semTratamento.resumo.r.irrf = "0,05";
  const semTratamentoResultado = adaptar(semTratamento, opcoes({ irrfStatus: "presente" }));
  assert.ok(codigos(semTratamentoResultado).includes("IRRF_TRATAMENTO_AUSENTE"));

  const operacional = nota();
  operacional.resumo.r.irrf_operacional = "0,01";
  const operacionalResultado = adaptar(operacional, opcoes());
  assert.ok(codigos(operacionalResultado).includes("IRRF_OPERACIONAL_NAO_MAPEADO"));
});

test("adaptador: IRRF ambiguo e bloqueado nesta fase", function () {
  const resultado = adaptar(nota(), opcoes({ irrfStatus: "ambiguo" }));
  assert.ok(codigos(resultado).includes("IRRF_AMBIGUO_BLOQUEADO"));

  const payload = copiar(payloadBase());
  payload.p_content.header.irrf_section_status = "ambiguo";
  assert.throws(function () { adapter.validarPayload(payload); }, /ambigua|ambiguo/i);
});

test("adaptador: campos undefined e account_label vazio bloqueiam", function () {
  const semConferencia = copiar(payloadBase());
  semConferencia.p_content.summary.total_conference = undefined;
  assert.throws(function () { adapter.validarPayload(semConferencia); }, /undefined|chaves/i);

  const rotuloVazio = copiar(payloadBase());
  rotuloVazio.p_content.header.account_label = "";
  assert.throws(function () { adapter.validarPayload(rotuloVazio); }, /rotulo|texto/i);
});

test("adaptador: conta obrigatoria e broker coerente", function () {
  const semConta = adaptar(nota(), opcoes({ conta: null }));
  assert.ok(codigos(semConta).includes("CONTA_AUSENTE"));

  const brokerErrado = adaptar(nota(), opcoes({
    conta: { id: fixture.ACCOUNT_ID, broker_id: fixture.VALE3_ID, label: "Clear" }
  }));
  assert.ok(codigos(brokerErrado).includes("CONTA_BROKER_DIVERGENTE"));

  const ownerErrado = adaptar(nota(), opcoes({
    conta: {
      id: fixture.ACCOUNT_ID, broker_id: fixture.BROKER_ID,
      owner_id: fixture.VALE3_ID, label: "Clear"
    }
  }));
  assert.ok(codigos(ownerErrado).includes("CONTA_OWNER_DIVERGENTE"));

  const brokerOwnerErrado = adaptar(nota(), opcoes({
    broker: { id: fixture.BROKER_ID, owner_id: fixture.VALE3_ID, name: "Clear" }
  }));
  assert.ok(codigos(brokerOwnerErrado).includes("BROKER_OWNER_DIVERGENTE"));

  const semOwner = adaptar(nota(), opcoes({ ownerId: null }));
  assert.ok(codigos(semOwner).includes("OWNER_INVALIDO"));
});

test("adaptador: ticker existente, ausente e futuro", function () {
  const ausente = nota();
  ausente.linhas[0].mercadoria = "XXXX";
  const ausenteResultado = adaptar(ausente, opcoes());
  assert.ok(codigos(ausenteResultado).includes("INSTRUMENTO_AUSENTE"));

  const futuro = adaptar(nota(), opcoes({
    instrumentos: [{
      id: fixture.PETR4_ID, ticker: "PETR4", asset_category: "futuro_dolar",
      expiry_date: "2027-01-04"
    }]
  }));
  assert.ok(codigos(futuro).includes("INSTRUMENTO_MERCADO_DIVERGENTE"));

  const numerico = adaptar(nota(), opcoes({
    instrumentos: [{
      id: fixture.PETR4_ID, ticker: "1234", asset_category: "acao",
      expiry_date: null
    }]
  }));
  assert.ok(codigos(numerico).includes("CATALOGO_INVALIDO"));

  const payload = copiar(payloadBase());
  payload.p_content.lines[0].ticker = "1234";
  assert.throws(function () { adapter.validarPayload(payload); }, /ticker|texto/i);
});

test("adaptador: modalidade fiscal aceita somente common e day_trade", function () {
  const comum = exigirOk(adaptar(nota(), opcoes()));
  assert.equal(comum.payload.p_content.lines[0].tax_modality, "comum");
  assert.equal(comum.payload.p_content.lines[0].modality_original, "comum");

  const dayTrade = nota();
  dayTrade.linhas[0].modalidade = "day_trade";
  const dayTradeResultado = exigirOk(adaptar(dayTrade, opcoes()));
  assert.equal(dayTradeResultado.payload.p_content.lines[0].tax_modality, "day_trade");
  assert.equal(dayTradeResultado.payload.p_content.lines[0].modality_original, "day_trade");

  const semModalidade = nota();
  semModalidade.linhas[0].modalidade = "";
  const semModalidadeResultado = adaptar(semModalidade, opcoes());
  assert.equal(semModalidadeResultado.ok, false);
  assert.ok(codigos(semModalidadeResultado).includes("MODALIDADE_INVALIDA"));
});

test("adaptador: mercado por linha aceita Opções e Futuros com instrumentos da categoria correta", function () {
  const notaOpcoes = nota();
  notaOpcoes.linhas[0].mercadoria = "PETRC27";
  notaOpcoes.linhas[1].mercadoria = "VALEC30";
  notaOpcoes.linhas.forEach((linha) => { linha.market = "opcoes"; });
  const opcoesResultado = exigirOk(adaptar(notaOpcoes, opcoes({
    instrumentos: [
      { id: fixture.PETR4_ID, ticker: "PETRC27", asset_category: "opcao", expiry_date: null },
      { id: fixture.VALE3_ID, ticker: "VALEC30", asset_category: "opcao", expiry_date: null }
    ]
  })));
  assert.equal(opcoesResultado.payload.p_content.header.market, "a_vista");
  assert.ok(opcoesResultado.payload.p_content.lines.every((linha) => linha.market === "opcoes"));

  const notaFuturos = nota();
  notaFuturos.linhas[0].mercadoria = "WINJ27";
  notaFuturos.linhas[1].mercadoria = "WDOF27";
  notaFuturos.linhas.forEach((linha) => { linha.market = "futuro"; });
  const futurosResultado = exigirOk(adaptar(notaFuturos, opcoes({
    instrumentos: [
      { id: fixture.PETR4_ID, ticker: "WINJ27", asset_category: "futuro_indice", expiry_date: null },
      { id: fixture.VALE3_ID, ticker: "WDOF27", asset_category: "futuro_dolar", expiry_date: null }
    ]
  })));
  assert.equal(futurosResultado.payload.p_content.header.market, "a_vista");
  assert.ok(futurosResultado.payload.p_content.lines.every((linha) => linha.market === "futuro"));
});

test("adaptador: futuros e PDF sao bloqueados", function () {
  const futuros = adaptar(nota({ modo: "day_trade_futuros" }), opcoes());
  assert.ok(codigos(futuros).includes("FUTUROS_BLOQUEADOS"));

  const pdf = adaptar(nota(), opcoes({ source: "pdf_import" }));
  assert.ok(codigos(pdf).includes("PDF_PROVENIENCIA_BLOQUEADA"));
});

test("adaptador: mercado da linha é enviado e estratégia antiga fica apenas como compatibilidade", function () {
  const entrada = nota();
  entrada.linhas[0].market = "a_vista";
  const resultado = exigirOk(adaptar(entrada, opcoes({
    lineExtras: {
      "linha-1": { lot_type: "fracionario", operational_strategy: "swing_trade" }
    }
  })));
  assert.equal(resultado.payload.p_content.lines[0].market, "a_vista");
  assert.equal(resultado.payload.p_content.lines[0].lot_type, "fracionario");
  assert.equal(resultado.payload.p_content.lines[0].operational_strategy, "nao_informada");
  assert.equal(resultado.payload.p_content.lines[1].market, "a_vista");
  assert.equal(resultado.payload.p_content.lines[1].operational_strategy, "nao_informada");
});

test("adaptador: campo de resumo desconhecido bloqueia", function () {
  const n = nota();
  n.resumo.r.taxa_nova = "1,00";
  const resultado = adaptar(n, opcoes());
  assert.equal(resultado.ok, false);
  assert.ok(codigos(resultado).includes("CAMPO_RESUMO_NAO_MAPEADO"));
});

test("adaptador: campo de custo sem mapeamento seguro bloqueia", function () {
  for (const campo of ["impostos", "outros", "ajuste_posicao", "ajuste_dt"]) {
    const n = nota();
    n.resumo.r[campo] = "1,00";
    const resultado = adaptar(n, opcoes());
    assert.equal(resultado.ok, false);
    assert.ok(codigos(resultado).includes("CAMPO_CUSTO_NAO_MAPEADO"));
  }
});

test("adaptador: identificador de linha invalido bloqueia", function () {
  const n = nota();
  n.linhas[0].id = "id com espaco";
  const resultado = adaptar(n, opcoes());
  assert.equal(resultado.ok, false);
  assert.ok(codigos(resultado).includes("LINHA_ID_INVALIDO"));
});

test("adaptador: sinais, valor da linha e totais divergentes bloqueiam", function () {
  const dcErrado = nota();
  dcErrado.linhas[0].lado = "C";
  dcErrado.linhas[0].dc = "C";
  assert.ok(codigos(adaptar(dcErrado, opcoes())).includes("DC_INVALIDO"));

  const valorErrado = nota();
  valorErrado.linhas[0].valor = 29999;
  assert.ok(codigos(adaptar(valorErrado, opcoes())).includes("VALOR_LINHA_DIVERGENTE"));

  const totalErrado = nota();
  totalErrado.total_liquido = -1;
  assert.ok(codigos(adaptar(totalErrado, opcoes())).includes("TOTAL_LIQUIDO_DIVERGENTE"));

  const negocioErrado = nota();
  negocioErrado.resumo.r.valor_negocios = "139,00";
  assert.ok(codigos(adaptar(negocioErrado, opcoes())).includes("VALOR_NEGOCIOS_DIVERGENTE"));

  const netErrado = nota();
  netErrado.resumo.r.total_liquido = "141,00";
  netErrado.total_liquido = -14100;
  assert.ok(codigos(adaptar(netErrado, opcoes())).includes("TOTAL_LIQUIDO_DIVERGENTE"));
});

test("adaptador: correcao gera novo client_id e preserva linhagem", function () {
  const raiz = exigirOk(adaptar(nota(), opcoes()));
  const lineMap = [
    {
      local_line_id: "linha-1",
      line_lineage_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      supersedes_line_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
    },
    {
      local_line_id: "linha-2",
      line_lineage_id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      supersedes_line_id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd"
    }
  ];
  const corrigida = nota();
  corrigida.id = "nota-sintetica-2";
  corrigida.linhas[0].preco = "31,00";
  corrigida.linhas[0].valor = 31000;
  corrigida.linhas[0].valor_signed = -31000;
  corrigida.resumo.r.valor_negocios = "150,00";
  corrigida.resumo.r.total_liquido = "150,00";
  corrigida.total_liquido = -15000;
  const resultado = exigirOk(adaptar(corrigida, opcoes({
    version: 2,
    supersedesId: fixture.SUPERSEDES_ID,
    correctionReason: "Correcao sintetica de preco",
    noteLineageId: fixture.REMOTE_LINEAGE_ID,
    lineMap: lineMap
  })));
  assert.notEqual(resultado.payload.p_client_id, raiz.payload.p_client_id);
  assert.notEqual(
    adapter.uuidCliente(fixture.OWNER_ID, "nota-sintetica-1", 1),
    adapter.uuidCliente(fixture.OWNER_ID, "nota-sintetica-1", 2)
  );
  assert.notEqual(
    adapter.uuidCliente(fixture.OWNER_ID, "nota-sintetica-1", 1),
    adapter.uuidCliente(fixture.OWNER_ID, "nota-sintetica-2", 1)
  );
  assert.equal(resultado.payload.p_supersedes_id, fixture.SUPERSEDES_ID);
  assert.equal(resultado.payload.p_content.header.note_lineage_id, fixture.REMOTE_LINEAGE_ID);
  assert.equal(resultado.payload.p_content.lines[0].line_lineage_id, lineMap[0].line_lineage_id);
  assert.equal(resultado.payload.p_content.lines[0].supersedes_line_id, lineMap[0].supersedes_line_id);
  assert.notEqual(
    resultado.payload.p_content.lines[0].client_line_id,
    raiz.payload.p_content.lines[0].client_line_id
  );
});

test("adaptador: correcao incompleta bloqueia", function () {
  const base = nota();
  const semMapa = adaptar(base, opcoes({
    version: 2, supersedesId: fixture.SUPERSEDES_ID,
    correctionReason: "motivo", noteLineageId: fixture.REMOTE_LINEAGE_ID
  }));
  assert.ok(codigos(semMapa).includes("LINHAGEM_AUSENTE"));

  const semMotivo = adaptar(base, opcoes({
    version: 2, supersedesId: fixture.SUPERSEDES_ID,
    noteLineageId: fixture.REMOTE_LINEAGE_ID,
    lineMap: [{ local_line_id: "linha-1", novo: true }, { local_line_id: "linha-2", novo: true }]
  }));
  assert.ok(codigos(semMotivo).includes("CORRECAO_SEM_MOTIVO"));

  const semLinhagem = adaptar(base, opcoes({
    version: 2, supersedesId: fixture.SUPERSEDES_ID,
    correctionReason: "motivo",
    lineMap: [{ local_line_id: "linha-1", novo: true }, { local_line_id: "linha-2", novo: true }]
  }));
  assert.ok(codigos(semLinhagem).includes("LINHAGEM_AUSENTE"));

  const raizComLinhagem = adaptar(base, opcoes({ noteLineageId: fixture.REMOTE_LINEAGE_ID }));
  assert.ok(codigos(raizComLinhagem).includes("LINHAGEM_INVALIDA"));

  const raizComMapa = adaptar(base, opcoes({
    lineMap: [{ local_line_id: "linha-1", novo: true }]
  }));
  assert.ok(codigos(raizComMapa).includes("LINE_MAP_INESPERADO"));
});

test("contador: linhas nao entram na contagem de componentes", function () {
  const contagem = componentes.contarComponentes({
    p_costs: [], p_irrf: [], p_irrf_groups: [], p_documents: [],
    p_position_groups: [], p_custody_transfers: [], p_allocations: [],
    p_content: { lines: new Array(1000).fill({}) }
  });
  assert.equal(contagem.total, 0);
});

test("contador: 1.000 permitido e 1.001 bloqueado", function () {
  const base = payloadBase();
  const com = function (total) {
    const p = copiar(base);
    p.p_costs = [];
    for (let i = 0; i < total; i++) p.p_costs.push(fixture.custo("k" + i, 0));
    return p;
  };
  const mil = com(1000);
  const contagem = componentes.contarComponentes(mil);
  assert.equal(contagem.total, 1000);
  assert.equal(contagem.excedeu, false);
  adapter.validarPayload(mil);

  const milEUm = com(1001);
  assert.throws(function () { adapter.validarPayload(milEUm); }, /1\.000|limite/i);
  assert.throws(function () { componentes.validarLimite(milEUm); }, /limite/i);
});

test("contador: limites por colecao do contrato SQL sao aplicados", function () {
  const p = copiar(payloadBase());
  p.p_documents = [];
  for (let i = 0; i < 50; i++) {
    p.p_documents.push({
      document_id: "aaaaaaaa-aaaa-4aaa-8aaa-" + String(i).padStart(12, "0"),
      role: "original", import_id: null, notes: null
    });
  }
  adapter.validarPayload(p);
  p.p_documents.push({
    document_id: "aaaaaaaa-aaaa-4aaa-8aaa-999999999999",
    role: "original", import_id: null, notes: null
  });
  assert.throws(function () { adapter.validarPayload(p); }, /limite|50/i);
  assert.throws(function () { componentes.validarLimitesColecoes(p); }, /limite|50/i);

  function comColecao(chave, total, criar) {
    const payload = copiar(payloadBase());
    payload[chave] = [];
    for (let i = 0; i < total; i++) payload[chave].push(criar(i));
    return payload;
  }
  const posicoes = function (total) {
    return comColecao("p_position_groups", total, function (i) {
      return {
        group_key: "p" + i, ticker: "PETR4", lot_type: "padrao",
        operational_strategy: "swing_trade", status: "rascunho", notes: null
      };
    });
  };
  adapter.validarPayload(posicoes(100));
  assert.throws(function () { adapter.validarPayload(posicoes(101)); }, /limite|100/i);

  const transferencias = function (total) {
    return comColecao("p_custody_transfers", total, function () {
      return {
        from_account_id: fixture.ACCOUNT_ID,
        to_account_id: "99999999-9999-4999-8999-999999999999",
        ticker: "PETR4", quantity: 1, transferred_cost_basis_cents: null,
        cost_status: "pendente", transfer_fee_item_key: null,
        effective_date: "2026-12-10", document_id: null,
        status: "rascunho", reason: "teste"
      };
    });
  };
  adapter.validarPayload(transferencias(100));
  assert.throws(function () { adapter.validarPayload(transferencias(101)); }, /limite|100/i);

  const gruposIrrf = function (total) {
    return comColecao("p_irrf_groups", total, function (i) {
      return { group_key: "g" + i, status: "pendente" };
    });
  };
  adapter.validarPayload(gruposIrrf(200));
  assert.throws(function () { adapter.validarPayload(gruposIrrf(201)); }, /limite|200/i);
});

test("validacao: 1.000 componentes mistos e 1.001 mistos", function () {
  function misto(total) {    const p = copiar(payloadBase());
    p.p_content.header.irrf_section_status = "presente";
    p.p_costs = [];
    p.p_irrf = [];
    p.p_irrf_groups = [];
    p.p_documents = [];
    p.p_position_groups = [];
    p.p_custody_transfers = [];
    p.p_allocations = [];
    const restante = total;
    let n = 0;
    while ((p.p_costs.length + p.p_irrf.length + p.p_irrf_groups.length +
      p.p_documents.length + p.p_position_groups.length +
      p.p_custody_transfers.length + p.p_allocations.length) < restante) {
      if (p.p_costs.length < 200) {
        p.p_costs.push(fixture.custo("c" + (n++), 0));
      } else if (p.p_irrf.length < 200) {
        p.p_irrf.push({
          source_kind: "resumo", source_item_key: "s" + (n++),
          tax_modality: "nao_classificado", read_status: "ambiguo",
          document_value_cents: null, document_base_cents: null,
          calculated_value_cents: null, withheld_value_cents: null,
          compensable_balance_cents: null, net_treatment: "separado",
          group_key: null, import_row_id: null, evidence_document_id: null,
          trade_line_number: null
        });
      } else if (p.p_irrf_groups.length < 100) {
        p.p_irrf_groups.push({ group_key: "g" + (n++), status: "pendente" });
      } else if (p.p_documents.length < 50) {
        p.p_documents.push({
          document_id: "aaaaaaaa-aaaa-4aaa-8aaa-" + String(n++).padStart(12, "0"),
          role: "original", import_id: null, notes: null
        });
      } else if (p.p_position_groups.length < 100) {
        p.p_position_groups.push({
          group_key: "p" + (n++), ticker: "PETR4", lot_type: "padrao",
          operational_strategy: "swing_trade", status: "rascunho", notes: null
        });
      } else if (p.p_custody_transfers.length < 100) {
        p.p_custody_transfers.push({
          from_account_id: fixture.ACCOUNT_ID,
          to_account_id: "99999999-9999-4999-8999-999999999999",
          ticker: "PETR4", quantity: 1, transferred_cost_basis_cents: null,
          cost_status: "pendente", transfer_fee_item_key: null,
          effective_date: "2026-12-10", document_id: null,
          status: "rascunho", reason: "teste"
        });
      } else {
        p.p_allocations.push({
          cost_item_key: "c0", trade_line_number: 1,
          allocation_purpose: "finance", amount_cents: 1,
          justification: "teste", status: "proposta"
        });
      }
    }
    return p;
  }
  const mil = misto(1000);
  const contagem = componentes.contarComponentes(mil);
  assert.equal(contagem.total, 1000);
  adapter.validarPayload(mil);
  assert.throws(function () { adapter.validarPayload(misto(1001)); }, /limite|1\.000/i);
});

test("adaptador: sem fetch, storage, DOM ou criacao de cliente", function () {
  assert.doesNotMatch(FONTE, /\bfetch\s*\(/);
  assert.doesNotMatch(FONTE, /\blocalStorage\b/);
  assert.doesNotMatch(FONTE, /\bdocument\b/);
  assert.doesNotMatch(FONTE, /createClient/);
  assert.doesNotMatch(FONTE, /XMLHttpRequest/);
  assert.doesNotMatch(FONTE, /WebSocket/);
});

test("index carrega o contador e os modulos v3 na ordem", function () {
  const html = fs.readFileSync(path.join(RAIZ, "site-fiscal", "index.html"), "utf8");
  const v2 = html.indexOf('src="fiscal-nota-v2.js"');
  const contador = html.indexOf('src="fiscal-componentes.js"');
  const v3 = html.indexOf('src="fiscal-nota-v3.js"');
  const cliente = html.indexOf('src="fiscal-nota-v3-rpc.js"');
  assert.ok(v2 >= 0 && contador > v2 && v3 > contador && cliente > v3);
});

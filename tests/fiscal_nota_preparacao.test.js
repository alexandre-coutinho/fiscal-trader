"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const adapter = require("../site-fiscal/fiscal-nota-v2.js");
const rpc = require("../site-fiscal/fiscal-nota-rpc.js");
const preparacao = require("../site-fiscal/fiscal-nota-preparacao.js");
const catalogs = require("../site-fiscal/fiscal-catalogs.js");
const fixture = require("./fixtures/nota-951287.js");

const OPCOES_AUTH = { expectedUserId: "owner-teste" };

function catalogoMock(overrides) {
  const chamadas = [];
  const estado = Object.assign({
    broker: fixture.BROKER,
    conta: fixture.CONTA,
    instrumentos: fixture.INSTRUMENTOS
  }, overrides || {});
  return {
    chamadas: chamadas,
    async localizarCorretora(nome, opcoes) {
      chamadas.push(["localizarCorretora", nome, opcoes]);
      return estado.broker;
    },
    async localizarConta(brokerId, label, opcoes) {
      chamadas.push(["localizarConta", brokerId, label, opcoes]);
      return estado.conta;
    },
    async listarInstrumentos(opcoes) {
      chamadas.push(["listarInstrumentos", opcoes]);
      return estado.instrumentos;
    }
  };
}

function resolver(overrides) {
  const catalogo = catalogoMock(overrides);
  return preparacao.resolverCatalogos(catalogo, OPCOES_AUTH, {
    corretora: "Clear",
    conta: "Clear",
    tickers: ["WDO F27", "WIN Z26"]
  }).then(function (resultado) {
    return { resultado: resultado, catalogo: catalogo };
  });
}

function preparar(overrides) {
  return resolver().then(function (base) {
    const nota = fixture.criarNota();
    return preparacao.prepararPrevia(Object.assign({
      nota: nota,
      broker: base.resultado.broker,
      conta: base.resultado.conta,
      instrumentos: base.resultado.instrumentos,
      irrfVazioComoZero: true
    }, overrides || {}));
  });
}

test("951.287: catálogos resolvem corretora, conta e instrumentos pelos IDs reais", async () => {
  const { resultado, catalogo } = await resolver();
  assert.equal(resultado.broker.id, "228d2739-aa6e-487e-b36e-68df371768ab");
  assert.equal(resultado.conta.id, "5ca090a0-3a9b-4b64-9309-f0c56bd3541f");
  assert.equal(resultado.conta.broker_id, resultado.broker.id);
  assert.deepEqual(resultado.usados.map((item) => item.id), [
    "e4d88b46-b292-474a-bd00-68b4e9e959d5",
    "7bf3478b-2f19-4ab2-851a-1f628db5755d"
  ]);
  assert.deepEqual(catalogo.chamadas.map((item) => item[0]), [
    "localizarCorretora", "localizarConta", "listarInstrumentos"
  ]);
  assert.equal(catalogo.chamadas[0][2], OPCOES_AUTH);
  assert.equal(catalogo.chamadas[1][3], OPCOES_AUTH);
  assert.equal(catalogo.chamadas[2][1], OPCOES_AUTH);
});

test("integração: preparação consome o módulo real de catálogos", async () => {
  const chamadas = [];
  const auth = {
    listBrokers(opcoes) {
      chamadas.push(["listBrokers", opcoes]);
      return Promise.resolve({ data: [fixture.BROKER], error: null });
    },
    createBroker() {
      throw new Error("escrita de corretora proibida no teste");
    },
    listAccounts(args, opcoes) {
      chamadas.push(["listAccounts", args, opcoes]);
      return Promise.resolve({ data: [fixture.CONTA], error: null });
    },
    createAccount() {
      throw new Error("escrita de conta proibida no teste");
    },
    listInstruments(opcoes) {
      chamadas.push(["listInstruments", opcoes]);
      return Promise.resolve({ data: fixture.INSTRUMENTOS, error: null });
    }
  };
  const catalogo = catalogs.criarCatalogo(auth);
  const resultado = await preparacao.resolverCatalogos(catalogo, OPCOES_AUTH, {
    corretora: "Clear",
    conta: "Clear",
    tickers: ["WDO F27", "WIN Z26"]
  });
  assert.equal(resultado.broker.id, fixture.BROKER.id);
  assert.equal(resultado.conta.id, fixture.CONTA.id);
  assert.deepEqual(resultado.usados.map((item) => item.id), [
    "e4d88b46-b292-474a-bd00-68b4e9e959d5",
    "7bf3478b-2f19-4ab2-851a-1f628db5755d"
  ]);
  assert.deepEqual(chamadas.map((item) => item[0]), [
    "listBrokers", "listAccounts", "listInstruments"
  ]);
});

test("951.287: envelope preserva IDs, converte DAY TRADE e mantém os totais", async () => {
  const nota = fixture.criarNota();
  const antes = JSON.stringify(nota);
  const resultado = await preparar({ nota: nota });
  const envelope = resultado.envelope;
  const conteudo = envelope.p_content;

  assert.equal(JSON.stringify(nota), antes);
  assert.equal(nota.linhas[0].modalidade, undefined);
  assert.equal(resultado.notaOriginal.linhas[0].modalidade, undefined);
  assert.equal(resultado.conversoes.length, 4);
  assert.deepEqual(resultado.conversoes.map((item) => item.para), [
    "day_trade", "day_trade", "day_trade", "day_trade"
  ]);

  assert.equal(envelope.p_client_id, "123f8af5-a4ee-428f-9c18-bf3896cf1e50");
  assert.equal(envelope.p_supersedes_id, null);
  assert.deepEqual(conteudo.lines.map((linha) => linha.client_line_id), fixture.IDS_LINHAS);
  assert.deepEqual(conteudo.lines.map((linha) => linha.line_number), [1, 2, 3, 4]);
  assert.deepEqual(conteudo.lines.map((linha) => linha.modality), [
    "day_trade", "day_trade", "day_trade", "day_trade"
  ]);
  assert.deepEqual(conteudo.lines.map((linha) => linha.ticker), [
    "WDO F27", "WIN Z26", "WDO F27", "WIN Z26"
  ]);
  assert.equal(conteudo.header.broker_id, "228d2739-aa6e-487e-b36e-68df371768ab");
  assert.equal(conteudo.header.account_id, "5ca090a0-3a9b-4b64-9309-f0c56bd3541f");
  assert.equal(conteudo.header.mode, "day_trade_futuros");
  assert.equal(conteudo.header.note_number, "951.287");
  assert.equal(conteudo.header.note_sheet, 1);
  assert.equal(conteudo.header.trade_date, "2026-12-03");

  assert.equal(conteudo.summary.total_net, -18.76);
  assert.equal(conteudo.summary.total_conference, 13.5);
  assert.equal(conteudo.summary.gross_value, 16);
  assert.equal(conteudo.summary.total_costs, 2.76);
  assert.equal(conteudo.summary.irrf_day_trade, 0);
  assert.equal(conteudo.summary.irrf, 0);
  assert.equal(resultado.totais.total_net, -1876);
  assert.equal(resultado.totais.total_conference, 1350);
  assert.equal(resultado.irrfVazio, true);
  assert.equal(resultado.irrfVazioComoZero, true);
  assert.equal(resultado.validacoes.every((item) => item.ok === true), true);
  assert.match(resultado.json, /"p_client_id": "123f8af5-a4ee-428f-9c18-bf3896cf1e50"/);
});

test("951.287: IRRF vazio bloqueia sem confirmação explícita", async () => {
  const base = await resolver();
  const nota = fixture.criarNota();
  const antes = JSON.stringify(nota);
  assert.throws(
    () => preparacao.prepararPrevia({
      nota: nota,
      broker: base.resultado.broker,
      conta: base.resultado.conta,
      instrumentos: base.resultado.instrumentos
    }),
    (erro) => {
      assert.equal(erro.codigo, "IRRF_VAZIO_CONFIRMACAO");
      assert.equal(erro.campo, "summary.irrf");
      assert.equal(erro.irrfVazio, true);
      return true;
    }
  );
  assert.equal(JSON.stringify(nota), antes);
  assert.equal(
    adapter.irrfSumarioVazio(nota),
    true
  );
  assert.throws(
    () => adapter.adaptarNotaParaRemoto(preparacao.prepararNotaRemota(nota).nota, {
      broker_id: fixture.BROKER.id,
      account_id: fixture.CONTA.id
    }),
    /summary\.irrf/
  );
  const comConfirmacao = adapter.adaptarNotaParaRemoto(
    preparacao.prepararNotaRemota(nota).nota,
    {
      broker_id: fixture.BROKER.id,
      account_id: fixture.CONTA.id,
      irrf_vazio_como_zero: true
    }
  );
  assert.equal(comConfirmacao.p_content.summary.irrf, 0);
});

test("986.433: total_net considera IRRF Day Trade separado dos custos", () => {
  const nota = fixture.criarNota();
  const valoresAssinados = [
    6922, -3078, 1922, -6078, 5922, -1200, -14578, -18200, -16000, -26100,
    -18400, -6922, 7078, 2156, 8578, 20578, 1400, 7700, 16400, 24600, 18700
  ];
  nota.nr_nota = "986.433";
  nota.data_pregao = "2026-12-04";
  nota.linhas = valoresAssinados.map((valor) => ({
    tipo: "DAY TRADE",
    valor_signed: valor
  }));
  nota.resumo.r.valor_negocios = "114,00";
  nota.resumo.dc.valor_negocios_dc = "C";
  nota.resumo.r.total_custos = "16,06";
  nota.resumo.r.irrf_dt = "0,97";
  nota.resumo.r.irrf = "";
  nota.resumo.r.total_liquido = "96,97";
  nota.resumo.dc.total_liquido_dc = "C";
  nota.total_liquido = 9697;
  nota.resumo.r.total_conferencia = "113,50";
  nota.resumo.dc.total_conferencia_dc = "D";
  nota.total_conferencia = -11350;

  const resultado = preparacao.analisarNotaLocal(nota);

  assert.equal(valoresAssinados.reduce((soma, valor) => soma + valor, 0), 11400);
  assert.equal(resultado.totais.gross_value, 11400);
  assert.equal(resultado.totais.total_costs, 1606);
  assert.equal(resultado.totais.irrf_day_trade, 97);
  assert.equal(resultado.totais.total_net, 9697);
  assert.equal(resultado.totais.total_conference, -11350);
  assert.equal(resultado.irrfVazio, true);

  const semDescontoIrrfDt = fixture.copiar(nota);
  semDescontoIrrfDt.resumo.r.total_liquido = "97,94";
  semDescontoIrrfDt.total_liquido = 9794;
  assert.throws(
    () => preparacao.analisarNotaLocal(semDescontoIrrfDt),
    (erro) => erro.codigo === "TOTAL_DIVERGENTE" &&
      erro.campo === "summary.total_net"
  );
});

test("951.287: total_conference conserva D/C próprio e não altera total_net", async () => {
  const nota = fixture.criarNota();
  nota.resumo.r.total_conferencia = "13,50";
  nota.resumo.dc.total_conferencia_dc = "D";
  nota.total_conferencia = -1350;
  const resultado = await preparar({ nota: nota });
  assert.equal(resultado.envelope.p_content.summary.total_conference, -13.5);
  assert.equal(resultado.envelope.p_content.summary.total_net, -18.76);
  assert.equal(resultado.totais.total_conference, -1350);
  assert.equal(resultado.totais.total_net, -1876);
});

test("951.287: diferença de um centavo na soma das linhas bloqueia a preparação", async () => {
  const nota = fixture.criarNota();
  nota.linhas[0].valor_signed = -15566;
  await assert.rejects(
    preparar({ nota: nota }),
    (erro) => {
      assert.equal(erro.codigo, "TOTAL_DIVERGENTE");
      assert.equal(erro.campo, "summary.valor_negocios");
      return true;
    }
  );
});

test("951.287: divergência maior na soma das linhas também bloqueia", async () => {
  const nota = fixture.criarNota();
  nota.linhas[3].valor_signed = 10000;
  await assert.rejects(
    preparar({ nota: nota }),
    (erro) => erro.codigo === "TOTAL_DIVERGENTE" &&
      erro.campo === "summary.valor_negocios"
  );
});

test("951.287: diferença de um centavo entre valor menos custos e total_net bloqueia", async () => {
  const nota = fixture.criarNota();
  nota.resumo.r.total_liquido = "18,75";
  nota.total_liquido = -1875;
  await assert.rejects(
    preparar({ nota: nota }),
    (erro) => {
      assert.equal(erro.codigo, "TOTAL_DIVERGENTE");
      assert.equal(erro.campo, "summary.total_net");
      return true;
    }
  );
});

test("951.287: total_conference diferente do total_net, mas internamente correto, é aceito", async () => {
  const nota = fixture.criarNota();
  nota.resumo.r.total_conferencia = "999,99";
  nota.resumo.dc.total_conferencia_dc = "C";
  nota.total_conferencia = 99999;
  const resultado = await preparar({ nota: nota });
  assert.equal(resultado.totais.total_net, -1876);
  assert.equal(resultado.totais.total_conference, 99999);
  assert.equal(resultado.envelope.p_content.summary.total_net, -18.76);
  assert.equal(resultado.envelope.p_content.summary.total_conference, 999.99);
});

test("951.287: custos entram na composição do total líquido", async () => {
  const nota = fixture.criarNota();
  nota.resumo.r.total_custos = "3,00";
  nota.resumo.r.total_liquido = "19,00";
  nota.total_liquido = -1900;
  const resultado = await preparar({ nota: nota });
  assert.equal(resultado.totais.total_costs, 300);
  assert.equal(resultado.totais.total_net, -1900);
  assert.equal(resultado.envelope.p_content.summary.total_costs, 3);
  assert.equal(resultado.envelope.p_content.summary.total_net, -19);
});

test("951.287: D/C invertido no valor dos negócios bloqueia", async () => {
  const nota = fixture.criarNota();
  nota.resumo.dc.valor_negocios_dc = "C";
  await assert.rejects(
    preparar({ nota: nota }),
    (erro) => erro.codigo === "TOTAL_DIVERGENTE" &&
      erro.campo === "summary.valor_negocios"
  );
});

test("951.287: D/C invertido no total líquido bloqueia", async () => {
  const nota = fixture.criarNota();
  nota.resumo.dc.total_liquido_dc = "C";
  nota.total_liquido = 1876;
  await assert.rejects(
    preparar({ nota: nota }),
    (erro) => erro.codigo === "TOTAL_DIVERGENTE" &&
      erro.campo === "summary.total_net"
  );
});

test("DAY TRADE só é convertido na cópia remota; modalidade explícita é preservada", () => {
  const nota = fixture.criarNota();
  nota.linhas[0].modalidade = "common";
  const preparada = preparacao.prepararNotaRemota(nota);
  assert.equal(nota.linhas[0].modalidade, "common");
  assert.equal(preparada.nota.linhas[0].modalidade, "common");
  assert.equal(preparada.nota.linhas[1].modalidade, "day_trade");
  assert.equal(preparada.conversoes.length, 3);
  assert.equal(preparada.conversoes[0].line_number, 2);

  const semTipo = fixture.criarNota();
  semTipo.linhas[0].tipo = "COMUM";
  assert.throws(
    () => preparacao.prepararNotaRemota(semTipo),
    (erro) => erro.codigo === "MODALIDADE_AUSENTE"
  );
});

test("catálogo: ambiguidade, ausência e divergência bloqueiam a preparação", async () => {
  const duplicado = fixture.INSTRUMENTOS.concat([{
    id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    ticker: "WDO F27",
    asset_category: "futuro_dolar",
    expiry_date: "2027-01-04"
  }]);
  await assert.rejects(
    resolver({ instrumentos: duplicado }),
    (erro) => erro.codigo === "CATALOGO_AMBIGUO"
  );
  await assert.rejects(
    resolver({ instrumentos: [fixture.INSTRUMENTOS[0]] }),
    (erro) => erro.codigo === "INSTRUMENTO_AUSENTE"
  );
  await assert.rejects(
    resolver({ conta: Object.assign({}, fixture.CONTA, {
      broker_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
    }) }),
    (erro) => erro.codigo === "CATALOGO_DIVERGENTE"
  );
});

test("preparação rejeita envelope divergente em vez de exibi-lo como válido", async () => {
  const base = await resolver();
  const nota = fixture.criarNota();
  const notaRemota = preparacao.prepararNotaRemota(nota).nota;
  const envelope = rpc.prepararEnvelopeFiscal({
    nota: notaRemota,
    brokerId: base.resultado.broker.id,
    accountId: base.resultado.conta.id,
    irrfVazioComoZero: true
  });
  const adulterado = JSON.parse(JSON.stringify(envelope));
  adulterado.p_content.summary.total_net = -18.75;
  assert.throws(
    () => preparacao.prepararPrevia({
      nota: nota,
      broker: base.resultado.broker,
      conta: base.resultado.conta,
      instrumentos: base.resultado.instrumentos,
      irrfVazioComoZero: true,
      rpc: { prepararEnvelopeFiscal: () => adulterado }
    }),
    (erro) => {
      assert.equal(erro.codigo, "ENVELOPE_DIVERGENTE");
      const total = erro.validacoes.find((item) => item.campo === "summary.total_net");
      assert.equal(total.ok, false);
      return true;
    }
  );
});

test("nenhuma chamada à rede ou à RPC é feita na preparação", async () => {
  const fetchOriginal = global.fetch;
  let fetchChamado = 0;
  global.fetch = function () {
    fetchChamado++;
    throw new Error("fetch proibido na preparação");
  };
  try {
    const resultado = await preparar();
    assert.equal(resultado.envelope.p_content.summary.total_net, -18.76);
    assert.equal(fetchChamado, 0);
  } finally {
    global.fetch = fetchOriginal;
  }
});

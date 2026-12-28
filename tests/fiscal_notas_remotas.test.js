"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const webcrypto = require("node:crypto").webcrypto;

const RAIZ = path.resolve(__dirname, "..");
const SITE = path.join(RAIZ, "site-fiscal");
const Notas = require(path.join(SITE, "fiscal-notas-remotas.js"));
const Creditos = require(path.join(SITE, "fiscal-creditos-remotos.js"));
const Dados = require(path.join(SITE, "fiscal-dados-remotos.js"));
const AdaptadorApuracao = require(path.join(SITE, "fiscal-apuracao-adaptador.js"));
const AUTH_SOURCE = fs.readFileSync(path.join(SITE, "auth.js"), "utf8");

const OWNER = "26cc9311-870e-4688-a3b6-6382ca0d9c12";
const OTHER = "11111111-1111-4111-8111-111111111111";
const BROKER = "22222222-2222-4222-8222-222222222222";
const ID_V1 = "33333333-3333-4333-8333-333333333333";
const ID_V2 = "44444444-4444-4444-8444-444444444444";
const ID_V3 = "55555555-5555-4555-8555-555555555555";
const LINE_V2 = "66666666-6666-4666-8666-666666666666";
const LINE_V3 = "77777777-7777-4777-8777-777777777777";
const TRADE_V1 = "88888888-8888-4888-8888-888888888888";
const TRADE_V2 = "99999999-9999-4999-8999-999999999999";
const TRADE_V3 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ACCOUNT_CLEAR = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const INST_WIN = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const INST_PETR = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const INST_VALE = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const INST_OPTION = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const INSTRUMENTS = [
  { id: INST_WIN, ticker: "WINFUT", asset_category: "futuro_indice", expiry_date: null },
  { id: INST_PETR, ticker: "PETR4", asset_category: "acao", expiry_date: null },
  { id: INST_VALE, ticker: "VALE3", asset_category: "acao", expiry_date: null },
  { id: INST_OPTION, ticker: "PETRC27", asset_category: "opcao", expiry_date: null }
];
const TS = "2026-12-16T19:26:46.932Z";

function clone(v) { return JSON.parse(JSON.stringify(v)); }

function linhaV1(overrides) {
  return Object.assign({
    direction: "D",
    fees: "1.00",
    gross_value: "100.00",
    irrf: "0.00",
    line_number: 1,
    modality: "day_trade",
    price: "50.00",
    quantity: 1,
    side: "compra",
    ticker: "WINFUT"
  }, overrides || {});
}

function linhaV2(overrides) {
  return Object.assign({
    client_line_id: LINE_V2,
    direction: "C",
    fees: "2.00",
    gross_value: "200.00",
    irrf: "0.00",
    line_number: 1,
    modality: "comum",
    price: "20.00",
    quantity: 10,
    side: "venda",
    ticker: "PETR4"
  }, overrides || {});
}

function linhaV3(overrides) {
  return Object.assign({
    client_line_id: LINE_V3,
    direction: "D",
    executed_at: null,
    execution_time_status: "nao_informada",
    gross_value: "100.00",
    line_lineage_id: OWNER,
    line_number: 1,
    lot_type: "padrao",
    market: "a_vista",
    modality_original: "comum",
    operational_strategy: "swing_trade",
    position_group_key: null,
    price: "50.00",
    quantity: 2,
    side: "compra",
    supersedes_line_id: null,
    tax_modality: "comum",
    ticker: "VALE3"
  }, overrides || {});
}

function notaV1Row(overrides) {
  const content = {
    schema: "fiscal-nota-v1",
    header: {
      account_id: null,
      broker_id: BROKER,
      mode: "day_trade_futuros",
      note_number: "951.287",
      note_sheet: 1,
      trade_date: "2026-12-14"
    },
    lines: [linhaV1()],
    summary: {
      gross_value: "100.00",
      irrf: "0.00",
      irrf_day_trade: "1.00",
      total_conference: "99.00",
      total_costs: "1.00",
      total_net: "99.00"
    }
  };
  return Object.assign({
    id: ID_V1,
    owner_id: OWNER,
    mode: "day_trade_futuros",
    note_number: "951.287",
    note_sheet: 1,
    trade_date: "2026-12-14",
    source: "manual",
    status: "lancada",
    version: 1,
    supersedes_id: null,
    gross_value: "100.00",
    total_costs: "1.00",
    total_net: "99.00",
    irrf: "0.00",
    irrf_day_trade: "1.00",
    total_conference: "99.00",
    total_purchases: null,
    total_sales: null,
    account_label_snapshot: "Clear",
    content: content,
    content_sha256: "a".repeat(64),
    created_at: TS,
    updated_at: TS
  }, overrides || {});
}

function notaV2Row(overrides) {
  const content = {
    schema: "fiscal-nota-v2",
    header: {
      account_id: null,
      broker_id: BROKER,
      mode: "acoes_a_vista",
      note_number: "123.456",
      note_sheet: 1,
      trade_date: "2026-12-15"
    },
    lines: [linhaV2()],
    summary: {
      gross_value: "200.00",
      irrf: "0.00",
      irrf_day_trade: "0.00",
      total_conference: "198.00",
      total_costs: "2.00",
      total_net: "198.00"
    }
  };
  return Object.assign({
    id: ID_V2,
    owner_id: OWNER,
    mode: "acoes_a_vista",
    note_number: "123.456",
    note_sheet: 1,
    trade_date: "2026-12-15",
    source: "manual",
    status: "lancada",
    version: 1,
    supersedes_id: null,
    gross_value: "200.00",
    total_costs: "2.00",
    total_net: "198.00",
    irrf: "0.00",
    irrf_day_trade: "0.00",
    total_conference: "198.00",
    total_purchases: null,
    total_sales: null,
    account_label_snapshot: "XP",
    content: content,
    content_sha256: "b".repeat(64),
    created_at: TS,
    updated_at: TS
  }, overrides || {});
}

function notaV3Row(overrides) {
  const content = {
    schema: "fiscal-nota-v3",
    header: {
      account_id: null,
      account_label: "Clear",
      broker_id: BROKER,
      irrf_section_status: "nao_verificada",
      market: "a_vista",
      mode: "acoes_a_vista",
      note_lineage_id: OWNER,
      note_number: "789.012",
      note_sheet: 1,
      source: "manual",
      source_import_id: null,
      trade_date: "2026-12-16"
    },
    lines: [linhaV3()],
    summary: {
      gross_value: "100.00",
      total_conference: "100.00",
      total_costs: "0.50",
      total_net: "99.50",
      total_purchases: "100.00",
      total_sales: "0.00"
    }
  };
  return Object.assign({
    id: ID_V3,
    owner_id: OWNER,
    mode: "acoes_a_vista",
    note_number: "789.012",
    note_sheet: 1,
    trade_date: "2026-12-16",
    source: "manual",
    status: "lancada",
    version: 1,
    supersedes_id: null,
    gross_value: "100.00",
    total_costs: "0.50",
    total_net: "99.50",
    total_conference: "100.00",
    total_purchases: "100.00",
    total_sales: "0.00",
    account_label_snapshot: "Clear",
    content: content,
    content_sha256: "c".repeat(64),
    created_at: TS,
    updated_at: TS
  }, overrides || {});
}

function tradeV1(overrides) {
  return Object.assign({
    id: TRADE_V1,
    owner_id: OWNER,
    note_id: ID_V1,
    line_number: 1,
    client_line_id: null,
    account_id: null,
    instrument_id: INST_WIN,
    executed_at: "2026-12-14T10:00:00-03:00",
    market: "futuro",
    trade_date: "2026-12-14",
    side: "compra",
    direction: "D",
    quantity: 1,
    price: "50.00",
    gross_value: "100.00",
    fees: "1.00",
    modality: "day_trade",
    tax_modality: "day_trade",
    operational_strategy: "swing_trade",
    execution_time_status: "nao_informada"
  }, overrides || {});
}

function tradeV2(overrides) {
  return Object.assign({
    id: TRADE_V2,
    owner_id: OWNER,
    note_id: ID_V2,
    line_number: 1,
    client_line_id: LINE_V2,
    account_id: null,
    instrument_id: INST_PETR,
    executed_at: "2026-12-15T11:00:00-03:00",
    market: "a_vista",
    trade_date: "2026-12-15",
    side: "venda",
    direction: "C",
    quantity: 10,
    price: "20.00",
    gross_value: "200.00",
    fees: "2.00",
    modality: "comum",
    tax_modality: "comum",
    operational_strategy: "outra",
    execution_time_status: "nao_informada"
  }, overrides || {});
}

function tradeV3(overrides) {
  return Object.assign({
    id: TRADE_V3,
    owner_id: OWNER,
    note_id: ID_V3,
    line_number: 1,
    client_line_id: LINE_V3,
    account_id: null,
    instrument_id: INST_VALE,
    executed_at: "2026-12-16T12:00:00-03:00",
    market: "a_vista",
    trade_date: "2026-12-16",
    side: "compra",
    direction: "D",
    quantity: 2,
    price: "50.00",
    gross_value: "100.00",
    fees: "0.50",
    modality: "comum",
    tax_modality: "comum",
    operational_strategy: "swing_trade",
    execution_time_status: "nao_informada"
  }, overrides || {});
}

test("mapeia notas remotas v1, v2 e v3 e trades para notas locais validas", () => {
  const mapeado = Notas.mapearRespostaNotas({
    owner: OWNER,
    notes: [notaV1Row(), notaV2Row(), notaV3Row()],
    trades: [tradeV1(), tradeV2(), tradeV3()]
  }, OWNER);
  assert.equal(mapeado.notas.length, 3);
  assert.equal(mapeado.operacoes.notas, 3);
  assert.equal(mapeado.operacoes.trades, 3);
  assert.equal(mapeado.operacoes.vinculadas, 3);
  assert.equal(mapeado.operacoes.semNota, 0);

  const porId = Object.fromEntries(mapeado.notas.map((n) => [n.id, n]));
  const n1 = porId[ID_V1];
  assert.equal(n1.modo, "day_trade_futuros");
  assert.equal(n1.total_liquido, 9900);
  assert.equal(n1.total_conferencia, 9900);
  assert.equal(n1.linhas[0].tipo, "DAY TRADE");
  assert.equal(n1.linhas[0].modalidade, "day_trade");
  assert.equal(n1.linhas[0].valor, 10000);
  assert.equal(n1.linhas[0].dc, "D");
  assert.equal(n1.linhas[0].valor_signed, -10000);
  assert.equal(n1.linhas[0].taxa, 100);
  assert.equal(n1.linhas[0].tax_modality, "day_trade");
  assert.equal(n1.linhas[0].market, "futuro");
  assert.equal(n1.classification_schema, "fiscal-note-classification-v1");
  assert.equal(n1.market, "futuros");
  assert.equal(n1.entry_model, "futuros_v1");

  const n2 = porId[ID_V2];
  assert.equal(n2.modo, "acoes_a_vista");
  assert.equal(n2.corretora, "XP");
  assert.equal(n2.linhas[0].id, LINE_V2);
  assert.equal(n2.linhas[0].lado, "V");
  assert.equal(n2.linhas[0].dc, "C");
  assert.equal(n2.linhas[0].modalidade, "common");
  assert.equal(n2.linhas[0].operational_strategy, "outra");
  assert.equal(n2.total_liquido, 19800);
  assert.equal(n2.total_conferencia, 19800);
  assert.equal(n2.market, "a_vista");
  assert.equal(n2.entry_model, "acoes_a_vista_v1");

  const n3 = porId[ID_V3];
  assert.equal(n3.modo, "acoes_a_vista");
  assert.equal(n3.corretora, "Clear");
  assert.equal(n3.linhas[0].id, LINE_V3);
  assert.equal(n3.linhas[0].modalidade, "common");
  assert.equal(n3.linhas[0].taxa, 50);
  assert.equal(n3.linhas[0].market, "a_vista");
  assert.equal(n3.linhas[0].operational_strategy, "swing_trade");
  assert.equal(n3.linhas[0].valor_signed, -10000);
  assert.equal(n3.total_liquido, 9950);
  assert.equal(n3.total_conferencia, 10000);
  assert.equal(n3.resumo.dc.total_liquido_dc, "C");
});

test("mapeia e confere mercado de Opções da linha V3, separado do padrão do documento", () => {
  const row = notaV3Row();
  row.content.lines[0].market = "opcoes";
  row.content.lines[0].ticker = "PETRC27";
  const trade = tradeV3({
    market: "opcoes",
    instrument_id: INST_OPTION
  });
  const mapeado = Notas.mapearRespostaNotas({
    owner: OWNER,
    notes: [row],
    trades: [trade],
    instruments: INSTRUMENTS
  }, OWNER);
  assert.equal(mapeado.notas.length, 1);
  assert.equal(mapeado.notas[0].market, "a_vista");
  assert.equal(mapeado.notas[0].linhas[0].market, "opcoes");
  assert.equal(mapeado.notas[0].linhas[0].mercadoria, "PETRC27");
});

const Classificacao = require(path.join(SITE, "fiscal-nota-classificacao.js"));

function criarContextoIndexReal() {
  const elementos = new Map();
  const armazenamento = new Map();
  function elemento(id) {
    return {
      id: id || "", value: "", textContent: "", innerHTML: "", hidden: false,
      disabled: false, className: "", checked: false, children: [],
      listeners: Object.create(null), attributes: Object.create(null),
      dataset: Object.create(null), style: Object.create(null),
      addEventListener: function (t, cb) { this.listeners[t] = cb; },
      setAttribute: function (n, v) { this.attributes[n] = v; },
      appendChild: function (f) { this.children.push(f); return f; },
      removeChild: function () {}, focus: function () {}, click: function () {},
      remove: function () {}, querySelector: function () { return null; },
      querySelectorAll: function () { return []; }
    };
  }
  function obterElemento(id) {
    if (!elementos.has(id)) elementos.set(id, elemento(id));
    return elementos.get(id);
  }
  let localStorageWrites = 0;
  const documento = {
    baseURI: "file:///site-fiscal/index.html",
    addEventListener: function () {},
    querySelector: function (selector) {
      if (selector === "#tLinhas tbody") return obterElemento("tLinhas_tbody");
      if (selector === "#tLinhasAcoes tbody") return obterElemento("tLinhasAcoes_tbody");
      if (selector === "#tNotas tbody") return obterElemento("tNotas_tbody");
      if (selector === "#tLotes tbody") return obterElemento("tLotes_tbody");
      if (selector === "#tConferencias tbody") return obterElemento("tConferencias_tbody");
      return null;
    },
    querySelectorAll: function () { return []; },
    getElementById: obterElemento,
    createElement: function (tag) { return elemento(tag); }
  };
  const contexto = {
    console, FiscalNotaClassificacao: Classificacao, document: documento,
    localStorage: {
      getItem: function (k) { return armazenamento.has(k) ? armazenamento.get(k) : null; },
      setItem: function (k, v) { localStorageWrites += 1; armazenamento.set(k, String(v)); },
      removeItem: function (k) { armazenamento.delete(k); }
    },
    FiscalAuth: {
      isReady: function () { return true; },
      isAuthenticated: function () { return true; },
      getUserId: function () { return OWNER; },
      whenReady: function () { return Promise.resolve(); },
      onAuthChange: function () { return function () {}; }
    },
    crypto: { randomUUID: function () { return "00000000-0000-4000-8000-" + String(Math.floor(Math.random() * 1e12)).padStart(12, "0"); } },
    Blob: class { constructor(parts) { this.parts = parts || []; } },
    URL: { createObjectURL: function () { return "blob:teste"; }, revokeObjectURL: function () {} },
    FileReader: class { readAsText() {} },
    Date, Math, JSON, Number, String, Array, Object, RegExp, parseInt,
    isNaN: Number.isNaN, isFinite, alert: function () {}, confirm: function () { return true; },
    setTimeout: function () {}, clearTimeout: function () {},
    TextEncoder, Uint8Array
  };
  contexto.window = contexto;
  contexto.globalThis = contexto;
  contexto.__FISCAL_TESTE_LOCAL__ = true;
  contexto.__localStorageWrites = function () { return localStorageWrites; };
  vm.createContext(contexto);
  const html = fs.readFileSync(path.join(SITE, "index.html"), "utf8");
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  vm.runInContext(scripts[scripts.length - 1], contexto, { filename: "index-inline.js" });
  return contexto;
}

test("notas mapeadas v1/v2/v3 passam validarNota real do index e da classificacao", () => {
  const mapeado = Notas.mapearRespostaNotas({
    owner: OWNER,
    notes: [notaV1Row(), notaV2Row(), notaV3Row()],
    trades: [tradeV1(), tradeV2(), tradeV3()]
  }, OWNER);
  for (const nota of mapeado.notas) {
    assert.doesNotThrow(() => Classificacao.validarNota(clone(nota)));
  }
  const contexto = criarContextoIndexReal();
  const validadas = vm.runInContext(
    "(" + JSON.stringify(mapeado.notas) + ").map(function (n) { return validarNota(n); })",
    contexto
  );
  assert.equal(validadas.length, 3);
  assert.equal(validadas[0].modo, "day_trade_futuros");
  assert.equal(validadas[0].market, "futuros");
  assert.equal(validadas[1].market, "a_vista");
  assert.equal(validadas[2].entry_model, "acoes_a_vista_v1");
  // As notas mapeadas ficam no estado em memória desta execução; não há
  // persistência do cadastro fiscal no localStorage.
  vm.runInContext(
    "fiscalOwnerAtual = " + JSON.stringify(OWNER) + ";" +
    "state.notas = (" + JSON.stringify(mapeado.notas) + ").map(validarNota);",
    contexto
  );
  assert.equal(vm.runInContext("save()", contexto), true);
  assert.equal(vm.runInContext("state.notas.map(validarNota).length", contexto), 3);
  assert.equal(vm.runInContext("localStorage.getItem(fiscalStorageKey())", contexto), null);
  assert.equal(vm.runInContext("__localStorageWrites()", contexto), 0);
});

function notaV2CompraVenda() {
  const LINE_2 = "67676767-6767-4767-8767-676767676767";
  const linha1 = linhaV2({
    client_line_id: LINE_V2, direction: "D", side: "compra",
    quantity: 1000, price: "20.00", gross_value: "20000.00",
    fees: "0.00", modality: "comum", line_number: 1, ticker: "PETR4"
  });
  const linha2 = linhaV2({
    client_line_id: LINE_2, direction: "C", side: "venda",
    quantity: 1000, price: "30.00", gross_value: "30000.00",
    fees: "0.00", modality: "comum", line_number: 2, ticker: "PETR4"
  });
  const content = {
    schema: "fiscal-nota-v2",
    header: {
      account_id: null, broker_id: BROKER, mode: "acoes_a_vista",
      note_number: "123.456", note_sheet: 1, trade_date: "2026-12-15"
    },
    lines: [linha1, linha2],
    summary: {
      gross_value: "50000.00", irrf: "0.00", irrf_day_trade: "0.00",
      total_conference: "50000.00", total_costs: "0.00", total_net: "50000.00"
    }
  };
  const row = notaV2Row({
    content: content, gross_value: "50000.00", total_costs: "0.00",
    total_net: "50000.00", total_conference: "50000.00",
    irrf: "0.00", irrf_day_trade: "0.00"
  });
  const trades = [
    tradeV2({
      line_number: 1, client_line_id: LINE_V2, direction: "D", side: "compra",
      quantity: 1000, price: "20.00", gross_value: "20000.00", fees: "0.00",
      modality: "comum", tax_modality: "comum"
    }),
    tradeV2({
      id: "abababab-abab-4bab-8bab-abababababab", line_number: 2,
      client_line_id: LINE_2, direction: "C", side: "venda",
      quantity: 1000, price: "30.00", gross_value: "30000.00", fees: "0.00",
      modality: "comum", tax_modality: "comum"
    })
  ];
  return { row, trades };
}

function notaV1PrejuizoIrrf() {
  const base = notaV1Row();
  const linha = Object.assign({}, base.content.lines[0], { gross_value: "50.00" });
  const content = Object.assign({}, base.content, {
    lines: [linha],
    summary: {
      gross_value: "50.00", irrf: "0.00", irrf_day_trade: "1.00",
      total_conference: "-5.00", total_costs: "55.00", total_net: "-5.00"
    }
  });
  return notaV1Row({
    content: content, gross_value: "50.00", total_costs: "55.00",
    total_net: "-5.00", total_conference: "-5.00",
    irrf: "0.00", irrf_day_trade: "1.00"
  });
}

test("calculos por modalidade: Day Trade e comum separados, saldos consolidados nao viram lotes, IRRF nao abate prejuizo", () => {
  const combinada = notaV2CompraVenda();
  const mapeado = Notas.mapearRespostaNotas({
    owner: OWNER,
    notes: [notaV1Row(), combinada.row],
    trades: [tradeV1(), combinada.trades[0], combinada.trades[1]]
  }, OWNER);
  const contexto = criarContextoIndexReal();
  const abertura = {
    id: "c7e79d65-f535-48b7-8ebe-dfba5844f0c0", valor: 3158937,
    data_base: "31/12/2025", inicio_utilizacao: "2026-01",
    ano_calendario: 2025, exercicio: 2026, modalidade: "day_trade",
    referencia: "Saldo homologado", observacao: "Observacao preservada",
    responsavel: "Contador", evidencias: ["evidencia-1"],
    status: "homologado", homologacao: null, created_at: TS
  };
  const aberturaComum = {
    id: "a36ef99d-4ba3-4481-a1a5-64c2d59296a0", valor: 70646,
    data_base: "31/12/2025", inicio_utilizacao: "2026-01",
    ano_calendario: 2025, exercicio: 2026, modalidade: "comum",
    referencia: "Saldo homologado", observacao: "Observacao comum preservada",
    responsavel: "Contador", evidencias: ["evidencia-2"],
    status: "homologado", homologacao: null, created_at: TS
  };
  const conferencias = {};
  const meses = ["2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06",
    "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"];
  for (const mes of meses) {
    conferencias[mes] = { status: "sem_operacoes", at: TS, who: "Alexandre", note: "" };
  }
  const estado = {
    schema: "fiscal-site-v1", notas: mapeado.notas, lotes: [],
    abertura: abertura, abertura_comum: aberturaComum,
    conferencias: conferencias, comp: { comum_acum: 0 }, audit: []
  };
  vm.runInContext(
    "fiscalOwnerAtual = " + JSON.stringify(OWNER) + ";" +
    "var __estado = " + JSON.stringify(estado) + ";" +
    "__estado.notas = __estado.notas.map(validarNota);" +
    "state = __estado;",
    contexto
  );
  const r = vm.runInContext("calcularApuracao('2026-12')", contexto);
  // Day Trade positivo de 99,00 com IRRF Day Trade separado de 0,99.
  assert.equal(r.resDt, 9900);
  assert.equal(r.irrfDt, 99);
  // Comum: compra 1000 a 20,00 e venda a 30,00 => ganho 10.000,00, vendas 30.000,00.
  assert.equal(r.comSim.ganho, 1000000);
  assert.equal(r.comSim.vendas, 3000000);
  assert.equal(r.temComum, true);
  assert.equal(r.tributavel, true);
  // Saldo de abertura comum (706,46) abate a base comum, sem virar lote.
  assert.equal(r.comSim.saldo_abertura_inicial, 70646);
  assert.equal(r.comSim.saldo_abertura, 0);
  assert.equal(r.baseComum, 1000000 - 70646);
  assert.equal(r.impostoComum, Math.floor((1000000 - 70646) * 0.15 + 0.5));
  // Saldo de abertura Day Trade (31.589,37) permanece no estado e nao vira lote.
  assert.equal(r.sim.saldosIni.abertura, 3158937);
  assert.equal(vm.runInContext("state.lotes.length", contexto), 0);
  assert.equal(vm.runInContext("state.abertura.status", contexto), "homologado");
  assert.equal(vm.runInContext("state.abertura.observacao", contexto), "Observacao preservada");
  assert.equal(vm.runInContext("state.abertura_comum.status", contexto), "homologado");
  assert.equal(vm.runInContext("state.abertura_comum.observacao", contexto), "Observacao comum preservada");
  assert.equal(vm.runInContext("JSON.stringify(state.abertura)", contexto), JSON.stringify(abertura));
  assert.equal(vm.runInContext("JSON.stringify(state.abertura_comum)", contexto), JSON.stringify(aberturaComum));
  // 11 competencias sem_operacoes; dezembro pendente nao e apuracao tributaria.
  assert.equal(vm.runInContext("Object.keys(state.conferencias).length", contexto), 11);
  assert.equal(vm.runInContext("statusConferencia('2026-12')", contexto), "pendente");
  assert.deepEqual(JSON.parse(JSON.stringify(r.mesesAnterioresPendentes)), []);
  assert.equal(r.resultadoProvisorio, false);
  const novembro = vm.runInContext("calcularApuracao('2026-11')", contexto);
  assert.equal(novembro.resDt, 0);
  assert.equal(novembro.temDarf, false);
  assert.equal(vm.runInContext("statusConferencia('2026-11')", contexto), "sem_operacoes");
  // Competencia sem conferencia anterior vira pendente, sem bloquear as demais.
  vm.runInContext("delete state.conferencias['2026-07']", contexto);
  const r2 = vm.runInContext("calcularApuracao('2026-12')", contexto);
  assert.deepEqual(JSON.parse(JSON.stringify(r2.mesesAnterioresPendentes)), ["2026-07"]);
  assert.equal(r2.resultadoProvisorio, true);

  // IRRF Day Trade positivo nao reduz prejuizo: prejuizo de 5,00 permanece 5,00.
  const prejuizo = Notas.mapearRespostaNotas({
    owner: OWNER, notes: [notaV1PrejuizoIrrf()],
    trades: [tradeV1({ gross_value: "50.00" })]
  }, OWNER).notas;
  const ctx2 = criarContextoIndexReal();
  const estado2 = {
    schema: "fiscal-site-v1", notas: prejuizo, lotes: [],
    abertura: abertura, abertura_comum: aberturaComum,
    conferencias: conferencias, comp: { comum_acum: 0 }, audit: []
  };
  vm.runInContext(
    "fiscalOwnerAtual = " + JSON.stringify(OWNER) + ";" +
    "var __estado2 = " + JSON.stringify(estado2) + ";" +
    "__estado2.notas = __estado2.notas.map(validarNota);" +
    "state = __estado2;",
    ctx2
  );
  const r3 = vm.runInContext("calcularApuracao('2026-12')", ctx2);
  assert.equal(r3.resDt, -500);
  assert.equal(r3.positivo, 0);
  assert.equal(r3.irrfDt, 0);
  assert.equal(r3.darfDt, 0);
  assert.equal(r3.sim.pool, 500);
  assert.equal(r3.comSim.ganho, 0);
  // D/C negativo no total liquido permanece negativo no estado local.
  assert.equal(prejuizo[0].total_liquido, -500);
  assert.equal(prejuizo[0].linhas[0].dc, "D");
  assert.equal(prejuizo[0].linhas[0].valor_signed, -5000);
});

test("mapeamento rejeita owner divergente, schema desconhecido, linha inconsistente e resposta vazia", () => {
  assert.throws(() => Notas.mapearRespostaNotas({
    owner: OWNER,
    notes: [notaV1Row({ owner_id: OTHER })],
    trades: [tradeV1()]
  }, OWNER), (e) => e.codigo === "NOTAS_REMOTAS_OWNER");

  assert.throws(() => Notas.mapearRespostaNotas({
    owner: OWNER,
    notes: [notaV1Row()],
    trades: [tradeV1({ owner_id: OTHER })]
  }, OWNER), (e) => e.codigo === "NOTAS_REMOTAS_OWNER");

  assert.throws(() => Notas.mapearRespostaNotas({
    owner: OWNER,
    notes: [notaV1Row({ content: { schema: "desconhecido" } })],
    trades: []
  }, OWNER), (e) => e.codigo === "NOTAS_REMOTAS_INVALIDAS");

  assert.throws(() => Notas.mapearRespostaNotas({
    owner: OWNER,
    notes: [notaV1Row()],
    trades: [tradeV1({ gross_value: "101.00" })]
  }, OWNER), (e) => e.codigo === "NOTAS_REMOTAS_INCONSISTENTES");

  assert.throws(() => Notas.mapearRespostaNotas({
    owner: OWNER,
    notes: [notaV1Row()],
    trades: [tradeV1(), tradeV1({ id: TRADE_V2 })]
  }, OWNER), (e) => e.codigo === "NOTAS_REMOTAS_INVALIDAS");

  assert.throws(() => Notas.mapearRespostaNotas(null, OWNER),
    (e) => e.codigo === "NOTAS_REMOTAS_INVALIDAS");

  assert.throws(() => Notas.mapearRespostaNotas({
    owner: OTHER,
    notes: [],
    trades: []
  }, OWNER), (e) => e.codigo === "NOTAS_REMOTAS_OWNER");
});

test("reconciliacao por dados de negocio preserva 5 locais e adiciona apenas as 7 exclusivas, idempotente", () => {
  const remotas = [];
  const locais = [];
  for (let i = 0; i < 5; i++) {
    const id = "00000000-0000-4000-8000-" + String(i + 1).padStart(12, "0");
    const row = notaV1Row({
      id,
      note_number: "900." + String(100 + i),
      trade_date: "2026-12-0" + (i + 1),
      content: Object.assign({}, notaV1Row().content, {
        header: Object.assign({}, notaV1Row().content.header, {
          note_number: "900." + String(100 + i),
          trade_date: "2026-12-0" + (i + 1)
        })
      })
    });
    remotas.push(Notas.mapearRespostaNotas({
      owner: OWNER, notes: [row], trades: [tradeV1({
        note_id: id,
        client_line_id: null
      })]
    }, OWNER).notas[0]);
    locais.push({
      id: "local-" + i,
      modo: remotas[i].modo,
      nr_nota: remotas[i].nr_nota,
      data_pregao: remotas[i].data_pregao,
      corretora: "Clear Corretora",
      total_liquido: remotas[i].total_liquido,
      linhas: clone(remotas[i].linhas)
    });
  }
  for (let i = 5; i < 12; i++) {
    const id = "00000000-0000-4000-8000-" + String(i + 1).padStart(12, "0");
    const row = notaV2Row({
      id,
      note_number: "800." + String(100 + i),
      trade_date: "2026-11-" + String(i - 4).padStart(2, "0"),
      content: Object.assign({}, notaV2Row().content, {
        header: Object.assign({}, notaV2Row().content.header, {
          note_number: "800." + String(100 + i),
          trade_date: "2026-11-" + String(i - 4).padStart(2, "0")
        })
      })
    });
    remotas.push(Notas.mapearRespostaNotas({
      owner: OWNER, notes: [row], trades: [tradeV2({
        id: "00000000-0000-4000-8000-" + String(i + 100).padStart(12, "0"),
        note_id: id,
        client_line_id: LINE_V2
      })]
    }, OWNER).notas[0]);
  }
  assert.equal(remotas.length, 12);

  const primeira = Notas.reconciliarNotasLocais(locais, remotas);
  assert.equal(primeira.preservadas, 5);
  assert.equal(primeira.adicionadas.length, 7);
  assert.equal(primeira.notas.length, 12);
  for (let i = 0; i < 5; i++) {
    assert.equal(primeira.notas[i].id, "local-" + i);
  }

  const segunda = Notas.reconciliarNotasLocais(primeira.notas, remotas);
  assert.equal(segunda.preservadas, 12);
  assert.equal(segunda.adicionadas.length, 0);
  assert.equal(segunda.notas.length, 12);
  assert.equal(new Set(segunda.notas.map((n) => n.id)).size, 12);
});

test("reconciliacao nao casa apenas por UUID: modalidade divergente e UUID com negocio divergente sao preservados", () => {
  const remota = Notas.mapearRespostaNotas({
    owner: OWNER,
    notes: [notaV2Row()],
    trades: [tradeV2()]
  }, OWNER).notas[0];
  assert.equal(remota.modo, "acoes_a_vista");

  const mesmaDataOutraModalidade = {
    id: "local-day-trade",
    modo: "day_trade_futuros",
    nr_nota: remota.nr_nota,
    data_pregao: remota.data_pregao,
    corretora: remota.corretora,
    total_liquido: remota.total_liquido,
    linhas: clone(remota.linhas)
  };
  const r1 = Notas.reconciliarNotasLocais([mesmaDataOutraModalidade], [remota]);
  assert.equal(r1.preservadas, 0);
  assert.equal(r1.adicionadas.length, 1);
  assert.equal(r1.notas.length, 2);

  const mesmoIdNegocioDivergente = {
    id: remota.id,
    modo: remota.modo,
    nr_nota: remota.nr_nota,
    data_pregao: remota.data_pregao,
    corretora: remota.corretora,
    total_liquido: remota.total_liquido + 1,
    linhas: clone(remota.linhas)
  };
  const r2 = Notas.reconciliarNotasLocais([mesmoIdNegocioDivergente], [remota]);
  assert.equal(r2.preservadas, 0);
  assert.equal(r2.adicionadas.length, 1);
  assert.equal(r2.notas.length, 2);
  assert.equal(r2.notas[0].total_liquido, remota.total_liquido + 1);

  assert.equal(Notas.corretoraCompativel("Clear Corretora", "Clear"), true);
  assert.equal(Notas.corretoraCompativel("XP", "XP Investimentos"), true);
  assert.equal(Notas.corretoraCompativel("Clear", "XP"), false);
  assert.equal(Notas.corretoraCompativel("", "Clear"), null);
});

/* --------------------------------------------------------------------------
 * Ponte auth.js: FiscalAuthNotas read-only, owner/RLS, limites e erro != vazio
 * ----------------------------------------------------------------------- */

function elemento() {
  return {
    value: "", textContent: "", innerHTML: "", hidden: false, disabled: false,
    className: "", children: [], listeners: Object.create(null),
    attributes: Object.create(null),
    addEventListener: function (tipo, cb) { this.listeners[tipo] = cb; },
    setAttribute: function (nome, valor) { this.attributes[nome] = valor; },
    getAttribute: function (nome) { return this.attributes[nome]; },
    removeAttribute: function (nome) { delete this.attributes[nome]; },
    appendChild: function (f) { this.children.push(f); return f; },
    click: function () {}, focus: function () {}, remove: function () {},
    querySelector: function () { return null; }
  };
}

function documentoFake() {
  const mapa = new Map();
  return {
    domReady: null,
    getElementById: function (id) {
      if (!mapa.has(id)) mapa.set(id, elemento());
      return mapa.get(id);
    },
    createElement: function () { return elemento(); },
    addEventListener: function (tipo, cb) {
      if (tipo === "DOMContentLoaded") this.domReady = cb;
    }
  };
}

function harnessAuth(opcoes) {
  const cfg = Object.assign({}, opcoes || {});
  const estado = {
    session: cfg.session !== undefined ? cfg.session : { user: { id: OWNER, email: "a@example.com" } },
    user: cfg.user !== undefined ? cfg.user : { id: OWNER, email: "a@example.com" },
    calls: [], fromHandler: cfg.fromHandler || null, authCallbacks: [], schemaCalls: []
  };
  function query(tabela) {
    const info = { tabela, operacao: "select", colunas: null, payload: null, filtros: [], limite: null, ordem: null };
    function executar() {
      estado.calls.push({
        tabela: info.tabela, operacao: info.operacao, colunas: info.colunas,
        filtros: info.filtros.slice(), limite: info.limite, ordem: info.ordem
      });
      if (estado.fromHandler) return Promise.resolve(estado.fromHandler({
        tabela: info.tabela, operacao: info.operacao, colunas: info.colunas,
        filtros: info.filtros.slice(), limite: info.limite, ordem: info.ordem
      }));
      return Promise.resolve({ data: [], error: null, status: 200 });
    }
    const q = {
      select: function (c) { info.colunas = c; return q; },
      insert: function (p) { info.operacao = "insert"; info.payload = p; return q; },
      update: function (p) { info.operacao = "update"; info.payload = p; return q; },
      eq: function (c, v) { info.filtros.push([c, v]); return q; },
      order: function (c, o) { info.ordem = { coluna: c, opcoes: o }; return q; },
      limit: function (n) { info.limite = n; return q; },
      single: function () { return executar(); },
      maybeSingle: function () { return executar(); },
      then: function (resolve, reject) { return executar().then(resolve, reject); }
    };
    return q;
  }
  const cliente = {
    auth: {
      getSession: function () { return Promise.resolve({ data: { session: estado.session }, error: null }); },
      getUser: function () { return Promise.resolve({ data: { user: estado.user }, error: null }); },
      signInWithPassword: function () { return Promise.resolve({ data: { user: estado.user, session: estado.session }, error: null }); },
      signOut: function () { estado.session = null; estado.user = null; return Promise.resolve({ error: null }); },
      onAuthStateChange: function (cb) { estado.authCallbacks.push(cb); return { data: { subscription: { unsubscribe: function () {} } } }; }
    },
    storage: { from: function () { return { upload: function () {}, remove: function () {} }; } },
    schema: function (nome) {
      estado.schemaCalls.push(nome);
      return {
        rpc: function () { return Promise.resolve({ data: null, error: null, status: 200 }); },
        from: function (tabela) { return query(tabela); }
      };
    }
  };
  const sdk = { createClient: function () { return cliente; } };
  const documento = documentoFake();
  const sessStore = new Map();
  const sessionStorage = {
    getItem: (k) => sessStore.has(k) ? sessStore.get(k) : null,
    setItem: (k, v) => sessStore.set(k, String(v)),
    removeItem: (k) => sessStore.delete(k)
  };
  const localStore = new Map();
  const localStorage = {
    getItem: (k) => localStore.has(k) ? localStore.get(k) : null,
    setItem: (k, v) => localStore.set(k, String(v)),
    removeItem: (k) => localStore.delete(k)
  };
  const contexto = {
    console: { log() {}, warn() {}, error() {} },
    document: documento,
    setTimeout, clearTimeout, Promise, crypto: webcrypto,
    Date, Math, JSON, Number, String, Array, Object, RegExp, Error, TypeError,
    Set, Map, isFinite, isNaN, parseInt, parseFloat,
    alert() {}, confirm() { return true; }, location: { reload() {} },
    URL, TextEncoder, sessionStorage, localStorage,
    fetch: function () { throw new Error("fetch proibido"); }
  };
  contexto.window = contexto;
  contexto.globalThis = contexto;
  contexto.self = contexto;
  contexto.FISCAL_CONFIG = {
    supabaseUrl: "https://example.supabase.co",
    supabasePublishableKey: "sb_publishable_teste_local"
  };
  contexto.supabase = sdk;
  vm.createContext(contexto);
  vm.runInContext(AUTH_SOURCE, contexto, { filename: "auth.js" });
  return {
    contexto, estado,
    FiscalAuthNotas: contexto.FiscalAuthNotas,
    iniciar: async function () {
      await documento.domReady();
      await contexto.FiscalAuth.whenReady();
    }
  };
}

test("ponte de notas completas: API congelada, leitura read-only com owner/limite e erro nao vira vazio", async () => {
  const h = harnessAuth({
    fromHandler: function (c) {
      if (c.tabela === "notes") return { data: [notaV1Row()], error: null, status: 200 };
      return { data: [tradeV1()], error: null, status: 200 };
    }
  });
  await h.iniciar();
  assert.equal(Object.isFrozen(h.FiscalAuthNotas), true);
  assert.deepEqual(Object.keys(h.FiscalAuthNotas).sort(),
    ["listarCustosCompletos", "listarGruposIRRF", "listarIRRF",
      "listarNotasCompletas", "listarRateiosCusto", "listarRevisoesCusto",
      "listarTradesCompletos"]);
  assert.equal(h.FiscalAuthNotas.client, undefined);
  assert.equal(h.FiscalAuthNotas.session, undefined);

  const notas = await h.FiscalAuthNotas.listarNotasCompletas({ expectedUserId: OWNER });
  const trades = await h.FiscalAuthNotas.listarTradesCompletos({ expectedUserId: OWNER });
  assert.equal(notas.error, null);
  assert.equal(notas.data.length, 1);
  assert.equal(trades.error, null);
  assert.equal(trades.data.length, 1);
  assert.equal(h.estado.schemaCalls[0], "fiscal");
  const leiturasNovas = [
    ["listarCustosCompletos", "note_cost_items", /\bamount_cents\b/],
    ["listarRevisoesCusto", "note_cost_item_reviews", /\btax_treatment\b/],
    ["listarRateiosCusto", "note_cost_allocations", /\ballocation_purpose\b/],
    ["listarIRRF", "note_irrf", /\bwithheld_value_cents\b/],
    ["listarGruposIRRF", "note_irrf_groups", /\bgroup_key\b/]
  ];
  for (const [funcao, tabela, coluna] of leiturasNovas) {
    const resposta = await h.FiscalAuthNotas[funcao]({ expectedUserId: OWNER });
    assert.equal(resposta.error, null);
    assert.equal(resposta.data.length, 1);
    const chamada = h.estado.calls.filter((c) => c.tabela === tabela).pop();
    assert.match(chamada.colunas, /\bowner_id\b/);
    assert.match(chamada.colunas, coluna);
    assert.deepEqual(chamada.filtros, [["owner_id", OWNER]]);
    assert.equal(chamada.limite, 10000);
  }
  const chamadaNotas = h.estado.calls.find((c) => c.tabela === "notes");
  const chamadaTrades = h.estado.calls.find((c) => c.tabela === "trades");
  assert.match(chamadaNotas.colunas, /\bowner_id\b/);
  assert.match(chamadaNotas.colunas, /\bcontent\b/);
  assert.match(chamadaTrades.colunas, /\bnote_id\b/);
  assert.match(chamadaTrades.colunas, /\bfees\b/);
  assert.deepEqual(chamadaNotas.filtros, [["owner_id", OWNER]]);
  assert.deepEqual(chamadaTrades.filtros, [["owner_id", OWNER]]);
  assert.equal(chamadaNotas.limite, 5000);
  assert.equal(chamadaTrades.limite, 5000);
  assert.equal(chamadaNotas.ordem.coluna, "trade_date");
  assert.equal(chamadaNotas.ordem.opcoes.ascending, true);

  const semSessao = harnessAuth({ session: null, user: null });
  await semSessao.iniciar();
  const r1 = await semSessao.FiscalAuthNotas.listarNotasCompletas({ expectedUserId: OWNER });
  assert.equal(r1.error.code, "PGRST301");
  assert.equal(semSessao.estado.calls.length, 0);

  const divergente = harnessAuth();
  await divergente.iniciar();
  const r2 = await divergente.FiscalAuthNotas.listarTradesCompletos({ expectedUserId: OTHER });
  assert.equal(r2.error.code, "42501");
  assert.equal(divergente.estado.calls.length, 0);

  const rede = harnessAuth({
    fromHandler: function () { return Promise.reject(new Error("offline")); }
  });
  await rede.iniciar();
  const r3 = await rede.FiscalAuthNotas.listarNotasCompletas({ expectedUserId: OWNER });
  assert.equal(r3.data, null);
  assert.equal(r3.error.code, "FISCAL_NOTAS_QUERY_FAILED");

  const nulo = harnessAuth({
    fromHandler: function () { return { data: null, error: null, status: 200 }; }
  });
  await nulo.iniciar();
  const r4 = await nulo.FiscalAuthNotas.listarTradesCompletos({ expectedUserId: OWNER });
  assert.equal(r4.data, null);
  assert.equal(r4.error.code, "FISCAL_TRADES_INDETERMINATE");

  const limite = harnessAuth({
    fromHandler: function () {
      return {
        data: Array.from({ length: 5000 }, function () { return notaV1Row(); }),
        error: null,
        status: 200
      };
    }
  });
  await limite.iniciar();
  const r5 = await limite.FiscalAuthNotas.listarNotasCompletas({ expectedUserId: OWNER });
  assert.equal(r5.data, null);
  assert.equal(r5.error.code, "FISCAL_NOTAS_INDETERMINATE");

  const ownerInvalido = harnessAuth({
    fromHandler: function () { return { data: [notaV1Row({ owner_id: OTHER })], error: null, status: 200 }; }
  });
  await ownerInvalido.iniciar();
  const r6 = await ownerInvalido.FiscalAuthNotas.listarNotasCompletas({ expectedUserId: OWNER });
  assert.equal(r6.data, null);
  assert.equal(r6.error.code, "FISCAL_NOTAS_INVALID");

  let hLogout;
  hLogout = harnessAuth({
    fromHandler: function () {
      hLogout.estado.authCallbacks.forEach((cb) =>
        cb("SIGNED_OUT", null));
      return { data: [notaV1Row()], error: null, status: 200 };
    }
  });
  await hLogout.iniciar();
  // Simula logout durante a consulta via callback de auth do Supabase.
  hLogout.estado.session = null;
  hLogout.estado.user = null;
  const r7 = await hLogout.FiscalAuthNotas.listarNotasCompletas({ expectedUserId: OWNER });
  assert.equal(r7.data, null);
  assert.equal(r7.error.code, "AUTH_CONTEXT_CHANGED");
});

/* --------------------------------------------------------------------------
 * Hook em fiscal-dados-remotos.js (sem editar index.html): DOMContentLoaded
 * antes do inline, acesso ao estado lexical, merge e falha sem perda local.
 * ----------------------------------------------------------------------- */

const HOOK_SOURCE = fs.readFileSync(path.join(SITE, "fiscal-dados-remotos.js"), "utf8");

function harnessHook(opcoes) {
  const cfg = Object.assign({}, opcoes || {});
  const listeners = [];
  const documento = {
    readyState: "loading",
    addEventListener: function (tipo, cb) {
      if (tipo === "DOMContentLoaded") listeners.push(cb);
    },
    write: function () {},
    getElementById: function () { return elemento(); },
    querySelector: function () { return elemento(); },
    querySelectorAll: function () { return []; },
    createElement: function () { return elemento(); }
  };
  const contexto = {
    console, document: documento,
    setTimeout, clearTimeout, Promise, crypto: webcrypto,
    Date, Math, JSON, Number, String, Array, Object, RegExp, Error, TypeError,
    Set, Map, isFinite, isNaN, parseInt, parseFloat,
    localStorage: {
      store: new Map(),
      getItem(k) { return this.store.has(k) ? this.store.get(k) : null; },
      setItem(k, v) { this.store.set(k, String(v)); },
      removeItem(k) { this.store.delete(k); }
    },
    FiscalNotasRemotas: Notas,
    FiscalCreditosRemotos: Creditos
  };
  contexto.window = contexto;
  contexto.globalThis = contexto;
  contexto.self = contexto;
  contexto.FiscalAuth = {
    getUserId: function () { return OWNER; },
    isAuthenticated: function () { return true; },
    listInstruments: cfg.listInstruments || async function () {
      return { data: INSTRUMENTS, error: null };
    }
  };
  contexto.FiscalApuracaoAdaptador = cfg.FiscalApuracaoAdaptador || AdaptadorApuracao;
  if (cfg.FiscalAuthNotas !== undefined) contexto.FiscalAuthNotas = cfg.FiscalAuthNotas;
  contexto.FiscalAuthCredito = cfg.FiscalAuthCredito || {
    carregar: async function () {
      return { data: { owner: OWNER, lots: [], movements: [], balances: [] }, error: null };
    }
  };
  vm.createContext(contexto);
  // Modulo externo registra o hook antes do script inline (como no browser).
  vm.runInContext(HOOK_SOURCE, contexto, { filename: "fiscal-dados-remotos.js" });
  const inline = `
    let state = { schema: "fiscal-site-v1", notas: [], lotes: [], abertura: null,
      abertura_comum: null, conferencias: {}, comp: { comum_acum: 0 }, audit: [] };
    let dadosLocaisInvalidos = false;
    let fiscalOwnerAtual = null;
    let fiscalGeracao = 0;
    let fiscalDadosRemotosStatus = "aguardando";
    let fiscalDadosRemotosErro = "";
    let fiscalDadosRemotosOwner = null;
    let fiscalDadosRemotosGeracao = 0;
    let fiscalDadosRemotosPendentes = 0;
    let fiscalNotasPendentesRemotas = [];
    let fiscalCreditosPendentesRemotas = [];
    let fiscalCreditosRemotosStatus = "sem_sessao";
    let fiscalCreditosRemotosErro = "";
    let fiscalCreditosRemotosOwner = null;
    let fiscalCreditosRemotosGeracao = 0;
    let fiscalCreditosRemotosToken = 0;
    let fiscalCreditosRemotosPendentesOperacoes = 0;
    let fiscalApuracaoRemotaStatus = "sem_sessao";
    let fiscalApuracaoRemotaErro = "";
    let fiscalApuracaoRemotaOwner = null;
    let fiscalApuracaoRemotaGeracao = 0;
    let fiscalApuracaoRemotaPendencias = [];
    let renders = { notas: 0, audit: 0, estado: 0, painel: 0, lotes: 0 };
    let saves = 0;
    function save(){ saves += 1; return true; }
    function validarNota(n){ return JSON.parse(JSON.stringify(n)); }
    function renderNotas(){ renders.notas += 1; }
    function renderAudit(){ renders.audit += 1; }
    function renderizarEstado(){ renders.estado += 1; }
    function renderLotes(){ renders.lotes += 1; }
    function atualizarPainelApuracao(){ renders.painel += 1; }
    function fiscalDadosRemotosRenderizarEstado(){ renderizarEstado(); }
    function fiscalDadosRemotosModoAtivo(){ return true; }
    async function fiscalCarregarDadosRemotos(owner, geracao){
      if (owner !== fiscalOwnerAtual || geracao !== fiscalGeracao) return;
      fiscalDadosRemotosStatus = "loading";
      fiscalDadosRemotosOwner = owner;
      fiscalDadosRemotosGeracao = geracao;
      await Promise.resolve();
      if (owner !== fiscalOwnerAtual || geracao !== fiscalGeracao) return;
      fiscalDadosRemotosStatus = "ready";
      fiscalDadosRemotosErro = "";
      if (!dadosLocaisInvalidos) save();
      fiscalDadosRemotosRenderizarEstado();
    }
    async function fiscalCreditosCarregarInicialRemoto(owner, geracao){
      if (owner !== fiscalOwnerAtual || geracao !== fiscalGeracao) {
        return { ok: false, error: "Contexto remoto de créditos inválido." };
      }
      fiscalCreditosRemotosOwner = owner;
      fiscalCreditosRemotosGeracao = geracao;
      fiscalCreditosRemotosStatus = "loading";
      fiscalCreditosRemotosErro = "";
      renderLotes();
      const token = ++fiscalCreditosRemotosToken;
      let resposta;
      try {
        resposta = await FiscalAuthCredito.carregar({ expectedUserId: owner });
      } catch (e) {
        resposta = { data: null, error: { message: e && e.message ? e.message : "Falha inesperada ao recarregar créditos." } };
      }
      if (token !== fiscalCreditosRemotosToken || owner !== fiscalOwnerAtual ||
          geracao !== fiscalGeracao || fiscalCreditosRemotosOwner !== owner ||
          fiscalCreditosRemotosGeracao !== geracao) {
        return { ok: false, error: "A sessão mudou durante a leitura dos créditos." };
      }
      if (!resposta || resposta.error || !resposta.data) {
        fiscalCreditosRemotosStatus = "error";
        fiscalCreditosRemotosErro = resposta && resposta.error && resposta.error.message
          ? resposta.error.message : "Resposta remota de créditos incompleta.";
        return { ok: false, error: fiscalCreditosRemotosErro };
      }
      try {
        const mapeado = FiscalCreditosRemotos.mapRemote(resposta.data, owner);
        const conciliado = FiscalCreditosRemotos.reconcileLocalCandidates(state.lotes, mapeado.lots);
        state.lotes = conciliado.lots;
        fiscalCreditosPendentesRemotas = conciliado.pending;
        fiscalCreditosRemotosStatus = "ready";
        fiscalCreditosRemotosErro = "";
        return { ok: true };
      } catch (e) {
        fiscalCreditosRemotosStatus = "error";
        fiscalCreditosRemotosErro = e && e.message ? e.message : "Dados de crédito inválidos.";
        return { ok: false, error: fiscalCreditosRemotosErro };
      }
    }
    window.__inlineCarregar = function(owner, geracao){
      fiscalOwnerAtual = owner;
      fiscalGeracao = geracao;
      return fiscalCarregarDadosRemotos(owner, geracao);
    };
    window.__inlineEstado = function(){ return { state: state, status: fiscalDadosRemotosStatus,
      erro: fiscalDadosRemotosErro, statusApuracao: fiscalApuracaoRemotaStatus,
      erroApuracao: fiscalApuracaoRemotaErro, pendenciasApuracao: fiscalApuracaoRemotaPendencias,
      ownerApuracao: fiscalApuracaoRemotaOwner, geracaoApuracao: fiscalApuracaoRemotaGeracao,
      pendentes: fiscalDadosRemotosPendentes, saves: saves,
      notasPendentes: fiscalNotasPendentesRemotas, creditosPendentes: fiscalCreditosPendentesRemotas,
      statusCreditos: fiscalCreditosRemotosStatus, erroCreditos: fiscalCreditosRemotosErro,
      renders: renders, owner: fiscalOwnerAtual, geracao: fiscalGeracao,
      dadosApuracao: window.FiscalApuracaoDados || null }; };
    window.__inlineSetNotas = function(notas){ state.notas = notas; };
  `;
  vm.runInContext(inline, contexto, { filename: "inline.js" });
  // Notas ja existentes no navegador (locais) antes da carga remota.
  if (cfg.notasLocais) {
    vm.runInContext("__inlineSetNotas(" + JSON.stringify(cfg.notasLocais) + ")",
      contexto);
  }
  return {
    contexto, documento,
    disparar: async function () {
      for (const cb of listeners.slice()) cb();
    },
    estado: function () { return contexto.__inlineEstado(); }
  };
}

test("injecao do modulo de notas ocorre apenas durante parsing no browser normal", () => {
  function executar(readyState, flags) {
    const writes = [];
    const documento = {
      readyState: readyState,
      write: function (html) { writes.push(String(html)); },
      addEventListener: function () {}
    };
    const contexto = {
      console, document: documento, setTimeout, clearTimeout, Promise,
      Date, Math, JSON, Number, String, Array, Object, RegExp, Error, TypeError,
      Set, Map, isFinite, isNaN, parseInt, parseFloat, localStorage: {}
    };
    contexto.window = contexto;
    contexto.globalThis = contexto;
    contexto.self = contexto;
    if (flags && flags.FiscalNotasRemotas) contexto.FiscalNotasRemotas = flags.FiscalNotasRemotas;
    if (flags && flags.__FISCAL_TESTE_LOCAL__) contexto.__FISCAL_TESTE_LOCAL__ = true;
    vm.createContext(contexto);
    vm.runInContext(HOOK_SOURCE, contexto, { filename: "fiscal-dados-remotos.js" });
    return writes;
  }
  const injetado = executar("loading", {});
  assert.equal(injetado.length, 1);
  assert.match(injetado[0], /<script src="fiscal-notas-remotas\.js"><\/script>/);
  assert.equal(executar("complete", {}).length, 0);
  assert.equal(executar("loading", { FiscalNotasRemotas: Notas }).length, 0);
  assert.equal(executar("loading", { __FISCAL_TESTE_LOCAL__: true }).length, 0);
});

function apiNotasRemotas(opcoes) {
  const cfg = Object.assign({
    notas: [notaV1Row()],
    trades: [tradeV1()],
    custos: [],
    revisoes: [],
    rateios: [],
    irrf: [],
    gruposIrrf: [],
    erroNotas: null,
    erroTrades: null,
    erroCustos: null,
    erroRevisoes: null,
    erroRateios: null,
    erroIrrf: null,
    erroGruposIrrf: null
  }, opcoes || {});
  function colecao(dados, erro) {
    return async function () {
      if (erro) return { data: null, error: { message: erro } };
      return { data: dados, error: null };
    };
  }
  return {
    chamadas: 0,
    listarNotasCompletas: async function (op) {
      this.chamadas += 1;
      if (cfg.erroNotas) return { data: null, error: { message: cfg.erroNotas } };
      return { data: cfg.notas, error: null };
    },
    listarTradesCompletos: async function () {
      if (cfg.erroTrades) return { data: null, error: { message: cfg.erroTrades } };
      return { data: cfg.trades, error: null };
    },
    listarCustosCompletos: colecao(cfg.custos, cfg.erroCustos),
    listarRevisoesCusto: colecao(cfg.revisoes, cfg.erroRevisoes),
    listarRateiosCusto: colecao(cfg.rateios, cfg.erroRateios),
    listarIRRF: colecao(cfg.irrf, cfg.erroIrrf),
    listarGruposIRRF: colecao(cfg.gruposIrrf, cfg.erroGruposIrrf)
  };
}

test("hook usa notas remotas como fonte oficial, concilia exclusivas e e idempotente", async () => {
  const local = {
    id: "nota-local-1",
    modo: "day_trade_futuros",
    nr_nota: "951.287",
    data_pregao: "2026-12-14",
    corretora: "Clear",
    total_liquido: 9900,
    linhas: [{ id: "linha-local-1" }]
  };
  const h = harnessHook({
    FiscalAuthNotas: apiNotasRemotas({
      notas: [notaV1Row(), notaV2Row()],
      trades: [tradeV1(), tradeV2()]
    }),
    notasLocais: [local]
  });
  await h.disparar();
  await h.contexto.__inlineCarregar(OWNER, 1);
  await new Promise((r) => setTimeout(r, 0));
  const e = h.estado();
  assert.equal(e.status, "ready");
  assert.equal(e.pendentes, 0);
  assert.equal(e.statusCreditos, "ready");
  assert.equal(e.state.notas.length, 2);
  assert.equal(e.state.notas[0].id, ID_V1);
  assert.equal(e.state.notas[1].id, ID_V2);
  assert.equal(e.notasPendentes.length, 0);
  assert.equal(e.saves, 1);
  assert.equal(e.renders.notas >= 1, true);

  // Reexecucao idempotente: as duas notas remotas continuam oficiais.
  await h.contexto.__inlineCarregar(OWNER, 1);
  await new Promise((r) => setTimeout(r, 0));
  const e2 = h.estado();
  assert.equal(e2.state.notas.length, 2);
  assert.equal(e2.status, "ready");
});

test("hook: nota local sem par remoto fica como pendência e não substitui o cadastro oficial", async () => {
  const local = {
    id: "nota-local-rascunho",
    modo: "day_trade_futuros",
    nr_nota: "RASCUNHO-LOCAL",
    data_pregao: "2026-12-18",
    corretora: "Clear",
    total_liquido: 12500,
    total_conferencia: 12500,
    linhas: [{ id: "linha-rascunho" }]
  };
  const h = harnessHook({
    FiscalAuthNotas: apiNotasRemotas({
      notas: [notaV1Row()],
      trades: [tradeV1()]
    }),
    notasLocais: [local]
  });
  await h.disparar();
  await h.contexto.__inlineCarregar(OWNER, 1);
  await new Promise((r) => setTimeout(r, 0));
  const e = h.estado();
  assert.equal(e.status, "ready");
  assert.equal(e.state.notas.length, 2);
  assert.equal(e.state.notas[0].id, ID_V1);
  assert.equal(e.state.notas[1].id, "nota-local-rascunho");
  assert.equal(e.notasPendentes.length, 1);
  assert.equal(e.notasPendentes[0].id, "nota-local-rascunho");
});

test("hook: falha ao carregar créditos bloqueia somente o Módulo 3B e preserva abertura/Módulo 2", async () => {
  const local = {
    id: "nota-local-1",
    modo: "acoes_a_vista",
    nr_nota: "123.456",
    data_pregao: "2026-12-15",
    corretora: "XP",
    total_liquido: 19800,
    linhas: [{ id: "linha-local-1" }]
  };
  const h = harnessHook({
    FiscalAuthNotas: apiNotasRemotas({
      notas: [notaV1Row()],
      trades: [tradeV1()]
    }),
    FiscalAuthCredito: {
      carregar: async function () {
        return { data: null, error: { message: "credit offline" } };
      }
    },
    notasLocais: [local]
  });
  await h.disparar();
  await h.contexto.__inlineCarregar(OWNER, 1);
  await new Promise((r) => setTimeout(r, 0));
  const e = h.estado();
  // Falha de créditos fica restrita ao Módulo 3B.
  assert.equal(e.statusCreditos, "error");
  assert.match(e.erroCreditos, /credit offline/);
  // Abertura (Módulo 3A) e apuração (Módulo 2) seguem independentes.
  assert.equal(e.status, "ready");
  assert.equal(e.statusApuracao, "ready");
  assert.ok(e.dadosApuracao && Array.isArray(e.dadosApuracao.notes));
  assert.equal(e.erroApuracao, "");
  // A nota remota continua sendo a fonte oficial e a local sem par fica pendente.
  assert.equal(e.notasPendentes.length, 1);
  assert.equal(e.notasPendentes[0].id, "nota-local-1");
  assert.equal(e.state.notas.length, 2);
  assert.equal(e.state.notas[0].id, ID_V1);
  assert.equal(e.state.notas[1].id, "nota-local-1");
});

test("hook: falha de rede em notas bloqueia somente o Módulo 2 sem apagar notas locais nem gravar estado vazio", async () => {
  const local = {
    id: "nota-local-1",
    modo: "acoes_a_vista",
    nr_nota: "123.456",
    data_pregao: "2026-12-15",
    corretora: "XP",
    total_liquido: 19800,
    linhas: [{ id: "linha-local-1" }]
  };
  const h = harnessHook({
    FiscalAuthNotas: apiNotasRemotas({ erroNotas: "offline" }),
    notasLocais: [local]
  });
  await h.disparar();
  await h.contexto.__inlineCarregar(OWNER, 1);
  await new Promise((r) => setTimeout(r, 0));
  const e = h.estado();
  // A falha de notas/custos/IRRF fica restrita ao Módulo 2.
  assert.equal(e.statusApuracao, "error");
  assert.match(e.erroApuracao, /offline/);
  assert.equal(e.dadosApuracao, null);
  // Abertura e créditos não são afetados pela falha de M2.
  assert.equal(e.status, "ready");
  assert.equal(e.statusCreditos, "ready");
  // Notas locais preservadas; nenhuma gravação de estado vazio pelo hook.
  assert.equal(e.pendentes, 0);
  assert.equal(e.state.notas.length, 1);
  assert.equal(e.state.notas[0].id, "nota-local-1");
  assert.equal(e.saves, 1);
});

test("hook: resposta remota invalida/owner divergente bloqueia somente o Módulo 2 sem perda e sem duplicar em concorrencia", async () => {
  const local = {
    id: "nota-local-1",
    modo: "day_trade_futuros",
    nr_nota: "951.287",
    data_pregao: "2026-12-14",
    corretora: "Clear",
    total_liquido: 9900,
    linhas: [{ id: "linha-local-1" }]
  };
  const h = harnessHook({
    FiscalAuthNotas: apiNotasRemotas({
      notas: [notaV1Row({ owner_id: OTHER })],
      trades: [tradeV1()]
    }),
    notasLocais: [local]
  });
  await h.disparar();
  await h.contexto.__inlineCarregar(OWNER, 1);
  await new Promise((r) => setTimeout(r, 0));
  const e = h.estado();
  assert.equal(e.statusApuracao, "error");
  assert.equal(e.dadosApuracao, null);
  assert.equal(e.status, "ready");
  assert.equal(e.state.notas.length, 1);
  assert.equal(e.state.notas[0].id, "nota-local-1");

  const h2 = harnessHook({
    FiscalAuthNotas: apiNotasRemotas({
      notas: [notaV1Row(), notaV2Row()],
      trades: [tradeV1(), tradeV2()]
    }),
    notasLocais: [local]
  });
  await h2.disparar();
  await Promise.all([
    h2.contexto.__inlineCarregar(OWNER, 1),
    h2.contexto.__inlineCarregar(OWNER, 1)
  ]);
  await new Promise((r) => setTimeout(r, 0));
  const e2 = h2.estado();
  assert.equal(e2.status, "ready");
  assert.equal(e2.statusApuracao, "ready");
  assert.equal(e2.pendentes, 0);
  assert.equal(e2.state.notas.length, 2);
  assert.equal(new Set(e2.state.notas.map((n) => n.id)).size, 2);
});

test("hook: geracao alterada durante a leitura remota descarta resposta antiga", async () => {
  let resolverNotas;
  const api = Object.assign({}, apiNotasRemotas(), {
    listarNotasCompletas: function () {
      return new Promise(function (resolve) {
        resolverNotas = function () { resolve({ data: [notaV1Row()], error: null }); };
      });
    },
    listarTradesCompletos: async function () { return { data: [tradeV1()], error: null }; }
  });
  const h = harnessHook({ FiscalAuthNotas: api });
  await h.disparar();
  const promessa = h.contexto.__inlineCarregar(OWNER, 1);
  await new Promise((r) => setTimeout(r, 0));
  // Sessao/geracao muda antes da resposta de notas.
  vm.runInContext("fiscalGeracao = 2; fiscalDadosRemotosGeracao = 2; fiscalDadosRemotosPendentes = 0;", h.contexto);
  resolverNotas();
  await promessa;
  await new Promise((r) => setTimeout(r, 0));
  const e = h.estado();
  assert.equal(e.geracao, 2);
  assert.equal(e.state.notas.length, 0);
  assert.equal(e.pendentes, 0);
});

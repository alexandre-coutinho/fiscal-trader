"use strict";

/* Cenários A-E da independência entre Módulo 2 (apuração mensal) e
 * Módulo 3 (saldos de abertura, conferências e créditos).
 *
 * Usa o script real de site-fiscal/index.html em VM, com o hook real de
 * fiscal-dados-remotos.js e pontes remotas simuladas em memória. Nenhuma
 * escrita real é feita; inserções/gravações remotas são apenas contadas. */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const webcrypto = require("node:crypto").webcrypto;

const SITE = path.resolve(__dirname, "..", "site-fiscal");
const INDEX = path.join(SITE, "index.html");
const Dados = require(path.join(SITE, "fiscal-dados-remotos.js"));

const OWNER = "26cc9311-870e-4688-a3b6-6382ca0d9c12";
const OTHER = "11111111-1111-4111-8111-111111111111";
const BROKER = "22222222-2222-4222-8222-222222222222";
const ID_V1 = "33333333-3333-4333-8333-333333333333";
const ID_V2 = "44444444-4444-4444-8444-444444444444";
const LINE_V2 = "66666666-6666-4666-8666-666666666666";
const TRADE_V1 = "88888888-8888-4888-8888-888888888888";
const TRADE_V2 = "99999999-9999-4999-8999-999999999999";
const INST_WIN = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const INST_PETR = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const COST_V2 = "12121212-1212-4212-8212-121212121212";
const LOT_ID = "22222222-2222-4222-9222-222222222222";
const MOV_ID = "44444444-4444-4444-8444-444444444444";
const OPEN_DT_ID = "11111111-1111-4111-8111-111111111111";
const OPEN_COMMON_ID = "22222222-2222-4222-8222-222222222222";

const TS = "2026-12-16T19:26:46.932Z";
const CREATED = "2026-12-16T19:24:03.974Z";
const HASH = "6b0b0859efeb33234a3fcfb297cc70f31cb823b8737ec3b0797e4c3d12edb62f";
const INSTRUMENTS = [
  { id: INST_WIN, ticker: "WINFUT", asset_category: "futuro", expiry_date: null },
  { id: INST_PETR, ticker: "PETR4", asset_category: "acao", expiry_date: null }
];

function clone(v) { return JSON.parse(JSON.stringify(v)); }

function localOpening(modality, cents, options) {
  const cfg = options || {};
  const id = modality === "comum" ? OPEN_COMMON_ID : OPEN_DT_ID;
  const base = {
    id,
    valor: cents,
    data_base: "31/12/2025",
    inicio_utilizacao: "2026-01",
    ano_calendario: 2025,
    exercicio: 2026,
    modalidade: modality,
    referencia: modality === "comum"
      ? "IRPF exercício 2021 — prejuízo de operações comuns apurado em dezembro de 2020."
      : "Conciliação das declarações IRPF — saldo de Day Trade transportado até 31/12/2024.",
    observacao: modality === "comum"
      ? "Saldo provisório. Manter separado de Day Trade e pendente de conciliação documental."
      : "Saldo de Day Trade homologado com evidência independente.",
    responsavel: "contato.ecoutinho@gmail.com",
    evidencias: ["Declarações de Imposto de Renda"],
    status: cfg.pending ? "pendente_conciliacao" : "homologado",
    homologacao: cfg.pending ? null : {
      who: "contato.ecoutinho@gmail.com",
      at: TS,
      what: "Saldo de abertura " + modality + " confirmado com evidência independente",
      evidence: "Declarações de Imposto de Renda",
      confirmacao_independencia: true
    },
    created_at: CREATED
  };
  if (cfg.sourceKind) base.source_kind = cfg.sourceKind;
  return base;
}

function remoteOpeningRow(local, owner, id) {
  return Object.assign({}, Dados.mapearSaldoLocalParaRemoto(local), {
    id: id || local.id,
    owner_id: owner || OWNER,
    source_snapshot_sha256: HASH,
    created_at: CREATED,
    updated_at: TS
  });
}

function openingRowsDefault(owner) {
  const dt = remoteOpeningRow(localOpening("day_trade", 3158937), owner || OWNER, OPEN_DT_ID);
  const comum = remoteOpeningRow(
    localOpening("comum", 70646, { pending: true, sourceKind: "declaracao_irpf" }),
    owner || OWNER,
    OPEN_COMMON_ID
  );
  return [dt, comum];
}

function linhaV1() {
  return {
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
  };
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
    market: "futuros",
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
    operational_strategy: "swing_trade",
    execution_time_status: "nao_informada"
  }, overrides || {});
}

function costItemPendente(owner) {
  return {
    id: COST_V2,
    owner_id: owner || OWNER,
    note_id: ID_V2,
    item_key: "taxa_operacional",
    item_kind: "folha",
    description: "Taxa operacional sem revisão fiscal",
    amount_cents: 200,
    read_status: "identificado",
    current_review_id: null,
    created_at: TS,
    updated_at: TS
  };
}

function creditosPayload(owner) {
  const id = owner || OWNER;
  return {
    owner: id,
    lots: [{
      id: LOT_ID,
      owner_id: id,
      client_id: null,
      kind: "prejuizo",
      modality: "day_trade",
      asset_category: "futuro_indice",
      market: "futuro",
      origin_year: 2025,
      origin_month: null,
      original_amount: "150.00",
      source_kind: "declaracao_irpf",
      source_reference: "DIRPF 2025 — prejuízo de Day Trade",
      creation_reason: "Inclusão inicial homologada do crédito.",
      source_document_id: null,
      status: "homologado",
      requires_analysis: false,
      divergence: "",
      notes: "",
      evidence_reference: "Declaração DIRPF 2025 conferida por contador independente",
      created_at: CREATED,
      updated_at: TS
    }],
    movements: [{
      id: MOV_ID,
      owner_id: id,
      credit_id: LOT_ID,
      kind: "inclusao",
      delta: "150.00",
      occurred_on: "2025-12-31",
      competence_month: null,
      reason: "Inclusão inicial",
      document_id: null,
      reverses_movement_id: null,
      created_by: id,
      created_at: CREATED
    }],
    balances: [{
      credit_id: LOT_ID,
      owner_id: id,
      kind: "prejuizo",
      modality: "day_trade",
      asset_category: "futuro_indice",
      market: "futuro",
      origin_year: 2025,
      origin_month: null,
      original_amount: "150.00",
      balance: "150.00",
      movement_count: 1,
      has_original_entry: true,
      status: "homologado",
      requires_analysis: false,
      divergence: ""
    }]
  };
}

function fixtureBase(owner, options) {
  const cfg = options || {};
  const id = owner || OWNER;
  function fixOwner(row) {
    return Object.assign({}, clone(row), { owner_id: id });
  }
  const dtCents = cfg.dayTradeCents || 3158937;
  const commonCents = cfg.commonCents || 70646;
  const rows = [
    remoteOpeningRow(localOpening("day_trade", dtCents), id, OPEN_DT_ID)
  ];
  if (commonCents) {
    rows.push(remoteOpeningRow(
      localOpening("comum", commonCents, { pending: true, sourceKind: "declaracao_irpf" }),
      id,
      OPEN_COMMON_ID
    ));
  }
  const notes = [fixOwner(notaV1Row())];
  const trades = [fixOwner(tradeV1())];
  if (cfg.commomNote) {
    notes.push(fixOwner(notaV2Row()));
    trades.push(fixOwner(tradeV2()));
  }
  return {
    opening_balances: rows,
    monthly_conferences: [],
    notas: notes,
    trades: trades,
    custos: cfg.costPending ? [costItemPendente(id)] : [],
    revisoes: [],
    rateios: [],
    irrf: [],
    gruposIrrf: [],
    instrumentos: clone(INSTRUMENTS),
    creditos: creditosPayload(id)
  };
}

function criarElemento(tag) {
  const el = {
    tagName: tag || "div",
    value: "",
    textContent: "",
    innerHTML: "",
    hidden: false,
    disabled: false,
    checked: false,
    href: "",
    download: "",
    className: "",
    dataset: {},
    style: {},
    children: [],
    parentNode: null,
    appendChild(child) { this.children.push(child); child.parentNode = this; return child; },
    removeChild(child) { this.children = this.children.filter((c) => c !== child); return child; },
    insertBefore(child) { this.children.unshift(child); return child; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    addEventListener() {},
    removeEventListener() {},
    getAttribute() { return null; },
    setAttribute() {},
    removeAttribute() {},
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    getBoundingClientRect() { return { width: 100, height: 20, top: 0, left: 0 }; },
    getClientRects() { return [{ width: 100, height: 20 }]; },
    click() {},
    focus() {},
    blur() {}
  };
  return el;
}

function criarDocumento() {
  const elementos = new Map();
  const seletores = new Map();
  const listeners = {};
  function obter(id) {
    if (!elementos.has(id)) elementos.set(id, criarElemento());
    return elementos.get(id);
  }
  function seletor(sel) {
    if (!seletores.has(sel)) seletores.set(sel, criarElemento());
    return seletores.get(sel);
  }
  const documento = {
    baseURI: "file:///site-fiscal/index.html",
    readyState: "loading",
    getElementById: obter,
    querySelector(sel) { return seletor(sel); },
    querySelectorAll() { return []; },
    createElement: criarElemento,
    addEventListener(tipo, cb) {
      if (!listeners[tipo]) listeners[tipo] = [];
      listeners[tipo].push(cb);
    },
    removeEventListener() {},
    write() {}
  };
  obter("f_mes").value = "2026-12";
  obter("f_data").value = "2026-12-15";
  return { documento, obter, seletor, listeners };
}

function extrairInline() {
  const html = fs.readFileSync(INDEX, "utf8");
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  return scripts[scripts.length - 1];
}

function carregarModulo(contexto, arquivo) {
  const src = fs.readFileSync(path.join(SITE, arquivo), "utf8");
  vm.runInContext(src, contexto, { filename: arquivo });
}

function criarAmbienteRemoto(configInicial) {
  const ctl = Object.assign({
    owner: OWNER,
    opening_balances: [],
    monthly_conferences: [],
    notas: [],
    trades: [],
    custos: [],
    revisoes: [],
    rateios: [],
    irrf: [],
    gruposIrrf: [],
    instrumentos: clone(INSTRUMENTS),
    creditos: null,
    erroCreditos: null,
    erroNotas: null,
    escritas: [],
    chamadas: { abertura: 0, credito: 0, notas: 0 },
    hooks: {}
  }, configInicial || {});

  const dom = criarDocumento();
  const FixedDate = class extends Date {
    constructor(...args) {
      if (args.length === 0) super("2026-12-15T15:00:00.000Z");
      else super(...args);
    }
    static now() { return new Date("2026-12-15T15:00:00.000Z").getTime(); }
  };
  const armazenamentoLocal = new Map();
  const armazenamentoSessao = new Map();
  const authListeners = [];
  const contexto = {
    console,
    document: dom.documento,
    localStorage: {
      get length() { return armazenamentoLocal.size; },
      key(i) { return Array.from(armazenamentoLocal.keys())[i] ?? null; },
      getItem(k) { return armazenamentoLocal.has(k) ? armazenamentoLocal.get(k) : null; },
      setItem(k, v) { armazenamentoLocal.set(k, String(v)); },
      removeItem(k) { armazenamentoLocal.delete(k); }
    },
    sessionStorage: {
      getItem(k) { return armazenamentoSessao.has(k) ? armazenamentoSessao.get(k) : null; },
      setItem(k, v) { armazenamentoSessao.set(k, String(v)); },
      removeItem(k) { armazenamentoSessao.delete(k); }
    },
    crypto: webcrypto,
    TextEncoder,
    Blob: class { constructor(parts) { this.parts = parts || []; } },
    FileReader: class {},
    URL: { createObjectURL() { return "blob:teste"; }, revokeObjectURL() {} },
    Date: FixedDate,
    Math, JSON, Number, String, Array, Object, RegExp, Error, TypeError,
    Set, Map, Promise,
    parseInt, parseFloat, isNaN: Number.isNaN, isFinite,
    setTimeout, clearTimeout,
    alert() {},
    prompt() { return "responsavel de teste com evidencia suficiente"; },
    confirm() { return true; }
  };
  contexto.window = contexto;
  contexto.globalThis = contexto;
  contexto.self = contexto;
  contexto.__FISCAL_TESTE_LOCAL__ = false;

  function respostaColecao(nome, campo) {
    return async function (args) {
      if (nome === "notas" && ctl.hooks.listarNotasCompletas) {
        return ctl.hooks.listarNotasCompletas(args);
      }
      if (nome === "trades" && ctl.hooks.listarTradesCompletos) {
        return ctl.hooks.listarTradesCompletos(args);
      }
      if (nome === "notas") ctl.chamadas.notas += 1;
      if (nome === "notas" && ctl.erroNotas) {
        return { data: null, error: { message: ctl.erroNotas } };
      }
      return { data: clone(ctl[campo]), error: null };
    };
  }

  contexto.FiscalAuth = {
    getUserId() { return ctl.owner; },
    isAuthenticated() { return !!ctl.owner; },
    whenReady() { return Promise.resolve(); },
    onAuthChange(cb) { authListeners.push(cb); return function () {}; },
    listInstruments: async function () {
      return { data: clone(ctl.instrumentos), error: null };
    }
  };
  contexto.FiscalAuthDados = {
    carregar: async function (args) {
      ctl.chamadas.abertura += 1;
      if (ctl.hooks.carregarDados) return ctl.hooks.carregarDados(args);
      return {
        data: {
          opening_balances: clone(ctl.opening_balances),
          monthly_conferences: clone(ctl.monthly_conferences)
        },
        error: null
      };
    },
    inserirAbertura: async function (payload) {
      ctl.escritas.push({ tipo: "inserirAbertura", payload });
      return { data: null, error: { message: "escrita inesperada em teste" } };
    },
    salvarConferencia: async function (args) {
      ctl.escritas.push({ tipo: "salvarConferencia", args });
      return { data: null, error: { message: "escrita inesperada em teste" } };
    }
  };
  contexto.FiscalAuthNotas = {
    listarNotasCompletas: respostaColecao("notas", "notas"),
    listarTradesCompletos: respostaColecao("trades", "trades"),
    listarCustosCompletos: respostaColecao("custos", "custos"),
    listarRevisoesCusto: respostaColecao("revisoes", "revisoes"),
    listarRateiosCusto: respostaColecao("rateios", "rateios"),
    listarIRRF: respostaColecao("irrf", "irrf"),
    listarGruposIRRF: respostaColecao("gruposIrrf", "gruposIrrf")
  };
  contexto.FiscalAuthCredito = {
    carregar: async function (args) {
      ctl.chamadas.credito += 1;
      if (ctl.hooks.carregarCreditos) return ctl.hooks.carregarCreditos(args);
      if (ctl.erroCreditos) return { data: null, error: { message: ctl.erroCreditos } };
      return { data: clone(ctl.creditos), error: null };
    },
    atualizarLote: async function () {
      ctl.escritas.push({ tipo: "atualizarLote" });
      return { data: null, error: { message: "escrita inesperada em teste" } };
    },
    criarLote: async function () {
      ctl.escritas.push({ tipo: "criarLote" });
      return { data: null, error: { message: "escrita inesperada em teste" } };
    }
  };

  vm.createContext(contexto);
  // Módulos reais, na mesma ordem de dependências do HTML.
  carregarModulo(contexto, "fiscal-creditos-remotos.js");
  carregarModulo(contexto, "fiscal-apuracao-mensal.js");
  carregarModulo(contexto, "fiscal-apuracao-adaptador.js");
  carregarModulo(contexto, "fiscal-nota-classificacao.js");
  carregarModulo(contexto, "fiscal-nota-v2.js");
  carregarModulo(contexto, "fiscal-notas-remotas.js");
  carregarModulo(contexto, "fiscal-dados-remotos.js");
  const hookListeners = (dom.listeners.DOMContentLoaded || []).slice();

  // Script principal inline (registra seu próprio DOMContentLoaded, que não
  // é disparado aqui para evitar a inicialização completa da interface).
  vm.runInContext(extrairInline(), contexto, { filename: "index-inline.js" });
  // Instala o hook antes de iniciar a sessão, como no browser.
  hookListeners.forEach((cb) => cb());

  async function aguardar(ms) {
    await new Promise((resolve) => setTimeout(resolve, ms === undefined ? 15 : ms));
  }

  const ambiente = {
    contexto, ctl, dom,
    armazenamentoLocal, armazenamentoSessao,
    iniciar: async function () {
      const promessa = contexto.fiscalInicializar();
      await promessa;
      await aguardar();
    },
    notificarAuth: async function () {
      authListeners.forEach((cb) => cb());
      await aguardar();
    },
    aguardar,
    el: function (id) { return dom.obter(id); },
    tbody: function (sel) { return dom.seletor(sel); },
    estado: function () {
      return vm.runInContext(`({
        owner: fiscalOwnerAtual,
        geracao: fiscalGeracao,
        status: fiscalDadosRemotosStatus,
        erro: fiscalDadosRemotosErro,
        statusCreditos: fiscalCreditosRemotosStatus,
        erroCreditos: fiscalCreditosRemotosErro,
        statusApuracao: fiscalApuracaoRemotaStatus,
        erroApuracao: fiscalApuracaoRemotaErro,
        pendenciasApuracao: fiscalApuracaoRemotaPendencias,
        pendentes: fiscalDadosRemotosPendentes,
        pendenciasNotas: fiscalNotasPendentesRemotas,
        pendenciasCreditos: fiscalCreditosPendentesRemotas,
        dadosApuracao: window.FiscalApuracaoDados || null,
        state: state
      })`, contexto);
    },
    html: function (id) { return dom.obter(id).innerHTML; },
    texto: function (id) { return dom.obter(id).textContent; }
  };
  return ambiente;
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

async function cenarioBase(config) {
  const ambiente = criarAmbienteRemoto(fixtureBase(OWNER, config));
  await ambiente.iniciar();
  return ambiente;
}

test("Cenário A: custo sem revisão bloqueia M2; M3 carrega créditos, abertura homologada e saldo Day Trade", async () => {
  const amb = await cenarioBase({ commomNote: true, costPending: true });
  const e = amb.estado();
  assert.equal(e.status, "ready");
  assert.equal(e.statusCreditos, "ready");
  assert.equal(e.statusApuracao, "partial");
  assert.ok(e.dadosApuracao && Array.isArray(e.dadosApuracao.notes));
  assert.ok(e.pendenciasApuracao.some((p) =>
    p.code === "CUSTO_FISCAL_PENDENTE" && p.scope === "custos" && p.modalidade === "comum"));
  assert.equal(e.state.notas.length, 2);
  assert.equal(e.state.lotes.length, 1);
  assert.equal(e.state.lotes[0].status, "homologado");

  // Módulo 2 bloqueado para DARF/Resultado Swing, mas com erro próprio.
  assert.equal(amb.texto("painelDarf"), "n/c");
  assert.match(amb.texto("painelDarfInfo"), /custo sem revisão fiscal confirmada/i);
  assert.equal(amb.texto("painelSwingResultado"), "n/c");
  // Indicadores com dados completos continuam disponíveis.
  assert.equal(amb.texto("painelSaldo"), "R$ 100,00");
  assert.equal(amb.texto("painelSwingVendas"), "R$ 200,00");

  // Módulo 3 exibe abertura/status preservados e saldo homologado disponível.
  assert.match(amb.html("aberturaResumo"), /31\.589,37/);
  assert.match(amb.html("aberturaResumo"), /homologado/);
  assert.match(amb.html("aberturaComumResumo"), /706,46/);
  assert.match(amb.html("aberturaComumResumo"), /pendente de conciliação/);
  assert.equal(amb.texto("painelPrejuizoAnterior"), "R$ 31.589,37");
  assert.match(amb.texto("painelPrejuizoAnteriorInfo"), /homologados disponíveis/i);
  assert.match(amb.tbody("#tLotes tbody").innerHTML, /homologado/);
  assert.doesNotMatch(amb.tbody("#tLotes tbody").innerHTML, /indispon[ií]vel/i);

  // Nenhum registro remoto foi criado, alterado ou duplicado.
  assert.equal(amb.ctl.escritas.length, 0);
  assert.equal(amb.ctl.chamadas.abertura, 1);
  assert.equal(amb.ctl.chamadas.credito, 1);
});

test("Cenário B: falha em créditos (M3B) tem erro próprio; M2 continua carregando e calculando", async () => {
  const ambiente = criarAmbienteRemoto(Object.assign(fixtureBase(OWNER), {
    erroCreditos: "credit offline"
  }));
  await ambiente.iniciar();
  const e = ambiente.estado();
  assert.equal(e.status, "ready");
  assert.equal(e.statusCreditos, "error");
  assert.match(e.erroCreditos, /credit offline/);
  assert.equal(e.statusApuracao, "ready");
  assert.ok(e.dadosApuracao && e.dadosApuracao.notes.length === 1);
  assert.equal(e.erroApuracao, "");

  // M2 calcula DARF/resultado normalmente.
  assert.match(ambiente.texto("painelDarf"), /^R\$ /);
  assert.notEqual(ambiente.texto("painelDarf"), "n/c");
  assert.equal(ambiente.texto("painelSaldo"), "R$ 100,00");

  // M3A (abertura) permanece disponível; M3B (créditos) mostra erro próprio.
  assert.match(ambiente.html("aberturaResumo"), /31\.589,37/);
  assert.match(ambiente.html("aberturaComumResumo"), /706,46/);
  assert.equal(ambiente.texto("painelPrejuizoAnterior"), "n/c");
  assert.match(ambiente.texto("painelPrejuizoAnteriorInfo"), /Créditos remotos indisponíveis/);
  assert.match(ambiente.texto("painelPrejuizoAnteriorInfo"), /credit offline/);
  assert.match(ambiente.tbody("#tLotes tbody").innerHTML, /Créditos remotos indisponíveis/);
  assert.doesNotMatch(ambiente.tbody("#tLotes tbody").innerHTML, /<tr><td>2025/);
  assert.equal(ambiente.ctl.escritas.length, 0);
});

test("Cenário C: saldos remotos são preservados exatamente, sem recriar nem alterar", async () => {
  const amb = await cenarioBase({ commomNote: true });
  const e1 = amb.estado();
  assert.equal(e1.state.abertura.id, OPEN_DT_ID);
  assert.equal(e1.state.abertura.valor, 3158937);
  assert.equal(e1.state.abertura.status, "homologado");
  assert.equal(e1.state.abertura.data_base, "31/12/2025");
  assert.equal(e1.state.abertura.inicio_utilizacao, "2026-01");
  assert.equal(e1.state.abertura_comum.id, OPEN_COMMON_ID);
  assert.equal(e1.state.abertura_comum.valor, 70646);
  assert.equal(e1.state.abertura_comum.status, "pendente_conciliacao");
  assert.equal(e1.state.abertura_comum.homologacao, null);
  const dtAntes = JSON.stringify(e1.state.abertura);
  const comumAntes = JSON.stringify(e1.state.abertura_comum);
  assert.equal(amb.ctl.escritas.length, 0);

  // O saldo comum pendente não é somado ao disponível homologado.
  assert.equal(amb.texto("painelPrejuizoAnterior"), "R$ 31.589,37");

  // Atualização de auth do mesmo usuário não apaga, recria nem altera saldos.
  await amb.notificarAuth();
  const e2 = amb.estado();
  assert.equal(JSON.stringify(e2.state.abertura), dtAntes);
  assert.equal(JSON.stringify(e2.state.abertura_comum), comumAntes);
  assert.equal(e2.state.abertura.id, OPEN_DT_ID);
  assert.equal(e2.state.abertura_comum.id, OPEN_COMMON_ID);
  assert.equal(amb.ctl.escritas.length, 0);
  assert.equal(amb.ctl.chamadas.abertura, 1);
});

test("Cenário D: carga inicial, troca de usuário, logout e resposta antiga não vazam dados", async () => {
  const ctlInicial = fixtureBase(OWNER, { commomNote: false });
  const amb = criarAmbienteRemoto(ctlInicial);
  await amb.iniciar();
  assert.equal(amb.estado().owner, OWNER);
  // Com M2 pronto, o ganho de Day Trade reduz o saldo homologado em uso.
  assert.equal(amb.texto("painelPrejuizoAnterior"), "R$ 31.489,37");
  assert.match(amb.html("aberturaResumo"), /31\.589,37/);

  // Troca para outro usuário com respostas deliberadamente pendentes.
  const pendenteAbertura = deferred();
  const pendenteCreditos = deferred();
  const pendenteNotas = deferred();
  amb.ctl.owner = OTHER;
  amb.ctl.opening_balances = fixtureBase(OTHER, {
    commomNote: false, dayTradeCents: 123456, commonCents: 0
  }).opening_balances;
  amb.ctl.creditos = creditosPayload(OTHER);
  amb.ctl.hooks.carregarDados = () => pendenteAbertura.promise;
  amb.ctl.hooks.carregarCreditos = () => pendenteCreditos.promise;
  amb.ctl.hooks.listarNotasCompletas = () => pendenteNotas.promise;
  amb.ctl.hooks.listarTradesCompletos = async () => ({
    data: clone(fixtureBase(OTHER).trades), error: null
  });
  await amb.notificarAuth();

  // Imediatamente após a troca, nada da sessão anterior permanece visível.
  const durante = amb.estado();
  assert.equal(durante.owner, OTHER);
  assert.equal(durante.state.notas.length, 0);
  assert.equal(durante.state.lotes.length, 0);
  assert.equal(durante.state.abertura, null);
  assert.equal(durante.dadosApuracao, null);
  assert.doesNotMatch(amb.html("aberturaResumo"), /31\.(589|489),37/);
  assert.doesNotMatch(amb.texto("painelPrejuizoAnterior"), /31\.(589|489),37/);
  assert.equal(amb.texto("painelPrejuizoAnterior"), "n/c");

  // Resolve as leituras do novo usuário e confirma que só os dados dele entram.
  const fixtureOutro = fixtureBase(OTHER, {
    commomNote: false, dayTradeCents: 123456, commonCents: 0
  });
  pendenteAbertura.resolve({
    data: {
      opening_balances: clone(amb.ctl.opening_balances),
      monthly_conferences: []
    },
    error: null
  });
  pendenteCreditos.resolve({ data: clone(amb.ctl.creditos), error: null });
  pendenteNotas.resolve({ data: clone(fixtureOutro.notas), error: null });
  await amb.aguardar();
  const outro = amb.estado();
  assert.equal(outro.owner, OTHER);
  assert.equal(outro.status, "ready");
  assert.equal(outro.statusCreditos, "ready");
  assert.equal(outro.statusApuracao, "ready");
  assert.equal(outro.state.abertura.valor, 123456);
  assert.match(amb.html("aberturaResumo"), /1\.234,56/);
  assert.doesNotMatch(amb.html("aberturaResumo"), /31\.589,37/);
  assert.equal(amb.texto("painelPrejuizoAnterior"), "R$ 1.134,56");

  // Atualização de sessão do mesmo usuário preserva os dados corretos.
  const idsAntes = outro.state.abertura.id;
  await amb.notificarAuth();
  assert.equal(amb.estado().owner, OTHER);
  assert.equal(amb.estado().state.abertura.id, idsAntes);
  assert.equal(amb.texto("painelPrejuizoAnterior"), "R$ 1.134,56");

  // Novo carregamento pendente e logout antes da resposta: nada vaza depois.
  const pendenteLogoutAbertura = deferred();
  const pendenteLogoutCreditos = deferred();
  const pendenteLogoutNotas = deferred();
  amb.ctl.hooks.carregarDados = () => pendenteLogoutAbertura.promise;
  amb.ctl.hooks.carregarCreditos = () => pendenteLogoutCreditos.promise;
  amb.ctl.hooks.listarNotasCompletas = () => pendenteLogoutNotas.promise;
  amb.ctl.owner = null;
  await amb.notificarAuth();
  const deslogado = amb.estado();
  assert.equal(deslogado.owner, null);
  assert.equal(deslogado.status, "sem_sessao");
  assert.equal(deslogado.statusCreditos, "sem_sessao");
  assert.equal(deslogado.statusApuracao, "sem_sessao");
  assert.equal(deslogado.state.notas.length, 0);
  assert.equal(deslogado.state.lotes.length, 0);
  assert.equal(deslogado.state.abertura, null);
  assert.equal(deslogado.dadosApuracao, null);
  assert.doesNotMatch(amb.html("aberturaResumo"), /1\.234,56/);
  assert.doesNotMatch(amb.texto("painelPrejuizoAnterior"), /1\.134,56/);
  assert.equal(amb.texto("painelPrejuizoAnterior"), "n/c");
  assert.match(amb.texto("painelPrejuizoAnteriorInfo"), /Aguardando sessão autenticada/);

  // Respostas atrasadas da sessão anterior são descartadas.
  pendenteLogoutAbertura.resolve({
    data: {
      opening_balances: clone(amb.ctl.opening_balances),
      monthly_conferences: []
    },
    error: null
  });
  pendenteLogoutCreditos.resolve({ data: clone(creditosPayload(OTHER)), error: null });
  pendenteLogoutNotas.resolve({ data: clone(fixtureBase(OTHER).notas), error: null });
  await amb.aguardar();
  const depois = amb.estado();
  assert.equal(depois.owner, null);
  assert.equal(depois.status, "sem_sessao");
  assert.equal(depois.statusCreditos, "sem_sessao");
  assert.equal(depois.statusApuracao, "sem_sessao");
  assert.equal(depois.state.abertura, null);
  assert.equal(depois.state.notas.length, 0);
  assert.equal(depois.state.lotes.length, 0);
  assert.equal(depois.dadosApuracao, null);
  assert.doesNotMatch(amb.html("aberturaResumo"), /1\.234,56/);
  assert.doesNotMatch(amb.texto("painelPrejuizoAnterior"), /1\.134,56/);
  assert.equal(amb.texto("painelPrejuizoAnterior"), "n/c");
});

test("Cenário E: falha total do M2 não derruba M3 e cada card mostra motivo próprio sem zero confirmado", async () => {
  const ambiente = criarAmbienteRemoto(Object.assign(fixtureBase(OWNER, { commomNote: false }), {
    erroNotas: "notas offline"
  }));
  await ambiente.iniciar();
  const e = ambiente.estado();
  // Módulo 2 indisponível por falha própria.
  assert.equal(e.statusApuracao, "error");
  assert.match(e.erroApuracao, /notas offline/);
  assert.equal(e.dadosApuracao, null);
  // Módulo 3A e 3B continuam prontos e exibindo os dados homologados.
  assert.equal(e.status, "ready");
  assert.equal(e.statusCreditos, "ready");
  assert.equal(e.state.lotes.length, 1);
  assert.match(ambiente.html("aberturaResumo"), /31\.589,37/);
  assert.match(ambiente.html("aberturaComumResumo"), /706,46/);
  assert.match(ambiente.tbody("#tLotes tbody").innerHTML, /homologado/);
  assert.equal(ambiente.texto("painelPrejuizoAnterior"), "R$ 31.589,37");

  // Indicadores do Módulo 2 ficam indisponíveis com mensagem própria, nunca 0.
  assert.equal(ambiente.texto("painelDarf"), "n/c");
  assert.match(ambiente.texto("painelDarfInfo"), /notas offline/);
  assert.equal(ambiente.texto("painelSaldo"), "n/c");
  assert.equal(ambiente.texto("painelSwingVendas"), "n/c");
  assert.equal(ambiente.texto("painelSwingResultado"), "n/c");
  assert.match(ambiente.texto("painelSwingVendasInfo"), /notas offline/);
  const aviso = ambiente.texto("painelApuracaoAviso");
  assert.match(aviso, /notas offline/);
  assert.equal(ambiente.el("painelApuracaoAviso").hidden, false);

  // Nenhuma escrita/persistência fiscal no navegador.
  assert.equal(ambiente.ctl.escritas.length, 0);
  const chavesFiscais = [...ambiente.armazenamentoLocal.keys()].filter((k) => /fiscal/i.test(k));
  assert.deepEqual(chavesFiscais, []);
  const chavesSessaoFiscais = [...ambiente.armazenamentoSessao.keys()].filter((k) => /fiscal/i.test(k));
  assert.deepEqual(chavesSessaoFiscais, []);
});

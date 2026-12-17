"use strict";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const webcrypto = require("node:crypto").webcrypto;

const RAIZ = path.resolve(__dirname, "..");
const AUTH = path.join(RAIZ, "site-fiscal", "auth.js");
const AUTH_SOURCE = fs.readFileSync(AUTH, "utf8");

const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";
const OPENING_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OPENING_ID_2 = "abababab-abab-4bab-8bab-abababababab";
const CONF_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const LEGACY_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const HASH = "a".repeat(64);

let fetchOriginal = null;
let fetchCalls = 0;

function fetchProibido() {
  fetchCalls += 1;
  throw new Error("fetch real proibido nos testes");
}

before(function () {
  fetchOriginal = globalThis.fetch;
  globalThis.fetch = fetchProibido;
});

after(function () {
  globalThis.fetch = fetchOriginal;
});

function usuario(id, email) {
  return { id: id, email: email };
}

function elemento() {
  return {
    value: "",
    textContent: "",
    innerHTML: "",
    hidden: false,
    disabled: false,
    className: "",
    children: [],
    listeners: Object.create(null),
    atributos: Object.create(null),
    addEventListener: function (tipo, cb) { this.listeners[tipo] = cb; },
    setAttribute: function (nome, valor) { this.atributos[nome] = valor; },
    appendChild: function (filho) { this.children.push(filho); return filho; },
    click: function (evento) {
      if (this.listeners.click) return this.listeners.click(evento || { preventDefault: function () {} });
    },
    focus: function () {},
    remove: function () {},
    querySelector: function () { return null; }
  };
}

function documentoFake() {
  const elementos = new Map();
  return {
    domReady: null,
    getElementById: function (id) {
      if (!elementos.has(id)) elementos.set(id, elemento());
      return elementos.get(id);
    },
    createElement: function () { return elemento(); },
    addEventListener: function (tipo, cb) {
      if (tipo === "DOMContentLoaded") this.domReady = cb;
    }
  };
}

function harness(opcoes) {
  const cfg = Object.assign({}, opcoes || {});
  const estado = {
    session: cfg.session !== undefined ? cfg.session : { user: usuario(USER_A, "a@example.com") },
    user: cfg.user !== undefined ? cfg.user : usuario(USER_A, "a@example.com"),
    calls: [],
    fromHandler: cfg.fromHandler || null,
    authCallbacks: [],
    schemaCalls: []
  };

  function query(tabela) {
    const info = { tabela: tabela, operacao: "select", colunas: null, payload: null, filtros: [], limite: null, ordem: null };
    function executar(unico) {
      estado.calls.push({
        tabela: info.tabela,
        operacao: info.operacao,
        colunas: info.colunas,
        payload: info.payload,
        filtros: info.filtros.slice(),
        limite: info.limite,
        ordem: info.ordem,
        unico: unico
      });
      if (estado.fromHandler) {
        return Promise.resolve(estado.fromHandler({
          tabela: info.tabela,
          operacao: info.operacao,
          payload: info.payload,
          colunas: info.colunas,
          filtros: info.filtros.slice(),
          limite: info.limite,
          ordem: info.ordem,
          unico: unico
        }));
      }
      if (info.operacao === "select") return Promise.resolve({ data: [], error: null, status: 200 });
      return Promise.resolve({ data: null, error: null, status: 200 });
    }
    const q = {
      select: function (colunas) {
        if (info.operacao !== "insert" && info.operacao !== "update") info.operacao = "select";
        info.colunas = colunas;
        return q;
      },
      insert: function (payload) { info.operacao = "insert"; info.payload = payload; return q; },
      update: function (payload) { info.operacao = "update"; info.payload = payload; return q; },
      eq: function (coluna, valor) { info.filtros.push([coluna, valor]); return q; },
      order: function (coluna, opcoesOrdem) { info.ordem = { coluna: coluna, opcoes: opcoesOrdem }; return q; },
      limit: function (n) { info.limite = n; return q; },
      single: function () { return executar(true); },
      maybeSingle: function () { return executar(true); },
      then: function (resolve, reject) { return executar(false).then(resolve, reject); }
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
    getItem: key => sessStore.has(key) ? sessStore.get(key) : null,
    setItem: (key, value) => sessStore.set(key, String(value)),
    removeItem: key => sessStore.delete(key)
  };
  const localStore = new Map();
  const localStorage = {
    getItem: key => localStore.has(key) ? localStore.get(key) : null,
    setItem: (key, value) => localStore.set(key, String(value)),
    removeItem: key => localStore.delete(key)
  };
  const contexto = {
    console: { log: function () {}, warn: function () {}, error: function () {} },
    document: documento,
    setTimeout: setTimeout,
    clearTimeout: clearTimeout,
    Promise: Promise,
    crypto: webcrypto,
    Date: Date,
    Math: Math,
    JSON: JSON,
    Number: Number,
    String: String,
    Array: Array,
    Object: Object,
    RegExp: RegExp,
    Error: Error,
    TypeError: TypeError,
    Set: Set,
    Map: Map,
    isFinite: isFinite,
    isNaN: isNaN,
    parseInt: parseInt,
    parseFloat: parseFloat,
    alert: function () {},
    confirm: function () { return true; },
    fetch: fetchProibido,
    location: { reload: function () {} },
    URL: URL,
    TextEncoder: TextEncoder,
    sessionStorage: sessionStorage,
    localStorage: localStorage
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
  vm.runInContext(AUTH_SOURCE, contexto, { filename: AUTH });

  return {
    contexto: contexto,
    estado: estado,
    documento: documento,
    FiscalAuth: contexto.FiscalAuth,
    FiscalAuthDados: contexto.FiscalAuthDados,
    iniciar: async function () {
      await documento.domReady();
      await contexto.FiscalAuth.whenReady();
    },
    sair: async function () {
      await documento.getElementById("btnLogout").listeners.click();
    }
  };
}

function saldoValido(overrides) {
  return Object.assign({
    id: OPENING_ID,
    owner_id: USER_A,
    modality: "day_trade",
    amount: "12345.67",
    base_date: "2025-12-31",
    origin_year: 2025,
    tax_exercise: 2026,
    first_usable_month: "2026-01-01",
    status: "homologado",
    source_kind: "declaracao_irpf",
    source_reference: "Declaracoes IRPF",
    evidence_reference: "Declaracoes de Imposto de Renda",
    evidence_items: ["homologacao: Declaracoes de Imposto de Renda"],
    observation: "Manter observacao integral; retificacao futura.",
    responsible: "responsavel sintetico",
    homologation: {
      who: "responsavel sintetico",
      at: "2026-12-16T19:26:46.932Z",
      evidence: "Declaracoes de Imposto de Renda",
      confirmacao_independencia: true
    },
    legacy_record_id: LEGACY_ID,
    source_snapshot_sha256: HASH,
    created_at: "2026-12-16T19:24:03.974Z",
    updated_at: "2026-12-16T19:26:46.932Z"
  }, overrides || {});
}

function payloadSaldoValido(overrides) {
  const row = saldoValido(overrides);
  delete row.id;
  delete row.owner_id;
  delete row.created_at;
  delete row.updated_at;
  return row;
}

function conferenciaValida(overrides) {
  return Object.assign({
    id: CONF_ID,
    owner_id: USER_A,
    competence_month: "2026-01-01",
    status: "sem_operacoes",
    occurred_at: "2026-12-16T19:29:11.379Z",
    who: "responsavel sintetico",
    note: "Confirmado: sem operacoes.",
    reopened_at: null,
    source_snapshot_sha256: HASH,
    created_at: "2026-12-16T19:29:11.379Z",
    updated_at: "2026-12-16T19:29:11.379Z"
  }, overrides || {});
}

test("ponte de dados: API congelada e sem cliente ou tokens", async function () {
  const h = harness();
  await h.iniciar();
  assert.deepEqual(Object.keys(h.FiscalAuthDados).sort(), [
    "atualizarAbertura", "carregar", "inserirAbertura", "salvarConferencia"
  ]);
  assert.equal(Object.isFrozen(h.FiscalAuthDados), true);
  assert.equal(h.FiscalAuthDados.client, undefined);
  assert.equal(h.FiscalAuthDados.session, undefined);
  assert.equal(h.FiscalAuthDados.access_token, undefined);
  assert.equal(h.FiscalAuthDados.refresh_token, undefined);
});

test("ponte de dados: sem sessao e owner divergente falham sem consultar schema", async function () {
  const semSessao = harness({ session: null, user: null });
  await semSessao.iniciar();
  const r1 = await semSessao.FiscalAuthDados.carregar({ expectedUserId: USER_A });
  assert.equal(r1.error.code, "PGRST301");
  assert.equal(semSessao.estado.schemaCalls.length, 0);

  const h = harness();
  await h.iniciar();
  const r2 = await h.FiscalAuthDados.carregar({ expectedUserId: USER_B });
  assert.equal(r2.error.code, "42501");
  assert.equal(h.estado.schemaCalls.length, 0);
  const r3 = await h.FiscalAuthDados.inserirAbertura(payloadSaldoValido(), { expectedUserId: USER_B });
  assert.equal(r3.error.code, "42501");
  assert.equal(h.estado.schemaCalls.length, 0);
});

test("ponte de dados: leitura usa schema fiscal, filtra owner e valida resposta", async function () {
  const h = harness({
    fromHandler: function (c) {
      if (c.tabela === "opening_balances") return { data: [saldoValido()], error: null, status: 200 };
      return { data: [conferenciaValida()], error: null, status: 200 };
    }
  });
  await h.iniciar();
  const r = await h.FiscalAuthDados.carregar({ expectedUserId: USER_A });
  assert.equal(r.error, null);
  assert.equal(r.data.opening_balances[0].status, "homologado");
  assert.deepEqual(h.estado.calls.map(x => x.tabela).sort(), ["monthly_conferences", "opening_balances"]);
  for (const c of h.estado.calls) {
    assert.ok(c.filtros.some(f => f[0] === "owner_id" && f[1] === USER_A));
  }
  assert.deepEqual(h.estado.schemaCalls, ["fiscal"]);
});

test("ponte de dados: resposta malformada, owner divergente e homologado incompleto sao recusados", async function () {
  const casos = [
    { data: null, error: null },
    { data: [saldoValido({ owner_id: USER_B })], error: null },
    { data: [saldoValido({ amount: "0.00" })], error: null },
    { data: [saldoValido({ status: "homologado", evidence_reference: null })], error: null },
    { data: [saldoValido({ homologation: { who: "x", at: "invalido", confirmacao_independencia: true } })], error: null },
    { data: [saldoValido({ homologation: { who: "x", at: "2026-12-16T19:26:46.932Z", confirmacao_independencia: false } })], error: null },
    { data: [saldoValido({ first_usable_month: "2026-01-02" })], error: null }
  ];
  for (const resposta of casos) {
    const h = harness({
      fromHandler: function (c) {
        if (c.tabela === "opening_balances") return resposta;
        return { data: [], error: null, status: 200 };
      }
    });
    await h.iniciar();
    const r = await h.FiscalAuthDados.carregar({ expectedUserId: USER_A });
    assert.ok(r.error, JSON.stringify(resposta));
    assert.equal(r.data, null);
  }
});

test("ponte de dados: erro de rede na leitura nao vira lista vazia", async function () {
  const h = harness({
    fromHandler: function () { return { data: null, error: { code: "NETWORK", message: "offline" }, status: 503 }; }
  });
  await h.iniciar();
  const r = await h.FiscalAuthDados.carregar({ expectedUserId: USER_A });
  assert.equal(r.error.code, "NETWORK");
  assert.equal(r.data, null);

  const h2 = harness({
    fromHandler: function () { throw new Error("network down"); }
  });
  await h2.iniciar();
  const r2 = await h2.FiscalAuthDados.carregar({ expectedUserId: USER_A });
  assert.equal(r2.error.code, "FISCAL_DATA_QUERY_FAILED");
  assert.equal(r2.data, null);
});

test("ponte de dados: geracao de auth alterada durante leitura e escrita bloqueia", async function () {
  let h;
  h = harness({
    fromHandler: function () {
      h.estado.authCallbacks.forEach(cb => cb("SIGNED_OUT", null));
      return { data: [], error: null, status: 200 };
    }
  });
  await h.iniciar();
  const r = await h.FiscalAuthDados.carregar({ expectedUserId: USER_A });
  assert.equal(r.error.code, "AUTH_CONTEXT_CHANGED");

  let h2;
  h2 = harness({
    fromHandler: function () {
      h2.estado.authCallbacks.forEach(cb => cb("SIGNED_OUT", null));
      return { data: saldoValido(), error: null, status: 201 };
    }
  });
  await h2.iniciar();
  const r2 = await h2.FiscalAuthDados.inserirAbertura(payloadSaldoValido(), { expectedUserId: USER_A });
  assert.equal(r2.error.code, "AUTH_CONTEXT_CHANGED");
  assert.equal(r2.data, null);
});

test("ponte de dados: insercao preserva homologado, evidencia e observacao sem rebaixar", async function () {
  let recebido = null;
  const h = harness({
    fromHandler: function (c) {
      recebido = c.payload;
      return { data: saldoValido({ observation: c.payload.observation, evidence_items: c.payload.evidence_items }), error: null, status: 201 };
    }
  });
  await h.iniciar();
  const payload = payloadSaldoValido({
    status: "homologado",
    observation: "Observacao integral preservada; mencao a retificacao futura.",
    evidence_reference: "Declaracoes de Imposto de Renda",
    evidence_items: ["homologacao: Declaracoes de Imposto de Renda"]
  });
  const r = await h.FiscalAuthDados.inserirAbertura(payload, { expectedUserId: USER_A });
  assert.equal(r.error, null);
  assert.equal(r.data.status, "homologado");
  assert.equal(recebido.status, "homologado");
  assert.equal(recebido.observation, "Observacao integral preservada; mencao a retificacao futura.");
  assert.deepEqual(recebido.evidence_items, ["homologacao: Declaracoes de Imposto de Renda"]);
  assert.equal(recebido.homologation.confirmacao_independencia, true);
  assert.equal(Object.prototype.hasOwnProperty.call(recebido, "owner_id"), false);
});

test("ponte de dados: source_kind relato_operador e aceito", async function () {
  let recebido = null;
  const h = harness({
    fromHandler: function (c) {
      recebido = c.payload;
      return { data: saldoValido({ source_kind: "relato_operador" }), error: null, status: 201 };
    }
  });
  await h.iniciar();
  const payload = payloadSaldoValido({ source_kind: "relato_operador" });
  const r = await h.FiscalAuthDados.inserirAbertura(payload, { expectedUserId: USER_A });
  assert.equal(r.error, null);
  assert.equal(recebido.source_kind, "relato_operador");
  assert.equal(r.data.source_kind, "relato_operador");
});

test("ponte de dados: homologado sem evidencia ou independencia e rejeitado", async function () {
  const h = harness();
  await h.iniciar();
  const semEvid = payloadSaldoValido({ status: "homologado", evidence_reference: null });
  const r1 = await h.FiscalAuthDados.inserirAbertura(semEvid, { expectedUserId: USER_A });
  assert.equal(r1.error.code, "22023");
  const semIndep = payloadSaldoValido({
    status: "homologado",
    homologation: { who: "x", at: "2026-12-16T19:26:46.932Z", confirmacao_independencia: false }
  });
  const r2 = await h.FiscalAuthDados.inserirAbertura(semIndep, { expectedUserId: USER_A });
  assert.equal(r2.error.code, "22023");
  assert.equal(h.estado.calls.length, 0);
});

test("ponte de dados: bootstrap insert-only e idempotente apenas quando conteudo e identico", async function () {
  const existente = saldoValido();
  const h = harness({
    fromHandler: function (c) {
      if (c.operacao === "insert") {
        return { data: null, error: { code: "23505", message: "duplicate key" }, status: 409 };
      }
      if (c.tabela === "opening_balances" && c.operacao === "select") {
        const filtroLegacy = c.filtros.some(f => f[0] === "legacy_record_id" && f[1] === LEGACY_ID);
        if (filtroLegacy) return { data: existente, error: null, status: 200 };
      }
      return { data: null, error: null, status: 200 };
    }
  });
  await h.iniciar();
  const r = await h.FiscalAuthDados.inserirAbertura(payloadSaldoValido(), { expectedUserId: USER_A });
  assert.equal(r.error, null);
  assert.equal(r.idempotent, true);
  assert.equal(r.data.id, OPENING_ID);
  assert.equal(h.estado.calls[0].operacao, "insert");
  assert.equal(h.estado.calls.some(c => c.operacao !== "select"), true);
  assert.equal(h.estado.calls.filter(c => c.operacao === "insert").length, 1);
});

test("ponte de dados: conflito quando registro remoto existente diverge", async function () {
  const divergente = saldoValido({ amount: "999.99", observation: "outra observacao" });
  const h = harness({
    fromHandler: function (c) {
      if (c.operacao === "insert") {
        return { data: null, error: { code: "23505", message: "duplicate key" }, status: 409 };
      }
      if (c.tabela === "opening_balances" && c.operacao === "select") {
        return { data: divergente, error: null, status: 200 };
      }
      return { data: null, error: null, status: 200 };
    }
  });
  await h.iniciar();
  const r = await h.FiscalAuthDados.inserirAbertura(payloadSaldoValido(), { expectedUserId: USER_A });
  assert.equal(r.data, null);
  assert.equal(r.error.code, "FISCAL_OPENING_CONFLICT");
  assert.equal(r.error.status, 409);
});

test("ponte de dados: falha de rede na escrita fica indeterminada e nao inventa sucesso", async function () {
  const h = harness({
    fromHandler: function (c) {
      if (c.operacao === "insert") throw new Error("network timeout");
      return { data: [], error: null, status: 200 };
    }
  });
  await h.iniciar();
  const r = await h.FiscalAuthDados.inserirAbertura(payloadSaldoValido(), { expectedUserId: USER_A });
  assert.equal(r.data, null);
  assert.equal(r.error.code, "FISCAL_OPENING_INSERT_INDETERMINATE");
});

test("ponte de dados: atualizacao exige id, owner e updated_at e confirma o retorno", async function () {
  const atualizado = saldoValido({ status: "homologado", updated_at: "2026-12-17T10:00:00Z" });
  const h = harness({
    fromHandler: function (c) {
      assert.equal(c.operacao, "update");
      assert.ok(c.filtros.some(f => f[0] === "owner_id" && f[1] === USER_A));
      assert.ok(c.filtros.some(f => f[0] === "id" && f[1] === OPENING_ID));
      assert.ok(c.filtros.some(f => f[0] === "updated_at" && f[1] === "2026-12-16T19:26:46.932Z"));
      return { data: atualizado, error: null, status: 200 };
    }
  });
  await h.iniciar();
  const r = await h.FiscalAuthDados.atualizarAbertura({
    id: OPENING_ID,
    expectedUpdatedAt: "2026-12-16T19:26:46.932Z",
    patch: { status: "homologado" }
  }, { expectedUserId: USER_A });
  assert.equal(r.error, null);
  assert.equal(r.data.status, "homologado");
});

test("ponte de dados: divergencia de updated_at vira conflito visivel", async function () {
  const h = harness({ fromHandler: function () { return { data: null, error: null, status: 200 }; } });
  await h.iniciar();
  const r = await h.FiscalAuthDados.atualizarAbertura({
    id: OPENING_ID,
    expectedUpdatedAt: "2026-12-16T19:26:46.932Z",
    patch: { status: "homologado" }
  }, { expectedUserId: USER_A });
  assert.equal(r.error.code, "FISCAL_OPENING_CONFLICT");
  assert.equal(r.error.status, 409);
});

test("ponte de dados: conferencia insert-only e idempotente/conflito por competencia", async function () {
  const payload = {
    competence_month: "2026-01-01",
    status: "sem_operacoes",
    occurred_at: "2026-12-16T19:29:11.379Z",
    who: "responsavel sintetico",
    note: "Confirmado: sem operacoes.",
    reopened_at: null,
    source_snapshot_sha256: HASH
  };
  const existente = conferenciaValida();
  let h = harness({
    fromHandler: function (c) {
      if (c.operacao === "insert") return { data: null, error: { code: "23505", message: "duplicate" }, status: 409 };
      if (c.tabela === "monthly_conferences" && c.operacao === "select") return { data: existente, error: null, status: 200 };
      return { data: null, error: null, status: 200 };
    }
  });
  await h.iniciar();
  let r = await h.FiscalAuthDados.salvarConferencia({ row: payload }, { expectedUserId: USER_A });
  assert.equal(r.error, null);
  assert.equal(r.idempotent, true);

  h = harness({
    fromHandler: function (c) {
      if (c.operacao === "insert") return { data: null, error: { code: "23505", message: "duplicate" }, status: 409 };
      if (c.tabela === "monthly_conferences" && c.operacao === "select") {
        return { data: conferenciaValida({ status: "conferido", note: "divergente" }), error: null, status: 200 };
      }
      return { data: null, error: null, status: 200 };
    }
  });
  await h.iniciar();
  r = await h.FiscalAuthDados.salvarConferencia({ row: payload }, { expectedUserId: USER_A });
  assert.equal(r.error.code, "FISCAL_CONFERENCE_CONFLICT");
  assert.equal(r.error.status, 409);
});

test("ponte de dados: nenhuma chamada fetch ocorreu", function () {
  assert.equal(fetchCalls, 0);
});

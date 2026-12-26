"use strict";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const webcrypto = require("node:crypto").webcrypto;
const rpc = require("../site-fiscal/fiscal-nota-rpc.js");

const RAIZ = path.resolve(__dirname, "..");
const AUTH = path.join(RAIZ, "site-fiscal", "auth.js");
const AUTH_SOURCE = fs.readFileSync(AUTH, "utf8");

const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";
const CLIENT_ID = "33333333-3333-4333-8333-333333333333";
const LINE_ID = "44444444-4444-4444-8444-444444444444";
const BROKER_ID = "55555555-5555-4555-8555-555555555555";
const ACCOUNT_ID = "66666666-6666-4666-8666-666666666666";
const TRADE_ID = "77777777-7777-4777-8777-777777777777";
const REMOTE_ID = "88888888-8888-4888-8888-888888888888";

let fetchOriginal = null;
let fetchCalls = 0;

function fetchProibido() {
  fetchCalls += 1;
  throw new Error("fetch real nao permitido nos testes");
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

function conteudoValido() {
  return {
    schema: "fiscal-nota-v2",
    header: {
      account_id: ACCOUNT_ID,
      broker_id: BROKER_ID,
      mode: "day_trade_futuros",
      note_number: "1",
      note_sheet: 1,
      trade_date: "2026-12-03"
    },
    lines: [{
      client_line_id: LINE_ID,
      direction: "D",
      fees: 0,
      gross_value: 100,
      irrf: 0,
      line_number: 1,
      modality: "day_trade",
      price: 100,
      quantity: 1,
      side: "compra",
      ticker: "WDO F27"
    }],
    summary: {
      gross_value: 100,
      irrf: 0,
      irrf_day_trade: 0,
      total_conference: null,
      total_costs: 0,
      total_net: 100
    }
  };
}

function argumentosValidos() {
  return {
    p_client_id: CLIENT_ID,
    p_content: conteudoValido(),
    p_supersedes_id: null
  };
}

function respostaCriada(args) {
  return {
    status: "created",
    replayed: false,
    id: REMOTE_ID,
    client_id: args.p_client_id,
    version: 1,
    note_status: "lancada",
    supersedes_id: args.p_supersedes_id,
    line_count: args.p_content.lines.length,
    content_sha256: "a".repeat(64),
    line_ids: args.p_content.lines.map(function (linha) {
      return {
        line_number: linha.line_number,
        client_line_id: linha.client_line_id,
        trade_id: TRADE_ID
      };
    }),
    created_at: "2026-12-08T12:00:00.000Z"
  };
}

function criarElemento(id) {
  return {
    id: id || "",
    value: "",
    textContent: "",
    innerHTML: "",
    hidden: false,
    disabled: false,
    className: "",
    filhos: [],
    listeners: Object.create(null),
    atributos: Object.create(null),
    addEventListener: function (tipo, callback) {
      this.listeners[tipo] = callback;
    },
    setAttribute: function (nome, valor) {
      this.atributos[nome] = valor;
    },
    appendChild: function (filho) {
      this.filhos.push(filho);
      return filho;
    },
    click: function (evento) {
      if (this.listeners.click) {
        return this.listeners.click(evento || { preventDefault: function () {} });
      }
    },
    focus: function () {},
    remove: function () {},
    querySelector: function () { return null; }
  };
}

function criarDocumento() {
  const elementos = new Map();
  const documento = {
    domReady: null,
    getElementById: function (id) {
      if (!elementos.has(id)) elementos.set(id, criarElemento(id));
      return elementos.get(id);
    },
    createElement: function (tag) {
      return criarElemento(tag);
    },
    addEventListener: function (tipo, callback) {
      if (tipo === "DOMContentLoaded") this.domReady = callback;
    },
    dispararDomReady: function () {
      if (typeof this.domReady !== "function") {
        throw new Error("DOMContentLoaded nao registrado");
      }
      return this.domReady();
    }
  };
  return documento;
}

function criarSdk(opcoes) {
  const estado = {
    session: opcoes && opcoes.session !== undefined ? opcoes.session : null,
    user: opcoes && opcoes.user !== undefined ? opcoes.user : null,
    loginUser: opcoes && opcoes.loginUser ? opcoes.loginUser : null,
    loginSession: opcoes && opcoes.loginSession ? opcoes.loginSession : null,
    rpcHandler: opcoes && opcoes.rpcHandler ? opcoes.rpcHandler : null,
    catalogHandler: opcoes && opcoes.catalogHandler ? opcoes.catalogHandler : null,
    storageHandler: opcoes && opcoes.storageHandler ? opcoes.storageHandler : null,
    storageCalls: [],
    schemaCalls: [],
    rpcCalls: [],
    catalogCalls: [],
    signInCalls: [],
    signOutCalls: [],
    authCallbacks: [],
    createClientConfig: null
  };

  function criarQuery(schema, tabela) {
    const info = {
      schema: schema,
      tabela: tabela,
      operacao: null,
      colunas: null,
      payload: null,
      filtros: [],
      ordem: null,
      limite: null
    };
    const query = {
      select: function (colunas) {
        if (info.operacao !== "insert" && info.operacao !== "update") info.operacao = "select";
        info.colunas = colunas;
        return query;
      },
      insert: function (payload) {
        info.operacao = "insert";
        info.payload = payload;
        return query;
      },
      update: function (payload) {
        info.operacao = "update";
        info.payload = payload;
        return query;
      },
      eq: function (coluna, valor) {
        info.filtros.push([coluna, valor]);
        return query;
      },
      order: function (coluna, opcoesOrdem) {
        info.ordem = { coluna: coluna, opcoes: opcoesOrdem };
        return query;
      },
      limit: function (quantidade) {
        info.limite = quantidade;
        return query;
      },
      single: function () { return executar(true); },
      maybeSingle: function () { return executar(true); },
      then: function (resolve, reject) { return executar(false).then(resolve, reject); }
    };

    function executar(unico) {
      estado.catalogCalls.push({
        schema: info.schema,
        tabela: info.tabela,
        operacao: info.operacao,
        colunas: info.colunas,
        payload: info.payload,
        filtros: info.filtros.slice(),
        ordem: info.ordem,
        limite: info.limite,
        unico: unico
      });
      if (estado.catalogHandler) {
        return Promise.resolve(estado.catalogHandler(
          info.tabela,
          info.operacao,
          info.payload,
          {
            schema: info.schema,
            colunas: info.colunas,
            filtros: info.filtros.slice(),
            ordem: info.ordem,
            limite: info.limite,
            unico: unico
          }
        ));
      }
      if (info.operacao === "select") {
        return Promise.resolve({ data: [], error: null, status: 200 });
      }
      return Promise.resolve({ data: null, error: null, status: 200 });
    }

    return query;
  }

  const cliente = {
    auth: {
      getSession: function () {
        return Promise.resolve({ data: { session: estado.session }, error: null });
      },
      getUser: function () {
        return Promise.resolve({ data: { user: estado.user }, error: null });
      },
      signInWithPassword: function (credenciais) {
        estado.signInCalls.push({
          email: credenciais.email,
          password: credenciais.password
        });
        const novoUsuario = estado.loginUser || estado.user;
        const novaSessao = estado.loginSession || (novoUsuario ? { user: novoUsuario } : null);
        estado.user = novoUsuario;
        estado.session = novaSessao;
        return Promise.resolve({
          data: { user: novoUsuario, session: novaSessao },
          error: null
        });
      },
      signOut: function (opcoesSaida) {
        estado.signOutCalls.push(opcoesSaida);
        estado.session = null;
        estado.user = null;
        return Promise.resolve({ error: null });
      },
      onAuthStateChange: function (callback) {
        estado.authCallbacks.push(callback);
        return { data: { subscription: { unsubscribe: function () {} } } };
      }
    },
    storage: {
      from: function (bucket) {
        return {
          upload: function (storagePath, file, options) {
            estado.storageCalls.push({ operation: "upload", bucket: bucket, path: storagePath, file: file, options: options });
            if (estado.storageHandler) return Promise.resolve(estado.storageHandler("upload", bucket, storagePath, file, options));
            return Promise.resolve({ data: { path: storagePath }, error: null });
          },
          remove: function (paths) {
            estado.storageCalls.push({ operation: "remove", bucket: bucket, paths: paths });
            if (estado.storageHandler) return Promise.resolve(estado.storageHandler("remove", bucket, paths));
            return Promise.resolve({ data: paths, error: null });
          }
        };
      }
    },
    schema: function (nome) {
      estado.schemaCalls.push(nome);
      return {
        rpc: function (funcao, args) {
          estado.rpcCalls.push({ schema: nome, funcao: funcao, args: args });
          if (estado.rpcHandler) return estado.rpcHandler(funcao, args, estado);
          return Promise.resolve({ data: null, error: null, status: 200 });
        },
        from: function (tabela) {
          return criarQuery(nome, tabela);
        }
      };
    }
  };

  const sdk = {
    createClient: function (url, chave, configuracao) {
      estado.createClientConfig = {
        url: url,
        chave: chave,
        configuracao: configuracao
      };
      return cliente;
    }
  };

  return { sdk: sdk, estado: estado };
}

function criarHarness(opcoes) {
  const fake = criarSdk(opcoes || {});
  const documento = criarDocumento();
  const sessionStore = new Map();
  const sessionStorageFake = {
    getItem: key => sessionStore.has(key) ? sessionStore.get(key) : null,
    setItem: (key, value) => sessionStore.set(key, String(value)),
    removeItem: key => sessionStore.delete(key),
    _store: sessionStore
  };
  const localStore = new Map([["sb-example-auth-token", "legacy-auth-token"]]);
  const localStorageFake = {
    getItem: key => localStore.has(key) ? localStore.get(key) : null,
    setItem: (key, value) => localStore.set(key, String(value)),
    removeItem: key => localStore.delete(key),
    _store: localStore
  };
  const contexto = {
    FiscalNotaRpc: rpc,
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
    File: File,
    Blob: Blob,
    TextEncoder: TextEncoder,
    sessionStorage: sessionStorageFake,
    localStorage: localStorageFake
  };
  contexto.window = contexto;
  contexto.globalThis = contexto;
  contexto.self = contexto;
  contexto.FISCAL_CONFIG = {
    supabaseUrl: "https://example.supabase.co",
    supabasePublishableKey: "sb_publishable_teste_local"
  };
  contexto.supabase = fake.sdk;
  vm.createContext(contexto);
  vm.runInContext(AUTH_SOURCE, contexto, { filename: AUTH });

  const harness = {
    contexto: contexto,
    documento: documento,
    estado: fake.estado,
    FiscalAuth: contexto.FiscalAuth,
    FiscalAuthDayTrade: contexto.FiscalAuthDayTrade,
    FiscalAuthRisco: contexto.FiscalAuthRisco,
    FiscalAuthDados: contexto.FiscalAuthDados,
    FiscalAuthCredito: contexto.FiscalAuthCredito,
    sessionStorage: sessionStorageFake,
    localStorage: localStorageFake,
    elemento: function (id) { return documento.getElementById(id); },
    iniciar: async function () {
      await documento.dispararDomReady();
      await contexto.FiscalAuth.whenReady();
    },
    entrar: async function (email, senha) {
      const form = documento.getElementById("loginForm");
      documento.getElementById("authEmail").value = email;
      documento.getElementById("authPassword").value = senha;
      assert.equal(typeof form.listeners.submit, "function");
      await form.listeners.submit({ preventDefault: function () {} });
    },
    sair: async function () {
      const botao = documento.getElementById("btnLogout");
      assert.equal(typeof botao.listeners.click, "function");
      await botao.listeners.click();
    },
    emitirAuth: function (evento, sessao) {
      fake.estado.authCallbacks.forEach(function (callback) {
        callback(evento, sessao);
      });
    }
  };
  return harness;
}

async function harnessAutenticado(opcoes) {
  const harness = criarHarness(Object.assign({
    session: { user: usuario(USER_A, "a@example.com") },
    user: usuario(USER_A, "a@example.com"),
    loginUser: usuario(USER_B, "b@example.com"),
    loginSession: { user: usuario(USER_B, "b@example.com") }
  }, opcoes || {}));
  await harness.iniciar();
  return harness;
}

function assertBloqueado(resultado, harness, codigo) {
  assert.equal(resultado.data, null);
  assert.ok(resultado.error);
  assert.equal(resultado.error.code, codigo);
  assert.equal(harness.estado.schemaCalls.length, 0);
  assert.equal(harness.estado.rpcCalls.length, 0);
}

test("inicializacao ainda nao concluida bloqueia createNote", async function () {
  const harness = criarHarness({
    session: { user: usuario(USER_A, "a@example.com") },
    user: usuario(USER_A, "a@example.com")
  });
  assert.equal(harness.FiscalAuth.isReady(), false);
  const resultado = await harness.FiscalAuth.createNote(
    argumentosValidos(),
    { expectedUserId: USER_A }
  );
  assertBloqueado(resultado, harness, "PGRST301");
});

test("usuario nao autenticado bloqueia createNote", async function () {
  const harness = criarHarness({ session: null, user: null });
  await harness.iniciar();
  assert.equal(harness.FiscalAuth.isReady(), true);
  assert.equal(harness.FiscalAuth.isAuthenticated(), false);
  const resultado = await harness.FiscalAuth.createNote(
    argumentosValidos(),
    { expectedUserId: USER_A }
  );
  assertBloqueado(resultado, harness, "PGRST301");
});

test("sessao nao validada bloqueia createNote", async function () {
  const harness = criarHarness({
    session: { user: usuario(USER_A, "a@example.com") },
    user: null
  });
  await harness.iniciar();
  assert.equal(harness.FiscalAuth.isReady(), true);
  assert.equal(harness.FiscalAuth.isAuthenticated(), false);
  const resultado = await harness.FiscalAuth.createNote(
    argumentosValidos(),
    { expectedUserId: USER_A }
  );
  assertBloqueado(resultado, harness, "PGRST301");
});

test("expectedUserId ausente, invalido ou diferente bloqueia", async function () {
  const harness = await harnessAutenticado();
  const casos = [
    undefined,
    {},
    { expectedUserId: "" },
    { expectedUserId: 123 },
    { expectedUserId: USER_B },
    { expectedUserId: USER_A, extra: true }
  ];
  for (const opcoes of casos) {
    const resultado = await harness.FiscalAuth.createNote(argumentosValidos(), opcoes);
    assertBloqueado(resultado, harness, "42501");
  }
});

test("argumentos invalidos ou com chaves inesperadas bloqueiam", async function () {
  const harness = await harnessAutenticado();
  const casos = [
    null,
    [],
    {},
    { p_client_id: CLIENT_ID, p_content: conteudoValido() },
    { p_client_id: CLIENT_ID, p_content: conteudoValido(), p_supersedes_id: null, extra: true },
    { p_client_id: "nao-e-uuid", p_content: conteudoValido(), p_supersedes_id: null },
    { p_client_id: CLIENT_ID, p_content: conteudoValido(), p_supersedes_id: "nao-e-uuid" },
    { p_client_id: CLIENT_ID, p_content: null, p_supersedes_id: null },
    { p_client_id: CLIENT_ID, p_content: [], p_supersedes_id: null }
  ];
  for (const args of casos) {
    const resultado = await harness.FiscalAuth.createNote(
      args,
      { expectedUserId: USER_A }
    );
    assertBloqueado(resultado, harness, "22023");
  }
});

test("chamada valida usa somente schema fiscal e create_note", async function () {
  let respostaRegistrada = null;
  const harness = await harnessAutenticado({
    rpcHandler: function (_funcao, args) {
      respostaRegistrada = {
        data: respostaCriada(args),
        error: null,
        status: 201,
        statusText: "Created"
      };
      return Promise.resolve(respostaRegistrada);
    }
  });
  const args = argumentosValidos();
  const resultado = await harness.FiscalAuth.createNote(
    args,
    { expectedUserId: USER_A }
  );

  assert.equal(resultado, respostaRegistrada);
  assert.equal(resultado.data.status, "created");
  assert.deepEqual(harness.estado.schemaCalls, ["fiscal"]);
  assert.equal(harness.estado.rpcCalls.length, 1);
  assert.equal(harness.estado.rpcCalls[0].schema, "fiscal");
  assert.equal(harness.estado.rpcCalls[0].funcao, "create_note");
  assert.equal(harness.estado.rpcCalls[0].args, args);
  const authConfig = harness.estado.createClientConfig.configuracao.auth;
  assert.equal(authConfig.persistSession, true);
  assert.equal(authConfig.storage, harness.sessionStorage);
  assert.equal(authConfig.storageKey, "fiscal-auth-session-v1");
  assert.equal(harness.localStorage.getItem("sb-example-auth-token"), null);
});

test("API publica permanece congelada e sem cliente ou tokens", async function () {
  const harness = await harnessAutenticado();
  const chaves = Array.from(Object.keys(harness.FiscalAuth)).sort();
  assert.deepEqual(chaves, [
    "createAccount",
    "createBroker",
    "createNote",
    "getUserId",
    "isAuthenticated",
    "isReady",
    "listAccounts",
    "listBrokers",
    "listInstruments",
    "onAuthChange",
    "whenReady"
  ]);
  assert.equal(Object.isFrozen(harness.FiscalAuth), true);
  assert.equal(typeof harness.FiscalAuth.createNote, "function");
  assert.equal(harness.FiscalAuth.rpc, undefined);
  assert.equal(harness.FiscalAuth.client, undefined);
  assert.equal(harness.FiscalAuth.session, undefined);
  assert.equal(harness.FiscalAuth.access_token, undefined);
  assert.equal(harness.FiscalAuth.refresh_token, undefined);
  assert.equal(harness.FiscalAuth.isReady(), true);
  assert.equal(harness.FiscalAuth.isAuthenticated(), true);
  assert.equal(harness.FiscalAuth.getUserId(), USER_A);
});


test("RPC Day Trade usa endpoint dedicado e valida usuario/contexto", async function () {
  let respostaRegistrada = null;
  const harness = await harnessAutenticado({
    rpcHandler: function (funcao, args) {
      respostaRegistrada = {
        data: respostaCriada(args),
        error: null,
        status: 201,
        statusText: "Created"
      };
      return Promise.resolve(respostaRegistrada);
    }
  });
  const args = argumentosValidos();
  const resultado = await harness.FiscalAuthDayTrade.createDayTradeNote(
    args,
    { expectedUserId: USER_A }
  );

  assert.equal(resultado, respostaRegistrada);
  assert.equal(harness.estado.schemaCalls.at(-1), "fiscal");
  assert.equal(harness.estado.rpcCalls.at(-1).funcao, "create_daytrade_note");
  assert.equal(harness.estado.rpcCalls.at(-1).args, args);
});


test("transmissor Day Trade chama somente create_daytrade_note", async function () {
  const chamadas = [];
  const envelope = argumentosValidos();
  const resultado = await rpc.transmitirNotaDayTrade({
    client: {
      rpc: function (nome, args) {
        chamadas.push({ nome: nome, args: args });
        return Promise.resolve({
          data: respostaCriada(args),
          error: null,
          status: 201
        });
      }
    },
    envelope: envelope,
    timeoutMs: 1000
  });

  assert.equal(resultado.ok, true);
  assert.equal(resultado.status, "created");
  assert.equal(chamadas.length, 1);
  assert.equal(chamadas[0].nome, "create_daytrade_note");
  assert.equal(chamadas[0].args.p_client_id, CLIENT_ID);
});

test("transmissor PDF Day Trade usa RPC dedicada e inclui source_import_id", async function () {
  const chamadas = [];
  const resultado = await rpc.transmitirNotaDayTradePdf({
    client: {
      rpc: function (nome, args) {
        chamadas.push({ nome: nome, args: args });
        return Promise.resolve({ data: respostaCriada(args), error: null, status: 201 });
      }
    },
    envelope: argumentosValidos(),
    sourceImportId: TRADE_ID,
    timeoutMs: 1000
  });
  assert.equal(resultado.ok, true);
  assert.equal(chamadas.length, 1);
  assert.equal(chamadas[0].nome, "create_daytrade_note_pdf");
  assert.equal(chamadas[0].args.p_source_import_id, TRADE_ID);
});

test("transmissor PDF Day Trade bloqueia import_id ausente antes da RPC", async function () {
  let chamadas = 0;
  const resultado = await rpc.transmitirNotaDayTradePdf({
    client: {
      rpc: function () {
        chamadas += 1;
        return Promise.resolve({ data: null, error: null });
      }
    },
    envelope: argumentosValidos()
  });
  assert.equal(resultado.ok, false);
  assert.equal(resultado.status, "rejected");
  assert.equal(resultado.error.kind, "validacao_local");
  assert.equal(chamadas, 0);
});

test("transmissor Day Trade bloqueia outros modos antes da RPC", async function () {
  let chamadas = 0;
  const envelope = argumentosValidos();
  envelope.p_content.header.mode = "acoes_a_vista";
  const resultado = await rpc.transmitirNotaDayTrade({
    client: {
      rpc: function () {
        chamadas += 1;
        return Promise.resolve({ data: null, error: null });
      }
    },
    envelope: envelope
  });

  assert.equal(resultado.ok, false);
  assert.equal(resultado.status, "rejected");
  assert.equal(resultado.error.kind, "validacao_local");
  assert.equal(chamadas, 0);
});

test("RPC Day Trade bloqueia A Vista, schema diferente e substituicao", async function () {
  const harness = await harnessAutenticado();
  const casos = [
    (function () { const x = argumentosValidos(); x.p_content.header.mode = "acoes_a_vista"; return x; })(),
    (function () { const x = argumentosValidos(); x.p_content.schema = "fiscal-nota-v3"; return x; })(),
    (function () { const x = argumentosValidos(); x.p_supersedes_id = REMOTE_ID; return x; })()
  ];
  for (const args of casos) {
    const resultado = await harness.FiscalAuthDayTrade.createDayTradeNote(
      args,
      { expectedUserId: USER_A }
    );
    assertBloqueado(resultado, harness, "22023");
  }
  assert.equal(harness.estado.rpcCalls.length, 0);
});

test("RPC Day Trade bloqueia expectedUserId ausente ou diferente", async function () {
  const harness = await harnessAutenticado();
  for (const opcoes of [undefined, {}, { expectedUserId: USER_B }]) {
    const resultado = await harness.FiscalAuthDayTrade.createDayTradeNote(
      argumentosValidos(),
      opcoes
    );
    assertBloqueado(resultado, harness, "42501");
  }
  assert.equal(harness.estado.rpcCalls.length, 0);
});

test("API Day Trade permanece congelada e nao expoe cliente ou tokens", async function () {
  const harness = await harnessAutenticado();
  assert.deepEqual(Array.from(Object.keys(harness.FiscalAuthDayTrade)).sort(), ["createDayTradeNote", "createDayTradePdfNote", "registrarPdfDayTrade"].sort());
  assert.equal(Object.isFrozen(harness.FiscalAuthDayTrade), true);
  assert.equal(typeof harness.FiscalAuthDayTrade.createDayTradePdfNote, "function");
  assert.equal(typeof harness.FiscalAuthDayTrade.registrarPdfDayTrade, "function");
  assert.equal(harness.FiscalAuthDayTrade.rpc, undefined);
  assert.equal(harness.FiscalAuthDayTrade.client, undefined);
  assert.equal(harness.FiscalAuthDayTrade.access_token, undefined);
  assert.equal(harness.FiscalAuthDayTrade.refresh_token, undefined);
});

test("RPC PDF Day Trade usa endpoint dedicado e preserva source_import_id", async function () {
  let respostaRegistrada = null;
  const harness = await harnessAutenticado({
    rpcHandler: function (funcao, args) {
      respostaRegistrada = {
        data: respostaCriada(args),
        error: null,
        status: 201
      };
      return Promise.resolve(respostaRegistrada);
    }
  });
  const args = Object.assign(argumentosValidos(), { p_source_import_id: TRADE_ID });
  const resultado = await harness.FiscalAuthDayTrade.createDayTradePdfNote(
    args,
    { expectedUserId: USER_A }
  );
  assert.equal(resultado, respostaRegistrada);
  assert.equal(harness.estado.rpcCalls.at(-1).funcao, "create_daytrade_note_pdf");
  assert.equal(harness.estado.rpcCalls.at(-1).args.p_source_import_id, TRADE_ID);
});

test("RPC PDF Day Trade bloqueia import_id invalido antes da RPC", async function () {
  const harness = await harnessAutenticado();
  const args = Object.assign(argumentosValidos(), { p_source_import_id: "nao-e-uuid" });
  const resultado = await harness.FiscalAuthDayTrade.createDayTradePdfNote(
    args,
    { expectedUserId: USER_A }
  );
  assertBloqueado(resultado, harness, "22023");
});

test("registro PDF Day Trade envia ao bucket privado e registra proveniencia", async function () {
  const storagePath = USER_A + "/" + REMOTE_ID + "/nota-daytrade.pdf";
  const harness = await harnessAutenticado({
    rpcHandler: function (funcao, args) {
      assert.equal(funcao, "register_daytrade_pdf_import_v1");
      assert.equal(args.p_storage_path, storagePath);
      assert.equal(args.p_parser, undefined);
      return Promise.resolve({
        data: {
          status: "created",
          document_id: REMOTE_ID,
          import_id: TRADE_ID,
          storage_path: storagePath,
          sha256: "a".repeat(64)
        },
        error: null,
        status: 200
      });
    }
  });
  const bytes = Uint8Array.from([37, 80, 68, 70, 45, 49]).buffer;
  const file = {
    name: "nota-daytrade.pdf",
    type: "application/octet-stream",
    size: 6,
    arrayBuffer: function () { return Promise.resolve(bytes); }
  };
  const args = {
    documentId: REMOTE_ID,
    importId: TRADE_ID,
    file: file,
    filename: file.name,
    tradeDate: "2026-12-03",
    noteNumber: "951.287",
    report: {
      mode: "day_trade_futuros",
      note_number: "951.287",
      trade_date: "2026-12-03",
      user_reviewed: true
    }
  };
  const resultado = await harness.FiscalAuthDayTrade.registrarPdfDayTrade(
    args,
    { expectedUserId: USER_A }
  );
  assert.equal(resultado.error, null);
  assert.equal(resultado.data.document_id, REMOTE_ID);
  assert.equal(resultado.data.import_id, TRADE_ID);
  assert.equal(harness.estado.storageCalls.length, 1);
  assert.equal(harness.estado.storageCalls[0].operation, "upload");
  assert.equal(harness.estado.storageCalls[0].bucket, "fiscal-documents");
  assert.equal(harness.estado.storageCalls[0].path, storagePath);
  assert.equal(harness.estado.storageCalls[0].file instanceof File, true);
  assert.equal(harness.estado.storageCalls[0].file.name, "nota-daytrade.pdf");
  assert.equal(harness.estado.storageCalls[0].file.type, "application/pdf");
  assert.equal(harness.estado.storageCalls[0].file.size, file.size);
  assert.equal(harness.estado.rpcCalls.length, 1);
  assert.equal(harness.estado.rpcCalls[0].args.p_mime_type, "application/pdf");
  assert.equal(harness.estado.rpcCalls[0].args.p_period_start, "2026-12-03");
});

test("registro PDF Day Trade interrompe diante de InvalidMimeType antes da RPC", async function () {
  const harness = await harnessAutenticado({
    storageHandler: function (operation, _bucket, _path, arquivo) {
      if (operation === "upload") {
        assert.equal(arquivo.type, "application/pdf");
        return {
          data: null,
          error: {
            name: "StorageApiError",
            statusCode: "415",
            message: "mime type application/pdf is not supported"
          }
        };
      }
      return { data: [], error: null };
    }
  });
  const bytes = Uint8Array.from([37, 80, 68, 70, 45, 49]).buffer;
  const file = {
    name: "nota-daytrade.pdf",
    type: "application/octet-stream",
    size: 6,
    arrayBuffer: function () { return Promise.resolve(bytes); }
  };
  const resultado = await harness.FiscalAuthDayTrade.registrarPdfDayTrade({
    documentId: REMOTE_ID,
    importId: TRADE_ID,
    file: file,
    filename: file.name,
    tradeDate: "2026-12-03",
    noteNumber: "951.287",
    report: { mode: "day_trade_futuros", note_number: "951.287", trade_date: "2026-12-03", user_reviewed: true }
  }, { expectedUserId: USER_A });
  assert.equal(resultado.data, null);
  assert.equal(resultado.error.code, "PDF_UPLOAD_REJECTED");
  assert.equal(resultado.error.status, 415);
  assert.equal(harness.estado.storageCalls.filter((call) => call.operation === "upload").length, 1);
  assert.equal(harness.estado.rpcCalls.length, 0);
  assert.equal(harness.estado.storageCalls.filter((call) => call.operation === "remove").length, 0);
});

test("registro PDF Day Trade reconcilia caminho ja enviado e retorna replay", async function () {
  const storagePath = USER_A + "/" + REMOTE_ID + "/nota-daytrade.pdf";
  const harness = await harnessAutenticado({
    storageHandler: function (operation) {
      if (operation === "upload") return { data: null, error: { statusCode: "409", message: "The resource already exists" } };
      return { data: [], error: null };
    },
    rpcHandler: function (funcao, args) {
      assert.equal(funcao, "register_daytrade_pdf_import_v1");
      assert.equal(args.p_storage_path, storagePath);
      return Promise.resolve({
        data: { status: "replayed", document_id: REMOTE_ID, import_id: TRADE_ID, storage_path: storagePath, sha256: "a".repeat(64) },
        error: null,
        status: 200
      });
    }
  });
  const bytes = Uint8Array.from([37, 80, 68, 70, 45, 49]).buffer;
  const file = {
    name: "nota-daytrade.pdf",
    type: "application/pdf",
    size: 6,
    arrayBuffer: function () { return Promise.resolve(bytes); }
  };
  const resultado = await harness.FiscalAuthDayTrade.registrarPdfDayTrade({
    documentId: REMOTE_ID,
    importId: TRADE_ID,
    file: file,
    filename: file.name,
    tradeDate: "2026-12-03",
    noteNumber: "951.287",
    report: { mode: "day_trade_futuros", note_number: "951.287", trade_date: "2026-12-03", user_reviewed: true }
  }, { expectedUserId: USER_A });
  assert.equal(resultado.error, null);
  assert.equal(resultado.data.status, "replayed");
  assert.equal(harness.estado.rpcCalls.length, 1);
  assert.equal(harness.estado.storageCalls.filter((call) => call.operation === "remove").length, 0);
});

test("registro PDF Day Trade bloqueia arquivo que nao e PDF antes do upload", async function () {
  const harness = await harnessAutenticado();
  const file = { name: "nota.txt", type: "text/plain", size: 6, arrayBuffer: function () { return Promise.resolve(new ArrayBuffer(6)); } };
  const resultado = await harness.FiscalAuthDayTrade.registrarPdfDayTrade({
    documentId: REMOTE_ID,
    importId: TRADE_ID,
    file: file,
    filename: file.name,
    tradeDate: "2026-12-03",
    noteNumber: "951.287",
    report: { mode: "day_trade_futuros", note_number: "951.287", trade_date: "2026-12-03", user_reviewed: true }
  }, { expectedUserId: USER_A });
  assert.equal(resultado.error.code, "PDF_HASH_FAILED");
  assert.equal(harness.estado.storageCalls.length, 0);
  assert.equal(harness.estado.rpcCalls.length, 0);
});

test("catalogo: listBrokers usa schema fiscal e somente id/name", async function () {
  let chamada = null;
  const harness = await harnessAutenticado({
    catalogHandler: function (tabela, operacao, payload, info) {
      chamada = { tabela: tabela, operacao: operacao, payload: payload, info: info };
      return { data: [{ id: BROKER_ID, name: "Clear" }], error: null, status: 200 };
    }
  });
  const resultado = await harness.FiscalAuth.listBrokers({ expectedUserId: USER_A });
  assert.deepEqual(resultado.data, [{ id: BROKER_ID, name: "Clear" }]);
  assert.equal(resultado.error, null);
  assert.equal(chamada.tabela, "brokers");
  assert.equal(chamada.operacao, "select");
  assert.equal(chamada.info.colunas, "id,name");
  assert.deepEqual(chamada.info.filtros, []);
  assert.equal(chamada.info.ordem.coluna, "name");
  assert.equal(harness.estado.schemaCalls[0], "fiscal");
  assert.equal(harness.estado.rpcCalls.length, 0);
});

test("catalogo: createBroker insere somente name e nao aceita owner", async function () {
  let payload = null;
  const harness = await harnessAutenticado({
    catalogHandler: function (tabela, operacao, dados) {
      if (tabela === "brokers" && operacao === "insert") {
        payload = dados;
        return { data: { id: BROKER_ID, name: "Clear" }, error: null, status: 201 };
      }
      throw new Error("chamada inesperada: " + tabela + "/" + operacao);
    }
  });
  const resultado = await harness.FiscalAuth.createBroker(
    { name: "Clear" },
    { expectedUserId: USER_A }
  );
  assert.equal(resultado.error, null);
  assert.equal(JSON.stringify(payload), JSON.stringify({ name: "Clear" }));
  assert.equal(Object.prototype.hasOwnProperty.call(payload, "owner_id"), false);
});

test("catalogo: listAccounts filtra pelo broker_id", async function () {
  let filtros = null;
  const harness = await harnessAutenticado({
    catalogHandler: function () {
      return { data: [], error: null, status: 200 };
    }
  });
  await harness.FiscalAuth.listAccounts({ broker_id: BROKER_ID }, { expectedUserId: USER_A });
  const chamada = harness.estado.catalogCalls[0];
  filtros = chamada.info ? chamada.info.filtros : chamada.filtros;
  assert.equal(chamada.tabela, "accounts");
  assert.equal(chamada.operacao, "select");
  assert.deepEqual(filtros, [["broker_id", BROKER_ID]]);
});

test("catalogo: createAccount verifica broker e insere somente broker_id/label", async function () {
  const chamadas = [];
  const harness = await harnessAutenticado({
    catalogHandler: function (tabela, operacao, dados, info) {
      chamadas.push({ tabela: tabela, operacao: operacao, dados: dados, info: info });
      if (tabela === "brokers" && operacao === "select") {
        return { data: { id: BROKER_ID }, error: null, status: 200 };
      }
      if (tabela === "accounts" && operacao === "insert") {
        return {
          data: { id: ACCOUNT_ID, broker_id: BROKER_ID, label: "Clear" },
          error: null,
          status: 201
        };
      }
      throw new Error("chamada inesperada");
    }
  });
  const resultado = await harness.FiscalAuth.createAccount(
    { broker_id: BROKER_ID, label: "Clear" },
    { expectedUserId: USER_A }
  );
  assert.equal(resultado.error, null);
  assert.equal(chamadas.length, 2);
  assert.equal(chamadas[0].tabela, "brokers");
  assert.equal(chamadas[0].info.unico, true);
  assert.equal(
    JSON.stringify(chamadas[0].info.filtros),
    JSON.stringify([["id", BROKER_ID], ["owner_id", USER_A]])
  );
  assert.equal(
    JSON.stringify(chamadas[1].dados),
    JSON.stringify({ broker_id: BROKER_ID, label: "Clear" })
  );
  assert.equal(Object.prototype.hasOwnProperty.call(chamadas[1].dados, "owner_id"), false);
});

test("catalogo: createAccount rejeita broker de outro usuario", async function () {
  const harness = await harnessAutenticado({
    catalogHandler: function (tabela, operacao) {
      if (tabela === "brokers" && operacao === "select") {
        return { data: null, error: null, status: 200 };
      }
      throw new Error("nao deveria inserir conta");
    }
  });
  const resultado = await harness.FiscalAuth.createAccount(
    { broker_id: BROKER_ID, label: "Clear" },
    { expectedUserId: USER_A }
  );
  assert.equal(resultado.data, null);
  assert.equal(resultado.error.code, "42501");
  assert.equal(harness.estado.catalogCalls.length, 1);
});

test("catalogo: listInstruments e somente leitura", async function () {
  const harness = await harnessAutenticado({
    catalogHandler: function (tabela, operacao, _dados, info) {
      assert.equal(tabela, "instruments");
      assert.equal(operacao, "select");
      assert.equal(info.colunas, "id,ticker,asset_category,expiry_date");
      return {
        data: [{ id: BROKER_ID, ticker: "WDO F27", asset_category: "futuro_dolar", expiry_date: "2027-01-04" }],
        error: null,
        status: 200
      };
    }
  });
  const resultado = await harness.FiscalAuth.listInstruments({ expectedUserId: USER_A });
  assert.equal(resultado.error, null);
  assert.equal(resultado.data[0].ticker, "WDO F27");
  assert.equal(harness.FiscalAuth.createInstrument, undefined);
  assert.equal(harness.FiscalAuth.updateInstrument, undefined);
});

test("catalogo: expectedUserId errado bloqueia sem chamar schema", async function () {
  const harness = await harnessAutenticado();
  const resultado = await harness.FiscalAuth.listBrokers({ expectedUserId: USER_B });
  assert.equal(resultado.data, null);
  assert.equal(resultado.error.code, "42501");
  assert.equal(harness.estado.schemaCalls.length, 0);
  assert.equal(harness.estado.catalogCalls.length, 0);
});

test("catalogo: logout durante operacao vira contexto alterado", async function () {
  let resolver = null;
  const pendente = new Promise(function (resolve) { resolver = resolve; });
  const harness = await harnessAutenticado({
    catalogHandler: function () { return pendente; }
  });
  const chamada = harness.FiscalAuth.listBrokers({ expectedUserId: USER_A });
  await Promise.resolve();
  await harness.sair();
  resolver({ data: [], error: null, status: 200 });
  const resultado = await chamada;
  assert.equal(resultado.data, null);
  assert.equal(resultado.error.code, "AUTH_CONTEXT_CHANGED");
  assert.equal(resultado.error.status, 503);
});

test("catalogo: troca de usuario durante operacao vira contexto alterado", async function () {
  let resolver = null;
  const pendente = new Promise(function (resolve) { resolver = resolve; });
  const harness = await harnessAutenticado({
    catalogHandler: function () { return pendente; }
  });
  const chamada = harness.FiscalAuth.listInstruments({ expectedUserId: USER_A });
  await Promise.resolve();
  await harness.sair();
  await harness.entrar("b@example.com", "senha-teste");
  resolver({ data: [], error: null, status: 200 });
  const resultado = await chamada;
  assert.equal(resultado.data, null);
  assert.equal(resultado.error.code, "AUTH_CONTEXT_CHANGED");
  assert.equal(resultado.error.status, 503);
});

test("catalogo: sessao expirada bloqueia sem chamar schema", async function () {
  const harness = criarHarness({ session: null, user: null });
  await harness.iniciar();
  const resultado = await harness.FiscalAuth.listBrokers({ expectedUserId: USER_A });
  assert.equal(resultado.data, null);
  assert.equal(resultado.error.code, "PGRST301");
  assert.equal(harness.estado.schemaCalls.length, 0);
  assert.equal(harness.estado.catalogCalls.length, 0);
});

test("catalogo: erro de rede ou timeout e propagado", async function () {
  const harness = await harnessAutenticado({
    catalogHandler: function () {
      const erro = new Error("network timeout");
      erro.name = "TimeoutError";
      return Promise.reject(erro);
    }
  });
  await assert.rejects(
    () => harness.FiscalAuth.listBrokers({ expectedUserId: USER_A }),
    /network timeout/
  );
});

test("catalogo: owner_id e numero de conta no payload sao rejeitados", async function () {
  const harness = await harnessAutenticado();
  const broker = await harness.FiscalAuth.createBroker(
    { name: "Clear", owner_id: USER_A },
    { expectedUserId: USER_A }
  );
  assert.equal(broker.data, null);
  assert.equal(broker.error.code, "22023");
  const conta = await harness.FiscalAuth.createAccount(
    { broker_id: BROKER_ID, label: "Clear", numero_conta: "123" },
    { expectedUserId: USER_A }
  );
  assert.equal(conta.data, null);
  assert.equal(conta.error.code, "22023");
  assert.equal(harness.estado.catalogCalls.length, 0);
});

test("logout antes da chamada bloqueia", async function () {
  const harness = await harnessAutenticado();
  await harness.sair();
  assert.equal(harness.FiscalAuth.isAuthenticated(), false);
  const resultado = await harness.FiscalAuth.createNote(
    argumentosValidos(),
    { expectedUserId: USER_A }
  );
  assertBloqueado(resultado, harness, "PGRST301");
});

test("troca de usuario antes da chamada bloqueia identidade antiga", async function () {
  const harness = await harnessAutenticado();
  await harness.sair();
  await harness.entrar("b@example.com", "senha-teste");
  assert.equal(harness.FiscalAuth.getUserId(), USER_B);
  const resultado = await harness.FiscalAuth.createNote(
    argumentosValidos(),
    { expectedUserId: USER_A }
  );
  assertBloqueado(resultado, harness, "42501");
});

test("evento SIGNED_IN com outro usuario invalida o contexto", async function () {
  const harness = await harnessAutenticado();
  harness.emitirAuth("SIGNED_IN", {
    user: usuario(USER_B, "b@example.com")
  });
  assert.equal(harness.FiscalAuth.isAuthenticated(), false);
  const resultado = await harness.FiscalAuth.createNote(
    argumentosValidos(),
    { expectedUserId: USER_A }
  );
  assertBloqueado(resultado, harness, "PGRST301");
});

test("logout durante a RPC retorna contexto alterado, nunca sucesso", async function () {
  let resolver = null;
  const pendente = new Promise(function (resolve) { resolver = resolve; });
  const harness = await harnessAutenticado({
    rpcHandler: function () { return pendente; }
  });
  const chamada = harness.FiscalAuth.createNote(
    argumentosValidos(),
    { expectedUserId: USER_A }
  );
  await Promise.resolve();
  await harness.sair();
  resolver({
    data: respostaCriada(argumentosValidos()),
    error: null,
    status: 201
  });
  const resultado = await chamada;
  assert.equal(resultado.data, null);
  assert.equal(resultado.error.code, "AUTH_CONTEXT_CHANGED");
  assert.equal(resultado.error.status, 503);
  assert.equal(harness.estado.rpcCalls.length, 1);
  assert.equal(harness.estado.rpcCalls[0].schema, "fiscal");
  assert.equal(harness.estado.rpcCalls[0].funcao, "create_note");
});

test("troca de usuario durante a RPC retorna contexto alterado", async function () {
  let resolver = null;
  const pendente = new Promise(function (resolve) { resolver = resolve; });
  const harness = await harnessAutenticado({
    rpcHandler: function () { return pendente; }
  });
  const chamada = harness.FiscalAuth.createNote(
    argumentosValidos(),
    { expectedUserId: USER_A }
  );
  await Promise.resolve();
  await harness.sair();
  await harness.entrar("b@example.com", "senha-teste");
  resolver({
    data: respostaCriada(argumentosValidos()),
    error: null,
    status: 201
  });
  const resultado = await chamada;
  assert.equal(resultado.data, null);
  assert.equal(resultado.error.code, "AUTH_CONTEXT_CHANGED");
  assert.equal(resultado.error.status, 503);
  assert.equal(harness.FiscalAuth.getUserId(), USER_B);
});

test("renovacao de token do mesmo usuario nao invalida a RPC", async function () {
  let resolver = null;
  const pendente = new Promise(function (resolve) { resolver = resolve; });
  const harness = await harnessAutenticado({
    rpcHandler: function () { return pendente; }
  });
  const args = argumentosValidos();
  const chamada = harness.FiscalAuth.createNote(
    args,
    { expectedUserId: USER_A }
  );
  await Promise.resolve();
  harness.emitirAuth("TOKEN_REFRESHED", {
    user: usuario(USER_A, "a@example.com"),
    access_token: "token-renovado-simulado"
  });
  resolver({
    data: respostaCriada(args),
    error: null,
    status: 201
  });
  const resultado = await chamada;
  assert.equal(resultado.data.status, "created");
  assert.equal(resultado.error, null);
  assert.equal(resultado.status, 201);
});

test("erro da RPC e propagado sem virar sucesso", async function () {
  const harness = await harnessAutenticado({
    rpcHandler: function () {
      return Promise.resolve({
        data: null,
        error: { code: "P0001", message: "Conflito: client_id ja existe." },
        status: 400
      });
    }
  });
  const resultado = await harness.FiscalAuth.createNote(
    argumentosValidos(),
    { expectedUserId: USER_A }
  );
  assert.equal(resultado.data, null);
  assert.equal(resultado.error.code, "P0001");
  assert.match(resultado.error.message, /Conflito/);
});

test("resposta da ponte preserva o formato consumido pela A2.2", async function () {
  const harness = await harnessAutenticado({
    rpcHandler: function (_funcao, args) {
      return Promise.resolve({
        data: respostaCriada(args),
        error: null,
        status: 201
      });
    }
  });
  const envelope = argumentosValidos();
  const adaptador = {
    rpc: function (funcao, args) {
      assert.equal(funcao, "create_note");
      return harness.FiscalAuth.createNote(args, { expectedUserId: USER_A });
    }
  };
  const resultado = await rpc.transmitirNotaFiscal({
    envelope: envelope,
    client: adaptador,
    timeoutMs: 1000
  });
  assert.equal(resultado.status, "created");
  assert.equal(resultado.ok, true);
  assert.equal(resultado.line_count, 1);
  assert.equal(resultado.note_status, "lancada");
  assert.equal(resultado.supersedes_id, null);
  assert.equal(resultado.line_ids[0].trade_id, TRADE_ID);
  assert.equal(harness.estado.schemaCalls[0], "fiscal");
  assert.equal(harness.estado.rpcCalls[0].funcao, "create_note");
});

test("contexto alterado durante a RPC vira indeterminado na A2.2", async function () {
  let resolver = null;
  const pendente = new Promise(function (resolve) { resolver = resolve; });
  const harness = await harnessAutenticado({
    rpcHandler: function () { return pendente; }
  });
  const adaptador = {
    rpc: function (_funcao, args) {
      return harness.FiscalAuth.createNote(args, { expectedUserId: USER_A });
    }
  };
  const envelope = argumentosValidos();
  const chamada = rpc.transmitirNotaFiscal({
    envelope: envelope,
    client: adaptador,
    timeoutMs: 1000
  });
  await Promise.resolve();
  await harness.sair();
  resolver({
    data: respostaCriada(envelope),
    error: null,
    status: 201
  });
  const resultado = await chamada;
  assert.equal(resultado.status, "indeterminate");
  assert.equal(resultado.ok, false);
  assert.equal(resultado.retryable, true);
  assert.equal(resultado.error.kind, "transitorio");
  assert.equal(resultado.error.code, "AUTH_CONTEXT_CHANGED");
  assert.ok(resultado.envelope);
});

test("metodos publicos anteriores continuam funcionando", async function () {
  const harness = criarHarness({ session: null, user: null });
  assert.equal(harness.FiscalAuth.isReady(), false);
  let notificacoes = 0;
  const cancelar = harness.FiscalAuth.onAuthChange(function () {
    notificacoes += 1;
  });
  await harness.iniciar();
  assert.equal(harness.FiscalAuth.isReady(), true);
  assert.equal(harness.FiscalAuth.isAuthenticated(), false);
  assert.equal(harness.FiscalAuth.getUserId(), null);
  await harness.FiscalAuth.whenReady();
  assert.ok(notificacoes > 0);
  cancelar();
});

test("nenhuma chamada a fetch foi realizada", function () {
  assert.equal(fetchCalls, 0);
});


test("FiscalAuthDados carrega abertura e conferencias somente do owner autenticado", async function () {
  const abertura = {
    id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    owner_id: USER_A,
    modality: "day_trade",
    amount: "31589.37",
    base_date: "2025-12-31",
    origin_year: 2025,
    tax_exercise: 2026,
    first_usable_month: "2026-01-01",
    status: "homologado",
    source_kind: "declaracao_irpf",
    source_reference: "IRPF",
    evidence_reference: "Declaracoes",
    evidence_items: ["homologacao: Declaracoes"],
    observation: "Manter para retificacao.",
    responsible: "operador",
    homologation: { who: "operador", at: "2026-12-16T19:26:46.932Z", confirmacao_independencia: true },
    legacy_record_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    source_snapshot_sha256: "a".repeat(64),
    created_at: "2026-12-16T19:24:03.974Z",
    updated_at: "2026-12-16T19:26:46.932Z"
  };
  const conferencia = {
    id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    owner_id: USER_A,
    competence_month: "2026-01-01",
    status: "sem_operacoes",
    occurred_at: "2026-12-16T19:29:11.379Z",
    who: "Alexandre",
    note: "Confirmado: sem operacoes.",
    reopened_at: null,
    source_snapshot_sha256: "a".repeat(64),
    created_at: "2026-12-16T19:29:11.379Z",
    updated_at: "2026-12-16T19:29:11.379Z"
  };
  const harness = await harnessAutenticado({
    catalogHandler: function (tabela, operacao, _payload, meta) {
      assert.equal(meta.schema, "fiscal");
      assert.equal(operacao, "select");
      assert.ok(meta.filtros.some(x => x[0] === "owner_id" && x[1] === USER_A));
      return { data: tabela === "opening_balances" ? [abertura] : [conferencia], error: null, status: 200 };
    }
  });
  const resposta = await harness.FiscalAuthDados.carregar({ expectedUserId: USER_A });
  assert.equal(resposta.error, null);
  assert.equal(resposta.data.opening_balances[0].status, "homologado");
  assert.equal(resposta.data.opening_balances[0].amount, "31589.37");
  assert.equal(resposta.data.monthly_conferences[0].status, "sem_operacoes");
  assert.equal(harness.estado.catalogCalls.length, 2);
});

test("FiscalAuthDados rejeita owner divergente e resposta remota incompleta", async function () {
  const harness = await harnessAutenticado({
    catalogHandler: function (tabela) {
      if (tabela === "opening_balances") return { data: [], error: null };
      return { data: [{
        id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        owner_id: USER_B,
        competence_month: "2026-01-01",
        status: "sem_operacoes",
        occurred_at: "2026-12-16T19:29:11.379Z",
        who: "Outro usuario",
        note: "x",
        reopened_at: null,
        source_snapshot_sha256: null,
        created_at: "2026-12-16T19:29:11.379Z",
        updated_at: "2026-12-16T19:29:11.379Z"
      }], error: null };
    }
  });
  const resposta = await harness.FiscalAuthDados.carregar({ expectedUserId: USER_A });
  assert.equal(resposta.error.code, "FISCAL_DATA_INVALID");
});

test("FiscalAuthDados nao transforma erro de rede em colecao vazia", async function () {
  const harness = await harnessAutenticado({
    catalogHandler: function (tabela) {
      return tabela === "opening_balances"
        ? { data: null, error: { code: "NETWORK", message: "offline" }, status: 503 }
        : { data: [], error: null, status: 200 };
    }
  });
  const resposta = await harness.FiscalAuthDados.carregar({ expectedUserId: USER_A });
  assert.ok(resposta.error);
  assert.notEqual(resposta.error.code, undefined);
});

test("FiscalAuthDados descarta leitura se a sessao muda durante a consulta", async function () {
  let resolver;
  const pendente = new Promise(function (resolve) { resolver = resolve; });
  const harness = await harnessAutenticado({
    catalogHandler: function (tabela) {
      if (tabela === "opening_balances") return pendente;
      return { data: [], error: null, status: 200 };
    }
  });
  const chamada = harness.FiscalAuthDados.carregar({ expectedUserId: USER_A });
  await Promise.resolve();
  await harness.sair();
  resolver({ data: [], error: null, status: 200 });
  const resposta = await chamada;
  assert.equal(resposta.error.code, "AUTH_CONTEXT_CHANGED");
});



test("FiscalAuthDados atualiza abertura com owner e updated_at como controle de concorrencia", async function () {
  const atualizado = {
    id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    owner_id: USER_A,
    modality: "day_trade",
    amount: "31589.37",
    base_date: "2025-12-31",
    origin_year: 2025,
    tax_exercise: 2026,
    first_usable_month: "2026-01-01",
    status: "homologado",
    source_kind: "declaracao_irpf",
    source_reference: "IRPF",
    evidence_reference: "Declaracao retificadora",
    evidence_items: ["homologacao: Declaracao retificadora"],
    observation: "preservada",
    responsible: "operador",
    homologation: { who: "operador", at: "2026-12-17T10:00:00Z", confirmacao_independencia: true },
    legacy_record_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    source_snapshot_sha256: "a".repeat(64),
    created_at: "2026-12-16T19:24:03.974Z",
    updated_at: "2026-12-17T10:00:00Z"
  };
  const harness = await harnessAutenticado({
    catalogHandler: function (tabela, operacao, payload, meta) {
      assert.equal(tabela, "opening_balances");
      assert.equal(operacao, "update");
      assert.deepEqual(payload, { status: "homologado" });
      assert.ok(meta.filtros.some(x => x[0] === "owner_id" && x[1] === USER_A));
      assert.ok(meta.filtros.some(x => x[0] === "id" && x[1] === atualizado.id));
      assert.ok(meta.filtros.some(x => x[0] === "updated_at" && x[1] === "2026-12-16T19:26:46.932Z"));
      return { data: atualizado, error: null };
    }
  });
  const resposta = await harness.FiscalAuthDados.atualizarAbertura({
    id: atualizado.id,
    expectedUpdatedAt: "2026-12-16T19:26:46.932Z",
    patch: { status: "homologado" }
  }, { expectedUserId: USER_A });
  assert.equal(resposta.error, null);
  assert.equal(resposta.data.status, "homologado");
});

test("FiscalAuthDados retorna conflito e nunca finge sucesso se updated_at diverge", async function () {
  const harness = await harnessAutenticado({
    catalogHandler: function () { return { data: null, error: null }; }
  });
  const resposta = await harness.FiscalAuthDados.atualizarAbertura({
    id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    expectedUpdatedAt: "2026-12-16T19:26:46.932Z",
    patch: { status: "homologado" }
  }, { expectedUserId: USER_A });
  assert.equal(resposta.error.code, "FISCAL_OPENING_CONFLICT");
});

test("FiscalAuthDados insere conferencia pendente sem sobrescrever ou excluir", async function () {
  const row = {
    id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    owner_id: USER_A,
    competence_month: "2026-12-01",
    status: "sem_operacoes",
    occurred_at: "2026-12-17T10:00:00Z",
    who: "Alexandre",
    note: "Confirmado: sem operacoes de Day Trade.",
    reopened_at: null,
    source_snapshot_sha256: null,
    created_at: "2026-12-17T10:00:00Z",
    updated_at: "2026-12-17T10:00:00Z"
  };
  const harness = await harnessAutenticado({
    catalogHandler: function (tabela, operacao, payload, meta) {
      assert.equal(tabela, "monthly_conferences");
      assert.equal(operacao, "insert");
      assert.equal(payload.competence_month, "2026-12-01");
      assert.equal(payload.status, "sem_operacoes");
      assert.ok(!Object.prototype.hasOwnProperty.call(payload, "owner_id"));
      return { data: row, error: null };
    }
  });
  const resposta = await harness.FiscalAuthDados.salvarConferencia({
    row: {
      competence_month: "2026-12-01",
      status: "sem_operacoes",
      occurred_at: row.occurred_at,
      who: row.who,
      note: row.note
    }
  }, { expectedUserId: USER_A });
  assert.equal(resposta.error, null);
  assert.equal(resposta.data.status, "sem_operacoes");
});



test("FiscalAuthDados insere saldo legado homologado sem rebaixar o status", async function () {
  const payload = {
    modality: "day_trade",
    amount: "31589.37",
    base_date: "2025-12-31",
    origin_year: 2025,
    tax_exercise: 2026,
    first_usable_month: "2026-01-01",
    status: "homologado",
    source_kind: "declaracao_irpf",
    source_reference: "Conciliação das declarações IRPF — saldo Day Trade.",
    evidence_reference: "Declarações de Imposto de Renda",
    evidence_items: ["homologação: Declarações de Imposto de Renda"],
    observation: "Manter pendente de conciliação documental; retificação futura.",
    responsible: "operador@example.test",
    homologation: {
      who: "operador@example.test",
      at: "2026-12-16T19:26:46.932Z",
      what: "Saldo de abertura confirmado com evidência independente",
      evidence: "Declarações de Imposto de Renda",
      confirmacao_independencia: true
    },
    legacy_record_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    source_snapshot_sha256: "a".repeat(64)
  };
  const row = Object.assign({}, payload, {
    id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    owner_id: USER_A,
    created_at: "2026-12-16T19:24:03.974Z",
    updated_at: "2026-12-16T19:26:46.932Z"
  });
  const harness = await harnessAutenticado({
    catalogHandler: function (tabela, operacao, enviado, meta) {
      assert.equal(tabela, "opening_balances");
      assert.equal(operacao, "insert");
      assert.equal(enviado.status, payload.status);
      assert.equal(enviado.amount, payload.amount);
      assert.equal(enviado.evidence_reference, payload.evidence_reference);
      assert.equal(enviado.source_snapshot_sha256, payload.source_snapshot_sha256);
      assert.equal(meta.schema, "fiscal");
      return { data: row, error: null, status: 201 };
    }
  });
  const resposta = await harness.FiscalAuthDados.inserirAbertura(payload, { expectedUserId: USER_A });
  assert.equal(resposta.error, null);
  assert.equal(resposta.data.status, "homologado");
  assert.equal(resposta.data.amount, "31589.37");
  assert.equal(resposta.data.observation, payload.observation);
  assert.deepEqual(resposta.data.homologation, payload.homologation);
});

test("FiscalAuthDados permite replay idempotente somente quando o saldo remoto e identico", async function () {
  const payload = {
    modality: "comum",
    amount: "706.46",
    base_date: "2025-12-31",
    origin_year: 2025,
    tax_exercise: 2026,
    first_usable_month: "2026-01-01",
    status: "homologado",
    source_kind: "declaracao_irpf",
    source_reference: "IRPF exercício 2021 — prejuízo de operações comuns.",
    evidence_reference: "Declarações de Imposto de Renda",
    evidence_items: ["homologação: Declarações de Imposto de Renda"],
    observation: "Saldo provisório; sujeito a retificação.",
    responsible: "operador@example.test",
    homologation: {
      who: "operador@example.test",
      at: "2026-12-16T19:26:26.838Z",
      what: "Saldo comum confirmado com evidência independente",
      evidence: "Declarações de Imposto de Renda",
      confirmacao_independencia: true
    },
    legacy_record_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    source_snapshot_sha256: "b".repeat(64)
  };
  const row = Object.assign({}, payload, {
    id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    owner_id: USER_A,
    created_at: "2026-12-16T19:24:03.974Z",
    updated_at: "2026-12-16T19:26:26.838Z"
  });
  const harness = await harnessAutenticado({
    catalogHandler: function (tabela, operacao, _payload, meta) {
      assert.equal(tabela, "opening_balances");
      if (operacao === "insert") {
        return { data: null, error: { code: "23505", message: "duplicate" }, status: 409 };
      }
      assert.equal(operacao, "select");
      assert.ok(meta.filtros.some(x => x[0] === "owner_id" && x[1] === USER_A));
      assert.ok(meta.filtros.some(x => x[0] === "legacy_record_id" && x[1] === payload.legacy_record_id));
      return { data: row, error: null, status: 200 };
    }
  });
  const resposta = await harness.FiscalAuthDados.inserirAbertura(payload, { expectedUserId: USER_A });
  assert.equal(resposta.error, null);
  assert.equal(resposta.idempotent, true);
  assert.equal(resposta.data.status, "homologado");
});

function argumentosCreditoValidos() {
  return {
    clientId: CLIENT_ID,
    kind: "prejuizo",
    modality: "day_trade",
    assetCategory: "futuro_indice",
    market: "futuro",
    originYear: 2025,
    originMonth: null,
    originalAmountCents: 100000,
    alreadyCompensatedCents: 0,
    sourceKind: "relato_operador",
    sourceReference: "Relato do operador para conciliação documental",
    reason: "Sem compensação histórica declarada",
    occurredOn: "2026-12-18"
  };
}

test("FiscalAuthCredito bloqueia leitura sem sessão validada e sem owner esperado", async function () {
  const semSessao = criarHarness({ session: null, user: null });
  await semSessao.iniciar();
  const bloqueado = await semSessao.FiscalAuthCredito.carregar({ expectedUserId: USER_A });
  assert.equal(bloqueado.data, null);
  assert.equal(bloqueado.error.code, "PGRST301");
  assert.equal(semSessao.estado.catalogCalls.length, 0);

  const autenticado = await harnessAutenticado();
  const ownerDivergente = await autenticado.FiscalAuthCredito.carregar({ expectedUserId: USER_B });
  assert.equal(ownerDivergente.data, null);
  assert.equal(ownerDivergente.error.code, "42501");
  assert.equal(autenticado.estado.catalogCalls.length, 0);
});

test("FiscalAuthCredito lê as três fontes por owner e fail-closed diante de linha de outro usuário", async function () {
  const harness = await harnessAutenticado({
    catalogHandler: function (tabela, operacao, _payload, meta) {
      assert.equal(operacao, "select");
      assert.equal(meta.schema, "fiscal");
      assert.ok(meta.filtros.some(function (f) { return f[0] === "owner_id" && f[1] === USER_A; }));
      if (tabela === "credit_lots") return {
        data: [{ id: REMOTE_ID, owner_id: USER_A }], error: null, status: 200
      };
      return { data: [], error: null, status: 200 };
    }
  });
  const resposta = await harness.FiscalAuthCredito.carregar({ expectedUserId: USER_A });
  assert.equal(resposta.error, null);
  assert.equal(resposta.data.owner, USER_A);
  assert.equal(resposta.data.lots.length, 1);
  assert.equal(harness.estado.catalogCalls.length, 3);
  assert.deepEqual(
    harness.estado.catalogCalls.map(function (q) { return q.tabela; }).sort(),
    ["credit_balances", "credit_lots", "credit_movements"]
  );

  const divergente = await harnessAutenticado({
    catalogHandler: function (tabela) {
      if (tabela === "credit_lots") return {
        data: [{ id: REMOTE_ID, owner_id: USER_B }], error: null, status: 200
      };
      return { data: [], error: null, status: 200 };
    }
  });
  const recusado = await divergente.FiscalAuthCredito.carregar({ expectedUserId: USER_A });
  assert.equal(recusado.data, null);
  assert.equal(recusado.error.code, "CREDIT_READ_INVALID");
});

test("FiscalAuthCredito cria lote por RPC transacional e valida o proprietário retornado", async function () {
  const retorno = {
    credit_id: REMOTE_ID,
    owner_id: USER_A,
    client_id: CLIENT_ID,
    idempotent: false
  };
  const harness = await harnessAutenticado({
    rpcHandler: function (funcao, args, estado) {
      assert.equal(funcao, "create_credit_lot_v1");
      assert.equal(estado.schemaCalls.at(-1), "fiscal");
      assert.equal(args.p_client_id, CLIENT_ID);
      assert.equal(args.p_original_amount, "1000.00");
      assert.equal(args.p_initial_compensated, "0.00");
      assert.equal(args.p_kind, "prejuizo");
      assert.equal(args.p_modality, "day_trade");
      assert.equal(args.p_source_kind, "relato_operador");
      return Promise.resolve({ data: retorno, error: null, status: 200 });
    }
  });
  const resposta = await harness.FiscalAuthCredito.criarLote(argumentosCreditoValidos(), { expectedUserId: USER_A });
  assert.equal(resposta.error, null);
  assert.equal(resposta.data.credit_id, REMOTE_ID);
  assert.equal(harness.estado.rpcCalls.length, 1);

  const divergente = await harnessAutenticado({
    rpcHandler: function () {
      return Promise.resolve({ data: Object.assign({}, retorno, { owner_id: USER_B }), error: null });
    }
  });
  const recusado = await divergente.FiscalAuthCredito.criarLote(argumentosCreditoValidos(), { expectedUserId: USER_A });
  assert.equal(recusado.data, null);
  assert.equal(recusado.error.code, "CREDIT_CREATE_UNCONFIRMED");
});

test("FiscalAuthCredito recusa criação com valores fracionários ou payload inesperado antes da RPC", async function () {
  const harness = await harnessAutenticado();
  const fracionario = argumentosCreditoValidos();
  fracionario.originalAmountCents = 100000.5;
  const r1 = await harness.FiscalAuthCredito.criarLote(fracionario, { expectedUserId: USER_A });
  assert.equal(r1.data, null);
  assert.equal(r1.error.code, "22023");
  const extra = Object.assign(argumentosCreditoValidos(), { owner_id: USER_B });
  const r2 = await harness.FiscalAuthCredito.criarLote(extra, { expectedUserId: USER_A });
  assert.equal(r2.data, null);
  assert.equal(r2.error.code, "22023");
  assert.equal(harness.estado.rpcCalls.length, 0);
});

test("FiscalAuthCredito recusa ano de origem nulo antes da RPC", async function () {
  const harness = await harnessAutenticado();
  const args = argumentosCreditoValidos();
  args.originYear = null;

  const resultado = await harness.FiscalAuthCredito.criarLote(args, { expectedUserId: USER_A });

  assert.equal(resultado.data, null);
  assert.equal(resultado.error.code, "22023");
  assert.equal(harness.estado.rpcCalls.length, 0);
});

test("FiscalAuthCredito atualiza apenas com CAS por owner, id e updated_at", async function () {
  const patch = {
    status: "homologado",
    requires_analysis: false,
    evidence_reference: "Declaração IRPF verificada em documento independente"
  };
  const updated = Object.assign({
    id: REMOTE_ID,
    owner_id: USER_A,
    updated_at: "2026-12-18T13:00:00.000Z",
    kind: "prejuizo",
    modality: "day_trade",
    asset_category: "futuro_indice",
    market: "futuro",
    origin_year: 2025,
    origin_month: null,
    original_amount: "1000.00",
    source_kind: "relato_operador",
    source_reference: "Relato do operador para conciliação documental",
    status: "homologado",
    requires_analysis: false,
    evidence_reference: patch.evidence_reference
  });
  const harness = await harnessAutenticado({
    catalogHandler: function (tabela, operacao, enviado, meta) {
      assert.equal(tabela, "credit_lots");
      assert.equal(operacao, "update");
      assert.equal(enviado.status, patch.status);
      assert.equal(enviado.requires_analysis, patch.requires_analysis);
      assert.equal(enviado.evidence_reference, patch.evidence_reference);
      assert.ok(meta.filtros.some(function (f) { return f[0] === "id" && f[1] === REMOTE_ID; }));
      assert.ok(meta.filtros.some(function (f) { return f[0] === "owner_id" && f[1] === USER_A; }));
      assert.ok(meta.filtros.some(function (f) { return f[0] === "updated_at" && f[1] === "2026-12-18T12:00:00.000Z"; }));
      return { data: updated, error: null, status: 200 };
    }
  });
  const resposta = await harness.FiscalAuthCredito.atualizarLote({
    id: REMOTE_ID,
    expectedUpdatedAt: "2026-12-18T12:00:00.000Z",
    patch: patch
  }, { expectedUserId: USER_A });
  assert.equal(resposta.error, null);
  assert.equal(resposta.data.status, "homologado");
});


test("FiscalAuthRisco consulta somente o saldo consolidado por RPC autenticada", async function () {
  const updatedAt = "2026-12-23T09:51:53.834185Z";
  const harness = await harnessAutenticado({
    rpcHandler: function (funcao, args, estado) {
      assert.equal(funcao, "get_risk_budget_v1");
      assert.equal(args, undefined);
      assert.equal(estado.schemaCalls[estado.schemaCalls.length - 1], "fiscal");
      return Promise.resolve({
        data: [{ balance: "1368.5600000000000000", complete: true, reason: null, updated_at: updatedAt }],
        error: null,
        status: 200
      });
    }
  });

  const resposta = await harness.FiscalAuthRisco.consultarSaldoDisponivel({ expectedUserId: USER_A });

  assert.equal(resposta.error, null);
  assert.equal(resposta.data.balance, 1368.56);
  assert.equal(resposta.data.complete, true);
  assert.equal(resposta.data.reason, null);
  assert.equal(resposta.data.updated_at, updatedAt);
  assert.equal(harness.estado.rpcCalls.length, 1);
  assert.equal(harness.estado.rpcCalls[0].schema, "fiscal");
  assert.equal(harness.estado.rpcCalls[0].funcao, "get_risk_budget_v1");
  assert.equal(harness.estado.rpcCalls[0].args, undefined);
});

test("FiscalAuthRisco bloqueia consulta do saldo sem sessão ou com owner divergente", async function () {
  const semSessao = criarHarness({ session: null, user: null });
  await semSessao.iniciar();
  const bloqueada = await semSessao.FiscalAuthRisco.consultarSaldoDisponivel({ expectedUserId: USER_A });
  assert.equal(bloqueada.data, null);
  assert.equal(bloqueada.error.code, "PGRST301");
  assert.equal(semSessao.estado.rpcCalls.length, 0);

  const outroOwner = await harnessAutenticado();
  const divergente = await outroOwner.FiscalAuthRisco.consultarSaldoDisponivel({ expectedUserId: USER_B });
  assert.equal(divergente.data, null);
  assert.equal(divergente.error.code, "42501");
  assert.equal(outroOwner.estado.rpcCalls.length, 0);
});

test("FiscalAuthRisco preserva bloqueio quando o saldo remoto está incompleto", async function () {
  const harness = await harnessAutenticado({
    rpcHandler: function () {
      return Promise.resolve({
        data: [{ balance: null, complete: false, reason: "posicao_sem_cotacao", updated_at: "2026-12-23T09:51:53.834Z" }],
        error: null,
        status: 200
      });
    }
  });

  const resposta = await harness.FiscalAuthRisco.consultarSaldoDisponivel({ expectedUserId: USER_A });
  assert.equal(resposta.error, null);
  assert.equal(resposta.data.balance, null);
  assert.equal(resposta.data.complete, false);
  assert.equal(resposta.data.reason, "posicao_sem_cotacao");
});

test("FiscalAuthRisco rejeita resposta ambígua ou malformada do saldo", async function () {
  const harness = await harnessAutenticado({
    rpcHandler: function () {
      return Promise.resolve({
        data: [{ balance: "1368,56", complete: true, reason: null, updated_at: "2026-12-23T09:51:53.834Z" }],
        error: null,
        status: 200
      });
    }
  });

  const resposta = await harness.FiscalAuthRisco.consultarSaldoDisponivel({ expectedUserId: USER_A });
  assert.equal(resposta.data, null);
  assert.equal(resposta.error.code, "RISCO_BUDGET_INVALID");
});

"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const webcrypto = require("node:crypto").webcrypto;
const { File: BufferFile, Blob: BufferBlob } = require("node:buffer");
const adapter = require("../site-fiscal/fiscal-nota-v3.js");
const componentes = require("../site-fiscal/fiscal-componentes.js");
const fixture = require("./fixtures/nota-v3-sintetica.js");

const RAIZ = path.resolve(__dirname, "..");
const AUTH = path.join(RAIZ, "site-fiscal", "auth.js");
const AUTH_SOURCE = fs.readFileSync(AUTH, "utf8");

function copiar(valor) {
  return JSON.parse(JSON.stringify(valor));
}

function elemento(id) {
  return {
    id: id || "",
    value: "",
    textContent: "",
    innerHTML: "",
    hidden: false,
    disabled: false,
    className: "",
    children: [],
    listeners: Object.create(null),
    attributes: Object.create(null),
    addEventListener: function (tipo, cb) { this.listeners[tipo] = cb; },
    setAttribute: function (nome, valor) { this.attributes[nome] = valor; },
    appendChild: function (filho) { this.children.push(filho); return filho; },
    focus: function () {},
    remove: function () {},
    click: function () {},
    querySelector: function () { return null; }
  };
}

function documento() {
  const elementos = new Map();
  const doc = {
    domReady: null,
    getElementById: function (id) {
      if (!elementos.has(id)) elementos.set(id, elemento(id));
      return elementos.get(id);
    },
    createElement: function (tag) { return elemento(tag); },
    addEventListener: function (tipo, cb) {
      if (tipo === "DOMContentLoaded") this.domReady = cb;
    },
    disparar: function () {
      if (typeof this.domReady !== "function") throw new Error("DOMContentLoaded ausente");
      return this.domReady();
    }
  };
  return doc;
}

function harness(opcoes) {
  opcoes = opcoes || {};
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
  const estado = {
    createClientConfig: null,
    session: opcoes.session === undefined
      ? { user: { id: fixture.OWNER_ID, email: "sintetico@example.invalid" } }
      : opcoes.session,
    user: opcoes.user === undefined
      ? { id: fixture.OWNER_ID, email: "sintetico@example.invalid" }
      : opcoes.user,
    rpcCalls: [],
    rpcHandler: opcoes.rpcHandler || null,
    fromCalls: [],
    fromHandler: opcoes.fromHandler || null,
    fromResult: opcoes.fromResult || { data: [], error: null },
    authCallback: null,
    storageCalls: [],
    storageError: null
  };
  const cliente = {
    auth: {
      getSession: function () { return Promise.resolve({ data: { session: estado.session }, error: null }); },
      getUser: function () { return Promise.resolve({ data: { user: estado.user }, error: null }); },
      signInWithPassword: function () { return Promise.resolve({ data: { user: estado.user, session: estado.session }, error: null }); },
      signOut: function () { estado.session = null; estado.user = null; return Promise.resolve({ error: null }); },
      onAuthStateChange: function (cb) {
        estado.authCallback = cb;
        return { data: { subscription: { unsubscribe: function () {} } } };
      }
    },
    storage: {
      from: function (bucket) {
        return {
          upload: function (path, file, options) {
            estado.storageCalls.push({ op: "upload", bucket: bucket, path: path, size: file.size, type: file.type, name: file.name || null, options: options });
            return Promise.resolve(estado.storageError
              ? { data: null, error: estado.storageError }
              : { data: { path: path }, error: null });
          },
          remove: function (paths) {
            estado.storageCalls.push({ op: "remove", bucket: bucket, paths: paths });
            return Promise.resolve({ data: paths, error: null });
          }
        };
      }
    },    schema: function (nome) {
      return {
        rpc: function (funcao, args) {
          estado.rpcCalls.push({ schema: nome, funcao: funcao, args: args });
          if (estado.rpcHandler) return estado.rpcHandler(funcao, args);
          return Promise.resolve({ data: null, error: null, status: 200 });
        },
        from: function (tabela) {
          const registro = {
            schema: nome,
            tabela: tabela,
            select: null,
            filtros: [],
            ordem: null,
            limite: null
          };
          estado.fromCalls.push(registro);
          const builder = {
            select: function (colunas) {
              registro.select = colunas;
              return builder;
            },
            eq: function (coluna, valor) {
              registro.filtros.push([coluna, valor]);
              return builder;
            },
            order: function (coluna, opcoesOrdem) {
              registro.ordem = { coluna: coluna, opcoes: opcoesOrdem };
              return builder;
            },
            limit: function (n) {
              registro.limite = n;
              const resultado = estado.fromHandler
                ? estado.fromHandler(registro)
                : estado.fromResult;
              return Promise.resolve(resultado);
            },
            then: function (resolve, reject) {
              const resultado = estado.fromHandler
                ? estado.fromHandler(registro)
                : estado.fromResult;
              return Promise.resolve(resultado).then(resolve, reject);
            }
          };
          return builder;
        }
      };
    }
  };
  const sdk = {
    createClient: function (url, chave, configuracao) {
      estado.createClientConfig = { url: url, chave: chave, configuracao: configuracao };
      return cliente;
    }
  };
  const doc = documento();
  const contexto = {
    console: { log: function () {}, warn: function () {}, error: function () {} },
    document: doc,
    setTimeout: setTimeout,
    clearTimeout: clearTimeout,
    Promise: Promise,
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
    File: BufferFile,
    Blob: BufferBlob,
    Set: Set,
    Map: Map,
    isFinite: isFinite,
    isNaN: isNaN,
    parseInt: parseInt,
    parseFloat: parseFloat,
    alert: function () {},
    confirm: function () { return true; },
    fetch: function () { throw new Error("fetch real proibido"); },
    location: { reload: function () {} },
    URL: URL,
    TextEncoder: TextEncoder,
    sessionStorage: sessionStorageFake,
    localStorage: localStorageFake,
    FISCAL_CONFIG: {
      supabaseUrl: "https://example.supabase.co",
      supabasePublishableKey: "sb_publishable_teste_local"
    },
    supabase: sdk,
    FiscalNotaV3: opcoes.semValidador ? null : adapter,
    FiscalComponentes: componentes,
    crypto: webcrypto
  };
  contexto.window = contexto;
  contexto.globalThis = contexto;
  contexto.self = contexto;
  vm.createContext(contexto);
  vm.runInContext(AUTH_SOURCE, contexto, { filename: AUTH });
  return {
    contexto: contexto,
    documento: doc,
    estado: estado,
    FiscalAuth: contexto.FiscalAuth,
    FiscalAuthV3: contexto.FiscalAuthV3,
    FiscalAuthRisco: contexto.FiscalAuthRisco,
    sessionStorage: sessionStorageFake,
    localStorage: localStorageFake,
    iniciar: async function () {
      await doc.disparar();
      await contexto.FiscalAuth.whenReady();
    }
  };
}

function envelope() {
  const resultado = adapter.adaptarNota(fixture.nota(), fixture.opcoes());
  assert.equal(resultado.ok, true, JSON.stringify(resultado.bloqueios));
  return resultado.payload;
}

function comCustos(total) {
  const p = copiar(envelope());
  p.p_costs = [];
  for (let i = 0; i < total; i++) p.p_costs.push(fixture.custo("k" + i, 0));
  return p;
}

test("ponte v3: chamada valida usa schema fiscal e create_note_v3", async function () {
  let resposta = null;
  const h = harness({
    rpcHandler: function (_funcao, args) {
      resposta = { data: fixture.respostaCriada(args), error: null, status: 201 };
      return Promise.resolve(resposta);
    }
  });
  await h.iniciar();
  const env = envelope();
  const resultado = await h.FiscalAuthV3.createNoteV3(
    env, { expectedUserId: fixture.OWNER_ID }
  );
  assert.equal(resultado, resposta);
  assert.equal(h.estado.rpcCalls.length, 1);
  assert.equal(h.estado.rpcCalls[0].schema, "fiscal");
  assert.equal(h.estado.rpcCalls[0].funcao, "create_note_v3");
  assert.equal(h.estado.rpcCalls[0].args, env);
});

test("ponte v3: logout durante a RPC vira contexto alterado", async function () {
  let h;
  h = harness({
    rpcHandler: function (_funcao, args) {
      h.estado.authCallback("SIGNED_OUT", null);
      return Promise.resolve({
        data: fixture.respostaCriada(args), error: null, status: 201
      });
    }
  });
  await h.iniciar();
  const resultado = await h.FiscalAuthV3.createNoteV3(
    envelope(), { expectedUserId: fixture.OWNER_ID }
  );
  assert.equal(resultado.data, null);
  assert.equal(resultado.error.code, "AUTH_CONTEXT_CHANGED");
  assert.equal(h.estado.rpcCalls.length, 1);
});

test("ponte v3: API congelada e sem cliente ou tokens", async function () {  const h = harness();
  await h.iniciar();
  assert.equal(Object.isFrozen(h.FiscalAuthV3), true);
  assert.deepEqual(Object.keys(h.FiscalAuthV3), ["createNoteV3", "consultarNotaPorClientId", "listarNotasEnviadas", "localizarPdfClear", "registrarPdfClear"]);
  assert.equal(Object.isFrozen(h.FiscalAuth), true);
  assert.equal(typeof h.FiscalAuth.createNote, "function");
  assert.equal("createNoteV3" in h.FiscalAuth, false);
  assert.equal("client" in h.FiscalAuthV3, false);
  assert.equal("session" in h.FiscalAuthV3, false);
});

test("ponte v3: sem sessao ou expectedUserId divergente bloqueia", async function () {
  const semSessao = harness({ session: null, user: null });
  await semSessao.iniciar();
  const bloqueado = await semSessao.FiscalAuthV3.createNoteV3(
    envelope(), { expectedUserId: fixture.OWNER_ID }
  );
  assert.equal(bloqueado.data, null);
  assert.equal(bloqueado.error.code, "PGRST301");
  assert.equal(semSessao.estado.rpcCalls.length, 0);

  const h = harness();
  await h.iniciar();
  const divergente = await h.FiscalAuthV3.createNoteV3(
    envelope(), { expectedUserId: fixture.VALE3_ID }
  );
  assert.equal(divergente.data, null);
  assert.equal(divergente.error.code, "42501");
  assert.equal(h.estado.rpcCalls.length, 0);
});

test("ponte v3: chaves invalidas, payload invalido e limite bloqueiam", async function () {
  const h = harness();
  await h.iniciar();

  const extra = envelope();
  extra.extra = true;
  const comExtra = await h.FiscalAuthV3.createNoteV3(extra, { expectedUserId: fixture.OWNER_ID });
  assert.equal(comExtra.error.code, "22023");

  const invalido = envelope();
  invalido.p_content.lines[0].ticker = "";
  const comInvalido = await h.FiscalAuthV3.createNoteV3(invalido, { expectedUserId: fixture.OWNER_ID });
  assert.equal(comInvalido.error.code, "22023");

  const milEUm = comCustos(1001);
  const limite = await h.FiscalAuthV3.createNoteV3(milEUm, { expectedUserId: fixture.OWNER_ID });
  assert.equal(limite.error.code, "22023");
  assert.match(limite.error.message, /1\.000|1000|limite/i);
  assert.equal(h.estado.rpcCalls.length, 0);
});

test("ponte v3: 1.000 componentes chama a RPC uma vez", async function () {
  const h = harness({
    rpcHandler: function (_funcao, args) {
      return Promise.resolve({ data: fixture.respostaCriada(args), error: null, status: 201 });
    }
  });
  await h.iniciar();
  const env = comCustos(1000);
  const resultado = await h.FiscalAuthV3.createNoteV3(env, { expectedUserId: fixture.OWNER_ID });
  assert.equal(resultado.error, null);
  assert.equal(h.estado.rpcCalls.length, 1);
});

test("ponte v3: fonte nao contem service_role nem sb_secret", function () {
  assert.doesNotMatch(AUTH_SOURCE, /service_role/);
  assert.doesNotMatch(AUTH_SOURCE, /sb_secret/);
  assert.doesNotMatch(AUTH_SOURCE, /from\("notes"\)\.(insert|update|delete)/);
  assert.match(AUTH_SOURCE, /consultarNotaPorClientId/);
});

test("ponte v3: validador ausente falha fechado", async function () {
  const h = harness({ semValidador: true });
  await h.iniciar();
  const resultado = await h.FiscalAuthV3.createNoteV3(
    envelope(), { expectedUserId: fixture.OWNER_ID }
  );
  assert.equal(resultado.data, null);
  assert.equal(resultado.error.code, "PGRST106");
  assert.equal(h.estado.rpcCalls.length, 0);
});

test("reconciliacao: consulta read-only filtra owner/client e nao chama RPC", async function () {
  const linha = {
    id: fixture.REMOTE_NOTE_ID,
    client_id: fixture.REMOTE_LINEAGE_ID,
    owner_id: fixture.OWNER_ID,
    content_sha256: "a".repeat(64),
    components_sha256: "b".repeat(64),
    components_payload_sha256: "c".repeat(64),
    version: 1,
    status: "lancada",
    supersedes_id: null,
    note_lineage_id: fixture.REMOTE_LINEAGE_ID
  };
  const h = harness({ fromResult: { data: [linha], error: null } });
  await h.iniciar();
  const resultado = await h.FiscalAuthV3.consultarNotaPorClientId({
    clientId: fixture.REMOTE_LINEAGE_ID,
    expectedUserId: fixture.OWNER_ID
  });
  assert.equal(resultado.error, null);
  assert.deepEqual(resultado.data, [linha]);
  assert.equal(h.estado.rpcCalls.length, 0);
  assert.equal(h.estado.fromCalls.length, 1);
  const chamada = h.estado.fromCalls[0];
  assert.equal(chamada.schema, "fiscal");
  assert.equal(chamada.tabela, "notes");
  assert.match(chamada.select, /content_sha256/);
  assert.match(chamada.select, /components_sha256/);
  assert.deepEqual(chamada.filtros, [
    ["client_id", fixture.REMOTE_LINEAGE_ID],
    ["owner_id", fixture.OWNER_ID]
  ]);
  assert.equal(chamada.limite, 2);
});

test("reconciliacao: resposta nula/ambigua nao vira inexistencia", async function () {
  const h = harness({ fromResult: { data: null, error: null } });
  await h.iniciar();
  const resultado = await h.FiscalAuthV3.consultarNotaPorClientId({
    clientId: fixture.REMOTE_LINEAGE_ID,
    expectedUserId: fixture.OWNER_ID
  });
  assert.equal(resultado.data, null);
  assert.equal(resultado.error.code, "CONSULTA_INDETERMINADA");
  assert.equal(h.estado.rpcCalls.length, 0);
});

test("reconciliacao: erro da consulta e devolvido sem mascarar", async function () {
  const erro = { code: "PGRST301", message: "sessao expirada", status: 401 };
  const h = harness({ fromResult: { data: null, error: erro } });
  await h.iniciar();
  const resultado = await h.FiscalAuthV3.consultarNotaPorClientId({
    clientId: fixture.REMOTE_LINEAGE_ID,
    expectedUserId: fixture.OWNER_ID
  });
  assert.equal(resultado.data, null);
  assert.deepEqual(resultado.error, erro);
});

test("reconciliacao: sessao invalida e owner divergente bloqueiam sem consultar", async function () {
  const semSessao = harness({ session: null, user: null });
  await semSessao.iniciar();
  const bloqueado = await semSessao.FiscalAuthV3.consultarNotaPorClientId({
    clientId: fixture.REMOTE_LINEAGE_ID,
    expectedUserId: fixture.OWNER_ID
  });
  assert.equal(bloqueado.error.code, "PGRST301");
  assert.equal(semSessao.estado.fromCalls.length, 0);

  const h = harness();
  await h.iniciar();
  const divergente = await h.FiscalAuthV3.consultarNotaPorClientId({
    clientId: fixture.REMOTE_LINEAGE_ID,
    expectedUserId: fixture.VALE3_ID
  });
  assert.equal(divergente.error.code, "42501");
  assert.equal(h.estado.fromCalls.length, 0);
});

test("reconciliacao: chaves extras bloqueiam e logout durante consulta vira contexto alterado", async function () {
  const h = harness();
  await h.iniciar();
  const extra = await h.FiscalAuthV3.consultarNotaPorClientId({
    clientId: fixture.REMOTE_LINEAGE_ID,
    expectedUserId: fixture.OWNER_ID,
    extra: true
  });
  assert.equal(extra.error.code, "22023");
  assert.equal(h.estado.fromCalls.length, 0);

  let h2;
  h2 = harness({
    fromHandler: function () {
      h2.estado.authCallback("SIGNED_OUT", null);
      return { data: [], error: null };
    }
  });
  await h2.iniciar();
  const resultado = await h2.FiscalAuthV3.consultarNotaPorClientId({
    clientId: fixture.REMOTE_LINEAGE_ID,
    expectedUserId: fixture.OWNER_ID
  });
  assert.equal(resultado.data, null);
  assert.equal(resultado.error.code, "AUTH_CONTEXT_CHANGED");
});

test("notas enviadas: restauracao da sessao notifica somente apos liberar consulta", async function () {
  const h = harness({
    fromResult: {
      data: [{ note_number: "951.287", created_at: "2026-12-16T10:00:00Z" }],
      error: null
    }
  });
  let consulta = null;
  let notificacoes = 0;
  h.FiscalAuth.onAuthChange(function () {
    notificacoes += 1;
    if (h.FiscalAuth.isAuthenticated()) {
      consulta = h.FiscalAuthV3.listarNotasEnviadas({
        expectedUserId: fixture.OWNER_ID
      });
    }
  });

  await h.iniciar();
  assert.equal(notificacoes, 1);
  assert.ok(consulta);
  const resultado = await consulta;
  assert.equal(resultado.error, null);
  assert.deepEqual(Array.from(resultado.data), ["951.287"]);
  assert.equal(h.estado.fromCalls.length, 1);
});

test("notas enviadas: login notifica apos liberar consulta", async function () {
  const h = harness({
    session: null,
    user: null,
    fromResult: {
      data: [{ note_number: "951.287", created_at: "2026-12-16T10:00:00Z" }],
      error: null
    }
  });
  let consulta = null;
  h.FiscalAuth.onAuthChange(function () {
    if (h.FiscalAuth.isAuthenticated()) {
      consulta = h.FiscalAuthV3.listarNotasEnviadas({
        expectedUserId: fixture.OWNER_ID
      });
    }
  });

  await h.iniciar();
  assert.equal(h.estado.fromCalls.length, 0);

  const usuario = { id: fixture.OWNER_ID, email: "sintetico@example.invalid" };
  h.estado.session = { user: usuario };
  h.estado.user = usuario;
  h.documento.getElementById("authEmail").value = usuario.email;
  h.documento.getElementById("authPassword").value = "senha-sintetica";
  const formulario = h.documento.getElementById("loginForm");
  assert.equal(typeof formulario.listeners.submit, "function");
  await formulario.listeners.submit({ preventDefault: function () {} });

  assert.ok(consulta);
  const resultado = await consulta;
  assert.equal(resultado.error, null);
  assert.deepEqual(Array.from(resultado.data), ["951.287"]);
  assert.equal(h.estado.fromCalls.length, 1);
});

test("notas enviadas: listagem read-only filtra owner e retorna somente numeros unicos", async function () {
  const h = harness({
    fromResult: {
      data: [
        { note_number: "951.287", created_at: "2026-12-16T10:00:00Z" },
        { note_number: "951.286", created_at: "2026-12-15T10:00:00Z" },
        { note_number: "951.287", created_at: "2026-12-14T10:00:00Z" }
      ],
      error: null
    }
  });
  await h.iniciar();

  const resultado = await h.FiscalAuthV3.listarNotasEnviadas({
    expectedUserId: fixture.OWNER_ID
  });

  assert.equal(resultado.error, null);
  assert.deepEqual(Array.from(resultado.data), ["951.287", "951.286"]);
  assert.equal(h.estado.rpcCalls.length, 0);
  assert.equal(h.estado.fromCalls.length, 1);
  const chamada = h.estado.fromCalls[0];
  assert.equal(chamada.schema, "fiscal");
  assert.equal(chamada.tabela, "notes");
  assert.equal(chamada.select, "note_number,created_at");
  assert.deepEqual(chamada.filtros, [["owner_id", fixture.OWNER_ID]]);
  assert.equal(chamada.ordem.coluna, "created_at");
  assert.equal(chamada.ordem.opcoes.ascending, false);
  assert.equal(chamada.limite, 1000);
});

test("notas enviadas: sessao, owner divergente e resposta ambigua falham fechados", async function () {
  const semSessao = harness({ session: null, user: null });
  await semSessao.iniciar();
  const bloqueado = await semSessao.FiscalAuthV3.listarNotasEnviadas({
    expectedUserId: fixture.OWNER_ID
  });
  assert.equal(bloqueado.error.code, "PGRST301");
  assert.equal(semSessao.estado.fromCalls.length, 0);

  const h = harness();
  await h.iniciar();
  const divergente = await h.FiscalAuthV3.listarNotasEnviadas({
    expectedUserId: fixture.VALE3_ID
  });
  assert.equal(divergente.error.code, "42501");
  assert.equal(h.estado.fromCalls.length, 0);

  const ambiguo = harness({ fromResult: { data: null, error: null } });
  await ambiguo.iniciar();
  const semResposta = await ambiguo.FiscalAuthV3.listarNotasEnviadas({
    expectedUserId: fixture.OWNER_ID
  });
  assert.equal(semResposta.data, null);
  assert.equal(semResposta.error.code, "CONSULTA_INDETERMINADA");
});

test("notas enviadas: logout durante consulta invalida o resultado", async function () {
  let h;
  h = harness({
    fromHandler: function () {
      h.estado.authCallback("SIGNED_OUT", null);
      return { data: [{ note_number: "951.287", created_at: "2026-12-16T10:00:00Z" }], error: null };
    }
  });
  await h.iniciar();
  const resultado = await h.FiscalAuthV3.listarNotasEnviadas({
    expectedUserId: fixture.OWNER_ID
  });
  assert.equal(resultado.data, null);
  assert.equal(resultado.error.code, "AUTH_CONTEXT_CHANGED");
});

function manifestoPdfSintetico() {
  const rows = [];
  const chaves = [
    "cost:clearing:taxa_liquidacao","cost:clearing:taxa_registro",
    "cost:bolsa:taxa_termo_opcoes","cost:bolsa:taxa_ana",
    "cost:bolsa:emolumentos","cost:bolsa:taxa_transferencia_ativos",
    "cost:custos_operacionais:taxa_operacional","cost:custos_operacionais:execucao",
    "cost:custos_operacionais:taxa_custodia","cost:custos_operacionais:impostos",
    "cost:custos_operacionais:outros"
  ];
  chaves.forEach(function (key, i) {
    rows.push({
      id: "10000000-0000-4000-8000-" + String(i + 1).padStart(12, "0"),
      row_number: i + 1, row_kind: "custo",
      raw: { component_key: key },
      normalized: { component_key: key, amount_cents: i === 0 ? 90 : 0, direction: i === 0 ? "D" : null },
      source_page: null, source_line: null
    });
  });
  rows.push({
    id: "10000000-0000-4000-8000-000000000012",
    row_number: 12, row_kind: "irrf",
    raw: { component_key: "irrf:irrf_operacoes" },
    normalized: { component_key: "irrf:irrf_operacoes", withheld_value_cents: 0, tax_modality: "comum", net_treatment: "separado" },
    source_page: null, source_line: null
  });
  return rows;
}

test("ponte PDF: upload autenticado e registro atomico usam owner validado e hash SHA-256", async function () {
  const h = harness({
    rpcHandler: function (funcao, args) {
      assert.equal(funcao, "register_pdf_import_v1");
      assert.equal(args.p_sha256.length, 64);
      assert.equal(args.p_rows.length, 12);
      return Promise.resolve({ data: { status: "concluida" }, error: null });
    }
  });
  await h.iniciar();
  const file = {
    name: "nota-clear.pdf", size: 5, type: "application/octet-stream",
    arrayBuffer: function () { return Promise.resolve(Uint8Array.from([37,80,68,70,45]).buffer); }
  };
  const result = await h.FiscalAuthV3.registrarPdfClear({
    expectedUserId: fixture.OWNER_ID,
    documentId: "20000000-0000-4000-8000-000000000001",
    importId: "20000000-0000-4000-8000-000000000002",
    file: file, filename: file.name, periodStart: "2026-12-08", periodEnd: "2026-12-08",
    parser: "clear_avista_v1", parserVersion: "1.0.1",
    report: { user_reviewed: true }, rows: manifestoPdfSintetico()
  }, { expectedUserId: fixture.OWNER_ID });
  assert.equal(result.error, null);
  assert.equal(result.data.sha256.length, 64);
  assert.equal(h.estado.storageCalls.length, 1);
  assert.equal(h.estado.storageCalls[0].op, "upload");
  assert.equal(h.estado.storageCalls[0].bucket, "fiscal-documents");
  assert.equal(h.estado.storageCalls[0].size, file.size);
  assert.equal(h.estado.storageCalls[0].type, "application/pdf");
  assert.equal(h.estado.storageCalls[0].name, file.name);
  assert.equal(h.estado.storageCalls[0].options.contentType, "application/pdf");
  assert.equal(h.estado.rpcCalls.length, 1);
  assert.equal(h.estado.rpcCalls[0].funcao, "register_pdf_import_v1");
  assert.equal(h.estado.rpcCalls[0].args.p_mime_type, "application/pdf");
  assert.equal(result.data.sha256, "38523c087796e5d5dd1cf9bad1fb026781a838dd9dd2cf8af58b9f6502a46778");
});

test("ponte PDF: owner divergente e manifesto incompleto bloqueiam antes do Storage", async function () {
  const h = harness();
  await h.iniciar();
  const file = { name: "nota.pdf", size: 1, type: "application/pdf", arrayBuffer: function () { return Promise.resolve(new ArrayBuffer(1)); } };
  const args = {
    expectedUserId: fixture.VALE3_ID,
    documentId: "20000000-0000-4000-8000-000000000001",
    importId: "20000000-0000-4000-8000-000000000002",
    file: file, filename: file.name, periodStart: "2026-12-08", periodEnd: "2026-12-08",
    parser: "clear_avista_v1", parserVersion: "1.0.1", report: {},
    rows: manifestoPdfSintetico()
  };
  const owner = await h.FiscalAuthV3.registrarPdfClear(args, { expectedUserId: fixture.VALE3_ID });
  assert.equal(owner.error.code, "42501");
  assert.equal(h.estado.storageCalls.length, 0);
  args.expectedUserId = fixture.OWNER_ID;
  args.rows.pop();
  const rows = await h.FiscalAuthV3.registrarPdfClear(args, { expectedUserId: fixture.OWNER_ID });
  assert.equal(rows.error.code, "22023");
  assert.equal(h.estado.storageCalls.length, 0);
});
test("ponte PDF: falha de rede apos RPC preserva Storage e sinaliza resultado indeterminado", async function () {
  const h = harness({
    rpcHandler: function () { return Promise.reject(new Error("network timeout")); }
  });
  await h.iniciar();
  const file = {
    name: "nota-clear.pdf", size: 5, type: "application/pdf",
    arrayBuffer: function () { return Promise.resolve(Uint8Array.from([37,80,68,70,45]).buffer); }
  };
  const result = await h.FiscalAuthV3.registrarPdfClear({
    expectedUserId: fixture.OWNER_ID,
    documentId: "20000000-0000-4000-8000-000000000003",
    importId: "20000000-0000-4000-8000-000000000004",
    file: file, filename: file.name, periodStart: "2026-12-08", periodEnd: "2026-12-08",
    parser: "clear_avista_v1", parserVersion: "1.0.1",
    report: { user_reviewed: true }, rows: manifestoPdfSintetico()
  }, { expectedUserId: fixture.OWNER_ID });
  assert.equal(result.indeterminate, true);
  assert.equal(result.error.code, "PDF_REGISTER_INDETERMINATE");
  assert.equal(result.reconciliation.import_id, "20000000-0000-4000-8000-000000000004");
  assert.equal(h.estado.storageCalls.filter(x => x.op === "upload").length, 1);
  assert.equal(h.estado.storageCalls.filter(x => x.op === "remove").length, 0);
});

test("ponte PDF: rejeicao SQL HTTP 400 remove upload cujo registro foi recusado", async function () {
  const h = harness({
    rpcHandler: function () {
      return Promise.resolve({ data: null, error: { code: "23514", message: "rejected" }, status: 400 });
    }
  });
  await h.iniciar();
  const file = {
    name: "nota-clear.pdf", size: 5, type: "application/pdf",
    arrayBuffer: function () { return Promise.resolve(Uint8Array.from([37,80,68,70,45]).buffer); }
  };
  const result = await h.FiscalAuthV3.registrarPdfClear({
    expectedUserId: fixture.OWNER_ID,
    documentId: "20000000-0000-4000-8000-000000000005",
    importId: "20000000-0000-4000-8000-000000000006",
    file: file, filename: file.name, periodStart: "2026-12-08", periodEnd: "2026-12-08",
    parser: "clear_avista_v1", parserVersion: "1.0.1",
    report: { user_reviewed: true }, rows: manifestoPdfSintetico()
  }, { expectedUserId: fixture.OWNER_ID });
  assert.equal(result.error.code, "23514");
  assert.equal(result.indeterminate, undefined);
  assert.equal(h.estado.storageCalls.filter(x => x.op === "remove").length, 1);
});
function pdfClearDadosConsulta() {
  const sha256 = "38523c087796e5d5dd1cf9bad1fb026781a838dd9dd2cf8af58b9f6502a46778";
  const documentId = "20000000-0000-4000-8000-000000000051";
  const importId = "20000000-0000-4000-8000-000000000052";
  const ownerId = fixture.OWNER_ID;
  const file = {
    name: "nota-clear.pdf",
    size: 5,
    type: "application/octet-stream",
    arrayBuffer: function () {
      return Promise.resolve(Uint8Array.from([37,80,68,70,45]).buffer);
    }
  };
  const documento = {
    id: documentId, owner_id: ownerId, kind: "nota_corretagem",
    original_filename: "nota-clear.pdf",
    storage_path: ownerId + "/" + documentId + "/nota-clear.pdf",
    sha256: sha256, byte_size: 5, mime_type: "application/pdf",
    period_start: "2026-12-08", period_end: "2026-12-08", status: "validado"
  };
  const importacao = {
    id: importId, owner_id: ownerId, document_id: documentId,
    parser: "clear_avista_v1", parser_version: "1.0.1",
    status: "concluida", rows_accepted: 12,
    report: {
      parser: "clear_avista_v1", parser_version: "1.0.1",
      user_reviewed: true, review_scope: "11 custos discriminados e IRRF separado"
    }
  };
  const chaves = [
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
    "cost:custos_operacionais:outros"
  ];
  const rows = chaves.map(function (key, i) {
    return {
      id: "10000000-0000-4000-8000-" + String(i + 51).padStart(12, "0"),
      owner_id: ownerId, import_id: importId, row_number: i + 1,
      row_kind: "custo", status: "aceita",
      normalized: { component_key: key, amount_cents: i === 0 ? 90 : 0, direction: i === 0 ? "D" : null }
    };
  });
  rows.push({
    id: "10000000-0000-4000-8000-000000000063",
    owner_id: ownerId, import_id: importId, row_number: 12,
    row_kind: "irrf", status: "aceita",
    normalized: {
      component_key: "irrf:irrf_operacoes", withheld_value_cents: 0,
      tax_modality: "comum", net_treatment: "separado"
    }
  });
  return { file, documento, importacao, rows, documentId, importId, ownerId, sha256 };
}

test("ponte V3 localiza PDF Clear existente por SHA-256 e recupera os 12 import_row_ids sem escrita", async function () {
  const dados = pdfClearDadosConsulta();
  const h = harness({
    fromHandler: function (consulta) {
      if (consulta.tabela === "documents") return { data: [dados.documento], error: null };
      if (consulta.tabela === "document_imports") return { data: [dados.importacao], error: null };
      if (consulta.tabela === "note_documents") return { data: [], error: null };
      if (consulta.tabela === "import_rows") return { data: dados.rows, error: null };
      throw new Error("Tabela inesperada: " + consulta.tabela);
    }
  });
  await h.iniciar();
  const result = await h.FiscalAuthV3.localizarPdfClear({
    expectedUserId: dados.ownerId, file: dados.file, tradeDate: "2026-12-08"
  }, { expectedUserId: dados.ownerId });
  assert.equal(result.error, null);
  assert.equal(result.data.found, true);
  assert.equal(result.data.document.document_id, dados.documentId);
  assert.equal(result.data.import.import_id, dados.importId);
  assert.equal(Object.keys(result.data.importRowIds).length, 12);
  assert.equal(result.data.importRowIds["cost:clearing:taxa_liquidacao"], dados.rows[0].id);
  assert.equal(result.data.importRowIds["irrf:irrf_operacoes"], dados.rows[11].id);
  assert.deepEqual(h.estado.fromCalls.map(x => x.tabela), ["documents", "document_imports", "note_documents", "import_rows"]);
  assert.equal(h.estado.storageCalls.length, 0);
  assert.equal(h.estado.rpcCalls.length, 0);
});

test("ponte V3 sem PDF anterior retorna found false sem iniciar upload ou RPC", async function () {
  const dados = pdfClearDadosConsulta();
  const h = harness({
    fromHandler: function (consulta) {
      assert.equal(consulta.tabela, "documents");
      return { data: [], error: null };
    }
  });
  await h.iniciar();
  const result = await h.FiscalAuthV3.localizarPdfClear({
    expectedUserId: dados.ownerId, file: dados.file, tradeDate: "2026-12-08"
  }, { expectedUserId: dados.ownerId });
  assert.equal(result.error, null);
  assert.equal(result.data.found, false);
  assert.equal(result.data.sha256, dados.sha256);
  assert.equal(h.estado.fromCalls.length, 1);
  assert.equal(h.estado.storageCalls.length, 0);
  assert.equal(h.estado.rpcCalls.length, 0);
});

test("ponte V3 bloqueia PDF com proveniência incompleta ou já vinculada sem tratá-lo como novo", async function () {
  const dados = pdfClearDadosConsulta();
  const incompleto = harness({
    fromHandler: function (consulta) {
      if (consulta.tabela === "documents") return { data: [dados.documento], error: null };
      if (consulta.tabela === "document_imports") return { data: [], error: null };
      throw new Error("Consulta nao deveria prosseguir.");
    }
  });
  await incompleto.iniciar();
  const bloqueado = await incompleto.FiscalAuthV3.localizarPdfClear({
    expectedUserId: dados.ownerId, file: dados.file, tradeDate: "2026-12-08"
  }, { expectedUserId: dados.ownerId });
  assert.equal(bloqueado.data, null);
  assert.equal(bloqueado.error.code, "PROVENIENCIA_INCOMPLETA");
  assert.equal(incompleto.estado.storageCalls.length, 0);

  const vinculado = harness({
    fromHandler: function (consulta) {
      if (consulta.tabela === "documents") return { data: [dados.documento], error: null };
      if (consulta.tabela === "document_imports") return { data: [dados.importacao], error: null };
      if (consulta.tabela === "note_documents") return { data: [{ id: "note-document", note_id: "note" }], error: null };
      throw new Error("Consulta nao deveria prosseguir.");
    }
  });
  await vinculado.iniciar();
  const jaVinculado = await vinculado.FiscalAuthV3.localizarPdfClear({
    expectedUserId: dados.ownerId, file: dados.file, tradeDate: "2026-12-08"
  }, { expectedUserId: dados.ownerId });
  assert.equal(jaVinculado.data, null);
  assert.equal(jaVinculado.error.code, "PROVENIENCIA_JA_VINCULADA");
  assert.equal(vinculado.estado.storageCalls.length, 0);
  assert.equal(vinculado.estado.rpcCalls.length, 0);
});

test("ponte Risco: sessao Supabase usa sessionStorage e remove chave Auth antiga", async function () {
  const h = harness();
  await h.iniciar();
  const auth = h.estado.createClientConfig.configuracao.auth;
  assert.equal(auth.persistSession, true);
  assert.equal(auth.storage, h.sessionStorage);
  assert.equal(auth.storageKey, "fiscal-auth-session-v1");
  assert.equal(h.localStorage.getItem("sb-example-auth-token"), null);
  assert.equal(Object.isFrozen(h.FiscalAuthRisco), true);
});

test("ponte Risco: consulta notas no schema fiscal, filtrada pelo owner e limitada", async function () {
  const linhas = [{
    id: fixture.OWNER_ID,
    mode: "day_trade_futuros",
    trade_date: "2026-12-14",
    total_net: "154.68",
    status: "lancada",
    version: 1,
    supersedes_id: null,
    note_lineage_id: fixture.OWNER_ID
  }];
  const h = harness({ fromHandler: function () {
    return Promise.resolve({ data: linhas, error: null, status: 200 });
  }});
  await h.iniciar();
  const resposta = await h.FiscalAuthRisco.listarNotas({ expectedUserId: fixture.OWNER_ID });
  assert.equal(resposta.error, null);
  assert.deepEqual(resposta.data, linhas);
  assert.equal(h.estado.fromCalls.length, 1);
  const chamada = h.estado.fromCalls[0];
  assert.equal(chamada.schema, "fiscal");
  assert.equal(chamada.tabela, "notes");
  assert.equal(chamada.select, "id,mode,trade_date,total_net,total_costs,irrf,irrf_day_trade,total_purchases,total_sales,created_at,status,version,supersedes_id,note_lineage_id");
  assert.deepEqual(chamada.filtros, [["owner_id", fixture.OWNER_ID]]);
  assert.equal(chamada.limite, 5000);
  assert.equal(chamada.ordem.coluna, "trade_date");
  assert.deepEqual(Object.keys(h.FiscalAuthRisco).sort(), ["carregarEstado", "consultarSaldoDisponivel", "listarNotas", "listarTrades", "salvarEstado"]);
});

test("ponte Risco: consulta operações read-only no schema fiscal, filtradas pelo owner e limitadas", async function () {
  const trades = [{
    id: fixture.TRADE_ID,
    note_id: fixture.OWNER_ID,
    account_id: fixture.ACCOUNT_ID,
    instrument_id: fixture.REMOTE_ID,
    trade_date: "2026-12-14",
    executed_at: null,
    side: "compra",
    quantity: 1,
    price: 100,
    gross_value: 100,
    direction: "D",
    modality: "day_trade",
    market: null,
    operational_strategy: "nao_informada",
    execution_time_status: "nao_informada",
    line_number: 1
  }];
  const h = harness({ fromHandler: function () {
    return Promise.resolve({ data: trades, error: null, status: 200 });
  }});
  await h.iniciar();
  const resposta = await h.FiscalAuthRisco.listarTrades({ expectedUserId: fixture.OWNER_ID });
  assert.equal(resposta.error, null);
  assert.deepEqual(resposta.data, trades);
  assert.equal(h.estado.fromCalls.length, 1);
  const chamada = h.estado.fromCalls[0];
  assert.equal(chamada.schema, "fiscal");
  assert.equal(chamada.tabela, "trades");
  assert.equal(chamada.select, "id,note_id,account_id,instrument_id,trade_date,executed_at,side,quantity,price,gross_value,direction,modality,market,operational_strategy,execution_time_status,line_number");
  assert.deepEqual(chamada.filtros, [["owner_id", fixture.OWNER_ID]]);
  assert.equal(chamada.limite, 5000);
  assert.equal(chamada.ordem.coluna, "trade_date");
});

test("ponte Risco: carrega estado somente leitura com owner e revision", async function () {
  const row = { state: { schema: "fiscal-risco-v1", saldo_caixa: 50, percentual_limite: 5, posicoes: [], movimentos: [], abertura: null, painel_semanal: null, audit: [] }, revision: 3, updated_at: "2026-12-16T12:00:00.000Z" };
  const h = harness({ fromHandler: function () {
    return Promise.resolve({ data: [row], error: null, status: 200 });
  }});
  await h.iniciar();
  const resposta = await h.FiscalAuthRisco.carregarEstado({ expectedUserId: fixture.OWNER_ID });
  assert.equal(resposta.error, null);
  assert.equal(resposta.data.revision, 3);
  assert.deepEqual(resposta.data.state, row.state);
  assert.equal(h.estado.fromCalls[0].schema, "fiscal");
  assert.equal(h.estado.fromCalls[0].tabela, "risk_state");
  assert.equal(h.estado.fromCalls[0].limite, 2);
  assert.deepEqual(h.estado.fromCalls[0].filtros, [["owner_id", fixture.OWNER_ID]]);
});

test("ponte Risco: grava por RPC CAS com revision esperada", async function () {
  const state = { schema: "fiscal-risco-v1", saldo_caixa: 50, percentual_limite: 5, posicoes: [], movimentos: [], abertura: null, painel_semanal: null, audit: [] };
  const h = harness({
    rpcHandler: function (nome, args) {
      assert.equal(nome, "save_risk_state_v1");
      return Promise.resolve({
        data: [{ state: args.p_state, revision: args.p_expected_revision + 1, updated_at: "2026-12-16T12:00:00.000Z" }],
        error: null,
        status: 200
      });
    }
  });
  await h.iniciar();
  const resposta = await h.FiscalAuthRisco.salvarEstado(
    { state: state, expectedRevision: 4 },
    { expectedUserId: fixture.OWNER_ID }
  );
  assert.equal(resposta.error, null);
  assert.equal(resposta.data.revision, 5);
  assert.equal(h.estado.rpcCalls.length, 1);
  assert.equal(h.estado.rpcCalls[0].schema, "fiscal");
  assert.equal(h.estado.rpcCalls[0].funcao, "save_risk_state_v1");
  assert.equal(h.estado.rpcCalls[0].args.p_expected_revision, 4);
  assert.deepEqual(h.estado.rpcCalls[0].args.p_state, state);
});

test("ponte Risco: owner divergente e logout durante leitura bloqueiam", async function () {
  const h = harness();
  await h.iniciar();
  const bloqueado = await h.FiscalAuthRisco.listarNotas({ expectedUserId: fixture.VALE3_ID });
  assert.equal(bloqueado.error.code, "42501");
  assert.equal(h.estado.fromCalls.length, 0);

  let chamada;
  const pendente = harness({
    fromHandler: function () {
      chamada.estado.authCallback("SIGNED_OUT", null);
      return Promise.resolve({ data: [], error: null, status: 200 });
    }
  });
  await pendente.iniciar();
  chamada = pendente;
  const resposta = await pendente.FiscalAuthRisco.listarNotas({ expectedUserId: fixture.OWNER_ID });
  assert.equal(resposta.error.code, "AUTH_CONTEXT_CHANGED");
});

"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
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
  const estado = {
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
    authCallback: null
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
    schema: function (nome) {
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
    createClient: function () { return cliente; }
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
    FISCAL_CONFIG: {
      supabaseUrl: "https://example.supabase.co",
      supabasePublishableKey: "sb_publishable_teste_local"
    },
    supabase: sdk,
    FiscalNotaV3: opcoes.semValidador ? null : adapter,
    FiscalComponentes: componentes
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
  assert.deepEqual(Object.keys(h.FiscalAuthV3), ["createNoteV3", "consultarNotaPorClientId"]);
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

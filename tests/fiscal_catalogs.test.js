"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const catalogs = require("../site-fiscal/fiscal-catalogs.js");

const RAIZ = path.resolve(__dirname, "..");
const SEED = path.join(RAIZ, "fiscal", "supabase", "admin", "seed_instruments_nota_951287.sql");
const SEED_WIN_G27 = path.join(RAIZ, "fiscal", "supabase", "admin", "correct_instrument_win_g27_expiry.sql");
const BROKER_ID = "55555555-5555-4555-8555-555555555555";
const ACCOUNT_ID = "66666666-6666-4666-8666-666666666666";
const USER_ID = "11111111-1111-4111-8111-111111111111";
const OPCOES = { expectedUserId: USER_ID };

function resposta(data, error) {
  return { data: data === undefined ? null : data, error: error || null, status: error ? 400 : 200 };
}

function fakeAuth() {
  const chamadas = [];
  const auth = {
    chamadas: chamadas,
    listBrokers: async function (opcoes) {
      chamadas.push({ tipo: "listBrokers", opcoes: opcoes });
      return resposta([]);
    },
    createBroker: async function (args, opcoes) {
      chamadas.push({ tipo: "createBroker", args: args, opcoes: opcoes });
      return resposta({ id: BROKER_ID, name: args.name }, null);
    },
    listAccounts: async function (args, opcoes) {
      chamadas.push({ tipo: "listAccounts", args: args, opcoes: opcoes });
      return resposta([]);
    },
    createAccount: async function (args, opcoes) {
      chamadas.push({ tipo: "createAccount", args: args, opcoes: opcoes });
      return resposta({ id: ACCOUNT_ID, broker_id: args.broker_id, label: args.label }, null);
    },
    listInstruments: async function (opcoes) {
      chamadas.push({ tipo: "listInstruments", opcoes: opcoes });
      return resposta([]);
    }
  };
  return auth;
}

test("catalogo: criar modulo nao faz chamadas", function () {
  const auth = fakeAuth();
  catalogs.criarCatalogo(auth);
  assert.equal(auth.chamadas.length, 0);
});

test("catalogo: localiza Clear existente sem cadastrar", async function () {
  const auth = fakeAuth();
  auth.listBrokers = async function (opcoes) {
    auth.chamadas.push({ tipo: "listBrokers", opcoes: opcoes });
    return resposta([{ id: BROKER_ID, name: "Clear" }]);
  };
  const api = catalogs.criarCatalogo(auth);
  const encontrado = await api.localizarCorretora("  Clear  ", OPCOES);
  assert.equal(encontrado.id, BROKER_ID);
  assert.equal(encontrado.name, "Clear");
  assert.equal(auth.chamadas.filter((c) => c.tipo === "createBroker").length, 0);
});

test("catalogo: cadastra Clear ausente com somente name", async function () {
  const auth = fakeAuth();
  const api = catalogs.criarCatalogo(auth);
  const resultado = await api.criarCorretora("Clear", OPCOES);
  assert.equal(resultado.criado, true);
  assert.equal(resultado.registro.id, BROKER_ID);
  const create = auth.chamadas.find((c) => c.tipo === "createBroker");
  assert.deepEqual(create.args, { name: "Clear" });
  assert.equal(Object.prototype.hasOwnProperty.call(create.args, "owner_id"), false);
});

test("catalogo: 23505 de corretora consulta novamente e reutiliza", async function () {
  const auth = fakeAuth();
  let listas = 0;
  auth.listBrokers = async function () {
    listas += 1;
    return resposta(listas === 1 ? [] : [{ id: BROKER_ID, name: "Clear" }]);
  };
  auth.createBroker = async function () {
    return resposta(null, { code: "23505", message: "duplicate key" });
  };
  const api = catalogs.criarCatalogo(auth);
  const resultado = await api.criarCorretora("Clear", OPCOES);
  assert.equal(resultado.criado, false);
  assert.equal(resultado.registro.id, BROKER_ID);
  assert.equal(listas, 2);
});

test("catalogo: localiza conta Clear no broker correto", async function () {
  const auth = fakeAuth();
  auth.listAccounts = async function (args) {
    auth.chamadas.push({ tipo: "listAccounts", args: args });
    return resposta([
      { id: ACCOUNT_ID, broker_id: args.broker_id, label: "Clear" }
    ]);
  };
  const api = catalogs.criarCatalogo(auth);
  const conta = await api.localizarConta(BROKER_ID, " Clear ", OPCOES);
  assert.equal(conta.id, ACCOUNT_ID);
  assert.equal(conta.broker_id, BROKER_ID);
  assert.equal(conta.label, "Clear");
});

test("catalogo: cadastra conta somente com broker_id e label", async function () {
  const auth = fakeAuth();
  const api = catalogs.criarCatalogo(auth);
  const resultado = await api.criarConta(BROKER_ID, "Clear", OPCOES);
  assert.equal(resultado.criado, true);
  const create = auth.chamadas.find((c) => c.tipo === "createAccount");
  assert.deepEqual(create.args, { broker_id: BROKER_ID, label: "Clear" });
  assert.equal(Object.prototype.hasOwnProperty.call(create.args, "owner_id"), false);
});

test("catalogo: 23505 de conta consulta novamente e reutiliza", async function () {
  const auth = fakeAuth();
  let listas = 0;
  auth.listAccounts = async function (args) {
    listas += 1;
    return resposta(listas === 1 ? [] : [{
      id: ACCOUNT_ID, broker_id: args.broker_id, label: "Clear"
    }]);
  };
  auth.createAccount = async function () {
    return resposta(null, { code: "23505", message: "duplicate key" });
  };
  const api = catalogs.criarCatalogo(auth);
  const resultado = await api.criarConta(BROKER_ID, "Clear", OPCOES);
  assert.equal(resultado.criado, false);
  assert.equal(resultado.registro.id, ACCOUNT_ID);
  assert.equal(listas, 2);
});

test("catalogo: erro de corretora de outro usuario e propagado", async function () {
  const auth = fakeAuth();
  auth.createAccount = async function () {
    return resposta(null, { code: "42501", message: "Corretora nao encontrada" });
  };
  const api = catalogs.criarCatalogo(auth);
  await assert.rejects(
    () => api.criarConta(BROKER_ID, "Clear", OPCOES),
    (erro) => erro.codigo === "42501"
  );
});

test("catalogo: clique repetido nao duplica corretora", async function () {
  const auth = fakeAuth();
  let listas = 0;
  let inserts = 0;
  auth.listBrokers = async function () {
    listas += 1;
    return resposta(listas <= 2 ? [] : [{ id: BROKER_ID, name: "Clear" }]);
  };
  auth.createBroker = async function (args) {
    inserts += 1;
    if (inserts === 1) return resposta({ id: BROKER_ID, name: args.name });
    return resposta(null, { code: "23505", message: "duplicate key" });
  };
  const api = catalogs.criarCatalogo(auth);
  const resultados = await Promise.all([
    api.criarCorretora("Clear", OPCOES),
    api.criarCorretora("Clear", OPCOES)
  ]);
  assert.equal(resultados[0].registro.id, BROKER_ID);
  assert.equal(resultados[1].registro.id, BROKER_ID);
  assert.equal(inserts, 2);
});

test("catalogo: ambiguidade de corretora ou conta bloqueia", async function () {
  const auth = fakeAuth();
  auth.listBrokers = async function () {
    return resposta([
      { id: BROKER_ID, name: "Clear" },
      { id: BROKER_ID, name: "Clear" }
    ]);
  };
  auth.listAccounts = async function (args) {
    return resposta([
      { id: ACCOUNT_ID, broker_id: args.broker_id, label: "Clear" },
      { id: ACCOUNT_ID, broker_id: args.broker_id, label: "Clear" }
    ]);
  };
  const api = catalogs.criarCatalogo(auth);
  await assert.rejects(
    () => api.localizarCorretora("Clear", OPCOES),
    (erro) => erro.codigo === "AMBIGUIDADE"
  );
  await assert.rejects(
    () => api.localizarConta(BROKER_ID, "Clear", OPCOES),
    (erro) => erro.codigo === "AMBIGUIDADE"
  );
});

test("catalogo: instrumentos sao somente leitura e reconhecem WDO/WIN", async function () {
  const auth = fakeAuth();
  auth.listInstruments = async function () {
    return resposta([
      { id: BROKER_ID, ticker: "WDO F27", asset_category: "futuro_dolar", expiry_date: "2027-01-04" },
      { id: ACCOUNT_ID, ticker: "WIN Z26", asset_category: "futuro_indice", expiry_date: "2026-12-16" }
    ]);
  };
  const api = catalogs.criarCatalogo(auth);
  const rows = await api.listarInstrumentos(OPCOES);
  assert.deepEqual(rows.map((r) => r.ticker), ["WDO F27", "WIN Z26"]);
  assert.equal(api.criarInstrumento, undefined);
  assert.equal(api.actualizarInstrumento, undefined);
});

test("seed: script administrativo esta fora de migrations e prepara os dois instrumentos", function () {
  assert.equal(fs.existsSync(SEED), true);
  assert.equal(SEED.includes(path.join("migrations", "")), false);
  const sql = fs.readFileSync(SEED, "utf8");
  assert.match(sql, /WDO F27/);
  assert.match(sql, /futuro_dolar/);
  assert.match(sql, /2027-01-04/);
  assert.match(sql, /WIN Z26/);
  assert.match(sql, /futuro_indice/);
  assert.match(sql, /2026-12-16/);
  assert.match(sql, /on conflict \(ticker\) do nothing/i);
  assert.match(sql, /raise exception/i);
  assert.match(sql, /^begin;/m);
  assert.match(sql, /^commit;/m);
  assert.doesNotMatch(sql, /\bowner_id\b/);
  assert.doesNotMatch(sql, /\bgross_value\b|\bprice\b|\bposition\b/i);
  assert.match(sql, /AINDA N.O FOI EXECUTADO/i);

  assert.equal(fs.existsSync(SEED_WIN_G27), true);
  assert.equal(SEED_WIN_G27.includes(path.join("migrations", "")), false);
  const correção = fs.readFileSync(SEED_WIN_G27, "utf8");
  assert.match(correção, /WIN G27/);
  assert.match(correção, /futuro_indice/);
  assert.match(correção, /2027-02-18/);
  assert.match(correção, /2027-02-17/);
  assert.match(correção, /FOR UPDATE/i);
  assert.match(correção, /RAISE EXCEPTION/i);
  assert.match(correção, /^BEGIN;/m);
  assert.match(correção, /^COMMIT;/m);
  assert.doesNotMatch(correção, /\bowner_id\b/i);
  assert.doesNotMatch(correção, /\bDELETE\s+FROM\b/i);
});

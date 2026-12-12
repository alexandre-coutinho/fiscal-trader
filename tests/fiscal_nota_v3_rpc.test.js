"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const adapter = require("../site-fiscal/fiscal-nota-v3.js");
const rpc = require("../site-fiscal/fiscal-nota-v3-rpc.js");
const fixture = require("./fixtures/nota-v3-sintetica.js");

const RAIZ = path.resolve(__dirname, "..");
const FONTE = fs.readFileSync(path.join(RAIZ, "site-fiscal", "fiscal-nota-v3-rpc.js"), "utf8");

function copiar(valor) {
  return JSON.parse(JSON.stringify(valor));
}

function envelope() {
  const resultado = adapter.adaptarNota(fixture.nota(), fixture.opcoes());
  assert.equal(resultado.ok, true, JSON.stringify(resultado.bloqueios));
  return resultado.payload;
}

function bridge(handler) {
  const chamadas = [];
  return {
    chamadas: chamadas,
    createNoteV3: function (payload, opcoes) {
      chamadas.push({ payload: payload, opcoes: opcoes });
      return handler(payload, opcoes);
    }
  };
}

function transmitir(payload, impl, overrides) {
  return rpc.transmitirNotaFiscalV3(Object.assign({
    envelope: payload,
    bridge: impl,
    expectedUserId: fixture.OWNER_ID,
    timeoutMs: 1000
  }, overrides || {}));
}

function comCustos(total) {
  const p = copiar(envelope());
  p.p_costs = [];
  for (let i = 0; i < total; i++) p.p_costs.push(fixture.custo("k" + i, 0));
  return p;
}

test("cliente v3: created valido e validado", async function () {
  const env = envelope();
  const fake = bridge(function (payload) {
    return Promise.resolve({
      data: fixture.respostaCriada(payload),
      error: null,
      status: 201
    });
  });
  const resultado = await transmitir(env, fake);
  assert.equal(resultado.ok, true);
  assert.equal(resultado.status, "created");
  assert.equal(resultado.replayed, false);
  assert.equal(resultado.client_id, env.p_client_id);
  assert.equal(resultado.totalComponentes, 0);
  assert.equal(fake.chamadas.length, 1);
  assert.equal(fake.chamadas[0].opcoes.expectedUserId, fixture.OWNER_ID);
});

test("cliente v3: grupo de posicao nao referenciado nao invalida created", async function () {
  const env = envelope();
  env.p_position_groups.push({
    group_key: "g1", ticker: "PETR4", lot_type: "padrao",
    operational_strategy: "swing_trade", status: "rascunho", notes: null
  });
  const fake = bridge(function (payload) {
    const data = fixture.respostaCriada(payload);
    data.position_group_ids = null;
    return Promise.resolve({ data: data, error: null, status: 201 });
  });
  const resultado = await transmitir(env, fake);
  assert.equal(resultado.ok, true);
  assert.equal(resultado.status, "created");
});

test("cliente v3: replay da mesma identidade", async function () {  const env = envelope();
  const fake = bridge(function (payload) {
    return Promise.resolve({ data: fixture.respostaReplay(payload), error: null, status: 200 });
  });
  const resultado = await transmitir(env, fake);
  assert.equal(resultado.ok, true);
  assert.equal(resultado.status, "replayed");
  assert.equal(resultado.replayed, true);
});

test("cliente v3: replay pode omitir IDs de componentes", async function () {
  const env = comCustos(1);
  const fake = bridge(function (payload) {
    return Promise.resolve({ data: fixture.respostaReplay(payload), error: null, status: 200 });
  });
  const resultado = await transmitir(env, fake);
  assert.equal(resultado.ok, true);
  assert.equal(resultado.status, "replayed");
});

test("cliente v3: replay de outra identidade nao e aceito", async function () {
  const env = envelope();
  const fake = bridge(function (payload) {
    return Promise.resolve({
      data: fixture.respostaReplay(payload, {
        client_id: "99999999-9999-4999-8999-999999999999"
      }),
      error: null,
      status: 200
    });
  });
  const resultado = await transmitir(env, fake);
  assert.equal(resultado.ok, false);
  assert.equal(resultado.status, "rejected");
  assert.equal(resultado.error.kind, "duplicata_outra_identidade");
});

test("cliente v3: replay de versao substituida nao e aceito", async function () {
  const env = envelope();
  const fake = bridge(function (payload) {
    return Promise.resolve({
      data: fixture.respostaReplay(payload, { note_status: "substituida" }),
      error: null,
      status: 200
    });
  });
  const resultado = await transmitir(env, fake);
  assert.equal(resultado.ok, false);
  assert.equal(resultado.status, "rejected");
  assert.equal(resultado.error.kind, "versao_nao_vigente");
});

test("cliente v3: resposta created incoerente e indeterminada", async function () {
  const env = envelope();
  const casos = [
    fixture.respostaCriada(env, { line_ids: [] }),
    fixture.respostaCriada(env, { components_sha256: null }),
    fixture.respostaCriada(env, { content_sha256: "x" }),
    fixture.respostaCriada(env, { id: "nao-e-uuid" }),
    fixture.respostaCriada(env, { client_id: "99999999-9999-4999-8999-999999999999" }),
    fixture.respostaCriada(env, { supersedes_id: "99999999-9999-4999-8999-999999999999" })
  ];
  for (const data of casos) {
    const fake = bridge(function () {
      return Promise.resolve({ data: data, error: null, status: 201 });
    });
    const resultado = await transmitir(env, fake);
    assert.equal(resultado.ok, false);
    assert.equal(resultado.status, "indeterminate");
    assert.equal(resultado.error.kind, "resposta_invalida");
  }
});

test("cliente v3: line_ids e IDs de componentes sao conferidos", async function () {
  const env = comCustos(1);
  const fakeLinha = bridge(function (payload) {
    const data = fixture.respostaCriada(payload);
    data.line_ids[0].client_line_id = "99999999-9999-4999-8999-999999999999";
    return Promise.resolve({ data: data, error: null, status: 201 });
  });
  assert.equal((await transmitir(env, fakeLinha)).status, "indeterminate");

  const fakeCusto = bridge(function (payload) {
    const data = fixture.respostaCriada(payload);
    data.cost_item_ids[0].item_key = "outro";
    return Promise.resolve({ data: data, error: null, status: 201 });
  });
  assert.equal((await transmitir(env, fakeCusto)).status, "indeterminate");

  const fakeIrrf = bridge(function (payload) {
    const data = fixture.respostaCriada(payload);
    data.irrf_ids = [{ id: "99999999-9999-4999-8999-999999999999" }];
    return Promise.resolve({ data: data, error: null, status: 201 });
  });
  assert.equal((await transmitir(env, fakeIrrf)).status, "indeterminate");
});

test("cliente v3: timeout e indeterminado, sem retry cego", async function () {
  const env = envelope();
  let chamadas = 0;
  const fake = bridge(function () {
    chamadas += 1;
    return new Promise(function () {});
  });
  const resultado = await transmitir(env, fake, { timeoutMs: 10 });
  assert.equal(resultado.status, "indeterminate");
  assert.equal(resultado.error.kind, "timeout");
  assert.equal(chamadas, 1);
});

test("cliente v3: erros transitorios, sessao, conflito e instrumento", async function () {
  const env = envelope();
  const casos = [
    [{ code: "PGRST001", message: "connection" }, 503, "indeterminate", "transitorio"],
    [{ code: "PGRST301", message: "JWT expired" }, 401, "rejected", "sessao_expirada"],
    [{ code: "P0001", message: "Conflito: client_id ja existe" }, 400, "rejected", "conflito"],
    [{ code: "P0002", message: "Instrumento nao cadastrado" }, 400, "rejected", "instrumento"],
    [{ code: "22023", message: "campo invalido" }, 400, "rejected", "validacao"],
    [{ code: null, message: "conflito http", status: 409 }, 200, "rejected", "conflito"],
    [{ code: null, message: "entidade invalida", status: 422 }, 200, "rejected", "validacao"],
    [{ code: null, message: "falha", status: 400 }, 503, "indeterminate", "transitorio"]
  ];
  for (const [error, status, esperadoStatus, kind] of casos) {
    const fake = bridge(function () {
      return Promise.resolve({ data: null, error: error, status: status });
    });
    const resultado = await transmitir(env, fake);
    assert.equal(resultado.status, esperadoStatus);
    assert.equal(resultado.error.kind, kind);
  }

  const erroComStatus = rpc.classificarErroRpc({ message: "falha", status: 401 }, 200);
  assert.equal(erroComStatus.kind, "sessao_expirada");
});

test("cliente v3: limite 1.000 e 1.001 antes da ponte", async function () {
  const envMil = comCustos(1000);
  const fakeMil = bridge(function (payload) {
    return Promise.resolve({
      data: fixture.respostaCriada(payload),
      error: null,
      status: 201
    });
  });
  const mil = await transmitir(envMil, fakeMil);
  assert.equal(mil.ok, true);
  assert.equal(fakeMil.chamadas.length, 1);

  const envMilEUm = comCustos(1001);
  const fakeMilEUm = bridge(function () {
    return Promise.resolve({ data: null, error: null, status: 200 });
  });
  const milEUm = await transmitir(envMilEUm, fakeMilEUm);
  assert.equal(milEUm.ok, false);
  assert.equal(milEUm.status, "rejected");
  assert.equal(milEUm.error.kind, "limite_componentes");
  assert.equal(fakeMilEUm.chamadas.length, 0);
});

test("cliente v3: payload invalido nao chama a ponte", async function () {
  const env = envelope();
  delete env.p_content.lines[0].ticker;
  const fake = bridge(function () {
    return Promise.resolve({ data: null, error: null, status: 200 });
  });
  const resultado = await transmitir(env, fake);
  assert.equal(resultado.status, "rejected");
  assert.equal(resultado.error.kind, "validacao_local");
  assert.equal(fake.chamadas.length, 0);
});

test("cliente v3: origem PDF e bloqueada antes da ponte", async function () {
  const env = envelope();
  env.p_content.header.source = "pdf_import";
  env.p_content.header.source_import_id = "99999999-9999-4999-8999-999999999999";
  const fake = bridge(function () {
    return Promise.resolve({ data: null, error: null, status: 200 });
  });
  const resultado = await transmitir(env, fake);
  assert.equal(resultado.status, "rejected");
  assert.equal(resultado.error.kind, "validacao_local");
  assert.match(resultado.error.message, /proveniencia/i);
  assert.equal(fake.chamadas.length, 0);
});

test("cliente v3: ponte ausente ou sem expectedUserId", async function () {
  const env = envelope();
  const semPonte = await rpc.transmitirNotaFiscalV3({
    envelope: env, bridge: null, expectedUserId: fixture.OWNER_ID
  });
  assert.equal(semPonte.status, "rejected");
  assert.equal(semPonte.error.kind, "configuracao");

  const fake = bridge(function () { return Promise.resolve({ data: null, error: null, status: 200 }); });
  const semUsuario = await withoutUser(env, fake);
  assert.equal(semUsuario.status, "rejected");
  assert.equal(semUsuario.error.kind, "autorizacao");
});

async function withoutUser(env, fake) {
  return rpc.transmitirNotaFiscalV3({
    envelope: env, bridge: fake, expectedUserId: ""
  });
}

test("cliente v3: sem fetch, storage, DOM ou criacao de cliente", function () {
  assert.doesNotMatch(FONTE, /\bfetch\s*\(/);
  assert.doesNotMatch(FONTE, /\blocalStorage\b/);
  assert.doesNotMatch(FONTE, /\bdocument\b/);
  assert.doesNotMatch(FONTE, /createClient/);
  assert.doesNotMatch(FONTE, /XMLHttpRequest/);
  assert.doesNotMatch(FONTE, /WebSocket/);
});

"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const Nucleo = require("../site-fiscal/fiscal-sidecar-v2-nucleo.js");
const Estados = require("../site-fiscal/fiscal-sidecar-v2-estados.js");

const CLIENT_ID = "6a48ee0c-bf75-5272-99ee-b6929184be5c";

function legado(over) {
  return Object.assign({
    id: "registro-legado-1",
    owner_id: "11111111-1111-4111-8111-111111111111",
    client_id: CLIENT_ID,
    envelope_json: "{\"p_client_id\":\"" + CLIENT_ID + "\"}",
    estado: "pending",
    auto_send: true,
    reenvio_automatico: true,
    tentativas: 3
  }, over || {});
}

test("classificacao v1 nunca devolve synced", function () {
  const estadosV1 = ["local", "pending", "synced", "conflict", "error"];
  for (const estado of estadosV1) {
    const resultado = Nucleo.classificarRegistroV1(legado({ estado: estado }));
    assert.notEqual(resultado.estado_v2, "synced", estado);
    assert.equal(Estados.ESTADOS.includes(resultado.estado_v2), true, estado);
    if (resultado.requer_prova === true) {
      assert.notEqual(resultado.estado_v2, "synced", estado);
    }
  }
});

test("classificacao v1 mapeia cada estado preservando conservadorismo", function () {
  const synced = Nucleo.classificarRegistroV1(legado({ estado: "synced" }));
  assert.equal(synced.ok, true);
  assert.equal(synced.estado_v2, "indeterminate");
  assert.equal(synced.motivo, "INCONCLUSIVO");
  assert.equal(synced.requer_prova, true);
  assert.equal(synced.requer_revisao, true);
  assert.equal(synced.confiar_em_synced, false);

  const pending = Nucleo.classificarRegistroV1(legado({ estado: "pending" }));
  assert.equal(pending.estado_v2, "indeterminate");
  assert.equal(pending.motivo, "RECUPERACAO_INTERROMPIDA");
  assert.equal(pending.requer_prova, false);

  const indeterminado = Nucleo.classificarRegistroV1(legado({ estado: "indeterminate" }));
  assert.equal(indeterminado.ok, true);
  assert.equal(indeterminado.estado_v2, "indeterminate");
  assert.equal(indeterminado.requer_prova, true);
  assert.equal(indeterminado.requer_revisao, true);

  const conflito = Nucleo.classificarRegistroV1(legado({ estado: "conflict" }));
  assert.equal(conflito.estado_v2, "conflict");
  assert.equal(conflito.motivo, "ESTADO_INCONSISTENTE");

  for (const estado of ["local", "error"]) {
    const resultado = Nucleo.classificarRegistroV1(legado({ estado: estado }));
    assert.equal(resultado.estado_v2, "draft");
    assert.equal(resultado.motivo, "DESISTENCIA_LOCAL");
    assert.equal(resultado.requer_prova, false);
  }
});

test("classificacao v1 nunca habilita auto_send nem reenvio", function () {
  for (const estado of ["local", "pending", "synced", "conflict", "error"]) {
    const resultado = Nucleo.classificarRegistroV1(legado({ estado: estado }));
    assert.equal(resultado.auto_send, false, estado);
    assert.equal(resultado.reenvio_automatico, false, estado);
    assert.equal(resultado.mutacao, false, estado);
  }
});

test("classificacao v1 nao altera o registro recebido", function () {
  const original = legado({ estado: "synced" });
  const copia = JSON.parse(JSON.stringify(original));
  const resultado = Nucleo.classificarRegistroV1(original);
  assert.deepEqual(original, copia);
  assert.notEqual(resultado, original);
  assert.equal(Object.isFrozen(resultado), true);
});

test("classificacao v1 e deterministica", function () {
  const original = legado({ estado: "synced" });
  assert.deepEqual(
    Object.assign({}, Nucleo.classificarRegistroV1(original)),
    Object.assign({}, Nucleo.classificarRegistroV1(original))
  );
});

test("registro v1 sem identidade ou envelope vai para quarentena", function () {
  const semIdentidade = Nucleo.classificarRegistroV1({
    estado: "pending", envelope_json: "{}"
  });
  assert.equal(semIdentidade.ok, false);
  assert.equal(semIdentidade.quarentena, true);
  assert.equal(semIdentidade.codigo, "IDENTIDADE_AUSENTE");
  assert.equal(semIdentidade.auto_send, false);

  const identidadeInvalida = Nucleo.classificarRegistroV1({
    estado: "pending", client_id: "nao-uuid", envelope_json: "{}"
  });
  assert.equal(identidadeInvalida.codigo, "IDENTIDADE_AUSENTE");

  const semEnvelope = Nucleo.classificarRegistroV1({ estado: "pending", client_id: CLIENT_ID });
  assert.equal(semEnvelope.ok, false);
  assert.equal(semEnvelope.quarentena, true);
  assert.equal(semEnvelope.codigo, "ENVELOPE_AUSENTE");

  const invalido = Nucleo.classificarRegistroV1(null);
  assert.equal(invalido.ok, false);
  assert.equal(invalido.codigo, "REGISTRO_V1_INVALIDO");
  assert.equal(invalido.quarentena, true);

  const desconhecido = Nucleo.classificarRegistroV1(legado({ estado: "remote_pending" }));
  assert.equal(desconhecido.ok, false);
  assert.equal(desconhecido.codigo, "ESTADO_V1_DESCONHECIDO");
  assert.equal(desconhecido.quarentena, true);
});

test("envelope v1 em objeto tambem e reconhecido, sem conversao", function () {
  const resultado = Nucleo.classificarRegistroV1(legado({
    envelope_json: undefined,
    envelope: { p_client_id: CLIENT_ID, p_content: { lines: [] } }
  }));
  assert.equal(resultado.ok, true);
  assert.equal(resultado.mutacao, false);
  assert.equal(resultado.estado_v2, "indeterminate");
});

test("percentual de estados v1 coberto pela matriz conservadora", function () {
  const cobertos = ["local", "pending", "synced", "conflict", "error"];
  const naoMapeados = ["draft", "sending", "finalizing", "reconciling",
    "rejected", "cancelled"];
  for (const estado of cobertos) {
    const resultado = Nucleo.classificarRegistroV1(legado({ estado: estado }));
    assert.equal(resultado.ok, true, estado);
    assert.equal(resultado.quarentena, false, estado);
  }
  for (const estado of naoMapeados) {
    const resultado = Nucleo.classificarRegistroV1(legado({ estado: estado }));
    assert.equal(resultado.ok, false, estado);
    assert.equal(resultado.codigo, "ESTADO_V1_DESCONHECIDO", estado);
  }
});

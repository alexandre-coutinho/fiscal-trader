"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const Fixture = require("./fixtures/nota-v3-sintetica.js");
const FiscalNotaV3 = require("../site-fiscal/fiscal-nota-v3.js");
const Persistencia = require("../site-fiscal/fiscal-sidecar-v2-persistencia.js");
const Nucleo = require("../site-fiscal/fiscal-sidecar-v2-nucleo.js");

const OWNER = Fixture.OWNER_ID;
const OUTRO = "99999999-9999-4999-8999-999999999999";

function montarSidecar(backend, ownerId) {
  let id = 0;
  return Nucleo.criarSidecarV2({
    backend: backend || Persistencia.criarBackendMemoria(),
    agora: function () { return "2026-12-14T12:00:00.000Z"; },
    gerarId: function () {
      id += 1;
      return "aaaaaaaa-0000-4000-8000-" + String(id).padStart(12, "0");
    }
  });
}

async function criarSnapshot(opcoes) {
  const opt = opcoes || {};
  const backend = opt.backend || Persistencia.criarBackendMemoria();
  const sidecar = montarSidecar(backend, OWNER);
  const nota = Fixture.nota();
  const adaptado = FiscalNotaV3.adaptarNota(nota, Fixture.opcoes());
  assert.equal(adaptado.ok, true, JSON.stringify(adaptado.bloqueios));

  const registro = await sidecar.prepararEnvelope({
    owner_id: OWNER,
    local_id: nota.id,
    note_version: 1,
    esquema_identidade: "fiscal-v3-client",
    envelope_json: JSON.stringify(adaptado.payload),
    source_json: JSON.stringify(nota),
    supersedes_id: null
  });
  await sidecar.registrarEnvelope(registro);

  if (opt.comTentativa) {
    await sidecar.iniciarTentativa(OWNER, registro.envelope_id);
  }

  return { backend: backend, sidecar: sidecar, registro: registro };
}

test("exportarSnapshot gera snapshot V2 validado e isolado por owner", async function () {
  const origem = await criarSnapshot({ comTentativa: true });
  const snapshot = await origem.sidecar.exportarSnapshot(OWNER);

  assert.equal(snapshot.schema, "fiscal-sidecar-v2-backup-v1");
  assert.equal(snapshot.owner_id, OWNER);
  assert.equal(snapshot.database, "fiscal-trader-sidecar-v2");
  assert.equal(snapshot.counts.envelopes, 1);
  assert.equal(snapshot.counts.journal, 4);
  assert.equal(snapshot.counts.attempts, 1);
  assert.equal(snapshot.counts.responses, 0);
  assert.equal(snapshot.stores.envelopes[0].estado, "sending");
  assert.ok(snapshot.stores.meta.some(function (item) { return item.key === "config"; }));
  assert.equal(snapshot.stores.meta.find(function (item) { return item.key === "config"; }).auto_send, false);
  assert.equal(await origem.sidecar.validarSnapshot(OWNER, snapshot).then(function (r) { return r.ok; }), true);
  await assert.rejects(
    function () { return origem.sidecar.validarSnapshot(OUTRO, snapshot); },
    function (erro) { assert.equal(erro.codigo, "OWNER_DIVERGENTE"); return true; }
  );
});

test("snapshot V2 adulterado e recusado antes de qualquer mesclagem", async function () {
  const origem = await criarSnapshot();
  const snapshot = await origem.sidecar.exportarSnapshot(OWNER);
  snapshot.stores.envelopes[0].estado = "synced";

  const destino = montarSidecar();
  await assert.rejects(
    function () { return destino.mesclarSnapshot(OWNER, snapshot); },
    function (erro) {
      assert.ok([
        "ENVELOPE_HASH_DIVERGENTE",
        "SNAPSHOT_HASH_DIVERGENTE",
        "SYNC_SEM_PROVA",
        "JOURNAL_INCONSISTENTE",
        "SNAPSHOT_JOURNAL_DIVERGENTE"
      ].includes(erro.codigo), erro.codigo);
      return true;
    }
  );
  const vazio = await destino.exportarSnapshot(OWNER);
  assert.equal(vazio.counts.envelopes, 0);
  assert.equal(vazio.counts.journal, 0);
});

test("mesclarSnapshot restaura atomicamente em banco vazio e e idempotente", async function () {
  const origem = await criarSnapshot({ comTentativa: true });
  const snapshot = await origem.sidecar.exportarSnapshot(OWNER);
  const destino = montarSidecar();

  const primeira = await destino.mesclarSnapshot(OWNER, snapshot);
  assert.equal(primeira.ok, true);
  assert.equal(primeira.modo, "merge-only");
  assert.equal(primeira.journal_apend_only, true);
  assert.equal(primeira.inseridos.envelopes, 1);
  assert.equal(primeira.inseridos.journal, 4);
  assert.equal(primeira.inseridos.attempts, 1);
  assert.equal(primeira.inseridos.meta, snapshot.stores.meta.length);

  const restaurado = await destino.exportarSnapshot(OWNER);
  assert.equal(restaurado.counts.envelopes, 1);
  assert.equal(restaurado.counts.journal, 4);
  assert.equal(restaurado.counts.attempts, 1);
  assert.equal(restaurado.stores.envelopes[0].estado, "sending");
  assert.deepEqual(
    restaurado.stores.journal.map(function (evento) { return evento.tipo; }),
    snapshot.stores.journal.map(function (evento) { return evento.tipo; })
  );

  const segunda = await destino.mesclarSnapshot(OWNER, snapshot);
  assert.equal(segunda.ok, true);
  for (const loja of Persistencia.NOMES_LOJAS) {
    assert.equal(segunda.inseridos[loja], 0, loja);
  }
  assert.equal((await destino.exportarSnapshot(OWNER)).counts.journal, 4);
});

test("colisao de seq do journal aborta a mesclagem inteira e preserva o journal atual", async function () {
  const origem = await criarSnapshot();
  const snapshot = await origem.sidecar.exportarSnapshot(OWNER);
  const backendDestino = Persistencia.criarBackendMemoria();
  const eventoExistente = {
    seq: 1,
    contrato: "fiscal-sidecar-v2-journal-v1",
    owner_id: OUTRO,
    envelope_id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
    tipo: "recuperacao",
    estado_anterior: null,
    estado_novo: null,
    motivo: null,
    attempt_id: null,
    attempt_seq: null,
    response_id: null,
    fencing_token: null,
    registrado_em: "2026-12-14T12:00:00.000Z",
    contexto: {}
  };
  backendDestino.injetar("journal", eventoExistente);
  const destino = montarSidecar(backendDestino);

  await assert.rejects(
    function () { return destino.mesclarSnapshot(OWNER, snapshot); },
    function (erro) {
      assert.equal(erro.codigo, "SNAPSHOT_CONFLITO");
      return true;
    }
  );
  const estado = backendDestino.instantaneo();
  assert.equal(estado.envelopes.length, 0);
  assert.equal(estado.journal.length, 1);
  assert.equal(estado.journal[0].owner_id, OUTRO);
  assert.equal(estado.meta.length, 0);
});

test("mesclarSnapshot nao sobrescreve envelope existente com identidade diferente", async function () {
  const origem = await criarSnapshot();
  const snapshot = await origem.sidecar.exportarSnapshot(OWNER);
  const backendDestino = Persistencia.criarBackendMemoria();
  const existente = JSON.parse(JSON.stringify(snapshot.stores.envelopes[0]));
  existente.estado = "conflict";
  backendDestino.injetar("envelopes", existente);
  const destino = montarSidecar(backendDestino);

  await assert.rejects(
    function () { return destino.mesclarSnapshot(OWNER, snapshot); },
    function (erro) { assert.equal(erro.codigo, "SNAPSHOT_CONFLITO"); return true; }
  );
  const estado = backendDestino.instantaneo();
  assert.equal(estado.envelopes.length, 1);
  assert.equal(estado.envelopes[0].estado, "conflict");
  assert.equal(estado.journal.length, 0);
});

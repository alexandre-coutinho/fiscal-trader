"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const BackupV1 = require("../site-fiscal/fiscal-backup-integrado.js");
const BackupV2 = require("../site-fiscal/fiscal-backup-completo-v2.js");
const RemotoV1 = require("../site-fiscal/fiscal-remoto.js");
const Fixture = require("./fixtures/nota-v3-sintetica.js");
const FiscalNotaV3 = require("../site-fiscal/fiscal-nota-v3.js");
const PersistenciaV2 = require("../site-fiscal/fiscal-sidecar-v2-persistencia.js");
const NucleoV2 = require("../site-fiscal/fiscal-sidecar-v2-nucleo.js");

const OWNER = Fixture.OWNER_ID;
const OUTRO = "99999999-9999-4999-8999-999999999999";
const NOW = "2026-12-14T12:00:00.000Z";

function fiscal(overrides) {
  return Object.assign({
    schema: "fiscal-site-v1",
    notas: [],
    lotes: [],
    abertura: null,
    conferencias: {},
    comp: { comum_acum: 0 },
    audit: [],
    exported_at: null,
    regra: { versao: "tab-fiscal-2026-12-04", data_base: "04/12/2026" }
  }, overrides || {});
}

function risco(overrides) {
  return Object.assign({
    schema: "fiscal-risco-v1",
    legado: null,
    legado_classificado: true,
    saldo_caixa: 0,
    percentual_limite: 5,
    posicoes: [],
    movimentos: [],
    abertura: null,
    audit: [],
    exported_at: null
  }, overrides || {});
}

function remotoV1(owner) {
  return {
    schema: "fiscal-remoto-v1",
    schema_version: 1,
    owner: owner,
    chave_logica: "fiscal-remoto-v1:" + owner,
    revision: 0,
    exported_at: NOW,
    registros: [],
    journal: []
  };
}

function criarSidecarV2(backend) {
  let id = 0;
  return NucleoV2.criarSidecarV2({
    backend: backend || PersistenciaV2.criarBackendMemoria(),
    agora: function () { return NOW; },
    gerarId: function () {
      id += 1;
      return "aaaaaaaa-0000-4000-8000-" + String(id).padStart(12, "0");
    }
  });
}

async function sidecarV2ComDados(backend) {
  const sidecar = criarSidecarV2(backend);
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
  return sidecar;
}

async function montarBackupV2(sidecarV2, overrides) {
  return BackupV2.montarBackup(Object.assign({
    owner: OWNER,
    fiscal: fiscal({ notas: [{ id: "nota-sintetica" }] }),
    risco: risco({ posicoes: [{ id: "posicao-sintetica" }] }),
    remoto: remotoV1(OWNER),
    sidecarV2: sidecarV2,
    exportedAt: NOW,
    validarSidecar: function (snapshot, owner) {
      return RemotoV1.validarSnapshot(snapshot, owner);
    }
  }, overrides || {}));
}

function portasDeTeste(estado) {
  return {
    capturar: async function () {
      return JSON.parse(JSON.stringify(estado));
    },
    gravarFiscal: async function (novo) {
      estado.fiscal = JSON.parse(JSON.stringify(novo));
    },
    gravarRisco: async function (novo) {
      estado.risco = JSON.parse(JSON.stringify(novo));
    },
    gravarRemoto: async function (novo) {
      estado.remoto = JSON.parse(JSON.stringify(novo));
      return { ok: true };
    },
    restaurar: async function (anterior) {
      estado.fiscal = JSON.parse(JSON.stringify(anterior.fiscal));
      estado.risco = JSON.parse(JSON.stringify(anterior.risco));
      estado.remoto = JSON.parse(JSON.stringify(anterior.remoto));
    }
  };
}

test("backup completo V2 contem backup V1 intacto e snapshot Sidecar V2", async function () {
  const sidecar = await sidecarV2ComDados();
  const backup = await montarBackupV2(sidecar);

  assert.equal(backup.schema, "fiscal-trader-backup-v2");
  assert.equal(backup.schema_version, 1);
  assert.deepEqual(Object.keys(backup.modules).sort(), ["base", "sidecar_v2"]);
  assert.equal(backup.modules.base.schema, "fiscal-trader-backup-v1");
  assert.equal(backup.modules.sidecar_v2.schema, "fiscal-sidecar-v2-backup-v1");
  assert.equal(backup.modules.sidecar_v2.counts.envelopes, 1);

  const validado = await BackupV2.validarBackup(backup, {
    owner: OWNER,
    sidecarV2: sidecar,
    validarSidecar: function (snapshot, owner) {
      return RemotoV1.validarSnapshot(snapshot, owner);
    }
  });
  assert.equal(validado.ok, true);
  assert.equal(validado.tipo, "completo-v2");
  assert.equal(validado.base.backup.schema, "fiscal-trader-backup-v1");
});

test("classificador preserva backups integrados V1 e reconhece o novo V2", async function () {
  const sidecar = await sidecarV2ComDados();
  const backupV2 = await montarBackupV2(sidecar);
  const backupV1 = backupV2.modules.base;

  assert.equal(BackupV2.classificarBackup(backupV2), "completo-v2");
  assert.equal(BackupV2.classificarBackup(backupV1), "integrado");
  const legadoValidado = await BackupV2.validarQualquerBackup(backupV1, {
    owner: OWNER,
    validarSidecar: function (snapshot, owner) {
      return RemotoV1.validarSnapshot(snapshot, owner);
    }
  });
  assert.equal(legadoValidado.tipo, "integrado");
});

test("backup V2 recusa adulteracao e owner divergente", async function () {
  const sidecar = await sidecarV2ComDados();
  const backup = await montarBackupV2(sidecar);
  const adulterado = JSON.parse(JSON.stringify(backup));
  adulterado.modules.sidecar_v2.stores.envelopes[0].estado = "synced";

  await assert.rejects(
    function () {
      return BackupV2.validarBackup(adulterado, {
        owner: OWNER, sidecarV2: sidecar,
        validarSidecar: function (snapshot, owner) { return RemotoV1.validarSnapshot(snapshot, owner); }
      });
    },
    function (erro) {
      assert.ok(erro.codigo === "HASH_DIVERGENTE" ||
        erro.codigo === "SNAPSHOT_HASH_DIVERGENTE" ||
        erro.codigo === "ENVELOPE_HASH_DIVERGENTE" ||
        erro.codigo === "SNAPSHOT_JOURNAL_DIVERGENTE");
      return true;
    }
  );

  await assert.rejects(
    function () {
      return BackupV2.validarBackup(backup, {
        owner: OUTRO, sidecarV2: sidecar,
        validarSidecar: function (snapshot, owner) { return RemotoV1.validarSnapshot(snapshot, owner); }
      });
    },
    function (erro) { assert.equal(erro.codigo, "OWNER_DIVERGENTE"); return true; }
  );
});

test("planejamento do backup V2 aplica V1 pela estrategia escolhida e V2 por merge-only", async function () {
  const sidecar = await sidecarV2ComDados();
  const backup = await montarBackupV2(sidecar);
  const validacao = await BackupV2.validarBackup(backup, {
    owner: OWNER, sidecarV2: sidecar,
    validarSidecar: function (snapshot, owner) { return RemotoV1.validarSnapshot(snapshot, owner); }
  });
  const plano = BackupV2.planejarRestauracao(validacao, {}, {
    estrategia: "substituir",
    decisaoHumana: true
  });

  assert.equal(plano.tipo, "completo-v2");
  assert.equal(plano.base.estrategia, "substituir");
  assert.equal(plano.sidecar_v2_estrategia, "merge-only");
  assert.equal(plano.sidecar_v2.counts.envelopes, 1);
});

test("aplicar backup V2 restaura base e mescla Sidecar V2 sem sobrescrita", async function () {
  const sidecarOrigem = await sidecarV2ComDados();
  const backup = await montarBackupV2(sidecarOrigem);
  const validacao = await BackupV2.validarBackup(backup, {
    owner: OWNER, sidecarV2: sidecarOrigem,
    validarSidecar: function (snapshot, owner) { return RemotoV1.validarSnapshot(snapshot, owner); }
  });
  const plano = BackupV2.planejarRestauracao(validacao, {}, {
    estrategia: "substituir", decisaoHumana: true
  });
  const estado = {
    fiscal: fiscal({ notas: [{ id: "anterior" }] }),
    risco: risco({ posicoes: [{ id: "anterior" }] }),
    remoto: { sentinel: "v1-anterior" }
  };
  const portas = portasDeTeste(estado);
  const destinoV2 = criarSidecarV2();

  const resultado = await BackupV2.aplicarRestauracao(plano, portas, destinoV2);

  assert.equal(resultado.ok, true);
  assert.equal(estado.fiscal.notas[0].id, "nota-sintetica");
  assert.equal(estado.risco.posicoes[0].id, "posicao-sintetica");
  assert.equal(estado.remoto.registros.length, 0);
  assert.equal(resultado.sidecar_v2.modo, "merge-only");
  assert.equal((await destinoV2.exportarSnapshot(OWNER)).counts.envelopes, 1);
});

test("falha na mesclagem V2 reverte Fiscal, Risco e Sidecar V1", async function () {
  const sidecarOrigem = await sidecarV2ComDados();
  const backup = await montarBackupV2(sidecarOrigem);
  const validacao = await BackupV2.validarBackup(backup, {
    owner: OWNER, sidecarV2: sidecarOrigem,
    validarSidecar: function (snapshot, owner) { return RemotoV1.validarSnapshot(snapshot, owner); }
  });
  const plano = BackupV2.planejarRestauracao(validacao, {}, {
    estrategia: "substituir", decisaoHumana: true
  });
  const estado = {
    fiscal: fiscal({ notas: [{ id: "anterior" }] }),
    risco: risco({ posicoes: [{ id: "anterior" }] }),
    remoto: { sentinel: "v1-anterior" }
  };
  const antes = JSON.parse(JSON.stringify(estado));
  const portas = portasDeTeste(estado);
  const ladoV2QueFalha = {
    mesclarSnapshot: async function () { throw new Error("seq global em conflito"); }
  };

  await assert.rejects(
    function () { return BackupV2.aplicarRestauracao(plano, portas, ladoV2QueFalha); },
    function (erro) {
      assert.equal(erro.codigo, "SIDECAR_V2_MERGE_FALHOU");
      assert.match(erro.message, /foram revertidos/);
      return true;
    }
  );
  assert.deepEqual(estado, antes);
});

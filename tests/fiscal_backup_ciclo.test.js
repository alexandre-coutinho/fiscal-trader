"use strict";

/* A2.57.4.2 — ciclo completo de backup integrado.
 *
 * Exercita as funcoes reais de sidecar e backup:
 * dados sinteticos -> exportar -> montar backup -> validar -> importar ->
 * restaurar -> conferir estado final.
 */

const test = require("node:test");
const assert = require("node:assert/strict");

const Backup = require("../site-fiscal/fiscal-backup-integrado.js");
const Remoto = require("../site-fiscal/fiscal-remoto.js");

const OWNER = "11111111-1111-4111-8111-111111111111";
const OUTRO = "99999999-9999-4999-8999-999999999999";
const BROKER = "22222222-2222-4222-8222-222222222222";
const ACCOUNT = "33333333-3333-4333-8333-333333333333";
const LOCAL_PENDING = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const LOCAL_IND = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";
const LOCAL_CONFLICT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3";
const LOCAL_EXTRA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4";
const LOCAL_EXTRA_IND = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa5";
const LOCAL_EXTRA_CONFLICT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa6";
const CLIENT_PENDING = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1";
const CLIENT_IND = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2";
const CLIENT_CONFLICT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb3";
const CLIENT_EXTRA = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb4";
const CLIENT_EXTRA_IND = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb5";
const CLIENT_EXTRA_CONFLICT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb6";
const CLIENT_OUTRO = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb7";
const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);
const HASH_C = "c".repeat(64);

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

function envelope(clientId) {
  return {
    p_client_id: clientId,
    p_content: {
      schema: "fiscal-nota-v3",
      header: {
        account_id: ACCOUNT,
        account_label: "Conta sintetica",
        broker_id: BROKER,
        irrf_section_status: "ausente",
        market: "a_vista",
        mode: "acoes_a_vista",
        note_lineage_id: null,
        note_number: "123.456",
        note_sheet: 1,
        source: "manual",
        source_import_id: null,
        trade_date: "2026-12-10"
      },
      lines: [{
        client_line_id: clientId,
        direction: "C",
        executed_at: null,
        execution_time_status: "nao_informada",
        gross_value: 100,
        line_lineage_id: clientId,
        line_number: 1,
        lot_type: null,
        market: "a_vista",
        modality_original: "comum",
        operational_strategy: "swing_trade",
        position_group_key: null,
        price: 100,
        quantity: 1,
        side: "venda",
        supersedes_line_id: null,
        tax_modality: "comum",
        ticker: "PETR4"
      }],
      summary: {
        gross_value: 100,
        total_conference: null,
        total_costs: 0,
        total_net: 100,
        total_purchases: 0,
        total_sales: 100
      }
    },
    p_costs: [],
    p_irrf: [],
    p_irrf_groups: [],
    p_documents: [],
    p_position_groups: [],
    p_custody_transfers: [],
    p_allocations: [],
    p_supersedes_id: null,
    p_correction_reason: null
  };
}

function entrada(localId, clientId) {
  return {
    local_id: localId,
    client_id: clientId,
    note_lineage_id: localId,
    supersedes_id: null,
    content_sha256: HASH_A,
    components_sha256: HASH_B,
    components_payload_sha256: HASH_C,
    broker_id: BROKER,
    account_id: ACCOUNT,
    line_map: {},
    component_counts: {
      cost_items: 0, irrf: 0, irrf_groups: 0, documents: 0,
      position_groups: 0, custody_transfers: 0, allocations: 0
    },
    total_componentes: 0
  };
}

function novoSidecar(backend) {
  return Remoto.criarSidecar({
    owner: OWNER,
    backend: backend || Remoto.criarBackendMemoria(),
    agora: () => "2026-12-12T12:00:00.000Z"
  });
}

async function registrar(sidecar, localId, clientId) {
  await sidecar.registrarLocal(entrada(localId, clientId));
  await sidecar.prepararEnvio(localId, envelope(clientId));
}

async function sidecarComEstados() {
  const sidecar = novoSidecar();
  await registrar(sidecar, LOCAL_PENDING, CLIENT_PENDING);
  await registrar(sidecar, LOCAL_IND, CLIENT_IND);
  await sidecar.marcarIndeterminado(LOCAL_IND, { erro: "timeout sintetico" });
  await registrar(sidecar, LOCAL_CONFLICT, CLIENT_CONFLICT);
  await sidecar.marcarConflito(LOCAL_CONFLICT, { motivo: "conflito sintetico" });
  return sidecar;
}

function portasDeEstado(sidecarDestino, estado) {
  return {
    capturar: async function () {
      return {
        fiscal: JSON.parse(JSON.stringify(estado.fiscal)),
        risco: JSON.parse(JSON.stringify(estado.risco)),
        remoto: await sidecarDestino.lerSnapshotBruto()
      };
    },
    gravarFiscal: async function (novo) {
      estado.fiscal = JSON.parse(JSON.stringify(novo));
    },
    gravarRisco: async function (novo) {
      estado.risco = JSON.parse(JSON.stringify(novo));
    },
    gravarRemoto: async function (snapshot, opcoes) {
      return sidecarDestino.substituirSnapshot(snapshot, {
        estrategia: opcoes && opcoes.estrategia === "merge" ? "merge" : "substituir",
        decisaoHumana: true,
        falharEmConflito: !opcoes || opcoes.estrategia !== "merge"
      });
    },
    restaurar: async function (anterior) {
      estado.fiscal = anterior.fiscal;
      estado.risco = anterior.risco;
      try {
        await sidecarDestino.substituirSnapshot(anterior.remoto, {
          estrategia: "substituir", decisaoHumana: true, forcar: true
        });
      } catch (e) {
        if (e && (e.codigo === "ENVELOPE_ADULTERADO" || e.codigo === "HASH_INVALIDO")) {
          return;
        }
        throw e;
      }
    }
  };
}

test("ciclo completo: exportar, validar, importar e restaurar sem duplicar", async () => {
  const origem = await sidecarComEstados();
  const snapshotOrigem = await origem.exportar();
  assert.equal(snapshotOrigem.registros.length, 3);
  assert.equal(snapshotOrigem.journal.length >= 6, true);

  const fiscalSintetico = fiscal({ notas: [{ id: "n1", valor: 100 }] });
  const riscoSintetico = risco({ saldo_caixa: 50 });
  const backup = await Backup.montarBackup({
    owner: OWNER,
    fiscal: fiscalSintetico,
    risco: riscoSintetico,
    remoto: snapshotOrigem,
    exportedAt: "2026-12-12T12:00:00.000Z"
  });
  const validado = await Backup.validarBackupIntegrado(backup, { owner: OWNER });
  assert.equal(validado.ok, true);

  const plano = Backup.planejarRestauracao(validado, {}, {
    estrategia: "substituir",
    decisaoHumana: true
  });
  const destino = novoSidecar();
  const estado = { fiscal: fiscal(), risco: risco() };
  const resultado = await Backup.aplicarRestauracao(
    plano, portasDeEstado(destino, estado)
  );

  assert.equal(resultado.ok, true);
  assert.equal(resultado.avisos.length, 0);
  assert.deepEqual(estado.fiscal, fiscalSintetico);
  assert.deepEqual(estado.risco, riscoSintetico);

  const final = await destino.exportar();
  const ids = final.registros.map((r) => r.local_id).sort();
  assert.deepEqual(ids, [LOCAL_CONFLICT, LOCAL_IND, LOCAL_PENDING].sort());
  assert.equal(new Set(ids).size, 3);
  const estados = Object.fromEntries(final.registros.map((r) => [r.local_id, r.estado]));
  assert.equal(estados[LOCAL_PENDING], "pending");
  assert.equal(estados[LOCAL_IND], "indeterminate");
  assert.equal(estados[LOCAL_CONFLICT], "conflict");
  assert.equal(final.journal.some((j) => j.tipo === "restauracao"), true);
  assert.equal(final.journal.some((j) => j.para === "indeterminate"), true);
  assert.equal(final.journal.some((j) => j.para === "conflict"), true);
  assert.equal(final.revision > 0, true);
});

test("ciclo preserva pending/indeterminate/conflict do sidecar atual", async () => {
  const origem = await sidecarComEstados();
  const snapshotOrigem = await origem.exportar();
  const backup = await Backup.montarBackup({
    owner: OWNER, fiscal: fiscal(), risco: risco(), remoto: snapshotOrigem
  });
  const validado = await Backup.validarBackupIntegrado(backup, { owner: OWNER });
  const plano = Backup.planejarRestauracao(validado, {}, {
    estrategia: "substituir", decisaoHumana: true
  });

  const destino = novoSidecar();
  await registrar(destino, LOCAL_EXTRA, CLIENT_EXTRA);
  await registrar(destino, LOCAL_EXTRA_IND, CLIENT_EXTRA_IND);
  await destino.marcarIndeterminado(LOCAL_EXTRA_IND, { erro: "timeout sintetico" });
  await registrar(destino, LOCAL_EXTRA_CONFLICT, CLIENT_EXTRA_CONFLICT);
  await destino.marcarConflito(LOCAL_EXTRA_CONFLICT, { motivo: "conflito sintetico" });
  const resultado = await Backup.aplicarRestauracao(
    plano, portasDeEstado(destino, { fiscal: fiscal(), risco: risco() })
  );

  assert.equal(resultado.ok, true);
  assert.equal(resultado.avisos.length > 0, true);
  assert.match(resultado.avisos.join(" "), /preservado/);
  const final = await destino.exportar();
  const porId = Object.fromEntries(final.registros.map((r) => [r.local_id, r.estado]));
  assert.equal(porId[LOCAL_EXTRA], "pending");
  assert.equal(porId[LOCAL_EXTRA_IND], "indeterminate");
  assert.equal(porId[LOCAL_EXTRA_CONFLICT], "conflict");
  assert.equal(final.registros.length, 6);
});

test("restauracao sobre sidecar corrompido captura tolerante e aplica backup", async () => {
  const origem = await sidecarComEstados();
  const snapshotOrigem = await origem.exportar();
  const backup = await Backup.montarBackup({
    owner: OWNER, fiscal: fiscal(), risco: risco(), remoto: snapshotOrigem
  });
  const validado = await Backup.validarBackupIntegrado(backup, { owner: OWNER });
  const plano = Backup.planejarRestauracao(validado, {}, {
    estrategia: "substituir", decisaoHumana: true
  });

  const backend = Remoto.criarBackendMemoria();
  const destino = novoSidecar(backend);
  await registrar(destino, LOCAL_EXTRA, CLIENT_EXTRA);
  const snapshotCorrompido = await destino.exportar();
  const corrompido = JSON.parse(JSON.stringify(snapshotCorrompido.registros[0]));
  corrompido.envelope.p_content.header.account_label = "Adulterado";
  backend.injetarRegistro(corrompido);
  await assert.rejects(() => destino.exportar(), /ENVELOPE_ADULTERADO|nao corresponde/);

  const resultado = await Backup.aplicarRestauracao(
    plano, portasDeEstado(destino, { fiscal: fiscal(), risco: risco() })
  );
  assert.equal(resultado.ok, true);
  assert.match(resultado.avisos.join(" "), /preservado/);
  const final = await destino.lerSnapshot();
  assert.equal(final.registros.length, 4);
  assert.ok(final.registros.some((r) => r.local_id === LOCAL_EXTRA));
  for (const id of [LOCAL_PENDING, LOCAL_IND, LOCAL_CONFLICT]) {
    assert.ok(final.registros.some((r) => r.local_id === id));
  }
});

test("substituirSnapshot com falharEmConflito nao grava estado parcial", async () => {
  const destino = novoSidecar();
  await destino.registrarLocal(entrada(LOCAL_PENDING, CLIENT_PENDING));

  const origem = novoSidecar();
  await registrar(origem, LOCAL_PENDING, CLIENT_OUTRO);
  const snapshotOrigem = await origem.exportar();

  await assert.rejects(
    () => destino.substituirSnapshot(snapshotOrigem, {
      estrategia: "substituir", decisaoHumana: true, falharEmConflito: true
    }),
    /CONFLITO_RESTAURACAO|conflito/
  );
  const final = await destino.lerSnapshotBruto();
  assert.equal(final.registros.length, 1);
  assert.equal(final.registros[0].estado, "local");
  assert.equal(final.registros[0].client_id, CLIENT_PENDING);
  assert.equal(final.journal.some((j) => j.tipo === "restauracao"), false);
});

test("restauracao sobre sidecar com hash malformado usa captura bruta", async () => {
  const origem = await sidecarComEstados();
  const snapshotOrigem = await origem.exportar();
  const backup = await Backup.montarBackup({
    owner: OWNER, fiscal: fiscal(), risco: risco(), remoto: snapshotOrigem
  });
  const validado = await Backup.validarBackupIntegrado(backup, { owner: OWNER });
  const plano = Backup.planejarRestauracao(validado, {}, {
    estrategia: "substituir", decisaoHumana: true
  });

  const backend = Remoto.criarBackendMemoria();
  const destino = novoSidecar(backend);
  await registrar(destino, LOCAL_EXTRA, CLIENT_EXTRA);
  const bruto = await destino.lerSnapshotBruto();
  const corrompido = JSON.parse(JSON.stringify(bruto.registros[0]));
  corrompido.envelope_sha256 = "bad";
  backend.injetarRegistro(corrompido);
  await assert.rejects(() => destino.exportar(), /HASH_INVALIDO|hash/i);

  const resultado = await Backup.aplicarRestauracao(
    plano, portasDeEstado(destino, { fiscal: fiscal(), risco: risco() })
  );
  assert.equal(resultado.ok, true);
  const final = await destino.lerSnapshotBruto();
  assert.equal(final.registros.length, 4);
  assert.ok(final.registros.some((r) => r.local_id === LOCAL_EXTRA));
  for (const id of [LOCAL_PENDING, LOCAL_IND, LOCAL_CONFLICT]) {
    assert.ok(final.registros.some((r) => r.local_id === id));
  }
});

test("ciclo faz rollback completo em falha de quota na restauracao", async () => {
  const origem = await sidecarComEstados();
  const snapshotOrigem = await origem.exportar();
  const backup = await Backup.montarBackup({
    owner: OWNER, fiscal: fiscal({ notas: [{ id: "nova" }] }), risco: risco(), remoto: snapshotOrigem
  });
  const validado = await Backup.validarBackupIntegrado(backup, { owner: OWNER });
  const plano = Backup.planejarRestauracao(validado, {}, {
    estrategia: "substituir", decisaoHumana: true
  });

  const destino = novoSidecar();
  await registrar(destino, LOCAL_EXTRA, CLIENT_EXTRA);
  const inicial = {
    fiscal: fiscal({ notas: [{ id: "antiga" }] }),
    risco: risco({ saldo_caixa: 7 })
  };
  const estado = JSON.parse(JSON.stringify(inicial));
  let capturado = null;
  const portas = {
    capturar: async function () {
      capturado = {
        fiscal: JSON.parse(JSON.stringify(estado.fiscal)),
        risco: JSON.parse(JSON.stringify(estado.risco)),
        remoto: await destino.exportar()
      };
      return capturado;
    },
    gravarFiscal: async function (novo) { estado.fiscal = JSON.parse(JSON.stringify(novo)); },
    gravarRisco: async function (novo) { estado.risco = JSON.parse(JSON.stringify(novo)); },
    gravarRemoto: async function () {
      const erro = new Error("QuotaExceededError");
      erro.name = "QuotaExceededError";
      throw erro;
    },
    restaurar: async function (anterior) {
      assert.ok(capturado);
      estado.fiscal = anterior.fiscal;
      estado.risco = anterior.risco;
      await destino.substituirSnapshot(anterior.remoto, {
        estrategia: "substituir", decisaoHumana: true, forcar: true
      });
    }
  };

  await assert.rejects(
    () => Backup.aplicarRestauracao(plano, portas),
    /QuotaExceededError|quota/
  );
  assert.deepEqual(estado.fiscal, inicial.fiscal);
  assert.deepEqual(estado.risco, inicial.risco);
  const final = await destino.exportar();
  const extra = final.registros.find((r) => r.local_id === LOCAL_EXTRA);
  assert.ok(extra);
  assert.equal(extra.estado, "pending");
});

test("ciclo rejeita conteudo alterado, owner divergente e schema incompativel", async () => {
  const origem = await sidecarComEstados();
  const snapshotOrigem = await origem.exportar();
  const backup = await Backup.montarBackup({
    owner: OWNER, fiscal: fiscal(), risco: risco(), remoto: snapshotOrigem
  });

  const alterado = JSON.parse(JSON.stringify(backup));
  alterado.modules.fiscal.data.comp.comum_acum = 1;
  await assert.rejects(
    () => Backup.validarBackupIntegrado(alterado, { owner: OWNER }),
    /hash do modulo nao confere/
  );

  await assert.rejects(
    () => Backup.validarBackupIntegrado(backup, { owner: OUTRO }),
    /outro owner/
  );

  const incompativel = JSON.parse(JSON.stringify(backup));
  incompativel.schema_version = 99;
  await assert.rejects(
    () => Backup.validarBackupIntegrado(incompativel, { owner: OWNER }),
    /versao de backup nao suportada/
  );

  const corrompido = JSON.parse(JSON.stringify(backup));
  delete corrompido.modules.remoto;
  await assert.rejects(
    () => Backup.validarBackupIntegrado(corrompido, { owner: OWNER }),
    /modulo obrigatorio ausente/
  );
});

test("ciclo rejeita token, PDF, line_map invalido e envelope adulterado", async () => {
  const origem = await sidecarComEstados();
  const snapshotOrigem = await origem.exportar();

  await assert.rejects(
    () => Backup.montarBackup({
      owner: OWNER, fiscal: fiscal({ notas: [{ id: "n1", token: "SEGREDO" }] }),
      risco: risco(), remoto: snapshotOrigem
    }),
    /CAMPO_SENSIVEL|token/
  );

  await assert.rejects(
    () => Backup.montarBackup({
      owner: OWNER, fiscal: fiscal(), risco: risco(),
      remoto: { schema: "fiscal-remoto-v1", schema_version: 1, owner: OWNER,
        chave_logica: "fiscal-remoto-v1:" + OWNER, revision: 0,
        exported_at: "2026-12-12T12:00:00.000Z",
        registros: [], journal: [{ pdf: "%PDF-1.7" }] }
    }),
    /CAMPO_SENSIVEL|pdf|token/i
  );

  const lineMapInvalido = JSON.parse(JSON.stringify(snapshotOrigem));
  lineMapInvalido.registros[0].line_map = [{ local_line_number: 1, extra: "x" }];
  await assert.rejects(
    () => Backup.montarBackup({
      owner: OWNER, fiscal: fiscal(), risco: risco(), remoto: lineMapInvalido
    }),
    /LINEMAP_INVALIDO|chave desconhecida/
  );

  const envelopeAdulterado = JSON.parse(JSON.stringify(snapshotOrigem));
  envelopeAdulterado.registros[0].envelope.p_content.header.account_label = "Adulterado";
  await assert.rejects(
    () => Backup.montarBackup({
      owner: OWNER, fiscal: fiscal(), risco: risco(), remoto: envelopeAdulterado
    }),
    /ENVELOPE_ADULTERADO|nao corresponde/
  );
});

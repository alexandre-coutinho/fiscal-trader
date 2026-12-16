"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const Backup = require("../site-fiscal/fiscal-backup-integrado.js");
const Remoto = require("../site-fiscal/fiscal-remoto.js");

const OWNER = "11111111-1111-4111-8111-111111111111";
const OUTRO = "99999999-9999-4999-8999-999999999999";
const LOCAL = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CLIENT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const BROKER = "22222222-2222-4222-8222-222222222222";
const ACCOUNT = "33333333-3333-4333-8333-333333333333";

function fiscal(overrides) {
  return Object.assign({
    schema: "fiscal-site-v1",
    notas: [],
    lotes: [],
    abertura: null,
    abertura_comum: null,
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
    painel_semanal: null,
    audit: [],
    exported_at: null
  }, overrides || {});
}

function envelope() {
  return {
    p_client_id: CLIENT,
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
        client_line_id: LOCAL,
        direction: "C",
        executed_at: null,
        execution_time_status: "nao_informada",
        gross_value: 100,
        line_lineage_id: LOCAL,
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

function entrada() {
  return {
    local_id: LOCAL,
    client_id: CLIENT,
    note_lineage_id: LOCAL,
    supersedes_id: null,
    content_sha256: "a".repeat(64),
    components_sha256: "b".repeat(64),
    components_payload_sha256: "c".repeat(64),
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

async function sidecarComPending() {
  const sidecar = Remoto.criarSidecar({
    owner: OWNER,
    backend: Remoto.criarBackendMemoria(),
    agora: () => "2026-12-12T12:00:00.000Z"
  });
  await sidecar.registrarLocal(entrada());
  await sidecar.prepararEnvio(LOCAL, envelope());
  return sidecar;
}

test("backup integrado contem os tres modulos, journal e envelope pending", async () => {
  const sidecar = await sidecarComPending();
  const remoto = await sidecar.exportar();
  const backup = await Backup.montarBackup({
    owner: OWNER,
    fiscal: fiscal(),
    risco: risco(),
    remoto: remoto,
    exportedAt: "2026-12-12T12:00:00.000Z"
  });
  assert.equal(backup.schema, "fiscal-trader-backup-v1");
  assert.deepEqual(Object.keys(backup.modules).sort(), ["fiscal", "remoto", "risco"]);
  assert.equal(backup.modules.remoto.snapshot.registros[0].estado, "pending");
  assert.ok(backup.modules.remoto.snapshot.registros[0].envelope);
  assert.equal(backup.modules.remoto.snapshot.journal.length, 2);
  assert.equal(backup.modules.remoto.counts.pendentes, 1);
  const validado = await Backup.validarBackupIntegrado(backup, { owner: OWNER });
  assert.equal(validado.ok, true);
});

test("backup integrado preserva abertura de operaç?es comuns", async () => {
  const sidecar = await sidecarComPending();
  const remoto = await sidecar.exportar();
  const aberturaComum = {
    id: "abertura-comum-1", valor: 70646, data_base: "31/12/2025",
    inicio_utilizacao: "2026-01", ano_calendario: 2025, exercicio: 2026,
    modalidade: "comum", status: "pendente_conciliacao", homologacao: null
  };
  const backup = await Backup.montarBackup({
    owner: OWNER, fiscal: fiscal({ abertura_comum: aberturaComum }),
    risco: risco(), remoto: remoto, exportedAt: "2026-12-16T12:00:00.000Z"
  });
  assert.deepEqual(backup.modules.fiscal.data.abertura_comum, aberturaComum);
  const validado = await Backup.validarBackupIntegrado(backup, { owner: OWNER });
  assert.deepEqual(validado.backup.modules.fiscal.data.abertura_comum, aberturaComum);
});

test("backup integrado preserva configuracao e lancamentos do painel semanal Risco", async () => {
  const sidecar = await sidecarComPending();
  const remoto = await sidecar.exportar();
  const painel = {
    saldo_inicial_centavos: 200016,
    semana_inicial: "2026-W49",
    semana_visualizacao: "2026-W51"
  };
  const movimentos = [{
    id: "mov-taxa-1", tipo: "taxa", ativo: null, modalidade: null,
    quantidade: 0, preco: 0, valor: 16.45, custo: 0,
    at: "2026-12-16T12:00:00.000Z", semana: "2026-W50"
  }];
  const backup = await Backup.montarBackup({
    owner: OWNER, fiscal: fiscal(),
    risco: risco({ painel_semanal: painel, movimentos: movimentos }),
    remoto: remoto, exportedAt: "2026-12-16T12:00:00.000Z"
  });
  assert.deepEqual(backup.modules.risco.data.painel_semanal, painel);
  assert.deepEqual(backup.modules.risco.data.movimentos, movimentos);
  const validado = await Backup.validarBackupIntegrado(backup, { owner: OWNER });
  assert.deepEqual(validado.backup.modules.risco.data.painel_semanal, painel);
  assert.deepEqual(validado.backup.modules.risco.data.movimentos, movimentos);
});

test("exportacao falha se Fiscal, Risco ou sidecar estiver ausente", async () => {
  const remoto = await (await sidecarComPending()).exportar();
  await assert.rejects(
    () => Backup.montarBackup({ owner: OWNER, risco: risco(), remoto: remoto }),
    /Fiscal ausente/
  );
  await assert.rejects(
    () => Backup.montarBackup({ owner: OWNER, fiscal: fiscal(), remoto: remoto }),
    /Risco ausente/
  );
  await assert.rejects(
    () => Backup.montarBackup({ owner: OWNER, fiscal: fiscal(), risco: risco() }),
    /sidecar remoto ausente/
  );
});

test("backup rejeita token, owner diferente, hash e versao adulterados", async () => {
  const remoto = await (await sidecarComPending()).exportar();
  await assert.rejects(
    () => Backup.montarBackup({
      owner: OWNER,
      fiscal: fiscal({ token: "nao-pode" }),
      risco: risco(),
      remoto: remoto
    }),
    /campo nao permitido/
  );
  const backup = await Backup.montarBackup({
    owner: OWNER, fiscal: fiscal(), risco: risco(), remoto: remoto
  });
  await assert.rejects(
    () => Backup.validarBackupIntegrado(backup, { owner: OUTRO }),
    /outro owner/
  );
  const adulterado = JSON.parse(JSON.stringify(backup));
  adulterado.modules.fiscal.data.comp.comum_acum = 123;
  await assert.rejects(
    () => Backup.validarBackupIntegrado(adulterado, { owner: OWNER }),
    /hash do modulo nao confere/
  );
  const versao = JSON.parse(JSON.stringify(backup));
  versao.schema_version = 99;
  await assert.rejects(
    () => Backup.validarBackupIntegrado(versao, { owner: OWNER }),
    /versao de backup nao suportada/
  );
  const truncado = JSON.parse(JSON.stringify(backup));
  delete truncado.modules.remoto;
  await assert.rejects(
    () => Backup.validarBackupIntegrado(truncado, { owner: OWNER }),
    /modulo obrigatorio ausente/
  );
});

test("backup legado fiscal preserva Risco e sidecar atuais", async () => {
  const legado = fiscal({ notas: [{ id: "n1" }] });
  const v = await Backup.validarQualquerBackup(legado, {});
  assert.equal(v.tipo, "fiscal-legado");
  const plano = Backup.planejarRestauracao(v, { risco: risco(), remoto: { x: 1 } }, {});
  assert.equal(plano.fiscal.notas.length, 1);
  assert.equal(plano.risco, null);
  assert.equal(plano.remoto, null);
  assert.equal(plano.preservarSidecar, true);
});

test("backup rejeita token/pdf aninhados no sidecar e no Fiscal", async () => {
  const snap = await (await sidecarComPending()).exportar();
  const comToken = JSON.parse(JSON.stringify(snap));
  comToken.registros[0].envelope.p_content.header.token = "SEGREDO";
  await assert.rejects(
    () => Backup.montarBackup({ owner: OWNER, fiscal: fiscal(), risco: risco(), remoto: comToken }),
    /CAMPO_SENSIVEL|CHAVE_DESCONHECIDA|token/i
  );

  const comPdf = JSON.parse(JSON.stringify(snap));
  comPdf.registros[0].envelope.p_documents = [{
    document_id: "d1000000-0000-0000-0000-000000000001",
    role: "original",
    import_id: null,
    notes: null,
    pdf_base64: "JVBERi0xLjQK"
  }];
  comPdf.registros[0].component_counts.documents = 1;
  comPdf.registros[0].total_componentes = 1;
  await assert.rejects(
    () => Backup.montarBackup({ owner: OWNER, fiscal: fiscal(), risco: risco(), remoto: comPdf }),
    /CHAVE_DESCONHECIDA|CAMPO_SENSIVEL|pdf/i
  );

  const fiscalRuim = fiscal({ notas: [{ id: "n1", token: "SEGREDO" }] });
  await assert.rejects(
    () => Backup.montarBackup({ owner: OWNER, fiscal: fiscalRuim, risco: risco(), remoto: snap }),
    /CAMPO_SENSIVEL|token/i
  );
});

test("backup valida hash antes de normalizar Fiscal/Risco", async () => {
  const remoto = await (await sidecarComPending()).exportar();
  const fiscalMin = {
    schema: "fiscal-site-v1", notas: [], lotes: [], abertura: null,
    conferencias: {}, comp: { comum_acum: 0 }
  };
  const backup = await Backup.montarBackup({
    owner: OWNER, fiscal: fiscalMin, risco: risco(), remoto: remoto
  });
  const adulterado = JSON.parse(JSON.stringify(backup));
  adulterado.modules.fiscal.data.comp.comum_acum = 123;
  let normalizouAdulterado = false;
  await assert.rejects(
    () => Backup.validarBackupIntegrado(adulterado, {
      owner: OWNER,
      validarFiscal: (x) => {
        normalizouAdulterado = true;
        return Object.assign({}, x, { audit: [] });
      }
    }),
    /hash do modulo nao confere/
  );
  assert.equal(normalizouAdulterado, false);

  const v = await Backup.validarBackupIntegrado(backup, {
    owner: OWNER,
    validarFiscal: (x) => Object.assign({}, x, { audit: [] })
  });
  assert.equal(v.ok, true);
  assert.deepEqual(v.backup.modules.fiscal.data.audit, []);
});

test("exportacao rejeita envelope com hash divergente", async () => {
  const remoto = await (await sidecarComPending()).exportar();
  remoto.registros[0].envelope.p_content.header.account_label = "Adulterado";
  await assert.rejects(
    () => Backup.montarBackup({
      owner: OWNER, fiscal: fiscal(), risco: risco(), remoto: remoto
    }),
    /ENVELOPE_ADULTERADO|nao corresponde/
  );
});

test("importacao rejeita envelope remoto com hash divergente", async () => {
  const remoto = await (await sidecarComPending()).exportar();
  const backup = await Backup.montarBackup({
    owner: OWNER, fiscal: fiscal(), risco: risco(), remoto: remoto
  });
  backup.modules.remoto.snapshot.registros[0].envelope.p_content.header.account_label = "Adulterado";
  await assert.rejects(
    () => Backup.validarBackupIntegrado(backup, { owner: OWNER }),
    /ENVELOPE_ADULTERADO|nao corresponde/
  );
});

test("backup rejeita line_map invalido no snapshot remoto", async () => {
  const remoto = await (await sidecarComPending()).exportar();
  remoto.registros[0].line_map = [{ local_line_number: 1, extra: "x" }];
  await assert.rejects(
    () => Backup.montarBackup({
      owner: OWNER, fiscal: fiscal(), risco: risco(), remoto: remoto
    }),
    /LINEMAP_INVALIDO|chave desconhecida/
  );
});

test("validarQualquerBackup integrado preserva a normalizacao de Fiscal/Risco", async () => {
  const remoto = await (await sidecarComPending()).exportar();
  const fiscalMin = {
    schema: "fiscal-site-v1", notas: [], lotes: [], abertura: null,
    conferencias: {}, comp: { comum_acum: 0 }
  };
  const backup = await Backup.montarBackup({
    owner: OWNER, fiscal: fiscalMin, risco: risco(), remoto: remoto
  });
  const v = await Backup.validarQualquerBackup(backup, {
    owner: OWNER,
    validarFiscal: (x) => Object.assign({}, x, { audit: [] })
  });
  assert.equal(v.ok, true);
  assert.deepEqual(v.backup.modules.fiscal.data.audit, []);
});

test("restauracao integrada exige estrategia e decisao humana para substituir", async () => {
  const remoto = await (await sidecarComPending()).exportar();
  const backup = await Backup.montarBackup({
    owner: OWNER, fiscal: fiscal(), risco: risco(), remoto: remoto
  });
  const v = await Backup.validarBackupIntegrado(backup, { owner: OWNER });
  assert.throws(
    () => Backup.planejarRestauracao(v, {}, {}),
    /estrategia/
  );
  assert.throws(
    () => Backup.planejarRestauracao(v, {}, { estrategia: "substituir" }),
    /confirmacao humana/
  );
  const plano = Backup.planejarRestauracao(v, {}, {
    estrategia: "substituir", decisaoHumana: true
  });
  assert.equal(plano.estrategia, "substituir");
  assert.ok(plano.fiscal && plano.risco && plano.remoto);
});

test("restauracao substituir recusa conflito de sidecar e faz rollback", async () => {
  const remoto = await (await sidecarComPending()).exportar();
  const backup = await Backup.montarBackup({
    owner: OWNER, fiscal: fiscal({ notas: [{ id: "nova" }] }), risco: risco(), remoto: remoto
  });
  const v = await Backup.validarBackupIntegrado(backup, { owner: OWNER });
  const plano = Backup.planejarRestauracao(v, {}, { estrategia: "substituir", decisaoHumana: true });

  const estado = { fiscal: fiscal({ notas: [{ id: "atual" }] }), risco: risco({ saldo_caixa: 7 }), remoto: { marca: "atual" } };
  const chamadas = [];
  const portas = {
    capturar: async () => JSON.parse(JSON.stringify(estado)),
    gravarFiscal: async (x) => { chamadas.push("fiscal"); estado.fiscal = JSON.parse(JSON.stringify(x)); },
    gravarRisco: async (x) => { chamadas.push("risco"); estado.risco = JSON.parse(JSON.stringify(x)); },
    gravarRemoto: async () => { chamadas.push("remoto"); return { conflitos: [{ local_id: "x" }], registros: [] }; },
    restaurar: async (anterior) => { chamadas.push("rollback"); Object.assign(estado, JSON.parse(JSON.stringify(anterior))); }
  };
  const antes = JSON.parse(JSON.stringify(estado));
  await assert.rejects(() => Backup.aplicarRestauracao(plano, portas), /conflito|restauracao/);
  assert.deepEqual(estado, antes);
  assert.ok(chamadas.indexOf("rollback") !== -1);
});

test("restauracao merge reporta conflitos e preservados sem falso sucesso", async () => {
  const remoto = await (await sidecarComPending()).exportar();
  const backup = await Backup.montarBackup({
    owner: OWNER, fiscal: fiscal({ notas: [{ id: "nova" }] }), risco: risco(), remoto: remoto
  });
  const v = await Backup.validarBackupIntegrado(backup, { owner: OWNER });
  const plano = Backup.planejarRestauracao(v, {}, { estrategia: "merge", decisaoHumana: true });
  const estado = { fiscal: fiscal({ notas: [{ id: "atual" }] }), risco: risco(), remoto: { marca: "atual" } };
  const portas = {
    capturar: async () => JSON.parse(JSON.stringify(estado)),
    gravarFiscal: async (x) => { estado.fiscal = JSON.parse(JSON.stringify(x)); },
    gravarRisco: async (x) => { estado.risco = JSON.parse(JSON.stringify(x)); },
    gravarRemoto: async () => ({
      conflitos: [{ local_id: "x", motivo: "client_id divergente" }],
      preservados: ["y"],
      registros: [{ local_id: "y" }, { local_id: "z" }]
    }),
    restaurar: async (anterior) => { Object.assign(estado, JSON.parse(JSON.stringify(anterior))); }
  };
  const r = await Backup.aplicarRestauracao(plano, portas);
  assert.equal(r.ok, true);
  assert.equal(r.remoto.registros.length, 2);
  assert.ok(r.avisos.some((a) => /conflito/.test(a)));
  assert.ok(r.avisos.some((a) => /preservado/.test(a)));
});

test("aplicacao grava os tres modulos e faz rollback completo em falha", async () => {
  const remoto = await (await sidecarComPending()).exportar();
  const backup = await Backup.montarBackup({
    owner: OWNER, fiscal: fiscal({ notas: [{ id: "nova" }] }), risco: risco({ saldo_caixa: 10 }), remoto: remoto
  });
  const v = await Backup.validarBackupIntegrado(backup, { owner: OWNER });
  const plano = Backup.planejarRestauracao(v, {}, { estrategia: "merge", decisaoHumana: true });

  const estado = {
    fiscal: fiscal({ notas: [{ id: "atual" }] }),
    risco: risco({ saldo_caixa: 99 }),
    remoto: { marca: "atual" }
  };
  const chamadas = [];
  const portas = {
    capturar: async () => JSON.parse(JSON.stringify(estado)),
    gravarFiscal: async (x) => { chamadas.push("fiscal"); estado.fiscal = JSON.parse(JSON.stringify(x)); },
    gravarRisco: async (x) => { chamadas.push("risco"); estado.risco = JSON.parse(JSON.stringify(x)); },
    gravarRemoto: async (x, opcoes) => {
      chamadas.push("remoto:" + opcoes.estrategia);
      if (chamadas.indexOf("falhar") !== -1) throw new Error("quota");
      estado.remoto = JSON.parse(JSON.stringify(x));
    },
    restaurar: async (anterior) => {
      chamadas.push("rollback");
      estado.fiscal = JSON.parse(JSON.stringify(anterior.fiscal));
      estado.risco = JSON.parse(JSON.stringify(anterior.risco));
      estado.remoto = JSON.parse(JSON.stringify(anterior.remoto));
    }
  };
  const r = await Backup.aplicarRestauracao(plano, portas);
  assert.equal(r.ok, true);
  assert.deepEqual(chamadas, ["fiscal", "risco", "remoto:merge"]);
  assert.equal(estado.fiscal.notas[0].id, "nova");
  assert.equal(estado.risco.saldo_caixa, 10);
  assert.equal(estado.remoto.registros[0].estado, "pending");

  chamadas.length = 0;
  const falha = {
    capturar: portas.capturar,
    gravarFiscal: portas.gravarFiscal,
    gravarRisco: portas.gravarRisco,
    gravarRemoto: async () => { chamadas.push("remoto"); throw new Error("QuotaExceededError"); },
    restaurar: portas.restaurar
  };
  const antes = JSON.parse(JSON.stringify(estado));
  await assert.rejects(() => Backup.aplicarRestauracao(plano, falha), /RESTAURACAO_FALHOU|restauracao/);
  assert.deepEqual(estado, antes);
  assert.ok(chamadas.indexOf("rollback") !== -1);
});

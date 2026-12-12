"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const Remoto = require("../site-fiscal/fiscal-remoto.js");
const Reconciliacao = require("../site-fiscal/fiscal-reconciliacao.js");

const OWNER = "11111111-1111-4111-8111-111111111111";
const OUTRO_OWNER = "99999999-9999-4999-8999-999999999999";
const LOCAL = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CLIENT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const BROKER = "22222222-2222-4222-8222-222222222222";
const ACCOUNT = "33333333-3333-4333-8333-333333333333";
const REMOTE = "66666666-6666-4666-8666-666666666666";
const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);
const HASH_C = "c".repeat(64);

function envelope(overrides) {
  const base = {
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
  return Object.assign(base, overrides || {});
}

function contagens(overrides) {
  return Object.assign({
    cost_items: 0,
    irrf: 0,
    irrf_groups: 0,
    documents: 0,
    position_groups: 0,
    custody_transfers: 0,
    allocations: 0
  }, overrides || {});
}

function entrada(overrides) {
  return Object.assign({
    local_id: LOCAL,
    client_id: CLIENT,
    note_lineage_id: LOCAL,
    supersedes_id: null,
    content_sha256: HASH_A,
    components_sha256: HASH_B,
    components_payload_sha256: HASH_C,
    broker_id: BROKER,
    account_id: ACCOUNT,
    line_map: {},
    component_counts: contagens(),
    total_componentes: 0
  }, overrides || {});
}

function prova(overrides) {
  return Object.assign({
    owner: OWNER,
    remote_id: REMOTE,
    remote_version: 1,
    client_id: CLIENT,
    content_sha256: HASH_A,
    components_sha256: HASH_B,
    components_payload_sha256: HASH_C,
    supersedes_id: null,
    note_status: "lancada",
    note_lineage_id: LOCAL
  }, overrides || {});
}

function novoSidecar(backend, owner) {
  return Remoto.criarSidecar({
    owner: owner || OWNER,
    backend: backend || Remoto.criarBackendMemoria(),
    agora: () => "2026-12-12T12:00:00.000Z"
  });
}

/* Fake minimo de IndexedDB para exercitar o backend real do sidecar. */
function fakeIndexedDB() {
  const bancos = new Map();
  const estadoFake = { falharProximaEscrita: false };
  function clone(v) { return v === undefined ? undefined : JSON.parse(JSON.stringify(v)); }
  function abrir(nome) {
    const req = {};
    setTimeout(function () {
      let db = bancos.get(nome);
      if (!db) {
        const stores = new Map();
        db = {
          _stores: stores,
          objectStoreNames: { contains: function (n) { return stores.has(n); } },
          createObjectStore: function (n) { stores.set(n, new Map()); return {}; }
        };
        db.transaction = function (nomes) { return transacao(db, nomes); };
        bancos.set(nome, db);
        req.result = db;
        if (req.onupgradeneeded) req.onupgradeneeded();
      }
      req.result = db;
      if (req.onsuccess) req.onsuccess();
    }, 0);
    return req;
  }
  function transacao(db, nomes) {
    const tx = {};
    const snapshot = new Map();
    for (const [k, v] of db._stores) snapshot.set(k, new Map(v));
    let pendentes = 0;
    let iniciado = false;
    let completo = false;
    function finalizar() {
      if (completo) return;
      completo = true;
      setTimeout(function () { if (tx.oncomplete) tx.oncomplete(); }, 0);
    }
    function abortar(erro) {
      if (completo) return;
      completo = true;
      for (const [k, v] of snapshot) db._stores.set(k, v);
      setTimeout(function () {
        if (tx.onerror) tx.onerror(erro);
        if (tx.onabort) tx.onabort(erro);
      }, 0);
    }
    function agendar(fn) {
      pendentes++;
      setTimeout(function () {
        try {
          fn();
        } catch (e) {
          pendentes--;
          abortar(e);
          return;
        }
        pendentes--;
        if (iniciado && pendentes === 0) finalizar();
      }, 0);
    }
    function store(nome) {
      const map = db._stores.get(nome);
      if (!map) throw new Error("store ausente: " + nome);
      return {
        getAll: function () {
          const r = {};
          agendar(function () { r.result = Array.from(map.values()).map(clone); if (r.onsuccess) r.onsuccess(); });
          return r;
        },
        getAllKeys: function () {
          const r = {};
          agendar(function () { r.result = Array.from(map.keys()); if (r.onsuccess) r.onsuccess(); });
          return r;
        },
        put: function (valor, chave) {
          agendar(function () {
            if (estadoFake.falharProximaEscrita) {
              estadoFake.falharProximaEscrita = false;
              const erro = new Error("QuotaExceededError");
              erro.name = "QuotaExceededError";
              throw erro;
            }
            map.set(chave, clone(valor));
          });
          return {};
        },
        delete: function (chave) {
          agendar(function () { map.delete(chave); });
          return {};
        }
      };
    }
    tx.objectStore = store;
    tx.abort = function () {
      abortar(new Error("abort"));
    };
    setTimeout(function () { iniciado = true; if (pendentes === 0) finalizar(); }, 0);
    return tx;
  }
  return {
    open: function (nome) { return abrir(nome); },
    falharProximaEscrita: function () { estadoFake.falharProximaEscrita = true; },
    _transacao: transacao
  };
}

test("chave logica estavel e schema versionado", () => {
  assert.equal(Remoto.chaveLogica(OWNER), "fiscal-remoto-v1:" + OWNER);
  assert.equal(Remoto.SCHEMA_VERSION, 1);
  assert.deepEqual(Remoto.ESTADOS, ["local", "pending", "synced", "conflict", "indeterminate", "error"]);
  assert.throws(() => Remoto.chaveLogica("invalido"), /UUID/);
});

test("local -> pending persiste journal e envelope imutavel", async () => {
  const backend = Remoto.criarBackendMemoria();
  const sidecar = novoSidecar(backend);
  const r0 = await sidecar.registrarLocal(entrada());
  assert.equal(r0.ok, true);
  assert.equal(r0.registro.estado, "local");
  const antes = await sidecar.podeIniciarRpc(LOCAL);
  assert.equal(antes.ok, false);

  const env = envelope();
  const r1 = await sidecar.prepararEnvio(LOCAL, env);
  assert.equal(r1.registro.estado, "pending");
  assert.equal(r1.registro.envelope_sha256.length, 64);
  const depois = await sidecar.podeIniciarRpc(LOCAL);
  assert.equal(depois.ok, true);
  assert.equal(depois.motivo, "journal confirmado");

  const mesma = await sidecar.prepararEnvio(LOCAL, env);
  assert.equal(mesma.idempotente, true);
  await assert.rejects(
    () => sidecar.prepararEnvio(LOCAL, envelope({ p_costs: [{ item_key: "x" }] })),
    /ENVELOPE_IMUTAVEL|envelope/
  );

  const snap = await sidecar.exportar();
  const estados = snap.journal.map((j) => j.para);
  assert.deepEqual(estados, ["local", "pending"]);
  assert.equal(snap.registros[0].envelope.p_client_id, CLIENT);
});

test("envelope adulterado nao libera RPC e validar detecta", async () => {
  const backend = Remoto.criarBackendMemoria();
  const sidecar = novoSidecar(backend);
  await sidecar.registrarLocal(entrada());
  await sidecar.prepararEnvio(LOCAL, envelope());
  const snap = await sidecar.exportar();
  const adulterado = JSON.parse(JSON.stringify(snap.registros[0]));
  adulterado.envelope.p_content.header.account_label = "Adulterado";
  backend.injetarRegistro(adulterado);
  const pode = await sidecar.podeIniciarRpc(LOCAL);
  assert.equal(pode.ok, false);
  assert.equal(pode.codigo, "ENVELOPE_ADULTERADO");
  const validacao = await sidecar.validar();
  assert.equal(validacao.ok, false);
  assert.ok(validacao.erros.some((e) => e.codigo === "ENVELOPE_ADULTERADO"));
  await assert.rejects(
    () => sidecar.exportar(),
    /ENVELOPE_ADULTERADO|nao corresponde/
  );
});

test("sidecar rejeita token/PDF aninhados, chave desconhecida e estrutura", async () => {
  const sidecar = novoSidecar();
  await sidecar.registrarLocal(entrada());

  const comToken = envelope();
  comToken.p_content.header.token = "SEGREDO";
  await assert.rejects(
    () => sidecar.prepararEnvio(LOCAL, comToken),
    /CAMPO_SENSIVEL|CHAVE_DESCONHECIDA|token/i
  );

  const comLinhaRuim = envelope();
  comLinhaRuim.p_content.lines[0].direction = "X";
  await assert.rejects(
    () => sidecar.prepararEnvio(LOCAL, comLinhaRuim),
    /LINHA_INVALIDA|direction/i
  );

  const local2 = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const client2 = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  await sidecar.registrarLocal(entrada({
    local_id: local2,
    client_id: client2,
    note_lineage_id: local2,
    component_counts: contagens({ documents: 1 }),
    total_componentes: 1
  }));
  const comPdf = envelope({ p_client_id: client2 });
  comPdf.p_documents = [{
    document_id: "d1000000-0000-0000-0000-000000000001",
    role: "original",
    import_id: null,
    notes: null,
    pdf_base64: "JVBERi0xLjQK"
  }];
  await assert.rejects(
    () => sidecar.prepararEnvio(local2, comPdf),
    /CHAVE_DESCONHECIDA|CAMPO_SENSIVEL|pdf/i
  );

  const local3 = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
  const client3 = "ffffffff-ffff-4fff-8fff-ffffffffffff";
  await sidecar.registrarLocal(entrada({
    local_id: local3,
    client_id: client3,
    note_lineage_id: local3,
    component_counts: contagens({ cost_items: 1 }),
    total_componentes: 1
  }));
  const comCustoExtra = envelope({ p_client_id: client3 });
  comCustoExtra.p_costs = [{
    item_key: "c1", item_kind: "folha", original_label: "Taxa",
    normalized_code: null, section: null, line_number: null, parent_key: null,
    amount_cents: 1, direction: "D", read_status: "identificado",
    financial_reconciliation_treatment: "incluir",
    tax_cost_treatment: "pendente_validacao", source_text: null,
    justification: null, documentary_reference: null,
    normative_reference: null, import_row_id: null, extra: "proibido"
  }];
  await assert.rejects(
    () => sidecar.prepararEnvio(local3, comCustoExtra),
    /CHAVE_DESCONHECIDA|extra/i
  );

  const local4 = "11111111-1111-4111-8111-111111111111";
  await assert.rejects(
    () => sidecar.registrarLocal(entrada({
      local_id: local4,
      note_lineage_id: local4,
      line_map: [{ local_line_number: 1, extra: "x" }]
    })),
    /LINEMAP_INVALIDO|extra/i
  );

  const local5 = "22222222-2222-4222-8222-222222222222";
  await assert.rejects(
    () => sidecar.registrarLocal(entrada({
      local_id: local5,
      note_lineage_id: local5,
      component_counts: contagens({ cost_items: 1001 }),
      total_componentes: 1001
    })),
    /LIMITE_COMPONENTES|1000/i
  );
});

test("pending -> indeterminate -> synced exige reconciliacao e hashes", async () => {
  const sidecar = novoSidecar();
  await sidecar.registrarLocal(entrada());
  await sidecar.prepararEnvio(LOCAL, envelope());
  await sidecar.marcarIndeterminado(LOCAL, { erro: "timeout" });
  await assert.rejects(
    () => sidecar.confirmarSincronizacao(LOCAL, prova()),
    /reconciliacao confirmada/
  );
  await assert.rejects(
    () => sidecar.confirmarSincronizacao(LOCAL, prova({ content_sha256: "d".repeat(64) }), { reconciliacaoConfirmada: true }),
    /diverge/
  );
  const r = await sidecar.confirmarSincronizacao(LOCAL, prova(), { reconciliacaoConfirmada: true });
  assert.equal(r.registro.estado, "synced");
  assert.equal(r.registro.remote_id, REMOTE);
  assert.equal(r.registro.remote_version, 1);
  const pode = await sidecar.podeIniciarRpc(LOCAL);
  assert.equal(pode.ok, false);
  await assert.rejects(() => sidecar.marcarConflito(LOCAL, { motivo: "x" }), /transicao/);
});

test("indeterminate -> pending somente com ausencia remota e o mesmo envelope", async () => {
  const sidecar = novoSidecar();
  await sidecar.registrarLocal(entrada());
  await sidecar.prepararEnvio(LOCAL, envelope());
  await sidecar.marcarIndeterminado(LOCAL, { erro: "rede" });
  await assert.rejects(
    () => sidecar.permitirRetry(LOCAL, { remoteAbsent: false }),
    /ausencia remota comprovada/
  );
  await assert.rejects(
    () => sidecar.permitirRetry(LOCAL, { remoteAbsent: true, envelope_sha256: "f".repeat(64) }),
    /envelope diferente/
  );
  const r = await sidecar.permitirRetry(LOCAL, { remoteAbsent: true });
  assert.equal(r.registro.estado, "pending");
  assert.ok(r.registro.envelope_sha256);
});

test("conflict exige decisao humana e correcao usa nova versao", async () => {
  const sidecar = novoSidecar();
  await sidecar.registrarLocal(entrada());
  await sidecar.prepararEnvio(LOCAL, envelope());
  await sidecar.marcarConflito(LOCAL, { motivo: "hash divergente" });
  await assert.rejects(
    () => sidecar.resolverConflito(LOCAL, { decisaoHumana: true, novoEstado: "local" }),
    /estado de destino invalido/
  );
  await assert.rejects(
    () => sidecar.novaVersao(LOCAL, entrada({
      local_id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      client_id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd"
    })),
    /decisao humana/
  );
  const novo = await sidecar.novaVersao(LOCAL, entrada({
    local_id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    client_id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
    supersedes_id: REMOTE,
    content_sha256: "e".repeat(64),
    components_sha256: "f".repeat(64),
    components_payload_sha256: "0".repeat(64)
  }), { decisaoHumana: true });
  assert.equal(novo.registro.estado, "local");
  assert.equal(novo.registro.supersedes_id, REMOTE);
  const snap = await sidecar.exportar();
  const original = snap.registros.find((x) => x.local_id === LOCAL);
  assert.equal(original.estado, "conflict");
  assert.equal(snap.registros.length, 2);
  const evento = snap.journal.find((j) => j.tipo === "nova_versao");
  assert.equal(evento.de, "conflict");
  assert.equal(evento.para, "conflict");
  await assert.rejects(
    () => sidecar.resolverConflito(LOCAL, { decisaoHumana: true, novoEstado: "local" }),
    /estado de destino invalido/
  );
});

test("correcao de nota sincronizada cria nova versao sem tocar a original", async () => {
  const sidecar = novoSidecar();
  await sidecar.registrarLocal(entrada());
  await sidecar.prepararEnvio(LOCAL, envelope());
  await sidecar.confirmarSincronizacao(LOCAL, prova());
  const novoLocal = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const novoClient = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  const r = await sidecar.novaVersao(LOCAL, entrada({
    local_id: novoLocal, client_id: novoClient, content_sha256: "e".repeat(64),
    components_sha256: "f".repeat(64), components_payload_sha256: "0".repeat(64)
  }));
  assert.equal(r.registro.estado, "local");
  assert.equal(r.registro.note_lineage_id, LOCAL);
  assert.equal(r.registro.supersedes_id, REMOTE);
  const snap = await sidecar.exportar();
  const original = snap.registros.find((x) => x.local_id === LOCAL);
  assert.equal(original.estado, "synced");
  assert.equal(original.remote_id, REMOTE);
  assert.equal(snap.registros.length, 2);
});

test("concorrencia por revisao e quota nao deixam estado parcial", async () => {
  const backend = Remoto.criarBackendMemoria();
  const sidecar = novoSidecar(backend);
  await sidecar.registrarLocal(entrada());
  const meta = (await sidecar.abrir()).revision;
  const env = envelope();
  const [a, b] = await Promise.allSettled([
    sidecar.prepararEnvio(LOCAL, env, { expectedRevision: meta }),
    sidecar.prepararEnvio(LOCAL, env, { expectedRevision: meta })
  ]);
  assert.equal(a.status, "fulfilled");
  assert.equal(b.status, "rejected");
  assert.match(String(b.reason), /CONCORRENCIA|revisao/);

  const backend2 = Remoto.criarBackendMemoria();
  const sidecar2 = novoSidecar(backend2);
  await sidecar2.registrarLocal(entrada());
  const antes = (await sidecar2.exportar()).journal.length;
  backend2.falharNaProximaEscrita(new Error("QuotaExceededError"));
  await assert.rejects(() => sidecar2.prepararEnvio(LOCAL, envelope()), /QuotaExceededError/);
  const depois = await sidecar2.exportar();
  assert.equal(depois.journal.length, antes);
  assert.equal(depois.registros[0].estado, "local");
});

test("deteccao de corrupcao bloqueia escrita e snapshot pode reparar", async () => {
  const backend = Remoto.criarBackendMemoria();
  const sidecar = novoSidecar(backend);
  await sidecar.registrarLocal(entrada());
  const snap = await sidecar.exportar();
  const ruim = JSON.parse(JSON.stringify(snap));
  ruim.registros[0].component_counts.cost_items = "muitos";
  backend.injetarRegistro(ruim.registros[0]);
  const validacao = await sidecar.validar();
  assert.equal(validacao.ok, false);
  assert.equal(validacao.estado, "corrupted");
  await assert.rejects(() => sidecar.prepararEnvio(LOCAL, envelope()), /corrompido/);
  const reparado = await sidecar.substituirSnapshot(snap, { estrategia: "substituir" });
  assert.equal(reparado.ok, true);
  assert.equal((await sidecar.validar()).ok, true);
});

test("lerSnapshot e somente leitura e nao cria metadata", async () => {
  const backend = Remoto.criarBackendMemoria();
  const sidecar = novoSidecar(backend);
  const vazio = await sidecar.lerSnapshot();
  assert.equal(vazio.registros.length, 0);
  assert.equal(backend.inspecionar().meta.length, 0);
  await sidecar.registrarLocal(entrada());
  const comRegistro = await sidecar.lerSnapshot();
  assert.equal(comRegistro.registros.length, 1);
  assert.equal(comRegistro.journal.length, 1);
});

test("backend IndexedDB persiste e recupera o sidecar", async () => {
  const idb = fakeIndexedDB();
  const sidecar = Remoto.criarSidecar({
    owner: OWNER, indexedDB: idb, agora: () => "2026-12-12T12:00:00.000Z"
  });
  await sidecar.registrarLocal(entrada());
  await sidecar.prepararEnvio(LOCAL, envelope());
  const snap = await sidecar.exportar();
  assert.equal(snap.registros.length, 1);
  assert.equal(snap.registros[0].estado, "pending");
  const sidecar2 = Remoto.criarSidecar({
    owner: OWNER, indexedDB: idb, agora: () => "2026-12-12T12:00:00.000Z"
  });
  const snap2 = await sidecar2.exportar();
  assert.equal(snap2.registros.length, 1);
  assert.equal(snap2.registros[0].envelope_sha256, snap.registros[0].envelope_sha256);
  assert.equal(snap2.journal.length, snap.journal.length);
});

test("IndexedDB: indeterminate, conflict e preservacao de pending no restore", async () => {
  const idb = fakeIndexedDB();
  const sidecar = Remoto.criarSidecar({
    owner: OWNER, indexedDB: idb, agora: () => "2026-12-12T12:00:00.000Z"
  });
  await sidecar.registrarLocal(entrada());
  await sidecar.prepararEnvio(LOCAL, envelope());
  await sidecar.marcarIndeterminado(LOCAL, { erro: "timeout" });

  const local2 = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const client2 = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  await sidecar.registrarLocal(entrada({ local_id: local2, client_id: client2, note_lineage_id: local2 }));
  await sidecar.prepararEnvio(local2, envelope({ p_client_id: client2 }));
  await sidecar.marcarConflito(local2, { motivo: "hash divergente" });

  const snapshot = await sidecar.exportar();
  assert.equal(snapshot.registros.find((r) => r.local_id === LOCAL).estado, "indeterminate");
  assert.equal(snapshot.registros.find((r) => r.local_id === local2).estado, "conflict");

  const local3 = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
  const client3 = "ffffffff-ffff-4fff-8fff-ffffffffffff";
  await sidecar.registrarLocal(entrada({ local_id: local3, client_id: client3, note_lineage_id: local3 }));
  await sidecar.prepararEnvio(local3, envelope({ p_client_id: client3 }));
  const r = await sidecar.substituirSnapshot(snapshot, { estrategia: "substituir" });
  assert.ok(r.preservados.includes(local3));
  const final = await sidecar.exportar();
  assert.equal(final.registros.find((x) => x.local_id === local3).estado, "pending");
  assert.equal(final.registros.find((x) => x.local_id === LOCAL).estado, "indeterminate");
  assert.equal(final.registros.find((x) => x.local_id === local2).estado, "conflict");
});

test("IndexedDB: conflito real de client_id e preservado com aviso", async () => {
  const idb = fakeIndexedDB();
  const sidecar = Remoto.criarSidecar({
    owner: OWNER, indexedDB: idb, agora: () => "2026-12-12T12:00:00.000Z"
  });
  await sidecar.registrarLocal(entrada());
  const fonte = Remoto.criarSidecar({
    owner: OWNER, backend: Remoto.criarBackendMemoria(),
    agora: () => "2026-12-12T12:00:00.000Z"
  });
  const outroClient = "99999999-9999-4999-8999-999999999999";
  await fonte.registrarLocal(entrada({ client_id: outroClient }));
  await fonte.prepararEnvio(LOCAL, envelope({ p_client_id: outroClient }));
  const snapshot = await fonte.exportar();
  const r = await sidecar.substituirSnapshot(snapshot, { estrategia: "substituir" });
  assert.equal(r.conflitos.length, 1);
  const final = await sidecar.exportar();
  assert.equal(final.registros[0].client_id, CLIENT);
});

test("IndexedDB: quota aborta a transacao e nao deixa estado parcial", async () => {
  const idb = fakeIndexedDB();
  const sidecar = Remoto.criarSidecar({
    owner: OWNER, indexedDB: idb, agora: () => "2026-12-12T12:00:00.000Z"
  });
  await sidecar.registrarLocal(entrada());
  const antes = await sidecar.exportar();
  idb.falharProximaEscrita();
  await assert.rejects(() => sidecar.prepararEnvio(LOCAL, envelope()), /transaction|Quota|erro/i);
  const depois = await sidecar.exportar();
  assert.equal(depois.registros[0].estado, "local");
  assert.equal(depois.journal.length, antes.journal.length);
});

test("isolamento por owner no mesmo backend", async () => {
  const backend = Remoto.criarBackendMemoria();
  const a = novoSidecar(backend, OWNER);
  const b = novoSidecar(backend, OUTRO_OWNER);
  await a.registrarLocal(entrada());
  await b.registrarLocal(entrada({ content_sha256: "1".repeat(64) }));
  const sa = await a.exportar();
  const sb = await b.exportar();
  assert.equal(sa.registros.length, 1);
  assert.equal(sb.registros.length, 1);
  assert.equal(sa.registros[0].owner, OWNER);
  assert.equal(sb.registros[0].owner, OUTRO_OWNER);
});

test("snapshot antigo sem registro pending preserva o pending atual", async () => {
  const backend = Remoto.criarBackendMemoria();
  const sidecar = novoSidecar(backend);
  await sidecar.registrarLocal(entrada());
  const antigo = await sidecar.exportar();
  await sidecar.prepararEnvio(LOCAL, envelope());
  const atual = await sidecar.exportar();
  assert.equal(atual.registros[0].estado, "pending");
  const r = await sidecar.substituirSnapshot(antigo, { estrategia: "substituir" });
  assert.deepEqual(r.preservados, [LOCAL]);
  const depois = await sidecar.exportar();
  assert.equal(depois.registros[0].estado, "pending");
  assert.ok(depois.registros[0].envelope);
});

test("restauracao de snapshot rejeita line_map com chave desconhecida", async () => {
  const sidecar = novoSidecar();
  await sidecar.registrarLocal(entrada());
  await sidecar.prepararEnvio(LOCAL, envelope());
  const snapshot = await sidecar.exportar();
  snapshot.registros[0].line_map = [{ local_line_number: 1, token: "SEGREDO" }];
  await assert.rejects(
    () => sidecar.substituirSnapshot(snapshot, { estrategia: "substituir", decisaoHumana: true }),
    /LINEMAP_INVALIDO|chave desconhecida/
  );
});

test("substituirSnapshot rejeita envelope com hash divergente", async () => {
  const sidecar = novoSidecar();
  await sidecar.registrarLocal(entrada());
  await sidecar.prepararEnvio(LOCAL, envelope());
  const snapshot = await sidecar.exportar();
  snapshot.registros[0].envelope.p_content.header.account_label = "Adulterado";
  await assert.rejects(
    () => sidecar.substituirSnapshot(snapshot, { estrategia: "substituir" }),
    /ENVELOPE_ADULTERADO|nao corresponde/
  );
});

test("integracao real com FiscalComponentes usa as chaves p_*", async () => {
  const componentes = require("../site-fiscal/fiscal-componentes.js");
  const anterior = globalThis.FiscalComponentes;
  globalThis.FiscalComponentes = componentes;
  try {
    const sidecar = novoSidecar();
    await sidecar.registrarLocal(entrada());
    const resultado = await sidecar.prepararEnvio(LOCAL, envelope());
    assert.equal(resultado.registro.estado, "pending");
    const snapshot = await sidecar.exportar();
    assert.deepEqual(snapshot.registros[0].component_counts, contagens());
  } finally {
    if (anterior === undefined) delete globalThis.FiscalComponentes;
    else globalThis.FiscalComponentes = anterior;
  }
});

test("reconciliacao read-only classifica e nunca promove por aproximacao", async () => {
  const registro = {
    owner: OWNER, client_id: CLIENT, content_sha256: HASH_A,
    components_sha256: HASH_B, components_payload_sha256: HASH_C,
    supersedes_id: null, note_lineage_id: LOCAL
  };
  const linha = {
    id: REMOTE, client_id: CLIENT, owner_id: OWNER,
    content_sha256: HASH_A, components_sha256: HASH_B,
    components_payload_sha256: HASH_C, version: 1, status: "lancada",
    supersedes_id: null, note_lineage_id: LOCAL
  };
  const bridge = {
    consultarNotaPorClientId: async (args) => {
      assert.equal(args.expectedUserId, OWNER);
      return { rows: [linha] };
    }
  };
  const ok = await Reconciliacao.reconciliar({
    bridge, expectedUserId: OWNER, registro
  });
  assert.equal(ok.status, "encontrado_correspondente");
  assert.equal(ok.remote_id, REMOTE);

  const hashRuim = await Reconciliacao.reconciliar({
    bridge: { consultarNotaPorClientId: async () => ({ rows: [Object.assign({}, linha, { content_sha256: "d".repeat(64) })] }) },
    expectedUserId: OWNER, registro
  });
  assert.equal(hashRuim.status, "encontrado_hash_divergente");

  const outroOwner = await Reconciliacao.reconciliar({
    bridge: { consultarNotaPorClientId: async () => ({ rows: [Object.assign({}, linha, { owner_id: OUTRO_OWNER })] }) },
    expectedUserId: OWNER, registro
  });
  assert.equal(outroOwner.status, "identidade_divergente");

  const substituida = await Reconciliacao.reconciliar({
    bridge: { consultarNotaPorClientId: async () => ({ rows: [Object.assign({}, linha, { status: "substituida" })] }) },
    expectedUserId: OWNER, registro
  });
  assert.equal(substituida.status, "substituida");

  const duplicada = await Reconciliacao.reconciliar({
    bridge: { consultarNotaPorClientId: async () => ({ rows: [linha, Object.assign({}, linha, { id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee" })] }) },
    expectedUserId: OWNER, registro
  });
  assert.equal(duplicada.status, "duplicidade_ambiguidade");

  const naoEncontrada = await Reconciliacao.reconciliar({
    bridge: { consultarNotaPorClientId: async () => ({ rows: [] }) },
    expectedUserId: OWNER, registro
  });
  assert.equal(naoEncontrada.status, "nao_encontrado");
  await assert.rejects(
    () => Reconciliacao.reconciliar({ bridge, expectedUserId: OUTRO_OWNER, registro }),
    /outro owner/
  );
  await assert.rejects(
    () => Reconciliacao.reconciliar({
      bridge: { consultarNotaPorClientId: async () => ({ data: null, error: null }) },
      expectedUserId: OWNER, registro
    }),
    /sem lista|indeterminada/i
  );
});

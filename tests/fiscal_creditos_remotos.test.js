"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const FiscalCreditosRemotos = require("../site-fiscal/fiscal-creditos-remotos.js");

const OWNER = "11111111-1111-4111-8111-111111111111";
const LOT = "22222222-2222-4222-8222-222222222222";
const CLIENT = "33333333-3333-4333-8333-333333333333";
const INCLUSION = "44444444-4444-4444-8444-444444444444";
const ADJUSTMENT = "55555555-5555-4555-8555-555555555555";
const CREATED = "2026-12-18T12:00:00.000Z";
const OCCURRED = "2026-12-18";

function fixture(overrides) {
  const payload = {
    owner: OWNER,
    lots: [{
      id: LOT,
      owner_id: OWNER,
      client_id: CLIENT,
      kind: "prejuizo",
      modality: "day_trade",
      asset_category: "futuro_indice",
      market: "futuro",
      origin_year: 2025,
      origin_month: null,
      original_amount: "100.00",
      source_kind: "relato_operador",
      source_reference: "Relato de origem do operador",
      creation_reason: "Justificativa inicial da inclusão.",
      source_document_id: null,
      status: "pendente_conciliacao",
      requires_analysis: true,
      divergence: "",
      notes: "",
      evidence_reference: null,
      created_at: CREATED,
      updated_at: CREATED
    }],
    movements: [
      {
        id: INCLUSION,
        owner_id: OWNER,
        credit_id: LOT,
        kind: "inclusao",
        delta: "100.00",
        occurred_on: OCCURRED,
        competence_month: null,
        reason: "Inclusão inicial",
        document_id: null,
        reverses_movement_id: null,
        created_by: OWNER,
        created_at: CREATED
      },
      {
        id: ADJUSTMENT,
        owner_id: OWNER,
        credit_id: LOT,
        kind: "ajuste",
        delta: "-30.00",
        occurred_on: OCCURRED,
        competence_month: null,
        reason: "Compensação histórica declarada",
        document_id: null,
        reverses_movement_id: null,
        created_by: OWNER,
        created_at: CREATED
      }
    ],
    balances: [{
      credit_id: LOT,
      owner_id: OWNER,
      kind: "prejuizo",
      modality: "day_trade",
      asset_category: "futuro_indice",
      market: "futuro",
      origin_year: 2025,
      origin_month: null,
      original_amount: "100.00",
      balance: "70.00",
      movement_count: 2,
      has_original_entry: true,
      status: "pendente_conciliacao",
      requires_analysis: true,
      divergence: ""
    }]
  };
  if (overrides) overrides(payload);
  return payload;
}

test("mapeia lote remoto a partir da soma íntegra dos movimentos", () => {
  const mapped = FiscalCreditosRemotos.mapRemote(fixture(), OWNER);
  assert.equal(mapped.lots.length, 1);
  assert.equal(mapped.lots[0].id, LOT);
  assert.equal(mapped.lots[0].client_id, CLIENT);
  assert.equal(mapped.lots[0].creation_reason, "Justificativa inicial da inclusão.");
  assert.equal(mapped.lots[0].valor_original, 10000);
  assert.equal(mapped.lots[0].valor_ja_compensado, 3000);
  assert.equal(mapped.lots[0].saldo_remoto, 7000);
  assert.equal(mapped.lots[0].status, "pendente_conciliacao");
  assert.equal(mapped.lots[0].requires_analysis, true);
  assert.equal(mapped.lots[0].movimentos.length, 2);
  assert.equal(mapped.lots[0].movimentos[1].delta, -3000);
  assert.equal(mapped.lots[0].movimentos[1].created_at, CREATED);
});

test("aceita snapshot remoto vazio e autenticado", () => {
  const result = FiscalCreditosRemotos.mapRemote({
    owner: OWNER, lots: [], movements: [], balances: []
  }, OWNER);
  assert.deepEqual(result, { lots: [], movements: 0, balances: 0 });
});

test("recusa ano de origem nulo no snapshot remoto porque o schema atual exige ano", () => {
  const payload = fixture();
  payload.lots[0].origin_year = null;
  payload.balances[0].origin_year = null;
  assert.throws(() => FiscalCreditosRemotos.mapRemote(payload, OWNER), {
    code: "CREDIT_REMOTE_INVALID"
  });
});

test("recusa snapshot de outro proprietário", () => {
  assert.throws(() => FiscalCreditosRemotos.mapRemote(fixture(), "99999999-9999-4999-8999-999999999999"), {
    code: "CREDIT_REMOTE_INVALID"
  });
});

test("recusa lote pertencente a outro proprietário", () => {
  const payload = fixture();
  payload.lots[0].owner_id = "99999999-9999-4999-8999-999999999999";
  assert.throws(() => FiscalCreditosRemotos.mapRemote(payload, OWNER), {
    code: "CREDIT_REMOTE_INVALID"
  });
});

test("recusa lote criado com client_id mas sem justificativa inicial", () => {
  const payload = fixture();
  delete payload.lots[0].creation_reason;
  assert.throws(() => FiscalCreditosRemotos.mapRemote(payload, OWNER), {
    code: "CREDIT_REMOTE_INVALID"
  });
});

test("recusa movimento pertencente a outro proprietário", () => {
  const payload = fixture();
  payload.movements[0].owner_id = "99999999-9999-4999-8999-999999999999";
  assert.throws(() => FiscalCreditosRemotosMap(payload), { code: "CREDIT_REMOTE_INVALID" });
});

function FiscalCreditosRemotosMap(payload) {
  return FiscalCreditosRemotos.mapRemote(payload, OWNER);
}

test("recusa divergência entre soma do ledger e saldo derivado", () => {
  const payload = fixture();
  payload.balances[0].balance = "71.00";
  assert.throws(() => FiscalCreditosRemotosMap(payload), { code: "CREDIT_REMOTE_INVALID" });
});

test("recusa movimento de utilização até integrar ledger à simulação", () => {
  const payload = fixture();
  payload.movements[1].kind = "utilizacao";
  assert.throws(() => FiscalCreditosRemotosMap(payload), {
    code: "CREDIT_REMOTE_UNSUPPORTED_MOVEMENT"
  });
});

test("recusa lote com mais de uma inclusão inicial", () => {
  const payload = fixture();
  payload.movements.push(Object.assign({}, payload.movements[0], {
    id: "88888888-8888-4888-8888-888888888888",
    created_at: "2026-12-18T12:01:00.000Z"
  }));
  payload.balances[0].movement_count = 3;
  payload.balances[0].balance = "170.00";
  assert.throws(() => FiscalCreditosRemotosMap(payload), { code: "CREDIT_REMOTE_INVALID" });
});

test("recusa movimento com fração monetária superior a centavos", () => {
  const payload = fixture();
  payload.movements[0].delta = "100.001";
  assert.throws(() => FiscalCreditosRemotosMap(payload), { code: "CREDIT_REMOTE_INVALID" });
});

test("recusa homologação sem evidência independente", () => {
  const payload = fixture();
  payload.lots[0].status = "homologado";
  payload.lots[0].requires_analysis = false;
  payload.lots[0].evidence_reference = payload.lots[0].source_reference;
  payload.balances[0].status = "homologado";
  payload.balances[0].requires_analysis = false;
  assert.throws(() => FiscalCreditosRemotosMap(payload), { code: "CREDIT_REMOTE_INVALID" });
});

test("reconcilia por ID e mantém o remoto como fonte oficial", () => {
  const remote = FiscalCreditosRemotosMap(fixture()).lots;
  const local = [{
    id: LOT, kind: "prejuizo", modality: "day_trade",
    origin_year: 2025, valor_original: 10000, valor_ja_compensado: 3000,
    notes: "cópia local antiga"
  }];
  const result = FiscalCreditosRemotos.reconcileLocalCandidates(local, remote);
  assert.deepEqual(result.pending, []);
  assert.equal(result.lots[0].id, LOT);
  assert.equal(result.lots[0].client_id, CLIENT);
  assert.equal(result.matches[0].criterion, "id");
});

test("não mescla lote legado por valor/ano sem origem e classificação suficientes", () => {
  const remote = FiscalCreditosRemotosMap(fixture()).lots;
  const local = [{
    id: "66666666-6666-4666-8666-666666666666",
    kind: "prejuizo", modality: "day_trade",
    origin_year: 2025,
    valor_original: 10000,
    valor_ja_compensado: 3000
  }];
  const result = FiscalCreditosRemotos.reconcileLocalCandidates(local, remote);
  assert.equal(result.pending.length, 1);
  assert.equal(result.matches.length, 0);
  assert.equal(result.lots.length, 1);
});

test("reconcilia por chave de negócio apenas quando há par único", () => {
  const remote = FiscalCreditosRemotosMap(fixture()).lots;
  const local = [{
    id: "66666666-6666-4666-8666-666666666666",
    kind: "prejuizo", modality: "day_trade",
    origin_year: 2025, origin_month: null,
    asset_category: "futuro_indice", market: "futuro",
    source_kind: "relato_operador",
    source_reference: "Relato de origem do operador",
    valor_original: 10000, valor_ja_compensado: 3000
  }];
  const result = FiscalCreditosRemotos.reconcileLocalCandidates(local, remote);
  assert.deepEqual(result.pending, []);
  assert.equal(result.matches[0].criterion, "business");
});

test("mantém ambiguidade local como pendência em vez de mesclar", () => {
  const remote = FiscalCreditosRemotosMap(fixture()).lots;
  const local = [
    {
      id: "66666666-6666-4666-8666-666666666666",
      kind: "prejuizo", modality: "day_trade", origin_year: 2025, origin_month: null,
      asset_category: "futuro_indice", market: "futuro",
      source_kind: "relato_operador", source_reference: "Relato de origem do operador",
      valor_original: 10000, valor_ja_compensado: 3000
    },
    {
      id: "77777777-7777-4777-8777-777777777777",
      kind: "prejuizo", modality: "day_trade", origin_year: 2025, origin_month: null,
      asset_category: "futuro_indice", market: "futuro",
      source_kind: "relato_operador", source_reference: "Relato de origem do operador",
      valor_original: 10000, valor_ja_compensado: 3000
    }
  ];
  const result = FiscalCreditosRemotos.reconcileLocalCandidates(local, remote);
  assert.equal(result.pending.length, 2);
  assert.equal(result.lots.length, 1);
});

test("recusa mesmo ID com conteúdo divergente", () => {
  const remote = FiscalCreditosRemotosMap(fixture()).lots;
  const local = [{
    id: LOT, kind: "prejuizo", modality: "day_trade",
    origin_year: 2025, valor_original: 12000, valor_ja_compensado: 3000
  }];
  assert.throws(() => FiscalCreditosRemotos.reconcileLocalCandidates(local, remote), {
    code: "CREDIT_LOCAL_REMOTE_CONFLICT"
  });
});

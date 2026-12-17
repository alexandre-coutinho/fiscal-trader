"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const Dados = require("../site-fiscal/fiscal-dados-remotos.js");

const OWNER = "26cc9311-870e-4688-a3b6-6382ca0d9c12";
const HASH = "6b0b0859efeb33234a3fcfb297cc70f31cb823b8737ec3b0797e4c3d12edb62f";
const T1 = "2026-12-16T19:26:46.932Z";
const CREATED = "2026-12-16T19:24:03.974Z";

function localOpening(modality, id, cents, evidenceAt) {
  const comum = modality === "comum";
  return {
    id,
    valor: cents,
    data_base: "31/12/2025",
    inicio_utilizacao: "2026-01",
    ano_calendario: 2025,
    exercicio: 2026,
    modalidade: modality,
    referencia: comum
      ? "IRPF exercício 2021 — prejuízo de operações comuns apurado em dezembro de 2020."
      : "Conciliação das declarações IRPF — saldo de Day Trade transportado até 31/12/2024 e mantido em 2025 sem operações.",
    observacao: comum
      ? "Saldo provisório de R$ 706,46. Manter separado de Day Trade e pendente de conciliação documental."
      : "Saldo provisório de R$ 31.589,37. Não somar IRRF ao prejuízo. Manter pendente de conciliação documental.",
    responsavel: "contato.ecoutinho@gmail.com",
    evidencias: ["homologação: Declarações de Imposto de Renda"],
    status: "homologado",
    homologacao: {
      who: "contato.ecoutinho@gmail.com",
      at: evidenceAt || T1,
      what: "Saldo de abertura " + modality + " confirmado com evidência independente",
      evidence: "Declarações de Imposto de Renda",
      confirmacao_independencia: true
    },
    created_at: CREATED
  };
}

function remoteOpening(local, id) {
  return Object.assign({}, Dados.mapearSaldoLocalParaRemoto(local), {
    id: id,
    owner_id: OWNER,
    source_snapshot_sha256: HASH,
    created_at: CREATED,
    updated_at: T1
  });
}

function localConference(mes, at) {
  return {
    status: "sem_operacoes",
    at: at || "2026-12-16T19:29:11.379Z",
    who: "Alexandre",
    note: "Confirmado: sem operações de Day Trade."
  };
}

function remoteConference(mes, local, id) {
  const payload = Dados.mapearConferenciaLocalParaRemoto(mes, local);
  return Object.assign({}, payload, {
    id: id,
    owner_id: OWNER,
    source_snapshot_sha256: HASH,
    created_at: local.at,
    updated_at: local.at
  });
}

test("SHA-256 e serializacao estavel usam vetor conhecido", () => {
  assert.equal(
    Dados.sha256Hex("abc"),
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
  );
  assert.equal(Dados.estavel({ b: 2, a: 1 }), Dados.estavel({ a: 1, b: 2 }));
});

test("saldo remoto preserva valor, exercicio, evidencia, observacao e status homologado", () => {
  const local = localOpening("day_trade", "c7e79d65-f535-48b7-8ebe-dfba5844f0c0", 3158937);
  const row = remoteOpening(local, "11111111-1111-4111-8111-111111111111");
  const mapped = Dados.mapearSaldoRemotoParaLocal(row, OWNER);
  assert.equal(mapped.valor, 3158937);
  assert.equal(mapped.modalidade, "day_trade");
  assert.equal(mapped.data_base, "31/12/2025");
  assert.equal(mapped.inicio_utilizacao, "2026-01");
  assert.equal(mapped.ano_calendario, 2025);
  assert.equal(mapped.exercicio, 2026);
  assert.equal(mapped.status, "homologado");
  assert.deepEqual(mapped.evidencias, local.evidencias);
  assert.equal(mapped.observacao, local.observacao);
  assert.deepEqual(mapped.homologacao, local.homologacao);
  assert.equal(mapped.source_snapshot_sha256, HASH);
});

test("mapeamento para bootstrap nao rebaixa saldo homologado", () => {
  const local = localOpening("comum", "a36ef99d-4ba3-4481-a1a5-64c2d59296a0", 70646);
  const payload = Dados.mapearSaldoLocalParaRemoto(local);
  assert.equal(payload.status, "homologado");
  assert.equal(payload.amount, "706.46");
  assert.equal(payload.source_kind, "declaracao_irpf");
  assert.equal(payload.evidence_reference, "Declarações de Imposto de Renda");
  assert.deepEqual(payload.homologation, local.homologacao);
  assert.match(payload.source_snapshot_sha256, /^[0-9a-f]{64}$/);
});

test("source_kind relato_operador e aceito no mapeamento local e remoto", () => {
  const local = Object.assign(localOpening("comum", "a36ef99d-4ba3-4481-a1a5-64c2d59296a0", 70646), {
    source_kind: "relato_operador"
  });
  const payload = Dados.mapearSaldoLocalParaRemoto(local);
  assert.equal(payload.source_kind, "relato_operador");
  const mapped = Dados.mapearSaldoRemotoParaLocal(
    remoteOpening(local, "22222222-2222-4222-8222-222222222222"),
    OWNER
  );
  assert.equal(mapped.source_kind, "relato_operador");
});

test("servico usa linhas remotas quando existem e nao duplica o bootstrap", async () => {
  const dt = localOpening("day_trade", "c7e79d65-f535-48b7-8ebe-dfba5844f0c0", 3158937);
  const comum = localOpening("comum", "a36ef99d-4ba3-4481-a1a5-64c2d59296a0", 70646);
  const confer = localConference("2026-01");
  const rows = {
    opening_balances: [
      remoteOpening(dt, "11111111-1111-4111-8111-111111111111"),
      remoteOpening(comum, "22222222-2222-4222-8222-222222222222")
    ],
    monthly_conferences: [
      remoteConference("2026-01", confer, "33333333-3333-4333-8333-333333333333")
    ]
  };
  let inserts = 0;
  let conferenceWrites = 0;
  const service = Dados.criarServico({
    carregar: async function () { return { data: rows, error: null }; },
    inserirAbertura: async function () { inserts++; throw new Error("nao deveria inserir"); },
    salvarConferencia: async function () { conferenceWrites++; throw new Error("nao deveria inserir"); }
  });
  const result = await service.carregarEEmigrar(OWNER, {
    abertura: dt,
    abertura_comum: comum,
    conferencias: { "2026-01": confer }
  });
  assert.equal(result.abertura.status, "homologado");
  assert.equal(result.abertura.valor, 3158937);
  assert.equal(result.abertura_comum.status, "homologado");
  assert.equal(result.abertura_comum.valor, 70646);
  assert.equal(result.conferencias["2026-01"].status, "sem_operacoes");
  assert.equal(result.conferencias["2026-01"].who, "Alexandre");
  assert.equal(inserts, 0);
  assert.equal(conferenceWrites, 0);
});

test("bootstrap parcial de saldos bloqueia e preserva os dados locais", async () => {
  const dt = localOpening("day_trade", "c7e79d65-f535-48b7-8ebe-dfba5844f0c0", 3158937);
  const comum = localOpening("comum", "a36ef99d-4ba3-4481-a1a5-64c2d59296a0", 70646);
  let inserts = 0;
  const service = Dados.criarServico({
    carregar: async function () {
      return {
        data: {
          opening_balances: [remoteOpening(dt, "11111111-1111-4111-8111-111111111111")],
          monthly_conferences: []
        },
        error: null
      };
    },
    inserirAbertura: async function () { inserts++; return { data: null, error: null }; },
    salvarConferencia: async function () { return { data: null, error: null }; }
  });
  await assert.rejects(
    service.carregarEEmigrar(OWNER, { abertura: dt, abertura_comum: comum, conferencias: {} }),
    function (erro) { return erro.codigo === "DADOS_BOOTSTRAP_PARCIAL"; }
  );
  assert.equal(inserts, 0);
});

test("bootstrap parcial de conferencias bloqueia e nao descarta competencias locais", async () => {
  const jan = localConference("2026-01");
  const fev = localConference("2026-02", "2026-12-16T19:29:20.715Z");
  const service = Dados.criarServico({
    carregar: async function () {
      return {
        data: {
          opening_balances: [],
          monthly_conferences: [remoteConference("2026-01", jan, "33333333-3333-4333-8333-333333333333")]
        },
        error: null
      };
    },
    inserirAbertura: async function () { throw new Error("nao deveria inserir"); },
    salvarConferencia: async function () { throw new Error("nao deveria inserir"); }
  });
  await assert.rejects(
    service.carregarEEmigrar(OWNER, { abertura: null, abertura_comum: null, conferencias: { "2026-01": jan, "2026-02": fev } }),
    function (erro) { return erro.codigo === "DADOS_BOOTSTRAP_PARCIAL"; }
  );
});

test("erro de leitura remota nunca vira colecao vazia nem dispara bootstrap", async () => {
  const dt = localOpening("day_trade", "c7e79d65-f535-48b7-8ebe-dfba5844f0c0", 3158937);
  let inserts = 0;
  const service = Dados.criarServico({
    carregar: async function () { return { data: null, error: { code: "NETWORK", message: "offline", status: 503 } }; },
    inserirAbertura: async function () { inserts++; return { data: null, error: null }; },
    salvarConferencia: async function () { return { data: null, error: null }; }
  });
  await assert.rejects(
    service.carregarEEmigrar(OWNER, { abertura: dt, abertura_comum: null, conferencias: {} }),
    function (erro) { return erro.codigo === "NETWORK"; }
  );
  assert.equal(inserts, 0);
});

test("bootstrap inicial grava homologado sem mudar status e retorna metadata remota", async () => {
  const dt = localOpening("day_trade", "c7e79d65-f535-48b7-8ebe-dfba5844f0c0", 3158937);
  const comum = localOpening("comum", "a36ef99d-4ba3-4481-a1a5-64c2d59296a0", 70646);
  const jan = localConference("2026-01");
  let inserts = 0;
  let confInserts = 0;
  const service = Dados.criarServico({
    carregar: async function () { return { data: { opening_balances: [], monthly_conferences: [] }, error: null }; },
    inserirAbertura: async function (payload, options) {
      inserts++;
      assert.equal(options.expectedUserId, OWNER);
      assert.equal(payload.status, "homologado");
      const row = Object.assign({}, payload, {
        id: inserts === 1 ? "11111111-1111-4111-8111-111111111111" : "22222222-2222-4222-8222-222222222222",
        owner_id: OWNER,
        created_at: CREATED,
        updated_at: T1
      });
      return { data: row, error: null };
    },
    salvarConferencia: async function (args, options) {
      confInserts++;
      assert.equal(options.expectedUserId, OWNER);
      assert.equal(args.row.status, "sem_operacoes");
      return {
        data: Object.assign({}, args.row, {
          id: "33333333-3333-4333-8333-333333333333",
          owner_id: OWNER,
          created_at: jan.at,
          updated_at: jan.at
        }),
        error: null
      };
    }
  });
  const result = await service.carregarEEmigrar(OWNER, {
    abertura: dt,
    abertura_comum: comum,
    conferencias: { "2026-01": jan }
  });
  assert.equal(inserts, 2);
  assert.equal(confInserts, 1);
  assert.equal(result.abertura.status, "homologado");
  assert.equal(result.abertura_comum.status, "homologado");
  assert.equal(result.conferencias["2026-01"].status, "sem_operacoes");
  assert.equal(result.bootstrap.saldos, 2);
  assert.equal(result.bootstrap.conferencias, 1);
});

"use strict";

/* A2.57.6.14 - regressoes de endurecimento:
 *   N2/NOVO-1  perda parcial/divergencia do journal;
 *   NOVO-2     estado e prova de synced na leitura;
 *   N1/NOVO-5  verificador de resposta estrito;
 *   NOVO-3     hash divergente em synced na leitura;
 *   N4         TOCTOU no registro do envelope;
 *   N5         forma completa do historico;
 *   N6         marca privada sem fallback;
 *   NOVO-4     metadados da resposta no hash;
 *   NOVO-6     cancelamento verificado;
 *   N8         sequencia do journal.
 */

const test = require("node:test");
const assert = require("node:assert/strict");

const FiscalNotaV3 = require("../site-fiscal/fiscal-nota-v3.js");
const Persistencia = require("../site-fiscal/fiscal-sidecar-v2-persistencia.js");
const Nucleo = require("../site-fiscal/fiscal-sidecar-v2-nucleo.js");
const Reconciliacao = require("../site-fiscal/fiscal-sidecar-v2-reconciliacao.js");
const Journal = require("../site-fiscal/fiscal-sidecar-v2-journal.js");
const Estados = require("../site-fiscal/fiscal-sidecar-v2-estados.js");
const Canonico = require("../site-fiscal/fiscal-envelope-canonico.js");
const N = require("./fixtures/nota-v3-sintetica.js");

const OWNER = N.OWNER_ID;
const OUTRO = "99999999-9999-4999-8999-999999999999";
const AGORA = "2026-12-13T12:00:00.000Z";
const TARDE = "2026-12-13T12:10:00.000Z";
const ATTEMPT = "aaaaaaaa-0000-4000-8000-000000000001";

function payload() {
  const r = FiscalNotaV3.adaptarNota(N.nota(), N.opcoes());
  assert.equal(r.ok, true, JSON.stringify(r.bloqueios));
  return r.payload;
}

function entrada(over) {
  return Object.assign({
    owner_id: OWNER,
    local_id: "nota-sintetica-1",
    note_version: 1,
    esquema_identidade: "fiscal-v3-client",
    envelope_json: JSON.stringify(payload()),
    source_json: JSON.stringify(N.nota()),
    supersedes_id: null
  }, over || {});
}

function gerador() {
  let n = 0;
  return function () {
    n += 1;
    return "aaaaaaaa-0000-4000-8000-" + String(n).padStart(12, "0");
  };
}

async function montar(over) {
  const backend = Persistencia.criarBackendMemoria();
  const sidecar = Nucleo.criarSidecarV2({
    backend: backend,
    gerarId: gerador(),
    agora: function () { return AGORA; }
  });
  const registro = await sidecar.prepararEnvelope(entrada(over));
  await sidecar.registrarEnvelope(registro);
  const atual = backend.instantaneo().envelopes[0];
  return { backend: backend, sidecar: sidecar, registro: registro, envelope: atual };
}

function eventoBruto(seq, over) {
  return Object.assign({
    seq: seq,
    contrato: Journal.CONTRATO,
    owner_id: OWNER,
    envelope_id: "e185bed7-4197-529a-81a2-2f5e4c304575",
    tipo: "transicao",
    estado_anterior: "draft",
    estado_novo: "pending",
    motivo: null,
    attempt_id: null,
    attempt_seq: null,
    response_id: null,
    fencing_token: null,
    registrado_em: AGORA,
    contexto: {}
  }, over || {});
}

function backendComEnvelope(registro, estado, eventos) {
  const backend = Persistencia.criarBackendMemoria();
  backend.injetar("envelopes", Object.assign({}, registro, { estado: estado }));
  (eventos || []).forEach(function (e) { backend.injetar("journal", e); });
  return backend;
}

async function hashRespostaV2(registro) {
  return Canonico.sha256Texto(Nucleo.PREFIXO_RESPOSTA + Canonico.canonicalJson({
    attempt_id: registro.attempt_id,
    attempt_seq: registro.attempt_seq,
    classificacao: registro.classificacao,
    codigo: registro.codigo,
    contrato: registro.contrato,
    envelope_id: registro.envelope_id,
    fencing_token: registro.fencing_token,
    http_status: registro.http_status,
    owner_id: registro.owner_id,
    response_id: registro.response_id,
    response_json: registro.response_json,
    response_profile: registro.response_profile
  }));
}

async function respostaComProva(registro, over) {
  const r = Object.assign({
    contrato: Nucleo.CONTRATO_RESPOSTA,
    response_id: ATTEMPT,
    owner_id: OWNER,
    envelope_id: registro.envelope_id,
    attempt_id: ATTEMPT,
    attempt_seq: 1,
    fencing_token: 1,
    classificacao: "prova_remota",
    http_status: 200,
    codigo: "created",
    response_json: JSON.stringify(N.respostaCriada(payload())),
    response_profile: Nucleo.PROFILE_RESPOSTA,
    persistida_em: AGORA,
    confirmada_em: AGORA,
    prova_remota: {
      prova_persistida: true,
      status: "created",
      remote_id: "66666666-6666-4666-8666-666666666666",
      owner_id: OWNER,
      envelope_id: registro.envelope_id,
      client_id: registro.client_id,
      response_id: ATTEMPT,
      content_sha256: "a".repeat(64),
      components_sha256: "b".repeat(64),
      verificada_em: AGORA,
      persistida_em: AGORA
    }
  }, over || {});
  r.response_hash = await hashRespostaV2(r);
  return r;
}

function tentativaProva(registro, over) {
  return Object.assign({
    owner_id: OWNER,
    envelope_id: registro.envelope_id,
    client_id: registro.client_id,
    note_version: registro.note_version,
    envelope_hash: registro.envelope_hash,
    attempt_id: ATTEMPT,
    attempt_seq: 1,
    fencing_token: 1,
    estado: "finalizando",
    response_id: ATTEMPT,
    lease: null,
    iniciada_em: AGORA,
    fim_em: null,
    resultado: "remota_confirmada",
    motivo: null
  }, over || {});
}

function injetarJournalAteSynced(ctx) {
  ctx.backend.injetar("journal", eventoBruto(3, {
    estado_anterior: "pending", estado_novo: "sending",
    attempt_id: ATTEMPT, attempt_seq: 1, fencing_token: 1
  }));
  ctx.backend.injetar("journal", eventoBruto(4, {
    tipo: "tentativa_iniciada",
    estado_anterior: "sending", estado_novo: "sending",
    attempt_id: ATTEMPT, attempt_seq: 1, fencing_token: 1
  }));
  ctx.backend.injetar("journal", eventoBruto(5, {
    tipo: "resposta_persistida",
    estado_anterior: "sending", estado_novo: "sending",
    attempt_id: ATTEMPT, attempt_seq: 1, response_id: ATTEMPT, fencing_token: 1
  }));
  ctx.backend.injetar("journal", eventoBruto(6, {
    tipo: "resposta_confirmada",
    estado_anterior: "sending", estado_novo: "sending",
    attempt_id: ATTEMPT, attempt_seq: 1, response_id: ATTEMPT, fencing_token: 1
  }));
  ctx.backend.injetar("journal", eventoBruto(7, {
    estado_anterior: "sending", estado_novo: "finalizing",
    response_id: ATTEMPT
  }));
  ctx.backend.injetar("journal", eventoBruto(8, {
    estado_anterior: "finalizing", estado_novo: "synced"
  }));
}

/* ---------------------------------------------------------------------------
 * N2 / NOVO-1 - journal parcial
 * ------------------------------------------------------------------------- */

test("N2 ultimo evento removido e detectado sem transicao contaminada", async function () {
  const ctx = await montar();
  const eventos = await ctx.sidecar.listarJournal(OWNER, ctx.registro.envelope_id);
  const backend = backendComEnvelope(ctx.envelope, "pending", [eventos[0]]);
  const primeira = await Reconciliacao.reconciliarLocal({
    backend: backend, owner_id: OWNER, agora: TARDE
  });
  assert.deepEqual(primeira.transicoes, []);
  assert.equal(primeira.quarentenados.indexOf(
    "q:JOURNAL_INCONSISTENTE:" + ctx.registro.envelope_id
  ) !== -1, true);
  assert.equal(backend.instantaneo().envelopes[0].estado, "pending");
  assert.equal(backend.instantaneo().envelopes[0].envelope_hash, ctx.envelope.envelope_hash);

  const segunda = await Reconciliacao.reconciliarLocal({
    backend: backend, owner_id: OWNER, agora: TARDE
  });
  assert.deepEqual(segunda.transicoes, []);
  const q = backend.instantaneo().quarantine.filter(function (x) {
    return x.quarantine_id === "q:JOURNAL_INCONSISTENTE:" + ctx.registro.envelope_id;
  });
  assert.equal(q.length, 1);
  assert.equal(q[0].ocorrencias, 2);
  assert.equal(backend.instantaneo().envelopes[0].estado, "pending");
});

test("N2 evento intermediario removido nao gera transicao e mantem quarentena", async function () {
  const ctx = await montar();
  const eventos = await ctx.sidecar.listarJournal(OWNER, ctx.registro.envelope_id);
  const sintetico = eventoBruto(3, {
    estado_anterior: "pending",
    estado_novo: "sending",
    attempt_id: ATTEMPT,
    attempt_seq: 1,
    fencing_token: 1
  });
  const backend = backendComEnvelope(ctx.envelope, "pending", [eventos[0], sintetico]);
  const r = await Reconciliacao.reconciliarLocal({
    backend: backend, owner_id: OWNER, agora: TARDE
  });
  assert.deepEqual(r.transicoes, []);
  assert.equal(backend.instantaneo().envelopes[0].estado, "pending");
  assert.equal(backend.instantaneo().quarantine[0].tipo, "JOURNAL_INCONSISTENTE");
});

test("N2 estado final divergente do envelope nao reancora nem transiciona", async function () {
  const ctx = await montar();
  const eventos = await ctx.sidecar.listarJournal(OWNER, ctx.registro.envelope_id);
  const backend = backendComEnvelope(ctx.envelope, "sending", [eventos[0], eventos[1]]);
  const r = await Reconciliacao.reconciliarLocal({
    backend: backend, owner_id: OWNER, agora: TARDE
  });
  assert.deepEqual(r.transicoes, []);
  assert.equal(backend.instantaneo().envelopes[0].estado, "sending");
  assert.equal(backend.instantaneo().quarantine[0].tipo, "JOURNAL_INCONSISTENTE");
  const lista = await backend.transacao(["journal"], "readonly", function (c) {
    c.listar("journal", function (l) { c.concluir(l); });
  });
  assert.equal(Journal.validarSequencia(lista).estado_final, "pending");
});

test("N2 journal vazio legitimo continua reconstruindo a ancora", async function () {
  const ctx = await montar();
  const backend = backendComEnvelope(ctx.envelope, "pending", []);
  const primeira = await Reconciliacao.reconciliarLocal({
    backend: backend, owner_id: OWNER, agora: TARDE
  });
  assert.deepEqual(primeira.transicoes, []);
  assert.equal(primeira.quarentenados.indexOf(
    "q:JOURNAL_AUSENTE:" + ctx.registro.envelope_id
  ) !== -1, true);
  const segunda = await Reconciliacao.reconciliarLocal({
    backend: backend, owner_id: OWNER, agora: TARDE
  });
  assert.deepEqual(segunda.quarentenados, []);
  const lista = await backend.transacao(["journal"], "readonly", function (c) {
    c.listar("journal", function (l) { c.concluir(l); });
  });
  assert.equal(Journal.validarSequencia(lista).estado_final, "pending");
});

test("N2 perda de evento sem transicao e detectada por cobertura", async function () {
  const ctx = await montar();
  const t = await ctx.sidecar.iniciarTentativa(OWNER, ctx.registro.envelope_id);
  await ctx.sidecar.registrarResposta(OWNER, t.tentativa.attempt_id, N.respostaCriada(payload()), {
    classificacao: "remota_confirmada",
    fencing_token: t.fencing_token
  });
  await ctx.sidecar.finalizarTentativa(OWNER, t.tentativa.attempt_id, {
    fencing_token: t.fencing_token
  });
  const atual = ctx.backend.instantaneo().envelopes[0];
  const eventos = await ctx.sidecar.listarJournal(OWNER, ctx.registro.envelope_id);
  for (const tipo of ["tentativa_iniciada", "resposta_persistida", "resposta_confirmada"]) {
    const filtrados = eventos.filter(function (e) { return e.tipo !== tipo; });
    const backend = backendComEnvelope(atual, "finalizing", filtrados);
    backend.injetar("attempts", ctx.backend.instantaneo().attempts[0]);
    backend.injetar("responses", ctx.backend.instantaneo().responses[0]);
    const r = await Reconciliacao.reconciliarLocal({
      backend: backend, owner_id: OWNER, agora: TARDE
    });
    assert.deepEqual(r.transicoes, [], tipo);
    assert.equal(backend.instantaneo().envelopes[0].estado, "finalizing", tipo);
    assert.equal(backend.instantaneo().quarantine[0].tipo, "JOURNAL_INCONSISTENTE", tipo);
  }
});

test("N2 journal vazio com hash divergente ancora antes da quarentena", async function () {
  const ctx = await montar();
  const corrompido = Object.assign({}, ctx.envelope, {
    envelope_json: ctx.envelope.envelope_json.replace("\"manual\"", "\"pdf_import\"")
  });
  const backend = backendComEnvelope(corrompido, "pending", []);
  const r = await Reconciliacao.reconciliarLocal({
    backend: backend, owner_id: OWNER, agora: TARDE
  });
  assert.equal(r.quarentenados.length >= 1, true);
  const lista = await backend.transacao(["journal"], "readonly", function (c) {
    c.listar("journal", function (l) { c.concluir(l); });
  });
  assert.equal(lista[0].tipo, "recuperacao");
  assert.equal(Journal.validarSequencia(lista).estado_final, "conflict");
});

test("N2 segunda passagem nao multiplica evento de quarentena", async function () {
  const ctx = await montar();
  const eventos = await ctx.sidecar.listarJournal(OWNER, ctx.registro.envelope_id);
  const backend = backendComEnvelope(ctx.envelope, "sending", [eventos[0], eventos[1]]);
  await Reconciliacao.reconciliarLocal({ backend: backend, owner_id: OWNER, agora: TARDE });
  const antes = await backend.transacao(["journal"], "readonly", function (c) {
    c.listar("journal", function (l) { c.concluir(l); });
  });
  await Reconciliacao.reconciliarLocal({ backend: backend, owner_id: OWNER, agora: TARDE });
  const depois = await backend.transacao(["journal"], "readonly", function (c) {
    c.listar("journal", function (l) { c.concluir(l); });
  });
  assert.equal(depois.length, antes.length);
  const q = backend.instantaneo().quarantine[0];
  assert.equal(q.ocorrencias, 2);
});

test("N2 lease invalida quarentena sem inventar expiracao", async function () {
  const ctx = await montar();
  const t = await ctx.sidecar.iniciarTentativa(OWNER, ctx.registro.envelope_id);
  const atual = ctx.backend.instantaneo().attempts[0];
  ctx.backend.injetar("attempts", Object.assign({}, atual, {
    lease: Object.assign({}, atual.lease, { expira_em: "2099-01-01T00:00:00.000Z" })
  }));
  const r = await Reconciliacao.reconciliarLocal({
    backend: ctx.backend, owner_id: OWNER, agora: TARDE
  });
  assert.equal(r.transicoes.length, 0);
  assert.equal(r.quarentenados.indexOf("q:LEASE_INVALIDA:att:" + t.tentativa.attempt_id) !== -1, true);
  assert.equal(ctx.backend.instantaneo().envelopes[0].estado, "sending");
  const eventos = await ctx.sidecar.listarJournal(OWNER, ctx.registro.envelope_id);
  assert.equal(eventos.some(function (e) { return e.tipo === "lease_expirada"; }), false);
});

/* ---------------------------------------------------------------------------
 * NOVO-2 - estado e prova
 * ------------------------------------------------------------------------- */

test("NOVO-2 aceita todos os estados validos nao-synced e recusa estado inventado", async function () {
  const ctx = await montar();
  for (const estado of Estados.ESTADOS) {
    if (estado === "synced") continue;
    ctx.backend.injetar("envelopes", Object.assign({}, ctx.envelope, { estado: estado }));
    const lido = await ctx.sidecar.lerEnvelope(OWNER, ctx.registro.envelope_id);
    assert.equal(lido.estado, estado);
  }
  ctx.backend.injetar("envelopes", Object.assign({}, ctx.envelope, { estado: "inventado" }));
  await assert.rejects(function () {
    return ctx.sidecar.lerEnvelope(OWNER, ctx.registro.envelope_id);
  }, function (erro) {
    assert.equal(erro.codigo, "ESTADO_INVALIDO");
    return true;
  });
  assert.equal(ctx.backend.instantaneo().quarantine[0].tipo, "ESTADO_INVALIDO");
  assert.equal(ctx.backend.instantaneo().envelopes[0].estado, "inventado");
});

test("NOVO-2 synced sem prova falha fechado e quarentena", async function () {
  const ctx = await montar();
  ctx.backend.injetar("envelopes", Object.assign({}, ctx.envelope, { estado: "synced" }));
  await assert.rejects(function () {
    return ctx.sidecar.lerEnvelope(OWNER, ctx.registro.envelope_id);
  }, function (erro) {
    assert.equal(erro.codigo, "SYNC_SEM_PROVA");
    return true;
  });
  assert.equal(ctx.backend.instantaneo().quarantine[0].tipo, "SYNCED_SEM_PROVA");
  assert.equal(ctx.backend.instantaneo().envelopes[0].estado, "conflict");
});

test("NOVO-2 synced com prova persistida valida e devolvido", async function () {
  const ctx = await montar();
  const prova = await respostaComProva(ctx.envelope);
  ctx.backend.injetar("attempts", tentativaProva(ctx.envelope));
  ctx.backend.injetar("responses", prova);
  ctx.backend.injetar("envelopes", Object.assign({}, ctx.envelope, { estado: "synced" }));
  const lido = await ctx.sidecar.lerEnvelope(OWNER, ctx.registro.envelope_id);
  assert.equal(lido.estado, "synced");
  const lista = await ctx.sidecar.listarEnvelopes(OWNER);
  assert.equal(lista.length, 1);
  assert.equal(lista[0].estado, "synced");
});

test("NOVO-2 synced com prova sem tentativa persistida falha fechado", async function () {
  const ctx = await montar();
  const prova = await respostaComProva(ctx.envelope);
  ctx.backend.injetar("responses", prova);
  ctx.backend.injetar("envelopes", Object.assign({}, ctx.envelope, { estado: "synced" }));
  await assert.rejects(function () {
    return ctx.sidecar.lerEnvelope(OWNER, ctx.registro.envelope_id);
  }, function (erro) {
    assert.equal(erro.codigo, "SYNC_SEM_PROVA");
    return true;
  });
});

test("NOVO-2 synced com prova de outro owner falha fechado", async function () {
  const ctx = await montar();
  const prova = await respostaComProva(ctx.envelope);
  prova.prova_remota = Object.assign({}, prova.prova_remota, { owner_id: OUTRO });
  ctx.backend.injetar("attempts", tentativaProva(ctx.envelope));
  ctx.backend.injetar("responses", prova);
  ctx.backend.injetar("envelopes", Object.assign({}, ctx.envelope, { estado: "synced" }));
  await assert.rejects(function () {
    return ctx.sidecar.lerEnvelope(OWNER, ctx.registro.envelope_id);
  }, function (erro) {
    assert.equal(erro.codigo, "SYNC_SEM_PROVA");
    return true;
  });
  assert.equal(ctx.backend.instantaneo().quarantine[0].tipo, "SYNCED_SEM_PROVA");
});

test("NOVO-2 synced com prova de outra tentativa falha fechado", async function () {
  const ctx = await montar();
  const prova = await respostaComProva(ctx.envelope, {
    response_id: "bbbbbbbb-0000-4000-8000-000000000002"
  });
  prova.prova_remota = Object.assign({}, prova.prova_remota, {
    response_id: "bbbbbbbb-0000-4000-8000-000000000002"
  });
  prova.response_hash = await hashRespostaV2(prova);
  ctx.backend.injetar("attempts", tentativaProva(ctx.envelope));
  ctx.backend.injetar("responses", prova);
  ctx.backend.injetar("envelopes", Object.assign({}, ctx.envelope, { estado: "synced" }));
  await assert.rejects(function () {
    return ctx.sidecar.lerEnvelope(OWNER, ctx.registro.envelope_id);
  }, function (erro) {
    assert.equal(erro.codigo, "SYNC_SEM_PROVA");
    return true;
  });
});

test("NOVO-2 listarEnvelopes separa validos e invalidos com quarentena", async function () {
  const ctx = await montar();
  const segundo = await ctx.sidecar.prepararEnvelope(entrada({
    local_id: "nota-sintetica-2",
    note_version: 1,
    client_id: payload().p_client_id
  }));
  await ctx.sidecar.registrarEnvelope(segundo);
  const envelopes = ctx.backend.instantaneo().envelopes;
  const alvo = envelopes.filter(function (e) { return e.envelope_id === segundo.envelope_id; })[0];
  ctx.backend.injetar("envelopes", Object.assign({}, alvo, { estado: "inventado" }));
  const lista = await ctx.sidecar.listarEnvelopes(OWNER);
  assert.equal(lista.length, 1);
  assert.equal(lista[0].envelope_id, ctx.registro.envelope_id);
  assert.equal(ctx.backend.instantaneo().quarantine[0].tipo, "ESTADO_INVALIDO");
});

test("NOVO-3 hash divergente em synced na leitura preserva quarentena", async function () {
  const ctx = await montar();
  ctx.backend.injetar("envelopes", Object.assign({}, ctx.envelope, {
    estado: "synced",
    envelope_json: ctx.envelope.envelope_json.replace("\"manual\"", "\"pdf_import\"")
  }));
  await assert.rejects(function () {
    return ctx.sidecar.lerEnvelope(OWNER, ctx.registro.envelope_id);
  }, function (erro) {
    assert.equal(erro.codigo, "ENVELOPE_HASH_DIVERGENTE");
    return true;
  });
  const q = ctx.backend.instantaneo().quarantine;
  assert.equal(q.length, 1);
  assert.equal(q[0].tipo, "SYNCED_SEM_PROVA");
  assert.equal(ctx.backend.instantaneo().envelopes[0].estado, "conflict");
  assert.equal(ctx.backend.instantaneo().envelopes[0].envelope_json, ctx.envelope.envelope_json.replace("\"manual\"", "\"pdf_import\""));
});

test("NOVO-2 reconciliacao aceita synced com prova e tentativa validas", async function () {
  const ctx = await montar();
  injetarJournalAteSynced(ctx);
  ctx.backend.injetar("attempts", tentativaProva(ctx.envelope));
  ctx.backend.injetar("responses", await respostaComProva(ctx.envelope));
  ctx.backend.injetar("envelopes", Object.assign({}, ctx.envelope, { estado: "synced" }));
  const r = await Reconciliacao.reconciliarLocal({
    backend: ctx.backend, owner_id: OWNER, agora: TARDE
  });
  assert.deepEqual(r.transicoes, []);
  assert.deepEqual(r.quarentenados, []);
  assert.equal(ctx.backend.instantaneo().envelopes[0].estado, "synced");
});

test("NOVO-2 reconciliacao recusa synced com prova adulterada", async function () {
  const ctx = await montar();
  injetarJournalAteSynced(ctx);
  ctx.backend.injetar("attempts", tentativaProva(ctx.envelope));
  const prova = await respostaComProva(ctx.envelope);
  prova.response_json = prova.response_json.replace("\"created\"", "\"replayed\"");
  ctx.backend.injetar("responses", prova);
  ctx.backend.injetar("envelopes", Object.assign({}, ctx.envelope, { estado: "synced" }));
  const r = await Reconciliacao.reconciliarLocal({
    backend: ctx.backend, owner_id: OWNER, agora: TARDE
  });
  assert.equal(r.transicoes.length, 1);
  assert.equal(r.transicoes[0].estado_novo, "conflict");
  assert.equal(r.transicoes[0].motivo, "SYNC_SEM_PROVA");
  assert.equal(ctx.backend.instantaneo().quarantine[0].tipo, "SYNCED_SEM_PROVA");
});

test("NOVO-2 reconciliacao recusa synced com prova sem tentativa", async function () {
  const ctx = await montar();
  injetarJournalAteSynced(ctx);
  ctx.backend.injetar("responses", await respostaComProva(ctx.envelope));
  ctx.backend.injetar("envelopes", Object.assign({}, ctx.envelope, { estado: "synced" }));
  const r = await Reconciliacao.reconciliarLocal({
    backend: ctx.backend, owner_id: OWNER, agora: TARDE
  });
  assert.equal(r.transicoes.length, 1);
  assert.equal(r.transicoes[0].estado_novo, "conflict");
  assert.equal(r.transicoes[0].motivo, "SYNC_SEM_PROVA");
});

/* ---------------------------------------------------------------------------
 * N1 / NOVO-5 - verificador estrito
 * ------------------------------------------------------------------------- */

async function contextoComResposta(adulterar) {
  const ctx = await montar();
  const t = await ctx.sidecar.iniciarTentativa(OWNER, ctx.registro.envelope_id);
  await ctx.sidecar.registrarResposta(OWNER, t.tentativa.attempt_id, N.respostaCriada(payload()), {
    classificacao: "remota_confirmada",
    fencing_token: t.fencing_token,
    http_status: 200,
    codigo: "created"
  });
  if (adulterar) {
    const salva = ctx.backend.instantaneo().responses[0];
    ctx.backend.injetar("responses", Object.assign({}, salva, {
      response_json: salva.response_json.replace("\"created\"", "\"replayed\"")
    }));
  }
  return ctx;
}

test("N1 somente true do verificador customizado permite continuar", async function () {
  const casos = [
    { nome: "true", valor: true, passa: true },
    { nome: "false", valor: false, passa: false },
    { nome: "undefined", valor: undefined, passa: false },
    { nome: "null", valor: null, passa: false },
    { nome: "zero", valor: 0, passa: false },
    { nome: "um", valor: 1, passa: false },
    { nome: "string vazia", valor: "", passa: false },
    { nome: "texto", valor: "true", passa: false },
    { nome: "objeto", valor: { ok: true }, passa: false },
    { nome: "promise true", valor: Promise.resolve(true), passa: true },
    { nome: "promise undefined", valor: Promise.resolve(undefined), passa: false }
  ];
  for (const caso of casos) {
    const ctx = await contextoComResposta(false);
    const r = await Reconciliacao.reconciliarLocal({
      backend: ctx.backend,
      owner_id: OWNER,
      agora: TARDE,
      verificarResposta: function () { return caso.valor; }
    });
    if (caso.passa) {
      assert.equal(r.transicoes.length, 1, caso.nome);
      assert.equal(r.transicoes[0].estado_novo, "finalizing", caso.nome);
    } else {
      assert.equal(r.transicoes.length, 1, caso.nome);
      assert.equal(r.transicoes[0].estado_novo, "conflict", caso.nome);
      assert.equal(r.quarentenados.indexOf(
        "q:RESPOSTA_DIVERGENTE:resp:" + ATTEMPT
      ) !== -1, true, caso.nome);
    }
  }
});

test("N1 verificador customizado nunca substitui a verificacao interna", async function () {
  const ctx = await contextoComResposta(true);
  const r = await Reconciliacao.reconciliarLocal({
    backend: ctx.backend,
    owner_id: OWNER,
    agora: TARDE,
    verificarResposta: function () { return true; }
  });
  assert.equal(r.transicoes[0].estado_novo, "conflict");
  assert.equal(r.quarentenados.indexOf(
    "q:RESPOSTA_DIVERGENTE:resp:" + ATTEMPT
  ) !== -1, true);
});

test("N1 excecao sincrona no verificador falha fechado", async function () {
  const ctx = await contextoComResposta(false);
  const r = await Reconciliacao.reconciliarLocal({
    backend: ctx.backend,
    owner_id: OWNER,
    agora: TARDE,
    verificarResposta: function () { throw new Error("falha"); }
  });
  assert.equal(r.transicoes[0].estado_novo, "conflict");
});

/* ---------------------------------------------------------------------------
 * N4 / N5 / N6 / NOVO-4 / NOVO-6 / N8
 * ------------------------------------------------------------------------- */

test("N4 mutacao do registro apos a chamada nao entra na transacao", async function () {
  const ctx = await montar();
  const copia = Object.assign({}, ctx.registro);
  const promessa = ctx.sidecar.registrarEnvelope(copia);
  copia.envelope_json = ctx.registro.envelope_json.replace("\"manual\"", "\"pdf_import\"");
  copia.estado = "cancelled";
  await promessa;
  const salvo = ctx.backend.instantaneo().envelopes[0];
  assert.equal(salvo.envelope_json, ctx.registro.envelope_json);
  assert.equal(salvo.envelope_hash, ctx.registro.envelope_hash);
  assert.equal(salvo.estado, "pending");
});

test("N5 validarSequencia revalida a forma completa de cada evento", function () {
  const base = eventoBruto(1, {
    tipo: "envelope_criado", estado_anterior: null, estado_novo: "draft"
  });
  const casos = [
    Object.assign({}, base, { contrato: "outro" }),
    Object.assign({}, base, { registrado_em: "2026-12-13" }),
    Object.assign({}, base, { tipo: "tentativa_iniciada", estado_anterior: "draft", estado_novo: "draft", attempt_id: ATTEMPT }),
    Object.assign({}, base, { contexto: { lista: [1] } })
  ];
  for (const evento of casos) {
    assert.throws(function () {
      Journal.validarSequencia([evento]);
    }, /evento historico invalido/);
  }
});

test("N6 evento serializado/copiado/forjado nao entra no journal", async function () {
  const backend = Persistencia.criarBackendMemoria();
  const original = Journal.criarEvento({
    owner_id: OWNER,
    envelope_id: "e185bed7-4197-529a-81a2-2f5e4c304575",
    tipo: "envelope_criado",
    estado_anterior: null,
    estado_novo: "draft",
    registrado_em: AGORA
  });
  const serializado = JSON.parse(JSON.stringify(original));
  const forjado = Object.assign({}, serializado, {
    __fiscal_sidecar_v2_journal_evento__: true
  });
  for (const evento of [serializado, forjado]) {
    await assert.rejects(function () {
      return backend.transacao(["journal"], "readwrite", function (ctx) {
        Journal.anexar(ctx, evento);
      });
    }, function (erro) {
      assert.equal(erro.codigo, "EVENTO_INVALIDO");
      return true;
    });
  }
});

test("N8 criarEvento ignora seq do chamador e persistencia gera a sequencia", async function () {
  const backend = Persistencia.criarBackendMemoria();
  backend.injetar("journal", eventoBruto(50, {
    tipo: "envelope_criado", estado_anterior: null, estado_novo: "draft"
  }));
  const evento = Journal.criarEvento({
    owner_id: OWNER,
    envelope_id: "e185bed7-4197-529a-81a2-2f5e4c304575",
    tipo: "transicao",
    estado_anterior: "draft",
    estado_novo: "pending",
    seq: 999,
    registrado_em: AGORA
  });
  assert.equal(evento.seq, undefined);
  const chave = await backend.transacao(["journal"], "readwrite", function (ctx) {
    Journal.anexar(ctx, evento, function (seq) { ctx.concluir(seq); });
  });
  assert.equal(chave, 51);
});

test("NOVO-4 hash v2 cobre content e metadados; v1 legado continua verificavel", async function () {
  const ctx = await montar();
  const t = await ctx.sidecar.iniciarTentativa(OWNER, ctx.registro.envelope_id);
  await ctx.sidecar.registrarResposta(OWNER, t.tentativa.attempt_id, N.respostaCriada(payload()), {
    classificacao: "remota_confirmada",
    fencing_token: t.fencing_token,
    http_status: 200,
    codigo: "created"
  });
  const salva = ctx.backend.instantaneo().responses[0];
  assert.equal(await ctx.sidecar.verificarResposta(salva), true);
  const alteracoes = [
    { classificacao: "conflito" },
    { http_status: 500 },
    { codigo: "erro" },
    { response_json: salva.response_json + " " },
    { response_id: "bbbbbbbb-0000-4000-8000-000000000002" },
    { attempt_id: "cccccccc-0000-4000-8000-000000000003" },
    { envelope_id: "ffffffff-ffff-4fff-8fff-ffffffffffff" },
    { owner_id: OUTRO }
  ];
  for (const alteracao of alteracoes) {
    const copia = Object.assign({}, salva, alteracao);
    assert.equal(await ctx.sidecar.verificarResposta(copia), false, JSON.stringify(alteracao));
  }
  const v1 = Object.assign({}, salva, {
    contrato: Nucleo.CONTRATO_RESPOSTA_V1,
    response_profile: Nucleo.PROFILE_RESPOSTA_V1
  });
  v1.response_hash = await Canonico.sha256Texto(
    Nucleo.PREFIXO_RESPOSTA_V1 + v1.response_json
  );
  assert.equal(await ctx.sidecar.verificarResposta(v1), true);
  const downgrade = Object.assign({}, salva, {
    contrato: Nucleo.CONTRATO_RESPOSTA,
    response_profile: Nucleo.PROFILE_RESPOSTA_V1,
    classificacao: "conflito",
    http_status: 500,
    codigo: "adulterado"
  });
  downgrade.response_hash = await Canonico.sha256Texto(
    Nucleo.PREFIXO_RESPOSTA_V1 + downgrade.response_json
  );
  assert.equal(await ctx.sidecar.verificarResposta(downgrade), false);

  /* Vetor literal independente do perfil v2. */
  const fixo = {
    contrato: Nucleo.CONTRATO_RESPOSTA,
    response_id: "aaaaaaaa-0000-4000-8000-000000000001",
    owner_id: "11111111-1111-4111-8111-111111111111",
    envelope_id: "e185bed7-4197-529a-81a2-2f5e4c304575",
    attempt_id: "aaaaaaaa-0000-4000-8000-000000000001",
    attempt_seq: 1,
    fencing_token: 1,
    classificacao: "remota_confirmada",
    http_status: 200,
    codigo: "created",
    response_json: "{\"a\":1}",
    response_profile: Nucleo.PROFILE_RESPOSTA,
    response_hash: "6126e5eda2c4640109c8f64c83780be7501a830876973903d7652ed17a000447",
    persistida_em: AGORA,
    confirmada_em: null,
    prova_remota: null
  };
  assert.equal(await ctx.sidecar.verificarResposta(fixo), true);
  const fixoV2 = Object.assign({}, fixo, {
    contrato: Nucleo.CONTRATO_RESPOSTA_V2,
    response_profile: Nucleo.PROFILE_RESPOSTA_V2,
    response_hash: "39b5d66105af4e983db8bb3203889c41bbf6abacd49b86d58b487cce2c28580e"
  });
  assert.equal(await ctx.sidecar.verificarResposta(fixoV2), true);
  assert.equal(await ctx.sidecar.verificarResposta(Object.assign({}, fixo, {
    classificacao: "conflito"
  })), false);
});

test("NOVO-6 cancelar verifica hash, identidade, estado e synced", async function () {
  const valido = await montar();
  const cancelado = await valido.sidecar.cancelarEnvelope(OWNER, valido.registro.envelope_id);
  assert.equal(cancelado.estado, "cancelled");
  await assert.rejects(function () {
    return valido.sidecar.cancelarEnvelope(OWNER, valido.registro.envelope_id);
  });

  const hash = await montar();
  hash.backend.injetar("envelopes", Object.assign({}, hash.envelope, {
    envelope_json: hash.envelope.envelope_json.replace("\"manual\"", "\"pdf_import\"")
  }));
  await assert.rejects(function () {
    return hash.sidecar.cancelarEnvelope(OWNER, hash.registro.envelope_id);
  }, function (erro) {
    assert.equal(erro.codigo, "ENVELOPE_HASH_DIVERGENTE");
    return true;
  });
  assert.notEqual(hash.backend.instantaneo().envelopes[0].estado, "cancelled");
  assert.equal(hash.backend.instantaneo().quarantine.length, 1);

  const estado = await montar();
  estado.backend.injetar("envelopes", Object.assign({}, estado.envelope, {
    estado: "inventado"
  }));
  await assert.rejects(function () {
    return estado.sidecar.cancelarEnvelope(OWNER, estado.registro.envelope_id);
  }, function (erro) {
    assert.equal(erro.codigo, "ESTADO_INVALIDO");
    return true;
  });
  assert.equal(estado.backend.instantaneo().quarantine[0].tipo, "ESTADO_INVALIDO");

  const identidade = await montar();
  identidade.backend.injetar("envelopes", Object.assign({}, identidade.envelope, {
    client_id: OUTRO
  }));
  await assert.rejects(function () {
    return identidade.sidecar.cancelarEnvelope(OWNER, identidade.registro.envelope_id);
  }, function (erro) {
    assert.equal(erro.codigo, "IDENTIDADE_DIVERGENTE");
    return true;
  });
  assert.notEqual(identidade.backend.instantaneo().envelopes[0].estado, "cancelled");
  assert.equal(identidade.backend.instantaneo().quarantine.length, 1);

  const synced = await montar();
  synced.backend.injetar("envelopes", Object.assign({}, synced.envelope, {
    estado: "synced"
  }));
  await assert.rejects(function () {
    return synced.sidecar.cancelarEnvelope(OWNER, synced.registro.envelope_id);
  }, function (erro) {
    assert.equal(erro.codigo, "SYNC_SEM_PROVA");
    return true;
  });
  assert.notEqual(synced.backend.instantaneo().envelopes[0].estado, "cancelled");
});

/* ---------------------------------------------------------------------------
 * Segunda rodada: M-1 a M-5 e B-5
 * ------------------------------------------------------------------------- */

test("M-1 synced sem prova nao sobrevive a journal bloqueado", async function () {
  const ctx = await montar();
  ctx.backend.injetar("envelopes", Object.assign({}, ctx.envelope, { estado: "synced" }));
  const r = await Reconciliacao.reconciliarLocal({
    backend: ctx.backend, owner_id: OWNER, agora: TARDE
  });
  assert.equal(r.transicoes.length >= 1, true);
  assert.equal(ctx.backend.instantaneo().envelopes[0].estado, "conflict");
  assert.equal(
    ctx.backend.instantaneo().quarantine.some(function (q) { return q.tipo === "SYNCED_SEM_PROVA"; }),
    true
  );
});

test("M-2 downgrade completo v2 para v1 nao serve como prova", async function () {
  const ctx = await montar();
  const prova = await respostaComProva(ctx.envelope);
  prova.contrato = Nucleo.CONTRATO_RESPOSTA_V1;
  prova.response_profile = Nucleo.PROFILE_RESPOSTA_V1;
  prova.classificacao = "prova_remota";
  prova.response_hash = await Canonico.sha256Texto(
    Nucleo.PREFIXO_RESPOSTA_V1 + prova.response_json
  );
  assert.equal(await ctx.sidecar.verificarResposta(prova), true);
  ctx.backend.injetar("attempts", tentativaProva(ctx.envelope));
  ctx.backend.injetar("responses", prova);
  ctx.backend.injetar("envelopes", Object.assign({}, ctx.envelope, { estado: "synced" }));
  await assert.rejects(function () {
    return ctx.sidecar.lerEnvelope(OWNER, ctx.registro.envelope_id);
  }, function (erro) {
    assert.equal(erro.codigo, "SYNC_SEM_PROVA");
    return true;
  });
});

test("M-2 resposta v1 nao pode ser finalizada nem classificada", async function () {
  const ctx = await montar();
  const t = await ctx.sidecar.iniciarTentativa(OWNER, ctx.registro.envelope_id);
  await ctx.sidecar.registrarResposta(OWNER, t.tentativa.attempt_id, N.respostaCriada(payload()), {
    classificacao: "remota_confirmada", fencing_token: t.fencing_token
  });
  const salva = ctx.backend.instantaneo().responses[0];
  const v1 = Object.assign({}, salva, {
    contrato: Nucleo.CONTRATO_RESPOSTA_V1,
    response_profile: Nucleo.PROFILE_RESPOSTA_V1
  });
  v1.response_hash = await Canonico.sha256Texto(
    Nucleo.PREFIXO_RESPOSTA_V1 + v1.response_json
  );
  ctx.backend.injetar("responses", v1);
  await assert.rejects(function () {
    return ctx.sidecar.finalizarTentativa(OWNER, t.tentativa.attempt_id, {
      fencing_token: t.fencing_token
    });
  }, function (erro) {
    assert.equal(erro.codigo, "RESPOSTA_DIVERGENTE");
    return true;
  });
});

test("M-3 identidade derivada e recomposta na reabertura", async function () {
  const ctx = await montar();
  const copia = Object.assign({}, ctx.envelope);
  copia.client_id = OUTRO;
  copia.envelope_json = copia.envelope_json.replace(
    /"p_client_id":"[0-9a-f-]+"/,
    '"p_client_id":"' + OUTRO + '"'
  );
  copia.envelope_hash = await Canonico.hashEnvelope(copia.envelope_json);
  ctx.backend.injetar("envelopes", copia);
  await assert.rejects(function () {
    return ctx.sidecar.lerEnvelope(OWNER, ctx.registro.envelope_id);
  }, function (erro) {
    assert.equal(erro.codigo, "IDENTIDADE_DIVERGENTE");
    return true;
  });
});

test("M-4 escrita sem fundacao de journal e recusada", async function () {
  const ctx = await montar();
  const backend = backendComEnvelope(ctx.envelope, "pending", []);
  const sidecar = Nucleo.criarSidecarV2({
    backend: backend,
    gerarId: gerador(),
    agora: function () { return AGORA; }
  });
  await assert.rejects(function () {
    return sidecar.iniciarTentativa(OWNER, ctx.registro.envelope_id);
  }, function (erro) {
    assert.equal(erro.codigo, "JOURNAL_AUSENTE");
    return true;
  });
  assert.equal(backend.instantaneo().journal.length, 0);
  assert.equal(backend.instantaneo().envelopes[0].estado, "pending");
});

test("M-5 hash divergente nao multiplica evento em leituras repetidas", async function () {
  const ctx = await montar();
  ctx.backend.injetar("envelopes", Object.assign({}, ctx.envelope, {
    envelope_json: ctx.envelope.envelope_json.replace('"manual"', '"pdf_import"')
  }));
  for (let i = 0; i < 2; i++) {
    await assert.rejects(function () {
      return ctx.sidecar.lerEnvelope(OWNER, ctx.registro.envelope_id);
    });
  }
  const lista = await ctx.backend.transacao(["journal"], "readonly", function (c) {
    c.listar("journal", function (l) { c.concluir(l); });
  });
  const divergencias = lista.filter(function (e) { return e.tipo === "divergencia_hash"; });
  assert.equal(divergencias.length, 1);
  assert.equal(ctx.backend.instantaneo().quarantine.length, 1);
  assert.equal(ctx.backend.instantaneo().quarantine[0].ocorrencias, 2);
});

test("M-5 reconciliacao repetida nao multiplica divergencia_hash", async function () {
  const ctx = await montar();
  const corrompido = Object.assign({}, ctx.envelope, {
    envelope_json: ctx.envelope.envelope_json.replace('"manual"', '"pdf_import"')
  });
  const backend = backendComEnvelope(corrompido, "pending", []);
  await Reconciliacao.reconciliarLocal({ backend: backend, owner_id: OWNER, agora: TARDE });
  await Reconciliacao.reconciliarLocal({ backend: backend, owner_id: OWNER, agora: TARDE });
  const lista = await backend.transacao(["journal"], "readonly", function (c) {
    c.listar("journal", function (l) { c.concluir(l); });
  });
  assert.equal(lista.filter(function (e) { return e.tipo === "divergencia_hash"; }).length, 1);
  const q = backend.instantaneo().quarantine.filter(function (x) {
    return x.quarantine_id === "q:HASH_DIVERGENTE:" + ctx.registro.envelope_id;
  });
  assert.equal(q.length, 1);
  assert.equal(q[0].ocorrencias, 2);
});

test("B-5 finalizacao exige envelope_hash vinculado a tentativa", async function () {
  const ctx = await montar();
  const t = await ctx.sidecar.iniciarTentativa(OWNER, ctx.registro.envelope_id);
  await ctx.sidecar.registrarResposta(OWNER, t.tentativa.attempt_id, N.respostaCriada(payload()), {
    classificacao: "remota_confirmada", fencing_token: t.fencing_token
  });
  const env = ctx.backend.instantaneo().envelopes[0];
  ctx.backend.injetar("envelopes", Object.assign({}, env, { envelope_hash: "0".repeat(64) }));
  await assert.rejects(function () {
    return ctx.sidecar.finalizarTentativa(OWNER, t.tentativa.attempt_id, {
      fencing_token: t.fencing_token
    });
  }, function (erro) {
    assert.equal(erro.codigo, "ENVELOPE_DIVERGENTE");
    return true;
  });
  assert.equal(ctx.backend.instantaneo().envelopes[0].estado, "sending");
});

test("journal reconstruido nao e acusado de falta de cobertura", async function () {
  const ctx = await montar();
  const t = await ctx.sidecar.iniciarTentativa(OWNER, ctx.registro.envelope_id);
  await ctx.sidecar.registrarResposta(OWNER, t.tentativa.attempt_id, N.respostaCriada(payload()), {
    classificacao: "remota_confirmada", fencing_token: t.fencing_token
  });
  await ctx.sidecar.finalizarTentativa(OWNER, t.tentativa.attempt_id, {
    fencing_token: t.fencing_token
  });
  const atual = ctx.backend.instantaneo().envelopes[0];
  const backend = backendComEnvelope(atual, "finalizing", []);
  backend.injetar("attempts", ctx.backend.instantaneo().attempts[0]);
  backend.injetar("responses", ctx.backend.instantaneo().responses[0]);
  await Reconciliacao.reconciliarLocal({ backend: backend, owner_id: OWNER, agora: TARDE });
  const segunda = await Reconciliacao.reconciliarLocal({ backend: backend, owner_id: OWNER, agora: TARDE });
  assert.equal(segunda.quarentenados.indexOf("q:JOURNAL_INCONSISTENTE:" + ctx.registro.envelope_id), -1);
});

test("leitura com journal vazio ancora antes da quarentena", async function () {
  const ctx = await montar();
  const corrompido = Object.assign({}, ctx.envelope, {
    envelope_json: ctx.envelope.envelope_json.replace('"manual"', '"pdf_import"')
  });
  const backend = backendComEnvelope(corrompido, "pending", []);
  const sidecar = Nucleo.criarSidecarV2({
    backend: backend,
    gerarId: gerador(),
    agora: function () { return AGORA; }
  });
  await assert.rejects(function () {
    return sidecar.lerEnvelope(OWNER, ctx.registro.envelope_id);
  });
  const lista = await backend.transacao(["journal"], "readonly", function (c) {
    c.listar("journal", function (l) { c.concluir(l); });
  });
  assert.equal(lista[0].tipo, "recuperacao");
  assert.equal(Journal.validarSequencia(lista).estado_final, "conflict");
});

test("M-4r journal parcial com estado divergente bloqueia escrita", async function () {
  const ctx = await montar();
  const eventos = await ctx.sidecar.listarJournal(OWNER, ctx.registro.envelope_id);
  const backend = backendComEnvelope(ctx.envelope, "pending", [eventos[0]]);
  const sidecar = Nucleo.criarSidecarV2({
    backend: backend,
    gerarId: gerador(),
    agora: function () { return AGORA; }
  });
  await assert.rejects(function () {
    return sidecar.iniciarTentativa(OWNER, ctx.registro.envelope_id);
  }, function (erro) {
    assert.equal(erro.codigo, "JOURNAL_INCONSISTENTE");
    return true;
  });
  assert.equal(backend.instantaneo().envelopes[0].estado, "pending");
  assert.equal(backend.instantaneo().journal.length, 1);
});

test("M-4r escrita exige cobertura minima de eventos", async function () {
  const ctx = await montar();
  const t = await ctx.sidecar.iniciarTentativa(OWNER, ctx.registro.envelope_id);
  await ctx.sidecar.registrarResposta(OWNER, t.tentativa.attempt_id, N.respostaCriada(payload()), {
    classificacao: "remota_confirmada", fencing_token: t.fencing_token
  });
  await ctx.sidecar.finalizarTentativa(OWNER, t.tentativa.attempt_id, {
    fencing_token: t.fencing_token
  });
  const atual = ctx.backend.instantaneo().envelopes[0];
  const eventos = await ctx.sidecar.listarJournal(OWNER, ctx.registro.envelope_id);
  const semInicio = eventos.filter(function (e) { return e.tipo !== "tentativa_iniciada"; });
  const backend = backendComEnvelope(atual, "finalizing", semInicio);
  backend.injetar("attempts", ctx.backend.instantaneo().attempts[0]);
  backend.injetar("responses", ctx.backend.instantaneo().responses[0]);
  const sidecar = Nucleo.criarSidecarV2({
    backend: backend,
    gerarId: gerador(),
    agora: function () { return AGORA; }
  });
  await assert.rejects(function () {
    return sidecar.classificarTentativa(OWNER, t.tentativa.attempt_id, {
      fencing_token: t.fencing_token
    });
  }, function (erro) {
    assert.equal(erro.codigo, "JOURNAL_INCONSISTENTE");
    return true;
  });
  assert.equal(backend.instantaneo().envelopes[0].estado, "finalizing");
});

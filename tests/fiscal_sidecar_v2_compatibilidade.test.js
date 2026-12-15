"use strict";

/* A2.57.6.15 - compatibilidade historica, caminho idempotente e recuperacao.
 *
 * Matriz de leitura/prova/finalizacao/atualizacao para V3 atual, V2
 * intermediario, V1 legado e registros desconhecidos. Nenhum registro e
 * convertido, rebaixado, promovido a `synced` ou reenviado.
 */

const test = require("node:test");
const assert = require("node:assert/strict");

const FiscalNotaV3 = require("../site-fiscal/fiscal-nota-v3.js");
const Persistencia = require("../site-fiscal/fiscal-sidecar-v2-persistencia.js");
const Nucleo = require("../site-fiscal/fiscal-sidecar-v2-nucleo.js");
const Reconciliacao = require("../site-fiscal/fiscal-sidecar-v2-reconciliacao.js");
const Journal = require("../site-fiscal/fiscal-sidecar-v2-journal.js");
const Canonico = require("../site-fiscal/fiscal-envelope-canonico.js");
const N = require("./fixtures/nota-v3-sintetica.js");

const OWNER = N.OWNER_ID;
const AGORA = "2026-12-13T12:00:00.000Z";
const TARDE = "2026-12-13T12:10:00.000Z";
const LEGADO = "33333333-3333-4333-8333-333333333333";

function payload(over) {
  const r = FiscalNotaV3.adaptarNota(N.nota(), N.opcoes(over));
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

function montar(extra) {
  const backend = Persistencia.criarBackendMemoria();
  const sidecar = Nucleo.criarSidecarV2(Object.assign({
    backend: backend,
    gerarId: gerador(),
    agora: function () { return AGORA; }
  }, extra || {}));
  return { backend: backend, sidecar: sidecar };
}

async function ateFinalizing(ctx) {
  const registro = await ctx.sidecar.prepararEnvelope(entrada());
  await ctx.sidecar.registrarEnvelope(registro);
  const tentativa = await ctx.sidecar.iniciarTentativa(OWNER, registro.envelope_id);
  await ctx.sidecar.registrarResposta(OWNER, tentativa.tentativa.attempt_id, N.respostaCriada(payload()), {
    classificacao: "remota_confirmada",
    fencing_token: tentativa.fencing_token,
    http_status: 200,
    codigo: "created"
  });
  await ctx.sidecar.finalizarTentativa(OWNER, tentativa.tentativa.attempt_id, {
    fencing_token: tentativa.fencing_token
  });
  return { registro: registro, tentativa: tentativa };
}

function respostaAtual(ctx, responseId) {
  return ctx.backend.instantaneo().responses.filter(function (r) {
    return r.response_id === responseId;
  })[0];
}

function hashV2(registro) {
  return Canonico.sha256Texto(Nucleo.PREFIXO_RESPOSTA_V2 + Canonico.canonicalJson({
    attempt_id: registro.attempt_id,
    attempt_seq: registro.attempt_seq,
    classificacao: registro.classificacao,
    codigo: registro.codigo,
    contrato: registro.contrato,
    envelope_id: registro.envelope_id,
    fencing_token: registro.fencing_token,
    http_status: registro.http_status,
    owner_id: registro.owner_id,
    response_json: registro.response_json,
    response_profile: registro.response_profile
  }));
}

async function hashV1(registro) {
  return Canonico.sha256Texto(Nucleo.PREFIXO_RESPOSTA_V1 + registro.response_json);
}

async function comoV2(base) {
  const v2 = {
    contrato: Nucleo.CONTRATO_RESPOSTA_V2,
    response_id: base.response_id,
    owner_id: base.owner_id,
    envelope_id: base.envelope_id,
    attempt_id: base.attempt_id,
    attempt_seq: base.attempt_seq,
    fencing_token: base.fencing_token,
    classificacao: base.classificacao,
    http_status: base.http_status,
    codigo: base.codigo,
    response_json: base.response_json,
    response_profile: Nucleo.PROFILE_RESPOSTA_V2,
    persistida_em: base.persistida_em,
    confirmada_em: base.confirmada_em,
    prova_remota: null
  };
  v2.response_hash = await hashV2(v2);
  return v2;
}

async function comoV1(base) {
  const v1 = {
    contrato: Nucleo.CONTRATO_RESPOSTA_V1,
    response_id: base.response_id,
    owner_id: base.owner_id,
    envelope_id: base.envelope_id,
    attempt_id: base.attempt_id,
    attempt_seq: base.attempt_seq,
    fencing_token: base.fencing_token,
    classificacao: base.classificacao,
    http_status: base.http_status,
    codigo: base.codigo,
    response_json: base.response_json,
    response_profile: Nucleo.PROFILE_RESPOSTA_V1,
    persistida_em: base.persistida_em,
    confirmada_em: base.confirmada_em,
    prova_remota: null
  };
  v1.response_hash = await hashV1(v1);
  return v1;
}

/* ---------------------------------------------------------------------------
 * Matriz de compatibilidade
 * ------------------------------------------------------------------------- */

test("compatibilidade V2 atual: leitura, prova, finalizacao e classificacao", async function () {
  const ctx = montar();
  const { registro, tentativa } = await ateFinalizing(ctx);
  const atual = respostaAtual(ctx, tentativa.tentativa.attempt_id);
  assert.equal(atual.response_profile, Nucleo.PROFILE_RESPOSTA);
  assert.equal(atual.contrato, Nucleo.CONTRATO_RESPOSTA);
  assert.equal(await ctx.sidecar.verificarResposta(atual), true);
  const finalizado = await ctx.sidecar.finalizarTentativa(OWNER, tentativa.tentativa.attempt_id, {
    fencing_token: tentativa.fencing_token
  });
  assert.equal(finalizado.idempotente, true);
  const classificado = await ctx.sidecar.classificarTentativa(OWNER, tentativa.tentativa.attempt_id, {
    fencing_token: tentativa.fencing_token
  });
  assert.equal(classificado.estado, "reconciling");
  assert.equal((await ctx.sidecar.lerEnvelope(OWNER, registro.envelope_id)).estado, "reconciling");
});

test("compatibilidade V2 intermediario: le e verifica, mas nao prova/finaliza/classifica", async function () {
  const ctx = montar();
  const { registro, tentativa } = await ateFinalizing(ctx);
  const atual = respostaAtual(ctx, tentativa.tentativa.attempt_id);
  const intermediario = await comoV2(atual);
  ctx.backend.injetar("responses", intermediario);
  const lido = await ctx.sidecar.lerResposta(OWNER, tentativa.tentativa.attempt_id);
  assert.deepEqual(lido, intermediario);
  assert.equal(await ctx.sidecar.verificarResposta(lido), true);
  await assert.rejects(function () {
    return ctx.sidecar.finalizarTentativa(OWNER, tentativa.tentativa.attempt_id, {
      fencing_token: tentativa.fencing_token
    });
  }, function (erro) {
    assert.equal(erro.codigo, "RESPOSTA_DIVERGENTE");
    return true;
  });
  await assert.rejects(function () {
    return ctx.sidecar.classificarTentativa(OWNER, tentativa.tentativa.attempt_id, {
      fencing_token: tentativa.fencing_token
    });
  }, function (erro) {
    assert.equal(erro.codigo, "RESPOSTA_DIVERGENTE");
    return true;
  });
  /* Leitura nao altera o formato persistido e nao promove estado. */
  assert.deepEqual(respostaAtual(ctx, tentativa.tentativa.attempt_id), intermediario);
  assert.equal((await ctx.sidecar.lerEnvelope(OWNER, registro.envelope_id)).estado, "finalizing");
});

test("compatibilidade V1 legado: leitura preservada e proibicao de prova", async function () {
  const ctx = montar();
  const { registro, tentativa } = await ateFinalizing(ctx);
  const atual = respostaAtual(ctx, tentativa.tentativa.attempt_id);
  const legado = await comoV1(atual);
  ctx.backend.injetar("responses", legado);
  const lido = await ctx.sidecar.lerResposta(OWNER, tentativa.tentativa.attempt_id);
  assert.deepEqual(lido, legado);
  assert.equal(await ctx.sidecar.verificarResposta(lido), true);
  await assert.rejects(function () {
    return ctx.sidecar.classificarTentativa(OWNER, tentativa.tentativa.attempt_id, {
      fencing_token: tentativa.fencing_token
    });
  }, function (erro) {
    assert.equal(erro.codigo, "RESPOSTA_DIVERGENTE");
    return true;
  });
  assert.deepEqual(respostaAtual(ctx, tentativa.tentativa.attempt_id), legado);
  assert.equal((await ctx.sidecar.lerEnvelope(OWNER, registro.envelope_id)).estado, "finalizing");
});

test("compatibilidade registro desconhecido: leitura conservadora e quarentena na reconciliacao", async function () {
  const ctx = montar();
  const { registro, tentativa } = await ateFinalizing(ctx);
  const atual = respostaAtual(ctx, tentativa.tentativa.attempt_id);
  const desconhecido = Object.assign({}, atual, {
    contrato: "fiscal-sidecar-v2-resposta-v9",
    response_profile: "fiscal-sidecar-v2-resposta-v9",
    response_hash: "d".repeat(64)
  });
  ctx.backend.injetar("responses", desconhecido);
  const lido = await ctx.sidecar.lerResposta(OWNER, tentativa.tentativa.attempt_id);
  assert.deepEqual(lido, desconhecido);
  assert.equal(await ctx.sidecar.verificarResposta(lido), false);
  const resultado = await Reconciliacao.reconciliarLocal({
    backend: ctx.backend,
    owner_id: OWNER,
    agora: TARDE
  });
  assert.equal(resultado.prova_remota, false);
  assert.equal(resultado.ausencia_remota, "nao_verificada");
  assert.equal(ctx.backend.instantaneo().quarantine.some(function (q) {
    return q.tipo === "RESPOSTA_DIVERGENTE";
  }), true);
  assert.equal((await ctx.sidecar.lerEnvelope(OWNER, registro.envelope_id)).estado, "conflict");
  assert.deepEqual(respostaAtual(ctx, tentativa.tentativa.attempt_id), desconhecido);
});

test("compatibilidade envelope: schema_version desconhecida nao e aceita", async function () {
  const ctx = montar();
  const registro = await ctx.sidecar.prepararEnvelope(entrada());
  await ctx.sidecar.registrarEnvelope(registro);
  ctx.backend.injetar("envelopes", Object.assign({}, registro, {
    estado: "pending",
    schema_version: 2
  }));
  await assert.rejects(function () {
    return ctx.sidecar.lerEnvelope(OWNER, registro.envelope_id);
  }, function (erro) {
    assert.equal(erro.codigo, "SCHEMA_VERSION_INVALIDA");
    return true;
  });
});

test("compatibilidade V1: client_id historico e preservado sem recomposicao", async function () {
  const ctx = montar();
  const p = payload();
  p.p_client_id = LEGADO;
  const registro = await ctx.sidecar.prepararEnvelope(entrada({
    envelope_json: JSON.stringify(p),
    client_id: LEGADO,
    esquema_identidade: "historico_preservado"
  }));
  await ctx.sidecar.registrarEnvelope(registro);
  assert.equal(registro.client_id, LEGADO);
  assert.equal(registro.identidade_origem, "persistida");
  const lido = await ctx.sidecar.lerEnvelope(OWNER, registro.envelope_id);
  assert.equal(lido.client_id, LEGADO);
  assert.equal(lido.esquema_identidade, "historico_preservado");
  assert.equal(lido.envelope_json, registro.envelope_json);
});

test("compatibilidade: V1 pending tem motivo documentado e nunca vira draft/reenvio", function () {
  const r = Nucleo.classificarRegistroV1({
    estado: "pending",
    client_id: LEGADO,
    envelope_json: "{}"
  });
  assert.equal(r.estado_v2, "indeterminate");
  assert.equal(r.motivo, "RECUPERACAO_INTERROMPIDA");
  assert.equal(r.requer_prova, false);
  assert.equal(r.requer_revisao, true);
  assert.equal(r.mutacao, false);
  assert.equal(r.reenvio_automatico, false);
});

/* ---------------------------------------------------------------------------
 * Reconstrucao do journal e caminho idempotente
 * ------------------------------------------------------------------------- */

function backendSoEnvelope(registro, estado) {
  const backend = Persistencia.criarBackendMemoria();
  backend.injetar("envelopes", Object.assign({}, registro, { estado: estado || "pending" }));
  return backend;
}

test("reconstrucao: primeira passagem ancora journal vazio exatamente uma vez", async function () {
  const ctx = montar();
  const registro = await ctx.sidecar.prepararEnvelope(entrada());
  const backend = backendSoEnvelope(registro, "pending");
  const primeira = await Reconciliacao.reconciliarLocal({
    backend: backend, owner_id: OWNER, agora: AGORA
  });
  assert.equal(primeira.transicoes.length, 0);
  const aposPrimeira = backend.instantaneo().journal.slice();
  assert.equal(aposPrimeira[0].tipo, "recuperacao");
  assert.equal(aposPrimeira[0].contexto.journal_reconstruido, true);
  assert.equal(aposPrimeira.filter(function (e) { return e.tipo === "recuperacao"; }).length, 1);
  assert.equal(aposPrimeira.length, 2); /* ancora + evento de quarentena */
  const segunda = await Reconciliacao.reconciliarLocal({
    backend: backend, owner_id: OWNER, agora: AGORA
  });
  assert.equal(segunda.transicoes.length, 0);
  assert.equal(backend.instantaneo().journal.length, 2);
  assert.equal(backend.instantaneo().journal.filter(function (e) {
    return e.tipo === "recuperacao";
  }).length, 1);
  assert.equal(Journal.validarSequencia(backend.instantaneo().journal).estado_final, "pending");
});

test("reconstrucao: abort no meio nao deixa residuo e o retry conclui", async function () {
  const ctx = montar();
  const registro = await ctx.sidecar.prepararEnvelope(entrada());
  const backend = backendSoEnvelope(registro, "pending");
  backend.abortarNaProximaConfirmacao();
  await assert.rejects(function () {
    return Reconciliacao.reconciliarLocal({ backend: backend, owner_id: OWNER, agora: AGORA });
  }, function (erro) {
    assert.equal(erro.codigo, "TRANSACAO_ABORTADA");
    return true;
  });
  assert.equal(backend.instantaneo().journal.length, 0);
  assert.equal(backend.instantaneo().quarantine.length, 0);
  const retry = await Reconciliacao.reconciliarLocal({
    backend: backend, owner_id: OWNER, agora: AGORA
  });
  assert.equal(retry.transicoes.length, 0);
  assert.equal(backend.instantaneo().journal.length, 2);
  assert.equal(backend.instantaneo().journal[0].tipo, "recuperacao");
});

test("reconstrucao: duas passagens concorrentes nao duplicam ancora", async function () {
  const ctx = montar();
  const registro = await ctx.sidecar.prepararEnvelope(entrada());
  const backend = backendSoEnvelope(registro, "pending");
  const resultados = await Promise.allSettled([
    Reconciliacao.reconciliarLocal({ backend: backend, owner_id: OWNER, agora: AGORA }),
    Reconciliacao.reconciliarLocal({ backend: backend, owner_id: OWNER, agora: AGORA })
  ]);
  const ok = resultados.filter(function (r) { return r.status === "fulfilled"; });
  assert.ok(ok.length >= 1);
  resultados.filter(function (r) { return r.status === "rejected"; }).forEach(function (r) {
    assert.equal(r.reason.codigo, "ESTADO_INCONSISTENTE");
  });
  const eventos = backend.instantaneo().journal;
  assert.equal(eventos.filter(function (e) { return e.tipo === "recuperacao"; }).length, 1);
  assert.equal(Journal.validarSequencia(eventos).estado_final, "pending");
});

test("idempotencia: resposta confirmada e classificacao repetida preservam o primeiro resultado", async function () {
  const ctx = montar();
  const { registro, tentativa } = await ateFinalizing(ctx);
  const primeira = await ctx.sidecar.classificarTentativa(OWNER, tentativa.tentativa.attempt_id, {
    fencing_token: tentativa.fencing_token
  });
  const segunda = await ctx.sidecar.classificarTentativa(OWNER, tentativa.tentativa.attempt_id, {
    fencing_token: tentativa.fencing_token
  });
  assert.equal(segunda.idempotente, true);
  assert.equal(segunda.estado, primeira.estado);
  assert.equal(segunda.classificacao, "remota_confirmada");
  const tentativaLida = ctx.backend.instantaneo().attempts[0];
  assert.equal(tentativaLida.estado, "concluida");
  assert.equal(tentativaLida.resultado, "remota_confirmada");
  const journal = await ctx.sidecar.listarJournal(OWNER, registro.envelope_id);
  assert.equal(journal.filter(function (e) { return e.tipo === "tentativa_classificada"; }).length, 1);
});

test("idempotencia: finalizacao repetida com a mesma identidade nao duplica eventos", async function () {
  const ctx = montar();
  const { registro, tentativa } = await ateFinalizing(ctx);
  await ctx.sidecar.finalizarTentativa(OWNER, tentativa.tentativa.attempt_id, {
    fencing_token: tentativa.fencing_token
  });
  const journal = await ctx.sidecar.listarJournal(OWNER, registro.envelope_id);
  assert.equal(journal.filter(function (e) { return e.tipo === "resposta_confirmada"; }).length, 1);
  assert.equal(journal.filter(function (e) { return e.tipo === "resposta_persistida"; }).length, 1);
});

test("consistencia entre estado, evento, tentativa e resposta apos classificacao", async function () {
  const ctx = montar();
  const { registro, tentativa } = await ateFinalizing(ctx);
  const resultado = await ctx.sidecar.classificarTentativa(OWNER, tentativa.tentativa.attempt_id, {
    fencing_token: tentativa.fencing_token
  });
  const env = await ctx.sidecar.lerEnvelope(OWNER, registro.envelope_id);
  const tentativaLida = ctx.backend.instantaneo().attempts[0];
  const resposta = await ctx.sidecar.lerResposta(OWNER, tentativa.tentativa.attempt_id);
  const journal = await ctx.sidecar.listarJournal(OWNER, registro.envelope_id);
  const ultimaTransicao = journal.filter(function (e) {
    return e.tipo === "transicao";
  }).slice(-1)[0];
  assert.equal(resultado.estado, env.estado);
  assert.equal(ultimaTransicao.estado_anterior, "finalizing");
  assert.equal(ultimaTransicao.estado_novo, env.estado);
  assert.equal(tentativaLida.estado, "concluida");
  assert.equal(tentativaLida.resultado, resposta.classificacao);
  assert.equal(tentativaLida.response_id, resposta.response_id);
  assert.equal(Journal.validarSequencia(journal).estado_final, env.estado);
});

test("quarentena mantem as duas semanticas de status sem misturar origens", async function () {
  const ctx = montar();
  const registro = await ctx.sidecar.prepararEnvelope(entrada());
  await ctx.sidecar.registrarEnvelope(registro);
  /* Divergencia de hash detectada na leitura: bloqueado / leitura. */
  ctx.backend.injetar("envelopes", Object.assign({}, registro, {
    estado: "pending",
    envelope_json: registro.envelope_json.replace("\"manual\"", "\"pdf_import\"")
  }));
  await assert.rejects(function () {
    return ctx.sidecar.lerEnvelope(OWNER, registro.envelope_id);
  });
  /* Journal ausente detectado pela reconciliacao: aberto / reconciliacao. */
  const outroCtx = montar();
  const outro = await outroCtx.sidecar.prepararEnvelope(entrada());
  const backend = backendSoEnvelope(outro, "pending");
  await Reconciliacao.reconciliarLocal({ backend: backend, owner_id: OWNER, agora: AGORA });
  const qHash = ctx.backend.instantaneo().quarantine.filter(function (q) {
    return q.tipo === "HASH_DIVERGENTE";
  })[0];
  const qJournal = backend.instantaneo().quarantine.filter(function (q) {
    return q.tipo === "JOURNAL_AUSENTE";
  })[0];
  assert.equal(qHash.status, "bloqueado");
  assert.equal(qHash.origem, "leitura");
  assert.equal(qJournal.status, "aberto");
  assert.equal(qJournal.origem, "reconciliacao_local");
});

function ancoraLegada(registro, registradoEm) {
  return Object.assign({}, Journal.criarEvento({
    owner_id: OWNER,
    envelope_id: registro.envelope_id,
    tipo: "recuperacao",
    motivo: "JOURNAL_AUSENTE",
    estado_anterior: "finalizing",
    estado_novo: "finalizing",
    contexto: { journal_reconstruido: true },
    registrado_em: registradoEm
  }), { seq: 1 });
}

test("ancora legada sem attempt_seq_ate preserva compatibilidade de escrita", async function () {
  const origem = montar();
  const { registro, tentativa } = await ateFinalizing(origem);
  const inst = origem.backend.instantaneo();
  const backend = Persistencia.criarBackendMemoria();
  backend.injetar("envelopes", inst.envelopes[0]);
  backend.injetar("attempts", inst.attempts[0]);
  backend.injetar("responses", inst.responses[0]);
  backend.injetar("journal", ancoraLegada(registro, TARDE));
  const sidecar = Nucleo.criarSidecarV2({
    backend: backend,
    gerarId: gerador(),
    agora: function () { return AGORA; }
  });
  const resultado = await sidecar.classificarTentativa(OWNER, tentativa.tentativa.attempt_id, {
    fencing_token: tentativa.fencing_token
  });
  assert.equal(resultado.estado, "reconciling");
});

test("ancora legada ainda detecta evento post-ancora ausente", async function () {
  const origem = montar();
  const { registro, tentativa } = await ateFinalizing(origem);
  const inst = origem.backend.instantaneo();
  const backend = Persistencia.criarBackendMemoria();
  backend.injetar("envelopes", inst.envelopes[0]);
  backend.injetar("attempts", Object.assign({}, inst.attempts[0], {
    iniciada_em: TARDE
  }));
  backend.injetar("responses", inst.responses[0]);
  backend.injetar("journal", ancoraLegada(registro, AGORA));
  const sidecar = Nucleo.criarSidecarV2({
    backend: backend,
    gerarId: gerador(),
    agora: function () { return TARDE; }
  });
  await assert.rejects(function () {
    return sidecar.classificarTentativa(OWNER, tentativa.tentativa.attempt_id, {
      fencing_token: tentativa.fencing_token
    });
  }, function (erro) {
    assert.equal(erro.codigo, "JOURNAL_INCONSISTENTE");
    return true;
  });
  assert.equal(backend.instantaneo().envelopes[0].estado, "finalizing");
});

test("relabel de identidade_origem nao permite trocar client_id", async function () {
  const ctx = montar();
  const registro = await ctx.sidecar.prepararEnvelope(entrada());
  await ctx.sidecar.registrarEnvelope(registro);
  /* Relabel isolado nao muda identidade nem conteudo congelado. */
  ctx.backend.injetar("envelopes", Object.assign({}, registro, {
    estado: "pending",
    identidade_origem: "persistida"
  }));
  const lido = await ctx.sidecar.lerEnvelope(OWNER, registro.envelope_id);
  assert.equal(lido.client_id, registro.client_id);
  assert.equal(lido.envelope_json, registro.envelope_json);
  /* Trocar client_id sem trocar o envelope e recusado pela identidade. */
  ctx.backend.injetar("envelopes", Object.assign({}, registro, {
    estado: "pending",
    client_id: LEGADO
  }));
  await assert.rejects(function () {
    return ctx.sidecar.lerEnvelope(OWNER, registro.envelope_id);
  });
});

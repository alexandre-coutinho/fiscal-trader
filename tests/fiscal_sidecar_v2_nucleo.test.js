"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const FiscalNotaV3 = require("../site-fiscal/fiscal-nota-v3.js");
const Persistencia = require("../site-fiscal/fiscal-sidecar-v2-persistencia.js");
const Nucleo = require("../site-fiscal/fiscal-sidecar-v2-nucleo.js");
const N = require("./fixtures/nota-v3-sintetica.js");

const OWNER = N.OWNER_ID;
const AGORA = "2026-12-13T12:00:00.000Z";
const LEGADO = "33333333-3333-4333-8333-333333333333";

function payload(over) {
  const resultado = FiscalNotaV3.adaptarNota(N.nota(), N.opcoes(over));
  assert.equal(resultado.ok, true, JSON.stringify(resultado.bloqueios));
  return resultado.payload;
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
  let relogio = AGORA;
  const sidecar = Nucleo.criarSidecarV2(Object.assign({
    backend: backend,
    gerarId: gerador(),
    agora: function () { return relogio; }
  }, extra || {}));
  return {
    backend: backend,
    sidecar: sidecar,
    avancar: function (iso) { relogio = iso; }
  };
}

async function registrar(sidecar, registro) {
  const r = registro || await sidecar.prepararEnvelope(entrada());
  const resultado = await sidecar.registrarEnvelope(r);
  return { registro: r, resultado: resultado };
}

async function ateResposta(ctx) {
  const { registro } = await registrar(ctx.sidecar);
  const tentativa = await ctx.sidecar.iniciarTentativa(OWNER, registro.envelope_id);
  const resposta = N.respostaCriada(payload());
  await ctx.sidecar.registrarResposta(OWNER, tentativa.tentativa.attempt_id, resposta, {
    classificacao: "remota_confirmada",
    fencing_token: tentativa.fencing_token,
    http_status: 200,
    codigo: "created"
  });
  return { registro: registro, tentativa: tentativa, resposta: resposta };
}

test("fachada nasce sem transmissao e sem caminho para synced", function () {
  const ctx = montar();
  assert.equal(ctx.sidecar.auto_send, false);
  assert.equal(ctx.sidecar.transmissao_habilitada, false);
  assert.equal(Nucleo.AUTO_SEND, false);
  assert.equal(Nucleo.TRANSMISSAO_HABILITADA, false);
  assert.equal(Nucleo.CLASSIFICACOES_RESPOSTA.includes("prova_remota"), false);
  assert.equal(typeof ctx.sidecar.enviar, "undefined");
  assert.equal(typeof ctx.sidecar.sincronizar, "undefined");
  assert.equal(typeof ctx.sidecar.marcarSynced, "undefined");
});

test("registrarEnvelope grava draft->pending com journal e e idempotente", async function () {
  const ctx = montar();
  const { registro, resultado } = await registrar(ctx.sidecar);
  assert.equal(resultado.estado, "pending");
  assert.equal(resultado.idempotente, false);
  assert.equal(resultado.envelope_hash, registro.envelope_hash);
  const lido = await ctx.sidecar.lerEnvelope(OWNER, registro.envelope_id);
  assert.equal(lido.estado, "pending");
  assert.equal(lido.envelope_hash, registro.envelope_hash);
  const journal = await ctx.sidecar.listarJournal(OWNER, registro.envelope_id);
  assert.deepEqual(journal.map(function (e) { return e.tipo; }), ["envelope_criado", "transicao"]);
  assert.equal(journal[0].estado_novo, "draft");
  assert.equal(journal[1].estado_anterior, "draft");
  assert.equal(journal[1].estado_novo, "pending");
  const repetido = await ctx.sidecar.registrarEnvelope(registro);
  assert.equal(repetido.idempotente, true);
  assert.equal(repetido.estado, "pending");
  assert.equal((await ctx.sidecar.listarJournal(OWNER, registro.envelope_id)).length, 2);
});

test("registrarEnvelope recusa campo congelado divergente e estado nao draft", async function () {
  const ctx = montar();
  const primeiro = await ctx.sidecar.prepararEnvelope(entrada());
  await ctx.sidecar.registrarEnvelope(primeiro);
  const p = payload();
  p.p_client_id = LEGADO;
  const divergente = await ctx.sidecar.prepararEnvelope(entrada({
    envelope_json: JSON.stringify(p),
    client_id: LEGADO,
    esquema_identidade: "fiscal-v2-local-uuid"
  }));
  await assert.rejects(function () {
    return ctx.sidecar.registrarEnvelope(divergente);
  }, function (erro) {
    assert.equal(erro.codigo, "CAMPO_CONGELADO_ALTERADO");
    assert.equal(erro.campo, "client_id");
    return true;
  });
  await assert.rejects(function () {
    return ctx.sidecar.registrarEnvelope(Object.assign({}, primeiro, { estado: "pending" }));
  }, function (erro) {
    assert.equal(erro.codigo, "ENVELOPE_INVALIDO");
    return true;
  });
  const lido = await ctx.sidecar.lerEnvelope(OWNER, primeiro.envelope_id);
  assert.equal(lido.client_id, primeiro.client_id);
});

test("tentativa nasce em sending com seq, token e lease coerentes", async function () {
  const ctx = montar();
  const { registro } = await registrar(ctx.sidecar);
  const aberto = await ctx.sidecar.abrirParaEnvio(OWNER, registro.envelope_id);
  assert.equal(aberto.envelope.idempotente === undefined, true);
  assert.equal(aberto.envelope.estado, "pending");
  const tentativa = await ctx.sidecar.iniciarTentativa(OWNER, registro.envelope_id);
  assert.equal(tentativa.tentativa.attempt_seq, 1);
  assert.equal(tentativa.fencing_token, 1);
  assert.equal(tentativa.tentativa.estado, "aberta");
  assert.equal(tentativa.tentativa.client_id, registro.client_id);
  assert.equal(tentativa.lease.attempt_id, tentativa.tentativa.attempt_id);
  assert.equal(tentativa.lease.expira_em, "2026-12-13T12:05:00.000Z");
  const lido = await ctx.sidecar.lerEnvelope(OWNER, registro.envelope_id);
  assert.equal(lido.estado, "sending");
  const journal = await ctx.sidecar.listarJournal(OWNER, registro.envelope_id);
  assert.deepEqual(journal.map(function (e) { return e.tipo; }), [
    "envelope_criado", "transicao", "transicao", "tentativa_iniciada"
  ]);
  assert.equal(journal[3].fencing_token, 1);
});

test("contadores de seq e token nao avancam com journal divergente", async function () {
  const ctx = montar();
  const { registro } = await registrar(ctx.sidecar);
  const primeira = await ctx.sidecar.iniciarTentativa(OWNER, registro.envelope_id);
  /* Dublê de teste: simula envelope devolvido a pending sem reconciliar o
     journal. A escrita deve ser recusada pela fundação inconsistente. */
  ctx.backend.injetar("envelopes", Object.assign({}, registro, { estado: "pending" }));
  await assert.rejects(function () {
    return ctx.sidecar.iniciarTentativa(OWNER, registro.envelope_id);
  }, function (erro) {
    assert.equal(erro.codigo, "JOURNAL_INCONSISTENTE");
    return true;
  });
  assert.equal(primeira.tentativa.attempt_seq, 1);
  assert.equal(primeira.fencing_token, 1);
  const lista = await ctx.sidecar.listarTentativas(OWNER, registro.envelope_id);
  assert.deepEqual(lista.map(function (t) { return t.attempt_seq; }), [1]);
});

test("resposta e persistida antes de finalizar e finalizacao e idempotente", async function () {
  const ctx = montar();
  const { registro, tentativa, resposta } = await ateResposta(ctx);
  const persistida = await ctx.sidecar.lerResposta(OWNER, tentativa.tentativa.attempt_id);
  assert.equal(persistida.confirmada_em, null);
  assert.equal(persistida.response_profile, Nucleo.PROFILE_RESPOSTA);
  assert.equal(await ctx.sidecar.verificarResposta(persistida), true);
  assert.equal(persistida.attempt_id, tentativa.tentativa.attempt_id);
  /* Uma tentativa, uma resposta: repetir a mesma gravacao e idempotente. */
  const repetida = await ctx.sidecar.registrarResposta(
    OWNER,
    tentativa.tentativa.attempt_id,
    resposta,
    {
      classificacao: "remota_confirmada",
      fencing_token: tentativa.fencing_token,
      http_status: 200,
      codigo: "created"
    }
  );
  assert.equal(repetida.idempotente, true);
  assert.equal(repetida.response_hash, persistida.response_hash);
  /* Conteudo diferente nao substitui a resposta persistida. */
  await assert.rejects(function () {
    return ctx.sidecar.registrarResposta(OWNER, tentativa.tentativa.attempt_id, { status: "outro" }, {
      classificacao: "remota_confirmada",
      fencing_token: tentativa.fencing_token
    });
  }, function (erro) {
    assert.equal(erro.codigo, "RESPOSTA_DIVERGENTE");
    return true;
  });
  assert.equal((await ctx.sidecar.listarJournal(OWNER, registro.envelope_id)).filter(function (e) {
    return e.tipo === "resposta_persistida";
  }).length, 1);
  const finalizado = await ctx.sidecar.finalizarTentativa(
    OWNER,
    tentativa.tentativa.attempt_id,
    { fencing_token: tentativa.fencing_token }
  );
  assert.equal(finalizado.estado, "finalizing");
  const confirmada = await ctx.sidecar.lerResposta(OWNER, tentativa.tentativa.attempt_id);
  assert.equal(confirmada.confirmada_em, AGORA);
  const repetido = await ctx.sidecar.finalizarTentativa(
    OWNER,
    tentativa.tentativa.attempt_id,
    { fencing_token: tentativa.fencing_token }
  );
  assert.equal(repetido.idempotente, true);
  assert.equal(repetido.estado, "finalizing");
  assert.equal((await ctx.sidecar.lerEnvelope(OWNER, registro.envelope_id)).estado, "finalizing");
});

test("registrarResposta exige token valido e classificacao local", async function () {
  const ctx = montar();
  const { registro } = await registrar(ctx.sidecar);
  const tentativa = await ctx.sidecar.iniciarTentativa(OWNER, registro.envelope_id);
  const resposta = N.respostaCriada(payload());
  await assert.rejects(function () {
    return ctx.sidecar.registrarResposta(OWNER, tentativa.tentativa.attempt_id, resposta, {
      classificacao: "remota_confirmada",
      fencing_token: 99
    });
  }, function (erro) {
    assert.equal(erro.codigo, "FENCING_INVALIDO");
    return true;
  });
  await assert.rejects(function () {
    return ctx.sidecar.registrarResposta(OWNER, tentativa.tentativa.attempt_id, resposta, {
      classificacao: "prova_remota",
      fencing_token: tentativa.fencing_token
    });
  }, function (erro) {
    assert.equal(erro.codigo, "PROVA_REMOTA_INDISPONIVEL");
    return true;
  });
  await assert.rejects(function () {
    return ctx.sidecar.registrarResposta(OWNER, tentativa.tentativa.attempt_id, resposta, {
      classificacao: "sucesso",
      fencing_token: tentativa.fencing_token
    });
  }, function (erro) {
    assert.equal(erro.codigo, "CLASSIFICACAO_INVALIDA");
    return true;
  });
  assert.equal((await ctx.sidecar.listarTentativas(OWNER, registro.envelope_id)).length, 1);
});

test("classificacao local nunca produz synced", async function () {
  const ctx = montar();
  const { tentativa } = await ateResposta(ctx);
  await ctx.sidecar.finalizarTentativa(OWNER, tentativa.tentativa.attempt_id, {
    fencing_token: tentativa.fencing_token
  });
  const resultado = await ctx.sidecar.classificarTentativa(
    OWNER,
    tentativa.tentativa.attempt_id,
    { fencing_token: tentativa.fencing_token }
  );
  assert.equal(resultado.estado, "reconciling");
  assert.equal(resultado.classificacao, "remota_confirmada");
  const lista = await ctx.sidecar.listarEnvelopes(OWNER);
  assert.equal(lista[0].estado, "reconciling");
});

test("classificarTentativa mapeia rejeicao, conflito e desconhecido", async function () {
  const casos = [
    ["rejeicao_definitiva", "rejected"],
    ["conflito", "conflict"],
    ["desconhecida", "indeterminate"]
  ];
  for (const caso of casos) {
    const ctx = montar();
    const { registro } = await registrar(ctx.sidecar);
    const tentativa = await ctx.sidecar.iniciarTentativa(OWNER, registro.envelope_id);
    await ctx.sidecar.registrarResposta(OWNER, tentativa.tentativa.attempt_id, { status: "x" }, {
      classificacao: caso[0],
      fencing_token: tentativa.fencing_token
    });
    await ctx.sidecar.finalizarTentativa(OWNER, tentativa.tentativa.attempt_id, {
      fencing_token: tentativa.fencing_token
    });
    const resultado = await ctx.sidecar.classificarTentativa(
      OWNER,
      tentativa.tentativa.attempt_id,
      { fencing_token: tentativa.fencing_token }
    );
    assert.equal(resultado.estado, caso[1], caso[0]);
    assert.equal((await ctx.sidecar.lerEnvelope(OWNER, registro.envelope_id)).estado, caso[1]);
  }
});

test("reconciliacao de sending sem resposta vira indeterminada, nunca replay", async function () {
  const ctx = montar();
  const { registro } = await registrar(ctx.sidecar);
  const tentativa = await ctx.sidecar.iniciarTentativa(OWNER, registro.envelope_id);
  ctx.avancar("2026-12-13T12:10:00.000Z");
  const resultado = await ctx.sidecar.reconciliar(OWNER);
  assert.equal(resultado.prova_remota, false);
  assert.equal(resultado.ausencia_remota, "nao_verificada");
  assert.equal(resultado.transicoes.length, 1);
  assert.equal(resultado.transicoes[0].estado_anterior, "sending");
  assert.equal(resultado.transicoes[0].estado_novo, "indeterminate");
  assert.equal(resultado.transicoes[0].motivo, "LEASE_EXPIRADA");
  assert.equal((await ctx.sidecar.lerEnvelope(OWNER, registro.envelope_id)).estado, "indeterminate");
  const tentativas = await ctx.sidecar.listarTentativas(OWNER, registro.envelope_id);
  assert.equal(tentativas[0].estado, "interrompida");
  assert.equal(tentativas[0].resultado, "indeterminado");
  assert.equal(tentativas[0].attempt_id, tentativa.tentativa.attempt_id);
});

test("reconciliacao encontra resposta persistida e retoma para finalizing", async function () {
  const ctx = montar();
  const { registro, tentativa } = await ateResposta(ctx);
  ctx.avancar("2026-12-13T12:10:00.000Z");
  const resultado = await ctx.sidecar.reconciliar(OWNER);
  assert.equal(resultado.transicoes.length, 1);
  assert.equal(resultado.transicoes[0].estado_novo, "finalizing");
  const resposta = await ctx.sidecar.lerResposta(OWNER, tentativa.tentativa.attempt_id);
  assert.equal(resposta.confirmada_em, "2026-12-13T12:10:00.000Z");
  assert.equal((await ctx.sidecar.lerEnvelope(OWNER, registro.envelope_id)).estado, "finalizing");
});

test("cancelamento so antes da tentativa e motivo restrito", async function () {
  const ctx = montar();
  const { registro } = await registrar(ctx.sidecar);
  await assert.rejects(function () {
    return ctx.sidecar.cancelarEnvelope(OWNER, registro.envelope_id, "motivo-qualquer");
  }, function (erro) {
    assert.equal(erro.codigo, "MOTIVO_INVALIDO");
    return true;
  });
  const cancelado = await ctx.sidecar.cancelarEnvelope(OWNER, registro.envelope_id, "DESISTENCIA_LOCAL");
  assert.equal(cancelado.estado, "cancelled");
  const outro = montar();
  const segundo = await outro.sidecar.prepararEnvelope(entrada());
  await outro.sidecar.registrarEnvelope(segundo);
  await outro.sidecar.iniciarTentativa(OWNER, segundo.envelope_id);
  await assert.rejects(function () {
    return outro.sidecar.cancelarEnvelope(OWNER, segundo.envelope_id, "CANCELAMENTO_LOCAL");
  }, function (erro) {
    assert.equal(erro.codigo, "TRANSICAO_PROIBIDA");
    return true;
  });
});

test("leitura de envelope adulterado bloqueia, quarentena e nunca recalcula hash", async function () {
  const ctx = montar();
  const { registro } = await registrar(ctx.sidecar);
  const adulterado = Object.assign({}, registro, {
    estado: "pending",
    envelope_json: registro.envelope_json.replace("\"manual\"", "\"pdf_import\"")
  });
  ctx.backend.injetar("envelopes", adulterado);
  await assert.rejects(function () {
    return ctx.sidecar.lerEnvelope(OWNER, registro.envelope_id);
  }, function (erro) {
    assert.equal(erro.codigo, "ENVELOPE_HASH_DIVERGENTE");
    return true;
  });
  const quarentena = await ctx.sidecar.listarQuarentena(OWNER);
  assert.equal(quarentena.length, 1);
  assert.equal(quarentena[0].tipo, "HASH_DIVERGENTE");
  assert.equal(quarentena[0].status, "bloqueado");
  assert.equal(ctx.backend.instantaneo().envelopes[0].estado, "conflict");
  assert.equal(ctx.backend.instantaneo().envelopes[0].envelope_hash, registro.envelope_hash);
});

test("isolamento por owner vale para leitura e operacao", async function () {
  const ctx = montar();
  const { registro } = await registrar(ctx.sidecar);
  const outro = "99999999-9999-4999-8999-999999999999";
  await assert.rejects(function () {
    return ctx.sidecar.lerEnvelope(outro, registro.envelope_id);
  }, function (erro) {
    assert.equal(erro.codigo, "ENVELOPE_NAO_PERTENCE");
    return true;
  });
});

test("classificarRegistroV1 nunca promove synced nem reenvia", function () {
  const base = {
    client_id: "6a48ee0c-bf75-5272-99ee-b6929184be5c",
    envelope_json: "{}"
  };
  const synced = Nucleo.classificarRegistroV1(Object.assign({ estado: "synced" }, base));
  assert.equal(synced.estado_v2, "indeterminate");
  assert.equal(synced.requer_prova, true);
  assert.equal(synced.auto_send, false);
  assert.equal(synced.reenvio_automatico, false);
  assert.equal(synced.confiar_em_synced, false);
  const pending = Nucleo.classificarRegistroV1(Object.assign({ estado: "pending" }, base));
  assert.equal(pending.estado_v2, "indeterminate");
  const local = Nucleo.classificarRegistroV1(Object.assign({ estado: "local" }, base));
  assert.equal(local.estado_v2, "draft");
  assert.equal(local.auto_send, false);
  const conflito = Nucleo.classificarRegistroV1(Object.assign({ estado: "conflict" }, base));
  assert.equal(conflito.estado_v2, "conflict");
  assert.equal(conflito.requer_prova, true);
  const semIdentidade = Nucleo.classificarRegistroV1({ estado: "pending", envelope_json: "{}" });
  assert.equal(semIdentidade.quarentena, true);
  assert.equal(semIdentidade.codigo, "IDENTIDADE_AUSENTE");
  const semEnvelope = Nucleo.classificarRegistroV1({ estado: "pending", client_id: base.client_id });
  assert.equal(semEnvelope.quarentena, true);
  assert.equal(semEnvelope.codigo, "ENVELOPE_AUSENTE");
  const desconhecido = Nucleo.classificarRegistroV1(Object.assign({ estado: "remote" }, base));
  assert.equal(desconhecido.quarentena, true);
  assert.equal(desconhecido.codigo, "ESTADO_V1_DESCONHECIDO");
  assert.equal(Object.isFrozen(synced), true);
});

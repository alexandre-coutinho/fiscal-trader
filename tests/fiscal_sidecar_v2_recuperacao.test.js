"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const FiscalNotaV3 = require("../site-fiscal/fiscal-nota-v3.js");
const Persistencia = require("../site-fiscal/fiscal-sidecar-v2-persistencia.js");
const Nucleo = require("../site-fiscal/fiscal-sidecar-v2-nucleo.js");
const N = require("./fixtures/nota-v3-sintetica.js");

const OWNER = N.OWNER_ID;
const AGORA = "2026-12-13T12:00:00.000Z";
const TARDE = "2026-12-13T12:10:00.000Z";

function payload() {
  const resultado = FiscalNotaV3.adaptarNota(N.nota(), N.opcoes());
  assert.equal(resultado.ok, true, JSON.stringify(resultado.bloqueios));
  return resultado.payload;
}

function entrada() {
  return {
    owner_id: OWNER,
    local_id: "nota-sintetica-1",
    note_version: 1,
    esquema_identidade: "fiscal-v3-client",
    envelope_json: JSON.stringify(payload()),
    source_json: JSON.stringify(N.nota()),
    supersedes_id: null
  };
}

function gerador() {
  let n = 0;
  return function () {
    n += 1;
    return "aaaaaaaa-0000-4000-8000-" + String(n).padStart(12, "0");
  };
}

function montar() {
  const backend = Persistencia.criarBackendMemoria();
  let relogio = AGORA;
  const sidecar = Nucleo.criarSidecarV2({
    backend: backend,
    gerarId: gerador(),
    agora: function () { return relogio; }
  });
  return {
    backend: backend,
    sidecar: sidecar,
    avancar: function (iso) { relogio = iso; }
  };
}

async function registrar(sidecar) {
  const registro = await sidecar.prepararEnvelope(entrada());
  await sidecar.registrarEnvelope(registro);
  return registro;
}

test("falha ao gravar resposta deixa sending e nenhuma resposta", async function () {
  const ctx = montar();
  const registro = await registrar(ctx.sidecar);
  const tentativa = await ctx.sidecar.iniciarTentativa(OWNER, registro.envelope_id);
  ctx.backend.falharNaProximaEscrita(new Error("falha de disco"));
  await assert.rejects(function () {
    return ctx.sidecar.registrarResposta(OWNER, tentativa.tentativa.attempt_id, N.respostaCriada(payload()), {
      classificacao: "remota_confirmada",
      fencing_token: tentativa.fencing_token
    });
  }, function (erro) {
    assert.equal(erro.codigo, "TRANSACAO_FALHOU");
    return true;
  });
  assert.equal(ctx.backend.instantaneo().responses.length, 0);
  assert.equal((await ctx.sidecar.lerEnvelope(OWNER, registro.envelope_id)).estado, "sending");
  ctx.avancar(TARDE);
  const resultado = await ctx.sidecar.reconciliar(OWNER);
  assert.equal(resultado.transicoes[0].estado_novo, "indeterminate");
  assert.equal(resultado.transicoes[0].motivo, "LEASE_EXPIRADA");
  assert.equal(ctx.backend.instantaneo().responses.length, 0);
});

test("falha ao finalizar preserva resposta e retry nao cria outra", async function () {
  const ctx = montar();
  const registro = await registrar(ctx.sidecar);
  const tentativa = await ctx.sidecar.iniciarTentativa(OWNER, registro.envelope_id);
  const resposta = N.respostaCriada(payload());
  await ctx.sidecar.registrarResposta(OWNER, tentativa.tentativa.attempt_id, resposta, {
    classificacao: "remota_confirmada",
    fencing_token: tentativa.fencing_token,
    http_status: 200
  });
  const antes = ctx.backend.instantaneo().responses[0];
  ctx.backend.falharNaProximaEscrita(new Error("falha ao confirmar"));
  await assert.rejects(function () {
    return ctx.sidecar.finalizarTentativa(OWNER, tentativa.tentativa.attempt_id, {
      fencing_token: tentativa.fencing_token
    });
  });
  assert.equal((await ctx.sidecar.lerEnvelope(OWNER, registro.envelope_id)).estado, "sending");
  const depoisDaFalha = ctx.backend.instantaneo().responses[0];
  assert.equal(depoisDaFalha.response_id, antes.response_id);
  assert.equal(depoisDaFalha.response_hash, antes.response_hash);
  assert.equal(depoisDaFalha.confirmada_em, null);
  const finalizado = await ctx.sidecar.finalizarTentativa(OWNER, tentativa.tentativa.attempt_id, {
    fencing_token: tentativa.fencing_token
  });
  assert.equal(finalizado.estado, "finalizing");
  assert.equal(finalizado.response_id, antes.response_id);
  const responses = ctx.backend.instantaneo().responses;
  assert.equal(responses.length, 1);
  assert.equal(responses[0].response_hash, antes.response_hash);
  const journal = await ctx.sidecar.listarJournal(OWNER, registro.envelope_id);
  assert.equal(journal.filter(function (e) { return e.tipo === "resposta_persistida"; }).length, 1);
  assert.equal(journal.filter(function (e) { return e.tipo === "resposta_confirmada"; }).length, 1);
});

test("registrarEnvelope e atomico: abort nao deixa envelope nem evento", async function () {
  const ctx = montar();
  const registro = await ctx.sidecar.prepararEnvelope(entrada());
  ctx.backend.abortarNaProximaConfirmacao();
  await assert.rejects(function () {
    return ctx.sidecar.registrarEnvelope(registro);
  }, function (erro) {
    assert.equal(erro.codigo, "TRANSACAO_ABORTADA");
    return true;
  });
  assert.equal(ctx.backend.instantaneo().envelopes.length, 0);
  assert.equal(ctx.backend.instantaneo().journal.length, 0);
});

test("iniciarTentativa abortada nao consome seq nem token", async function () {
  const ctx = montar();
  const registro = await registrar(ctx.sidecar);
  ctx.backend.abortarNaProximaConfirmacao();
  await assert.rejects(function () {
    return ctx.sidecar.iniciarTentativa(OWNER, registro.envelope_id);
  }, function (erro) {
    assert.equal(erro.codigo, "TRANSACAO_ABORTADA");
    return true;
  });
  assert.equal(ctx.backend.instantaneo().attempts.length, 0);
  /* O abort nao pode persistir cursor de seq/token. O watermark de relogio
     pode existir (foi observado por transacao anterior confirmada). */
  assert.equal(ctx.backend.instantaneo().meta.filter(function (m) {
    return String(m.key).indexOf("seq:") === 0;
  }).length, 0);
  assert.equal((await ctx.sidecar.lerEnvelope(OWNER, registro.envelope_id)).estado, "pending");
  const tentativa = await ctx.sidecar.iniciarTentativa(OWNER, registro.envelope_id);
  assert.equal(tentativa.tentativa.attempt_seq, 1);
  assert.equal(tentativa.fencing_token, 1);
});

test("abrirParaEnvio detecta envelope adulterado antes da tentativa", async function () {
  const ctx = montar();
  const registro = await registrar(ctx.sidecar);
  ctx.backend.injetar("envelopes", Object.assign({}, registro, {
    estado: "pending",
    envelope_json: registro.envelope_json.replace("\"Clear\"", "\"Outra\"")
  }));
  await assert.rejects(function () {
    return ctx.sidecar.abrirParaEnvio(OWNER, registro.envelope_id);
  }, function (erro) {
    assert.equal(erro.codigo, "ENVELOPE_HASH_DIVERGENTE");
    return true;
  });
  assert.equal(ctx.backend.instantaneo().attempts.length, 0);
  assert.equal(ctx.backend.instantaneo().quarantine.length, 1);
});

test("finalizar sem resposta e recusado sem mudar estado", async function () {
  const ctx = montar();
  const registro = await registrar(ctx.sidecar);
  const tentativa = await ctx.sidecar.iniciarTentativa(OWNER, registro.envelope_id);
  await assert.rejects(function () {
    return ctx.sidecar.finalizarTentativa(OWNER, tentativa.tentativa.attempt_id, {
      fencing_token: tentativa.fencing_token
    });
  }, function (erro) {
    assert.equal(erro.codigo, "RESPOSTA_AUSENTE");
    return true;
  });
  assert.equal((await ctx.sidecar.lerEnvelope(OWNER, registro.envelope_id)).estado, "sending");
});

test("identificadores inexistentes e de outro owner sao recusados", async function () {
  const ctx = montar();
  const registro = await registrar(ctx.sidecar);
  const outro = "99999999-9999-4999-8999-999999999999";
  await assert.rejects(function () {
    return ctx.sidecar.lerTentativa(OWNER, "dddddddd-0000-4000-8000-000000000001");
  }, function (erro) {
    assert.equal(erro.codigo, "TENTATIVA_NAO_ENCONTRADA");
    return true;
  });
  await assert.rejects(function () {
    return ctx.sidecar.lerResposta(OWNER, "dddddddd-0000-4000-8000-000000000001");
  }, function (erro) {
    assert.equal(erro.codigo, "RESPOSTA_NAO_ENCONTRADA");
    return true;
  });
  await assert.rejects(function () {
    return ctx.sidecar.abrirParaEnvio(outro, registro.envelope_id);
  }, function (erro) {
    assert.equal(erro.codigo, "ENVELOPE_NAO_PERTENCE");
    return true;
  });
  await assert.rejects(function () {
    return ctx.sidecar.lerEnvelope(OWNER, "dddddddd-0000-4000-8000-000000000001");
  }, function (erro) {
    assert.equal(erro.codigo, "ENVELOPE_NAO_ENCONTRADO");
    return true;
  });
});

test("fechar e idempotente no backend de teste", async function () {
  const ctx = montar();
  await ctx.sidecar.fechar();
  await ctx.sidecar.fechar();
  const registro = await ctx.sidecar.prepararEnvelope(entrada());
  const resultado = await ctx.sidecar.registrarEnvelope(registro);
  assert.equal(resultado.estado, "pending");
  assert.equal((await ctx.sidecar.lerEnvelope(OWNER, registro.envelope_id)).estado, "pending");
});

test("tentativa expirada nunca e tratada como replay", async function () {
  const ctx = montar();
  const registro = await registrar(ctx.sidecar);
  const tentativa = await ctx.sidecar.iniciarTentativa(OWNER, registro.envelope_id);
  ctx.avancar(TARDE);
  await assert.rejects(function () {
    return ctx.sidecar.registrarResposta(OWNER, tentativa.tentativa.attempt_id, { status: "created" }, {
      classificacao: "remota_confirmada",
      fencing_token: tentativa.fencing_token
    });
  }, function (erro) {
    assert.equal(erro.codigo, "LEASE_EXPIRADA");
    return true;
  });
  assert.equal(ctx.backend.instantaneo().responses.length, 0);
});

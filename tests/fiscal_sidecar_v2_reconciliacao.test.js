"use strict";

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
const OUTRO = "99999999-9999-4999-8999-999999999999";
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

async function montar() {
  const backend = Persistencia.criarBackendMemoria();
  const sidecar = Nucleo.criarSidecarV2({
    backend: backend,
    gerarId: gerador(),
    agora: function () { return AGORA; }
  });
  const registro = await sidecar.prepararEnvelope(entrada());
  await sidecar.registrarEnvelope(registro);
  return { backend: backend, sidecar: sidecar, registro: registro };
}

function reconciliar(backend, extra) {
  return Reconciliacao.reconciliarLocal(Object.assign({
    backend: backend,
    owner_id: OWNER,
    agora: TARDE
  }, extra || {}));
}

function tentativaFalsa(over) {
  return Object.assign({
    contrato: "fiscal-sidecar-v2-tentativa-v1",
    attempt_id: "bbbbbbbb-0000-4000-8000-000000000001",
    owner_id: OWNER,
    envelope_id: "e185bed7-4197-529a-81a2-2f5e4c304575",
    client_id: "6a48ee0c-bf75-5272-99ee-b6929184be5c",
    note_version: 1,
    envelope_hash: "0".repeat(64),
    attempt_seq: 1,
    fencing_token: 1,
    estado: "aberta",
    lease: {
      lease_id: "cccccccc-0000-4000-8000-000000000002",
      owner_id: OWNER,
      envelope_id: "e185bed7-4197-529a-81a2-2f5e4c304575",
      attempt_id: "bbbbbbbb-0000-4000-8000-000000000001",
      fencing_token: 1,
      adquirida_em: AGORA,
      duracao_ms: 60000,
      expira_em: "2026-12-13T12:01:00.000Z"
    },
    iniciada_em: AGORA,
    fim_em: null,
    resultado: null,
    response_id: null,
    motivo: null
  }, over || {});
}

test("reconciliacao vazia nao prova ausencia remota", async function () {
  const backend = Persistencia.criarBackendMemoria();
  const resultado = await reconciliar(backend);
  assert.equal(resultado.contrato, "fiscal-sidecar-v2-reconciliacao-v1");
  assert.equal(resultado.prova_remota, false);
  assert.equal(resultado.ausencia_remota, "nao_verificada");
  assert.deepEqual(resultado.transicoes, []);
  assert.deepEqual(resultado.quarentenados, []);
  assert.equal(resultado.resumo.envelopes, 0);
  assert.equal(Object.isFrozen(resultado), true);
});

test("reconciliacao valida exige owner e relogio", async function () {
  const backend = Persistencia.criarBackendMemoria();
  await assert.rejects(function () {
    return Reconciliacao.reconciliarLocal({ backend: backend, owner_id: "x" });
  }, function (erro) {
    assert.equal(erro.codigo, "OWNER_INVALIDO");
    return true;
  });
  await assert.rejects(function () {
    return Reconciliacao.reconciliarLocal({
      backend: backend, owner_id: OWNER, agora: "ontem"
    });
  }, function (erro) {
    assert.equal(erro.codigo, "RELOGIO_INVALIDO");
    return true;
  });
  await assert.rejects(function () {
    return Reconciliacao.reconciliarLocal({ owner_id: OWNER });
  }, function (erro) {
    assert.equal(erro.codigo, "BACKEND_INVALIDO");
    return true;
  });
});

test("envelope integro e pendente nao sofre acao", async function () {
  const ctx = await montar();
  const resultado = await reconciliar(ctx.backend);
  assert.equal(resultado.resumo.envelopes, 1);
  assert.equal(resultado.transicoes.length, 0);
  assert.equal(resultado.quarentenados.length, 0);
  assert.equal(resultado.resumo.divergentes, 0);
});

test("hash divergente bloqueia, quarentena e nao recalcula", async function () {
  const ctx = await montar();
  const adulterado = Object.assign({}, ctx.registro, {
    estado: "pending",
    envelope_json: ctx.registro.envelope_json.replace("\"manual\"", "\"pdf_import\"")
  });
  ctx.backend.injetar("envelopes", adulterado);
  const resultado = await reconciliar(ctx.backend);
  assert.equal(resultado.resumo.divergentes, 1);
  assert.equal(resultado.transicoes.length, 1);
  assert.equal(resultado.transicoes[0].estado_novo, "conflict");
  assert.equal(resultado.transicoes[0].motivo, "HASH_DIVERGENTE");
  assert.equal(resultado.quarentenados.length, 1);
  const q = ctx.backend.instantaneo().quarantine[0];
  assert.equal(q.tipo, "HASH_DIVERGENTE");
  assert.equal(q.status, "bloqueado");
  assert.equal(q.origem, "reconciliacao_local");
  assert.match(q.hash_conteudo, /^[0-9a-f]{64}$/);
  const lido = ctx.backend.instantaneo().envelopes[0];
  assert.equal(lido.estado, "conflict");
  assert.equal(lido.envelope_hash, ctx.registro.envelope_hash);
  const eventos = await ctx.sidecar.listarJournal(OWNER, ctx.registro.envelope_id);
  assert.equal(eventos[eventos.length - 1].tipo, "transicao");
  assert.equal(eventos[eventos.length - 1].motivo, "HASH_DIVERGENTE");
});

test("synced sem prova persistida regride para conflict", async function () {
  const ctx = await montar();
  const tentativaId = "aaaaaaaa-0000-4000-8000-000000000001";
  ctx.backend.injetar("journal", Object.assign({}, Journal.criarEvento({
    owner_id: OWNER,
    envelope_id: ctx.registro.envelope_id,
    tipo: "transicao",
    estado_anterior: "pending",
    estado_novo: "sending",
    attempt_id: tentativaId,
    attempt_seq: 1,
    fencing_token: 1,
    registrado_em: AGORA
  }), { seq: 3 }));
  ctx.backend.injetar("journal", Object.assign({}, Journal.criarEvento({
    owner_id: OWNER,
    envelope_id: ctx.registro.envelope_id,
    tipo: "transicao",
    estado_anterior: "sending",
    estado_novo: "finalizing",
    response_id: tentativaId,
    registrado_em: AGORA
  }), { seq: 4 }));
  ctx.backend.injetar("journal", {
    seq: 5,
    contrato: Journal.CONTRATO,
    owner_id: OWNER,
    envelope_id: ctx.registro.envelope_id,
    tipo: "transicao",
    estado_anterior: "finalizing",
    estado_novo: "synced",
    motivo: null,
    attempt_id: null,
    attempt_seq: null,
    response_id: null,
    fencing_token: null,
    registrado_em: AGORA,
    contexto: {}
  });
  ctx.backend.injetar("envelopes", Object.assign({}, ctx.registro, { estado: "synced" }));
  const resultado = await reconciliar(ctx.backend);
  assert.equal(resultado.transicoes.length, 1);
  assert.equal(resultado.transicoes[0].estado_anterior, "synced");
  assert.equal(resultado.transicoes[0].estado_novo, "conflict");
  assert.equal(resultado.transicoes[0].motivo, "SYNC_SEM_PROVA");
  assert.equal(resultado.quarentenados.length, 1);
  assert.equal(ctx.backend.instantaneo().quarantine[0].tipo, "SYNCED_SEM_PROVA");
  assert.equal(ctx.backend.instantaneo().envelopes[0].estado, "conflict");
});

test("finalizing sem resposta vai para quarentena e indeterminate", async function () {
  const ctx = await montar();
  const tentativaId = "aaaaaaaa-0000-4000-8000-000000000001";
  ctx.backend.injetar("journal", Object.assign({}, Journal.criarEvento({
    owner_id: OWNER,
    envelope_id: ctx.registro.envelope_id,
    tipo: "transicao",
    estado_anterior: "pending",
    estado_novo: "sending",
    attempt_id: tentativaId,
    attempt_seq: 1,
    fencing_token: 1,
    registrado_em: AGORA
  }), { seq: 3 }));
  ctx.backend.injetar("journal", Object.assign({}, Journal.criarEvento({
    owner_id: OWNER,
    envelope_id: ctx.registro.envelope_id,
    tipo: "transicao",
    estado_anterior: "sending",
    estado_novo: "finalizing",
    response_id: tentativaId,
    registrado_em: AGORA
  }), { seq: 4 }));
  ctx.backend.injetar("envelopes", Object.assign({}, ctx.registro, { estado: "finalizing" }));
  const resultado = await reconciliar(ctx.backend);
  assert.equal(resultado.transicoes.length, 1);
  assert.equal(resultado.transicoes[0].estado_novo, "indeterminate");
  assert.equal(resultado.transicoes[0].motivo, "RESPOSTA_AUSENTE");
  assert.deepEqual(resultado.quarentenados, [
    "q:FINALIZING_SEM_RESPOSTA:" + ctx.registro.envelope_id
  ]);
  assert.equal(ctx.backend.instantaneo().quarantine[0].status, "bloqueado");
});

test("resposta com hash divergente bloqueia o fluxo", async function () {
  const ctx = await montar();
  const tentativa = await ctx.sidecar.iniciarTentativa(OWNER, ctx.registro.envelope_id);
  await ctx.sidecar.registrarResposta(OWNER, tentativa.tentativa.attempt_id, N.respostaCriada(payload()), {
    classificacao: "remota_confirmada",
    fencing_token: tentativa.fencing_token
  });
  const resultado = await reconciliar(ctx.backend, {
    verificarResposta: function () { return false; }
  });
  assert.equal(resultado.transicoes.length, 1);
  assert.equal(resultado.transicoes[0].estado_novo, "conflict");
  assert.equal(resultado.transicoes[0].motivo, "RESPOSTA_DIVERGENTE");
  assert.equal(ctx.backend.instantaneo().quarantine[0].tipo, "RESPOSTA_DIVERGENTE");
});

test("resposta integra retoma sending para finalizing e confirma antes", async function () {
  const ctx = await montar();
  const tentativa = await ctx.sidecar.iniciarTentativa(OWNER, ctx.registro.envelope_id);
  await ctx.sidecar.registrarResposta(OWNER, tentativa.tentativa.attempt_id, N.respostaCriada(payload()), {
    classificacao: "remota_confirmada",
    fencing_token: tentativa.fencing_token,
    http_status: 200
  });
  const resultado = await reconciliar(ctx.backend, {
    verificarResposta: ctx.sidecar.verificarResposta
  });
  assert.equal(resultado.transicoes[0].estado_novo, "finalizing");
  const resposta = ctx.backend.instantaneo().responses[0];
  assert.equal(resposta.confirmada_em, TARDE);
  const eventos = await ctx.sidecar.listarJournal(OWNER, ctx.registro.envelope_id);
  const tipos = eventos.map(function (e) { return e.tipo; });
  assert.equal(tipos.includes("resposta_confirmada"), true);
  assert.equal(Journal.validarSequencia(eventos).estado_final, "finalizing");
});

test("sequencia duplicada de tentativas vai para conflict", async function () {
  const ctx = await montar();
  const base = {
    owner_id: OWNER,
    envelope_id: ctx.registro.envelope_id,
    client_id: ctx.registro.client_id,
    note_version: 1,
    envelope_hash: ctx.registro.envelope_hash,
    fencing_token: 1,
    estado: "aberta",
    lease: tentativaFalsa().lease,
    iniciada_em: AGORA,
    fim_em: null,
    resultado: null,
    response_id: null,
    motivo: null
  };
  ctx.backend.injetar("attempts", Object.assign({}, base, {
    attempt_id: "bbbbbbbb-0000-4000-8000-000000000011", attempt_seq: 1
  }));
  ctx.backend.injetar("attempts", Object.assign({}, base, {
    attempt_id: "bbbbbbbb-0000-4000-8000-000000000012", attempt_seq: 1
  }));
  const resultado = await reconciliar(ctx.backend);
  assert.equal(resultado.transicoes.length, 1);
  assert.equal(resultado.transicoes[0].estado_novo, "conflict");
  assert.equal(resultado.transicoes[0].motivo, "SEQUENCIA_INCONSISTENTE");
  const idDuplicado = "q:SEQUENCIA_DUPLICADA:att:bbbbbbbb-0000-4000-8000-000000000012";
  assert.equal(resultado.quarentenados.includes(idDuplicado), true);
  const quarentena = ctx.backend.instantaneo().quarantine.filter(function (q) {
    return q.quarantine_id === idDuplicado;
  })[0];
  assert.equal(quarentena.referencia, "att:bbbbbbbb-0000-4000-8000-000000000012");
  assert.equal(quarentena.envelope_id, ctx.registro.envelope_id);
});

test("registros orfaos vao para quarentena sem tocar envelope", async function () {
  const ctx = await montar();
  const tentativa = tentativaFalsa({
    envelope_id: "ffffffff-ffff-4fff-8fff-ffffffffffff"
  });
  ctx.backend.injetar("attempts", tentativa);
  ctx.backend.injetar("journal", {
    seq: 999,
    contrato: "fiscal-sidecar-v2-journal-v1",
    owner_id: OWNER,
    envelope_id: "ffffffff-ffff-4fff-8fff-ffffffffffff",
    tipo: "envelope_criado",
    estado_anterior: null,
    estado_novo: "draft",
    registrado_em: AGORA
  });
  const resultado = await reconciliar(ctx.backend);
  const tipos = ctx.backend.instantaneo().quarantine.map(function (q) { return q.tipo; });
  assert.equal(tipos.includes("TENTATIVA_ORFA"), true);
  assert.equal(tipos.includes("JOURNAL_ORFAO"), true);
  assert.equal(resultado.transicoes.length, 0);
  assert.equal(ctx.backend.instantaneo().envelopes[0].estado, "pending");
});

test("snapshot alterado entre fases aborta sem aplicar plano", async function () {
  const ctx = await montar();
  const extra = Object.assign({}, ctx.registro, {
    envelope_id: "dddddddd-0000-4000-8000-000000000099",
    estado: "pending"
  });
  let mutou = false;
  const backend = {
    tipo: "wrapper",
    nome: "wrapper",
    versao: 1,
    fechar: function () { return Promise.resolve(); },
    transacao: function (lojas, modo, script) {
      return ctx.backend.transacao(lojas, modo, script).then(function (valor) {
        if (modo === "readonly" && !mutou) {
          mutou = true;
          ctx.backend.injetar("envelopes", extra);
        }
        return valor;
      });
    }
  };
  await assert.rejects(function () {
    return Reconciliacao.reconciliarLocal({
      backend: backend,
      owner_id: OWNER,
      agora: TARDE
    });
  }, function (erro) {
    assert.equal(erro.codigo, "ESTADO_INCONSISTENTE");
    return true;
  });
  assert.equal(ctx.backend.instantaneo().envelopes.length, 2);
});

test("deteccoes repetidas somam ocorrencias sem duplicar quarentena", async function () {
  const ctx = await montar();
  ctx.backend.injetar("envelopes", Object.assign({}, ctx.registro, {
    estado: "pending",
    envelope_json: ctx.registro.envelope_json.replace("\"manual\"", "\"pdf_import\"")
  }));
  await reconciliar(ctx.backend);
  await reconciliar(ctx.backend);
  const quarentena = ctx.backend.instantaneo().quarantine;
  assert.equal(quarentena.length, 1);
  assert.equal(quarentena[0].tipo, "HASH_DIVERGENTE");
  assert.equal(quarentena[0].ocorrencias, 2);
  assert.equal(quarentena[0].criado_em, TARDE);
  assert.equal(quarentena[0].ultima_deteccao_em, TARDE);
});

test("owner isolado nao enxerga registros de outro dono", async function () {
  const ctx = await montar();
  const resultado = await Reconciliacao.reconciliarLocal({
    backend: ctx.backend,
    owner_id: OUTRO,
    agora: TARDE
  });
  assert.equal(resultado.resumo.envelopes, 0);
  assert.equal(resultado.transicoes.length, 0);
  assert.equal(resultado.quarentenados.length, 0);
});

test("reconciliacao nao interrompe tentativa com lease vigente", async function () {
  const ctx = await montar();
  const tentativa = await ctx.sidecar.iniciarTentativa(OWNER, ctx.registro.envelope_id);
  const resultado = await Reconciliacao.reconciliarLocal({
    backend: ctx.backend,
    owner_id: OWNER,
    agora: AGORA
  });
  assert.equal(resultado.transicoes.length, 0);
  assert.deepEqual(resultado.quarentenados, []);
  assert.equal(ctx.backend.instantaneo().attempts[0].estado, "aberta");
  assert.equal((await ctx.sidecar.lerEnvelope(OWNER, ctx.registro.envelope_id)).estado, "sending");
  const resposta = await ctx.sidecar.registrarResposta(
    OWNER,
    tentativa.tentativa.attempt_id,
    N.respostaCriada(payload()),
    { classificacao: "remota_confirmada", fencing_token: tentativa.fencing_token }
  );
  assert.equal(resposta.response_id, tentativa.tentativa.attempt_id);
});

test("retomada de resposta persistida destrava finalizing e classificacao", async function () {
  const ctx = await montar();
  const tentativa = await ctx.sidecar.iniciarTentativa(OWNER, ctx.registro.envelope_id);
  await ctx.sidecar.registrarResposta(
    OWNER,
    tentativa.tentativa.attempt_id,
    N.respostaCriada(payload()),
    { classificacao: "remota_confirmada", fencing_token: tentativa.fencing_token, http_status: 200 }
  );
  const resultado = await reconciliar(ctx.backend);
  assert.equal(resultado.transicoes.length, 1);
  assert.equal(resultado.transicoes[0].estado_novo, "finalizing");
  const tentativaRetomada = ctx.backend.instantaneo().attempts[0];
  assert.equal(tentativaRetomada.estado, "finalizando");
  assert.equal(tentativaRetomada.response_id, tentativa.tentativa.attempt_id);
  const classificado = await ctx.sidecar.classificarTentativa(
    OWNER,
    tentativa.tentativa.attempt_id,
    { fencing_token: tentativa.fencing_token }
  );
  assert.equal(classificado.estado, "reconciling");
  assert.equal(classificado.classificacao, "remota_confirmada");
});

test("synced adulterado sai para conflict com SYNC_SEM_PROVA", async function () {
  const ctx = await montar();
  ctx.backend.injetar("envelopes", Object.assign({}, ctx.registro, {
    estado: "synced",
    envelope_json: ctx.registro.envelope_json.replace("\"manual\"", "\"pdf_import\"")
  }));
  const resultado = await reconciliar(ctx.backend);
  assert.equal(resultado.transicoes.length, 1);
  assert.equal(resultado.transicoes[0].estado_anterior, "synced");
  assert.equal(resultado.transicoes[0].estado_novo, "conflict");
  assert.equal(resultado.transicoes[0].motivo, "SYNC_SEM_PROVA");
  const quarentena = ctx.backend.instantaneo().quarantine;
  assert.equal(quarentena.length, 1);
  assert.equal(quarentena[0].tipo, "HASH_DIVERGENTE");
  assert.equal(quarentena[0].status, "bloqueado");
  const eventos = await ctx.sidecar.listarJournal(OWNER, ctx.registro.envelope_id);
  assert.equal(eventos.some(function (e) { return e.tipo === "quarentena"; }), true);
  const ultimo = eventos[eventos.length - 1];
  assert.equal(ultimo.tipo, "transicao");
  assert.equal(ultimo.estado_anterior, "synced");
  assert.equal(ultimo.estado_novo, "conflict");
  assert.equal(ultimo.motivo, "SYNC_SEM_PROVA");
});

test("journal ausente e reconstruido sem envenenar a segunda passagem", async function () {
  const ctx = await montar();
  const backend = Persistencia.criarBackendMemoria();
  backend.injetar("envelopes", Object.assign({}, ctx.registro, { estado: "pending" }));
  const primeira = await Reconciliacao.reconciliarLocal({
    backend: backend,
    owner_id: OWNER,
    agora: TARDE
  });
  assert.equal(primeira.transicoes.length, 0);
  assert.equal(primeira.quarentenados.some(function (id) {
    return id.indexOf("q:JOURNAL_AUSENTE:") === 0;
  }), true);
  const eventos = await backend.transacao(["journal"], "readonly", function (t) {
    t.listar("journal", function (lista) { t.concluir(lista); });
  });
  const sequencia = Journal.validarSequencia(eventos);
  assert.equal(sequencia.estado_final, "pending");
  const segunda = await Reconciliacao.reconciliarLocal({
    backend: backend,
    owner_id: OWNER,
    agora: TARDE
  });
  assert.equal(segunda.transicoes.length, 0);
  assert.deepEqual(segunda.quarentenados, []);
});

test("reconciliacao sem verificador injetado nao confia na resposta", async function () {
  const ctx = await montar();
  const tentativa = await ctx.sidecar.iniciarTentativa(OWNER, ctx.registro.envelope_id);
  await ctx.sidecar.registrarResposta(
    OWNER,
    tentativa.tentativa.attempt_id,
    N.respostaCriada(payload()),
    { classificacao: "remota_confirmada", fencing_token: tentativa.fencing_token }
  );
  const salva = ctx.backend.instantaneo().responses[0];
  ctx.backend.injetar("responses", Object.assign({}, salva, {
    response_json: salva.response_json.replace("\"created\"", "\"replayed\"")
  }));
  const resultado = await Reconciliacao.reconciliarLocal({
    backend: ctx.backend,
    owner_id: OWNER,
    agora: TARDE
  });
  assert.equal(resultado.transicoes.length, 1);
  assert.equal(resultado.transicoes[0].estado_novo, "conflict");
  assert.equal(resultado.transicoes[0].motivo, "RESPOSTA_DIVERGENTE");
  assert.equal(ctx.backend.instantaneo().quarantine[0].tipo, "RESPOSTA_DIVERGENTE");
});

test("classificacao adulterada no storage falha fechado", async function () {
  const ctx = await montar();
  const tentativa = await ctx.sidecar.iniciarTentativa(OWNER, ctx.registro.envelope_id);
  await ctx.sidecar.registrarResposta(
    OWNER,
    tentativa.tentativa.attempt_id,
    N.respostaCriada(payload()),
    { classificacao: "remota_confirmada", fencing_token: tentativa.fencing_token }
  );
  await ctx.sidecar.finalizarTentativa(OWNER, tentativa.tentativa.attempt_id, {
    fencing_token: tentativa.fencing_token
  });
  const salva = ctx.backend.instantaneo().responses[0];
  const adulterada = Object.assign({}, salva, {
    classificacao: "erro_desconhecido_xyz"
  });
  adulterada.response_hash = await hashRespostaV2(adulterada);
  ctx.backend.injetar("responses", adulterada);
  await assert.rejects(function () {
    return ctx.sidecar.classificarTentativa(OWNER, tentativa.tentativa.attempt_id, {
      fencing_token: tentativa.fencing_token
    });
  }, function (erro) {
    /* A resposta adulterada deixou de satisfazer o vocabulario fechado; o
       verificador publico e a classificacao falham fechado com
       RESPOSTA_DIVERGENTE. */
    assert.equal(erro.codigo, "RESPOSTA_DIVERGENTE");
    return true;
  });
  assert.equal(
    (await ctx.sidecar.lerEnvelope(OWNER, ctx.registro.envelope_id)).estado,
    "finalizing"
  );
  ctx.backend.injetar("responses", Object.assign({}, salva, {
    response_json: salva.response_json + " "
  }));
  await assert.rejects(function () {
    return ctx.sidecar.classificarTentativa(OWNER, tentativa.tentativa.attempt_id, {
      fencing_token: tentativa.fencing_token
    });
  }, function (erro) {
    assert.equal(erro.codigo, "RESPOSTA_DIVERGENTE");
    return true;
  });
});

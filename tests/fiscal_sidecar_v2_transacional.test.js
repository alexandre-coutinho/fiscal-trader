"use strict";

/* A2.57.6.15 - integridade transacional, concorrencia e relogio.
 *
 * B-10: a resposta usada na classificacao e relida DENTRO da transacao final e
 *       comparada com o snapshot cujo hash foi verificado fora dela.
 * B-11: a fundacao/ancora do journal e relida e validada DENTRO da transacao
 *       de escrita, sem janela entre validacao e commit.
 * B-14/B-15: seq e a autoridade de ordem; timestamps civis pode repetir e
 *       retroceder; lease usa watermark logico persistido para nao ressuscitar.
 */

const test = require("node:test");
const assert = require("node:assert/strict");

const FiscalNotaV3 = require("../site-fiscal/fiscal-nota-v3.js");
const Persistencia = require("../site-fiscal/fiscal-sidecar-v2-persistencia.js");
const Nucleo = require("../site-fiscal/fiscal-sidecar-v2-nucleo.js");
const Journal = require("../site-fiscal/fiscal-sidecar-v2-journal.js");
const Reconciliacao = require("../site-fiscal/fiscal-sidecar-v2-reconciliacao.js");
const Canonico = require("../site-fiscal/fiscal-envelope-canonico.js");
const N = require("./fixtures/nota-v3-sintetica.js");

const OWNER = N.OWNER_ID;
const OUTRO = "99999999-9999-4999-8999-999999999999";
const AGORA = "2026-12-13T12:00:00.000Z";
const UM_MINUTO = "2026-12-13T12:01:00.000Z";
const TARDE = "2026-12-13T12:10:00.000Z";
const NOITE = "2026-12-13T22:00:00.000Z";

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

function geradorComPrefixo(prefixo) {
  let n = 0;
  return function () {
    n += 1;
    return prefixo + "-0000-4000-8000-" + String(n).padStart(12, "0");
  };
}

function entradaComClientePersistido(localId) {
  const p = payload();
  return entrada({
    local_id: localId,
    client_id: p.p_client_id,
    esquema_identidade: "fiscal-v3-client",
    envelope_json: JSON.stringify(p)
  });
}

function clock(inicial) {
  let valor = inicial || AGORA;
  return {
    agora: function () { return valor; },
    definir: function (iso) { valor = iso; }
  };
}

function montar(extra) {
  const base = Persistencia.criarBackendMemoria();
  const relogio = clock(AGORA);
  const sidecar = Nucleo.criarSidecarV2(Object.assign({
    backend: base,
    gerarId: gerador(),
    agora: relogio.agora
  }, extra || {}));
  return { base: base, backend: base, sidecar: sidecar, relogio: relogio };
}

async function registrar(ctx) {
  const registro = await ctx.sidecar.prepararEnvelope(entrada());
  await ctx.sidecar.registrarEnvelope(registro);
  return registro;
}

async function ateResposta(ctx) {
  const registro = await registrar(ctx);
  const tentativa = await ctx.sidecar.iniciarTentativa(OWNER, registro.envelope_id);
  await ctx.sidecar.registrarResposta(OWNER, tentativa.tentativa.attempt_id, N.respostaCriada(payload()), {
    classificacao: "remota_confirmada",
    fencing_token: tentativa.fencing_token,
    http_status: 200,
    codigo: "created"
  });
  return { registro: registro, tentativa: tentativa };
}

async function ateFinalizing(ctx) {
  const base = await ateResposta(ctx);
  await ctx.sidecar.finalizarTentativa(OWNER, base.tentativa.tentativa.attempt_id, {
    fencing_token: base.tentativa.fencing_token
  });
  return base;
}

async function hashResposta(registro) {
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

/* Backend espião: executa um gatilho assíncrono logo depois da próxima
 * transação readonly, simulando outro worker agindo entre o snapshot e a
 * transação final. Não altera a produção. */
function comGatilho(base) {
  const estado = { gatilho: null, disparos: 0 };
  const wrapper = {
    tipo: base.tipo,
    nome: base.nome,
    versao: base.versao,
    esquema: base.esquema,
    abrir: function () { return base.abrir(); },
    fechar: function () { return base.fechar(); },
    transacao: async function (lojas, modo, script) {
      const resultado = await base.transacao(lojas, modo, script);
      if (estado.gatilho && modo === "readonly") {
        const gatilho = estado.gatilho;
        estado.gatilho = null;
        await gatilho();
        estado.disparos += 1;
      }
      return resultado;
    }
  };
  const sidecar = Nucleo.criarSidecarV2({
    backend: wrapper,
    gerarId: gerador(),
    agora: function () { return AGORA; }
  });
  return { base: base, backend: wrapper, sidecar: sidecar, estado: estado };
}

function respostaUnica(ctx, attemptId) {
  const lista = ctx.base.instantaneo().responses.filter(function (r) {
    return r.response_id === attemptId;
  });
  assert.equal(lista.length, 1);
  return lista[0];
}

function estadoEnvelope(ctx, envelopeId) {
  return ctx.base.instantaneo().envelopes.filter(function (e) {
    return e.envelope_id === envelopeId;
  })[0];
}

function estadoTentativa(ctx, attemptId) {
  return ctx.base.instantaneo().attempts.filter(function (t) {
    return t.attempt_id === attemptId;
  })[0];
}

/* ---------------------------------------------------------------------------
 * B-10 - resposta relida dentro da transacao de classificacao
 * ------------------------------------------------------------------------- */

test("B-10 resposta valida e inalterada classifica normalmente", async function () {
  const ctx = montar();
  const { registro, tentativa } = await ateFinalizing(ctx);
  const resultado = await ctx.sidecar.classificarTentativa(
    OWNER,
    tentativa.tentativa.attempt_id,
    { fencing_token: tentativa.fencing_token }
  );
  assert.equal(resultado.estado, "reconciling");
  assert.equal(resultado.idempotente, false);
  assert.equal(estadoEnvelope(ctx, registro.envelope_id).estado, "reconciling");
  assert.equal(estadoTentativa(ctx, tentativa.tentativa.attempt_id).estado, "concluida");
});

test("B-10 resposta substituida depois do snapshot falha fechado", async function () {
  const ctx = comGatilho(Persistencia.criarBackendMemoria());
  const { registro, tentativa } = await ateFinalizing(ctx);
  const salva = respostaUnica(ctx, tentativa.tentativa.attempt_id);
  ctx.estado.gatilho = function () {
    ctx.base.injetar("responses", Object.assign({}, salva, {
      response_json: salva.response_json + " "
    }));
  };
  await assert.rejects(function () {
    return ctx.sidecar.classificarTentativa(OWNER, tentativa.tentativa.attempt_id, {
      fencing_token: tentativa.fencing_token
    });
  }, function (erro) {
    assert.equal(erro.codigo, "RESPOSTA_DIVERGENTE");
    return true;
  });
  assert.equal(ctx.estado.disparos, 1);
  assert.equal(estadoEnvelope(ctx, registro.envelope_id).estado, "finalizing");
  assert.equal(estadoTentativa(ctx, tentativa.tentativa.attempt_id).estado, "finalizando");
});

test("B-10 metadados cobertos pelo hash alterados depois do snapshot falham", async function () {
  const ctx = comGatilho(Persistencia.criarBackendMemoria());
  const { tentativa } = await ateFinalizing(ctx);
  const salva = respostaUnica(ctx, tentativa.tentativa.attempt_id);
  const adulterada = Object.assign({}, salva, {
    classificacao: "rejeicao_definitiva",
    http_status: 409,
    codigo: "conflict"
  });
  adulterada.response_hash = await hashResposta(adulterada);
  ctx.estado.gatilho = function () {
    ctx.base.injetar("responses", adulterada);
  };
  await assert.rejects(function () {
    return ctx.sidecar.classificarTentativa(OWNER, tentativa.tentativa.attempt_id, {
      fencing_token: tentativa.fencing_token
    });
  }, function (erro) {
    assert.equal(erro.codigo, "RESPOSTA_DIVERGENTE");
    return true;
  });
  assert.equal(estadoTentativa(ctx, tentativa.tentativa.attempt_id).estado, "finalizando");
});

test("B-10 owner, attempt_id e envelope_id divergentes sao recusados", async function () {
  const casos = [
    ["owner_id", OUTRO, "RESPOSTA_NAO_PERTENCE"],
    ["attempt_id", "bbbbbbbb-0000-4000-8000-000000000099", "RESPOSTA_DIVERGENTE"],
    ["envelope_id", "cccccccc-0000-4000-8000-000000000099", "RESPOSTA_DIVERGENTE"]
  ];
  for (const caso of casos) {
    const ctx = comGatilho(Persistencia.criarBackendMemoria());
    const { tentativa } = await ateFinalizing(ctx);
    const salva = respostaUnica(ctx, tentativa.tentativa.attempt_id);
    const adulterada = Object.assign({}, salva);
    adulterada[caso[0]] = caso[1];
    adulterada.response_hash = await hashResposta(adulterada);
    ctx.estado.gatilho = function () {
      ctx.base.injetar("responses", adulterada);
    };
    await assert.rejects(function () {
      return ctx.sidecar.classificarTentativa(OWNER, tentativa.tentativa.attempt_id, {
        fencing_token: tentativa.fencing_token
      });
    }, function (erro) {
      assert.equal(erro.codigo, caso[2], caso[0]);
      return true;
    });
    assert.equal(estadoTentativa(ctx, tentativa.tentativa.attempt_id).estado, "finalizando", caso[0]);
  }
});

test("B-10 hash divergente e fencing obsoleto sao recusados", async function () {
  const ctx = comGatilho(Persistencia.criarBackendMemoria());
  const { tentativa } = await ateFinalizing(ctx);
  const salva = respostaUnica(ctx, tentativa.tentativa.attempt_id);
  ctx.estado.gatilho = function () {
    ctx.base.injetar("responses", Object.assign({}, salva, { response_hash: "f".repeat(64) }));
  };
  await assert.rejects(function () {
    return ctx.sidecar.classificarTentativa(OWNER, tentativa.tentativa.attempt_id, {
      fencing_token: tentativa.fencing_token
    });
  }, function (erro) {
    assert.equal(erro.codigo, "RESPOSTA_DIVERGENTE");
    return true;
  });

  await assert.rejects(function () {
    return ctx.sidecar.classificarTentativa(OWNER, tentativa.tentativa.attempt_id, {
      fencing_token: tentativa.fencing_token + 1
    });
  }, function (erro) {
    assert.equal(erro.codigo, "FENCING_INVALIDO");
    return true;
  });
});

test("B-10 tentativa sem resposta confirmada ou fora de finalizando nao e classificada", async function () {
  const ctx = montar();
  const { tentativa } = await ateResposta(ctx);
  await assert.rejects(function () {
    return ctx.sidecar.classificarTentativa(OWNER, tentativa.tentativa.attempt_id, {
      fencing_token: tentativa.fencing_token
    });
  }, function (erro) {
    assert.equal(erro.codigo, "RESPOSTA_NAO_CONFIRMADA");
    return true;
  });
  await ctx.sidecar.finalizarTentativa(OWNER, tentativa.tentativa.attempt_id, {
    fencing_token: tentativa.fencing_token
  });
  /* Estado de tentativa incoerente com o envelope finalizing: falha fechado
     na releitura dentro da transacao. */
  ctx.base.injetar("attempts", Object.assign({}, estadoTentativa(ctx, tentativa.tentativa.attempt_id), {
    estado: "aberta"
  }));
  await assert.rejects(function () {
    return ctx.sidecar.classificarTentativa(OWNER, tentativa.tentativa.attempt_id, {
      fencing_token: tentativa.fencing_token
    });
  }, function (erro) {
    assert.equal(erro.codigo, "ESTADO_INCONSISTENTE");
    return true;
  });
});

test("B-10 falha de transacao na classificacao preserva o estado anterior", async function () {
  const ctx = montar();
  const { registro, tentativa } = await ateFinalizing(ctx);
  const antes = JSON.stringify(ctx.base.instantaneo());
  ctx.base.abortarNaProximaConfirmacao();
  await assert.rejects(function () {
    return ctx.sidecar.classificarTentativa(OWNER, tentativa.tentativa.attempt_id, {
      fencing_token: tentativa.fencing_token
    });
  }, function (erro) {
    assert.equal(erro.codigo, "TRANSACAO_ABORTADA");
    return true;
  });
  assert.equal(JSON.stringify(ctx.base.instantaneo()), antes);
  assert.equal(estadoEnvelope(ctx, registro.envelope_id).estado, "finalizing");
});

test("B-10 classificacao da mesma tentativa duas vezes e idempotente", async function () {
  const ctx = montar();
  const { registro, tentativa } = await ateFinalizing(ctx);
  const primeira = await ctx.sidecar.classificarTentativa(
    OWNER,
    tentativa.tentativa.attempt_id,
    { fencing_token: tentativa.fencing_token }
  );
  const segunda = await ctx.sidecar.classificarTentativa(
    OWNER,
    tentativa.tentativa.attempt_id,
    { fencing_token: tentativa.fencing_token }
  );
  assert.equal(segunda.idempotente, true);
  assert.equal(segunda.estado, primeira.estado);
  assert.equal(segunda.classificacao, primeira.classificacao);
  assert.equal(estadoEnvelope(ctx, registro.envelope_id).estado, "reconciling");
  const journal = await ctx.sidecar.listarJournal(OWNER, registro.envelope_id);
  assert.equal(journal.filter(function (e) { return e.tipo === "tentativa_classificada"; }).length, 1);
});

test("B-10 segunda classificacao com conteudo diferente nao substitui o resultado", async function () {
  const ctx = montar();
  const { registro, tentativa } = await ateFinalizing(ctx);
  await ctx.sidecar.classificarTentativa(OWNER, tentativa.tentativa.attempt_id, {
    fencing_token: tentativa.fencing_token
  });
  const salva = respostaUnica(ctx, tentativa.tentativa.attempt_id);
  const adulterada = Object.assign({}, salva, { classificacao: "rejeicao_definitiva" });
  adulterada.response_hash = await hashResposta(adulterada);
  ctx.base.injetar("responses", adulterada);
  await assert.rejects(function () {
    return ctx.sidecar.classificarTentativa(OWNER, tentativa.tentativa.attempt_id, {
      fencing_token: tentativa.fencing_token
    });
  }, function (erro) {
    assert.equal(erro.codigo, "ESTADO_INCONSISTENTE");
    return true;
  });
  assert.equal(estadoEnvelope(ctx, registro.envelope_id).estado, "reconciling");
  assert.equal(estadoTentativa(ctx, tentativa.tentativa.attempt_id).resultado, "remota_confirmada");
});

/* ---------------------------------------------------------------------------
 * B-11 - fundacao do journal dentro da transacao de escrita
 * ------------------------------------------------------------------------- */

test("B-11 journal adulterado depois do snapshot bloqueia a classificacao", async function () {
  const ctx = comGatilho(Persistencia.criarBackendMemoria());
  const { registro, tentativa } = await ateFinalizing(ctx);
  ctx.estado.gatilho = function () {
    /* Evento estruturalmente invalido injetado por outro worker depois do
       snapshot. A transacao final relê o journal e falha fechado. */
    ctx.base.injetar("journal", {
      seq: 999,
      contrato: "contrato-alheio",
      owner_id: OWNER,
      envelope_id: registro.envelope_id,
      tipo: "transicao",
      estado_anterior: null,
      estado_novo: null,
      motivo: null,
      attempt_id: null,
      attempt_seq: null,
      response_id: null,
      fencing_token: null,
      registrado_em: AGORA,
      contexto: {}
    });
  };
  await assert.rejects(function () {
    return ctx.sidecar.classificarTentativa(OWNER, tentativa.tentativa.attempt_id, {
      fencing_token: tentativa.fencing_token
    });
  }, function (erro) {
    assert.equal(erro.codigo, "JOURNAL_INCONSISTENTE");
    return true;
  });
  assert.equal(estadoEnvelope(ctx, registro.envelope_id).estado, "finalizing");
  assert.equal(estadoTentativa(ctx, tentativa.tentativa.attempt_id).estado, "finalizando");
});

test("B-11 escrita exige fundacao coerente e nao grava sobre journal invalido", async function () {
  const ctx = montar();
  const registro = await registrar(ctx);
  const original = ctx.base.instantaneo().journal[0];
  ctx.base.injetar("journal", Object.assign({}, original, {
    seq: 999,
    contrato: "contrato-alheio"
  }));
  await assert.rejects(function () {
    return ctx.sidecar.iniciarTentativa(OWNER, registro.envelope_id);
  }, function (erro) {
    assert.equal(erro.codigo, "JOURNAL_INCONSISTENTE");
    return true;
  });
  assert.equal(ctx.base.instantaneo().attempts.length, 0);
  assert.equal(estadoEnvelope(ctx, registro.envelope_id).estado, "pending");
  assert.equal(ctx.base.instantaneo().journal.length, 3);
});

test("B-11 dois workers iniciando a mesma tentativa: um vence e o journal fica coerente", async function () {
  const ctx = montar();
  const registro = await registrar(ctx);
  const resultados = await Promise.allSettled([
    ctx.sidecar.iniciarTentativa(OWNER, registro.envelope_id),
    ctx.sidecar.iniciarTentativa(OWNER, registro.envelope_id)
  ]);
  const aprovados = resultados.filter(function (r) { return r.status === "fulfilled"; });
  const rejeitados = resultados.filter(function (r) { return r.status === "rejected"; });
  assert.equal(aprovados.length, 1);
  assert.equal(rejeitados.length, 1);
  assert.equal(rejeitados[0].reason.codigo, "ENVELOPE_NAO_ENVIAVEL");
  const tentativas = ctx.base.instantaneo().attempts;
  assert.equal(tentativas.length, 1);
  const eventos = ctx.base.instantaneo().journal;
  assert.equal(Journal.validarSequencia(eventos).estado_final, "sending");
  const seqs = eventos.map(function (e) { return e.seq; });
  assert.deepEqual(seqs, seqs.slice().sort(function (a, b) { return a - b; }));
  assert.equal(new Set(seqs).size, seqs.length);
});

test("B-11 reabertura depois de disputa permite reconciliar e escrever", async function () {
  const ctx = montar();
  const registro = await registrar(ctx);
  const resultados = await Promise.allSettled([
    ctx.sidecar.iniciarTentativa(OWNER, registro.envelope_id),
    ctx.sidecar.iniciarTentativa(OWNER, registro.envelope_id)
  ]);
  assert.equal(resultados.filter(function (r) { return r.status === "fulfilled"; }).length, 1);
  await ctx.sidecar.fechar();
  const relogio = clock(TARDE);
  const outro = Nucleo.criarSidecarV2({
    backend: ctx.base,
    gerarId: geradorComPrefixo("bbbbbbbb"),
    agora: relogio.agora
  });
  const reconciliado = await outro.reconciliar(OWNER);
  assert.equal(reconciliado.transicoes.length, 1);
  assert.equal(reconciliado.transicoes[0].estado_novo, "indeterminate");
  assert.equal(Journal.validarSequencia(ctx.base.instantaneo().journal).estado_final, "indeterminate");
  /* Escrita depois da reabertura/reconciliacao, em outro envelope. */
  const segundo = await outro.prepararEnvelope(entradaComClientePersistido("nota-sintetica-2"));
  await outro.registrarEnvelope(segundo);
  const nova = await outro.iniciarTentativa(OWNER, segundo.envelope_id);
  assert.equal(nova.tentativa.estado, "aberta");
  assert.equal(Journal.validarSequencia(
    ctx.base.instantaneo().journal.filter(function (e) {
      return e.envelope_id === segundo.envelope_id;
    })
  ).estado_final, "sending");
});

test("B-11 journal reconstruido usa fronteira logica de attempt_seq", async function () {
  const ctx = montar();
  const { registro, tentativa } = await ateFinalizing(ctx);
  /* Simula perda total do journal e das respostas/eventos, mantendo o estado
     observado e a tentativa. */
  const backend = Persistencia.criarBackendMemoria();
  const envelope = estadoEnvelope(ctx, registro.envelope_id);
  backend.injetar("envelopes", envelope);
  backend.injetar("attempts", estadoTentativa(ctx, tentativa.tentativa.attempt_id));
  backend.injetar("responses", respostaUnica(ctx, tentativa.tentativa.attempt_id));
  const sidecar = Nucleo.criarSidecarV2({
    backend: backend,
    gerarId: gerador(),
    agora: function () { return TARDE; }
  });
  await sidecar.reconciliar(OWNER);
  const ancora = backend.instantaneo().journal.filter(function (e) {
    return e.tipo === "recuperacao";
  })[0];
  assert.equal(ancora.contexto.journal_reconstruido, true);
  assert.equal(ancora.contexto.attempt_seq_ate, 1);
  /* Mesmo com relogio civil anterior ao da ancora, a cobertura nao depende
     de timestamp: a classificacao continua valida. */
  const madrugada = Nucleo.criarSidecarV2({
    backend: backend,
    gerarId: gerador(),
    agora: function () { return UM_MINUTO; }
  });
  const classificado = await madrugada.classificarTentativa(
    OWNER,
    tentativa.tentativa.attempt_id,
    { fencing_token: tentativa.fencing_token }
  );
  assert.equal(classificado.estado, "reconciling");
});

/* ---------------------------------------------------------------------------
 * B-14/B-15 - monotonicidade, timestamps e relogio
 * ------------------------------------------------------------------------- */

test("B-14 timestamps iguais sao permitidos e seq continua estritamente crescente", async function () {
  const ctx = montar();
  const { registro, tentativa } = await ateFinalizing(ctx);
  await ctx.sidecar.classificarTentativa(OWNER, tentativa.tentativa.attempt_id, {
    fencing_token: tentativa.fencing_token
  });
  const eventos = ctx.base.instantaneo().journal;
  assert.equal(new Set(eventos.map(function (e) { return e.registrado_em; })).size, 1);
  const seqs = eventos.map(function (e) { return e.seq; });
  for (let i = 1; i < seqs.length; i++) assert.ok(seqs[i] > seqs[i - 1], "seq " + i);
  assert.equal(Journal.validarSequencia(eventos).estado_final, "reconciling");
});

test("B-15 timestamps fora de ordem nao reordenam nem perdem eventos", async function () {
  const ctx = montar();
  ctx.relogio.definir(NOITE);
  const registro = await registrar(ctx);
  ctx.relogio.definir(AGORA);
  const tentativa = await ctx.sidecar.iniciarTentativa(OWNER, registro.envelope_id);
  ctx.relogio.definir(UM_MINUTO);
  await ctx.sidecar.registrarResposta(OWNER, tentativa.tentativa.attempt_id, N.respostaCriada(payload()), {
    classificacao: "remota_confirmada",
    fencing_token: tentativa.fencing_token
  });
  const eventos = ctx.base.instantaneo().journal;
  const seqs = eventos.map(function (e) { return e.seq; });
  for (let i = 1; i < seqs.length; i++) assert.ok(seqs[i] > seqs[i - 1]);
  const ordem = Journal.validarSequencia(eventos);
  assert.equal(ordem.estado_final, "sending");
  const tentativaLida = estadoTentativa(ctx, tentativa.tentativa.attempt_id);
  assert.equal(tentativaLida.attempt_seq, 1);
  assert.equal(tentativaLida.fencing_token, 1);
});

test("B-15 avanco normal e salto para o futuro expiram a lease", async function () {
  const avancado = montar();
  const a = await ateResposta(avancado);
  avancado.relogio.definir(TARDE);
  await assert.rejects(function () {
    return avancado.sidecar.registrarResposta(OWNER, a.tentativa.tentativa.attempt_id, { status: "x" }, {
      classificacao: "remota_confirmada",
      fencing_token: a.tentativa.fencing_token
    });
  }, function (erro) {
    assert.equal(erro.codigo, "LEASE_EXPIRADA");
    return true;
  });
});

test("B-15 retrocesso do relogio nao ressuscita lease expirada", async function () {
  const ctx = montar();
  const { registro, tentativa } = await ateResposta(ctx);
  /* Observa 12:10 em outra escrita confirmada: a lease de 12:00-12:05 ja
     expirou aos olhos do sistema. */
  ctx.relogio.definir(TARDE);
  /* Operacao idempotente confirmada no mesmo envelope observa 12:10. */
  await ctx.sidecar.registrarEnvelope(registro);
  /* Retrocede para antes da expiracao. O watermark impede a ressurreicao. */
  ctx.relogio.definir(UM_MINUTO);
  await assert.rejects(function () {
    return ctx.sidecar.registrarResposta(OWNER, tentativa.tentativa.attempt_id, N.respostaCriada(payload()), {
      classificacao: "remota_confirmada",
      fencing_token: tentativa.fencing_token
    });
  }, function (erro) {
    assert.equal(erro.codigo, "LEASE_EXPIRADA");
    return true;
  });
  assert.equal(ctx.base.instantaneo().responses.length, 1);
  const watermark = ctx.base.instantaneo().meta.filter(function (m) {
    return m.key === "relogio:" + OWNER;
  })[0];
  assert.equal(watermark.ultimo_instante_observado, TARDE);
  assert.equal(estadoEnvelope(ctx, registro.envelope_id).estado, "sending");
});

test("B-15 watermark sobrevive a reabertura do ambiente", async function () {
  const ctx = montar();
  const { registro, tentativa } = await ateResposta(ctx);
  ctx.relogio.definir(TARDE);
  await ctx.sidecar.registrarEnvelope(registro);
  ctx.relogio.definir(UM_MINUTO);
  await ctx.sidecar.fechar();
  const reaberto = Nucleo.criarSidecarV2({
    backend: ctx.base,
    gerarId: gerador(),
    agora: ctx.relogio.agora
  });
  await assert.rejects(function () {
    return reaberto.registrarResposta(OWNER, tentativa.tentativa.attempt_id, { status: "x" }, {
      classificacao: "remota_confirmada",
      fencing_token: tentativa.fencing_token
    });
  }, function (erro) {
    assert.equal(erro.codigo, "LEASE_EXPIRADA");
    return true;
  });
});

test("B-15 lease vigente continua aceita antes da expiracao", async function () {
  const ctx = montar();
  const { tentativa } = await ateResposta(ctx);
  ctx.relogio.definir("2026-12-13T12:04:59.999Z");
  const finalizado = await ctx.sidecar.finalizarTentativa(
    OWNER,
    tentativa.tentativa.attempt_id,
    { fencing_token: tentativa.fencing_token }
  );
  assert.equal(finalizado.estado, "finalizing");
});

/* ---------------------------------------------------------------------------
 * Achados da revisao independente B (A2.57.6.15)
 * ------------------------------------------------------------------------- */

function ancoraComFronteira(registro, registradoEm, fronteira, estado) {
  const estadoFinal = estado || "finalizing";
  return Object.assign({}, Journal.criarEvento({
    owner_id: OWNER,
    envelope_id: registro.envelope_id,
    tipo: "recuperacao",
    motivo: "JOURNAL_AUSENTE",
    estado_anterior: estadoFinal,
    estado_novo: estadoFinal,
    contexto: { journal_reconstruido: true, attempt_seq_ate: fronteira },
    registrado_em: registradoEm
  }), { seq: 1 });
}

test("M-1 reconciliacao detecta cobertura ausente depois da ancora logica", async function () {
  const origem = montar();
  const { registro, tentativa } = await ateFinalizing(origem);
  const inst = origem.base.instantaneo();
  const backend = Persistencia.criarBackendMemoria();
  backend.injetar("envelopes", inst.envelopes[0]);
  backend.injetar("attempts", inst.attempts[0]);
  backend.injetar("responses", inst.responses[0]);
  baseAncora(backend, ancoraComFronteira(registro, AGORA, 0));
  const resultado = await Reconciliacao.reconciliarLocal({
    backend: backend, owner_id: OWNER, agora: AGORA
  });
  assert.equal(resultado.transicoes.length, 0);
  assert.equal(resultado.quarentenados.indexOf(
    "q:JOURNAL_INCONSISTENTE:" + registro.envelope_id
  ) !== -1, true);
  assert.equal(backend.instantaneo().envelopes[0].estado, "finalizing");
  assert.equal(backend.instantaneo().attempts[0].attempt_id, tentativa.tentativa.attempt_id);
});

test("M-2 reconciliacao nao confirma resposta com classificacao fora do vocabulario", async function () {
  const ctx = montar();
  const { registro, tentativa } = await ateResposta(ctx);
  const salva = respostaUnica(ctx, tentativa.tentativa.attempt_id);
  const adulterada = Object.assign({}, salva, { classificacao: "erro_desconhecido_xyz" });
  adulterada.response_hash = await hashResposta(adulterada);
  assert.equal(await ctx.sidecar.verificarResposta(adulterada), false);
  ctx.base.injetar("responses", adulterada);
  const resultado = await Reconciliacao.reconciliarLocal({
    backend: ctx.base, owner_id: OWNER, agora: AGORA
  });
  assert.equal(resultado.transicoes.length, 1);
  assert.equal(resultado.transicoes[0].estado_novo, "conflict");
  assert.equal(resultado.transicoes[0].motivo, "RESPOSTA_DIVERGENTE");
  const resposta = respostaUnica(ctx, tentativa.tentativa.attempt_id);
  assert.equal(resposta.confirmada_em, null);
  assert.equal(ctx.base.instantaneo().quarantine[0].tipo, "RESPOSTA_DIVERGENTE");
  assert.equal(estadoEnvelope(ctx, registro.envelope_id).estado, "conflict");
});

test("B-1 finalizacao recusa resposta ligada a outro owner/envelope/attempt", async function () {
  const ctx = montar();
  const { tentativa } = await ateFinalizing(ctx);
  const salva = respostaUnica(ctx, tentativa.tentativa.attempt_id);
  for (const campo of ["owner_id", "envelope_id", "attempt_id"]) {
    const adulterada = Object.assign({}, salva);
    adulterada[campo] = campo === "owner_id"
      ? OUTRO
      : "bbbbbbbb-0000-4000-8000-000000000099";
    adulterada.response_hash = await hashResposta(adulterada);
    ctx.base.injetar("responses", adulterada);
    await assert.rejects(function () {
      return ctx.sidecar.finalizarTentativa(OWNER, tentativa.tentativa.attempt_id, {
        fencing_token: tentativa.fencing_token
      });
    }, function (erro) {
      const aceitos = campo === "attempt_id"
        ? ["RESPOSTA_DIVERGENTE", "JOURNAL_INCONSISTENTE"]
        : ["RESPOSTA_DIVERGENTE"];
      assert.equal(aceitos.indexOf(erro.codigo) !== -1, true, campo + ": " + erro.codigo);
      return true;
    });
    assert.equal(estadoTentativa(ctx, tentativa.tentativa.attempt_id).estado, "finalizando");
  }
});

test("B-2 watermark corrompido falha fechado na escrita e na reconciliacao", async function () {
  const ctx = montar();
  const registro = await registrar(ctx);
  ctx.base.injetar("meta", {
    key: "relogio:" + OWNER,
    owner_id: OWNER,
    ultimo_instante_observado: "ontem",
    atualizado_em: AGORA
  });
  await assert.rejects(function () {
    return ctx.sidecar.iniciarTentativa(OWNER, registro.envelope_id);
  }, function (erro) {
    assert.equal(erro.codigo, "RELOGIO_INVALIDO");
    return true;
  });
  assert.equal(ctx.base.instantaneo().attempts.length, 0);
  assert.equal(estadoEnvelope(ctx, registro.envelope_id).estado, "pending");
  await assert.rejects(function () {
    return Reconciliacao.reconciliarLocal({
      backend: ctx.base, owner_id: OWNER, agora: AGORA
    });
  }, function (erro) {
    assert.equal(erro.codigo, "RELOGIO_INVALIDO");
    return true;
  });
});

test("B-3 envelope incompativel tem quarentena propria", async function () {
  const ctx = montar();
  const registro = await registrar(ctx);
  ctx.base.injetar("envelopes", Object.assign({}, registro, {
    estado: "pending",
    schema_version: 2
  }));
  await assert.rejects(function () {
    return ctx.sidecar.lerEnvelope(OWNER, registro.envelope_id);
  }, function (erro) {
    assert.equal(erro.codigo, "SCHEMA_VERSION_INVALIDA");
    return true;
  });
  const q = ctx.base.instantaneo().quarantine[0];
  assert.equal(q.tipo, "ENVELOPE_INCOMPATIVEL");
  assert.equal(q.status, "bloqueado");
  assert.equal(estadoEnvelope(ctx, registro.envelope_id).estado, "conflict");
});

test("B-8 duas classificacoes concorrentes produzem uma efetiva e uma idempotente", async function () {
  const ctx = montar();
  const { registro, tentativa } = await ateFinalizing(ctx);
  const resultados = await Promise.allSettled([
    ctx.sidecar.classificarTentativa(OWNER, tentativa.tentativa.attempt_id, {
      fencing_token: tentativa.fencing_token
    }),
    ctx.sidecar.classificarTentativa(OWNER, tentativa.tentativa.attempt_id, {
      fencing_token: tentativa.fencing_token
    })
  ]);
  const ok = resultados.filter(function (r) { return r.status === "fulfilled"; })
    .map(function (r) { return r.value; });
  assert.equal(ok.length, 2);
  assert.equal(ok.filter(function (r) { return r.idempotente === true; }).length, 1);
  const journal = await ctx.sidecar.listarJournal(OWNER, registro.envelope_id);
  assert.equal(journal.filter(function (e) { return e.tipo === "tentativa_classificada"; }).length, 1);
});

test("B-9 classificacao le o journal dentro da transacao readwrite final", async function () {
  const base = Persistencia.criarBackendMemoria();
  const relogio = clock(AGORA);
  const auditado = auditarTransacoes(base);
  const sidecar = Nucleo.criarSidecarV2({
    backend: auditado.backend,
    gerarId: gerador(),
    agora: relogio.agora
  });
  const registro = await sidecar.prepararEnvelope(entrada());
  await sidecar.registrarEnvelope(registro);
  const tentativa = await sidecar.iniciarTentativa(OWNER, registro.envelope_id);
  await sidecar.registrarResposta(OWNER, tentativa.tentativa.attempt_id, N.respostaCriada(payload()), {
    classificacao: "remota_confirmada",
    fencing_token: tentativa.fencing_token
  });
  await sidecar.finalizarTentativa(OWNER, tentativa.tentativa.attempt_id, {
    fencing_token: tentativa.fencing_token
  });
  auditado.log.length = 0;
  await sidecar.classificarTentativa(OWNER, tentativa.tentativa.attempt_id, {
    fencing_token: tentativa.fencing_token
  });
  const final = auditado.log.filter(function (t) { return t.modo === "readwrite"; });
  assert.ok(final.length >= 1);
  assert.equal(final.some(function (t) {
    return t.leituras.some(function (l) {
      return (l.metodo === "obter" || l.metodo === "listarPorIndice") &&
        l.loja === "journal";
    });
  }), true);
});

test("B-6 fingerprint distingue registros ciclicos nao serializaveis", async function () {
  const preparador = montar();
  const registro = await preparador.sidecar.prepararEnvelope(entrada());
  const cicloA = tentativaCiclica(registro, "A");
  const cicloB = tentativaCiclica(registro, "B");
  const base = Persistencia.criarBackendMemoria();
  base.injetar("envelopes", Object.assign({}, registro, { estado: "pending" }));
  const ciclico = backendCiclico(base, [cicloA, cicloB]);
  await assert.rejects(function () {
    return Reconciliacao.reconciliarLocal({
      backend: ciclico, owner_id: OWNER, agora: AGORA
    });
  }, function (erro) {
    assert.equal(erro.codigo, "ESTADO_INCONSISTENTE");
    return true;
  });
  assert.equal(base.instantaneo().journal.length, 0);
});

function baseAncora(backend, ancora) {
  backend.injetar("journal", ancora);
}

function auditarTransacoes(base) {
  const log = [];
  const wrapper = {
    tipo: base.tipo,
    nome: base.nome,
    versao: base.versao,
    esquema: base.esquema,
    abrir: function () { return base.abrir(); },
    fechar: function () { return base.fechar(); },
    transacao: function (lojas, modo, script) {
      return base.transacao(lojas, modo, function (ctx) {
        const leituras = [];
        const proxy = Object.assign({}, ctx);
        ["obter", "listar", "listarPorIndice", "contar"].forEach(function (metodo) {
          proxy[metodo] = function () {
            const args = Array.prototype.slice.call(arguments);
            leituras.push({ metodo: metodo, loja: args[0] });
            return ctx[metodo].apply(ctx, args);
          };
        });
        try {
          return script(proxy);
        } finally {
          log.push({ lojas: lojas.slice(), modo: modo, leituras: leituras });
        }
      });
    }
  };
  return { backend: wrapper, log: log };
}

function tentativaCiclica(registro, rotulo) {
  const t = {
    contrato: "fiscal-sidecar-v2-tentativa-v1",
    attempt_id: "bbbbbbbb-0000-4000-8000-000000000077",
    owner_id: OWNER,
    envelope_id: registro.envelope_id,
    client_id: registro.client_id,
    note_version: registro.note_version,
    envelope_hash: registro.envelope_hash,
    attempt_seq: 1,
    fencing_token: 1,
    estado: "aberta",
    lease: null,
    iniciada_em: AGORA,
    fim_em: null,
    resultado: null,
    response_id: null,
    motivo: null
  };
  t.auto = { rotulo: rotulo };
  t.auto.self = t.auto;
  return t;
}

test("A-1 reconciliacao nao confirma resposta em sending com cobertura ausente", async function () {
  const origem = montar();
  const { registro, tentativa } = await ateResposta(origem);
  const inst = origem.base.instantaneo();
  const backend = Persistencia.criarBackendMemoria();
  backend.injetar("envelopes", Object.assign({}, inst.envelopes[0], { estado: "sending" }));
  backend.injetar("attempts", inst.attempts[0]);
  backend.injetar("responses", inst.responses[0]);
  backend.injetar("journal", ancoraComFronteira(
    Object.assign({}, registro, { estado: "sending" }),
    AGORA,
    0,
    "sending"
  ));
  const resultado = await Reconciliacao.reconciliarLocal({
    backend: backend, owner_id: OWNER, agora: AGORA
  });
  assert.equal(resultado.transicoes.length, 0);
  assert.equal(resultado.quarentenados.indexOf(
    "q:JOURNAL_INCONSISTENTE:" + registro.envelope_id
  ) !== -1, true);
  const resposta = backend.instantaneo().responses[0];
  assert.equal(resposta.confirmada_em, null);
  assert.equal(backend.instantaneo().envelopes[0].estado, "sending");
  assert.equal(backend.instantaneo().attempts[0].attempt_id, tentativa.tentativa.attempt_id);
});

test("A-2 finalizacao recusa metadado alterado com hash defasado", async function () {
  const ctx = comGatilho(Persistencia.criarBackendMemoria());
  const registro = await ctx.sidecar.prepararEnvelope(entrada());
  await ctx.sidecar.registrarEnvelope(registro);
  const tentativa = await ctx.sidecar.iniciarTentativa(OWNER, registro.envelope_id);
  await ctx.sidecar.registrarResposta(OWNER, tentativa.tentativa.attempt_id, N.respostaCriada(payload()), {
    classificacao: "remota_confirmada",
    fencing_token: tentativa.fencing_token,
    http_status: 200,
    codigo: "created"
  });
  const salva = respostaUnica(ctx, tentativa.tentativa.attempt_id);
  ctx.estado.gatilho = function () {
    ctx.base.injetar("responses", Object.assign({}, salva, {
      http_status: 500,
      codigo: "boom"
    }));
  };
  await assert.rejects(function () {
    return ctx.sidecar.finalizarTentativa(OWNER, tentativa.tentativa.attempt_id, {
      fencing_token: tentativa.fencing_token
    });
  }, function (erro) {
    assert.equal(erro.codigo, "RESPOSTA_DIVERGENTE");
    return true;
  });
  const atual = respostaUnica(ctx, tentativa.tentativa.attempt_id);
  assert.equal(atual.confirmada_em, null);
  assert.equal(atual.http_status, 500);
  assert.equal(estadoEnvelope(ctx, registro.envelope_id).estado, "sending");
  assert.equal(estadoTentativa(ctx, tentativa.tentativa.attempt_id).estado, "aberta");
});

test("M-1 lease adquirida durante salto futuro nao fica imortal apos rollback", async function () {
  const ctx = montar();
  ctx.relogio.definir("2027-12-13T12:00:00.000Z");
  const registro = await registrar(ctx);
  const tentativa = await ctx.sidecar.iniciarTentativa(OWNER, registro.envelope_id);
  ctx.relogio.definir(TARDE);
  await assert.rejects(function () {
    return ctx.sidecar.registrarResposta(OWNER, tentativa.tentativa.attempt_id, N.respostaCriada(payload()), {
      classificacao: "remota_confirmada",
      fencing_token: tentativa.fencing_token
    });
  }, function (erro) {
    assert.equal(erro.codigo, "LEASE_FUTURA");
    return true;
  });
  const resultado = await ctx.sidecar.reconciliar(OWNER);
  assert.equal(resultado.transicoes.length, 1);
  assert.equal(resultado.transicoes[0].estado_novo, "indeterminate");
  assert.equal(estadoTentativa(ctx, tentativa.tentativa.attempt_id).estado, "interrompida");
  assert.equal(ctx.base.instantaneo().journal.some(function (e) {
    return e.tipo === "lease_expirada" && e.contexto.lease_futura === true;
  }), true);
});

test("B-15 transacao abortada nao avanca o watermark", async function () {
  const ctx = montar();
  const registro = await registrar(ctx);
  const antes = ctx.base.instantaneo().meta.filter(function (m) {
    return m.key === "relogio:" + OWNER;
  })[0];
  assert.equal(antes.ultimo_instante_observado, AGORA);
  ctx.relogio.definir(TARDE);
  ctx.base.abortarNaProximaConfirmacao();
  await assert.rejects(function () {
    return ctx.sidecar.iniciarTentativa(OWNER, registro.envelope_id);
  });
  const depois = ctx.base.instantaneo().meta.filter(function (m) {
    return m.key === "relogio:" + OWNER;
  })[0];
  assert.equal(depois.ultimo_instante_observado, AGORA);
});

test("B-1 relogio nao canonico falha antes de qualquer escrita", async function () {
  const ctx = montar({ agora: function () { return "2026-12-13T12:00:00Z"; } });
  await assert.rejects(function () {
    return ctx.sidecar.prepararEnvelope(entrada()).then(function (registro) {
      return ctx.sidecar.registrarEnvelope(registro);
    });
  }, function (erro) {
    assert.equal(erro.codigo, "RELOGIO_INVALIDO");
    return true;
  });
  assert.equal(ctx.base.instantaneo().envelopes.length, 0);
});

test("B-5 duas leituras concorrentes nao duplicam ancora de journal", async function () {
  const origem = montar();
  const registro = await origem.sidecar.prepararEnvelope(entrada());
  const backend = Persistencia.criarBackendMemoria();
  backend.injetar("envelopes", Object.assign({}, registro, {
    estado: "pending",
    envelope_json: registro.envelope_json.replace("\"manual\"", "\"pdf_import\"")
  }));
  const sidecar = Nucleo.criarSidecarV2({
    backend: backend,
    gerarId: gerador(),
    agora: function () { return AGORA; }
  });
  const resultados = await Promise.allSettled([
    sidecar.lerEnvelope(OWNER, registro.envelope_id),
    sidecar.lerEnvelope(OWNER, registro.envelope_id)
  ]);
  assert.equal(resultados.every(function (r) { return r.status === "rejected"; }), true);
  assert.equal(backend.instantaneo().journal.filter(function (e) {
    return e.tipo === "recuperacao";
  }).length, 1);
  assert.equal(backend.instantaneo().quarantine.length, 1);
  assert.equal(backend.instantaneo().envelopes[0].estado, "conflict");
});

test("M-2 falha na fase 2 nao mascara a demissao recuperavel de synced", async function () {
  const ctx = montar();
  const registro = await registrar(ctx);
  ctx.base.injetar("envelopes", Object.assign({}, registro, { estado: "synced" }));
  const falho = backendFalhaNaTransacao(ctx.base, 2);
  const sidecar = Nucleo.criarSidecarV2({
    backend: falho,
    gerarId: gerador(),
    agora: function () { return AGORA; }
  });
  await assert.rejects(function () {
    return sidecar.lerEnvelope(OWNER, registro.envelope_id);
  }, function (erro) {
    assert.equal(erro.codigo, "SYNC_SEM_PROVA");
    return true;
  });
  assert.equal(ctx.base.instantaneo().envelopes[0].estado, "synced");
  const segundo = Nucleo.criarSidecarV2({
    backend: ctx.base,
    gerarId: gerador(),
    agora: function () { return AGORA; }
  });
  await assert.rejects(function () {
    return segundo.lerEnvelope(OWNER, registro.envelope_id);
  }, function (erro) {
    assert.equal(erro.codigo, "SYNC_SEM_PROVA");
    return true;
  });
  assert.equal(ctx.base.instantaneo().envelopes[0].estado, "conflict");
});

function backendFalhaNaTransacao(base, alvo) {
  let readwrite = 0;
  return {
    tipo: base.tipo,
    nome: base.nome,
    versao: base.versao,
    esquema: base.esquema,
    abrir: function () { return base.abrir(); },
    fechar: function () { return base.fechar(); },
    transacao: function (lojas, modo, script) {
      if (modo === "readwrite") {
        readwrite += 1;
        if (readwrite === alvo) {
          return base.transacao(lojas, modo, function (ctx) {
            script(ctx);
            throw new Error("falha injetada na transacao " + alvo);
          });
        }
      }
      return base.transacao(lojas, modo, script);
    }
  };
}

function backendCiclico(base, tentativas) {
  let indice = 0;
  return {
    tipo: base.tipo,
    nome: base.nome,
    versao: base.versao,
    esquema: base.esquema,
    abrir: function () { return base.abrir(); },
    fechar: function () { return base.fechar(); },
    transacao: function (lojas, modo, script) {
      return base.transacao(lojas, modo, function (ctx) {
        const proxy = Object.assign({}, ctx);
        proxy.listarPorIndice = function (nome, indiceNome, chave, cb) {
          if (nome === "attempts") {
            const t = tentativas[Math.min(indice, tentativas.length - 1)];
            indice += 1;
            cb([t]);
            return;
          }
          return ctx.listarPorIndice(nome, indiceNome, chave, cb);
        };
        return script(proxy);
      });
    }
  };
}

"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const Journal = require("../site-fiscal/fiscal-sidecar-v2-journal.js");
const Persistencia = require("../site-fiscal/fiscal-sidecar-v2-persistencia.js");

const AGORA = "2026-12-13T12:00:00.000Z";
const OWNER = "11111111-1111-4111-8111-111111111111";
const ENV = "e185bed7-4197-529a-81a2-2f5e4c304575";
const ATTEMPT = "aaaaaaaa-0000-4000-8000-000000000001";

function base(over) {
  return Object.assign({
    owner_id: OWNER,
    envelope_id: ENV,
    tipo: "transicao",
    estado_anterior: "draft",
    estado_novo: "pending",
    registrado_em: AGORA
  }, over || {});
}

/* Evento historico completo para testes de `validarSequencia`, sem passar pela
   criacao normal (que rejeitaria algumas combinacoes adversariais). */
function eventoHistorico(seq, over) {
  return Object.assign({
    seq: seq,
    contrato: Journal.CONTRATO,
    owner_id: OWNER,
    envelope_id: ENV,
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

test("dez tipos de evento fazem parte do contrato", function () {
  assert.equal(Journal.TIPOS_EVENTO.length, 10);
  assert.deepEqual(Journal.TIPOS_EVENTO.slice(), [
    "envelope_criado",
    "transicao",
    "tentativa_iniciada",
    "resposta_persistida",
    "resposta_confirmada",
    "tentativa_classificada",
    "lease_expirada",
    "divergencia_hash",
    "quarentena",
    "recuperacao"
  ]);
});

test("evento valido e congelado e carrega a transicao", function () {
  const evento = Journal.criarEvento(base());
  assert.equal(evento.contrato, "fiscal-sidecar-v2-journal-v1");
  assert.equal(evento.estado_anterior, "draft");
  assert.equal(evento.estado_novo, "pending");
  assert.equal(evento.registrado_em, AGORA);
  assert.equal(Object.isFrozen(evento), true);
  assert.equal(Object.isFrozen(evento.contexto), true);
});

test("tipo desconhecido e transicao proibida sao recusados", function () {
  assert.throws(function () {
    Journal.criarEvento(base({ tipo: "upload" }));
  }, function (erro) {
    assert.equal(erro.codigo, "EVENTO_INVALIDO");
    return true;
  });
  assert.throws(function () {
    Journal.criarEvento(base({ estado_anterior: "draft", estado_novo: "synced" }));
  }, function (erro) {
    assert.equal(erro.codigo, "TRANSICAO_PROIBIDA");
    return true;
  });
  assert.throws(function () {
    Journal.criarEvento(base({
      estado_anterior: "pending",
      estado_novo: "sending"
    }));
  }, function (erro) {
    assert.equal(erro.codigo, "CONTEXTO_INVALIDO");
    assert.equal(erro.campo, "attempt_id");
    return true;
  });
});

test("envelope_criado so vale de null para draft", function () {
  const evento = Journal.criarEvento(base({
    tipo: "envelope_criado",
    estado_anterior: null,
    estado_novo: "draft"
  }));
  assert.equal(evento.tipo, "envelope_criado");
  assert.throws(function () {
    Journal.criarEvento(base({
      tipo: "envelope_criado",
      estado_anterior: "draft",
      estado_novo: "draft"
    }));
  }, /envelope_criado deve ir de null para draft/);
});

test("evento sem transicao nao altera estado", function () {
  assert.throws(function () {
    Journal.criarEvento(base({
      tipo: "tentativa_iniciada",
      estado_anterior: "sending",
      estado_novo: "finalizing"
    }));
  }, /evento sem transicao nao altera estado/);
  const evento = Journal.criarEvento(base({
    tipo: "tentativa_iniciada",
    estado_anterior: "sending",
    estado_novo: "sending",
    attempt_id: ATTEMPT,
    attempt_seq: 1,
    fencing_token: 1
  }));
  assert.equal(evento.estado_novo, "sending");
});

test("contexto recusa segredos e valores nao escalares", function () {
  assert.throws(function () {
    Journal.criarEvento(base({ contexto: { access_token: "x" } }));
  }, function (erro) {
    assert.equal(erro.codigo, "EVENTO_INVALIDO");
    assert.equal(erro.campo, "contexto.access_token");
    return true;
  });
  assert.throws(function () {
    Journal.criarEvento(base({ contexto: { lista: [1, 2] } }));
  }, /valor escalar obrigatorio/);
  assert.throws(function () {
    Journal.criarEvento(base({ contexto: { nested: { a: 1 } } }));
  }, /valor escalar obrigatorio/);
  const evento = Journal.criarEvento(base({
    contexto: { resposta_recuperada: true, n: 3, texto: "ok" }
  }));
  assert.deepEqual(Object.assign({}, evento.contexto), {
    resposta_recuperada: true, n: 3, texto: "ok"
  });
  assert.throws(function () {
    Journal.criarEvento(base({ contexto: { dados: "Bearer abcdef123456" } }));
  }, function (erro) {
    assert.equal(erro.codigo, "EVENTO_INVALIDO");
    assert.equal(erro.campo, "contexto.dados");
    return true;
  });
});

test("registrado_em exige ISO canonico", function () {
  assert.throws(function () {
    Journal.criarEvento(base({ registrado_em: "2026-12-13" }));
  }, function (erro) {
    assert.equal(erro.codigo, "EVENTO_INVALIDO");
    return true;
  });
  assert.throws(function () {
    Journal.criarEvento(base({ registrado_em: "12/13/2026" }));
  }, function (erro) {
    assert.equal(erro.campo, "registrado_em");
    return true;
  });
});

test("anexar so escreve em journal via append da transacao", async function () {
  const backend = Persistencia.criarBackendMemoria();
  const primeiro = Journal.criarEvento(base({
    tipo: "envelope_criado",
    estado_anterior: null,
    estado_novo: "draft"
  }));
  const segundo = Journal.criarEvento(base());
  const chaves = await backend.transacao(["journal"], "readwrite", function (ctx) {
    const lista = [];
    Journal.anexar(ctx, primeiro, function (seq) { lista.push(seq); });
    Journal.anexar(ctx, segundo, function (seq) { lista.push(seq); });
    ctx.concluir(lista);
  });
  assert.deepEqual(chaves, [1, 2]);
  assert.equal(backend.instantaneo().journal.length, 2);
});

test("anexar recusa evento forjado e contexto ausente", async function () {
  const backend = Persistencia.criarBackendMemoria();
  await assert.rejects(function () {
    return backend.transacao(["journal"], "readwrite", function (ctx) {
      Journal.anexar(ctx, {
        contrato: "outro",
        tipo: "transicao",
        owner_id: OWNER,
        envelope_id: ENV
      });
    });
  }, function (erro) {
    assert.equal(erro.codigo, "EVENTO_INVALIDO");
    return true;
  });
  assert.throws(function () {
    Journal.anexar(null, Journal.criarEvento(base()));
  }, function (erro) {
    assert.equal(erro.codigo, "CONTEXTO_INVALIDO");
    return true;
  });
});

test("listar por envelope separa historicos de owners distintos", async function () {
  const backend = Persistencia.criarBackendMemoria();
  const outroOwner = "99999999-9999-4999-8999-999999999999";
  await backend.transacao(["journal"], "readwrite", function (ctx) {
    Journal.anexar(ctx, Journal.criarEvento(base({
      tipo: "envelope_criado", estado_anterior: null, estado_novo: "draft"
    })));
    Journal.anexar(ctx, Journal.criarEvento(base({ tipo: "transicao" })));
    Journal.anexar(ctx, Journal.criarEvento(base({
      owner_id: outroOwner,
      tipo: "envelope_criado", estado_anterior: null, estado_novo: "draft"
    })));
  });
  const lista = await backend.transacao(["journal"], "readonly", function (ctx) {
    Journal.listar(ctx, OWNER, ENV, function (eventos) { ctx.concluir(eventos); });
  });
  assert.equal(lista.length, 2);
  const porOwner = await backend.transacao(["journal"], "readonly", function (ctx) {
    Journal.listarPorOwner(ctx, OWNER, function (eventos) { ctx.concluir(eventos); });
  });
  assert.equal(porOwner.length, 2);
});

test("validarSequencia aceita historico coerente completo", async function () {
  const backend = Persistencia.criarBackendMemoria();
  const eventos = [
    Journal.criarEvento(base({
      tipo: "envelope_criado", estado_anterior: null, estado_novo: "draft"
    })),
    Journal.criarEvento(base()),
    Journal.criarEvento(base({
      estado_anterior: "pending", estado_novo: "sending", attempt_id: ATTEMPT, fencing_token: 1
    })),
    Journal.criarEvento(base({
      tipo: "tentativa_iniciada",
      estado_anterior: "sending", estado_novo: "sending", attempt_id: ATTEMPT, attempt_seq: 1,
      fencing_token: 1
    })),
    Journal.criarEvento(base({
      tipo: "resposta_persistida",
      estado_anterior: "sending", estado_novo: "sending", attempt_id: ATTEMPT, response_id: ATTEMPT
    })),
    Journal.criarEvento(base({
      tipo: "transicao",
      estado_anterior: "sending", estado_novo: "finalizing", response_id: ATTEMPT
    })),
    Journal.criarEvento(base({
      tipo: "transicao", estado_anterior: "finalizing", estado_novo: "reconciling"
    }))
  ];
  await backend.transacao(["journal"], "readwrite", function (ctx) {
    for (const evento of eventos) Journal.anexar(ctx, evento);
  });
  const lista = await backend.transacao(["journal"], "readonly", function (ctx) {
    Journal.listar(ctx, OWNER, ENV, function (valor) { ctx.concluir(valor); });
  });
  const resultado = Journal.validarSequencia(lista);
  assert.equal(resultado.ok, true);
  assert.equal(resultado.total, 7);
  assert.equal(resultado.estado_final, "reconciling");
  assert.equal(resultado.primeira_seq, 1);
  assert.equal(resultado.ultima_seq, 7);
});

test("validarSequencia rejeita mistura, salto e transicao fora de ordem", function () {
  function evento(seq, over) {
    return eventoHistorico(seq, over);
  }
  assert.throws(function () {
    Journal.validarSequencia([
      evento(1, { tipo: "envelope_criado", estado_anterior: null, estado_novo: "draft" }),
      evento(2, { envelope_id: "99999999-9999-4999-8999-999999999999" })
    ]);
  }, /historico mistura envelopes distintos/);
  assert.throws(function () {
    Journal.validarSequencia([
      evento(1, { tipo: "envelope_criado", estado_anterior: null, estado_novo: "draft" }),
      evento(2, { owner_id: "99999999-9999-4999-8999-999999999999" })
    ]);
  }, /historico mistura owners distintos/);
  assert.throws(function () {
    Journal.validarSequencia([
      evento(2, { tipo: "envelope_criado", estado_anterior: null, estado_novo: "draft" }),
      evento(2)
    ]);
  }, /sequencia nao e estritamente crescente/);
  assert.throws(function () {
    Journal.validarSequencia([
      evento(1, { tipo: "envelope_criado", estado_anterior: null, estado_novo: "draft" }),
      evento(2, {
        estado_anterior: "pending",
        estado_novo: "sending",
        attempt_id: ATTEMPT,
        attempt_seq: 1,
        fencing_token: 1
      })
    ]);
  }, /transicao nao parte do estado corrente/);
  assert.throws(function () {
    Journal.validarSequencia([
      evento(1, { tipo: "envelope_criado", estado_anterior: null, estado_novo: "draft" }),
      evento(2, { estado_anterior: "draft", estado_novo: "synced" })
    ]);
  }, /nao pertence a tabela formal/);
});

test("validarSequencia devolve estado vazio sem eventos", function () {
  const resultado = Journal.validarSequencia([]);
  assert.equal(resultado.total, 0);
  assert.equal(resultado.primeira_seq, null);
  assert.equal(resultado.estado_final, null);
});

test("anexar recusa evento com contrato e tipo corretos mas sem criarEvento", async function () {
  const backend = Persistencia.criarBackendMemoria();
  await assert.rejects(function () {
    return backend.transacao(["journal"], "readwrite", function (ctx) {
      Journal.anexar(ctx, {
        contrato: Journal.CONTRATO,
        tipo: "transicao",
        owner_id: OWNER,
        envelope_id: ENV,
        estado_anterior: "draft",
        estado_novo: "pending",
        registrado_em: AGORA
      });
    });
  }, function (erro) {
    assert.equal(erro.codigo, "EVENTO_INVALIDO");
    return true;
  });
  const copia = Object.assign({}, Journal.criarEvento(base()), { seq: 777 });
  await assert.rejects(function () {
    return backend.transacao(["journal"], "readwrite", function (ctx) {
      Journal.anexar(ctx, copia);
    });
  }, function (erro) {
    assert.equal(erro.codigo, "EVENTO_INVALIDO");
    return true;
  });
  assert.equal(backend.instantaneo().journal.length, 0);
});

test("criarEvento exige campos por tipo", function () {
  assert.throws(function () {
    Journal.criarEvento(base({
      tipo: "tentativa_iniciada", estado_anterior: "sending", estado_novo: "sending"
    }));
  }, function (erro) {
    assert.equal(erro.codigo, "EVENTO_INVALIDO");
    assert.equal(erro.campo, "attempt_id");
    return true;
  });
  assert.throws(function () {
    Journal.criarEvento(base({
      tipo: "tentativa_iniciada",
      estado_anterior: "sending",
      estado_novo: "sending",
      attempt_id: ATTEMPT,
      attempt_seq: 1
    }));
  }, function (erro) {
    assert.equal(erro.campo, "fencing_token");
    return true;
  });
  assert.throws(function () {
    Journal.criarEvento(base({
      tipo: "resposta_persistida",
      estado_anterior: "sending",
      estado_novo: "sending",
      attempt_id: ATTEMPT
    }));
  }, function (erro) {
    assert.equal(erro.campo, "response_id");
    return true;
  });
  assert.throws(function () {
    Journal.criarEvento(base({
      tipo: "lease_expirada", estado_anterior: "sending", estado_novo: "sending"
    }));
  }, function (erro) {
    assert.equal(erro.campo, "attempt_id");
    return true;
  });
  assert.throws(function () {
    Journal.criarEvento(base({
      tipo: "quarentena", estado_anterior: null, estado_novo: null
    }));
  }, function (erro) {
    assert.equal(erro.campo, "motivo");
    return true;
  });
});

test("validarSequencia exige criacao ou ancoragem no primeiro evento", function () {
  function evento(seq, over) {
    return eventoHistorico(seq, over);
  }
  assert.throws(function () {
    Journal.validarSequencia([evento(1)]);
  }, /deve comecar por envelope_criado ou recuperacao de ancoragem/);
  assert.throws(function () {
    Journal.validarSequencia([evento(1, {
      tipo: "tentativa_iniciada",
      estado_anterior: null,
      estado_novo: null,
      attempt_id: ATTEMPT,
      attempt_seq: 1,
      fencing_token: 1
    })]);
  }, /deve comecar por envelope_criado ou recuperacao de ancoragem/);
  const ancorado = Journal.validarSequencia([evento(1, {
    tipo: "recuperacao", estado_anterior: "pending", estado_novo: "pending"
  })]);
  assert.equal(ancorado.estado_final, "pending");
});

test("validarSequencia recusa evento sem transicao que muda ou diverge do estado", function () {
  function evento(seq, over) {
    return eventoHistorico(seq, over);
  }
  assert.throws(function () {
    Journal.validarSequencia([
      evento(1, { tipo: "envelope_criado", estado_anterior: null, estado_novo: "draft" }),
      evento(2, { tipo: "tentativa_iniciada", estado_anterior: "draft", estado_novo: "pending" })
    ]);
  }, /evento sem transicao nao altera estado/);
  assert.throws(function () {
    Journal.validarSequencia([
      evento(1, { tipo: "envelope_criado", estado_anterior: null, estado_novo: "draft" }),
      evento(2, {
        tipo: "tentativa_iniciada",
        estado_anterior: "sending",
        estado_novo: "sending",
        attempt_id: ATTEMPT,
        attempt_seq: 1,
        fencing_token: 1
      })
    ]);
  }, /diverge do estado corrente/);
});

test("validarSequencia revalida contexto e motivo das transicoes", function () {
  function evento(seq, over) {
    return eventoHistorico(seq, over);
  }
  assert.throws(function () {
    Journal.validarSequencia([
      evento(1, { tipo: "envelope_criado", estado_anterior: null, estado_novo: "draft" }),
      evento(2, { estado_anterior: "draft", estado_novo: "cancelled", motivo: "OUTRO" })
    ]);
  }, /motivo de cancelled/);
  assert.throws(function () {
    Journal.validarSequencia([
      evento(1, { tipo: "envelope_criado", estado_anterior: null, estado_novo: "draft" }),
      evento(2)
    ]);
    Journal.validarSequencia([
      evento(1, { tipo: "envelope_criado", estado_anterior: null, estado_novo: "draft" }),
      evento(2),
      evento(3, {
        estado_anterior: "pending",
        estado_novo: "sending",
        attempt_id: ATTEMPT,
        attempt_seq: 1,
        fencing_token: 1
      }),
      evento(4, {
        estado_anterior: "sending",
        estado_novo: "finalizing"
      })
    ]);
  }, /response_id/);
});

test("validarSequencia recusa saida de synced sem SYNC_SEM_PROVA", function () {
  const seq = [
    eventoHistorico(1, { tipo: "envelope_criado", estado_anterior: null, estado_novo: "draft" }),
    eventoHistorico(2, { estado_anterior: "draft", estado_novo: "pending" }),
    eventoHistorico(3, {
      estado_anterior: "pending", estado_novo: "sending",
      attempt_id: ATTEMPT, attempt_seq: 1, fencing_token: 1
    }),
    eventoHistorico(4, {
      estado_anterior: "sending", estado_novo: "finalizing", response_id: ATTEMPT
    }),
    eventoHistorico(5, { estado_anterior: "finalizing", estado_novo: "synced" })
  ];
  assert.equal(Journal.validarSequencia(seq).estado_final, "synced");
  assert.throws(function () {
    Journal.validarSequencia(seq.concat([eventoHistorico(6, {
      estado_anterior: "synced", estado_novo: "conflict", motivo: "HASH_DIVERGENTE"
    })]));
  }, /saida de synced exige SYNC_SEM_PROVA/);
});

"use strict";

/* A2.57.6.12 - regressoes adversariais permanentes para:
 *   RB9  - evidencia nao canonica na reconciliacao;
 *   RB10 - gerador de sequencia do journal;
 *   RB12 - erro original preservado quando a quarentena falha;
 *   RB13 - conexao orfa apos onblocked.
 *
 * Dados sinteticos, sem rede e sem tocar bancos reais. As APIs exercitadas sao
 * as mesmas usadas pela aplicacao: backend de memoria/IndexedDB controlado,
 * Journal.anexar/validarSequencia e a fachada criarSidecarV2.
 */

const test = require("node:test");
const assert = require("node:assert/strict");

const FiscalNotaV3 = require("../site-fiscal/fiscal-nota-v3.js");
const Persistencia = require("../site-fiscal/fiscal-sidecar-v2-persistencia.js");
const Nucleo = require("../site-fiscal/fiscal-sidecar-v2-nucleo.js");
const Reconciliacao = require("../site-fiscal/fiscal-sidecar-v2-reconciliacao.js");
const Journal = require("../site-fiscal/fiscal-sidecar-v2-journal.js");
const N = require("./fixtures/nota-v3-sintetica.js");

const OWNER = N.OWNER_ID;
const AGORA = "2026-12-13T12:00:00.000Z";
const ATTEMPT = "aaaaaaaa-0000-4000-8000-000000000001";
const ENVELOPE = "e185bed7-4197-529a-81a2-2f5e4c304575";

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

function montarSidecar() {
  const backend = Persistencia.criarBackendMemoria();
  const sidecar = Nucleo.criarSidecarV2({
    backend: backend,
    gerarId: gerador(),
    agora: function () { return AGORA; }
  });
  return { backend: backend, sidecar: sidecar };
}

function evento(over) {
  return Journal.criarEvento(Object.assign({
    owner_id: OWNER,
    envelope_id: ENVELOPE,
    tipo: "transicao",
    estado_anterior: "draft",
    estado_novo: "pending",
    registrado_em: AGORA
  }, over || {}));
}

/* ---------------------------------------------------------------------------
 * RB9 - evidencia nao canonica
 * ------------------------------------------------------------------------- */

/* Encapsula o backend real e acrescenta um registro sintetico nao canonico
 * (Date) a cada leitura de attempts. O wrapper e um ponto de injecao de teste:
 * toda a reconciliacao roda na implementacao real. */
function backendComEvidenciaNaoCanonica(backend, registroExtra) {
  return {
    transacao: function (lojas, modo, script) {
      return backend.transacao(lojas, modo, function (ctx) {
        const proxy = {
          modo: modo,
          lojas: lojas,
          concluir: ctx.concluir,
          falhar: ctx.falhar,
          obter: function (loja, chave, cb) { return ctx.obter(loja, chave, cb); },
          listar: function (loja, cb) { return ctx.listar(loja, cb); },
          listarPorIndice: function (loja, indice, chave, cb) {
            return ctx.listarPorIndice(loja, indice, chave, function (lista) {
              cb(loja === "attempts" ? lista.concat([registroExtra]) : lista);
            });
          },
          contar: function (loja, cb) { return ctx.contar(loja, cb); },
          gravar: function (loja, valor) { return ctx.gravar(loja, valor); },
          inserir: function (loja, valor, cb) { return ctx.inserir(loja, valor, cb); },
          remover: function (loja, chave) { return ctx.remover(loja, chave); }
        };
        return script(proxy);
      });
    }
  };
}

test("RB9 evidencia nao canonica nao derruba a reconciliacao nem vira sucesso", async function () {
  const ctx = montarSidecar();
  const registro = await ctx.sidecar.prepararEnvelope(entrada());
  await ctx.sidecar.registrarEnvelope(registro);

  const extra = {
    attempt_id: "bbbbbbbb-0000-4000-8000-000000000009",
    owner_id: OWNER,
    envelope_id: registro.envelope_id,
    attempt_seq: 1,
    fencing_token: 1,
    estado: "concluida",
    lease: null,
    response_id: null,
    criado_em: new Date(AGORA) /* fora do dominio JSON canonico */
  };
  const backend = backendComEvidenciaNaoCanonica(ctx.backend, extra);

  const primeira = await Reconciliacao.reconciliarLocal({
    backend: backend,
    owner_id: OWNER,
    agora: AGORA
  });

  assert.equal(primeira.prova_remota, false);
  assert.equal(primeira.ausencia_remota, "nao_verificada");
  assert.deepEqual(primeira.transicoes, []);
  assert.equal(
    primeira.quarentenados.indexOf(
      "q:TENTATIVA_SEM_RESPOSTA:att:" + extra.attempt_id
    ) !== -1,
    true,
    "quarentena da tentativa sem resposta deveria existir"
  );

  const quarentena = ctx.backend.instantaneo().quarantine;
  const registroQuarentena = quarentena.filter(function (q) {
    return q.quarantine_id === "q:TENTATIVA_SEM_RESPOSTA:att:" + extra.attempt_id;
  });
  assert.equal(registroQuarentena.length, 1);
  assert.equal(registroQuarentena[0].tipo, "TENTATIVA_SEM_RESPOSTA");
  assert.equal(registroQuarentena[0].status, "aberto");
  assert.equal(registroQuarentena[0].envelope_id, registro.envelope_id);
  assert.match(registroQuarentena[0].hash_conteudo, /^[0-9a-f]{64}$/);

  const eventos = await ctx.sidecar.listarJournal(OWNER, registro.envelope_id);
  assert.equal(
    eventos.some(function (e) {
      return e.tipo === "quarentena" && e.motivo === "TENTATIVA_SEM_RESPOSTA";
    }),
    true,
    "evento de quarentena deveria ser anexado ao journal"
  );
  assert.equal(Journal.validarSequencia(eventos).estado_final, "pending");

  const envelopeDepois = await ctx.sidecar.lerEnvelope(OWNER, registro.envelope_id);
  assert.equal(envelopeDepois.estado, "pending");
  assert.equal(envelopeDepois.envelope_hash, registro.envelope_hash);
  assert.equal(envelopeDepois.envelope_json, registro.envelope_json);

  const segunda = await Reconciliacao.reconciliarLocal({
    backend: backend,
    owner_id: OWNER,
    agora: AGORA
  });
  assert.equal(segunda.transicoes.length, 0);
  const quarentenaFinal = ctx.backend.instantaneo().quarantine.filter(function (q) {
    return q.quarantine_id === "q:TENTATIVA_SEM_RESPOSTA:att:" + extra.attempt_id;
  });
  assert.equal(quarentenaFinal.length, 1, "quarentena nao pode duplicar");
  assert.equal(quarentenaFinal[0].ocorrencias, 2);
  const eventosFinal = await ctx.sidecar.listarJournal(OWNER, registro.envelope_id);
  assert.equal(Journal.validarSequencia(eventosFinal).estado_final, "pending");
});

/* ---------------------------------------------------------------------------
 * RB10 - gerador de sequencia do journal
 * ------------------------------------------------------------------------- */

test("RB10 injetar seq 50 faz o gerador real continuar em 51/52 e persistir", async function () {
  const backend = Persistencia.criarBackendMemoria();
  backend.injetar("journal", Object.assign({}, evento({
    tipo: "envelope_criado",
    estado_anterior: null,
    estado_novo: "draft"
  }), { seq: 50 }));

  const chaves = await backend.transacao(["journal"], "readwrite", function (ctx) {
    const lista = [];
    Journal.anexar(ctx, evento({ estado_anterior: "draft", estado_novo: "pending" }), function (seq) {
      lista.push(seq);
    });
    Journal.anexar(ctx, evento({
      estado_anterior: "pending",
      estado_novo: "sending",
      attempt_id: ATTEMPT,
      attempt_seq: 1,
      fencing_token: 1
    }), function (seq) {
      lista.push(seq);
    });
    ctx.concluir(lista);
  });

  assert.deepEqual(chaves, [51, 52], "gerador deveria continuar depois do seq 50");
  await backend.fechar();

  const terceira = await backend.transacao(["journal"], "readwrite", function (ctx) {
    Journal.anexar(ctx, evento({
      estado_anterior: "sending",
      estado_novo: "finalizing",
      response_id: ATTEMPT
    }), function (seq) {
      ctx.concluir(seq);
    });
  });
  assert.equal(terceira, 53, "reabrir a persistencia nao pode retroceder a sequencia");

  const lista = await backend.transacao(["journal"], "readonly", function (ctx) {
    ctx.listar("journal", function (valores) { ctx.concluir(valores); });
  });
  assert.deepEqual(lista.map(function (e) { return e.seq; }), [50, 51, 52, 53]);
  assert.equal(Journal.validarSequencia(lista).estado_final, "finalizing");
});

test("RB10 chamador nao escolhe seq e sequencia invalida falha na validacao", async function () {
  const backend = Persistencia.criarBackendMemoria();
  const valido = evento({
    tipo: "envelope_criado",
    estado_anterior: null,
    estado_novo: "draft"
  });
  const comSeq = Object.assign({}, valido, { seq: 999 });

  await assert.rejects(function () {
    return backend.transacao(["journal"], "readwrite", function (ctx) {
      Journal.anexar(ctx, comSeq);
    });
  }, function (erro) {
    assert.equal(erro.codigo, "EVENTO_INVALIDO");
    return true;
  });

  const invalido = Persistencia.criarBackendMemoria();
  invalido.injetar("journal", Object.assign({}, valido, { seq: -1 }));
  const lista = await invalido.transacao(["journal"], "readonly", function (ctx) {
    ctx.listar("journal", function (valores) { ctx.concluir(valores); });
  });
  assert.throws(function () {
    Journal.validarSequencia(lista);
  }, /sequencia invalida/);
});

/* ---------------------------------------------------------------------------
 * RB12 - erro original preservado quando a quarentena falha
 * ------------------------------------------------------------------------- */

test("RB12 falha de quarentena nao mascara ENVELOPE_HASH_DIVERGENTE", async function () {
  const ctx = montarSidecar();
  const registro = await ctx.sidecar.prepararEnvelope(entrada());
  await ctx.sidecar.registrarEnvelope(registro);

  const salvo = ctx.backend.instantaneo().envelopes[0];
  ctx.backend.injetar("envelopes", Object.assign({}, salvo, {
    envelope_hash: "0".repeat(64)
  }));
  ctx.backend.falharNaProximaEscrita(new Error("falha controlada da quarentena"));

  await assert.rejects(function () {
    return ctx.sidecar.abrirParaEnvio(OWNER, registro.envelope_id);
  }, function (erro) {
    assert.equal(erro.codigo, "ENVELOPE_HASH_DIVERGENTE");
    assert.ok(erro.causa, "falha secundaria deveria ficar em erro.causa");
    assert.equal(erro.causa.message, "falha controlada da quarentena");
    return true;
  });

  const depois = ctx.backend.instantaneo().envelopes[0];
  assert.equal(depois.envelope_hash, "0".repeat(64), "hash divergente nao pode ser reescrito");
  assert.equal(depois.envelope_json, salvo.envelope_json);
  assert.equal(depois.estado, "pending");
  assert.equal(ctx.backend.instantaneo().quarantine.length, 0);
});

/* ---------------------------------------------------------------------------
 * RB13 - conexao orfa apos onblocked
 * ------------------------------------------------------------------------- */

test("RB13 onblocked rejeita, fecha a conexao orfa e permite nova abertura", async function () {
  const pedidos = [];
  let fechadas = 0;
  const fabrica = {
    open: function (nome, versao) {
      const pedido = {
        nome: nome,
        versao: versao,
        result: { close: function () { fechadas += 1; } },
        error: null
      };
      pedidos.push(pedido);
      return pedido;
    }
  };

  const backend = Persistencia.criarBackendIndexedDB(fabrica, {
    dbName: "fiscal-trader-sidecar-v2-teste-rb13",
    versao: 1
  });
  const abertura = backend.abrir();
  assert.equal(pedidos.length, 1);

  pedidos[0].onblocked();
  await assert.rejects(abertura, function (erro) {
    assert.equal(erro.codigo, "IDB_BLOQUEADO");
    return true;
  });

  pedidos[0].onsuccess();
  await Promise.resolve();
  assert.equal(fechadas, 1, "conexao que chegou depois do bloqueio deveria ser fechada");

  const segunda = backend.abrir();
  assert.equal(pedidos.length, 2, "nova abertura deveria tentar novamente");
  const db = { close: function () {} };
  pedidos[1].result = db;
  pedidos[1].onsuccess();
  assert.equal(await segunda, db);
});

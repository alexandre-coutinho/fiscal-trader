"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const Persistencia = require("../site-fiscal/fiscal-sidecar-v2-persistencia.js");

const OWNER = "11111111-1111-4111-8111-111111111111";

function envelope(over) {
  return Object.assign({
    envelope_id: "e185bed7-4197-529a-81a2-2f5e4c304575",
    owner_id: OWNER,
    estado: "draft"
  }, over || {});
}

function ler(ctx, loja, chave) {
  let saida;
  ctx.obter(loja, chave, function (valor) { saida = valor; });
  return saida;
}

test("schema do banco e proprio e cobre as seis lojas", function () {
  assert.equal(Persistencia.NOME_BANCO, "fiscal-trader-sidecar-v2");
  assert.equal(Persistencia.VERSAO_SCHEMA, 1);
  assert.deepEqual(Persistencia.NOMES_LOJAS, [
    "envelopes", "journal", "attempts", "responses", "meta", "quarantine"
  ]);
  assert.equal(Persistencia.LOJAS.journal.keyPath, "seq");
  assert.equal(Persistencia.LOJAS.journal.autoIncrement, true);
  assert.equal(Persistencia.LOJAS.envelopes.keyPath, "envelope_id");
  assert.equal(Persistencia.LOJAS.quarantine.keyPath, "quarantine_id");
  assert.equal(
    Persistencia.chaveMetaSequencia(OWNER, "e185bed7-4197-529a-81a2-2f5e4c304575"),
    "seq:" + OWNER + ":e185bed7-4197-529a-81a2-2f5e4c304575"
  );
});

test("commit so existe depois da transacao concluida", async function () {
  const backend = Persistencia.criarBackendMemoria();
  const resultado = await backend.transacao(["envelopes"], "readwrite", function (ctx) {
    ctx.inserir("envelopes", envelope());
    ctx.concluir("ok");
  });
  assert.equal(resultado, "ok");
  const lido = await backend.transacao(["envelopes"], "readonly", function (ctx) {
    ctx.obter("envelopes", envelope().envelope_id, function (valor) { ctx.concluir(valor); });
  });
  assert.equal(lido.estado, "draft");
  assert.deepEqual(backend.instantaneo().envelopes.length, 1);
});

test("abort injetado depois do sucesso descarta as escritas", async function () {
  const backend = Persistencia.criarBackendMemoria();
  backend.abortarNaProximaConfirmacao();
  await assert.rejects(function () {
    return backend.transacao(["envelopes"], "readwrite", function (ctx) {
      ctx.inserir("envelopes", envelope());
      ctx.concluir("nao-importa");
    });
  }, function (erro) {
    assert.equal(erro.codigo, "TRANSACAO_ABORTADA");
    return true;
  });
  assert.equal(backend.instantaneo().envelopes.length, 0);
});

test("falha de escrita injetada e traduzida e nao confirma nada", async function () {
  const backend = Persistencia.criarBackendMemoria();
  backend.falharNaProximaEscrita(new Error("disco cheio"));
  await assert.rejects(function () {
    return backend.transacao(["envelopes"], "readwrite", function (ctx) {
      ctx.inserir("envelopes", envelope());
      ctx.concluir("ok");
    });
  }, function (erro) {
    assert.equal(erro.codigo, "TRANSACAO_FALHOU");
    return true;
  });
  assert.equal(backend.instantaneo().envelopes.length, 0);
});

test("falha de dominio preserva o codigo original", async function () {
  const backend = Persistencia.criarBackendMemoria();
  const propria = new Error("quota");
  propria.codigo = "QUOTA_EXCEDIDA";
  backend.falharNaProximaEscrita(propria);
  await assert.rejects(function () {
    return backend.transacao(["envelopes"], "readwrite", function (ctx) {
      ctx.inserir("envelopes", envelope());
    });
  }, function (erro) {
    assert.equal(erro.codigo, "QUOTA_EXCEDIDA");
    return true;
  });
});

test("script assincrono aborta com TRANSACAO_ASSINCRONA", async function () {
  const backend = Persistencia.criarBackendMemoria();
  await assert.rejects(function () {
    return backend.transacao(["envelopes"], "readwrite", async function (ctx) {
      ctx.inserir("envelopes", envelope());
    });
  }, function (erro) {
    assert.equal(erro.codigo, "TRANSACAO_ASSINCRONA");
    return true;
  });
  assert.equal(backend.instantaneo().envelopes.length, 0);
});

test("escrita em transacao readonly e recusada", async function () {
  const backend = Persistencia.criarBackendMemoria();
  await assert.rejects(function () {
    return backend.transacao(["envelopes"], "readonly", function (ctx) {
      ctx.inserir("envelopes", envelope());
    });
  }, function (erro) {
    assert.equal(erro.codigo, "TRANSACAO_SOMENTE_LEITURA");
    return true;
  });
});

test("journal e append-only na camada de storage", async function () {
  const backend = Persistencia.criarBackendMemoria();
  const evento = { owner_id: OWNER, envelope_id: envelope().envelope_id, tipo: "x" };
  await backend.transacao(["journal"], "readwrite", function (ctx) {
    ctx.inserir("journal", evento);
  });
  await assert.rejects(function () {
    return backend.transacao(["journal"], "readwrite", function (ctx) {
      ctx.gravar("journal", evento);
    });
  }, function (erro) {
    assert.equal(erro.codigo, "JOURNAL_SOMENTE_APPEND");
    return true;
  });
  await assert.rejects(function () {
    return backend.transacao(["journal"], "readwrite", function (ctx) {
      ctx.remover("journal", 1);
    });
  }, function (erro) {
    assert.equal(erro.codigo, "JOURNAL_SOMENTE_APPEND");
    return true;
  });
  assert.equal(backend.instantaneo().journal.length, 1);
});

test("chave duplicada e recusada com VIOLACAO_UNICA", async function () {
  const backend = Persistencia.criarBackendMemoria();
  await backend.transacao(["envelopes"], "readwrite", function (ctx) {
    ctx.inserir("envelopes", envelope());
  });
  await assert.rejects(function () {
    return backend.transacao(["envelopes"], "readwrite", function (ctx) {
      ctx.inserir("envelopes", envelope({ estado: "pending" }));
    });
  }, function (erro) {
    assert.equal(erro.codigo, "VIOLACAO_UNICA");
    return true;
  });
  assert.equal(backend.instantaneo().envelopes[0].estado, "draft");
});

test("sequencia do journal e autoincremental e nunca reutilizada", async function () {
  const backend = Persistencia.criarBackendMemoria();
  const chaves = [];
  await backend.transacao(["journal"], "readwrite", function (ctx) {
    ctx.inserir("journal", { owner_id: OWNER, tipo: "a" }, function (chave) { chaves.push(chave); });
    ctx.inserir("journal", { owner_id: OWNER, tipo: "b" }, function (chave) { chaves.push(chave); });
  });
  assert.deepEqual(chaves, [1, 2]);
  const lista = await backend.transacao(["journal"], "readonly", function (ctx) {
    ctx.listar("journal", function (valores) { ctx.concluir(valores); });
  });
  assert.deepEqual(lista.map(function (e) { return e.seq; }), [1, 2]);
});

test("indice composto respeita todos os componentes", async function () {
  const backend = Persistencia.criarBackendMemoria();
  backend.injetar("attempts", {
    attempt_id: "aaaaaaaa-0000-4000-8000-000000000001",
    owner_id: OWNER,
    envelope_id: envelope().envelope_id,
    attempt_seq: 1
  });
  backend.injetar("attempts", {
    attempt_id: "aaaaaaaa-0000-4000-8000-000000000002",
    owner_id: OWNER,
    envelope_id: envelope().envelope_id,
    attempt_seq: 2
  });
  const lista = await backend.transacao(["attempts"], "readonly", function (ctx) {
    ctx.listarPorIndice(
      "attempts",
      "by_envelope_seq",
      [OWNER, envelope().envelope_id, 1],
      function (valores) { ctx.concluir(valores); }
    );
  });
  assert.equal(lista.length, 1);
  assert.equal(lista[0].attempt_seq, 1);
});

test("coletar entrega resultados na ordem dos pedidos", async function () {
  const backend = Persistencia.criarBackendMemoria();
  backend.injetar("envelopes", envelope());
  const resultado = await backend.transacao(["envelopes", "journal", "meta"], "readonly", function (ctx) {
    Persistencia.coletar(ctx, [
      { op: "contar", loja: "journal" },
      { op: "obter", loja: "envelopes", chave: envelope().envelope_id },
      { op: "listar", loja: "journal" }
    ], function (valores) { ctx.concluir(valores); });
  });
  assert.equal(resultado[0], 0);
  assert.equal(resultado[1].envelope_id, envelope().envelope_id);
  assert.deepEqual(resultado[2], []);
});

test("backend desligado falha antes de abrir transacao", async function () {
  const backend = Persistencia.criarBackendMemoria({ desligado: true });
  await assert.rejects(function () {
    return backend.transacao(["envelopes"], "readonly", function (ctx) {
      ctx.concluir(null);
    });
  }, function (erro) {
    assert.equal(erro.codigo, "IDB_INDISPONIVEL");
    return true;
  });
  backend.religar();
  const ok = await backend.transacao(["envelopes"], "readonly", function (ctx) {
    ctx.concluir("vivo");
  });
  assert.equal(ok, "vivo");
});

test("loja fora do escopo falha com LOJA_FORA_ESCOPO e ctx.lojas reflete o escopo", async function () {
  const backend = Persistencia.criarBackendMemoria();
  await assert.rejects(function () {
    return backend.transacao(["envelopes"], "readonly", function (ctx) {
      assert.deepEqual(ctx.lojas, ["envelopes"]);
      ctx.obter("journal", 1, function (v) { ctx.concluir(v); });
    });
  }, function (erro) {
    assert.equal(erro.codigo, "LOJA_FORA_ESCOPO");
    return true;
  });
});

test("criar backend IndexedDB exige fabrica valida", function () {
  assert.throws(function () {
    Persistencia.criarBackendIndexedDB(null);
  }, function (erro) {
    assert.equal(erro.codigo, "IDB_INDISPONIVEL");
    return true;
  });
});

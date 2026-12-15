"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const Estados = require("../site-fiscal/fiscal-sidecar-v2-estados.js");

const AGORA = "2026-12-13T12:00:00.000Z";
const OWNER = "11111111-1111-4111-8111-111111111111";
const ENV = "e185bed7-4197-529a-81a2-2f5e4c304575";
const CLIENT = "6a48ee0c-bf75-5272-99ee-b6929184be5c";
const ATTEMPT = "aaaaaaaa-0000-4000-8000-000000000001";
const RESPONSE = "aaaaaaaa-0000-4000-8000-000000000002";
const REMOTE = "66666666-6666-4666-8666-666666666666";

function envelope(estado) {
  return {
    estado: estado,
    owner_id: OWNER,
    envelope_id: ENV,
    client_id: CLIENT
  };
}

function prova(over) {
  return Object.assign({
    prova_persistida: true,
    status: "created",
    remote_id: REMOTE,
    owner_id: OWNER,
    envelope_id: ENV,
    client_id: CLIENT,
    response_id: RESPONSE,
    content_sha256: "a".repeat(64),
    components_sha256: "b".repeat(64),
    verificada_em: AGORA,
    persistida_em: AGORA
  }, over || {});
}

function contexto(origem, destino) {
  if (destino === "sending") {
    return { attempt_id: ATTEMPT, fencing_token: 1 };
  }
  if (destino === "finalizing") {
    return { response_id: RESPONSE };
  }
  if (destino === "indeterminate") {
    return { motivo: "SEM_RESPOSTA_PERSISTIDA" };
  }
  if (destino === "conflict") {
    return { motivo: origem === "synced" ? "SYNC_SEM_PROVA" : "HASH_DIVERGENTE" };
  }
  if (destino === "rejected") {
    return { motivo: "REJEICAO_DEFINITIVA", response_id: RESPONSE };
  }
  if (destino === "cancelled") {
    return { motivo: "CANCELAMENTO_LOCAL" };
  }
  if (destino === "synced") {
    return { prova_remota: prova() };
  }
  return {};
}

test("os dez estados obrigatorios existem e sao congelados", function () {
  assert.deepEqual(Estados.ESTADOS, [
    "draft", "pending", "sending", "finalizing", "reconciling",
    "indeterminate", "synced", "conflict", "rejected", "cancelled"
  ]);
  assert.equal(Object.isFrozen(Estados.ESTADOS), true);
  assert.equal(Object.isFrozen(Estados.TRANSICOES), true);
  assert.deepEqual(Estados.TERMINAIS, ["conflict", "rejected", "cancelled"]);
  assert.equal(Estados.TERMINAIS.indexOf("synced"), -1);
  assert.equal(Estados.podeTransicionar("synced", "conflict"), true);
});

test("todas as transicoes da tabela validam com contexto minimo", function () {
  let total = 0;
  const nomes = Object.keys(Estados.TRANSICOES);
  for (const origem of nomes) {
    const destinos = Object.keys(Estados.TRANSICOES[origem]);
    for (const destino of destinos) {
      const descritor = Estados.validarTransicao(
        envelope(origem),
        destino,
        contexto(origem, destino)
      );
      assert.equal(descritor.de, origem);
      assert.equal(descritor.para, destino);
      assert.equal(typeof descritor.acao, "string");
      assert.equal(Estados.podeTransicionar(origem, destino), true);
      total += 1;
    }
  }
  assert.equal(total, 21);
});

test("transicoes proibidas sao rejeitadas", function () {
  const proibidas = [
    ["draft", "sending"],
    ["draft", "synced"],
    ["draft", "conflict"],
    ["pending", "finalizing"],
    ["pending", "synced"],
    ["pending", "rejected"],
    ["pending", "indeterminate"],
    ["sending", "pending"],
    ["sending", "synced"],
    ["sending", "cancelled"],
    ["finalizing", "pending"],
    ["finalizing", "cancelled"],
    ["reconciling", "pending"],
    ["reconciling", "cancelled"],
    ["indeterminate", "pending"],
    ["indeterminate", "synced"],
    ["synced", "pending"],
    ["conflict", "pending"],
    ["rejected", "pending"],
    ["cancelled", "pending"]
  ];
  for (const par of proibidas) {
    assert.equal(Estados.podeTransicionar(par[0], par[1]), false, par.join(" -> "));
    assert.throws(
      function () { Estados.validarTransicao(envelope(par[0]), par[1], contexto(par[0], par[1])); },
      function (erro) {
        assert.equal(erro.codigo, "TRANSICAO_PROIBIDA", par.join(" -> "));
        return true;
      }
    );
  }
});

test("estado desconhecido e rejeitado", function () {
  assert.throws(function () {
    Estados.validarTransicao({ estado: "remote_pending" }, "pending", {});
  }, /estado desconhecido/);
  assert.throws(function () {
    Estados.validarTransicao(envelope("draft"), "uploaded", {});
  }, /estado desconhecido/);
  assert.equal(Estados.estadoValido("draft"), true);
  assert.equal(Estados.estadoValido("uploaded"), false);
});

test("sending exige attempt_id e fencing token", function () {
  assert.throws(function () {
    Estados.validarTransicao(envelope("pending"), "sending", { fencing_token: 1 });
  }, function (erro) {
    assert.equal(erro.codigo, "CONTEXTO_INVALIDO");
    assert.equal(erro.campo, "attempt_id");
    return true;
  });
  assert.throws(function () {
    Estados.validarTransicao(envelope("pending"), "sending", { attempt_id: ATTEMPT, fencing_token: 0 });
  }, function (erro) {
    assert.equal(erro.codigo, "CONTEXTO_INVALIDO");
    assert.equal(erro.campo, "fencing_token");
    return true;
  });
});

test("finalizing exige resposta persistida", function () {
  assert.throws(function () {
    Estados.validarTransicao(envelope("sending"), "finalizing", {});
  }, function (erro) {
    assert.equal(erro.codigo, "CONTEXTO_INVALIDO");
    assert.equal(erro.campo, "response_id");
    return true;
  });
  for (const invalido of ["x", " ", "nao-uuid"]) {
    assert.throws(function () {
      Estados.validarTransicao(envelope("sending"), "finalizing", { response_id: invalido });
    }, function (erro) {
      assert.equal(erro.codigo, "CONTEXTO_INVALIDO");
      assert.equal(erro.campo, "response_id");
      return true;
    }, invalido);
  }
  assert.throws(function () {
    Estados.validarTransicao(envelope("finalizing"), "rejected", {
      motivo: "REJEICAO_DEFINITIVA",
      response_id: "x"
    });
  }, function (erro) {
    assert.equal(erro.codigo, "CONTEXTO_INVALIDO");
    assert.equal(erro.campo, "response_id");
    return true;
  });
});

test("tabela formal completa e fixa para os dez estados", function () {
  assert.deepEqual(Estados.descrever(), {
    draft: ["pending", "cancelled"],
    pending: ["sending", "cancelled", "conflict"],
    sending: ["finalizing", "indeterminate", "reconciling", "conflict"],
    finalizing: ["reconciling", "rejected", "conflict", "indeterminate", "synced"],
    reconciling: ["synced", "rejected", "conflict", "indeterminate"],
    indeterminate: ["reconciling", "conflict"],
    synced: ["conflict"],
    conflict: [],
    rejected: [],
    cancelled: []
  });
});

test("prova remota exige timestamp ISO canonico", function () {
  for (const invalido of ["2026-12-13", "12/13/2026", "2026-12-13T12:00:00Z"]) {
    assert.throws(function () {
      Estados.validarProvaRemota(prova({ verificada_em: invalido }), envelope("finalizing"));
    }, function (erro) {
      assert.equal(erro.codigo, "PROVA_REMOTA_INVALIDA");
      return true;
    }, invalido);
  }
});

test("indeterminate e conflict exigem motivo do vocabulario", function () {
  assert.throws(function () {
    Estados.validarTransicao(envelope("sending"), "indeterminate", {});
  }, /motivo de indeterminate desconhecido/);
  assert.throws(function () {
    Estados.validarTransicao(envelope("sending"), "indeterminate", { motivo: "talvez" });
  }, /motivo de indeterminate desconhecido/);
  assert.throws(function () {
    Estados.validarTransicao(envelope("sending"), "conflict", { motivo: "sem_prova" });
  }, /motivo de conflict desconhecido/);
  assert.equal(Estados.MOTIVOS.indeterminate.includes("LEASE_EXPIRADA"), true);
  assert.equal(Estados.MOTIVOS.conflict.includes("SYNC_SEM_PROVA"), true);
});

test("rejected exige resposta persistida e motivo definitivo", function () {
  assert.throws(function () {
    Estados.validarTransicao(envelope("finalizing"), "rejected", { motivo: "REJEICAO_DEFINITIVA" });
  }, function (erro) {
    assert.equal(erro.codigo, "CONTEXTO_INVALIDO");
    assert.equal(erro.campo, "response_id");
    return true;
  });
  const descritor = Estados.validarTransicao(envelope("finalizing"), "rejected", {
    motivo: "REJEICAO_DEFINITIVA",
    response_id: RESPONSE
  });
  assert.equal(descritor.para, "rejected");
});

test("cancelamento local so existe antes de registrar tentativa", function () {
  const descritor = Estados.validarTransicao(envelope("pending"), "cancelled", {
    motivo: "CANCELAMENTO_LOCAL"
  });
  assert.equal(descritor.para, "cancelled");
  for (const origem of ["sending", "finalizing", "reconciling"]) {
    assert.throws(function () {
      Estados.validarTransicao(envelope(origem), "cancelled", { motivo: "CANCELAMENTO_LOCAL" });
    }, function (erro) {
      assert.equal(erro.codigo, "TRANSICAO_PROIBIDA");
      return true;
    });
  }
});

test("synced sem prova persistida nao e alcancavel", function () {
  assert.throws(function () {
    Estados.validarTransicao(envelope("finalizing"), "synced", {});
  }, function (erro) {
    assert.equal(erro.codigo, "PROVA_REMOTA_INVALIDA");
    return true;
  });
  assert.throws(function () {
    Estados.validarTransicao(envelope("finalizing"), "synced", {
      prova_remota: prova({ prova_persistida: false })
    });
  }, function (erro) {
    assert.equal(erro.codigo, "PROVA_NAO_PERSISTIDA");
    return true;
  });
  assert.throws(function () {
    Estados.validarTransicao(envelope("finalizing"), "synced", {
      prova_remota: prova({ envelope_id: "99999999-9999-4999-8999-999999999999" })
    });
  }, function (erro) {
    assert.equal(erro.codigo, "IDENTIDADE_DIVERGENTE");
    return true;
  });
  assert.throws(function () {
    Estados.validarTransicao(envelope("finalizing"), "synced", {
      prova_remota: prova({ status: "accepted" })
    });
  }, /status remoto desconhecido/);
  const descritor = Estados.validarTransicao(envelope("finalizing"), "synced", {
    prova_remota: prova()
  });
  assert.equal(descritor.para, "synced");
  assert.equal(descritor.prova_remota.remote_id, REMOTE);
});

test("synced so sai por excecao de integridade SYNC_SEM_PROVA", function () {
  assert.throws(function () {
    Estados.validarTransicao(envelope("synced"), "conflict", { motivo: "HASH_DIVERGENTE" });
  }, function (erro) {
    assert.equal(erro.codigo, "MOTIVO_INVALIDO");
    return true;
  });
  const descritor = Estados.validarTransicao(envelope("synced"), "conflict", {
    motivo: "SYNC_SEM_PROVA"
  });
  assert.equal(descritor.para, "conflict");
});

test("descrever expoe a tabela sem permitir mutacao", function () {
  const tabela = Estados.descrever();
  assert.deepEqual(tabela.draft, ["pending", "cancelled"]);
  assert.deepEqual(tabela.synced, ["conflict"]);
  assert.deepEqual(tabela.conflict, []);
  tabela.draft.push("synced");
  assert.deepEqual(Estados.descrever().draft, ["pending", "cancelled"]);
});

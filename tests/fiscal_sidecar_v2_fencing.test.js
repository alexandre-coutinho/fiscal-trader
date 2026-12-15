"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const Fencing = require("../site-fiscal/fiscal-sidecar-v2-fencing.js");

const OWNER = "11111111-1111-4111-8111-111111111111";
const ENV = "e185bed7-4197-529a-81a2-2f5e4c304575";
const ATTEMPT = "aaaaaaaa-0000-4000-8000-000000000001";
const LEASE = "bbbbbbbb-0000-4000-8000-000000000002";
const INICIO = "2026-12-13T12:00:00.000Z";

function relogio(iso) {
  return function () { return iso; };
}

function lease(over) {
  return Fencing.criarLease(Object.assign({
    owner_id: OWNER,
    envelope_id: ENV,
    attempt_id: ATTEMPT,
    fencing_token: 1,
    lease_id: LEASE,
    adquirida_em: INICIO,
    duracao_ms: 60000
  }, over || {}));
}

function tentativa(over) {
  return Object.assign({
    owner_id: OWNER,
    envelope_id: ENV,
    attempt_id: ATTEMPT,
    fencing_token: 1,
    estado: "aberta",
    lease: lease()
  }, over || {});
}

test("lease calcula expiracao a partir do relogio injetado", function () {
  const l = lease();
  assert.equal(l.lease_id, LEASE);
  assert.equal(l.adquirida_em, INICIO);
  assert.equal(l.expira_em, "2026-12-13T12:01:00.000Z");
  assert.equal(Object.isFrozen(l), true);
  assert.equal(Fencing.leaseAtiva(l, { agora: relogio("2026-12-13T12:00:59.999Z") }), true);
  assert.equal(Fencing.leaseAtiva(l, { agora: relogio("2026-12-13T12:01:00.000Z") }), false);
  assert.equal(Fencing.expirou(l, { agora: relogio("2026-12-13T12:00:59.999Z") }), false);
  assert.equal(Fencing.expirou(l, { agora: relogio("2026-12-13T12:01:00.000Z") }), true);
});

test("lease exige UUID, token e duracao validos", function () {
  assert.throws(function () {
    Fencing.criarLease({
      owner_id: OWNER, envelope_id: ENV, attempt_id: ATTEMPT,
      fencing_token: 1, lease_id: "nao-uuid", adquirida_em: INICIO
    });
  }, function (erro) {
    assert.equal(erro.codigo, "LEASE_INVALIDA");
    assert.equal(erro.campo, "lease_id");
    return true;
  });
  assert.throws(function () {
    lease({ fencing_token: 0 });
  }, function (erro) {
    assert.equal(erro.campo, "fencing_token");
    return true;
  });
  assert.throws(function () {
    lease({ duracao_ms: -1 });
  }, function (erro) {
    assert.equal(erro.campo, "duracao_ms");
    return true;
  });
  assert.throws(function () {
    lease({ adquirida_em: "ontem" });
  }, /timestamp ISO canonico/);
  assert.throws(function () {
    lease({ duracao_ms: Fencing.DURACAO_MAXIMA_MS + 1 });
  }, function (erro) {
    assert.equal(erro.codigo, "LEASE_INVALIDA");
    assert.equal(erro.campo, "duracao_ms");
    return true;
  });
  assert.throws(function () {
    lease({ duracao_ms: Number.MAX_SAFE_INTEGER });
  }, function (erro) {
    assert.equal(erro.codigo, "LEASE_INVALIDA");
    return true;
  });
});

test("relogio invalido nunca e aceito", function () {
  assert.throws(function () {
    Fencing.expirou(lease(), { agora: function () { return "agora"; } });
  }, function (erro) {
    assert.equal(erro.codigo, "RELOGIO_INVALIDO");
    return true;
  });
  assert.throws(function () {
    Fencing.expirou(lease(), { agora: function () { return 123; } });
  }, function (erro) {
    assert.equal(erro.codigo, "RELOGIO_INVALIDO");
    return true;
  });
});

test("validarPosse confirma tentativa aberta, token e lease vigente", function () {
  const resultado = Fencing.validarPosse(tentativa(), {
    owner_id: OWNER,
    attempt_id: ATTEMPT,
    fencing_token: 1
  }, { agora: relogio("2026-12-13T12:00:30.000Z") });
  assert.equal(resultado.ok, true);
  assert.equal(resultado.fencing_token, 1);
  assert.equal(Object.isFrozen(resultado), true);
});

test("validarPosse recusa owner, tentativa e estado divergentes", function () {
  const ctx = { owner_id: OWNER, attempt_id: ATTEMPT, fencing_token: 1 };
  assert.throws(function () {
    Fencing.validarPosse(tentativa(), Object.assign({}, ctx, {
      owner_id: "99999999-9999-4999-8999-999999999999"
    }), { agora: relogio(INICIO) });
  }, function (erro) {
    assert.equal(erro.codigo, "TENTATIVA_NAO_PERTENCE");
    return true;
  });
  assert.throws(function () {
    Fencing.validarPosse(tentativa(), Object.assign({}, ctx, {
      attempt_id: "cccccccc-0000-4000-8000-000000000003"
    }), { agora: relogio(INICIO) });
  }, function (erro) {
    assert.equal(erro.codigo, "TENTATIVA_NAO_PERTENCE");
    return true;
  });
  assert.throws(function () {
    Fencing.validarPosse(tentativa({ estado: "concluida" }), ctx, {
      agora: relogio(INICIO)
    });
  }, function (erro) {
    assert.equal(erro.codigo, "TENTATIVA_CONCLUIDA");
    return true;
  });
});

test("lease adulterada nao pertence a tentativa", function () {
  assert.throws(function () {
    Fencing.validarPosse(tentativa({ lease: lease({ attempt_id: "cccccccc-0000-4000-8000-000000000003" }) }), {
      owner_id: OWNER,
      attempt_id: ATTEMPT,
      fencing_token: 1
    }, { agora: relogio(INICIO) });
  }, function (erro) {
    assert.equal(erro.codigo, "LEASE_INVALIDA");
    return true;
  });
});

test("token obsoleto falha com FENCING_INVALIDO", function () {
  assert.throws(function () {
    Fencing.validarPosse(tentativa({ fencing_token: 2, lease: lease({ fencing_token: 2 }) }), {
      owner_id: OWNER,
      attempt_id: ATTEMPT,
      fencing_token: 1
    }, { agora: relogio(INICIO) });
  }, function (erro) {
    assert.equal(erro.codigo, "FENCING_INVALIDO");
    return true;
  });
  assert.throws(function () {
    Fencing.validarPosse(tentativa(), {
      owner_id: OWNER,
      attempt_id: ATTEMPT,
      fencing_token: 1
    }, { agora: relogio("2026-12-13T12:01:00.000Z") });
  }, function (erro) {
    assert.equal(erro.codigo, "LEASE_EXPIRADA");
    return true;
  });
});

test("renovarLease recalcula expiracao sem mudar identidade", function () {
  const t = tentativa();
  const ctx = { owner_id: OWNER, attempt_id: ATTEMPT, fencing_token: 1 };
  const renovada = Fencing.renovarLease(t, ctx, {
    agora: relogio("2026-12-13T12:00:50.000Z"),
    duracaoMs: 120000
  });
  assert.equal(renovada.lease_id, t.lease.lease_id);
  assert.equal(renovada.fencing_token, t.lease.fencing_token);
  assert.equal(renovada.adquirida_em, "2026-12-13T12:00:50.000Z");
  assert.equal(renovada.expira_em, "2026-12-13T12:02:50.000Z");
  assert.equal(Fencing.leaseAtiva(renovada, { agora: relogio("2026-12-13T12:02:49.999Z") }), true);
});

test("renovarLease usa o mesmo instante na posse e na expiracao", function () {
  const t = tentativa();
  const ctx = { owner_id: OWNER, attempt_id: ATTEMPT, fencing_token: 1 };
  let chamadas = 0;
  const relogioInstavel = function () {
    chamadas += 1;
    return chamadas === 1 ? "2026-12-13T12:00:30.000Z" : "2026-12-13T12:01:00.000Z";
  };
  const renovada = Fencing.renovarLease(t, ctx, { agora: relogioInstavel });
  assert.equal(renovada.adquirida_em, "2026-12-13T12:00:30.000Z");
  assert.equal(renovada.expira_em, "2026-12-13T12:01:30.000Z");
  assert.equal(chamadas, 1);
});

test("renovarLease recusa lease expirada e lease adulterada", function () {
  const t = tentativa();
  const ctx = { owner_id: OWNER, attempt_id: ATTEMPT, fencing_token: 1 };
  assert.throws(function () {
    Fencing.renovarLease(t, ctx, { agora: relogio("2026-12-13T12:01:00.000Z") });
  }, function (erro) {
    assert.equal(erro.codigo, "LEASE_EXPIRADA");
    return true;
  });
  assert.throws(function () {
    Fencing.renovarLease(tentativa({
      lease: Object.assign({}, t.lease, { expira_em: "2099-01-01T00:00:00.000Z" })
    }), ctx, { agora: relogio("2026-12-13T12:00:30.000Z") });
  }, function (erro) {
    assert.equal(erro.codigo, "LEASE_INVALIDA");
    assert.equal(erro.campo, "expira_em");
    return true;
  });
});

test("validarPosse recusa expiracao adulterada mesmo se vigente", function () {
  const t = tentativa();
  const adulterada = Object.assign({}, t.lease, { expira_em: "2099-01-01T00:00:00.000Z" });
  assert.throws(function () {
    Fencing.validarPosse(tentativa({ lease: adulterada }), {
      owner_id: OWNER,
      attempt_id: ATTEMPT,
      fencing_token: 1
    }, { agora: relogio(INICIO) });
  }, function (erro) {
    assert.equal(erro.codigo, "LEASE_INVALIDA");
    assert.equal(erro.campo, "expira_em");
    return true;
  });
});

test("lease adquirida muito no futuro e detectada e recusada na posse", function () {
  const futura = lease({ adquirida_em: "2027-12-13T12:00:00.000Z" });
  assert.equal(Fencing.leaseNoFuturo(futura, { agora: relogio(INICIO) }), true);
  assert.equal(Fencing.leaseNoFuturo(lease(), { agora: relogio(INICIO) }), false);
  assert.throws(function () {
    Fencing.validarPosse(tentativa({ lease: futura }), {
      owner_id: OWNER,
      attempt_id: ATTEMPT,
      fencing_token: 1,
      agora_civil: "2026-12-13T12:00:00.000Z"
    }, { agora: relogio("2027-12-13T12:00:01.000Z") });
  }, function (erro) {
    assert.equal(erro.codigo, "LEASE_FUTURA");
    return true;
  });
});

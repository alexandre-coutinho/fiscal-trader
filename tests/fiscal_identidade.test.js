"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const Identidade = require("../site-fiscal/fiscal-identidade.js");
const NotaV2 = require("../site-fiscal/fiscal-nota-v2.js");
const NotaV3 = require("../site-fiscal/fiscal-nota-v3.js");
const fixture = require("./fixtures/nota-v3-sintetica.js");

const OWNER_A = "11111111-1111-4111-8111-111111111111";
const OWNER_B = "22222222-2222-4222-8222-222222222222";
const LOCAL_A = "nota-123";
const LOCAL_B = "id-1720000000000-abcdef";
const LOCAL_C = "a_b-C9";

function erroCodigo(codigo) {
  return function (erro) {
    return erro && erro.codigo === codigo;
  };
}

test("UUIDv5: vetores RFC 4122 para o namespace DNS", function () {
  assert.equal(
    Identidade.uuidV5(Identidade.NAMESPACE_DNS, "www.example.com"),
    "2ed6657d-e927-568b-95e1-2665a8aea6a2"
  );
  assert.equal(
    Identidade.uuidV5(Identidade.NAMESPACE_DNS, "python.org"),
    "886313e1-3b8a-5372-9b90-0c9aee199e5d"
  );
  assert.equal(
    Identidade.uuidV5(Identidade.NAMESPACE_DNS, "nome-com-acento-á"),
    "3de07a5e-6875-5242-9717-c2b04446ddc8"
  );
  assert.equal(
    Identidade.uuidV5(Identidade.NAMESPACE_DNS, "nome-com-astral-𐀀"),
    "ca967e36-3741-51ca-979c-119142cac51b"
  );
  assert.equal(
    Identidade.uuidV5("6ba7b811-9dad-11d1-80b4-00c04fd430c8", "https://example.com"),
    "4fd35a71-71ef-5a55-a9d9-aa75c889a6d0"
  );
  assert.equal(
    Identidade.uuidV5("6ba7b812-9dad-11d1-80b4-00c04fd430c8", "1.3.6.1"),
    "1447fa61-5277-5fef-a9b3-fbc6e44f4af3"
  );
});

test("UUIDv5: a versao e a variante RFC sao aplicadas", function () {
  const valor = Identidade.uuidV5(Identidade.NAMESPACE_DNS, "teste-rfc");
  assert.match(valor, Identidade.UUID_RE);
  assert.equal(valor[14], "5");
  assert.ok(["8", "9", "a", "b"].includes(valor[19]));
});

test("UUIDv5: compatibilidade com a implementacao antiga (DNS)", function () {
  const nomes = [
    "www.example.com",
    "python.org",
    "fiscal-trader:v3:client:" + OWNER_A + ":" + LOCAL_A + ":1",
    "fiscal-trader:v2:envelope:" + OWNER_A + ":" + LOCAL_A + ":2",
    "nome-com-acento-á",
    "nome-com-astral-𐀀"
  ];
  for (const nome of nomes) {
    assert.equal(
      Identidade.uuidV5(Identidade.NAMESPACE_DNS, nome),
      NotaV2.uuidV5(nome),
      nome
    );
  }
});

test("uuidV5 rejeita namespace, nome e Unicode invalidos", function () {
  assert.throws(
    () => Identidade.uuidV5("nao-e-uuid", "x"),
    erroCodigo("UUID_INVALIDO")
  );
  assert.throws(
    () => Identidade.uuidV5(Identidade.NAMESPACE_DNS, null),
    erroCodigo("NOME_INVALIDO")
  );
  assert.throws(
    () => Identidade.uuidV5(Identidade.NAMESPACE_DNS, "a\uD800b"),
    erroCodigo("UNICODE_INVALIDO")
  );
  assert.throws(
    () => Identidade.uuidV5(Identidade.NAMESPACE_DNS, "\uDC00"),
    erroCodigo("UNICODE_INVALIDO")
  );
});

test("client_id: vetores fixos e compatibilidade com o adaptador v3", function () {
  const vetores = [
    [OWNER_A, LOCAL_A, 1, "e3491028-35b6-5356-b55c-1a9d3882e01b"],
    [OWNER_A, LOCAL_A, 2, "d3069e04-2783-564a-832c-766016139292"],
    [OWNER_A, LOCAL_B, 1, "119abc2e-e698-5dd3-90be-677bb2dca9ed"],
    [OWNER_A, LOCAL_B, 2, "33c7f3e0-b232-5055-aafb-fefb62499e1a"],
    [OWNER_B, LOCAL_A, 1, "2164a784-1d48-583f-9ae3-e76e80c7c050"],
    [OWNER_B, LOCAL_A, 2, "86bd5e0e-8746-591c-bb15-5e5f9aa0fece"],
    ["22222222-2222-4222-8222-222222222222",
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", 1,
      "38c8c039-6be0-5a72-96e5-8cf4679464ab"],
    ["22222222-2222-4222-8222-222222222222",
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", 2,
      "fbbf63cf-767e-503c-b461-7dceaccae02b"]
  ];
  for (const [owner, local, versao, esperado] of vetores) {
    assert.equal(Identidade.deriveClientId(owner, local, versao), esperado);
    assert.equal(NotaV3.uuidCliente(owner, local, versao), esperado);
  }
});

test("client_id derivado coincide com o payload sintetico do adaptador v3", function () {
  const nota = fixture.nota();
  const adaptado = NotaV3.adaptarNota(nota, fixture.opcoes());
  assert.equal(adaptado.ok, true, JSON.stringify(adaptado.bloqueios));
  assert.equal(
    Identidade.deriveClientId(fixture.OWNER_ID, nota.id, 1),
    adaptado.payload.p_client_id
  );
});

test("envelope_id: vetores fixos, local e separado do client_id", function () {
  const vetores = [
    [OWNER_A, LOCAL_A, 1, "f02e27ff-8ad5-5b3c-a285-fd415497b40b"],
    [OWNER_A, LOCAL_A, 2, "6bfef997-3cb2-5162-b95a-431bff45a403"],
    [OWNER_A, LOCAL_B, 1, "09af7f9a-9ebb-53d5-a445-c293fe753337"],
    [OWNER_B, LOCAL_A, 1, "8641aece-3c5f-5128-b0fc-0d7a71b07bb4"],
    ["22222222-2222-4222-8222-222222222222",
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", 1,
      "e3db0728-3619-5d7f-936d-cea1a2ca0428"],
    ["22222222-2222-4222-8222-222222222222",
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", 2,
      "efccc37f-db74-51ef-a559-a1b4314d582a"]
  ];
  for (const [owner, local, versao, esperado] of vetores) {
    const envelopeId = Identidade.deriveEnvelopeId(owner, local, versao);
    assert.equal(envelopeId, esperado);
    assert.notEqual(envelopeId, Identidade.deriveClientId(owner, local, versao));
  }
});

test("determinismo: mesma identidade gera o mesmo client_id e envelope_id", function () {
  const c1 = Identidade.deriveClientId(OWNER_A, LOCAL_A, 1);
  const c2 = Identidade.deriveClientId(OWNER_A, LOCAL_A, 1);
  const e1 = Identidade.deriveEnvelopeId(OWNER_A, LOCAL_A, 1);
  const e2 = Identidade.deriveEnvelopeId(OWNER_A, LOCAL_A, 1);
  assert.equal(c1, c2);
  assert.equal(e1, e2);
});

test("isolamento: owner, local_id e versao alteram a identidade", function () {
  const base = Identidade.deriveClientId(OWNER_A, LOCAL_A, 1);
  assert.notEqual(base, Identidade.deriveClientId(OWNER_B, LOCAL_A, 1));
  assert.notEqual(base, Identidade.deriveClientId(OWNER_A, LOCAL_B, 1));
  assert.notEqual(base, Identidade.deriveClientId(OWNER_A, LOCAL_A, 2));
  assert.notEqual(base, Identidade.deriveClientId(OWNER_A, LOCAL_C, 1));
});

test("local_id e preservado, inclusive formato legado e limite de 128", function () {
  assert.equal(Identidade.validarLocalId("id-1720000000000-abcdef"), "id-1720000000000-abcdef");
  assert.equal(Identidade.validarLocalId("a_b-C9"), "a_b-C9");
  assert.equal(
    Identidade.validarLocalId("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"),
    "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
  );
  const limite = "a".repeat(128);
  assert.equal(Identidade.validarLocalId(limite), limite);
  assert.throws(() => Identidade.validarLocalId(""), erroCodigo("LOCAL_ID_INVALIDO"));
  assert.throws(() => Identidade.validarLocalId("a".repeat(129)), erroCodigo("LOCAL_ID_INVALIDO"));
  assert.throws(() => Identidade.validarLocalId(" nota"), erroCodigo("LOCAL_ID_INVALIDO"));
  assert.throws(() => Identidade.validarLocalId("nota:1"), erroCodigo("LOCAL_ID_INVALIDO"));
  assert.throws(() => Identidade.validarLocalId("nota.1"), erroCodigo("LOCAL_ID_INVALIDO"));
  assert.throws(() => Identidade.validarLocalId("nota á"), erroCodigo("LOCAL_ID_INVALIDO"));
});

test("identidade v3 e v2 nao sao intercambiaveis", function () {
  const localUuid = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const v3 = Identidade.deriveClientId(OWNER_B, localUuid, 1);
  assert.equal(v3, "38c8c039-6be0-5a72-96e5-8cf4679464ab");
  assert.notEqual(v3, localUuid);
  assert.equal(NotaV2.uuidV5("fiscal-trader:note:nota-123"),
    "8ba41850-fc4e-5386-98c9-b49338332c14");
  assert.notEqual(Identidade.deriveClientId(OWNER_A, LOCAL_A, 1),
    NotaV2.uuidV5("fiscal-trader:note:" + LOCAL_A));
});

test("UUIDv5: high surrogate no fim e high-high sao rejeitados", function () {
  assert.throws(
    () => Identidade.uuidV5(Identidade.NAMESPACE_DNS, "\uD800"),
    erroCodigo("UNICODE_INVALIDO")
  );
  assert.throws(
    () => Identidade.uuidV5(Identidade.NAMESPACE_DNS, "\uD800\uD800"),
    erroCodigo("UNICODE_INVALIDO")
  );
  try {
    Identidade.uuidV5(Identidade.NAMESPACE_DNS, "a\uD800b");
    assert.fail("deveria falhar");
  } catch (erro) {
    assert.equal(erro.campo, "name");
  }
});

test("owner_id exige UUID canonico minusculo", function () {
  assert.equal(Identidade.validarOwnerId(OWNER_A), OWNER_A);
  assert.throws(
    () => Identidade.validarOwnerId("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa".toUpperCase()),
    erroCodigo("UUID_INVALIDO")
  );
  assert.throws(
    () => Identidade.validarOwnerId("{" + OWNER_A + "}"),
    erroCodigo("UUID_INVALIDO")
  );
  assert.throws(() => Identidade.validarOwnerId(""), erroCodigo("UUID_INVALIDO"));
  assert.throws(() => Identidade.validarOwnerId(null), erroCodigo("UUID_INVALIDO"));
});

test("note_version exige inteiro positivo seguro", function () {
  assert.equal(Identidade.validarNoteVersion(1), 1);
  assert.equal(Identidade.validarNoteVersion(2), 2);
  assert.equal(Identidade.validarNoteVersion(Number.MAX_SAFE_INTEGER), Number.MAX_SAFE_INTEGER);
  for (const valor of [0, -1, 1.5, "1", NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, null]) {
    assert.throws(() => Identidade.validarNoteVersion(valor), erroCodigo("VERSAO_INVALIDA"));
  }
});

test("deriveClientId/deriveEnvelopeId validam todos os componentes", function () {
  assert.throws(
    () => Identidade.deriveClientId("invalido", LOCAL_A, 1),
    erroCodigo("UUID_INVALIDO")
  );
  assert.throws(
    () => Identidade.deriveClientId(OWNER_A, "", 1),
    erroCodigo("LOCAL_ID_INVALIDO")
  );
  assert.throws(
    () => Identidade.deriveClientId(OWNER_A, LOCAL_A, 0),
    erroCodigo("VERSAO_INVALIDA")
  );
  assert.throws(
    () => Identidade.deriveEnvelopeId(OWNER_A, LOCAL_A, 1.1),
    erroCodigo("VERSAO_INVALIDA")
  );
});

test("nomes canonicos usados na derivacao", function () {
  assert.equal(
    Identidade.nomeCliente(OWNER_A, LOCAL_A, 1),
    "fiscal-trader:v3:client:" + OWNER_A + ":" + LOCAL_A + ":1"
  );
  assert.equal(
    Identidade.nomeEnvelope(OWNER_A, LOCAL_B, 2),
    "fiscal-trader:v2:envelope:" + OWNER_A + ":" + LOCAL_B + ":2"
  );
});

test("sem rede, storage, DOM ou inicializacao automatica", function () {
  const fonte = fs.readFileSync(
    path.join(__dirname, "..", "site-fiscal", "fiscal-identidade.js"),
    "utf8"
  );
  assert.doesNotMatch(fonte, /\bfetch\s*\(/);
  assert.doesNotMatch(fonte, /localStorage|indexedDB|sessionStorage/);
  assert.doesNotMatch(fonte, /\bdocument\b|\bwindow\b/);
  assert.doesNotMatch(fonte, /\bcreateClient\b|\.schema\s*\(|\.rpc\s*\(/);
  assert.doesNotMatch(fonte, /\brequire\s*\(/);
  assert.doesNotMatch(fonte, /\bprocess\b|\bBuffer\b/);
});

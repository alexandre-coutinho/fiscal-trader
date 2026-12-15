"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const Canonico = require("../site-fiscal/fiscal-envelope-canonico.js");
const NotaV3 = require("../site-fiscal/fiscal-nota-v3.js");
const fixture = require("./fixtures/nota-v3-sintetica.js");

function erroCodigo(codigo) {
  return function (erro) {
    return erro && erro.codigo === codigo;
  };
}

/* Serializacao de fixtures de teste ja conhecidas como valores JSON planos.
   Nao e usada pela API de producao: a fronteira confiavel recebe texto. */
function textoJson(valor) {
  return JSON.stringify(valor);
}

function vetorCompleto() {
  return {
    b: 1,
    aa: 2,
    n: -0,
    s: "á",
    arr: [1, 2],
    z: null
  };
}

function aninhar(n) {
  let valor = 1;
  for (let i = 0; i < n; i++) valor = { a: valor };
  return valor;
}

test("vetores canonicos basicos", function () {
  assert.equal(Canonico.PROFILE, "fiscal-envelope-json-v1");
  assert.equal(Canonico.HASH_PREFIX, "fiscal-envelope-v1\n");
  assert.equal(Canonico.canonicalJson(null), "null");
  assert.equal(Canonico.canonicalJson(true), "true");
  assert.equal(Canonico.canonicalJson(false), "false");
  assert.equal(Canonico.canonicalJson(0), "0");
  assert.equal(Canonico.canonicalJson(-0), "0");
  assert.equal(Canonico.canonicalJson(10.5), "10.5");
  assert.equal(Canonico.canonicalJson("x"), '"x"');
  assert.equal(Canonico.canonicalJson({}), "{}");
  assert.equal(Canonico.canonicalJson([]), "[]");
});

test("ordenacao de chaves e independente da ordem de insercao", async function () {
  const a = { b: 2, aa: 1, a: 3 };
  const b = { a: 3, b: 2, aa: 1 };
  assert.equal(Canonico.canonicalJson(a), '{"a":3,"aa":1,"b":2}');
  assert.equal(Canonico.canonicalJson(a), Canonico.canonicalJson(b));
  assert.equal(await Canonico.sha256Hex(a), await Canonico.sha256Hex(b));
  assert.equal(
    await Canonico.hashEnvelope(textoJson(a)),
    await Canonico.hashEnvelope(textoJson(b))
  );
});

test("arrays preservam ordem", async function () {
  assert.equal(Canonico.canonicalJson([1, 2, 3]), "[1,2,3]");
  assert.notEqual(
    await Canonico.sha256Hex([1, 2, 3]),
    await Canonico.sha256Hex([3, 2, 1])
  );
});

test("numeros: zero negativo, inteiros, decimais e exponenciais", function () {
  assert.equal(Canonico.canonicalJson(-0), "0");
  assert.equal(Canonico.canonicalJson(10), "10");
  assert.equal(Canonico.canonicalJson(10.5), "10.5");
  assert.equal(
    Canonico.canonicalJson({ e: 1e21, small: 1e-7, n: 10.5 }),
    '{"e":1e+21,"n":10.5,"small":1e-7}'
  );
});

test("strings Unicode e caracteres de controle", function () {
  assert.equal(
    Canonico.canonicalJson({ a: "linha\ncom\tcontrole", b: -0.5 }),
    '{"a":"linha\\ncom\\tcontrole","b":-0.5}'
  );
  assert.equal(Canonico.canonicalJson("á"), '"á"');
  assert.equal(Canonico.canonicalJson("𐀀"), '"𐀀"');
});

test("nao normaliza Unicode", function () {
  assert.notEqual(
    Canonico.canonicalJson("\u00e9"),
    Canonico.canonicalJson("e\u0301")
  );
});

test("ordenacao UTF-16 e deterministica", function () {
  const valor = {};
  valor["\uE000"] = 2;
  valor["\u{10000}"] = 1;
  assert.equal(Canonico.canonicalJson(valor), '{"𐀀":1,"":2}');
});

test("objeto com prototipo null e aceito", function () {
  const valor = Object.create(null);
  valor.b = 2;
  valor.a = 1;
  assert.equal(Canonico.canonicalJson(valor), '{"a":1,"b":2}');
});

test("chave __proto__ propria nao colide com o prototipo", function () {
  const valor = Object.create(null);
  Object.defineProperty(valor, "__proto__", {
    value: 1,
    enumerable: true,
    configurable: true,
    writable: true
  });
  assert.equal(Canonico.canonicalJson(valor), '{"__proto__":1}');
});

test("vetor completo: canonicalJson, bytes e SHA-256 independentes", async function () {
  const entrada = vetorCompleto();
  const esperado = '{"aa":2,"arr":[1,2],"b":1,"n":0,"s":"á","z":null}';
  const canonical = Canonico.canonicalJson(entrada);
  assert.equal(canonical, esperado);
  const bytes = new TextEncoder().encode(canonical);
  assert.equal(
    Buffer.from(bytes).toString("hex"),
    "7b226161223a322c22617272223a5b312c325d2c2262223a312c226e223a302c2273223a22c3a1222c227a223a6e756c6c7d"
  );
  assert.equal(bytes.length, 50);
  assert.equal(
    await Canonico.sha256Hex(entrada),
    "2502d49653e3c452aa766fb5ed53e788d1db858d2cd13afd2db55b4f8109d5e7"
  );
  assert.equal(
    await Canonico.hashEnvelope(textoJson(entrada)),
    "d636e360c48680d6bf95dd1bedc019834a417681053205cb0981202724c6b15f"
  );
});

test("envelope sintetico do adaptador v3 e canonicalizavel", async function () {
  const adaptado = NotaV3.adaptarNota(fixture.nota(), fixture.opcoes());
  assert.equal(adaptado.ok, true, JSON.stringify(adaptado.bloqueios));
  /* O payload e produzido por um construtor de dominio validado pelo
     adaptador v3; a serializacao abaixo e apenas a fonte textual do teste. */
  const textoPayload = textoJson(adaptado.payload);
  const hash = await Canonico.hashEnvelope(textoPayload);
  const copia = JSON.parse(textoPayload);
  assert.equal(await Canonico.hashEnvelope(textoJson(copia)), hash);
  assert.equal(await Canonico.verifyEnvelopeHash(textoJson(copia), hash), true);
});

test("sha256Hex e hashEnvelope sao hashes distintos", async function () {
  const entrada = { a: 1 };
  const semPrefixo = await Canonico.sha256Hex(entrada);
  const comPrefixo = await Canonico.hashEnvelope(textoJson(entrada));
  assert.match(semPrefixo, /^[0-9a-f]{64}$/);
  assert.match(comPrefixo, /^[0-9a-f]{64}$/);
  assert.notEqual(semPrefixo, comPrefixo);
});

test("WebCrypto ausente falha de forma tipada, sem fallback", async function () {
  const descritor = Object.getOwnPropertyDescriptor(globalThis, "crypto");
  Object.defineProperty(globalThis, "crypto", {
    value: undefined,
    configurable: true
  });
  try {
    await assert.rejects(
      () => Canonico.hashEnvelope(textoJson({ a: 1 })),
      erroCodigo("CRYPTO_INDISPONIVEL")
    );
  } finally {
    Object.defineProperty(globalThis, "crypto", descritor);
  }
});

test("sha256Texto usa vetor criptografico conhecido", async function () {
  assert.equal(
    await Canonico.sha256Texto("abc"),
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
  );
});

test("verifyEnvelopeHash recalcula e compara", async function () {
  const entrada = vetorCompleto();
  const textoEntrada = textoJson(entrada);
  const hash = await Canonico.hashEnvelope(textoEntrada);
  assert.equal(await Canonico.verifyEnvelopeHash(textoEntrada, hash), true);
  assert.equal(
    await Canonico.verifyEnvelopeHash(textoEntrada, "0".repeat(64)),
    false
  );
  await assert.rejects(
    () => Canonico.verifyEnvelopeHash(textoEntrada, "invalido"),
    erroCodigo("HASH_INVALIDO")
  );
  await assert.rejects(
    () => Canonico.verifyEnvelopeHash(textoEntrada, "A".repeat(64)),
    erroCodigo("HASH_INVALIDO")
  );
});

test("alteracao de valor ou tipo altera o hash", async function () {
  const base = await Canonico.hashEnvelope(textoJson({ a: 1 }));
  assert.notEqual(base, await Canonico.hashEnvelope(textoJson({ a: 2 })));
  assert.notEqual(base, await Canonico.hashEnvelope(textoJson({ a: "1" })));
  assert.notEqual(base, await Canonico.hashEnvelope(textoJson({ a: true })));
});

test("built-ins com prototipo resetado continuam rejeitados", function () {
  const casos = [
    ["Date", new Date(0)],
    ["Map", new Map([["a", 1]])],
    ["Set", new Set([1])],
    ["Uint8Array", new Uint8Array([1, 2])],
    ["DataView", new DataView(new ArrayBuffer(2))],
    ["Number", new Number(1)],
    ["String", new String("x")],
    ["Boolean", new Boolean(true)],
    ["RegExp", /x/],
    ["Error", new Error("x")],
    ["WeakMap", new WeakMap()],
    ["WeakSet", new WeakSet()]
  ];
  for (const [nome, valor] of casos) {
    Object.setPrototypeOf(valor, Object.prototype);
    assert.throws(
      () => Canonico.canonicalJson(valor),
      erroCodigo("TIPO_INVALIDO"),
      nome
    );
  }
});

test("built-ins adicionais com prototipo resetado", function () {
  const casos = [
    ["ArrayBuffer", new ArrayBuffer(8)],
    ["SharedArrayBuffer", typeof SharedArrayBuffer === "function" ? new SharedArrayBuffer(8) : null],
    ["WeakRef", typeof WeakRef === "function" ? new WeakRef({}) : null],
    ["FinalizationRegistry", typeof FinalizationRegistry === "function"
      ? new FinalizationRegistry(function () {})
      : null],
    ["Symbol", Object(Symbol("x"))],
    ["BigInt", Object(1n)],
    ["URL", typeof URL === "function" ? new URL("https://example.com") : null],
    ["URLSearchParams", typeof URLSearchParams === "function" ? new URLSearchParams("a=1") : null],
    ["AbortController", typeof AbortController === "function" ? new AbortController() : null]
  ].filter(function (item) { return item[1]; });
  for (const [nome, valor] of casos) {
    Object.setPrototypeOf(valor, Object.prototype);
    valor.propriedadeAdversaria = 1;
    assert.throws(
      () => Canonico.canonicalJson(valor),
      erroCodigo("TIPO_INVALIDO"),
      nome
    );
  }
});

test("Promise com prototipo intacto e rejeitada; reset e limitacao documentada", function () {
  assert.throws(
    () => Canonico.canonicalJson(Promise.resolve(1)),
    erroCodigo("TIPO_INVALIDO")
  );
  const promessa = Promise.resolve(1);
  Object.setPrototypeOf(promessa, Object.prototype);
  /* O test runner do Node pode anexar simbolos proprios de async_hooks.
     Removê-los isola o caso de protótipo resetado sem simbolos. */
  for (const simbolo of Object.getOwnPropertySymbols(promessa)) {
    delete promessa[simbolo];
  }
  promessa.propriedadeAdversaria = 1;
  /* Nao existe brand check puro de Promise: then/finally anexam reacoes.
     A fronteira de integracao deve garantir dados JSON. */
  assert.equal(
    Canonico.canonicalJson(promessa),
    '{"propriedadeAdversaria":1}'
  );
});

test("Proxy revogado e rejeitado sem inspecao pela API de texto", async function () {
  const revogavel = Proxy.revocable({}, {});
  revogavel.revoke();
  assert.throws(
    () => Canonico.canonicalJson(revogavel.proxy),
    erroCodigo("ESTRUTURA_INVALIDA")
  );
  await assert.rejects(
    () => Canonico.hashEnvelope(revogavel.proxy),
    erroCodigo("TIPO_INVALIDO")
  );
  await assert.rejects(
    () => Canonico.verifyEnvelopeHash(revogavel.proxy, "0".repeat(64)),
    erroCodigo("TIPO_INVALIDO")
  );
});

test("hashEnvelope exige objeto JSON na raiz", async function () {
  for (const textoRaiz of ["null", "42", "\"x\"", "[1]"]) {
    await assert.rejects(
      () => Canonico.hashEnvelope(textoRaiz),
      erroCodigo("RAIZ_INVALIDA")
    );
  }
  for (const valor of [null, 42, [1], {}, Promise.resolve(1)]) {
    await assert.rejects(
      () => Canonico.hashEnvelope(valor),
      erroCodigo("TIPO_INVALIDO")
    );
  }
});

test("limite de 4 MiB e fixado nos dois lados", function () {
  assert.equal(Canonico.MAX_BYTES, 4 * 1024 * 1024);
  const exato = "a".repeat(Canonico.MAX_BYTES - 2);
  assert.equal(new TextEncoder().encode(Canonico.canonicalJson(exato)).length,
    Canonico.MAX_BYTES);
  assert.throws(
    () => Canonico.canonicalJson("a".repeat(Canonico.MAX_BYTES - 1)),
    erroCodigo("TAMANHO_EXCEDIDO")
  );
  const multibyte = [
    ["á", 2],
    ["€", 3],
    ["𐀀", 4]
  ];
  for (const [caractere, bytes] of multibyte) {
    const quantidade = Math.floor((Canonico.MAX_BYTES - 2) / bytes);
    const texto = caractere.repeat(quantidade);
    assert.equal(
      new TextEncoder().encode(Canonico.canonicalJson(texto)).length,
      2 + bytes * quantidade
    );
    assert.throws(
      () => Canonico.canonicalJson(caractere.repeat(quantidade + 1)),
      erroCodigo("TAMANHO_EXCEDIDO")
    );
  }
});

test("hashEnvelope aceita o limite exato de 4 MiB", async function () {
  const envelope = { k: "a".repeat(Canonico.MAX_BYTES - 8) };
  assert.equal(
    new TextEncoder().encode(Canonico.canonicalJson(envelope)).length,
    Canonico.MAX_BYTES
  );
  const textoEnvelope = textoJson(envelope);
  const hash = await Canonico.hashEnvelope(textoEnvelope);
  assert.equal(await Canonico.verifyEnvelopeHash(textoEnvelope, hash), true);
  await assert.rejects(
    () => Canonico.hashEnvelope(textoJson({ k: "a".repeat(Canonico.MAX_BYTES - 7) })),
    erroCodigo("TAMANHO_EXCEDIDO")
  );
});

test("valores proibidos sao rejeitados explicitamente", async function () {
  const casos = [
    undefined,
    function () {},
    Symbol("x"),
    10n,
    NaN,
    Infinity,
    -Infinity,
    new Date(0),
    new Map(),
    new Set(),
    /x/,
    new Uint8Array([1, 2]),
    new DataView(new ArrayBuffer(2)),
    new Number(1),
    new String("x"),
    new Boolean(true),
    new Error("x"),
    Promise.resolve(1),
    new (class Exemplo {})()
  ];
  for (const valor of casos) {
    assert.throws(
      () => Canonico.canonicalJson(valor),
      (erro) => erro instanceof Canonico.FiscalEnvelopeCanonicoError,
      String(valor)
    );
  }
  await assert.rejects(() => Canonico.sha256Hex(undefined), erroCodigo("TIPO_INVALIDO"));
});

test("undefined dentro de objeto/array nao e descartado", function () {
  assert.throws(
    () => Canonico.canonicalJson({ a: undefined }),
    erroCodigo("TIPO_INVALIDO")
  );
  assert.throws(
    () => Canonico.canonicalJson([undefined]),
    erroCodigo("TIPO_INVALIDO")
  );
});

test("arrays esparsos, propriedades extras e subclasse sao rejeitados", function () {
  assert.throws(
    () => Canonico.canonicalJson(new Array(2)),
    erroCodigo("ARRAY_ESPARSO")
  );
  const comExtra = [1];
  comExtra.foo = 2;
  assert.throws(
    () => Canonico.canonicalJson(comExtra),
    erroCodigo("ARRAY_INVALIDO")
  );
  class ArrayDeClasse extends Array {}
  assert.throws(
    () => Canonico.canonicalJson(ArrayDeClasse.from([1, 2])),
    erroCodigo("TIPO_INVALIDO")
  );
});

test("accessor, indice nao enumeravel e simbolo em array sao rejeitados", function () {
  const comGetter = [1];
  Object.defineProperty(comGetter, "0", {
    enumerable: true,
    configurable: true,
    get: function () { return 1; }
  });
  assert.throws(
    () => Canonico.canonicalJson(comGetter),
    erroCodigo("GETTER_PROIBIDO")
  );

  const naoEnumeravel = [1];
  Object.defineProperty(naoEnumeravel, "0", {
    value: 1,
    enumerable: false,
    configurable: true,
    writable: true
  });
  assert.throws(
    () => Canonico.canonicalJson(naoEnumeravel),
    erroCodigo("PROPRIEDADE_NAO_ENUMERAVEL")
  );

  const comSimbolo = [1];
  comSimbolo[Symbol("x")] = 2;
  assert.throws(
    () => Canonico.canonicalJson(comSimbolo),
    erroCodigo("CHAVE_INVALIDA")
  );
});

test("getter/setter nao e executado e e rejeitado", function () {
  let executou = false;
  const valor = {};
  Object.defineProperty(valor, "a", {
    enumerable: true,
    configurable: true,
    get: function () {
      executou = true;
      return 1;
    }
  });
  assert.throws(
    () => Canonico.canonicalJson(valor),
    erroCodigo("GETTER_PROIBIDO")
  );
  assert.equal(executou, false);

  let setterExecutou = false;
  const somenteSetter = {};
  Object.defineProperty(somenteSetter, "a", {
    enumerable: true,
    configurable: true,
    set: function () {
      setterExecutou = true;
    }
  });
  assert.throws(
    () => Canonico.canonicalJson(somenteSetter),
    erroCodigo("GETTER_PROIBIDO")
  );
  assert.equal(setterExecutou, false);
});

test("propriedade nao enumeravel e chave simbolica sao rejeitadas", function () {
  const oculto = {};
  Object.defineProperty(oculto, "a", {
    value: 1,
    enumerable: false,
    configurable: true,
    writable: true
  });
  assert.throws(
    () => Canonico.canonicalJson(oculto),
    erroCodigo("PROPRIEDADE_NAO_ENUMERAVEL")
  );

  const simbolico = { a: 1 };
  simbolico[Symbol("x")] = 2;
  assert.throws(
    () => Canonico.canonicalJson(simbolico),
    erroCodigo("CHAVE_INVALIDA")
  );
});

test("surrogate UTF-16 isolado em string ou chave e rejeitado", async function () {
  assert.throws(
    () => Canonico.canonicalJson("\uD800"),
    erroCodigo("UNICODE_INVALIDO")
  );
  const valor = {};
  valor["\uD800"] = 1;
  assert.throws(
    () => Canonico.canonicalJson(valor),
    erroCodigo("UNICODE_INVALIDO")
  );
  await assert.rejects(
    () => Canonico.sha256Texto("\uD800"),
    erroCodigo("UNICODE_INVALIDO")
  );
});

test("getter de Symbol.toStringTag nao e executado e e rejeitado", function () {
  let executou = false;
  const valor = {};
  Object.defineProperty(valor, Symbol.toStringTag, {
    enumerable: true,
    configurable: true,
    get: function () {
      executou = true;
      delete valor[Symbol.toStringTag];
      return "Object";
    }
  });
  assert.throws(
    () => Canonico.canonicalJson(valor),
    erroCodigo("GETTER_PROIBIDO")
  );
  assert.equal(executou, false);

  let executouDate = false;
  const data = new Date(0);
  Object.setPrototypeOf(data, Object.prototype);
  Object.defineProperty(data, Symbol.toStringTag, {
    enumerable: true,
    configurable: true,
    get: function () {
      executouDate = true;
      delete data[Symbol.toStringTag];
      return "Object";
    }
  });
  assert.throws(
    () => Canonico.canonicalJson(data),
    erroCodigo("GETTER_PROIBIDO")
  );
  assert.equal(executouDate, false);
});

test("proxy revogado falha de forma tipada", function () {
  const par = Proxy.revocable({ a: 1 }, {});
  par.revoke();
  assert.throws(
    () => Canonico.canonicalJson(par.proxy),
    erroCodigo("ESTRUTURA_INVALIDA")
  );
});

test("referencias circulares sao rejeitadas", function () {
  const valor = {};
  valor.a = valor;
  assert.throws(
    () => Canonico.canonicalJson(valor),
    erroCodigo("REFERENCIA_CIRCULAR")
  );
});

test("profundidade 32 e aceita; 33 e rejeitada", function () {
  assert.doesNotThrow(() => Canonico.canonicalJson(aninhar(32)));
  assert.throws(
    () => Canonico.canonicalJson(aninhar(33)),
    erroCodigo("PROFUNDIDADE_EXCEDIDA")
  );
});

test("limite de 4 MiB e aplicado antes do hash", async function () {
  const valor = { s: "a".repeat(Canonico.MAX_BYTES) };
  assert.throws(
    () => Canonico.canonicalJson(valor),
    erroCodigo("TAMANHO_EXCEDIDO")
  );
  await assert.rejects(
    () => Canonico.hashEnvelope(textoJson(valor)),
    erroCodigo("TAMANHO_EXCEDIDO")
  );
});

test("sem rede, storage, DOM ou inicializacao automatica", function () {
  const fonte = fs.readFileSync(
    path.join(__dirname, "..", "site-fiscal", "fiscal-envelope-canonico.js"),
    "utf8"
  );
  assert.doesNotMatch(fonte, /\bfetch\s*\(/);
  assert.doesNotMatch(fonte, /localStorage|indexedDB|sessionStorage/);
  assert.doesNotMatch(fonte, /\bdocument\b|\bwindow\b/);
  assert.doesNotMatch(fonte, /\bcreateClient\b|\.schema\s*\(|\.rpc\s*\(/);
  assert.doesNotMatch(fonte, /\brequire\s*\(/);
  assert.doesNotMatch(fonte, /\bprocess\b|\bBuffer\b/);
});

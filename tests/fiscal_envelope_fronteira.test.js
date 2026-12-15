"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const Canonico = require("../site-fiscal/fiscal-envelope-canonico.js");

function erroCodigo(codigo) {
  return function (erro) {
    return erro && erro.codigo === codigo;
  };
}

function bytesUtf8(texto) {
  return new TextEncoder().encode(texto).length;
}

function textoComNos(total) {
  const quantidade = total - 2;
  return '{"a":[' + new Array(quantidade).fill("0").join(",") + "]}";
}

function textoComConteineres(total) {
  const quantidade = total - 2;
  return '{"a":[' + new Array(quantidade).fill("{}").join(",") + "]}";
}

function aninharTexto(niveis) {
  let texto = "1";
  for (let i = 0; i < niveis; i++) texto = '{"a":' + texto + "}";
  return texto;
}

function contarArvore(valor) {
  let nos = 0;
  let conteineres = 0;
  const pendentes = [valor];
  while (pendentes.length > 0) {
    const atual = pendentes.pop();
    nos += 1;
    if (atual !== null && typeof atual === "object") {
      conteineres += 1;
      if (Array.isArray(atual)) {
        for (const item of atual) pendentes.push(item);
      } else {
        for (const chave of Object.keys(atual)) pendentes.push(atual[chave]);
      }
    }
  }
  return { nos: nos, conteineres: conteineres };
}

test("fronteira rejeita qualquer entrada nao-string antes de inspecionar", async function () {
  let getterExecutou = false;
  let toJSONExecutou = false;
  let proxyGetExecutou = false;
  const comGetter = {};
  Object.defineProperty(comGetter, "a", {
    enumerable: true,
    configurable: true,
    get: function () {
      getterExecutou = true;
      return 1;
    }
  });
  const comToJSON = {
    toJSON: function () {
      toJSONExecutou = true;
      return {};
    }
  };
  const proxy = new Proxy({}, {
    get: function () {
      proxyGetExecutou = true;
      return 1;
    },
    ownKeys: function () {
      proxyGetExecutou = true;
      return [];
    }
  });
  const promessa = Promise.resolve(1);
  const promessaResetada = Promise.resolve(2);
  Object.setPrototypeOf(promessaResetada, Object.prototype);
  for (const simbolo of Object.getOwnPropertySymbols(promessaResetada)) {
    delete promessaResetada[simbolo];
  }
  const revogavel = Proxy.revocable({}, {});
  revogavel.revoke();

  const casos = [
    undefined,
    null,
    0,
    1,
    true,
    {},
    [],
    [1],
    new Date(0),
    new Map(),
    new Set(),
    new ArrayBuffer(8),
    promessa,
    promessaResetada,
    comGetter,
    comToJSON,
    proxy,
    revogavel.proxy,
    function () {},
    Symbol("x"),
    10n
  ];
  if (typeof SharedArrayBuffer === "function") {
    casos.push(new SharedArrayBuffer(8));
  }
  if (typeof WeakRef === "function") {
    casos.push(new WeakRef({}));
  }
  if (typeof WeakMap === "function") {
    casos.push(new WeakMap());
  }

  for (let i = 0; i < casos.length; i++) {
    assert.throws(
      () => Canonico.canonicalJsonFromText(casos[i]),
      erroCodigo("TIPO_INVALIDO"),
      "caso " + i
    );
  }
  await assert.rejects(
    () => Canonico.hashEnvelope(promessa),
    erroCodigo("TIPO_INVALIDO")
  );
  await assert.rejects(
    () => Canonico.hashEnvelope(promessaResetada),
    erroCodigo("TIPO_INVALIDO")
  );
  await assert.rejects(
    () => Canonico.verifyEnvelopeHash(comGetter, "0".repeat(64)),
    erroCodigo("TIPO_INVALIDO")
  );

  assert.equal(getterExecutou, false);
  assert.equal(toJSONExecutou, false);
  assert.equal(proxyGetExecutou, false);
});

test("Promise nao recebe then nem handlers durante a rejeicao", function () {
  const thenOriginal = Promise.prototype.then;
  let chamadasThen = 0;
  Promise.prototype.then = function () {
    chamadasThen += 1;
    return thenOriginal.apply(this, arguments);
  };
  try {
    const promessa = Promise.resolve(1);
    const promessaResetada = Promise.resolve(2);
    Object.setPrototypeOf(promessaResetada, Object.prototype);
    for (const simbolo of Object.getOwnPropertySymbols(promessaResetada)) {
      delete promessaResetada[simbolo];
    }
    assert.throws(
      () => Canonico.canonicalJsonFromText(promessa),
      erroCodigo("TIPO_INVALIDO")
    );
    assert.throws(
      () => Canonico.canonicalJsonFromText(promessaResetada),
      erroCodigo("TIPO_INVALIDO")
    );
    assert.equal(chamadasThen, 0);
  } finally {
    Promise.prototype.then = thenOriginal;
  }
});

test("hashEnvelope rejeita Promise sem chamar then", async function () {
  const thenOriginal = Promise.prototype.then;
  let chamadasThen = 0;
  Promise.prototype.then = function () {
    chamadasThen += 1;
    return thenOriginal.apply(this, arguments);
  };
  let rejeitada;
  try {
    rejeitada = Canonico.hashEnvelope(Promise.resolve(1));
  } finally {
    Promise.prototype.then = thenOriginal;
  }
  assert.equal(chamadasThen, 0);
  await assert.rejects(
    () => rejeitada,
    erroCodigo("TIPO_INVALIDO")
  );
});

test("getter e toJSON nao sao executados e o objeto nao e modificado", function () {
  let getterExecutou = false;
  let toJSONExecutou = false;
  const valor = {
    a: 1,
    toJSON: function () {
      toJSONExecutou = true;
      return { a: 2 };
    }
  };
  Object.defineProperty(valor, "b", {
    enumerable: true,
    configurable: true,
    get: function () {
      getterExecutou = true;
      return 2;
    }
  });
  const antes = Object.getOwnPropertyDescriptors(valor);

  assert.throws(
    () => Canonico.canonicalJsonFromText(valor),
    erroCodigo("TIPO_INVALIDO")
  );
  assert.equal(getterExecutou, false);
  assert.equal(toJSONExecutou, false);
  assert.deepEqual(Object.getOwnPropertyDescriptors(valor), antes);
});

test("vetores de texto sao deterministicos e independentes de whitespace/ordem", async function () {
  const texto = [
    "{",
    '  "b": 1,',
    '  "aa": 2,',
    '  "n": -0,',
    '  "s": "á",',
    '  "arr": [1, 2],',
    '  "z": null',
    "}"
  ].join("\n");
  const textoReordenado =
    '{"z":null,"arr":[1,2],"s":"á","n":0,"aa":2,"b":1}';
  const esperado =
    '{"aa":2,"arr":[1,2],"b":1,"n":0,"s":"á","z":null}';

  assert.equal(Canonico.canonicalJsonFromText(texto), esperado);
  assert.equal(Canonico.canonicalJsonFromText(textoReordenado), esperado);
  const hash = await Canonico.hashEnvelope(texto);
  assert.equal(
    hash,
    "d636e360c48680d6bf95dd1bedc019834a417681053205cb0981202724c6b15f"
  );
  assert.equal(await Canonico.hashEnvelope(textoReordenado), hash);
  assert.equal(await Canonico.hashEnvelope(texto), hash);
  assert.equal(await Canonico.verifyEnvelopeHash(texto, hash), true);
});

test("verifyEnvelopeHash valida tipo do texto antes do formato do hash", async function () {
  await assert.rejects(
    () => Canonico.verifyEnvelopeHash({}, "invalido"),
    erroCodigo("TIPO_INVALIDO")
  );
  await assert.rejects(
    () => Canonico.verifyEnvelopeHash("{}", "invalido"),
    erroCodigo("HASH_INVALIDO")
  );
});

test("raiz precisa ser objeto JSON", function () {
  for (const texto of ["null", "true", "false", "0", "-0", "1.5", "\"x\"", "[]", "[1]"]) {
    assert.throws(
      () => Canonico.canonicalJsonFromText(texto),
      erroCodigo("RAIZ_INVALIDA"),
      texto
    );
  }
});

test("JSON invalido no inicio ou no fim e rejeitado", function () {
  const casos = [
    "",
    "{",
    '{"a":}',
    '{"a":1',
    '{"a":1}x',
    '{"a":1} {"b":2}',
    '\u0000{"a":1}',
    '{"a":1}\u0000'
  ];
  for (const texto of casos) {
    assert.throws(
      () => Canonico.canonicalJsonFromText(texto),
      erroCodigo("JSON_INVALIDO"),
      JSON.stringify(texto)
    );
  }
});

test("UTF-8 multibyte e preservado sem normalizacao", function () {
  const texto = '{"á":"€𐀀","e":"é"}';
  assert.equal(Canonico.canonicalJsonFromText(texto), '{"e":"é","á":"€𐀀"}');
  assert.equal(bytesUtf8(Canonico.canonicalJsonFromText(texto)), bytesUtf8('{"e":"é","á":"€𐀀"}'));
});

test("limite de bytes UTF-8: exato e um byte acima", function () {
  const exato = '{"a":"' + "a".repeat(Canonico.MAX_BYTES - 8) + '"}';
  assert.equal(bytesUtf8(exato), Canonico.MAX_BYTES);
  assert.equal(Canonico.canonicalJsonFromText(exato), exato);

  const acima = '{"a":"' + "a".repeat(Canonico.MAX_BYTES - 7) + '"}';
  assert.equal(bytesUtf8(acima), Canonico.MAX_BYTES + 1);
  assert.throws(
    () => Canonico.canonicalJsonFromText(acima),
    erroCodigo("TAMANHO_EXCEDIDO")
  );
});

test("limite de bytes UTF-8 com multibyte: exato e acima", function () {
  const quantidadeExata = (Canonico.MAX_BYTES - 8) / 2;
  const exato = '{"a":"' + "á".repeat(quantidadeExata) + '"}';
  assert.equal(bytesUtf8(exato), Canonico.MAX_BYTES);
  assert.equal(Canonico.canonicalJsonFromText(exato), exato);

  const acima = '{"a":"' + "á".repeat(quantidadeExata + 1) + '"}';
  assert.equal(bytesUtf8(acima), Canonico.MAX_BYTES + 2);
  assert.throws(
    () => Canonico.canonicalJsonFromText(acima),
    erroCodigo("TAMANHO_EXCEDIDO")
  );

  for (const [caractere, bytes] of [["€", 3], ["𐀀", 4]]) {
    const quantidade = Math.floor((Canonico.MAX_BYTES - 8) / bytes);
    const texto = '{"a":"' + caractere.repeat(quantidade) + '"}';
    assert.ok(bytesUtf8(texto) <= Canonico.MAX_BYTES);
    assert.equal(Canonico.canonicalJsonFromText(texto), texto);
    assert.throws(
      () => Canonico.canonicalJsonFromText(
        '{"a":"' + caractere.repeat(quantidade + 1) + '"}'
      ),
      erroCodigo("TAMANHO_EXCEDIDO")
    );
  }
});

test("limite de nos: exato e um acima", function () {
  assert.equal(Canonico.MAX_NODES, 64000);
  const exato = textoComNos(Canonico.MAX_NODES);
  assert.doesNotThrow(() => Canonico.canonicalJsonFromText(exato));
  const acima = textoComNos(Canonico.MAX_NODES + 1);
  assert.throws(
    () => Canonico.canonicalJsonFromText(acima),
    erroCodigo("NOS_EXCEDIDOS")
  );
});

test("envelope sintetico maximo v3 (2.000 linhas + 1.000 componentes)", function () {
  const linha = {
    client_line_id: "00000000-0000-4000-8000-000000000001",
    direction: "D",
    executed_at: null,
    execution_time_status: "nao_informada",
    gross_value: 0,
    line_lineage_id: "00000000-0000-4000-8000-000000000002",
    line_number: 1,
    lot_type: null,
    market: "a_vista",
    modality_original: "common",
    operational_strategy: null,
    position_group_key: null,
    price: 0,
    quantity: 0,
    side: "compra",
    supersedes_line_id: null,
    tax_modality: null,
    ticker: "PETR4"
  };
  const custo = {
    item_key: "custo-1",
    item_kind: "folha",
    original_label: "custo",
    normalized_code: null,
    section: "custos",
    line_number: null,
    parent_key: null,
    amount_cents: 0,
    direction: "D",
    read_status: "identificado",
    financial_reconciliation_treatment: "incluir",
    tax_cost_treatment: "pendente",
    source_text: "custo",
    justification: "sintetico",
    documentary_reference: null,
    normative_reference: null,
    import_row_id: null
  };
  const envelope = {
    p_client_id: "00000000-0000-4000-8000-000000000003",
    p_correction_reason: null,
    p_content: {
      schema: "fiscal-note-v3",
      header: {
        account_id: "00000000-0000-4000-8000-000000000004",
        account_label: "conta",
        broker_id: "00000000-0000-4000-8000-000000000005",
        irrf_section_status: "nao_verificada",
        market: "a_vista",
        mode: "acoes_a_vista",
        note_lineage_id: null,
        note_number: "1",
        note_sheet: 1,
        source: "manual",
        source_import_id: null,
        trade_date: "2026-12-13"
      },
      lines: Array.from({ length: 2000 }, function () {
        return Object.assign({}, linha);
      }),
      summary: {
        gross_value: 0,
        total_conference: 0,
        total_costs: 0,
        total_net: 0,
        total_purchases: 0,
        total_sales: 0
      }
    },
    p_costs: Array.from({ length: 1000 }, function (_, indice) {
      return Object.assign({}, custo, { item_key: "custo-" + indice });
    }),
    p_irrf: [],
    p_irrf_groups: [],
    p_documents: [],
    p_position_groups: [],
    p_custody_transfers: [],
    p_allocations: [],
    p_supersedes_id: null
  };
  const contagem = contarArvore(envelope);
  assert.equal(contagem.nos, 56034);
  assert.equal(contagem.conteineres, 3012);
  assert.doesNotThrow(function () {
    Canonico.canonicalJsonFromText(JSON.stringify(envelope));
  });
});

test("limite de conteineres: exato e um acima", function () {
  assert.equal(Canonico.MAX_CONTAINERS, 4096);
  const exato = textoComConteineres(Canonico.MAX_CONTAINERS);
  assert.doesNotThrow(() => Canonico.canonicalJsonFromText(exato));
  const acima = textoComConteineres(Canonico.MAX_CONTAINERS + 1);
  assert.throws(
    () => Canonico.canonicalJsonFromText(acima),
    erroCodigo("CONTEINERES_EXCEDIDOS")
  );
});

test("limite de profundidade: nivel 32 aceito e 33 rejeitado", function () {
  assert.doesNotThrow(() => Canonico.canonicalJsonFromText(aninharTexto(32)));
  assert.throws(
    () => Canonico.canonicalJsonFromText(aninharTexto(33)),
    erroCodigo("PROFUNDIDADE_EXCEDIDA")
  );
});

test("muitas propriedades e arrays extensos dentro do orcamento", function () {
  const objeto = {};
  for (let i = 0; i < 10000; i++) objeto["k" + i] = i;
  assert.doesNotThrow(() => Canonico.canonicalJsonFromText(JSON.stringify(objeto)));

  const array = new Array(30000).fill(0);
  assert.doesNotThrow(() => Canonico.canonicalJsonFromText(JSON.stringify({ a: array })));
});

test("propriedades duplicadas seguem a regra ultima-ocorrencia", function () {
  assert.equal(Canonico.canonicalJsonFromText('{"a":1,"a":2}'), '{"a":2}');
  assert.equal(
    Canonico.canonicalJsonFromText('{"a":{"x":1},"a":{"y":2}}'),
    '{"a":{"y":2}}'
  );
});

test("Symbol.toStringTag herdado nao executa na fronteira textual", function () {
  let executou = 0;
  const descritor = Object.getOwnPropertyDescriptor(Object.prototype, Symbol.toStringTag);
  Object.defineProperty(Object.prototype, Symbol.toStringTag, {
    configurable: true,
    get: function () {
      executou += 1;
      return "Object";
    }
  });
  try {
    assert.equal(Canonico.canonicalJsonFromText('{"a":1}'), '{"a":1}');
    assert.equal(executou, 0);
  } finally {
    if (descritor) {
      Object.defineProperty(Object.prototype, Symbol.toStringTag, descritor);
    } else {
      delete Object.prototype[Symbol.toStringTag];
    }
  }
});

test("__proto__, constructor e prototype sao chaves de dados", function () {
  const texto =
    '{"__proto__":{"x":1},"constructor":2,"prototype":3}';
  assert.equal(
    Canonico.canonicalJsonFromText(texto),
    '{"__proto__":{"x":1},"constructor":2,"prototype":3}'
  );
  assert.equal(Object.prototype.x, undefined);
});

test("Unicode invalido e numero nao finito sao rejeitados", function () {
  assert.throws(
    () => Canonico.canonicalJsonFromText('{"a":"\\ud800"}'),
    erroCodigo("UNICODE_INVALIDO")
  );
  assert.throws(
    () => Canonico.canonicalJsonFromText('{"\\ud800":1}'),
    erroCodigo("UNICODE_INVALIDO")
  );
  assert.throws(
    () => Canonico.canonicalJsonFromText('{"a":1e400}'),
    erroCodigo("NUMERO_INVALIDO")
  );
});

test("menos zero do texto e canonicalizado para zero", function () {
  assert.equal(Canonico.canonicalJsonFromText('{"a":-0}'), '{"a":0}');
});

test("a fronteira nao converte objetos com JSON.stringify", function () {
  const fonte = fs.readFileSync(
    path.join(__dirname, "..", "site-fiscal", "fiscal-envelope-canonico.js"),
    "utf8"
  );
  assert.doesNotMatch(fonte, /JSON\.stringify\(\s*jsonText\s*\)/);
  assert.match(fonte, /JSON\.parse\(jsonText\)/);
});

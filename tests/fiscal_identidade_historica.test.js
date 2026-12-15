"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const Identidade = require("../site-fiscal/fiscal-identidade.js");
const NotaV2 = require("../site-fiscal/fiscal-nota-v2.js");
const NotaV3 = require("../site-fiscal/fiscal-nota-v3.js");

const OWNER_A = "11111111-1111-4111-8111-111111111111";
const OWNER_B = "22222222-2222-4222-8222-222222222222";
const LOCAL_A = "nota-123";
const LOCAL_B = "id-1720000000000-abcdef";
const LOCAL_UUID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

/* Vetores independentes:
   - v3: mesma tupla dos vetores de fiscal_identidade.test.js;
   - v2 derivado: UUIDv5 DNS de "fiscal-trader:note:n1". */
const CLIENT_V3_A = "e3491028-35b6-5356-b55c-1a9d3882e01b";
const CLIENT_V2_DERIVADO_N1 = "a2afd89f-1ebe-5f23-9719-e8e4329e4478";

function erroCodigo(codigo) {
  return function (erro) {
    return erro && erro.codigo === codigo;
  };
}

test("client_id v2 derivado persistido e preservado exatamente", function () {
  const entrada = {
    client_id: CLIENT_V2_DERIVADO_N1,
    esquema_identidade: Identidade.ESQUEMA_IDENTIDADE_V3,
    owner_id: OWNER_B,
    local_id: LOCAL_B,
    note_version: 9,
    schema_version: 99
  };
  assert.equal(Identidade.resolverClientId(entrada), CLIENT_V2_DERIVADO_N1);
});

test("client_id v2 UUID cru persistido e preservado exatamente", function () {
  const entrada = {
    client_id: LOCAL_UUID,
    esquema_identidade: Identidade.ESQUEMA_IDENTIDADE_V2_DERIVADO,
    local_id: LOCAL_UUID,
    schema_version: 2
  };
  assert.equal(Identidade.resolverClientId(entrada), LOCAL_UUID);
});

test("client_id v3 persistido e preservado exatamente", function () {
  const entrada = {
    client_id: CLIENT_V3_A,
    esquema_identidade: Identidade.ESQUEMA_IDENTIDADE_V2_UUID,
    owner_id: OWNER_B,
    local_id: LOCAL_B,
    note_version: 9,
    schema_version: 1
  };
  assert.equal(Identidade.resolverClientId(entrada), CLIENT_V3_A);
});

test("schema_version nao recalcula nem escolhe a formula", function () {
  for (const schemaVersion of [1, 2, 3, "v2", "v3", null, undefined]) {
    assert.equal(
      Identidade.resolverClientId({
        client_id: CLIENT_V3_A,
        schema_version: schemaVersion,
        owner_id: OWNER_B,
        local_id: LOCAL_B,
        note_version: 9
      }),
      CLIENT_V3_A
    );
  }
});

test("mudanca de owner, local_id ou note_version nao substitui client_id persistido", function () {
  const base = Identidade.resolverClientId({
    client_id: CLIENT_V3_A,
    owner_id: OWNER_A,
    local_id: LOCAL_A,
    note_version: 1
  });
  assert.equal(
    Identidade.resolverClientId({
      client_id: CLIENT_V3_A,
      owner_id: OWNER_B,
      local_id: LOCAL_B,
      note_version: 99
    }),
    base
  );
});

test("identificador persistido nao e validado contra existencia remota", function () {
  const naoDerivado = "00000000-0000-4000-8000-000000000000";
  assert.equal(
    Identidade.resolverClientId({
      client_id: naoDerivado,
      owner_id: OWNER_A,
      local_id: LOCAL_A,
      note_version: 1
    }),
    naoDerivado
  );
  const semPrototipo = Object.create(null);
  semPrototipo.client_id = naoDerivado;
  assert.equal(Identidade.resolverClientId(semPrototipo), naoDerivado);
});

test("sem client_id, esquema explicito v3 gera a formula v3", function () {
  const resultado = Identidade.resolverClientId({
    esquema_identidade: Identidade.ESQUEMA_IDENTIDADE_V3,
    owner_id: OWNER_A,
    local_id: LOCAL_A,
    note_version: 1
  });
  assert.equal(resultado, CLIENT_V3_A);
  assert.equal(resultado, Identidade.deriveClientId(OWNER_A, LOCAL_A, 1));
  assert.equal(resultado, NotaV3.uuidCliente(OWNER_A, LOCAL_A, 1));
});

test("sem client_id, esquema v2 UUID devolve o local_id cru", function () {
  const resultado = Identidade.resolverClientId({
    esquema_identidade: Identidade.ESQUEMA_IDENTIDADE_V2_UUID,
    local_id: LOCAL_UUID
  });
  assert.equal(resultado, LOCAL_UUID);
});

test("sem client_id, esquema v2 derivado usa a formula legada", function () {
  const resultado = Identidade.resolverClientId({
    esquema_identidade: Identidade.ESQUEMA_IDENTIDADE_V2_DERIVADO,
    local_id: "n1"
  });
  assert.equal(resultado, CLIENT_V2_DERIVADO_N1);
  assert.equal(resultado, NotaV2.uuidV5("fiscal-trader:note:n1"));
  assert.equal(resultado, Identidade.uuidV5(Identidade.NAMESPACE_DNS,
    "fiscal-trader:note:n1"));
});

test("esquema v2 derivado rejeita local_id UUID como ambiguo", function () {
  assert.throws(
    () => Identidade.resolverClientId({
      esquema_identidade: Identidade.ESQUEMA_IDENTIDADE_V2_DERIVADO,
      local_id: LOCAL_UUID
    }),
    erroCodigo("IDENTIDADE_AMBIGUA")
  );
});

test("esquema v2 UUID rejeita local_id nao UUID", function () {
  assert.throws(
    () => Identidade.resolverClientId({
      esquema_identidade: Identidade.ESQUEMA_IDENTIDADE_V2_UUID,
      local_id: "n1"
    }),
    erroCodigo("UUID_INVALIDO")
  );
});

test("esquema ausente e rejeitado quando nao ha client_id", function () {
  for (const esquema of [undefined, null, "", 0, {}, []]) {
    assert.throws(
      () => Identidade.resolverClientId({
        esquema_identidade: esquema,
        owner_id: OWNER_A,
        local_id: LOCAL_A,
        note_version: 1
      }),
      erroCodigo("ESQUEMA_IDENTIDADE_AUSENTE")
    );
  }
});

test("schema_version isolado nao substitui esquema de identidade", function () {
  assert.throws(
    () => Identidade.resolverClientId({
      schema_version: 3,
      owner_id: OWNER_A,
      local_id: LOCAL_A,
      note_version: 1
    }),
    erroCodigo("ESQUEMA_IDENTIDADE_AUSENTE")
  );
});

test("esquema desconhecido e rejeitado sem fallback", function () {
  for (const esquema of ["v3", "v2", "fiscal-v4-client", "DESCONHECIDO"]) {
    assert.throws(
      () => Identidade.resolverClientId({
        esquema_identidade: esquema,
        owner_id: OWNER_A,
        local_id: LOCAL_A,
        note_version: 1
      }),
      erroCodigo("ESQUEMA_IDENTIDADE_DESCONHECIDO")
    );
  }
});

test("client_id persistido invalido nao e recalculado", function () {
  for (const clientId of [
    "",
    "nao-e-uuid",
    "A".repeat(36),
    CLIENT_V3_A.toUpperCase(),
    0,
    true,
    {}
  ]) {
    assert.throws(
      () => Identidade.resolverClientId({
        client_id: clientId,
        esquema_identidade: Identidade.ESQUEMA_IDENTIDADE_V3,
        owner_id: OWNER_A,
        local_id: LOCAL_A,
        note_version: 1
      }),
      erroCodigo("UUID_INVALIDO")
    );
  }
});

test("client_id persistido tem precedencia sobre esquema desconhecido", function () {
  assert.equal(
    Identidade.resolverClientId({
      client_id: CLIENT_V3_A,
      esquema_identidade: "esquema-ignorado"
    }),
    CLIENT_V3_A
  );
});

test("esquema v3 exige owner, local_id e note_version validos", function () {
  assert.throws(
    () => Identidade.resolverClientId({
      esquema_identidade: Identidade.ESQUEMA_IDENTIDADE_V3,
      owner_id: "invalido",
      local_id: LOCAL_A,
      note_version: 1
    }),
    erroCodigo("UUID_INVALIDO")
  );
  assert.throws(
    () => Identidade.resolverClientId({
      esquema_identidade: Identidade.ESQUEMA_IDENTIDADE_V3,
      owner_id: OWNER_A,
      local_id: "",
      note_version: 1
    }),
    erroCodigo("LOCAL_ID_INVALIDO")
  );
  assert.throws(
    () => Identidade.resolverClientId({
      esquema_identidade: Identidade.ESQUEMA_IDENTIDADE_V3,
      owner_id: OWNER_A,
      local_id: LOCAL_A,
      note_version: 0
    }),
    erroCodigo("VERSAO_INVALIDA")
  );
});

test("Object.prototype poluido nao fornece client_id", function () {
  const descritor = Object.getOwnPropertyDescriptor(Object.prototype, "client_id");
  Object.defineProperty(Object.prototype, "client_id", {
    configurable: true,
    value: CLIENT_V3_A
  });
  try {
    assert.throws(
      () => Identidade.resolverClientId({}),
      erroCodigo("ESQUEMA_IDENTIDADE_AUSENTE")
    );
  } finally {
    if (descritor) {
      Object.defineProperty(Object.prototype, "client_id", descritor);
    } else {
      delete Object.prototype.client_id;
    }
  }
});

test("propriedades herdadas nao fornecem identidade", function () {
  const herdado = Object.create({ client_id: CLIENT_V3_A });
  assert.throws(
    () => Identidade.resolverClientId(herdado),
    erroCodigo("ENTRADA_INVALIDA")
  );

  const herdadoV3 = Object.create({
    esquema_identidade: Identidade.ESQUEMA_IDENTIDADE_V3,
    owner_id: OWNER_A,
    local_id: LOCAL_A,
    note_version: 1
  });
  assert.throws(
    () => Identidade.resolverClientId(herdadoV3),
    erroCodigo("ENTRADA_INVALIDA")
  );
});

test("accessor com get/set indefinidos e setter-only sao rejeitados", function () {
  const campos = {
    esquema_identidade: Identidade.ESQUEMA_IDENTIDADE_V3,
    owner_id: OWNER_A,
    local_id: LOCAL_A,
    note_version: 1
  };
  const accessorVazio = Object.assign({}, campos);
  Object.defineProperty(accessorVazio, "client_id", {
    configurable: true,
    get: undefined,
    set: undefined
  });
  assert.throws(
    () => Identidade.resolverClientId(accessorVazio),
    erroCodigo("ENTRADA_INVALIDA")
  );

  let setterExecutou = false;
  const setterOnly = Object.assign({}, campos);
  Object.defineProperty(setterOnly, "client_id", {
    configurable: true,
    set: function () {
      setterExecutou = true;
    }
  });
  assert.throws(
    () => Identidade.resolverClientId(setterOnly),
    erroCodigo("ENTRADA_INVALIDA")
  );
  assert.equal(setterExecutou, false);
});

test("Object.prototype.get/set poluidos nao afetam data property", function () {
  function descritorSemPrototipo(origem) {
    const copia = Object.create(null);
    for (const chave of Object.keys(origem)) copia[chave] = origem[chave];
    return copia;
  }
  const descritorGet = Object.getOwnPropertyDescriptor(Object.prototype, "get");
  const descritorSet = Object.getOwnPropertyDescriptor(Object.prototype, "set");
  const poluidoGet = Object.create(null);
  poluidoGet.configurable = true;
  poluidoGet.value = "poluido";
  const poluidoSet = Object.create(null);
  poluidoSet.configurable = true;
  poluidoSet.value = "poluido";
  Object.defineProperty(Object.prototype, "get", poluidoGet);
  Object.defineProperty(Object.prototype, "set", poluidoSet);
  try {
    assert.equal(
      Identidade.resolverClientId({ client_id: CLIENT_V3_A }),
      CLIENT_V3_A
    );
  } finally {
    if (descritorGet) {
      Object.defineProperty(Object.prototype, "get", descritorSemPrototipo(descritorGet));
    } else {
      delete Object.prototype.get;
    }
    if (descritorSet) {
      Object.defineProperty(Object.prototype, "set", descritorSemPrototipo(descritorSet));
    } else {
      delete Object.prototype.set;
    }
  }
});

test("Proxy funcional com trap que lanca gera erro tipado", function () {
  const proxy = new Proxy({}, {
    getOwnPropertyDescriptor: function () {
      throw new Error("boom");
    }
  });
  assert.throws(
    () => Identidade.resolverClientId(proxy),
    erroCodigo("ENTRADA_INVALIDA")
  );
});

test("getter nao e executado ao resolver identidade", function () {
  let executou = false;
  const entrada = {};
  Object.defineProperty(entrada, "client_id", {
    enumerable: true,
    configurable: true,
    get: function () {
      executou = true;
      return CLIENT_V3_A;
    }
  });
  assert.throws(
    () => Identidade.resolverClientId(entrada),
    erroCodigo("ENTRADA_INVALIDA")
  );
  assert.equal(executou, false);
});

test("a funcao nao muta a entrada", function () {
  const entrada = Object.freeze({
    client_id: CLIENT_V3_A,
    owner_id: OWNER_A,
    local_id: LOCAL_A,
    note_version: 1,
    schema_version: 2
  });
  const copia = Object.assign({}, entrada);
  assert.equal(Identidade.resolverClientId(entrada), CLIENT_V3_A);
  assert.deepEqual(entrada, copia);
});

test("entrada nao objeto ou nao simples e rejeitada", function () {
  for (const entrada of [null, undefined, 1, "x", [], true, new Date(0), new Map()]) {
    assert.throws(
      () => Identidade.resolverClientId(entrada),
      erroCodigo("ENTRADA_INVALIDA")
    );
  }
  const revogavel = Proxy.revocable({}, {});
  revogavel.revoke();
  assert.throws(
    () => Identidade.resolverClientId(revogavel.proxy),
    erroCodigo("ENTRADA_INVALIDA")
  );
});

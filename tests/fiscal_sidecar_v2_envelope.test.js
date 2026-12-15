"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const FiscalNotaV3 = require("../site-fiscal/fiscal-nota-v3.js");
const Envelope = require("../site-fiscal/fiscal-sidecar-v2-envelope.js");
const Identidade = require("../site-fiscal/fiscal-identidade.js");
const Canonico = require("../site-fiscal/fiscal-envelope-canonico.js");
const N = require("./fixtures/nota-v3-sintetica.js");

const OWNER = N.OWNER_ID;
const LOCAL = "nota-sintetica-1";
const AGORA = "2026-12-13T12:00:00.000Z";

/* Vetores literais, calculados fora do modulo em teste. */
const CLIENT_V1 = "6a48ee0c-bf75-5272-99ee-b6929184be5c";
const ENVELOPE_V1 = "e185bed7-4197-529a-81a2-2f5e4c304575";
const HASH_V1 = "ecff031f9a9c64ad91dc0289a0575dff5b5266d732d29e82658231093dbb95b3";
const SOURCE_V1 = "b142c1b378d4e4b1058cfb5bd0ddaa58e76e2c0bd8ee615a1e915e915cec088a";

function payload(overrideOpcoes) {
  const opcoes = N.opcoes(overrideOpcoes);
  const resultado = FiscalNotaV3.adaptarNota(N.nota(), opcoes);
  assert.equal(resultado.ok, true, JSON.stringify(resultado.bloqueios));
  return resultado.payload;
}

function lineMap() {
  return [
    {
      local_line_id: "linha-1",
      line_lineage_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      supersedes_line_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
    },
    {
      local_line_id: "linha-2",
      line_lineage_id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      supersedes_line_id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd"
    }
  ];
}

function entrada(over) {
  return Object.assign({
    owner_id: OWNER,
    local_id: LOCAL,
    note_version: 1,
    esquema_identidade: "fiscal-v3-client",
    envelope_json: JSON.stringify(payload()),
    source_json: JSON.stringify(N.nota()),
    supersedes_id: null
  }, over || {});
}

function copia(registro, over) {
  return Object.assign({}, registro, over || {});
}

test("envelope raiz congela identidade, texto canonico e hashes", async function () {
  const registro = await Envelope.prepararEnvelope(entrada(), { agora: function () { return AGORA; } });
  assert.equal(registro.contrato, "fiscal-sidecar-v2-envelope-v1");
  assert.equal(registro.schema_version, 1);
  assert.equal(registro.owner_id, OWNER);
  assert.equal(registro.local_id, LOCAL);
  assert.equal(registro.note_version, 1);
  assert.equal(registro.client_id, CLIENT_V1);
  assert.equal(registro.envelope_id, ENVELOPE_V1);
  assert.equal(registro.esquema_identidade, "fiscal-v3-client");
  assert.equal(registro.identidade_origem, "derivada");
  assert.equal(registro.envelope_hash, HASH_V1);
  assert.equal(registro.envelope_profile, "fiscal-envelope-json-v1");
  assert.equal(registro.source_local_sha256, SOURCE_V1);
  assert.equal(registro.source_local_profile, "fiscal-source-local-v1");
  assert.equal(registro.supersedes_id, null);
  assert.equal(registro.correction_reason, null);
  assert.equal(registro.estado, "draft");
  assert.equal(registro.criado_em, AGORA);
  assert.equal(Object.isFrozen(registro), true);
  assert.equal(registro.envelope_json, Canonico.canonicalJsonFromText(entrada().envelope_json));
  assert.notEqual(registro.source_local_sha256, registro.envelope_hash);
  assert.equal(await Canonico.verifyEnvelopeHash(registro.envelope_json, registro.envelope_hash), true);
});

test("client_id persistido e preservado sem recalculo", async function () {
  const legado = "33333333-3333-4333-8333-333333333333";
  const p = payload();
  p.p_client_id = legado;
  const registro = await Envelope.prepararEnvelope(entrada({
    envelope_json: JSON.stringify(p),
    client_id: legado,
    esquema_identidade: "fiscal-v2-local-uuid"
  }));
  assert.equal(registro.client_id, legado);
  assert.equal(registro.identidade_origem, "persistida");
  assert.equal(registro.esquema_identidade, "fiscal-v2-local-uuid");
  assert.notEqual(registro.client_id, CLIENT_V1);
  /* O envelope_id depende de owner/local/versao; preservar client_id nao
     renomeia o envelope, mas muda o texto congelado e portanto o hash. */
  assert.equal(registro.envelope_id, ENVELOPE_V1);
  assert.notEqual(registro.envelope_hash, HASH_V1);
});

test("sem client_id o esquema de identidade e obrigatorio e explicito", async function () {
  await assert.rejects(function () {
    return Envelope.prepararEnvelope(entrada({ esquema_identidade: undefined }));
  }, function (erro) {
    assert.equal(erro.codigo, "ESQUEMA_IDENTIDADE_AUSENTE");
    return true;
  });
  await assert.rejects(function () {
    return Envelope.prepararEnvelope(entrada({ esquema_identidade: "schema_version" }));
  }, function (erro) {
    assert.equal(erro.codigo, "ESQUEMA_IDENTIDADE_DESCONHECIDO");
    return true;
  });
});

test("correcao gera nova versao, novo envelope e mantem a linhagem", async function () {
  const raiz = await Envelope.prepararEnvelope(entrada());
  const p = payload({
    version: 2,
    supersedesId: N.SUPERSEDES_ID,
    correctionReason: "corrige valor",
    noteLineageId: N.REMOTE_LINEAGE_ID,
    lineMap: lineMap()
  });
  const correcao = await Envelope.prepararEnvelope(entrada({
    note_version: 2,
    envelope_json: JSON.stringify(p),
    supersedes_id: N.SUPERSEDES_ID,
    correction_reason: "corrige valor"
  }));
  assert.notEqual(correcao.envelope_id, raiz.envelope_id);
  assert.notEqual(correcao.client_id, raiz.client_id);
  assert.equal(correcao.supersedes_id, N.SUPERSEDES_ID);
  assert.equal(correcao.correction_reason, "corrige valor");
  assert.equal(correcao.note_version, 2);
  assert.equal(Identidade.deriveEnvelopeId(OWNER, LOCAL, 2), correcao.envelope_id);
});

test("supersedes/reason divergentes do envelope sao rejeitados", async function () {
  const p = payload({
    version: 2,
    supersedesId: N.SUPERSEDES_ID,
    correctionReason: "corrige valor",
    noteLineageId: N.REMOTE_LINEAGE_ID,
    lineMap: lineMap()
  });
  await assert.rejects(function () {
    return Envelope.prepararEnvelope(entrada({
      note_version: 2,
      envelope_json: JSON.stringify(p),
      supersedes_id: null,
      correction_reason: "corrige valor"
    }));
  }, function (erro) {
    assert.equal(erro.codigo, "CONTEUDO_DIVERGENTE");
    assert.equal(erro.campo, "supersedes_id");
    return true;
  });
  await assert.rejects(function () {
    return Envelope.prepararEnvelope(entrada({
      note_version: 2,
      envelope_json: JSON.stringify(p),
      supersedes_id: N.SUPERSEDES_ID,
      correction_reason: "outro motivo"
    }));
  }, function (erro) {
    assert.equal(erro.codigo, "CONTEUDO_DIVERGENTE");
    assert.equal(erro.campo, "correction_reason");
    return true;
  });
});

test("alterar a nota de origem depois do congelamento nao muda o envelope", async function () {
  const registro = await Envelope.prepararEnvelope(entrada({
    source_json: JSON.stringify(N.nota())
  }));
  const notaAlterada = N.nota({ total_liquido: -999999 });
  const outraOrigem = await Envelope.hashOrigemLocal(JSON.stringify(notaAlterada));
  assert.notEqual(outraOrigem, registro.source_local_sha256);
  assert.equal(registro.envelope_hash, HASH_V1);
  assert.equal(registro.envelope_json, Canonico.canonicalJsonFromText(entrada().envelope_json));
  const verificacao = await Envelope.verificarEnvelopeCongelado(registro);
  assert.equal(verificacao.ok, true);
});

test("fronteira rejeita objetos, Promise e JSON invalido antes de qualquer hash", async function () {
  await assert.rejects(function () {
    return Envelope.prepararEnvelope(entrada({ envelope_json: payload() }));
  }, function (erro) {
    assert.equal(erro.codigo, "TIPO_INVALIDO");
    assert.equal(erro.campo, "envelope_json");
    return true;
  });
  await assert.rejects(function () {
    return Envelope.prepararEnvelope(entrada({ envelope_json: Promise.resolve("{}") }));
  }, function (erro) {
    assert.equal(erro.codigo, "TIPO_INVALIDO");
    return true;
  });
  await assert.rejects(function () {
    return Envelope.prepararEnvelope(entrada({ envelope_json: "{\"a\":" }));
  }, function (erro) {
    assert.equal(erro.codigo, "JSON_INVALIDO");
    return true;
  });
  await assert.rejects(function () {
    return Envelope.prepararEnvelope(entrada({ envelope_json: "[]" }));
  }, function (erro) {
    assert.equal(erro.codigo, "RAIZ_INVALIDA");
    return true;
  });
  await assert.rejects(function () {
    return Envelope.prepararEnvelope(entrada({ source_json: "null" }));
  }, function (erro) {
    assert.equal(erro.codigo, "RAIZ_INVALIDA");
    return true;
  });
});

test("schema do envelope e validado antes do hash local", async function () {
  const p = payload();
  delete p.p_costs;
  await assert.rejects(function () {
    return Envelope.prepararEnvelope(entrada({ envelope_json: JSON.stringify(p) }));
  }, function (erro) {
    assert.equal(erro.codigo, "ENVELOPE_SCHEMA_INVALIDO");
    assert.equal(erro.campo, "envelope_json");
    return true;
  });
});

test("entrada com getter nao e aceita", async function () {
  const base = entrada();
  const comGetter = Object.assign({}, base);
  Object.defineProperty(comGetter, "owner_id", {
    enumerable: true,
    get: function () { return OWNER; }
  });
  await assert.rejects(function () {
    return Envelope.prepararEnvelope(comGetter);
  }, function (erro) {
    assert.equal(erro.codigo, "ENTRADA_INVALIDA");
    assert.equal(erro.campo, "owner_id");
    return true;
  });
});

test("reabrir verifica hash e identidade, sem consertar divergencia", async function () {
  const registro = await Envelope.prepararEnvelope(entrada());
  const adulterado = copia(registro, {
    envelope_json: registro.envelope_json.replace("\"manual\"", "\"pdf_import\"")
  });
  await assert.rejects(function () {
    return Envelope.verificarEnvelopeCongelado(adulterado);
  }, function (erro) {
    assert.equal(erro.codigo, "ENVELOPE_HASH_DIVERGENTE");
    return true;
  });
  await assert.rejects(function () {
    return Envelope.verificarEnvelopeCongelado(copia(registro, {
      envelope_hash: "0".repeat(64)
    }));
  }, function (erro) {
    assert.equal(erro.codigo, "ENVELOPE_HASH_DIVERGENTE");
    return true;
  });
  await assert.rejects(function () {
    return Envelope.verificarEnvelopeCongelado(copia(registro, {
      client_id: "33333333-3333-4333-8333-333333333333"
    }));
  }, function (erro) {
    assert.equal(erro.codigo, "IDENTIDADE_DIVERGENTE");
    return true;
  });
  await assert.rejects(function () {
    return Envelope.verificarEnvelopeCongelado(copia(registro, {
      envelope_profile: "fiscal-envelope-json-v2"
    }));
  }, function (erro) {
    assert.equal(erro.codigo, "PERFIL_INVALIDO");
    return true;
  });
  await assert.rejects(function () {
    return Envelope.verificarEnvelopeCongelado(copia(registro, {
      envelope_id: "99999999-9999-4999-8999-999999999999"
    }));
  }, function (erro) {
    assert.equal(erro.codigo, "IDENTIDADE_DIVERGENTE");
    assert.equal(erro.campo, "envelope_id");
    return true;
  });
  await assert.rejects(function () {
    return Envelope.verificarEnvelopeCongelado(copia(registro, {
      source_local_profile: "outro-perfil"
    }));
  }, function (erro) {
    assert.equal(erro.codigo, "PERFIL_INVALIDO");
    assert.equal(erro.campo, "source_local_profile");
    return true;
  });
  await assert.rejects(function () {
    return Envelope.verificarEnvelopeCongelado(copia(registro, {
      source_local_sha256: "xyz"
    }));
  }, function (erro) {
    assert.equal(erro.codigo, "HASH_INVALIDO");
    assert.equal(erro.campo, "source_local_sha256");
    return true;
  });
  /* Hash coerente com schema invalido tambem precisa ser recusado. */
  const invalido = payload();
  invalido.campo_inesperado = true;
  const textoInvalido = Canonico.canonicalJson(invalido);
  const hashInvalido = await Canonico.hashEnvelope(textoInvalido);
  await assert.rejects(function () {
    return Envelope.verificarEnvelopeCongelado(copia(registro, {
      envelope_json: textoInvalido,
      envelope_hash: hashInvalido
    }));
  }, function (erro) {
    assert.equal(erro.codigo, "ENVELOPE_SCHEMA_INVALIDO");
    return true;
  });
});

test("imutabilidade protege campos congelados e libera estado", async function () {
  const registro = await Envelope.prepararEnvelope(entrada());
  assert.equal(Envelope.validarImutabilidade(registro, copia(registro, { estado: "pending" })), true);
  for (const campo of Envelope.CAMPOS_CONGELADOS) {
    let valor;
    if (campo === "schema_version") valor = 2;
    else if (campo === "note_version") valor = 9;
    else if (campo === "supersedes_id") valor = N.SUPERSEDES_ID;
    else if (campo === "correction_reason") valor = "motivo";
    else valor = "x";
    assert.throws(function () {
      Envelope.validarImutabilidade(registro, copia(registro, { [campo]: valor }));
    }, function (erro) {
      assert.equal(erro.codigo, "CAMPO_CONGELADO_ALTERADO", campo);
      assert.equal(erro.campo, campo);
      return true;
    }, campo);
  }
  assert.equal(Envelope.CAMPOS_CONGELADOS.includes("criado_em"), true);
});

test("reabertura recusa texto nao canonico e metadados de identidade adulterados", async function () {
  const registro = await Envelope.prepararEnvelope(entrada(), { agora: function () { return AGORA; } });
  const naoCanonico = JSON.stringify(JSON.parse(registro.envelope_json), null, 2);
  assert.notEqual(naoCanonico, registro.envelope_json);
  assert.equal(
    await Canonico.verifyEnvelopeHash(naoCanonico, registro.envelope_hash),
    true
  );
  await assert.rejects(function () {
    return Envelope.verificarEnvelopeCongelado(copia(registro, {
      envelope_json: naoCanonico
    }));
  }, function (erro) {
    assert.equal(erro.codigo, "ENVELOPE_NAO_CANONICO");
    assert.equal(erro.campo, "envelope_json");
    return true;
  });
  await assert.rejects(function () {
    return Envelope.verificarEnvelopeCongelado(copia(registro, {
      esquema_identidade: "esquema-inexistente"
    }));
  }, function (erro) {
    assert.equal(erro.codigo, "ESQUEMA_IDENTIDADE_DESCONHECIDO");
    return true;
  });
  await assert.rejects(function () {
    return Envelope.verificarEnvelopeCongelado(copia(registro, {
      identidade_origem: "inventada"
    }));
  }, function (erro) {
    assert.equal(erro.codigo, "IDENTIDADE_DIVERGENTE");
    return true;
  });
  await assert.rejects(function () {
    return Envelope.verificarEnvelopeCongelado(copia(registro, {
      criado_em: "2026-12-13"
    }));
  }, function (erro) {
    assert.equal(erro.codigo, "RELOGIO_INVALIDO");
    return true;
  });
});

test("reabertura rejeita getter no registro", async function () {
  const registro = await Envelope.prepararEnvelope(entrada());
  const comGetter = {};
  for (const campo of Object.keys(registro)) {
    if (campo === "envelope_hash") {
      Object.defineProperty(comGetter, campo, {
        enumerable: true,
        get: function () { return registro.envelope_hash; }
      });
    } else {
      comGetter[campo] = registro[campo];
    }
  }
  await assert.rejects(function () {
    return Envelope.verificarEnvelopeCongelado(comGetter);
  }, function (erro) {
    assert.equal(erro.codigo, "ENTRADA_INVALIDA");
    return true;
  });
});

test("hash de origem local e deterministico e separado do hash de envelope", async function () {
  const texto = JSON.stringify(N.nota());
  const a = await Envelope.hashOrigemLocal(texto);
  const b = await Envelope.hashOrigemLocal(texto);
  assert.equal(a, b);
  assert.equal(a, SOURCE_V1);
  const hashEnvelope = await Canonico.hashEnvelope(texto);
  assert.notEqual(a, hashEnvelope);
  assert.match(a, /^[0-9a-f]{64}$/);
});

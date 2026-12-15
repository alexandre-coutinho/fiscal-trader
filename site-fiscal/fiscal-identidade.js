/* Identidade deterministica das notas fiscais.
 *
 * Modulo puro: sem DOM, sem storage, sem fetch, sem Supabase e sem sessao.
 * Produz:
 *   - client_id UUIDv5 compativel com fiscal-nota-v3.js;
 *   - envelope_id UUIDv5 exclusivamente local;
 *   - resolucao explicita de identidade historica, preservando client_id
 *     persistido e sem recalcular a formula.
 *
 * O namespace DNS e o mesmo usado pelo adaptador v3. A implementacao de
 * UUIDv5 usa SHA-1, conforme RFC 4122; nao usar SHA-256 para o UUID.
 */
(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FiscalIdentidade = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const NAMESPACE_DNS = "6ba7b810-9dad-11d1-80b4-00c04fd430c8";
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  const LOCAL_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
  /* Dominios distintos:
     - client_id v3: identidade remota usada pelo adaptador fiscal-nota-v3;
     - envelope_id v2: identidade local de envelope introduzida no sidecar v2.
     O "v2" do envelope NAO e o contrato RPC v2 nem o adaptador fiscal-nota-v2.
     A especificacao normativa esta em docs/fiscal/CONTRATO_IDENTIDADE_E_ENVELOPE.md. */
  const CLIENT_PREFIX = "fiscal-trader:v3:client:";
  const ENVELOPE_PREFIX = "fiscal-trader:v2:envelope:";
  /* Esquemas explicitos para gerar identidade quando o registro ainda nao
     possui client_id persistido. O nome do esquema e independente de
     schema_version e da versao do armazenamento. */
  const ESQUEMA_IDENTIDADE_V3 = "fiscal-v3-client";
  const ESQUEMA_IDENTIDADE_V2_UUID = "fiscal-v2-local-uuid";
  const ESQUEMA_IDENTIDADE_V2_DERIVADO = "fiscal-v2-note-derived";
  const ESQUEMAS_IDENTIDADE = Object.freeze([
    ESQUEMA_IDENTIDADE_V3,
    ESQUEMA_IDENTIDADE_V2_UUID,
    ESQUEMA_IDENTIDADE_V2_DERIVADO
  ]);

  class FiscalIdentidadeError extends Error {
    constructor(codigo, campo, mensagem) {
      super((campo ? campo + ": " : "") + mensagem);
      this.name = "FiscalIdentidadeError";
      this.codigo = codigo;
      this.campo = campo || null;
    }
  }

  function falha(codigo, campo, mensagem) {
    return new FiscalIdentidadeError(codigo, campo, mensagem);
  }

  function copiaRegex(regex) {
    return Object.freeze(new RegExp(regex.source, regex.flags));
  }

  function validarUuidCanonico(valor, campo) {
    if (typeof valor !== "string" || !UUID_RE.test(valor)) {
      throw falha("UUID_INVALIDO", campo, "UUID canonico minusculo obrigatorio");
    }
    return valor;
  }

  function validarOwnerId(ownerId) {
    return validarUuidCanonico(ownerId, "owner_id");
  }

  function validarLocalId(localId) {
    if (typeof localId !== "string" || !LOCAL_ID_RE.test(localId)) {
      throw falha(
        "LOCAL_ID_INVALIDO",
        "local_id",
        "identificador local deve ter 1 a 128 caracteres [A-Za-z0-9_-]"
      );
    }
    return localId;
  }

  function validarNoteVersion(noteVersion) {
    if (!Number.isSafeInteger(noteVersion) || noteVersion < 1) {
      throw falha("VERSAO_INVALIDA", "note_version", "inteiro positivo seguro obrigatorio");
    }
    return noteVersion;
  }

  function validarNomeUuid(nome) {
    if (typeof nome !== "string") {
      throw falha("NOME_INVALIDO", "name", "nome do UUID deve ser texto");
    }
    return nome;
  }

  function rotacionar32(valor, bits) {
    return ((valor << bits) | (valor >>> (32 - bits))) >>> 0;
  }

  /* SHA-1 puro em JavaScript. Usado exclusivamente pelo UUIDv5; o hash local
     do envelope usa SHA-256 via Web Crypto. */
  function sha1Bytes(bytes) {
    const tamanhoBits = bytes.length * 8;
    const dados = bytes.slice();
    dados.push(0x80);
    while (dados.length % 64 !== 56) dados.push(0);
    const alto = Math.floor(tamanhoBits / 0x100000000);
    const baixo = tamanhoBits >>> 0;
    dados.push(
      (alto >>> 24) & 255, (alto >>> 16) & 255, (alto >>> 8) & 255, alto & 255,
      (baixo >>> 24) & 255, (baixo >>> 16) & 255, (baixo >>> 8) & 255, baixo & 255
    );

    let h0 = 0x67452301;
    let h1 = 0xEFCDAB89;
    let h2 = 0x98BADCFE;
    let h3 = 0x10325476;
    let h4 = 0xC3D2E1F0;
    const palavras = new Array(80);

    for (let bloco = 0; bloco < dados.length; bloco += 64) {
      for (let i = 0; i < 16; i++) {
        const p = bloco + i * 4;
        palavras[i] = ((dados[p] << 24) | (dados[p + 1] << 16) |
          (dados[p + 2] << 8) | dados[p + 3]) >>> 0;
      }
      for (let i = 16; i < 80; i++) {
        palavras[i] = rotacionar32(
          palavras[i - 3] ^ palavras[i - 8] ^ palavras[i - 14] ^ palavras[i - 16],
          1
        );
      }

      let a = h0;
      let b = h1;
      let c = h2;
      let d = h3;
      let e = h4;

      for (let i = 0; i < 80; i++) {
        let f;
        let k;
        if (i < 20) {
          f = (b & c) | ((~b) & d);
          k = 0x5A827999;
        } else if (i < 40) {
          f = b ^ c ^ d;
          k = 0x6ED9EBA1;
        } else if (i < 60) {
          f = (b & c) | (b & d) | (c & d);
          k = 0x8F1BBCDC;
        } else {
          f = b ^ c ^ d;
          k = 0xCA62C1D6;
        }
        const temp = (rotacionar32(a, 5) + f + e + k + palavras[i]) >>> 0;
        e = d;
        d = c;
        c = rotacionar32(b, 30);
        b = a;
        a = temp;
      }

      h0 = (h0 + a) >>> 0;
      h1 = (h1 + b) >>> 0;
      h2 = (h2 + c) >>> 0;
      h3 = (h3 + d) >>> 0;
      h4 = (h4 + e) >>> 0;
    }

    const saida = [];
    for (const palavra of [h0, h1, h2, h3, h4]) {
      saida.push((palavra >>> 24) & 255, (palavra >>> 16) & 255,
        (palavra >>> 8) & 255, palavra & 255);
    }
    return saida;
  }

  function bytesUtf8(texto, campo) {
    const nomeCampo = campo || "texto";
    if (typeof texto !== "string") {
      throw falha("TEXTO_INVALIDO", nomeCampo, "texto obrigatorio");
    }
    const bytes = [];
    for (let i = 0; i < texto.length; i++) {
      let codigo = texto.charCodeAt(i);
      if (codigo >= 0xD800 && codigo <= 0xDBFF) {
        if (i + 1 >= texto.length) {
          throw falha("UNICODE_INVALIDO", nomeCampo, "surrogate UTF-16 isolado");
        }
        const proximo = texto.charCodeAt(i + 1);
        if (proximo < 0xDC00 || proximo > 0xDFFF) {
          throw falha("UNICODE_INVALIDO", nomeCampo, "surrogate UTF-16 isolado");
        }
        codigo = 0x10000 + ((codigo - 0xD800) << 10) + (proximo - 0xDC00);
        i++;
      } else if (codigo >= 0xDC00 && codigo <= 0xDFFF) {
        throw falha("UNICODE_INVALIDO", nomeCampo, "surrogate UTF-16 isolado");
      }
      if (codigo < 0x80) {
        bytes.push(codigo);
      } else if (codigo < 0x800) {
        bytes.push(0xC0 | (codigo >> 6), 0x80 | (codigo & 0x3F));
      } else if (codigo < 0x10000) {
        bytes.push(0xE0 | (codigo >> 12), 0x80 | ((codigo >> 6) & 0x3F),
          0x80 | (codigo & 0x3F));
      } else {
        bytes.push(0xF0 | (codigo >> 18), 0x80 | ((codigo >> 12) & 0x3F),
          0x80 | ((codigo >> 6) & 0x3F), 0x80 | (codigo & 0x3F));
      }
    }
    return bytes;
  }

  function bytesDoUuid(uuid) {
    validarUuidCanonico(uuid, "namespace");
    const hex = uuid.replace(/-/g, "");
    const bytes = [];
    for (let i = 0; i < hex.length; i += 2) {
      bytes.push(parseInt(hex.slice(i, i + 2), 16));
    }
    return bytes;
  }

  function uuidV5(namespace, name) {
    validarNomeUuid(name);
    const bytes = bytesDoUuid(namespace).concat(bytesUtf8(name, "name"));
    const hash = sha1Bytes(bytes).slice(0, 16);
    hash[6] = (hash[6] & 0x0F) | 0x50;
    hash[8] = (hash[8] & 0x3F) | 0x80;
    const hex = hash.map(function (byte) {
      return byte.toString(16).padStart(2, "0");
    }).join("");
    return hex.slice(0, 8) + "-" + hex.slice(8, 12) + "-" +
      hex.slice(12, 16) + "-" + hex.slice(16, 20) + "-" + hex.slice(20);
  }

  function nomeCliente(ownerId, localId, noteVersion) {
    return CLIENT_PREFIX + validarOwnerId(ownerId) + ":" +
      validarLocalId(localId) + ":" + String(validarNoteVersion(noteVersion));
  }

  function nomeEnvelope(ownerId, localId, noteVersion) {
    return ENVELOPE_PREFIX + validarOwnerId(ownerId) + ":" +
      validarLocalId(localId) + ":" + String(validarNoteVersion(noteVersion));
  }

  function deriveClientId(ownerId, localId, noteVersion) {
    return uuidV5(NAMESPACE_DNS, nomeCliente(ownerId, localId, noteVersion));
  }

  function deriveEnvelopeId(ownerId, localId, noteVersion) {
    return uuidV5(NAMESPACE_DNS, nomeEnvelope(ownerId, localId, noteVersion));
  }

  /* Resolve a identidade local de um registro para o futuro sidecar v2.
     Regras:
     - client_id persistido e preservado exatamente, sem recalculo;
     - schema_version nunca escolhe a formula;
     - sem client_id, esquema_identidade e obrigatorio e explicito;
     - nao existe fallback silencioso para v3 nem substituicao por outra
       formula quando o identificador persistido e invalido.
     A funcao nao consulta existencia remota: apenas valida a forma UUID e
     aplica a formula explicitamente escolhida. */
  /* Le apenas propriedade propria de dados. Nao executa getters/setters e
     nao consulta a cadeia de prototipos. */
  function lerCampoDados(entrada, nome) {
    let descritor;
    try {
      descritor = Object.getOwnPropertyDescriptor(entrada, nome);
    } catch (_) {
      throw falha("ENTRADA_INVALIDA", nome, "introspeccao da propriedade falhou");
    }
    if (!descritor) return undefined;
    /* hasOwn evita confundir um data property com get/set herdados de
       Object.prototype e reconhece accessors mesmo com get/set undefined. */
    if (Object.hasOwn(descritor, "get") || Object.hasOwn(descritor, "set")) {
      throw falha("ENTRADA_INVALIDA", nome, "getter/setter nao permitido");
    }
    return descritor.value;
  }

  function resolverClientId(entrada) {
    if (entrada === null || typeof entrada !== "object") {
      throw falha("ENTRADA_INVALIDA", "identidade", "objeto de identidade obrigatorio");
    }
    let ehArray;
    try {
      ehArray = Array.isArray(entrada);
    } catch (_) {
      throw falha("ENTRADA_INVALIDA", "identidade", "introspeccao da entrada falhou");
    }
    if (ehArray) {
      throw falha("ENTRADA_INVALIDA", "identidade", "objeto de identidade obrigatorio");
    }
    let proto;
    try {
      proto = Object.getPrototypeOf(entrada);
    } catch (_) {
      throw falha("ENTRADA_INVALIDA", "identidade", "introspeccao da entrada falhou");
    }
    if (proto !== Object.prototype && proto !== null) {
      throw falha("ENTRADA_INVALIDA", "identidade", "objeto simples obrigatorio");
    }
    const persistido = lerCampoDados(entrada, "client_id");
    if (persistido !== undefined && persistido !== null) {
      return validarUuidCanonico(persistido, "client_id");
    }

    const esquema = lerCampoDados(entrada, "esquema_identidade");
    if (typeof esquema !== "string" || esquema === "") {
      throw falha(
        "ESQUEMA_IDENTIDADE_AUSENTE",
        "esquema_identidade",
        "esquema de identidade explicito obrigatorio para gerar client_id"
      );
    }
    if (esquema === ESQUEMA_IDENTIDADE_V3) {
      return deriveClientId(
        lerCampoDados(entrada, "owner_id"),
        lerCampoDados(entrada, "local_id"),
        lerCampoDados(entrada, "note_version")
      );
    }
    if (esquema === ESQUEMA_IDENTIDADE_V2_UUID) {
      return validarUuidCanonico(lerCampoDados(entrada, "local_id"), "local_id");
    }
    if (esquema === ESQUEMA_IDENTIDADE_V2_DERIVADO) {
      const localId = validarLocalId(lerCampoDados(entrada, "local_id"));
      if (UUID_RE.test(localId)) {
        throw falha(
          "IDENTIDADE_AMBIGUA",
          "local_id",
          "local_id UUID exige esquema " + ESQUEMA_IDENTIDADE_V2_UUID
        );
      }
      return uuidV5(NAMESPACE_DNS, "fiscal-trader:note:" + localId);
    }
    throw falha(
      "ESQUEMA_IDENTIDADE_DESCONHECIDO",
      "esquema_identidade",
      "esquema de identidade desconhecido"
    );
  }

  return Object.freeze({
    NAMESPACE_DNS: NAMESPACE_DNS,
    UUID_RE: copiaRegex(UUID_RE),
    LOCAL_ID_RE: copiaRegex(LOCAL_ID_RE),
    CLIENT_PREFIX: CLIENT_PREFIX,
    ENVELOPE_PREFIX: ENVELOPE_PREFIX,
    ESQUEMA_IDENTIDADE_V3: ESQUEMA_IDENTIDADE_V3,
    ESQUEMA_IDENTIDADE_V2_UUID: ESQUEMA_IDENTIDADE_V2_UUID,
    ESQUEMA_IDENTIDADE_V2_DERIVADO: ESQUEMA_IDENTIDADE_V2_DERIVADO,
    ESQUEMAS_IDENTIDADE: ESQUEMAS_IDENTIDADE,
    FiscalIdentidadeError: FiscalIdentidadeError,
    validarOwnerId: validarOwnerId,
    validarLocalId: validarLocalId,
    validarNoteVersion: validarNoteVersion,
    uuidV5: uuidV5,
    deriveClientId: deriveClientId,
    deriveEnvelopeId: deriveEnvelopeId,
    resolverClientId: resolverClientId,
    nomeCliente: nomeCliente,
    nomeEnvelope: nomeEnvelope
  });
});

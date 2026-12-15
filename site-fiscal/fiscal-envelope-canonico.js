/* Canonicalizacao local do envelope e hash de integridade.
 *
 * Perfil: fiscal-envelope-json-v1
 * Hash:   SHA-256(UTF-8("fiscal-envelope-v1\n" +
 *          canonicalJsonFromText(jsonText)))
 *
 * A API publica de envelope aceita SOMENTE texto JSON. O serializador
 * canonico de valores em memoria (canonicalJson) e um utilitario legado e
 * NAO e uma fronteira confiavel.
 *
 * Este hash e EXCLUSIVAMENTE LOCAL. Ele nao e:
 *   - content_sha256;
 *   - components_sha256;
 *   - components_payload_sha256.
 * Os tres hashes oficiais sao produzidos/validados pelo PostgreSQL e nao
 * podem ser calculados por este modulo.
 *
 * Modulo puro: sem DOM, storage, fetch, Supabase ou sessao. SHA-256 usa
 * Web Crypto; nao existe fallback nao criptografico.
 */
(function (root, factory) {
  "use strict";
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FiscalEnvelopeCanonico = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (root) {
  "use strict";

  const PROFILE = "fiscal-envelope-json-v1";
  const HASH_PREFIX = "fiscal-envelope-v1\n";
  /* Profundidade em arestas desde a raiz. A raiz e 0; um conteiner vazio no
     nivel 32 e aceito, mas qualquer filho no nivel 33 e rejeitado. */
  const MAX_DEPTH = 32;
  /* Limite do canonicalJson e do texto JSON de entrada, sem contar o
     prefixo de dominio do hash. */
  const MAX_BYTES = 4 * 1024 * 1024;
  /* Orcamento estrutural. O maior envelope sintetico aceito pelo adaptador
     v3 (2.000 linhas + 1.000 componentes) mediu 56.034 nos e 3.012
     conteineres. O limite de 64.000 nos preserva margem operacional e o de
     4.096 conteineres cobre a combinacao maxima. */
  const MAX_NODES = 64000;
  const MAX_CONTAINERS = 4096;
  const HASH_RE = /^[0-9a-f]{64}$/;
  const CHAVE_BRAND = Object.create(null);

  class FiscalEnvelopeCanonicoError extends Error {
    constructor(codigo, campo, mensagem) {
      super((campo ? campo + ": " : "") + mensagem);
      this.name = "FiscalEnvelopeCanonicoError";
      this.codigo = codigo;
      this.campo = campo || null;
    }
  }

  function falha(codigo, campo, mensagem) {
    return new FiscalEnvelopeCanonicoError(codigo, campo, mensagem);
  }

  function validarString(valor, campo) {
    if (typeof valor !== "string") {
      throw falha("TIPO_INVALIDO", campo, "string obrigatoria");
    }
    for (let i = 0; i < valor.length; i++) {
      const codigo = valor.charCodeAt(i);
      if (codigo >= 0xD800 && codigo <= 0xDBFF) {
        if (i + 1 >= valor.length) {
          throw falha("UNICODE_INVALIDO", campo, "surrogate UTF-16 isolado");
        }
        const proximo = valor.charCodeAt(i + 1);
        if (proximo < 0xDC00 || proximo > 0xDFFF) {
          throw falha("UNICODE_INVALIDO", campo, "surrogate UTF-16 isolado");
        }
        i++;
      } else if (codigo >= 0xDC00 && codigo <= 0xDFFF) {
        throw falha("UNICODE_INVALIDO", campo, "surrogate UTF-16 isolado");
      }
    }
    return valor;
  }

  function bytesUtf8Length(texto) {
    let bytes = 0;
    for (let i = 0; i < texto.length; i++) {
      const codigo = texto.charCodeAt(i);
      if (codigo < 0x80) {
        bytes += 1;
      } else if (codigo < 0x800) {
        bytes += 2;
      } else if (codigo >= 0xD800 && codigo <= 0xDBFF) {
        const proximo = texto.charCodeAt(i + 1);
        if (proximo >= 0xDC00 && proximo <= 0xDFFF) {
          bytes += 4;
          i++;
        } else {
          bytes += 3;
        }
      } else {
        bytes += 3;
      }
    }
    return bytes;
  }

  /* Validacao pre-canonicalizacao da arvore produzida por JSON.parse.
     Conta cada valor JSON (raiz, escalares, objetos e arrays) como um no;
     objetos e arrays contam tambem como conteineres. Chaves nao sao nos
     independentes: cada propriedade contribui pelo valor correspondente.
     A varredura acontece antes de qualquer ordenacao de chaves. */
  function validarArvoreJson(raiz) {
    let nos = 0;
    let conteineres = 0;
    const pendentes = [{ valor: raiz, profundidade: 0 }];
    while (pendentes.length > 0) {
      const item = pendentes.pop();
      nos += 1;
      if (nos > MAX_NODES) {
        throw falha(
          "NOS_EXCEDIDOS",
          "json",
          "limite de " + MAX_NODES + " nos JSON excedido"
        );
      }
      if (item.profundidade > MAX_DEPTH) {
        throw falha(
          "PROFUNDIDADE_EXCEDIDA",
          "json",
          "profundidade maxima excedida (limite " + MAX_DEPTH + ")"
        );
      }
      const valor = item.valor;
      if (valor === null) continue;
      const tipo = typeof valor;
      if (tipo === "boolean") continue;
      if (tipo === "number") {
        if (!Number.isFinite(valor)) {
          throw falha("NUMERO_INVALIDO", "json", "numero finito obrigatorio");
        }
        continue;
      }
      if (tipo === "string") {
        validarString(valor, "json");
        continue;
      }
      if (tipo !== "object") {
        throw falha("TIPO_INVALIDO", "json", "tipo nao representavel em JSON");
      }

      conteineres += 1;
      if (conteineres > MAX_CONTAINERS) {
        throw falha(
          "CONTEINERES_EXCEDIDOS",
          "json",
          "limite de " + MAX_CONTAINERS + " conteineres JSON excedido"
        );
      }

      if (Array.isArray(valor)) {
        if (Object.getPrototypeOf(valor) !== Array.prototype) {
          throw falha("TIPO_INVALIDO", "json", "array simples obrigatorio");
        }
        verificarSimbolosProprios(valor, "json");
        const tamanho = valor.length;
        if (!Number.isSafeInteger(tamanho) || tamanho < 0) {
          throw falha("ARRAY_INVALIDO", "json", "length invalido");
        }
        const nomes = Object.getOwnPropertyNames(valor);
        for (const nome of nomes) {
          if (nome === "length") continue;
          if (!chaveArrayIndice(nome, tamanho)) {
            throw falha("ARRAY_INVALIDO", "json", "propriedade extra em array");
          }
          const descritor = Object.getOwnPropertyDescriptor(valor, nome);
          if (!descritor || descritor.get || descritor.set) {
            throw falha("GETTER_PROIBIDO", "json", "getter/setter nao permitido");
          }
          if (descritor.enumerable !== true) {
            throw falha("PROPRIEDADE_NAO_ENUMERAVEL", "json", "indice nao enumeravel");
          }
        }
        for (let i = 0; i < tamanho; i++) {
          const descritor = Object.getOwnPropertyDescriptor(valor, String(i));
          if (!descritor) {
            throw falha("ARRAY_ESPARSO", "json", "array esparso nao permitido");
          }
          if (descritor.get || descritor.set) {
            throw falha("GETTER_PROIBIDO", "json", "getter/setter nao permitido");
          }
          if (descritor.enumerable !== true) {
            throw falha("PROPRIEDADE_NAO_ENUMERAVEL", "json", "indice nao enumeravel");
          }
          pendentes.push({
            valor: descritor.value,
            profundidade: item.profundidade + 1
          });
        }
        continue;
      }

      if (!ehObjetoSimples(valor)) {
        throw falha("TIPO_INVALIDO", "json", "objeto simples obrigatorio");
      }
      verificarSimbolosProprios(valor, "json");
      const nomes = Object.getOwnPropertyNames(valor);
      for (const nome of nomes) {
        const descritor = Object.getOwnPropertyDescriptor(valor, nome);
        if (!descritor) {
          throw falha("ESTRUTURA_INVALIDA", "json", "propriedade sem descritor");
        }
        if (descritor.get || descritor.set) {
          throw falha("GETTER_PROIBIDO", "json", "getter/setter nao permitido");
        }
        if (descritor.enumerable !== true) {
          throw falha("PROPRIEDADE_NAO_ENUMERAVEL", "json", "propriedade nao enumeravel");
        }
        validarString(nome, "json.<chave>");
        pendentes.push({
          valor: descritor.value,
          profundidade: item.profundidade + 1
        });
      }
    }
  }

  /* Fronteira confiavel: recebe somente texto JSON, faz o parse e canonicaliza
     dentro da mesma operacao sincrona. A arvore intermediaria nao e exposta.
     JSON.parse nao executa getters, toJSON, then ou qualquer codigo da entrada
     textual. Nao existe conversao automatica de objetos para JSON. */
  function canonicalJsonFromText(jsonText) {
    if (typeof jsonText !== "string") {
      throw falha(
        "TIPO_INVALIDO",
        "json",
        "texto JSON obrigatorio; objetos JavaScript nao sao aceitos"
      );
    }
    /* Cada code unit UTF-16 contribui com ao menos 1 byte UTF-8. Esta
       pre-verificacao evita varrer textos obviamente acima do limite. */
    if (jsonText.length > MAX_BYTES) {
      throw falha(
        "TAMANHO_EXCEDIDO",
        "json",
        "texto JSON excede o limite de " + MAX_BYTES + " bytes UTF-8"
      );
    }
    const bytes = bytesUtf8Length(jsonText);
    if (bytes > MAX_BYTES) {
      throw falha(
        "TAMANHO_EXCEDIDO",
        "json",
        "texto JSON excede o limite de " + MAX_BYTES + " bytes UTF-8"
      );
    }

    let raiz;
    try {
      raiz = JSON.parse(jsonText);
    } catch (_) {
      throw falha("JSON_INVALIDO", "json", "texto JSON invalido");
    }
    if (raiz === null || typeof raiz !== "object" || Array.isArray(raiz) ||
        !ehObjetoSimples(raiz)) {
      throw falha("RAIZ_INVALIDA", "json", "objeto JSON na raiz obrigatorio");
    }
    try {
      validarArvoreJson(raiz);
    } catch (erro) {
      if (erro instanceof FiscalEnvelopeCanonicoError) throw erro;
      throw falha("ESTRUTURA_INVALIDA", "json", "validacao da arvore JSON falhou");
    }
    return canonicalJsonInterno(raiz, true);
  }

  function ehObjetoSimples(valor) {
    if (valor === null || typeof valor !== "object" || Array.isArray(valor)) {
      return false;
    }
    const proto = Object.getPrototypeOf(valor);
    return proto === Object.prototype || proto === null;
  }

  function construtorGlobal(nome) {
    const raiz = (typeof globalThis !== "undefined" ? globalThis : root);
    return raiz && typeof raiz[nome] === "function" ? raiz[nome] : null;
  }

  function chamarGetterIntrinseco(proto, propriedade, valor) {
    if (!proto) return false;
    const descritor = Object.getOwnPropertyDescriptor(proto, propriedade);
    if (!descritor || typeof descritor.get !== "function") return false;
    try {
      descritor.get.call(valor);
      return true;
    } catch (_) {
      return false;
    }
  }

  /* Built-ins podem perder o Symbol.toStringTag se o protótipo for trocado
     deliberadamente. Estes brand checks impedem que Date/Map/Set/typed arrays
     sejam tratados como objetos simples. Instâncias de classes com protótipo
     resetado e Proxy não têm detecção portátil; ver limitações no relatório.
     Promise não tem brand check padrão sem efeitos (then altera reações);
     permanece uma limitação documentada e deve ser barrada na fronteira JSON. */
  function builtinProibido(valor) {
    const AB = construtorGlobal("ArrayBuffer");
    if (AB && typeof AB.isView === "function" && AB.isView(valor)) {
      return true;
    }
    if (AB && chamarGetterIntrinseco(AB.prototype, "byteLength", valor)) {
      return true;
    }
    const SAB = construtorGlobal("SharedArrayBuffer");
    if (SAB && chamarGetterIntrinseco(SAB.prototype, "byteLength", valor)) {
      return true;
    }
    const tag = Object.prototype.toString.call(valor);
    if (tag !== "[object Object]" && tag !== "[object Array]") return true;
    /* Map/Set/WeakMap/WeakSet podem perder o Symbol.toStringTag apos troca
       deliberada de protótipo. Estes brand checks cobrem esse caso mesmo
       quando o objeto tem propriedades próprias. */
    const M = construtorGlobal("Map");
    const S = construtorGlobal("Set");
    const WM = construtorGlobal("WeakMap");
    const WS = construtorGlobal("WeakSet");
    const WR = construtorGlobal("WeakRef");
    const FR = construtorGlobal("FinalizationRegistry");
    if (M) { try { M.prototype.has.call(valor, null); return true; } catch (_) {} }
    if (S) { try { S.prototype.has.call(valor, null); return true; } catch (_) {} }
    if (WM) { try { WM.prototype.has.call(valor, CHAVE_BRAND); return true; } catch (_) {} }
    if (WS) { try { WS.prototype.has.call(valor, CHAVE_BRAND); return true; } catch (_) {} }
    if (WR && typeof WR.prototype.deref === "function") {
      try { WR.prototype.deref.call(valor); return true; } catch (_) {}
    }
    if (FR && typeof FR.prototype.unregister === "function") {
      try { FR.prototype.unregister.call(valor, CHAVE_BRAND); return true; } catch (_) {}
    }
    const SYM = construtorGlobal("Symbol");
    if (SYM && typeof SYM.prototype.valueOf === "function") {
      try { SYM.prototype.valueOf.call(valor); return true; } catch (_) {}
    }
    const BI = construtorGlobal("BigInt");
    if (BI && typeof BI.prototype.valueOf === "function") {
      try { BI.prototype.valueOf.call(valor); return true; } catch (_) {}
    }
    const URLc = construtorGlobal("URL");
    if (URLc && chamarGetterIntrinseco(URLc.prototype, "href", valor)) {
      return true;
    }
    const USP = construtorGlobal("URLSearchParams");
    if (USP && typeof USP.prototype.has === "function") {
      try { USP.prototype.has.call(valor, "x"); return true; } catch (_) {}
    }
    const AC = construtorGlobal("AbortController");
    if (AC && chamarGetterIntrinseco(AC.prototype, "signal", valor)) {
      return true;
    }
    /* Headers, Blob e outros objetos de plataforma nao tem brand check
       portatil apos reset de prototipo. Em Node, o brand check de Headers
       (undici) depende de instanceof e deixa de reconhecer a instancia.
       A fronteira deve fornecer apenas dados JSON. */
    return false;
  }

  function chaveArrayIndice(nome, tamanho) {
    if (!/^(0|[1-9][0-9]*)$/.test(nome)) return false;
    const indice = Number(nome);
    return Number.isSafeInteger(indice) && indice >= 0 && indice < tamanho &&
      String(indice) === nome;
  }

  function verificarSimbolosProprios(valor, campo) {
    const simbolos = Object.getOwnPropertySymbols(valor);
    if (simbolos.length === 0) return;
    for (const simbolo of simbolos) {
      const descritor = Object.getOwnPropertyDescriptor(valor, simbolo);
      if (descritor && (descritor.get || descritor.set)) {
        throw falha("GETTER_PROIBIDO", campo, "getter/setter simbolico nao permitido");
      }
    }
    throw falha("CHAVE_INVALIDA", campo, "chaves simbolicas nao sao permitidas");
  }

  function compararChaves(a, b) {
    if (a < b) return -1;
    if (a > b) return 1;
    return 0;
  }

  function criarEstado(arvoreJson) {
    return {
      partes: [],
      bytes: 0,
      pilha: new WeakSet(),
      arvoreJson: arvoreJson === true
    };
  }

  function adicionar(estado, texto) {
    estado.bytes += bytesUtf8Length(texto);
    if (estado.bytes > MAX_BYTES) {
      throw falha(
        "TAMANHO_EXCEDIDO",
        "canonicalJson",
        "canonicalJson excede o limite de " + MAX_BYTES + " bytes UTF-8"
      );
    }
    estado.partes.push(texto);
  }

  /* Convencao de profundidade: a raiz tem profundidade 0; cada filho
     incrementa 1. O limite 32 aceita um escalar no nivel 32. */
  function canonicalizar(valor, estado, profundidade, campo) {
    if (profundidade > MAX_DEPTH) {
      throw falha(
        "PROFUNDIDADE_EXCEDIDA",
        campo,
        "profundidade maxima excedida (limite " + MAX_DEPTH + ")"
      );
    }

    if (valor === null) {
      adicionar(estado, "null");
      return;
    }

    const tipo = typeof valor;
    if (tipo === "boolean") {
      adicionar(estado, valor ? "true" : "false");
      return;
    }
    if (tipo === "number") {
      if (!Number.isFinite(valor)) {
        throw falha("NUMERO_INVALIDO", campo, "numero finito obrigatorio");
      }
      const numero = Object.is(valor, -0) ? 0 : valor;
      adicionar(estado, JSON.stringify(numero));
      return;
    }
    if (tipo === "string") {
      adicionar(estado, JSON.stringify(validarString(valor, campo)));
      return;
    }
    if (tipo === "undefined") {
      throw falha("TIPO_INVALIDO", campo, "undefined nao e representavel");
    }
    if (tipo === "bigint") {
      throw falha("TIPO_INVALIDO", campo, "BigInt nao e representavel");
    }
    if (tipo === "function" || tipo === "symbol") {
      throw falha("TIPO_INVALIDO", campo, "funcao ou simbolo nao e representavel");
    }
    if (tipo !== "object") {
      throw falha("TIPO_INVALIDO", campo, "tipo nao representavel");
    }

    if (estado.pilha.has(valor)) {
      throw falha("REFERENCIA_CIRCULAR", campo, "referencia circular");
    }
    estado.pilha.add(valor);
    try {
      const ehArray = Array.isArray(valor);
      if (!ehArray && !ehObjetoSimples(valor)) {
        throw falha("TIPO_INVALIDO", campo, "objeto simples obrigatorio");
      }
      if (ehArray && Object.getPrototypeOf(valor) !== Array.prototype) {
        throw falha("TIPO_INVALIDO", campo, "array simples obrigatorio");
      }
      /* A arvore de JSON.parse nao pode conter simbolos nem built-ins. Evitar
         os brand checks nesse caminho impede introspeccao desnecessaria e
         elimina a execucao de Symbol.toStringTag herdado. */
      if (!estado.arvoreJson) {
        /* Nao chamar Object.prototype.toString antes desta checagem: um getter
           de Symbol.toStringTag poderia executar codigo durante a introspeccao. */
        verificarSimbolosProprios(valor, campo);
        if (builtinProibido(valor)) {
          throw falha("TIPO_INVALIDO", campo, "builtin ou classe nao representavel");
        }
      }
      if (ehArray) {
        canonicalizarArray(valor, estado, profundidade, campo);
        return;
      }
      canonicalizarObjeto(valor, estado, profundidade, campo);
    } catch (erro) {
      if (erro instanceof FiscalEnvelopeCanonicoError) throw erro;
      throw falha("ESTRUTURA_INVALIDA", campo, "introspeccao do objeto falhou");
    } finally {
      estado.pilha.delete(valor);
    }
  }

  function canonicalizarObjeto(valor, estado, profundidade, campo) {
    if (!estado.arvoreJson && Object.getOwnPropertySymbols(valor).length > 0) {
      throw falha("CHAVE_INVALIDA", campo, "chaves simbolicas nao sao permitidas");
    }
    const nomes = Object.getOwnPropertyNames(valor);
    const chaves = [];
    for (const nome of nomes) {
      const descritor = Object.getOwnPropertyDescriptor(valor, nome);
      if (!descritor) {
        throw falha("ESTRUTURA_INVALIDA", campo, "propriedade sem descritor");
      }
      if (descritor.get || descritor.set) {
        throw falha("GETTER_PROIBIDO", campo + "." + nome, "getter/setter nao permitido");
      }
      if (descritor.enumerable !== true) {
        throw falha("PROPRIEDADE_NAO_ENUMERAVEL", campo + "." + nome, "propriedade nao enumeravel");
      }
      validarString(nome, campo + ".<chave>");
      chaves.push(nome);
    }
    chaves.sort(compararChaves);
    adicionar(estado, "{");
    for (let i = 0; i < chaves.length; i++) {
      const chave = chaves[i];
      if (i > 0) adicionar(estado, ",");
      adicionar(estado, JSON.stringify(chave));
      adicionar(estado, ":");
      canonicalizar(
        Object.getOwnPropertyDescriptor(valor, chave).value,
        estado,
        profundidade + 1,
        campo + "." + chave
      );
    }
    adicionar(estado, "}");
  }

  function canonicalizarArray(valor, estado, profundidade, campo) {
    if (!estado.arvoreJson && Object.getOwnPropertySymbols(valor).length > 0) {
      throw falha("CHAVE_INVALIDA", campo, "chaves simbolicas nao sao permitidas");
    }
    const tamanho = valor.length;
    if (!Number.isSafeInteger(tamanho) || tamanho < 0) {
      throw falha("ARRAY_INVALIDO", campo, "length invalido");
    }
    const nomes = Object.getOwnPropertyNames(valor);
    for (const nome of nomes) {
      if (nome === "length") continue;
      if (!chaveArrayIndice(nome, tamanho)) {
        throw falha("ARRAY_INVALIDO", campo + "." + nome, "propriedade extra em array");
      }
      const descritor = Object.getOwnPropertyDescriptor(valor, nome);
      if (!descritor || descritor.get || descritor.set) {
        throw falha("GETTER_PROIBIDO", campo + "[" + nome + "]", "getter/setter nao permitido");
      }
      if (descritor.enumerable !== true) {
        throw falha("PROPRIEDADE_NAO_ENUMERAVEL", campo + "[" + nome + "]", "indice nao enumeravel");
      }
    }
    adicionar(estado, "[");
    for (let i = 0; i < tamanho; i++) {
      if (i > 0) adicionar(estado, ",");
      const descritor = Object.getOwnPropertyDescriptor(valor, String(i));
      if (!descritor) {
        throw falha("ARRAY_ESPARSO", campo + "[" + i + "]", "array esparso nao permitido");
      }
      if (descritor.get || descritor.set) {
        throw falha("GETTER_PROIBIDO", campo + "[" + i + "]", "getter/setter nao permitido");
      }
      if (descritor.enumerable !== true) {
        throw falha("PROPRIEDADE_NAO_ENUMERAVEL", campo + "[" + i + "]", "indice nao enumeravel");
      }
      canonicalizar(descritor.value, estado, profundidade + 1, campo + "[" + i + "]");
    }
    adicionar(estado, "]");
  }

  function canonicalJsonInterno(valor, arvoreJson) {
    const estado = criarEstado(arvoreJson);
    canonicalizar(valor, estado, 0, arvoreJson ? "json" : "valor");
    const texto = estado.partes.join("");
    const bytes = bytesUtf8Length(texto);
    if (bytes > MAX_BYTES) {
      throw falha(
        "TAMANHO_EXCEDIDO",
        "canonicalJson",
        "canonicalJson excede o limite de " + MAX_BYTES + " bytes UTF-8"
      );
    }
    return texto;
  }

  function canonicalJson(valor) {
    return canonicalJsonInterno(valor, false);
  }

  function obterCrypto() {
    const cryptoApi = (root && root.crypto) ||
      (typeof globalThis !== "undefined" ? globalThis.crypto : null);
    if (!cryptoApi || !cryptoApi.subtle ||
        typeof cryptoApi.subtle.digest !== "function") {
      throw falha("CRYPTO_INDISPONIVEL", "crypto", "Web Crypto SHA-256 indisponivel");
    }
    return cryptoApi;
  }

  function obterTextEncoder() {
    const Encoder = (root && root.TextEncoder) ||
      (typeof TextEncoder !== "undefined" ? TextEncoder : null);
    if (typeof Encoder !== "function") {
      throw falha("CRYPTO_INDISPONIVEL", "TextEncoder", "TextEncoder indisponivel");
    }
    return Encoder;
  }

  async function sha256Texto(texto) {
    const valor = validarString(texto, "texto");
    const cryptoApi = obterCrypto();
    const Encoder = obterTextEncoder();
    let bytes;
    try {
      bytes = new Encoder().encode(valor);
    } catch (erro) {
      const falhaCodificada = falha("CRYPTO_INDISPONIVEL", "TextEncoder", "falha ao codificar UTF-8");
      falhaCodificada.causa = erro;
      throw falhaCodificada;
    }
    let digest;
    try {
      digest = await cryptoApi.subtle.digest("SHA-256", bytes);
    } catch (erro) {
      const falhaDigest = falha("HASH_FALHOU", "crypto", "falha ao calcular SHA-256");
      falhaDigest.causa = erro;
      throw falhaDigest;
    }
    try {
      const bytesDigest = new Uint8Array(digest);
      if (bytesDigest.length !== 32) {
        throw new Error("SHA-256 deve ter 32 bytes");
      }
      return Array.from(bytesDigest).map(function (byte) {
        return byte.toString(16).padStart(2, "0");
      }).join("");
    } catch (erro) {
      const falhaDigest = falha("HASH_FALHOU", "crypto", "retorno SHA-256 invalido");
      falhaDigest.causa = erro;
      throw falhaDigest;
    }
  }

  /* Utilitario legado sobre valores em memoria. NAO e a fronteira confiavel:
     um objeto arbitrario pode perder a identidade antes de ser introspectado.
     Nao use com entrada externa; use canonicalJsonFromText. */
  async function sha256Hex(valor) {
    return sha256Texto(canonicalJson(valor));
  }

  /* Hash oficial local do envelope. Aceita exclusivamente texto JSON e usa a
     fronteira confiavel. Objetos JavaScript, inclusive Promise com prototipo
     resetado, sao rejeitados por TIPO_INVALIDO antes de qualquer inspecao. */
  async function hashEnvelope(jsonText) {
    return sha256Texto(HASH_PREFIX + canonicalJsonFromText(jsonText));
  }

  async function verifyEnvelopeHash(jsonText, expectedHash) {
    /* Precedencia normativa: tipo do texto, formato do hash, conteudo JSON. */
    if (typeof jsonText !== "string") {
      throw falha(
        "TIPO_INVALIDO",
        "json",
        "texto JSON obrigatorio; objetos JavaScript nao sao aceitos"
      );
    }
    if (typeof expectedHash !== "string" || !HASH_RE.test(expectedHash)) {
      throw falha("HASH_INVALIDO", "expectedHash", "SHA-256 minusculo de 64 hex obrigatorio");
    }
    return (await hashEnvelope(jsonText)) === expectedHash;
  }

  return Object.freeze({
    PROFILE: PROFILE,
    HASH_PREFIX: HASH_PREFIX,
    MAX_DEPTH: MAX_DEPTH,
    MAX_BYTES: MAX_BYTES,
    MAX_NODES: MAX_NODES,
    MAX_CONTAINERS: MAX_CONTAINERS,
    FiscalEnvelopeCanonicoError: FiscalEnvelopeCanonicoError,
    canonicalJson: canonicalJson,
    canonicalJsonFromText: canonicalJsonFromText,
    sha256Texto: sha256Texto,
    sha256Hex: sha256Hex,
    hashEnvelope: hashEnvelope,
    verifyEnvelopeHash: verifyEnvelopeHash
  });
});

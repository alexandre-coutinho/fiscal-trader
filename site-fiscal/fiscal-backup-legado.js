(function (root, factory) {
  "use strict";
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FiscalBackupLegado = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (root) {
  "use strict";

  const SCHEMA = "fiscal-trader-legacy-archive-v1";
  const SCHEMA_VERSION = 1;
  const MAX_BYTES = 25 * 1024 * 1024;
  const CHAVES = Object.freeze({
    fiscal: "fiscal-robosinais-v1",
    risco: "fiscal-risco-v1"
  });
  const HASH_RE = /^[0-9a-f]{64}$/;

  function falha(codigo, campo, mensagem) {
    const erro = new Error((campo ? campo + ": " : "") + mensagem);
    erro.name = "FiscalBackupLegadoError";
    erro.codigo = codigo;
    erro.campo = campo || null;
    return erro;
  }

  function objetoSimples(valor) {
    return valor !== null && typeof valor === "object" && !Array.isArray(valor);
  }

  function exigirObjeto(valor, campo) {
    if (!objetoSimples(valor)) throw falha("ESTRUTURA_INVALIDA", campo, "objeto JSON obrigatorio");
    return valor;
  }

  function exigirArray(valor, campo) {
    if (!Array.isArray(valor)) throw falha("ESTRUTURA_INVALIDA", campo, "array JSON obrigatorio");
    return valor;
  }

  function bytesUtf8(valor) {
    if (typeof TextEncoder !== "function") {
      throw falha("UTF8_INDISPONIVEL", "TextEncoder", "codificador UTF-8 indisponivel");
    }
    return new TextEncoder().encode(String(valor));
  }

  async function sha256Texto(valor) {
    const cryptoApi = root && root.crypto ? root.crypto :
      (typeof globalThis !== "undefined" ? globalThis.crypto : null);
    if (!cryptoApi || !cryptoApi.subtle || typeof cryptoApi.subtle.digest !== "function") {
      throw falha("CRYPTO_INDISPONIVEL", "crypto.subtle", "SHA-256 indisponivel neste contexto");
    }
    const digest = await cryptoApi.subtle.digest("SHA-256", bytesUtf8(valor));
    return Array.from(new Uint8Array(digest)).map(function (b) {
      return b.toString(16).padStart(2, "0");
    }).join("");
  }

  function validarProfundidade(valor, campo, profundidade) {
    if (profundidade > 64) throw falha("ESTRUTURA_PROFUNDA", campo, "JSON excede a profundidade segura");
    if (Array.isArray(valor)) {
      valor.forEach(function (item, i) {
        validarProfundidade(item, campo + "[" + i + "]", profundidade + 1);
      });
      return;
    }
    if (objetoSimples(valor)) {
      Object.keys(valor).forEach(function (chave) {
        validarProfundidade(valor[chave], campo + "." + chave, profundidade + 1);
      });
    }
  }

  function analisarFiscal(raw) {
    let valor;
    try { valor = JSON.parse(raw); }
    catch (_) { throw falha("JSON_INVALIDO", "fiscal", "conteudo legado nao e JSON valido"); }
    exigirObjeto(valor, "fiscal");
    validarProfundidade(valor, "fiscal", 0);
    if (valor.schema !== "fiscal-site-v1") {
      throw falha("SCHEMA_INVALIDO", "fiscal.schema", "schema legado Fiscal inesperado");
    }
    const notas = exigirArray(valor.notas, "fiscal.notas");
    const lotes = exigirArray(valor.lotes, "fiscal.lotes");
    const conferencias = exigirObjeto(valor.conferencias, "fiscal.conferencias");
    let linhas = 0;
    notas.forEach(function (nota, i) {
      exigirObjeto(nota, "fiscal.notas[" + i + "]");
      linhas += exigirArray(nota.linhas, "fiscal.notas[" + i + "].linhas").length;
    });
    let pendentes = 0;
    let reabertas = 0;
    Object.keys(conferencias).forEach(function (mes) {
      const conferencia = exigirObjeto(conferencias[mes], "fiscal.conferencias." + mes);
      if (conferencia.status === "pendente") pendentes += 1;
      if (typeof conferencia.reaberta_em === "string" && conferencia.reaberta_em !== "") reabertas += 1;
    });
    return {
      valor: valor,
      contagens: {
        notas: notas.length,
        linhas: linhas,
        lotes: lotes.length,
        aberturas: Number(valor.abertura !== null && valor.abertura !== undefined) +
          Number(valor.abertura_comum !== null && valor.abertura_comum !== undefined),
        conferencias_mensais: Object.keys(conferencias).length,
        conferencias_pendentes: pendentes,
        conferencias_reabertas: reabertas
      }
    };
  }

  function analisarRisco(raw) {
    let valor;
    try { valor = JSON.parse(raw); }
    catch (_) { throw falha("JSON_INVALIDO", "risco", "conteudo legado nao e JSON valido"); }
    exigirObjeto(valor, "risco");
    validarProfundidade(valor, "risco", 0);
    if (valor.schema !== "fiscal-risco-v1") {
      throw falha("SCHEMA_INVALIDO", "risco.schema", "schema legado Risco inesperado");
    }
    const posicoes = exigirArray(valor.posicoes, "risco.posicoes");
    const movimentos = exigirArray(valor.movimentos, "risco.movimentos");
    const audit = valor.audit === undefined ? [] : exigirArray(valor.audit, "risco.audit");
    return {
      valor: valor,
      contagens: {
        posicoes: posicoes.length,
        movimentos: movimentos.length,
        audit: audit.length
      }
    };
  }

  function compararCanonico(a, b) {
    if (Array.isArray(a) || Array.isArray(b)) {
      return Array.isArray(a) && Array.isArray(b) && a.length === b.length &&
        a.every(function (item, i) { return compararCanonico(item, b[i]); });
    }
    if (objetoSimples(a) || objetoSimples(b)) {
      if (!objetoSimples(a) || !objetoSimples(b)) return false;
      const ka = Object.keys(a).sort();
      const kb = Object.keys(b).sort();
      return ka.length === kb.length && ka.every(function (k, i) {
        return k === kb[i] && compararCanonico(a[k], b[k]);
      });
    }
    return a === b;
  }

  function exigirChavesExatas(valor, chaves, campo) {
    exigirObjeto(valor, campo);
    const atuais = Object.keys(valor).sort();
    const esperadas = chaves.slice().sort();
    if (atuais.length !== esperadas.length ||
        atuais.some(function (chave, i) { return chave !== esperadas[i]; })) {
      throw falha("CHAVES_INVALIDAS", campo, "campos ausentes ou desconhecidos");
    }
  }

  function montarNucleo(arquivo) {
    return {
      schema: arquivo.schema,
      schema_version: arquivo.schema_version,
      archive_type: arquivo.archive_type,
      exported_at: arquivo.exported_at,
      source: arquivo.source,
      entries: arquivo.entries
    };
  }

  async function montarArquivo(entrada) {
    entrada = entrada || {};
    if (typeof entrada.rawFiscal !== "string" || entrada.rawFiscal.length === 0) {
      throw falha("CHAVE_AUSENTE", CHAVES.fiscal, "chave global Fiscal nao encontrada");
    }
    if (typeof entrada.rawRisco !== "string" || entrada.rawRisco.length === 0) {
      throw falha("CHAVE_AUSENTE", CHAVES.risco, "chave global Risco nao encontrada");
    }
    const fiscal = analisarFiscal(entrada.rawFiscal);
    const risco = analisarRisco(entrada.rawRisco);
    const exportedAt = entrada.exportedAt || new Date().toISOString();
    if (typeof exportedAt !== "string" || Number.isNaN(Date.parse(exportedAt))) {
      throw falha("DATA_INVALIDA", "exported_at", "data ISO invalida");
    }
    const origin = entrada.origin === undefined ? "desconhecida" : entrada.origin;
    if (typeof origin !== "string" || origin.length < 1 || origin.length > 255) {
      throw falha("ORIGEM_INVALIDA", "source.origin", "origem invalida");
    }
    const arquivo = {
      schema: SCHEMA,
      schema_version: SCHEMA_VERSION,
      archive_type: "legacy_local_storage_preservation",
      exported_at: exportedAt,
      source: {
        storage: "localStorage",
        mode: "read_only_archive",
        origin: origin,
        keys: { fiscal: CHAVES.fiscal, risco: CHAVES.risco }
      },
      entries: {
        fiscal: {
          key: CHAVES.fiscal,
          raw: entrada.rawFiscal,
          raw_sha256: await sha256Texto(entrada.rawFiscal),
          counts: fiscal.contagens
        },
        risco: {
          key: CHAVES.risco,
          raw: entrada.rawRisco,
          raw_sha256: await sha256Texto(entrada.rawRisco),
          counts: risco.contagens
        }
      }
    };
    arquivo.integrity = {
      algorithm: "SHA-256",
      sha256: await sha256Texto(JSON.stringify(montarNucleo(arquivo)))
    };
    const tamanho = bytesUtf8(JSON.stringify(arquivo)).length;
    if (tamanho > MAX_BYTES) throw falha("ARQUIVO_MUITO_GRANDE", "archive", "arquivo excede 25 MB");
    await validarArquivo(arquivo);
    return arquivo;
  }

  async function exportarLocalStorage(storage, opcoes) {
    if (!storage || typeof storage.getItem !== "function") {
      throw falha("STORAGE_INVALIDO", "localStorage", "interface de leitura indisponivel");
    }
    const rawFiscal = storage.getItem(CHAVES.fiscal);
    const rawRisco = storage.getItem(CHAVES.risco);
    opcoes = opcoes || {};
    return montarArquivo({
      rawFiscal: rawFiscal,
      rawRisco: rawRisco,
      exportedAt: opcoes.exportedAt,
      origin: opcoes.origin
    });
  }

  const SCHEMA_CONTA = "fiscal-trader-owner-legacy-archive-v1";

  function chaveFiscalConta(ownerId) {
    if (typeof ownerId !== "string" ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(ownerId)) {
      throw falha("OWNER_INVALIDO", "owner_id", "identificador da conta invalido");
    }
    return CHAVES.fiscal + ":" + ownerId;
  }

  function montarNucleoConta(arquivo) {
    return {
      schema: arquivo.schema,
      schema_version: arquivo.schema_version,
      archive_type: arquivo.archive_type,
      exported_at: arquivo.exported_at,
      source: arquivo.source,
      entry: arquivo.entry
    };
  }

  async function montarArquivoConta(entrada) {
    entrada = entrada || {};
    const key = chaveFiscalConta(entrada.ownerId);
    if (typeof entrada.rawFiscal !== "string" || entrada.rawFiscal.length === 0) {
      throw falha("CHAVE_AUSENTE", key, "chave Fiscal da conta conectada nao encontrada");
    }
    const fiscal = analisarFiscal(entrada.rawFiscal);
    const exportedAt = entrada.exportedAt || new Date().toISOString();
    if (typeof exportedAt !== "string" || Number.isNaN(Date.parse(exportedAt))) {
      throw falha("DATA_INVALIDA", "exported_at", "data ISO invalida");
    }
    const origin = entrada.origin === undefined ? "desconhecida" : entrada.origin;
    if (typeof origin !== "string" || origin.length < 1 || origin.length > 255) {
      throw falha("ORIGEM_INVALIDA", "source.origin", "origem invalida");
    }
    const arquivo = {
      schema: SCHEMA_CONTA,
      schema_version: 1,
      archive_type: "owner_scoped_legacy_local_storage_preservation",
      exported_at: exportedAt,
      source: {
        storage: "localStorage",
        mode: "read_only_archive",
        origin: origin,
        owner_id: entrada.ownerId
      },
      entry: {
        key: key,
        owner_id: entrada.ownerId,
        raw: entrada.rawFiscal,
        raw_sha256: await sha256Texto(entrada.rawFiscal),
        counts: fiscal.contagens
      }
    };
    arquivo.integrity = {
      algorithm: "SHA-256",
      sha256: await sha256Texto(JSON.stringify(montarNucleoConta(arquivo)))
    };
    if (bytesUtf8(JSON.stringify(arquivo)).length > MAX_BYTES) {
      throw falha("ARQUIVO_MUITO_GRANDE", "archive", "arquivo excede 25 MB");
    }
    await validarArquivoConta(arquivo);
    return arquivo;
  }

  async function exportarChaveFiscalConta(storage, ownerId, opcoes) {
    if (!storage || typeof storage.getItem !== "function") {
      throw falha("STORAGE_INVALIDO", "localStorage", "interface de leitura indisponivel");
    }
    const key = chaveFiscalConta(ownerId);
    let rawFiscal;
    try { rawFiscal = storage.getItem(key); }
    catch (_) { throw falha("LEITURA_FALHOU", key, "nao foi possivel ler a chave Fiscal da conta"); }
    opcoes = opcoes || {};
    return montarArquivoConta({
      ownerId: ownerId,
      rawFiscal: rawFiscal,
      exportedAt: opcoes.exportedAt,
      origin: opcoes.origin
    });
  }

  async function validarArquivoConta(arquivo) {
    exigirChavesExatas(arquivo, [
      "schema", "schema_version", "archive_type", "exported_at", "source", "entry", "integrity"
    ], "archive");
    if (arquivo.schema !== SCHEMA_CONTA || arquivo.schema_version !== 1 ||
        arquivo.archive_type !== "owner_scoped_legacy_local_storage_preservation") {
      throw falha("SCHEMA_INVALIDO", "archive", "tipo ou versao do arquivo da conta nao suportado");
    }
    if (typeof arquivo.exported_at !== "string" || Number.isNaN(Date.parse(arquivo.exported_at))) {
      throw falha("DATA_INVALIDA", "archive.exported_at", "data ISO invalida");
    }
    exigirChavesExatas(arquivo.source, ["storage", "mode", "origin", "owner_id"], "archive.source");
    if (arquivo.source.storage !== "localStorage" || arquivo.source.mode !== "read_only_archive" ||
        typeof arquivo.source.origin !== "string" || arquivo.source.origin.length < 1 ||
        arquivo.source.origin.length > 255) {
      throw falha("ORIGEM_INVALIDA", "archive.source", "origem ou modo de arquivo invalido");
    }
    const expectedKey = chaveFiscalConta(arquivo.source.owner_id);
    exigirChavesExatas(arquivo.entry, ["key", "owner_id", "raw", "raw_sha256", "counts"], "archive.entry");
    if (arquivo.entry.key !== expectedKey || arquivo.entry.owner_id !== arquivo.source.owner_id ||
        typeof arquivo.entry.raw !== "string" || arquivo.entry.raw.length === 0 ||
        typeof arquivo.entry.raw_sha256 !== "string" || !HASH_RE.test(arquivo.entry.raw_sha256)) {
      throw falha("ENTRADA_INVALIDA", "archive.entry", "chave, conta, texto bruto ou SHA-256 invalido");
    }
    const digest = await sha256Texto(arquivo.entry.raw);
    if (digest !== arquivo.entry.raw_sha256) {
      throw falha("HASH_DIVERGENTE", "archive.entry", "SHA-256 do conteudo bruto diverge");
    }
    const analisado = analisarFiscal(arquivo.entry.raw);
    if (!compararCanonico(arquivo.entry.counts, analisado.contagens)) {
      throw falha("CONTAGENS_DIVERGENTES", "archive.entry", "contagens nao correspondem ao conteudo bruto");
    }
    exigirChavesExatas(arquivo.integrity, ["algorithm", "sha256"], "archive.integrity");
    if (arquivo.integrity.algorithm !== "SHA-256" ||
        typeof arquivo.integrity.sha256 !== "string" || !HASH_RE.test(arquivo.integrity.sha256)) {
      throw falha("INTEGRIDADE_INVALIDA", "archive.integrity", "metadados de integridade invalidos");
    }
    const esperado = await sha256Texto(JSON.stringify(montarNucleoConta(arquivo)));
    if (esperado !== arquivo.integrity.sha256) {
      throw falha("HASH_DIVERGENTE", "archive.integrity", "integridade geral do arquivo diverge");
    }
    if (bytesUtf8(JSON.stringify(arquivo)).length > MAX_BYTES) {
      throw falha("ARQUIVO_MUITO_GRANDE", "archive", "arquivo excede 25 MB");
    }
    return {
      ok: true,
      schema: SCHEMA_CONTA,
      counts: analisado.contagens
    };
  }

  async function validarArquivo(arquivo) {
    exigirChavesExatas(arquivo, [
      "schema", "schema_version", "archive_type", "exported_at", "source", "entries", "integrity"
    ], "archive");
    if (arquivo.schema !== SCHEMA || arquivo.schema_version !== SCHEMA_VERSION ||
        arquivo.archive_type !== "legacy_local_storage_preservation") {
      throw falha("SCHEMA_INVALIDO", "archive", "tipo ou versao de arquivo legado nao suportado");
    }
    if (typeof arquivo.exported_at !== "string" || Number.isNaN(Date.parse(arquivo.exported_at))) {
      throw falha("DATA_INVALIDA", "archive.exported_at", "data ISO invalida");
    }
    exigirChavesExatas(arquivo.source, ["storage", "mode", "origin", "keys"], "archive.source");
    if (arquivo.source.storage !== "localStorage" || arquivo.source.mode !== "read_only_archive" ||
        typeof arquivo.source.origin !== "string" || arquivo.source.origin.length < 1 ||
        arquivo.source.origin.length > 255) {
      throw falha("ORIGEM_INVALIDA", "archive.source", "origem ou modo de arquivo invalido");
    }
    exigirChavesExatas(arquivo.source.keys, ["fiscal", "risco"], "archive.source.keys");
    if (arquivo.source.keys.fiscal !== CHAVES.fiscal || arquivo.source.keys.risco !== CHAVES.risco) {
      throw falha("CHAVES_INVALIDAS", "archive.source.keys", "chaves globais nao correspondem ao contrato legado");
    }
    exigirChavesExatas(arquivo.entries, ["fiscal", "risco"], "archive.entries");
    const definicoes = [
      { nome: "fiscal", chave: CHAVES.fiscal, analisar: analisarFiscal },
      { nome: "risco", chave: CHAVES.risco, analisar: analisarRisco }
    ];
    for (const def of definicoes) {
      const item = arquivo.entries[def.nome];
      exigirChavesExatas(item, ["key", "raw", "raw_sha256", "counts"], "archive.entries." + def.nome);
      if (item.key !== def.chave || typeof item.raw !== "string" || item.raw.length === 0 ||
          typeof item.raw_sha256 !== "string" || !HASH_RE.test(item.raw_sha256)) {
        throw falha("ENTRADA_INVALIDA", "archive.entries." + def.nome, "chave, texto bruto ou SHA-256 invalido");
      }
      const digest = await sha256Texto(item.raw);
      if (digest !== item.raw_sha256) {
        throw falha("HASH_DIVERGENTE", "archive.entries." + def.nome, "SHA-256 do conteudo bruto diverge");
      }
      const analisado = def.analisar(item.raw);
      if (!compararCanonico(item.counts, analisado.contagens)) {
        throw falha("CONTAGENS_DIVERGENTES", "archive.entries." + def.nome, "contagens nao correspondem ao conteudo bruto");
      }
    }
    exigirChavesExatas(arquivo.integrity, ["algorithm", "sha256"], "archive.integrity");
    if (arquivo.integrity.algorithm !== "SHA-256" ||
        typeof arquivo.integrity.sha256 !== "string" || !HASH_RE.test(arquivo.integrity.sha256)) {
      throw falha("INTEGRIDADE_INVALIDA", "archive.integrity", "metadados de integridade invalidos");
    }
    const esperado = await sha256Texto(JSON.stringify(montarNucleo(arquivo)));
    if (esperado !== arquivo.integrity.sha256) {
      throw falha("HASH_DIVERGENTE", "archive.integrity", "integridade geral do arquivo diverge");
    }
    if (bytesUtf8(JSON.stringify(arquivo)).length > MAX_BYTES) {
      throw falha("ARQUIVO_MUITO_GRANDE", "archive", "arquivo excede 25 MB");
    }
    return {
      ok: true,
      schema: SCHEMA,
      counts: {
        fiscal: arquivo.entries.fiscal.counts,
        risco: arquivo.entries.risco.counts
      }
    };
  }

  return Object.freeze({
    SCHEMA: SCHEMA,
    SCHEMA_VERSION: SCHEMA_VERSION,
    CHAVES: CHAVES,
    MAX_BYTES: MAX_BYTES,
    exportarLocalStorage: exportarLocalStorage,
    exportarChaveFiscalConta: exportarChaveFiscalConta,
    montarArquivo: montarArquivo,
    montarArquivoConta: montarArquivoConta,
    validarArquivo: validarArquivo,
    validarArquivoConta: validarArquivoConta
  });
});
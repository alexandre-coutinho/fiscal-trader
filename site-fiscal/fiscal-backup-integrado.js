/* Backup manual integrado: Fiscal + Risco + sidecar remoto.
 *
 * Modulo puro: nao le localStorage/IndexedDB, nao usa DOM, fetch, RPC ou
 * Supabase. A pagina fornece os tres estados ja lidos e as portas de escrita.
 *
 * Formato fiscal-trader-backup-v1:
 *   modules.fiscal  -> schema fiscal-site-v1
 *   modules.risco   -> schema fiscal-risco-v1
 *   modules.remoto  -> schema fiscal-remoto-v1 (snapshot + journal + envelopes)
 *
 * Backups legados fiscal-site-v1 e fiscal-risco-v1 continuam aceitos. Um
 * backup antigo sem sidecar nunca apaga o sidecar atual.
 */
(function (root, factory) {
  "use strict";
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FiscalBackupIntegrado = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (root) {
  "use strict";

  const SCHEMA = "fiscal-trader-backup-v1";
  const SCHEMA_VERSION = 1;
  const BACKUP_VERSION = 1;
  const FISCAL_SCHEMA = "fiscal-site-v1";
  const RISCO_SCHEMA = "fiscal-risco-v1";
  const REMOTO_SCHEMA = "fiscal-remoto-v1";
  const MAX_BYTES = 25 * 1024 * 1024;
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  const HASH_RE = /^[0-9a-f]{64}$/;

  const TOPO = Object.freeze([
    "schema", "schema_version", "backup_version", "owner", "exported_at",
    "modules", "integrity"
  ]);
  const MODULOS = Object.freeze(["fiscal", "risco", "remoto"]);
  const FISCAL_CHAVES = Object.freeze([
    "schema", "notas", "lotes", "abertura", "abertura_comum", "conferencias", "comp", "audit",
    "exported_at", "regra"
  ]);
  const RISCO_CHAVES = Object.freeze([
    "schema", "legado", "legado_classificado", "saldo_caixa",
    "saldo_inicial_corretora_centavos",
    "saldo_disponivel", "percentual_limite", "posicoes", "movimentos",
    "abertura", "painel_semanal", "audit", "exported_at"
  ]);
  const REMOTO_CHAVES = Object.freeze([
    "schema", "schema_version", "owner", "chave_logica", "revision",
    "exported_at", "registros", "journal"
  ]);

  const remotoApi = (typeof module === "object" && module.exports && typeof require === "function")
    ? require("./fiscal-remoto.js")
    : (root && root.FiscalRemoto);
  const SENSITIVE_KEY_RE = /token|secret|password|passphrase|credential|authorization|cookie|api[_-]?key|apikey|pdf|base64|binary|blob/i;
  const BINARY_VALUE_RE = /%PDF-|JVBERi|data:application\/pdf/i;

  class FiscalBackupError extends Error {
    constructor(codigo, campo, mensagem) {
      super(campo ? campo + ": " + mensagem : mensagem);
      this.name = "FiscalBackupError";
      this.codigo = codigo;
      this.campo = campo || null;
    }
  }

  function falha(codigo, campo, mensagem) {
    return new FiscalBackupError(codigo, campo, mensagem);
  }

  function uuid(valor, campo) {
    if (typeof valor !== "string" || !UUID_RE.test(valor)) {
      throw falha("UUID_INVALIDO", campo, "UUID minusculo invalido");
    }
    return valor;
  }

  function objetoSimples(valor) {
    return valor !== null && typeof valor === "object" && !Array.isArray(valor);
  }

  function clonar(valor) {
    return valor === undefined ? undefined : JSON.parse(JSON.stringify(valor));
  }

  function chavesDesconhecidas(obj, permitidas) {
    return Object.keys(obj).filter(function (k) { return permitidas.indexOf(k) === -1; });
  }

  function validarChaves(obj, permitidas, campo) {
    if (!objetoSimples(obj)) {
      throw falha("ESTRUTURA_INVALIDA", campo, "objeto obrigatorio");
    }
    const extras = chavesDesconhecidas(obj, permitidas);
    if (extras.length > 0) {
      throw falha("CAMPO_DESCONHECIDO", campo, "campo nao permitido: " + extras.join(", "));
    }
  }

  function examinarSensivelBackup(valor, campo, profundidade) {
    if (profundidade > 20) {
      throw falha("ESTRUTURA_PROFUNDA", campo, "estrutura excessivamente profunda");
    }
    if (typeof valor === "string") {
      if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(valor) ||
          BINARY_VALUE_RE.test(valor)) {
        throw falha("CONTEUDO_BINARIO", campo, "texto contem binario/PDF");
      }
      return;
    }
    if (valor === null || typeof valor === "number" || typeof valor === "boolean") return;
    if (Array.isArray(valor)) {
      for (let i = 0; i < valor.length; i++) {
        examinarSensivelBackup(valor[i], campo + "[" + i + "]", profundidade + 1);
      }
      return;
    }
    if (objetoSimples(valor)) {
      for (const chave of Object.keys(valor)) {
        if (SENSITIVE_KEY_RE.test(chave)) {
          throw falha("CAMPO_SENSIVEL", campo + "." + chave, "chave sensivel nao permitida");
        }
        examinarSensivelBackup(valor[chave], campo + "." + chave, profundidade + 1);
      }
    }
  }

  function contarArray(valor, campo) {
    if (valor === undefined || valor === null) return 0;
    if (!Array.isArray(valor)) {
      throw falha("ESTRUTURA_INVALIDA", campo, "array obrigatorio");
    }
    return valor.length;
  }

  function validarFiscalBasico(fiscal) {
    validarChaves(fiscal, FISCAL_CHAVES, "fiscal");
    examinarSensivelBackup(fiscal, "fiscal", 0);
    if (fiscal.schema !== FISCAL_SCHEMA) {
      throw falha("SCHEMA_INVALIDO", "fiscal.schema", "schema fiscal invalido");
    }
    const notas = contarArray(fiscal.notas, "fiscal.notas");
    const lotes = contarArray(fiscal.lotes, "fiscal.lotes");
    return { notas: notas, lotes: lotes };
  }

  function validarRiscoBasico(risco) {
    validarChaves(risco, RISCO_CHAVES, "risco");
    examinarSensivelBackup(risco, "risco", 0);
    if (risco.schema !== RISCO_SCHEMA) {
      throw falha("SCHEMA_INVALIDO", "risco.schema", "schema de risco invalido");
    }
    const posicoes = contarArray(risco.posicoes, "risco.posicoes");
    const movimentos = contarArray(risco.movimentos, "risco.movimentos");
    return { posicoes: posicoes, movimentos: movimentos };
  }

  async function validarHashesRemoto(snapshot, campo) {
    if (remotoApi && typeof remotoApi.validarHashesEnvelopes === "function") {
      await remotoApi.validarHashesEnvelopes(snapshot.registros);
      return true;
    }
    if (!remotoApi || typeof remotoApi.hashCanonico !== "function") {
      throw falha("VALIDADOR_AUSENTE", campo, "validador de hash do sidecar indisponivel");
    }
    for (const registro of snapshot.registros) {
      if (registro && registro.envelope && registro.envelope_sha256) {
        const hashAtual = await remotoApi.hashCanonico(registro.envelope);
        if (hashAtual !== registro.envelope_sha256) {
          throw falha(
            "ENVELOPE_ADULTERADO",
            campo + ".envelope",
            "envelope nao corresponde ao hash congelado"
          );
        }
      }
    }
    return true;
  }

  function validarRemotoBasico(snapshot, owner, validarSidecar) {
    validarChaves(snapshot, REMOTO_CHAVES, "remoto");
    examinarSensivelBackup(snapshot, "remoto", 0);
    if (snapshot.schema !== REMOTO_SCHEMA) {
      throw falha("SCHEMA_INVALIDO", "remoto.schema", "schema remoto invalido");
    }
    if (snapshot.schema_version !== 1) {
      throw falha("SCHEMA_VERSION_INVALIDA", "remoto.schema_version", "versao remota nao suportada");
    }
    if (snapshot.owner !== owner) {
      throw falha("OWNER_DIVERGENTE", "remoto.owner", "sidecar de outro owner");
    }
    if (snapshot.chave_logica !== REMOTO_SCHEMA + ":" + owner) {
      throw falha("CHAVE_INVALIDA", "remoto.chave_logica", "chave logica do sidecar invalida");
    }
    if (!Array.isArray(snapshot.registros) || !Array.isArray(snapshot.journal)) {
      throw falha("ESTRUTURA_INVALIDA", "remoto", "registros/journal precisam ser arrays");
    }
    if (typeof validarSidecar === "function") {
      validarSidecar(snapshot, owner);
    } else if (remotoApi && typeof remotoApi.validarSnapshot === "function") {
      remotoApi.validarSnapshot(snapshot, owner);
    } else {
      throw falha("VALIDADOR_AUSENTE", "remoto", "validador do sidecar indisponivel");
    }
    const pendentes = snapshot.registros.filter(function (r) {
      return r && (r.estado === "pending" || r.estado === "indeterminate" || r.estado === "conflict");
    }).length;
    return {
      registros: snapshot.registros.length,
      journal: snapshot.journal.length,
      pendentes: pendentes
    };  }

  function stringifyCanonico(valor) {
    if (valor === null) return "null";
    if (typeof valor === "number") {
      if (!Number.isFinite(valor)) throw falha("JSON_INVALIDO", "valor", "numero nao finito");
      return JSON.stringify(valor);
    }
    if (typeof valor === "string" || typeof valor === "boolean") return JSON.stringify(valor);
    if (Array.isArray(valor)) {
      return "[" + valor.map(function (item) {
        return item === undefined ? "null" : stringifyCanonico(item);
      }).join(",") + "]";
    }
    if (objetoSimples(valor)) {
      const chaves = Object.keys(valor).filter(function (k) { return valor[k] !== undefined; }).sort();
      return "{" + chaves.map(function (k) {
        return JSON.stringify(k) + ":" + stringifyCanonico(valor[k]);
      }).join(",") + "}";
    }
    throw falha("JSON_INVALIDO", "valor", "tipo nao serializavel");
  }

  async function sha256Texto(texto) {
    const cryptoApi = (typeof globalThis !== "undefined" && globalThis.crypto) ||
      (root && root.crypto);
    if (!cryptoApi || !cryptoApi.subtle) {
      throw falha("CRYPTO_INDISPONIVEL", "crypto", "Web Crypto indisponivel");
    }
    const bytes = new TextEncoder().encode(String(texto));
    const digest = await cryptoApi.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest)).map(function (b) {
      return b.toString(16).padStart(2, "0");
    }).join("");
  }

  async function hashModulo(valor) {
    return sha256Texto(stringifyCanonico(valor));
  }

  async function montarBackup(entrada) {
    entrada = entrada || {};
    const owner = uuid(entrada.owner, "owner");
    if (entrada.exportedAt !== undefined && entrada.exportedAt !== null &&
        (typeof entrada.exportedAt !== "string" || Number.isNaN(Date.parse(entrada.exportedAt)))) {
      throw falha("DATA_INVALIDA", "exportedAt", "data ISO invalida");
    }
    if (entrada.fiscal === undefined || entrada.fiscal === null) {
      throw falha("MODULO_AUSENTE", "fiscal", "modulo Fiscal ausente");
    }
    if (entrada.risco === undefined || entrada.risco === null) {
      throw falha("MODULO_AUSENTE", "risco", "modulo Risco ausente");
    }
    if (entrada.remoto === undefined || entrada.remoto === null) {
      throw falha("MODULO_AUSENTE", "remoto", "sidecar remoto ausente; backup nao sera gerado");
    }
    const contagensFiscal = validarFiscalBasico(entrada.fiscal);
    const contagensRisco = validarRiscoBasico(entrada.risco);
    const contagensRemoto = validarRemotoBasico(entrada.remoto, owner, entrada.validarSidecar);
    await validarHashesRemoto(entrada.remoto, "remoto");
    const modules = {
      fiscal: {
        schema: FISCAL_SCHEMA,
        schema_version: 1,
        counts: contagensFiscal,
        data: clonar(entrada.fiscal)
      },
      risco: {
        schema: RISCO_SCHEMA,
        schema_version: 1,
        counts: contagensRisco,
        data: clonar(entrada.risco)
      },
      remoto: {
        schema: REMOTO_SCHEMA,
        schema_version: 1,
        counts: contagensRemoto,
        snapshot: clonar(entrada.remoto)
      }
    };
    for (const nome of MODULOS) {
      const modulo = modules[nome];
      const semHash = {
        schema: modulo.schema,
        schema_version: modulo.schema_version,
        counts: modulo.counts
      };
      if (modulo.data !== undefined) semHash.data = modulo.data;
      if (modulo.snapshot !== undefined) semHash.snapshot = modulo.snapshot;
      modulo.sha256 = await hashModulo(semHash);
    }    const backup = {
      schema: SCHEMA,
      schema_version: SCHEMA_VERSION,
      backup_version: BACKUP_VERSION,
      owner: owner,
      exported_at: entrada.exportedAt || new Date().toISOString(),
      modules: modules
    };
    backup.integrity = { sha256: await hashModulo(modules) };
    const serializado = JSON.stringify(backup);
    if (new TextEncoder().encode(serializado).length > MAX_BYTES) {
      throw falha("BACKUP_MUITO_GRANDE", "backup", "backup excede 25 MB");
    }
    return backup;
  }

  async function validarBackupIntegrado(backup, opcoes) {
    opcoes = opcoes || {};
    validarChaves(backup, TOPO, "backup");
    if (backup.schema !== SCHEMA) {
      throw falha("SCHEMA_INVALIDO", "schema", "backup integrado de outro schema");
    }
    if (backup.schema_version !== SCHEMA_VERSION || backup.backup_version !== BACKUP_VERSION) {
      throw falha("SCHEMA_VERSION_INVALIDA", "schema_version", "versao de backup nao suportada");
    }
    const owner = uuid(backup.owner, "owner");
    const ownerEsperado = uuid(opcoes.owner, "owner");
    if (ownerEsperado !== owner) {
      throw falha("OWNER_DIVERGENTE", "owner", "backup de outro owner");
    }
    if (typeof backup.exported_at !== "string" || Number.isNaN(Date.parse(backup.exported_at))) {
      throw falha("DATA_INVALIDA", "exported_at", "data do backup invalida");
    }
    validarChaves(backup.modules, MODULOS, "modules");
    for (const nome of MODULOS) {
      if (!objetoSimples(backup.modules[nome])) {
        throw falha("MODULO_AUSENTE", nome, "modulo obrigatorio ausente");
      }
    }
    validarFiscalBasico(backup.modules.fiscal.data);
    validarRiscoBasico(backup.modules.risco.data);
    validarRemotoBasico(backup.modules.remoto.snapshot, owner, opcoes.validarSidecar);
    await validarHashesRemoto(backup.modules.remoto.snapshot, "remoto");
    for (const nome of MODULOS) {
      const modulo = backup.modules[nome];
      const schemaEsperado = nome === "fiscal" ? FISCAL_SCHEMA
        : nome === "risco" ? RISCO_SCHEMA : REMOTO_SCHEMA;
      if (modulo.schema !== schemaEsperado || modulo.schema_version !== 1) {
        throw falha("SCHEMA_INVALIDO", nome + ".schema", "schema/versao do modulo invalido");
      }
      if (!objetoSimples(modulo.counts)) {
        throw falha("CONTAGENS_INVALIDAS", nome + ".counts", "counts obrigatorio");
      }
    }
    const cf = backup.modules.fiscal.counts;
    if (cf.notas !== backup.modules.fiscal.data.notas.length ||
        cf.lotes !== backup.modules.fiscal.data.lotes.length) {
      throw falha("CONTAGENS_INVALIDAS", "fiscal.counts", "contagens fiscais divergem");
    }
    const cr = backup.modules.risco.counts;
    if (cr.posicoes !== (backup.modules.risco.data.posicoes || []).length ||
        cr.movimentos !== (backup.modules.risco.data.movimentos || []).length) {
      throw falha("CONTAGENS_INVALIDAS", "risco.counts", "contagens de risco divergem");
    }
    const cm = backup.modules.remoto.counts;
    const snap = backup.modules.remoto.snapshot;
    const pendentes = snap.registros.filter(function (r) {
      return r && (r.estado === "pending" || r.estado === "indeterminate" || r.estado === "conflict");
    }).length;
    if (cm.registros !== snap.registros.length ||
        cm.journal !== snap.journal.length ||
        cm.pendentes !== pendentes) {
      throw falha("CONTAGENS_INVALIDAS", "remoto.counts", "contagens do sidecar divergem");
    }
    for (const nome of MODULOS) {
      const esperado = backup.modules[nome].sha256;
      if (typeof esperado !== "string" || !HASH_RE.test(esperado)) {
        throw falha("HASH_INVALIDO", nome + ".sha256", "hash do modulo invalido");
      }
      const modulo = backup.modules[nome];
      const semHash = {
        schema: modulo.schema,
        schema_version: modulo.schema_version,
        counts: modulo.counts
      };
      if (modulo.data !== undefined) semHash.data = modulo.data;
      if (modulo.snapshot !== undefined) semHash.snapshot = modulo.snapshot;
      const atual = await hashModulo(semHash);
      if (atual !== esperado) {
        throw falha("HASH_DIVERGENTE", nome + ".sha256", "hash do modulo nao confere");
      }
    }
    if (!objetoSimples(backup.integrity) || typeof backup.integrity.sha256 !== "string") {
      throw falha("INTEGRIDADE_AUSENTE", "integrity", "hash global ausente");
    }
    const integridadeAtual = await hashModulo(backup.modules);
    if (integridadeAtual !== backup.integrity.sha256) {
      throw falha("HASH_DIVERGENTE", "integrity.sha256", "hash global nao confere");
    }
    let fiscalNormalizado = null;
    let riscoNormalizado = null;
    if (opcoes.validarFiscal) {
      const normalizado = opcoes.validarFiscal(backup.modules.fiscal.data);
      if (objetoSimples(normalizado) && normalizado.schema === FISCAL_SCHEMA) {
        fiscalNormalizado = normalizado;
      }
    }
    if (opcoes.validarRisco) {
      const normalizado = opcoes.validarRisco(backup.modules.risco.data);
      if (objetoSimples(normalizado) && normalizado.schema === RISCO_SCHEMA) {
        riscoNormalizado = normalizado;
      }
    }
    if (fiscalNormalizado !== null) backup.modules.fiscal.data = fiscalNormalizado;
    if (riscoNormalizado !== null) backup.modules.risco.data = riscoNormalizado;
    return { ok: true, owner: owner, tipo: "integrado", backup: backup };
  }

  function classificarBackup(obj) {
    if (!objetoSimples(obj)) return "desconhecido";
    if (obj.schema === SCHEMA) return "integrado";
    if (obj.schema === FISCAL_SCHEMA) return "fiscal-legado";
    if (obj.schema === RISCO_SCHEMA) return "risco-legado";
    return "desconhecido";
  }

  async function validarQualquerBackup(obj, opcoes) {
    opcoes = opcoes || {};
    const tipo = classificarBackup(obj);
    if (tipo === "integrado") {
      return validarBackupIntegrado(obj, opcoes);
    }
    if (tipo === "fiscal-legado") {
      const contagens = validarFiscalBasico(obj);
      if (opcoes.validarFiscal) opcoes.validarFiscal(obj);
      return { ok: true, owner: null, tipo: tipo, contagens: contagens, backup: obj };
    }
    if (tipo === "risco-legado") {
      const contagens = validarRiscoBasico(obj);
      if (opcoes.validarRisco) opcoes.validarRisco(obj);
      return { ok: true, owner: null, tipo: tipo, contagens: contagens, backup: obj };
    }
    throw falha("SCHEMA_INVALIDO", "schema", "backup nao reconhecido");
  }

  function planejarRestauracao(validacao, atual, opcoes) {
    opcoes = opcoes || {};
    atual = atual || {};
    if (!validacao || validacao.ok !== true) {
      throw falha("VALIDACAO_AUSENTE", "validacao", "valide o arquivo antes de restaurar");
    }
    const tipo = validacao.tipo;
    const plano = {
      tipo: tipo,
      estrategia: null,
      fiscal: null,
      risco: null,
      remoto: null,
      preservarRisco: true,
      preservarFiscal: true,
      preservarSidecar: true,
      avisos: []
    };

    if (tipo === "fiscal-legado") {
      plano.fiscal = clonar(validacao.backup);
      plano.estrategia = "substituir-fiscal";
      plano.avisos.push("backup legado sem Risco/sidecar: os modulos atuais serao preservados");
      return plano;
    }
    if (tipo === "risco-legado") {
      plano.risco = clonar(validacao.backup);
      plano.estrategia = "substituir-risco";
      plano.avisos.push("backup legado sem Fiscal/sidecar: os modulos atuais serao preservados");
      return plano;
    }

    const estrategia = opcoes.estrategia;
    if (estrategia !== "substituir" && estrategia !== "merge") {
      throw falha("ESTRATEGIA_OBRIGATORIA", "estrategia", "informe substituir ou merge");
    }
    plano.estrategia = estrategia;
    plano.fiscal = clonar(validacao.backup.modules.fiscal.data);
    plano.risco = clonar(validacao.backup.modules.risco.data);
    plano.remoto = clonar(validacao.backup.modules.remoto.snapshot);
    if (estrategia === "merge") {
      plano.avisos.push("merge preserva registros pending/indeterminate/conflict do sidecar atual");
    }
    if (opcoes.decisaoHumana !== true && estrategia === "substituir") {
      throw falha("DECISAO_HUMANA", "decisaoHumana", "substituicao integrada exige confirmacao humana");
    }
    return plano;
  }

  async function aplicarRestauracao(plano, portas) {
    if (!plano || !plano.estrategia) {
      throw falha("PLANO_INVALIDO", "plano", "plano de restauracao ausente");
    }
    if (!portas || typeof portas.capturar !== "function" ||
        typeof portas.gravarFiscal !== "function" ||
        typeof portas.gravarRisco !== "function" ||
        typeof portas.gravarRemoto !== "function" ||
        typeof portas.restaurar !== "function") {
      throw falha("PORTAS_INVALIDAS", "portas", "portas de restauracao incompletas");
    }
    const anterior = await portas.capturar();
    let resultadoRemoto = null;
    try {
      if (plano.fiscal) await portas.gravarFiscal(clonar(plano.fiscal));
      if (plano.risco) await portas.gravarRisco(clonar(plano.risco));
      if (plano.remoto) {
        resultadoRemoto = await portas.gravarRemoto(clonar(plano.remoto), {
          estrategia: plano.estrategia === "merge" ? "merge" : "substituir"
        });
        const conflitos = resultadoRemoto && Array.isArray(resultadoRemoto.conflitos)
          ? resultadoRemoto.conflitos : [];
        if (plano.estrategia !== "merge" && conflitos.length > 0) {
          throw new Error(
            "sidecar manteve " + conflitos.length +
            " conflito(s) de identidade; restauracao substituir recusada"
          );
        }
      }
      const avisos = [];
      if (resultadoRemoto) {
        if (Array.isArray(resultadoRemoto.preservados) && resultadoRemoto.preservados.length > 0) {
          avisos.push(resultadoRemoto.preservados.length +
            " registro(s) pending/indeterminate/conflict preservado(s) no sidecar");
        }
        if (Array.isArray(resultadoRemoto.conflitos) && resultadoRemoto.conflitos.length > 0) {
          avisos.push(resultadoRemoto.conflitos.length +
            " conflito(s) de sidecar preservado(s); exige decisao humana");
        }
      }
      return { ok: true, anterior: anterior, plano: plano, remoto: resultadoRemoto, avisos: avisos };
    } catch (e) {
      try {
        await portas.restaurar(anterior);
      } catch (rollbackError) {
        const erro = falha("ROLLBACK_FALHOU", "restauracao",
          "falha ao restaurar estado anterior: " + rollbackError.message);
        erro.causa = e;
        throw erro;
      }
      throw falha("RESTAURACAO_FALHOU", "restauracao", e.message);
    }
  }

  return Object.freeze({
    SCHEMA: SCHEMA,
    SCHEMA_VERSION: SCHEMA_VERSION,
    BACKUP_VERSION: BACKUP_VERSION,
    FISCAL_SCHEMA: FISCAL_SCHEMA,
    RISCO_SCHEMA: RISCO_SCHEMA,
    REMOTO_SCHEMA: REMOTO_SCHEMA,
    FiscalBackupError: FiscalBackupError,
    stringifyCanonico: stringifyCanonico,
    hashModulo: hashModulo,
    validarFiscalBasico: validarFiscalBasico,
    validarRiscoBasico: validarRiscoBasico,
    validarRemotoBasico: validarRemotoBasico,
    montarBackup: montarBackup,
    validarBackupIntegrado: validarBackupIntegrado,
    validarQualquerBackup: validarQualquerBackup,
    classificarBackup: classificarBackup,
    planejarRestauracao: planejarRestauracao,
    aplicarRestauracao: aplicarRestauracao
  });
});

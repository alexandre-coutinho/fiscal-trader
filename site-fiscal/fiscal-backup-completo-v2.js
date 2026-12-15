(function (root, factory) {
  "use strict";
  const Backup = root && root.FiscalBackupIntegrado
    ? root.FiscalBackupIntegrado
    : (typeof require === "function" ? require("./fiscal-backup-integrado.js") : null);
  const api = factory(Backup);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FiscalBackupCompletoV2 = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (Backup) {
  "use strict";

  const SCHEMA = "fiscal-trader-backup-v2";
  const SCHEMA_VERSION = 1;
  const MAX_BYTES = 25 * 1024 * 1024;
  const HASH_RE = /^[0-9a-f]{64}$/;
  const TOP_KEYS = Object.freeze([
    "schema", "schema_version", "owner", "exported_at", "modules", "integrity"
  ]);
  const MODULE_KEYS = Object.freeze(["base", "sidecar_v2"]);

  function falha(codigo, campo, mensagem, causa) {
    const erro = new Error(mensagem);
    erro.name = "FiscalBackupCompletoV2Error";
    erro.codigo = codigo;
    erro.campo = campo;
    if (causa !== undefined) erro.causa = causa;
    return erro;
  }

  function objetoSimples(valor) {
    return valor !== null && typeof valor === "object" && !Array.isArray(valor) &&
      (Object.getPrototypeOf(valor) === Object.prototype || Object.getPrototypeOf(valor) === null);
  }

  function chavesExatas(valor, esperadas, campo) {
    if (!objetoSimples(valor)) throw falha("BACKUP_INVALIDO", campo, "objeto simples obrigatorio");
    const recebidas = Object.keys(valor).sort();
    const permitidas = esperadas.slice().sort();
    if (recebidas.length !== permitidas.length ||
        recebidas.some(function (chave, i) { return chave !== permitidas[i]; })) {
      throw falha("CHAVES_INVALIDAS", campo, "chaves ausentes ou desconhecidas");
    }
  }

  function uuid(valor, campo) {
    if (typeof valor !== "string" ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(valor)) {
      throw falha("UUID_INVALIDO", campo, "UUID canonico obrigatorio");
    }
    return valor;
  }

  function isoCanonico(valor, campo) {
    if (typeof valor !== "string" || !Number.isFinite(Date.parse(valor)) ||
        new Date(Date.parse(valor)).toISOString() !== valor) {
      throw falha("DATA_INVALIDA", campo, "timestamp ISO canonico obrigatorio");
    }
  }

  async function hash(valor) {
    if (!Backup || typeof Backup.hashModulo !== "function") {
      throw falha("BACKUP_INDISPONIVEL", "BackupIntegrado", "modulo de backup base indisponivel");
    }
    return Backup.hashModulo(valor);
  }

  function classificarBackup(obj) {
    if (objetoSimples(obj) && obj.schema === SCHEMA) return "completo-v2";
    return Backup.classificarBackup(obj);
  }

  async function montarBackup(entrada) {
    if (!objetoSimples(entrada)) throw falha("ENTRADA_INVALIDA", "entrada", "entrada obrigatoria");
    const owner = uuid(entrada.owner, "owner");
    if (!entrada.sidecarV2 || typeof entrada.sidecarV2.exportarSnapshot !== "function" ||
        typeof entrada.sidecarV2.validarSnapshot !== "function") {
      throw falha("SIDECAR_V2_INDISPONIVEL", "sidecarV2", "sidecar V2 com backup obrigatorio");
    }

    const base = await Backup.montarBackup({
      owner: owner,
      fiscal: entrada.fiscal,
      risco: entrada.risco,
      remoto: entrada.remoto,
      exportedAt: entrada.exportedAt,
      validarSidecar: entrada.validarSidecar
    });
    const snapshotV2 = await entrada.sidecarV2.exportarSnapshot(owner);
    await entrada.sidecarV2.validarSnapshot(owner, snapshotV2);

    const modules = {
      base: base,
      sidecar_v2: snapshotV2
    };
    const backup = {
      schema: SCHEMA,
      schema_version: SCHEMA_VERSION,
      owner: owner,
      exported_at: entrada.exportedAt || new Date().toISOString(),
      modules: modules
    };
    isoCanonico(backup.exported_at, "exported_at");
    backup.integrity = { sha256: await hash(modules) };

    const serializado = JSON.stringify(backup);
    if (new TextEncoder().encode(serializado).length > MAX_BYTES) {
      throw falha("BACKUP_MUITO_GRANDE", "backup", "backup completo excede 25 MB");
    }
    /* V1 pode normalizar os modulos recebidos pelo validador. Valide uma copia
       para manter o backup exportado identico ao hash que acabou de gerar. */
    await validarBackup(JSON.parse(JSON.stringify(backup)), {
      owner: owner,
      sidecarV2: entrada.sidecarV2,
      validarFiscal: entrada.validarFiscal,
      validarRisco: entrada.validarRisco,
      validarSidecar: entrada.validarSidecar
    });
    return backup;
  }

  async function validarBackup(backup, opcoes) {
    const opt = opcoes || {};
    chavesExatas(backup, TOP_KEYS, "backup");
    if (backup.schema !== SCHEMA || backup.schema_version !== SCHEMA_VERSION) {
      throw falha("SCHEMA_VERSION_INVALIDA", "schema", "backup V2 desconhecido");
    }
    const owner = uuid(backup.owner, "owner");
    if (uuid(opt.owner, "owner") !== owner) {
      throw falha("OWNER_DIVERGENTE", "owner", "backup pertence a outro owner");
    }
    isoCanonico(backup.exported_at, "exported_at");
    chavesExatas(backup.modules, MODULE_KEYS, "modules");
    if (!objetoSimples(backup.integrity) ||
        Object.keys(backup.integrity).length !== 1 ||
        typeof backup.integrity.sha256 !== "string" ||
        !HASH_RE.test(backup.integrity.sha256)) {
      throw falha("HASH_INVALIDO", "integrity", "hash global SHA-256 obrigatorio");
    }

    /* Verifica a integridade do arquivo original ANTES da validacao base.
       O validador V1 pode normalizar dados apos verificar o hash do modulo;
       essa normalizacao nao deve ser confundida com adulteracao do arquivo. */
    const hashAtual = await hash(backup.modules);
    if (hashAtual !== backup.integrity.sha256) {
      throw falha("HASH_DIVERGENTE", "integrity.sha256", "integridade global nao confere");
    }

    const base = await Backup.validarBackupIntegrado(backup.modules.base, {
      owner: owner,
      validarFiscal: opt.validarFiscal,
      validarRisco: opt.validarRisco,
      validarSidecar: opt.validarSidecar
    });

    if (!opt.sidecarV2 || typeof opt.sidecarV2.validarSnapshot !== "function") {
      throw falha("SIDECAR_V2_INDISPONIVEL", "sidecarV2", "validador Sidecar V2 obrigatorio");
    }
    const v2 = await opt.sidecarV2.validarSnapshot(owner, backup.modules.sidecar_v2);
    if (!v2 || v2.ok !== true || v2.owner_id !== owner) {
      throw falha("SIDECAR_V2_INVALIDO", "modules.sidecar_v2", "snapshot V2 nao foi validado");
    }

    return {
      ok: true,
      tipo: "completo-v2",
      owner: owner,
      base: base,
      sidecar_v2: backup.modules.sidecar_v2,
      backup: backup
    };
  }

  async function validarQualquerBackup(obj, opcoes) {
    if (classificarBackup(obj) !== "completo-v2") {
      return Backup.validarQualquerBackup(obj, opcoes);
    }
    return validarBackup(obj, opcoes);
  }

  function planejarRestauracao(validacao, atual, opcoes) {
    if (!validacao || validacao.ok !== true) {
      throw falha("VALIDACAO_AUSENTE", "validacao", "valide o backup antes de planejar restauracao");
    }
    if (validacao.tipo !== "completo-v2") {
      return Backup.planejarRestauracao(validacao, atual, opcoes);
    }
    const opt = opcoes || {};
    const basePlano = Backup.planejarRestauracao(validacao.base, atual, opt);
    return {
      tipo: "completo-v2",
      estrategia_base: basePlano.estrategia,
      base: basePlano,
      owner: validacao.owner,
      sidecar_v2: validacao.sidecar_v2,
      sidecar_v2_estrategia: "merge-only",
      avisos: [
        "Sidecar V2 sera mesclado sem apagar ou sobrescrever registros.",
        "O journal V2 permanece append-only; colisao aborta a restauracao e reverte o modulo base."
      ]
    };
  }

  async function aplicarRestauracao(plano, portas, sidecarV2) {
    if (!plano || plano.tipo !== "completo-v2" ||
        !objetoSimples(plano.base) ||
        plano.sidecar_v2_estrategia !== "merge-only") {
      throw falha("PLANO_INVALIDO", "plano", "plano de backup V2 invalido");
    }
    if (!sidecarV2 || typeof sidecarV2.mesclarSnapshot !== "function") {
      throw falha("SIDECAR_V2_INDISPONIVEL", "sidecarV2", "mesclagem Sidecar V2 obrigatoria");
    }

    const resultadoBase = await Backup.aplicarRestauracao(plano.base, portas);
    try {
      const resultadoV2 = await sidecarV2.mesclarSnapshot(plano.owner, plano.sidecar_v2);
      return {
        ok: true,
        tipo: "completo-v2",
        base: resultadoBase,
        sidecar_v2: resultadoV2
      };
    } catch (erroV2) {
      try {
        await portas.restaurar(resultadoBase.anterior);
      } catch (erroRollback) {
        throw falha(
          "ROLLBACK_COMPOSTO_FALHOU",
          "restauracao",
          "Sidecar V2 recusou a mesclagem e o rollback do modulo base tambem falhou.",
          { erro_v2: erroV2, erro_rollback: erroRollback }
        );
      }
      throw falha(
        "SIDECAR_V2_MERGE_FALHOU",
        "modules.sidecar_v2",
        "Sidecar V2 recusou a mesclagem; Fiscal, Risco e Sidecar V1 foram revertidos.",
        erroV2
      );
    }
  }

  return Object.freeze({
    SCHEMA: SCHEMA,
    SCHEMA_VERSION: SCHEMA_VERSION,
    MAX_BYTES: MAX_BYTES,
    classificarBackup: classificarBackup,
    montarBackup: montarBackup,
    validarBackup: validarBackup,
    validarQualquerBackup: validarQualquerBackup,
    planejarRestauracao: planejarRestauracao,
    aplicarRestauracao: aplicarRestauracao
  });
});

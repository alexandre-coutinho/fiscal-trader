/* Maquina de estados explicita do sidecar v2.
 *
 * Este modulo e puro: nao le storage, nao usa DOM, nao chama fetch/RPC e nao
 * calcula hash. Ele define os dez estados do sidecar, a tabela formal de
 * transicoes e as provas exigidas em cada destino.
 *
 * Regras principais:
 *   - nao existe `updateState` generico; toda mudanca passa por
 *     `validarTransicao`, que valida estado atual, acao e contexto;
 *   - `synced` exige prova remota persistida e verificada, vinculada ao mesmo
 *     owner/envelope/client_id; nesta etapa nao existe caminho operacional que
 *     produza essa prova;
 *   - `rejected` exige resposta persistida e classificacao definitiva;
 *   - `indeterminate` e `conflict` exigem motivo de um vocabulario fechado;
 *   - `sending` exige attempt_id e fencing token; `finalizing` exige
 *     response_id ja persistido;
 *   - estados terminais nao voltam automaticamente a `pending`.
 */
(function (root, factory) {
  "use strict";
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FiscalSidecarV2Estados = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (root) {
  "use strict";

  const CONTRATO = "fiscal-sidecar-v2-estados-v1";

  const ESTADOS = Object.freeze([
    "draft",
    "pending",
    "sending",
    "finalizing",
    "reconciling",
    "indeterminate",
    "synced",
    "conflict",
    "rejected",
    "cancelled"
  ]);

  /* `synced` NAO entra aqui: ele e o estado de sucesso, mas admite uma unica
     saida de integridade (`synced -> conflict`, motivo SYNC_SEM_PROVA). */
  const TERMINAIS = Object.freeze(["conflict", "rejected", "cancelled"]);

  /* Tabela formal: estado atual -> destino -> acao permitida.
     `synced` nao aceita nenhuma transicao automatica. A unica saida de
     `synced` e a excecao de integridade `synced -> conflict` (motivo
     SYNC_SEM_PROVA), usada quando a prova remota nao existe ou nao confere. */
  const TRANSICOES = Object.freeze({
    draft: Object.freeze({
      pending: "registrar",
      cancelled: "cancelar"
    }),
    pending: Object.freeze({
      sending: "iniciar_tentativa",
      cancelled: "cancelar",
      conflict: "detectar_conflito"
    }),
    sending: Object.freeze({
      finalizing: "resposta_persistida",
      indeterminate: "resultado_indeterminado",
      reconciling: "reconciliar",
      conflict: "detectar_conflito"
    }),
    finalizing: Object.freeze({
      reconciling: "classificar_resultado",
      rejected: "rejeicao_definitiva",
      conflict: "divergencia",
      indeterminate: "resultado_indeterminado",
      synced: "prova_remota"
    }),
    reconciling: Object.freeze({
      synced: "prova_remota",
      rejected: "rejeicao_definitiva",
      conflict: "divergencia",
      indeterminate: "inconclusivo"
    }),
    indeterminate: Object.freeze({
      reconciling: "reconciliar",
      conflict: "divergencia"
    }),
    synced: Object.freeze({
      conflict: "integridade_sem_prova"
    }),
    conflict: Object.freeze({}),
    rejected: Object.freeze({}),
    cancelled: Object.freeze({})
  });

  const MOTIVOS = Object.freeze({
    indeterminate: Object.freeze([
      "SEM_RESPOSTA_PERSISTIDA",
      "RESULTADO_DESCONHECIDO",
      "RESPOSTA_INCOMPLETA",
      "RESPOSTA_AUSENTE",
      "LEASE_EXPIRADA",
      "INCONCLUSIVO",
      "RECUPERACAO_INTERROMPIDA"
    ]),
    conflict: Object.freeze([
      "HASH_DIVERGENTE",
      "IDENTIDADE_DIVERGENTE",
      "SEQUENCIA_INCONSISTENTE",
      "VERSAO_DIVERGENTE",
      "CONTEUDO_DIVERGENTE",
      "RESPOSTA_DIVERGENTE",
      "ESTADO_INCONSISTENTE",
      "JOURNAL_INCONSISTENTE",
      "CONFLITO_REMOTO",
      "SYNC_SEM_PROVA"
    ]),
    rejected: Object.freeze([
      "REJEICAO_DEFINITIVA",
      "SCHEMA_INVALIDO",
      "PERMISSAO_NEGADA",
      "CONFLITO_REMOTO"
    ]),
    cancelled: Object.freeze([
      "CANCELAMENTO_LOCAL",
      "DESISTENCIA_LOCAL"
    ])
  });

  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  const HASH_RE = /^[0-9a-f]{64}$/;
  const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

  function FiscalSidecarV2EstadosError(codigo, campo, mensagem) {
    this.name = "FiscalSidecarV2EstadosError";
    this.codigo = codigo;
    this.campo = campo;
    this.message = mensagem;
    if (typeof Error.captureStackTrace === "function") {
      Error.captureStackTrace(this, FiscalSidecarV2EstadosError);
    }
  }
  FiscalSidecarV2EstadosError.prototype = Object.create(Error.prototype);
  FiscalSidecarV2EstadosError.prototype.constructor = FiscalSidecarV2EstadosError;

  function falha(codigo, campo, mensagem) {
    return new FiscalSidecarV2EstadosError(codigo, campo, mensagem);
  }

  function textoObrigatorio(valor, campo, max) {
    if (typeof valor !== "string" || valor.trim() === "") {
      throw falha("CONTEXTO_INVALIDO", campo, "texto nao vazio obrigatorio");
    }
    if (valor.length > max) {
      throw falha("CONTEXTO_INVALIDO", campo, "texto excede " + max + " caracteres");
    }
    return valor;
  }

  function estadoValido(estado) {
    return typeof estado === "string" && ESTADOS.indexOf(estado) !== -1;
  }

  function exigirEstado(estado, campo) {
    if (!estadoValido(estado)) {
      throw falha("ESTADO_INVALIDO", campo, "estado desconhecido: " + String(estado));
    }
    return estado;
  }

  function podeTransicionar(origem, destino) {
    if (!estadoValido(origem) || !estadoValido(destino)) return false;
    return typeof TRANSICOES[origem][destino] === "string";
  }

  function isoValida(valor, campo) {
    if (typeof valor !== "string" || !ISO_RE.test(valor)) {
      throw falha("PROVA_REMOTA_INVALIDA", campo, "timestamp ISO canonico obrigatorio");
    }
    const ms = Date.parse(valor);
    if (!Number.isFinite(ms) || new Date(ms).toISOString() !== valor) {
      throw falha("PROVA_REMOTA_INVALIDA", campo, "timestamp ISO canonico invalido");
    }
    return valor;
  }

  function uuidObrigatorio(valor, campo) {
    if (typeof valor !== "string" || !UUID_RE.test(valor)) {
      throw falha("PROVA_REMOTA_INVALIDA", campo, "UUID canonico obrigatorio");
    }
    return valor;
  }

  function hashObrigatorio(valor, campo) {
    if (typeof valor !== "string" || !HASH_RE.test(valor)) {
      throw falha("PROVA_REMOTA_INVALIDA", campo, "SHA-256 minusculo de 64 hex obrigatorio");
    }
    return valor;
  }

  /* Prova remota: somente um registro lido de storage depois de transacao
     confirmada, com marcador `prova_persistida === true`, pode habilitar
     `synced`. O modulo nao tem acesso a storage; a marca e o contrato entre a
     etapa de persistencia e esta validacao. */
  function validarProvaRemota(prova, registro) {
    if (!prova || typeof prova !== "object" || Array.isArray(prova)) {
      throw falha("PROVA_REMOTA_INVALIDA", "prova_remota", "objeto obrigatorio");
    }
    if (prova.prova_persistida !== true) {
      throw falha("PROVA_NAO_PERSISTIDA", "prova_remota", "prova remota nao confirmada em storage");
    }
    if (prova.status !== "created" && prova.status !== "replayed") {
      throw falha("PROVA_REMOTA_INVALIDA", "prova_remota.status", "status remoto desconhecido");
    }
    uuidObrigatorio(prova.remote_id, "prova_remota.remote_id");
    uuidObrigatorio(prova.owner_id, "prova_remota.owner_id");
    uuidObrigatorio(prova.envelope_id, "prova_remota.envelope_id");
    uuidObrigatorio(prova.client_id, "prova_remota.client_id");
    uuidObrigatorio(prova.response_id, "prova_remota.response_id");
    hashObrigatorio(prova.content_sha256, "prova_remota.content_sha256");
    hashObrigatorio(prova.components_sha256, "prova_remota.components_sha256");
    isoValida(prova.verificada_em, "prova_remota.verificada_em");
    isoValida(prova.persistida_em, "prova_remota.persistida_em");
    if (prova.owner_id !== registro.owner_id ||
        prova.envelope_id !== registro.envelope_id ||
        prova.client_id !== registro.client_id) {
      throw falha(
        "IDENTIDADE_DIVERGENTE",
        "prova_remota",
        "prova remota nao pertence a mesma identidade do envelope"
      );
    }
    return Object.freeze({
      remote_id: prova.remote_id,
      owner_id: prova.owner_id,
      envelope_id: prova.envelope_id,
      client_id: prova.client_id,
      response_id: prova.response_id,
      content_sha256: prova.content_sha256,
      components_sha256: prova.components_sha256,
      status: prova.status,
      verificada_em: prova.verificada_em,
      persistida_em: prova.persistida_em
    });
  }

  /* Valida e descreve uma transicao. Nao persiste nada: devolve o descritor
     que o chamador usa para gravar estado + evento na mesma transacao. */
  function validarTransicao(registro, destino, contexto) {
    if (!registro || typeof registro !== "object" || Array.isArray(registro)) {
      throw falha("REGISTRO_INVALIDO", "registro", "registro de envelope obrigatorio");
    }
    const origem = exigirEstado(registro.estado, "registro.estado");
    const alvo = exigirEstado(destino, "destino");
    const acao = TRANSICOES[origem][alvo];
    if (typeof acao !== "string") {
      throw falha(
        "TRANSICAO_PROIBIDA",
        "transicao",
        "transicao nao permitida: " + origem + " -> " + alvo
      );
    }
    const ctx = contexto && typeof contexto === "object" ? contexto : {};
    const motivo = ctx.motivo === undefined || ctx.motivo === null ? null : ctx.motivo;

    if (alvo === "sending") {
      if (typeof ctx.attempt_id !== "string" || !UUID_RE.test(ctx.attempt_id)) {
        throw falha("CONTEXTO_INVALIDO", "attempt_id", "attempt_id UUID obrigatorio para sending");
      }
      if (!Number.isSafeInteger(ctx.fencing_token) || ctx.fencing_token < 1) {
        throw falha("CONTEXTO_INVALIDO", "fencing_token", "fencing token positivo obrigatorio");
      }
    }
    if (alvo === "finalizing") {
      if (typeof ctx.response_id !== "string" || !UUID_RE.test(ctx.response_id)) {
        throw falha("CONTEXTO_INVALIDO", "response_id", "response_id UUID persistido obrigatorio para finalizing");
      }
    }
    if (alvo === "indeterminate") {
      if (MOTIVOS.indeterminate.indexOf(motivo) === -1) {
        throw falha("MOTIVO_INVALIDO", "motivo", "motivo de indeterminate desconhecido");
      }
    }
    if (alvo === "conflict") {
      if (MOTIVOS.conflict.indexOf(motivo) === -1) {
        throw falha("MOTIVO_INVALIDO", "motivo", "motivo de conflict desconhecido");
      }
      if (origem === "synced" && motivo !== "SYNC_SEM_PROVA") {
        throw falha("MOTIVO_INVALIDO", "motivo", "saida de synced exige SYNC_SEM_PROVA");
      }
    }
    if (alvo === "rejected") {
      if (MOTIVOS.rejected.indexOf(motivo) === -1) {
        throw falha("MOTIVO_INVALIDO", "motivo", "motivo de rejected desconhecido");
      }
      if (typeof ctx.response_id !== "string" || !UUID_RE.test(ctx.response_id)) {
        throw falha("CONTEXTO_INVALIDO", "response_id", "rejeicao exige response_id UUID persistido");
      }
    }
    if (alvo === "cancelled") {
      if (MOTIVOS.cancelled.indexOf(motivo) === -1) {
        throw falha("MOTIVO_INVALIDO", "motivo", "motivo de cancelled desconhecido");
      }
      if (origem === "sending" || origem === "finalizing" || origem === "reconciling") {
        throw falha(
          "TRANSICAO_PROIBIDA",
          "transicao",
          "cancelamento local nao e permitido depois de registrar tentativa"
        );
      }
    }

    let prova = null;
    if (alvo === "synced") {
      prova = validarProvaRemota(ctx.prova_remota, registro);
    }
    return Object.freeze({
      de: origem,
      para: alvo,
      acao: acao,
      motivo: motivo,
      attempt_id: ctx.attempt_id === undefined ? null : ctx.attempt_id,
      response_id: ctx.response_id === undefined ? null : ctx.response_id,
      prova_remota: prova
    });
  }

  function descrever() {
    const saida = {};
    ESTADOS.forEach(function (estado) {
      saida[estado] = Object.keys(TRANSICOES[estado]);
    });
    return saida;
  }

  return Object.freeze({
    CONTRATO: CONTRATO,
    ESTADOS: ESTADOS,
    TERMINAIS: TERMINAIS,
    TRANSICOES: TRANSICOES,
    MOTIVOS: MOTIVOS,
    FiscalSidecarV2EstadosError: FiscalSidecarV2EstadosError,
    estadoValido: estadoValido,
    podeTransicionar: podeTransicionar,
    validarProvaRemota: validarProvaRemota,
    validarTransicao: validarTransicao,
    descrever: descrever
  });
});

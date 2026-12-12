/* Ponte isolada de reconciliacao read-only por client_id.
 *
 * Nao cria cliente Supabase, nao le token, nao usa fetch/DOM/storage e nao
 * executa RPC de gravacao. Recebe uma funcao de consulta injetada e devolve
 * somente o veredito e os campos minimos necessarios a reconciliacao.
 *
 * O chamador futuro deve passar:
 *   bridge.consultarNotaPorClientId({ clientId, expectedUserId })
 * e a funcao deve executar apenas SELECT/RPC de leitura, ja filtrado por
 * owner_id = expectedUserId.
 */
(function (root, factory) {
  "use strict";
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FiscalReconciliacao = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (root) {
  "use strict";

  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  const HASH_RE = /^[0-9a-f]{64}$/;
  const STATUS = Object.freeze([
    "nao_encontrado",
    "encontrado_correspondente",
    "encontrado_hash_divergente",
    "identidade_divergente",
    "substituida",
    "duplicidade_ambiguidade"
  ]);

  const CAMPOS_REMOTOS = Object.freeze([
    "id", "client_id", "owner_id", "content_sha256", "components_sha256",
    "components_payload_sha256", "version", "status", "supersedes_id",
    "note_lineage_id"
  ]);

  class FiscalReconciliacaoError extends Error {
    constructor(codigo, campo, mensagem) {
      super(campo ? campo + ": " + mensagem : mensagem);
      this.name = "FiscalReconciliacaoError";
      this.codigo = codigo;
      this.campo = campo || null;
    }
  }

  function falha(codigo, campo, mensagem) {
    return new FiscalReconciliacaoError(codigo, campo, mensagem);
  }

  function uuid(valor, campo, opcional) {
    if (valor === null || valor === undefined) {
      if (opcional) return null;
      throw falha("UUID_AUSENTE", campo, "UUID obrigatorio");
    }
    if (typeof valor !== "string" || !UUID_RE.test(valor)) {
      throw falha("UUID_INVALIDO", campo, "UUID minusculo invalido");
    }
    return valor;
  }

  function hash(valor, campo) {
    if (typeof valor !== "string" || !HASH_RE.test(valor)) {
      throw falha("HASH_INVALIDO", campo, "SHA-256 invalido");
    }
    return valor;
  }

  function inteiro(valor, campo, min) {
    if (!Number.isSafeInteger(valor) || valor < min) {
      throw falha("INTEIRO_INVALIDO", campo, "inteiro invalido");
    }
    return valor;
  }

  function objetoSimples(valor) {
    return valor !== null && typeof valor === "object" && !Array.isArray(valor);
  }

  function semCamposExtras(linha) {
    const saida = {};
    for (const campo of CAMPOS_REMOTOS) {
      if (Object.prototype.hasOwnProperty.call(linha, campo)) saida[campo] = linha[campo];
    }
    return saida;
  }

  function validarLinhaRemota(linha) {
    if (!objetoSimples(linha)) {
      throw falha("RESPOSTA_INVALIDA", "linha", "linha remota precisa ser objeto");
    }
    uuid(linha.id, "id");
    uuid(linha.client_id, "client_id");
    uuid(linha.owner_id, "owner_id");
    hash(linha.content_sha256, "content_sha256");
    hash(linha.components_sha256, "components_sha256");
    hash(linha.components_payload_sha256, "components_payload_sha256");
    inteiro(linha.version, "version", 1);
    if (linha.status !== "lancada" && linha.status !== "substituida") {
      throw falha("RESPOSTA_INVALIDA", "status", "status remoto invalido");
    }
    uuid(linha.supersedes_id, "supersedes_id", true);
    uuid(linha.note_lineage_id, "note_lineage_id");
    return semCamposExtras(linha);
  }

  function validarRespostaConsulta(resposta) {
    if (resposta === null || resposta === undefined) {
      throw falha("RESPOSTA_INVALIDA", "resposta", "resposta ausente");
    }
    if (Array.isArray(resposta)) {
      return resposta.map(validarLinhaRemota);
    }
    if (!objetoSimples(resposta)) {
      throw falha("RESPOSTA_INVALIDA", "resposta", "resposta invalida");
    }
    if (resposta.error) {
      throw falha("CONSULTA_INDISPONIVEL", "resposta", "consulta remota indisponivel");
    }
    let linhas;
    if (Array.isArray(resposta.rows)) {
      linhas = resposta.rows;
    } else if (Array.isArray(resposta.data)) {
      linhas = resposta.data;
    } else {
      throw falha(
        "CONSULTA_INDETERMINADA",
        "resposta",
        "resposta sem lista de linhas; nao tratar como inexistencia"
      );
    }
    return linhas.map(validarLinhaRemota);
  }

  function provar(registro, linha) {
    return {
      status: "encontrado_correspondente",
      owner: registro.owner,
      client_id: linha.client_id,
      remote_id: linha.id,
      remote_version: linha.version,
      content_sha256: linha.content_sha256,
      components_sha256: linha.components_sha256,
      components_payload_sha256: linha.components_payload_sha256,
      supersedes_id: linha.supersedes_id,
      note_status: linha.status,
      note_lineage_id: linha.note_lineage_id
    };
  }

  function classificar(registro, linhas) {
    if (linhas.length === 0) {
      return {
        status: "nao_encontrado",
        owner: registro.owner,
        client_id: registro.client_id,
        retry_permitido: false,
        motivo: "nenhum registro remoto para o client_id"
      };
    }
    if (linhas.length > 1) {
      return {
        status: "duplicidade_ambiguidade",
        owner: registro.owner,
        client_id: registro.client_id,
        count: linhas.length,
        motivo: "mais de um registro remoto para o mesmo client_id"
      };
    }
    const linha = linhas[0];
    if (linha.owner_id !== registro.owner || linha.client_id !== registro.client_id) {
      return {
        status: "identidade_divergente",
        owner: registro.owner,
        client_id: registro.client_id,
        motivo: "owner ou client_id remoto divergente"
      };
    }
    if (linha.status === "substituida") {
      return {
        status: "substituida",
        owner: registro.owner,
        client_id: registro.client_id,
        remote_id: linha.id,
        remote_version: linha.version,
        motivo: "nota remota substituida"
      };
    }
    if (linha.content_sha256 !== registro.content_sha256 ||
        linha.components_sha256 !== registro.components_sha256 ||
        linha.components_payload_sha256 !== registro.components_payload_sha256) {
      return {
        status: "encontrado_hash_divergente",
        owner: registro.owner,
        client_id: registro.client_id,
        remote_id: linha.id,
        remote_version: linha.version,
        motivo: "hashes remotos divergem do envelope local"
      };
    }
    if (linha.supersedes_id !== registro.supersedes_id ||
        linha.note_lineage_id !== registro.note_lineage_id) {
      return {
        status: "identidade_divergente",
        owner: registro.owner,
        client_id: registro.client_id,
        remote_id: linha.id,
        remote_version: linha.version,
        motivo: "linhagem ou supersedes_id divergente"
      };
    }
    return provar(registro, linha);
  }

  async function consultarPorClientId(opcoes) {
    opcoes = opcoes || {};
    const bridge = opcoes.bridge;
    const expectedUserId = uuid(opcoes.expectedUserId, "expectedUserId");
    const owner = uuid(opcoes.owner, "owner");
    if (owner !== expectedUserId) {
      throw falha("OWNER_DIVERGENTE", "owner", "owner local difere da sessao esperada");
    }
    const clientId = uuid(opcoes.clientId, "clientId");
    if (!bridge || typeof bridge.consultarNotaPorClientId !== "function") {
      throw falha("BRIDGE_INDISPONIVEL", "bridge", "consulta read-only indisponivel");
    }
    let resposta;
    try {
      resposta = await bridge.consultarNotaPorClientId({
        clientId: clientId,
        expectedUserId: expectedUserId
      });
    } catch (e) {
      throw falha("CONSULTA_FALHOU", "bridge", e && e.message ? e.message : "falha na consulta");
    }
    const linhas = validarRespostaConsulta(resposta);
    return {
      ok: true,
      owner: expectedUserId,
      client_id: clientId,
      linhas: linhas
    };
  }

  async function reconciliar(opcoes) {
    opcoes = opcoes || {};
    const registro = opcoes.registro;
    if (!objetoSimples(registro)) {
      throw falha("REGISTRO_INVALIDO", "registro", "registro local obrigatorio");
    }
    const owner = uuid(opcoes.expectedUserId, "expectedUserId");
    if (registro.owner !== owner) {
      throw falha("OWNER_DIVERGENTE", "registro.owner", "registro de outro owner");
    }
    const consulta = await consultarPorClientId({
      bridge: opcoes.bridge,
      expectedUserId: owner,
      owner: owner,
      clientId: registro.client_id
    });
    return classificar(registro, consulta.linhas);
  }

  return Object.freeze({
    STATUS: STATUS,
    CAMPOS_REMOTOS: CAMPOS_REMOTOS,
    FiscalReconciliacaoError: FiscalReconciliacaoError,
    validarLinhaRemota: validarLinhaRemota,
    validarRespostaConsulta: validarRespostaConsulta,
    classificar: classificar,
    consultarPorClientId: consultarPorClientId,
    reconciliar: reconciliar
  });
});

/* Cliente isolado da RPC fiscal.create_note_v3.
 *
 * Nao cria cliente Supabase, nao le token, nao usa fetch, DOM ou storage.
 * Recebe a ponte Auth restrita (FiscalAuthV3) por injecao e um envelope
 * produzido pelo adaptador FiscalNotaV3.
 *
 * O cliente valida o payload e o limite de 1.000 componentes antes de chamar
 * a ponte. Toda resposta e conferida antes de permitir que o chamador marque
 * a nota como sincronizada.
 */
(function (root, factory) {
  "use strict";
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FiscalNotaV3Rpc = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (root) {
  "use strict";

  const adaptador = (typeof module === "object" && module.exports && typeof require === "function")
    ? require("./fiscal-nota-v3.js")
    : (root && root.FiscalNotaV3);
  const componentes = (typeof module === "object" && module.exports && typeof require === "function")
    ? require("./fiscal-componentes.js")
    : (root && root.FiscalComponentes);

  if (!adaptador || typeof adaptador.validarPayload !== "function") {
    throw new Error("FiscalNotaV3 indisponivel para o cliente v3.");
  }
  if (!componentes || typeof componentes.contarComponentes !== "function") {
    throw new Error("FiscalComponentes indisponivel para o cliente v3.");
  }

  const RPC_NAME = "create_note_v3";
  const DEFAULT_TIMEOUT_MS = 15000;
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  const SHA256_RE = /^[0-9a-f]{64}$/;
  const NOTE_STATUS = ["lancada", "substituida"];
  const ERROR_KINDS = {
    "22023": "validacao",
    "22P02": "validacao",
    "23502": "validacao",
    "23503": "validacao",
    "23514": "validacao",
    "P0002": "instrumento"
  };

  class FiscalNotaV3RpcError extends Error {
    constructor(codigo, campo, mensagem) {
      super(campo + ": " + mensagem);
      this.name = "FiscalNotaV3RpcError";
      this.codigo = codigo;
      this.campo = campo;
    }
  }

  function falha(codigo, campo, mensagem) {
    return new FiscalNotaV3RpcError(codigo, campo, mensagem);
  }

  function ehObjeto(valor) {
    return valor !== null && typeof valor === "object" && !Array.isArray(valor);
  }

  function uuid(valor, campo) {
    if (typeof valor !== "string" || !UUID_RE.test(valor)) {
      throw falha("UUID_INVALIDO", campo, "UUID minusculo invalido");
    }
    return valor;
  }

  function sha256(valor, campo) {
    if (typeof valor !== "string" || !SHA256_RE.test(valor)) {
      throw falha("HASH_INVALIDO", campo, "SHA-256 invalido");
    }
    return valor;
  }

  function validarEnvelope(envelope) {
    try {
      return adaptador.validarPayload(envelope);
    } catch (e) {
      const erro = falha(
        e.codigo || "PAYLOAD_INVALIDO",
        e.campo || "payload",
        e.message || "payload invalido"
      );
      erro.bloqueios = e.bloqueios || null;
      throw erro;
    }
  }

  function contarComponentes(envelope) {
    return componentes.contarComponentes(envelope);
  }

  function statusHttp(error, httpStatus) {
    const candidatos = [httpStatus, error && error.status, error && error.statusCode];
    for (const item of candidatos) {
      if (item === undefined || item === null || item === "") continue;
      const n = Number(item);
      if (Number.isFinite(n) && n > 0) return n;
    }
    return null;
  }

  function statusErro(error) {
    const candidatos = [error && error.status, error && error.statusCode];
    for (const item of candidatos) {
      if (item === undefined || item === null || item === "") continue;
      const n = Number(item);
      if (Number.isFinite(n) && n > 0) return n;
    }
    return null;
  }

  function classificarErroRpc(error, httpStatus) {
    const codigo = error && error.code !== undefined && error.code !== null
      ? String(error.code)
      : null;
    const mensagem = error && typeof error.message === "string"
      ? error.message
      : "Erro retornado pela RPC v3.";
    const status = statusHttp(error, httpStatus);
    const statusDoErro = statusErro(error);
    const base = {
      code: codigo,
      message: mensagem,
      http_status: status,
      details: error && typeof error.details === "string" ? error.details : null,
      hint: error && typeof error.hint === "string" ? error.hint : null
    };
    const sessao = (status === 401 || statusDoErro === 401 ||
      /(jwt|session|sess[aã]o|token)/i.test(mensagem)) &&
      /(expir|invalid|inv[aá]lid|missing|expirado)/i.test(mensagem);
    if (status === 401 || statusDoErro === 401 || codigo === "401" ||
        codigo === "PGRST301" || sessao) {
      return Object.assign({ kind: "sessao_expirada", reauthRequired: true }, base);
    }
    if (codigo === "PGRST106" || codigo === "PGRST202") {
      return Object.assign({ kind: "configuracao" }, base);
    }
    if (status === 408 || status === 429 ||
        statusDoErro === 408 || statusDoErro === 429 ||
        (status !== null && status >= 500 && status <= 599) ||
        (statusDoErro !== null && statusDoErro >= 500 && statusDoErro <= 599) ||
        (codigo !== null && /^40[0-9A-Z]{3}$/.test(codigo)) ||
        codigo === "PGRST000" || codigo === "PGRST001" ||
        codigo === "PGRST002" || codigo === "PGRST003") {
      return Object.assign({ kind: "transitorio", retryable: true }, base);
    }
    if (status === 409 || statusDoErro === 409) {
      return Object.assign({ kind: "conflito" }, base);
    }
    if (status === 422 || statusDoErro === 422) {
      return Object.assign({ kind: "validacao" }, base);
    }
    if (codigo === "42501") return Object.assign({ kind: "autorizacao" }, base);
    if (codigo === "23505") return Object.assign({ kind: "identidade" }, base);
    if (codigo === "P0001") {
      return Object.assign({
        kind: /^Conflito/i.test(mensagem) ? "conflito" : "validacao"
      }, base);
    }
    if (codigo && ERROR_KINDS[codigo]) {
      return Object.assign({ kind: ERROR_KINDS[codigo] }, base);
    }
    if (/(fetch|network|networkerror|load failed|failed to fetch|connection|conex[aã]o|falha de rede)/i.test(mensagem)) {
      return Object.assign({ kind: "network", retryable: true }, base);
    }
    return Object.assign({ kind: "rpc" }, base);
  }

  function rejeitado(envelope, error, retryable, extra) {
    return Object.assign({
      status: "rejected",
      ok: false,
      retryable: retryable === true,
      envelope: envelope || null,
      error: error
    }, extra || {});
  }

  function indeterminado(envelope, error) {
    return {
      status: "indeterminate",
      ok: false,
      retryable: false,
      envelope: envelope || null,
      error: error
    };
  }

  function idArray(valor, nome, esperado, comChave) {
    if (esperado === 0) {
      if (valor === null || valor === undefined) return [];
      if (!Array.isArray(valor) || valor.length !== 0) {
        throw falha("RESPOSTA_INVALIDA", nome, "lista deveria estar vazia");
      }
      return [];
    }
    if (!Array.isArray(valor) || valor.length !== esperado) {
      throw falha("RESPOSTA_INVALIDA", nome, "quantidade de IDs diverge do payload");
    }
    const ids = new Set();
    const chaves = new Set();
    for (let i = 0; i < valor.length; i++) {
      const item = valor[i];
      if (!ehObjeto(item)) throw falha("RESPOSTA_INVALIDA", nome, "item invalido");
      const id = uuid(item.id, nome + "[" + i + "].id");
      if (ids.has(id)) throw falha("RESPOSTA_INVALIDA", nome, "id repetido");
      ids.add(id);
      if (comChave) {
        if (typeof item.item_key !== "string" || item.item_key === "") {
          throw falha("RESPOSTA_INVALIDA", nome, "item_key ausente");
        }
        if (chaves.has(item.item_key)) {
          throw falha("RESPOSTA_INVALIDA", nome, "item_key repetido");
        }
        chaves.add(item.item_key);
      }
    }
    return valor;
  }

  function idArrayAte(valor, nome, maximo) {
    if (valor === null || valor === undefined) return [];
    if (!Array.isArray(valor) || valor.length > maximo) {
      throw falha("RESPOSTA_INVALIDA", nome, "quantidade de IDs excede o payload");
    }
    const ids = new Set();
    for (let i = 0; i < valor.length; i++) {
      const item = valor[i];
      if (!ehObjeto(item)) throw falha("RESPOSTA_INVALIDA", nome, "item invalido");
      const id = uuid(item.id, nome + "[" + i + "].id");
      if (ids.has(id)) throw falha("RESPOSTA_INVALIDA", nome, "id repetido");
      ids.add(id);
    }
    return valor;
  }

  function validarResposta(data, envelope) {
    if (!ehObjeto(data)) throw falha("RESPOSTA_INVALIDA", "data", "objeto obrigatorio ausente");
    if (data.status !== "created" && data.status !== "replayed") {
      throw falha("RESPOSTA_INVALIDA", "status", "status deve ser created ou replayed");
    }
    if (typeof data.replayed !== "boolean" || data.replayed !== (data.status === "replayed")) {
      throw falha("RESPOSTA_INVALIDA", "replayed", "replayed incoerente");
    }
    const id = uuid(data.id, "id");
    const clientId = uuid(data.client_id, "client_id");
    if (clientId !== envelope.p_client_id) {
      if (data.status === "replayed") {
        const erro = falha("DUPLICATA_OUTRA_IDENTIDADE", "client_id", "replay de outra identidade");
        erro.remote_client_id = clientId;
        erro.data = data;
        throw erro;
      }
      throw falha("RESPOSTA_INVALIDA", "client_id", "client_id diverge do enviado");
    }
    if (!Number.isSafeInteger(data.version) || data.version < 1) {
      throw falha("RESPOSTA_INVALIDA", "version", "version invalida");
    }
    if (NOTE_STATUS.indexOf(data.note_status) === -1) {
      throw falha("RESPOSTA_INVALIDA", "note_status", "note_status invalido");
    }
    if (data.status === "created" && data.note_status !== "lancada") {
      throw falha("RESPOSTA_INVALIDA", "note_status", "created deve ser lancada");
    }
    if (data.status === "replayed" && data.note_status === "substituida") {
      const erro = falha("VERSAO_NAO_VIGENTE", "note_status", "replay de versao substituida");
      erro.data = data;
      throw erro;
    }
    if (!Object.prototype.hasOwnProperty.call(data, "supersedes_id") ||
        data.supersedes_id !== envelope.p_supersedes_id) {
      throw falha("RESPOSTA_INVALIDA", "supersedes_id", "supersedes_id diverge do enviado");
    }
    sha256(data.content_sha256, "content_sha256");
    sha256(data.components_sha256, "components_sha256");
    sha256(data.components_payload_sha256, "components_payload_sha256");
    if (data.status === "created") {
      if (data.note_lineage_id !== null) uuid(data.note_lineage_id, "note_lineage_id");
      if (envelope.p_supersedes_id === null && data.note_lineage_id !== data.id) {
        throw falha("RESPOSTA_INVALIDA", "note_lineage_id", "nota raiz deve ter linhagem igual ao id");
      }
      if (envelope.p_content.header.note_lineage_id !== null &&
          data.note_lineage_id !== envelope.p_content.header.note_lineage_id) {
        throw falha("RESPOSTA_INVALIDA", "note_lineage_id", "linhagem diverge do enviado");
      }
    }
    const linhas = envelope.p_content.lines;
    if (!Array.isArray(data.line_ids) || data.line_ids.length !== linhas.length) {
      throw falha("RESPOSTA_INVALIDA", "line_ids", "line_ids ausente ou incompleto");
    }
    const tradeIds = new Set();
    for (let i = 0; i < data.line_ids.length; i++) {
      const item = data.line_ids[i];
      if (!ehObjeto(item)) throw falha("RESPOSTA_INVALIDA", "line_ids", "item invalido");
      if (item.line_number !== i + 1 || item.line_number !== linhas[i].line_number) {
        throw falha("RESPOSTA_INVALIDA", "line_ids.line_number", "line_number divergente");
      }
      if (item.client_line_id !== linhas[i].client_line_id) {
        throw falha("RESPOSTA_INVALIDA", "line_ids.client_line_id", "client_line_id divergente");
      }
      const tradeId = uuid(item.trade_id, "line_ids.trade_id");
      if (tradeIds.has(tradeId)) throw falha("RESPOSTA_INVALIDA", "line_ids.trade_id", "trade_id repetido");
      tradeIds.add(tradeId);
    }
    if (data.status === "created") {
      idArray(data.cost_item_ids, "cost_item_ids", envelope.p_costs.length, true);
      idArray(data.irrf_ids, "irrf_ids", envelope.p_irrf.length, false);
      idArrayAte(data.position_group_ids, "position_group_ids", envelope.p_position_groups.length);
      idArray(data.transfer_ids, "transfer_ids", envelope.p_custody_transfers.length, false);
      idArray(data.allocation_ids, "allocation_ids", envelope.p_allocations.length, false);
      const chavesEsperadas = new Set(envelope.p_costs.map(function (item) { return item.item_key; }));
      const chavesRecebidas = new Set((data.cost_item_ids || []).map(function (item) { return item.item_key; }));
      if (chavesEsperadas.size !== chavesRecebidas.size ||
          Array.from(chavesEsperadas).some(function (k) { return !chavesRecebidas.has(k); })) {
        throw falha("RESPOSTA_INVALIDA", "cost_item_ids", "item_key diverge do payload");
      }
    }
    return data;
  }

  function comTimeout(promessa, timeoutMs) {
    return new Promise(function (resolve, reject) {
      let encerrado = false;
      const timer = setTimeout(function () {
        if (encerrado) return;
        encerrado = true;
        const erro = new Error("Tempo esgotado ao aguardar a RPC v3.");
        erro.timeout = true;
        reject(erro);
      }, timeoutMs);
      Promise.resolve(promessa).then(
        function (valor) {
          if (encerrado) return;
          encerrado = true;
          clearTimeout(timer);
          resolve(valor);
        },
        function (erro) {
          if (encerrado) return;
          encerrado = true;
          clearTimeout(timer);
          reject(erro);
        }
      );
    });
  }

  async function transmitirNotaFiscalV3(opcoes) {
    opcoes = opcoes || {};
    const bridge = opcoes.bridge;
    if (!bridge || typeof bridge.createNoteV3 !== "function") {
      return rejeitado(null, {
        kind: "configuracao",
        code: null,
        message: "Ponte FiscalAuthV3.createNoteV3 indisponivel."
      }, false);
    }
    if (typeof opcoes.expectedUserId !== "string" || opcoes.expectedUserId.trim() === "") {
      return rejeitado(null, {
        kind: "autorizacao",
        code: "42501",
        message: "expectedUserId obrigatorio."
      }, false);
    }
    let timeoutMs = opcoes.timeoutMs === undefined ? DEFAULT_TIMEOUT_MS : opcoes.timeoutMs;
    if (typeof timeoutMs !== "number" || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      return rejeitado(null, {
        kind: "configuracao",
        code: null,
        message: "timeoutMs deve ser positivo."
      }, false);
    }

    let envelope;
    let meta;
    try {
      envelope = opcoes.envelope;
      meta = validarEnvelope(envelope);
    } catch (e) {
      return rejeitado(null, {
        kind: e.codigo === "LIMITE_COMPONENTES_POR_NOTA" ? "limite_componentes" : "validacao_local",
        code: e.codigo || null,
        campo: e.campo || null,
        message: e.message || "payload v3 invalido."
      }, false);
    }
    let contagem;
    try {
      contagem = contarComponentes(envelope);
    } catch (e) {
      return rejeitado(envelope, {
        kind: "validacao_local",
        code: e.codigo || null,
        campo: e.campo || null,
        message: e.message || "contagem de componentes invalida."
      }, false);
    }
    if (contagem.excedeu) {
      return rejeitado(envelope, {
        kind: "limite_componentes",
        code: "LIMITE_COMPONENTES_POR_NOTA",
        campo: "componentes",
        message: "nota tem " + contagem.total + " componentes; o limite e " +
          componentes.MAX_COMPONENTES_POR_NOTA
      }, false);
    }

    let resultado;
    try {
      resultado = await comTimeout(
        Promise.resolve().then(function () {
          return bridge.createNoteV3(envelope, { expectedUserId: opcoes.expectedUserId });
        }),
        timeoutMs
      );
    } catch (e) {
      if (e && e.timeout) {
        return indeterminado(envelope, {
          kind: "timeout",
          code: null,
          message: e.message
        });
      }
      const classificado = classificarErroRpc(e, e && e.status);
      if (classificado.kind === "transitorio" || classificado.kind === "network") {
        return indeterminado(envelope, classificado);
      }
      if (classificado.kind === "sessao_expirada") {
        return rejeitado(envelope, classificado, false, { reauthRequired: true });
      }
      if (classificado.kind === "configuracao" ||
          classificado.kind === "autorizacao" ||
          classificado.kind === "identidade" ||
          classificado.kind === "conflito" ||
          classificado.kind === "validacao" ||
          classificado.kind === "instrumento") {
        return rejeitado(envelope, classificado, false);
      }
      return indeterminado(envelope, Object.assign({}, classificado, { kind: "indeterminado" }));
    }

    if (resultado && resultado.error) {
      const classificado = classificarErroRpc(resultado.error, resultado.status);
      if (classificado.kind === "transitorio" || classificado.kind === "network") {
        return indeterminado(envelope, classificado);
      }
      if (classificado.kind === "sessao_expirada") {
        return rejeitado(envelope, classificado, false, { reauthRequired: true });
      }
      return rejeitado(envelope, classificado, false);
    }
    if (!resultado || resultado.data === undefined || resultado.data === null) {
      return indeterminado(envelope, {
        kind: "resposta_invalida",
        code: null,
        message: "Resposta da RPC sem data."
      });
    }

    let data;
    try {
      data = validarResposta(resultado.data, envelope);
    } catch (e) {
      if (e && e.codigo === "DUPLICATA_OUTRA_IDENTIDADE") {
        return rejeitado(envelope, {
          kind: "duplicata_outra_identidade",
          code: "DUPLICATA_OUTRA_IDENTIDADE",
          campo: "client_id",
          message: e.message,
          remote_client_id: e.remote_client_id || null
        }, false, {
          replayed: true,
          response: e.data || null
        });
      }
      if (e && e.codigo === "VERSAO_NAO_VIGENTE") {
        return rejeitado(envelope, {
          kind: "versao_nao_vigente",
          code: "VERSAO_NAO_VIGENTE",
          campo: "note_status",
          message: e.message
        }, false, {
          replayed: true,
          response: e.data || null
        });
      }
      return indeterminado(envelope, {
        kind: "resposta_invalida",
        code: e.codigo || null,
        campo: e.campo || null,
        message: e.message || "Resposta v3 incoerente."
      });
    }

    return {
      status: data.status,
      ok: true,
      retryable: false,
      envelope: envelope,
      replayed: data.replayed,
      id: data.id,
      client_id: data.client_id,
      version: data.version,
      note_status: data.note_status,
      supersedes_id: data.supersedes_id,
      line_ids: data.line_ids,
      components_sha256: data.components_sha256,
      components_payload_sha256: data.components_payload_sha256,
      totalComponentes: meta.totalComponentes,
      response: data
    };
  }

  return Object.freeze({
    RPC_NAME: RPC_NAME,
    DEFAULT_TIMEOUT_MS: DEFAULT_TIMEOUT_MS,
    FiscalNotaV3RpcError: FiscalNotaV3RpcError,
    validarEnvelope: validarEnvelope,
    validarResposta: validarResposta,
    classificarErroRpc: classificarErroRpc,
    transmitirNotaFiscalV3: transmitirNotaFiscalV3
  });
});

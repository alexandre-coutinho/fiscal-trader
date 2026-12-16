/* Cliente RPC local para fiscal.create_note.
 *
 * Nao cria cliente Supabase, nao le tokens, nao usa fetch e nao persiste nada.
 * O cliente autenticado e injetado pelo chamador; nos testes e um mock.
 *
 * API principal:
 *   transmitirNotaFiscal({
 *     nota, brokerId, accountId, supersedesId, substitui,
 *     client, envelope, timeoutMs
 *   })
 *
 * Tambem exporta:
 *   prepararEnvelopeFiscal(...)
 *   validarEnvelope(...)
 *   validarRespostaRpc(...)
 *   classificarErroRpc(...)
 */
(function (root, factory) {
  "use strict";
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FiscalNotaRpc = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (root) {
  "use strict";

  const adaptador = (typeof module === "object" && module.exports && typeof require === "function")
    ? require("./fiscal-nota-v2.js")
    : (root && root.FiscalNotaV2);

  if (!adaptador ||
      typeof adaptador.adaptarNotaParaRemoto !== "function" ||
      typeof adaptador.validarTamanhoConteudo !== "function") {
    throw new Error("FiscalNotaV2 indisponivel para o cliente RPC.");
  }

  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  const SHA256_RE = /^[0-9a-f]{64}$/i;
  const DEFAULT_TIMEOUT_MS = 15000;
  const RPC_NAME = "create_note";
  const DAYTRADE_RPC_NAME = "create_daytrade_note";
  const DAYTRADE_PDF_RPC_NAME = "create_daytrade_note_pdf";

  const MAX_FOLHA = 9999;
  const MAX_LINHAS = 2000;
  const MAX_QUANTIDADE = 1000000000;
  const MAX_VALOR = 1000000000000;
  const NOTE_STATUS = ["lancada", "substituida"];

  const ENVELOPE_KEYS = ["p_client_id", "p_supersedes_id", "p_content"];
  const CONTENT_KEYS = ["schema", "header", "lines", "summary"];
  const HEADER_KEYS = ["account_id", "broker_id", "mode", "note_number", "note_sheet", "trade_date"];
  const LINE_KEYS = [
    "client_line_id", "direction", "fees", "gross_value", "irrf",
    "line_number", "modality", "price", "quantity", "side", "ticker"
  ];
  const SUMMARY_KEYS = [
    "gross_value", "irrf", "irrf_day_trade", "total_conference",
    "total_costs", "total_net"
  ];

  const ERROR_KINDS = {
    "22023": "validacao",
    "22P02": "validacao",
    "23502": "validacao",
    "23503": "validacao",
    "23514": "validacao",
    "P0002": "validacao"
  };

  function erro(campo, mensagem) {
    const e = new Error(campo + ": " + mensagem);
    e.campo = campo;
    return e;
  }

  function ehObjeto(v) {
    return v !== null && typeof v === "object" && !Array.isArray(v);
  }

  function temChave(obj, chave) {
    return Object.prototype.hasOwnProperty.call(obj, chave);
  }

  function clonar(valor) {
    return JSON.parse(JSON.stringify(valor));
  }

  function congelar(valor) {
    if (Array.isArray(valor)) {
      valor.forEach(congelar);
      return Object.freeze(valor);
    }
    if (ehObjeto(valor)) {
      Object.keys(valor).forEach(function (chave) { congelar(valor[chave]); });
      return Object.freeze(valor);
    }
    return valor;
  }

  function validarUuid(valor, campo) {
    if (typeof valor !== "string" || !UUID_RE.test(valor)) {
      throw erro(campo, "UUID invalido");
    }
    return valor;
  }

  function validarChavesExatas(obj, esperadas, campo) {
    const atuais = Object.keys(obj).sort();
    const alvo = esperadas.slice().sort();
    let iguais = atuais.length === alvo.length;
    if (iguais) {
      for (let i = 0; i < alvo.length; i++) {
        if (atuais[i] !== alvo[i]) { iguais = false; break; }
      }
    }
    if (!iguais) throw erro(campo, "chaves inesperadas ou ausentes");
  }

  function validarDataIso(valor, campo) {
    if (typeof valor !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(valor)) {
      throw erro(campo, "data invalida");
    }
    const data = new Date(valor + "T00:00:00Z");
    if (Number.isNaN(data.getTime()) || data.toISOString().slice(0, 10) !== valor) {
      throw erro(campo, "data invalida");
    }
    return valor;
  }

  function validarNoteNumber(valor, campo) {
    if (typeof valor !== "string" || !/^[A-Za-z0-9./-]{1,32}$/.test(valor)) {
      throw erro(campo, "numero de nota invalido");
    }
    if (/^[0-9]{3}\.[0-9]{3}\.[0-9]{3}-[0-9]{2}$/.test(valor) ||
        /^[0-9]{2}\.[0-9]{3}\.[0-9]{3}\/[0-9]{4}-[0-9]{2}$/.test(valor) ||
        /^[0-9]{11}$/.test(valor) ||
        /^[0-9]{14}$/.test(valor)) {
      throw erro(campo, "numero de nota nao pode ter formato de CPF ou CNPJ");
    }
    return valor;
  }

  function validarTicker(valor, campo) {
    if (typeof valor !== "string" ||
        !/^[A-Z0-9][A-Z0-9 .-]{0,19}$/.test(valor) ||
        !/[A-Z]/.test(valor)) {
      throw erro(campo, "ticker invalido");
    }
    return valor;
  }

  function validarNumeroFinito(valor, campo) {
    if (typeof valor !== "number" || !Number.isFinite(valor)) {
      throw erro(campo, "numero invalido");
    }
    return valor;
  }

  function validarEscala(valor, casas, campo) {
    /* Comparar com toFixed evita o falso negativo de valor * 100 em
       magnitudes altas, sem aceitar casas decimais extras. */
    const arredondado = Number(valor.toFixed(casas));
    if (!Number.isFinite(arredondado) || arredondado !== valor) {
      throw erro(campo, "escala decimal invalida");
    }
    return valor;
  }

  function validarMonetario(valor, campo, minimo) {
    validarNumeroFinito(valor, campo);
    if (Math.abs(valor) > MAX_VALOR) throw erro(campo, "valor fora do limite");
    if (valor < minimo) throw erro(campo, "valor abaixo do minimo");
    validarEscala(valor, 2, campo);
    return valor;
  }

  function validarPreco(valor, campo) {
    validarNumeroFinito(valor, campo);
    if (!(valor > 0) || valor > MAX_VALOR) throw erro(campo, "preco invalido");
    const micro = Math.round(valor * 1000000);
    if (!Number.isSafeInteger(micro) || micro <= 0) {
      throw erro(campo, "preco fora do limite seguro");
    }
    /* Mesma regra do adaptador: a serializacao com seis casas nao pode
       alterar o numero. Evita aceitar uma sétima casa silenciosa. */
    if (Number(valor.toFixed(6)) !== valor) {
      throw erro(campo, "preco com precisao invalida");
    }
    return valor;
  }

  function validarEnvelope(envelope) {
    if (!ehObjeto(envelope)) throw erro("envelope", "objeto obrigatorio ausente");
    if (!temChave(envelope, "p_supersedes_id")) {
      throw erro("envelope.p_supersedes_id", "campo obrigatorio ausente");
    }
    validarChavesExatas(envelope, ENVELOPE_KEYS, "envelope");
    validarUuid(envelope.p_client_id, "envelope.p_client_id");
    if (envelope.p_supersedes_id !== null) {
      validarUuid(envelope.p_supersedes_id, "envelope.p_supersedes_id");
    }

    const conteudo = envelope.p_content;
    if (!ehObjeto(conteudo)) throw erro("envelope.p_content", "objeto obrigatorio ausente");
    validarChavesExatas(conteudo, CONTENT_KEYS, "envelope.p_content");
    if (conteudo.schema !== "fiscal-nota-v2") {
      throw erro("envelope.p_content.schema", "schema fiscal-nota-v2 ausente");
    }
    adaptador.validarTamanhoConteudo(conteudo);

    const header = conteudo.header;
    if (!ehObjeto(header)) throw erro("envelope.p_content.header", "objeto obrigatorio ausente");
    validarChavesExatas(header, HEADER_KEYS, "envelope.p_content.header");
    validarUuid(header.account_id, "envelope.p_content.header.account_id");
    validarUuid(header.broker_id, "envelope.p_content.header.broker_id");
    if (header.mode !== "day_trade_futuros" && header.mode !== "acoes_a_vista") {
      throw erro("envelope.p_content.header.mode", "mode invalido");
    }
    validarNoteNumber(header.note_number, "envelope.p_content.header.note_number");
    if (!Number.isInteger(header.note_sheet) ||
        header.note_sheet < 1 ||
        header.note_sheet > MAX_FOLHA) {
      throw erro("envelope.p_content.header.note_sheet", "note_sheet fora do limite");
    }
    validarDataIso(header.trade_date, "envelope.p_content.header.trade_date");

    const summary = conteudo.summary;
    if (!ehObjeto(summary)) throw erro("envelope.p_content.summary", "objeto obrigatorio ausente");
    validarChavesExatas(summary, SUMMARY_KEYS, "envelope.p_content.summary");
    validarMonetario(summary.gross_value, "envelope.p_content.summary.gross_value", 0);
    validarMonetario(summary.irrf, "envelope.p_content.summary.irrf", 0);
    validarMonetario(summary.irrf_day_trade, "envelope.p_content.summary.irrf_day_trade", 0);
    validarMonetario(summary.total_costs, "envelope.p_content.summary.total_costs", 0);
    validarMonetario(summary.total_net, "envelope.p_content.summary.total_net", -MAX_VALOR);
    if (summary.total_conference !== null) {
      validarMonetario(
        summary.total_conference,
        "envelope.p_content.summary.total_conference",
        -MAX_VALOR
      );
    }

    const linhas = conteudo.lines;
    if (!Array.isArray(linhas) || linhas.length < 1 || linhas.length > MAX_LINHAS) {
      throw erro(
        "envelope.p_content.lines",
        "lines deve ter entre 1 e " + MAX_LINHAS + " itens"
      );
    }

    const clientLineIds = new Set();
    for (let indice = 0; indice < linhas.length; indice++) {
      const linha = linhas[indice];
      const campo = "envelope.p_content.lines[" + indice + "]";
      if (!ehObjeto(linha)) throw erro(campo, "linha invalida");
      validarChavesExatas(linha, LINE_KEYS, campo);
      validarUuid(linha.client_line_id, campo + ".client_line_id");
      if (linha.line_number !== indice + 1) {
        throw erro(campo + ".line_number", "line_number deve ser sequencial a partir de 1");
      }
      if (clientLineIds.has(linha.client_line_id)) {
        throw erro(campo + ".client_line_id", "client_line_id duplicado");
      }
      clientLineIds.add(linha.client_line_id);

      if (linha.modality !== "comum" && linha.modality !== "day_trade") {
        throw erro(campo + ".modality", "modality remota invalida");
      }
      if (linha.side !== "compra" && linha.side !== "venda") {
        throw erro(campo + ".side", "side invalido");
      }
      if (linha.direction !== "D" && linha.direction !== "C") {
        throw erro(campo + ".direction", "direction invalida");
      }
      /* O contrato V2 de Day Trade/Futuros preserva side e D/C de forma
         independente. A regra historica continua para Acoes a Vista V2. */
      if (header.mode === "acoes_a_vista") {
        if (linha.side === "compra" && linha.direction !== "D") {
          throw erro(campo + ".direction", "compra exige direction D");
        }
        if (linha.side === "venda" && linha.direction !== "C") {
          throw erro(campo + ".direction", "venda exige direction C");
        }
      }
      if (!Number.isSafeInteger(linha.quantity) ||
          linha.quantity < 1 ||
          linha.quantity > MAX_QUANTIDADE) {
        throw erro(campo + ".quantity", "quantity invalida");
      }
      validarPreco(linha.price, campo + ".price");
      validarMonetario(linha.gross_value, campo + ".gross_value", 0);
      validarMonetario(linha.fees, campo + ".fees", 0);
      validarMonetario(linha.irrf, campo + ".irrf", 0);
      validarTicker(linha.ticker, campo + ".ticker");
    }

    return envelope;
  }

  function prepararEnvelopeFiscal(opcoes) {
    opcoes = opcoes || {};
    const supersedes = opcoes.supersedesId !== undefined && opcoes.supersedesId !== null
      ? opcoes.supersedesId
      : null;
    const substitui = opcoes.substitui === true || supersedes !== null;
    const envelope = adaptador.adaptarNotaParaRemoto(opcoes.nota, {
      broker_id: opcoes.brokerId,
      account_id: opcoes.accountId,
      supersedes_id: supersedes,
      substitui: substitui,
      /* Ausencia de IRRF so vira 0.00 quando o operador confirma. */
      irrf_vazio_como_zero: opcoes.irrfVazioComoZero === true
    });
    validarEnvelope(envelope);
    return congelar(envelope);
  }

  function snapshotEnvelope(envelope) {
    validarEnvelope(envelope);
    return congelar(clonar(envelope));
  }

  function statusHttp(error, httpStatus) {
    const candidatos = [
      httpStatus,
      error && error.status,
      error && error.statusCode
    ];
    for (let i = 0; i < candidatos.length; i++) {
      if (candidatos[i] === undefined || candidatos[i] === null || candidatos[i] === "") continue;
      const numero = Number(candidatos[i]);
      if (Number.isFinite(numero) && numero > 0) return numero;
    }
    return null;
  }

  function classificarErroRpc(error, httpStatus) {
    const codigo = error && error.code !== undefined && error.code !== null
      ? String(error.code)
      : null;
    const mensagem = error && typeof error.message === "string"
      ? error.message
      : "Erro retornado pela RPC.";
    const status = statusHttp(error, httpStatus);
    const base = {
      code: codigo,
      message: mensagem,
      http_status: status,
      details: error && typeof error.details === "string" ? error.details : null,
      hint: error && typeof error.hint === "string" ? error.hint : null,
      campo: error && typeof error.campo === "string" ? error.campo : null
    };

    const mensagemDeSessao =
      /(jwt|session|sess[aã]o|token)/i.test(mensagem) &&
      /(expir|invalid|inv[aá]lid|missing|expirado|inv[aá]lido)/i.test(mensagem);

    if (status === 401 || codigo === "401" || codigo === "PGRST301" || mensagemDeSessao) {
      return Object.assign({ kind: "sessao_expirada", reauthRequired: true }, base);
    }
    if (codigo === "PGRST106" || codigo === "PGRST202") {
      return Object.assign({ kind: "configuracao" }, base);
    }
    if (status === 408 || status === 429 ||
        (status !== null && status >= 500 && status <= 599) ||
        (codigo !== null && /^40[0-9A-Z]{3}$/.test(codigo)) ||
        codigo === "PGRST000" ||
        codigo === "PGRST001" ||
        codigo === "PGRST002" ||
        codigo === "PGRST003") {
      return Object.assign({ kind: "transitorio", retryable: true }, base);
    }
    if (codigo === "42501") {
      return Object.assign({ kind: "autorizacao" }, base);
    }
    if (codigo === "23505") {
      return Object.assign({ kind: "identidade" }, base);
    }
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

  function respostaInvalida(campo, mensagem, codigo) {
    const e = new Error(campo + ": " + mensagem);
    e.campo = campo;
    e.respostaInvalida = true;
    if (codigo) e.codigo = codigo;
    return e;
  }

  function validarRespostaRpc(data, envelope) {
    if (!ehObjeto(data)) throw respostaInvalida("data", "objeto obrigatorio ausente");
    if (data.status !== "created" && data.status !== "replayed") {
      throw respostaInvalida("status", "status deve ser created ou replayed");
    }
    if (typeof data.replayed !== "boolean" || data.replayed !== (data.status === "replayed")) {
      throw respostaInvalida("replayed", "replayed incoerente com status");
    }
    validarUuid(data.id, "id");
    validarUuid(data.client_id, "client_id");
    if (!Number.isSafeInteger(data.version) || data.version < 1) {
      throw respostaInvalida("version", "version invalida");
    }
    if (typeof data.content_sha256 !== "string" || !SHA256_RE.test(data.content_sha256)) {
      throw respostaInvalida("content_sha256", "hash invalido");
    }
    if (typeof data.created_at !== "string" || Number.isNaN(Date.parse(data.created_at))) {
      throw respostaInvalida("created_at", "created_at invalido");
    }
    if (typeof data.note_status !== "string" || NOTE_STATUS.indexOf(data.note_status) === -1) {
      throw respostaInvalida("note_status", "note_status invalido");
    }
    if (!temChave(data, "supersedes_id")) {
      throw respostaInvalida("supersedes_id", "campo obrigatorio ausente");
    }
    if (data.supersedes_id !== null) {
      validarUuid(data.supersedes_id, "supersedes_id");
    }
    if (!Number.isSafeInteger(data.line_count) || data.line_count < 1) {
      throw respostaInvalida("line_count", "line_count invalido");
    }

    const linhasEnviadas = envelope.p_content.lines;
    const outraIdentidade =
      data.status === "replayed" && data.client_id !== envelope.p_client_id;

    if (!outraIdentidade && data.client_id !== envelope.p_client_id) {
      throw respostaInvalida("client_id", "client_id diverge do enviado");
    }
    if (!outraIdentidade && data.line_count !== linhasEnviadas.length) {
      throw respostaInvalida("line_count", "line_count diverge das linhas enviadas");
    }
    if (!Array.isArray(data.line_ids) || data.line_ids.length !== data.line_count) {
      throw respostaInvalida("line_ids", "line_ids ausente ou incompleto");
    }

    const clientIds = new Set();
    const tradeIds = new Set();
    for (let indice = 0; indice < data.line_ids.length; indice++) {
      const item = data.line_ids[indice];
      if (!ehObjeto(item)) throw respostaInvalida("line_ids", "mapeamento invalido");
      if (item.line_number !== indice + 1) {
        throw respostaInvalida(
          "line_ids.line_number",
          "line_ids deve estar ordenado e sequencial a partir de 1"
        );
      }
      validarUuid(item.client_line_id, "line_ids.client_line_id");
      validarUuid(item.trade_id, "line_ids.trade_id");
      if (clientIds.has(item.client_line_id)) {
        throw respostaInvalida("line_ids.client_line_id", "client_line_id duplicado");
      }
      if (tradeIds.has(item.trade_id)) {
        throw respostaInvalida("line_ids.trade_id", "trade_id duplicado");
      }
      clientIds.add(item.client_line_id);
      tradeIds.add(item.trade_id);
    }

    if (outraIdentidade) {
      const e = respostaInvalida(
        "client_id",
        "conteudo ja registrado sob outra identidade de nota",
        "conteudo_ja_registrado_outra_identidade"
      );
      e.data = data;
      throw e;
    }
    if (data.supersedes_id !== envelope.p_supersedes_id) {
      throw respostaInvalida("supersedes_id", "supersedes_id diverge do enviado");
    }
    if (data.status === "created" && data.note_status !== "lancada") {
      throw respostaInvalida("note_status", "created deve retornar note_status lancada");
    }

    for (let indice = 0; indice < data.line_ids.length; indice++) {
      const esperada = linhasEnviadas[indice];
      const item = data.line_ids[indice];
      if (item.line_number !== esperada.line_number) {
        throw respostaInvalida("line_ids.line_number", "line_number diverge do enviado");
      }
      if (item.client_line_id !== esperada.client_line_id) {
        throw respostaInvalida("line_ids.client_line_id", "client_line_id diverge do enviado");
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
        const e = new Error("Tempo esgotado ao aguardar a RPC.");
        e.timeout = true;
        reject(e);
      }, timeoutMs);
      Promise.resolve(promessa).then(
        function (valor) {
          if (encerrado) return;
          encerrado = true;
          clearTimeout(timer);
          resolve(valor);
        },
        function (e) {
          if (encerrado) return;
          encerrado = true;
          clearTimeout(timer);
          reject(e);
        }
      );
    });
  }

  function envelopeResultado(envelope) {
    return envelope || null;
  }

  function rejeitado(envelope, error, retryable, extra) {
    return Object.assign({
      status: "rejected",
      ok: false,
      retryable: retryable === true,
      envelope: envelopeResultado(envelope),
      error: error
    }, extra || {});
  }

  function indeterminado(envelope, error) {
    return {
      status: "indeterminate",
      ok: false,
      retryable: true,
      envelope: envelopeResultado(envelope),
      error: error
    };
  }

  async function transmitirNotaFiscal(opcoes) {
    opcoes = opcoes || {};
    const client = opcoes.client;
    const rpcName = opcoes.rpcName === undefined ? RPC_NAME : opcoes.rpcName;
    if (rpcName !== RPC_NAME && rpcName !== DAYTRADE_RPC_NAME && rpcName !== DAYTRADE_PDF_RPC_NAME) {
      return rejeitado(null, {
        kind: "configuracao",
        code: null,
        message: "RPC nao permitida neste cliente."
      }, false);
    }
    if (!client || typeof client.rpc !== "function") {
      return rejeitado(null, {
        kind: "configuracao",
        code: null,
        message: "Cliente injetado nao implementa rpc()."
      }, false);
    }

    let timeoutMs = opcoes.timeoutMs === undefined ? DEFAULT_TIMEOUT_MS : opcoes.timeoutMs;
    if (typeof timeoutMs !== "number" || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      return rejeitado(null, {
        kind: "configuracao",
        code: null,
        message: "timeoutMs deve ser um numero positivo."
      }, false);
    }

    let envelope;
    try {
      envelope = opcoes.envelope
        ? snapshotEnvelope(opcoes.envelope)
        : prepararEnvelopeFiscal(opcoes);
    } catch (e) {
      return rejeitado(null, {
        kind: "validacao_local",
        code: null,
        campo: e.campo || null,
        message: e.message
      }, false);
    }

    if ((rpcName === DAYTRADE_RPC_NAME || rpcName === DAYTRADE_PDF_RPC_NAME) &&
        (envelope.p_content.schema !== "fiscal-nota-v2" ||
         !envelope.p_content.header ||
         envelope.p_content.header.mode !== "day_trade_futuros" ||
         envelope.p_supersedes_id !== null)) {
      return rejeitado(envelope, {
        kind: "validacao_local",
        code: null,
        campo: "header.mode",
        message: "RPC Day Trade aceita somente fiscal-nota-v2 / day_trade_futuros sem substituicao."
      }, false);
    }

    const argumentos = {
      p_client_id: envelope.p_client_id,
      p_content: envelope.p_content,
      p_supersedes_id: envelope.p_supersedes_id
    };
    if (rpcName === DAYTRADE_PDF_RPC_NAME) {
      if (typeof opcoes.sourceImportId !== "string" || !UUID_RE.test(opcoes.sourceImportId)) {
        return rejeitado(envelope, {
          kind: "validacao_local",
          code: null,
          campo: "p_source_import_id",
          message: "PDF Day Trade exige ID de importacao documental valido."
        }, false);
      }
      argumentos.p_source_import_id = opcoes.sourceImportId;
    }

    let resultado;
    try {
      resultado = await comTimeout(
        Promise.resolve().then(function () { return client.rpc(rpcName, argumentos); }),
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
      const classificado = classificarErroRpc(
        e,
        e && (e.status !== undefined ? e.status : e.statusCode)
      );
      if (classificado.kind === "transitorio" || classificado.kind === "network") {
        return indeterminado(envelope, classificado);
      }
      if (classificado.kind === "rpc") {
        return indeterminado(envelope, Object.assign({}, classificado, { kind: "network" }));
      }
      const extra = classificado.kind === "sessao_expirada"
        ? { reauthRequired: true }
        : null;
      return rejeitado(envelope, classificado, false, extra);
    }

    if (resultado && resultado.error) {
      const classificado = classificarErroRpc(resultado.error, resultado.status);
      if (classificado.kind === "transitorio" ||
          classificado.kind === "network" ||
          classificado.retryable === true) {
        return indeterminado(envelope, classificado);
      }
      const extra = classificado.kind === "sessao_expirada"
        ? { reauthRequired: true }
        : null;
      return rejeitado(envelope, classificado, false, extra);
    }
    if (!resultado || resultado.data === undefined || resultado.data === null) {
      return indeterminado(envelope, {
        kind: "resposta_invalida",
        code: null,
        campo: "data",
        message: "Resposta da RPC sem data."
      });
    }

    let data;
    try {
      data = validarRespostaRpc(resultado.data, envelope);
    } catch (e) {
      if (e && e.codigo === "conteudo_ja_registrado_outra_identidade") {
        const remota = e.data || resultado.data;
        return rejeitado(envelope, {
          kind: "conteudo_ja_registrado_outra_identidade",
          code: null,
          campo: "client_id",
          message: e.message,
          remote_client_id: remota && remota.client_id ? remota.client_id : null
        }, false, {
          replayed: true,
          note_status: remota && remota.note_status ? remota.note_status : null,
          remote_client_id: remota && remota.client_id ? remota.client_id : null,
          response: remota
        });
      }
      return indeterminado(envelope, {
        kind: "resposta_invalida",
        code: null,
        campo: e.campo || null,
        message: e.message
      });
    }

    if (data.status === "replayed" && data.note_status === "substituida") {
      return rejeitado(envelope, {
        kind: "versao_nao_vigente",
        code: null,
        campo: "note_status",
        message: "A resposta replayed refere-se a uma versao substituida; a nota nao e a versao vigente."
      }, false, {
        replayed: true,
        note_status: data.note_status,
        id: data.id,
        client_id: data.client_id,
        version: data.version,
        supersedes_id: data.supersedes_id,
        response: data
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
      line_count: data.line_count,
      content_sha256: data.content_sha256,
      line_ids: data.line_ids,
      created_at: data.created_at,
      response: data
    };
  }

  function transmitirNotaDayTrade(opcoes) {
    return transmitirNotaFiscal(Object.assign({}, opcoes || {}, {
      rpcName: DAYTRADE_RPC_NAME
    }));
  }

  function transmitirNotaDayTradePdf(opcoes) {
    return transmitirNotaFiscal(Object.assign({}, opcoes || {}, {
      rpcName: DAYTRADE_PDF_RPC_NAME
    }));
  }

  return {
    RPC_NAME: RPC_NAME,
    DAYTRADE_RPC_NAME: DAYTRADE_RPC_NAME,
    DAYTRADE_PDF_RPC_NAME: DAYTRADE_PDF_RPC_NAME,
    DEFAULT_TIMEOUT_MS: DEFAULT_TIMEOUT_MS,
    prepararEnvelopeFiscal: prepararEnvelopeFiscal,
    validarEnvelope: validarEnvelope,
    validarRespostaRpc: validarRespostaRpc,
    classificarErroRpc: classificarErroRpc,
    transmitirNotaFiscal: transmitirNotaFiscal,
    transmitirNotaDayTrade: transmitirNotaDayTrade,
    transmitirNotaDayTradePdf: transmitirNotaDayTradePdf
  };
});

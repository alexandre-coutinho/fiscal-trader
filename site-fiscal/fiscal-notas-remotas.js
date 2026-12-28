/* Notas e operacoes remotas do Fiscal (notes/trades) no formato local.
 *
 * Modulo puro e requireable: nao acessa rede, DOM, localStorage, Supabase,
 * sessao ou tokens. Recebe as linhas remotas ja lidas sob RLS e devolve
 * notas locais validadas e a reconciliacao idempotente com as notas locais.
 *
 * Regras:
 *   - owner_id remoto precisa ser exatamente o owner autenticado;
 *   - conteudo fiscal-nota-v1/v2/v3 e validado antes do mapeamento;
 *   - valores monetarios remotos preservam sinal (D negativo, C positivo);
 *   - Day Trade/Futuros e Acoes a Vista permanecem separados pelo modo;
 *   - notas locais existentes nunca sao sobrescritas, alteradas ou removidas;
 *   - a reconciliacao usa o UUID local e, quando necessario, os dados de
 *     negocio (modo, corretora, numero, data, total liquido e linhas);
 *   - erro de resposta invalida lanca excecao, nunca devolve lista vazia.
 */
(function (root, factory) {
  "use strict";
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FiscalNotasRemotas = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (root) {
  "use strict";

  function resolverV2() {
    if (typeof module === "object" && module.exports && typeof require === "function") {
      return require("./fiscal-nota-v2.js");
    }
    return root && root.FiscalNotaV2;
  }

  function resolverClassificacao() {
    if (typeof module === "object" && module.exports && typeof require === "function") {
      return require("./fiscal-nota-classificacao.js");
    }
    return root && root.FiscalNotaClassificacao;
  }

  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  const HEX64_RE = /^[0-9a-f]{64}$/;
  const ISO_DATE_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
  const TIMESTAMP_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,9})?(Z|[+-][0-9]{2}:[0-9]{2})$/;
  const ID_LOCAL_RE = /^[A-Za-z0-9_-]{1,128}$/;
  const MODOS = Object.freeze(["day_trade_futuros", "acoes_a_vista"]);
  const TAX_MODALITIES = Object.freeze(["comum", "day_trade", "nao_classificado"]);
  const ESTRATEGIAS = Object.freeze(["swing_trade", "outra", "nao_informada"]);
  const TICKER_RE = /^[A-Z0-9][A-Z0-9 .-]{0,19}$/;
  const NOTE_NUMBER_RE = /^[A-Za-z0-9./-]{1,32}$/;

  function falha(codigo, mensagem, status) {
    const erro = new Error(mensagem);
    erro.codigo = codigo;
    erro.status = status || 502;
    return erro;
  }

  function objetoSimples(valor) {
    return valor !== null && typeof valor === "object" && !Array.isArray(valor);
  }

  function chavePerigosa(chave) {
    return chave === "__proto__" || chave === "prototype" || chave === "constructor";
  }

  function textoObrigatorio(valor, campo, max) {
    if (typeof valor !== "string" || valor.trim() === "" || (max && valor.length > max)) {
      throw falha("NOTAS_REMOTAS_INVALIDAS", campo + " ausente ou invalido.");
    }
    return valor;
  }

  function textoOpcional(valor, campo, max) {
    if (valor === null || valor === undefined) return "";
    if (typeof valor !== "string" || (max && valor.length > max)) {
      throw falha("NOTAS_REMOTAS_INVALIDAS", campo + " invalido.");
    }
    return valor;
  }

  function inteiroPositivo(valor, campo, max) {
    let numero = valor;
    if (typeof numero === "string" && /^[0-9]+$/.test(numero.trim())) numero = Number(numero.trim());
    if (typeof numero !== "number" || !Number.isSafeInteger(numero) || numero <= 0 ||
        (max !== undefined && numero > max)) {
      throw falha("NOTAS_REMOTAS_INVALIDAS", campo + " invalido.");
    }
    return numero;
  }

  function dataIso(valor, campo) {
    if (typeof valor !== "string" || !ISO_DATE_RE.test(valor)) {
      throw falha("NOTAS_REMOTAS_INVALIDAS", campo + " invalida.");
    }
    const data = new Date(valor + "T00:00:00Z");
    if (Number.isNaN(data.getTime()) || data.toISOString().slice(0, 10) !== valor) {
      throw falha("NOTAS_REMOTAS_INVALIDAS", campo + " invalida.");
    }
    return valor;
  }

  function timestampIso(valor, campo) {
    if (typeof valor !== "string" || !TIMESTAMP_RE.test(valor) || Number.isNaN(Date.parse(valor))) {
      throw falha("NOTAS_REMOTAS_INVALIDAS", campo + " invalido.");
    }
    return valor;
  }

  function numeroDecimalRemoto(valor, campo, opcoes) {
    const cfg = opcoes || {};
    const permitirNegativo = cfg.permitirNegativo === true;
    const permitirZero = cfg.permitirZero === true;
    const opcional = cfg.opcional === true;
    if (valor === null || valor === undefined) {
      if (opcional) return null;
      throw falha("NOTAS_REMOTAS_INVALIDAS", campo + " ausente.");
    }
    let texto;
    if (typeof valor === "number") {
      if (!Number.isFinite(valor)) {
        throw falha("NOTAS_REMOTAS_INVALIDAS", campo + " nao finito.");
      }
      if (!permitirNegativo && valor < 0) {
        throw falha("NOTAS_REMOTAS_INVALIDAS", campo + " negativo.");
      }
      if (!permitirZero && valor === 0) {
        throw falha("NOTAS_REMOTAS_INVALIDAS", campo + " precisa ser positivo.");
      }
      texto = valor.toFixed(6).replace(/0+$/, "").replace(/\.$/, "");
    } else if (typeof valor === "string") {
      texto = valor.trim();
      if (!/^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(texto)) {
        throw falha("NOTAS_REMOTAS_INVALIDAS", campo + " invalido.");
      }
      if (!permitirNegativo && texto.charAt(0) === "-") {
        throw falha("NOTAS_REMOTAS_INVALIDAS", campo + " negativo.");
      }
    } else {
      throw falha("NOTAS_REMOTAS_INVALIDAS", campo + " invalido.");
    }
    const numero = Number(texto);
    if (!Number.isFinite(numero)) throw falha("NOTAS_REMOTAS_INVALIDAS", campo + " invalido.");
    if (!permitirZero && numero === 0) throw falha("NOTAS_REMOTAS_INVALIDAS", campo + " precisa ser positivo.");
    if (Math.abs(numero) > 1000000000000) throw falha("NOTAS_REMOTAS_INVALIDAS", campo + " fora do limite.");
    return { texto: texto, numero: numero };
  }

  function centavosRemotos(valor, campo, opcoes) {
    const cfg = Object.assign({ permitirNegativo: false, permitirZero: true, opcional: false }, opcoes || {});
    const decimal = numeroDecimalRemoto(valor, campo, cfg);
    if (decimal === null) return null;
    const negativo = decimal.numero < 0;
    const partes = decimal.texto.replace(/^-/, "").split(".");
    const inteiro = partes[0];
    const frac = ((partes[1] || "") + "00").slice(0, 2);
    if (partes[1] && partes[1].slice(2).replace(/0+$/, "") !== "") {
      throw falha("NOTAS_REMOTAS_INVALIDAS", campo + " possui mais de duas casas decimais.");
    }
    const total = Number(inteiro) * 100 + Number(frac);
    if (!Number.isSafeInteger(total)) throw falha("NOTAS_REMOTAS_INVALIDAS", campo + " fora do limite.");
    if (total === 0) return 0;
    return negativo ? -total : total;
  }

  function centavosParaTextoBr(centavos) {
    const abs = Math.abs(centavos);
    const inteiro = Math.floor(abs / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".");
    const dec = String(abs % 100).padStart(2, "0");
    return inteiro + "," + dec;
  }

  function precoRemotoParaLocal(decimal) {
    const partes = decimal.texto.split(".");
    const inteiro = partes[0].replace(/\B(?=(\d{3})+(?!\d))/g, ".");
    let frac = (partes[1] || "").replace(/0+$/, "");
    if (frac.length < 2) frac = (frac + "00").slice(0, 2);
    return inteiro + "," + frac;
  }

  function resumoValorAssinado(centavos) {
    return {
      texto: centavosParaTextoBr(Math.abs(centavos)),
      dc: centavos < 0 ? "D" : "C"
    };
  }

  function normalizarCabecalho(header, schema, row) {
    if (!objetoSimples(header) || Object.keys(header).some(chavePerigosa)) {
      throw falha("NOTAS_REMOTAS_INVALIDAS", "header remoto invalido.");
    }
    const modo = header.mode;
    if (MODOS.indexOf(modo) === -1) {
      throw falha("NOTAS_REMOTAS_INVALIDAS", "mode remoto invalido.");
    }
    if (row.mode !== undefined && row.mode !== modo) {
      throw falha("NOTAS_REMOTAS_INVALIDAS", "mode da coluna diverge do conteudo.");
    }
    const numero = textoObrigatorio(header.note_number, "header.note_number", 32);
    if (!NOTE_NUMBER_RE.test(numero)) {
      throw falha("NOTAS_REMOTAS_INVALIDAS", "note_number remoto invalido.");
    }
    if (row.note_number !== undefined && row.note_number !== numero) {
      throw falha("NOTAS_REMOTAS_INVALIDAS", "note_number da coluna diverge do conteudo.");
    }
    const folha = inteiroPositivo(header.note_sheet, "header.note_sheet", 9999);
    if (row.note_sheet !== undefined && Number(row.note_sheet) !== folha) {
      throw falha("NOTAS_REMOTAS_INVALIDAS", "note_sheet da coluna diverge do conteudo.");
    }
    const data = dataIso(header.trade_date, "header.trade_date");
    if (row.trade_date !== undefined && row.trade_date !== data) {
      throw falha("NOTAS_REMOTAS_INVALIDAS", "trade_date da coluna diverge do conteudo.");
    }
    if (typeof header.broker_id !== "string" || !UUID_RE.test(header.broker_id)) {
      throw falha("NOTAS_REMOTAS_INVALIDAS", "broker_id remoto invalido.");
    }
    if (row.broker_id !== undefined && row.broker_id !== header.broker_id) {
      throw falha("NOTAS_REMOTAS_INVALIDAS", "broker_id da coluna diverge do conteudo.");
    }
    const conta = header.account_id;
    if (conta !== null && conta !== undefined &&
        (typeof conta !== "string" || !UUID_RE.test(conta))) {
      throw falha("NOTAS_REMOTAS_INVALIDAS", "account_id remoto invalido.");
    }
    if (row.account_id !== undefined && row.account_id !== null &&
        row.account_id !== conta) {
      throw falha("NOTAS_REMOTAS_INVALIDAS", "account_id da coluna diverge do conteudo.");
    }
    let corretora = "";
    if (schema === "fiscal-nota-v3") {
      if (header.market !== "a_vista") {
        throw falha("NOTAS_REMOTAS_INVALIDAS", "market remoto invalido.");
      }
      if (header.irrf_section_status !== null && header.irrf_section_status !== undefined &&
          ["nao_verificada", "ausente", "presente", "ambiguo"].indexOf(header.irrf_section_status) === -1) {
        throw falha("NOTAS_REMOTAS_INVALIDAS", "irrf_section_status remoto invalido.");
      }
      if (header.source !== null && header.source !== undefined &&
          ["manual", "pdf_import", "importacao_assistida"].indexOf(header.source) === -1) {
        throw falha("NOTAS_REMOTAS_INVALIDAS", "source remoto invalido.");
      }
      if (typeof header.account_label === "string") corretora = header.account_label.slice(0, 200);
    }
    if (!corretora && typeof row.account_label_snapshot === "string") {
      corretora = row.account_label_snapshot.slice(0, 200);
    }
    return {
      modo: modo,
      nr_nota: numero,
      folha: String(folha),
      data_pregao: data,
      corretora: corretora,
      nr_corretora: ""
    };
  }

  function normalizarLinhaConteudo(linha, schema, modo) {
    if (!objetoSimples(linha) || Object.keys(linha).some(chavePerigosa)) {
      throw falha("NOTAS_REMOTAS_INVALIDAS", "linha remota invalida.");
    }
    const lineNumber = inteiroPositivo(linha.line_number, "line.line_number", 1000000);
    const ticker = textoObrigatorio(linha.ticker, "line.ticker", 20).trim().toUpperCase();
    if (!TICKER_RE.test(ticker) || !/[A-Z]/.test(ticker)) {
      throw falha("NOTAS_REMOTAS_INVALIDAS", "ticker remoto invalido.");
    }
    if (linha.side !== "compra" && linha.side !== "venda") {
      throw falha("NOTAS_REMOTAS_INVALIDAS", "side remoto invalido.");
    }
    if (linha.direction !== "D" && linha.direction !== "C") {
      throw falha("NOTAS_REMOTAS_INVALIDAS", "direction remoto invalido.");
    }
    const quantidade = numeroDecimalRemoto(linha.quantity, "line.quantity", { permitirZero: false });
    if (!Number.isInteger(quantidade.numero)) {
      throw falha("NOTAS_REMOTAS_INVALIDAS", "quantity remota fracionaria.");
    }
    const preco = numeroDecimalRemoto(linha.price, "line.price", { permitirZero: false });
    const valor = centavosRemotos(linha.gross_value, "line.gross_value");
    if (valor === null) throw falha("NOTAS_REMOTAS_INVALIDAS", "gross_value remoto ausente.");
    const mercado = schema === "fiscal-nota-v3"
      ? (linha.market || "a_vista")
      : (modo === "day_trade_futuros" ? "futuro" : "a_vista");
    if (["a_vista", "opcoes", "futuro"].indexOf(mercado) === -1) {
      throw falha("NOTAS_REMOTAS_INVALIDAS", "market de linha remoto invalido.");
    }
    if (modo === "day_trade_futuros" && mercado !== "futuro") {
      throw falha("NOTAS_REMOTAS_INVALIDAS", "nota Day Trade/Futuros exige market=futuro.");
    }
    let taxa = 0;
    if (schema !== "fiscal-nota-v3") {
      if (linha.fees === undefined || linha.fees === null) {
        throw falha("NOTAS_REMOTAS_INVALIDAS", "fees remoto ausente.");
      }
      const fees = centavosRemotos(linha.fees, "line.fees");
      if (fees === null || fees < 0) throw falha("NOTAS_REMOTAS_INVALIDAS", "fees remoto invalido.");
      taxa = fees;
    }
    let taxModality;
    let modalidadeLocal;
    if (schema === "fiscal-nota-v3") {
      if (TAX_MODALITIES.indexOf(linha.tax_modality) === -1) {
        throw falha("NOTAS_REMOTAS_INVALIDAS", "tax_modality remoto invalido.");
      }
      taxModality = linha.tax_modality;
      modalidadeLocal = taxModality === "day_trade" ? "day_trade"
        : (taxModality === "comum" ? "common" : "");
      if (ESTRATEGIAS.indexOf(linha.operational_strategy) === -1) {
        throw falha("NOTAS_REMOTAS_INVALIDAS", "operational_strategy remota invalida.");
      }
    } else {
      if (linha.modality !== "comum" && linha.modality !== "day_trade") {
        throw falha("NOTAS_REMOTAS_INVALIDAS", "modality remota invalida.");
      }
      taxModality = linha.modality === "day_trade" ? "day_trade" : "comum";
      modalidadeLocal = linha.modality === "day_trade" ? "day_trade" : "common";
    }
    let clientLineId = null;
    if (schema !== "fiscal-nota-v1") {
      if (typeof linha.client_line_id !== "string" || !UUID_RE.test(linha.client_line_id)) {
        throw falha("NOTAS_REMOTAS_INVALIDAS", "client_line_id remoto invalido.");
      }
      clientLineId = linha.client_line_id;
    }
    return {
      lineNumber: lineNumber,
      ticker: ticker,
      lado: linha.side === "compra" ? "C" : "V",
      dc: linha.direction,
      qtd: quantidade.numero,
      preco: preco,
      valor: valor,
      taxa: taxa,
      taxModality: taxModality,
      modalidadeLocal: modalidadeLocal,
      operationalStrategy: schema === "fiscal-nota-v3" ? linha.operational_strategy : null,
      market: mercado,
      clientLineId: clientLineId,
      tipo: modo === "day_trade_futuros" && taxModality === "day_trade" ? "DAY TRADE" : ""
    };
  }

  function validarResumoRemoto(summary, schema, row) {
    if (!objetoSimples(summary) || Object.keys(summary).some(chavePerigosa)) {
      throw falha("NOTAS_REMOTAS_INVALIDAS", "summary remoto invalido.");
    }
    const chaves = schema === "fiscal-nota-v3"
      ? ["gross_value", "total_conference", "total_costs", "total_net", "total_purchases", "total_sales"]
      : ["gross_value", "irrf", "irrf_day_trade", "total_conference", "total_costs", "total_net"];
    for (const chave of chaves) {
      if (!Object.prototype.hasOwnProperty.call(summary, chave)) {
        throw falha("NOTAS_REMOTAS_INVALIDAS", "summary." + chave + " ausente.");
      }
    }
    const valores = {
      gross_value: centavosRemotos(summary.gross_value, "summary.gross_value"),
      total_costs: centavosRemotos(summary.total_costs, "summary.total_costs"),
      total_net: centavosRemotos(summary.total_net, "summary.total_net", { permitirNegativo: true }),
      total_conference: centavosRemotos(summary.total_conference, "summary.total_conference", { permitirNegativo: true, opcional: true })
    };
    if (schema === "fiscal-nota-v3") {
      valores.total_purchases = centavosRemotos(summary.total_purchases, "summary.total_purchases");
      valores.total_sales = centavosRemotos(summary.total_sales, "summary.total_sales");
    } else {
      valores.irrf = centavosRemotos(summary.irrf, "summary.irrf");
      valores.irrf_day_trade = centavosRemotos(summary.irrf_day_trade, "summary.irrf_day_trade");
    }
    const conferirColuna = function (campo, opcoes) {
      if (row[campo] === undefined) return;
      const remoto = centavosRemotos(row[campo], campo, opcoes);
      if (remoto !== valores[campo]) {
        throw falha("NOTAS_REMOTAS_INVALIDAS", campo + " da coluna diverge do conteudo.");
      }
    };
    conferirColuna("gross_value");
    conferirColuna("total_costs");
    conferirColuna("total_net", { permitirNegativo: true });
    conferirColuna("total_conference", { permitirNegativo: true, opcional: true });
    if (schema !== "fiscal-nota-v3") {
      conferirColuna("irrf");
      conferirColuna("irrf_day_trade");
    } else {
      conferirColuna("total_purchases");
      conferirColuna("total_sales");
    }
    return valores;
  }

  function montarResumoLocal(valores, schema) {
    const r = {};
    const dc = {};
    const incluir = function (campo, chave, valor, chaveDc) {
      if (valor === null || valor === undefined) return;
      const assinado = resumoValorAssinado(valor);
      r[chave] = valor < 0 ? "-" + assinado.texto : assinado.texto;
      if (chaveDc) dc[chaveDc] = assinado.dc;
    };
    incluir("gross_value", "valor_negocios", valores.gross_value, "valor_negocios_dc");
    incluir("total_costs", "total_custos", valores.total_costs, "total_custos_dc");
    incluir("total_net", "total_liquido", valores.total_net, "total_liquido_dc");
    incluir("total_conference", "total_conferencia", valores.total_conference, "total_conferencia_dc");
    if (schema === "fiscal-nota-v3") {
      incluir("total_purchases", "total_compras", valores.total_purchases, "total_compras_dc");
      incluir("total_sales", "total_vendas", valores.total_sales, "total_vendas_dc");
    } else {
      if (valores.irrf !== null && valores.irrf !== undefined) {
        r.irrf = centavosParaTextoBr(valores.irrf);
        dc.irrf_dc = "D";
      }
      if (valores.irrf_day_trade !== null && valores.irrf_day_trade !== undefined) {
        r.irrf_dt = centavosParaTextoBr(valores.irrf_day_trade);
        dc.irrf_dt_dc = "D";
      }
    }
    return { r: r, dc: dc };
  }

  function estrategiaDoTrade(trade) {
    if (!trade) return "nao_informada";
    if (ESTRATEGIAS.indexOf(trade.operational_strategy) !== -1) {
      return trade.operational_strategy;
    }
    return "nao_informada";
  }

  function lerTradesVinculados(trades, owner, idsNotas) {
    if (!Array.isArray(trades)) {
      throw falha("NOTAS_REMOTAS_INVALIDAS", "Lista remota de trades invalida.");
    }
    const porNota = {};
    let vinculadas = 0;
    let semNota = 0;
    for (const trade of trades) {
      if (!objetoSimples(trade) || Object.keys(trade).some(chavePerigosa)) {
        throw falha("NOTAS_REMOTAS_INVALIDAS", "Trade remoto invalido.");
      }
      if (typeof trade.owner_id !== "string" || trade.owner_id !== owner) {
        throw falha("NOTAS_REMOTAS_OWNER", "Trade remoto pertence a outro owner.");
      }
      if (typeof trade.id !== "string" || !UUID_RE.test(trade.id)) {
        throw falha("NOTAS_REMOTAS_INVALIDAS", "id de trade remoto invalido.");
      }
      if (trade.note_id === null || trade.note_id === undefined) {
        semNota += 1;
        continue;
      }
      if (typeof trade.note_id !== "string" || !UUID_RE.test(trade.note_id)) {
        throw falha("NOTAS_REMOTAS_INVALIDAS", "note_id de trade remoto invalido.");
      }
      if (!idsNotas[trade.note_id]) {
        throw falha("NOTAS_REMOTAS_INCONSISTENTES", "Trade remoto referencia nota ausente da leitura.");
      }
      const lineNumber = inteiroPositivo(trade.line_number, "trade.line_number", 1000000);
      if (trade.client_line_id !== null && trade.client_line_id !== undefined &&
          (typeof trade.client_line_id !== "string" || !UUID_RE.test(trade.client_line_id))) {
        throw falha("NOTAS_REMOTAS_INVALIDAS", "client_line_id de trade remoto invalido.");
      }
      const mapa = porNota[trade.note_id] = porNota[trade.note_id] || {};
      if (mapa[lineNumber]) {
        throw falha("NOTAS_REMOTAS_INVALIDAS", "Trade remoto duplicado para a mesma linha de nota.");
      }
      mapa[lineNumber] = trade;
      vinculadas += 1;
    }
    return { porNota: porNota, vinculadas: vinculadas, semNota: semNota };
  }

  function compararTradeComLinha(trade, linha, schema, valoresResumo) {
    if (trade.direction !== undefined && trade.direction !== null &&
        trade.direction !== linha.dc) {
      throw falha("NOTAS_REMOTAS_INCONSISTENTES", "direction do trade diverge da nota.");
    }
    if (trade.side !== undefined && trade.side !== null &&
        trade.side !== (linha.lado === "C" ? "compra" : "venda")) {
      throw falha("NOTAS_REMOTAS_INCONSISTENTES", "side do trade diverge da nota.");
    }
    if (trade.quantity !== undefined && trade.quantity !== null) {
      const quantidade = numeroDecimalRemoto(trade.quantity, "trade.quantity", { permitirZero: false });
      if (quantidade.numero !== linha.qtd) {
        throw falha("NOTAS_REMOTAS_INCONSISTENTES", "quantity do trade diverge da nota.");
      }
    }
    if (trade.price !== undefined && trade.price !== null) {
      const preco = numeroDecimalRemoto(trade.price, "trade.price", { permitirZero: false });
      if (Math.abs(preco.numero - linha.preco.numero) > 1e-6) {
        throw falha("NOTAS_REMOTAS_INCONSISTENTES", "price do trade diverge da nota.");
      }
    }
    if (trade.gross_value !== undefined && trade.gross_value !== null) {
      const bruto = centavosRemotos(trade.gross_value, "trade.gross_value");
      if (bruto !== linha.valor) {
        throw falha("NOTAS_REMOTAS_INCONSISTENTES", "gross_value do trade diverge da nota.");
      }
    }
    if (trade.fees !== undefined && trade.fees !== null) {
      const fees = centavosRemotos(trade.fees, "trade.fees");
      if (fees !== 0 && schema !== "fiscal-nota-v3" && fees !== linha.taxa) {
        throw falha("NOTAS_REMOTAS_INCONSISTENTES", "fees do trade diverge da nota.");
      }
    }
    if (trade.client_line_id !== undefined && trade.client_line_id !== null &&
        linha.clientLineId !== null && trade.client_line_id !== linha.clientLineId) {
      throw falha("NOTAS_REMOTAS_INCONSISTENTES", "client_line_id do trade diverge da nota.");
    }
    if (schema === "fiscal-nota-v3") {
      if (trade.market !== undefined && trade.market !== null &&
          trade.market !== linha.market) {
        throw falha("NOTAS_REMOTAS_INCONSISTENTES", "market do trade diverge da nota.");
      }
      if (trade.tax_modality !== undefined && trade.tax_modality !== null &&
          trade.tax_modality !== linha.taxModality) {
        throw falha("NOTAS_REMOTAS_INCONSISTENTES", "tax_modality do trade diverge da nota.");
      }
      if (trade.operational_strategy !== undefined && trade.operational_strategy !== null &&
          trade.operational_strategy !== linha.operationalStrategy) {
        throw falha("NOTAS_REMOTAS_INCONSISTENTES", "operational_strategy do trade diverge da nota.");
      }
    }
    if (valoresResumo === null) return;
  }

  function montarNotaLocal(row, tradesNota, schema, owner) {
    if (row.source !== undefined && row.source !== null &&
        ["manual", "pdf_import", "importacao_assistida"].indexOf(row.source) === -1) {
      throw falha("NOTAS_REMOTAS_INVALIDAS", "source remoto invalido.");
    }
    if (row.status !== undefined && ["lancada", "substituida"].indexOf(row.status) === -1) {
      throw falha("NOTAS_REMOTAS_INVALIDAS", "status remoto invalido.");
    }
    if (row.version !== undefined && row.version !== null &&
        (!Number.isSafeInteger(Number(row.version)) || Number(row.version) < 1)) {
      throw falha("NOTAS_REMOTAS_INVALIDAS", "version remota invalida.");
    }
    if (row.content_sha256 !== undefined && row.content_sha256 !== null &&
        (typeof row.content_sha256 !== "string" || !HEX64_RE.test(row.content_sha256))) {
      throw falha("NOTAS_REMOTAS_INVALIDAS", "content_sha256 remoto invalido.");
    }
    const content = row.content;
    if (!objetoSimples(content) || Object.keys(content).some(chavePerigosa)) {
      throw falha("NOTAS_REMOTAS_INVALIDAS", "content remoto invalido.");
    }
    if (content.schema !== schema) {
      throw falha("NOTAS_REMOTAS_INVALIDAS", "schema do conteudo remoto invalido.");
    }
    if (!Array.isArray(content.lines) || content.lines.length < 1 || content.lines.length > 2000) {
      throw falha("NOTAS_REMOTAS_INVALIDAS", "lines remotas invalidas.");
    }
    const cabecalho = normalizarCabecalho(content.header, schema, row);
    const resumo = validarResumoRemoto(content.summary, schema, row);
    const linhasConteudo = content.lines.map(function (linha) {
      return normalizarLinhaConteudo(linha, schema, cabecalho.modo);
    });
    const numeros = new Set();
    linhasConteudo.forEach(function (linha) {
      if (numeros.has(linha.lineNumber)) {
        throw falha("NOTAS_REMOTAS_INVALIDAS", "line_number remoto repetido.");
      }
      numeros.add(linha.lineNumber);
    });

    const tradesDaNota = tradesNota || {};
    const numerosTrades = Object.keys(tradesDaNota);
    if (numerosTrades.length > 0) {
      if (numerosTrades.length !== linhasConteudo.length) {
        throw falha("NOTAS_REMOTAS_INCONSISTENTES", "Quantidade de trades diverge das linhas da nota.");
      }
      for (const linha of linhasConteudo) {
        if (!tradesDaNota[linha.lineNumber]) {
          throw falha("NOTAS_REMOTAS_INCONSISTENTES", "Nota possui linha sem trade correspondente.");
        }
      }
    }

    const linhas = linhasConteudo
      .slice()
      .sort(function (a, b) { return a.lineNumber - b.lineNumber; })
      .map(function (linha) {
        const trade = tradesDaNota[linha.lineNumber] || null;
        compararTradeComLinha(trade || { client_line_id: null }, linha, schema, resumo);
        let clientLineId = linha.clientLineId;
        if (!clientLineId && trade && trade.client_line_id) {
          if (typeof trade.client_line_id !== "string" || !UUID_RE.test(trade.client_line_id)) {
            throw falha("NOTAS_REMOTAS_INVALIDAS", "client_line_id do trade remoto invalido.");
          }
          clientLineId = trade.client_line_id;
        }
        if (!clientLineId) {
          const v2 = resolverV2();
          if (!v2 || typeof v2.uuidV5 !== "function") {
            throw falha("NOTAS_REMOTAS_INVALIDAS", "FiscalNotaV2 indisponivel para derivar ids de linha.");
          }
          clientLineId = v2.uuidV5(
            "fiscal-trader:note:" + row.id + ":line-number:" + linha.lineNumber
          );
        }
        if (!UUID_RE.test(clientLineId)) {
          throw falha("NOTAS_REMOTAS_INVALIDAS", "client_line_id derivado invalido.");
        }
        let taxa = linha.taxa;
        if (schema === "fiscal-nota-v3" && trade && trade.fees !== undefined && trade.fees !== null) {
          const feesTrade = centavosRemotos(trade.fees, "trade.fees");
          if (feesTrade === null || feesTrade < 0) {
            throw falha("NOTAS_REMOTAS_INVALIDAS", "fees do trade remoto invalido.");
          }
          taxa = feesTrade;
        }
        const valor = linha.valor;
        const valorSigned = linha.dc === "D" ? (valor === 0 ? 0 : -valor) : valor;
        const estrategia = schema === "fiscal-nota-v3"
          ? linha.operationalStrategy
          : estrategiaDoTrade(trade);
        return {
          id: clientLineId,
          lado: linha.lado,
          mercadoria: linha.ticker,
          vencimento: "",
          qtd: linha.qtd,
          preco: precoRemotoParaLocal(linha.preco),
          tipo: linha.tipo,
          modalidade: linha.modalidadeLocal,
          valor: valor,
          dc: linha.dc,
          taxa: taxa,
          valor_signed: valorSigned,
          tax_modality: linha.taxModality,
          market: linha.market,
          operational_strategy: estrategia
        };
      });

    const resumoLocal = montarResumoLocal(resumo, schema);
    const salvaEm = row.updated_at || row.created_at;
    if (!salvaEm) throw falha("NOTAS_REMOTAS_INVALIDAS", "timestamp remoto ausente.");
    timestampIso(salvaEm, "updated_at");
    const origemDados = row.source === "manual" || row.source === undefined
      ? "manual"
      : "pdf_import";
    const nota = {
      id: row.id,
      origem_dados: origemDados,
      modo: cabecalho.modo,
      nr_nota: cabecalho.nr_nota,
      folha: cabecalho.folha,
      data_pregao: cabecalho.data_pregao,
      corretora: cabecalho.corretora,
      nr_corretora: cabecalho.nr_corretora,
      linhas: linhas,
      resumo: resumoLocal,
      total_liquido: resumo.total_net,
      total_conferencia: resumo.total_conference,
      salva_em: salvaEm
    };
    const classificacao = resolverClassificacao();
    if (classificacao && typeof classificacao.criarMetadadosNota === "function") {
      const modelo = cabecalho.modo === "acoes_a_vista" ? "acoes_a_vista_v1" : "futuros_v1";
      const metadados = classificacao.criarMetadadosNota(nota, modelo);
      nota.classification_schema = metadados.classification_schema;
      nota.market = metadados.market;
      nota.entry_model = metadados.entry_model;
      if (typeof classificacao.validarNota === "function") classificacao.validarNota(nota);
    }
    if (!ID_LOCAL_RE.test(nota.id)) {
      throw falha("NOTAS_REMOTAS_INVALIDAS", "id remoto invalido para nota local.");
    }
    return nota;
  }

  function mapearRespostaNotas(dados, owner) {
    if (typeof owner !== "string" || owner.trim() === "") {
      throw falha("NOTAS_REMOTAS_OWNER", "Owner autenticado obrigatorio.", 403);
    }
    if (!objetoSimples(dados) || !Array.isArray(dados.notes) || !Array.isArray(dados.trades)) {
      throw falha("NOTAS_REMOTAS_INVALIDAS", "Resposta remota de notas/trades incompleta ou ambigua.");
    }
    if (dados.owner !== undefined && dados.owner !== owner) {
      throw falha("NOTAS_REMOTAS_OWNER", "Resposta remota pertence a outro owner.", 403);
    }
    if (dados.notes.length >= 5000 || dados.trades.length >= 5000) {
      throw falha("NOTAS_REMOTAS_INDETERMINADAS", "Leitura remota de notas/trades atingiu o limite de seguranca.", 503);
    }
    const idsNotas = {};
    for (const row of dados.notes) {
      if (!objetoSimples(row) || Object.keys(row).some(chavePerigosa)) {
        throw falha("NOTAS_REMOTAS_INVALIDAS", "Nota remota invalida.");
      }
      if (typeof row.owner_id !== "string" || row.owner_id !== owner) {
        throw falha("NOTAS_REMOTAS_OWNER", "Nota remota pertence a outro owner.", 403);
      }
      if (typeof row.id !== "string" || !UUID_RE.test(row.id)) {
        throw falha("NOTAS_REMOTAS_INVALIDAS", "id de nota remota invalido.");
      }
      if (idsNotas[row.id]) {
        throw falha("NOTAS_REMOTAS_INVALIDAS", "id de nota remota repetido.");
      }
      if (!objetoSimples(row.content) ||
          ["fiscal-nota-v1", "fiscal-nota-v2", "fiscal-nota-v3"].indexOf(row.content.schema) === -1) {
        throw falha("NOTAS_REMOTAS_INVALIDAS", "Schema de conteudo remoto desconhecido.");
      }
      idsNotas[row.id] = row;
    }
    const trades = lerTradesVinculados(dados.trades, owner, idsNotas);
    const notas = [];
    for (const row of dados.notes) {
      notas.push(montarNotaLocal(row, trades.porNota[row.id], row.content.schema, owner));
    }
    notas.sort(function (a, b) {
      return a.data_pregao.localeCompare(b.data_pregao) ||
        a.nr_nota.localeCompare(b.nr_nota) ||
        a.id.localeCompare(b.id);
    });
    return {
      notas: notas,
      operacoes: {
        notas: notas.length,
        trades: dados.trades.length,
        vinculadas: trades.vinculadas,
        semNota: trades.semNota
      }
    };
  }

  function mapearNotasRemotasParaLocais(notes, trades, owner) {
    return mapearRespostaNotas({ notes: notes, trades: trades, owner: owner }, owner).notas;
  }

  function textoNormalizado(valor) {
    return String(valor === null || valor === undefined ? "" : valor)
      .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
      .trim().replace(/\s+/g, " ").toUpperCase();
  }

  function tokensCorretora(valor) {
    return textoNormalizado(valor)
      .replace(/[^A-Z0-9 ]+/g, " ")
      .split(/\s+/)
      .filter(function (token) {
        return token.length >= 2 &&
          ["SA", "LTDA", "FONE", "CORRETORA", "CORRETAGEM", "DTVM", "CVTM", "CTVM", "BANCO"].indexOf(token) === -1;
      });
  }

  function corretoraCompativel(local, remota) {
    const a = textoNormalizado(local);
    const b = textoNormalizado(remota);
    if (!a || !b) return null;
    if (a === b) return true;
    const tokensA = tokensCorretora(local);
    const tokensB = tokensCorretora(remota);
    if (!tokensA.length || !tokensB.length) return false;
    return tokensA.some(function (ta) {
      return tokensB.some(function (tb) {
        return ta === tb || (ta.length >= 4 && tb.length >= 4 &&
          (ta.indexOf(tb) !== -1 || tb.indexOf(ta) !== -1));
      });
    });
  }

  function chaveBaseNota(nota) {
    if (!objetoSimples(nota) || typeof nota.modo !== "string" ||
        typeof nota.data_pregao !== "string" || !Number.isSafeInteger(nota.total_liquido) ||
        !Array.isArray(nota.linhas)) {
      return null;
    }
    return [
      nota.modo,
      textoNormalizado(nota.nr_nota),
      nota.data_pregao,
      String(nota.total_liquido),
      String(nota.linhas.length)
    ].join("|");
  }

  function chaveNegocioNota(nota) {
    const base = chaveBaseNota(nota);
    if (base === null) return null;
    return base + "|" + textoNormalizado(nota.corretora);
  }

  function reconciliarNotasLocais(locais, remotas) {
    if (!Array.isArray(locais)) {
      throw falha("NOTAS_LOCAIS_INVALIDAS", "Lista local de notas invalida.");
    }
    if (!Array.isArray(remotas)) {
      throw falha("NOTAS_REMOTAS_INVALIDAS", "Lista remota de notas invalida.");
    }
    const locaisUsadas = new Set();
    const remotasUsadas = new Set();
    const correspondencias = [];

    // 1. Identidade direta pelo UUID remoto persistido na nota local,
    //    confirmada pelos dados de negocio (UUID sozinho nao sobrescreve).
    const localPorId = {};
    locais.forEach(function (local, indice) {
      if (objetoSimples(local) && typeof local.id === "string" && ID_LOCAL_RE.test(local.id)) {
        if (!localPorId[local.id]) localPorId[local.id] = [];
        localPorId[local.id].push(indice);
      }
    });
    remotas.forEach(function (remota, indice) {
      if (!objetoSimples(remota) || typeof remota.id !== "string") return;
      const candidatos = localPorId[remota.id];
      if (!candidatos) return;
      const livre = candidatos.find(function (indiceLocal) {
        if (locaisUsadas.has(indiceLocal)) return false;
        const chaveLocal = chaveBaseNota(locais[indiceLocal]);
        const chaveRemota = chaveBaseNota(remota);
        if (chaveLocal === null || chaveLocal !== chaveRemota) return false;
        return corretoraCompativel(locais[indiceLocal].corretora, remota.corretora) !== false;
      });
      if (livre === undefined) return;
      locaisUsadas.add(livre);
      remotasUsadas.add(indice);
      correspondencias.push({ local: livre, remota: indice, criterio: "id" });
    });

    // Indices por chave de negocio, apenas entre itens ainda livres.
    function agrupar(baseCompleta) {
      const porLocal = {};
      const porRemota = {};
      locais.forEach(function (local, indice) {
        if (locaisUsadas.has(indice)) return;
        const chave = baseCompleta ? chaveNegocioNota(local) : chaveBaseNota(local);
        if (chave === null) return;
        (porLocal[chave] = porLocal[chave] || []).push(indice);
      });
      remotas.forEach(function (remota, indice) {
        if (remotasUsadas.has(indice)) return;
        const chave = baseCompleta ? chaveNegocioNota(remota) : chaveBaseNota(remota);
        if (chave === null) return;
        (porRemota[chave] = porRemota[chave] || []).push(indice);
      });
      return { porLocal: porLocal, porRemota: porRemota };
    }

    // 2. Dados de negocio completos (inclui corretora normalizada).
    const exata = agrupar(true);
    Object.keys(exata.porRemota).sort().forEach(function (chave) {
      const listaR = exata.porRemota[chave] || [];
      const listaL = exata.porLocal[chave] || [];
      if (listaR.length !== 1 || listaL.length !== 1) return;
      const indiceLocal = listaL[0];
      const indiceRemota = listaR[0];
      if (locaisUsadas.has(indiceLocal) || remotasUsadas.has(indiceRemota)) return;
      locaisUsadas.add(indiceLocal);
      remotasUsadas.add(indiceRemota);
      correspondencias.push({ local: indiceLocal, remota: indiceRemota, criterio: "negocio" });
    });

    // 3. Dados de negocio sem corretora, somente quando ha um unico par
    //    livre e a corretora nao e explicitamente divergente.
    const base = agrupar(false);
    Object.keys(base.porRemota).sort().forEach(function (chave) {
      const listaR = base.porRemota[chave] || [];
      const listaL = base.porLocal[chave] || [];
      if (listaR.length !== 1 || listaL.length !== 1) return;
      const indiceLocal = listaL[0];
      const indiceRemota = listaR[0];
      if (locaisUsadas.has(indiceLocal) || remotasUsadas.has(indiceRemota)) return;
      if (corretoraCompativel(locais[indiceLocal].corretora, remotas[indiceRemota].corretora) === false) return;
      locaisUsadas.add(indiceLocal);
      remotasUsadas.add(indiceRemota);
      correspondencias.push({ local: indiceLocal, remota: indiceRemota, criterio: "negocio_sem_corretora" });
    });

    const adicionadas = [];
    remotas.forEach(function (remota, indice) {
      if (!remotasUsadas.has(indice)) adicionadas.push(remota);
    });
    adicionadas.sort(function (a, b) {
      return String(a.data_pregao || "").localeCompare(String(b.data_pregao || "")) ||
        String(a.nr_nota || "").localeCompare(String(b.nr_nota || "")) ||
        String(a.id || "").localeCompare(String(b.id || ""));
    });
    const preservadas = locais.filter(function (_local, indice) {
      return locaisUsadas.has(indice);
    }).length;
    return {
      notas: locais.concat(adicionadas),
      adicionadas: adicionadas,
      preservadas: preservadas,
      correspondencias: correspondencias
    };
  }

  function reconciliarNotasComoFonteOficial(locais, remotas) {
    const base = reconciliarNotasLocais(locais, remotas);
    const locaisCorrespondidos = new Set(
      base.correspondencias.map(function (item) { return item.local; })
    );
    const pendentes = locais.filter(function (_local, indice) {
      return !locaisCorrespondidos.has(indice);
    });
    const oficiais = remotas.slice();
    const pendentesOrdenadas = pendentes.slice().sort(function (a, b) {
      return String(a.data_pregao || "").localeCompare(String(b.data_pregao || "")) ||
        String(a.nr_nota || "").localeCompare(String(b.nr_nota || "")) ||
        String(a.id || "").localeCompare(String(b.id || ""));
    });
    return {
      notas: oficiais.concat(pendentesOrdenadas),
      oficiais: oficiais,
      pendentes: pendentesOrdenadas,
      correspondencias: base.correspondencias
    };
  }

  return Object.freeze({
    mapearNotasRemotasParaLocais: mapearNotasRemotasParaLocais,
    mapearRespostaNotas: mapearRespostaNotas,
    reconciliarNotasLocais: reconciliarNotasLocais,
    reconciliarNotasComoFonteOficial: reconciliarNotasComoFonteOficial,
    chaveNegocioNota: chaveNegocioNota,
    corretoraCompativel: corretoraCompativel
  });
});

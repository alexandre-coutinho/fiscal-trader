/* Motor mensal de renda variável — cálculo estrito e reproduzível.
 *
 * Entradas monetárias em centavos inteiros. O módulo não consulta DOM,
 * Supabase ou armazenamento; recebe dados já validados pelo adaptador remoto.
 *
 * Escopo fiscal desta versão:
 *   - ações à vista (operações comuns), com custo médio ponderado;
 *   - ações à vista em day trade, pareadas cronologicamente;
 *   - Day Trade/Futuros, somente quando a nota inteira está classificada DT,
 *     preservando o total líquido agregado da nota (sem rateio de WIN/WDO);
 *   - prejuízos e IRRF comuns/DT em livros separados;
 *   - acumulação de DARF abaixo do mínimo de R$ 10,00.
 *
 * Dados ausentes, classificação ambígua, custos de operações comuns sem
 * rateio fiscal confirmado, posições iniciais não reconciliadas e escopos não suportados bloqueiam o
 * resultado definitivo. Nenhuma estimativa ou rateio implícito é criado.
 */
(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FiscalApuracaoMensal = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const CENTAVOS_ISENCAO_ACOES = 2000000;
  const MINIMO_DARF_CENTAVOS = 1000;
  const ALIQUOTA_COMUM_BP = 1500; // 15,00%
  const ALIQUOTA_DAYTRADE_BP = 2000; // 20,00%
  const DENOMINADOR_BP = 10000;
  const ESTRATEGIAS = ["swing_trade", "outra", "nao_informada"];

  function falha(code, message, detail) {
    const error = new Error(message);
    error.code = code;
    error.detail = detail || null;
    return error;
  }

  function objeto(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
  }

  function cents(value, field) {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw falha("VALOR_INVALIDO", field + " precisa ser inteiro não negativo em centavos.");
    }
    return value;
  }

  function signedCents(value, field) {
    if (!Number.isSafeInteger(value)) {
      throw falha("VALOR_INVALIDO", field + " precisa ser inteiro em centavos.");
    }
    return value;
  }

  function monthOf(date) {
    if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      throw falha("DATA_INVALIDA", "Data de operação inválida.", date);
    }
    return date.slice(0, 7);
  }

  function competenciaAtualSaoPaulo(now) {
    const data = now === undefined ? new Date()
      : (now instanceof Date ? now : new Date(now));
    if (!data || Number.isNaN(data.getTime())) {
      throw falha("DATA_INVALIDA", "Data atual inválida.");
    }
    let year;
    let month;
    try {
      const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit"
      }).formatToParts(data);
      const map = {};
      parts.forEach(function (part) { map[part.type] = part.value; });
      year = map.year;
      month = map.month;
    } catch (_) {
      // Sem Intl/timezone no ambiente: São Paulo não observa horário de verão
      // desde 2019, portanto UTC-03 é a regra efetiva para o calendário fiscal.
      const sp = new Date(data.getTime() - 3 * 60 * 60 * 1000);
      year = String(sp.getUTCFullYear());
      month = String(sp.getUTCMonth() + 1).padStart(2, "0");
    }
    if (!/^\d{4}$/.test(year) || !/^(0[1-9]|1[0-2])$/.test(month)) {
      throw falha("DATA_INVALIDA", "Competência atual inválida.");
    }
    return { month: year + "-" + month, year: year };
  }

  function positionKey(institutionId, accountId, instrumentId) {
    return String(institutionId || "") + "|" + String(accountId || "") + "|" + String(instrumentId);
  }

  function legacyPositionKey(instrumentId) {
    return "instrument:" + String(instrumentId);
  }

  function monthRange(endMonth, startMonth) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(endMonth || "")) {
      throw falha("COMPETENCIA_INVALIDA", "Competência inválida.");
    }
    const start = startMonth && /^\d{4}-(0[1-9]|1[0-2])$/.test(startMonth)
      ? startMonth : endMonth;
    const result = [];
    let year = Number(start.slice(0, 4));
    let month = Number(start.slice(5, 7));
    const endYear = Number(endMonth.slice(0, 4));
    const endM = Number(endMonth.slice(5, 7));
    while (year < endYear || (year === endYear && month <= endM)) {
      result.push(year + "-" + String(month).padStart(2, "0"));
      month += 1;
      if (month > 12) { month = 1; year += 1; }
    }
    return result;
  }

  function roundRatio(numerator, denominator) {
    if (denominator <= 0n) throw falha("DIVISAO_INVALIDA", "Denominador inválido.");
    const sign = numerator < 0n ? -1n : 1n;
    const abs = numerator < 0n ? -numerator : numerator;
    const rounded = (abs + denominator / 2n) / denominator;
    const value = rounded * sign;
    const number = Number(value);
    if (!Number.isSafeInteger(number)) throw falha("LIMITE_NUMERICO", "Valor excedeu o limite numérico seguro.");
    return number;
  }

  function integerQuantity(value, field) {
    if (!Number.isSafeInteger(value) || value <= 0) {
      throw falha("QUANTIDADE_INVALIDA", field + " precisa ser quantidade inteira positiva.");
    }
    return BigInt(value);
  }

  function normalizarOperacao(row, index) {
    if (!objeto(row)) throw falha("OPERACAO_INVALIDA", "Operação inválida.", index);
    const rawModality = row.taxModality || row.tax_modality || row.modalidade;
    const modality = rawModality === "common" ? "comum" : rawModality;
    if (modality !== "comum" && modality !== "day_trade") {
      throw falha("MODALIDADE_PENDENTE", "Há operação sem classificação fiscal confirmada.", {
        line: row.lineNumber || row.line_number || index + 1
      });
    }
    const side = row.side || (row.lado === "C" ? "compra" : row.lado === "V" ? "venda" : null);
    if (side !== "compra" && side !== "venda") {
      throw falha("LADO_INVALIDO", "Operação sem lado de compra/venda.", index);
    }
    const ticker = String(row.ticker || row.mercadoria || "").trim().toUpperCase();
    const instrumentId = row.instrumentId || row.instrument_id || ticker;
    const institutionId = row.institutionId || row.brokerId || row.broker_id || row.corretora;
    const accountId = row.accountId !== undefined ? row.accountId
      : (row.account_id !== undefined ? row.account_id : null);
    const rawStrategy = row.operationalStrategy !== undefined ? row.operationalStrategy
      : row.operational_strategy;
    const operationalStrategy = rawStrategy === undefined || rawStrategy === null || rawStrategy === ""
      ? "nao_informada" : rawStrategy;
    if (ESTRATEGIAS.indexOf(operationalStrategy) === -1) {
      throw falha("CLASSIFICACAO_INVALIDA", "Estratégia operacional inválida na operação.", {
        line: row.lineNumber || row.line_number || index + 1, strategy: rawStrategy
      });
    }
    const tradeDate = row.tradeDate || row.trade_date || row.data_pregao;
    const month = monthOf(tradeDate);
    const quantity = integerQuantity(row.quantity === undefined ? row.qtd : row.quantity, "quantity");
    const grossValueCents = cents(row.grossValueCents === undefined ? row.gross_value_cents : row.grossValueCents, "grossValueCents");
    const feesCents = cents(row.taxFeesCents === undefined ? row.tax_fees_cents : row.taxFeesCents, "taxFeesCents");
    const assetCategory = row.assetCategory || row.asset_category || null;
    const market = row.market || null;
    const mode = row.mode || row.noteMode || row.note_mode || null;
    if (!ticker || !instrumentId || !institutionId || !assetCategory || !market || !mode) {
      throw falha("IDENTIDADE_OPERACAO_AUSENTE", "Operação sem ticker, instrumento, instituição, categoria, mercado ou modo identificável.", index);
    }
    const executedAt = row.executedAt || row.executed_at || null;
    if (modality === "day_trade" && mode === "acoes_a_vista" && !executedAt) {
      throw falha("HORARIO_EXECUCAO_AUSENTE", "Day Trade em ações exige horário de execução para pareamento cronológico.", {
        ticker: ticker, date: tradeDate
      });
    }
    if (executedAt && Number.isNaN(Date.parse(executedAt))) {
      throw falha("HORARIO_EXECUCAO_INVALIDO", "Horário de execução inválido.", executedAt);
    }
    return {
      id: row.id || "line-" + String(index + 1),
      noteId: row.noteId || row.note_id || null,
      lineNumber: row.lineNumber || row.line_number || index + 1,
      modality: modality,
      operationalStrategy: operationalStrategy,
      side: side,
      ticker: ticker,
      instrumentId: instrumentId,
      institutionId: institutionId,
      accountId: accountId,
      positionKey: positionKey(institutionId, accountId, instrumentId),
      legacyPositionKey: legacyPositionKey(instrumentId),
      tradeDate: tradeDate,
      month: month,
      executedAt: executedAt || tradeDate + "T00:00:00-03:00",
      quantity: quantity,
      grossValueCents: grossValueCents,
      feesCents: feesCents,
      assetCategory: assetCategory,
      market: market,
      mode: mode
    };
  }

  function ratearPorQuantidade(valor, parte, total) {
    return roundRatio(BigInt(valor) * parte, total);
  }

  function calcularPareamentoDayTrade(operations) {
    const grupos = new Map();
    operations.filter(function (op) { return op.modality === "day_trade"; })
      .forEach(function (op) {
        const key = [op.tradeDate, op.institutionId, op.accountId || "", op.instrumentId].join("|");
        if (!grupos.has(key)) grupos.set(key, []);
        grupos.get(key).push(op);
      });

    const porMes = new Map();
    const linhasPareadas = [];
    for (const [key, rows] of grupos.entries()) {
      rows.sort(function (a, b) {
        return Date.parse(a.executedAt) - Date.parse(b.executedAt) ||
          String(a.id).localeCompare(String(b.id));
      });
      const buys = [];
      const sells = [];
      for (const op of rows) {
        const opposite = op.side === "compra" ? sells : buys;
        const own = op.side === "compra" ? buys : sells;
        let remaining = op.quantity;
        let grossRemaining = op.grossValueCents;
        let feesRemaining = op.feesCents;
        while (remaining > 0n && opposite.length) {
          const counterpart = opposite[0];
          const matchQty = remaining < counterpart.quantity ? remaining : counterpart.quantity;
          const partGross = matchQty === remaining
            ? grossRemaining : ratearPorQuantidade(grossRemaining, matchQty, remaining);
          const partFees = matchQty === remaining
            ? feesRemaining : ratearPorQuantidade(feesRemaining, matchQty, remaining);
          const otherGross = matchQty === counterpart.quantity
            ? counterpart.grossRemaining : ratearPorQuantidade(counterpart.grossRemaining, matchQty, counterpart.quantity);
          const otherFees = matchQty === counterpart.quantity
            ? counterpart.feesRemaining : ratearPorQuantidade(counterpart.feesRemaining, matchQty, counterpart.quantity);
          const buyGross = op.side === "compra" ? partGross : otherGross;
          const sellGross = op.side === "venda" ? partGross : otherGross;
          const buyFees = op.side === "compra" ? partFees : otherFees;
          const sellFees = op.side === "venda" ? partFees : otherFees;
          const result = sellGross - buyGross - buyFees - sellFees;
          const month = op.month;
          porMes.set(month, (porMes.get(month) || 0) + result);
          linhasPareadas.push({ date: op.tradeDate, ticker: op.ticker, quantity: Number(matchQty), resultCents: result });
          remaining -= matchQty;
          grossRemaining -= partGross;
          feesRemaining -= partFees;
          counterpart.quantity -= matchQty;
          counterpart.grossRemaining -= otherGross;
          counterpart.feesRemaining -= otherFees;
          if (counterpart.quantity === 0n) opposite.shift();
        }
        if (remaining > 0n) {
          own.push({
            quantity: remaining,
            grossRemaining: grossRemaining,
            feesRemaining: feesRemaining,
            side: op.side,
            ticker: op.ticker,
            date: op.tradeDate
          });
        }
      }
      if (buys.length || sells.length) {
        const remaining = buys.concat(sells).reduce(function (sum, x) { return sum + x.quantity; }, 0n);
        throw falha("DAYTRADE_NAO_PAREADO",
          "Há quantidade classificada como Day Trade sem operação oposta correspondente no mesmo dia, ativo e intermediário.",
          { group: key, unmatchedQuantity: String(remaining) });
      }
    }
    return { porMes: porMes, pairs: linhasPareadas };
  }

  function normalizarPosicoesAbertura(rows) {
    const inventory = new Map();
    (rows || []).forEach(function (row, index) {
      if (!objeto(row)) throw falha("POSICAO_ABERTURA_INVALIDA", "Posição inicial inválida.", index);
      const ticker = String(row.ticker || "").trim().toUpperCase();
      const instrumentId = row.instrumentId || row.instrument_id || ticker;
      const institutionId = row.institutionId || row.brokerId || row.broker_id || null;
      const accountId = row.accountId !== undefined ? row.accountId
        : (row.account_id !== undefined ? row.account_id : null);
      const key = institutionId || accountId
        ? positionKey(institutionId, accountId, instrumentId)
        : legacyPositionKey(instrumentId);
      const quantity = integerQuantity(row.quantity, "openingPositions.quantity");
      const cost = cents(row.costBasisCents === undefined ? row.cost_basis_cents : row.costBasisCents, "openingPositions.costBasisCents");
      if (!ticker || !instrumentId || inventory.has(key)) {
        throw falha("POSICAO_ABERTURA_DUPLICADA", "Posição inicial ausente ou duplicada.", ticker);
      }
      inventory.set(key, {
        ticker: ticker, instrumentId: instrumentId,
        quantity: quantity, costCents: BigInt(cost)
      });
    });
    return inventory;
  }

  function calcularOperacoesComuns(operations, openingPositions) {
    const inventory = normalizarPosicoesAbertura(openingPositions);
    const porMes = new Map();
    const vendasAcoesPorMes = new Map();
    const swingSalesShares = new Map();
    const swingResults = new Map();
    const swingPending = [];
    const ativosNaoSuportados = new Set();
    const detalhes = [];
    const common = operations.filter(function (op) { return op.modality === "comum"; })
      .sort(function (a, b) {
        return a.tradeDate.localeCompare(b.tradeDate) ||
          Date.parse(a.executedAt) - Date.parse(b.executedAt) ||
          String(a.id).localeCompare(String(b.id));
      });

    for (const op of common) {
      if (op.mode !== "acoes_a_vista" || op.market !== "a_vista" ||
          op.assetCategory !== "acao") {
        ativosNaoSuportados.add(op.mode + ":" + op.market + ":" + op.assetCategory);
        continue;
      }
      // A classificação operacional é independente da modalidade fiscal.
      // "nao_informada" não é presumida como Swing Trade: a operação continua
      // no cálculo fiscal comum, mas os cards Swing ficam bloqueados.
      if (op.operationalStrategy !== "swing_trade" &&
          op.operationalStrategy !== "outra") {
        swingPending.push({
          ticker: op.ticker, date: op.tradeDate,
          lineNumber: op.lineNumber, noteId: op.noteId,
          reason: "classificacao_operacional_nao_informada"
        });
      }
      let position = inventory.get(op.positionKey);
      if (!position) {
        const legado = inventory.get(op.legacyPositionKey);
        if (legado) {
          inventory.delete(op.legacyPositionKey);
          position = legado;
          inventory.set(op.positionKey, position);
        }
      }
      if (!position) {
        position = {
          ticker: op.ticker, instrumentId: op.instrumentId,
          quantity: 0n, costCents: 0n
        };
        inventory.set(op.positionKey, position);
      }
      if (op.side === "compra") {
        position.quantity += op.quantity;
        position.costCents += BigInt(op.grossValueCents + op.feesCents);
      } else {
        if (position.quantity < op.quantity || position.quantity <= 0n) {
          throw falha("ESTOQUE_INSUFICIENTE",
            "Venda comum sem quantidade/custo de aquisição suficiente. Informe a posição inicial ou importe o histórico faltante.",
            { ticker: op.ticker, date: op.tradeDate, quantityAvailable: String(position.quantity), quantitySold: String(op.quantity) });
        }
        const costSold = roundRatio(position.costCents * op.quantity, position.quantity);
        const proceeds = op.grossValueCents - op.feesCents;
        const result = proceeds - costSold;
        position.quantity -= op.quantity;
        position.costCents -= BigInt(costSold);
        porMes.set(op.month, (porMes.get(op.month) || 0) + result);
        if (op.assetCategory === "acao") {
          vendasAcoesPorMes.set(op.month, (vendasAcoesPorMes.get(op.month) || 0) + op.grossValueCents);
        }
        if (op.operationalStrategy === "swing_trade") {
          swingSalesShares.set(op.month, (swingSalesShares.get(op.month) || 0) + op.grossValueCents);
          swingResults.set(op.month, (swingResults.get(op.month) || 0) + result);
        }
        detalhes.push({
          date: op.tradeDate, ticker: op.ticker, resultCents: result,
          grossSaleCents: op.grossValueCents,
          operationalStrategy: op.operationalStrategy
        });
      }
    }
    if (ativosNaoSuportados.size) {
      throw falha("MERCADO_NAO_SUPORTADO", "Há operações comuns fora do escopo desta apuração (ex.: FIIs/Fiagro ou outros mercados). Elas precisam de módulo fiscal próprio.", Array.from(ativosNaoSuportados));
    }
    return {
      porMes: porMes, salesShares: vendasAcoesPorMes,
      swingSalesShares: swingSalesShares, swingResults: swingResults,
      swingPending: swingPending,
      details: detalhes, endingPositions: inventory
    };
  }

  function mapearIRRF(records, month) {
    let common = 0;
    let dayTrade = 0;
    for (const row of records || []) {
      if (!objeto(row)) throw falha("IRRF_INVALIDO", "Registro de IRRF inválido.");
      if (row.month !== month) continue;
      if (row.validationStatus !== "confirmado" && row.validation_status !== "confirmado") {
        throw falha("IRRF_PENDENTE", "Existe retenção de IRRF sem confirmação documental.", row);
      }
      if (row.readStatus !== "identificado" && row.read_status !== "identificado") {
        throw falha("IRRF_PENDENTE", "Existe retenção de IRRF não identificada.", row);
      }
      const treatment = row.netTreatment || row.net_treatment;
      if (treatment !== "separado" && treatment !== "ja_deduzido") {
        throw falha("IRRF_TRATAMENTO_INDETERMINADO", "Não foi possível confirmar se o IRRF já foi deduzido do líquido da nota.", row);
      }
      const amount = cents(
        row.withheldValueCents === undefined ? row.withheld_value_cents : row.withheldValueCents,
        "IRRF.withheldValueCents"
      );
      // O IRRF continua sendo crédito mesmo quando já foi deduzido do
      // líquido da nota. O adaptador reconstrói o resultado antes da retenção.
      const modality = row.taxModality || row.tax_modality;
      if (modality === "comum") common += amount;
      else if (modality === "day_trade") dayTrade += amount;
      else throw falha("IRRF_MODALIDADE_INVALIDA", "IRRF sem modalidade fiscal confirmada.", row);
    }
    return { common: common, dayTrade: dayTrade };
  }

  function imposto(baseCents, rateBasisPoints) {
    return roundRatio(BigInt(baseCents) * BigInt(rateBasisPoints), BigInt(DENOMINADOR_BP));
  }

  function calcular(args) {
    if (!objeto(args)) throw falha("ENTRADA_INVALIDA", "Argumentos da apuração inválidos.");
    const targetMonth = args.month;
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(targetMonth || "")) {
      throw falha("COMPETENCIA_INVALIDA", "Competência inválida.");
    }
    const notes = Array.isArray(args.notes) ? args.notes : [];
    const allTrades = Array.isArray(args.trades) ? args.trades : [];
    const operations = allTrades.map(normalizarOperacao);
    const relevant = operations.filter(function (op) { return op.month <= targetMonth; });

    const notesById = new Map();
    notes.forEach(function (note) {
      if (!objeto(note) || typeof note.id !== "string") {
        throw falha("NOTA_INVALIDA", "Nota remota inválida.");
      }
      notesById.set(note.id, note);
    });

    // Futuros são preservados no total líquido da nota, sem rateio artificial
    // entre WIN/WDO. Só entram notas integralmente classificadas como Day Trade.
    const futuresByMonth = new Map();
    for (const note of notes) {
      if (note.modo !== "day_trade_futuros" || monthOf(note.data_pregao) > targetMonth) continue;
      if (!Array.isArray(note.linhas) || !note.linhas.length ||
          note.linhas.some(function (line) {
            const modality = line.tax_modality || line.modalidade;
            return modality !== "day_trade";
          })) {
        throw falha("FUTUROS_CLASSIFICACAO_INCOMPLETA",
          "Nota de Futuros contém linha comum ou não classificada. O total líquido agregado não pode ser dividido sem rateio documental.",
          { note: note.nr_nota || note.id, date: note.data_pregao });
      }
      const valueNet = signedCents(note.total_liquido, "nota.total_liquido");
      const irrfValue = note.irrfDayTradeCents === undefined
        ? note.irrf_day_trade_cents
        : note.irrfDayTradeCents;
      if (!Number.isSafeInteger(irrfValue) || irrfValue < 0) {
        throw falha("IRRF_DAYTRADE_AUSENTE", "Nota de Futuros sem valor de IRRF Day Trade confirmado (informe 0,00 quando não houve retenção).", note.id);
      }
      const irrfDeducted = cents(irrfValue, "nota.irrfDayTradeCents");
      const netTreatment = note.irrfNetTreatment || note.irrf_net_treatment;
      if (netTreatment !== "ja_deduzido" && netTreatment !== "separado") {
        throw falha("IRRF_TRATAMENTO_INDETERMINADO", "Não foi possível confirmar se o IRRF Day Trade já foi deduzido do líquido da nota.", note.id);
      }
      const value = valueNet + (netTreatment === "ja_deduzido" ? irrfDeducted : 0);
      const month = monthOf(note.data_pregao);
      futuresByMonth.set(month, (futuresByMonth.get(month) || 0) + value);
    }

    const defaultStartMonth = args.openingBalanceStartMonth ||
      (targetMonth >= "2026-01" ? "2026-01" : targetMonth);
    const months = monthRange(targetMonth, args.startMonth || defaultStartMonth);
    const firstCalculatedMonth = months[0];
    const dtPairs = calcularPareamentoDayTrade(relevant.filter(function (op) {
      return op.mode === "acoes_a_vista" && op.month >= firstCalculatedMonth;
    }));
    // Operações comuns anteriores continuam necessárias para reconstituir
    // custo médio e estoque; Day Trade histórico é transportado por crédito.
    const commonCalc = calcularOperacoesComuns(relevant, args.openingPositions || []);
    let commonLoss = cents(args.openingCommonLossCents || 0, "openingCommonLossCents");
    let dayTradeLoss = cents(args.openingDayTradeLossCents || 0, "openingDayTradeLossCents");
    let commonIrrf = cents(args.openingCommonIrrfCents || 0, "openingCommonIrrfCents");
    let dayTradeIrrf = cents(args.openingDayTradeIrrfCents || 0, "openingDayTradeIrrfCents");
    let payableCarry = cents(args.openingDarfCarryCents || 0, "openingDarfCarryCents");
    const monthly = [];
    let current = null;

    for (const month of months) {
      const commonRaw = commonCalc.porMes.get(month) || 0;
      const grossShareSales = commonCalc.salesShares.get(month) || 0;
      const exemptShares = grossShareSales <= CENTAVOS_ISENCAO_ACOES;
      const taxableCommonRaw = exemptShares
        ? 0
        : commonRaw;
      const dtRaw = (futuresByMonth.get(month) || 0) + (dtPairs.porMes.get(month) || 0);

      const commonLossStart = commonLoss;
      const dtLossStart = dayTradeLoss;
      let commonBase = 0;
      let dtBase = 0;
      if (taxableCommonRaw < 0) commonLoss += -taxableCommonRaw;
      else {
        const used = Math.min(commonLoss, taxableCommonRaw);
        commonLoss -= used;
        commonBase = taxableCommonRaw - used;
      }
      if (dtRaw < 0) dayTradeLoss += -dtRaw;
      else {
        const used = Math.min(dayTradeLoss, dtRaw);
        dayTradeLoss -= used;
        dtBase = dtRaw - used;
      }

      const irrfInput = mapearIRRF(args.irrfRecords || [], month);
      commonIrrf += irrfInput.common;
      dayTradeIrrf += irrfInput.dayTrade;
      const commonTaxBeforeIRRF = imposto(commonBase, ALIQUOTA_COMUM_BP);
      const dtTaxBeforeIRRF = imposto(dtBase, ALIQUOTA_DAYTRADE_BP);
      const commonIRRFUsed = Math.min(commonIrrf, commonTaxBeforeIRRF);
      const dtIRRFUsed = Math.min(dayTradeIrrf, dtTaxBeforeIRRF);
      commonIrrf -= commonIRRFUsed;
      dayTradeIrrf -= dtIRRFUsed;

      // IRRF de Day Trade somente pode reduzir imposto até dezembro do mesmo ano.
      const endingYear = month.slice(5, 7) === "12";
      const dayTradeIRRFRefundable = endingYear ? dayTradeIrrf : 0;
      const commonIRRFRefundable = endingYear ? commonIrrf : 0;
      if (endingYear) {
        dayTradeIrrf = 0;
        commonIrrf = 0;
      }

      const commonTax = commonTaxBeforeIRRF - commonIRRFUsed;
      const dayTradeTax = dtTaxBeforeIRRF - dtIRRFUsed;
      const taxTotal = commonTax + dayTradeTax;
      const payableWithCarry = payableCarry + taxTotal;
      const payable = payableWithCarry >= MINIMO_DARF_CENTAVOS ? payableWithCarry : 0;
      payableCarry = payableWithCarry >= MINIMO_DARF_CENTAVOS ? 0 : payableWithCarry;

      const result = {
        month: month,
        commonResultCents: commonRaw,
        commonSalesSharesCents: grossShareSales,
        swingSalesSharesCents: commonCalc.swingSalesShares.get(month) || 0,
        swingResultCents: commonCalc.swingResults.get(month) || 0,
        exemptShares: exemptShares,
        commonTaxableBaseCents: commonBase,
        commonLossStartCents: commonLossStart,
        commonLossEndCents: commonLoss,
        commonIRRFWithheldCents: irrfInput.common,
        commonIRRFUsedCents: commonIRRFUsed,
        commonIRRFCarryCents: commonIrrf,
        commonIRRFRefundableCents: commonIRRFRefundable,
        commonTaxBeforeIRRFCents: commonTaxBeforeIRRF,
        commonTaxCents: commonTax,
        dayTradeResultCents: dtRaw,
        dayTradeTaxableBaseCents: dtBase,
        dayTradeLossStartCents: dtLossStart,
        dayTradeLossEndCents: dayTradeLoss,
        dayTradeIRRFWithheldCents: irrfInput.dayTrade,
        dayTradeIRRFUsedCents: dtIRRFUsed,
        dayTradeIRRFCarryCents: dayTradeIrrf,
        dayTradeIRRFRefundableCents: dayTradeIRRFRefundable,
        dayTradeTaxBeforeIRRFCents: dtTaxBeforeIRRF,
        dayTradeTaxCents: dayTradeTax,
        grossTaxCents: taxTotal,
        priorDarfCarryCents: payableWithCarry - taxTotal,
        darfCents: payable,
        darfCarryCents: payableCarry,
        commonDetails: month === targetMonth ? commonCalc.details.filter(function (x) { return monthOf(x.date) === month; }) : [],
        dayTradePairs: month === targetMonth ? dtPairs.pairs.filter(function (x) { return monthOf(x.date) === month; }) : []
      };
      monthly.push(result);
      if (month === targetMonth) current = result;
    }

    if (!current) throw falha("COMPETENCIA_AUSENTE", "Não foi possível construir a competência solicitada.");
    const swingSalesByMonth = {};
    commonCalc.swingSalesShares.forEach(function (value, month) {
      swingSalesByMonth[month] = value;
    });
    const swingResultByMonth = {};
    commonCalc.swingResults.forEach(function (value, month) {
      swingResultByMonth[month] = value;
    });
    const targetYearPrefix = targetMonth.slice(0, 4) + "-";
    let targetYearSwingResultCents = 0;
    Object.keys(swingResultByMonth).forEach(function (month) {
      if (month.indexOf(targetYearPrefix) === 0) {
        targetYearSwingResultCents += swingResultByMonth[month];
      }
    });
    return {
      status: "calculada",
      month: targetMonth,
      common: current,
      dayTrade: current,
      totalDarfCents: current.darfCents,
      darfCarryCents: current.darfCarryCents,
      monthly: monthly,
      notes: notesById.size,
      operations: relevant.length,
      swing: {
        status: commonCalc.swingPending.length ? "pendente" : "calculada",
        pendingCount: commonCalc.swingPending.length,
        pending: commonCalc.swingPending,
        salesSharesByMonth: swingSalesByMonth,
        resultByMonth: swingResultByMonth,
        targetMonthSalesSharesCents: commonCalc.swingSalesShares.get(targetMonth) || 0,
        targetYearResultCents: targetYearSwingResultCents
      },
      endingCommonPositions: Array.from(commonCalc.endingPositions.entries()).map(function (entry) {
        return {
          instrumentId: entry[1].instrumentId || entry[0],
          ticker: entry[1].ticker,
          quantity: Number(entry[1].quantity),
          costBasisCents: Number(entry[1].costCents)
        };
      })
    };
  }

  return Object.freeze({
    CENTAVOS_ISENCAO_ACOES: CENTAVOS_ISENCAO_ACOES,
    MINIMO_DARF_CENTAVOS: MINIMO_DARF_CENTAVOS,
    competenciaAtualSaoPaulo: competenciaAtualSaoPaulo,
    calcular: calcular
  });
});

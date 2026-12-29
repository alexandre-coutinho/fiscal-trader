/* Adaptador read-only dos registros Supabase para o motor mensal.
 * Não consulta o banco, não persiste dados e não altera notas oficiais.
 * Recebe somente coleções previamente filtradas por owner_id pela ponte Auth.
 */
(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FiscalApuracaoAdaptador = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  function fail(code, message, detail) {
    const error = new Error(message);
    error.code = code;
    error.detail = detail || null;
    return error;
  }

  function array(value, field) {
    if (!Array.isArray(value)) throw fail("COLECAO_INVALIDA", field + " não é uma lista.");
    return value;
  }

  function moneyCents(value, field, allowNegative) {
    if (typeof value === "number") {
      if (!Number.isFinite(value)) throw fail("VALOR_INVALIDO", field + " inválido.");
      value = value.toFixed(2);
    }
    if (typeof value !== "string") throw fail("VALOR_AUSENTE", field + " ausente.");
    const match = /^(-?)(0|[1-9]\d{0,14})(?:\.(\d{1,2}))?$/.exec(value);
    if (!match) throw fail("VALOR_INVALIDO", field + " inválido.");
    const result = Number(match[2]) * 100 +
      Number(((match[3] || "") + "00").slice(0, 2));
    if (!Number.isSafeInteger(result) || (match[1] === "-" && !allowNegative)) {
      throw fail("VALOR_INVALIDO", field + " inválido.");
    }
    return match[1] === "-" ? -result : result;
  }

  function requiredOwnerRows(rows, owner, field) {
    return array(rows, field).map(function (row) {
      if (!row || typeof row !== "object" || Array.isArray(row) || row.owner_id !== owner) {
        throw fail("OWNER_DIVERGENTE", field + " contém registro fora do proprietário autenticado.");
      }
      return row;
    });
  }

  function mapear(args) {
    return executarMapeamento(args, false).dados;
  }

  /* Mapeamento diagnóstico: mantém as mesmas validações do mapeamento estrito,
   * mas transforma pendências fiscais documentais em uma lista explícita, sem
   * liberar DARF/resultados que dependem dos itens pendentes. Erros de
   * proprietário/estrutura continuam fatais. */
  function mapearComPendencias(args) {
    const resultado = executarMapeamento(args, true);
    return {
      notes: resultado.dados.notes,
      trades: resultado.dados.trades,
      irrfRecords: resultado.dados.irrfRecords,
      pendencias: resultado.pendencias
    };
  }

  function executarMapeamento(args, coletarPendencias) {
    if (!args || typeof args.owner !== "string" || !args.owner) {
      throw fail("OWNER_AUSENTE", "Proprietário autenticado ausente.");
    }
    const owner = args.owner;
    const notes = requiredOwnerRows(args.notes, owner, "notes");
    const trades = requiredOwnerRows(args.trades, owner, "trades");
    const instruments = array(args.instruments, "instruments");
    instruments.forEach(function (instrument) {
      if (!instrument || typeof instrument !== "object" ||
          typeof instrument.id !== "string" || typeof instrument.ticker !== "string" ||
          typeof instrument.asset_category !== "string") {
        throw fail("INSTRUMENTO_INVALIDO", "Catálogo remoto contém instrumento inválido.");
      }
    });
    const costItems = requiredOwnerRows(args.costItems || [], owner, "note_cost_items");
    // Revisões e rateios manuais legados são validados quanto ao proprietário,
    // mas não participam mais da apuração: custos documentados são tratados
    // automaticamente a partir das notas e distribuídos pelas operações.
    requiredOwnerRows(args.costReviews || [], owner, "note_cost_item_reviews");
    requiredOwnerRows(args.costAllocations || [], owner, "note_cost_allocations");
    const irrfRows = requiredOwnerRows(args.irrf || [], owner, "note_irrf");
    const irrfGroups = requiredOwnerRows(args.irrfGroups || [], owner, "note_irrf_groups");
    const pendencias = [];

    function registrar(code, message, detail, scope, modalidade) {
      if (!coletarPendencias) throw fail(code, message, detail);
      pendencias.push({
        code: code, message: message, detail: detail || null,
        scope: scope || "geral", modalidade: modalidade || "geral"
      });
      return null;
    }

    const activeNotes = notes.filter(function (note) {
      return note.status === undefined || note.status === null || note.status === "lancada";
    });
    const notesById = new Map(activeNotes.map(function (note) { return [note.id, note]; }));
    const instrumentsById = new Map(instruments.map(function (item) { return [item.id, item]; }));
    const groupsById = new Map(irrfGroups.map(function (item) { return [item.id, item]; }));

    function modalidadeDaNota(noteId) {
      const note = notesById.get(noteId);
      if (!note) return "geral";
      if (note.mode === "day_trade_futuros") return "day_trade";
      let comum = false;
      let dayTrade = false;
      const lines = note.content && Array.isArray(note.content.lines) ? note.content.lines : [];
      trades.forEach(function (trade) {
        if (trade.note_id !== noteId) return;
        const line = lines.find(function (item) {
          return Number(item.line_number) === Number(trade.line_number);
        });
        const modality = [
          trade.tax_modality,
          line && line.tax_modality,
          trade.modality,
          line && line.modality
        ].find(function (value) { return value === "comum" || value === "day_trade"; });
        if (modality === "day_trade") dayTrade = true;
        else if (modality === "comum") comum = true;
      });
      if (dayTrade && !comum) return "day_trade";
      if (dayTrade && comum) return "geral";
      return note.mode === "acoes_a_vista" ? "comum" : "geral";
    }

    function codigoCustoCanonico(item) {
      const code = typeof item.normalized_code === "string" ? item.normalized_code : "";
      // O backup legado e a transcrição do PDF usam dois nomes para o mesmo campo.
      if (code === "clear.outros") return "clear.outros_custos";
      return code;
    }

    function ehPdfClearOriginal(item) {
      return typeof item.item_key === "string" &&
        item.item_key.indexOf("pdf_clear:pdf_original:") === 0;
    }

    // Quando há transcrição do PDF original para o mesmo componente, ela é
    // a fonte primária. Cópias do backup não são somadas novamente.
    function selecionarItensCusto(rows) {
      const grupos = new Map();
      const selecionados = [];
      rows.forEach(function (item) {
        if (!notesById.has(item.note_id) || item.item_kind === "subtotal") return;
        const code = codigoCustoCanonico(item);
        if (!code) {
          selecionados.push(item);
          return;
        }
        const key = item.note_id + "::" + code;
        if (!grupos.has(key)) grupos.set(key, []);
        grupos.get(key).push(item);
      });

      grupos.forEach(function (grupo) {
        const pdfOriginal = grupo.filter(ehPdfClearOriginal);
        if (!pdfOriginal.length) {
          selecionados.push.apply(selecionados, grupo);
          return;
        }

        selecionados.push.apply(selecionados, pdfOriginal);
        const outrasOrigens = grupo.filter(function (item) {
          return !ehPdfClearOriginal(item);
        });
        if (!outrasOrigens.length) return;

        const modalidade = modalidadeDaNota(pdfOriginal[0].note_id);
        if (pdfOriginal.length === 1) {
          const principal = pdfOriginal[0];
          outrasOrigens.forEach(function (copia) {
            const mesmoValor = principal.amount_cents === copia.amount_cents;
            const mesmaDirecao = !principal.direction || !copia.direction ||
              principal.direction === copia.direction;
            const mesmaLeitura = principal.read_status === copia.read_status;
            if (!mesmoValor || !mesmaDirecao || !mesmaLeitura) {
              registrar("CUSTO_ORIGEM_DIVERGENTE",
                "O componente do PDF original diverge de um registro de outra origem; há inconsistência documental.",
                {
                  note: principal.note_id,
                  component: codigoCustoCanonico(principal),
                  pdfItem: principal.item_key,
                  otherItem: copia.item_key
                }, "custos", modalidade);
            }
          });
          return;
        }

        const somaPdf = pdfOriginal.reduce(function (sum, item) {
          return sum + (Number.isSafeInteger(Number(item.amount_cents))
            ? Number(item.amount_cents) : 0);
        }, 0);
        const somaOutras = outrasOrigens.reduce(function (sum, item) {
          return sum + (Number.isSafeInteger(Number(item.amount_cents))
            ? Number(item.amount_cents) : 0);
        }, 0);
        if (somaPdf !== somaOutras) {
          registrar("CUSTO_ORIGEM_DIVERGENTE",
            "O total do componente no PDF original diverge do registro de outra origem; há inconsistência documental.",
            {
              note: pdfOriginal[0].note_id,
              component: codigoCustoCanonico(pdfOriginal[0]),
              pdfItems: pdfOriginal.map(function (item) { return item.item_key; }),
              otherItems: outrasOrigens.map(function (item) { return item.item_key; }),
              pdfAmount: somaPdf,
              otherAmount: somaOutras
            }, "custos", modalidade);
        }
      });
      return selecionados;
    }

    // Revisão fiscal e rateio manuais não são exigidos. Em Futuros, os custos
    // já integram o total líquido da nota. Nas operações comuns, os custos
    // identificados no documento são distribuídos automaticamente entre as
    // operações da nota, proporcionalmente ao valor bruto de cada operação.
    // Componentes documentados com R$ 0,00 não geram custo.
    const feesByTrade = new Map();
    const custosDocumentadosPorNota = new Map();
    const itemsByNote = new Map();
    const itensCustoSelecionados = selecionarItensCusto(costItems);
    itensCustoSelecionados.forEach(function (item) {
      if (!notesById.has(item.note_id) || item.item_kind === "subtotal") return;
      if (!itemsByNote.has(item.note_id)) itemsByNote.set(item.note_id, []);
      itemsByNote.get(item.note_id).push(item);
      const modalidade = modalidadeDaNota(item.note_id);
      if (item.item_kind !== "folha") {
        if (item.read_status !== "ausente" ||
            (item.amount_cents !== null && item.amount_cents !== undefined &&
             Number(item.amount_cents) > 0)) {
          registrar("CUSTO_NAO_CLASSIFICADO", "Existe custo fiscal sem classificação documental.", {
            note: item.note_id, item: item.item_key
          }, "custos", modalidade);
        }
        return;
      }
      if ((item.amount_cents === null || item.amount_cents === undefined) &&
          item.read_status === "ausente") return;
      if (item.read_status !== "identificado" ||
          !Number.isSafeInteger(Number(item.amount_cents)) || Number(item.amount_cents) < 0) {
        registrar("CUSTO_FISCAL_PENDENTE", "Existe custo elegível sem valor documental identificado.", {
          note: item.note_id, item: item.item_key
        }, "custos", modalidade);
        return;
      }
      const amount = Number(item.amount_cents);
      // R$ 0,00 documentado comprova que não houve despesa nesse componente.
      if (amount === 0) return;
      // O resultado de Day Trade/Futuros usa o total líquido da nota, que já
      // contém os custos da corretora. Somá-los novamente duplicaria a despesa.
      const noteDoCusto = notesById.get(item.note_id);
      if (noteDoCusto && noteDoCusto.mode === "day_trade_futuros") return;
      custosDocumentadosPorNota.set(item.note_id,
        (custosDocumentadosPorNota.get(item.note_id) || 0) + amount);
    });

    // Rateio automático em centavos inteiros. O valor é distribuído pelo
    // valor bruto de cada operação da nota, com método dos maiores restos:
    // a soma distribuída permanece exatamente igual ao custo documental.
    custosDocumentadosPorNota.forEach(function (amount, noteId) {
      const noteTrades = trades.filter(function (trade) { return trade.note_id === noteId; });
      const modalidade = modalidadeDaNota(noteId);
      if (!noteTrades.length) {
        registrar("CUSTO_RATEIO_INDISPONIVEL",
          "Há custo operacional documentado, mas a nota não possui operações para distribuí-lo.",
          { note: noteId, amount: amount }, "custos", modalidade);
        return;
      }
      const weighted = noteTrades.map(function (trade) {
        return {
          trade: trade,
          weight: BigInt(moneyCents(String(trade.gross_value), "trades.gross_value", false))
        };
      });
      const totalWeight = weighted.reduce(function (sum, item) { return sum + item.weight; }, 0n);
      if (totalWeight <= 0n) {
        registrar("CUSTO_RATEIO_INDISPONIVEL",
          "Não há valor bruto positivo nas operações para distribuir os custos documentados.",
          { note: noteId, amount: amount }, "custos", modalidade);
        return;
      }
      let allocatedBase = 0n;
      const parts = weighted.map(function (item) {
        const numerator = BigInt(amount) * item.weight;
        const cents = numerator / totalWeight;
        allocatedBase += cents;
        return {
          trade: item.trade,
          cents: cents,
          remainder: numerator % totalWeight
        };
      });
      let remainderCents = Number(BigInt(amount) - allocatedBase);
      parts.sort(function (a, b) {
        if (a.remainder !== b.remainder) return a.remainder > b.remainder ? -1 : 1;
        return String(a.trade.id).localeCompare(String(b.trade.id));
      });
      for (let index = 0; index < remainderCents; index += 1) parts[index].cents += 1n;
      parts.forEach(function (part) {
        feesByTrade.set(part.trade.id,
          (feesByTrade.get(part.trade.id) || 0) + Number(part.cents));
      });
    });

    activeNotes.forEach(function (note) {
      const modalidade = modalidadeDaNota(note.id);
      if (!note.content || !note.content.header ||
          !["fiscal-nota-v1", "fiscal-nota-v2", "fiscal-nota-v3"].includes(note.content.schema)) {
        registrar("NOTA_CONTEUDO_AUSENTE", "Nota sem conteúdo documental suportado.", note.id,
          "nota", modalidade);
        return;
      }
      const header = note.content.header;
      if (note.content.schema === "fiscal-nota-v3" &&
          !["presente", "ausente"].includes(header.irrf_section_status)) {
        registrar("IRRF_STATUS_NAO_VERIFICADO", "Status da seção de IRRF da nota ainda não foi confirmado.", note.id,
          "irrf", modalidade);
      }
      const leaves = (itemsByNote.get(note.id) || []).filter(function (item) {
        return item.item_kind === "folha";
      });
      const leafTotal = leaves.reduce(function (sum, item) {
        if (item.amount_cents === null || item.amount_cents === undefined ||
            !Number.isSafeInteger(Number(item.amount_cents)) || Number(item.amount_cents) < 0) {
          return sum;
        }
        return sum + Number(item.amount_cents);
      }, 0);
      if (note.content.schema === "fiscal-nota-v3") {
        const summaryTotal = moneyCents(String(note.total_costs || "0"), "notes.total_costs", false);
        if (leafTotal !== summaryTotal) {
          registrar("CUSTOS_FISCAIS_INCOMPLETOS",
            "A soma dos itens documentais de custo não confere com o total de custos da nota.", {
              note: note.id, summary: summaryTotal, items: leafTotal
            }, "custos", modalidade);
        }
      }
    });

    const irrfRecords = [];
    const irrfOccurrencesByNote = new Map();
    irrfRows.forEach(function (item) {
      if (!notesById.has(item.note_id)) return;
      irrfOccurrencesByNote.set(item.note_id,
        (irrfOccurrencesByNote.get(item.note_id) || 0) + 1);
      const modalidade = item.tax_modality === "day_trade" ? "day_trade"
        : (item.tax_modality === "comum" ? "comum" : modalidadeDaNota(item.note_id));
      if (item.irrf_group_id) {
        const group = groupsById.get(item.irrf_group_id);
        if (!group || group.note_id !== item.note_id || group.status !== "confirmado") {
          registrar("IRRF_GRUPO_PENDENTE", "Grupo documental de IRRF não está confirmado.", item.note_id,
            "irrf", modalidade);
          return;
        }
      }
      if (item.read_status !== "identificado") {
        registrar("IRRF_PENDENTE", "Existe ocorrência de IRRF ainda sem identificação documental.", item.note_id,
          "irrf", modalidade);
        return;
      }
      if (item.validation_status !== "confirmado") {
        registrar("IRRF_PENDENTE", "Existe ocorrência de IRRF identificada, mas ainda sem confirmação documental.", item.note_id,
          "irrf", modalidade);
        return;
      }
      if (!Number.isSafeInteger(Number(item.withheld_value_cents)) || Number(item.withheld_value_cents) < 0) {
        registrar("IRRF_VALOR_AUSENTE", "Retenção confirmada sem valor efetivamente retido.", item.note_id,
          "irrf", modalidade);
        return;
      }
      const note = notesById.get(item.note_id);
      const record = {
        month: String(note.trade_date || note.data_pregao).slice(0, 7),
        taxModality: item.tax_modality,
        readStatus: item.read_status,
        validationStatus: item.validation_status,
        netTreatment: item.net_treatment,
        withheldValueCents: Number(item.withheld_value_cents)
      };
      irrfRecords.push(record);
    });

    const notesOut = [];
    activeNotes.forEach(function (note) {
      const modalidade = modalidadeDaNota(note.id);
      const content = note.content || {};
      const header = content.header || {};
      const rows = content.lines || [];
      const mode = note.mode || header.mode;
      const dayTradeIrrf = note.irrf_day_trade === null || note.irrf_day_trade === undefined
        ? null : moneyCents(String(note.irrf_day_trade), "notes.irrf_day_trade", false);
      const v3 = content.schema === "fiscal-nota-v3";
      if (!note.content || !note.content.header ||
          !["fiscal-nota-v1", "fiscal-nota-v2", "fiscal-nota-v3"].includes(content.schema)) {
        // Já registrada acima; sem conteúdo documental não há como mapear a nota.
        return;
      }
      if (v3 && header.irrf_section_status === "presente" &&
          !irrfOccurrencesByNote.has(note.id)) {
        registrar("IRRF_REGISTRO_AUSENTE", "Nota declara IRRF presente, mas não há ocorrência documental registrada.", note.id,
          "irrf", modalidade);
      }
      if (!v3 && note.irrf !== null && note.irrf !== undefined) {
        const commonIRRF = moneyCents(String(note.irrf), "notes.irrf", false);
        if (commonIRRF > 0) {
          irrfRecords.push({
            month: String(note.trade_date).slice(0, 7), taxModality: "comum",
            readStatus: "identificado", validationStatus: "confirmado",
            netTreatment: "separado", withheldValueCents: commonIRRF
          });
        }
      }
      if (!v3 && dayTradeIrrf !== null && dayTradeIrrf > 0) {
        irrfRecords.push({
          month: String(note.trade_date).slice(0, 7), taxModality: "day_trade",
          readStatus: "identificado", validationStatus: "confirmado",
          netTreatment: "ja_deduzido", withheldValueCents: dayTradeIrrf
        });
      }
      const mappedLines = rows.map(function (line) {
        const modality = line.tax_modality || line.modality;
        return { tax_modality: modality };
      });
      const legacyTotal = moneyCents(String(note.total_net), "notes.total_net", true);
      if (!Number.isSafeInteger(legacyTotal)) throw fail("NOTA_LIQUIDA_INVALIDA", "Líquido da nota inválido.", note.id);
      notesOut.push({
        id: note.id,
        modo: mode,
        data_pregao: note.trade_date,
        total_liquido: legacyTotal,
        total_costs_cents: note.total_costs === null || note.total_costs === undefined
          ? null : moneyCents(String(note.total_costs), "notes.total_costs", false),
        irrf_day_trade_cents: dayTradeIrrf,
        irrfDayTradeCents: dayTradeIrrf,
        irrf_net_treatment: "ja_deduzido",
        irrfNetTreatment: "ja_deduzido",
        nr_nota: note.note_number,
        linhas: mappedLines
      });
    });

    const tradesOut = [];
    trades.forEach(function (trade) {
      if (!trade.note_id || !notesById.has(trade.note_id)) return;
      const note = notesById.get(trade.note_id);
      if (!note.content || !note.content.header ||
          !["fiscal-nota-v1", "fiscal-nota-v2", "fiscal-nota-v3"].includes(note.content.schema)) {
        return;
      }
      const content = note.content || {};
      const line = (content.lines || []).find(function (item) {
        return Number(item.line_number) === Number(trade.line_number);
      });
      const instrument = instrumentsById.get(trade.instrument_id);
      const taxModality = [
        trade.tax_modality,
        line && line.tax_modality,
        trade.modality,
        line && line.modality
      ].find(function (value) { return value === "comum" || value === "day_trade"; }) || null;
      const modalidadeTrade = taxModality || modalidadeDaNota(note.id);
      if (!line || !instrument) {
        registrar("OPERACAO_INSTRUMENTO_AUSENTE", "Operação sem linha documental ou instrumento resolvido.", trade.id,
          "operacao", modalidadeTrade);
        return;
      }
      const lineStrategy = line.operational_strategy;
      const tradeStrategy = trade.operational_strategy;
      if (tradeStrategy !== undefined && tradeStrategy !== null &&
          lineStrategy !== undefined && lineStrategy !== null &&
          tradeStrategy !== lineStrategy) {
        registrar("CLASSIFICACAO_INCONSISTENTE",
          "Estratégia operacional do trade diverge da linha documental.", trade.id,
          "classificacao", modalidadeTrade);
        return;
      }
      const operationalStrategy = tradeStrategy !== undefined && tradeStrategy !== null
        ? tradeStrategy : lineStrategy;
      const accountId = trade.account_id !== null && trade.account_id !== undefined
        ? trade.account_id
        : (note.account_id !== null && note.account_id !== undefined
          ? note.account_id
          : ((content.header && content.header.account_id) || null));
      const institutionId = note.broker_id || (content.header && content.header.broker_id);
      if (!itemsByNote.has(note.id) && note.content && note.content.schema === "fiscal-nota-v3" &&
          moneyCents(String(note.total_costs || "0"), "notes.total_costs", false) > 0) {
        registrar("CUSTOS_FISCAIS_NAO_APURAVEIS", "Nota V3 possui custos, mas não há itens documentais para classificá-los.", note.id,
          "custos", modalidadeTrade);
      }
      // Quando há itens de custo na nota, o rateio automático representa o
      // total documental e substitui o fallback legado de encargos por linha.
      // Sem itens documentais, preserva-se o valor específico do próprio trade.
      const feeCents = itemsByNote.has(note.id)
        ? (feesByTrade.get(trade.id) || 0)
        : moneyCents(String(trade.fees === null || trade.fees === undefined ? "0" : trade.fees),
            "trades.fees", false);
      const market = trade.market || line.market || headerMarket(note);
      tradesOut.push({
        id: trade.id,
        noteId: note.id,
        lineNumber: Number(trade.line_number),
        mode: note.mode,
        taxModality: taxModality,
        operationalStrategy: operationalStrategy,
        side: trade.side,
        ticker: instrument.ticker,
        instrumentId: trade.instrument_id,
        institutionId: institutionId,
        accountId: accountId,
        tradeDate: trade.trade_date || note.trade_date,
        executedAt: trade.executed_at || null,
        quantity: Number(trade.quantity),
        grossValueCents: moneyCents(String(trade.gross_value), "trades.gross_value", false),
        taxFeesCents: feeCents,
        assetCategory: instrument.asset_category,
        market: market === "fracionario" ? "a_vista" : market
      });
    });

    // Garante que notas V3 com valor de IRRF não confundam retenção existente
    // com ausência: o tratamento é carregado individualmente pelas ocorrências.
    return {
      dados: { notes: notesOut, trades: tradesOut, irrfRecords: irrfRecords },
      pendencias: pendencias
    };
  }

  function headerMarket(note) {
    return note && note.content && note.content.header
      ? note.content.header.market || (note.mode === "acoes_a_vista" ? "a_vista" : "futuro")
      : (note.mode === "acoes_a_vista" ? "a_vista" : "futuro");
  }

  return Object.freeze({ mapear: mapear, mapearComPendencias: mapearComPendencias });
});

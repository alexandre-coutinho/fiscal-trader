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
    const costReviews = requiredOwnerRows(args.costReviews || [], owner, "note_cost_item_reviews");
    const allocations = requiredOwnerRows(args.costAllocations || [], owner, "note_cost_allocations");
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
    const reviewsById = new Map(costReviews.map(function (item) { return [item.id, item]; }));
    const groupsById = new Map(irrfGroups.map(function (item) { return [item.id, item]; }));
    const allocationsByCost = new Map();
    allocations.forEach(function (allocation) {
      if (!notesById.has(allocation.note_id)) return;
      const key = allocation.cost_item_id;
      if (!allocationsByCost.has(key)) allocationsByCost.set(key, []);
      allocationsByCost.get(key).push(allocation);
    });

    function modalidadeDaNota(noteId) {
      const note = notesById.get(noteId);
      if (!note) return "geral";
      if (note.mode === "day_trade_futuros") return "day_trade";
      let comum = false;
      let dayTrade = false;
      trades.forEach(function (trade) {
        if (trade.note_id !== noteId) return;
        if (trade.tax_modality === "day_trade" || trade.modality === "day_trade") dayTrade = true;
        else if (trade.tax_modality === "comum" || trade.modality === "comum") comum = true;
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
                "O componente do PDF original diverge de um registro de outra origem; a conciliação exige revisão.",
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
            "O total do componente no PDF original diverge do registro de outra origem; a conciliação exige revisão.",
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

    // Em notas de Futuros, o líquido da corretora já incorpora os custos;
    // não se exige revisão nem rateio adicional. Em operações comuns, custos
    // continuam sujeitos à identificação, revisão e rateio às operações.
    // Componentes documentados com R$ 0,00 não exigem revisão.
    const feesByTrade = new Map();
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
      // contém os custos da corretora. Exigir revisão/rateio por operação aqui
      // seria redundante e poderia bloquear a DARF sem alterar o cálculo.
      const noteDoCusto = notesById.get(item.note_id);
      if (noteDoCusto && noteDoCusto.mode === "day_trade_futuros") return;
      const review = item.current_review_id ? reviewsById.get(item.current_review_id) : null;
      if (!review || review.owner_id !== owner || review.cost_item_id !== item.id ||
          review.tax_status !== "confirmado") {
        registrar("CUSTO_FISCAL_PENDENTE", "Existe custo sem revisão fiscal confirmada.", {
          note: item.note_id, item: item.item_key
        }, "custos", modalidade);
        return;
      }
      const treatment = review.tax_treatment;
      if (treatment === "nao_elegivel") return;
      if (treatment !== "adicionar_custo_aquisicao" && treatment !== "deduzir_valor_venda") {
        registrar("CUSTO_FISCAL_PENDENTE", "Existe custo sem tratamento tributário definido.", {
          note: item.note_id, item: item.item_key
        }, "custos", modalidade);
        return;
      }
      const parts = (allocationsByCost.get(item.id) || []).filter(function (allocation) {
        return allocation.allocation_purpose === "fiscal" && allocation.status === "confirmada";
      });
      const allocated = parts.reduce(function (sum, allocation) {
        if (!Number.isSafeInteger(Number(allocation.amount_cents)) || Number(allocation.amount_cents) <= 0) {
          registrar("RATEIO_FISCAL_INVALIDO", "Rateio fiscal com valor inválido.", allocation.id,
            "custos", modalidade);
          return sum;
        }
        if (!trades.some(function (trade) {
          return trade.id === allocation.trade_id && trade.note_id === item.note_id;
        })) {
          registrar("RATEIO_FISCAL_INVALIDO", "Rateio fiscal aponta para operação inexistente.", allocation.id,
            "custos", modalidade);
          return sum;
        }
        feesByTrade.set(allocation.trade_id,
          (feesByTrade.get(allocation.trade_id) || 0) + Number(allocation.amount_cents));
        return sum + Number(allocation.amount_cents);
      }, 0);
      if (allocated !== amount) {
        registrar("RATEIO_FISCAL_INCOMPLETO",
          "Custo fiscal elegível não está integralmente rateado às operações.", {
            note: item.note_id, item: item.item_key, amount: amount, allocated: allocated
          }, "custos", modalidade);
      }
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
      const modalidadeTrade = trade.tax_modality === "day_trade" || note.mode === "day_trade_futuros"
        ? "day_trade"
        : (trade.tax_modality === "comum" ? "comum" : modalidadeDaNota(note.id));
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
      const itemReviewExists = itemsByNote.has(note.id);
      if (!itemReviewExists && note.content && note.content.schema === "fiscal-nota-v3" &&
          moneyCents(String(note.total_costs || "0"), "notes.total_costs", false) > 0) {
        registrar("CUSTOS_FISCAIS_NAO_APURAVEIS", "Nota V3 possui custos, mas não há itens documentais para classificá-los.", note.id,
          "custos", modalidadeTrade);
      }
      const feeCents = itemReviewExists
        ? (feesByTrade.get(trade.id) || 0)
        : moneyCents(String(trade.fees === null || trade.fees === undefined ? "0" : trade.fees),
            "trades.fees", false);
      const market = trade.market || line.market || headerMarket(note);
      tradesOut.push({
        id: trade.id,
        noteId: note.id,
        lineNumber: Number(trade.line_number),
        mode: note.mode,
        taxModality: trade.tax_modality || line.tax_modality || trade.modality || line.modality,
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

(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FiscalCreditosRemotos = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
  const TS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
  const KINDS = ["prejuizo", "irrf"];
  const MODALITIES = ["comum", "day_trade"];
  const CATEGORIES = ["acao", "bdr", "etf", "fii", "futuro_dolar", "futuro_indice", "opcao", "outro"];
  const MARKETS = ["a_vista", "fracionario", "futuro", "opcoes", "outro", "termo"];
  const SOURCES = ["declaracao_irpf", "darf", "extrato", "relato_operador"];

  function fail(code, message, status) {
    const error = new Error(message);
    error.code = code;
    error.status = status || 502;
    return error;
  }

  function plain(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
  }

  function date(value, field) {
    if (typeof value !== "string" || !DATE_RE.test(value)) {
      throw fail("CREDIT_REMOTE_INVALID", field + " inválida.");
    }
    const parsed = new Date(value + "T00:00:00Z");
    if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
      throw fail("CREDIT_REMOTE_INVALID", field + " inválida.");
    }
    return value;
  }

  function timestamp(value, field) {
    if (typeof value !== "string" || !TS_RE.test(value) || Number.isNaN(Date.parse(value))) {
      throw fail("CREDIT_REMOTE_INVALID", field + " inválido.");
    }
    return value;
  }

  function moneyCents(value, field, allowZero) {
    let text;
    if (typeof value === "number") {
      if (!Number.isFinite(value)) throw fail("CREDIT_REMOTE_INVALID", field + " inválido.");
      text = value.toFixed(2);
      if (Math.abs(value - Number(text)) > 1e-7) {
        throw fail("CREDIT_REMOTE_INVALID", field + " tem mais de duas casas decimais.");
      }
    } else if (typeof value === "string") {
      text = value;
    } else {
      throw fail("CREDIT_REMOTE_INVALID", field + " inválido.");
    }
    const match = /^(0|[1-9]\d{0,15})(?:\.(\d{1,2}))?$/.exec(text);
    if (!match) throw fail("CREDIT_REMOTE_INVALID", field + " inválido.");
    const cents = Number(match[1]) * 100 + Number(((match[2] || "") + "00").slice(0, 2));
    if (!Number.isSafeInteger(cents) || (allowZero ? cents < 0 : cents <= 0)) {
      throw fail("CREDIT_REMOTE_INVALID", field + " inválido.");
    }
    return cents;
  }

  function validateOwnerRow(row, owner, table) {
    if (!plain(row) || row.owner_id !== owner || !UUID_RE.test(row.id || "")) {
      throw fail("CREDIT_REMOTE_INVALID", "Registro inválido ou de outro proprietário em " + table + ".", 403);
    }
  }

  function mapRemote(payload, owner) {
    if (!UUID_RE.test(owner || "") || !plain(payload) ||
        payload.owner !== owner || !Array.isArray(payload.lots) ||
        !Array.isArray(payload.movements) || !Array.isArray(payload.balances)) {
      throw fail("CREDIT_REMOTE_INVALID", "Resposta remota de créditos incompleta ou ambígua.");
    }
    if (payload.lots.length >= 5000 || payload.movements.length >= 10000 || payload.balances.length >= 5000) {
      throw fail("CREDIT_REMOTE_LIMIT", "Leitura de créditos excedeu o limite de segurança.", 503);
    }

    const lotsById = new Map();
    const balancesById = new Map();
    const movementsById = new Map();

    for (const lot of payload.lots) {
      validateOwnerRow(lot, owner, "credit_lots");
      if (lotsById.has(lot.id) || KINDS.indexOf(lot.kind) < 0 ||
          MODALITIES.indexOf(lot.modality) < 0 ||
          CATEGORIES.indexOf(lot.asset_category) < 0 ||
          MARKETS.indexOf(lot.market) < 0 ||
          SOURCES.indexOf(lot.source_kind) < 0 ||
          !Number.isInteger(lot.origin_year) || lot.origin_year < 1990 || lot.origin_year > 2100 ||
          ![null, undefined].includes(lot.origin_month) &&
            (!Number.isInteger(lot.origin_month) || lot.origin_month < 1 || lot.origin_month > 12) ||
          lot.origin_month !== null && lot.origin_month !== undefined &&
            (lot.origin_year === null || lot.origin_year === undefined) ||
          typeof lot.source_reference !== "string" || !lot.source_reference.trim() ||
          ![null, undefined].includes(lot.client_id) && !UUID_RE.test(lot.client_id) ||
          !["pendente_conciliacao", "homologado", "rejeitado"].includes(lot.status) ||
          typeof lot.requires_analysis !== "boolean") {
        throw fail("CREDIT_REMOTE_INVALID", "Lote remoto inválido ou duplicado.");
      }
      if (lot.source_document_id !== null && lot.source_document_id !== undefined &&
          !UUID_RE.test(lot.source_document_id)) {
        throw fail("CREDIT_REMOTE_INVALID", "source_document_id do lote remoto inválido.");
      }
      if (lot.evidence_reference !== null && lot.evidence_reference !== undefined &&
          typeof lot.evidence_reference !== "string") {
        throw fail("CREDIT_REMOTE_INVALID", "evidence_reference do lote remoto inválido.");
      }
      if (lot.client_id !== null && lot.client_id !== undefined) {
        if (typeof lot.creation_reason !== "string" || !lot.creation_reason.trim() ||
            lot.creation_reason.length > 1000) {
          throw fail("CREDIT_REMOTE_INVALID", "Lote com client_id sem justificativa inicial válida.");
        }
      } else if (lot.creation_reason !== null && lot.creation_reason !== undefined &&
          (typeof lot.creation_reason !== "string" || lot.creation_reason.length > 1000)) {
        throw fail("CREDIT_REMOTE_INVALID", "creation_reason do lote remoto inválida.");
      }
      if (lot.notes !== null && lot.notes !== undefined && typeof lot.notes !== "string") {
        throw fail("CREDIT_REMOTE_INVALID", "notes do lote remoto inválido.");
      }
      if (lot.divergence !== null && lot.divergence !== undefined && typeof lot.divergence !== "string") {
        throw fail("CREDIT_REMOTE_INVALID", "divergence do lote remoto inválido.");
      }
      if (lot.status === "homologado" &&
          (lot.requires_analysis || typeof lot.evidence_reference !== "string" ||
           !lot.evidence_reference.trim() ||
           lot.source_kind === "relato_operador" &&
             lot.evidence_reference.trim().toLocaleLowerCase() === lot.source_reference.trim().toLocaleLowerCase())) {
        throw fail("CREDIT_REMOTE_INVALID", "Lote homologado sem evidência independente ou análise concluída.");
      }
      if (lot.status === "rejeitado" && lot.requires_analysis) {
        throw fail("CREDIT_REMOTE_INVALID", "Lote rejeitado ainda exige análise.");
      }
      const original = moneyCents(lot.original_amount, "original_amount", false);
      const createdAt = timestamp(lot.created_at, "created_at");
      const updatedAt = timestamp(lot.updated_at, "updated_at");
      lotsById.set(lot.id, {
        row: lot,
        original: original,
        createdAt: createdAt,
        updatedAt: updatedAt
      });
    }

    for (const balance of payload.balances) {
      if (!plain(balance) || balance.owner_id !== owner || !UUID_RE.test(balance.credit_id || "") ||
          balancesById.has(balance.credit_id)) {
        throw fail("CREDIT_REMOTE_INVALID", "Saldo remoto inválido ou duplicado.", 403);
      }
      if (!lotsById.has(balance.credit_id)) {
        throw fail("CREDIT_REMOTE_INVALID", "Saldo remoto sem lote correspondente.");
      }
      const amount = moneyCents(balance.original_amount, "balance.original_amount", false);
      const available = moneyCents(balance.balance, "balance.balance", true);
      if (amount !== lotsById.get(balance.credit_id).original ||
          !Number.isSafeInteger(balance.movement_count) || balance.movement_count < 1 ||
          typeof balance.has_original_entry !== "boolean" ||
          typeof balance.requires_analysis !== "boolean" ||
          balance.status !== lotsById.get(balance.credit_id).row.status ||
          balance.kind !== lotsById.get(balance.credit_id).row.kind ||
          balance.modality !== lotsById.get(balance.credit_id).row.modality ||
          balance.asset_category !== lotsById.get(balance.credit_id).row.asset_category ||
          balance.market !== lotsById.get(balance.credit_id).row.market ||
          balance.origin_year !== lotsById.get(balance.credit_id).row.origin_year ||
          balance.origin_month !== lotsById.get(balance.credit_id).row.origin_month ||
          balance.requires_analysis !== lotsById.get(balance.credit_id).row.requires_analysis) {
        throw fail("CREDIT_REMOTE_INVALID", "Saldo derivado não corresponde ao lote.");
      }
      balancesById.set(balance.credit_id, { row: balance, cents: available });
    }

    for (const movement of payload.movements) {
      validateOwnerRow(movement, owner, "credit_movements");
      if (!lotsById.has(movement.credit_id) ||
          !["inclusao", "ajuste"].includes(movement.kind) ||
          typeof movement.reason !== "string" || !movement.reason.trim()) {
        throw fail("CREDIT_REMOTE_UNSUPPORTED_MOVEMENT",
          "O ledger contém utilização/estorno ou movimento desconhecido; a integração com a simulação ainda não está homologada.", 503);
      }
      const deltaText = String(movement.delta);
      const deltaMatch = /^(-?)(0|[1-9]\d{0,15})(?:\.(\d{1,2}))?$/.exec(deltaText);
      if (!deltaMatch) throw fail("CREDIT_REMOTE_INVALID", "Valor de movimento remoto inválido.");
      const centsAbs = Number(deltaMatch[2]) * 100 +
        Number(((deltaMatch[3] || "") + "00").slice(0, 2));
      if (!Number.isSafeInteger(centsAbs) || centsAbs === 0) {
        throw fail("CREDIT_REMOTE_INVALID", "Valor de movimento remoto inválido.");
      }
      const delta = deltaMatch[1] === "-" ? -centsAbs : centsAbs;
      date(movement.occurred_on, "occurred_on");
      let competenceMonth = null;
      if (movement.competence_month !== null && movement.competence_month !== undefined) {
        date(movement.competence_month, "competence_month");
        if (movement.competence_month.slice(8, 10) !== "01") {
          throw fail("CREDIT_REMOTE_INVALID", "competence_month deve ser o primeiro dia do mês.");
        }
        competenceMonth = movement.competence_month.slice(0, 7);
      }
      timestamp(movement.created_at, "movement.created_at");
      if (movement.created_by !== null && movement.created_by !== undefined &&
          !UUID_RE.test(movement.created_by)) {
        throw fail("CREDIT_REMOTE_INVALID", "created_by do movimento remoto inválido.");
      }
      if (movement.document_id !== null && movement.document_id !== undefined &&
          !UUID_RE.test(movement.document_id)) {
        throw fail("CREDIT_REMOTE_INVALID", "document_id do movimento remoto inválido.");
      }
      if (movementsById.has(movement.id)) throw fail("CREDIT_REMOTE_INVALID", "Movimento duplicado.");
      movementsById.set(movement.id, { row: movement, cents: delta, competenceMonth: competenceMonth });
    }

    const movementsByLot = new Map();
    for (const item of movementsById.values()) {
      const id = item.row.credit_id;
      if (!movementsByLot.has(id)) movementsByLot.set(id, []);
      movementsByLot.get(id).push(item);
    }

    const lots = [];
    for (const [id, meta] of lotsById.entries()) {
      const balance = balancesById.get(id);
      const movements = movementsByLot.get(id) || [];
      const inclusions = movements.filter(function (m) { return m.row.kind === "inclusao"; });
      if (!balance || !balance.row.has_original_entry ||
          movements.length !== balance.row.movement_count ||
          inclusions.length !== 1 || inclusions[0].cents !== meta.original) {
        throw fail("CREDIT_REMOTE_INVALID", "Lote sem exatamente um movimento inicial íntegro.");
      }
      const computed = movements.reduce(function (sum, item) { return sum + item.cents; }, 0);
      if (computed !== balance.cents || balance.cents > meta.original) {
        throw fail("CREDIT_REMOTE_INVALID", "Saldo remoto diverge da soma dos movimentos ou excede o valor original.");
      }
      const row = meta.row;
      lots.push({
        id: id,
        client_id: row.client_id || null,
        kind: row.kind,
        modality: row.modality,
        origin_year: row.origin_year === undefined ? null : row.origin_year,
        origin_month: row.origin_month === undefined ? null : row.origin_month,
        valor_original: meta.original,
        valor_ja_compensado: meta.original - balance.cents,
        evidencias: row.evidence_reference ? [row.evidence_reference] : [],
        evidence_reference: row.evidence_reference || "",
        status: row.status,
        homologacao: null,
        movimentos: movements.map(function (item) {
          return {
            id: item.row.id,
            kind: item.row.kind,
            delta: item.cents,
            occurred_on: item.row.occurred_on,
            competence_month: item.competenceMonth,
            reason: item.row.reason,
            created_at: item.row.created_at,
            actor: item.row.created_by || "operador",
            document_id: item.row.document_id || null
          };
        }).sort(function (a, b) {
          return a.occurred_on.localeCompare(b.occurred_on) || a.id.localeCompare(b.id);
        }),
        source_kind: row.source_kind,
        source_reference: row.source_reference,
        creation_reason: row.creation_reason || "",
        source_document_id: row.source_document_id || null,
        divergence: row.divergence || "",
        notes: row.notes || "",
        created_at: meta.createdAt,
        remote_updated_at: meta.updatedAt,
        asset_category: row.asset_category,
        market: row.market,
        requires_analysis: row.requires_analysis,
        saldo_remoto: balance.cents
      });
    }
    return {
      lots: lots.sort(function (a, b) {
        return (a.origin_year || 0) - (b.origin_year || 0) ||
          a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id);
      }),
      movements: payload.movements.length,
      balances: payload.balances.length
    };
  }

  function reconcileLocalCandidates(localLots, remoteLots) {
    if (!Array.isArray(localLots) || !Array.isArray(remoteLots)) {
      throw fail("CREDIT_LOCAL_INVALID", "Lista local/remota de créditos inválida.", 409);
    }
    const usedLocal = new Set();
    const usedRemote = new Set();
    const matches = [];
    const remoteById = new Map(remoteLots.map(function (lot, index) { return [lot.id, index]; }));

    localLots.forEach(function (local, index) {
      if (!plain(local)) return;
      const remoteIndex = remoteById.get(local.id);
      if (remoteIndex === undefined) return;
      const remote = remoteLots[remoteIndex];
      if (Number(local.valor_original) !== remote.valor_original ||
          Number(local.origin_year || 0) !== Number(remote.origin_year || 0) ||
          (local.kind || "prejuizo") !== remote.kind ||
          (local.modality || "day_trade") !== remote.modality) {
        throw fail("CREDIT_LOCAL_REMOTE_CONFLICT", "Lote local e remoto com mesmo ID possuem conteúdos divergentes.", 409);
      }
      usedLocal.add(index);
      usedRemote.add(remoteIndex);
      matches.push({ local: index, remote: remoteIndex, criterion: "id" });
    });

    function key(lot) {
      // Sem categoria, mercado e referência de origem, a semelhança de valor
      // não é identidade suficiente para mesclar um crédito financeiro.
      if (!plain(lot) ||
          typeof lot.asset_category !== "string" || !lot.asset_category ||
          typeof lot.market !== "string" || !lot.market ||
          typeof lot.source_reference !== "string" || !lot.source_reference.trim() ||
          !Number.isInteger(lot.origin_year) ||
          !Number.isSafeInteger(Number(lot.valor_original)) ||
          !Number.isSafeInteger(Number(lot.valor_ja_compensado || 0))) return null;
      return [
        lot.kind || "prejuizo",
        lot.modality || "day_trade",
        String(lot.origin_year),
        lot.origin_month === null || lot.origin_month === undefined ? "" : String(lot.origin_month),
        lot.asset_category,
        lot.market,
        lot.source_kind || "",
        lot.source_reference.trim(),
        String(Number(lot.valor_original)),
        String(Number(lot.valor_ja_compensado || 0))
      ].join("|");
    }
    const locals = new Map();
    const remotes = new Map();
    localLots.forEach(function (lot, index) {
      if (usedLocal.has(index) || !plain(lot)) return;
      const k = key(lot);
      if (k === null) return;
      if (!locals.has(k)) locals.set(k, []);
      locals.get(k).push(index);
    });
    remoteLots.forEach(function (lot, index) {
      if (usedRemote.has(index)) return;
      const k = key(lot);
      if (k === null) return;
      if (!remotes.has(k)) remotes.set(k, []);
      remotes.get(k).push(index);
    });
    for (const [k, li] of locals.entries()) {
      const ri = remotes.get(k) || [];
      if (li.length === 1 && ri.length === 1) {
        usedLocal.add(li[0]);
        usedRemote.add(ri[0]);
        matches.push({ local: li[0], remote: ri[0], criterion: "business" });
      }
    }
    const pending = localLots.filter(function (_lot, index) { return !usedLocal.has(index); });
    return {
      lots: remoteLots.slice(),
      pending: pending,
      matches: matches
    };
  }

  return Object.freeze({
    mapRemote: mapRemote,
    reconcileLocalCandidates: reconcileLocalCandidates
  });
});

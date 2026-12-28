import test from "node:test";
import assert from "node:assert/strict";
import FiscalApuracaoMensal from "../site-fiscal/fiscal-apuracao-mensal.js";

function stockTrade(id, date, side, qty, gross, fees, modality = "comum") {
  return {
    id,
    mode: "acoes_a_vista",
    taxModality: modality,
    side,
    ticker: "PETR4",
    instrumentId: "instrument-petr4",
    institutionId: "broker-clear",
    tradeDate: date,
    executedAt: date + (side === "compra" ? "T10:00:00-03:00" : "T15:00:00-03:00"),
    quantity: qty,
    grossValueCents: gross,
    taxFeesCents: fees,
    assetCategory: "acao",
    market: "a_vista"
  };
}

function futureNote(month, resultNetCents, irrfCents = 0, extra = {}) {
  return {
    id: "futures-" + month,
    modo: "day_trade_futuros",
    data_pregao: month + "-15",
    total_liquido: resultNetCents,
    irrfDayTradeCents: irrfCents,
    irrfNetTreatment: "ja_deduzido",
    linhas: [{ tax_modality: "day_trade" }],
    ...extra
  };
}

function retainedIRRF(month, modality, amount) {
  return {
    month,
    taxModality: modality,
    readStatus: "identificado",
    validationStatus: "confirmado",
    netTreatment: "separado",
    withheldValueCents: amount
  };
}

test("ações comuns usam custo médio ponderado, compras anteriores e despesas por linha", () => {
  const trades = [
    stockTrade("b1", "2026-01-02", "compra", 1000, 1000000, 100),
    stockTrade("b2", "2026-02-02", "compra", 1000, 925000, 100),
    stockTrade("s1", "2026-03-02", "venda", 2000, 2150000, 100)
  ];
  const result = FiscalApuracaoMensal.calcular({
    month: "2026-03",
    startMonth: "2026-01",
    notes: [],
    trades,
    openingPositions: []
  });
  assert.equal(result.common.commonResultCents, 224700);
  assert.equal(result.common.commonSalesSharesCents, 2150000);
  assert.equal(result.common.commonTaxableBaseCents, 224700);
  assert.equal(result.common.commonTaxCents, 33705);
  assert.equal(result.totalDarfCents, 33705);
  assert.equal(result.endingCommonPositions[0].quantity, 0);
  assert.equal(result.endingCommonPositions[0].costBasisCents, 0);
});

test("venda de posição anterior só calcula com custo inicial informado", () => {
  const trade = stockTrade("s1", "2026-01-10", "venda", 100, 150000, 100);
  assert.throws(() => FiscalApuracaoMensal.calcular({
    month: "2026-01",
    notes: [],
    trades: [trade],
    openingPositions: []
  }), { code: "ESTOQUE_INSUFICIENTE" });

  const result = FiscalApuracaoMensal.calcular({
    month: "2026-01",
    notes: [],
    trades: [trade],
    openingPositions: [{
      ticker: "PETR4",
      instrumentId: "instrument-petr4",
      quantity: 100,
      costBasisCents: 100000
    }]
  });
  assert.equal(result.common.commonResultCents, 49900);
});

test("day trade em ações é pareado por ativo, dia e instituição e calcula 20%", () => {
  const trades = [
    stockTrade("buy", "2026-01-15", "compra", 100, 100000, 100, "day_trade"),
    stockTrade("sell", "2026-01-15", "venda", 100, 110000, 100, "day_trade")
  ];
  const result = FiscalApuracaoMensal.calcular({
    month: "2026-01",
    notes: [],
    trades,
    openingPositions: [],
    irrfRecords: [retainedIRRF("2026-01", "day_trade", 100)]
  });
  assert.equal(result.dayTrade.dayTradeResultCents, 9800);
  assert.equal(result.dayTrade.dayTradeTaxableBaseCents, 9800);
  assert.equal(result.dayTrade.dayTradeTaxCents, 1860);
  assert.equal(result.dayTrade.dayTradeIRRFUsedCents, 100);
  assert.equal(result.totalDarfCents, 1860);
});

test("futuros reconstrói resultado antes do IRRF sem ratear o líquido da nota", () => {
  const result = FiscalApuracaoMensal.calcular({
    month: "2026-01",
    notes: [futureNote("2026-01", 10000, 100)],
    trades: [],
    openingPositions: [],
    irrfRecords: [retainedIRRF("2026-01", "day_trade", 100)]
  });
  assert.equal(result.dayTrade.dayTradeResultCents, 10100);
  assert.equal(result.dayTrade.dayTradeTaxBeforeIRRFCents, 2020);
  assert.equal(result.dayTrade.dayTradeTaxCents, 1920);
  assert.equal(result.dayTrade.dayTradeIRRFUsedCents, 100);
  assert.equal(result.totalDarfCents, 1920);
});

test("prejuízos comuns e Day Trade permanecem segregados e são compensados separadamente", () => {
  const trades = [
    stockTrade("b1", "2026-01-02", "compra", 1000, 1000000, 100),
    stockTrade("b2", "2026-01-03", "compra", 1000, 925000, 100),
    stockTrade("s1", "2026-01-04", "venda", 2000, 2150000, 100)
  ];
  const result = FiscalApuracaoMensal.calcular({
    month: "2026-01",
    notes: [futureNote("2026-01", 100000, 0)],
    trades,
    openingPositions: [],
    openingCommonLossCents: 50000,
    openingDayTradeLossCents: 70000
  });
  assert.equal(result.common.commonTaxableBaseCents, 174700);
  assert.equal(result.dayTrade.dayTradeTaxableBaseCents, 30000);
  assert.equal(result.common.commonLossEndCents, 0);
  assert.equal(result.dayTrade.dayTradeLossEndCents, 0);
  assert.equal(result.totalDarfCents, 32205);
});

test("isenção de ações é aplicada apenas quando alienações do mês não excedem R$ 20 mil", () => {
  const trades = [
    stockTrade("b1", "2026-01-02", "compra", 100, 100000, 0),
    stockTrade("s1", "2026-01-03", "venda", 100, 150000, 0)
  ];
  const result = FiscalApuracaoMensal.calcular({
    month: "2026-01",
    notes: [],
    trades,
    openingPositions: []
  });
  assert.equal(result.common.exemptShares, true);
  assert.equal(result.common.commonResultCents, 50000);
  assert.equal(result.common.commonTaxableBaseCents, 0);
  assert.equal(result.totalDarfCents, 0);
});

test("IRRF comum e Day Trade são usados apenas na modalidade correspondente", () => {
  const result = FiscalApuracaoMensal.calcular({
    month: "2026-01",
    notes: [futureNote("2026-01", 100000, 0)],
    trades: [
      stockTrade("b1", "2026-01-02", "compra", 1000, 1000000, 0),
      stockTrade("s1", "2026-01-03", "venda", 1000, 2500000, 0)
    ],
    openingPositions: [],
    irrfRecords: [
      retainedIRRF("2026-01", "comum", 1000),
      retainedIRRF("2026-01", "day_trade", 500)
    ]
  });
  assert.equal(result.common.commonIRRFUsedCents, 1000);
  assert.equal(result.dayTrade.dayTradeIRRFUsedCents, 500);
  assert.equal(result.totalDarfCents, 243500);
});

test("DARF inferior a R$ 10 acumula até atingir o mínimo", () => {
  const result = FiscalApuracaoMensal.calcular({
    month: "2026-02",
    startMonth: "2026-01",
    notes: [
      futureNote("2026-01", 3000, 0),
      futureNote("2026-02", 3000, 0)
    ],
    trades: [],
    openingPositions: []
  });
  assert.equal(result.monthly[0].darfCents, 0);
  assert.equal(result.monthly[0].darfCarryCents, 600);
  assert.equal(result.monthly[1].darfCents, 1200);
  assert.equal(result.monthly[1].darfCarryCents, 0);
});

test("classificação ausente, custos de escopo não suportado e IRRF não confirmado bloqueiam a apuração", () => {
  const unclassified = stockTrade("x", "2026-01-02", "compra", 1, 100, 0);
  unclassified.taxModality = "nao_classificado";
  assert.throws(() => FiscalApuracaoMensal.calcular({
    month: "2026-01", notes: [], trades: [unclassified], openingPositions: []
  }), { code: "MODALIDADE_PENDENTE" });

  const etf = stockTrade("etf", "2026-01-02", "compra", 1, 100, 0);
  etf.assetCategory = "etf";
  assert.throws(() => FiscalApuracaoMensal.calcular({
    month: "2026-01", notes: [], trades: [etf], openingPositions: []
  }), { code: "MERCADO_NAO_SUPORTADO" });

  assert.throws(() => FiscalApuracaoMensal.calcular({
    month: "2026-01",
    notes: [futureNote("2026-01", 1000)],
    trades: [],
    openingPositions: [],
    irrfRecords: [{
      month: "2026-01", taxModality: "day_trade", readStatus: "identificado",
      validationStatus: "pendente", netTreatment: "separado", withheldValueCents: 10
    }]
  }), { code: "IRRF_PENDENTE" });
});

test("Day Trade de competência anterior ao início do ano não é repareado", () => {
  const historical = stockTrade("old-buy", "2025-12-10", "compra", 100, 100000, 0, "day_trade");
  const result = FiscalApuracaoMensal.calcular({
    month: "2026-01",
    startMonth: "2026-01",
    notes: [],
    trades: [historical],
    openingPositions: []
  });
  assert.equal(result.dayTrade.dayTradeResultCents, 0);
});

test("IRRF já deduzido continua como crédito e o saldo remanescente de dezembro é separado", () => {
  const trades = [
    stockTrade("buy", "2026-12-01", "compra", 2500, 2000000, 0),
    stockTrade("sell", "2026-12-02", "venda", 2500, 2500000, 0)
  ];
  const result = FiscalApuracaoMensal.calcular({
    month: "2026-12",
    startMonth: "2026-01",
    notes: [futureNote("2026-12", 10000, 3000)],
    trades,
    openingPositions: [],
    irrfRecords: [
      retainedIRRF("2026-12", "comum", 100000),
      retainedIRRF("2026-12", "day_trade", 3000)
    ].map((item) => ({ ...item, netTreatment: "ja_deduzido" }))
  });
  assert.equal(result.common.commonTaxBeforeIRRFCents, 75000);
  assert.equal(result.common.commonIRRFUsedCents, 75000);
  assert.equal(result.common.commonIRRFRefundableCents, 25000);
  assert.equal(result.dayTrade.dayTradeTaxBeforeIRRFCents, 2600);
  assert.equal(result.dayTrade.dayTradeIRRFUsedCents, 2600);
  assert.equal(result.dayTrade.dayTradeIRRFRefundableCents, 400);
  assert.equal(result.totalDarfCents, 0);
});

function swingTrade(id, date, side, qty, gross, fees, extra = {}) {
  return Object.assign(
    stockTrade(id, date, side, qty, gross, fees, extra.modality || "comum"),
    {
      operationalStrategy: "swing_trade",
      accountId: "conta-1",
      instrumentId: "instrument-petr4",
      ticker: "PETR4",
      institutionId: "broker-clear",
      assetCategory: "acao",
      market: "a_vista"
    },
    extra
  );
}

test("Swing: vendas do mês e resultado anual usam só ações comuns Swing, com custos e sem DT/futuros/outras", () => {
  const trades = [
    swingTrade("b-2025", "2025-11-10", "compra", 100, 100000, 100),
    swingTrade("b-jan", "2026-01-05", "compra", 100, 200000, 200),
    swingTrade("s-jan", "2026-01-10", "venda", 100, 250000, 250),
    swingTrade("b-fev", "2026-02-10", "compra", 100, 100000, 0),
    swingTrade("s-fev", "2026-02-11", "venda", 100, 150000, 150),
    swingTrade("s-nov", "2026-11-20", "venda", 50, 80000, 0),
    swingTrade("s-dez", "2026-12-05", "venda", 25, 40000, 40),
    // Day Trade de ações com a mesma estratégia não entra no Swing.
    swingTrade("dt-buy", "2026-12-06", "compra", 100, 100000, 0, { modality: "day_trade" }),
    swingTrade("dt-sell", "2026-12-06", "venda", 100, 120000, 0, { modality: "day_trade" }),
    // Estratégia "outra" não é presumida como Swing.
    swingTrade("outra-buy", "2026-12-07", "compra", 10, 10000, 0, {
      operationalStrategy: "outra", ticker: "VALE3",
      instrumentId: "instrument-vale3", assetCategory: "acao"
    }),
    swingTrade("outra-sell", "2026-12-08", "venda", 10, 20000, 0, {
      operationalStrategy: "outra", ticker: "VALE3",
      instrumentId: "instrument-vale3", assetCategory: "acao"
    })
  ];
  const result = FiscalApuracaoMensal.calcular({
    month: "2026-12",
    startMonth: "2026-01",
    notes: [
      futureNote("2026-12", 500000, 0),
      {
        id: "nota-acoes-nao-duplica",
        modo: "acoes_a_vista",
        data_pregao: "2026-12-05",
        total_liquido: 4000000,
        linhas: [{ tax_modality: "comum", operational_strategy: "swing_trade" }]
      }
    ],
    trades,
    openingPositions: []
  });
  assert.equal(result.swing.status, "calculada");
  assert.equal(result.swing.pendingCount, 0);
  assert.equal(result.swing.targetMonthSalesSharesCents, 40000);
  assert.equal(result.swing.salesSharesByMonth["2026-11"], 80000);
  assert.equal(result.swing.salesSharesByMonth["2026-12"], 40000);
  assert.equal(result.swing.resultByMonth["2026-01"], 99600);
  assert.equal(result.swing.resultByMonth["2026-02"], 24775);
  assert.equal(result.swing.resultByMonth["2026-11"], 17462);
  assert.equal(result.swing.resultByMonth["2026-12"], 8691);
  assert.equal(result.swing.targetYearResultCents, 150528);
  assert.equal(result.swingTargetYear !== undefined, false);
  assert.equal(result.common.swingSalesSharesCents, 40000);
  assert.equal(result.common.swingResultCents, 8691);
  assert.equal(result.monthly.find((m) => m.month === "2026-12").swingResultCents, 8691);
  const petr = result.endingCommonPositions.find((p) => p.instrumentId === "instrument-petr4");
  assert.equal(petr.quantity, 25);
  assert.equal(petr.costBasisCents, 31268);
});

test("Swing: compras de anos anteriores, custo médio ponderado, vendas parciais e custos de compra/venda", () => {
  const trades = [
    swingTrade("b1", "2024-05-10", "compra", 100, 100000, 1000),
    swingTrade("b2", "2025-06-10", "compra", 100, 200000, 2000),
    swingTrade("s1", "2026-01-15", "venda", 50, 150000, 1500),
    swingTrade("s2", "2026-02-15", "venda", 100, 300000, 3000)
  ];
  const jan = FiscalApuracaoMensal.calcular({
    month: "2026-01", startMonth: "2026-01", notes: [], trades, openingPositions: []
  });
  assert.equal(jan.swing.salesSharesByMonth["2026-01"], 150000);
  assert.equal(jan.swing.resultByMonth["2026-01"], 72750);
  assert.equal(jan.endingCommonPositions[0].quantity, 150);
  assert.equal(jan.endingCommonPositions[0].costBasisCents, 227250);

  const fev = FiscalApuracaoMensal.calcular({
    month: "2026-02", startMonth: "2026-01", notes: [], trades, openingPositions: []
  });
  assert.equal(fev.swing.salesSharesByMonth["2026-02"], 300000);
  assert.equal(fev.swing.resultByMonth["2026-02"], 145500);
  assert.equal(fev.swing.targetYearResultCents, 72750 + 145500);
  assert.equal(fev.endingCommonPositions[0].quantity, 50);
  assert.equal(fev.endingCommonPositions[0].costBasisCents, 75750);
});

test("Swing: posição e custo são separados por corretora, conta e instrumento", () => {
  const trades = [
    swingTrade("a1-b", "2026-01-02", "compra", 100, 100000, 0, { institutionId: "broker-a", accountId: "conta-a" }),
    swingTrade("a1-s", "2026-01-03", "venda", 100, 200000, 0, { institutionId: "broker-a", accountId: "conta-a" }),
    swingTrade("a2-b", "2026-01-02", "compra", 100, 300000, 0, { institutionId: "broker-a", accountId: "conta-b" }),
    swingTrade("a2-s", "2026-01-03", "venda", 100, 350000, 0, { institutionId: "broker-a", accountId: "conta-b" }),
    swingTrade("b1-b", "2026-01-02", "compra", 100, 400000, 0, { institutionId: "broker-b", accountId: "conta-a" }),
    swingTrade("b1-s", "2026-01-03", "venda", 100, 450000, 0, { institutionId: "broker-b", accountId: "conta-a" })
  ];
  const result = FiscalApuracaoMensal.calcular({
    month: "2026-01", notes: [], trades, openingPositions: []
  });
  assert.equal(result.swing.resultByMonth["2026-01"], 100000 + 50000 + 50000);
  assert.equal(result.endingCommonPositions.every((p) => p.quantity === 0), true);

  const outroInstrumento = swingTrade("i-b", "2026-01-02", "compra", 100, 100000, 0, {
    instrumentId: "instrument-petr4-b", ticker: "PETR4"
  });
  const vendaSemEstoqueMesmoTicker = swingTrade("i-s", "2026-01-03", "venda", 100, 200000, 0, {
    instrumentId: "instrument-petr4", ticker: "PETR4"
  });
  assert.throws(() => FiscalApuracaoMensal.calcular({
    month: "2026-01", notes: [], trades: [outroInstrumento, vendaSemEstoqueMesmoTicker], openingPositions: []
  }), { code: "ESTOQUE_INSUFICIENTE" });
});

test("Swing: bloqueia venda sem estoque/custo inicial e aceita posição inicial explícita", () => {
  const venda = swingTrade("s1", "2026-01-10", "venda", 100, 150000, 100);
  assert.throws(() => FiscalApuracaoMensal.calcular({
    month: "2026-01", notes: [], trades: [venda], openingPositions: []
  }), { code: "ESTOQUE_INSUFICIENTE" });

  const result = FiscalApuracaoMensal.calcular({
    month: "2026-01", notes: [], trades: [venda],
    openingPositions: [{
      ticker: "PETR4", instrumentId: "instrument-petr4",
      institutionId: "broker-clear", accountId: "conta-1",
      quantity: 100, costBasisCents: 100000
    }]
  });
  assert.equal(result.swing.resultByMonth["2026-01"], 49900);
  assert.equal(result.swing.targetYearResultCents, 49900);
});

test("Swing: classificação operacional ausente marca pendência sem presumir Swing; estratégia inválida bloqueia", () => {
  const trades = [
    swingTrade("b", "2026-01-02", "compra", 100, 100000, 0, { operationalStrategy: "nao_informada" }),
    swingTrade("s", "2026-01-03", "venda", 100, 150000, 0)
  ];
  const result = FiscalApuracaoMensal.calcular({
    month: "2026-01", notes: [], trades, openingPositions: []
  });
  assert.equal(result.swing.status, "pendente");
  assert.equal(result.swing.pendingCount, 1);
  assert.equal(result.swing.pending[0].reason, "classificacao_operacional_nao_informada");
  assert.equal(result.swing.targetYearResultCents, 50000);
  assert.equal(result.common.commonResultCents, 50000);

  const semEstrategia = swingTrade("x", "2026-01-02", "compra", 1, 100, 0);
  delete semEstrategia.operationalStrategy;
  const pendente = FiscalApuracaoMensal.calcular({
    month: "2026-01", notes: [], trades: [semEstrategia], openingPositions: []
  });
  assert.equal(pendente.swing.status, "pendente");
  assert.equal(pendente.swing.pendingCount, 1);

  assert.throws(() => FiscalApuracaoMensal.calcular({
    month: "2026-01", notes: [], trades: [
      swingTrade("invalida", "2026-01-02", "compra", 1, 100, 0, { operationalStrategy: "inventada" })
    ], openingPositions: []
  }), { code: "CLASSIFICACAO_INVALIDA" });
});

test("Swing: sem dupla contagem entre mês, ano e nota de ações; mês seguinte não repete o resultado", () => {
  const trades = [
    swingTrade("b", "2026-12-01", "compra", 100, 100000, 0),
    swingTrade("s", "2026-12-02", "venda", 100, 200000, 0)
  ];
  const dez = FiscalApuracaoMensal.calcular({
    month: "2026-12", startMonth: "2026-01", notes: [], trades, openingPositions: []
  });
  assert.equal(dez.swing.targetMonthSalesSharesCents, 200000);
  assert.equal(dez.swing.targetYearResultCents, 100000);
  assert.equal(dez.swing.resultByMonth["2026-12"], 100000);
  assert.equal(Object.values(dez.swing.salesSharesByMonth).reduce((a, b) => a + b, 0), 200000);
  assert.equal(Object.values(dez.swing.resultByMonth).reduce((a, b) => a + b, 0), 100000);

  const jan = FiscalApuracaoMensal.calcular({
    month: "2027-01", startMonth: "2026-01", notes: [], trades, openingPositions: []
  });
  assert.equal(jan.swing.targetMonthSalesSharesCents, 0);
  assert.equal(jan.swing.targetYearResultCents, 0);
  assert.equal(jan.swing.salesSharesByMonth["2027-01"], undefined);
  assert.equal(jan.swing.resultByMonth["2027-01"], undefined);
});

test("competência atual no fuso São Paulo vira mês/ano corretamente na virada", () => {
  assert.deepEqual(
    FiscalApuracaoMensal.competenciaAtualSaoPaulo(new Date("2027-01-01T02:30:00.000Z")),
    { month: "2026-12", year: "2026" }
  );
  assert.deepEqual(
    FiscalApuracaoMensal.competenciaAtualSaoPaulo(new Date("2027-01-01T03:00:00.000Z")),
    { month: "2027-01", year: "2027" }
  );
  assert.deepEqual(
    FiscalApuracaoMensal.competenciaAtualSaoPaulo(new Date("2026-12-01T02:30:00.000Z")),
    { month: "2026-11", year: "2026" }
  );
  assert.deepEqual(
    FiscalApuracaoMensal.competenciaAtualSaoPaulo(new Date("2026-12-31T23:59:59-03:00")),
    { month: "2026-12", year: "2026" }
  );
});

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { parse, classifyProfitTrend } = require("../site-fiscal/sinais-valuation-file.js");

const payload = {
  schema_version: 1,
  source: "Lummios",
  generated_at: "2026-12-26T18:00:00.000Z",
  tickers: [
    {
      ticker: "petr4",
      pl_current: 4.2,
      roe_current: 27.73,
      current_period: "Q3-2026",
      current_reference_date: "2026-09-30",
      profit_history: [
        { year: 2023, net_income: 100, period: "2023" },
        { year: 2024, net_income: 120, period: "2024" },
        { year: 2025, net_income: 150, period: "2025" }
      ],
      pl_min: 2.1,
      min_period: "Q1-2011",
      pl_max: 18.5,
      max_period: "Q4-2020",
      error: null
    },
    {
      ticker: "VALE3",
      pl_current: null,
      roe_current: null,
      current_period: "Q3-2026",
      current_reference_date: "2026-09-30",
      pl_min: null,
      min_period: null,
      pl_max: null,
      max_period: null,
      error: "Sem lucro positivo"
    }
  ]
};

test("valida e normaliza os múltiplos Lummios", () => {
  const result = parse(JSON.stringify(payload));
  assert.equal(result.byTicker.get("PETR4").current, 4.2);
  assert.equal(result.byTicker.get("PETR4").roe, 27.73);
  assert.equal(result.byTicker.get("PETR4").minimum, 2.1);
  assert.equal(result.byTicker.get("PETR4").maximum, 18.5);
  assert.equal(result.byTicker.get("PETR4").maximumPeriod, "Q4-2020");
  assert.deepEqual(result.byTicker.get("PETR4").profitHistory.map(row => row.year), [2023, 2024, 2025]);
  assert.equal(result.byTicker.get("PETR4").profitTrend.label, "Ascendente");
  assert.equal(result.byTicker.get("VALE3").current, null);
  assert.equal(result.byTicker.get("VALE3").roe, null);
});

test("mantém compatibilidade com JSON anterior sem campo ROE", () => {
  const legacy = JSON.parse(JSON.stringify(payload));
  delete legacy.tickers[0].roe_current;
  delete legacy.tickers[1].roe_current;
  const result = parse(JSON.stringify(legacy));
  assert.equal(result.byTicker.get("PETR4").current, 4.2);
  assert.equal(result.byTicker.get("PETR4").roe, null);
});

test("preserva ROE zero e negativo e rejeita valores não finitos", () => {
  const source = { ...payload, tickers: [
    { ticker: "ABEV3", pl_current: 8, roe_current: 0 },
    { ticker: "ITUB4", pl_current: 9, roe_current: -3.5 }
  ] };
  const result = parse(JSON.stringify(source));
  assert.equal(result.byTicker.get("ABEV3").roe, 0);
  assert.equal(result.byTicker.get("ITUB4").roe, -3.5);
  assert.throws(() => parse(JSON.stringify({
    ...payload,
    tickers: [{ ticker: "ABEV3", roe_current: "15%" }]
  })), /ROE atual deve ser número finito/);
});

test("recusa schema ou fonte incompatível", () => {
  assert.throws(() => parse(JSON.stringify({ ...payload, schema_version: 2 })), /incompatível/);
  assert.throws(() => parse(JSON.stringify({ ...payload, source: "outra" })), /incompatível/);
});

test("recusa ticker duplicado, ticker inválido e extremos invertidos", () => {
  assert.throws(() => parse(JSON.stringify({ ...payload, tickers: [payload.tickers[0], payload.tickers[0]] })), /duplicado/);
  assert.throws(() => parse(JSON.stringify({ ...payload, tickers: [{ ticker: "PETR4;DROP" }] })), /inválido/);
  assert.throws(() => parse(JSON.stringify({ ...payload, tickers: [{ ticker: "ABEV3", pl_min: 20, pl_max: 5 }] })), /mínimo maior/);
});


test("classifica queda consistente do lucro", () => {
  const result = classifyProfitTrend([
    { year: 2023, netIncome: 150 },
    { year: 2024, netIncome: 120 },
    { year: 2025, netIncome: 100 }
  ]);
  assert.equal(result.label, "Descendente");
});

test("reconhece redução de prejuízo como evolução ascendente do resultado", () => {
  const result = classifyProfitTrend([
    { year: 2023, netIncome: -100 },
    { year: 2024, netIncome: -80 },
    { year: 2025, netIncome: -60 }
  ]);
  assert.equal(result.label, "Ascendente");
});

test("classifica como estável quando as duas variações ficam dentro de 3%", () => {
  const result = classifyProfitTrend([
    { year: 2023, netIncome: 1000 },
    { year: 2024, netIncome: 1010 },
    { year: 2025, netIncome: 1020 }
  ]);
  assert.equal(result.label, "Estável");
});

test("não força tendência quando as variações anuais apontam em direções diferentes", () => {
  const result = classifyProfitTrend([
    { year: 2023, netIncome: 100 },
    { year: 2024, netIncome: 120 },
    { year: 2025, netIncome: 110 }
  ]);
  assert.equal(result.label, "Indefinida");
});

test("exige três exercícios consecutivos e mantém compatibilidade com arquivos legados", () => {
  assert.equal(classifyProfitTrend([
    { year: 2023, netIncome: 100 },
    { year: 2024, netIncome: 120 }
  ]).label, "Indefinida");
  assert.equal(classifyProfitTrend([
    { year: 2022, netIncome: 100 },
    { year: 2023, netIncome: 120 },
    { year: 2025, netIncome: 150 }
  ]).label, "Indefinida");
  const legacy = JSON.parse(JSON.stringify(payload));
  delete legacy.tickers[0].profit_history;
  delete legacy.tickers[1].profit_history;
  const result = parse(JSON.stringify(legacy));
  assert.deepEqual(result.byTicker.get("PETR4").profitHistory, []);
  assert.equal(result.byTicker.get("PETR4").profitTrend.label, "Indefinida");
});

test("recusa anos duplicados no histórico de lucro", () => {
  const source = { ...payload, tickers: [{
    ticker: "ABEV3",
    profit_history: [
      { year: 2024, net_income: 100 },
      { year: 2024, net_income: 120 }
    ]
  }] };
  assert.throws(() => parse(JSON.stringify(source)), /Ano duplicado/);
});

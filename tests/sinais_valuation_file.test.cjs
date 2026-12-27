const assert = require("node:assert/strict");
const { test } = require("node:test");
const { parse } = require("../site-fiscal/sinais-valuation-file.js");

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

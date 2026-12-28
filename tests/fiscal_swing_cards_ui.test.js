"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const FiscalApuracaoMensal = require("../site-fiscal/fiscal-apuracao-mensal.js");
const FiscalNotaClassificacao = require("../site-fiscal/fiscal-nota-classificacao.js");

const INDEX = path.resolve(__dirname, "..", "site-fiscal", "index.html");

function extrairScriptPrincipal(html) {
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  return scripts[scripts.length - 1];
}

function criarElemento(tag = "div") {
  const filhos = [];
  return {
    tagName: tag,
    value: "",
    textContent: "",
    innerHTML: "",
    hidden: false,
    disabled: false,
    dataset: {},
    style: {},
    className: "",
    children: filhos,
    appendChild(child) { filhos.push(child); return child; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    getAttribute() { return null; },
    setAttribute() {},
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    getBoundingClientRect() { return { width: 100, height: 20, top: 0, left: 0 }; },
    getClientRects() { return [{ width: 100, height: 20 }]; },
    click() {}
  };
}

function criarDocumento() {
  const elementos = new Map();
  const obter = (id) => {
    if (!elementos.has(id)) elementos.set(id, criarElemento());
    return elementos.get(id);
  };
  return {
    baseURI: "file:///site-fiscal/index.html",
    getElementById: obter,
    querySelector() { return null; },
    querySelectorAll() { return []; },
    createElement: criarElemento,
    addEventListener() {},
    write() {}
  };
}

function criarContexto(fixedNow) {
  const documento = criarDocumento();
  const armazenamento = new Map();
  const localStorage = {
    get length() { return armazenamento.size; },
    key(i) { return Array.from(armazenamento.keys())[i] ?? null; },
    getItem(k) { return armazenamento.has(k) ? armazenamento.get(k) : null; },
    setItem(k, v) { armazenamento.set(k, String(v)); },
    removeItem(k) { armazenamento.delete(k); }
  };
  const FixedDate = class extends Date {
    constructor(...args) {
      if (args.length === 0) super(fixedNow || "2026-12-15T15:00:00.000Z");
      else super(...args);
    }
    static now() { return this === FixedDate ? new Date(fixedNow || "2026-12-15T15:00:00.000Z").getTime() : Date.now(); }
  };
  const contexto = {
    console,
    FiscalNotaClassificacao,
    document: documento,
    FiscalAuth: {
      getUserId() { return "owner-teste"; },
      isAuthenticated() { return true; }
    },
    localStorage,
    Blob: class {},
    FileReader: class {},
    URL: { createObjectURL() { return "blob:teste"; }, revokeObjectURL() {} },
    crypto: { randomUUID() { return "id-" + Math.random().toString(16).slice(2); } },
    Date: FixedDate,
    Math, JSON, Number, String, Array, Object, RegExp,
    parseInt, isNaN: Number.isNaN, isFinite,
    alert() {}, prompt() { return "responsavel de teste com evidencia suficiente"; },
    confirm() { return true; },
    setTimeout() {}, clearTimeout() {}
  };
  contexto.window = contexto;
  contexto.globalThis = contexto;
  contexto.__FISCAL_TESTE_LOCAL__ = true;
  vm.createContext(contexto);
  const html = fs.readFileSync(INDEX, "utf8");
  vm.runInContext(extrairScriptPrincipal(html), contexto);
  contexto.__FISCAL_TESTE_LOCAL__ = false;
  contexto.FiscalApuracaoMensal = FiscalApuracaoMensal;
  return { contexto, documento };
}

function trade(id, date, side, qty, grossCents, feesCents, extra) {
  return Object.assign({
    id,
    noteId: null,
    lineNumber: 1,
    mode: "acoes_a_vista",
    taxModality: "comum",
    operationalStrategy: "nao_informada",
    side,
    ticker: "PETR4",
    instrumentId: "inst-petr4",
    institutionId: "broker-clear",
    accountId: "conta-1",
    tradeDate: date,
    executedAt: date + "T11:00:00-03:00",
    quantity: qty,
    grossValueCents: grossCents,
    taxFeesCents: feesCents,
    assetCategory: "acao",
    market: "a_vista"
  }, extra || {});
}

function dadosPadrao() {
  return {
    notes: [],
    irrfRecords: [],
    trades: [
      trade("b-2025", "2025-11-10", "compra", 100, 100000, 0),
      trade("b-jan", "2026-01-05", "compra", 100, 200000, 200),
      trade("s-jan", "2026-01-10", "venda", 100, 250000, 250),
      trade("s-dez", "2026-12-05", "venda", 50, 80000, 0),
      trade("dt-b", "2026-12-06", "compra", 10, 10000, 0, { taxModality: "day_trade" }),
      trade("dt-s", "2026-12-06", "venda", 10, 12000, 0, { taxModality: "day_trade" }),
      trade("out-b", "2026-12-07", "compra", 10, 10000, 0, {
        operationalStrategy: "outra", ticker: "VALE3", instrumentId: "inst-vale3"
      }),
      trade("out-s", "2026-12-08", "venda", 10, 20000, 0, {
        operationalStrategy: "outra", ticker: "VALE3", instrumentId: "inst-vale3"
      })
    ]
  };
}

test("cards Operações Comuns ficam a direita dos cards existentes com layout desktop e mobile sem rolagem horizontal", () => {
  const html = fs.readFileSync(INDEX, "utf8");
  const idDarf = html.indexOf('id="painelDarf"');
  const idSaldo = html.indexOf('id="painelSaldo"');
  const idPrejuizo = html.indexOf('id="painelPrejuizoAnterior"');
  const idVendas = html.indexOf('id="painelComumMes"');
  const idResultado = html.indexOf('id="painelComumAno"');
  assert.ok(idDarf > 0 && idSaldo > idDarf && idPrejuizo > idSaldo);
  assert.ok(idVendas > idPrejuizo && idResultado > idVendas, "ordem dos cards no painel");
  assert.match(html, /Resultado de Operações Comuns \(mês vigente\)/);
  assert.match(html, /Resultado de Operações Comuns \(ano corrente\)/);
  assert.match(html, /#painelApuracao\{grid-template-columns:repeat\(auto-fit,minmax\(200px,1fr\)\)\}/);
  assert.match(html, /\.res \.card\{[^}]*min-width:0;overflow-wrap:anywhere\}/);
  assert.match(html, /@media\(max-width:560px\)\{#painelApuracao\{grid-template-columns:minmax\(0,1fr\)\}\}/);
});

test("cards Operações Comuns exibem resultado líquido mensal e acumulado anual, incluindo estratégia não informada e excluindo Day Trade", () => {
  const { contexto } = criarContexto("2026-12-15T15:00:00.000Z");
  contexto.FiscalApuracaoDados = dadosPadrao();
  contexto.document.getElementById("f_mes").value = "2026-12";
  vm.runInContext("atualizarPainelApuracao();", contexto);
  assert.equal(contexto.document.getElementById("painelComumMes").textContent, "R$ 149,50");
  assert.equal(contexto.document.getElementById("painelComumAno").textContent, "R$ 1.146,00");
  assert.match(contexto.document.getElementById("painelComumMesInfo").textContent, /12\/2026/);
  assert.match(contexto.document.getElementById("painelComumAnoInfo").textContent, /Ano corrente 2026/);
  assert.match(contexto.document.getElementById("painelComumAnoInfo").textContent, /não DARF/);

  // Atualiza ao mudar os dados em memória durante a sessão.
  contexto.FiscalApuracaoDados = {
    notes: [],
    irrfRecords: [],
    trades: [
      trade("b", "2026-12-01", "compra", 10, 1000, 0),
      trade("s", "2026-12-02", "venda", 10, 1500, 0)
    ]
  };
  vm.runInContext("atualizarPainelApuracao();", contexto);
  assert.equal(contexto.document.getElementById("painelComumMes").textContent, "R$ 5,00");
  assert.equal(contexto.document.getElementById("painelComumAno").textContent, "R$ 5,00");
});

test("cards Operações Comuns viram mês e ano no fuso de São Paulo na virada", () => {
  const antesDaVirada = criarContexto("2027-01-01T02:30:00.000Z");
  antesDaVirada.contexto.FiscalApuracaoDados = dadosPadrao();
  antesDaVirada.contexto.document.getElementById("f_mes").value = "2026-12";
  vm.runInContext("atualizarPainelApuracao();", antesDaVirada.contexto);
  assert.equal(antesDaVirada.contexto.document.getElementById("painelComumMes").textContent, "R$ 149,50");
  assert.equal(antesDaVirada.contexto.document.getElementById("painelComumAno").textContent, "R$ 1.146,00");
  assert.match(antesDaVirada.contexto.document.getElementById("painelComumMesInfo").textContent, /12\/2026/);

  const depoisDaVirada = criarContexto("2027-01-01T03:00:00.000Z");
  depoisDaVirada.contexto.FiscalApuracaoDados = dadosPadrao();
  depoisDaVirada.contexto.document.getElementById("f_mes").value = "2027-01";
  vm.runInContext("atualizarPainelApuracao();", depoisDaVirada.contexto);
  assert.equal(depoisDaVirada.contexto.document.getElementById("painelComumMes").textContent, "R$ 0,00");
  assert.equal(depoisDaVirada.contexto.document.getElementById("painelComumAno").textContent, "R$ 0,00");
  assert.match(depoisDaVirada.contexto.document.getElementById("painelComumMesInfo").textContent, /01\/2027/);
  assert.match(depoisDaVirada.contexto.document.getElementById("painelComumAnoInfo").textContent, /Ano corrente 2027/);
});

test("cards Operações Comuns não dependem da estratégia operacional", () => {
  const { contexto } = criarContexto("2026-12-15T15:00:00.000Z");
  contexto.FiscalApuracaoDados = {
    notes: [],
    irrfRecords: [],
    trades: [
      trade("b", "2026-12-01", "compra", 10, 1000, 0, { operationalStrategy: "nao_informada" }),
      trade("s", "2026-12-02", "venda", 10, 1500, 0, { operationalStrategy: "nao_informada" })
    ]
  };
  contexto.document.getElementById("f_mes").value = "2026-12";
  vm.runInContext("atualizarPainelApuracao();", contexto);
  assert.equal(contexto.document.getElementById("painelComumMes").textContent, "R$ 5,00");
  assert.equal(contexto.document.getElementById("painelComumAno").textContent, "R$ 5,00");
  assert.doesNotMatch(contexto.document.getElementById("painelComumMesInfo").textContent, /estratégia operacional/i);
});

test("cards Operações Comuns: venda classificada aparece, mas resultado sem estoque/custo inicial fica n/c em vez de zero", () => {
  const { contexto } = criarContexto("2026-12-15T15:00:00.000Z");
  contexto.FiscalApuracaoDados = {
    notes: [],
    irrfRecords: [],
    trades: [trade("s", "2026-12-02", "venda", 10, 1500, 0)]
  };
  contexto.document.getElementById("f_mes").value = "2026-12";
  vm.runInContext("atualizarPainelApuracao();", contexto);
  // Sem estoque/custo de aquisição suficiente, não se inventa resultado.
  assert.equal(contexto.document.getElementById("painelComumMes").textContent, "n/c");
  assert.equal(contexto.document.getElementById("painelComumAno").textContent, "n/c");
  assert.match(contexto.document.getElementById("painelComumAnoInfo").textContent, /estoque|custo de aquisição/i);
});

test("Operações Comuns incluem custos financeiros documentados sem liberar a revisão fiscal", () => {
  const { contexto } = criarContexto("2026-12-28T15:00:00.000Z");
  contexto.FiscalApuracaoDados = {
    notes: [
      { id: "nota-compra", modo: "acoes_a_vista", data_pregao: "2026-12-08",
        total_costs_cents: 120, linhas: [{ tax_modality: "comum" }] },
      { id: "nota-venda", modo: "acoes_a_vista", data_pregao: "2026-12-09",
        total_costs_cents: 121, linhas: [{ tax_modality: "comum" }] }
    ],
    irrfRecords: [],
    trades: [
      trade("buy-petr4", "2026-12-08", "compra", 100, 403200, 0, { noteId: "nota-compra" }),
      trade("sell-petr4", "2026-12-09", "venda", 100, 409200, 0, { noteId: "nota-venda" })
    ]
  };
  contexto.document.getElementById("f_mes").value = "2026-12";
  vm.runInContext("atualizarPainelApuracao();", contexto);
  assert.equal(contexto.document.getElementById("painelComumMes").textContent, "R$ 57,59");
  assert.equal(contexto.document.getElementById("painelComumAno").textContent, "R$ 57,59");
  assert.match(contexto.document.getElementById("painelComumMesInfo").textContent, /custos financeiros documentados/i);
});

test("Operações Comuns não estimam rateio de custos em nota com várias operações", () => {
  const { contexto } = criarContexto("2026-12-28T15:00:00.000Z");
  contexto.FiscalApuracaoDados = {
    notes: [
      { id: "nota-dupla", modo: "acoes_a_vista", data_pregao: "2026-12-08",
        total_costs_cents: 100, linhas: [
          { tax_modality: "comum" }, { tax_modality: "comum" }
        ] }
    ],
    irrfRecords: [],
    trades: [
      trade("buy-petr4", "2026-12-08", "compra", 100, 20000, 0, { noteId: "nota-dupla" }),
      trade("sell-petr4", "2026-12-08", "venda", 100, 21000, 0, { noteId: "nota-dupla" })
    ]
  };
  contexto.document.getElementById("f_mes").value = "2026-12";
  vm.runInContext("atualizarPainelApuracao();", contexto);
  assert.equal(contexto.document.getElementById("painelComumMes").textContent, "n/c");
  assert.match(contexto.document.getElementById("painelComumMesInfo").textContent, /aguardam rateio financeiro/i);
});

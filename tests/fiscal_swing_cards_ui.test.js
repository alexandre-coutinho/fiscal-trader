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
    noteId: "nota-" + id,
    lineNumber: 1,
    mode: "acoes_a_vista",
    taxModality: "comum",
    operationalStrategy: "swing_trade",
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

test("cards Swing ficam a direita dos cards existentes com layout desktop e mobile sem rolagem horizontal", () => {
  const html = fs.readFileSync(INDEX, "utf8");
  const idDarf = html.indexOf('id="painelDarf"');
  const idSaldo = html.indexOf('id="painelSaldo"');
  const idPrejuizo = html.indexOf('id="painelPrejuizoAnterior"');
  const idVendas = html.indexOf('id="painelSwingVendas"');
  const idResultado = html.indexOf('id="painelSwingResultado"');
  assert.ok(idDarf > 0 && idSaldo > idDarf && idPrejuizo > idSaldo);
  assert.ok(idVendas > idPrejuizo && idResultado > idVendas, "ordem dos cards no painel");
  assert.match(html, /Vendas Swing Trade \(mês vigente\)/);
  assert.match(html, /Resultado Swing Trade \(ano corrente\)/);
  assert.match(html, /#painelApuracao\{grid-template-columns:repeat\(auto-fit,minmax\(200px,1fr\)\)\}/);
  assert.match(html, /\.res \.card\{[^}]*min-width:0;overflow-wrap:anywhere\}/);
  assert.match(html, /@media\(max-width:560px\)\{#painelApuracao\{grid-template-columns:minmax\(0,1fr\)\}\}/);
});

test("cards Swing exibem vendas do mês vigente e resultado anual via motor, excluindo DT e 'outra'", () => {
  const { contexto } = criarContexto("2026-12-15T15:00:00.000Z");
  contexto.FiscalApuracaoDados = dadosPadrao();
  contexto.document.getElementById("f_mes").value = "2026-12";
  vm.runInContext("atualizarPainelApuracao();", contexto);
  assert.equal(contexto.document.getElementById("painelSwingVendas").textContent, "R$ 800,00");
  assert.equal(contexto.document.getElementById("painelSwingResultado").textContent, "R$ 1.046,00");
  assert.match(contexto.document.getElementById("painelSwingVendasInfo").textContent, /12\/2026/);
  assert.match(contexto.document.getElementById("painelSwingResultadoInfo").textContent, /Ano corrente 2026/);
  assert.match(contexto.document.getElementById("painelSwingResultadoInfo").textContent, /sem IRRF\/DARF/);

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
  assert.equal(contexto.document.getElementById("painelSwingVendas").textContent, "R$ 15,00");
  assert.equal(contexto.document.getElementById("painelSwingResultado").textContent, "R$ 5,00");
});

test("cards Swing viram mês e ano no fuso de São Paulo na virada", () => {
  const antesDaVirada = criarContexto("2027-01-01T02:30:00.000Z");
  antesDaVirada.contexto.FiscalApuracaoDados = dadosPadrao();
  antesDaVirada.contexto.document.getElementById("f_mes").value = "2026-12";
  vm.runInContext("atualizarPainelApuracao();", antesDaVirada.contexto);
  assert.equal(antesDaVirada.contexto.document.getElementById("painelSwingVendas").textContent, "R$ 800,00");
  assert.equal(antesDaVirada.contexto.document.getElementById("painelSwingResultado").textContent, "R$ 1.046,00");
  assert.match(antesDaVirada.contexto.document.getElementById("painelSwingVendasInfo").textContent, /12\/2026/);

  const depoisDaVirada = criarContexto("2027-01-01T03:00:00.000Z");
  depoisDaVirada.contexto.FiscalApuracaoDados = dadosPadrao();
  depoisDaVirada.contexto.document.getElementById("f_mes").value = "2027-01";
  vm.runInContext("atualizarPainelApuracao();", depoisDaVirada.contexto);
  assert.equal(depoisDaVirada.contexto.document.getElementById("painelSwingVendas").textContent, "R$ 0,00");
  assert.equal(depoisDaVirada.contexto.document.getElementById("painelSwingResultado").textContent, "R$ 0,00");
  assert.match(depoisDaVirada.contexto.document.getElementById("painelSwingVendasInfo").textContent, /01\/2027/);
  assert.match(depoisDaVirada.contexto.document.getElementById("painelSwingResultadoInfo").textContent, /Ano corrente 2027/);
});

test("cards Swing bloqueiam com n/c quando falta classificação operacional", () => {
  const { contexto } = criarContexto("2026-12-15T15:00:00.000Z");
  contexto.FiscalApuracaoDados = {
    notes: [],
    irrfRecords: [],
    trades: [trade("b", "2026-12-01", "compra", 10, 1000, 0, {
      operationalStrategy: "nao_informada"
    })]
  };
  contexto.document.getElementById("f_mes").value = "2026-12";
  vm.runInContext("atualizarPainelApuracao();", contexto);
  assert.equal(contexto.document.getElementById("painelSwingVendas").textContent, "n/c");
  assert.equal(contexto.document.getElementById("painelSwingResultado").textContent, "n/c");
  assert.match(contexto.document.getElementById("painelSwingVendasInfo").textContent, /Classificação operacional pendente/);
});

test("cards Swing: venda classificada aparece, mas resultado sem estoque/custo inicial fica n/c em vez de zero", () => {
  const { contexto } = criarContexto("2026-12-15T15:00:00.000Z");
  contexto.FiscalApuracaoDados = {
    notes: [],
    irrfRecords: [],
    trades: [trade("s", "2026-12-02", "venda", 10, 1500, 0)]
  };
  contexto.document.getElementById("f_mes").value = "2026-12";
  vm.runInContext("atualizarPainelApuracao();", contexto);
  // Vendas Swing dependem apenas das vendas classificadas no período.
  assert.equal(contexto.document.getElementById("painelSwingVendas").textContent, "R$ 15,00");
  // Resultado Swing exige histórico, preço médio, custos e estoque comprovados.
  assert.equal(contexto.document.getElementById("painelSwingResultado").textContent, "n/c");
  assert.match(contexto.document.getElementById("painelSwingResultadoInfo").textContent, /estoque|custo de aquisição/i);
});

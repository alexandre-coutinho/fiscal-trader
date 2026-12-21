import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import FiscalNotaClassificacao from "../site-fiscal/fiscal-nota-classificacao.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const INDEX = path.resolve(__dirname, "..", "site-fiscal", "index.html");

function extrairScriptPrincipal(html) {
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  // O script principal é o último bloco inline, após pdf-import.js.
  return scripts[scripts.length - 1];
}

function criarElemento(tag = "div") {
  const filhos = [];
  const el = {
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
    appendChild(child) {
      filhos.push(child);
      return child;
    },
    querySelector() {
      return null;
    },
    querySelectorAll() {
      return [];
    },
    getAttribute(name) {
      if (name === "data-r" || name === "data-rs" || name === "data-c") return this.dataset[name.replace("data-", "").replace("-", "")] || null;
      return null;
    },
    setAttribute() {},
    classList: {
      add() {},
      remove() {},
      toggle() {},
      contains() { return false; }
    },
    getBoundingClientRect() {
      return { width: 100, height: 20, top: 0, left: 0 };
    },
    getClientRects() {
      return [{ width: 100, height: 20 }];
    },
    click() {}
  };
  return el;
}

function criarDocumento() {
  const elementos = new Map();
  const obter = (id) => {
    if (!elementos.has(id)) elementos.set(id, criarElemento());
    return elementos.get(id);
  };

  const linhasNegociacao = [];
  const gridResumo = [];

  const tbodyLotes = obter("tLotes_tbody");
  tbodyLotes._homButtons = new Map();
  tbodyLotes._rejButtons = new Map();
  tbodyLotes.querySelectorAll = (selector) => {
    if (selector === "[data-hom]") {
      const ids = [...tbodyLotes.innerHTML.matchAll(/data-hom=['"]([^'"]+)['"]/g)].map((m) => m[1]);
      return ids.map((id) => {
        if (!tbodyLotes._homButtons.has(id)) tbodyLotes._homButtons.set(id, criarElemento("button"));
        const botao = tbodyLotes._homButtons.get(id);
        botao.dataset = botao.dataset || {};
        botao.dataset.hom = id;
        return botao;
      });
    }
    if (selector === "[data-rej]") {
      const ids = [...tbodyLotes.innerHTML.matchAll(/data-rej=['"]([^'"]+)['"]/g)].map((m) => m[1]);
      return ids.map((id) => {
        if (!tbodyLotes._rejButtons.has(id)) tbodyLotes._rejButtons.set(id, criarElemento("button"));
        const botao = tbodyLotes._rejButtons.get(id);
        botao.dataset = botao.dataset || {};
        botao.dataset.rej = id;
        return botao;
      });
    }
    return [];
  };

  const tbodyNotas = obter("tNotas_tbody");
  tbodyNotas._delButtons = new Map();
  tbodyNotas.querySelectorAll = (selector) => {
    if (selector === "[data-del]") {
      const ids = [...tbodyNotas.innerHTML.matchAll(/data-del=['"]([^'"]+)['"]/g)].map((m) => m[1]);
      return ids.map((id) => {
        if (!tbodyNotas._delButtons.has(id)) tbodyNotas._delButtons.set(id, criarElemento("button"));
        const botao = tbodyNotas._delButtons.get(id);
        botao.dataset = botao.dataset || {};
        botao.dataset.del = id;
        return botao;
      });
    }
    return [];
  };

  const documento = {
    baseURI: "file:///site-fiscal/index.html",
    getElementById: obter,
    querySelector(selector) {
      if (selector === "#tLinhas tbody") return obter("tLinhas_tbody");
      if (selector === "#tNotas tbody") return tbodyNotas;
      if (selector === "#tLotes tbody") return tbodyLotes;
      if (selector === "#tConferencias tbody") return obter("tConferencias_tbody");
      if (selector === ".rotulo-agora") return obter("rotulo_agora");
      return null;
    },
    querySelectorAll(selector) {
      if (selector === "#tLinhas tbody tr") return linhasNegociacao;
      if (selector === "#gridResumo [data-r]") return gridResumo.filter((el) => el.dataset.r);
      if (selector === "#gridResumo [data-rs]") return gridResumo.filter((el) => el.dataset.rs);
      return [];
    },
    createElement: criarElemento,
    addEventListener() {},
    _linhasNegociacao: linhasNegociacao,
    _gridResumo: gridResumo
  };
  return documento;
}

function criarContexto(opcoes) {
  opcoes = opcoes || {};
  const documento = criarDocumento();
  const armazenamento = new Map();
  if (opcoes.armazenamentoInicial !== undefined) {
    armazenamento.set("fiscal-robosinais-v1:owner-teste", String(opcoes.armazenamentoInicial));
  }
  const estadoArmazenamento = { falhar: !!opcoes.falharPersistencia, escritas: 0 };
  const localStorage = {
    get length() { return armazenamento.size; },
    key(indice) { return Array.from(armazenamento.keys())[indice] ?? null; },
    getItem(chave) {
      return armazenamento.has(chave) ? armazenamento.get(chave) : null;
    },
    setItem(chave, valor) {
      estadoArmazenamento.escritas += 1;
      if (estadoArmazenamento.falhar) throw new Error("falha simulada de persistência");
      armazenamento.set(chave, String(valor));
    },
    removeItem(chave) {
      armazenamento.delete(chave);
    },
    _armazenamento: armazenamento,
    _estado: estadoArmazenamento
  };

  class BlobSimulado {
    constructor(parts) {
      this.parts = parts || [];
    }
  }

  class FileReaderSimulado {
    constructor() {
      this.result = "";
      this.onload = null;
    }
    readAsText(arquivo) {
      this.result = arquivo.content;
      if (typeof this.onload === "function") this.onload();
    }
  }

  const contexto = {
    console,
    FiscalNotaClassificacao,
    document: documento,
    FiscalAuth: {
      getUserId() { return "owner-teste"; },
      isAuthenticated() { return true; }
    },
    localStorage,
    __armazenamento: armazenamento,
    __estadoArmazenamento: estadoArmazenamento,
    Blob: BlobSimulado,
    FileReader: FileReaderSimulado,
    URL: {
      createObjectURL(blob) {
        contexto.__ultimoExport = Array.isArray(blob?.parts) ? blob.parts.join("") : "";
        return "blob:exportacao-teste";
      },
      revokeObjectURL() {}
    },
    crypto: {
      randomUUID() {
        return `id-${Math.random().toString(16).slice(2)}`;
      }
    },
    Date,
    Math,
    JSON,
    Number,
    String,
    Array,
    Object,
    RegExp,
    parseInt,
    isNaN: Number.isNaN,
    isFinite,
    alert(msg) { contexto.__ultimoAlerta = msg; },
    prompt() {
      return "responsavel de teste com evidencia suficiente";
    },
    confirm() {
      return true;
    },
    setTimeout() {},
    clearTimeout() {}
  };
  contexto.window = contexto;
  contexto.globalThis = contexto;
  contexto.__FISCAL_TESTE_LOCAL__ = true;
  vm.createContext(contexto);

  const html = fs.readFileSync(INDEX, "utf8");
  const script = extrairScriptPrincipal(html);
  vm.runInContext(script, contexto);

  return { contexto, documento };
}

function valorContexto(contexto, expressao) {
  return vm.runInContext(expressao, contexto);
}

test("saldo de abertura: pendente não é utilizado e homologado fica disponível", () => {
  const { contexto } = criarContexto();

  valorContexto(contexto, `
    state.abertura = {
      id: "ab-1", valor: 1000000, data_base: "31/12/2025",
      inicio_utilizacao: "2026-01", ano_calendario: 2025, exercicio: 2026,
      modalidade: "day_trade", referencia: "DIRPF", responsavel: "Teste",
      evidencias: ["evidencia independente com mais de dez caracteres"],
      status: "pendente_conciliacao", homologacao: null, created_at: new Date().toISOString()
    };
  `);

  const pendente = valorContexto(contexto, 'simularCreditosAte("2026-01")');
  assert.equal(pendente.saldos.abertura, undefined);
  assert.equal(pendente.aplic.abertura, undefined);

  valorContexto(contexto, 'state.abertura.status = "homologado"; state.abertura.homologacao = { who: "Teste", at: new Date().toISOString(), evidence: "conf conferida" };');
  const homologado = valorContexto(contexto, 'simularCreditosAte("2026-01")');
  assert.equal(homologado.saldos.abertura, 1000000);
});

test("cenário cronológico de janeiro, fevereiro e março", () => {
  const { contexto } = criarContexto();

  valorContexto(contexto, `
    state.abertura = {
      id: "ab-1", valor: 1000000, data_base: "31/12/2025",
      inicio_utilizacao: "2026-01", ano_calendario: 2025, exercicio: 2026,
      modalidade: "day_trade", referencia: "DIRPF", responsavel: "Teste",
      evidencias: ["evidencia independente com mais de dez caracteres"],
      status: "homologado", homologacao: { who: "Teste", at: new Date().toISOString(), evidence: "ok" },
      created_at: new Date().toISOString()
    };
    state.conferencias = {
      "2026-01": { status: "conferido", at: new Date().toISOString(), who: "Teste", note: "ok" },
      "2026-02": { status: "conferido", at: new Date().toISOString(), who: "Teste", note: "ok" },
      "2026-03": { status: "conferido", at: new Date().toISOString(), who: "Teste", note: "ok" }
    };
    state.notas = [
      { id: "n1", modo: "day_trade_futuros", data_pregao: "2026-01-10", total_liquido: 300000 },
      { id: "n2", modo: "day_trade_futuros", data_pregao: "2026-02-10", total_liquido: -200000 },
      { id: "n3", modo: "day_trade_futuros", data_pregao: "2026-03-10", total_liquido: 400000 }
    ];
  `);

  const janeiro = valorContexto(contexto, 'simularCreditosAte("2026-01")');
  assert.equal(janeiro.saldos.abertura, 700000);
  assert.equal(janeiro.aplic.abertura["2026-01"], 300000);

  const fevereiro = valorContexto(contexto, 'simularCreditosAte("2026-02")');
  assert.equal(fevereiro.saldos.abertura, 700000);
  assert.equal(fevereiro.pool, 200000);
  assert.equal(fevereiro.aplic.abertura?.["2026-02"], undefined);

  const marco = valorContexto(contexto, 'simularCreditosAte("2026-03")');
  assert.equal(marco.saldos.abertura, 300000);
  assert.equal(marco.pool, 200000);
  assert.equal(marco.aplic.abertura["2026-03"], 400000);
  assert.equal((marco.saldos.abertura || 0) + marco.pool, 500000);
});

test("idempotência: apuração repetida não altera créditos", () => {
  const { contexto } = criarContexto();

  valorContexto(contexto, `
    state.abertura = {
      id: "ab-1", valor: 1000000, data_base: "31/12/2025",
      inicio_utilizacao: "2026-01", ano_calendario: 2025, exercicio: 2026,
      modalidade: "day_trade", referencia: "DIRPF", responsavel: "Teste",
      evidencias: ["evidencia independente com mais de dez caracteres"],
      status: "homologado", homologacao: { who: "Teste", at: new Date().toISOString(), evidence: "ok" },
      created_at: new Date().toISOString()
    };
    state.conferencias = {
      "2026-01": { status: "conferido", at: new Date().toISOString(), who: "Teste", note: "ok" }
    };
    state.notas = [
      { id: "n1", modo: "day_trade_futuros", data_pregao: "2026-01-10", total_liquido: 300000 }
    ];
    document.getElementById("f_mes").value = "2026-01";
  `);

  valorContexto(contexto, "apurar();");
  const html1 = valorContexto(contexto, 'document.getElementById("apuraRes").innerHTML');
  const sim1 = valorContexto(contexto, 'simularCreditosAte("2026-01")');

  valorContexto(contexto, "apurar();");
  const html2 = valorContexto(contexto, 'document.getElementById("apuraRes").innerHTML');
  const sim2 = valorContexto(contexto, 'simularCreditosAte("2026-01")');

  assert.equal(html1, html2);
  assert.deepEqual(sim1, sim2);
  assert.equal(sim1.saldos.abertura, 700000);
});

test("competência anterior pendente torna a apuração posterior provisória", () => {
  const { contexto } = criarContexto();

  valorContexto(contexto, `
    state.abertura = {
      id: "ab-1", valor: 1000000, data_base: "31/12/2025",
      inicio_utilizacao: "2026-01", ano_calendario: 2025, exercicio: 2026,
      modalidade: "day_trade", referencia: "DIRPF", responsavel: "Teste",
      evidencias: ["evidencia independente com mais de dez caracteres"],
      status: "homologado", homologacao: { who: "Teste", at: new Date().toISOString(), evidence: "ok" },
      created_at: new Date().toISOString()
    };
    state.conferencias = {
      "2026-01": { status: "pendente", at: new Date().toISOString(), who: "Teste", note: "pendente" }
    };
    state.notas = [
      { id: "n1", modo: "day_trade_futuros", data_pregao: "2026-01-10", total_liquido: 300000 },
      { id: "n2", modo: "day_trade_futuros", data_pregao: "2026-02-10", total_liquido: 100000 }
    ];
    document.getElementById("f_mes").value = "2026-02";
  `);

  valorContexto(contexto, "apurar();");
  const html = valorContexto(contexto, 'document.getElementById("apuraRes").innerHTML');
  assert.match(html, /Resultado provisório/);
  assert.match(html, /2026-01/);
});

test("reabertura: nota adicionada reabre a competência afetada e posteriores", () => {
  const { contexto } = criarContexto();

  valorContexto(contexto, `
    state.conferencias = {
      "2026-01": { status: "conferido", at: new Date().toISOString(), who: "Teste", note: "ok" },
      "2026-02": { status: "conferido", at: new Date().toISOString(), who: "Teste", note: "ok" }
    };
  `);

  valorContexto(contexto, 'reabrirCompetenciasAPartirDe("2026-01");');

  const jan = valorContexto(contexto, 'state.conferencias["2026-01"].status');
  const fev = valorContexto(contexto, 'state.conferencias["2026-02"].status');
  assert.equal(jan, "pendente");
  assert.equal(fev, "pendente");
});

test("lotes legados homologados são compensados em FIFO quando não há saldo consolidado", () => {
  const { contexto } = criarContexto();

  valorContexto(contexto, `
    state.lotes = [
      { id: "legacy-1", origin_year: 2024, valor_original: 500000, valor_ja_compensado: 0, status: "homologado" }
    ];
    state.notas = [
      { id: "n1", modo: "day_trade_futuros", data_pregao: "2026-01-10", total_liquido: 100000 }
    ];
  `);

  const sim = valorContexto(contexto, 'simularCreditosAte("2026-01")');
  assert.equal(sim.aplic["legacy-1"]["2026-01"], 100000);
  assert.equal(sim.saldos["legacy-1"], 400000);
  assert.equal(sim.aplic.abertura, undefined);
});

test("saldo consolidado de abertura prevalece sobre lotes legados para evitar duplicidade", () => {
  const { contexto } = criarContexto();

  valorContexto(contexto, `
    state.abertura = {
      id: "ab-1", valor: 200000, data_base: "31/12/2025",
      inicio_utilizacao: "2026-01", ano_calendario: 2025, exercicio: 2026,
      modalidade: "day_trade", referencia: "DIRPF", responsavel: "Teste",
      evidencias: ["evidencia independente com mais de dez caracteres"],
      status: "homologado", homologacao: { who: "Teste", at: new Date().toISOString(), evidence: "ok" },
      created_at: new Date().toISOString()
    };
    state.lotes = [
      { id: "legacy-1", origin_year: 2024, valor_original: 500000, valor_ja_compensado: 0, status: "homologado" }
    ];
    state.notas = [
      { id: "n1", modo: "day_trade_futuros", data_pregao: "2026-01-10", total_liquido: 300000 }
    ];
  `);

  const sim = valorContexto(contexto, 'simularCreditosAte("2026-01")');
  assert.equal(sim.aplic.abertura["2026-01"], 200000);
  assert.equal(sim.aplic["legacy-1"], undefined);
  assert.equal(sim.saldos.abertura, 0);
  assert.equal(sim.saldos["legacy-1"], undefined);
});

test("lote do próprio ano não é tratado como prejuízo de ano anterior", () => {
  const { contexto } = criarContexto();

  valorContexto(contexto, `
    state.lotes = [
      { id: "legacy-current-year", origin_year: 2026, valor_original: 500000,
        valor_ja_compensado: 0, status: "homologado" }
    ];
    state.notas = [
      { id: "n1", modo: "day_trade_futuros", data_pregao: "2026-01-10", total_liquido: 300000 }
    ];
  `);

  const sim = valorContexto(contexto, 'simularCreditosAte("2026-01")');
  assert.equal(sim.aplic["legacy-current-year"], undefined);
  assert.equal(sim.pool, 0);
  assert.equal(Object.keys(sim.saldos).length, 0);
});

test("crédito homologado sem ano de origem conhecido não é compensado automaticamente", () => {
  const { contexto } = criarContexto();

  valorContexto(contexto, `
    state.lotes = [
      { id: "legacy-unknown-year", origin_year: null, valor_original: 500000,
        valor_ja_compensado: 0, status: "homologado" }
    ];
    state.notas = [
      { id: "n1", modo: "day_trade_futuros", data_pregao: "2026-01-10", total_liquido: 300000 }
    ];
  `);

  const sim = valorContexto(contexto, 'simularCreditosAte("2026-01")');
  assert.equal(sim.aplic["legacy-unknown-year"], undefined);
  assert.equal(sim.saldos["legacy-unknown-year"], undefined);
  assert.equal(sim.pool, 0);
});

test("prejuízo de operação comum não é usado para abater Day Trade", () => {
  const { contexto } = criarContexto();

  valorContexto(contexto, `
    state.lotes = [
      { id: "legacy-common", origin_year: 2024, valor_original: 500000,
        valor_ja_compensado: 0, status: "homologado", modality: "common" }
    ];
    state.notas = [
      { id: "n1", modo: "day_trade_futuros", data_pregao: "2026-01-10", total_liquido: 300000 }
    ];
  `);

  const sim = valorContexto(contexto, 'simularCreditosAte("2026-01")');
  assert.equal(sim.aplic["legacy-common"], undefined);
  assert.equal(sim.pool, 0);
  assert.equal(Object.values(sim.saldos).reduce((s, v) => s + v, 0), 0);
});

test("prejuízo de ano anterior reduz o DARF e aparece no card separado", () => {
  const { contexto } = criarContexto();

  valorContexto(contexto, `
    state.lotes = [
      { id: "legacy-1", origin_year: 2024, valor_original: 1000000, valor_ja_compensado: 0, status: "homologado" }
    ];
    state.notas = [
      { id: "n1", modo: "day_trade_futuros", data_pregao: "2026-01-10", total_liquido: 300000 }
    ];
    document.getElementById("f_mes").value = "2026-01";
  `);

  const ap = valorContexto(contexto, 'calcularApuracao("2026-01")');
  assert.equal(ap.aplicadoLotes, 300000);
  assert.equal(ap.base, 0);
  assert.equal(ap.darfDt, 0);

  valorContexto(contexto, "apurar();");
  assert.equal(valorContexto(contexto, 'document.getElementById("painelSaldo").textContent'), "R$ 3.000,00");
  assert.equal(valorContexto(contexto, 'document.getElementById("painelPrejuizoAnterior").textContent'), "R$ 7.000,00");
  const html = valorContexto(contexto, 'document.getElementById("apuraRes").innerHTML');
  assert.ok(html.includes("Prejuízo de anos anteriores utilizado"));
  assert.ok(html.includes("Base tributável day trade"));
  assert.ok(html.includes("DARF day trade (6015)"));
});

test("prejuízo anterior reduz parcialmente a base e o DARF do mês", () => {
  const { contexto } = criarContexto();

  valorContexto(contexto, `
    state.lotes = [
      { id: "legacy-partial", origin_year: 2024, valor_original: 100000,
        valor_ja_compensado: 0, status: "homologado" }
    ];
    state.notas = [
      { id: "n1", modo: "day_trade_futuros", data_pregao: "2026-01-10", total_liquido: 300000 }
    ];
  `);

  const ap = valorContexto(contexto, 'calcularApuracao("2026-01")');
  assert.equal(ap.aplicadoLotes, 100000);
  assert.equal(ap.base, 200000);
  assert.equal(ap.imposto, 40000);
  assert.equal(ap.irrfDt, 3000);
  assert.equal(ap.darfDt, 37000);
});

test("backup antigo sem abertura e conferencias é compatível", () => {
  const { contexto } = criarContexto();

  valorContexto(contexto, `
    const s = { schema: "fiscal-site-v1", notas: [{ id: "n1" }], lotes: [{ id: "l1" }], comp: { comum_acum: 0 }, audit: [] };
    state = { schema: "fiscal-site-v1", notas: s.notas || [], lotes: s.lotes || [],
      abertura: s.abertura || null, conferencias: s.conferencias || {},
      comp: s.comp || { comum_acum: 0 }, audit: s.audit || [] };
  `);

  assert.equal(valorContexto(contexto, "state.abertura"), null);
  assert.equal(JSON.stringify(valorContexto(contexto, "state.conferencias")), "{}");
  assert.equal(valorContexto(contexto, "state.notas.length"), 1);
  assert.equal(valorContexto(contexto, "state.lotes.length"), 1);
});

test("separação de modalidades: prejuízo comum não compensa Day Trade", () => {
  const { contexto } = criarContexto();

  valorContexto(contexto, `
    state.comp = { comum_acum: 500000 };
    state.notas = [
      { id: "n1", modo: "day_trade_futuros", data_pregao: "2026-01-10", total_liquido: 100000 }
    ];
  `);

  const sim = valorContexto(contexto, 'simularCreditosAte("2026-01")');
  assert.equal(sim.pool, 0);
  assert.equal(sim.aplic.abertura, undefined);
});


function definirPrompt(contexto, resposta) {
  valorContexto(contexto, `prompt = () => ${JSON.stringify(resposta)};`);
}

function prepararFormularioNota(contexto, data, totalLiquido) {
  valorContexto(contexto, `
    document.getElementById("f_modo").value = "day_trade_futuros";
    document.getElementById("f_data").value = ${JSON.stringify(data)};
    document.getElementById("f_nr_nota").value = "999";
    document.getElementById("f_corretora").value = "Clear";

    var tr = { querySelector(sel) {
      const m = sel.match(/data-c="([^"]+)"/);
      if (!m) return null;
      const campo = m[1];
      const valores = { lado: "C", mercadoria: "WIN", vencimento: "01/2026", qtd: "1", preco: "100,00", tipo: "DAY TRADE", valor: "100,00", dc: "C", taxa: "0,00" };
      return { value: Object.prototype.hasOwnProperty.call(valores, campo) ? valores[campo] : "" };
    } };
    document._linhasNegociacao.length = 0;
    document._linhasNegociacao.push(tr);

    document._gridResumo.length = 0;
    var campoTotal = document.createElement("input");
    campoTotal.dataset.r = "total_liquido";
    campoTotal.value = ${JSON.stringify(totalLiquido)};
    document._gridResumo.push(campoTotal);
    var campoDc = document.createElement("input");
    campoDc.dataset.rs = "total_liquido_dc";
    campoDc.value = "C";
    document._gridResumo.push(campoDc);
  `);
}


test("saldo de abertura: confirmação com valor e checkbox", () => {
  const { contexto } = criarContexto();

  valorContexto(contexto, `
    document.getElementById("ab_valor").value = "10000,00";
    document.getElementById("ab_confirmacao").checked = true;
  `);
  valorContexto(contexto, "cadastrarAbertura();");

  assert.equal(valorContexto(contexto, 'state.abertura.status'), "pendente_conciliacao");
  assert.equal(valorContexto(contexto, "state.abertura.valor"), 1000000);
  assert.equal(valorContexto(contexto, 'state.abertura.data_base'), "31/12/2025");
  assert.equal(valorContexto(contexto, 'state.abertura.inicio_utilizacao'), "2026-01");
  assert.equal(valorContexto(contexto, 'state.abertura.ano_calendario'), 2025);
  assert.equal(valorContexto(contexto, 'state.abertura.exercicio'), 2026);
  assert.ok(valorContexto(contexto, 'state.abertura.created_at'));

  const sim = valorContexto(contexto, 'simularCreditosAte("2026-01")');
  assert.equal(sim.saldos.abertura, undefined);
  assert.equal(sim.aplic.abertura, undefined);
});

test("saldo de abertura: bloqueio sem confirmação", () => {
  const { contexto } = criarContexto();

  valorContexto(contexto, `
    document.getElementById("ab_valor").value = "10000,00";
  `);
  valorContexto(contexto, "cadastrarAbertura();");

  assert.equal(valorContexto(contexto, "state.abertura"), null);
});

test("saldo de abertura: bloqueio de valor inválido", () => {
  const { contexto } = criarContexto();

  valorContexto(contexto, `
    document.getElementById("ab_valor").value = "0,00";
    document.getElementById("ab_confirmacao").checked = true;
  `);
  valorContexto(contexto, "cadastrarAbertura();");

  assert.equal(valorContexto(contexto, "state.abertura"), null);
});

test("cadastro duplicado do saldo de abertura é bloqueado", () => {
  const { contexto } = criarContexto();

  valorContexto(contexto, `
    document.getElementById("ab_valor").value = "10000,00";
    document.getElementById("ab_confirmacao").checked = true;
  `);
  valorContexto(contexto, "cadastrarAbertura();");
  const idOriginal = valorContexto(contexto, "state.abertura.id");

  valorContexto(contexto, `
    document.getElementById("ab_valor").value = "1,00";
    document.getElementById("ab_confirmacao").checked = true;
  `);
  valorContexto(contexto, "cadastrarAbertura();");

  assert.equal(valorContexto(contexto, "state.abertura.id"), idOriginal);
  assert.equal(valorContexto(contexto, "state.abertura.valor"), 1000000);
});

test("saldo de abertura registra responsável e data/hora", () => {
  const { contexto } = criarContexto();

  valorContexto(contexto, `
    document.getElementById("ab_valor").value = "10000,00";
    document.getElementById("ab_confirmacao").checked = true;
  `);
  valorContexto(contexto, "cadastrarAbertura();");

  assert.equal(valorContexto(contexto, 'state.abertura.status'), "pendente_conciliacao");
  assert.equal(valorContexto(contexto, 'state.abertura.responsavel'), "operador");
  assert.equal(valorContexto(contexto, 'state.abertura.homologacao'), null);
  assert.ok(valorContexto(contexto, 'state.abertura.created_at'));
});

test("saldo de abertura liberado apenas após confirmação", () => {
  const { contexto } = criarContexto();

  valorContexto(contexto, `
    document.getElementById("ab_valor").value = "10000,00";
  `);
  valorContexto(contexto, "cadastrarAbertura();");
  assert.equal(valorContexto(contexto, "state.abertura"), null);

  valorContexto(contexto, `
    document.getElementById("ab_valor").value = "10000,00";
    document.getElementById("ab_confirmacao").checked = true;
  `);
  valorContexto(contexto, "cadastrarAbertura();");
  assert.equal(valorContexto(contexto, 'state.abertura.status'), "pendente_conciliacao");
  assert.equal(valorContexto(contexto, 'simularCreditosAte("2026-01").saldos.abertura'), undefined);

  valorContexto(contexto, 'prompt = () => "contador conferiu a declaracao retificadora 16/12/2026"; confirm = () => true;');
  valorContexto(contexto, 'homologarAbertura("day_trade");');
  assert.equal(valorContexto(contexto, 'state.abertura.status'), "homologado");

  const sim = valorContexto(contexto, 'simularCreditosAte("2026-01")');
  assert.equal(sim.saldos.abertura, 1000000);
});

test("compatibilidade de backups antigos e novos com saldo simplificado", () => {
  const { contexto } = criarContexto();

  const backupAntigo = JSON.stringify({
    schema: "fiscal-site-v1",
    notas: [{ id: "n1", modo: "day_trade_futuros", data_pregao: "2026-01-10", total_liquido: 100000, salva_em: "2026-01-10T12:00:00Z" }],
    lotes: [{ id: "l1", origin_year: 2024, valor_original: 500000, valor_ja_compensado: 0, status: "pendente_conciliacao", created_at: "2026-01-10T12:00:00Z" }],
    comp: { comum_acum: 0 },
    audit: []
  });

  valorContexto(contexto, `globalThis.__ultimoAlerta = ""; importar({ content: ${JSON.stringify(backupAntigo)} });`);
  console.error("DEBUG alerta:", valorContexto(contexto, "globalThis.__ultimoAlerta"));
  console.error("DEBUG notas:", valorContexto(contexto, "state.notas.length"));
  console.error("DEBUG lotes:", valorContexto(contexto, "state.lotes.length"));
  assert.equal(valorContexto(contexto, "state.abertura"), null);
  assert.equal(JSON.stringify(valorContexto(contexto, "state.conferencias")), "{}");
  assert.equal(valorContexto(contexto, "state.notas.length"), 1);
  assert.equal(valorContexto(contexto, "state.lotes.length"), 1);

  valorContexto(contexto, `
    document.getElementById("ab_valor").value = "10000,00";
    document.getElementById("ab_confirmacao").checked = true;
  `);
  valorContexto(contexto, "cadastrarAbertura();");
  valorContexto(contexto, "exportar();");
  const exportado = valorContexto(contexto, "__ultimoExport");

  valorContexto(contexto, `state = { schema: "fiscal-site-v1", notas: [], lotes: [], abertura: null, conferencias: {}, comp: { comum_acum: 0 }, audit: [] };`);
  valorContexto(contexto, "globalThis.__ultimoAlerta = '';");
  valorContexto(contexto, `importar({ content: ${JSON.stringify(exportado)} });`);
  console.error("DEBUG alerta:", valorContexto(contexto, "globalThis.__ultimoAlerta"));
  console.error("DEBUG notas:", valorContexto(contexto, "state.notas.length"));
  console.error("DEBUG lotes:", valorContexto(contexto, "state.lotes.length"));
  console.error("DEBUG abertura:", valorContexto(contexto, "state.abertura"));

  assert.equal(valorContexto(contexto, "state.abertura.status"), "pendente_conciliacao");
  assert.equal(valorContexto(contexto, "state.abertura.valor"), 1000000);
  assert.equal(valorContexto(contexto, "state.abertura.responsavel"), "operador");
  assert.equal(valorContexto(contexto, "state.abertura.homologacao"), null);
  assert.equal(valorContexto(contexto, "state.notas.length"), 1);
  assert.equal(valorContexto(contexto, "state.lotes.length"), 1);
});

test("preservação do FIFO e da simulação cronológica após simplificação", () => {
  const { contexto } = criarContexto();

  valorContexto(contexto, `
    state.abertura = {
      id: "ab-1", valor: 1000000, data_base: "31/12/2025",
      inicio_utilizacao: "2026-01", ano_calendario: 2025, exercicio: 2026,
      modalidade: "day_trade", referencia: "Declarações apresentadas pelo usuário",
      responsavel: "Teste", evidencias: ["Saldo conferido pelo responsável"],
      status: "homologado", homologacao: { who: "Teste", at: new Date().toISOString(), evidence: "Saldo conferido", confirmacao_responsavel: true },
      created_at: new Date().toISOString()
    };
    state.conferencias = {
      "2026-01": { status: "conferido", at: new Date().toISOString(), who: "Teste", note: "ok" },
      "2026-02": { status: "conferido", at: new Date().toISOString(), who: "Teste", note: "ok" },
      "2026-03": { status: "conferido", at: new Date().toISOString(), who: "Teste", note: "ok" }
    };
    state.notas = [
      { id: "n1", modo: "day_trade_futuros", data_pregao: "2026-01-10", total_liquido: 300000 },
      { id: "n2", modo: "day_trade_futuros", data_pregao: "2026-02-10", total_liquido: -200000 },
      { id: "n3", modo: "day_trade_futuros", data_pregao: "2026-03-10", total_liquido: 400000 }
    ];
  `);

  const janeiro = valorContexto(contexto, 'simularCreditosAte("2026-01")');
  assert.equal(janeiro.saldos.abertura, 700000);
  assert.equal(janeiro.aplic.abertura["2026-01"], 300000);

  const fevereiro = valorContexto(contexto, 'simularCreditosAte("2026-02")');
  assert.equal(fevereiro.saldos.abertura, 700000);
  assert.equal(fevereiro.pool, 200000);
  assert.equal(fevereiro.aplic.abertura?.["2026-02"], undefined);

  const marco = valorContexto(contexto, 'simularCreditosAte("2026-03")');
  assert.equal(marco.saldos.abertura, 300000);
  assert.equal(marco.pool, 200000);
  assert.equal(marco.aplic.abertura["2026-03"], 400000);
  assert.equal((marco.saldos.abertura || 0) + marco.pool, 500000);
});



test("importação histórica é aditiva e cria os dois saldos como pendentes", () => {
  const { contexto } = criarContexto();
  valorContexto(contexto, `
    state.notas = [{ id: "nota-preservada", modo: "day_trade_futuros", data_pregao: "2026-12-03", total_liquido: -1876 }];
    state.lotes = [{ id: "lote-preservado", origin_year: 2024, valor_original: 10000, valor_ja_compensado: 0, status: "pendente_conciliacao", movimentos: [] }];
    state.conferencias = { "2026-01": { status: "sem_operacoes", at: new Date().toISOString(), who: "Teste", note: "ok" } };
  `);
  const patch = JSON.stringify({
    schema: "fiscal-opening-balances-v1",
    data_base: "31/12/2025",
    day_trade: { amount_cents: 3158937, reference: "IRPF exercícios 2020 a 2025", notes: "Saldo agregado; origem inicial e divergências anuais pendentes." },
    comum: { amount_cents: 70646, reference: "IRPF exercício 2021", notes: "Prejuízo comum omitido nos exercícios seguintes; retificação pendente." }
  });
  valorContexto(contexto, `importarSaldosHistoricos({ content: ${JSON.stringify(patch)}, size: 500 });`);

  assert.equal(valorContexto(contexto, "state.abertura.valor"), 3158937);
  assert.equal(valorContexto(contexto, "state.abertura.modalidade"), "day_trade");
  assert.equal(valorContexto(contexto, "state.abertura.status"), "pendente_conciliacao");
  assert.equal(valorContexto(contexto, "state.abertura_comum.valor"), 70646);
  assert.equal(valorContexto(contexto, "state.abertura_comum.modalidade"), "comum");
  assert.equal(valorContexto(contexto, "state.abertura_comum.status"), "pendente_conciliacao");
  assert.equal(valorContexto(contexto, "state.abertura_comum.homologacao"), null);
  assert.equal(valorContexto(contexto, 'state.notas[0].id'), "nota-preservada");
  assert.equal(valorContexto(contexto, 'state.lotes[0].id'), "lote-preservado");
  assert.equal(valorContexto(contexto, 'state.conferencias["2026-01"].status'), "sem_operacoes");
  assert.match(valorContexto(contexto, "globalThis.__ultimoAlerta"), /pendentes/);
});

test("saldo comum pendente não compensa; homologado compensa somente ganhos comuns", () => {
  const { contexto } = criarContexto();
  valorContexto(contexto, `
    state.abertura_comum = {
      id: "ab-comum-1", valor: 70646, data_base: "31/12/2025",
      inicio_utilizacao: "2026-01", ano_calendario: 2025, exercicio: 2026,
      modalidade: "comum", referencia: "Conciliação IRPF", observacao: "",
      responsavel: "Teste", evidencias: [], status: "pendente_conciliacao",
      homologacao: null, created_at: new Date().toISOString()
    };
    apurarComum = function(m) {
      if (m === "2026-01") return { ganho: 10000, vendas: 5000000, sem_alocacao: 0 };
      if (m === "2026-02") return { ganho: -5000, vendas: 0, sem_alocacao: 0 };
      return { ganho: 0, vendas: 0, sem_alocacao: 0 };
    };
  `);

  const pendente = valorContexto(contexto, 'simularComumAte("2026-02")');
  assert.equal(pendente.saldo_abertura, 0);
  assert.equal(pendente.aplic_abertura["2026-01"], undefined);
  assert.equal(pendente.pool_corrente, 5000);
  assert.equal(pendente.pool, 5000);

  valorContexto(contexto, 'state.abertura_comum.status = "homologado";');
  const homologado = valorContexto(contexto, 'simularComumAte("2026-02")');
  assert.equal(homologado.aplic_abertura["2026-01"], 10000);
  assert.equal(homologado.saldo_abertura, 60646);
  assert.equal(homologado.pool_corrente, 5000);
  assert.equal(homologado.pool, 65646);
  assert.equal(valorContexto(contexto, 'simularCreditosAte("2026-02").saldos.abertura'), undefined);
});

test("saldos historicos pendentes tornam a apuracao provisoria e nao compensam", () => {
  const { contexto } = criarContexto();
  valorContexto(contexto, `
    state.abertura = {
      id: "ab-dt-1", valor: 3158937, data_base: "31/12/2025",
      inicio_utilizacao: "2026-01", ano_calendario: 2025, exercicio: 2026,
      modalidade: "day_trade", referencia: "Concilia??o IRPF", observacao: "",
      responsavel: "Teste", evidencias: [], status: "pendente_conciliacao",
      homologacao: null, created_at: new Date().toISOString()
    };
    state.abertura_comum = {
      id: "ab-comum-1", valor: 70646, data_base: "31/12/2025",
      inicio_utilizacao: "2026-01", ano_calendario: 2025, exercicio: 2026,
      modalidade: "comum", referencia: "Concilia??o IRPF", observacao: "",
      responsavel: "Teste", evidencias: [], status: "pendente_conciliacao",
      homologacao: null, created_at: new Date().toISOString()
    };
    state.notas = [{ id: "n1", modo: "day_trade_futuros", data_pregao: "2026-01-10", total_liquido: 300000 }];
    document.getElementById("f_mes").value = "2026-01";
  `);
  const ap = valorContexto(contexto, 'calcularApuracao("2026-01")');
  assert.equal(ap.resultadoProvisorio, true);
  assert.deepEqual(Array.from(ap.saldosHistoricosPendentes), ["Day Trade", "operações comuns"]);
  assert.equal(ap.aplicadoLotes, 0);
  valorContexto(contexto, "apurar();");
  const html = valorContexto(contexto, 'document.getElementById("apuraRes").innerHTML');
  assert.ok(html.includes("Resultado provisório"));
  assert.ok(html.includes("Day Trade"));
  assert.ok(html.includes("operações comuns"));
});

test("backup preserva saldo de abertura comum e compatibiliza backup antigo", () => {
  const { contexto } = criarContexto();
  valorContexto(contexto, `
    state.abertura_comum = {
      id: "ab-comum-1", valor: 70646, data_base: "31/12/2025",
      inicio_utilizacao: "2026-01", ano_calendario: 2025, exercicio: 2026,
      modalidade: "comum", referencia: "Conciliação IRPF", observacao: "pendente",
      responsavel: "Teste", evidencias: [], status: "pendente_conciliacao",
      homologacao: null, created_at: new Date().toISOString()
    };
    exportar();
  `);
  const backup = valorContexto(contexto, "JSON.parse(__ultimoExport)");
  assert.equal(backup.abertura_comum.valor, 70646);
  assert.equal(backup.abertura_comum.status, "pendente_conciliacao");
  const normalizado = valorContexto(contexto, "validarBackup(JSON.parse(__ultimoExport))");
  assert.equal(normalizado.abertura_comum.valor, 70646);
  assert.equal(valorContexto(contexto, 'validarBackup({ schema: "fiscal-site-v1", notas: [], lotes: [], comp: { comum_acum: 0 }, audit: [] }).abertura_comum'), null);
});

test("backup preserva lote remoto com ano de origem desconhecido", () => {
  const { contexto } = criarContexto();
  const normalizado = valorContexto(contexto, `
    validarBackup({
      schema: "fiscal-site-v1",
      notas: [],
      lotes: [{
        id: "legacy-unknown-year",
        origin_year: null,
        origin_month: null,
        valor_original: 500000,
        valor_ja_compensado: 0,
        evidencias: [],
        status: "pendente_conciliacao",
        homologacao: null,
        movimentos: [],
        kind: "prejuizo",
        modality: "day_trade",
        source_kind: "relato_operador",
        creation_reason: "Crédito legado declarado sem compensação inicial.",
        created_at: "2026-12-18T12:00:00.000Z"
      }],
      comp: { comum_acum: 0 },
      audit: []
    })
  `);
  assert.equal(normalizado.lotes.length, 1);
  assert.equal(normalizado.lotes[0].origin_year, null);
  assert.equal(normalizado.lotes[0].creation_reason, "Crédito legado declarado sem compensação inicial.");
  assert.throws(() => valorContexto(contexto, `
    validarBackup({
      schema: "fiscal-site-v1",
      notas: [],
      lotes: [{
        id: "legacy-month-without-year",
        origin_year: null,
        origin_month: 7,
        valor_original: 500000,
        valor_ja_compensado: 0,
        evidencias: [],
        status: "pendente_conciliacao",
        homologacao: null,
        movimentos: [],
        kind: "prejuizo",
        modality: "day_trade",
        source_kind: "relato_operador",
        creation_reason: "Crédito legado declarado sem compensação inicial.",
        created_at: "2026-12-18T12:00:00.000Z"
      }],
      comp: { comum_acum: 0 },
      audit: []
    })
  `), /mês de origem exige ano de origem/);
});

test("painel-resumo exibe DARF e resultado Day Trade anual", () => {
  const { contexto } = criarContexto();

  valorContexto(contexto, `
    state.abertura = {
      id: "ab-1", valor: 1000000, data_base: "31/12/2025",
      inicio_utilizacao: "2026-01", ano_calendario: 2025, exercicio: 2026,
      modalidade: "day_trade", referencia: "Declarações apresentadas pelo usuário",
      responsavel: "Teste", evidencias: ["Saldo conferido pelo responsável"],
      status: "homologado", homologacao: { who: "Teste", at: new Date().toISOString(), evidence: "Saldo conferido", confirmacao_responsavel: true },
      created_at: new Date().toISOString()
    };
    state.conferencias = {
      "2026-01": { status: "conferido", at: new Date().toISOString(), who: "Teste", note: "ok" },
      "2026-02": { status: "conferido", at: new Date().toISOString(), who: "Teste", note: "ok" },
      "2026-03": { status: "conferido", at: new Date().toISOString(), who: "Teste", note: "ok" }
    };
    state.notas = [
      { id: "n1", modo: "day_trade_futuros", data_pregao: "2026-01-10", total_liquido: 300000 },
      { id: "n2", modo: "day_trade_futuros", data_pregao: "2026-02-10", total_liquido: -200000 },
      { id: "n3", modo: "day_trade_futuros", data_pregao: "2026-03-10", total_liquido: 400000 }
    ];
    document.getElementById("f_mes").value = "2026-03";
  `);

  valorContexto(contexto, "atualizarPainelApuracao();");

  assert.equal(valorContexto(contexto, 'document.getElementById("painelDarf").textContent'), "R$ 0,00");
  assert.equal(valorContexto(contexto, 'document.getElementById("painelSaldo").textContent'), "R$ 5.000,00");
  assert.equal(valorContexto(contexto, 'document.getElementById("painelPrejuizoAnterior").textContent'), "R$ 3.000,00");
  assert.match(valorContexto(contexto, 'document.getElementById("painelDarfInfo").textContent'), /Vencimento: 30\/04\/2026/);
  assert.match(valorContexto(contexto, 'document.getElementById("painelDarfInfo").textContent'), /código 6015/);
  assert.equal(valorContexto(contexto, 'document.getElementById("painelApuracaoAviso").hidden'), true);
});

test("painel-resumo identifica competência pendente como provisório", () => {
  const { contexto } = criarContexto();

  valorContexto(contexto, `
    state.abertura = {
      id: "ab-1", valor: 1000000, data_base: "31/12/2025",
      inicio_utilizacao: "2026-01", ano_calendario: 2025, exercicio: 2026,
      modalidade: "day_trade", referencia: "Declarações apresentadas pelo usuário",
      responsavel: "Teste", evidencias: ["Saldo conferido pelo responsável"],
      status: "homologado", homologacao: { who: "Teste", at: new Date().toISOString(), evidence: "Saldo conferido", confirmacao_responsavel: true },
      created_at: new Date().toISOString()
    };
    state.conferencias = {
      "2026-01": { status: "pendente", at: new Date().toISOString(), who: "Teste", note: "pendente" }
    };
    state.notas = [
      { id: "n1", modo: "day_trade_futuros", data_pregao: "2026-01-10", total_liquido: 300000 },
      { id: "n2", modo: "day_trade_futuros", data_pregao: "2026-02-10", total_liquido: 100000 }
    ];
    document.getElementById("f_mes").value = "2026-02";
  `);

  valorContexto(contexto, "atualizarPainelApuracao();");

  const aviso = valorContexto(contexto, 'document.getElementById("painelApuracaoAviso")');
  assert.equal(aviso.hidden, false);
  assert.match(aviso.innerHTML, /Resultado provisório/);
  assert.match(aviso.innerHTML, /2026-01/);
  assert.match(valorContexto(contexto, 'document.getElementById("painelDarfInfo").textContent'), /Nenhum DARF a pagar/);
});

test("painel-resumo atualiza após inclusão de nota", () => {
  const { contexto } = criarContexto();

  prepararFormularioNota(contexto, "2026-01-10", "100,00");
  valorContexto(contexto, 'document.getElementById("f_mes").value = "2026-01";');
  valorContexto(contexto, "salvarNota();");
  valorContexto(contexto, "atualizarPainelApuracao();");

  assert.equal(valorContexto(contexto, "state.notas[0].classification_schema"), "fiscal-note-classification-v1");
  assert.equal(valorContexto(contexto, "state.notas[0].market"), "futuros");
  assert.equal(valorContexto(contexto, "state.notas[0].entry_model"), "futuros_v1");
  assert.equal(valorContexto(contexto, "state.notas[0].linhas[0].tax_modality"), "day_trade");
  assert.equal(valorContexto(contexto, "state.notas[0].linhas[0].operational_strategy"), "nao_informada");
  assert.equal(valorContexto(contexto, 'document.getElementById("painelDarf").textContent'), "R$ 19,00");
  assert.equal(valorContexto(contexto, 'document.getElementById("painelSaldo").textContent'), "R$ 100,00");
  assert.match(valorContexto(contexto, 'document.getElementById("painelDarfInfo").textContent'), /Vencimento: 27\/02\/2026/);
});


test("painel: marcação como conferido remove aviso provisório imediatamente", () => {
  const { contexto } = criarContexto();

  valorContexto(contexto, `
    state.abertura = {
      id: "ab-1", valor: 1000000, data_base: "31/12/2025",
      inicio_utilizacao: "2026-01", ano_calendario: 2025, exercicio: 2026,
      modalidade: "day_trade", referencia: "Declarações apresentadas pelo usuário",
      responsavel: "Teste", evidencias: ["Saldo conferido pelo responsável"],
      status: "homologado", homologacao: { who: "Teste", at: new Date().toISOString(), evidence: "Saldo conferido", confirmacao_responsavel: true },
      created_at: new Date().toISOString()
    };
    state.conferencias = {
      "2026-01": { status: "pendente", at: new Date().toISOString(), who: "Teste", note: "pendente" }
    };
    state.notas = [
      { id: "n1", modo: "day_trade_futuros", data_pregao: "2026-01-10", total_liquido: 300000 },
      { id: "n2", modo: "day_trade_futuros", data_pregao: "2026-02-10", total_liquido: 100000 }
    ];
    document.getElementById("f_mes").value = "2026-02";
  `);

  valorContexto(contexto, "atualizarPainelApuracao();");
  assert.equal(valorContexto(contexto, 'document.getElementById("painelApuracaoAviso").hidden'), false);

  definirPrompt(contexto, "Responsável Teste");
  valorContexto(contexto, 'marcarConferencia("2026-01", "conferido");');
  assert.equal(valorContexto(contexto, 'document.getElementById("painelApuracaoAviso").hidden'), true);
});

test("painel: marcação como sem operações atualiza o aviso imediatamente", () => {
  const { contexto } = criarContexto();

  valorContexto(contexto, `
    state.conferencias = {
      "2026-01": { status: "pendente", at: new Date().toISOString(), who: "Teste", note: "pendente" }
    };
    state.notas = [
      { id: "n1", modo: "day_trade_futuros", data_pregao: "2026-02-10", total_liquido: 100000 }
    ];
    document.getElementById("f_mes").value = "2026-02";
  `);

  definirPrompt(contexto, "Responsável Teste");
  valorContexto(contexto, 'marcarConferencia("2026-01", "sem_operacoes");');
  assert.equal(valorContexto(contexto, 'state.conferencias["2026-01"].status'), "sem_operacoes");
  assert.equal(valorContexto(contexto, 'document.getElementById("painelApuracaoAviso").hidden'), true);
});

test("painel: aviso permanece se outra competência continuar pendente", () => {
  const { contexto } = criarContexto();

  valorContexto(contexto, `
    state.conferencias = {
      "2026-01": { status: "pendente", at: new Date().toISOString(), who: "Teste", note: "pendente" },
      "2026-02": { status: "pendente", at: new Date().toISOString(), who: "Teste", note: "pendente" }
    };
    state.notas = [
      { id: "n1", modo: "day_trade_futuros", data_pregao: "2026-03-10", total_liquido: 100000 }
    ];
    document.getElementById("f_mes").value = "2026-03";
  `);

  definirPrompt(contexto, "Responsável Teste");
  valorContexto(contexto, 'marcarConferencia("2026-01", "conferido");');
  const aviso = valorContexto(contexto, 'document.getElementById("painelApuracaoAviso")');
  assert.equal(aviso.hidden, false);
  assert.match(aviso.innerHTML, /2026-02/);
});

test("painel: homologação de lote legado não altera o saldo disponível", () => {
  const { contexto } = criarContexto();

  valorContexto(contexto, `
    state.lotes = [
      { id: "legacy-1", origin_year: 2024, valor_original: 500000, valor_ja_compensado: 0, status: "pendente_conciliacao", movimentos: [] }
    ];
    state.abertura = {
      id: "ab-1", valor: 1000000, data_base: "31/12/2025",
      inicio_utilizacao: "2026-01", ano_calendario: 2025, exercicio: 2026,
      modalidade: "day_trade", referencia: "Declarações apresentadas pelo usuário",
      responsavel: "Teste", evidencias: ["Saldo conferido pelo responsável"],
      status: "homologado", homologacao: { who: "Teste", at: new Date().toISOString(), evidence: "Saldo conferido", confirmacao_responsavel: true },
      created_at: new Date().toISOString()
    };
    state.notas = [
      { id: "n1", modo: "day_trade_futuros", data_pregao: "2026-01-10", total_liquido: 100000 }
    ];
    document.getElementById("f_mes").value = "2026-01";
  `);

  valorContexto(contexto, "renderLotes();");
  valorContexto(contexto, "atualizarPainelApuracao();");
  const saldoAntes = valorContexto(contexto, 'document.getElementById("painelSaldo").textContent');
  definirPrompt(contexto, "evidencia independente com mais de dez caracteres");
  valorContexto(contexto, '(() => { const b = document.getElementById("tLotes_tbody").querySelectorAll("[data-hom]")[0]; if (b && typeof b.onclick === "function") b.onclick(); })();');
  const saldoDepois = valorContexto(contexto, 'document.getElementById("painelSaldo").textContent');

  assert.equal(saldoAntes, saldoDepois);
  assert.equal(valorContexto(contexto, 'state.lotes[0].status'), "homologado");
});

test("painel: rejeição de lote legado não altera o saldo disponível", () => {
  const { contexto } = criarContexto();

  valorContexto(contexto, `
    state.lotes = [
      { id: "legacy-1", origin_year: 2024, valor_original: 500000, valor_ja_compensado: 0, status: "pendente_conciliacao", movimentos: [] }
    ];
    state.abertura = {
      id: "ab-1", valor: 1000000, data_base: "31/12/2025",
      inicio_utilizacao: "2026-01", ano_calendario: 2025, exercicio: 2026,
      modalidade: "day_trade", referencia: "Declarações apresentadas pelo usuário",
      responsavel: "Teste", evidencias: ["Saldo conferido pelo responsável"],
      status: "homologado", homologacao: { who: "Teste", at: new Date().toISOString(), evidence: "Saldo conferido", confirmacao_responsavel: true },
      created_at: new Date().toISOString()
    };
    state.notas = [
      { id: "n1", modo: "day_trade_futuros", data_pregao: "2026-01-10", total_liquido: 100000 }
    ];
    document.getElementById("f_mes").value = "2026-01";
  `);

  valorContexto(contexto, "renderLotes();");
  definirPrompt(contexto, "evidencia independente com mais de dez caracteres");
  valorContexto(contexto, '(() => { const b = document.getElementById("tLotes_tbody").querySelectorAll("[data-rej]")[0]; if (b && typeof b.onclick === "function") b.onclick(); })();');

  assert.equal(valorContexto(contexto, 'state.lotes[0].status'), "rejeitado");
  const sim = valorContexto(contexto, 'simularCreditosAte("2026-01")');
  assert.equal(sim.aplic["legacy-1"], undefined);
});

test("painel: calcularApuracao repetido não altera estado nem movimentos", () => {
  const { contexto } = criarContexto();

  valorContexto(contexto, `
    state.abertura = {
      id: "ab-1", valor: 3158937, data_base: "31/12/2025",
      inicio_utilizacao: "2026-01", ano_calendario: 2025, exercicio: 2026,
      modalidade: "day_trade", referencia: "Declarações apresentadas pelo usuário",
      responsavel: "Teste", evidencias: ["Saldo conferido pelo responsável"],
      status: "homologado", homologacao: { who: "Teste", at: new Date().toISOString(), evidence: "Saldo conferido", confirmacao_responsavel: true },
      created_at: new Date().toISOString()
    };
    state.notas = [
      { id: "n1", modo: "day_trade_futuros", data_pregao: "2026-12-03", total_liquido: -1876 }
    ];
    document.getElementById("f_mes").value = "2026-12";
  `);

  const antes = valorContexto(contexto, 'JSON.stringify(state)');
  const a = valorContexto(contexto, 'calcularApuracao("2026-12")');
  const b = valorContexto(contexto, 'calcularApuracao("2026-12")');
  const depois = valorContexto(contexto, 'JSON.stringify(state)');

  assert.deepEqual(a, b);
  assert.equal(antes, depois);
  assert.equal(a.totalDarf, 0);
  assert.equal((a.sim.saldos.abertura || 0) + a.sim.pool, 3160813);
});

test("painel: resultado anual Day Trade corresponde à soma líquida usada no Risco", () => {
  const { contexto } = criarContexto();

  valorContexto(contexto, `
    const ano = String(new Date().getFullYear());
    const anoAnterior = String(new Date().getFullYear() - 1);
    state.notas = [
      { id: "dt-positivo", modo: "day_trade_futuros", data_pregao: ano + "-01-10", total_liquido: 12500 },
      { id: "dt-negativo", modo: "day_trade_futuros", data_pregao: ano + "-02-10", total_liquido: -2500 },
      { id: "avista", modo: "acoes_a_vista", data_pregao: ano + "-03-10", total_liquido: 90000 },
      { id: "dt-anterior", modo: "day_trade_futuros", data_pregao: anoAnterior + "-12-10", total_liquido: 70000 }
    ];
    document.getElementById("f_mes").value = "";
  `);

  valorContexto(contexto, "atualizarPainelApuracao();");

  assert.equal(valorContexto(contexto, 'document.getElementById("painelSaldo").textContent'), "R$ 100,00");
});

test("painel: dezembro separa o saldo do ano e o saldo de prejuízo acumulado", () => {
  const { contexto } = criarContexto();

  valorContexto(contexto, `
    state.abertura = {
      id: "ab-1", valor: 3158937, data_base: "31/12/2025",
      inicio_utilizacao: "2026-01", ano_calendario: 2025, exercicio: 2026,
      modalidade: "day_trade", referencia: "Declarações apresentadas pelo usuário",
      responsavel: "Teste", evidencias: ["Saldo conferido pelo responsável"],
      status: "homologado", homologacao: { who: "Teste", at: new Date().toISOString(), evidence: "Saldo conferido", confirmacao_responsavel: true },
      created_at: new Date().toISOString()
    };
    state.notas = [
      { id: "n1", modo: "day_trade_futuros", data_pregao: "2026-12-03", total_liquido: -1876 }
    ];
    document.getElementById("f_mes").value = "2026-12";
  `);

  valorContexto(contexto, "atualizarPainelApuracao();");

  assert.equal(valorContexto(contexto, 'document.getElementById("painelDarf").textContent'), "R$ 0,00");
  assert.equal(valorContexto(contexto, 'document.getElementById("painelSaldo").textContent'), "R$ -18,76");
  assert.equal(valorContexto(contexto, 'document.getElementById("painelPrejuizoAnterior").textContent'), "R$ 31.589,37");
  assert.match(fs.readFileSync(INDEX, "utf8"), /<div class="k">Saldo de prejuízo acumulado<\/div>/);
  assert.equal(valorContexto(contexto, 'document.getElementById("painelPrejuizoAnteriorInfo").textContent'), "Saldo consolidado homologado em 31/12/2025, disponível para compensação nos períodos seguintes.");
  assert.match(valorContexto(contexto, 'document.getElementById("painelDarfInfo").textContent'), /Nenhum DARF a pagar/);
});


test("recuperação: localStorage inválido bloqueia gravação", () => {
  const { contexto } = criarContexto({ armazenamentoInicial: "{invalid json" });
  valorContexto(contexto, "load();");

  assert.equal(valorContexto(contexto, "dadosLocaisInvalidos"), true);
  assert.equal(valorContexto(contexto, "state.notas.length"), 0);
  assert.equal(valorContexto(contexto, "save()"), false);
});

test("save no harness mantém estado em memória sem gravar localStorage", () => {
  const original = JSON.stringify({
    schema: "fiscal-site-v1",
    notas: [{ id: "n1", modo: "day_trade_futuros", data_pregao: "2026-01-10", total_liquido: 100000, salva_em: "2026-01-10T12:00:00Z" }],
    lotes: [],
    comp: { comum_acum: 0 },
    audit: []
  });
  const { contexto } = criarContexto({ armazenamentoInicial: original });
  valorContexto(contexto, "load();");
  const conteudoOriginal = valorContexto(contexto, 'localStorage.getItem("fiscal-robosinais-v1:owner-teste")');

  valorContexto(contexto, 'state.notas[0].id = "alterada-em-memoria";');
  assert.equal(valorContexto(contexto, "save()"), true);
  assert.equal(valorContexto(contexto, "globalThis.__estadoArmazenamento.escritas"), 0);
  assert.equal(valorContexto(contexto, 'localStorage.getItem("fiscal-robosinais-v1:owner-teste")'), conteudoOriginal);
  assert.equal(valorContexto(contexto, 'state.notas[0].id'), "alterada-em-memoria");
});

test("importação no harness afeta apenas a memória e não grava o backup no localStorage", () => {
  const backupA = JSON.stringify({
    schema: "fiscal-site-v1",
    notas: [{ id: "n1", modo: "day_trade_futuros", data_pregao: "2026-01-10", total_liquido: 100000, salva_em: "2026-01-10T12:00:00Z" }],
    lotes: [], comp: { comum_acum: 0 }, audit: []
  });
  const backupB = JSON.stringify({
    schema: "fiscal-site-v1",
    notas: [{ id: "n2", modo: "day_trade_futuros", data_pregao: "2026-02-10", total_liquido: 200000, salva_em: "2026-02-10T12:00:00Z" }],
    lotes: [], comp: { comum_acum: 0 }, audit: []
  });
  const { contexto } = criarContexto({ armazenamentoInicial: backupA });
  valorContexto(contexto, "load();");
  valorContexto(contexto, `globalThis.__ultimoAlerta = ""; importar({ content: ${JSON.stringify(backupB)} });`);

  assert.match(valorContexto(contexto, "globalThis.__ultimoAlerta"), /Importado:/);
  assert.equal(valorContexto(contexto, "state.notas[0].id"), "n2");
  assert.equal(valorContexto(contexto, "globalThis.__estadoArmazenamento.escritas"), 0);
  assert.equal(valorContexto(contexto, 'JSON.parse(localStorage.getItem("fiscal-robosinais-v1:owner-teste")).notas[0].id'), "n1");
});

test("sem ponte remota válida save bloqueia e não recorre ao localStorage", () => {
  const original = JSON.stringify({
    schema: "fiscal-site-v1",
    notas: [{ id: "n1" }], lotes: [], comp: { comum_acum: 0 }, audit: []
  });
  const { contexto } = criarContexto({ armazenamentoInicial: original });
  valorContexto(contexto, "load(); window.__FISCAL_TESTE_LOCAL__ = false;");
  const conteudoOriginal = valorContexto(contexto, 'localStorage.getItem("fiscal-robosinais-v1:owner-teste")');

  assert.equal(valorContexto(contexto, "save()"), false);
  assert.equal(valorContexto(contexto, "globalThis.__estadoArmazenamento.escritas"), 0);
  assert.equal(valorContexto(contexto, 'localStorage.getItem("fiscal-robosinais-v1:owner-teste")'), conteudoOriginal);
});

test("importação sem ponte remota falha fechada e preserva a cópia local anterior", () => {
  const backupA = JSON.stringify({
    schema: "fiscal-site-v1",
    notas: [{ id: "n1", modo: "day_trade_futuros", data_pregao: "2026-01-10", total_liquido: 100000, salva_em: "2026-01-10T12:00:00Z" }],
    lotes: [], comp: { comum_acum: 0 }, audit: []
  });
  const backupB = JSON.stringify({
    schema: "fiscal-site-v1",
    notas: [{ id: "n2", modo: "day_trade_futuros", data_pregao: "2026-02-10", total_liquido: 200000, salva_em: "2026-02-10T12:00:00Z" }],
    lotes: [], comp: { comum_acum: 0 }, audit: []
  });
  const { contexto } = criarContexto({ armazenamentoInicial: backupA });
  valorContexto(contexto, "load(); window.__FISCAL_TESTE_LOCAL__ = false;");
  valorContexto(contexto, `globalThis.__ultimoAlerta = ""; importar({ content: ${JSON.stringify(backupB)} });`);

  assert.match(valorContexto(contexto, "globalThis.__ultimoAlerta"), /Não foi possível persistir/);
  assert.equal(valorContexto(contexto, "state.notas[0].id"), "n1");
  assert.equal(valorContexto(contexto, "globalThis.__estadoArmazenamento.escritas"), 0);
  assert.equal(valorContexto(contexto, 'JSON.parse(localStorage.getItem("fiscal-robosinais-v1:owner-teste")).notas[0].id'), "n1");
});

test("limpeza local remove somente namespaces legados Fiscal e Risco", () => {
  const { contexto } = criarContexto();
  valorContexto(contexto, `
    const chaves = [
      "fiscal-robosinais-v1",
      "fiscal-robosinais-v1:owner-teste",
      "fiscal-robosinais-v1:outro-owner",
      "fiscal-risco-v1",
      "fiscal-risco-v1:owner-teste",
      "fiscal-auth-session-v1",
      "sb-project-auth-token",
      "other-app"
    ];
    chaves.forEach((chave) => __armazenamento.set(chave, "preservar"));
  `);

  assert.equal(valorContexto(contexto, "fiscalListarChavesLegadasLocalStorage().length"), 5);
  assert.equal(valorContexto(contexto, "limparDadosFiscaisLegadosDesteDispositivo()"), true);
  assert.equal(valorContexto(contexto, "fiscalListarChavesLegadasLocalStorage().length"), 0);
  assert.equal(valorContexto(contexto, 'localStorage.getItem("fiscal-auth-session-v1")'), "preservar");
  assert.equal(valorContexto(contexto, 'localStorage.getItem("sb-project-auth-token")'), "preservar");
  assert.equal(valorContexto(contexto, 'localStorage.getItem("other-app")'), "preservar");
  assert.equal(valorContexto(contexto, "globalThis.__estadoArmazenamento.escritas"), 0);
  assert.match(valorContexto(contexto, "globalThis.__ultimoAlerta"), /5 chave/);
});

test("limpeza local cancelada não remove nenhuma chave", () => {
  const { contexto } = criarContexto();
  valorContexto(contexto, `
    __armazenamento.set("fiscal-robosinais-v1:owner-teste", "preservar");
    __armazenamento.set("fiscal-risco-v1", "preservar");
    confirm = function () { return false; };
  `);

  assert.equal(valorContexto(contexto, "limparDadosFiscaisLegadosDesteDispositivo()"), false);
  assert.equal(valorContexto(contexto, "fiscalListarChavesLegadasLocalStorage().length"), 2);
  assert.equal(valorContexto(contexto, 'localStorage.getItem("fiscal-robosinais-v1:owner-teste")'), "preservar");
  assert.equal(valorContexto(contexto, 'localStorage.getItem("fiscal-risco-v1")'), "preservar");
  assert.equal(valorContexto(contexto, "globalThis.__estadoArmazenamento.escritas"), 0);
});

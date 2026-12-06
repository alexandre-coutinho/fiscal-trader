import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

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
      if (selector === "#tLotes tbody") return obter("tLotes_tbody");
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

function criarContexto() {
  const documento = criarDocumento();
  const armazenamento = new Map();
  const localStorage = {
    getItem(chave) {
      return armazenamento.has(chave) ? armazenamento.get(chave) : null;
    },
    setItem(chave, valor) {
      armazenamento.set(chave, String(valor));
    },
    removeItem(chave) {
      armazenamento.delete(chave);
    }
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
    document: documento,
    localStorage,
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
    alert() {},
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

test("lotes legados não são aplicados automaticamente", () => {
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
  assert.equal(sim.aplic["legacy-1"], undefined);
  assert.equal(sim.aplic.abertura, undefined);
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

  assert.equal(valorContexto(contexto, 'state.abertura.status'), "homologado");
  assert.equal(valorContexto(contexto, "state.abertura.valor"), 1000000);
  assert.equal(valorContexto(contexto, 'state.abertura.data_base'), "31/12/2025");
  assert.equal(valorContexto(contexto, 'state.abertura.inicio_utilizacao'), "2026-01");
  assert.equal(valorContexto(contexto, 'state.abertura.ano_calendario'), 2025);
  assert.equal(valorContexto(contexto, 'state.abertura.exercicio'), 2026);
  assert.ok(valorContexto(contexto, 'state.abertura.created_at'));

  const sim = valorContexto(contexto, 'simularCreditosAte("2026-01")');
  assert.equal(sim.saldos.abertura, 1000000);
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

  assert.equal(valorContexto(contexto, 'state.abertura.status'), "homologado");
  assert.equal(valorContexto(contexto, 'state.abertura.responsavel'), "operador");
  assert.equal(valorContexto(contexto, 'state.abertura.homologacao.who'), "operador");
  assert.equal(valorContexto(contexto, 'state.abertura.homologacao.confirmacao_responsavel'), true);
  assert.ok(valorContexto(contexto, 'state.abertura.homologacao.at'));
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
  assert.equal(valorContexto(contexto, 'state.abertura.status'), "homologado");

  const sim = valorContexto(contexto, 'simularCreditosAte("2026-01")');
  assert.equal(sim.saldos.abertura, 1000000);
});

test("compatibilidade de backups antigos e novos com saldo simplificado", () => {
  const { contexto } = criarContexto();

  const backupAntigo = JSON.stringify({
    schema: "fiscal-site-v1",
    notas: [{ id: "n1", modo: "day_trade_futuros", data_pregao: "2026-01-10", total_liquido: 100000 }],
    lotes: [{ id: "l1", origin_year: 2024, valor_original: 500000, valor_ja_compensado: 0, status: "pendente_conciliacao" }],
    comp: { comum_acum: 0 },
    audit: []
  });

  valorContexto(contexto, `importar({ content: ${JSON.stringify(backupAntigo)} });`);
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
  valorContexto(contexto, `importar({ content: ${JSON.stringify(exportado)} });`);

  assert.equal(valorContexto(contexto, "state.abertura.status"), "homologado");
  assert.equal(valorContexto(contexto, "state.abertura.valor"), 1000000);
  assert.equal(valorContexto(contexto, "state.abertura.responsavel"), "operador");
  assert.ok(valorContexto(contexto, "state.abertura.homologacao.at"));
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

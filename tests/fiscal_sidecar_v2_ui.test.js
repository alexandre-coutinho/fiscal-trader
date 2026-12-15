"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");

const ROOT = require("node:path").join(__dirname, "..");
const INDEX = fs.readFileSync(require("node:path").join(ROOT, "site-fiscal", "index.html"), "utf8");
const V3 = require("../site-fiscal/fiscal-nota-v3.js");
const Classificacao = require("../site-fiscal/fiscal-nota-classificacao.js");
const FIXTURE = require("./fixtures/nota-v3-sintetica.js");

function functionSource(name, nextName) {
  const start = INDEX.indexOf("function " + name + "(");
  const end = INDEX.indexOf("function " + nextName + "(", start + 1);
  assert.notEqual(start, -1, name + " missing");
  assert.notEqual(end, -1, nextName + " missing");
  return INDEX.slice(start, end);
}

test("nota salva registra a origem manual e a importacao PDF marca pdf_import", function () {
  assert.match(INDEX, /let origemNotaFormularioAtual = "manual";/);
  assert.match(INDEX, /origem_dados:\s*origemNotaFormularioAtual/);
  assert.match(INDEX, /function aplicarImportacaoPdf\(resultado\)\s*\{\s*origemNotaFormularioAtual = "pdf_import";/);
  assert.match(INDEX, /function iniciarNovaNotaManualUI\(\)/);
  assert.match(functionSource("iniciarNovaNotaManualUI", "aplicarImportacaoPdf"), /origemNotaFormularioAtual = "manual";/);
});

test("validador preserva a origem e não classifica registros históricos", function () {
  const start = INDEX.indexOf("function validarNota(nota) {");
  const end = INDEX.indexOf("function validarAbertura(", start);
  assert.notEqual(start, -1);
  assert.ok(end > start);
  const source = INDEX.slice(start, end);

  const sandbox = {
    FiscalNotaClassificacao: Classificacao,
    ehObjetoSimples: (x) => x !== null && typeof x === "object" && !Array.isArray(x),
    temChavePerigosa: () => false,
    chavesDesconhecidas: (obj, allow) => Object.keys(obj).some((key) => !allow.has(key)),
    validarIdSeguro: (x) => x,
    validarTextoSeguro: (x) => x,
    MODOS_NOTA: ["acoes_a_vista", "day_trade_futuros"],
    MAX_LINHAS_NOTA: 500,
    validarArray: (x) => x,
    validarLinhaNota: (x) => x,
    validarResumoNota: (x) => x,
    validarInteiroSeguro: (x) => x,
    validarDataIso: (x) => x,
    validarDataHoraIso: (x) => x
  };
  const vm = require("node:vm");
  vm.createContext(sandbox);
  vm.runInContext(source + "\nthis.validarNotaTeste = validarNota;", sandbox);

  const base = {
    id: "123e4567-e89b-42d3-a456-426614174000",
    modo: "acoes_a_vista",
    nr_nota: "123",
    folha: "1",
    data_pregao: "2026-12-14",
    corretora: "Corretora",
    nr_corretora: "",
    linhas: [],
    resumo: { r: {}, dc: {} },
    total_liquido: -100,
    total_conferencia: null,
    salva_em: "2026-12-14T12:00:00.000Z"
  };

  const legado = sandbox.validarNotaTeste({ ...base });
  assert.equal(legado.origem_dados, undefined);

  const manual = sandbox.validarNotaTeste({ ...base, origem_dados: "manual" });
  assert.equal(manual.origem_dados, "manual");

  const pdf = sandbox.validarNotaTeste({ ...base, origem_dados: "pdf_import" });
  assert.equal(pdf.origem_dados, "pdf_import");

  assert.throws(
    () => sandbox.validarNotaTeste({ ...base, origem_dados: "desconhecida" }),
    /origem de nota inválida/
  );
});

test("validador preserva classificação canônica aditiva e rejeita conflito de mercado", function () {
  const start = INDEX.indexOf("function validarNota(nota) {");
  const end = INDEX.indexOf("function validarAbertura(", start);
  const source = INDEX.slice(start, end);
  const vm = require("node:vm");
  const sandbox = {
    FiscalNotaClassificacao: Classificacao,
    ehObjetoSimples: (x) => x !== null && typeof x === "object" && !Array.isArray(x),
    temChavePerigosa: () => false,
    chavesDesconhecidas: (obj, allow) => Object.keys(obj).some((key) => !allow.has(key)),
    validarIdSeguro: (x) => x,
    validarTextoSeguro: (x) => x,
    MODOS_NOTA: ["acoes_a_vista", "day_trade_futuros"],
    MAX_LINHAS_NOTA: 500,
    validarArray: (x) => x,
    validarLinhaNota: (x) => x,
    validarResumoNota: (x) => x,
    validarInteiroSeguro: (x) => x,
    validarDataIso: (x) => x,
    validarDataHoraIso: (x) => x
  };
  vm.createContext(sandbox);
  vm.runInContext(source + "\nthis.validarNotaTeste = validarNota;", sandbox);

  const linha = {
    id: "linha-1", lado: "C", mercadoria: "PETR4", qtd: 100,
    preco: "40,32", valor: 403200, dc: "D", taxa: 0,
    modalidade: "common", tax_modality: "comum",
    operational_strategy: "swing_trade"
  };
  const base = {
    id: "123e4567-e89b-42d3-a456-426614174000",
    modo: "acoes_a_vista",
    nr_nota: "123", folha: "1", data_pregao: "2026-12-14",
    corretora: "Clear", nr_corretora: "", linhas: [linha],
    resumo: { r: {}, dc: {} }, total_liquido: -403200,
    total_conferencia: null, salva_em: "2026-12-14T12:00:00.000Z",
    classification_schema: Classificacao.SCHEMA,
    market: "a_vista", entry_model: "acoes_a_vista_v1"
  };
  const resultado = sandbox.validarNotaTeste(base);
  assert.equal(resultado.market, "a_vista");
  assert.equal(resultado.entry_model, "acoes_a_vista_v1");
  assert.equal(resultado.linhas[0].tax_modality, "comum");
  assert.equal(resultado.linhas[0].operational_strategy, "swing_trade");

  assert.throws(
    () => sandbox.validarNotaTeste({ ...base, market: "futuros" }),
    /market diverge do modo legado/
  );
});

test("UI libera registro V2 somente para proveniencia manual e prévia válida", function () {
  const gate = functionSource("preparoAtualizarDisponibilidadeV2", "preparoRegistrarV2UI");
  assert.match(gate, /nota\.origem_dados !== "manual"/);
  assert.match(gate, /nota histórica sem proveniência registrada/);
  assert.match(gate, /nota originada de PDF/);
  assert.match(gate, /preparoResultadoCorresponde\(nota\)/);
  assert.match(gate, /FiscalNotaV3\.adaptarNota/);
  assert.match(gate, /botao\.disabled = false/);
});

test("registro V2 usa apenas prepararEnvelope e registrarEnvelope locais", function () {
  const action = functionSource("preparoRegistrarV2UI", "preparoPrepararUI");
  assert.match(action, /nota\.origem_dados !== "manual"/);
  assert.match(action, /FiscalNotaV3\.adaptarNota/);
  assert.match(action, /sidecar\.prepararEnvelope\(/);
  assert.match(action, /sidecar\.registrarEnvelope\(/);
  assert.match(action, /obterSidecarV2\(owner\)/);
  assert.doesNotMatch(action, /\bfetch\s*\(/);
  assert.doesNotMatch(action, /\.sincronizar\s*\(/);
  assert.doesNotMatch(action, /\.enviar\s*\(/);
  assert.doesNotMatch(action, /create_note_v3|create_note/);
});

test("V3 aceita uma nota manual à vista e bloqueia a mesma nota em Day Trade futuros", function () {
  const nota = FIXTURE.nota();
  nota.origem_dados = "manual";
  const opcoes = FIXTURE.opcoes();
  const manual = V3.adaptarNota(nota, opcoes);
  assert.equal(manual.ok, true, JSON.stringify(manual.bloqueios));

  const futuros = FIXTURE.nota();
  futuros.origem_dados = "manual";
  futuros.modo = "day_trade_futuros";
  const bloqueada = V3.adaptarNota(futuros, opcoes);
  assert.equal(bloqueada.ok, false);
  assert.ok(bloqueada.bloqueios.some((item) => item.codigo === "FUTUROS_BLOQUEADOS"));
});
test("confirmacao de IRRF vazio vira 0,00 no payload V3 sem mutar a nota local", function () {
  const source = functionSource("preparoEntradaAdaptadorV3", "preparoAtualizarDisponibilidadeV2");
  const vm = require("node:vm");
  const catalogos = FIXTURE.opcoes();
  const sandbox = {
    preparoUltimoResultado: {
      irrfVazio: true,
      irrfVazioComoZero: true
    },
    preparoCatalogosResolvidos: {
      broker: catalogos.broker,
      conta: catalogos.conta,
      instrumentos: catalogos.instrumentos
    },
    document: {
      getElementById: function () { return { value: "summary" }; }
    }
  };
  vm.createContext(sandbox);
  vm.runInContext(source + "\nthis.preparoEntradaTeste = preparoEntradaAdaptadorV3;", sandbox);

  const original = FIXTURE.nota();
  original.origem_dados = "manual";
  assert.equal(original.resumo.r.irrf, "");
  const entrada = sandbox.preparoEntradaTeste(original, FIXTURE.OWNER_ID);

  assert.equal(original.resumo.r.irrf, "");
  assert.equal(entrada.nota.resumo.r.irrf, "0,00");
  assert.equal(entrada.opcoes.irrfStatus, "presente");
  assert.equal(entrada.opcoes.irrfNetTreatment, "separado");

  const adaptado = V3.adaptarNota(entrada.nota, entrada.opcoes);
  assert.equal(adaptado.ok, true, JSON.stringify(adaptado.bloqueios));
  assert.equal(adaptado.payload.p_irrf.length, 1);
  assert.equal(adaptado.payload.p_irrf[0].withheld_value_cents, 0);
  assert.equal(adaptado.payload.p_content.header.irrf_section_status, "presente");
});

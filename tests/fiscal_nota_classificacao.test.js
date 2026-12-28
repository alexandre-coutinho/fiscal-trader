"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Classificacao = require("../site-fiscal/fiscal-nota-classificacao.js");

const INDEX = fs.readFileSync(path.join(__dirname, "..", "site-fiscal", "index.html"), "utf8");

function notaLegada(modo, modalidades) {
  return {
    id: "nota-legada-1",
    modo,
    nr_nota: "123",
    folha: "1",
    data_pregao: "2026-12-14",
    corretora: "Clear",
    nr_corretora: "",
    linhas: (modalidades || [""]).map((modalidade, i) => ({
      id: "linha-" + (i + 1),
      lado: "C",
      mercadoria: modo === "day_trade_futuros" ? "WIN Z26" : "PETR4",
      vencimento: "",
      qtd: 1,
      preco: "100,00",
      tipo: "",
      modalidade,
      valor: 10000,
      dc: "D",
      taxa: 0
    })),
    resumo: { r: {}, dc: {} },
    total_liquido: -10000,
    total_conferencia: null,
    salva_em: "2026-12-14T12:00:00.000Z"
  };
}

test("classificação projeta mercado de notas antigas sem modificar o registro", () => {
  const nota = notaLegada("day_trade_futuros", [""]);
  const antes = JSON.stringify(nota);
  const classificacao = Classificacao.classificarNota(nota);

  assert.equal(classificacao.classification_schema, Classificacao.SCHEMA);
  assert.equal(classificacao.market, "futuros");
  assert.equal(classificacao.entry_model, "unificado_legado_v1");
  assert.equal(classificacao.lines[0].tax_modality, "nao_classificado");
  assert.equal(classificacao.lines[0].operational_strategy, "nao_informada");
  assert.equal(classificacao.legacy_projection, true);
  assert.equal(JSON.stringify(nota), antes);
  assert.equal(nota.market, undefined);
  assert.equal(nota.linhas[0].tax_modality, undefined);
});

test("classificação projeta ações à vista e preserva modalidade explícita de cada linha", () => {
  const nota = notaLegada("acoes_a_vista", ["common", "day_trade", ""]);
  const classificacao = Classificacao.classificarNota(nota);

  assert.equal(classificacao.market, "a_vista");
  assert.deepEqual(
    classificacao.lines.map((linha) => linha.tax_modality),
    ["comum", "day_trade", "nao_classificado"]
  );
  assert.ok(classificacao.lines.every((linha) => linha.operational_strategy === "nao_informada"));
});

test("modo legado representa mercado sem presumir modalidade fiscal", () => {
  const nota = notaLegada("day_trade_futuros", [""]);
  const classificacao = Classificacao.classificarNota(nota);

  assert.equal(classificacao.market, "futuros");
  assert.equal(classificacao.lines[0].tax_modality, "nao_classificado");
  assert.equal(classificacao.lines[0].operational_strategy, "nao_informada");
});

test("tipo documental DAY TRADE classifica a linha de Futuros sem alterar o registro legado", () => {
  const nota = notaLegada("day_trade_futuros", [""]);
  nota.linhas[0].tipo = " DAY TRADE ";
  nota.linhas[0].dc = "C";
  nota.linhas[0].valor_signed = 10000;
  const antes = JSON.stringify(nota);

  const classificacao = Classificacao.classificarNota(nota);
  assert.equal(classificacao.market, "futuros");
  assert.equal(classificacao.lines[0].tax_modality, "day_trade");
  assert.equal(classificacao.lines[0].operational_strategy, "nao_informada");
  assert.equal(classificacao.legacy_projection, true);
  assert.equal(JSON.stringify(nota), antes);
  assert.equal(nota.linhas[0].modalidade, "");

  const metadados = Classificacao.criarMetadadosNota(nota, "futuros_v1");
  const canonica = {
    ...nota,
    ...metadados,
    linhas: nota.linhas.map((linha, i) => ({ ...linha, ...metadados.lines[i] }))
  };
  assert.equal(canonica.linhas[0].tax_modality, "day_trade");
  assert.equal(Classificacao.validarNota(canonica), true);
});

test("tipo documental diferente de DAY TRADE não autoriza inferir modalidade", () => {
  const nota = notaLegada("day_trade_futuros", [""]);
  nota.linhas[0].tipo = "AJUSTE";
  const classificacao = Classificacao.classificarNota(nota);
  assert.equal(classificacao.lines[0].tax_modality, "nao_classificado");
  assert.equal(classificacao.lines[0].operational_strategy, "nao_informada");
});

test("tipo documental DAY TRADE bloqueia conflito com modalidade legada comum", () => {
  const nota = notaLegada("day_trade_futuros", ["common"]);
  nota.linhas[0].tipo = "DAY TRADE";
  assert.throws(
    () => Classificacao.classificarNota(nota),
    /diverge da modalidade legada/
  );
});

test("novas notas podem receber modelo de documento específico mantendo os campos legados", () => {
  const nota = notaLegada("acoes_a_vista", ["common", "day_trade"]);
  const metadados = Classificacao.criarMetadadosNota(nota, "acoes_a_vista_v1");

  assert.equal(metadados.classification_schema, Classificacao.SCHEMA);
  assert.equal(metadados.market, "a_vista");
  assert.equal(metadados.entry_model, "acoes_a_vista_v1");
  assert.deepEqual(metadados.lines, [
    { tax_modality: "comum", market: "a_vista", operational_strategy: "nao_informada" },
    { tax_modality: "day_trade", market: "a_vista", operational_strategy: "nao_informada" }
  ]);
  assert.equal(nota.modo, "acoes_a_vista");
  assert.equal(nota.linhas[0].modalidade, "common");
});

test("classificação operacional legada é preservada apenas para compatibilidade", () => {
  const nota = notaLegada("acoes_a_vista", ["common"]);
  nota.linhas[0].operational_strategy = "swing_trade";
  const metadados = Classificacao.criarMetadadosNota(nota, "acoes_a_vista_v1");
  assert.equal(metadados.lines[0].tax_modality, "comum");
  assert.equal(metadados.lines[0].operational_strategy, "swing_trade");

  nota.linhas[0].operational_strategy = "estrategia_invalida";
  assert.throws(
    () => Classificacao.criarMetadadosNota(nota, "acoes_a_vista_v1"),
    /operational_strategy invalida/
  );
});

test("mercado por linha aceita À Vista, Opções e Futuros com códigos canônicos", () => {
  const nota = notaLegada("acoes_a_vista", ["common"]);
  for (const mercado of ["a_vista", "opcoes", "futuro"]) {
    nota.linhas[0].market = mercado;
    const metadados = Classificacao.criarMetadadosNota(nota, "acoes_a_vista_v1");
    assert.equal(metadados.lines[0].market, mercado);
  }
});

test("padrão Day Trade/Futuros fixa mercado futuro na linha", () => {
  const nota = notaLegada("day_trade_futuros", ["day_trade"]);
  const metadados = Classificacao.criarMetadadosNota(nota, "futuros_v1");
  assert.equal(metadados.lines[0].market, "futuro");
  const canonica = {
    ...nota,
    ...metadados,
    linhas: nota.linhas.map((linha, i) => ({ ...linha, ...metadados.lines[i] }))
  };
  assert.equal(Classificacao.validarNota(canonica), true);
  assert.throws(() => Classificacao.validarNota({
    ...canonica,
    linhas: [{ ...canonica.linhas[0], market: "opcoes" }]
  }), /exige mercado futuro/);
});

test("modelo específico de futuros exige mercado de futuros", () => {
  const nota = notaLegada("day_trade_futuros", ["day_trade"]);
  const metadados = Classificacao.criarMetadadosNota(nota, "futuros_v1");
  const canonica = {
    ...nota,
    ...metadados,
    linhas: nota.linhas.map((linha, i) => ({ ...linha, ...metadados.lines[i] }))
  };

  assert.equal(canonica.market, "futuros");
  assert.equal(canonica.entry_model, "futuros_v1");
  assert.equal(Classificacao.validarNota(canonica), true);
  assert.equal(Classificacao.classificarNota(canonica).legacy_projection, false);
});

test("modelo de ações não pode ser associado ao mercado de futuros", () => {
  const nota = notaLegada("day_trade_futuros", [""]);
  assert.throws(
    () => Classificacao.criarMetadadosNota(nota, "acoes_a_vista_v1"),
    /modelo de acoes a vista exige mercado a_vista/
  );
});

test("classificação canônica exige schema e metadados completos", () => {
  const nota = notaLegada("acoes_a_vista", ["common"]);
  const metadados = Classificacao.criarMetadadosNota(nota, "acoes_a_vista_v1");
  const canonica = {
    ...nota,
    ...metadados,
    linhas: nota.linhas.map((linha, i) => ({ ...linha, ...metadados.lines[i] }))
  };

  assert.equal(Classificacao.validarNota(canonica), true);
  assert.throws(
    () => Classificacao.validarNota({ ...canonica, classification_schema: "v9" }),
    /classification_schema/
  );
  assert.throws(
    () => Classificacao.validarNota({ ...canonica, market: "derivativos" }),
    /market/
  );
  assert.throws(
    () => Classificacao.validarNota({
      ...canonica,
      linhas: [{ ...canonica.linhas[0], market: "derivativos" }]
    }),
    /market/
  );
});

test("classificação canônica rejeita conflito entre mercado novo e modo legado", () => {
  const nota = notaLegada("acoes_a_vista", ["common"]);
  const metadados = Classificacao.criarMetadadosNota(nota, "acoes_a_vista_v1");
  const canonica = {
    ...nota,
    ...metadados,
    market: "futuros",
    linhas: nota.linhas.map((linha, i) => ({ ...linha, ...metadados.lines[i] }))
  };
  assert.throws(() => Classificacao.validarNota(canonica), /market diverge do modo legado/);
});

test("classificação canônica rejeita conflito com modalidade legada da linha", () => {
  const nota = notaLegada("acoes_a_vista", ["common"]);
  const metadados = Classificacao.criarMetadadosNota(nota, "acoes_a_vista_v1");
  const canonica = {
    ...nota,
    ...metadados,
    linhas: [{ ...nota.linhas[0], ...metadados.lines[0], tax_modality: "day_trade" }]
  };
  assert.throws(() => Classificacao.validarNota(canonica), /tax_modality diverge/);
});

test("notas históricas sem classificação permanecem aceitas pelo contrato local", () => {
  const nota = notaLegada("acoes_a_vista", [""]);
  assert.equal(Classificacao.validarNota(nota), true);
  assert.equal(nota.classification_schema, undefined);
  assert.equal(nota.market, undefined);
  assert.equal(nota.entry_model, undefined);
});

test("interface apresenta somente modalidade fiscal Comum/Day Trade e mercado em três opções", () => {
  assert.match(INDEX, /<th>Modalidade fiscal<\/th><th>Mercado<\/th>/);
  assert.match(INDEX, />Comum</);
  assert.match(INDEX, />Day Trade</);
  assert.match(INDEX, />À Vista</);
  assert.match(INDEX, />Opções</);
  assert.match(INDEX, />Futuros</);
  assert.doesNotMatch(INDEX, />Não classificado<\/option>/);
  assert.doesNotMatch(INDEX, />Swing Trade<\/option>/);
  assert.doesNotMatch(INDEX, />Outra<\/option>/);
  assert.doesNotMatch(INDEX, />Não informada<\/option>/);
  assert.doesNotMatch(INDEX, /<select data-c="operational_strategy"/);
  assert.match(INDEX, /<select id="f_formulario">[\s\S]*?Day Trade \/ Futuros[\s\S]*?Ações à vista/);
});

test("formulário grava classificação aditiva sem remover modo ou modalidade legados", () => {
  assert.match(INDEX, /<script src="fiscal-nota-classificacao\.js"><\/script>/);
  assert.match(INDEX, /FiscalNotaClassificacao\.criarMetadadosNota\(nota, modeloEntrada\)/);
  assert.match(INDEX, /acoes_a_vista_v1/);
  assert.match(INDEX, /futuros_v1/);
  assert.match(INDEX, /nota\.classification_schema = classificacaoCanonica\.classification_schema/);
  assert.match(INDEX, /nota\.market = classificacaoCanonica\.market/);
  assert.match(INDEX, /nota\.entry_model = classificacaoCanonica\.entry_model/);
  assert.match(INDEX, /tax_modality|operational_strategy/);
});

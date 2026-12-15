"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const pdf = require("../site-fiscal/pdf-import.js");
global.FiscalPdfImport = pdf;
const avista = require("../site-fiscal/pdf-import-avista.js");

const ALTURA = 800;

function item(str, x, y, width) {
  return {
    str: str,
    x: x,
    top: ALTURA - y,
    width: width || Math.max(8, String(str).length * 5),
    height: 10
  };
}

function layout(itens) {
  return {
    paginas: [{
      numero: 1,
      largura: 800,
      altura: ALTURA,
      itens: itens
    }]
  };
}

function notaClearVista() {
  const itens = [
    item("CLEAR CTVM S/A", 20, 760, 130),
    item("NOTA DE NEGOCIACAO", 250, 760, 140),
    item("Nr.", 429.835, 749.155, 6.989),
    item("nota", 438.336, 749.155, 10.652),
    item("Folha", 476.433, 749.155, 12.83),
    item("Data", 516.559, 749.155, 11.306),
    item("pregao", 529.388, 749.155, 16.668),
    item("123456789", 431.992, 743.391, 39.467),
    item("1", 493.044, 743.391, 4.356),
    item("08/12/2026", 517.854, 743.391, 39.729),
    // O CNPJ da corretora pode ocupar o mesmo alinhamento vertical da linha
    // de valores; não deve deslocar nota, folha ou pregão entre colunas.
    item("CNPJ", 20, 743.391, 18),
    item("15.000.000/0001-00", 42, 743.391, 85),
    item("Negocios realizados", 20, 660, 140),

    item("Q", 35.3, 560.9, 5.8),
    item("Negociacao", 43.2, 560.9, 44.8),
    item("C/V", 94.2, 560.9, 12.8),
    item("Tipo", 109.3, 560.9, 16.7),
    item("mercado", 128.4, 560.9, 33.7),
    item("Prazo", 168.8, 560.9, 21.8),
    item("Especificacao", 194.3, 560.9, 52.4),
    item("do", 249.2, 560.9, 9.6),
    item("titulo", 261.2, 560.9, 21),
    item("Obs.", 293.9, 560.9, 17.5),
    item("Quantidade", 327.1, 560.9, 45.2),
    item("Preco", 378.5, 560.9, 21.9),
    item("/", 402.9, 560.9, 2.5),
    item("Ajuste", 407.8, 560.9, 24.7),
    item("Valor", 439.8, 560.9, 20.4),
    item("Operacao", 462.7, 560.9, 37),
    item("/", 502.1, 560.9, 2.5),
    item("Ajuste", 507, 560.9, 24.7),
    item("D/C", 543.7, 560.9, 13.3),

    item("1-BOVESPA", 43.2, 550.1, 39.4),
    item("C", 98.3, 550.1, 4.7),
    item("VISTA", 109.3, 550.1, 20),
    item("PETROBRAS", 194.3, 548.1, 28.5),
    item("PN", 237.9, 548.1, 6.3),
    item("ED", 245.6, 548.1, 6.6),
    item("N2", 253.8, 548.1, 6.5),
    item("@", 305.6, 550.1, 6.8),
    item("100", 363.4, 550.1, 13.1),
    item("40,32", 418.2, 550.1, 19.7),
    item("4.032,00", 511.4, 550.1, 30.7),
    item("D", 548.7, 550.1, 5.3),

    item("Resumo dos Negocios", 34.556, 361.113, 87.5),
    item("Resumo Financeiro", 299.907, 361.113, 76.6),
    item("Debentures", 35.044, 352.484, 40.298),
    item("0,00", 280.979, 352.484, 15.325),
    item("Clearing", 300.395, 352.484, 32.353),
    item("Vendas a vista", 35.044, 344.286, 50.648),
    item("0,00", 280.979, 344.286, 15.325),
    item("Valor liquido das operacoes", 300.395, 344.286, 95.6),
    item("4.032,00", 510.95, 344.286, 30.682),
    item("D", 548.272, 344.286, 5.274),
    item("Compras a vista", 35.044, 336.088, 55.922),
    item("4.032,00", 265.878, 336.088, 30.682),
    item("Taxa de liquidacao", 300.395, 336.088, 65.06),
    item("0,90", 526.051, 336.088, 15.325),
    item("D", 548.272, 336.088, 5.274),
    item("Opcoes - compras", 35.044, 327.89, 62.3),
    item("0,00", 280.979, 327.89, 15.325),
    item("Taxa de Registro", 300.395, 327.89, 58.4),
    item("0,00", 526.051, 327.89, 15.325),
    item("Opcoes - vendas", 35.044, 319.692, 58),
    item("0,00", 280.979, 319.692, 15.325),
    item("Total CBLC", 300.395, 319.692, 42),
    item("4.032,90", 510.95, 319.692, 30.682),
    item("D", 548.272, 319.692, 5.274),
    item("Operacoes a termo", 35.044, 311.494, 66.2),
    item("0,00", 280.979, 311.494, 15.325),
    item("Bolsa", 300.395, 311.494, 21.088),
    item("Valor das oper. c/ titulos publ. (v. nom.)", 35.044, 303.297, 120),
    item("0,00", 280.979, 303.297, 15.325),
    item("Taxa de termo/opcoes", 300.395, 303.297, 77.3),
    item("0,00", 526.051, 303.297, 15.325),
    item("Valor das operacoes", 35.044, 295.099, 70),
    item("4.032,00", 265.878, 295.099, 30.682),
    item("Taxa A.N.A.", 300.395, 295.099, 40),
    item("0,00", 526.051, 295.099, 15.325),
    item("Emolumentos", 300.395, 286.901, 47.43),
    item("0,20", 526.051, 286.901, 15.325),
    item("D", 548.272, 286.901, 5.274),
    item("Taxa de Transf. de Ativos", 300.395, 278.703, 87.9),
    item("0,10", 526.051, 278.703, 15.325),
    item("D", 548.272, 278.703, 5.274),
    item("Total Bovespa / Soma", 300.395, 270.505, 83),
    item("0,30", 526.051, 270.505, 15.325),
    item("D", 548.272, 270.505, 5.274),
    item("Custos Operacionais", 300.395, 262.307, 79),
    item("Taxa Operacional", 300.395, 245.912, 58.3),
    item("0,00", 526.051, 245.912, 15.325),
    item("Execucao", 300.395, 237.714, 33.078),
    item("0,00", 526.051, 237.714, 15.325),
    item("Taxa de Custodia", 300.395, 229.516, 60),
    item("0,00", 526.051, 229.516, 15.325),
    item("Impostos", 300.395, 221.318, 31.446),
    item("0,00", 526.051, 221.318, 15.325),
    item("I.R.R.F. s/ operacoes, base R$0,00", 300.395, 213.12, 118.1),
    item("0,00", 526.051, 213.12, 15.325),
    item("Outros", 300.395, 204.923, 23.14),
    item("0,00", 526.051, 204.923, 15.325),
    item("Total Custos / Despesas", 300.395, 185.1, 80),
    item("0,00", 526.051, 185.1, 15.325),
    item("Liquido para 10/12/2026", 300.395, 175.6, 90),
    item("4.033,20", 526.051, 175.6, 30.682),
    item("D", 548.272, 175.6, 5.274)
  ];
  return layout(itens);
}

test("reconhece estritamente o cabeçalho Clear de ações à vista", () => {
  const doc = notaClearVista();
  assert.equal(avista.detectarLayout(doc), "clear_avista_v1");
  const resultado = avista.interpretarNota(doc);
  assert.equal(resultado.ok, true);
  assert.equal(resultado.modo, "acoes_a_vista");
  assert.equal(resultado.market, "acoes_a_vista");
  assert.equal(resultado.entry_model, "acoes_a_vista_v1");
  assert.equal(resultado.parserVersion, "1.0.1");
});

test("extrai a linha sem transformar descrição em ticker", () => {
  const resultado = avista.interpretarNota(notaClearVista());
  assert.equal(resultado.operacoes.length, 1);
  const op = resultado.operacoes[0];
  assert.equal(op.negociacao, "1-BOVESPA");
  assert.equal(op.lado, "C");
  assert.equal(op.tipo_mercado, "VISTA");
  assert.equal(op.especificacao_titulo, "PETROBRAS PN ED N2");
  assert.equal(op.ticker_candidato, null);
  assert.equal(op.quantidade, "100");
  assert.equal(op.preco, "40,32");
  assert.equal(op.valor, "4.032,00");
  assert.equal(op.dc, "D");
  assert.equal(op.modalidade_fiscal, "nao_classificado");
  assert.equal(op.estrategia_operacional, "nao_informada");
  assert.equal(resultado.linhas[0].mercadoria, "");
  assert.equal(resultado.linhas[0].modalidade, "");
});

test("extrai identificação da nota sem copiar CNPJ para a nota local", () => {
  const resultado = avista.interpretarNota(notaClearVista());
  assert.equal(resultado.dadosGerais.nr_nota, "123456789");
  assert.equal(resultado.dadosGerais.folha, "1");
  assert.equal(resultado.dadosGerais.data_pregao, "2026-12-08");
  assert.equal(resultado.dadosGerais.corretora, "CLEAR CTVM S/A");
});

test("mantém os blocos e os valores do resumo Clear real sem agregação fiscal", () => {
  const resultado = avista.interpretarNota(notaClearVista());
  const resumo = resultado.resumo;
  assert.equal(resumo.negocios.debentures.valor, "0,00");
  assert.equal(resumo.negocios.vendas_a_vista.valor, "0,00");
  assert.equal(resumo.negocios.compras_a_vista.valor, "4.032,00");
  assert.equal(resumo.negocios.opcoes_compras.valor, "0,00");
  assert.equal(resumo.negocios.opcoes_vendas.valor, "0,00");
  assert.equal(resumo.negocios.operacoes_a_termo.valor, "0,00");
  assert.equal(resumo.negocios.titulos_publicos.valor, "0,00");
  assert.equal(resumo.negocios.valor_operacoes.valor, "4.032,00");

  assert.equal(resumo.financeiro.clearing.valor_liquido_operacoes.valor, "4.032,00");
  assert.equal(resumo.financeiro.clearing.valor_liquido_operacoes.dc, "D");
  assert.equal(resumo.financeiro.clearing.taxa_liquidacao.valor, "0,90");
  assert.equal(resumo.financeiro.clearing.taxa_liquidacao.dc, "D");
  assert.equal(resumo.financeiro.clearing.taxa_registro.valor, "0,00");
  assert.equal(resumo.financeiro.clearing.taxa_registro.dc, null);
  assert.equal(resumo.financeiro.clearing.total_cblc.valor, "4.032,90");
  assert.equal(resumo.financeiro.clearing.total_cblc.dc, "D");

  assert.equal(resumo.financeiro.bolsa.taxa_termo_opcoes.valor, "0,00");
  assert.equal(resumo.financeiro.bolsa.taxa_ana.valor, "0,00");
  assert.equal(resumo.financeiro.bolsa.emolumentos.valor, "0,20");
  assert.equal(resumo.financeiro.bolsa.emolumentos.dc, "D");
  assert.equal(resumo.financeiro.bolsa.taxa_transferencia_ativos.valor, "0,10");
  assert.equal(resumo.financeiro.bolsa.total_bovespa_soma.valor, "0,30");

  assert.equal(resumo.financeiro.custos_operacionais.taxa_operacional.valor, "0,00");
  assert.equal(resumo.financeiro.custos_operacionais.execucao.valor, "0,00");
  assert.equal(resumo.financeiro.custos_operacionais.taxa_custodia.valor, "0,00");
  assert.equal(resumo.financeiro.custos_operacionais.impostos.valor, "0,00");
  assert.equal(resumo.financeiro.custos_operacionais.irrf_operacoes.valor, "0,00");
  assert.equal(resumo.financeiro.custos_operacionais.outros.valor, "0,00");
  assert.equal(resumo.financeiro.custos_operacionais.total_custos_despesas.valor, "0,00");
  assert.equal(resumo.financeiro.liquidacao.liquido_para.valor, "4.033,20");
  assert.equal(resumo.financeiro.liquidacao.liquido_para.dc, "D");
  assert.equal(resumo.financeiro.liquidacao.data, "2026-12-10");
  assert.match(resumo.observacao, /não representam apuração/);
});

test("não aceita outro broker na versão Clear", () => {
  const doc = notaClearVista();
  doc.paginas[0].itens = doc.paginas[0].itens.map((x) =>
    x.str === "CLEAR CTVM S/A" ? Object.assign({}, x, { str: "OUTRA CORRETORA S/A" }) : x
  );
  const resultado = avista.interpretarNota(doc);
  assert.equal(resultado.ok, false);
  assert.equal(resultado.linhas.length, 0);
  assert.ok(resultado.erros.some((e) => /Clear CTVM/.test(e.mensagem)));
});

test("reconhece ticker candidato, mas nunca o preenche automaticamente", () => {
  const doc = notaClearVista();
  doc.paginas[0].itens = doc.paginas[0].itens.map((x) =>
    x.str === "PETROBRAS" ? Object.assign({}, x, { str: "PETR4" }) : x
  );
  const resultado = avista.interpretarNota(doc);
  assert.equal(resultado.operacoes[0].ticker_candidato, "PETR4");
  assert.equal(resultado.operacoes[0].ticker_confirmado, null);
  assert.equal(resultado.linhas[0].mercadoria, "");
});

test("importador genérico bloqueia explicitamente o layout à vista", () => {
  const resultado = pdf.interpretarNota(notaClearVista());
  assert.equal(resultado.ok, false);
  assert.equal(resultado.linhas.length, 0);
  assert.ok(resultado.erros.some((e) => /leitor específico Clear à vista/.test(e.mensagem)));
});

test("lê operações em mais de uma página quando o cabeçalho é repetido", () => {
  const doc = notaClearVista();
  doc.paginas.push({
    numero: 2,
    largura: 800,
    altura: ALTURA,
    itens: [
      item("Q", 20, 700, 8),
      item("Negociacao", 30, 700, 60),
      item("C/V", 110, 700, 18),
      item("Tipo", 140, 700, 20),
      item("mercado", 164, 700, 42),
      item("Prazo", 220, 700, 30),
      item("Especificacao", 270, 700, 68),
      item("do", 340, 700, 10),
      item("titulo", 352, 700, 25),
      item("Obs.", 415, 700, 24),
      item("Quantidade", 450, 700, 55),
      item("Preco", 520, 700, 28),
      item("/", 550, 700, 5),
      item("Ajuste", 557, 700, 32),
      item("Valor", 610, 700, 28),
      item("Operacao", 640, 700, 40),
      item("/", 682, 700, 5),
      item("Ajuste", 688, 700, 30),
      item("D/C", 710, 700, 18),
      item("2-BOVESPA", 20, 675, 55),
      item("V", 110, 675, 8),
      item("VISTA", 140, 675, 25),
      item("PETR4", 270, 675, 30),
      item("10", 450, 675, 12),
      item("40,00", 520, 675, 25),
      item("400,00", 610, 675, 35),
      item("C", 710, 675, 8)
    ]
  });
  const resultado = avista.interpretarNota(doc);
  assert.equal(resultado.ok, true);
  assert.equal(resultado.operacoes.length, 2);
  assert.equal(resultado.operacoes[0].especificacao_titulo, "PETROBRAS PN ED N2");
  assert.equal(resultado.operacoes[1].ticker_candidato, "PETR4");
  assert.equal(resultado.operacoes[1].ticker_confirmado, null);
  assert.equal(resultado.operacoes[1].valor, "400,00");
});

test("não reconhece o cabeçalho de futuros como nota à vista", () => {
  const doc = layout([
    item("NOTA DE NEGOCIACAO", 20, 760, 140),
    item("Negocios realizados", 20, 700, 120),
    item("C/V Mercadoria Vencimento Quantidade Preco/Ajuste Tipo de negocio Valor da operacao/ajuste D/C", 20, 680, 450)
  ]);
  assert.equal(avista.detectarLayout(doc), null);
});

test("diagnóstico estrutural não contém valores ou dados pessoais", () => {
  const doc = notaClearVista();
  const resultado = avista.interpretarNota(doc);
  const diagnostico = avista.diagnosticoEstrutural(doc, resultado);
  const json = JSON.stringify(diagnostico);
  assert.equal(diagnostico.versao, 3);
  assert.equal(diagnostico.contemValores, false);
  assert.equal(json.includes("4.032,00"), false);
  assert.equal(json.includes("150704139"), false);
  assert.equal(json.includes("PETROBRAS"), false);
  assert.equal(json.includes("00.000.000"), false);
});

test("normaliza valores e quantidades em formato brasileiro", () => {
  assert.equal(avista.normalizarValor("4.032,00"), "4.032,00");
  assert.equal(avista.normalizarValor("40,32"), "40,32");
  assert.equal(avista.normalizarValor("1.000"), "1.000,00");
  assert.equal(avista.normalizarValor("abc"), null);
  assert.equal(avista.normalizarQuantidade("1.000"), "1000");
  assert.equal(avista.normalizarQuantidade("100"), "100");
  assert.equal(avista.normalizarQuantidade("0"), null);
  assert.equal(avista.normalizarQuantidade("1,5"), null);
});

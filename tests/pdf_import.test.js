"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const pdf = require("../site-fiscal/pdf-import.js");

const ALTURA = 800;

function item(str, x, y, width) {
  return {
    str,
    x,
    top: ALTURA - y,
    width: width || Math.max(12, str.length * 6),
    height: 10
  };
}

function itemDireita(str, bordaDireita, y, recuo) {
  const width = Math.max(12, str.length * 6);
  return item(str, bordaDireita - width - (recuo || 0), y, width);
}

function layout(itensPorPagina) {
  return {
    paginas: itensPorPagina.map((itens, indice) => ({
      numero: indice + 1,
      largura: 600,
      altura: ALTURA,
      itens
    }))
  };
}

function cabecalhoNegociacoes() {
  return [
    item("C/V", 30, 640, 25), item("Mercadoria", 60, 640, 60),
    item("Vencimento", 150, 640, 60), item("Quantidade", 230, 640, 60),
    item("Preco/Ajuste", 270, 640, 60), item("Tipo de negocio", 340, 640, 80),
    item("Valor da operacao/ajuste", 430, 640, 120), item("D/C", 505, 640, 25),
    item("Taxa operacional", 530, 640, 75)
  ];
}

function linhaNegociacao(lado, valor, dc, y) {
  return [
    item(lado, 30, y, 10), item("WDO F27", 60, y, 50),
    item("04/01/2027", 150, y, 60), item("1", 230, y, 8),
    item("5.000,00", 270, y, 50), item("DAY TRADE", 340, y, 60),
    item(valor, 430, y, 40), item(dc || "", 505, y, 10),
    item("1,78", 530, y, 25)
  ];
}

function resumo(itens) {
  return itens.map(([texto, y]) => item(texto, 30, y, Math.max(100, texto.length * 6)));
}

function notaSintetica(opcoes) {
  const o = opcoes || {};
  return layout([
    [
      item("EXEMPLO CTVM S/A", 30, 750, 220),
      item("CNPJ: 11.222.333/0001-44", 30, 735, 170),
      item("NOTA DE NEGOCIACAO", 230, 720, 140),
      item("Nr. nota: 123456  Folha: 1  Data do pregao: 04/12/2026  Numero da corretora: 123", 30, 700, 430),
      item("Negocios realizados", 30, 660, 130),
      ...cabecalhoNegociacoes(),
      ...linhaNegociacao("C", "100,00", "D", 620),
      ...linhaNegociacao("V", "200,00", "C", 600),
      item("Resumo financeiro", 30, 520, 110),
      ...resumo([
        ["Venda disponivel 0,00", 500],
        ["Compra disponivel 0,00", 485],
        ["Venda opcoes 0,00", 470],
        ["Compra opcoes 0,00", 455],
        ["Valor dos negocios 100,00 D", 440],
        ["IRRF 0,00", 425],
        ["IRRF Day Trade 0,00", 410],
        ["Taxa operacional 3,56", 395],
        ["Taxa de registro BM&F 1,78", 380],
        ["Taxas BM&F 0,98", 365],
        ["Outros custos 0,00", 350],
        ["Impostos 0,00", 335],
        ["Ajuste de posicao 0,00", 320],
        ["Ajuste Day Trade 0,00", 305],
        ["Total de custos operacionais 6,32", 290],
        ["Total conta normal 93,68 D", 275],
        ["Total liquido 90,00 D", 260],
        [o.totalLiquido || "Total liquido da nota 90,00 D", 245]
      ])
    ]
  ]);
}

function layoutResumoDireita() {
  const campos = [
    { chave: "venda_disp", rotulo: "Venda disponivel" },
    { chave: "compra_disp", rotulo: "Compra disponivel" },
    { chave: "venda_opc", rotulo: "Venda Opcoes" },
    { chave: "compra_opc", rotulo: "Compra Opcoes" },
    { chave: "valor_negocios", rotulo: "Valor dos negocios" },
    { chave: "irrf", rotulo: "IRRF" },
    { chave: "irrf_dt", rotulo: "IRRF Day Trade (proj.)" },
    { chave: "taxa_operacional", rotulo: "Taxa operacional" },
    { chave: "taxa_registro", rotulo: "Taxa registro BM&F" },
    { chave: "taxas_bmf", rotulo: "Taxas BM&F (emol+f.gar)" },
    { chave: "outros_custos", rotulo: "+Outros Custos" },
    { chave: "impostos", rotulo: "Impostos" },
    { chave: "ajuste_posicao", rotulo: "Ajuste de posicao" },
    { chave: "ajuste_dt", rotulo: "Ajuste day trade" },
    { chave: "total_custos", rotulo: "Total de custos operacionais" },
    { chave: "outros", rotulo: "Outros" },
    { chave: "irrf_operacional", rotulo: "IRRF operacional" },
    { chave: "total_conta_investimento", rotulo: "Total Conta Investimento" },
    { chave: "total_conta_normal", rotulo: "Total Conta Normal" },
    { chave: "total_conferencia", rotulo: "Total liquido (#)" },
    { chave: "total_liquido", rotulo: "Total liquido da nota" }
  ];
  const valores = [
    "1,01", "2,02", "3,03", "4,04", "5,05",
    "6,06", "7,07", "8,08", "9,09", "10,10",
    "11,11", "12,12", "13,13", "14,14", "15,15",
    "16,16", "17,17", "18,18", "19,19", "20,20", "21,21"
  ];
  const dcs = {
    valor_negocios: "D",
    total_conta_normal: "D",
    total_conferencia: "C",
    total_liquido: "D"
  };
  const grupos = [
    {
      y: 500, valorY: 485,
      inicios: [30, 145, 260, 375, 490],
      fins: [141, 256, 371, 486, 596],
      campos: [0, 1, 2, 3, 4]
    },
    {
      y: 460, valorY: 445,
      inicios: [30, 145, 260, 375, 490],
      fins: [141, 256, 371, 486, 596],
      campos: [5, 6, 7, 8, 9]
    },
    {
      y: 420, valorY: 405,
      inicios: [30, 145, 260, 375, 490],
      fins: [141, 256, 371, 486, 596],
      campos: [10, 11, 12, 13, 14]
    },
    {
      y: 380, valorY: 365,
      inicios: [30, 124, 218, 312, 406, 500],
      fins: [120, 214, 308, 402, 496, 596],
      campos: [15, 16, 17, 18, 19, 20]
    }
  ];

  const itens = [
    item("NOTA DE NEGOCIACAO", 230, 760),
    item("Resumo financeiro", 30, 520)
  ];
  const esperado = {};

  grupos.forEach(grupo => {
    grupo.campos.forEach((indiceCampo, coluna) => {
      const campo = campos[indiceCampo];
      const valor = valores[indiceCampo];
      const dc = dcs[campo.chave] || "";
      itens.push(item(campo.rotulo, grupo.inicios[coluna], grupo.y));
      itens.push(itemDireita(valor, grupo.fins[coluna] - (dc ? 12 : 0), grupo.valorY));
      if (dc) {
        itens.push(item(dc, grupo.fins[coluna] - 7, grupo.valorY, 6));
      }
      esperado[campo.chave] = { valor: valor, dc: dc || null };
    });
  });

  itens.push(item("B3 OUTROS CUSTOS EXPLICATIVOS 9,99", 30, 350, 300));
  return { layout: layout([itens]), campos: campos, esperado: esperado };
}

test("extrai dados gerais, negociações e resumo com D/C", () => {
  const resultado = pdf.interpretarNota(notaSintetica());
  assert.equal(resultado.ok, true);
  assert.equal(resultado.reconhecida, true);
  assert.equal(resultado.dadosGerais.corretora, "EXEMPLO CTVM S/A");
  assert.equal(resultado.dadosGerais.cnpj, "11.222.333/0001-44");
  assert.equal(resultado.dadosGerais.nr_nota, "123456");
  assert.equal(resultado.dadosGerais.folha, "1");
  assert.equal(resultado.dadosGerais.data_pregao, "2026-12-04");
  assert.equal(resultado.dadosGerais.nr_corretora, "123");
  assert.equal(resultado.linhas.length, 2);
  assert.deepEqual(resultado.linhas[0], {
    lado: "C", mercadoria: "WDO F27", vencimento: "04/01/2027",
    qtd: "1", preco: "5.000,00", tipo: "DAY TRADE",
    valor: "100,00", dc: "D", taxa: "1,78"
  });
  assert.equal(resultado.linhas[1].lado, "V");
  assert.equal(resultado.linhas[1].valor, "200,00");
  assert.equal(resultado.linhas[1].dc, "C");
  assert.equal(resultado.resumo.total_liquido.valor, "90,00");
  assert.equal(resultado.resumo.total_liquido.dc, "D");
  assert.equal(resultado.resumo.total_conferencia.valor, "90,00");
  assert.equal(resultado.resumo.valor_negocios.dc, "D");
  assert.equal(resultado.resumo.total_conta_normal.dc, "D");
  assert.equal(resultado.modo, "day_trade_futuros");
});

test("não escolhe valor quando há mais de um número no resumo", () => {
  const resultado = pdf.interpretarNota(notaSintetica({
    totalLiquido: "Total liquido da nota 10,00 D 20,00 C"
  }));
  assert.equal(resultado.ok, true);
  assert.equal(resultado.resumo.total_liquido.valor, null);
  assert.ok(resultado.avisos.some(a =>
    a.campo === "Total líquido da nota" && a.mensagem.includes("Mais de um valor")));
});

test("preenche valor mas deixa D/C vazio quando o indicador não existe", () => {
  const resultado = pdf.interpretarNota(notaSintetica({
    totalLiquido: "Total liquido da nota 10,00"
  }));
  assert.equal(resultado.resumo.total_liquido.valor, "10,00");
  assert.equal(resultado.resumo.total_liquido.dc, null);
  assert.ok(resultado.avisos.some(a =>
    a.campo === "Total líquido da nota" && a.mensagem.includes("D/C")));
});

test("mantém linha de negociação sem D/C para conferência manual", () => {
  const base = notaSintetica();
  const itens = base.paginas[0].itens.map(i => {
    if (i.str === "D" && i.x === 505) return { ...i, str: "" };
    return i;
  });
  const resultado = pdf.interpretarNota(layout([itens]));
  assert.equal(resultado.linhas.length, 2);
  assert.equal(resultado.linhas[0].dc, "");
  assert.ok(resultado.avisos.some(a => a.mensagem.includes("D/C")));
});

test("recusa documento que não é nota de negociação", () => {
  const resultado = pdf.interpretarNota(layout([[
    item("CONTRATO DE PRESTACAO DE SERVICOS", 30, 750),
    item("CNPJ: 02.800.026/0001-40", 30, 735),
    item("DATA: 04/12/2026", 30, 720)
  ]]));
  assert.equal(resultado.ok, false);
  assert.equal(resultado.reconhecida, false);
  assert.ok(resultado.erros.some(e => e.mensagem.includes("Nota não reconhecida")));
});

test("recusa documento sem texto", () => {
  const resultado = pdf.interpretarNota(layout([[]]));
  assert.equal(resultado.ok, false);
  assert.ok(resultado.erros.some(e => e.mensagem.includes("sem texto")));
});

test("não preenche nada quando só o título da nota foi reconhecido", () => {
  const resultado = pdf.interpretarNota(layout([[
    item("NOTA DE NEGOCIACAO", 30, 750)
  ]]));
  assert.equal(resultado.ok, false);
  assert.equal(resultado.reconhecida, true);
  assert.ok(resultado.erros.some(e => e.mensagem.includes("nenhum campo")));
});

test("lê negociações em mais de uma página e ignora cabeçalho repetido", () => {
  const pagina1 = notaSintetica().paginas[0].itens.filter(i =>
    i.top >= ALTURA - 660 && i.top <= ALTURA - 600);
  const pagina2 = [
    ...cabecalhoNegociacoes(),
    ...linhaNegociacao("C", "300,00", "D", 630),
    item("Resumo financeiro", 30, 520, 110),
    ...resumo([
      ["Valor dos negocios 100,00 D", 440],
      ["Total liquido da nota 90,00 D", 245]
    ])
  ];
  const resultado = pdf.interpretarNota(layout([pagina1, pagina2]));
  assert.equal(resultado.ok, true);
  assert.equal(resultado.linhas.length, 3);
  assert.equal(resultado.linhas[2].valor, "300,00");
  assert.equal(resultado.contagem.naoInterpretadas, 0);
});

test("avisa quando uma linha iniciada por C/V não é interpretada", () => {
  const base = notaSintetica();
  const itens = base.paginas[0].itens.concat([item("C", 30, 580, 10)]);
  const resultado = pdf.interpretarNota(layout([itens]));
  assert.equal(resultado.ok, true);
  assert.equal(resultado.linhas.length, 2);
  assert.equal(resultado.contagem.candidatas, 3);
  assert.equal(resultado.contagem.naoInterpretadas, 1);
  assert.ok(resultado.avisos.some(a =>
    a.mensagem.includes("não puderam ser interpretadas")));
});

test("lê resumo em colunas com rótulos acima dos valores", () => {
  const itens = [
    item("NOTA DE NEGOCIACAO", 230, 720),
    item("Nr. nota 000.001 Folha 1 Data pregao 01/01/2026 Numero da corretora 9-9", 30, 700),
    item("EXEMPLO CTVM S/A CNPJ: 11.222.333/0001-44", 30, 680),
    item("C/V", 30, 640, 25), item("Mercadoria", 60, 640, 60),
    item("Vencimento", 150, 640, 60), item("Quantidade", 230, 640, 40),
    item("Preco/Ajuste", 280, 640, 60), item("Tipo Negocio", 350, 640, 60),
    item("Vlr de Operacao/Ajuste", 430, 640, 110), item("D/C", 550, 640, 25),
    item("Taxa Operacional", 575, 640, 80),
    item("C", 30, 620, 10), item("WDO F27", 60, 620, 50),
    item("04/01/2027", 150, 620, 60), item("1", 230, 620, 8),
    item("1.111,00", 280, 620, 50), item("DAY TRADE", 350, 620, 60),
    item("11,11", 430, 620, 40), item("D", 550, 620, 10),
    item("0,00", 575, 620, 30),
    item("Venda disponivel", 30, 500), item("Compra disponivel", 150, 500),
    item("Venda Opcoes", 270, 500), item("Compra Opcoes", 390, 500),
    item("Valor dos negocios", 510, 500),
    item("0,00", 30, 485), item("0,00", 150, 485), item("0,00", 270, 485),
    item("0,00", 390, 485), item("1,00", 510, 485), item("D", 560, 485),
    item("IRRF", 30, 460), item("IRRF Day Trade (proj.)", 150, 460),
    item("Taxa operacional", 270, 460), item("Taxa registro BM&F", 390, 460),
    item("Taxas BM&F (emol+f.gar)", 510, 460),
    item("0,00", 30, 445), item("0,00", 150, 445), item("0,00", 270, 445),
    item("0,11", 390, 445), item("0,22", 510, 445),
    item("Outros Custos", 30, 420), item("Impostos", 150, 420),
    item("Ajuste de posicao", 270, 420), item("Ajuste day trade", 390, 420),
    item("Total de custos operacionais", 510, 420),
    item("0,00", 30, 405), item("0,00", 150, 405), item("1,00", 270, 405),
    item("D", 320, 405), item("0,00", 390, 405), item("0,33", 510, 405),
    item("D", 560, 405),
    item("Total Conta Investimento", 30, 380), item("Total Conta Normal", 150, 380),
    item("Total liquido (#)", 270, 380), item("Total liquido da nota", 390, 380),
    item("0,00", 30, 365), item("1,33", 150, 365), item("D", 200, 365),
    item("1,00", 270, 365), item("C", 320, 365), item("1,33", 390, 365),
    item("D", 440, 365)
  ];
  const resultado = pdf.interpretarNota(layout([itens]));
  assert.equal(resultado.ok, true);
  assert.equal(resultado.dadosGerais.corretora, "EXEMPLO CTVM S/A");
  assert.equal(resultado.dadosGerais.cnpj, "11.222.333/0001-44");
  assert.equal(resultado.dadosGerais.nr_nota, "000.001");
  assert.equal(resultado.dadosGerais.nr_corretora, "9-9");
  assert.equal(resultado.linhas.length, 1);
  assert.equal(resultado.linhas[0].valor, "11,11");
  assert.equal(resultado.linhas[0].dc, "D");
  assert.deepEqual(
    {
      total_liquido: resultado.resumo.total_liquido.valor,
      total_liquido_dc: resultado.resumo.total_liquido.dc,
      total_conferencia: resultado.resumo.total_conferencia.valor,
      total_conferencia_dc: resultado.resumo.total_conferencia.dc,
      total_conta_normal: resultado.resumo.total_conta_normal.valor,
      total_conta_normal_dc: resultado.resumo.total_conta_normal.dc,
      total_custos: resultado.resumo.total_custos.valor,
      total_custos_dc: resultado.resumo.total_custos.dc,
      valor_negocios: resultado.resumo.valor_negocios.valor,
      valor_negocios_dc: resultado.resumo.valor_negocios.dc,
      irrf: resultado.resumo.irrf.valor,
      taxa_registro: resultado.resumo.taxa_registro.valor,
      taxas_bmf: resultado.resumo.taxas_bmf.valor,
      ajuste_posicao: resultado.resumo.ajuste_posicao.valor,
      ajuste_posicao_dc: resultado.resumo.ajuste_posicao.dc
    },
    {
      total_liquido: "1,33",
      total_liquido_dc: "D",
      total_conferencia: "1,00",
      total_conferencia_dc: "C",
      total_conta_normal: "1,33",
      total_conta_normal_dc: "D",
      total_custos: "0,33",
      total_custos_dc: "D",
      valor_negocios: "1,00",
      valor_negocios_dc: "D",
      irrf: "0,00",
      taxa_registro: "0,11",
      taxas_bmf: "0,22",
      ajuste_posicao: "1,00",
      ajuste_posicao_dc: "D"
    }
  );
});

test("associa a corretora emissora ao CNPJ e ignora a B3 no rodapé", () => {
  const resultado = pdf.interpretarNota(layout([[
    item("NOTA DE NEGOCIACAO", 230, 760),
    item("EXEMPLO CTVM S/A", 30, 740),
    item("CNPJ: 11.222.333/0001-44", 500, 740),
    item("B3 S.A. - BRASIL BOLSA BALCAO", 30, 100),
    item("CNPJ: 33.444.555/0001-66", 500, 100)
  ]]));
  assert.equal(resultado.ok, true);
  assert.equal(resultado.dadosGerais.corretora, "EXEMPLO CTVM S/A");
  assert.equal(resultado.dadosGerais.cnpj, "11.222.333/0001-44");
});

test("não escolhe corretora sem CNPJ de evidência", () => {
  const resultado = pdf.interpretarNota(layout([[
    item("NOTA DE NEGOCIACAO", 230, 760),
    item("Nr. nota 000.002", 30, 700),
    item("EXEMPLO CTVM S/A", 30, 740)
  ]]));
  assert.equal(resultado.dadosGerais.corretora, "");
  assert.ok(resultado.avisos.some(a => a.campo === "Corretora" &&
    a.mensagem.includes("CNPJ")));
});

test("não escolhe corretora quando duas instituições estão equidistantes do CNPJ", () => {
  const resultado = pdf.interpretarNota(layout([[
    item("NOTA DE NEGOCIACAO", 230, 760),
    item("Nr. nota 000.003", 30, 700),
    item("EXEMPLO CTVM S/A", 30, 740),
    item("OUTRA DTVM S/A", 30, 720),
    item("CNPJ: 11.222.333/0001-44", 500, 730)
  ]]));
  assert.equal(resultado.dadosGerais.corretora, "");
  assert.ok(resultado.avisos.some(a => a.campo === "Corretora" &&
    a.mensagem.includes("Mais de uma instituição")));
});

test("lê campos gerais com rótulo e valor em linhas separadas", () => {
  const resultado = pdf.interpretarNota(layout([[
    item("NOTA DE NEGOCIACAO", 230, 760),
    item("Nr. nota", 30, 730),
    item("Folha", 150, 730),
    item("Data pregao", 250, 730),
    item("Numero da corretora", 450, 730),
    item("000.123", 30, 715),
    item("2", 150, 715),
    item("05/12/2026", 250, 715),
    item("9-9", 450, 715)
  ]]));
  assert.equal(resultado.dadosGerais.nr_nota, "000.123");
  assert.equal(resultado.dadosGerais.folha, "2");
  assert.equal(resultado.dadosGerais.data_pregao, "2026-12-05");
  assert.equal(resultado.dadosGerais.nr_corretora, "9-9");
});

test("associa valores alinhados à direita às quatro colunas de negociação", () => {
  const itens = [
    item("NOTA DE NEGOCIACAO", 230, 760),
    item("C/V", 30, 640, 25), item("Mercadoria", 60, 640, 60),
    item("Vencimento", 150, 640, 60), item("Quantidade", 230, 640, 40),
    item("Preco/Ajuste", 280, 640, 60), item("Tipo Negocio", 350, 640, 60),
    item("Vlr de Operacao/Ajuste", 430, 640, 110), item("D/C", 550, 640, 25),
    item("Taxa Operacional", 575, 640, 80)
  ];
  const negociacoes = [
    ["C", "WDO F27", "04/01/2027", "1.111,00", "11,11", "D"],
    ["C", "WIN Z26", "16/12/2026", "2.222,00", "22,22", "D"],
    ["V", "WDO F27", "04/01/2027", "3.333,00", "33,33", "C"],
    ["V", "WIN Z26", "16/12/2026", "4.444,00", "44,44", "C"]
  ];
  negociacoes.forEach((negociacao, indice) => {
    const y = 620 - indice * 20;
    itens.push(
      item(negociacao[0], 30, y, 10),
      item(negociacao[1], 60, y, 50),
      item(negociacao[2], 150, y, 60),
      item("1", 230, y, 8),
      item(negociacao[3], 280, y, 50),
      item("DAY TRADE", 350, y, 60),
      item(negociacao[4], 500, y, 40),
      item(negociacao[5], 550, y, 10),
      item("0,00", 575, y, 30)
    );
  });

  const resultado = pdf.interpretarNota(layout([itens]));
  assert.equal(resultado.linhas.length, 4);
  assert.deepEqual(
    resultado.linhas.map(l => [l.valor, l.dc]),
    [["11,11", "D"], ["22,22", "D"], ["33,33", "C"], ["44,44", "C"]]
  );
  assert.equal(resultado.linhas[0].preco, "1.111,00");
  assert.equal(resultado.linhas[3].mercadoria, "WIN Z26");
  assert.equal(resultado.modo, "day_trade_futuros");
});

function layoutComMercadorias(mercadorias) {
  const itens = [
    item("NOTA DE NEGOCIACAO", 230, 760),
    item("C/V", 30, 640, 25), item("Mercadoria", 60, 640, 60),
    item("Vencimento", 150, 640, 60), item("Quantidade", 230, 640, 40),
    item("Preco/Ajuste", 280, 640, 60), item("Tipo Negocio", 350, 640, 60),
    item("Vlr de Operacao/Ajuste", 430, 640, 110), item("D/C", 550, 640, 25),
    item("Taxa Operacional", 575, 640, 80)
  ];
  mercadorias.forEach((mercadoria, indice) => {
    const y = 620 - indice * 20;
    itens.push(
      item("C", 30, y, 10), item(mercadoria, 60, y, 60),
      item("04/01/2027", 150, y, 60), item("1", 230, y, 8),
      item("1.000,00", 280, y, 50), item("DAY TRADE", 350, y, 60),
      item("10,00", 430, y, 40), item("D", 550, y, 10),
      item("0,00", 575, y, 30)
    );
  });
  return layout([itens]);
}

test("não sugere ações à vista quando a modalidade é desconhecida", () => {
  const resultado = pdf.interpretarNota(layoutComMercadorias(["ATIVO X"]));
  assert.equal(resultado.modo, null);
  assert.ok(resultado.avisos.some(a => a.campo === "Modo" &&
    a.mensagem.includes("Não foi possível sugerir")));
});

test("bloqueia tickers à vista em tabela legada sem cabeçalho spot", () => {
  const resultado = pdf.interpretarNota(layoutComMercadorias(["PETR4", "VALE3"]));
  assert.equal(resultado.ok, false);
  assert.equal(resultado.modo, null);
  assert.equal(resultado.linhas.length, 0);
  assert.ok(resultado.erros.some(a => /leitor específico de ações à vista/.test(a.mensagem)));
});

test("não sugere modalidade para carteira mista", () => {
  const resultado = pdf.interpretarNota(layoutComMercadorias(["WDO F27", "PETR4"]));
  assert.equal(resultado.modo, null);
});

test("reconhece os 21 campos do resumo e separa Outros, IRRF operacional e Conta Investimento", () => {
  const itens = [
    item("NOTA DE NEGOCIACAO", 230, 760),
    item("Venda disponivel", 30, 500), item("Compra disponivel", 150, 500),
    item("Venda Opcoes", 270, 500), item("Compra Opcoes", 390, 500),
    item("Valor dos negocios", 510, 500),
    item("0,01", 30, 485), item("0,02", 150, 485), item("0,03", 270, 485),
    item("0,04", 390, 485), item("0,05", 510, 485), item("D", 560, 485),
    item("IRRF", 30, 460), item("IRRF Day Trade (proj.)", 150, 460),
    item("Taxa operacional", 270, 460), item("Taxa registro BM&F", 390, 460),
    item("Taxas BM&F (emol+f.gar)", 510, 460),
    item("0,06", 30, 445), item("0,07", 150, 445), item("0,08", 270, 445),
    item("0,09", 390, 445), item("0,10", 510, 445),
    item("Outros Custos", 30, 420), item("Impostos", 150, 420),
    item("Ajuste de posicao", 270, 420), item("Ajuste day trade", 390, 420),
    item("Total de custos operacionais", 510, 420),
    item("0,11", 30, 405), item("0,12", 150, 405), item("0,13", 270, 405),
    item("0,14", 390, 405), item("0,15", 510, 405),
    item("Outros", 30, 380), item("IRRF operacional", 130, 380),
    item("Total Conta Investimento", 230, 380), item("Total Conta Normal", 330, 380),
    item("Total liquido (#)", 430, 380), item("Total liquido da nota", 530, 380),
    item("0,16", 30, 365), item("0,17", 130, 365), item("0,18", 230, 365),
    item("0,19", 330, 365), item("D", 370, 365),
    item("0,20", 430, 365), item("C", 470, 365),
    item("0,21", 530, 365), item("D", 570, 365),
    item("B3 OUTROS CUSTOS EXPLICATIVOS 9,99", 30, 350, 300)
  ];
  const resultado = pdf.interpretarNota(layout([itens]));
  assert.equal(Object.keys(resultado.resumo).length, 21);
  assert.deepEqual(
    resultado.resumo.outros,
    { valor: "0,16", dc: null, rotulo: "Outros" }
  );
  assert.deepEqual(
    resultado.resumo.irrf_operacional,
    { valor: "0,17", dc: null, rotulo: "IRRF operacional" }
  );
  assert.deepEqual(
    resultado.resumo.total_conta_investimento,
    { valor: "0,18", dc: null, rotulo: "Total Conta Investimento" }
  );
  assert.equal(resultado.resumo.outros_custos.valor, "0,11");
  assert.equal(resultado.resumo.irrf.valor, "0,06");
  assert.equal(resultado.resumo.irrf_dt.valor, "0,07");
  assert.equal(resultado.resumo.total_conta_normal.valor, "0,19");
  assert.equal(resultado.resumo.total_conta_normal.dc, "D");
  assert.equal(resultado.resumo.total_conferencia.valor, "0,20");
  assert.equal(resultado.resumo.total_conferencia.dc, "C");
  assert.equal(resultado.resumo.total_liquido.valor, "0,21");
  assert.equal(resultado.resumo.total_liquido.dc, "D");
  assert.deepEqual(
    Object.keys(resultado.resumo),
    [
      "venda_disp", "compra_disp", "venda_opc", "compra_opc",
      "valor_negocios", "irrf", "irrf_dt", "taxa_operacional",
      "taxa_registro", "taxas_bmf", "outros_custos", "impostos",
      "ajuste_posicao", "ajuste_dt", "total_custos", "outros",
      "irrf_operacional", "total_conta_investimento", "total_conta_normal",
      "total_conferencia", "total_liquido"
    ]
  );
});

test("associa os 21 campos com valores alinhados à direita e limites de célula", () => {
  const base = layoutResumoDireita();
  const resultado = pdf.interpretarNota(base.layout);
  assert.equal(resultado.ok, true);

  const obtido = {};
  for (const campo of base.campos) {
    obtido[campo.chave] = {
      valor: resultado.resumo[campo.chave].valor,
      dc: resultado.resumo[campo.chave].dc
    };
  }
  assert.deepEqual(obtido, base.esperado);
  assert.equal(resultado.resumo.outros_custos.valor, "11,11");
  assert.equal(resultado.resumo.outros.valor, "16,16");
  assert.equal(resultado.resumo.irrf_operacional.valor, "17,17");
  assert.equal(resultado.resumo.total_conta_investimento.valor, "18,18");

  const diagnostico = pdf.diagnosticoEstrutural(base.layout, resultado);
  assert.equal(diagnostico.versao, 2);
  assert.equal(diagnostico.resumoFinanceiro.campos.length, 21);

  for (const campo of base.campos) {
    const detalhe = diagnostico.resumoFinanceiro.campos.find(c => c.chave === campo.chave);
    assert.ok(detalhe, campo.chave);
    assert.equal(detalhe.rotulosEncontrados, 1, campo.chave);
    assert.equal(detalhe.valorAssociado, true, campo.chave);
    assert.equal(detalhe.ocorrencias.length, 1, campo.chave);
    const ocorrencia = detalhe.ocorrencias[0];
    assert.equal(ocorrencia.resultado, "associado", campo.chave);
    assert.ok(Number.isFinite(ocorrencia.rotulo.x), campo.chave);
    assert.ok(Number.isFinite(ocorrencia.rotulo.y), campo.chave);
    assert.ok(ocorrencia.faixa.xDir > ocorrencia.faixa.xEsq, campo.chave);
    assert.ok(ocorrencia.candidatosNaCelula >= 1, campo.chave);
    assert.ok(ocorrencia.candidatos.some(c => c.dentro), campo.chave);
    assert.equal(typeof ocorrencia.candidatos[0].dy, "number", campo.chave);
  }

  const json = JSON.stringify(diagnostico);
  assert.equal(json.includes("21,21"), false);
  assert.equal(json.includes("11,11"), false);
  assert.equal(json.includes("EXEMPLO"), false);
  assert.equal(json.includes("123456"), false);
});

test("reconhece Outros Custos nas três representações sem confundir com Outros", () => {
  for (const rotulo of ["Outros Custos", "+ Outros Custos", "+Outros Custos"]) {
    const itens = [
      item("NOTA DE NEGOCIACAO", 230, 760),
      item("Resumo financeiro", 30, 520),
      item("Venda disponivel", 30, 500),
      item(rotulo, 150, 500),
      item("Impostos", 270, 500),
      itemDireita("1,01", 141, 485),
      itemDireita("11,11", 261, 485),
      itemDireita("12,12", 381, 485),
      item("B3 OUTROS CUSTOS EXPLICATIVOS 9,99", 30, 470, 300)
    ];
    const resultado = pdf.interpretarNota(layout([itens]));
    assert.equal(resultado.resumo.outros_custos.valor, "11,11", rotulo);
    assert.equal(resultado.resumo.outros.valor, null, rotulo);
    assert.equal(resultado.resumo.impostos.valor, "12,12", rotulo);
  }
});

test("não captura Outros Custos em texto explicativo dentro do resumo", () => {
  const itens = [
    item("NOTA DE NEGOCIACAO", 230, 760),
    item("Resumo financeiro", 30, 520),
    item("+Outros Custos", 30, 500),
    item("Impostos", 150, 500),
    itemDireita("11,11", 141, 485),
    itemDireita("12,12", 256, 485),
    item("Outros", 30, 460),
    item("IRRF operacional", 150, 460),
    itemDireita("16,16", 141, 445),
    itemDireita("17,17", 256, 445),
    item("OBSERVACAO OUTROS CUSTOS EXPLICATIVOS 9,99", 30, 430, 300)
  ];
  const layoutNota = layout([itens]);
  const resultado = pdf.interpretarNota(layoutNota);
  assert.equal(resultado.resumo.outros_custos.valor, "11,11");
  assert.equal(resultado.resumo.outros.valor, "16,16");

  const diagnostico = pdf.diagnosticoEstrutural(layoutNota, resultado);
  const outrosCustos = diagnostico.resumoFinanceiro.campos.find(
    campo => campo.chave === "outros_custos"
  );
  const outros = diagnostico.resumoFinanceiro.campos.find(
    campo => campo.chave === "outros"
  );
  assert.equal(outrosCustos.rotulosEncontrados, 1);
  assert.equal(outros.rotulosEncontrados, 1);
});

test("extrai Folha da própria célula sem capturar nota, data ou corretora", () => {
  const itens = [
    item("NOTA DE NEGOCIACAO", 230, 760),
    item("Nr. nota", 30, 730),
    item("Folha", 170, 730),
    item("Data do pregao", 260, 730),
    item("Numero da corretora", 450, 730),
    itemDireita("123456", 166, 715),
    itemDireita("2", 256, 715),
    itemDireita("05/12/2026", 446, 715),
    itemDireita("9-9", 596, 715)
  ];
  const resultado = pdf.interpretarNota(layout([itens]));
  assert.equal(resultado.dadosGerais.nr_nota, "123456");
  assert.equal(resultado.dadosGerais.folha, "2");
  assert.equal(resultado.dadosGerais.data_pregao, "2026-12-05");
  assert.equal(resultado.dadosGerais.nr_corretora, "9-9");
});

test("não captura valor da linha financeira seguinte", () => {
  const itens = [
    item("NOTA DE NEGOCIACAO", 230, 760),
    item("Resumo financeiro", 30, 520),
    item("Impostos", 30, 500),
    itemDireita("1,11", 141, 485),
    itemDireita("9,99", 141, 460)
  ];
  const resultado = pdf.interpretarNota(layout([itens]));
  assert.equal(resultado.resumo.impostos.valor, "1,11");
});

test("diagnóstico v2 confirma a completude das quatro negociações", () => {
  const itens = [
    item("NOTA DE NEGOCIACAO", 230, 760),
    ...cabecalhoNegociacoes()
  ];
  const negociacoes = [
    ["C", "WDO F27", "04/01/2027", "1.111,00", "11,11", "D"],
    ["C", "WIN Z26", "16/12/2026", "2.222,00", "22,22", "D"],
    ["V", "WDO F27", "04/01/2027", "3.333,00", "33,33", "C"],
    ["V", "WIN Z26", "16/12/2026", "4.444,00", "44,44", "C"]
  ];
  negociacoes.forEach((negociacao, indice) => {
    const y = 620 - indice * 20;
    itens.push(
      item(negociacao[0], 30, y, 10),
      item(negociacao[1], 60, y, 50),
      item(negociacao[2], 150, y, 60),
      item("1", 230, y, 8),
      item(negociacao[3], 280, y, 50),
      item("DAY TRADE", 350, y, 60),
      item(negociacao[4], 430, y, 40),
      item(negociacao[5], 550, y, 10),
      item("0,00", 575, y, 30)
    );
  });

  const layoutNota = layout([itens]);
  const resultado = pdf.interpretarNota(layoutNota);
  assert.equal(resultado.linhas.length, 4);

  const diagnostico = pdf.diagnosticoEstrutural(layoutNota, resultado);
  assert.equal(diagnostico.versao, 2);
  assert.equal(diagnostico.tabelaNegociacoes.linhasReconhecidas, 4);
  assert.equal(diagnostico.tabelaNegociacoes.linhas.length, 4);
  assert.equal(diagnostico.tabelaNegociacoes.linhasCompletas, 4);

  const colunasEsperadas = {
    lado: true,
    mercadoria: true,
    vencimento: true,
    quantidade: true,
    preco: true,
    tipo: true,
    valor: true,
    dc: true,
    taxa: true
  };
  for (const linha of diagnostico.tabelaNegociacoes.linhas) {
    assert.deepEqual(linha.colunas, colunasEsperadas);
    assert.equal(linha.completa, true);
  }
});

test("não escolhe Total de custos operacionais quando há dois valores na célula", () => {
  const itens = [
    item("NOTA DE NEGOCIACAO", 230, 760),
    item("Venda disponivel", 30, 500), item("Compra disponivel", 150, 500),
    item("Venda Opcoes", 270, 500), item("Compra Opcoes", 390, 500),
    item("Valor dos negocios", 510, 500),
    item("0,00", 30, 485), item("0,00", 150, 485), item("0,00", 270, 485),
    item("0,00", 390, 485), item("1,00", 510, 485), item("D", 560, 485),
    item("IRRF", 30, 460), item("IRRF Day Trade (proj.)", 150, 460),
    item("Taxa operacional", 270, 460), item("Taxa registro BM&F", 390, 460),
    item("Taxas BM&F (emol+f.gar)", 510, 460),
    item("0,00", 30, 445), item("0,00", 150, 445), item("0,00", 270, 445),
    item("0,11", 390, 445), item("0,22", 510, 445),
    item("Outros Custos", 30, 420), item("Impostos", 150, 420),
    item("Ajuste de posicao", 270, 420), item("Ajuste day trade", 390, 420),
    item("Total de custos operacionais", 510, 420),
    item("0,00", 30, 405), item("0,00", 150, 405), item("1,00", 270, 405),
    item("D", 320, 405), item("0,00", 390, 405),
    item("0,33", 510, 405), item("0,44", 540, 405)
  ];
  const resultado = pdf.interpretarNota(layout([itens]));
  assert.equal(resultado.resumo.total_custos.valor, null);
  assert.ok(resultado.avisos.some(a =>
    a.campo === "Total de custos operacionais" &&
    a.mensagem.includes("Mais de um valor")));
});

test("diagnóstico estrutural não expõe valores, nomes ou CNPJ", () => {
  const layoutNota = notaSintetica();
  const resultado = pdf.interpretarNota(layoutNota);
  const diagnostico = pdf.diagnosticoEstrutural(layoutNota, resultado);
  const json = JSON.stringify(diagnostico);
  assert.equal(diagnostico.versao, 2);
  assert.equal(diagnostico.contemValores, false);
  assert.ok(diagnostico.tabelaNegociacoes.colunas.some(c => c.chave === "valor"));
  assert.ok(diagnostico.resumoFinanceiro.campos.some(c => c.campo === "Total líquido da nota" && c.valorAssociado));
  assert.equal(json.includes("EXEMPLO CTVM"), false);
  assert.equal(json.includes("11.222.333"), false);
  assert.equal(json.includes("123456"), false);
  assert.equal(json.includes("100,00"), false);
});

test("normaliza valores brasileiros sem inventar centavos", () => {
  assert.equal(pdf.normalizarValor("1.234,56"), "1.234,56");
  assert.equal(pdf.normalizarValor("1234.56"), "1.234,56");
  assert.equal(pdf.normalizarValor("10.000"), "10.000,00");
  assert.equal(pdf.normalizarValor("0,00"), "0,00");
  assert.equal(pdf.normalizarValor("abc"), null);
});

function arquivoPdfFalso() {
  return {
    name: "teste.pdf",
    type: "application/pdf",
    size: 100,
    arrayBuffer: async () => new TextEncoder().encode("%PDF-1.6\nconteudo")
  };
}

function pdfjsFalso(senhaCorreta, maxTentativas) {
  const documento = {
    numPages: 1,
    getPage: async () => ({
      getViewport: () => ({ width: 600, height: 800 }),
      getTextContent: async () => ({
        items: [{
          str: "NOTA DE NEGOCIACAO TESTE",
          transform: [10, 0, 0, 10, 30, 750],
          width: 160,
          height: 10
        }]
      }),
      cleanup: () => {}
    }),
    cleanup: async () => {}
  };

  return {
    PasswordResponses: { NEED_PASSWORD: 1, INCORRECT_PASSWORD: 2 },
    getDocument: () => {
      const task = {
        onPassword: null,
        destruido: false,
        destroy: async () => {
          task.destruido = true;
          if (task.rejeitar) task.rejeitar(new Error("destroyed"));
        }
      };
      task.promise = new Promise((resolve, reject) => {
        task.rejeitar = reject;
        let tentativas = 0;
        const pedir = (motivo) => {
          if (task.destruido) return;
          tentativas++;
          task.onPassword((senha) => {
            if (senha === senhaCorreta || senha === String(senhaCorreta)) {
              resolve(documento);
            } else if (tentativas < (maxTentativas || 3)) {
              pedir(2);
            } else {
              const erro = new Error("Incorrect Password");
              erro.name = "PasswordException";
              erro.code = 2;
              reject(erro);
            }
          }, motivo);
        };
        setTimeout(() => pedir(1), 0);
      });
      return task;
    }
  };
}

test("lerPdf valida o conteúdo e não depende do nome ou MIME do arquivo", async () => {
  const casos = [
    { name: "nota-sem-extensao", type: "" },
    { name: "nota.PDF", type: "application/octet-stream" },
    { name: "documento", type: "application/x-pdf" }
  ];

  for (const metadados of casos) {
    const file = { ...arquivoPdfFalso(), ...metadados };
    const layout = await pdf.lerPdf(file, {
      pdfjs: pdfjsFalso("senha-certa"),
      solicitarSenha: async () => "senha-certa"
    });
    assert.equal(layout.totalPaginas, 1, metadados.name);
  }
});

test("lerPdf rejeita arquivo sem assinatura PDF mesmo com nome e MIME de PDF", async () => {
  let tentouAbrir = false;
  const file = {
    ...arquivoPdfFalso(),
    name: "nota.pdf",
    type: "application/pdf",
    arrayBuffer: async () => new TextEncoder().encode("Isto não é um PDF")
  };

  await assert.rejects(
    pdf.lerPdf(file, {
      pdfjs: {
        getDocument: () => {
          tentouAbrir = true;
          throw new Error("não deveria iniciar o leitor");
        }
      }
    }),
    (erro) => erro.code === "invalido" &&
      erro.message.includes("assinatura %PDF")
  );
  assert.equal(tentouAbrir, false);
});

test("lerPdf pede senha e abre com a senha correta", async () => {
  const pedidos = [];
  const layout = await pdf.lerPdf(arquivoPdfFalso(), {
    pdfjs: pdfjsFalso("senha-certa"),
    solicitarSenha: async (pedido) => {
      pedidos.push(pedido);
      return "senha-certa";
    }
  });
  assert.equal(layout.totalPaginas, 1);
  assert.equal(pedidos.length, 1);
  assert.equal(pedidos[0].primeira, true);
  assert.equal(pedidos[0].incorreta, false);
});

test("lerPdf distingue senha incorreta e permite nova tentativa", async () => {
  const pedidos = [];
  const layout = await pdf.lerPdf(arquivoPdfFalso(), {
    pdfjs: pdfjsFalso("senha-certa"),
    solicitarSenha: async (pedido) => {
      pedidos.push(pedido);
      return pedidos.length === 1 ? "senha-errada" : "senha-certa";
    }
  });
  assert.equal(layout.totalPaginas, 1);
  assert.equal(pedidos.length, 2);
  assert.equal(pedidos[0].incorreta, false);
  assert.equal(pedidos[1].incorreta, true);
});

test("lerPdf cancela sem expor ou persistir a senha", async () => {
  const taskRef = {};
  const pdfjs = pdfjsFalso("senha-certa");
  const getDocument = pdfjs.getDocument;
  pdfjs.getDocument = function () {
    const task = getDocument.apply(this, arguments);
    taskRef.task = task;
    return task;
  };
  let pedido = null;
  await assert.rejects(
    pdf.lerPdf(arquivoPdfFalso(), {
      pdfjs: pdfjs,
      solicitarSenha: async (p) => { pedido = p; return null; }
    }),
    (erro) => erro.code === "cancelado" && !String(erro.message).includes("senha-certa")
  );
  assert.equal(pedido.primeira, true);
  assert.equal(taskRef.task.destruido, true);
  assert.equal(taskRef.task.onPassword, null);
});

test("lerPdf informa PDF protegido quando não há interface de senha", async () => {
  await assert.rejects(
    pdf.lerPdf(arquivoPdfFalso(), { pdfjs: pdfjsFalso("senha-certa") }),
    (erro) => erro.code === "senha"
  );
});

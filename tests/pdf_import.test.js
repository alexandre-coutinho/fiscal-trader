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

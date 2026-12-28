"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const adapter = require("../site-fiscal/fiscal-nota-v2.js");
const FiscalNotaClassificacao = require("../site-fiscal/fiscal-nota-classificacao.js");

const RAIZ = path.resolve(__dirname, "..");
const INDEX = path.join(RAIZ, "site-fiscal", "index.html");

const NOTA_ID = "11111111-1111-4111-8111-111111111111";
const LINHA_1 = "22222222-2222-4222-8222-222222222222";
const LINHA_2 = "33333333-3333-4333-8333-333333333333";
const BROKER_ID = "44444444-4444-4444-8444-444444444444";
const ACCOUNT_ID = "55555555-5555-4555-8555-555555555555";
const SUPERSEDES_ID = "66666666-6666-4666-8666-666666666666";

const OPCOES = { broker_id: BROKER_ID, account_id: ACCOUNT_ID };

function copiar(valor) {
  return JSON.parse(JSON.stringify(valor));
}

function linhaLocal(overrides) {
  return Object.assign({
    id: LINHA_1,
    lado: "C",
    mercadoria: "WDO F27",
    vencimento: "04/01/2027",
    qtd: 1,
    preco: "100,00",
    tipo: "DAY TRADE",
    modalidade: "day_trade",
    valor: 10000,
    dc: "D",
    taxa: 0,
    valor_signed: -10000
  }, overrides || {});
}

function linhaSemId(overrides) {
  const linha = linhaLocal(overrides);
  delete linha.id;
  return linha;
}

function resumoLocal(overrides) {
  return Object.assign({
    r: {
      valor_negocios: "100,00",
      irrf: "0,00",
      irrf_dt: "0,00",
      total_conferencia: "100,00",
      total_custos: "0,00",
      total_liquido: "100,00"
    },
    dc: {
      total_liquido_dc: "C",
      total_conferencia_dc: "C"
    }
  }, overrides || {});
}

function notaLocal(overrides) {
  return Object.assign({
    id: NOTA_ID,
    modo: "day_trade_futuros",
    nr_nota: "000.000",
    folha: "1",
    data_pregao: "2026-12-03",
    corretora: "Clear",
    nr_corretora: "",
    linhas: [linhaLocal()],
    resumo: resumoLocal(),
    total_liquido: 10000,
    total_conferencia: 10000,
    salva_em: "2026-12-03T12:00:00.000Z"
  }, overrides || {});
}

function adaptar(nota, opcoes) {
  return adapter.adaptarNotaParaRemoto(nota, opcoes || OPCOES);
}

function uuidLinha(indice) {
  return "22222222-2222-4222-8222-" + String(indice).padStart(12, "0");
}

function muitasLinhas(quantidade) {
  return Array.from({ length: quantidade }, function (_, indice) {
    return linhaLocal({ id: uuidLinha(indice + 1) });
  });
}

/* -------------------------------------------------------------------------
 * Adaptador fiscal-nota-v2
 * ---------------------------------------------------------------------- */

test("1. modalidade common local vira comum remota", () => {
  const out = adaptar(notaLocal({ linhas: [linhaLocal({ modalidade: "common" })] }));
  assert.equal(out.p_content.lines[0].modality, "comum");
});

test("2. modalidade day_trade", () => {
  const out = adaptar(notaLocal({ linhas: [linhaLocal({ modalidade: "day_trade" })] }));
  assert.equal(out.p_content.lines[0].modality, "day_trade");
});

test("3. modalidade ausente bloqueia remoto", () => {
  const linha = linhaLocal();
  delete linha.modalidade;
  assert.throws(
    () => adaptar(notaLocal({ linhas: [linha] })),
    /linha\.modalidade/
  );
});

test("4. modalidade invalida bloqueia remoto", () => {
  for (const modalidade of ["", "comum", "DAY TRADE", "day-trade"]) {
    assert.throws(
      () => adaptar(notaLocal({ linhas: [linhaLocal({ modalidade })] })),
      /linha\.modalidade/
    );
  }
});

test("5. nota antiga sem modalidade permanece local com vazio, mas bloqueia remoto", () => {
  const local = criarContextoLocal();
  const nota = notaLocal();
  delete nota.linhas[0].modalidade;
  nota.linhas[0].tipo = "DAY TRADE";
  const backup = backupLocal(nota);
  const normalizado = valorContexto(local.contexto, "validarBackup(" + JSON.stringify(backup) + ")");
  assert.equal(normalizado.notas[0].linhas[0].modalidade, "");
  assert.equal(normalizado.notas[0].linhas[0].tipo, "DAY TRADE");
  assert.throws(() => adaptar(nota), /linha\.modalidade/);
});

test("6. modalidade preservada no roundtrip de backup (salvar/carregar)", () => {
  const local = criarContextoLocal();
  const nota = notaLocal({ linhas: [linhaLocal({ modalidade: "common" })] });
  const backup = backupLocal(nota);
  const normalizado = valorContexto(local.contexto, "validarBackup(" + JSON.stringify(backup) + ")");
  assert.equal(normalizado.notas[0].linhas[0].modalidade, "common");
  const serializado = JSON.stringify(normalizado);
  const recarregado = valorContexto(local.contexto, "validarBackup(" + serializado + ")");
  assert.equal(recarregado.notas[0].linhas[0].modalidade, "common");
  assert.equal(recarregado.notas[0].linhas[0].id, LINHA_1);
});

test("7. exportacao/importacao preserva modalidade e nao infere do tipo", () => {
  const local = criarContextoLocal();
  const nota = notaLocal({ linhas: [linhaLocal({ modalidade: "day_trade", tipo: "COMUM" })] });
  const exportado = JSON.stringify(backupLocal(nota));
  const importado = valorContexto(local.contexto, "validarBackup(" + exportado + ")");
  assert.equal(importado.notas[0].linhas[0].modalidade, "day_trade");
  assert.equal(importado.notas[0].linhas[0].tipo, "COMUM");
  const notaAntiga = notaLocal();
  delete notaAntiga.linhas[0].modalidade;
  notaAntiga.linhas[0].tipo = "DAY TRADE";
  const antiga = valorContexto(local.contexto, "validarBackup(" + JSON.stringify(backupLocal(notaAntiga)) + ")");
  assert.equal(antiga.notas[0].linhas[0].modalidade, "");
});

test("8. UUID local da nota vira p_client_id sem alteracao", () => {
  const nota = notaLocal();
  const out = adaptar(nota);
  assert.equal(out.p_client_id, NOTA_ID);
  assert.equal(nota.id, NOTA_ID);
});

test("9. UUID local de cada linha vira client_line_id sem alteracao", () => {
  const nota = notaLocal({
    linhas: [linhaLocal(), linhaLocal({ id: LINHA_2, lado: "V", dc: "C" })]
  });
  const out = adaptar(nota);
  assert.equal(out.p_content.lines[0].client_line_id, LINHA_1);
  assert.equal(out.p_content.lines[1].client_line_id, LINHA_2);
  assert.equal(nota.linhas[0].id, LINHA_1);
});

test("10. linha adicionada/removida reindexa line_number", () => {
  const duas = notaLocal({
    linhas: [linhaLocal(), linhaLocal({ id: LINHA_2, lado: "V", dc: "C" })]
  });
  const outDuas = adaptar(duas);
  assert.deepEqual(outDuas.p_content.lines.map((l) => l.line_number), [1, 2]);

  const uma = notaLocal({ linhas: [linhaLocal()] });
  const outUma = adaptar(uma);
  assert.deepEqual(outUma.p_content.lines.map((l) => l.line_number), [1]);
});

test("11. mapeamento C/V para compra/venda", () => {
  const out = adaptar(notaLocal({
    linhas: [
      linhaLocal({ lado: "C", dc: "D" }),
      linhaLocal({ id: LINHA_2, lado: "V", dc: "C" })
    ]
  }));
  assert.equal(out.p_content.lines[0].side, "compra");
  assert.equal(out.p_content.lines[0].direction, "D");
  assert.equal(out.p_content.lines[1].side, "venda");
  assert.equal(out.p_content.lines[1].direction, "C");
});

test("12. Day Trade/Futuros preserva side e D/C de forma independente", () => {
  const out = adaptar(notaLocal({
    linhas: [
      linhaLocal({ lado: "C", dc: "C" }),
      linhaLocal({ id: LINHA_2, lado: "V", dc: "D" })
    ]
  }));
  assert.equal(out.p_content.lines[0].side, "compra");
  assert.equal(out.p_content.lines[0].direction, "C");
  assert.equal(out.p_content.lines[1].side, "venda");
  assert.equal(out.p_content.lines[1].direction, "D");
});

test("12b. Acoes a Vista V2 conserva a regra historica lado x D/C", () => {
  assert.throws(
    () => adaptar(notaLocal({
      modo: "acoes_a_vista",
      linhas: [linhaLocal({ lado: "C", dc: "C" })]
    })),
    /compra exige direcao D/
  );
});

test("12c. D/C invalido continua bloqueado", () => {
  assert.throws(() => adaptar(notaLocal({ linhas: [linhaLocal({ dc: "" })] })), /linha\.dc/);
});

test("13a. D/C aplica sinal aos totais de nota e conferencia", () => {
  const outD = adaptar(notaLocal({
    resumo: resumoLocal({
      r: {
        valor_negocios: "1234,56", irrf: "0,00", irrf_dt: "0,00",
        total_conferencia: "789,01", total_custos: "0,00", total_liquido: "1234,56"
      },
      dc: { total_liquido_dc: "D", total_conferencia_dc: "D" }
    })
  }));
  assert.equal(outD.p_content.summary.total_net, -1234.56);
  assert.equal(outD.p_content.summary.total_conference, -789.01);

  const outC = adaptar(notaLocal({
    resumo: resumoLocal({
      r: {
        valor_negocios: "1234,56", irrf: "0,00", irrf_dt: "0,00",
        total_conferencia: "789,01", total_custos: "0,00", total_liquido: "1234,56"
      },
      dc: { total_liquido_dc: "C", total_conferencia_dc: "C" }
    })
  }));
  assert.equal(outC.p_content.summary.total_net, 1234.56);
  assert.equal(outC.p_content.summary.total_conference, 789.01);
});

test("13b. sinal negativo previo nao sofre dupla inversao", () => {
  const resumoBase = {
    r: {
      valor_negocios: "100,00", irrf: "0,00", irrf_dt: "0,00",
      total_conferencia: "-100,00", total_custos: "0,00", total_liquido: "-100,00"
    }
  };
  const outD = adaptar(notaLocal({ resumo: resumoLocal(Object.assign({}, resumoBase, {
    dc: { total_liquido_dc: "D", total_conferencia_dc: "D" }
  })) }));
  assert.equal(outD.p_content.summary.total_net, -100);
  assert.equal(outD.p_content.summary.total_conference, -100);

  const outC = adaptar(notaLocal({ resumo: resumoLocal(Object.assign({}, resumoBase, {
    dc: { total_liquido_dc: "C", total_conferencia_dc: "C" }
  })) }));
  assert.equal(outC.p_content.summary.total_net, 100);
  assert.equal(outC.p_content.summary.total_conference, 100);
});

test("13c. zero permanece zero com D/C valido", () => {
  for (const dc of ["D", "C"]) {
    const out = adaptar(notaLocal({
      resumo: resumoLocal({
        r: {
          valor_negocios: "0,00", irrf: "0,00", irrf_dt: "0,00",
          total_conferencia: "0,00", total_custos: "0,00", total_liquido: "0,00"
        },
        dc: { total_liquido_dc: dc, total_conferencia_dc: dc }
      })
    }));
    assert.equal(out.p_content.summary.total_net, 0);
    assert.equal(out.p_content.summary.total_conference, 0);
  }
});

test("13d. D/C ausente ou invalido bloqueia os totais", () => {
  const semTotal = resumoLocal();
  delete semTotal.dc.total_liquido_dc;
  assert.throws(
    () => adaptar(notaLocal({ resumo: semTotal })),
    /summary\.total_liquido.*D\/C/
  );

  const invalido = resumoLocal();
  invalido.dc.total_liquido_dc = "X";
  assert.throws(
    () => adaptar(notaLocal({ resumo: invalido })),
    /summary\.total_liquido.*D\/C/
  );

  const semConferencia = resumoLocal();
  delete semConferencia.dc.total_conferencia_dc;
  assert.throws(
    () => adaptar(notaLocal({ resumo: semConferencia })),
    /summary\.total_conferencia.*D\/C/
  );
});

test("13e. adaptador nao altera o objeto local original", () => {
  const nota = notaLocal();
  const antes = JSON.parse(JSON.stringify(nota));
  adaptar(nota);
  assert.deepEqual(nota, antes);
});

test("13. conversao de centavos acontece uma unica vez", () => {
  const out = adaptar(notaLocal({
    linhas: [linhaLocal({ valor: 123456, taxa: 789 })],
    resumo: resumoLocal({
      r: {
        valor_negocios: "1234,56",
        irrf: "1,23",
        irrf_dt: "0,00",
        total_conferencia: "1234,56",
        total_custos: "7,89",
        total_liquido: "1226,67"
      }
    })
  }));
  assert.equal(out.p_content.lines[0].gross_value, 1234.56);
  assert.equal(out.p_content.lines[0].fees, 7.89);
  assert.equal(out.p_content.summary.gross_value, 1234.56);
  assert.equal(out.p_content.summary.irrf, 1.23);
  assert.equal(out.p_content.summary.total_costs, 7.89);
  assert.equal(out.p_content.summary.total_net, 1226.67);
});


test("IRRF da nota vazio vira zero confirmado sem alterar o IRRF Day Trade projetado", () => {
  const nota = notaLocal({
    resumo: resumoLocal({
      r: {
        valor_negocios: "100,00",
        irrf: "",
        irrf_dt: "0,97",
        total_conferencia: "100,00",
        total_custos: "0,00",
        total_liquido: "100,00"
      }
    })
  });
  const antes = copiar(nota);
  const out = adapter.adaptarNotaParaRemoto(
    nota,
    Object.assign({}, OPCOES, { irrf_vazio_como_zero: true })
  );

  assert.equal(out.p_content.summary.irrf, 0);
  assert.equal(out.p_content.summary.irrf_day_trade, 0.97);
  assert.equal(nota.resumo.r.irrf, "");
  assert.equal(nota.resumo.r.irrf_dt, "0,97");
  assert.deepEqual(nota, antes);
});

test("14. preco com tres casas decimais e preservado", () => {
  const out = adaptar(notaLocal({ linhas: [linhaLocal({ preco: "5.000,123" })] }));
  assert.equal(out.p_content.lines[0].price, 5000.123);
});

test("15. preco com seis casas decimais e preservado", () => {
  const out = adaptar(notaLocal({ linhas: [linhaLocal({ preco: "1,234567" })] }));
  assert.equal(out.p_content.lines[0].price, 1.234567);
  assert.equal(adapter.parsePrecoUnitario("0,000001"), 0.000001);
});

test("16. preco invalido ou acima de seis casas e recusado", () => {
  for (const preco of ["abc", "1,2345678", "1.234", "1.234.56", "1,2.3", "1,"]) {
    assert.throws(() => adaptar(notaLocal({ linhas: [linhaLocal({ preco })] })), /linha\.preco/);
  }
});

test("17. ausencia de preco e recusada", () => {
  assert.throws(() => adaptar(notaLocal({ linhas: [linhaLocal({ preco: "" })] })), /preco/);
  const linha = linhaLocal();
  delete linha.preco;
  assert.throws(() => adaptar(notaLocal({ linhas: [linha] })), /preco/);
});

test("18. total_conference nulo e permitido", () => {
  const out = adaptar(notaLocal({
    resumo: resumoLocal({ r: {
      valor_negocios: "100,00", irrf: "0,00", irrf_dt: "0,00",
      total_conferencia: "", total_custos: "0,00", total_liquido: "100,00"
    } })
  }));
  assert.equal(out.p_content.summary.total_conference, null);
});

test("19. ausencia de summary obrigatorio bloqueia e identifica o campo", () => {
  const resumo = resumoLocal();
  delete resumo.r.total_custos;
  assert.throws(
    () => adaptar(notaLocal({ resumo })),
    /summary\.total_custos/
  );

  const resumo2 = resumoLocal();
  delete resumo2.r.valor_negocios;
  assert.throws(
    () => adaptar(notaLocal({ resumo: resumo2 })),
    /summary\.valor_negocios/
  );
});

test("20. broker_id/account_id remotos ausentes ou invalidos bloqueiam", () => {
  assert.throws(() => adaptar(notaLocal(), {}), /broker_id/);
  assert.throws(() => adaptar(notaLocal(), { broker_id: BROKER_ID }), /account_id/);
  assert.throws(
    () => adaptar(notaLocal(), { broker_id: "nao-e-uuid", account_id: ACCOUNT_ID }),
    /broker_id/
  );
});

test("21. folha zero ou negativa e recusada", () => {
  for (const folha of ["0", "0.0", "-1", "", "abc"]) {
    assert.throws(() => adaptar(notaLocal({ folha })), /folha/);
  }
});

test("21b. folha 9999 e aceita", () => {
  const out = adaptar(notaLocal({ folha: "9999" }));
  assert.equal(out.p_content.header.note_sheet, 9999);
});

test("21c. folha 10000 e recusada", () => {
  assert.throws(() => adaptar(notaLocal({ folha: "10000" })), /folha/);
});

test("21d. limite de 2000 linhas e aceito", () => {
  const out = adaptar(notaLocal({ linhas: muitasLinhas(2000) }));
  assert.equal(out.p_content.lines.length, 2000);
  assert.equal(out.p_content.lines[1999].line_number, 2000);
});

test("21e. 2001 linhas sao recusadas", () => {
  assert.throws(() => adaptar(notaLocal({ linhas: muitasLinhas(2001) })), /2000 linhas/);
});

test("21f. conteudo dentro do limite de 1 MiB e aceito", () => {
  assert.equal(adapter.validarTamanhoConteudo({ texto: "x".repeat(1000) }), true);
});

test("21g. conteudo acima do limite de 1 MiB e recusado", () => {
  assert.throws(
    () => adapter.validarTamanhoConteudo({ texto: "x".repeat(adapter.MAX_CONTENT_BYTES + 1) }),
    /1 MiB|excede/
  );
});

test("21h. limite mede bytes UTF-8, nao caracteres", () => {
  const texto = "á".repeat(Math.ceil(adapter.MAX_CONTENT_BYTES / 2) + 1);
  assert.throws(() => adapter.validarTamanhoConteudo({ texto: texto }), /1 MiB|excede/);
});

test("22. numero de nota vazio e recusado", () => {
  for (const nr of ["", "   ", null, undefined]) {
    assert.throws(() => adaptar(notaLocal({ nr_nota: nr })), /nr_nota/);
  }
});

test("23. supersedes sem ID remoto confirmado bloqueia", () => {
  assert.throws(
    () => adaptar(notaLocal(), Object.assign({}, OPCOES, { substitui: true })),
    /supersedes_id/
  );
  assert.throws(
    () => adaptar(notaLocal(), Object.assign({}, OPCOES, { supersedes_id: "invalido" })),
    /supersedes_id/
  );
  const out = adaptar(notaLocal(), Object.assign({}, OPCOES, {
    substitui: true,
    supersedes_id: SUPERSEDES_ID
  }));
  assert.equal(out.p_supersedes_id, SUPERSEDES_ID);
});

test("24. v2 tem exatamente as chaves esperadas", () => {
  const out = adaptar(notaLocal());
  assert.deepEqual(Object.keys(out.p_content).sort(), ["header", "lines", "schema", "summary"]);
  assert.deepEqual(Object.keys(out.p_content.header).sort(), [
    "account_id", "broker_id", "mode", "note_number", "note_sheet", "trade_date"
  ]);
  assert.deepEqual(Object.keys(out.p_content.lines[0]).sort(), [
    "client_line_id", "direction", "fees", "gross_value", "irrf",
    "line_number", "modality", "price", "quantity", "side", "ticker"
  ]);
  assert.deepEqual(Object.keys(out.p_content.summary).sort(), [
    "gross_value", "irrf", "irrf_day_trade", "total_conference",
    "total_costs", "total_net"
  ]);
  assert.equal(out.p_content.schema, "fiscal-nota-v2");
});

test("25. payload e UUIDs sao estaveis em reexecucao e o input nao e mutado", () => {
  const nota = notaLocal({
    linhas: [linhaLocal(), linhaLocal({ id: LINHA_2, lado: "V", dc: "C" })]
  });
  const antes = copiar(nota);
  const r1 = adaptar(nota, Object.assign({}, OPCOES, { supersedes_id: SUPERSEDES_ID }));
  const r2 = adaptar(nota, Object.assign({}, OPCOES, { supersedes_id: SUPERSEDES_ID }));
  assert.deepEqual(r1, r2);
  assert.deepEqual(nota, antes);
  assert.equal(r1.p_client_id, NOTA_ID);
  assert.equal(r1.p_content.lines[0].client_line_id, LINHA_1);
  assert.equal(r1.p_content.lines[1].client_line_id, LINHA_2);
});

test("extras: ticker normalizado, quantidade inteira e linha negativa", () => {
  const out = adaptar(notaLocal({ linhas: [linhaLocal({ mercadoria: "wdo f27" })] }));
  assert.equal(out.p_content.lines[0].ticker, "WDO F27");
  assert.throws(() => adaptar(notaLocal({ linhas: [linhaLocal({ qtd: 0 })] })), /quantidade|qtd/);
  assert.throws(() => adaptar(notaLocal({ linhas: [linhaLocal({ qtd: 1.5 })] })), /qtd/);
  assert.throws(() => adaptar(notaLocal({ linhas: [linhaLocal({ valor: -1 })] })), /gross_value/);
  assert.throws(() => adaptar(notaLocal({ linhas: [linhaLocal({ mercadoria: "" })] })), /mercadoria|ticker/);
});

test("extras: IDs UUID locais sao preservados", () => {
  const out = adaptar(notaLocal());
  assert.equal(out.p_client_id, NOTA_ID);
  assert.equal(out.p_content.lines[0].client_line_id, LINHA_1);
});

test("extras: IDs legados de nota e linha sao convertidos deterministicamente", () => {
  const nota = notaLocal({ id: "n1", linhas: [linhaLocal({ id: "id-linha" })] });
  const out1 = adaptar(nota);
  const out2 = adaptar(nota);

  assert.equal(out1.p_client_id, out2.p_client_id);
  assert.equal(out1.p_content.lines[0].client_line_id, out2.p_content.lines[0].client_line_id);
  assert.equal(out1.p_client_id, adapter.uuidV5("fiscal-trader:note:n1"));
  assert.equal(
    out1.p_content.lines[0].client_line_id,
    adapter.uuidV5("fiscal-trader:note:n1:line:id-linha")
  );
  assert.match(out1.p_client_id, adapter.UUID_RE);
  assert.match(out1.p_content.lines[0].client_line_id, adapter.UUID_RE);
  assert.equal(nota.id, "n1");
  assert.equal(nota.linhas[0].id, "id-linha");
});

test("extras: mesma linha local em notas diferentes nao colide", () => {
  const linha = linhaLocal({ id: "linha-compartilhada" });
  const a = adaptar(notaLocal({ id: "nota-a", linhas: [linha] }));
  const b = adaptar(notaLocal({ id: "nota-b", linhas: [JSON.parse(JSON.stringify(linha))] }));
  assert.notEqual(a.p_client_id, b.p_client_id);
  assert.notEqual(a.p_content.lines[0].client_line_id, b.p_content.lines[0].client_line_id);
});

test("extras: IDs vazios, invalidos ou duplicados bloqueiam remoto", () => {
  assert.throws(() => adaptar(notaLocal({ id: "" })), /nota\.id/);
  assert.throws(() => adaptar(notaLocal({ id: "id com espaco" })), /nota\.id/);
  assert.throws(
    () => adaptar(notaLocal({ linhas: [linhaLocal({ id: "" })] })),
    /linha\.id/
  );
  assert.throws(
    () => adaptar(notaLocal({
      linhas: [linhaLocal({ id: "linha-repetida" }), linhaLocal({ id: "linha-repetida" })]
    })),
    /client_line_id|linha\.id/
  );
  assert.throws(() => adaptar(notaLocal({ modo: "outro" })), /nota\.modo/);
  assert.throws(() => adaptar(notaLocal({ data_pregao: "2026-02-30" })), /data/);
  assert.throws(() => adaptar(notaLocal({ data_pregao: "03/12/2026" })), /data/);
});

const NOTA_951287 = "123f8af5-a4ee-428f-9c18-bf3896cf1e50";
const IDS_951287 = [
  "9f0c32f8-6251-5b13-96ad-46a46b4892f5",
  "06c2a6ad-6780-5be1-8e24-3457de1b74ae",
  "c0571e1c-dc85-5663-b0be-4430a8d86b79",
  "a0c9104e-6053-5faf-bfde-b9e03fe12403"
];

test("951.287: quatro linhas sem id geram UUIDs v5 por line_number", () => {
  const linhas = [
    linhaSemId({ lado: "C", dc: "D", mercadoria: "WDO F27", qtd: 1, preco: "100,00", valor: 10000, taxa: 0 }),
    linhaSemId({ lado: "V", dc: "C", mercadoria: "WDO F27", qtd: 1, preco: "101,00", valor: 10100, taxa: 0 }),
    linhaSemId({ lado: "C", dc: "D", mercadoria: "WIN Z26", qtd: 1, preco: "200,00", valor: 20000, taxa: 0 }),
    linhaSemId({ lado: "V", dc: "C", mercadoria: "WIN Z26", qtd: 1, preco: "201,00", valor: 20100, taxa: 0 })
  ];
  const nota = notaLocal({ id: NOTA_951287, nr_nota: "951.287", linhas });
  const antes = copiar(nota);

  const out1 = adaptar(nota);
  const out2 = adaptar(nota);

  assert.deepEqual(out1.p_content.lines.map((l) => l.client_line_id), IDS_951287);
  assert.deepEqual(out1.p_content.lines.map((l) => l.line_number), [1, 2, 3, 4]);
  assert.deepEqual(
    out1.p_content.lines.map((l) => l.ticker),
    ["WDO F27", "WDO F27", "WIN Z26", "WIN Z26"]
  );
  assert.equal(new Set(out1.p_content.lines.map((l) => l.client_line_id)).size, 4);
  assert.deepEqual(out1, out2);
  assert.deepEqual(nota, antes);
  assert.equal(out1.p_client_id, NOTA_951287);
});

test("951.287: mesmo line_number em notas diferentes gera IDs diferentes", () => {
  const a = adaptar(notaLocal({ id: NOTA_951287, linhas: [linhaSemId()] }));
  const b = adaptar(notaLocal({ id: SUPERSEDES_ID, linhas: [linhaSemId()] }));
  assert.notEqual(a.p_content.lines[0].client_line_id, b.p_content.lines[0].client_line_id);
});

test("951.287: colisao entre UUID derivado e ID explicito e rejeitada", () => {
  const derivado = adapter.uuidV5(
    "fiscal-trader:note:" + NOTA_951287 + ":line-number:1"
  );
  assert.throws(
    () => adaptar(notaLocal({
      id: NOTA_951287,
      linhas: [linhaSemId(), linhaLocal({ id: derivado })]
    })),
    /client_line_id|colisao|duplicado/
  );
});

test("951.287: linha sem id exige nota com UUID valido", () => {
  assert.throws(
    () => adaptar(notaLocal({ id: "nota-legada", linhas: [linhaSemId()] })),
    /nota\.id/
  );
});

test("UUID v5: vetor conhecido permanece estavel", () => {
  assert.equal(
    adapter.uuidV5("www.example.com"),
    "2ed6657d-e927-568b-95e1-2665a8aea6a2"
  );
});

/* -------------------------------------------------------------------------
 * Modelo local no index.html
 * ---------------------------------------------------------------------- */

function criarElementoSimples(tag) {
  return {
    tagName: tag || "div",
    value: "",
    textContent: "",
    innerHTML: "",
    hidden: false,
    disabled: false,
    href: "",
    download: "",
    className: "",
    dataset: {},
    style: {},
    children: [],
    appendChild(child) { this.children.push(child); return child; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    click() {},
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } }
  };
}

function criarContextoLocal() {
  const linhasFormulario = [];
  const resumoCampos = [];
  const pdfResumoCampos = [];
  const elementos = new Map();
  const armazenamento = new Map();
  let ultimoExport = "";

  function obterElemento(id) {
    if (!elementos.has(id)) elementos.set(id, criarElementoSimples());
    return elementos.get(id);
  }

  const documento = {
    baseURI: "file:///site-fiscal/index.html",
    addEventListener() {},
    querySelector(selector) {
      if (selector === "#tLinhas tbody") return obterElemento("tLinhas_tbody");
      if (selector === "#tLinhasAcoes tbody") return obterElemento("tLinhasAcoes_tbody");
      if (selector === "#tNotas tbody") return obterElemento("tNotas_tbody");
      if (selector === "#tLotes tbody") return obterElemento("tLotes_tbody");
      if (selector === "#tConferencias tbody") return obterElemento("tConferencias_tbody");
      if (selector === "#pdfResumoAcoesCampos") return obterElemento("pdfResumoAcoesCampos");
      const dcPdf = selector.match(/data-pdf-resumo-dc-group="([^"]+)"\]\[data-pdf-resumo-dc-key="([^"]+)"\]/);
      if (dcPdf) return pdfResumoCampos.find((el) =>
        el.dataset.pdfResumoDcGroup === dcPdf[1] && el.dataset.pdfResumoDcKey === dcPdf[2]
      ) || null;
      if (selector === '#pdfResumoAcoesCampos [data-pdf-resumo-date="liquidacao"]') {
        return pdfResumoCampos.find((el) => el.dataset.pdfResumoDate === "liquidacao") || null;
      }
      return null;
    },
    querySelectorAll(selector) {
      if (selector === "#tLinhas tbody tr" || selector === "#tLinhasAcoes tbody tr") return linhasFormulario;
      if (selector === "#gridResumo [data-r]") return resumoCampos.filter((el) => el.dataset.r);
      if (selector === "#gridResumo [data-rs]") return resumoCampos.filter((el) => el.dataset.rs);
      if (selector === "#pdfResumoAcoesCampos [data-pdf-resumo-group]") return pdfResumoCampos.filter((el) => el.dataset.pdfResumoGroup);
      if (selector === "#pdfResumoAcoesCampos [data-pdf-resumo-dc-group]") return pdfResumoCampos.filter((el) => el.dataset.pdfResumoDcGroup);
      if (selector === '#pdfResumoAcoesCampos [data-pdf-resumo-date="liquidacao"]') return pdfResumoCampos.filter((el) => el.dataset.pdfResumoDate === "liquidacao");
      if (selector === "#pdfResumoAcoesCampos input") return pdfResumoCampos.filter((el) => el.tagName === "input" || !el.dataset.pdfResumoDcGroup);
      return [];
    },
    getElementById: obterElemento,
    createElement(tag) { return criarElementoSimples(tag); }
  };

  const contexto = {
    console,
    FiscalNotaClassificacao,
    document: documento,
    localStorage: {
      getItem(chave) { return armazenamento.has(chave) ? armazenamento.get(chave) : null; },
      setItem(chave, valor) { armazenamento.set(chave, String(valor)); },
      removeItem(chave) { armazenamento.delete(chave); }
    },
    FiscalAuth: {
      isReady() { return true; },
      isAuthenticated() { return true; },
      getUserId() { return "owner-teste"; },
      whenReady() { return Promise.resolve(); },
      onAuthChange() { return function () {}; }
    },
    crypto: { randomUUID() { return "id-teste-" + Math.random().toString(16).slice(2); } },
    Blob: class {
      constructor(parts) { this.parts = parts || []; }
    },
    URL: {
      createObjectURL(blob) {
        ultimoExport = Array.isArray(blob && blob.parts) ? blob.parts.join("") : "";
        return "blob:teste";
      },
      revokeObjectURL() {}
    },
    FileReader: class {
      readAsText(file) {
        this.result = file.content;
        if (typeof this.onload === "function") this.onload();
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
    confirm() { return true; },
    setTimeout() {},
    clearTimeout() {}
  };
  contexto.window = contexto;
  contexto.__FISCAL_TESTE_LOCAL__ = true;
  contexto.globalThis = contexto;
  contexto.__getUltimoExport = function () { return ultimoExport; };
  vm.createContext(contexto);
  const html = fs.readFileSync(INDEX, "utf8");
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  vm.runInContext(scripts[scripts.length - 1], contexto);
  vm.runInContext(`
    fiscalOwnerAtual = "owner-teste";
    fiscalGeracao = 1;
    fiscalDadosRemotosStatus = "ready";
    fiscalDadosRemotosOwner = "owner-teste";
    fiscalDadosRemotosGeracao = 1;
    fiscalDadosRemotosPendentes = 0;
    renderNotas = function(){};
    renderLotes = function(){};
    renderAbertura = function(){};
    renderConferencias = function(){};
    renderEvolucao = function(){};
    atualizarPainelApuracao = function(){};
    renderAudit = function(){};
  `, contexto);
  return { contexto, documento, linhasFormulario, resumoCampos, pdfResumoCampos };
}

function valorContexto(contexto, expressao) {
  return vm.runInContext(expressao, contexto);
}

function backupLocal(nota) {
  return {
    schema: "fiscal-site-v1",
    notas: [nota],
    lotes: [],
    abertura: null,
    conferencias: {},
    comp: { comum_acum: 0 },
    audit: []
  };
}

function linhaFormulario(valores) {
  return {
    querySelector(selector) {
      const encontrado = selector.match(/data-c="([^"]+)"/);
      if (!encontrado) return null;
      const campo = encontrado[1];
      return { value: Object.prototype.hasOwnProperty.call(valores, campo) ? valores[campo] : "" };
    }
  };
}

function salvarNotaParaConferencia(opcoes) {
  const local = criarContextoLocal();
  const campo = (id, valor) => { local.documento.getElementById(id).value = valor; };
  campo("f_modo", "day_trade_futuros");
  campo("f_data", "2026-12-10");
  campo("f_nr_nota", "TESTE-IRRF");
  campo("f_folha", "1");
  campo("f_corretora", "Clear");
  campo("f_nr_corretora", "");

  const valoresResumo = {
    total_liquido: opcoes.irrfDt === "0,00" ? "98,00" : "97,65",
    total_conferencia: "100,00",
    valor_negocios: "100,00",
    irrf_dt: opcoes.irrfDt,
    total_custos: "2,00",
    total_conta_normal: opcoes.totalContaNormal,
    taxa_operacional: "2,00",
    taxa_registro: "0,00",
    taxas_bmf: "0,00",
    outros_custos: "0,00"
  };
  Object.entries(valoresResumo).forEach(([chave, valor]) => {
    const el = criarElementoSimples("input");
    el.dataset.r = chave;
    el.value = valor;
    local.resumoCampos.push(el);
  });
  const indicadores = {
    total_liquido_dc: "C",
    total_conferencia_dc: "C",
    valor_negocios_dc: "C",
    total_conta_normal_dc: "C"
  };
  Object.entries(indicadores).forEach(([chave, valor]) => {
    const el = criarElementoSimples("select");
    el.dataset.rs = chave;
    el.value = valor;
    local.resumoCampos.push(el);
  });
  local.linhasFormulario.push(linhaFormulario({
    lado: "C", mercadoria: "WDO F27", vencimento: "04/01/2027",
    qtd: "1", preco: "100,00", tipo: "DAY TRADE", modalidade: "day_trade",
    valor: "100,00", dc: "C", taxa: "0,00"
  }));

  valorContexto(local.contexto, "salvarNota();");
  const alertas = local.documento.getElementById("alertasNota").children.map((item) => item.textContent);
  return {
    nota: valorContexto(local.contexto, "state.notas[0]"),
    alertas
  };
}

test("local: conference formula subtracts Day Trade withholding", () => {
  const resultado = salvarNotaParaConferencia({ irrfDt: "0,35", totalContaNormal: "97,65" });
  assert.equal(resultado.nota.total_liquido, 9765);
  assert.deepEqual(resultado.alertas, ["Confer\u00eancia OK: linhas fecham com o resumo."]);
});

test("local: zero Day Trade withholding preserves the existing equality", () => {
  const resultado = salvarNotaParaConferencia({ irrfDt: "0,00", totalContaNormal: "98,00" });
  assert.deepEqual(resultado.alertas, ["Confer\u00eancia OK: linhas fecham com o resumo."]);
});

test("local: missing Day Trade withholding produces partial reconciliation, not zero", () => {
  const resultado = salvarNotaParaConferencia({ irrfDt: "", totalContaNormal: "97,65" });
  assert.equal(resultado.nota.total_liquido, 9765);
  assert.match(resultado.alertas.join(" "), /Confer\u00eancia parcial: IRRF Day Trade n\u00e3o informado/);
  assert.doesNotMatch(resultado.alertas.join(" "), /Confer\u00eancia OK/);
});

test("local: discrepancy remains when Total conta normal is one cent off", () => {
  const resultado = salvarNotaParaConferencia({ irrfDt: "0,35", totalContaNormal: "97,64" });
  assert.match(resultado.alertas.join(" "), /Diverg\u00eancia: Valor dos neg\u00f3cios - custos - IRRF Day Trade/);
});

test("local: validarLinhaNota preserva modalidade e nao infere do tipo", () => {
  const { contexto } = criarContextoLocal();
  const semModalidade = {
    lado: "C", mercadoria: "WDO F27", vencimento: "", qtd: 1,
    preco: "100,00", tipo: "DAY TRADE", valor: 10000, dc: "D", taxa: 0
  };
  const resultado = valorContexto(contexto, "validarLinhaNota(" + JSON.stringify(semModalidade) + ")");
  assert.equal(resultado.modalidade, "");
  assert.equal(resultado.tipo, "DAY TRADE");

  for (const modalidade of ["common", "day_trade"]) {
    const linha = Object.assign({}, semModalidade, { modalidade });
    const normalizada = valorContexto(contexto, "validarLinhaNota(" + JSON.stringify(linha) + ")");
    assert.equal(normalizada.modalidade, modalidade);
  }
  assert.throws(
    () => valorContexto(contexto, "validarLinhaNota(" + JSON.stringify(Object.assign({}, semModalidade, { modalidade: "comum" })) + ")"),
    /modalidade/
  );
});

test("local: lerLinhas le modalidade vazia, common e day_trade", () => {
  const local = criarContextoLocal();
  local.documento.getElementById("f_modo").value = "day_trade_futuros";
  const base = {
    lado: "C", mercadoria: "WDO F27", vencimento: "04/01/2027",
    qtd: "1", preco: "100,00", tipo: "DAY TRADE", valor: "100,00",
    dc: "D", taxa: "0,00", modalidade: ""
  };
  for (const modalidade of ["", "common", "day_trade"]) {
    local.linhasFormulario.length = 0;
    local.linhasFormulario.push(linhaFormulario(Object.assign({}, base, { modalidade })));
    const resultado = valorContexto(local.contexto, "lerLinhas()");
    assert.equal(resultado.erros.length, 0);
    assert.equal(resultado.linhas.length, 1);
    assert.equal(resultado.linhas[0].modalidade, modalidade);
  }

  local.linhasFormulario.length = 0;
  local.linhasFormulario.push(linhaFormulario(Object.assign({}, base, { modalidade: "invalida" })));
  const invalida = valorContexto(local.contexto, "lerLinhas()");
  assert.match(invalida.erros.join(" "), /modalidade/);
});

test("local: salvarNota, exportar e importar preservam modalidade e UUID", () => {
  const local = criarContextoLocal();
  const campo = (id, valor) => { local.documento.getElementById(id).value = valor; };
  campo("f_modo", "day_trade_futuros");
  campo("f_data", "2026-01-10");
  campo("f_nr_nota", "999");
  campo("f_folha", "1");
  campo("f_corretora", "Clear");
  campo("f_nr_corretora", "");

  const resumo = (chave, valor) => {
    const el = criarElementoSimples("input");
    el.dataset.r = chave;
    el.value = valor;
    local.resumoCampos.push(el);
  };
  resumo("total_liquido", "100,00");
  resumo("total_conferencia", "100,00");
  resumo("valor_negocios", "100,00");
  resumo("total_custos", "0,00");
  resumo("total_conta_normal", "100,00");
  resumo("taxa_operacional", "0,00");
  resumo("taxa_registro", "0,00");
  resumo("taxas_bmf", "0,00");
  resumo("outros_custos", "0,00");
  for (const [chave, valor] of [
    ["total_liquido_dc", "C"], ["total_conferencia_dc", "C"],
    ["valor_negocios_dc", "C"], ["total_conta_normal_dc", "C"]
  ]) {
    const el = criarElementoSimples("select");
    el.dataset.rs = chave;
    el.value = valor;
    local.resumoCampos.push(el);
  }

  local.linhasFormulario.push(linhaFormulario({
    id: LINHA_1, lado: "C", mercadoria: "WDO F27", vencimento: "04/01/2027",
    qtd: "1", preco: "100,00", tipo: "AJUSTE", modalidade: "common",
    valor: "100,00", dc: "D", taxa: "0,00"
  }));

  valorContexto(local.contexto, "salvarNota();");
  const nota = valorContexto(local.contexto, "state.notas[0]");
  assert.equal(nota.linhas[0].modalidade, "common");
  assert.equal(nota.linhas[0].id, LINHA_1);
  const notaId = nota.id;

  valorContexto(local.contexto, "exportar();");
  const exportado = local.contexto.__getUltimoExport();
  assert.match(exportado, /"modalidade": "common"/);
  const backup = JSON.parse(exportado);
  assert.equal(backup.notas[0].linhas[0].modalidade, "common");

  valorContexto(local.contexto, `state = {
    schema: "fiscal-site-v1", notas: [], lotes: [], abertura: null,
    conferencias: {}, comp: { comum_acum: 0 }, audit: []
  };`);
  valorContexto(local.contexto, "importar({ content: " + JSON.stringify(exportado) + " });");
  const importado = valorContexto(local.contexto, "state.notas[0]");
  assert.equal(importado.id, notaId);
  assert.equal(importado.linhas[0].id, LINHA_1);
  assert.equal(importado.linhas[0].modalidade, "common");
  assert.equal(importado.market, "futuros");
  assert.equal(importado.entry_model, "futuros_v1");
  assert.equal(importado.linhas[0].tax_modality, "comum");
  assert.equal(importado.linhas[0].operational_strategy, "nao_informada");

  valorContexto(local.contexto, "exportarCsv();");
  const csv = local.contexto.__getUltimoExport();
  assert.match(csv, /market;entry_model;tax_modality;operational_strategy/);
  assert.match(csv, /futuros;futuros_v1;comum;nao_informada/);
});

test("local: nota à vista preserva os campos do PDF Clear e dados complementares do aplicativo", () => {
  const local = criarContextoLocal();
  const campo = (id, valor) => { local.documento.getElementById(id).value = valor; };
  campo("f_formulario", "acoes_a_vista");
  valorContexto(local.contexto, "atualizarFormularioMercado();");
  assert.equal(valorContexto(local.contexto, "modoFormularioAtual()"), "acoes_a_vista");
  assert.equal(valorContexto(local.contexto, "seletorTabelaLinhas(modoFormularioAtual())"), "#tLinhasAcoes tbody");
  assert.equal(local.documento.getElementById("f_modo").value, "acoes_a_vista");
  campo("f_data", "2026-12-10");
  campo("f_nr_nota", "A-VISTA-10");
  campo("f_folha", "1");
  campo("f_corretora", "Clear");

  const campoPdf = (tag, dataset, valor) => {
    const el = criarElementoSimples(tag);
    Object.assign(el.dataset, dataset);
    el.value = valor;
    local.pdfResumoCampos.push(el);
  };
  campoPdf("input", { pdfResumoGroup: "negocios", pdfResumoKey: "valor_operacoes" }, "3.520,00");
  campoPdf("select", { pdfResumoDcGroup: "negocios", pdfResumoDcKey: "valor_operacoes" }, "D");
  campoPdf("input", { pdfResumoGroup: "liquidacao", pdfResumoKey: "liquido_para" }, "3.518,10");
  campoPdf("select", { pdfResumoDcGroup: "liquidacao", pdfResumoDcKey: "liquido_para" }, "D");
  campoPdf("input", { pdfResumoDate: "liquidacao" }, "2026-12-11");

  local.linhasFormulario.push(linhaFormulario({
    id: LINHA_1, pdf_negociacao: "1-BOVESPA", lado: "C", pdf_tipo_mercado: "VISTA",
    pdf_prazo: "D+2", pdf_especificacao_titulo: "PETROBRAS PN", pdf_observacao: "",
    pdf_ticker_candidato: "PETR4", mercadoria: "PETR4", qtd: "100", preco: "35,20",
    valor: "3.520,00", dc: "D", modalidade: "common", operational_strategy: "swing_trade"
  }));

  valorContexto(local.contexto, "salvarNota();");
  const nota = valorContexto(local.contexto, "state.notas[0]");
  assert.equal(nota.modo, "acoes_a_vista");
  assert.equal(nota.market, "a_vista");
  assert.equal(nota.entry_model, "acoes_a_vista_v1");
  assert.equal(nota.linhas[0].mercadoria, "PETR4");
  assert.equal(nota.linhas[0].pdf_negociacao, "1-BOVESPA");
  assert.equal(nota.linhas[0].pdf_tipo_mercado, "VISTA");
  assert.equal(nota.linhas[0].pdf_prazo, "D+2");
  assert.equal(nota.linhas[0].pdf_especificacao_titulo, "PETROBRAS PN");
  assert.equal(nota.linhas[0].pdf_ticker_candidato, "PETR4");
  assert.equal(nota.linhas[0].modalidade, "common");
  assert.equal(nota.linhas[0].tax_modality, "comum");
  assert.equal(nota.linhas[0].operational_strategy, "swing_trade");
  assert.equal(nota.total_liquido, -351810);
  assert.equal(nota.resumo.pdf_clear.negocios.valor_operacoes.valor, "3.520,00");
  assert.equal(nota.resumo.pdf_clear.negocios.valor_operacoes.dc, "D");
  assert.equal(nota.resumo.pdf_clear.liquidacao.liquido_para.valor, "3.518,10");
  assert.equal(nota.resumo.pdf_clear.liquidacao.data, "2026-12-11");

  valorContexto(local.contexto, "exportar();");
  const exportado = local.contexto.__getUltimoExport();
  const backup = JSON.parse(exportado);
  assert.equal(backup.notas[0].resumo.pdf_clear.negocios.valor_operacoes.valor, "3.520,00");
  valorContexto(local.contexto, `state = {
    schema: "fiscal-site-v1", notas: [], lotes: [], abertura: null,
    conferencias: {}, comp: { comum_acum: 0 }, audit: []
  };`);
  valorContexto(local.contexto, "importar({ content: " + JSON.stringify(exportado) + " });");
  const importado = valorContexto(local.contexto, "state.notas[0]");
  assert.equal(importado.linhas[0].pdf_especificacao_titulo, "PETROBRAS PN");
  assert.equal(importado.resumo.pdf_clear.liquidacao.data, "2026-12-11");
});

test("local: controle visual de modalidade esta no HTML", () => {
  const html = fs.readFileSync(INDEX, "utf8");
  assert.match(html, /id="formAcoes"/);
  assert.match(html, /id="formFuturos"/);
  assert.match(html, /<th>Modalidade<\/th>/);
  assert.match(html, /Negociação[\s\S]*C\/V[\s\S]*Tipo mercado[\s\S]*Prazo[\s\S]*Especificação do título[\s\S]*Observação[\s\S]*Quantidade[\s\S]*Preço\/Ajuste[\s\S]*Valor operação\/ajuste[\s\S]*D\/C/);
  assert.match(html, /data-c="pdf_negociacao"/);
  assert.match(html, /data-c="pdf_tipo_mercado"/);
  assert.match(html, /data-c="pdf_prazo"/);
  assert.match(html, /data-c="pdf_especificacao_titulo"/);
  assert.match(html, /data-c="pdf_observacao"/);
  assert.match(html, /data-pdf-resumo-group/);
  assert.match(html, /resumo\.pdf_clear/);
  assert.match(html, /modoSelecionado === "acoes_a_vista"/);
  assert.match(html, /modoSelecionado === "day_trade_futuros"/);
  assert.match(html, /data-c="modalidade"/);
  assert.match(html, /Não classificado/);
  assert.match(html, /data-c="operational_strategy"/);
  assert.match(html, /A apuração mensal usa a classificação fiscal por operação/);
  assert.match(html, /notas mistas de Futuros/);
  assert.match(html, /<option value="common"/);
  assert.match(html, /<option value="day_trade"/);
  assert.match(html, /Comum/);
  assert.match(html, /Day Trade/);
  assert.match(html, /src="fiscal-nota-v2\.js"/);
});

test("localStorage preserva saldos e conferencias locais sem auto-delete em modo remoto", () => {
  const local = criarContextoLocal();
  valorContexto(local.contexto, `
    window.__FISCAL_TESTE_LOCAL__ = false;
    const chave = "fiscal-robosinais-v1:owner-teste";
    const localOriginal = {
      schema: "fiscal-site-v1",
      notas: [{ id: "nota-local" }],
      lotes: [],
      abertura: { id: "local-dt", valor: 3158937, status: "homologado", observacao: "original" },
      abertura_comum: { id: "local-comum", valor: 70646, status: "homologado" },
      conferencias: { "2026-01": { status: "sem_operacoes", who: "Alexandre" } },
      comp: { comum_acum: 0 },
      audit: []
    };
    localStorage.setItem(chave, JSON.stringify(localOriginal));
    state = JSON.parse(JSON.stringify(localOriginal));
    state.notas = [{ id: "nota-atualizada" }];
    state.abertura = { id: "remoto-dt", valor: 999, status: "pendente_conciliacao" };
    state.abertura_comum = null;
    state.conferencias = { "2026-02": { status: "conferido" } };
    save();
  `);
  const persistido = JSON.parse(valorContexto(local.contexto, 'localStorage.getItem("fiscal-robosinais-v1:owner-teste")'));
  assert.equal(persistido.notas[0].id, "nota-local");
  assert.deepEqual(persistido.abertura, { id: "local-dt", valor: 3158937, status: "homologado", observacao: "original" });
  assert.deepEqual(persistido.abertura_comum, { id: "local-comum", valor: 70646, status: "homologado" });
  assert.deepEqual(persistido.conferencias, { "2026-01": { status: "sem_operacoes", who: "Alexandre" } });
});

test("runtime nao habilita fallback local quando a ponte remota esta ausente", () => {
  const local = criarContextoLocal();
  valorContexto(local.contexto, "window.__FISCAL_TESTE_LOCAL__ = false; fiscalDadosRemotosStatus = null;");
  assert.equal(valorContexto(local.contexto, "fiscalDadosRemotosModoAtivo()"), true);
  assert.equal(valorContexto(local.contexto, "fiscalDadosRemotosExigirPronto()"), false);
});

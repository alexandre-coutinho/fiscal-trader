"use strict";

/*
 * Cópia de teste da origem conhecida da nota 951.287.
 * Fonte canônica: NOTA_951287_ORIGEM e NOTA_951287_IDS em site-fiscal/index.html
 * (A2.34), além dos IDs de catálogo registrados nos testes A2.28/A2.32.
 * O módulo não lê nem altera o backup real do operador.
 */

const IDS_LINHAS = Object.freeze([
  "9f0c32f8-6251-5b13-96ad-46a46b4892f5",
  "06c2a6ad-6780-5be1-8e24-3457de1b74ae",
  "c0571e1c-dc85-5663-b0be-4430a8d86b79",
  "a0c9104e-6053-5faf-bfde-b9e03fe12403"
]);

const BROKER = Object.freeze({
  id: "228d2739-aa6e-487e-b36e-68df371768ab",
  name: "Clear"
});

const CONTA = Object.freeze({
  id: "5ca090a0-3a9b-4b64-9309-f0c56bd3541f",
  broker_id: BROKER.id,
  label: "Clear"
});

const INSTRUMENTOS = Object.freeze([
  Object.freeze({
    id: "e4d88b46-b292-474a-bd00-68b4e9e959d5",
    ticker: "WDO F27",
    asset_category: "futuro_dolar",
    expiry_date: "2027-01-04"
  }),
  Object.freeze({
    id: "7bf3478b-2f19-4ab2-851a-1f628db5755d",
    ticker: "WIN Z26",
    asset_category: "futuro_indice",
    expiry_date: "2026-12-16"
  })
]);

function copiar(valor) {
  return JSON.parse(JSON.stringify(valor));
}

function criarNota() {
  return {
    id: "123f8af5-a4ee-428f-9c18-bf3896cf1e50",
    modo: "day_trade_futuros",
    nr_nota: "951.287",
    folha: "1",
    data_pregao: "2026-12-03",
    corretora: "CLEAR CTVM S/A Fone: +55 11 4003-6245 15.107.963/0001-66",
    nr_corretora: "",
    linhas: [
      {
        id: IDS_LINHAS[0],
        lado: "C",
        mercadoria: "WDO F27",
        vencimento: "04/01/2027",
        qtd: 1,
        preco: "5.698,00",
        tipo: "DAY TRADE",
        valor: 15567,
        dc: "D",
        taxa: 0,
        valor_signed: -15567
      },
      {
        id: IDS_LINHAS[1],
        lado: "C",
        mercadoria: "WIN Z26",
        vencimento: "16/12/2026",
        qtd: 1,
        preco: "172.370,00",
        tipo: "DAY TRADE",
        valor: 17280,
        dc: "D",
        taxa: 0,
        valor_signed: -17280
      },
      {
        id: IDS_LINHAS[2],
        lado: "V",
        mercadoria: "WDO F27",
        vencimento: "04/01/2027",
        qtd: 1,
        preco: "5.695,00",
        tipo: "DAY TRADE",
        valor: 12567,
        dc: "C",
        taxa: 0,
        valor_signed: 12567
      },
      {
        id: IDS_LINHAS[3],
        lado: "V",
        mercadoria: "WIN Z26",
        vencimento: "16/12/2026",
        qtd: 1,
        preco: "172.440,00",
        tipo: "DAY TRADE",
        valor: 18680,
        dc: "C",
        taxa: 0,
        valor_signed: 18680
      }
    ],
    resumo: {
      r: {
        venda_disp: "0,00",
        compra_disp: "0,00",
        venda_opc: "0,00",
        compra_opc: "0,00",
        valor_negocios: "16,00",
        irrf: "",
        irrf_dt: "0,00",
        taxa_operacional: "0,00",
        taxa_registro: "1,78",
        taxas_bmf: "0,98",
        outros_custos: "0,00",
        impostos: "0,00",
        ajuste_posicao: "0,00",
        ajuste_dt: "16,00",
        total_custos: "2,76",
        outros: "0,00",
        irrf_operacional: "0,00",
        total_conta_investimento: "",
        total_conta_normal: "18,76",
        total_conferencia: "13,50",
        total_liquido: "18,76"
      },
      dc: {
        valor_negocios_dc: "D",
        total_conta_normal_dc: "D",
        total_conferencia_dc: "C",
        total_liquido_dc: "D"
      }
    },
    total_liquido: -1876,
    total_conferencia: 1350
  };
}

module.exports = Object.freeze({
  IDS_LINHAS: IDS_LINHAS,
  BROKER: BROKER,
  CONTA: CONTA,
  INSTRUMENTOS: INSTRUMENTOS,
  criarNota: criarNota,
  copiar: copiar
});

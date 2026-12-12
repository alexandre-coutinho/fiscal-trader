"use strict";

/* Dados sinteticos para os testes da A2.57.2. Nao representam nota real. */

const OWNER_ID = "11111111-1111-4111-8111-111111111111";
const BROKER_ID = "22222222-2222-4222-8222-222222222222";
const ACCOUNT_ID = "33333333-3333-4333-8333-333333333333";
const PETR4_ID = "44444444-4444-4444-8444-444444444444";
const VALE3_ID = "55555555-5555-4555-8555-555555555555";
const REMOTE_NOTE_ID = "66666666-6666-4666-8666-666666666666";
const REMOTE_LINEAGE_ID = "77777777-7777-4777-8777-777777777777";
const SUPERSEDES_ID = "88888888-8888-4888-8888-888888888888";

function linha(overrides) {
  return Object.assign({
    id: "linha-1",
    lado: "C",
    mercadoria: "PETR4",
    vencimento: "",
    qtd: 10,
    preco: "30,00",
    tipo: "",
    modalidade: "common",
    valor: 30000,
    dc: "D",
    taxa: 0,
    valor_signed: -30000
  }, overrides || {});
}

function nota(overrides) {
  const base = {
    id: "nota-sintetica-1",
    modo: "acoes_a_vista",
    nr_nota: "123.456",
    folha: "1",
    data_pregao: "2026-12-10",
    corretora: "Clear",
    nr_corretora: "",
    linhas: [
      linha(),
      linha({
        id: "linha-2", lado: "V", qtd: 5, preco: "32,00",
        valor: 16000, dc: "C", valor_signed: 16000
      })
    ],
    resumo: {
      r: {
        valor_negocios: "140,00",
        total_custos: "0,00",
        total_liquido: "140,00",
        total_conferencia: "10,00",
        irrf: "",
        irrf_dt: "",
        irrf_operacional: "0,00",
        taxa_operacional: "0,00",
        taxa_registro: "0,00",
        taxas_bmf: "0,00",
        outros_custos: "0,00",
        impostos: "0,00",
        outros: "0,00",
        ajuste_posicao: "0,00",
        ajuste_dt: "0,00"
      },
      dc: {
        valor_negocios_dc: "D",
        total_liquido_dc: "D",
        total_conferencia_dc: "C"
      }
    },
    total_liquido: -14000,
    total_conferencia: 1000,
    salva_em: "2026-12-10T12:00:00.000Z"
  };
  return Object.assign(base, overrides || {});
}

function opcoes(overrides) {
  return Object.assign({
    ownerId: OWNER_ID,
    broker: { id: BROKER_ID, name: "Clear" },
    conta: { id: ACCOUNT_ID, broker_id: BROKER_ID, label: "Clear" },
    instrumentos: [
      { id: PETR4_ID, ticker: "PETR4", asset_category: "acao", expiry_date: null },
      { id: VALE3_ID, ticker: "VALE3", asset_category: "acao", expiry_date: null }
    ],
    source: "manual",
    version: 1,
    costSource: "summary",
    irrfStatus: "nao_verificada",
    irrfNetTreatment: null
  }, overrides || {});
}

function uuidCom(prefixo, indice) {
  return prefixo + "-" + String(indice + 1).padStart(12, "0");
}

function custo(chave, valorCentavos, overrides) {
  return Object.assign({
    item_key: chave,
    item_kind: "folha",
    original_label: chave,
    normalized_code: null,
    section: "custos_operacionais",
    line_number: null,
    parent_key: null,
    amount_cents: valorCentavos,
    direction: "D",
    read_status: "identificado",
    financial_reconciliation_treatment: "incluir",
    tax_cost_treatment: "pendente_validacao",
    source_text: chave,
    justification: "Teste sintetico.",
    documentary_reference: null,
    normative_reference: null,
    import_row_id: null
  }, overrides || {});
}

function respostaCriada(envelope, overrides) {
  const custos = envelope.p_costs.length
    ? envelope.p_costs.map(function (item, i) {
      return { item_key: item.item_key, id: uuidCom("aaaaaaaa-aaaa-4aaa-8aaa", i) };
    })
    : null;
  const irrf = envelope.p_irrf.length
    ? envelope.p_irrf.map(function (_item, i) {
      return { id: uuidCom("bbbbbbbb-bbbb-4bbb-8bbb", i) };
    })
    : null;
  const grupos = envelope.p_position_groups.length
    ? envelope.p_position_groups.map(function (_item, i) {
      return { id: uuidCom("cccccccc-cccc-4ccc-8ccc", i) };
    })
    : null;
  const transferencias = envelope.p_custody_transfers.length
    ? envelope.p_custody_transfers.map(function (_item, i) {
      return { id: uuidCom("dddddddd-dddd-4ddd-8ddd", i) };
    })
    : null;
  const rateios = envelope.p_allocations.length
    ? envelope.p_allocations.map(function (_item, i) {
      return { id: uuidCom("eeeeeeee-eeee-4eee-8eee", i) };
    })
    : null;
  const data = {
    status: "created",
    replayed: false,
    id: REMOTE_NOTE_ID,
    client_id: envelope.p_client_id,
    note_lineage_id: envelope.p_supersedes_id === null
      ? REMOTE_NOTE_ID
      : envelope.p_content.header.note_lineage_id,
    version: envelope.p_supersedes_id === null ? 1 : 2,
    note_status: "lancada",
    supersedes_id: envelope.p_supersedes_id,
    content_sha256: "a".repeat(64),
    components_sha256: "b".repeat(64),
    components_payload_sha256: "c".repeat(64),
    line_ids: envelope.p_content.lines.map(function (linha, i) {
      return {
        line_number: linha.line_number,
        client_line_id: linha.client_line_id,
        trade_id: uuidCom("ffffffff-ffff-4fff-8fff", i)
      };
    }),
    cost_item_ids: custos,
    irrf_ids: irrf,
    position_group_ids: grupos,
    transfer_ids: transferencias,
    allocation_ids: rateios
  };
  return Object.assign(data, overrides || {});
}

function respostaReplay(envelope, overrides) {
  const data = {
    status: "replayed",
    replayed: true,
    id: REMOTE_NOTE_ID,
    client_id: envelope.p_client_id,
    version: envelope.p_supersedes_id === null ? 1 : 2,
    note_status: "lancada",
    supersedes_id: envelope.p_supersedes_id,
    content_sha256: "a".repeat(64),
    components_sha256: "b".repeat(64),
    components_payload_sha256: "c".repeat(64),
    line_ids: envelope.p_content.lines.map(function (linha, i) {
      return {
        line_number: linha.line_number,
        client_line_id: linha.client_line_id,
        trade_id: uuidCom("ffffffff-ffff-4fff-8fff", i)
      };
    })
  };
  return Object.assign(data, overrides || {});
}

module.exports = {
  OWNER_ID,
  BROKER_ID,
  ACCOUNT_ID,
  PETR4_ID,
  VALE3_ID,
  REMOTE_NOTE_ID,
  REMOTE_LINEAGE_ID,
  SUPERSEDES_ID,
  linha,
  nota,
  opcoes,
  custo,
  respostaCriada,
  respostaReplay
};

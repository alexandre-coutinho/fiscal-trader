import test from "node:test";
import assert from "node:assert/strict";
import FiscalApuracaoAdaptador from "../site-fiscal/fiscal-apuracao-adaptador.js";
import FiscalApuracaoMensal from "../site-fiscal/fiscal-apuracao-mensal.js";

const owner = "11111111-1111-4111-8111-111111111111";
const noteId = "22222222-2222-4222-8222-222222222222";
const brokerId = "33333333-3333-4333-8333-333333333333";
const instrumentId = "44444444-4444-4444-8444-444444444444";
const tradeId = "55555555-5555-4555-8555-555555555555";
const costId = "66666666-6666-4666-8666-666666666666";
const reviewId = "77777777-7777-4777-8777-777777777777";
const allocationId = "88888888-8888-4888-8888-888888888888";

function fixture() {
  return {
    owner,
    notes: [{
      id: noteId, owner_id: owner, broker_id: brokerId, account_id: null,
      mode: "acoes_a_vista", trade_date: "2026-03-02", status: "lancada",
      total_net: "199.00", total_costs: "1.00", irrf: "0.00", irrf_day_trade: null,
      content: {
        schema: "fiscal-nota-v3",
        header: { mode: "acoes_a_vista", broker_id: brokerId, market: "a_vista", irrf_section_status: "ausente" },
        lines: [{
          line_number: 1, ticker: "PETR4", modality: "comum",
          tax_modality: "comum", side: "compra", market: "a_vista"
        }]
      }
    }],
    trades: [{
      id: tradeId, owner_id: owner, note_id: noteId, line_number: 1,
      instrument_id: instrumentId, account_id: null, broker_id: brokerId,
      side: "compra", modality: "comum", tax_modality: "comum",
      market: "a_vista", trade_date: "2026-03-02", executed_at: null,
      quantity: "100", gross_value: "200.00", fees: "0.00"
    }],
    instruments: [{
      id: instrumentId, ticker: "PETR4", asset_category: "acao"
    }],
    costItems: [{
      id: costId, owner_id: owner, note_id: noteId, item_key: "clearing:1",
      item_kind: "folha", amount_cents: 100, read_status: "identificado",
      current_review_id: reviewId
    }],
    costReviews: [{
      id: reviewId, owner_id: owner, cost_item_id: costId,
      tax_treatment: "adicionar_custo_aquisicao", tax_status: "confirmado"
    }],
    costAllocations: [{
      id: allocationId, owner_id: owner, note_id: noteId, cost_item_id: costId,
      trade_id: tradeId, allocation_purpose: "fiscal", amount_cents: 100,
      status: "confirmada"
    }],
    irrf: [],
    irrfGroups: []
  };
}

test("adapta nota, operação, instrumento e rateio fiscal confirmado", () => {
  const output = FiscalApuracaoAdaptador.mapear(fixture());
  assert.equal(output.notes.length, 1);
  assert.equal(output.notes[0].modo, "acoes_a_vista");
  assert.equal(output.notes[0].total_costs_cents, 100);
  assert.equal(output.trades.length, 1);
  assert.equal(output.trades[0].ticker, "PETR4");
  assert.equal(output.trades[0].taxModality, "comum");
  assert.equal(output.trades[0].taxFeesCents, 100);
  assert.equal(output.trades[0].institutionId, brokerId);
  assert.equal(output.irrfRecords.length, 0);
});

test("custos documentados de notas de Futuros não exigem revisão nem rateio fiscal manual", () => {
  const data = fixture();
  data.notes[0].mode = "day_trade_futuros";
  data.notes[0].content.header.mode = "day_trade_futuros";
  data.notes[0].content.header.irrf_section_status = "ausente";
  data.notes[0].content.lines[0].tax_modality = "day_trade";
  data.notes[0].irrf_day_trade = "0.00";
  data.trades = [];
  data.costReviews = [];
  data.costAllocations = [];
  data.costItems[0].current_review_id = null;

  const output = FiscalApuracaoAdaptador.mapear(data);
  assert.equal(output.notes.length, 1);
  assert.equal(output.notes[0].total_liquido, 19900);
  assert.equal(output.notes[0].total_costs_cents, 100);
  assert.equal(output.trades.length, 0);
});

test("custos comuns documentados são aceitos sem revisão ou rateio manual", () => {
  const data = fixture();
  data.costReviews = [];
  data.costAllocations = [];
  data.costItems[0].current_review_id = null;

  const output = FiscalApuracaoAdaptador.mapear(data);
  assert.equal(output.trades[0].taxFeesCents, 100);
});

test("rateia automaticamente custos comuns por valor bruto e preserva todos os centavos", () => {
  const data = fixture();
  data.costReviews = [];
  data.costAllocations = [];
  data.costItems[0].current_review_id = null;
  data.notes[0].content.lines.push({
    line_number: 2, ticker: "PETR4", modality: "comum",
    tax_modality: "comum", side: "compra", market: "a_vista"
  });
  data.trades.push({
    ...data.trades[0],
    id: "99999999-9999-4999-8999-999999999999",
    line_number: 2,
    gross_value: "400.00",
    fees: "0.00"
  });

  const output = FiscalApuracaoAdaptador.mapear(data);
  assert.deepEqual(output.trades.map((trade) => trade.taxFeesCents), [33, 67]);
  assert.equal(output.trades.reduce((sum, trade) => sum + trade.taxFeesCents, 0), 100);
});

test("não duplica encargos por operação quando há custos documentais na nota", () => {
  const data = fixture();
  data.costReviews = [];
  data.costAllocations = [];
  data.costItems[0].current_review_id = null;
  data.trades[0].fees = "0.05";

  const output = FiscalApuracaoAdaptador.mapear(data);
  assert.equal(output.trades[0].taxFeesCents, 100);
});

test("preserva encargos específicos quando não há itens de custo na nota", () => {
  const data = fixture();
  data.costItems = [];
  data.notes[0].total_costs = "0.00";
  data.trades[0].fees = "0.05";

  const output = FiscalApuracaoAdaptador.mapear(data);
  assert.equal(output.trades[0].taxFeesCents, 5);
});

test("bloqueia ocorrência de IRRF sem confirmação documental/grupo", () => {
  const data = fixture();
  data.irrfGroups = [{
    id: "99999999-9999-4999-8999-999999999999",
    owner_id: owner, note_id: noteId, group_key: "irrf-1", status: "pendente"
  }];
  data.irrf = [{
    id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    owner_id: owner, note_id: noteId, irrf_group_id: data.irrfGroups[0].id,
    tax_modality: "comum", read_status: "identificado",
    validation_status: "confirmado", net_treatment: "separado",
    withheld_value_cents: 1
  }];
  assert.throws(() => FiscalApuracaoAdaptador.mapear(data), {
    code: "IRRF_GRUPO_PENDENTE"
  });
});

test("componente identificado com valor zero não exige revisão fiscal", () => {
  const data = fixture();
  data.costItems.push({
    id: "99999999-9999-4999-8999-999999999999",
    owner_id: owner,
    note_id: noteId,
    item_key: "pdf_clear:pdf_original:taxa_operacional",
    normalized_code: "clear.taxa_operacional",
    item_kind: "folha",
    amount_cents: 0,
    read_status: "identificado",
    current_review_id: null
  });

  const output = FiscalApuracaoAdaptador.mapear(data);
  assert.equal(output.trades[0].taxFeesCents, 100);
});

test("prioriza PDF original e não soma novamente a cópia do backup", () => {
  const data = fixture();
  Object.assign(data.costItems[0], {
    item_key: "pdf_clear:pdf_original:taxa_registro",
    normalized_code: "clear.taxa_registro"
  });
  data.costItems.push({
    ...data.costItems[0],
    id: "99999999-9999-4999-8999-999999999999",
    item_key: "pdf_clear:clearing:taxa_registro",
    current_review_id: null
  });

  const output = FiscalApuracaoAdaptador.mapear(data);
  assert.equal(output.notes[0].total_costs_cents, 100);
  assert.equal(output.trades[0].taxFeesCents, 100);
});

test("bloqueia divergência entre PDF original e cópia de outra origem", () => {
  const data = fixture();
  Object.assign(data.costItems[0], {
    item_key: "pdf_clear:pdf_original:taxa_registro",
    normalized_code: "clear.taxa_registro"
  });
  data.costItems.push({
    ...data.costItems[0],
    id: "99999999-9999-4999-8999-999999999999",
    item_key: "pdf_clear:clearing:taxa_registro",
    amount_cents: 99,
    current_review_id: null
  });

  const diagnostic = FiscalApuracaoAdaptador.mapearComPendencias(data);
  assert.ok(diagnostic.pendencias.some((item) =>
    item.code === "CUSTO_ORIGEM_DIVERGENTE"
  ));
  assert.throws(() => FiscalApuracaoAdaptador.mapear(data), {
    code: "CUSTO_ORIGEM_DIVERGENTE"
  });
});

test("IRRF identificado no envio da nota não exige confirmação manual posterior", () => {
  const data = fixture();
  data.notes[0].content.header.irrf_section_status = "presente";
  data.irrf = [{
    id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    owner_id: owner,
    note_id: noteId,
    irrf_group_id: null,
    tax_modality: "comum",
    source_kind: "resumo",
    source_item_key: "pdf_clear:irrf_operacoes",
    read_status: "identificado",
    document_value_cents: 0,
    document_base_cents: null,
    calculated_value_cents: null,
    withheld_value_cents: 0,
    compensable_balance_cents: null,
    net_treatment: "separado",
    validation_status: "pendente"
  }];

  const output = FiscalApuracaoAdaptador.mapear(data);
  assert.equal(output.irrfRecords.length, 1);
  assert.equal(output.irrfRecords[0].withheldValueCents, 0);
  assert.equal(output.irrfRecords[0].validationStatus, "confirmado");
});

test("IRRF sem valor identificado continua bloqueado mesmo sem confirmação manual", () => {
  const data = fixture();
  data.notes[0].content.header.irrf_section_status = "presente";
  data.irrf = [{
    id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    owner_id: owner,
    note_id: noteId,
    irrf_group_id: null,
    tax_modality: "comum",
    source_kind: "resumo",
    source_item_key: "pdf_clear:irrf_operacoes",
    read_status: "presente_sem_valor",
    document_value_cents: null,
    document_base_cents: null,
    calculated_value_cents: null,
    withheld_value_cents: null,
    compensable_balance_cents: null,
    net_treatment: "separado",
    validation_status: "pendente"
  }];

  assert.throws(() => FiscalApuracaoAdaptador.mapear(data), {
    code: "IRRF_PENDENTE"
  });
});

test("nota com IRRF presente e nenhuma ocorrência continua gerando pendência de ausência", () => {
  const data = fixture();
  data.notes[0].content.header.irrf_section_status = "presente";

  const diagnostic = FiscalApuracaoAdaptador.mapearComPendencias(data);
  assert.ok(diagnostic.pendencias.some((item) =>
    item.code === "IRRF_REGISTRO_AUSENTE"
  ));
});

test("não aceita dados de proprietário divergente", () => {
  const data = fixture();
  data.trades[0].owner_id = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  assert.throws(() => FiscalApuracaoAdaptador.mapear(data), {
    code: "OWNER_DIVERGENTE"
  });
});

test("mapeia operational_strategy oficial da linha/trade e separa conta e corretora", () => {
  const data = fixture();
  const accountId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  data.notes[0].account_id = accountId;
  data.notes[0].content.lines[0].operational_strategy = "swing_trade";
  const out = FiscalApuracaoAdaptador.mapear(data);
  assert.equal(out.trades[0].operationalStrategy, "swing_trade");
  assert.equal(out.trades[0].accountId, accountId);
  assert.equal(out.trades[0].institutionId, brokerId);
  assert.equal(out.trades[0].taxModality, "comum");

  const semTradeStrategy = fixture();
  semTradeStrategy.trades[0].operational_strategy = null;
  semTradeStrategy.trades[0].account_id = accountId;
  semTradeStrategy.notes[0].content.lines[0].operational_strategy = "outra";
  const out2 = FiscalApuracaoAdaptador.mapear(semTradeStrategy);
  assert.equal(out2.trades[0].operationalStrategy, "outra");
  assert.equal(out2.trades[0].accountId, accountId);
});

test("mantem classificacao operacional ausente como nao informada, sem presumir Swing", () => {
  const out = FiscalApuracaoAdaptador.mapear(fixture());
  assert.equal(out.trades[0].operationalStrategy, undefined);
  const result = FiscalApuracaoMensal.calcular({
    month: "2026-03", notes: out.notes, trades: out.trades, openingPositions: []
  });
  assert.equal(result.swing.status, "pendente");
  assert.equal(result.swing.pendingCount, 1);
  assert.equal(result.swing.targetMonthSalesSharesCents, 0);
});


test("usa classificação fiscal válida da linha e calcula operações quando o trade está não classificado", () => {
  const data = fixture();
  data.trades[0].tax_modality = "nao_classificado";
  data.trades[0].modality = "comum";
  data.trades[0].executed_at = "2026-03-02T10:00:00-03:00";
  data.trades[0].gross_value = "200.00";
  data.trades[0].side = "compra";
  data.notes[0].content.lines[0].tax_modality = "day_trade";
  data.notes[0].content.lines.push({
    line_number: 2, ticker: "PETR4", modality: "comum",
    tax_modality: "day_trade", side: "venda", market: "a_vista"
  });
  data.trades.push({
    ...data.trades[0],
    id: "99999999-9999-4999-8999-999999999999",
    line_number: 2,
    side: "venda",
    gross_value: "220.00",
    executed_at: "2026-03-02T11:00:00-03:00"
  });

  const output = FiscalApuracaoAdaptador.mapear(data);
  assert.deepEqual(output.trades.map((trade) => trade.taxModality), ["day_trade", "day_trade"]);
  assert.doesNotThrow(() => FiscalApuracaoMensal.calcular({
    month: "2026-03",
    notes: output.notes,
    trades: output.trades,
    openingPositions: []
  }));
});

test("bloqueia estrategia operacional divergente entre trade e linha documental", () => {
  const data = fixture();
  data.trades[0].operational_strategy = "swing_trade";
  data.notes[0].content.lines[0].operational_strategy = "outra";
  assert.throws(() => FiscalApuracaoAdaptador.mapear(data), {
    code: "CLASSIFICACAO_INCONSISTENTE"
  });
});

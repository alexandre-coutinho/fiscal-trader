"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const DryRun = require("../site-fiscal/fiscal-dry-run.js");

const OWNER = "11111111-1111-4111-8111-111111111111";
const BROKER = "22222222-2222-4222-8222-222222222222";
const ACCOUNT = "33333333-3333-4333-8333-333333333333";
const INSTRUMENTO = { ticker: "PETR4", asset_category: "acao", expiry_date: null };

function linha(overrides) {
  return Object.assign({
    id: "linha-1",
    line_number: 1,
    lado: "C",
    mercadoria: "PETR4",
    vencimento: "",
    qtd: 10,
    preco: 30,
    modalidade: "common",
    valor: 30000,
    dc: "D",
    taxa: 0,
    valor_signed: -30000
  }, overrides || {});
}

function nota(overrides) {
  return Object.assign({
    id: "nota-1",
    modo: "acoes_a_vista",
    nr_nota: "123.456",
    folha: "1",
    data_pregao: "2026-12-10",
    corretora: "Clear",
    linhas: [linha()],
    total_liquido: -30000,
    total_custos: 0
  }, overrides || {});
}

function envelope(custos) {
  const p_costs = Array.from({ length: custos || 0 }, (_, i) => ({
    item_key: "c" + i, amount_cents: 1
  }));
  return {
    p_client_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    p_content: {
      schema: "fiscal-nota-v3",
      header: {
        account_id: ACCOUNT,
        account_label: "Conta",
        broker_id: BROKER,
        irrf_section_status: "ausente",
        market: "a_vista",
        mode: "acoes_a_vista",
        note_lineage_id: null,
        note_number: "123.456",
        note_sheet: 1,
        source: "manual",
        source_import_id: null,
        trade_date: "2026-12-10"
      },
      lines: [],
      summary: {
        gross_value: 300,
        total_conference: null,
        total_costs: 0,
        total_net: 300,
        total_purchases: 300,
        total_sales: 0
      }
    },
    p_costs: p_costs,
    p_irrf: [],
    p_irrf_groups: [],
    p_documents: [],
    p_position_groups: [],
    p_custody_transfers: [],
    p_allocations: [],
    p_supersedes_id: null,
    p_correction_reason: null
  };
}

function preparadorOk(custos) {
  return () => ({ ok: true, payload: envelope(custos), totalComponentes: custos || 0 });
}

function baseOpcoes(overrides) {
  return Object.assign({
    owner: OWNER,
    agora: "2026-12-12T12:00:00.000Z",
    notas: [],
    instrumentos: [INSTRUMENTO],
    catalogos: {
      brokers: [{ id: BROKER, label: "Clear" }],
      accounts: [{ id: ACCOUNT, broker_id: BROKER, label: "Conta" }]
    },
    prepararEnvelope: preparadorOk(0)
  }, overrides || {});
}

test("nota a vista valida fica apta e nao altera a entrada", () => {
  const entrada = { notas: [nota()], prepararEnvelope: preparadorOk(0) };
  const antes = JSON.stringify(entrada);
  const r = DryRun.executarDryRun(baseOpcoes(entrada));
  assert.equal(r.ok, true);
  assert.equal(r.somente_leitura, true);
  assert.equal(r.notas[0].estado, "apta_sincronizacao");
  assert.equal(r.notas[0].destino, "v3_a_vista");
  assert.equal(r.resumo.apta_sincronizacao, 1);
  assert.equal(JSON.stringify(entrada), antes);
});

test("futuros permanecem locais", () => {
  const r = DryRun.executarDryRun(baseOpcoes({
    notas: [nota({ modo: "day_trade_futuros", linhas: [linha({ modalidade: "day_trade" })] })]
  }));
  assert.equal(r.notas[0].estado, "permanece_local");
  assert.equal(r.notas[0].destino, "local_futuros");
});

test("modalidade vazia fica pendente de classificacao", () => {
  const r = DryRun.executarDryRun(baseOpcoes({
    notas: [nota({ linhas: [linha({ modalidade: "" })] })]
  }));
  assert.equal(r.notas[0].estado, "pendente_classificacao");
});

test("instrumento ausente ou fora do catalogo bloqueia", () => {
  const r = DryRun.executarDryRun(baseOpcoes({
    notas: [nota({ linhas: [linha({ mercadoria: "XXXX3" })] })]
  }));
  assert.equal(r.notas[0].estado, "bloqueada_catalogo");
});

test("limite de 1000 componentes e aplicado no dry-run", () => {
  const ok = DryRun.executarDryRun(baseOpcoes({
    notas: [nota()], prepararEnvelope: preparadorOk(1000)
  }));
  assert.equal(ok.notas[0].estado, "apta_sincronizacao");
  assert.equal(ok.notas[0].total_componentes, 1000);

  const excedido = DryRun.executarDryRun(baseOpcoes({
    notas: [nota()], prepararEnvelope: preparadorOk(1001)
  }));
  assert.equal(excedido.notas[0].estado, "bloqueada_limite");
});

test("bloqueio de custo/IRRF e linhagem tem precedencia correta", () => {
  const custo = DryRun.executarDryRun(baseOpcoes({
    notas: [nota()],
    prepararEnvelope: () => ({
      ok: false,
      bloqueios: [{ codigo: "CUSTOS_NAO_CONCILIADOS", campo: "p_costs", mensagem: "soma diverge" }]
    })
  }));
  assert.equal(custo.notas[0].estado, "bloqueada_custo_irrf");

  const linhagem = DryRun.executarDryRun(baseOpcoes({
    notas: [nota({ supersedes_id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc" })],
    prepararEnvelope: preparadorOk(0)
  }));
  assert.equal(linhagem.notas[0].estado, "bloqueada_linhagem");
});

test("identidade duplicada e sidecar conflict geram conflito", () => {
  const duplicada = DryRun.executarDryRun(baseOpcoes({
    notas: [
      nota({ id: "n1" }),
      nota({ id: "n2" })
    ]
  }));
  assert.equal(duplicada.notas[0].estado, "conflito");
  assert.equal(duplicada.notas[1].estado, "conflito");

  const sidecar = DryRun.executarDryRun(baseOpcoes({
    notas: [nota()],
    sidecar: { registros: [{ local_id: "nota-1", estado: "conflict" }] }
  }));
  assert.equal(sidecar.notas[0].estado, "conflito");
});

test("IRRF ambiguo e diferenca de centavo bloqueiam custo/IRRF", () => {
  const ambiguo = DryRun.executarDryRun(baseOpcoes({
    notas: [nota({ irrf_section_status: "ambiguo" })],
    prepararEnvelope: preparadorOk(0)
  }));
  assert.equal(ambiguo.notas[0].estado, "bloqueada_custo_irrf");

  const centavo = DryRun.executarDryRun(baseOpcoes({
    notas: [nota({ linhas: [linha({ qtd: 3, preco: 10, valor: 30001, valor_signed: -30001 })] })],
    prepararEnvelope: preparadorOk(0)
  }));
  assert.equal(centavo.notas[0].estado, "bloqueada_custo_irrf");
});

test("modulo nao referencia armazenamento, fetch ou RPC", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const fonte = fs.readFileSync(path.join(__dirname, "..", "site-fiscal", "fiscal-dry-run.js"), "utf8");
  assert.equal(/localStorage\.(getItem|setItem|removeItem|clear)|indexedDB\.(open|deleteDatabase)|fetch\s*\(|create_note_v3/.test(fonte), false);
});

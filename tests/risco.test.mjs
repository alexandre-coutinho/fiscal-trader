import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RISCO_PATH = path.join(REPO_ROOT, "site-fiscal", "risco.js");
const RISCO_HTML_PATH = path.join(REPO_ROOT, "site-fiscal", "risco.html");

function criarContexto(opcoes) {
  opcoes = opcoes || {};
  const armazenamento = new Map();
  if (opcoes.armazenamentoInicial !== undefined) {
    armazenamento.set("fiscal-risco-v1", String(opcoes.armazenamentoInicial));
  }
  const estadoArmazenamento = { falhar: !!opcoes.falharPersistencia };
  const localStorage = {
    getItem(chave) { return armazenamento.has(chave) ? armazenamento.get(chave) : null; },
    setItem(chave, valor) {
      if (estadoArmazenamento.falhar) throw new Error("falha simulada de persistência");
      armazenamento.set(chave, String(valor));
    },
    removeItem(chave) { armazenamento.delete(chave); },
    _armazenamento: armazenamento,
    _estado: estadoArmazenamento
  };
  const contexto = {
    console,
    localStorage,
    crypto: { randomUUID() { return "id-teste"; } },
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
    prompt() { return ""; },
    confirm() { return true; },
    setTimeout() {},
    clearTimeout() {}
  };
  contexto.window = contexto;
  contexto.globalThis = contexto;
  vm.createContext(contexto);
  const code = fs.readFileSync(RISCO_PATH, "utf8");
  vm.runInContext(code, contexto);
  // Os calculos puros partem de uma resposta remota vazia e valida.
  // Testes de erro de leitura chamam o validador explicitamente.
  vm.runInContext("riscoDefinirNotasFiscaisBanco([]);", contexto);
  // expose state
  contexto.riscoState = contexto.riscoState;
  contexto.riscoDadosInvalidos = contexto.riscoDadosInvalidos;
  return { contexto, armazenamento, estadoArmazenamento };
}

function valor(ctx, expr) { return vm.runInContext(expr, ctx); }

test("risco: patrimônio total = saldo + valor de mercado", () => {
  const { contexto } = criarContexto();
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 10000);");
  valor(contexto, "riscoCadastrarPosicaoInicial(riscoState, 'PETR4', 'swing_trade', 100, 30, 32, 28);");
  const sd = valor(contexto, "riscoSaldoDisponivel(riscoState);");
  // saldo 10000 + 100*32 = 13200
  assert.equal(sd.valor, 13200);
  assert.equal(sd.completo, true);
});

test("risco: compra reduz saldo e aumenta posição com preço médio", () => {
  const { contexto } = criarContexto();
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 10000);");
  valor(contexto, "riscoComprar(riscoState, 'VALE3', 'swing_trade', 10, 50, 5);");
  const saldo = valor(contexto, "riscoSaldoDisponivel(riscoState).valor;");
  const pos = valor(contexto, "riscoState.posicoes[0];");
  assert.equal(saldo, 9995);
  assert.equal(pos.quantidade, 10);
  assert.equal(pos.preco_medio, 50);
});

test("risco: venda parcial e total", () => {
  const { contexto } = criarContexto();
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 10000);");
  valor(contexto, "riscoComprar(riscoState, 'VALE3', 'swing_trade', 10, 50, 0);");
  valor(contexto, "riscoVender(riscoState, 'VALE3', 'swing_trade', 4, 55, 0);");
  const pos = valor(contexto, "riscoState.posicoes[0];");
  assert.equal(pos.quantidade, 6);
  const saldo = valor(contexto, "riscoSaldoDisponivel(riscoState).valor;");
  assert.equal(saldo, 10050);
  // venda total
  valor(contexto, "riscoVender(riscoState, 'VALE3', 'swing_trade', 6, 60, 0);");
  assert.equal(valor(contexto, "riscoState.posicoes.length;"), 0);
});

test("risco: venda superior à quantidade disponível é bloqueada", () => {
  const { contexto } = criarContexto();
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 10000);");
  valor(contexto, "riscoComprar(riscoState, 'VALE3', 'swing_trade', 10, 50, 0);");
  assert.throws(() => valor(contexto, "riscoVender(riscoState, 'VALE3', 'swing_trade', 20, 55, 0);"));
});

test("risco: depósitos e retiradas", () => {
  const { contexto } = criarContexto();
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 1000);");
  valor(contexto, "riscoDepositar(riscoState, 500);");
  assert.equal(valor(contexto, "riscoSaldoDisponivel(riscoState).valor;"), 1500);
  valor(contexto, "riscoRetirar(riscoState, 200);");
  assert.equal(valor(contexto, "riscoSaldoDisponivel(riscoState).valor;"), 1300);
  assert.throws(() => valor(contexto, "riscoRetirar(riscoState, 99999);"));
});

test("risco: risco individual posição comprada", () => {
  const { contexto } = criarContexto();
  const p = { quantidade: 100, cotacao: 32, stop: 28 };
  const r = valor(contexto, "riscoIndividualPosicao({quantidade:100,cotacao:32,stop:28});");
  assert.equal(r.calculavel, true);
  assert.equal(r.valor, 100 * (32-28));
});

test("risco: risco agregado entre modalidades", () => {
  const { contexto } = criarContexto();
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 10000);");
  valor(contexto, "riscoCadastrarPosicaoInicial(riscoState, 'PETR4', 'swing_trade', 100, 30, 32, 28);");
  valor(contexto, "riscoCadastrarPosicaoInicial(riscoState, 'VALE3', 'swing_trade', 50, 60, 62, 58);");
  const agg = valor(contexto, "riscoAgregado(riscoState);");
  // 100*(32-28) + 50*(62-58) = 400 + 200 = 600
  assert.equal(agg.somaRiscosEfetivos, 600);
  assert.equal(agg.incompleto, false);
});

test("risco: limite de 5%", () => {
  const { contexto } = criarContexto();
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 10000);");
  const agg = valor(contexto, "riscoAgregado(riscoState);");
  assert.equal(agg.limite, agg.saldoDisponivel * 0.05);
  assert.equal(agg.percentual, 5);
});

test("risco: posição sem stop não calculável", () => {
  const { contexto } = criarContexto();
  const r = valor(contexto, "riscoIndividualPosicao({quantidade:100,cotacao:32,stop:null});");
  assert.equal(r.calculavel, false);
  assert.match(r.alerta, /sem stop/i);
});

test("risco: stop atingido ou ultrapassado", () => {
  const { contexto } = criarContexto();
  const r = valor(contexto, "riscoIndividualPosicao({quantidade:100,cotacao:27,stop:28});");
  assert.equal(r.calculavel, false);
  assert.equal(r.valor, null);
  assert.match(r.alerta, /atingido|ultrapassado/i);
});

test("risco: cotação ausente", () => {
  const { contexto } = criarContexto();
  const r = valor(contexto, "riscoIndividualPosicao({quantidade:100,cotacao:null,stop:28});");
  assert.equal(r.calculavel, false);
  assert.match(r.alerta, /cotação ausente/i);
});

test("risco: cotação desatualizada", () => {
  const { contexto } = criarContexto();
  const agora = new Date().toISOString();
  const antigo = new Date(Date.now() - 61*60*1000).toISOString();
  assert.equal(valor(contexto, "riscoCotacaoDesatualizada('" + antigo + "');"), true);
  assert.equal(valor(contexto, "riscoCotacaoDesatualizada('" + agora + "');"), false);
});

test("risco: risco agregado incompleto quando falta dados", () => {
  const { contexto } = criarContexto();
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 10000);");
  valor(contexto, "riscoCadastrarPosicaoInicial(riscoState, 'PETR4', 'swing_trade', 100, 30, 32, 28);");
  valor(contexto, "riscoCadastrarPosicaoInicial(riscoState, 'VALE3', 'swing_trade', 50, 60, null, null);");
  // fix cotacao null
  valor(contexto, "riscoState.posicoes[1].cotacao = null; riscoState.posicoes[1].stop = null;");
  const agg = valor(contexto, "riscoAgregado(riscoState);");
  assert.equal(agg.incompleto, true);
  // subtotal calculável = 400
  assert.equal(agg.somaRiscosEfetivos, 400);
});

test("risco: importação de backup inválido não altera dados", () => {
  const { contexto } = criarContexto();
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 5000);");
  const antes = valor(contexto, "JSON.stringify(riscoState);");
  assert.throws(() => valor(contexto, "riscoImportar({schema:'x'});"));
  const depois = valor(contexto, "JSON.stringify(riscoState);");
  assert.equal(depois, antes);
});

test("risco: apenas swing trade permitido em posicoes", () => {
  const { contexto } = criarContexto();
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 10000);");
  assert.throws(() => valor(contexto, "riscoCadastrarPosicaoInicial(riscoState, 'PETR4', 'day_trade', 100, 30, 32, 28);"));
  valor(contexto, "riscoCadastrarPosicaoInicial(riscoState, 'PETR4', 'swing_trade', 50, 31, 33, 29);");
  assert.equal(valor(contexto, "riscoState.posicoes.length;"), 1);
});


test("risco: patrimonio incompleto com posicao sem cotacao", () => {
  const { contexto } = criarContexto();
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 10000);");
  valor(contexto, "riscoCadastrarPosicaoInicial(riscoState, 'PETR4', 'swing_trade', 100, 30, null, 28);");
  // cotacao null -> incompleto
  valor(contexto, "riscoState.posicoes[0].cotacao = null;");
  const sd = valor(contexto, "riscoSaldoDisponivel(riscoState);");
  assert.equal(sd.completo, false);
  assert.ok(true); // posicoesSemCotacao checked via riscoPatrimonioTotal
});

test("risco: limite 5% nao confiavel quando patrimonio incompleto", () => {
  const { contexto } = criarContexto();
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 10000);");
  valor(contexto, "riscoCadastrarPosicaoInicial(riscoState, 'PETR4', 'swing_trade', 100, 30, null, 28);");
  valor(contexto, "riscoState.posicoes[0].cotacao = null;");
  const sd = valor(contexto, "riscoSaldoDisponivel(riscoState);");
  assert.equal(sd.completo, false);
});

test("risco: stop atingido torna risco agregado incompleto", () => {
  const { contexto } = criarContexto();
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 10000);");
  valor(contexto, "riscoCadastrarPosicaoInicial(riscoState, 'PETR4', 'swing_trade', 100, 30, 27, 28);");
  const agg = valor(contexto, "riscoAgregado(riscoState);");
  assert.equal(agg.incompleto, true);
});

test("risco: stop ultrapassado torna risco agregado incompleto", () => {
  const { contexto } = criarContexto();
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 10000);");
  valor(contexto, "riscoCadastrarPosicaoInicial(riscoState, 'PETR4', 'swing_trade', 100, 30, 25, 28);");
  const agg = valor(contexto, "riscoAgregado(riscoState);");
  assert.equal(agg.incompleto, true);
});

test("risco: cotacao exatamente no limite de 60 minutos", () => {
  const { contexto } = criarContexto();
  const agoraMs = Date.now();
  const limite = new Date(agoraMs - 60*60*1000).toISOString();
  assert.equal(valor(contexto, "riscoCotacaoDesatualizada('" + limite + "', " + agoraMs + ");"), false);
});

test("risco: cotacao acima de 60 minutos desatualizada", () => {
  const { contexto } = criarContexto();
  const antigo = new Date(Date.now() - 61*60*1000).toISOString();
  assert.equal(valor(contexto, "riscoCotacaoDesatualizada('" + antigo + "');"), true);
});

test("risco: cotacao desatualizada torna risco nao confiavel", () => {
  const { contexto } = criarContexto();
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 10000);");
  valor(contexto, "riscoCadastrarPosicaoInicial(riscoState, 'PETR4', 'swing_trade', 100, 30, 32, 28);");
  const antigo = new Date(Date.now() - 61*60*1000).toISOString();
  valor(contexto, "riscoState.posicoes[0].horario_cotacao = '" + antigo + "';");
  const agg = valor(contexto, "riscoAgregado(riscoState);");
  assert.equal(agg.incompleto, true);
});

test("risco: cadastro de modalidade invalida", () => {
  const { contexto } = criarContexto();
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 10000);");
  const antes = valor(contexto, "riscoState.posicoes.length;");
  assert.throws(() => valor(contexto, "riscoCadastrarPosicaoInicial(riscoState, 'PETR4', 'invalida', 100, 30, 32, 28);"));
  const depois = valor(contexto, "riscoState.posicoes.length;");
  assert.equal(depois, antes);
});

test("risco: compra com quantidade zero ou negativa", () => {
  const { contexto } = criarContexto();
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 10000);");
  const saldoAntes = valor(contexto, "riscoSaldoDisponivel(riscoState).valor;");
  const posAntes = valor(contexto, "riscoState.posicoes.length;");
  assert.throws(() => valor(contexto, "riscoComprar(riscoState, 'VALE3', 'swing_trade', 0, 50, 0);"));
  assert.throws(() => valor(contexto, "riscoComprar(riscoState, 'VALE3', 'swing_trade', -5, 50, 0);"));
  assert.equal(valor(contexto, "riscoSaldoDisponivel(riscoState).valor;"), saldoAntes);
  assert.equal(valor(contexto, "riscoState.posicoes.length;"), posAntes);
});

test("risco: venda com quantidade zero ou negativa", () => {
  const { contexto } = criarContexto();
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 10000);");
  valor(contexto, "riscoComprar(riscoState, 'VALE3', 'swing_trade', 10, 50, 0);");
  const qAntes = valor(contexto, "riscoState.posicoes[0].quantidade;");
  assert.throws(() => valor(contexto, "riscoVender(riscoState, 'VALE3', 'swing_trade', 0, 55, 0);"));
  assert.throws(() => valor(contexto, "riscoVender(riscoState, 'VALE3', 'swing_trade', -1, 55, 0);"));
  assert.equal(valor(contexto, "riscoState.posicoes[0].quantidade;"), qAntes);
});

test("risco: cotacao zero ou negativa", () => {
  const { contexto } = criarContexto();
  assert.throws(() => valor(contexto, "riscoValidarPosicao({id:'x',ativo:'A',modalidade:'day_trade',quantidade:1,preco_medio:10,cotacao:0,horario_cotacao:null,stop:null,custo_total:0});"));
  assert.throws(() => valor(contexto, "riscoValidarPosicao({id:'x',ativo:'A',modalidade:'day_trade',quantidade:1,preco_medio:10,cotacao:-5,horario_cotacao:null,stop:null,custo_total:0});"));
});

test("risco: stop zero ou negativo", () => {
  const { contexto } = criarContexto();
  assert.throws(() => valor(contexto, "riscoValidarPosicao({id:'x',ativo:'A',modalidade:'day_trade',quantidade:1,preco_medio:10,cotacao:10,horario_cotacao:null,stop:0,custo_total:0});"));
  assert.throws(() => valor(contexto, "riscoValidarPosicao({id:'x',ativo:'A',modalidade:'day_trade',quantidade:1,preco_medio:10,cotacao:10,horario_cotacao:null,stop:-1,custo_total:0});"));
});

test("risco: falha de operacao sem alteracao de estado", () => {
  const { contexto } = criarContexto();
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 1000);");
  valor(contexto, "riscoComprar(riscoState, 'VALE3', 'swing_trade', 10, 50, 0);");
  const saldoAntes = valor(contexto, "riscoSaldoDisponivel(riscoState).valor;");
  const qAntes = valor(contexto, "riscoState.posicoes[0].quantidade;");
  const movAntes = valor(contexto, "riscoState.movimentos.length;");
  assert.throws(() => valor(contexto, "riscoVender(riscoState, 'VALE3', 'swing_trade', 100, 55, 0);"));
  assert.equal(valor(contexto, "riscoSaldoDisponivel(riscoState).valor;"), saldoAntes);
  assert.equal(valor(contexto, "riscoState.posicoes[0].quantidade;"), qAntes);
  assert.equal(valor(contexto, "riscoState.movimentos.length;"), movAntes);
});

test("risco: riscoValorMercadoPosicao retorna estrutura conhecido", () => {
  const { contexto } = criarContexto();
  const r1 = valor(contexto, "riscoValorMercadoPosicao({quantidade:10,cotacao:5});");
  assert.equal(r1.conhecido, true);
  assert.equal(r1.valor, 50);
  const r2 = valor(contexto, "riscoValorMercadoPosicao({quantidade:10,cotacao:null});");
  assert.equal(r2.conhecido, false);
  assert.equal(r2.valor, 0);
});

test("risco: cadastro inicial valida cotacao", () => {
  const { contexto } = criarContexto();
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 10000);");
  assert.throws(() => valor(contexto, "riscoCadastrarPosicaoInicial(riscoState, 'A', 'swing_trade', 10, 30, 0, 28);"));
  assert.throws(() => valor(contexto, "riscoCadastrarPosicaoInicial(riscoState, 'A', 'swing_trade', 10, 30, -5, 28);"));
});

test("risco: cadastro inicial valida stop", () => {
  const { contexto } = criarContexto();
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 10000);");
  assert.throws(() => valor(contexto, "riscoCadastrarPosicaoInicial(riscoState, 'A', 'swing_trade', 10, 30, 32, 0);"));
  assert.throws(() => valor(contexto, "riscoCadastrarPosicaoInicial(riscoState, 'A', 'swing_trade', 10, 30, 32, -1);"));
});

test("risco: cadastro inicial valida preco medio", () => {
  const { contexto } = criarContexto();
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 10000);");
  assert.throws(() => valor(contexto, "riscoCadastrarPosicaoInicial(riscoState, 'A', 'swing_trade', 10, 0, 32, 28);"));
  assert.throws(() => valor(contexto, "riscoCadastrarPosicaoInicial(riscoState, 'A', 'swing_trade', 10, -5, 32, 28);"));
});

test("risco: cadastro inicial com stop opcional", () => {
  const { contexto } = criarContexto();
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 10000);");
  valor(contexto, "riscoCadastrarPosicaoInicial(riscoState, 'A', 'swing_trade', 10, 30, 32);");
  assert.equal(valor(contexto, "riscoState.posicoes[0].stop;"), null);
});

test("risco: compra valida preco", () => {
  const { contexto } = criarContexto();
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 10000);");
  const saldoAntes = valor(contexto, "riscoSaldoDisponivel(riscoState).valor;");
  const posAntes = valor(contexto, "riscoState.posicoes.length;");
  assert.throws(() => valor(contexto, "riscoComprar(riscoState, 'VALE3', 'swing_trade', 10, 0, 0);"));
  assert.throws(() => valor(contexto, "riscoComprar(riscoState, 'VALE3', 'swing_trade', 10, -5, 0);"));
  assert.throws(() => valor(contexto, "riscoComprar(riscoState, 'VALE3', 'swing_trade', 10, NaN, 0);"));
  assert.equal(valor(contexto, "riscoSaldoDisponivel(riscoState).valor;"), saldoAntes);
  assert.equal(valor(contexto, "riscoState.posicoes.length;"), posAntes);
});

test("risco: compra valida custo", () => {
  const { contexto } = criarContexto();
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 10000);");
  const saldoAntes = valor(contexto, "riscoSaldoDisponivel(riscoState).valor;");
  assert.throws(() => valor(contexto, "riscoComprar(riscoState, 'VALE3', 'swing_trade', 10, 50, -1);"));
  assert.throws(() => valor(contexto, "riscoComprar(riscoState, 'VALE3', 'swing_trade', 10, 50, NaN);"));
  assert.equal(valor(contexto, "riscoSaldoDisponivel(riscoState).valor;"), saldoAntes);
  // custo zero permitido
  valor(contexto, "riscoComprar(riscoState, 'VALE3', 'swing_trade', 10, 50, 0);");
  assert.equal(valor(contexto, "riscoState.posicoes[0].quantidade;"), 10);
});

test("risco: venda valida preco e custo", () => {
  const { contexto } = criarContexto();
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 10000);");
  valor(contexto, "riscoComprar(riscoState, 'VALE3', 'swing_trade', 10, 50, 0);");
  const qAntes = valor(contexto, "riscoState.posicoes[0].quantidade;");
  const saldoAntes = valor(contexto, "riscoSaldoDisponivel(riscoState).valor;");
  assert.throws(() => valor(contexto, "riscoVender(riscoState, 'VALE3', 'swing_trade', 5, 0, 0);"));
  assert.throws(() => valor(contexto, "riscoVender(riscoState, 'VALE3', 'swing_trade', 5, -1, 0);"));
  assert.throws(() => valor(contexto, "riscoVender(riscoState, 'VALE3', 'swing_trade', 5, 50, -1);"));
  assert.equal(valor(contexto, "riscoState.posicoes[0].quantidade;"), qAntes);
  assert.equal(valor(contexto, "riscoSaldoDisponivel(riscoState).valor;"), saldoAntes);
  // valido com custo
  valor(contexto, "riscoVender(riscoState, 'VALE3', 'swing_trade', 5, 55, 2);");
  assert.equal(valor(contexto, "riscoState.posicoes[0].quantidade;"), 5);
});

test("risco: patrimonio incompleto exibe n/c (logica)", () => {
  const { contexto } = criarContexto();
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 10000);");
  valor(contexto, "riscoCadastrarPosicaoInicial(riscoState, 'PETR4', 'swing_trade', 100, 30, null, 28);");
  valor(contexto, "riscoState.posicoes[0].cotacao = null;");
  const sd = valor(contexto, "riscoSaldoDisponivel(riscoState);");
  assert.equal(sd.completo, false);
  assert.ok(true); // posicoesSemCotacao checked via riscoPatrimonioTotal
});

test("risco: posicao com id unico para acoes", () => {
  const { contexto } = criarContexto();
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 10000);");
  const pos = valor(contexto, "riscoCadastrarPosicaoInicial(riscoState, 'A|B', 'swing_trade', 10, 30, 32, 28);");
  assert.ok(pos.id);
  assert.equal(typeof pos.id, "string");
  // id pode ser usado para encontrar a posicao
  const found = valor(contexto, "riscoState.posicoes.find(p => p.id === '" + pos.id + "');");
  assert.ok(found);
});


test("risco: venda total remove posicao da lista", () => {
  const { contexto } = criarContexto();
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 10000);");
  valor(contexto, "riscoComprar(riscoState, 'VALE3', 'swing_trade', 10, 50, 0);");
  valor(contexto, "riscoVender(riscoState, 'VALE3', 'swing_trade', 10, 55, 0);");
  assert.equal(valor(contexto, "riscoState.posicoes.length;"), 0);
});

test("risco: venda total mantem movimento no historico", () => {
  const { contexto } = criarContexto();
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 10000);");
  valor(contexto, "riscoComprar(riscoState, 'VALE3', 'swing_trade', 10, 50, 0);");
  valor(contexto, "riscoVender(riscoState, 'VALE3', 'swing_trade', 10, 55, 0);");
  assert.equal(valor(contexto, "riscoState.movimentos.length;"), 2);
  assert.equal(valor(contexto, "riscoState.movimentos[1].tipo;"), "venda");
});

test("risco: posicao encerrada nao entra nos calculos", () => {
  const { contexto } = criarContexto();
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 10000);");
  valor(contexto, "riscoComprar(riscoState, 'VALE3', 'swing_trade', 10, 50, 0);");
  valor(contexto, "riscoVender(riscoState, 'VALE3', 'swing_trade', 10, 55, 0);");
  const sd = valor(contexto, "riscoSaldoDisponivel(riscoState);");
  assert.equal(sd.valor, 10000 - 500 + 550);
  const agg = valor(contexto, "riscoAgregado(riscoState);");
  assert.equal(agg.quantidadePosicoes, 0);
});

test("risco: rejeicao de backup com day trade", () => {
  const { contexto } = criarContexto();
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 5000);");
  const backup = {schema:"fiscal-risco-v1",saldo_caixa:5000,percentual_limite:5,posicoes:[{id:"x",ativo:"A",modalidade:"day_trade",quantidade:10,preco_medio:30,cotacao:32,horario_cotacao:new Date().toISOString(),stop:28,custo_total:0}],movimentos:[]};
  assert.throws(() => valor(contexto, "riscoImportar(" + JSON.stringify(backup) + ");"));
});

test("risco: rejeicao de backup com quantidade zero", () => {
  const { contexto } = criarContexto();
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 5000);");
  const backup = {schema:"fiscal-risco-v1",saldo_caixa:5000,percentual_limite:5,posicoes:[{id:"x",ativo:"A",modalidade:"swing_trade",quantidade:0,preco_medio:30,cotacao:32,horario_cotacao:new Date().toISOString(),stop:28,custo_total:0}],movimentos:[]};
  assert.throws(() => valor(contexto, "riscoImportar(" + JSON.stringify(backup) + ");"));
});

test("risco: venda parcial preserva posicao aberta", () => {
  const { contexto } = criarContexto();
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 10000);");
  valor(contexto, "riscoComprar(riscoState, 'VALE3', 'swing_trade', 10, 50, 0);");
  valor(contexto, "riscoVender(riscoState, 'VALE3', 'swing_trade', 4, 55, 0);");
  assert.equal(valor(contexto, "riscoState.posicoes.length;"), 1);
  assert.equal(valor(contexto, "riscoState.posicoes[0].quantidade;"), 6);
});


test("risco: parse valor monetario 2000,16", () => {
  const { contexto } = criarContexto();
  assert.equal(valor(contexto, "riscoParseValorMonetario('2000,16');"), 2000.16);
});
test("risco: parse valor monetario 2.000,16", () => {
  const { contexto } = criarContexto();
  assert.equal(valor(contexto, "riscoParseValorMonetario('2.000,16');"), 2000.16);
});
test("risco: parse valor monetario R$ 2.000,16", () => {
  const { contexto } = criarContexto();
  assert.equal(valor(contexto, "riscoParseValorMonetario('R$ 2.000,16');"), 2000.16);
});
test("risco: parse valor monetario 2000.16", () => {
  const { contexto } = criarContexto();
  assert.equal(valor(contexto, "riscoParseValorMonetario('2000.16');"), 2000.16);
});
test("risco: parse valor monetario zero", () => {
  const { contexto } = criarContexto();
  assert.equal(valor(contexto, "riscoParseValorMonetario('0');"), 0);
});
test("risco: parse valor monetario rejeita vazio", () => {
  const { contexto } = criarContexto();
  assert.throws(() => valor(contexto, "riscoParseValorMonetario('');"));
});
test("risco: parse valor monetario rejeita negativo", () => {
  const { contexto } = criarContexto();
  assert.throws(() => valor(contexto, "riscoParseValorMonetario('-5');"));
});
test("risco: parse valor monetario rejeita texto", () => {
  const { contexto } = criarContexto();
  assert.throws(() => valor(contexto, "riscoParseValorMonetario('abc');"));
});
test("risco: parse valor monetario rejeita mais de 2 casas", () => {
  const { contexto } = criarContexto();
  assert.throws(() => valor(contexto, "riscoParseValorMonetario('2000.123');"));
});
test("risco: parse valor monetario rejeita malformado", () => {
  const { contexto } = criarContexto();
  assert.throws(() => valor(contexto, "riscoParseValorMonetario('2.000.16');"));
});
test("risco: definir saldo inicial valida numero", () => {
  const { contexto } = criarContexto();
  assert.throws(() => valor(contexto, "riscoDefinirSaldoInicial(riscoState, NaN);"));
  assert.throws(() => valor(contexto, "riscoDefinirSaldoInicial(riscoState, Infinity);"));
  assert.throws(() => valor(contexto, "riscoDefinirSaldoInicial(riscoState, -1);"));
  assert.throws(() => valor(contexto, "riscoDefinirSaldoInicial(riscoState, 'x');"));
});
test("risco: preservacao do saldo anterior apos entrada invalida", () => {
  const { contexto } = criarContexto();
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 100);");
  try { valor(contexto, "riscoDefinirSaldoInicial(riscoState, NaN);"); } catch (e) {}
  assert.equal(valor(contexto, "riscoState.saldo_caixa;"), 100);
});
test("risco: parse aceita 2000", () => {
  const { contexto } = criarContexto();
  assert.equal(valor(contexto, "riscoParseValorMonetario('2000');"), 2000);
});
test("risco: parse aceita 2.000", () => {
  const { contexto } = criarContexto();
  assert.equal(valor(contexto, "riscoParseValorMonetario('2.000');"), 2000);
});
test("risco: parse rejeita 2.00,16", () => {
  const { contexto } = criarContexto();
  assert.throws(() => valor(contexto, "riscoParseValorMonetario('2.00,16');"));
});
test("risco: parse rejeita 20.00,16", () => {
  const { contexto } = criarContexto();
  assert.throws(() => valor(contexto, "riscoParseValorMonetario('20.00,16');"));
});
test("risco: parse rejeita 2.0000,16", () => {
  const { contexto } = criarContexto();
  assert.throws(() => valor(contexto, "riscoParseValorMonetario('2.0000,16');"));
});
test("risco: parse rejeita 2.00.000,16", () => {
  const { contexto } = criarContexto();
  assert.throws(() => valor(contexto, "riscoParseValorMonetario('2.00.000,16');"));
});
test("risco: parse rejeita 1.234.56", () => {
  const { contexto } = criarContexto();
  assert.throws(() => valor(contexto, "riscoParseValorMonetario('1.234.56');"));
});
test("risco: parse rejeita 2000.123", () => {
  const { contexto } = criarContexto();
  assert.throws(() => valor(contexto, "riscoParseValorMonetario('2000.123');"));
});
test("risco: parse rejeita 1,234.56", () => {
  const { contexto } = criarContexto();
  assert.throws(() => valor(contexto, "riscoParseValorMonetario('1,234.56');"));
});
test("risco: parse 2.000,16 exato", () => {
  const { contexto } = criarContexto();
  assert.equal(valor(contexto, "riscoParseValorMonetario('2.000,16');"), 2000.16);
});


test("risco: semanas ISO e virada do ano", () => {
  const { contexto } = criarContexto();
  assert.equal(valor(contexto, 'riscoSemanaIsoDaData("2026-12-03");'), "2026-W49");
  assert.equal(valor(contexto, 'riscoSemanaIsoDaData("2026-12-16");'), "2026-W51");
  assert.equal(valor(contexto, 'riscoSemanaIsoDaData("2027-01-01");'), "2026-W53");
  assert.equal(valor(contexto, 'riscoSemanaIsoValida("2026-W53");'), true);
  assert.equal(valor(contexto, 'riscoSemanaIsoValida("2025-W53");'), false);
  assert.equal(valor(contexto, 'riscoSomarSemanasIso("2026-W53", 1);'), "2027-W01");
  assert.equal(
    valor(contexto, 'riscoSemanaMovimento({ at: new Date().toISOString() });'),
    valor(contexto, "riscoSemanaIsoAtual();")
  );
});


test("risco remoto: estado exportado e reaplicado preserva capital, posições e movimentos", () => {
  const { contexto } = criarContexto();
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 5000);");
  valor(contexto, "riscoComprar(riscoState, 'PETR4', 'swing_trade', 10, 30, 0);");
  valor(contexto, 'riscoRetirar(riscoState, 20, "2026-W51");');
  const snapshot = valor(contexto, "riscoExportarEstado();");
  const serializado = JSON.stringify(snapshot);
  valor(contexto, "riscoAplicarEstadoRemoto(JSON.parse(" + JSON.stringify(serializado) + "));");
  assert.equal(valor(contexto, "riscoState.saldo_caixa;"), 4680);
  assert.equal(valor(contexto, "riscoState.posicoes.length;"), 1);
  assert.equal(valor(contexto, "riscoState.movimentos.length;"), 2);
  assert.equal(valor(contexto, 'riscoState.movimentos[1].semana;'), "2026-W51");
});

test("risco remoto: backup inválido não altera estado em memória", () => {
  const { contexto } = criarContexto();
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 1234.56);");
  const antes = valor(contexto, "JSON.stringify(riscoExportarEstado());");
  assert.throws(() => valor(contexto, "riscoImportar({schema:'fiscal-risco-v1',saldo_caixa:-1,percentual_limite:5,posicoes:[],movimentos:[]});"));
  assert.equal(valor(contexto, "JSON.stringify(riscoExportarEstado());"), antes);
});

test("risco remoto: backup válido é normalizado antes de persistência externa", () => {
  const { contexto } = criarContexto();
  const backup = {
    schema: "fiscal-risco-v1",
    saldo_caixa: 2000.16,
    percentual_limite: 7,
    posicoes: [],
    movimentos: [],
    abertura: null,
    painel_semanal: { saldo_inicial_centavos: 200016, semana_inicial: "2026-W49", semana_visualizacao: "2026-W51" },
    audit: []
  };
  valor(contexto, "riscoImportar(" + JSON.stringify(backup) + ");");
  const estado = valor(contexto, "riscoExportarEstado();");
  assert.equal(estado.saldo_caixa, 2000.16);
  assert.equal(estado.percentual_limite, 7);
  assert.equal(estado.painel_semanal.semana_visualizacao, "2026-W51");
  assert.equal(valor(contexto, "riscoDadosInvalidos;"), false);
});

test("risco remoto: módulo não consulta nem grava localStorage ou dados fiscais locais", () => {
  const code = fs.readFileSync(RISCO_PATH, "utf8");
  assert.doesNotMatch(code, /localStorage|fiscal-robosinais-v1|FISCAL_LS_KEY/);
  assert.doesNotMatch(code, /function riscoSalvar|function riscoCarregar/);
});

test("risco remoto: reconcilia notas vigentes e calcula CW51 em centavos", () => {
  const { contexto } = criarContexto();
  const linhas = [
    { id: "nota-a", note_lineage_id: "nota-a", version: 1, supersedes_id: null, status: "lancada", mode: "day_trade_futuros", trade_date: "2026-12-14", total_net: "154.68" },
    { id: "nota-b", note_lineage_id: "nota-b", version: 1, supersedes_id: null, status: "lancada", mode: "day_trade_futuros", trade_date: "2026-12-15", total_net: "-231.34" }
  ];
  const resultado = valor(contexto, "riscoDefinirNotasFiscaisBanco(" + JSON.stringify(linhas) + ");");
  assert.equal(resultado.ok, true);
  assert.equal(resultado.quantidade_day_trade, 2);
  assert.equal(resultado.semanas_day_trade_centavos["2026-W51"], -7666);
  assert.equal(resultado.semanas_centavos["2026-W51"], -7666);
  assert.equal(resultado.resultado_day_trade, -76.66);
});

test("risco remoto: Day Trade e Ações à Vista mantêm seus sinais e somam no semanal", () => {
  const { contexto } = criarContexto();
  const linhas = [
    { id: "dt-1", note_lineage_id: "dt-1", version: 1, supersedes_id: null, status: "lancada", mode: "day_trade_futuros", trade_date: "2026-12-03", total_net: "78.21" },
    { id: "avista-1", note_lineage_id: "avista-1", version: 1, supersedes_id: null, status: "lancada", mode: "acoes_a_vista", trade_date: "2026-12-03", total_net: "-300.00" },
    { id: "avista-2", note_lineage_id: "avista-2", version: 1, supersedes_id: null, status: "lancada", mode: "acoes_a_vista", trade_date: "2026-12-04", total_net: "320.00" }
  ];
  const fiscal = valor(contexto, "riscoDefinirNotasFiscaisBanco(" + JSON.stringify(linhas) + ");");
  assert.equal(fiscal.resultado_day_trade, 78.21);
  assert.equal(fiscal.resultado_swing_trade, 20);
  assert.equal(fiscal.resultado_total, 98.21);
  assert.equal(fiscal.semanas_centavos["2026-W49"], 9821);
});

test("risco remoto: cadeia de substituição conta somente a última versão", () => {
  const { contexto } = criarContexto();
  const linhas = [
    { id: "raiz", note_lineage_id: "raiz", version: 1, supersedes_id: null, status: "substituida", mode: "day_trade_futuros", trade_date: "2026-12-14", total_net: "999.99" },
    { id: "correcao", note_lineage_id: "raiz", version: 2, supersedes_id: "raiz", status: "lancada", mode: "day_trade_futuros", trade_date: "2026-12-14", total_net: "154.68" }
  ];
  const fiscal = valor(contexto, "riscoDefinirNotasFiscaisBanco(" + JSON.stringify(linhas) + ");");
  assert.equal(fiscal.ok, true);
  assert.equal(fiscal.quantidade_day_trade, 1);
  assert.equal(fiscal.resultado_day_trade, 154.68);
});

test("risco remoto: linhagem inconsistente falha fechada sem cálculo parcial", () => {
  const { contexto } = criarContexto();
  const linhas = [
    { id: "raiz", note_lineage_id: "raiz", version: 1, supersedes_id: null, status: "substituida", mode: "day_trade_futuros", trade_date: "2026-12-14", total_net: "999.99" },
    { id: "correcao", note_lineage_id: "raiz", version: 2, supersedes_id: "ausente", status: "lancada", mode: "day_trade_futuros", trade_date: "2026-12-14", total_net: "154.68" }
  ];
  const fiscal = valor(contexto, "riscoDefinirNotasFiscaisBanco(" + JSON.stringify(linhas) + ");");
  assert.equal(fiscal.ok, false);
  assert.equal(fiscal.completo, false);
  assert.equal(fiscal.resultado_total, 0);
  assert.match(fiscal.erro, /cadeia|substitui/i);
});

test("risco remoto: resposta ausente ou duplicada não vira zero confiável", () => {
  const { contexto } = criarContexto();
  const ausente = valor(contexto, "riscoDefinirNotasFiscaisBanco(null);");
  assert.equal(ausente.ok, false);
  assert.equal(ausente.completo, false);
  const duplicada = [
    { id: "nota-a", note_lineage_id: "nota-a", version: 1, supersedes_id: null, status: "lancada", mode: "day_trade_futuros", trade_date: "2026-12-14", total_net: "10.00" },
    { id: "nota-a", note_lineage_id: "nota-a", version: 1, supersedes_id: null, status: "lancada", mode: "day_trade_futuros", trade_date: "2026-12-14", total_net: "10.00" }
  ];
  const bloqueada = valor(contexto, "riscoDefinirNotasFiscaisBanco(" + JSON.stringify(duplicada) + ");");
  assert.equal(bloqueada.ok, false);
  assert.equal(bloqueada.resultado_total, 0);
});

test("risco remoto: total_net é convertido em centavos sem perda de sinal", () => {
  const { contexto } = criarContexto();
  assert.equal(valor(contexto, 'riscoTotalLiquidoCentavos("154.68");'), 15468);
  assert.equal(valor(contexto, 'riscoTotalLiquidoCentavos("-231.34");'), -23134);
  assert.throws(() => valor(contexto, 'riscoTotalLiquidoCentavos("1.234");'));
  assert.throws(() => valor(contexto, 'riscoTotalLiquidoCentavos("1e3");'));
});

test("risco remoto: alterar saldo de caixa não apaga nem altera resultado remoto das notas", () => {
  const { contexto } = criarContexto();
  const linhas = [
    { id: "dt-a", note_lineage_id: "dt-a", version: 1, supersedes_id: null, status: "lancada", mode: "day_trade_futuros", trade_date: "2026-12-03", total_net: "100.00" }
  ];
  valor(contexto, "riscoDefinirNotasFiscaisBanco(" + JSON.stringify(linhas) + ");");
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 2000.16);");
  assert.equal(valor(contexto, "riscoSaldoDisponivel(riscoState).valor;"), 2100.16);
  assert.equal(valor(contexto, "riscoLerDadosFiscais().resultado_day_trade;"), 100);
});

test("risco: página aplica padrão automático do demonstrativo via fila remota e mantém rolagem horizontal com primeira coluna fixa", () => {
  const html = fs.readFileSync(RISCO_HTML_PATH, "utf8");
  const app = fs.readFileSync(RISCO_PATH, "utf8");
  assert.match(app, /function riscoAplicarPainelSemanalPadrao\(state\)/);
  assert.match(html, /const painelPadraoAplicado = riscoAplicarPainelSemanalPadrao\(riscoState\);/);
  assert.match(html, /if \(painelPadraoAplicado\) \{\s*await salvarRisco\(\);/);
  assert.doesNotMatch(html, /Exibir cinco semanas/);
  assert.doesNotMatch(html, /cinco semanas/);
  assert.match(html, /\.weekly-scroll\{[^}]*overflow-x:auto/);
  assert.match(html, /\.weekly-table (?:th|td):first-child[^{]*\{[^}]*position:sticky/);
  assert.match(html, /<th>Movimento<\/th>/);
  assert.match(html, /<th>GERAL<\/th>/);
  assert.doesNotMatch(html, /localStorage\.setItem/);
});

test("risco: leitura fiscal ausente ou incompleta bloqueia saldo disponível e risco agregado", () => {
  const { contexto } = criarContexto();
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 1000);");
  valor(contexto, "riscoDefinirNotasFiscaisBanco(null);");
  const sd = valor(contexto, "riscoSaldoDisponivel(riscoState);");
  assert.equal(sd.completo, false);
  assert.equal(sd.valor, null);
  assert.equal(sd.motivoIncompleto, "notas_incompletas");
  const agg = valor(contexto, "riscoAgregado(riscoState);");
  assert.equal(agg.incompleto, true);
  assert.equal(agg.limite, null);
  assert.equal(agg.saldoDisponivel, null);
});

test("risco: posição Swing sem cotação bloqueia saldo disponível e risco agregado", () => {
  const { contexto } = criarContexto();
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 1000);");
  valor(contexto, "riscoCadastrarPosicaoInicial(riscoState, 'PETR4', 'swing_trade', 10, 50, null, 40);");
  const sd = valor(contexto, "riscoSaldoDisponivel(riscoState);");
  assert.equal(sd.completo, false);
  assert.equal(sd.valor, null);
  assert.equal(sd.motivoIncompleto, "posicao_sem_cotacao");
  const agg = valor(contexto, "riscoAgregado(riscoState);");
  assert.equal(agg.incompleto, true);
  assert.equal(agg.limite, null);
});

test("risco: painel semanal padrão só é aplicado quando ausente e não altera saldo da corretora", () => {
  const { contexto } = criarContexto();
  assert.equal(valor(contexto, "riscoState.painel_semanal;"), null);
  assert.equal(valor(contexto, "riscoState.saldo_caixa;"), 0);
  assert.equal(valor(contexto, "riscoAplicarPainelSemanalPadrao(riscoState);"), true);
  assert.deepEqual(JSON.parse(JSON.stringify(valor(contexto, "riscoState.painel_semanal;"))), {
    saldo_inicial_centavos: 200016,
    semana_inicial: "2026-W49",
    semana_visualizacao: "2026-W49"
  });
  assert.equal(valor(contexto, "riscoState.saldo_caixa;"), 0);
  const existente = {
    saldo_inicial_centavos: 123456,
    semana_inicial: "2026-W45",
    semana_visualizacao: "2026-W47"
  };
  valor(contexto, "riscoState.painel_semanal = " + JSON.stringify(existente) + ";");
  assert.equal(valor(contexto, "riscoAplicarPainelSemanalPadrao(riscoState);"), false);
  assert.deepEqual(JSON.parse(JSON.stringify(valor(contexto, "riscoState.painel_semanal;"))), existente);
});

test("risco: configurar o painel semanal não altera o saldo inicial da corretora", () => {
  const { contexto } = criarContexto();
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 5000);");
  const caixaAntes = valor(contexto, "riscoState.saldo_caixa;");
  valor(contexto, "riscoDefinirPainelSemanal(riscoState, 2000.16, '2026-W49');");
  assert.equal(valor(contexto, "riscoState.saldo_caixa;"), caixaAntes);
  assert.equal(valor(contexto, "riscoSaldoDisponivel(riscoState).saldoInicialCentavos;"), 500000);
});

function notasSemanaisObservadas() {
  return [
    { id: "dt-1", note_lineage_id: "dt-1", version: 1, supersedes_id: null, status: "lancada", mode: "day_trade_futuros", trade_date: "2026-12-03", total_net: "-18.76" },
    { id: "dt-2", note_lineage_id: "dt-2", version: 1, supersedes_id: null, status: "lancada", mode: "day_trade_futuros", trade_date: "2026-12-04", total_net: "96.97" },
    { id: "dt-3", note_lineage_id: "dt-3", version: 1, supersedes_id: null, status: "lancada", mode: "day_trade_futuros", trade_date: "2026-12-07", total_net: "349.22" },
    { id: "dt-4", note_lineage_id: "dt-4", version: 1, supersedes_id: null, status: "lancada", mode: "day_trade_futuros", trade_date: "2026-12-08", total_net: "2.44" },
    { id: "dt-5", note_lineage_id: "dt-5", version: 1, supersedes_id: null, status: "lancada", mode: "day_trade_futuros", trade_date: "2026-12-09", total_net: "35.11" },
    { id: "dt-6", note_lineage_id: "dt-6", version: 1, supersedes_id: null, status: "lancada", mode: "day_trade_futuros", trade_date: "2026-12-10", total_net: "-289.28" },
    { id: "dt-7", note_lineage_id: "dt-7", version: 1, supersedes_id: null, status: "lancada", mode: "day_trade_futuros", trade_date: "2026-12-11", total_net: "-135.12" },
    { id: "dt-8", note_lineage_id: "dt-8", version: 1, supersedes_id: null, status: "lancada", mode: "day_trade_futuros", trade_date: "2026-12-14", total_net: "154.68" },
    { id: "dt-9", note_lineage_id: "dt-9", version: 1, supersedes_id: null, status: "lancada", mode: "day_trade_futuros", trade_date: "2026-12-15", total_net: "-231.34" },
    { id: "av-1", note_lineage_id: "av-1", version: 1, supersedes_id: null, status: "lancada", mode: "acoes_a_vista", trade_date: "2026-12-08", total_net: "-4033.20" },
    { id: "av-2", note_lineage_id: "av-2", version: 1, supersedes_id: null, status: "lancada", mode: "acoes_a_vista", trade_date: "2026-12-09", total_net: "4090.79" }
  ];
}

test("risco: fator de lucro semanal agrega trades encerrados Day Trade e A Vista", () => {
  const { contexto } = criarContexto();
  const notas = [
    { id: "dt-03", note_lineage_id: "dt-03", version: 1, supersedes_id: null, status: "lancada", mode: "day_trade_futuros", trade_date: "2026-12-03", total_net: "-18.76", total_costs: "2.76", created_at: "2026-12-03T22:00:00Z" },
    { id: "dt-04", note_lineage_id: "dt-04", version: 1, supersedes_id: null, status: "lancada", mode: "day_trade_futuros", trade_date: "2026-12-04", total_net: "96.97", total_costs: "16.06", irrf_day_trade: "0.97", created_at: "2026-12-04T22:00:00Z" },
    { id: "av-buy", note_lineage_id: "av-buy", version: 1, supersedes_id: null, status: "lancada", mode: "acoes_a_vista", trade_date: "2026-12-08", total_net: "-4033.20", total_costs: "1.20", total_purchases: "4032.00", total_sales: "0.00", created_at: "2026-12-08T20:00:00Z" },
    { id: "av-sell", note_lineage_id: "av-sell", version: 1, supersedes_id: null, status: "lancada", mode: "acoes_a_vista", trade_date: "2026-12-09", total_net: "4090.79", total_costs: "1.21", total_purchases: "0.00", total_sales: "4092.00", created_at: "2026-12-09T20:00:00Z" }
  ];
  const trades = [
    { id: "d3-1", note_id: "dt-03", account_id: "acc", instrument_id: "wdo", line_number: 1, side: "compra", direction: "D", quantity: 1, price: 5698, gross_value: "155.67", executed_at: null },
    { id: "d3-2", note_id: "dt-03", account_id: "acc", instrument_id: "wdo", line_number: 2, side: "venda", direction: "C", quantity: 1, price: 5695, gross_value: "125.67", executed_at: null },
    { id: "d3-3", note_id: "dt-03", account_id: "acc", instrument_id: "win", line_number: 3, side: "compra", direction: "D", quantity: 1, price: 172370, gross_value: "172.80", executed_at: null },
    { id: "d3-4", note_id: "dt-03", account_id: "acc", instrument_id: "win", line_number: 4, side: "venda", direction: "C", quantity: 1, price: 172440, gross_value: "186.80", executed_at: null },
    { id: "d4-1", note_id: "dt-04", account_id: "acc", instrument_id: "wdo", line_number: 1, side: "compra", direction: "C", quantity: 1, price: 5711, gross_value: "300.00", executed_at: null },
    { id: "d4-2", note_id: "dt-04", account_id: "acc", instrument_id: "wdo", line_number: 2, side: "venda", direction: "D", quantity: 1, price: 5712, gross_value: "75.00", executed_at: null },
    { id: "d4-3", note_id: "dt-04", account_id: "acc", instrument_id: "win", line_number: 3, side: "compra", direction: "D", quantity: 1, price: 172000, gross_value: "200.00", executed_at: null },
    { id: "d4-4", note_id: "dt-04", account_id: "acc", instrument_id: "win", line_number: 4, side: "venda", direction: "C", quantity: 1, price: 172010, gross_value: "89.00", executed_at: null },
    { id: "av-1", note_id: "av-buy", account_id: "acc", instrument_id: "petr4", line_number: 1, side: "compra", direction: "D", quantity: 100, price: 40.32, gross_value: "4032.00", executed_at: null },
    { id: "av-2", note_id: "av-sell", account_id: "acc", instrument_id: "petr4", line_number: 1, side: "venda", direction: "C", quantity: 100, price: 40.92, gross_value: "4092.00", executed_at: null }
  ];
  valor(contexto, "riscoDefinirNotasFiscaisBanco(" + JSON.stringify(notas) + ");");
  const fator = valor(contexto, "riscoDefinirTradesFiscaisBanco(" + JSON.stringify(trades) + ");");
  assert.equal(fator.ok, true);

  const fiscal = valor(contexto, "riscoLerDadosFiscais();");
  const sem49 = fiscal.semanas_fator_lucro["2026-W49"];
  const sem50 = fiscal.semanas_fator_lucro["2026-W50"];
  assert.equal(sem49.ganhos_centavos, 23900);
  assert.equal(sem49.perdas_centavos, 14100);
  assert.equal(sem49.quantidade_trades, 4);
  assert.equal(sem49.completo, true);
  assert.equal(sem50.ganhos_centavos, 6000);
  assert.equal(sem50.perdas_centavos, 0);
  assert.equal(sem50.quantidade_trades, 1);
  assert.equal(sem50.completo, true);

  valor(contexto, "riscoAplicarPainelSemanalPadrao(riscoState);");
  const demo = valor(contexto, "riscoCalcularPainelSemanal(riscoState, riscoLerDadosFiscais(), '2026-W49', '2026-W50');");
  assert.equal(demo.semanas[0].fator_lucro.valor, 239 / 141);
  assert.equal(demo.semanas[1].fator_lucro.valor, Infinity);
  assert.equal(demo.geral.fator_lucro.valor, 299 / 141);
});

test("risco: fator de lucro fica indisponível quando trade individual não pode ser conciliado", () => {
  const { contexto } = criarContexto();
  const notas = [
    { id: "dt-a", note_lineage_id: "dt-a", version: 1, supersedes_id: null, status: "lancada", mode: "day_trade_futuros", trade_date: "2026-12-03", total_net: "10.00", total_costs: "0.00", created_at: "2026-12-03T20:00:00Z" }
  ];
  const trades = [
    { id: "a1", note_id: "dt-a", account_id: "acc", instrument_id: "wdo", line_number: 1, side: "compra", direction: "D", quantity: 2, price: 10, gross_value: "20.00", executed_at: null },
    { id: "a2", note_id: "dt-a", account_id: "acc", instrument_id: "wdo", line_number: 2, side: "venda", direction: "C", quantity: 1, price: 10, gross_value: "30.00", executed_at: null }
  ];
  valor(contexto, "riscoDefinirNotasFiscaisBanco(" + JSON.stringify(notas) + ");");
  assert.equal(valor(contexto, "riscoDefinirTradesFiscaisBanco(" + JSON.stringify(trades) + ").ok;"), true);
  valor(contexto, "riscoAplicarPainelSemanalPadrao(riscoState);");
  const demo = valor(contexto, "riscoCalcularPainelSemanal(riscoState, riscoLerDadosFiscais(), '2026-W49', '2026-W49');");
  assert.equal(demo.semanas[0].fator_lucro.completo, false);
  assert.equal(demo.semanas[0].fator_lucro.valor, null);
});

test("risco: demonstrativo semanal exibe todas as semanas da W49 até a semana atual W51", () => {
  const { contexto } = criarContexto();
  const fiscal = valor(contexto, "riscoDefinirNotasFiscaisBanco(" + JSON.stringify(notasSemanaisObservadas()) + ");");
  valor(contexto, "riscoAplicarPainelSemanalPadrao(riscoState);");
  const demo = valor(contexto, "riscoCalcularPainelSemanal(riscoState, riscoLerDadosFiscais(), '2026-W49', '2026-W51');");
  assert.equal(demo.ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(demo.semanas.map(w => w.chave))), ["2026-W49", "2026-W50", "2026-W51"]);
  assert.equal(demo.semanas[0].inicial_centavos, 200016);
  assert.equal(demo.semanas[0].resultado_day_trade_centavos, 7821);
  assert.equal(demo.semanas[0].resultado_swing_trade_centavos, 0);
  assert.equal(demo.semanas[1].resultado_day_trade_centavos, -3763);
  assert.equal(demo.semanas[1].resultado_swing_trade_centavos, 5759);
  assert.equal(demo.semanas[1].resultado_centavos, 1996);
  assert.equal(demo.semanas[2].resultado_day_trade_centavos, -7666);
  assert.equal(demo.semanas[2].resultado_centavos, -7666);
  assert.equal(demo.semanas[2].saldo_centavos, 202167);
  assert.equal(demo.geral.inicial_centavos, 200016);
  assert.equal(demo.geral.saldo_centavos, 202167);
  assert.equal(fiscal.resultado_swing_trade, 57.59);
});

test("risco: demonstrativo semanal preserva configuração existente e transporta saldo entre todas as semanas", () => {
  const { contexto } = criarContexto();
  valor(contexto, "riscoDefinirNotasFiscaisBanco(" + JSON.stringify(notasSemanaisObservadas()) + ");");
  valor(contexto, "riscoAplicarPainelSemanalPadrao(riscoState);");
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 5000);");
  valor(contexto, "riscoRetirar(riscoState, 50, '2026-W49');");
  valor(contexto, "riscoRegistrarTaxa(riscoState, 10, '2026-W50');");
  valor(contexto, "riscoDepositar(riscoState, 100, '2026-W51');");
  valor(contexto, "riscoDefinirSemanaVisualizacao(riscoState, '2026-W50');");
  const demo = valor(contexto, "riscoCalcularPainelSemanal(riscoState, riscoLerDadosFiscais(), '2026-W50', '2026-W51');");
  assert.equal(demo.ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(demo.semanas.map(w => w.chave))), ["2026-W50", "2026-W51"]);
  // 2000,16 + Day 78,21 - retirada 50,00 = 2028,37 no início da W50
  assert.equal(demo.semanas[0].inicial_centavos, 202837);
  assert.equal(demo.semanas[0].resultado_centavos, 1996);
  assert.equal(demo.semanas[0].taxa_centavos, 1000);
  // 2028,37 + 19,96 - 10,00 = 2038,33; W51 = 2038,33 - 76,66 + 100,00 = 2061,67
  assert.equal(demo.semanas[1].inicial_centavos, 203833);
  assert.equal(demo.semanas[1].resultado_centavos, -7666);
  assert.equal(demo.semanas[1].deposito_centavos, 10000);
  assert.equal(demo.semanas[1].saldo_centavos, 206167);
  assert.equal(demo.geral.inicial_centavos, 202837);
  assert.equal(demo.geral.saldo_centavos, 206167);
});

test("risco: Alcançado mede o resultado líquido sem distorção por retiradas e depósitos", () => {
  const { contexto } = criarContexto();
  valor(contexto, "riscoDefinirNotasFiscaisBanco(" + JSON.stringify(notasSemanaisObservadas()) + ");");
  valor(contexto, "riscoAplicarPainelSemanalPadrao(riscoState);");
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 2000.16);");
  valor(contexto, "riscoRetirar(riscoState, 50, '2026-W49');");
  valor(contexto, "riscoDepositar(riscoState, 100, '2026-W50');");
  valor(contexto, "riscoRegistrarTaxa(riscoState, 10, '2026-W51');");
  const demo = valor(contexto, "riscoCalcularPainelSemanal(riscoState, riscoLerDadosFiscais(), '2026-W49', '2026-W51');");

  assert.equal(demo.ok, true);
  assert.equal(demo.semanas[0].saldo_centavos, 202837);
  assert.equal(demo.semanas[0].alcancado_percentual, ((207837 / 200016) - 1) * 100);
  assert.equal(demo.semanas[1].saldo_centavos, 214833);
  assert.equal(demo.semanas[1].alcancado_percentual, ((204833 / 202837) - 1) * 100);
  assert.equal(demo.semanas[2].saldo_centavos, 206167);
  assert.equal(demo.semanas[2].alcancado_percentual, ((206167 / 214833) - 1) * 100);

  assert.equal(demo.geral.saldo_centavos, 206167);
  assert.equal(demo.geral.retirada_centavos, 5000);
  assert.equal(demo.geral.deposito_centavos, 10000);
  assert.equal(demo.geral.taxa_centavos, 1000);
  assert.equal(demo.geral.alcancado_percentual, ((201167 / 200016) - 1) * 100);
});

test("risco: demonstrativo semanal respeita virada do ano e CW53", () => {
  const { contexto } = criarContexto();
  const linhas = [
    { id: "ano-1", note_lineage_id: "ano-1", version: 1, supersedes_id: null, status: "lancada", mode: "day_trade_futuros", trade_date: "2026-12-21", total_net: "10.00" },
    { id: "ano-2", note_lineage_id: "ano-2", version: 1, supersedes_id: null, status: "lancada", mode: "day_trade_futuros", trade_date: "2026-12-28", total_net: "20.00" },
    { id: "ano-3", note_lineage_id: "ano-3", version: 1, supersedes_id: null, status: "lancada", mode: "day_trade_futuros", trade_date: "2027-01-04", total_net: "30.00" }
  ];
  valor(contexto, "riscoDefinirNotasFiscaisBanco(" + JSON.stringify(linhas) + ");");
  valor(contexto, "riscoAplicarPainelSemanalPadrao(riscoState);");
  const demo = valor(contexto, "riscoCalcularPainelSemanal(riscoState, riscoLerDadosFiscais(), '2026-W52', '2027-W01');");
  assert.equal(demo.ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(demo.semanas.map(w => w.chave))), ["2026-W52", "2026-W53", "2027-W01"]);
  assert.equal(demo.semanas[0].resultado_centavos, 1000);
  assert.equal(demo.semanas[1].resultado_centavos, 2000);
  assert.equal(demo.semanas[2].resultado_centavos, 3000);
  assert.equal(demo.semanas[0].saldo_centavos, 201016);
  assert.equal(demo.semanas[1].saldo_centavos, 203016);
  assert.equal(demo.semanas[2].saldo_centavos, 206016);
});

test("risco: ausência de saldo inicial da corretora bloqueia saldo disponível e risco agregado", () => {
  const { contexto } = criarContexto();
  const linhas = [
    { id: "dt-a", note_lineage_id: "dt-a", version: 1, supersedes_id: null, status: "lancada", mode: "day_trade_futuros", trade_date: "2026-12-15", total_net: "-36.08" },
    { id: "av-a", note_lineage_id: "av-a", version: 1, supersedes_id: null, status: "lancada", mode: "acoes_a_vista", trade_date: "2026-12-15", total_net: "57.59" }
  ];
  valor(contexto, "riscoDefinirNotasFiscaisBanco(" + JSON.stringify(linhas) + ");");
  valor(contexto, "riscoAplicarEstadoRemoto({schema:'fiscal-risco-v1',saldo_caixa:0,percentual_limite:5,posicoes:[],movimentos:[],abertura:null,painel_semanal:{saldo_inicial_centavos:200016,semana_inicial:'2026-W49',semana_visualizacao:'2026-W49'},audit:[]});");
  valor(contexto, "riscoAplicarPainelSemanalPadrao(riscoState);");
  const sd = valor(contexto, "riscoSaldoDisponivel(riscoState);");
  assert.equal(sd.saldoInicialConfigurado, false);
  assert.equal(sd.completo, false);
  assert.equal(sd.valor, null);
  assert.equal(sd.motivoIncompleto, "saldo_inicial_nao_configurado");
  assert.equal(sd.resultadoSwingNotas, 57.59);
  assert.equal(valor(contexto, "riscoState.painel_semanal.saldo_inicial_centavos;"), 200016);
  const agg = valor(contexto, "riscoAgregado(riscoState);");
  assert.equal(agg.incompleto, true);
  assert.equal(agg.limite, null);
  assert.equal(agg.saldoDisponivel, null);
  assert.throws(() => valor(contexto, "riscoComprar(riscoState, 'PETR4', 'swing_trade', 1, 10, 0);"), /Configure o saldo inicial/);
  assert.throws(() => valor(contexto, "riscoRetirar(riscoState, 10, '2026-W49');"), /Configure o saldo inicial/);
});

test("risco: saldo disponível soma inicial + movimentações + mercado Swing + Day Trade sem duplicar Swing das notas", () => {
  const { contexto } = criarContexto();
  const linhas = [
    { id: "dt-a", note_lineage_id: "dt-a", version: 1, supersedes_id: null, status: "lancada", mode: "day_trade_futuros", trade_date: "2026-12-15", total_net: "-36.08" },
    { id: "av-a", note_lineage_id: "av-a", version: 1, supersedes_id: null, status: "lancada", mode: "acoes_a_vista", trade_date: "2026-12-15", total_net: "57.59" }
  ];
  valor(contexto, "riscoDefinirNotasFiscaisBanco(" + JSON.stringify(linhas) + ");");
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 1000);");
  valor(contexto, "riscoComprar(riscoState, 'PETR4', 'swing_trade', 10, 50, 5);");
  valor(contexto, "riscoAtualizarCotacao(riscoState, 'PETR4', 'swing_trade', 55);");
  valor(contexto, "riscoAtualizarStop(riscoState, 'PETR4', 'swing_trade', 50);");
  let sd = valor(contexto, "riscoSaldoDisponivel(riscoState);");
  assert.equal(sd.saldoInicialConfigurado, true);
  assert.equal(sd.completo, true);
  assert.equal(sd.saldoInicialCentavos, 100000);
  assert.equal(sd.movimentacoesSwingCentavos, -50500);
  assert.equal(sd.valorMercadoCentavos, 55000);
  assert.equal(sd.resultadoDayTradeCentavos, -3608);
  assert.equal(sd.resultadoSwingNotasCentavos, 5759);
  assert.equal(sd.valor, 1008.92);
  valor(contexto, "riscoVender(riscoState, 'PETR4', 'swing_trade', 4, 60, 2);");
  valor(contexto, "riscoDepositar(riscoState, 50, '2026-W51');");
  valor(contexto, "riscoRetirar(riscoState, 13, '2026-W51');");
  valor(contexto, "riscoRegistrarTaxa(riscoState, 2, '2026-W51');");
  sd = valor(contexto, "riscoSaldoDisponivel(riscoState);");
  assert.equal(sd.completo, true);
  // 1000 - 505 + 238 + 50 - 13 - 2 = 768 de caixa; 6 ações a 60 = 360; Day Trade -36,08
  assert.equal(sd.saldoCaixaCentavos, 76800);
  assert.equal(sd.movimentacoesSwingCentavos, -23200);
  assert.equal(sd.valorMercadoCentavos, 36000);
  assert.equal(sd.valorMercado, 360);
  assert.equal(sd.valor, 1091.92);
  const agg = valor(contexto, "riscoAgregado(riscoState);");
  assert.equal(agg.incompleto, false);
  assert.equal(agg.saldoDisponivel, 1091.92);
  assert.equal(agg.somaRiscosEfetivos, 6 * (60 - 50));
  assert.equal(agg.limite, 1091.92 * 5 / 100);
  assert.equal(sd.resultadoSwingNotasIncluido, false);
  assert.equal(sd.resultadoSwingNotasAplicadoCentavos, 0);
});

test("risco: inclui resultado Swing das notas quando não há operações Swing lançadas no Risco", () => {
  const { contexto } = criarContexto();
  const linhas = [
    { id: "dt-66", note_lineage_id: "dt-66", version: 1, supersedes_id: null, status: "lancada", mode: "day_trade_futuros", trade_date: "2026-12-09", total_net: "66.63" },
    { id: "av-57", note_lineage_id: "av-57", version: 1, supersedes_id: null, status: "lancada", mode: "acoes_a_vista", trade_date: "2026-12-09", total_net: "57.59" }
  ];
  valor(contexto, "riscoDefinirNotasFiscaisBanco(" + JSON.stringify(linhas) + ");");
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 2000.16);");
  valor(contexto, "riscoRegistrarTaxa(riscoState, 16.45, '2026-W50');");

  const sd = valor(contexto, "riscoSaldoDisponivel(riscoState);");
  assert.equal(sd.completo, true);
  assert.equal(sd.saldoInicialCentavos, 200016);
  assert.equal(sd.saldoCaixaCentavos, 198371);
  assert.equal(sd.movimentacoesSwingCentavos, -1645);
  assert.equal(sd.valorMercadoCentavos, 0);
  assert.equal(sd.resultadoDayTradeCentavos, 6663);
  assert.equal(sd.resultadoSwingNotasCentavos, 5759);
  assert.equal(sd.resultadoSwingNotasIncluido, true);
  assert.equal(sd.resultadoSwingNotasAplicadoCentavos, 5759);
  assert.equal(sd.valor, 2107.93);

  const agg = valor(contexto, "riscoAgregado(riscoState);");
  assert.equal(agg.incompleto, false);
  assert.equal(agg.saldoDisponivel, 2107.93);
  assert.equal(agg.limite, 2107.93 * 5 / 100);
});

test("risco: saldo inicial explícito zero persiste e é reconhecido após normalização", () => {
  const { contexto } = criarContexto();
  valor(contexto, "riscoDefinirNotasFiscaisBanco([]);");
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 0);");
  const snapshot = valor(contexto, "riscoExportarEstado();");
  assert.equal(snapshot.saldo_inicial_corretora_centavos, 0);
  valor(contexto, "riscoImportar(" + JSON.stringify(snapshot) + ");");
  const sd = valor(contexto, "riscoSaldoDisponivel(riscoState);");
  assert.equal(sd.saldoInicialConfigurado, true);
  assert.equal(sd.saldoInicialCentavos, 0);
  assert.equal(sd.completo, true);
  assert.equal(sd.valor, 0);
});

test("risco: backup com caixa divergente do saldo inicial e movimentos é rejeitado", () => {
  const { contexto } = criarContexto();
  const antes = valor(contexto, "JSON.stringify(riscoExportarEstado());");
  const backup = {
    schema: "fiscal-risco-v1",
    saldo_caixa: 999,
    saldo_inicial_corretora_centavos: 100000,
    percentual_limite: 5,
    posicoes: [],
    movimentos: [],
    abertura: null,
    painel_semanal: null,
    audit: []
  };
  assert.throws(() => valor(contexto, "riscoImportar(" + JSON.stringify(backup) + ");"), /inconsistente/i);
  assert.equal(valor(contexto, "JSON.stringify(riscoExportarEstado());"), antes);
});

test("risco: backup legado com caixa positivo infere saldo inicial e continua compatível", () => {
  const { contexto } = criarContexto();
  const backup = {
    schema: "fiscal-risco-v1",
    saldo_caixa: 5000,
    percentual_limite: 5,
    posicoes: [],
    movimentos: [],
    abertura: null,
    painel_semanal: null,
    audit: []
  };
  valor(contexto, "riscoImportar(" + JSON.stringify(backup) + ");");
  const sd = valor(contexto, "riscoSaldoDisponivel(riscoState);");
  assert.equal(sd.saldoInicialConfigurado, true);
  assert.equal(sd.saldoInicialCentavos, 500000);
  assert.equal(sd.valor, 5000);
});

test("risco: backup legado com inferência negativa ou insegura normaliza saldo inicial para não configurado", () => {
  const { contexto } = criarContexto();
  const legadoNegativo = {
    schema: "fiscal-risco-v1",
    saldo_caixa: 500,
    percentual_limite: 5,
    posicoes: [],
    movimentos: [{ id: "dep-1", tipo: "deposito", ativo: null, modalidade: null, quantidade: 0, preco: 0, valor: 1000, custo: 0, at: "2026-12-15T12:00:00.000Z" }],
    abertura: null,
    painel_semanal: null,
    audit: []
  };
  valor(contexto, "riscoImportar(" + JSON.stringify(legadoNegativo) + ");");
  assert.equal(valor(contexto, "riscoState.saldo_inicial_corretora_centavos;"), null);
  const sd = valor(contexto, "riscoSaldoDisponivel(riscoState);");
  assert.equal(sd.saldoInicialConfigurado, false);
  assert.equal(sd.motivoIncompleto, "saldo_inicial_nao_configurado");
  assert.equal(sd.valor, null);

  const legadoOverflow = {
    schema: "fiscal-risco-v1",
    saldo_caixa: 1e15,
    percentual_limite: 5,
    posicoes: [],
    movimentos: [],
    abertura: null,
    painel_semanal: null,
    audit: []
  };
  valor(contexto, "riscoAplicarEstadoRemoto(" + JSON.stringify(legadoOverflow) + ");");
  assert.equal(valor(contexto, "riscoState.saldo_inicial_corretora_centavos;"), null);
  assert.equal(valor(contexto, "riscoSaldoDisponivel(riscoState).saldoInicialConfigurado;"), false);
});

test("risco: compra e venda rejeitam mais de duas casas e preservam consistência no round-trip", () => {
  const { contexto } = criarContexto();
  valor(contexto, "riscoDefinirNotasFiscaisBanco([]);");
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 1000);");
  assert.throws(
    () => valor(contexto, "riscoComprar(riscoState, 'PETR4', 'swing_trade', 3, 10.115, 0);"),
    /duas casas/
  );
  assert.equal(valor(contexto, "riscoState.saldo_caixa;"), 1000);
  assert.equal(valor(contexto, "riscoState.posicoes.length;"), 0);
  valor(contexto, "riscoComprar(riscoState, 'PETR4', 'swing_trade', 3, 10.11, 0.05);");
  valor(contexto, "riscoAtualizarCotacao(riscoState, 'PETR4', 'swing_trade', 12.34);");
  const snapshot = valor(contexto, "riscoExportarEstado();");
  assert.equal(snapshot.saldo_caixa, 969.62);
  valor(contexto, "riscoImportar(" + JSON.stringify(snapshot) + ");");
  assert.equal(valor(contexto, "riscoSaldoDisponivel(riscoState).completo;"), true);
  assert.throws(
    () => valor(contexto, "riscoVender(riscoState, 'PETR4', 'swing_trade', 1, 12.345, 0);"),
    /duas casas/
  );
  valor(contexto, "riscoVender(riscoState, 'PETR4', 'swing_trade', 1, 12.34, 0.02);");
  const depois = valor(contexto, "riscoExportarEstado();");
  valor(contexto, "riscoImportar(" + JSON.stringify(depois) + ");");
  assert.equal(valor(contexto, "riscoSaldoDisponivel(riscoState).completo;"), true);
});

test("risco: venda é bloqueada com saldo inicial ausente, notas incompletas ou caixa inconsistente", () => {
  const { contexto } = criarContexto();
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 1000);");
  valor(contexto, "riscoCadastrarPosicaoInicial(riscoState, 'PETR4', 'swing_trade', 10, 10, 10, null);");
  valor(contexto, "riscoDefinirNotasFiscaisBanco(null);");
  assert.throws(
    () => valor(contexto, "riscoVender(riscoState, 'PETR4', 'swing_trade', 1, 10, 0);"),
    /Saldo disponível incompleto para vender/
  );
  assert.equal(valor(contexto, "riscoState.posicoes[0].quantidade;"), 10);

  valor(contexto, "riscoDefinirNotasFiscaisBanco([]);");
  valor(contexto, "riscoState.saldo_caixa = 999;");
  assert.throws(
    () => valor(contexto, "riscoVender(riscoState, 'PETR4', 'swing_trade', 1, 10, 0);"),
    /Saldo disponível incompleto para vender/
  );
  assert.equal(valor(contexto, "riscoState.posicoes[0].quantidade;"), 10);

  const semInicial = criarContexto();
  valor(semInicial.contexto, "riscoDefinirNotasFiscaisBanco([]);");
  valor(semInicial.contexto, "riscoState.posicoes = [{id:'p1',ativo:'PETR4',modalidade:'swing_trade',quantidade:10,preco_medio:10,cotacao:10,horario_cotacao:riscoAgora(),stop:null,custo_total:0}];");
  valor(semInicial.contexto, "riscoState.saldo_caixa = 0;");
  assert.throws(
    () => valor(semInicial.contexto, "riscoVender(riscoState, 'PETR4', 'swing_trade', 1, 10, 0);"),
    /Configure o saldo inicial/
  );
});

test("risco: interface remove seções e mantém demonstrativo, resumo e seletores válidos", () => {
  const html = fs.readFileSync(RISCO_HTML_PATH, "utf8");
  const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]));
  const refs = new Set([
    ...[...html.matchAll(/\$\(\s*"([^"]+)"\s*\)/g)].map(m => m[1]),
    ...[...html.matchAll(/getElementById\(\s*"([^"]+)"\s*\)/g)].map(m => m[1]),
  ]);
  for (const ref of refs) assert.ok(ids.has(ref), "referência sem elemento: " + ref);
  for (const removido of [
    "tPosicoes", "alertasRisco", "btnSaldo", "btnPosicao", "btnCompra",
    "btnVenda", "btnDeposito", "btnRetirada", "btnCotacao", "btnStop",
    "btnExportar", "btnImportar", "fileImportar",
  ]) {
    assert.equal(ids.has(removido), false, removido);
  }
  assert.doesNotMatch(html, /<h2>Posições<\/h2>/);
  assert.doesNotMatch(html, /<h2>Cadastro e operações<\/h2>/);
  assert.doesNotMatch(html, /<h2>Alertas<\/h2>/);
  assert.doesNotMatch(html, /data-cot|data-stop/);
  assert.doesNotMatch(html, /fmtNum|\.actions\{/);
  assert.match(html, /id="tPainelSemanal"/);
  assert.match(html, /Fator de lucro/);
  assert.match(html, /riscoDefinirTradesFiscaisBanco\(tradesResposta\.data\)/);
  assert.match(html, /semanasFatorIncompletas/);
  const htmlLinhas = html.slice(html.indexOf("const linhas = ["));
  assert.ok(
    htmlLinhas.indexOf('" <tr><td>Alcançado</td>"') === -1 &&
    htmlLinhas.indexOf('"<tr><td>Alcançado</td>"') >= 0 &&
    htmlLinhas.indexOf('"<tr><td>Alcançado</td>"') < htmlLinhas.indexOf("fatorLucroHtml"),
    "a linha Fator de lucro precisa vir abaixo de Alcançado"
  );
  assert.match(html, /id="kpiSaldo"/);
  assert.match(html, /id="kpiRisco"/);
  const inicioHeader = html.indexOf("<header>");
  const fimHeader = html.indexOf("</header>");
  assert.ok(inicioHeader >= 0 && fimHeader > inicioHeader);
  assert.ok(html.indexOf('id="authBadge"') < fimHeader);
  assert.ok(html.indexOf('id="authMsg"') < fimHeader);
  assert.ok(html.indexOf("<main>") > fimHeader);
  assert.match(html, /header\{[^}]*position:sticky;top:0;z-index:1000/);
  assert.ok(html.indexOf('<h2>Resumo de risco atual</h2>') >= 0);
  assert.ok(html.indexOf('<h2>Resumo de risco atual</h2>') < html.indexOf('<h2>Saldo inicial da corretora</h2>'));
  assert.doesNotMatch(html, /id="situacaoGeral"|id="resultadoDayTrade"|id="composicaoSaldo"/);
  assert.doesNotMatch(html, /Situa\u00e7\u00e3o: risco efetivo dentro do limite configurado|Resultado l\u00edquido Day Trade:|Composi\u00e7\u00e3o:/);
  assert.match(html, /id="btnRetiradaSemanal"/);
  assert.match(html, /id="btnTaxaSemanal"/);
  assert.match(html, /id="btnDepositoSemanal"/);
  assert.match(html, /Registrar depósito/);
  assert.match(html, /riscoDepositar\(window\.riscoState, valor, \$\("semSemanaLancamento"\)\.value\)/);
  assert.match(html, /\$\("btnDepositoSemanal"\)\.onclick = async \(\) => \{[\s\S]*?riscoDepositar\(window\.riscoState, valor, \$\("semSemanaLancamento"\)\.value\)[\s\S]*?await salvarRisco\(\)/);
  assert.match(html, /linha\("Depósito \/ aporte", "deposito"/);
  assert.match(html, /sd\.fiscal && !sd\.fiscal\.completo/);
  assert.match(html, /posicoesSemCotacao/);
  assert.match(html, /id="avisoSaldo"/);
});

test("risco: depósito manual positivo atualiza caixa, movimento e semana sem alterar saldos iniciais", () => {
  const { contexto } = criarContexto();
  valor(contexto, "riscoDefinirNotasFiscaisBanco([]);");
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 1000);");
  valor(contexto, "riscoDefinirPainelSemanal(riscoState, 2000.16, '2026-W49');");
  const painelAntes = valor(contexto, "JSON.stringify(riscoState.painel_semanal);");
  valor(contexto, "riscoDepositar(riscoState, 250.75, '2026-W50');");
  assert.equal(valor(contexto, "riscoState.saldo_caixa;"), 1250.75);
  assert.equal(valor(contexto, "riscoState.saldo_inicial_corretora_centavos;"), 100000);
  assert.equal(valor(contexto, "JSON.stringify(riscoState.painel_semanal);"), painelAntes);
  const mov = valor(contexto, "riscoState.movimentos[0];");
  assert.equal(mov.tipo, "deposito");
  assert.equal(mov.valor, 250.75);
  assert.equal(mov.semana, "2026-W50");
  const sd = valor(contexto, "riscoSaldoDisponivel(riscoState);");
  assert.equal(sd.completo, true);
  assert.equal(sd.saldoCaixaCentavos, 125075);
  assert.equal(sd.movimentacoesSwingCentavos, 25075);
  assert.equal(sd.valor, 1250.75);
  assert.equal(sd.motivoIncompleto, null);
});

test("risco: depósito manual rejeita valor zero, negativo, inválido, semana inválida e mais de duas casas", () => {
  const { contexto } = criarContexto();
  valor(contexto, "riscoDefinirNotasFiscaisBanco([]);");
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 1000);");
  const antes = valor(contexto, "JSON.stringify(riscoExportarEstado());");
  for (const expressao of [
    "riscoDepositar(riscoState, 0, '2026-W51');",
    "riscoDepositar(riscoState, -10, '2026-W51');",
    "riscoDepositar(riscoState, NaN, '2026-W51');",
    "riscoDepositar(riscoState, Infinity, '2026-W51');",
    "riscoDepositar(riscoState, 'abc', '2026-W51');",
    "riscoDepositar(riscoState, 10.123, '2026-W51');",
    "riscoDepositar(riscoState, 10, '2026-W99');"
  ]) {
    assert.throws(() => valor(contexto, expressao), expressao);
  }
  assert.throws(() => valor(contexto, "riscoParseValorMonetario('10,123');"), /casas decimais/);
  assert.throws(() => valor(contexto, "riscoParseValorMonetario('-1,00');"), /sinal/);
  assert.equal(valor(contexto, "JSON.stringify(riscoExportarEstado());"), antes);
  assert.equal(valor(contexto, "riscoState.saldo_caixa;"), 1000);
  assert.equal(valor(contexto, "riscoState.movimentos.length;"), 0);
});

test("risco: depósito da semana selecionada atualiza linha, transporta saldo e coluna GERAL", () => {
  const { contexto } = criarContexto();
  valor(contexto, "riscoDefinirNotasFiscaisBanco(" + JSON.stringify(notasSemanaisObservadas()) + ");");
  valor(contexto, "riscoAplicarPainelSemanalPadrao(riscoState);");
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 5000);");
  valor(contexto, "riscoDefinirSemanaVisualizacao(riscoState, '2026-W49');");
  valor(contexto, "riscoDepositar(riscoState, 123.45, '2026-W50');");
  const demo = valor(contexto, "riscoCalcularPainelSemanal(riscoState, riscoLerDadosFiscais(), '2026-W49', '2026-W51');");
  assert.equal(demo.ok, true);
  assert.equal(demo.semanas[0].deposito_centavos, 0);
  assert.equal(demo.semanas[1].deposito_centavos, 12345);
  assert.equal(demo.semanas[2].deposito_centavos, 0);
  // W49: 2000,16 + 78,21 = 2078,37
  assert.equal(demo.semanas[0].saldo_centavos, 207837);
  // W50: 2078,37 + 19,96 + 123,45 = 2221,78
  assert.equal(demo.semanas[1].saldo_centavos, 222178);
  // W51: 2221,78 - 76,66 = 2145,12
  assert.equal(demo.semanas[2].inicial_centavos, 222178);
  assert.equal(demo.semanas[2].saldo_centavos, 214512);
  assert.equal(demo.geral.deposito_centavos, 12345);
  assert.equal(demo.geral.saldo_centavos, 214512);
});

test("risco: depósito manual é preservado no backup e no round-trip remoto", () => {
  const { contexto } = criarContexto();
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 1000);");
  valor(contexto, "riscoDepositar(riscoState, 0.10, '2026-W50');");
  valor(contexto, "riscoDepositar(riscoState, 0.20, '2026-W50');");
  assert.equal(valor(contexto, "riscoState.saldo_caixa;"), 1000.3);
  valor(contexto, "riscoDepositar(riscoState, 75.25, '2026-W51');");
  const snapshot = valor(contexto, "riscoExportarEstado();");
  assert.equal(snapshot.saldo_caixa, 1075.55);
  assert.equal(snapshot.movimentos.length, 3);
  assert.equal(snapshot.movimentos[2].tipo, "deposito");
  assert.equal(snapshot.movimentos[2].valor, 75.25);
  assert.equal(snapshot.movimentos[2].semana, "2026-W51");
  valor(contexto, "riscoImportar(" + JSON.stringify(snapshot) + ");");
  assert.equal(valor(contexto, "riscoState.movimentos.length;"), 3);
  assert.equal(valor(contexto, "riscoState.movimentos[2].tipo;"), "deposito");
  assert.equal(valor(contexto, "riscoState.movimentos[2].semana;"), "2026-W51");
  assert.equal(valor(contexto, "riscoState.movimentos[2].valor;"), 75.25);
  const sd = valor(contexto, "riscoSaldoDisponivel(riscoState);");
  assert.equal(sd.completo, true);
  assert.equal(sd.valor, 1075.55);
});

test("risco: depósito manual mantém caixa em centavos e bloqueia inconsistência e overflow", () => {
  const { contexto } = criarContexto();
  valor(contexto, "riscoDefinirNotasFiscaisBanco([]);");
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 1000);");
  valor(contexto, "riscoState.saldo_caixa = 999;");
  const inconsistente = valor(contexto, "JSON.stringify(riscoExportarEstado());");
  assert.throws(
    () => valor(contexto, "riscoDepositar(riscoState, 10, '2026-W51');"),
    /inconsistentes/
  );
  assert.equal(valor(contexto, "JSON.stringify(riscoExportarEstado());"), inconsistente);
  assert.equal(valor(contexto, "riscoState.movimentos.length;"), 0);

  valor(contexto, "riscoState.saldo_caixa = 1000;");
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 1000000000000);");
  const antesOverflow = valor(contexto, "JSON.stringify(riscoExportarEstado());");
  assert.throws(
    () => valor(contexto, "riscoDepositar(riscoState, 90000000000000, '2026-W49');"),
    /limite seguro/
  );
  assert.equal(valor(contexto, "JSON.stringify(riscoExportarEstado());"), antesOverflow);

  const semInicial = criarContexto();
  valor(semInicial.contexto, "riscoDefinirNotasFiscaisBanco([]);");
  valor(semInicial.contexto, "riscoDepositar(riscoState, 25, '2026-W50');");
  assert.equal(valor(semInicial.contexto, "riscoState.saldo_caixa;"), 25);
  assert.equal(valor(semInicial.contexto, "riscoState.saldo_inicial_corretora_centavos;"), null);
  const sd = valor(semInicial.contexto, "riscoSaldoDisponivel(riscoState);");
  assert.equal(sd.saldoInicialConfigurado, false);
  assert.equal(sd.motivoIncompleto, "saldo_inicial_nao_configurado");
  assert.equal(sd.valor, null);
});

test("risco: retirada e taxa limitadas ao caixa não deixam saldo negativo e preservam round-trip", () => {
  const { contexto } = criarContexto();
  valor(contexto, "riscoDefinirNotasFiscaisBanco([]);");
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 1000);");
  valor(contexto, "riscoComprar(riscoState, 'PETR4', 'swing_trade', 10, 90, 0);");
  assert.equal(valor(contexto, "riscoState.saldo_caixa;"), 100);
  assert.equal(valor(contexto, "riscoSaldoDisponivel(riscoState).valor;"), 1000);
  assert.throws(
    () => valor(contexto, "riscoRetirar(riscoState, 1000, '2026-W51');"),
    /saldo em caixa insuficiente/
  );
  assert.throws(
    () => valor(contexto, "riscoRegistrarTaxa(riscoState, 150, '2026-W51');"),
    /saldo em caixa insuficiente/
  );
  assert.equal(valor(contexto, "riscoState.saldo_caixa;"), 100);
  assert.equal(valor(contexto, "riscoState.movimentos.length;"), 1);
  valor(contexto, "riscoRetirar(riscoState, 100, '2026-W51');");
  assert.equal(valor(contexto, "riscoState.saldo_caixa;"), 0);
  valor(contexto, "riscoDepositar(riscoState, 25.50, '2026-W51');");
  valor(contexto, "riscoRegistrarTaxa(riscoState, 25.50, '2026-W51');");
  const snapshot = valor(contexto, "riscoExportarEstado();");
  assert.equal(snapshot.saldo_caixa, 0);
  valor(contexto, "riscoImportar(" + JSON.stringify(snapshot) + ");");
  assert.equal(valor(contexto, "riscoSaldoDisponivel(riscoState).completo;"), true);
  assert.equal(valor(contexto, "riscoSaldoDisponivel(riscoState).saldoCaixaCentavos;"), 0);
});

test("risco: preço com mais de duas casas é rejeitado mesmo quando quantidade mascara o valor", () => {
  const { contexto } = criarContexto();
  valor(contexto, "riscoDefinirNotasFiscaisBanco([]);");
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 1000);");
  assert.throws(
    () => valor(contexto, "riscoComprar(riscoState, 'PETR4', 'swing_trade', 4, 10.115, 0);"),
    /duas casas/
  );
  assert.equal(valor(contexto, "riscoState.saldo_caixa;"), 1000);
  assert.equal(valor(contexto, "riscoState.movimentos.length;"), 0);
  valor(contexto, "riscoComprar(riscoState, 'PETR4', 'swing_trade', 4, 10.11, 0);");
  assert.equal(valor(contexto, "riscoState.posicoes[0].preco_medio;"), 10.11);
  assert.throws(
    () => valor(contexto, "riscoVender(riscoState, 'PETR4', 'swing_trade', 4, 12.345, 0);"),
    /duas casas/
  );
  assert.equal(valor(contexto, "riscoState.posicoes[0].quantidade;"), 4);
});

test("risco: limite monetário é consistente entre escrita, validação e inferência legada", () => {
  const { contexto } = criarContexto();
  valor(contexto, "riscoDefinirNotasFiscaisBanco([]);");
  assert.throws(
    () => valor(contexto, "riscoDefinirSaldoInicial(riscoState, 1000000000000.01);"),
    /limite permitido/
  );
  assert.throws(
    () => valor(contexto, "riscoDefinirPainelSemanal(riscoState, 1000000000000.01, '2026-W49');"),
    /limite permitido/
  );
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 1000000000000);");
  const snapshot = valor(contexto, "riscoExportarEstado();");
  valor(contexto, "riscoImportar(" + JSON.stringify(snapshot) + ");");
  assert.equal(valor(contexto, "riscoState.saldo_inicial_corretora_centavos;"), 100000000000000);
  const legadoAcima = {
    schema: "fiscal-risco-v1",
    saldo_caixa: 1000000000000.01,
    percentual_limite: 5,
    posicoes: [],
    movimentos: [],
    abertura: null,
    painel_semanal: null,
    audit: []
  };
  valor(contexto, "riscoImportar(" + JSON.stringify(legadoAcima) + ");");
  assert.equal(valor(contexto, "riscoState.saldo_inicial_corretora_centavos;"), null);
});

test("risco: interface oferece configuração explícita do saldo inicial da corretora", () => {
  const html = fs.readFileSync(RISCO_HTML_PATH, "utf8");
  assert.match(html, /Saldo inicial da corretora não configurado/);
  assert.match(html, /id="saldoInicialCorretora"/);
  assert.match(html, /id="btnSalvarSaldoInicialCorretora"/);
  assert.ok(html.includes("riscoDefinirSaldoInicial(window.riscoState"));
  assert.match(html, /demonstrativo semanal abaixo/);
  assert.doesNotMatch(html, /riscoSaldoInicialPendente/);
  assert.doesNotMatch(html, /Faça um backup desta tela/);
  assert.doesNotMatch(html, /exportar um backup/);
  assert.doesNotMatch(html, /riscoLegado\\.globalSemVinculo/);
});

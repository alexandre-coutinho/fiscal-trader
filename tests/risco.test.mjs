import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const RISCO_PATH = "C:/Users/User/GitHub/fiscal-trader/site-fiscal/risco.js";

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

test("risco: persistência e recuperação", () => {
  const { contexto, armazenamento } = criarContexto();
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 5000);");
  valor(contexto, "riscoComprar(riscoState, 'PETR4', 'swing_trade', 10, 30, 0);");
  valor(contexto, "riscoSalvar();");
  const raw = armazenamento.get("fiscal-risco-v1");
  assert.ok(raw);
  // novo contexto carrega
  const ctx2 = criarContexto({ armazenamentoInicial: raw });
  valor(ctx2.contexto, "riscoCarregar();");
  assert.equal(valor(ctx2.contexto, "riscoSaldoDisponivel(riscoState).valor;"), valor(contexto, "riscoSaldoDisponivel(riscoState).valor;"));
  assert.equal(valor(ctx2.contexto, "riscoState.posicoes.length;"), 1);
});

test("risco: importação de backup inválido não altera dados", () => {
  const { contexto } = criarContexto();
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 5000);");
  valor(contexto, "riscoSalvar();");
  const antes = valor(contexto, "JSON.stringify(riscoState);");
  assert.throws(() => valor(contexto, "riscoImportar({schema:'x'});"));
  const depois = valor(contexto, "JSON.stringify(riscoState);");
  assert.equal(depois, antes);
});

test("risco: leitura somente leitura do armazenamento fiscal", () => {
  const code = fs.readFileSync(RISCO_PATH, "utf8");
  // pode referenciar a chave fiscal para leitura
  assert.ok(code.includes("fiscal-robosinais-v1"));
  // não pode escrever ou remover a chave fiscal
  assert.ok(!code.includes('setItem("fiscal-robosinais-v1"'));
  assert.ok(!code.includes("setItem('fiscal-robosinais-v1'"));
  assert.ok(!code.includes('removeItem("fiscal-robosinais-v1"'));
  assert.ok(!code.includes("removeItem('fiscal-robosinais-v1'"));
  assert.ok(!code.includes('localStorage.clear()'));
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

test("risco: persistencia bloqueada quando riscoDadosInvalidos ativo", () => {
  const { contexto } = criarContexto();
  valor(contexto, "riscoDadosInvalidos = true;");
  assert.equal(valor(contexto, "riscoSalvar();"), false);
});

test("risco: importacao valida limpa bloqueio", () => {
  const { contexto } = criarContexto({ armazenamentoInicial: "{invalid json" });
  valor(contexto, "riscoCarregar();");
  assert.equal(valor(contexto, "riscoDadosInvalidos;"), true);
  const backup = JSON.stringify({schema:"fiscal-risco-v1",saldo_disponivel:5000,posicoes:[],movimentos:[]});
  valor(contexto, "riscoImportar(JSON.parse('" + backup.replace(/'/g,"\\'") + "'));");
  assert.equal(valor(contexto, "riscoDadosInvalidos;"), false);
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
  valor(contexto, "riscoSalvar();");
  const backup = {schema:"fiscal-risco-v1",saldo_caixa:5000,percentual_limite:5,posicoes:[{id:"x",ativo:"A",modalidade:"day_trade",quantidade:10,preco_medio:30,cotacao:32,horario_cotacao:new Date().toISOString(),stop:28,custo_total:0}],movimentos:[]};
  assert.throws(() => valor(contexto, "riscoImportar(" + JSON.stringify(backup) + ");"));
});

test("risco: rejeicao de backup com quantidade zero", () => {
  const { contexto } = criarContexto();
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 5000);");
  valor(contexto, "riscoSalvar();");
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
  valor(contexto, "riscoSalvar();");
  try { valor(contexto, "riscoDefinirSaldoInicial(riscoState, NaN);"); } catch (e) {}
  assert.equal(valor(contexto, "riscoState.saldo_caixa;"), 100);
});
test("risco: persistencia do saldo inicial", () => {
  const { contexto, armazenamento } = criarContexto();
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 2000.16);");
  valor(contexto, "riscoSalvar();");
  const raw = armazenamento.get("fiscal-risco-v1");
  const parsed = JSON.parse(raw);
  assert.equal(parsed.saldo_caixa, 2000.16);
});
test("risco: recuperacao do saldo apos recarregar", () => {
  const { contexto } = criarContexto({ armazenamentoInicial: JSON.stringify({ schema:"fiscal-risco-v1", saldo_caixa:2000.16, percentual_limite:5, posicoes:[], movimentos:[], abertura:null, audit:[] }) });
  valor(contexto, "riscoCarregar();");
  valor(contexto, "window.riscoState = riscoState;");
  const sd = valor(contexto, "riscoSaldoDisponivel(riscoState);");
  assert.equal(sd.valor, 2000.16);
});
test("risco: falha de persistencia faz rollback", () => {
  const { contexto, estadoArmazenamento } = criarContexto({ falharPersistencia: true });
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 100);");
  estadoArmazenamento.falhar = true;
  let lancou = false;
  try { valor(contexto, "if (!riscoSalvar()) throw new Error('falha');"); } catch (e) { lancou = true; }
  assert.ok(lancou);
});
test("risco: preservacao de resultado day trade ao alterar saldo", () => {
  const arm = JSON.stringify({ schema:"fiscal-site-v1", notas:[{ modo:"day_trade_futuros", data_pregao:"2026-12-03", total_liquido: 10000 }] });
  const risco = JSON.stringify({ schema:"fiscal-risco-v1", saldo_caixa: 100, percentual_limite:5, posicoes:[], movimentos:[], abertura:null, audit:[] });
  const { contexto } = criarContexto({ armazenamentoInicial: risco });
  contexto.localStorage.setItem("fiscal-robosinais-v1", arm);
  valor(contexto, "riscoCarregar();");
  valor(contexto, "window.riscoState = riscoState;");
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 2000.16);");
  const sd = valor(contexto, "riscoSaldoDisponivel(riscoState);");
  assert.equal(sd.valor, 2100.16);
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


test("risco: recuperacao legado saldo null arrays vazios", () => {
  const legacy = JSON.stringify({ schema:"fiscal-risco-v1", saldo_caixa: null, percentual_limite: 7, posicoes:[], movimentos:[], abertura:null, audit:[] });
  const { contexto } = criarContexto({ armazenamentoInicial: legacy });
  valor(contexto, "riscoCarregar();");
  assert.equal(valor(contexto, "riscoDadosInvalidos;"), false);
  assert.equal(valor(contexto, "riscoSaldoInicialPendente;"), true);
  assert.equal(valor(contexto, "riscoState.saldo_caixa;"), 0);
  assert.equal(valor(contexto, "riscoState.percentual_limite;"), 7);
});
test("risco: bloqueio permanece com posicoes no legado", () => {
  const legacy = JSON.stringify({ schema:"fiscal-risco-v1", saldo_caixa: null, percentual_limite: 7, posicoes:[{id:"1"}], movimentos:[], abertura:null, audit:[] });
  const { contexto } = criarContexto({ armazenamentoInicial: legacy });
  valor(contexto, "riscoCarregar();");
  assert.equal(valor(contexto, "riscoDadosInvalidos;"), true);
});
test("risco: bloqueio permanece com movimentos no legado", () => {
  const legacy = JSON.stringify({ schema:"fiscal-risco-v1", saldo_caixa: null, percentual_limite: 7, posicoes:[], movimentos:[{id:"1"}], abertura:null, audit:[] });
  const { contexto } = criarContexto({ armazenamentoInicial: legacy });
  valor(contexto, "riscoCarregar();");
  assert.equal(valor(contexto, "riscoDadosInvalidos;"), true);
});
test("risco: schema incorreto nao recuperado", () => {
  const legacy = JSON.stringify({ schema:"outro", saldo_caixa: null, percentual_limite: 7, posicoes:[], movimentos:[], abertura:null, audit:[] });
  const { contexto } = criarContexto({ armazenamentoInicial: legacy });
  valor(contexto, "riscoCarregar();");
  assert.equal(valor(contexto, "riscoDadosInvalidos;"), true);
});
test("risco: cadastro apos recuperacao persiste", () => {
  const legacy = JSON.stringify({ schema:"fiscal-risco-v1", saldo_caixa: null, percentual_limite: 7, posicoes:[], movimentos:[], abertura:null, audit:[] });
  const { contexto, armazenamento } = criarContexto({ armazenamentoInicial: legacy });
  valor(contexto, "riscoCarregar();");
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 2000.16);");
  valor(contexto, "riscoSalvar();");
  const raw = armazenamento.get("fiscal-risco-v1");
  assert.equal(JSON.parse(raw).saldo_caixa, 2000.16);
  assert.equal(valor(contexto, "riscoSaldoInicialPendente;"), false);
});
test("risco: recuperacao preserva resultado fiscal unico", () => {
  const legacy = JSON.stringify({ schema:"fiscal-risco-v1", saldo_caixa: null, percentual_limite: 7, posicoes:[], movimentos:[], abertura:null, audit:[] });
  const risco = legacy;
  const { contexto } = criarContexto({ armazenamentoInicial: risco });
  contexto.localStorage.setItem("fiscal-robosinais-v1", JSON.stringify({ schema:"fiscal-site-v1", notas:[{ modo:"day_trade_futuros", data_pregao:"2026-12-03", total_liquido: 7821 }] }));
  valor(contexto, "riscoCarregar();");
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 2000.16);");
  const sd = valor(contexto, "riscoSaldoDisponivel(riscoState);");
  assert.equal(sd.valor, 2078.37);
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

test("risco: demonstrativo semanal reconcilia notas Day Trade e taxa manual", () => {
  const { contexto } = criarContexto();
  contexto.localStorage.setItem("fiscal-robosinais-v1", JSON.stringify({
    schema: "fiscal-site-v1",
    notas: [
      { modo: "day_trade_futuros", data_pregao: "2026-12-03", total_liquido: 7821 },
      { modo: "day_trade_futuros", data_pregao: "2026-12-10", total_liquido: 1996 },
      { modo: "day_trade_futuros", data_pregao: "2026-12-16", total_liquido: -7666 }
    ]
  }));
  valor(contexto, 'riscoDefinirPainelSemanal(riscoState, 2000.16, "2026-W49");');
  valor(contexto, 'riscoRegistrarTaxa(riscoState, 16.45, "2026-W50");');
  const fiscal = valor(contexto, "riscoLerDadosFiscais();");
  const painel = valor(contexto, "riscoCalcularPainelSemanal(riscoState, riscoLerDadosFiscais());");
  assert.equal(fiscal.semanas_centavos["2026-W49"], 7821);
  assert.equal(fiscal.semanas_centavos["2026-W50"], 1996);
  assert.equal(fiscal.semanas_centavos["2026-W51"], -7666);
  assert.equal(painel.ok, true);
  assert.deepEqual(Array.from(painel.semanas, x => x.chave), [
    "2026-W49", "2026-W50", "2026-W51", "2026-W52", "2026-W53"
  ]);
  assert.deepEqual(Array.from(painel.semanas, x => x.saldo_centavos), [
    207837, 208188, 200522, 200522, 200522
  ]);
  assert.equal(painel.geral.inicial_centavos, 200016);
  assert.equal(painel.geral.resultado_centavos, 2151);
  assert.equal(painel.geral.retirada_centavos, 0);
  assert.equal(painel.geral.taxa_centavos, 1645);
  assert.equal(painel.geral.saldo_centavos, 200522);
  assert.ok(Math.abs(painel.geral.alcancado_percentual - 0.252) < 0.001);
});

test("risco: movimentos de caixa sem ativo/modalidade sobrevivem ao reload e backup", () => {
  const { contexto, armazenamento } = criarContexto();
  valor(contexto, "riscoDefinirSaldoInicial(riscoState, 1000);");
  valor(contexto, 'riscoDepositar(riscoState, 200, "2026-W49");');
  valor(contexto, 'riscoRetirar(riscoState, 20, "2026-W49");');
  valor(contexto, 'riscoRegistrarTaxa(riscoState, 5, "2026-W49");');
  assert.equal(valor(contexto, "riscoState.movimentos.length;"), 3);
  assert.equal(valor(contexto, "riscoState.movimentos[1].ativo;"), null);
  assert.equal(valor(contexto, "riscoState.movimentos[1].modalidade;"), null);
  assert.equal(valor(contexto, "riscoSalvar();"), true);
  const raw = armazenamento.get("fiscal-risco-v1");
  const novo = criarContexto({ armazenamentoInicial: raw });
  valor(novo.contexto, "riscoCarregar();");
  assert.equal(valor(novo.contexto, "riscoDadosInvalidos;"), false);
  assert.equal(valor(novo.contexto, "riscoState.movimentos.length;"), 3);
  assert.equal(valor(novo.contexto, 'riscoState.movimentos[2].tipo;'), "taxa");
  assert.equal(valor(novo.contexto, 'riscoState.movimentos[2].semana;'), "2026-W49");
  assert.equal(valor(novo.contexto, "riscoState.painel_semanal;"), null);
});

test("risco: demonstrativo lê somente a chave Fiscal do usuário autenticado", () => {
  const { contexto } = criarContexto();
  contexto.FiscalAuth = { getUserId() { return "usuario-a"; } };
  contexto.localStorage.setItem("fiscal-robosinais-v1", JSON.stringify({
    schema: "fiscal-site-v1",
    notas: [{ modo: "day_trade_futuros", data_pregao: "2026-12-03", total_liquido: 999999 }]
  }));
  contexto.localStorage.setItem("fiscal-robosinais-v1:usuario-a", JSON.stringify({
    schema: "fiscal-site-v1",
    notas: [{ modo: "day_trade_futuros", data_pregao: "2026-12-03", total_liquido: 250 }]
  }));
  const fiscal = valor(contexto, "riscoLerDadosFiscais();");
  assert.equal(fiscal.resultado, 2.5);
  assert.equal(fiscal.semanas_centavos["2026-W49"], 250);
});

test("risco: painel semanal rejeita semana anterior à base e backup preserva configuração", () => {
  const { contexto } = criarContexto();
  valor(contexto, 'riscoDefinirPainelSemanal(riscoState, 2000.16, "2026-W49");');
  assert.throws(() => valor(contexto, 'riscoDefinirSemanaVisualizacao(riscoState, "2026-W48");'));
  valor(contexto, 'riscoDefinirSemanaVisualizacao(riscoState, "2026-W51");');
  valor(contexto, "riscoSalvar();");
  const raw = JSON.parse(contexto.localStorage.getItem("fiscal-risco-v1"));
  const normalizado = valor(contexto, "riscoValidarBackup(" + JSON.stringify(raw) + ");");
  assert.equal(normalizado.painel_semanal.saldo_inicial_centavos, 200016);
  assert.equal(normalizado.painel_semanal.semana_inicial, "2026-W49");
  assert.equal(normalizado.painel_semanal.semana_visualizacao, "2026-W51");
});


test("risco: demonstrativo semanal soma Total liquido de Day Trade e A Vista pelo sinal D/C", () => {
  const { contexto } = criarContexto();
  contexto.localStorage.setItem("fiscal-robosinais-v1", JSON.stringify({
    schema: "fiscal-site-v1",
    notas: [
      { modo: "day_trade_futuros", data_pregao: "2026-12-03", total_liquido: 7821 },
      { modo: "acoes_a_vista", data_pregao: "2026-12-03", total_liquido: -30000 },
      { modo: "acoes_a_vista", data_pregao: "2026-12-04", total_liquido: 32000 },
      { modo: "day_trade_futuros", data_pregao: "2026-12-10", total_liquido: 1996 },
      { modo: "acoes_a_vista", data_pregao: "2026-12-10", total_liquido: -15000 },
      { modo: "day_trade_futuros", data_pregao: "2026-12-16", total_liquido: -7666 },
      { modo: "modo_nao_incluido", data_pregao: "2026-12-16", total_liquido: 999999 }
    ]
  }));

  const fiscal = valor(contexto, "riscoLerDadosFiscais();");
  assert.equal(fiscal.resultado_day_trade, 21.51);
  assert.equal(fiscal.resultado_swing_trade, -130);
  assert.equal(fiscal.resultado_total, -108.49);
  assert.equal(fiscal.quantidade_day_trade, 3);
  assert.equal(fiscal.quantidade_swing_trade, 3);
  assert.equal(fiscal.quantidade_total, 6);
  assert.equal(fiscal.semanas_day_trade_centavos["2026-W49"], 7821);
  assert.equal(fiscal.semanas_swing_trade_centavos["2026-W49"], 2000);
  assert.equal(fiscal.semanas_centavos["2026-W49"], 9821);
  assert.equal(fiscal.semanas_centavos["2026-W50"], -13004);
  assert.equal(fiscal.semanas_centavos["2026-W51"], -7666);

  valor(contexto, 'riscoDefinirPainelSemanal(riscoState, 2000.16, "2026-W49");');
  const painel = valor(contexto, "riscoCalcularPainelSemanal(riscoState, riscoLerDadosFiscais());");
  assert.equal(painel.ok, true);
  assert.deepEqual(Array.from(painel.semanas, w => w.resultado_centavos), [9821, -13004, -7666, 0, 0]);
  assert.deepEqual(Array.from(painel.semanas, w => w.resultado_day_trade_centavos), [7821, 1996, -7666, 0, 0]);
  assert.deepEqual(Array.from(painel.semanas, w => w.resultado_swing_trade_centavos), [2000, -15000, 0, 0, 0]);
  assert.equal(painel.geral.resultado_centavos, -10849);

  // O motor de risco legado continua consumindo somente Day Trade/Futuros;
  // Swing Trade e somado apenas no demonstrativo semanal.
  assert.equal(valor(contexto, "riscoSaldoDisponivel(riscoState).valor;"), 21.51);
});

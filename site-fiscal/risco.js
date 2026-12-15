/* Módulo Gerenciamento de Risco — Fiscal Trader
   Dados isolados em localStorage sob a chave "fiscal-risco-v1". */

const RISCO_LS_KEY = "fiscal-risco-v1";
const RISCO_SCHEMA = "fiscal-risco-v1";
const FISCAL_LS_KEY = "fiscal-robosinais-v1";
const FISCAL_SCHEMA = "fiscal-site-v1";
const RISCO_LIMITE_PERCENTUAL = 0.05;
const RISCO_COTACAO_DESATUALIZADA_MINUTOS = 60;

const MODALIDADES_RISCO = ["day_trade", "swing_trade", "longo_prazo", "opcoes"];

let riscoState = {
  schema: RISCO_SCHEMA,
  saldo_caixa: 0,
  percentual_limite: 5,
  posicoes: [],        // { id, ativo, modalidade, quantidade, preco_medio, cotacao, horario_cotacao, stop, custo_total }
  movimentos: [],      // { id, tipo, ativo, modalidade, quantidade, preco, valor, custo, at }
  abertura: null,
  audit: []
};

let riscoDadosInvalidos = false;
let riscoSaldoInicialPendente = false;

function riscoUid() { return (crypto.randomUUID ? crypto.randomUUID() : "id-" + Date.now() + "-" + Math.random().toString(16).slice(2)); }
function riscoAgora() { return new Date().toISOString(); }

function riscoEsc(s) { return String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&#39;"); }

function riscoEhObjetoSimples(v) { return v !== null && typeof v === "object" && !Array.isArray(v); }
function riscoTemChavePerigosa(obj) { return Object.keys(obj).some(k => k === "__proto__" || k === "prototype" || k === "constructor"); }
function riscoChavesDesconhecidas(obj, permitidas) { return Object.keys(obj).some(k => !permitidas.has(k)); }

function riscoValidarTexto(v, max, obrigatorio) {
  if (v === null || v === undefined) { if (obrigatorio) throw new Error("texto obrigatório ausente"); return ""; }
  if (typeof v !== "string") throw new Error("texto inválido");
  if (v.length > max) throw new Error("texto excede limite");
  return v;
}
function riscoValidarNumero(v, min, max, obrigatorio) {
  if (v === null || v === undefined) { if (obrigatorio) throw new Error("número obrigatório ausente"); return null; }
  if (typeof v !== "number" || !Number.isFinite(v)) throw new Error("número inválido");
  if (v < min || v > max) throw new Error("número fora do limite");
  return v;
}
function riscoValidarInteiro(v, min, max, obrigatorio) {
  if (v === null || v === undefined) { if (obrigatorio) throw new Error("inteiro obrigatório ausente"); return null; }
  if (typeof v !== "number" || !Number.isFinite(v) || !Number.isInteger(v)) throw new Error("inteiro inválido");
  if (v < min || v > max) throw new Error("inteiro fora do limite");
  return v;
}
function riscoValidarDataHora(v) {
  if (typeof v !== "string" || isNaN(Date.parse(v))) throw new Error("data/hora inválida");
  return v;
}

function riscoValidarPosicao(p) {
  if (!riscoEhObjetoSimples(p) || riscoTemChavePerigosa(p)) throw new Error("posição inválida");
  const permitidas = new Set(["id","ativo","modalidade","quantidade","preco_medio","cotacao","horario_cotacao","stop","custo_total"]);
  if (riscoChavesDesconhecidas(p, permitidas)) throw new Error("posição contém campos não permitidos");
  const id = riscoValidarTexto(p.id, 128, true);
  const ativo = riscoValidarTexto(p.ativo, 30, true);
  const modalidade = riscoValidarTexto(p.modalidade, 30, true);
  if (modalidade !== "swing_trade") throw new Error("apenas swing trade permitido em posicoes");
  const quantidade = riscoValidarInteiro(p.quantidade, 1, 1000000000, true);
  const precoMedio = riscoValidarNumero(p.preco_medio, 0, 1e12, true);
  let cotacao = null;
  if (p.cotacao !== null && p.cotacao !== undefined) {
    cotacao = riscoValidarNumero(p.cotacao, 0, 1e12, false);
    if (cotacao <= 0) throw new Error("cotação inválida");
  }
  let horario = null;
  if (p.horario_cotacao !== null && p.horario_cotacao !== undefined) horario = riscoValidarDataHora(p.horario_cotacao);
  let stop = null;
  if (p.stop !== null && p.stop !== undefined) {
    stop = riscoValidarNumero(p.stop, 0, 1e12, false);
    if (stop <= 0) throw new Error("stop inválido");
  }
  const custoTotal = riscoValidarNumero(p.custo_total === undefined ? 0 : p.custo_total, 0, 1e12, true);
  return { id, ativo, modalidade, quantidade, preco_medio: precoMedio, cotacao, horario_cotacao: horario, stop, custo_total: custoTotal };
}

function riscoValidarMovimento(m) {
  if (!riscoEhObjetoSimples(m) || riscoTemChavePerigosa(m)) throw new Error("movimento inválido");
  const permitidas = new Set(["id","tipo","ativo","modalidade","quantidade","preco","valor","custo","at"]);
  if (riscoChavesDesconhecidas(m, permitidas)) throw new Error("movimento contém campos não permitidos");
  return {
    id: riscoValidarTexto(m.id, 128, true),
    tipo: riscoValidarTexto(m.tipo, 30, true),
    ativo: riscoValidarTexto(m.ativo, 30, true),
    modalidade: riscoValidarTexto(m.modalidade, 30, true),
    quantidade: riscoValidarInteiro(m.quantidade, 0, 1000000000, true),
    preco: riscoValidarNumero(m.preco, 0, 1e12, true),
    valor: riscoValidarNumero(m.valor, 0, 1e15, true),
    custo: riscoValidarNumero(m.custo === undefined ? 0 : m.custo, 0, 1e12, true),
    at: riscoValidarDataHora(m.at)
  };
}

function riscoValidarBackup(b) {
  if (!riscoEhObjetoSimples(b) || riscoTemChavePerigosa(b)) throw new Error("backup inválido");
  const permitidas = new Set(["schema","saldo_caixa","saldo_disponivel","percentual_limite","posicoes","movimentos","abertura","audit","exported_at"]);
  if (riscoChavesDesconhecidas(b, permitidas)) throw new Error("backup contém campos não permitidos");
  if (b.schema !== RISCO_SCHEMA) throw new Error("schema inválido");
  const saldoCaixa = riscoValidarNumero(b.saldo_caixa === undefined ? (b.saldo_disponivel === undefined ? 0 : b.saldo_disponivel) : b.saldo_caixa, 0, 1e15, true);
  const percentual = riscoValidarNumero(b.percentual_limite === undefined ? 5 : b.percentual_limite, 0, 100, true);
  const posicoes = (b.posicoes === undefined ? [] : b.posicoes);
  if (!Array.isArray(posicoes)) throw new Error("posições inválidas");
  if (posicoes.length > 10000) throw new Error("excesso de posições");
  const posicoesNorm = posicoes.map(riscoValidarPosicao);
  const movimentos = (b.movimentos === undefined ? [] : b.movimentos);
  if (!Array.isArray(movimentos)) throw new Error("movimentos inválidos");
  if (movimentos.length > 100000) throw new Error("excesso de movimentos");
  const movimentosNorm = movimentos.map(riscoValidarMovimento);
  return {
    schema: RISCO_SCHEMA,
    saldo_caixa: saldoCaixa,
    percentual_limite: percentual,
    posicoes: posicoesNorm,
    movimentos: movimentosNorm,
    abertura: null,
    audit: []
  };
}

function riscoSalvar() {
  if (riscoDadosInvalidos) return false;
  try { localStorage.setItem(RISCO_LS_KEY, JSON.stringify(riscoState)); return true; }
  catch (e) { return false; }
}
function riscoCarregar() {
  try {
    const raw = localStorage.getItem(RISCO_LS_KEY);
    if (raw) {
      let s;
      try { s = JSON.parse(raw); } catch (e) { throw new Error("JSON inválido"); }
      try {
        riscoState = riscoValidarBackup(s);
        riscoDadosInvalidos = false;
        riscoSaldoInicialPendente = false;
      } catch (e) {
        let recuperado = false;
        try {
          if (riscoEhObjetoSimples(s) && !riscoTemChavePerigosa(s) &&
              s.schema === RISCO_SCHEMA &&
              s.saldo_caixa === null &&
              Array.isArray(s.posicoes) && s.posicoes.length === 0 &&
              Array.isArray(s.movimentos) && s.movimentos.length === 0) {
            const copia = Object.assign({}, s);
            copia.saldo_caixa = 0;
            riscoState = riscoValidarBackup(copia);
            riscoDadosInvalidos = false;
            riscoSaldoInicialPendente = true;
            recuperado = true;
          }
        } catch (e2) {
          recuperado = false;
        }
        if (!recuperado) {
          riscoDadosInvalidos = true;
          riscoSaldoInicialPendente = false;
          riscoState = { schema: RISCO_SCHEMA, saldo_caixa: 0, percentual_limite: 5, posicoes: [], movimentos: [], abertura: null, audit: [] };
        }
      }
    }
  } catch (e) { riscoDadosInvalidos = true; }
}

/* ---------- Leitura somente leitura do armazenamento fiscal ---------- */

function riscoLerDadosFiscais() {
  const resultado = { ok: false, completo: false, resultado: 0, quantidade: 0, erro: null, ausente: false };
  try {
    if (typeof localStorage === "undefined" || localStorage === null) {
      resultado.erro = "localStorage indisponível";
      return resultado;
    }
    const raw = localStorage.getItem(FISCAL_LS_KEY);
    if (raw === null) {
      // base fiscal ainda não inicializada: considera zero notas
      resultado.ok = true;
      resultado.completo = true;
      resultado.ausente = true;
      return resultado;
    }
    let parsed;
    try { parsed = JSON.parse(raw); }
    catch (e) { resultado.erro = "JSON fiscal inválido"; return resultado; }
    if (!riscoEhObjetoSimples(parsed) || riscoTemChavePerigosa(parsed)) {
      resultado.erro = "schema fiscal inválido";
      return resultado;
    }
    if (parsed.schema !== FISCAL_SCHEMA) {
      resultado.erro = "schema fiscal inesperado";
      return resultado;
    }
    if (!Array.isArray(parsed.notas)) {
      resultado.erro = "notas fiscais inválidas";
      return resultado;
    }
    let somaCentavos = 0;
    let qtd = 0;
    for (const nota of parsed.notas) {
      if (!riscoEhObjetoSimples(nota) || riscoTemChavePerigosa(nota)) {
        resultado.erro = "nota fiscal inválida";
        return resultado;
      }
      if (nota.modo !== "day_trade_futuros") continue;
      const tl = nota.total_liquido;
      if (typeof tl !== "number" || !Number.isFinite(tl) || !Number.isInteger(tl)) {
        resultado.erro = "total_liquido inválido em nota Day Trade";
        return resultado;
      }
      somaCentavos += tl;
      qtd++;
    }
    resultado.ok = true;
    resultado.completo = true;
    resultado.resultado = somaCentavos / 100;
    resultado.quantidade = qtd;
    return resultado;
  } catch (e) {
    resultado.erro = (e && e.message) ? e.message : "erro na leitura fiscal";
    return resultado;
  }
}

function riscoLerFiscal() { return riscoLerDadosFiscais(); }
function riscoResultadoDayTrade() { return riscoLerDadosFiscais().resultado; }
function riscoFiscalCompleto() { return riscoLerDadosFiscais().completo; }
function riscoQuantidadeNotasDayTrade() { return riscoLerDadosFiscais().quantidade; }

/* ---------- Cálculos de risco ---------- */

function riscoValorMercadoPosicao(p) {
  if (!p || typeof p !== "object") return { valor: 0, conhecido: false };
  const q = (typeof p.quantidade === "number" && Number.isFinite(p.quantidade)) ? p.quantidade : 0;
  const c = (typeof p.cotacao === "number" && Number.isFinite(p.cotacao) && p.cotacao > 0) ? p.cotacao : null;
  if (c === null) return { valor: 0, conhecido: false };
  return { valor: q * c, conhecido: true };
}

function riscoPatrimonioTotal(state) {
  const saldo = (state && typeof state.saldo_disponivel === "number" && Number.isFinite(state.saldo_disponivel)) ? state.saldo_disponivel : 0;
  const posicoes = (state && Array.isArray(state.posicoes)) ? state.posicoes : [];
  let valorConhecido = saldo;
  let completo = true;
  const posicoesSemCotacao = [];
  for (const p of posicoes) {
    const vm = riscoValorMercadoPosicao(p);
    if (vm.conhecido) {
      valorConhecido += vm.valor;
    } else if ((typeof p.quantidade === "number") && p.quantidade > 0) {
      completo = false;
      posicoesSemCotacao.push(p.ativo + " (" + p.modalidade + ")");
    }
  }
  return { valor: valorConhecido, completo: completo, posicoesSemCotacao: posicoesSemCotacao };
}

function riscoSaldoDisponivel(state) {
  const saldoCaixa = (state && typeof state.saldo_caixa === "number" && Number.isFinite(state.saldo_caixa)) ? state.saldo_caixa : 0;
  const posicoes = (state && Array.isArray(state.posicoes)) ? state.posicoes : [];
  let vm = 0;
  let completo = true;
  for (const p of posicoes) {
    const q = (typeof p.quantidade === "number" && Number.isFinite(p.quantidade)) ? p.quantidade : 0;
    const c = (typeof p.cotacao === "number" && Number.isFinite(p.cotacao) && p.cotacao > 0) ? p.cotacao : null;
    if (c === null && q > 0) { completo = false; }
    else if (c !== null) { vm += q * c; }
  }
  const fiscal = riscoLerDadosFiscais();
  const fiscalResultado = fiscal.completo ? fiscal.resultado : 0;
  const completoFinal = completo && fiscal.completo;
  return { valor: saldoCaixa + vm + fiscalResultado, completo: completoFinal, saldoCaixa: saldoCaixa, valorMercado: vm, fiscal: fiscal };
}

function riscoPercentualLimite(state) {
  const p = (state && typeof state.percentual_limite === "number" && Number.isFinite(state.percentual_limite)) ? state.percentual_limite : 5;
  return p;
}

function riscoDefinirPercentualLimite(state, valor) {
  if (typeof valor !== "number" || !Number.isFinite(valor) || valor < 0 || valor > 100) throw new Error("percentual invalido");
  state.percentual_limite = valor;
}


function riscoIndividualPosicao(p) {
  // Retorna { calculavel, valor, alerta, motivo }
  const resultado = { calculavel: false, valor: null, alerta: null, motivo: null };
  if (!p || typeof p !== "object") { resultado.motivo = "posição inválida"; return resultado; }
  const q = p.quantidade;
  if (typeof q !== "number" || !Number.isFinite(q) || q <= 0) {
    // posição fechada ou zerada: risco zero (sem exposição)
    resultado.calculavel = true; resultado.valor = 0; resultado.motivo = "posição zerada";
    return resultado;
  }
  const cotacao = p.cotacao;
  if (typeof cotacao !== "number" || !Number.isFinite(cotacao) || cotacao <= 0) {
    resultado.motivo = "cotação ausente";
    resultado.alerta = "Cotação ausente: risco não calculável.";
    return resultado;
  }
  const stop = p.stop;
  if (typeof stop !== "number" || !Number.isFinite(stop) || stop <= 0) {
    resultado.motivo = "sem stop";
    resultado.alerta = "Posição sem stop: risco não calculável.";
    return resultado;
  }
  if (cotacao <= stop) {
    resultado.calculavel = false;
    resultado.valor = null;
    resultado.alerta = "Stop atingido ou ultrapassado.";
    resultado.motivo = "stop_atingido";
    return resultado;
  }
  const diff = cotacao - stop;
  resultado.calculavel = true;
  resultado.valor = q * diff;
  resultado.motivo = "ok";
  return resultado;
}

function riscoCotacaoDesatualizada(horario, agoraReferenciaMs) {
  if (!horario) return true;
  const t = Date.parse(horario);
  if (isNaN(t)) return true;
  const agora = Number.isFinite(agoraReferenciaMs) ? agoraReferenciaMs : Date.now();
  const diffMin = (agora - t) / 60000;
  return diffMin > RISCO_COTACAO_DESATUALIZADA_MINUTOS;
}

function riscoAgregado(state) {
  const sd = riscoSaldoDisponivel(state);
  const percentual = riscoPercentualLimite(state);
  const limite = sd.valor * percentual / 100;
  const posicoes = (state && Array.isArray(state.posicoes)) ? state.posicoes : [];
  const abertas = posicoes.filter(p => (typeof p.quantidade === "number") && p.quantidade > 0);
  let somaRiscosEfetivos = 0;
  let incompleto = !sd.completo;
  const detalhes = abertas.map(p => {
    const r = riscoIndividualPosicao(p);
    if (r.calculavel && r.valor !== null) somaRiscosEfetivos += r.valor;
    if (!r.calculavel) incompleto = true;
    if (riscoCotacaoDesatualizada(p.horario_cotacao)) { incompleto = true; if (r.alerta === null) r.alerta = "Cotacao desatualizada: risco nao confiavel."; }
    return { posicao: p, risco: r };
  });
  return { limite: limite, percentual: percentual, somaRiscosEfetivos: somaRiscosEfetivos, incompleto: incompleto, detalhes: detalhes, quantidadePosicoes: abertas.length, saldoDisponivel: sd.valor, saldoCompleto: sd.completo };
}

function riscoLimite(patrimonio) {
  return patrimonio * RISCO_LIMITE_PERCENTUAL;
}
function riscoPercentual(risco, patrimonio) {
  if (!patrimonio || patrimonio <= 0) return 0;
  return (risco / patrimonio) * 100;
}

/* ---------- Operações sobre posições ---------- */

function riscoEncontrarPosicao(state, ativo, modalidade) {
  return state.posicoes.find(p => p.ativo === ativo && p.modalidade === modalidade);
}

function riscoRegistrarMovimento(state, mov) {
  state.movimentos.push(mov);
}

function riscoComprar(state, ativo, modalidade, quantidade, preco, custo) {
  if (modalidade !== "swing_trade") throw new Error("apenas swing trade permitido");
  if (typeof quantidade !== "number" || !Number.isFinite(quantidade) || !Number.isInteger(quantidade) || quantidade <= 0) throw new Error("quantidade inválida");
  if (typeof preco !== "number" || !Number.isFinite(preco) || preco <= 0) throw new Error("preço inválido");
  if (custo === undefined || custo === null) custo = 0;
  if (typeof custo !== "number" || !Number.isFinite(custo) || custo < 0) throw new Error("custo inválido");
  const valor = quantidade * preco;
  const total = valor + custo;
  const saldoDisp = riscoSaldoDisponivel(state);
  if (total > saldoDisp.valor + 1e-9) throw new Error("saldo insuficiente");
  state.saldo_caixa -= total;
  let pos = riscoEncontrarPosicao(state, ativo, modalidade);
  if (!pos) {
    pos = { id: riscoUid(), ativo, modalidade, quantidade: 0, preco_medio: 0, cotacao: preco, horario_cotacao: riscoAgora(), stop: null, custo_total: 0 };
    state.posicoes.push(pos);
  }
  const qAnt = pos.quantidade;
  const pmAnt = pos.preco_medio;
  const novoQ = qAnt + quantidade;
  pos.preco_medio = novoQ > 0 ? (qAnt * pmAnt + quantidade * preco) / novoQ : preco;
  pos.quantidade = novoQ;
  pos.cotacao = preco;
  pos.horario_cotacao = riscoAgora();
  pos.custo_total = (pos.custo_total || 0) + custo;
  riscoRegistrarMovimento(state, { id: riscoUid(), tipo: "compra", ativo, modalidade, quantidade, preco, valor, custo, at: riscoAgora() });
  return pos;
}

function riscoVender(state, ativo, modalidade, quantidade, preco, custo) {
  if (modalidade !== "swing_trade") throw new Error("apenas swing trade permitido");
  if (typeof quantidade !== "number" || !Number.isFinite(quantidade) || !Number.isInteger(quantidade) || quantidade <= 0) throw new Error("quantidade inválida");
  if (typeof preco !== "number" || !Number.isFinite(preco) || preco <= 0) throw new Error("preço inválido");
  if (custo === undefined || custo === null) custo = 0;
  if (typeof custo !== "number" || !Number.isFinite(custo) || custo < 0) throw new Error("custo inválido");
  const pos = riscoEncontrarPosicao(state, ativo, modalidade);
  if (!pos || pos.quantidade < quantidade) throw new Error("quantidade insuficiente para venda");
  const valor = quantidade * preco;
  const liquido = valor - custo;
  pos.quantidade -= quantidade;
  if (pos.quantidade === 0) {
    const idx = state.posicoes.indexOf(pos);
    if (idx >= 0) state.posicoes.splice(idx, 1);
  } else {
    pos.cotacao = preco;
    pos.horario_cotacao = riscoAgora();
  }
  state.saldo_caixa += liquido;
  riscoRegistrarMovimento(state, { id: riscoUid(), tipo: "venda", ativo, modalidade, quantidade, preco, valor, custo, at: riscoAgora() });
  return pos;
}

function riscoDepositar(state, valor) {
  state.saldo_caixa += valor;
  riscoRegistrarMovimento(state, { id: riscoUid(), tipo: "deposito", ativo: null, modalidade: null, quantidade: 0, preco: 0, valor, custo: 0, at: riscoAgora() });
}
function riscoRetirar(state, valor) {
  const sd = riscoSaldoDisponivel(state);
  if (valor > sd.valor) throw new Error("saldo insuficiente para retirada");
  state.saldo_caixa -= valor;
  riscoRegistrarMovimento(state, { id: riscoUid(), tipo: "retirada", ativo: null, modalidade: null, quantidade: 0, preco: 0, valor, custo: 0, at: riscoAgora() });
}

function riscoAtualizarCotacao(state, ativo, modalidade, cotacao) {
  const pos = riscoEncontrarPosicao(state, ativo, modalidade);
  if (!pos) throw new Error("posição não encontrada");
  if (typeof cotacao !== "number" || !Number.isFinite(cotacao) || cotacao <= 0) throw new Error("cotacao invalida");
  pos.cotacao = cotacao;
  pos.horario_cotacao = riscoAgora();
}
function riscoAtualizarStop(state, ativo, modalidade, stop) {
  const pos = riscoEncontrarPosicao(state, ativo, modalidade);
  if (!pos) throw new Error("posição não encontrada");
  if (stop !== null && (typeof stop !== "number" || !Number.isFinite(stop) || stop <= 0)) throw new Error("stop invalido");
  pos.stop = stop;
}

function riscoCadastrarPosicaoInicial(state, ativo, modalidade, quantidade, precoMedio, cotacao, stop) {
  if (typeof ativo !== "string" || ativo.length === 0 || ativo.length > 30) throw new Error("ativo invalido");
  if (modalidade !== "swing_trade") throw new Error("apenas swing trade permitido em posicoes");
  if (typeof quantidade !== "number" || !Number.isFinite(quantidade) || !Number.isInteger(quantidade) || quantidade <= 0) throw new Error("quantidade invalida");
  if (typeof precoMedio !== "number" || !Number.isFinite(precoMedio) || precoMedio <= 0) throw new Error("preco medio invalido");
  if (cotacao !== undefined && cotacao !== null) {
    if (typeof cotacao !== "number" || !Number.isFinite(cotacao) || cotacao <= 0) throw new Error("cotacao invalida");
  }
  if (stop !== undefined && stop !== null) {
    if (typeof stop !== "number" || !Number.isFinite(stop) || stop <= 0) throw new Error("stop invalido");
  }
  if (riscoEncontrarPosicao(state, ativo, modalidade)) throw new Error("posição já existe");
  const pos = { id: riscoUid(), ativo, modalidade, quantidade, preco_medio: precoMedio, cotacao: (cotacao === undefined ? precoMedio : cotacao), horario_cotacao: riscoAgora(), stop: (stop === undefined ? null : stop), custo_total: 0 };
  state.posicoes.push(pos);
  return pos;
}

function riscoValidarGruposMilhares(grupo) {
  // grupo: string com pontos; valida grupos de 3 dígitos
  const partes = grupo.split(".");
  if (partes.length === 1) return true;
  if (partes[0].length === 0 || partes[0].length > 3) return false;
  for (let i = 1; i < partes.length; i++) {
    if (partes[i].length !== 3) return false;
  }
  return true;
}

function riscoParseValorMonetario(entrada) {
  if (typeof entrada === "number") {
    if (!Number.isFinite(entrada) || entrada < 0) throw new Error("valor inválido");
    if (Math.abs(entrada * 100 - Math.round(entrada * 100)) > 1e-9) throw new Error("mais de duas casas decimais");
    return entrada;
  }
  if (typeof entrada !== "string") throw new Error("valor inválido");
  let s = entrada.trim();
  // R$ somente prefixado
  if (/R\$/i.test(s) && !/^R\$\s*/i.test(s)) throw new Error("símbolo monetário inválido");
  s = s.replace(/^R\$\s*/i, "").replace(/\s+/g, "");
  if (s === "") throw new Error("valor vazio");
  if (/[+-]/.test(s)) throw new Error("sinal inválido");
  if (!/^[0-9.,]+$/.test(s)) throw new Error("valor inválido");

  const commas = (s.match(/,/g) || []).length;
  if (commas > 1) throw new Error("formatação inválida");

  if (commas === 1) {
    const partes = s.split(",");
    const inteiro = partes[0];
    const decimal = partes[1];
    if (decimal.length === 0 || decimal.length > 2) throw new Error("casas decimais inválidas");
    if (inteiro === "" ) throw new Error("parte inteira inválida");
    if (!riscoValidarGruposMilhares(inteiro)) throw new Error("agrupamento de milhares inválido");
    const numStr = inteiro.replace(/\./g, "") + "." + decimal;
    const num = Number(numStr);
    if (!Number.isFinite(num) || num < 0) throw new Error("valor inválido");
    return num;
  }

  // sem vírgula
  const dots = (s.match(/\./g) || []).length;
  if (dots === 0) {
    const num = Number(s);
    if (!Number.isFinite(num) || num < 0) throw new Error("valor inválido");
    return num;
  }
  if (dots === 1) {
    const partes = s.split(".");
    const a = partes[0];
    const b = partes[1];
    if (b.length === 3 && a.length >= 1 && a.length <= 3) {
      // milhares sem decimal: 2.000
      if (!riscoValidarGruposMilhares(s)) throw new Error("agrupamento de milhares inválido");
      const num = Number(s.replace(/\./g, ""));
      if (!Number.isFinite(num) || num < 0) throw new Error("valor inválido");
      return num;
    }
    if (b.length >= 1 && b.length <= 2) {
      // decimal internacional
      const num = Number(s);
      if (!Number.isFinite(num) || num < 0) throw new Error("valor inválido");
      if (Math.abs(num * 100 - Math.round(num * 100)) > 1e-9) throw new Error("precisão inválida");
      return num;
    }
    throw new Error("formatação inválida");
  }
  // mais de um ponto: deve ser milhares sem decimal, validar grupos
  if (!riscoValidarGruposMilhares(s)) throw new Error("agrupamento de milhares inválido");
  const num = Number(s.replace(/\./g, ""));
  if (!Number.isFinite(num) || num < 0) throw new Error("valor inválido");
  return num;
}

function riscoParseMoney(v) { return riscoParseValorMonetario(v); }

function riscoDefinirSaldoInicial(state, valor) {
  let num = valor;
  if (typeof valor === "string") num = riscoParseValorMonetario(valor);
  if (typeof num !== "number" || !Number.isFinite(num) || num < 0) throw new Error("saldo inválido");
  if (Math.abs(num * 100 - Math.round(num * 100)) > 1e-9) throw new Error("saldo com mais de duas casas decimais");
  state.saldo_caixa = num;
  riscoSaldoInicialPendente = false;
}

/* ---------- Backup import/export ---------- */

function riscoImportar(obj) {
  const bloqueioAnterior = riscoDadosInvalidos;
  let novoEstado;
  try { novoEstado = riscoValidarBackup(obj); } catch (e) { throw e; }
  riscoDadosInvalidos = false;
  riscoSaldoInicialPendente = false;
  const estadoAnterior = riscoState;
  riscoState = novoEstado;
  if (!riscoSalvar()) {
    riscoState = estadoAnterior;
    riscoDadosInvalidos = bloqueioAnterior;
    throw new Error("Não foi possível persistir o backup.");
  }
  return riscoState;
}

/* ---------- Exports para testes ---------- */
if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    RISCO_LS_KEY, RISCO_SCHEMA, RISCO_LIMITE_PERCENTUAL,
    riscoState, riscoDadosInvalidos,
    riscoSalvar, riscoCarregar, riscoValidarBackup,
    riscoPatrimonioTotal, riscoValorMercadoPosicao, riscoIndividualPosicao,
    riscoSaldoDisponivel, riscoPercentualLimite, riscoDefinirPercentualLimite,
    riscoCotacaoDesatualizada, riscoAgregado, riscoLimite, riscoPercentual,
    riscoComprar, riscoVender, riscoDepositar, riscoRetirar,
    riscoAtualizarCotacao, riscoAtualizarStop, riscoCadastrarPosicaoInicial,
    riscoDefinirSaldoInicial, riscoEncontrarPosicao, riscoImportar,
    riscoLerDadosFiscais, riscoLerFiscal, riscoResultadoDayTrade,
    riscoFiscalCompleto, riscoQuantidadeNotasDayTrade,
    riscoParseValorMonetario, riscoParseMoney
  };
}

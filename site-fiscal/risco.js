/* Módulo Gerenciamento de Risco — Fiscal Trader
   Estado operacional e notas fiscais são carregados do Supabase.
   RISCO_LS_KEY identifica somente cópias legadas durante a migração controlada. */

const RISCO_LS_KEY = "fiscal-risco-v1";
const RISCO_SCHEMA = "fiscal-risco-v1";
const RISCO_LIMITE_PERCENTUAL = 0.05;
const RISCO_COTACAO_DESATUALIZADA_MINUTOS = 60;
const RISCO_LIMITE_CENTAVOS = 100000000000000;
const RISCO_PAINEL_SEMANAL_PADRAO = Object.freeze({
  saldo_inicial_centavos: 200016,
  semana_inicial: "2026-W49",
  semana_visualizacao: "2026-W49"
});

const MODALIDADES_RISCO = ["day_trade", "swing_trade", "longo_prazo", "opcoes"];

let riscoState = {
  schema: RISCO_SCHEMA,
  saldo_caixa: 0,
  saldo_inicial_corretora_centavos: null,
  percentual_limite: 5,
  posicoes: [],        // { id, ativo, modalidade, quantidade, preco_medio, cotacao, horario_cotacao, stop, custo_total }
  movimentos: [],      // { id, tipo, ativo, modalidade, quantidade, preco, valor, custo, at }
  abertura: null,
  painel_semanal: null,
  audit: []
};

let riscoDadosInvalidos = false;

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

function riscoSemanaIsoValida(semana) {
  if (typeof semana !== "string" || !/^\d{4}-W\d{2}$/.test(semana)) return false;
  const ano = Number(semana.slice(0, 4));
  const numero = Number(semana.slice(6, 8));
  if (ano < 1900 || ano > 2100 || numero < 1 || numero > 53) return false;
  const inicio = riscoDataInicioSemanaIso(ano, numero);
  return inicio !== null && riscoChaveSemanaIso(inicio) === semana;
}

function riscoDataInicioSemanaIso(ano, semana) {
  if (!Number.isInteger(ano) || !Number.isInteger(semana) || semana < 1 || semana > 53) return null;
  const quatroJaneiro = new Date(Date.UTC(ano, 0, 4));
  const dia = (quatroJaneiro.getUTCDay() + 6) % 7;
  const segunda = new Date(Date.UTC(ano, 0, 4 - dia + (semana - 1) * 7));
  const quinta = new Date(segunda.getTime() + 3 * 86400000);
  if (quinta.getUTCFullYear() !== ano) return null;
  return segunda;
}

function riscoChaveSemanaIso(data) {
  const segunda = new Date(Date.UTC(data.getUTCFullYear(), data.getUTCMonth(), data.getUTCDate()));
  const dia = (segunda.getUTCDay() + 6) % 7;
  segunda.setUTCDate(segunda.getUTCDate() - dia);
  const quinta = new Date(segunda.getTime() + 3 * 86400000);
  const ano = quinta.getUTCFullYear();
  const inicio = riscoDataInicioSemanaIso(ano, 1);
  const semana = Math.floor((segunda.getTime() - inicio.getTime()) / (7 * 86400000)) + 1;
  return ano + "-W" + String(semana).padStart(2, "0");
}

function riscoSemanaIsoDaData(dataIso) {
  if (typeof dataIso !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(dataIso)) return null;
  const data = new Date(dataIso + "T12:00:00Z");
  if (Number.isNaN(data.getTime()) || data.toISOString().slice(0, 10) !== dataIso) return null;
  return riscoChaveSemanaIso(data);
}

function riscoSemanaIsoAtual() {
  const d = new Date();
  const data = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" +
    String(d.getDate()).padStart(2, "0");
  return riscoSemanaIsoDaData(data);
}

function riscoSomarSemanasIso(chave, quantidade) {
  if (!riscoSemanaIsoValida(chave) || !Number.isInteger(quantidade)) throw new Error("semana ISO inválida");
  const ano = Number(chave.slice(0, 4));
  const semana = Number(chave.slice(6, 8));
  const data = riscoDataInicioSemanaIso(ano, semana);
  data.setUTCDate(data.getUTCDate() + quantidade * 7);
  return riscoChaveSemanaIso(data);
}

function riscoValidarPainelSemanal(painel) {
  if (painel === null || painel === undefined) return null;
  if (!riscoEhObjetoSimples(painel) || riscoTemChavePerigosa(painel)) throw new Error("configuração do painel semanal inválida");
  const permitidas = new Set(["saldo_inicial_centavos", "semana_inicial", "semana_visualizacao"]);
  if (riscoChavesDesconhecidas(painel, permitidas)) throw new Error("configuração do painel semanal contém campos não permitidos");
  const saldo = riscoValidarInteiro(painel.saldo_inicial_centavos, 0, RISCO_LIMITE_CENTAVOS, true);
  const inicial = riscoValidarTexto(painel.semana_inicial, 8, true);
  const visualizacao = riscoValidarTexto(painel.semana_visualizacao || inicial, 8, true);
  if (!riscoSemanaIsoValida(inicial) || !riscoSemanaIsoValida(visualizacao)) throw new Error("semana ISO da configuração é inválida");
  if (visualizacao < inicial) throw new Error("a visualização não pode começar antes do saldo inicial");
  return { saldo_inicial_centavos: saldo, semana_inicial: inicial, semana_visualizacao: visualizacao };
}

function riscoValidarMovimento(m) {
  if (!riscoEhObjetoSimples(m) || riscoTemChavePerigosa(m)) throw new Error("movimento inválido");
  const permitidas = new Set(["id","tipo","ativo","modalidade","quantidade","preco","valor","custo","at","semana"]);
  if (riscoChavesDesconhecidas(m, permitidas)) throw new Error("movimento contém campos não permitidos");
  const tipo = riscoValidarTexto(m.tipo, 30, true);
  if (!["compra", "venda", "deposito", "retirada", "taxa"].includes(tipo)) throw new Error("tipo de movimento inválido");
  const caixa = ["deposito", "retirada", "taxa"].includes(tipo);
  let ativo;
  let modalidade;
  if (caixa) {
    if (m.ativo !== null || m.modalidade !== null) throw new Error("movimento de caixa não pode ter ativo ou modalidade");
    ativo = null;
    modalidade = null;
  } else {
    ativo = riscoValidarTexto(m.ativo, 30, true);
    modalidade = riscoValidarTexto(m.modalidade, 30, true);
    if (modalidade !== "swing_trade") throw new Error("movimento de negociação deve ser Swing Trade");
  }
  const quantidade = riscoValidarInteiro(m.quantidade, 0, 1000000000, true);
  if (caixa && quantidade !== 0) throw new Error("movimento de caixa deve ter quantidade zero");
  const semana = m.semana === undefined || m.semana === null ? null : riscoValidarTexto(m.semana, 8, true);
  if (semana !== null && !riscoSemanaIsoValida(semana)) throw new Error("competência semanal inválida");
  const valor = riscoValidarNumero(m.valor, 0, 1e15, true);
  if (caixa && valor <= 0) throw new Error("movimento de caixa deve ter valor positivo");
  return {
    id: riscoValidarTexto(m.id, 128, true),
    tipo,
    ativo,
    modalidade,
    quantidade,
    preco: riscoValidarNumero(m.preco, 0, 1e12, true),
    valor,
    custo: riscoValidarNumero(m.custo === undefined ? 0 : m.custo, 0, 1e12, true),
    at: riscoValidarDataHora(m.at),
    semana
  };
}

function riscoCentavosDeNumero(valor) {
  if (typeof valor !== "number" || !Number.isFinite(valor)) throw new Error("valor monetário inválido");
  const centavos = Math.round(valor * 100);
  if (!Number.isSafeInteger(centavos)) throw new Error("valor monetário excede o limite seguro");
  return centavos;
}

function riscoFluxoCaixaMovimentosCentavos(movimentos) {
  if (!Array.isArray(movimentos)) throw new Error("movimentações inválidas");
  let total = 0;
  for (const mov of movimentos) {
    const valor = riscoCentavosDeNumero(mov.valor);
    const custo = riscoCentavosDeNumero(mov.custo === undefined ? 0 : mov.custo);
    let delta;
    if (mov.tipo === "compra") delta = -(valor + custo);
    else if (mov.tipo === "venda") delta = valor - custo;
    else if (mov.tipo === "deposito") delta = valor;
    else if (mov.tipo === "retirada" || mov.tipo === "taxa") delta = -valor;
    else throw new Error("tipo de movimento inválido");
    if (!Number.isSafeInteger(delta) || !Number.isSafeInteger(total + delta)) {
      throw new Error("movimentação excede o limite seguro");
    }
    total += delta;
  }
  return total;
}

function riscoValidarBackup(b) {
  if (!riscoEhObjetoSimples(b) || riscoTemChavePerigosa(b)) throw new Error("backup inválido");
  const permitidas = new Set(["schema","saldo_caixa","saldo_disponivel","saldo_inicial_corretora_centavos","percentual_limite","posicoes","movimentos","abertura","painel_semanal","audit","exported_at"]);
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
  const fluxoCentavos = riscoFluxoCaixaMovimentosCentavos(movimentosNorm);
  let saldoInicialCentavos = null;
  if (Object.prototype.hasOwnProperty.call(b, "saldo_inicial_corretora_centavos")) {
    if (b.saldo_inicial_corretora_centavos !== null) {
      saldoInicialCentavos = riscoValidarInteiro(
        b.saldo_inicial_corretora_centavos, 0, RISCO_LIMITE_CENTAVOS, true
      );
    }
  } else if (!(saldoCaixa === 0 && movimentosNorm.length === 0)) {
    // Estado legado sem o campo explícito: tenta inferir o saldo inicial a
    // partir do caixa e dos movimentos. Se a inferência for inválida (negativa
    // ou fora do limite seguro), mantém o saldo inicial como não configurado
    // em vez de bloquear a leitura inteira da página.
    try {
      const caixaCentavos = riscoCentavosDeNumero(saldoCaixa);
      const inferido = caixaCentavos - fluxoCentavos;
      if (Number.isSafeInteger(inferido) && inferido >= 0 &&
          inferido <= RISCO_LIMITE_CENTAVOS &&
          Number.isSafeInteger(inferido + fluxoCentavos) &&
          inferido + fluxoCentavos === caixaCentavos) {
        saldoInicialCentavos = inferido;
      }
    } catch (_) {
      saldoInicialCentavos = null;
    }
  }
  if (saldoInicialCentavos !== null) {
    const caixaEsperado = saldoInicialCentavos + fluxoCentavos;
    if (!Number.isSafeInteger(caixaEsperado) || caixaEsperado !== riscoCentavosDeNumero(saldoCaixa)) {
      throw new Error("saldo de caixa inconsistente com o saldo inicial da corretora e as movimentações");
    }
  }
  return {
    schema: RISCO_SCHEMA,
    saldo_caixa: saldoCaixa,
    saldo_inicial_corretora_centavos: saldoInicialCentavos,
    percentual_limite: percentual,
    posicoes: posicoesNorm,
    movimentos: movimentosNorm,
    abertura: null,
    painel_semanal: riscoValidarPainelSemanal(b.painel_semanal),
    audit: []
  };
}

function riscoEstadoPadrao() {
  return {
    schema: RISCO_SCHEMA,
    saldo_caixa: 0,
    saldo_inicial_corretora_centavos: null,
    percentual_limite: 5,
    posicoes: [],
    movimentos: [],
    abertura: null,
    painel_semanal: null,
    audit: []
  };
}

function riscoAplicarPainelSemanalPadrao(state) {
  if (!state || typeof state !== "object" || Array.isArray(state)) return false;
  if (state.painel_semanal) return false;
  state.painel_semanal = {
    saldo_inicial_centavos: RISCO_PAINEL_SEMANAL_PADRAO.saldo_inicial_centavos,
    semana_inicial: RISCO_PAINEL_SEMANAL_PADRAO.semana_inicial,
    semana_visualizacao: RISCO_PAINEL_SEMANAL_PADRAO.semana_visualizacao
  };
  return true;
}

function riscoExportarEstado() {
  return JSON.parse(JSON.stringify(riscoState));
}

function riscoAplicarEstadoRemoto(valor) {
  const novoEstado = valor === null || valor === undefined
    ? riscoEstadoPadrao()
    : riscoValidarBackup(valor);
  riscoState = novoEstado;
  riscoDadosInvalidos = false;
  return riscoExportarEstado();
}

function riscoImportar(obj) {
  const novoEstado = riscoValidarBackup(obj);
  riscoState = novoEstado;
  riscoDadosInvalidos = false;
  return riscoExportarEstado();
}

function riscoFiscalResultadoVazio(erro) {
  return {
    ok: false, completo: false,
    resultado: 0, quantidade: 0,
    resultado_day_trade: 0, resultado_swing_trade: 0, resultado_total: 0,
    quantidade_day_trade: 0, quantidade_swing_trade: 0, quantidade_total: 0,
    erro: erro || "Notas fiscais ainda nao foram carregadas do Supabase.",
    ausente: false,
    semanas_centavos: {},
    semanas_day_trade_centavos: {},
    semanas_swing_trade_centavos: {},
    notas_vigentes: [],
    semanas_fator_lucro: {},
    fator_lucro_ok: false,
    fator_lucro_erro: "Operacoes individuais ainda nao foram carregadas."
  };
}

let riscoFiscalDados = riscoFiscalResultadoVazio();

function riscoTotalLiquidoCentavos(valor) {
  if (typeof valor !== "string" && typeof valor !== "number") {
    throw new Error("total_net ausente ou invalido");
  }
  const texto = String(valor).trim();
  const match = texto.match(/^(-?)(0|[1-9]\d*)(?:\.(\d{1,2}))?$/);
  if (!match) throw new Error("total_net nao representa valor monetario com ate duas casas");
  const inteiro = BigInt(match[2]);
  const fracao = BigInt((match[3] || "").padEnd(2, "0"));
  const centavos = inteiro * 100n + fracao;
  const assinado = match[1] === "-" ? -centavos : centavos;
  if (assinado > BigInt(Number.MAX_SAFE_INTEGER) ||
      assinado < BigInt(Number.MIN_SAFE_INTEGER)) {
    throw new Error("total_net excede o limite monetario seguro");
  }
  return Number(assinado);
}

function riscoDefinirNotasFiscaisBanco(linhas) {
  const falhar = function (mensagem) {
    riscoFiscalDados = riscoFiscalResultadoVazio(mensagem);
    return riscoFiscalDados;
  };
  try {
    if (!Array.isArray(linhas) || linhas.length >= 5000) {
      return falhar("Lista de notas ausente, invalida ou truncada; calculo parcial bloqueado.");
    }
    const porId = new Map();
    const porLinhagem = new Map();
    const filhos = new Map();
    for (const nota of linhas) {
      if (!riscoEhObjetoSimples(nota) || riscoTemChavePerigosa(nota) ||
          typeof nota.id !== "string" || nota.id.trim() === "" ||
          typeof nota.note_lineage_id !== "string" || nota.note_lineage_id.trim() === "" ||
          !Number.isSafeInteger(nota.version) || nota.version < 1 ||
          !["lancada", "substituida"].includes(nota.status) ||
          typeof nota.mode !== "string") {
        return falhar("Metadados de versao/linhagem de nota invalidos.");
      }
      if (porId.has(nota.id)) return falhar("A consulta retornou uma nota duplicada.");
      if (nota.supersedes_id !== null &&
          (typeof nota.supersedes_id !== "string" || nota.supersedes_id.trim() === "")) {
        return falhar("Referencia de substituicao invalida.");
      }
      if (nota.supersedes_id === null && (nota.version !== 1 || nota.note_lineage_id !== nota.id)) {
        return falhar("Nota raiz diverge da versao ou linhagem canonica.");
      }
      porId.set(nota.id, nota);
      if (!porLinhagem.has(nota.note_lineage_id)) porLinhagem.set(nota.note_lineage_id, []);
      porLinhagem.get(nota.note_lineage_id).push(nota);
      if (nota.supersedes_id !== null) {
        filhos.set(nota.supersedes_id, (filhos.get(nota.supersedes_id) || 0) + 1);
      }
    }

    const vigentes = [];
    for (const grupo of porLinhagem.values()) {
      const versoes = new Set();
      for (const nota of grupo) {
        if (versoes.has(nota.version)) return falhar("Linhagem contem versoes duplicadas.");
        versoes.add(nota.version);
        if (nota.supersedes_id !== null) {
          const anterior = porId.get(nota.supersedes_id);
          if (!anterior || anterior.note_lineage_id !== nota.note_lineage_id ||
              anterior.version + 1 !== nota.version || anterior.status !== "substituida") {
            return falhar("Cadeia de substituicao incompleta ou inconsistente.");
          }
        }
        if (nota.status === "substituida" && (filhos.get(nota.id) || 0) !== 1) {
          return falhar("Nota substituida sem uma unica sucessora.");
        }
        if (nota.status === "lancada" && (filhos.get(nota.id) || 0) !== 0) {
          return falhar("Nota vigente possui sucessora; cadeia inconsistente.");
        }
      }
      const atuais = grupo.filter(n => n.status === "lancada");
      if (atuais.length !== 1) return falhar("Linhagem sem exatamente uma versao vigente.");
      const maiorVersao = Math.max.apply(null, grupo.map(n => n.version));
      if (atuais[0].version !== maiorVersao) return falhar("Versao vigente nao e a ultima da linhagem.");
      vigentes.push(atuais[0]);
    }

    const resultado = riscoFiscalResultadoVazio(null);
    let somaDayTradeCentavos = 0;
    let somaSwingTradeCentavos = 0;
    let qtdDayTrade = 0;
    let qtdSwingTrade = 0;
    for (const nota of vigentes) {
      const dayTrade = nota.mode === "day_trade_futuros";
      const swingTrade = nota.mode === "acoes_a_vista";
      if (!dayTrade && !swingTrade) continue;
      const centavos = riscoTotalLiquidoCentavos(nota.total_net);
      const semana = riscoSemanaIsoDaData(nota.trade_date);
      if (!semana) return falhar("trade_date invalida em nota fiscal vigente.");
      if (dayTrade) {
        somaDayTradeCentavos += centavos;
        qtdDayTrade++;
        resultado.semanas_day_trade_centavos[semana] =
          (resultado.semanas_day_trade_centavos[semana] || 0) + centavos;
      } else {
        somaSwingTradeCentavos += centavos;
        qtdSwingTrade++;
        resultado.semanas_swing_trade_centavos[semana] =
          (resultado.semanas_swing_trade_centavos[semana] || 0) + centavos;
      }
      resultado.semanas_centavos[semana] =
        (resultado.semanas_centavos[semana] || 0) + centavos;
      if (![somaDayTradeCentavos, somaSwingTradeCentavos,
            resultado.semanas_centavos[semana],
            resultado.semanas_day_trade_centavos[semana] || 0,
            resultado.semanas_swing_trade_centavos[semana] || 0].every(Number.isSafeInteger) ||
          !Number.isSafeInteger(somaDayTradeCentavos + somaSwingTradeCentavos)) {
        return falhar("Soma dos resultados das notas excede o limite seguro.");
      }
    }

    resultado.ok = true;
    resultado.completo = true;
    resultado.erro = null;
    resultado.ausente = vigentes.length === 0;
    resultado.resultado = somaDayTradeCentavos / 100;
    resultado.quantidade = qtdDayTrade;
    resultado.resultado_day_trade = somaDayTradeCentavos / 100;
    resultado.resultado_swing_trade = somaSwingTradeCentavos / 100;
    resultado.resultado_total = (somaDayTradeCentavos + somaSwingTradeCentavos) / 100;
    resultado.quantidade_day_trade = qtdDayTrade;
    resultado.quantidade_swing_trade = qtdSwingTrade;
    resultado.quantidade_total = qtdDayTrade + qtdSwingTrade;
    resultado.notas_vigentes = vigentes
      .filter(n => n.mode === "day_trade_futuros" || n.mode === "acoes_a_vista")
      .map(n => ({
        id: n.id,
        mode: n.mode,
        trade_date: n.trade_date,
        total_net: n.total_net,
        total_costs: n.total_costs,
        irrf: n.irrf,
        irrf_day_trade: n.irrf_day_trade,
        total_purchases: n.total_purchases,
        total_sales: n.total_sales,
        created_at: n.created_at || null
      }));
    riscoFiscalDados = resultado;
    return riscoFiscalDados;
  } catch (e) {
    return falhar((e && e.message) ? e.message : "Falha na validacao das notas do Supabase.");
  }
}

function riscoFatorLucroBucket(map, semana) {
  if (!map.has(semana)) {
    map.set(semana, {
      ganhos_centavos: 0,
      perdas_centavos: 0,
      quantidade_trades: 0,
      completo: true,
      motivo: null
    });
  }
  return map.get(semana);
}

function riscoFatorLucroMarcarIncompleto(map, semana, motivo) {
  const bucket = riscoFatorLucroBucket(map, semana);
  bucket.completo = false;
  bucket.motivo = bucket.motivo || motivo || "Operacoes individuais incompletas.";
}

function riscoFatorLucroAdicionar(map, semana, resultadoCentavos) {
  if (!Number.isSafeInteger(resultadoCentavos)) {
    throw new Error("Resultado individual excede o limite seguro.");
  }
  const bucket = riscoFatorLucroBucket(map, semana);
  bucket.quantidade_trades++;
  if (resultadoCentavos > 0) bucket.ganhos_centavos += resultadoCentavos;
  else if (resultadoCentavos < 0) bucket.perdas_centavos += Math.abs(resultadoCentavos);
  if (!Number.isSafeInteger(bucket.ganhos_centavos) ||
      !Number.isSafeInteger(bucket.perdas_centavos) ||
      !Number.isSafeInteger(bucket.quantidade_trades)) {
    throw new Error("Acumulado semanal do fator de lucro excede o limite seguro.");
  }
}

function riscoDefinirTradesFiscaisBanco(linhas) {
  const dados = riscoFiscalDados;
  const falhar = function (mensagem) {
    dados.fator_lucro_ok = false;
    dados.fator_lucro_erro = mensagem || "Nao foi possivel validar as operacoes individuais.";
    dados.semanas_fator_lucro = {};
    return { ok: false, erro: dados.fator_lucro_erro };
  };
  try {
    if (!dados || dados.completo !== true || !Array.isArray(dados.notas_vigentes)) {
      return falhar("Notas fiscais vigentes indisponiveis para conciliar as operacoes.");
    }
    if (!Array.isArray(linhas) || linhas.length >= 5000) {
      return falhar("Lista de operacoes ausente, invalida ou truncada; fator de lucro bloqueado.");
    }

    const notasPorId = new Map(dados.notas_vigentes.map(n => [n.id, n]));
    const linhasPorNota = new Map();
    const idsTrades = new Set();
    for (const linha of linhas) {
      if (!riscoEhObjetoSimples(linha) || riscoTemChavePerigosa(linha)) {
        return falhar("A consulta de operacoes retornou uma linha invalida.");
      }
      if (typeof linha.note_id !== "string" || !notasPorId.has(linha.note_id)) continue;
      if (typeof linha.id !== "string" || linha.id.trim() === "" || idsTrades.has(linha.id) ||
          typeof linha.account_id !== "string" || linha.account_id.trim() === "" ||
          typeof linha.instrument_id !== "string" || linha.instrument_id.trim() === "" ||
          !Number.isSafeInteger(linha.line_number) || linha.line_number < 1 ||
          !["compra", "venda"].includes(linha.side) ||
          !["D", "C"].includes(linha.direction)) {
        return falhar("Metadados de uma operacao vinculada a nota vigente sao invalidos.");
      }
      const quantidade = Number(linha.quantity);
      const preco = Number(linha.price);
      if (!Number.isFinite(quantidade) || quantidade <= 0 ||
          !Number.isFinite(preco) || preco <= 0) {
        return falhar("Quantidade ou preco invalido em operacao vigente.");
      }
      const brutoCentavos = riscoTotalLiquidoCentavos(linha.gross_value);
      if (brutoCentavos <= 0) return falhar("Valor bruto invalido em operacao vigente.");
      if (linha.executed_at !== null && linha.executed_at !== undefined &&
          (typeof linha.executed_at !== "string" || Number.isNaN(Date.parse(linha.executed_at)))) {
        return falhar("Horario de execucao invalido em operacao vigente.");
      }
      idsTrades.add(linha.id);
      if (!linhasPorNota.has(linha.note_id)) linhasPorNota.set(linha.note_id, []);
      linhasPorNota.get(linha.note_id).push({
        id: linha.id,
        note_id: linha.note_id,
        account_id: linha.account_id,
        instrument_id: linha.instrument_id,
        side: linha.side,
        direction: linha.direction,
        quantity: quantidade,
        price: preco,
        gross_centavos: brutoCentavos,
        executed_at: linha.executed_at || null,
        line_number: linha.line_number
      });
    }

    const semanas = new Map();
    const linhasVista = [];
    for (const nota of dados.notas_vigentes) {
      const semana = riscoSemanaIsoDaData(nota.trade_date);
      if (!semana) return falhar("Data invalida em nota vigente durante o calculo do fator de lucro.");
      const ops = linhasPorNota.get(nota.id) || [];
      const irrfCentavos = nota.irrf === null || nota.irrf === undefined
        ? 0 : riscoTotalLiquidoCentavos(nota.irrf);
      const irrfDayTradeCentavos = nota.irrf_day_trade === null || nota.irrf_day_trade === undefined
        ? 0 : riscoTotalLiquidoCentavos(nota.irrf_day_trade);
      const brutoEsperado = riscoTotalLiquidoCentavos(nota.total_net) +
        riscoTotalLiquidoCentavos(nota.total_costs) +
        irrfCentavos + irrfDayTradeCentavos;
      if (!Number.isSafeInteger(brutoEsperado)) {
        riscoFatorLucroMarcarIncompleto(semanas, semana, "Totais da nota excedem o limite seguro.");
        continue;
      }
      if (!ops.length) {
        const temTotalOperacional = nota.mode === "day_trade_futuros"
          ? brutoEsperado !== 0
          : (riscoTotalLiquidoCentavos(nota.total_purchases) !== 0 ||
             riscoTotalLiquidoCentavos(nota.total_sales) !== 0);
        if (temTotalOperacional) {
          riscoFatorLucroMarcarIncompleto(semanas, semana, "Nota vigente sem linhas individuais de operacao.");
        }
        continue;
      }

      if (nota.mode === "day_trade_futuros") {
        const grupos = new Map();
        let brutoAssinadoNota = 0;
        for (const op of ops) {
          const chave = op.account_id + "|" + op.instrument_id;
          if (!grupos.has(chave)) grupos.set(chave, {
            compras: 0, vendas: 0, resultado_centavos: 0
          });
          const grupo = grupos.get(chave);
          if (op.side === "compra") grupo.compras += op.quantity;
          else grupo.vendas += op.quantity;
          const sinal = op.direction === "C" ? 1 : -1;
          const assinado = op.gross_centavos * sinal;
          grupo.resultado_centavos += assinado;
          brutoAssinadoNota += assinado;
        }
        let gruposValidos = true;
        for (const grupo of grupos.values()) {
          if (!Number.isSafeInteger(grupo.resultado_centavos) ||
              Math.abs(grupo.compras - grupo.vendas) > 0.000001) {
            gruposValidos = false;
            break;
          }
        }
        if (!Number.isSafeInteger(brutoAssinadoNota) || brutoAssinadoNota !== brutoEsperado) {
          gruposValidos = false;
        }
        if (!gruposValidos) {
          riscoFatorLucroMarcarIncompleto(semanas, semana,
            "Nota Day Trade/Futuros com operacoes nao conciliadas por ativo.");
          continue;
        }
        for (const grupo of grupos.values()) {
          riscoFatorLucroAdicionar(semanas, semana, grupo.resultado_centavos);
        }
      } else if (nota.mode === "acoes_a_vista") {
        let comprasCentavos = 0;
        let vendasCentavos = 0;
        let brutoAssinadoNota = 0;
        let linhasValidas = true;
        for (const op of ops) {
          const brutoCalculado = Math.round(op.quantity * op.price * 100);
          if (!Number.isSafeInteger(brutoCalculado) ||
              Math.abs(brutoCalculado - op.gross_centavos) > 1 ||
              (op.side === "compra" && op.direction !== "D") ||
              (op.side === "venda" && op.direction !== "C")) {
            linhasValidas = false;
            break;
          }
          if (op.side === "compra") comprasCentavos += op.gross_centavos;
          else vendasCentavos += op.gross_centavos;
          brutoAssinadoNota += op.side === "venda" ? op.gross_centavos : -op.gross_centavos;
        }
        const comprasNota = riscoTotalLiquidoCentavos(nota.total_purchases);
        const vendasNota = riscoTotalLiquidoCentavos(nota.total_sales);
        if (!linhasValidas || ![comprasCentavos, vendasCentavos, brutoAssinadoNota].every(Number.isSafeInteger) ||
            comprasCentavos !== comprasNota || vendasCentavos !== vendasNota ||
            brutoAssinadoNota !== brutoEsperado) {
          riscoFatorLucroMarcarIncompleto(semanas, semana,
            "Nota A Vista com linhas individuais divergentes dos totais.");
          continue;
        }
        for (const op of ops) {
          linhasVista.push({
            ...op,
            semana,
            trade_date: nota.trade_date,
            created_at: nota.created_at
          });
        }
      }
    }

    const semTimestampPorDia = new Map();
    for (const op of linhasVista) {
      if (op.executed_at) continue;
      const chave = op.trade_date + "|" + op.account_id + "|" + op.instrument_id;
      if (!semTimestampPorDia.has(chave)) semTimestampPorDia.set(chave, new Set());
      semTimestampPorDia.get(chave).add(op.note_id);
    }
    for (const [chave, ids] of semTimestampPorDia.entries()) {
      if (ids.size > 1) {
        const data = chave.split("|")[0];
        const semana = riscoSemanaIsoDaData(data);
        riscoFatorLucroMarcarIncompleto(semanas, semana,
          "Notas A Vista do mesmo dia/ativo sem horario de execucao nao permitem ordenar com seguranca.");
      }
    }

    linhasVista.sort((a, b) => {
      if (a.trade_date !== b.trade_date) return a.trade_date < b.trade_date ? -1 : 1;
      const ta = a.executed_at ? Date.parse(a.executed_at) :
        (a.created_at && !Number.isNaN(Date.parse(a.created_at)) ? Date.parse(a.created_at) : 0);
      const tb = b.executed_at ? Date.parse(b.executed_at) :
        (b.created_at && !Number.isNaN(Date.parse(b.created_at)) ? Date.parse(b.created_at) : 0);
      if (ta !== tb) return ta - tb;
      if (a.note_id !== b.note_id) return a.note_id < b.note_id ? -1 : 1;
      return a.line_number - b.line_number;
    });

    const lotes = new Map();
    for (const op of linhasVista) {
      const chave = op.account_id + "|" + op.instrument_id;
      if (!lotes.has(chave)) lotes.set(chave, []);
      const fila = lotes.get(chave);
      if (op.side === "compra") {
        fila.push({ quantidade: op.quantity, preco: op.price });
        continue;
      }
      let restante = op.quantity;
      let resultadoOperacao = 0;
      while (restante > 0.000001 && fila.length) {
        const lote = fila[0];
        const quantidadeCasada = Math.min(restante, lote.quantidade);
        const pnl = Math.round((op.price - lote.preco) * quantidadeCasada * 100);
        if (!Number.isSafeInteger(pnl) || !Number.isSafeInteger(resultadoOperacao + pnl)) {
          return falhar("Resultado de operacao A Vista excede o limite seguro.");
        }
        resultadoOperacao += pnl;
        restante -= quantidadeCasada;
        lote.quantidade -= quantidadeCasada;
        if (lote.quantidade <= 0.000001) fila.shift();
      }
      if (restante > 0.000001) {
        riscoFatorLucroMarcarIncompleto(semanas, op.semana,
          "Venda A Vista sem compras anteriores suficientes para apurar o resultado.");
      } else {
        riscoFatorLucroAdicionar(semanas, op.semana, resultadoOperacao);
      }
    }

    const mapaFinal = {};
    for (const [semana, bucket] of semanas.entries()) {
      mapaFinal[semana] = bucket;
    }
    dados.semanas_fator_lucro = mapaFinal;
    dados.fator_lucro_ok = true;
    dados.fator_lucro_erro = null;
    return { ok: true, semanas: mapaFinal };
  } catch (e) {
    return falhar((e && e.message) ? e.message : "Falha ao calcular o fator de lucro.");
  }
}

function riscoFatorLucroResumo(fiscalInfo, chavesSemanas) {
  const mapa = fiscalInfo && fiscalInfo.semanas_fator_lucro;
  const completo = !!(fiscalInfo && fiscalInfo.fator_lucro_ok === true && mapa && typeof mapa === "object");
  let ganhos = 0;
  let perdas = 0;
  let quantidade = 0;
  let semanasComDados = 0;
  let semErro = completo;
  for (const chave of chavesSemanas) {
    const bucket = mapa && mapa[chave];
    if (!bucket) continue;
    semanasComDados++;
    if (bucket.completo !== true) semErro = false;
    ganhos += bucket.ganhos_centavos;
    perdas += bucket.perdas_centavos;
    quantidade += bucket.quantidade_trades;
    if (![ganhos, perdas, quantidade].every(Number.isSafeInteger)) semErro = false;
  }
  return {
    ganhos_centavos: ganhos,
    perdas_centavos: perdas,
    quantidade_trades: quantidade,
    completo: semErro,
    valor: !semErro || (ganhos === 0 && perdas === 0)
      ? null
      : (perdas === 0 ? Infinity : ganhos / perdas)
  };
}

function riscoLerDadosFiscais() { return riscoFiscalDados; }
function riscoLerFiscal() { return riscoFiscalDados; }
function riscoResultadoDayTrade() { return riscoLerDadosFiscais().resultado_day_trade; }
function riscoResultadoSwingTrade() { return riscoLerDadosFiscais().resultado_swing_trade; }
function riscoResultadoNotasTotal() { return riscoLerDadosFiscais().resultado_total; }
function riscoFiscalCompleto() { return riscoLerDadosFiscais().completo; }
function riscoQuantidadeNotasDayTrade() { return riscoLerDadosFiscais().quantidade_day_trade; }
function riscoQuantidadeNotasSwingTrade() { return riscoLerDadosFiscais().quantidade_swing_trade; }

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
  const saldoInicialCampo = state ? state.saldo_inicial_corretora_centavos : null;
  const saldoInicialConfigurado = Number.isSafeInteger(saldoInicialCampo) && saldoInicialCampo >= 0;
  const posicoes = (state && Array.isArray(state.posicoes)) ? state.posicoes : [];
  let vmCentavos = 0;
  let posicoesCompletas = true;
  const posicoesSemCotacao = [];
  for (const p of posicoes) {
    const q = (typeof p.quantidade === "number" && Number.isFinite(p.quantidade)) ? p.quantidade : 0;
    const c = (typeof p.cotacao === "number" && Number.isFinite(p.cotacao) && p.cotacao > 0) ? p.cotacao : null;
    if (c === null && q > 0) {
      posicoesCompletas = false;
      posicoesSemCotacao.push((p.ativo || "?") + " (" + (p.modalidade || "?") + ")");
    } else if (c !== null && q !== 0) {
      const valorCentavos = Math.round(q * c * 100);
      if (!Number.isSafeInteger(valorCentavos) || !Number.isSafeInteger(vmCentavos + valorCentavos)) {
        posicoesCompletas = false;
        posicoesSemCotacao.push((p.ativo || "?") + " (limite seguro excedido)");
      } else {
        vmCentavos += valorCentavos;
      }
    }
  }
  const fiscal = riscoLerDadosFiscais();
  const fiscalCompleto = !!(fiscal && fiscal.completo === true);
  const dayTradeCentavos = fiscalCompleto && typeof fiscal.resultado_day_trade === "number" &&
    Number.isFinite(fiscal.resultado_day_trade) ? Math.round(fiscal.resultado_day_trade * 100) : 0;
  const swingNotasCentavos = fiscalCompleto && typeof fiscal.resultado_swing_trade === "number" &&
    Number.isFinite(fiscal.resultado_swing_trade) ? Math.round(fiscal.resultado_swing_trade * 100) : 0;
  const movimentos = state && Array.isArray(state.movimentos) ? state.movimentos : [];
  const existeOperacaoSwingNoRisco = posicoes.some(p =>
    p && typeof p.quantidade === "number" && p.quantidade > 0
  ) || movimentos.some(m => m && (m.tipo === "compra" || m.tipo === "venda"));
  const resultadoSwingNotasIncluido = fiscalCompleto &&
    Number(fiscal.quantidade_swing_trade) > 0 && !existeOperacaoSwingNoRisco;
  const resultadoSwingNotasAplicadoCentavos = resultadoSwingNotasIncluido ? swingNotasCentavos : 0;
  let caixaCentavos = 0;
  let fluxoCentavos = 0;
  let consistente = true;
  let erroSaldo = null;
  try {
    caixaCentavos = riscoCentavosDeNumero(saldoCaixa);
    fluxoCentavos = riscoFluxoCaixaMovimentosCentavos(
      state && Array.isArray(state.movimentos) ? state.movimentos : []
    );
    if (saldoInicialConfigurado) {
      const caixaEsperado = saldoInicialCampo + fluxoCentavos;
      if (!Number.isSafeInteger(caixaEsperado) || caixaEsperado !== caixaCentavos) {
        consistente = false;
        erroSaldo = "Saldo de caixa inconsistente com o saldo inicial da corretora e as movimentações.";
      }
    }
  } catch (e) {
    consistente = false;
    erroSaldo = e && e.message ? e.message : "Saldo ou movimentações inválidos.";
  }
  let totalCentavos = null;
  if (saldoInicialConfigurado && consistente) {
    const calculado = saldoInicialCampo + fluxoCentavos + vmCentavos +
      dayTradeCentavos + resultadoSwingNotasAplicadoCentavos;
    if (Number.isSafeInteger(calculado)) totalCentavos = calculado;
    else {
      consistente = false;
      erroSaldo = "Saldo disponível excede o limite seguro.";
    }
  }
  const completo = saldoInicialConfigurado && consistente && totalCentavos !== null &&
    posicoesCompletas && fiscalCompleto;
  const valorParcial = totalCentavos === null ? null : totalCentavos / 100;
  const valor = completo ? valorParcial : null;
  return {
    valor: valor,
    valorParcial: valorParcial,
    completo: completo,
    saldoCaixa: saldoCaixa,
    saldoInicialConfigurado: saldoInicialConfigurado,
    saldoInicialCentavos: saldoInicialConfigurado ? saldoInicialCampo : null,
    saldoCaixaCentavos: caixaCentavos,
    movimentacoesSwingCentavos: fluxoCentavos,
    valorMercado: vmCentavos / 100,
    valorMercadoCentavos: vmCentavos,
    resultadoDayTrade: dayTradeCentavos / 100,
    resultadoDayTradeCentavos: dayTradeCentavos,
    resultadoSwingNotas: swingNotasCentavos / 100,
    resultadoSwingNotasCentavos: swingNotasCentavos,
    resultadoSwingNotasIncluido: resultadoSwingNotasIncluido,
    resultadoSwingNotasAplicadoCentavos: resultadoSwingNotasAplicadoCentavos,
    posicoesSemCotacao: posicoesSemCotacao,
    motivoIncompleto: !saldoInicialConfigurado ? "saldo_inicial_nao_configurado" :
      (!consistente || totalCentavos === null) ? "saldo_inconsistente" :
      !posicoesCompletas ? "posicao_sem_cotacao" :
      !fiscalCompleto ? "notas_incompletas" : null,
    erro: erroSaldo,
    fiscal: fiscal
  };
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
  const limite = sd.completo && sd.valor !== null && Number.isFinite(sd.valor * percentual / 100)
    ? sd.valor * percentual / 100
    : null;
  return {
    limite: limite,
    percentual: percentual,
    somaRiscosEfetivos: somaRiscosEfetivos,
    incompleto: incompleto,
    detalhes: detalhes,
    quantidadePosicoes: abertas.length,
    saldoDisponivel: sd.completo ? sd.valor : null,
    saldoCompleto: sd.completo
  };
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

function riscoValorEmCentavos(valor) {
  if (typeof valor !== "number" || !Number.isFinite(valor) || valor < 0 ||
      Math.abs(valor * 100 - Math.round(valor * 100)) > 1e-7) {
    throw new Error("valor monetário inválido");
  }
  const centavos = Math.round(valor * 100);
  if (!Number.isSafeInteger(centavos)) throw new Error("valor monetário excede o limite seguro");
  return centavos;
}

function riscoDefinirPainelSemanal(state, saldoInicial, semanaInicial) {
  const valor = typeof saldoInicial === "string" ? riscoParseValorMonetario(saldoInicial) : saldoInicial;
  const centavos = riscoValorEmCentavos(valor);
  if (centavos > RISCO_LIMITE_CENTAVOS) throw new Error("Saldo inicial do demonstrativo excede o limite permitido.");
  if (!riscoSemanaIsoValida(semanaInicial)) throw new Error("Informe uma semana ISO válida (AAAA-Wnn).");
  state.painel_semanal = {
    saldo_inicial_centavos: centavos,
    semana_inicial: semanaInicial,
    semana_visualizacao: semanaInicial
  };
  return state.painel_semanal;
}

function riscoDefinirSemanaVisualizacao(state, semana) {
  if (!state.painel_semanal) throw new Error("Configure primeiro o saldo inicial do painel semanal.");
  if (!riscoSemanaIsoValida(semana)) throw new Error("Informe uma semana ISO válida (AAAA-Wnn).");
  if (semana < state.painel_semanal.semana_inicial) {
    throw new Error("A visualização não pode começar antes da semana do saldo inicial.");
  }
  state.painel_semanal.semana_visualizacao = semana;
  return semana;
}

function riscoSemanaMovimento(movimento) {
  if (movimento && typeof movimento.semana === "string" && riscoSemanaIsoValida(movimento.semana)) {
    return movimento.semana;
  }
  const instante = movimento && typeof movimento.at === "string" ? new Date(movimento.at) : null;
  if (!instante || Number.isNaN(instante.getTime())) return null;
  const dataLocal = instante.getFullYear() + "-" +
    String(instante.getMonth() + 1).padStart(2, "0") + "-" +
    String(instante.getDate()).padStart(2, "0");
  return riscoSemanaIsoDaData(dataLocal);
}

function riscoFluxoSemanalCentavos(state, fiscalInfo, semana) {
  const resultadoDayTrade = (fiscalInfo && fiscalInfo.semanas_day_trade_centavos &&
    fiscalInfo.semanas_day_trade_centavos[semana]) || 0;
  const resultadoSwingTrade = (fiscalInfo && fiscalInfo.semanas_swing_trade_centavos &&
    fiscalInfo.semanas_swing_trade_centavos[semana]) || 0;
  const resultado = (fiscalInfo && fiscalInfo.semanas_centavos &&
    fiscalInfo.semanas_centavos[semana] !== undefined)
    ? fiscalInfo.semanas_centavos[semana]
    : resultadoDayTrade + resultadoSwingTrade;
  let retirada = 0;
  let taxa = 0;
  let deposito = 0;
  for (const mov of (state && Array.isArray(state.movimentos) ? state.movimentos : [])) {
    if (!["retirada", "taxa", "deposito"].includes(mov.tipo) ||
        riscoSemanaMovimento(mov) !== semana) continue;
    const centavos = riscoValorEmCentavos(mov.valor);
    if (mov.tipo === "retirada") retirada += centavos;
    else if (mov.tipo === "taxa") taxa += centavos;
    else if (mov.tipo === "deposito") deposito += centavos;
  }
  if (![resultado, resultadoDayTrade, resultadoSwingTrade, retirada, taxa, deposito].every(Number.isSafeInteger)) {
    throw new Error("movimentação semanal excede o limite seguro");
  }
  return {
    resultado,
    resultado_day_trade: resultadoDayTrade,
    resultado_swing_trade: resultadoSwingTrade,
    retirada, taxa, deposito
  };
}

function riscoCalcularPainelSemanal(state, fiscalInfo, semanaVisualizacao, semanaFinal) {
  const config = state && state.painel_semanal;
  if (!config) return { ok: false, erro: "Configure o saldo inicial e a primeira semana do demonstrativo." };
  if (!fiscalInfo || fiscalInfo.completo !== true) {
    return { ok: false, erro: (fiscalInfo && fiscalInfo.erro) || "Não foi possível ler as notas fiscais da conta autenticada." };
  }
  const inicio = semanaVisualizacao || config.semana_visualizacao || config.semana_inicial;
  if (!riscoSemanaIsoValida(inicio) || inicio < config.semana_inicial) {
    return { ok: false, erro: "A semana selecionada é inválida ou anterior ao saldo inicial." };
  }
  let fim = (semanaFinal === undefined || semanaFinal === null) ? riscoSemanaIsoAtual() : semanaFinal;
  if (!riscoSemanaIsoValida(fim)) {
    return { ok: false, erro: "A semana final do demonstrativo é inválida." };
  }
  if (fim < inicio) fim = inicio;

  let saldo = config.saldo_inicial_centavos;
  let semana = config.semana_inicial;
  let passos = 0;
  while (semana < inicio) {
    if (++passos > 520) return { ok: false, erro: "O período selecionado excede o limite de dez anos do demonstrativo." };
    const fluxo = riscoFluxoSemanalCentavos(state, fiscalInfo, semana);
    saldo += fluxo.resultado - fluxo.retirada - fluxo.taxa + fluxo.deposito;
    if (!Number.isSafeInteger(saldo)) return { ok: false, erro: "Saldo semanal excede o limite seguro." };
    semana = riscoSomarSemanasIso(semana, 1);
  }

  const semanas = [];
  let totalResultado = 0;
  let totalResultadoDayTrade = 0;
  let totalResultadoSwingTrade = 0;
  let totalRetirada = 0;
  let totalTaxa = 0;
  let totalDeposito = 0;
  let chave = inicio;
  while (chave <= fim) {
    if (++passos > 520) return { ok: false, erro: "O período selecionado excede o limite de dez anos do demonstrativo." };
    const fluxo = riscoFluxoSemanalCentavos(state, fiscalInfo, chave);
    const inicial = saldo;
    saldo = inicial + fluxo.resultado - fluxo.retirada - fluxo.taxa + fluxo.deposito;
    if (!Number.isSafeInteger(saldo)) return { ok: false, erro: "Saldo semanal excede o limite seguro." };
    // Alcançado mede o resultado do período sem distorção por retiradas ou aportes.
    const saldoAjustado = saldo + fluxo.retirada - fluxo.deposito;
    if (!Number.isSafeInteger(saldoAjustado)) {
      return { ok: false, erro: "Saldo ajustado semanal excede o limite seguro." };
    }
    semanas.push({
      chave,
      semana: Number(chave.slice(6, 8)),
      ano: Number(chave.slice(0, 4)),
      inicial_centavos: inicial,
      resultado_centavos: fluxo.resultado,
      resultado_day_trade_centavos: fluxo.resultado_day_trade,
      resultado_swing_trade_centavos: fluxo.resultado_swing_trade,
      retirada_centavos: fluxo.retirada,
      taxa_centavos: fluxo.taxa,
      deposito_centavos: fluxo.deposito,
      saldo_centavos: saldo,
      alcancado_percentual: inicial > 0 ? ((saldoAjustado / inicial) - 1) * 100 : null,
      fator_lucro: riscoFatorLucroResumo(fiscalInfo, [chave])
    });
    totalResultado += fluxo.resultado;
    totalResultadoDayTrade += fluxo.resultado_day_trade;
    totalResultadoSwingTrade += fluxo.resultado_swing_trade;
    totalRetirada += fluxo.retirada;
    totalTaxa += fluxo.taxa;
    totalDeposito += fluxo.deposito;
    chave = riscoSomarSemanasIso(chave, 1);
  }
  const primeira = semanas[0];
  const ultima = semanas[semanas.length - 1];
  const inicialGeral = primeira.inicial_centavos;
  const finalGeral = ultima.saldo_centavos;
  const saldoAjustadoGeral = finalGeral + totalRetirada - totalDeposito;
  if (!Number.isSafeInteger(saldoAjustadoGeral)) {
    return { ok: false, erro: "Saldo ajustado geral excede o limite seguro." };
  }
  return {
    ok: true,
    semanas,
    geral: {
      inicial_centavos: inicialGeral,
      resultado_centavos: totalResultado,
      resultado_day_trade_centavos: totalResultadoDayTrade,
      resultado_swing_trade_centavos: totalResultadoSwingTrade,
      retirada_centavos: totalRetirada,
      taxa_centavos: totalTaxa,
      deposito_centavos: totalDeposito,
      saldo_centavos: finalGeral,
      alcancado_percentual: inicialGeral > 0 ? ((saldoAjustadoGeral / inicialGeral) - 1) * 100 : null,
      fator_lucro: riscoFatorLucroResumo(fiscalInfo, semanas.map(w => w.chave))
    }
  };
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
  if (!saldoDisp.saldoInicialConfigurado) {
    throw new Error("Configure o saldo inicial da corretora antes de comprar.");
  }
  if (!saldoDisp.completo || saldoDisp.valor === null) {
    throw new Error("Saldo disponível incompleto: " + (saldoDisp.erro || "dados insuficientes para calcular o saldo."));
  }
  if (total > saldoDisp.valor + 1e-9) throw new Error("saldo insuficiente");
  let valorCentavos;
  let custoCentavos;
  try {
    valorCentavos = riscoValorEmCentavos(valor);
    riscoValorEmCentavos(preco);
    custoCentavos = riscoValorEmCentavos(custo);
  } catch (_) {
    throw new Error("preço e custo devem ter no máximo duas casas decimais");
  }
  const totalCentavos = valorCentavos + custoCentavos;
  const caixaCentavos = riscoCentavosDeNumero(state.saldo_caixa);
  if (!Number.isSafeInteger(totalCentavos) || !Number.isSafeInteger(caixaCentavos - totalCentavos) ||
      caixaCentavos - totalCentavos < 0) throw new Error("saldo insuficiente");
  state.saldo_caixa = (caixaCentavos - totalCentavos) / 100;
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
  const valor = quantidade * preco;
  const sd = riscoSaldoDisponivel(state);
  if (!sd.saldoInicialConfigurado) {
    throw new Error("Configure o saldo inicial da corretora antes de vender.");
  }
  if (!sd.completo || sd.valor === null) {
    throw new Error("Saldo disponível incompleto para vender: " + (sd.erro || "dados insuficientes para calcular o saldo."));
  }
  const pos = riscoEncontrarPosicao(state, ativo, modalidade);
  if (!pos || pos.quantidade < quantidade) throw new Error("quantidade insuficiente para venda");
  let valorCentavos;
  let custoCentavos;
  try {
    valorCentavos = riscoValorEmCentavos(valor);
    riscoValorEmCentavos(preco);
    custoCentavos = riscoValorEmCentavos(custo);
  } catch (_) {
    throw new Error("preço e custo devem ter no máximo duas casas decimais");
  }
  const liquidoCentavos = valorCentavos - custoCentavos;
  const caixaCentavos = riscoCentavosDeNumero(state.saldo_caixa);
  if (!Number.isSafeInteger(liquidoCentavos) || !Number.isSafeInteger(caixaCentavos + liquidoCentavos) ||
      caixaCentavos + liquidoCentavos < 0) throw new Error("saldo insuficiente para custos da venda");
  pos.quantidade -= quantidade;
  if (pos.quantidade === 0) {
    const idx = state.posicoes.indexOf(pos);
    if (idx >= 0) state.posicoes.splice(idx, 1);
  } else {
    pos.cotacao = preco;
    pos.horario_cotacao = riscoAgora();
  }
  state.saldo_caixa = (caixaCentavos + liquidoCentavos) / 100;
  riscoRegistrarMovimento(state, { id: riscoUid(), tipo: "venda", ativo, modalidade, quantidade, preco, valor, custo, at: riscoAgora() });
  return pos;
}

function riscoDepositar(state, valor, semana) {
  const centavos = riscoValorEmCentavos(valor);
  if (centavos <= 0) throw new Error("valor do depósito deve ser positivo");
  const sd = riscoSaldoDisponivel(state);
  if (sd.erro) throw new Error("Não é possível registrar depósito com saldo de caixa ou movimentações inconsistentes: " + sd.erro);
  if (!Number.isSafeInteger(sd.saldoCaixaCentavos) || sd.saldoCaixaCentavos < 0) {
    throw new Error("Saldo de caixa inválido para depósito.");
  }
  const novoCaixaCentavos = sd.saldoCaixaCentavos + centavos;
  if (!Number.isSafeInteger(novoCaixaCentavos)) throw new Error("Depósito excede o limite seguro.");
  if (!Number.isSafeInteger(sd.movimentacoesSwingCentavos + centavos)) {
    throw new Error("Movimentações excedem o limite seguro.");
  }
  const competencia = semana || riscoSemanaIsoAtual();
  if (!riscoSemanaIsoValida(competencia)) throw new Error("semana do depósito inválida");
  state.saldo_caixa = novoCaixaCentavos / 100;
  riscoRegistrarMovimento(state, { id: riscoUid(), tipo: "deposito", ativo: null, modalidade: null, quantidade: 0, preco: 0, valor: centavos / 100, custo: 0, at: riscoAgora(), semana: competencia });
}
function riscoRetirar(state, valor, semana) {
  const centavos = riscoValorEmCentavos(valor);
  if (centavos <= 0) throw new Error("valor da retirada deve ser positivo");
  const sd = riscoSaldoDisponivel(state);
  if (!sd.saldoInicialConfigurado) throw new Error("Configure o saldo inicial da corretora antes de registrar a retirada.");
  if (!sd.completo || sd.valor === null) throw new Error("Saldo disponível incompleto para retirada.");
  if (centavos > sd.saldoCaixaCentavos) throw new Error("saldo em caixa insuficiente para retirada");
  const competencia = semana || riscoSemanaIsoAtual();
  if (!riscoSemanaIsoValida(competencia)) throw new Error("semana da retirada inválida");
  state.saldo_caixa = (sd.saldoCaixaCentavos - centavos) / 100;
  riscoRegistrarMovimento(state, { id: riscoUid(), tipo: "retirada", ativo: null, modalidade: null, quantidade: 0, preco: 0, valor: centavos / 100, custo: 0, at: riscoAgora(), semana: competencia });
}
function riscoRegistrarTaxa(state, valor, semana) {
  const centavos = riscoValorEmCentavos(valor);
  if (centavos <= 0) throw new Error("valor da taxa deve ser positivo");
  const sd = riscoSaldoDisponivel(state);
  if (!sd.saldoInicialConfigurado) throw new Error("Configure o saldo inicial da corretora antes de registrar a taxa.");
  if (!sd.completo || sd.valor === null) throw new Error("Saldo disponível incompleto para registrar a taxa.");
  if (centavos > sd.saldoCaixaCentavos) throw new Error("saldo em caixa insuficiente para registrar a taxa");
  const competencia = semana || riscoSemanaIsoAtual();
  if (!riscoSemanaIsoValida(competencia)) throw new Error("semana da taxa inválida");
  state.saldo_caixa = (sd.saldoCaixaCentavos - centavos) / 100;
  riscoRegistrarMovimento(state, { id: riscoUid(), tipo: "taxa", ativo: null, modalidade: null, quantidade: 0, preco: 0, valor: centavos / 100, custo: 0, at: riscoAgora(), semana: competencia });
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
  const centavos = Math.round(num * 100);
  if (!Number.isSafeInteger(centavos) || centavos > RISCO_LIMITE_CENTAVOS) {
    throw new Error("saldo excede o limite permitido");
  }
  const movimentos = Array.isArray(state.movimentos) ? state.movimentos : [];
  const fluxo = riscoFluxoCaixaMovimentosCentavos(movimentos);
  const caixaCentavos = centavos + fluxo;
  if (!Number.isSafeInteger(caixaCentavos) || caixaCentavos < 0) {
    throw new Error("saldo inicial insuficiente para as movimentações já registradas");
  }
  state.saldo_inicial_corretora_centavos = centavos;
  state.saldo_caixa = caixaCentavos / 100;
}

/* ---------- Backup import/export ---------- */
/* Importacao valida e troca o estado em memoria; a pagina confirma a gravacao remota
   antes de apresentar sucesso. Nao ha persistencia local neste modulo. */

/* ---------- Exports para testes ---------- */
if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    RISCO_LS_KEY, RISCO_SCHEMA, RISCO_LIMITE_PERCENTUAL, RISCO_PAINEL_SEMANAL_PADRAO,
    riscoState, riscoDadosInvalidos,
    riscoValidarBackup, riscoEstadoPadrao, riscoExportarEstado, riscoAplicarEstadoRemoto,
    riscoAplicarPainelSemanalPadrao, riscoFluxoCaixaMovimentosCentavos, riscoCentavosDeNumero,
    riscoPatrimonioTotal, riscoValorMercadoPosicao, riscoIndividualPosicao,
    riscoSaldoDisponivel, riscoPercentualLimite, riscoDefinirPercentualLimite,
    riscoCotacaoDesatualizada, riscoAgregado, riscoLimite, riscoPercentual,
    riscoComprar, riscoVender, riscoDepositar, riscoRetirar,
    riscoAtualizarCotacao, riscoAtualizarStop, riscoCadastrarPosicaoInicial,
    riscoDefinirSaldoInicial, riscoEncontrarPosicao, riscoImportar,
    riscoDefinirPainelSemanal, riscoDefinirSemanaVisualizacao, riscoCalcularPainelSemanal,
    riscoSemanaIsoValida, riscoSemanaIsoDaData, riscoSemanaIsoAtual, riscoSomarSemanasIso,
    riscoRegistrarTaxa, riscoDefinirNotasFiscaisBanco, riscoDefinirTradesFiscaisBanco,
    riscoFatorLucroResumo, riscoTotalLiquidoCentavos,
    riscoLerDadosFiscais, riscoLerFiscal, riscoResultadoDayTrade,
    riscoResultadoSwingTrade, riscoResultadoNotasTotal,
    riscoFiscalCompleto, riscoQuantidadeNotasDayTrade, riscoQuantidadeNotasSwingTrade,
    riscoParseValorMonetario, riscoParseMoney
  };
}

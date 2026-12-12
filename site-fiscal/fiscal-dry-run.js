/* Dry-run local de sincronizacao futura.
 *
 * Modulo puro e somente leitura: nao usa fetch, RPC, Supabase, DOM,
 * localStorage ou IndexedDB. Nao cria IDs persistidos, nao altera notas,
 * sidecar ou qualquer armazenamento. Apenas classifica as notas fornecidas.
 *
 * O chamador pode injetar `prepararEnvelope(nota)` (por exemplo, o adaptador
 * FiscalNotaV3). Sem esse preparador, a nota a vista fica
 * "pendente_classificacao", porque o dry-run nao inventa envelope.
 */
(function (root, factory) {
  "use strict";
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FiscalDryRun = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (root) {
  "use strict";

  const MAX_COMPONENTES = 1000;
  const ESTADOS = Object.freeze([
    "apta_sincronizacao",
    "permanece_local",
    "conflito",
    "pendente_classificacao",
    "bloqueada_catalogo",
    "bloqueada_limite",
    "bloqueada_custo_irrf",
    "bloqueada_linhagem"
  ]);

  const DESTINOS = Object.freeze([
    "v3_a_vista", "local_futuros", "bloqueada"
  ]);

  const CATEGORIAS_AVISTA = Object.freeze(["acao", "fii", "etf", "bdr"]);

  function motivo(codigo, campo, mensagem) {
    return { codigo: codigo, campo: campo || null, mensagem: mensagem };
  }

  function objetoSimples(valor) {
    return valor !== null && typeof valor === "object" && !Array.isArray(valor);
  }

  function inteiro(valor) {
    return typeof valor === "number" && Number.isSafeInteger(valor);
  }

  function normalizarTicker(valor) {
    return typeof valor === "string" ? valor.trim().toUpperCase() : "";
  }

  function indexarInstrumentos(lista) {
    const mapa = new Map();
    if (!Array.isArray(lista)) return mapa;
    for (const item of lista) {
      if (!objetoSimples(item) || typeof item.ticker !== "string") continue;
      mapa.set(normalizarTicker(item.ticker), item);
    }
    return mapa;
  }

  function indexarCatalogos(catalogos) {
    catalogos = catalogos || {};
    const brokers = new Map();
    const accounts = new Map();
    for (const b of Array.isArray(catalogos.brokers) ? catalogos.brokers : []) {
      if (objetoSimples(b) && typeof b.id === "string") brokers.set(b.id, b);
    }
    for (const a of Array.isArray(catalogos.accounts) ? catalogos.accounts : []) {
      if (objetoSimples(a) && typeof a.id === "string") accounts.set(a.id, a);
    }
    return { brokers: brokers, accounts: accounts };
  }

  function classeDeBloqueio(codigo) {
    codigo = String(codigo || "").toUpperCase();
    if (/^SIDECAR_(CONFLICT|INDETERMINATE)/.test(codigo)) return "conflito";
    if (/^LIMITE_/.test(codigo)) return "bloqueada_limite";
    if (/^(CUSTO|CUSTOS|IRRF|TOTAL|VALOR|TAXA|FONTE_CUSTOS)/.test(codigo)) return "bloqueada_custo_irrf";
    if (/^LINHAGEM/.test(codigo)) return "bloqueada_linhagem";
    if (/^(INSTRUMENTO|VENCIMENTO)/.test(codigo)) return "bloqueada_catalogo";
    if (/^(MODO|MERCADO)/.test(codigo)) return "pendente_classificacao";
    if (/^(ORIGEM|PDF|IRRF_STATUS|IRRF_TRATAMENTO)/.test(codigo)) return "pendente_classificacao";
    return "pendente_classificacao";
  }

  function precedencia(estado) {
    return {
      conflito: 8,
      bloqueada_limite: 7,
      bloqueada_custo_irrf: 6,
      bloqueada_linhagem: 5,
      bloqueada_catalogo: 4,
      pendente_classificacao: 3,
      permanece_local: 2,
      apta_sincronizacao: 1
    }[estado] || 0;
  }

  function piorEstado(estados) {
    let pior = null;
    let peso = -1;
    for (const estado of estados) {
      const p = precedencia(estado);
      if (p > peso) { pior = estado; peso = p; }
    }
    return pior;
  }

  function destinoDe(estado, modo) {
    if (estado === "apta_sincronizacao") return "v3_a_vista";
    if (estado === "permanece_local" && modo === "day_trade_futuros") return "local_futuros";
    return "bloqueada";
  }

  function contarColecoes(envelope) {
    if (!objetoSimples(envelope)) return null;
    const mapa = {
      note_cost_items: envelope.p_costs,
      note_irrf: envelope.p_irrf,
      note_irrf_groups: envelope.p_irrf_groups,
      note_documents: envelope.p_documents,
      position_groups: envelope.p_position_groups,
      custody_transfers: envelope.p_custody_transfers,
      note_cost_allocations: envelope.p_allocations
    };
    const contagens = {};
    let total = 0;
    for (const chave of Object.keys(mapa)) {
      const valor = mapa[chave];
      if (!Array.isArray(valor)) return null;
      contagens[chave] = valor.length;
      total += valor.length;
    }
    return { contagens: contagens, total: total };
  }

  function analisarLinhas(nota, contexto, motivos) {
    const linhas = nota.linhas;
    if (!Array.isArray(linhas) || linhas.length === 0) {
      motivos.push(motivo("LINHAS_AUSENTES", "linhas", "nota sem linhas"));
      return { ok: false, grossCents: 0, purchasesCents: 0, salesCents: 0, lineNumbers: new Set() };
    }
    let grossCents = 0;
    let purchasesCents = 0;
    let salesCents = 0;
    let signedCents = 0;
    let ok = true;
    const lineNumbers = new Set();
    for (let i = 0; i < linhas.length; i++) {
      const linha = linhas[i];
      const campo = "linhas[" + i + "]";
      if (!objetoSimples(linha)) {
        motivos.push(motivo("LINHA_INVALIDA", campo, "linha invalida"));
        ok = false;
        continue;
      }
      if (inteiro(linha.line_number)) {
        if (lineNumbers.has(linha.line_number)) {
          motivos.push(motivo("LINHA_DUPLICADA", campo + ".line_number", "line_number repetido"));
          ok = false;
        }
        lineNumbers.add(linha.line_number);
      }
      const lado = linha.lado;
      const dc = linha.dc;
      if ((lado !== "C" && lado !== "V") || (dc !== "D" && dc !== "C")) {
        motivos.push(motivo("LADO_DC_INVALIDO", campo, "lado ou D/C invalido"));
        ok = false;
      } else if ((lado === "C" && dc !== "D") || (lado === "V" && dc !== "C")) {
        motivos.push(motivo("LADO_DC_INCOMPATIVEL", campo, "lado e D/C incompativeis"));
        ok = false;
      }
      if (!inteiro(linha.qtd) || linha.qtd <= 0) {
        motivos.push(motivo("QUANTIDADE_INVALIDA", campo + ".qtd", "quantidade positiva obrigatoria"));
        ok = false;
      }
      if (!Number.isFinite(linha.preco) || linha.preco <= 0) {
        motivos.push(motivo("PRECO_INVALIDO", campo + ".preco", "preco positivo obrigatorio"));
        ok = false;
      }
      if (!inteiro(linha.valor) || linha.valor <= 0) {
        motivos.push(motivo("VALOR_INVALIDO", campo + ".valor", "valor positivo em centavos obrigatorio"));
        ok = false;
      } else if (Number.isFinite(linha.preco) && inteiro(linha.qtd) && linha.qtd > 0) {
        const calculado = Math.round(linha.qtd * linha.preco * 100);
        if (calculado !== linha.valor) {
          motivos.push(motivo("VALOR_LINHA_DIVERGENTE", campo + ".valor", "valor difere de quantidade x preco"));
          ok = false;
        }
      }
      if (inteiro(linha.valor) && inteiro(linha.valor_signed)) {
        const esperado = dc === "D" ? -linha.valor : linha.valor;
        if (linha.valor_signed !== esperado) {
          motivos.push(motivo("VALOR_SIGNADO_DIVERGENTE", campo + ".valor_signed", "valor assinado diverge"));
          ok = false;
        }
      }
      if (inteiro(linha.taxa) && linha.taxa < 0) {
        motivos.push(motivo("TAXA_INVALIDA", campo + ".taxa", "taxa negativa"));
        ok = false;
      }

      const modalidade = linha.modalidade;
      if (modalidade !== "common" && modalidade !== "day_trade") {
        motivos.push(motivo("MODALIDADE_PENDENTE", campo + ".modalidade", "modalidade nao classificada"));
        ok = false;
      }

      const ticker = normalizarTicker(linha.mercadoria);
      if (ticker === "") {
        motivos.push(motivo("TICKER_AUSENTE", campo + ".mercadoria", "ticker ausente"));
        ok = false;
      } else if (contexto.instrumentos.size > 0) {
        const instrumento = contexto.instrumentos.get(ticker);
        if (!instrumento) {
          motivos.push(motivo("INSTRUMENTO_AUSENTE", campo + ".mercadoria", "instrumento fora do catalogo"));
          ok = false;
        } else if (CATEGORIAS_AVISTA.indexOf(instrumento.asset_category) === -1) {
          motivos.push(motivo("INSTRUMENTO_NAO_AVISTA", "instrumento.asset_category", "instrumento nao e a vista"));
          ok = false;
        } else if (linha.vencimento && instrumento.expiry_date &&
                   String(linha.vencimento).trim() !== String(instrumento.expiry_date).trim()) {
          motivos.push(motivo("VENCIMENTO_DIVERGENTE", campo + ".vencimento", "vencimento difere do catalogo"));
          ok = false;
        }
      }

      if (inteiro(linha.valor) && linha.valor > 0) {
        grossCents += linha.valor;
        if (lado === "C") { purchasesCents += linha.valor; signedCents -= linha.valor; }
        else if (lado === "V") { salesCents += linha.valor; signedCents += linha.valor; }
      }
    }
    if (grossCents <= 0) {
      motivos.push(motivo("VALOR_NAO_POSITIVO", "valor_negocios", "bruto deve ser positivo"));
      ok = false;
    }
    return {
      ok: ok, grossCents: grossCents, purchasesCents: purchasesCents,
      salesCents: salesCents, signedCents: signedCents, lineNumbers: lineNumbers
    };
  }

  function analisarCustosIrrf(nota, motivos) {
    let ok = true;
    const resumo = objetoSimples(nota.resumo) ? nota.resumo : {};
    const r = objetoSimples(resumo.r) ? resumo.r : {};
    const totalCustos = Number.isFinite(nota.total_custos)
      ? nota.total_custos
      : (inteiro(nota.total_custos_cents) ? nota.total_custos_cents / 100 : null);
    if (totalCustos !== null && totalCustos < 0) {
      motivos.push(motivo("CUSTO_NEGATIVO", "total_custos", "custo negativo"));
      ok = false;
    }
    const irrf = r.irrf;
    const irrfDt = r.irrf_dt;
    const irrfOperacional = r.irrf_operacional;
    const temIrrf = [irrf, irrfDt, irrfOperacional].some(function (v) {
      return v !== undefined && v !== null && String(v).trim() !== "" && String(v).trim() !== "0,00" &&
        String(v).trim() !== "0.00" && String(v).trim() !== "0";
    });
    const irrfStatus = nota.irrf_section_status || nota.irrfStatus;
    if (irrfStatus === "ambiguo") {
      motivos.push(motivo("IRRF_AMBIGUO_BLOQUEADO", "irrf_section_status", "secao IRRF ambigua"));
      ok = false;
    }
    if (temIrrf) {
      if (irrfStatus && irrfStatus !== "presente") {
        motivos.push(motivo("IRRF_STATUS_DIVERGENTE", "irrf_section_status", "IRRF presente exige status presente"));
        ok = false;
      }
      const tratamento = nota.irrf_net_treatment || nota.irrfNetTreatment;
      if (tratamento === undefined || tratamento === null) {
        motivos.push(motivo("IRRF_TRATAMENTO_AUSENTE", "irrf_net_treatment", "tratamento de IRRF ausente"));
        ok = false;
      } else if (tratamento !== "separado") {
        motivos.push(motivo("IRRF_TRATAMENTO_NAO_SUPORTADO", "irrf_net_treatment", "somente separado"));
        ok = false;
      }
    }
    if (irrfOperacional !== undefined && irrfOperacional !== null &&
        String(irrfOperacional).trim() !== "" && String(irrfOperacional).trim() !== "0,00" &&
        String(irrfOperacional).trim() !== "0.00" && String(irrfOperacional).trim() !== "0") {
      motivos.push(motivo("IRRF_OPERACIONAL_NAO_MAPEADO", "resumo.irrf_operacional", "IRRF operacional nao mapeado"));
      ok = false;
    }
    return ok;
  }

  function analisarNota(nota, contexto) {
    const motivos = [];
    const resultado = {
      local_id: objetoSimples(nota) && typeof nota.id === "string" ? nota.id : null,
      numero_nota: objetoSimples(nota) && nota.nr_nota !== undefined ? String(nota.nr_nota) : null,
      data_pregao: objetoSimples(nota) && nota.data_pregao !== undefined ? String(nota.data_pregao) : null,
      modo: objetoSimples(nota) && typeof nota.modo === "string" ? nota.modo : null,
      estado: "pendente_classificacao",
      destino: "bloqueada",
      motivos: motivos,
      total_componentes: 0,
      componentes: null,
      broker_id: null,
      account_id: null,
      line_map: null,
      envelope: null,
      avisos: [],
      conflito: false
    };

    if (!objetoSimples(nota)) {
      motivos.push(motivo("NOTA_INVALIDA", "nota", "nota invalida"));
      return resultado;
    }
    if (typeof nota.id !== "string" || nota.id.trim() === "") {
      motivos.push(motivo("ID_AUSENTE", "id", "nota sem identificador local"));
      return resultado;
    }
    if (contexto.ids.has(nota.id)) {
      motivos.push(motivo("NOTA_DUPLICADA", "id", "identificador local repetido"));
      resultado.estado = "conflito";
      return resultado;
    }
    contexto.ids.add(nota.id);
    if (contexto.idsDuplicados.has(nota.id)) {
      motivos.push(motivo("NOTA_DUPLICADA", "id", "identificador local repetido entre notas"));
      resultado.conflito = true;
    }

    const substituida = nota.status === "substituida" || nota.substituida === true;
    if (substituida) {
      motivos.push(motivo("NOTA_SUBSTITUIDA", "status", "nota substituida nao sincroniza"));
      resultado.estado = "permanece_local";
      resultado.destino = "local_futuros";
      return resultado;
    }

    if (nota.modo === "day_trade_futuros") {
      motivos.push(motivo("FUTUROS_LOCAIS", "modo", "futuros permanecem locais nesta fase"));
      resultado.estado = "permanece_local";
      resultado.destino = "local_futuros";
      return resultado;
    }
    if (nota.modo !== "acoes_a_vista") {
      motivos.push(motivo("MODO_NAO_CLASSIFICADO", "modo", "modo de nota ausente ou desconhecido"));
      resultado.estado = "pendente_classificacao";
      return resultado;
    }

    resultado.estado = "apta_sincronizacao";

    if (typeof nota.data_pregao !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(nota.data_pregao)) {
      motivos.push(motivo("DATA_AUSENTE", "data_pregao", "data do pregao ausente ou invalida"));
    }    if (nota.nr_nota === undefined || nota.nr_nota === null || String(nota.nr_nota).trim() === "") {
      motivos.push(motivo("NUMERO_AUSENTE", "nr_nota", "numero da nota ausente"));
    }
    if (nota.folha === undefined || nota.folha === null || String(nota.folha).trim() === "") {
      motivos.push(motivo("FOLHA_AUSENTE", "folha", "folha da nota ausente"));
    }

    const identidade = [nota.corretora || "", nota.data_pregao || "", nota.nr_nota || "", nota.folha || ""].join("|");
    if (identidade !== "|||") {
      if (contexto.identidades.has(identidade)) {
        motivos.push(motivo("IDENTIDADE_DUPLICADA", "nota", "mesma corretora/data/numero/folha em outra nota"));
        resultado.conflito = true;
      }
      contexto.identidades.add(identidade);
      if (contexto.identidadesDuplicadas.has(identidade)) {
        motivos.push(motivo("IDENTIDADE_DUPLICADA", "nota", "identidade repetida entre notas"));
        resultado.conflito = true;
      }
    }

    const linhas = analisarLinhas(nota, contexto, motivos);
    if (!analisarCustosIrrf(nota, motivos)) {
      // O estado sera calculado pela precedencia; nao interrompe a analise.
    }

    let preparado = null;
    if (typeof contexto.prepararEnvelope === "function") {
      try {
        preparado = contexto.prepararEnvelope(nota);
      } catch (e) {
        motivos.push(motivo("ENVELOPE_FALHOU", "envelope", e && e.message ? e.message : "falha ao preparar envelope"));
      }
      if (preparado && preparado.ok === false) {
        for (const b of Array.isArray(preparado.bloqueios) ? preparado.bloqueios : []) {
          motivos.push(motivo(b.codigo || "BLOQUEIO", b.campo || null, b.mensagem || "bloqueio"));
        }
      } else if (preparado && preparado.ok === true && objetoSimples(preparado.payload)) {
        resultado.envelope = preparado.payload;
        const contagem = contarColecoes(preparado.payload);
        if (contagem) {
          resultado.componentes = contagem.contagens;
          resultado.total_componentes = contagem.total;
          if (contagem.total > MAX_COMPONENTES) {
            motivos.push(motivo("LIMITE_COMPONENTES", "componentes",
              "nota tem " + contagem.total + " componentes; limite " + MAX_COMPONENTES));
          }
        } else {
          motivos.push(motivo("ENVELOPE_INVALIDO", "envelope", "colecoes do envelope invalidas"));
        }
        const header = preparado.payload.p_content && preparado.payload.p_content.header;
        if (objetoSimples(header)) {
          resultado.broker_id = header.broker_id || null;
          resultado.account_id = header.account_id || null;
          if (resultado.broker_id && contexto.catalogos.brokers.size > 0 &&
              !contexto.catalogos.brokers.has(resultado.broker_id)) {
            motivos.push(motivo("BROKER_AUSENTE", "broker_id", "corretora fora do catalogo"));
          }
          if (resultado.account_id && contexto.catalogos.accounts.size > 0) {
            const conta = contexto.catalogos.accounts.get(resultado.account_id);
            if (!conta) {
              motivos.push(motivo("CONTA_AUSENTE", "account_id", "conta fora do catalogo"));
            } else if (conta.broker_id && resultado.broker_id && conta.broker_id !== resultado.broker_id) {
              motivos.push(motivo("CONTA_BROKER_DIVERGENTE", "account_id", "conta de outra corretora"));
            }
          }
        }
        if (Array.isArray(preparado.avisos)) resultado.avisos = preparado.avisos.slice();
      } else if (preparado) {
        motivos.push(motivo("ENVELOPE_INVALIDO", "envelope", "preparador sem payload"));
      }
    } else {
      motivos.push(motivo("ENVELOPE_NAO_PREPARADO", "envelope", "dry-run sem preparador de envelope"));
    }

    const correcao = nota.supersedes_id || nota.supersedes || contexto.correcoes.get(nota.id);
    if (correcao) {
      if (!resultado.envelope || !nota.note_lineage_id && !nota.noteLineageId) {
        motivos.push(motivo("LINHAGEM_AUSENTE", "note_lineage_id", "correcao sem linhagem/mapeamento"));
      }
      resultado.line_map = nota.line_map || nota.lineMap || null;
      if (!resultado.line_map) {
        motivos.push(motivo("LINHAGEM_AUSENTE", "line_map", "correcao sem line_map"));
      }
    }

    const sidecar = contexto.sidecarPorLocal.get(nota.id);
    if (sidecar) {
      if (sidecar.estado === "conflict" || sidecar.estado === "indeterminate") {
        motivos.push(motivo("SIDECAR_" + sidecar.estado.toUpperCase(), "sidecar", "sidecar exige reconciliacao/ decisao"));
      }
    }

    if (resultado.conflito) {
      motivos.push(motivo("CONFLITO_IDENTIDADE", "nota", "identidade duplicada entre notas"));
    }

    const estados = [resultado.estado];
    for (const m of motivos) {
      estados.push(classeDeBloqueio(m.codigo));
    }
    if (resultado.conflito) estados.push("conflito");
    if (linhas.ok === false && motivos.length === 0) estados.push("pendente_classificacao");
    if (resultado.total_componentes > MAX_COMPONENTES) estados.push("bloqueada_limite");
    if (resultado.envelope) {
      const header = resultado.envelope.p_content && resultado.envelope.p_content.header;
      if (!objetoSimples(header) || header.market !== "a_vista" || header.mode !== "acoes_a_vista" ||
          header.source !== "manual" || header.source_import_id !== null) {
        motivos.push(motivo("ENVELOPE_CONTRATO", "header", "envelope fora do contrato v3 remoto"));
        estados.push("pendente_classificacao");
      }
    }
    const estadoFinal = piorEstado(estados) || "pendente_classificacao";
    resultado.estado = estadoFinal;
    resultado.destino = destinoDe(estadoFinal, nota.modo);
    return resultado;
  }

  function executarDryRun(opcoes) {
    opcoes = opcoes || {};
    const notas = Array.isArray(opcoes.notas) ? opcoes.notas : [];
    const instrumentos = indexarInstrumentos(opcoes.instrumentos);
    const catalogos = indexarCatalogos(opcoes.catalogos);
    const sidecarPorLocal = new Map();
    const registros = opcoes.sidecar && Array.isArray(opcoes.sidecar.registros)
      ? opcoes.sidecar.registros : [];
    for (const registro of registros) {
      if (objetoSimples(registro) && typeof registro.local_id === "string") {
        sidecarPorLocal.set(registro.local_id, registro);
      }
    }
    const correcoes = new Map();
    if (Array.isArray(opcoes.correcoes)) {
      for (const c of opcoes.correcoes) {
        if (objetoSimples(c) && typeof c.local_id === "string") correcoes.set(c.local_id, c);
      }
    }
    const contexto = {
      instrumentos: instrumentos,
      catalogos: catalogos,
      sidecarPorLocal: sidecarPorLocal,
      correcoes: correcoes,
      prepararEnvelope: opcoes.prepararEnvelope,
      ids: new Set(),
      identidades: new Set(),
      idsDuplicados: new Set(),
      identidadesDuplicadas: new Set()
    };
    const contarIds = new Map();
    const contarIdentidades = new Map();
    for (const nota of notas) {
      if (!objetoSimples(nota) || typeof nota.id !== "string") continue;
      if (nota.status === "substituida" || nota.substituida === true) continue;
      contarIds.set(nota.id, (contarIds.get(nota.id) || 0) + 1);
      const identidade = [nota.corretora || "", nota.data_pregao || "", nota.nr_nota || "", nota.folha || ""].join("|");
      if (identidade !== "|||") {
        contarIdentidades.set(identidade, (contarIdentidades.get(identidade) || 0) + 1);
      }
    }
    for (const [id, n] of contarIds) if (n > 1) contexto.idsDuplicados.add(id);
    for (const [id, n] of contarIdentidades) if (n > 1) contexto.identidadesDuplicadas.add(id);
    const resultados = notas.map(function (nota) { return analisarNota(nota, contexto); });
    const resumo = {};
    for (const estado of ESTADOS) {
      resumo[estado] = resultados.filter(function (r) { return r.estado === estado; }).length;
    }
    return {
      ok: true,
      somente_leitura: true,
      owner: opcoes.owner || null,
      gerado_em: opcoes.agora || new Date().toISOString(),
      total_notas: resultados.length,
      resumo: resumo,
      notas: resultados
    };
  }

  return Object.freeze({
    MAX_COMPONENTES: MAX_COMPONENTES,
    ESTADOS: ESTADOS,
    DESTINOS: DESTINOS,
    CATEGORIAS_AVISTA: CATEGORIAS_AVISTA,
    executarDryRun: executarDryRun
  });
});

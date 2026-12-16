/* Preparacao local do envelope RPC da nota fiscal.
 *
 * Este modulo nao cria cliente Supabase, nao le tokens, nao usa fetch e nao
 * transmite nada. Ele orquestra os modulos ja existentes:
 *   - fiscal-catalogs.js  (resolucao de corretora/conta/instrumentos)
 *   - fiscal-nota-v2.js   (adaptador do conteudo fiscal-nota-v2)
 *   - fiscal-nota-rpc.js  (preparacao/validacao local do envelope)
 *
 * Regras desta fronteira:
 *   - "tipo: DAY TRADE" sem modalidade local vira modality "day_trade"
 *     somente na copia enviada ao adaptador; a nota/backup nao e mutado.
 *   - IRRF vazio exige confirmacao explicita (irrfVazioComoZero); o
 *     contrato remoto nao aceita null nesse campo.
 *   - total_net e o unico saldo da nota. total_conference e apenas
 *     conferencia e preserva o proprio marcador D/C.
 */
(function (root, factory) {
  "use strict";
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FiscalNotaPreparacao = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (root) {
  "use strict";

  const adaptador = (typeof module === "object" && module.exports && typeof require === "function")
    ? require("./fiscal-nota-v2.js")
    : (root && root.FiscalNotaV2);
  const clienteRpc = (typeof module === "object" && module.exports && typeof require === "function")
    ? require("./fiscal-nota-rpc.js")
    : (root && root.FiscalNotaRpc);

  if (!adaptador ||
      typeof adaptador.adaptarNotaParaRemoto !== "function" ||
      typeof adaptador.irrfSumarioVazio !== "function") {
    throw new Error("FiscalNotaV2 indisponivel para a preparacao da nota.");
  }
  if (!clienteRpc || typeof clienteRpc.prepararEnvelopeFiscal !== "function") {
    throw new Error("FiscalNotaRpc indisponivel para a preparacao da nota.");
  }

  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

  function falha(campo, mensagem, codigo) {
    const erro = new Error(campo + ": " + mensagem);
    erro.campo = campo;
    erro.codigo = codigo || "PREPARACAO";
    return erro;
  }

  function ehObjeto(valor) {
    return valor !== null && typeof valor === "object" && !Array.isArray(valor);
  }

  function uuid(valor, campo) {
    if (typeof valor !== "string" || !UUID_RE.test(valor)) {
      throw falha(campo, "UUID invalido", "CATALOGO_INVALIDO");
    }
    return valor;
  }

  function textoObrigatorio(valor, campo) {
    if (typeof valor !== "string" || valor.trim() === "") {
      throw falha(campo, "texto obrigatorio ausente", "CATALOGO_INVALIDO");
    }
    return valor.trim();
  }

  function centavos(valor, campo) {
    try {
      return adaptador.parseCentavosLocal(valor, campo);
    } catch (e) {
      if (e && e.campo) throw e;
      throw falha(campo, "valor monetario invalido", "NOTA_LOCAL_INVALIDA");
    }
  }

  function sinalCentavos(valorCentavos, dc, campo) {
    if (dc !== "D" && dc !== "C") {
      throw falha(campo, "indicador D/C ausente ou invalido", "NOTA_LOCAL_INVALIDA");
    }
    if (valorCentavos === 0) return 0;
    return dc === "D" ? -Math.abs(valorCentavos) : Math.abs(valorCentavos);
  }

  function chaveTicker(valor) {
    return typeof valor === "string" ? valor.trim().toUpperCase() : "";
  }

  function derivarModalidade(linha, indice) {
    const atual = linha.modalidade;
    if (atual === "common" || atual === "day_trade") {
      return { modalidade: atual, conversao: null };
    }
    if (atual !== undefined && atual !== null && atual !== "") {
      throw falha(
        "linha.modalidade",
        "modalidade local invalida na linha " + (indice + 1),
        "MODALIDADE_INVALIDA"
      );
    }
    const tipo = typeof linha.tipo === "string"
      ? linha.tipo.trim().replace(/\s+/g, " ").toUpperCase()
      : "";
    if (tipo === "DAY TRADE") {
      return {
        modalidade: "day_trade",
        conversao: {
          line_number: indice + 1,
          de: atual === undefined ? null : atual,
          para: "day_trade",
          origem: "tipo: DAY TRADE"
        }
      };
    }
    throw falha(
      "linha.modalidade",
      "linha " + (indice + 1) + " sem modalidade e sem tipo DAY TRADE reconhecido",
      "MODALIDADE_AUSENTE"
    );
  }

  function prepararNotaRemota(nota) {
    if (!ehObjeto(nota)) {
      throw falha("nota", "nota local ausente ou invalida", "NOTA_LOCAL_INVALIDA");
    }
    if (!Array.isArray(nota.linhas) || nota.linhas.length === 0) {
      throw falha("nota.linhas", "nota sem linhas", "NOTA_LOCAL_INVALIDA");
    }
    const copia = JSON.parse(JSON.stringify(nota));
    const conversoes = [];
    copia.linhas.forEach(function (linha, indice) {
      if (!ehObjeto(linha)) {
        throw falha("linha", "linha " + (indice + 1) + " invalida", "NOTA_LOCAL_INVALIDA");
      }
      const resultado = derivarModalidade(linha, indice);
      linha.modalidade = resultado.modalidade;
      if (resultado.conversao) conversoes.push(resultado.conversao);
    });
    return { nota: copia, conversoes: conversoes };
  }

  function valorLinhaSigned(linha, indice) {
    if (typeof linha.valor_signed === "number" && Number.isSafeInteger(linha.valor_signed)) {
      return linha.valor_signed;
    }
    if (!Number.isSafeInteger(linha.valor)) {
      throw falha(
        "linha.valor",
        "centavos da linha " + (indice + 1) + " nao sao inteiro seguro",
        "NOTA_LOCAL_INVALIDA"
      );
    }
    return sinalCentavos(
      linha.valor,
      linha.dc,
      "linha.dc[" + (indice + 1) + "]"
    );
  }

  function conferir(campo, esperado, obtido, avisos) {
    const ok = esperado === obtido;
    if (!ok && avisos) {
      avisos.push(
        campo + ": esperado " + JSON.stringify(esperado) +
        ", obtido " + JSON.stringify(obtido) + "."
      );
    }
    return { campo: campo, esperado: esperado, obtido: obtido, ok: ok };
  }

  function analisarNotaLocal(nota) {
    const preparada = prepararNotaRemota(nota);
    const notaRemota = preparada.nota;
    const resumo = nota.resumo;
    if (!ehObjeto(resumo) || !ehObjeto(resumo.r) || !ehObjeto(resumo.dc)) {
      throw falha("nota.resumo", "resumo local ausente ou invalido", "NOTA_LOCAL_INVALIDA");
    }

    const grossAbs = centavos(resumo.r.valor_negocios, "summary.valor_negocios");
    const costsAbs = centavos(resumo.r.total_custos, "summary.total_custos");
    const irrfDtAbs = centavos(resumo.r.irrf_dt, "summary.irrf_dt");
    const irrfVazio = adaptador.irrfSumarioVazio(nota);
    const irrfAbs = irrfVazio ? null : centavos(resumo.r.irrf, "summary.irrf");

    if (grossAbs < 0) {
      throw falha("summary.valor_negocios", "gross_value nao pode ser negativo", "NOTA_LOCAL_INVALIDA");
    }
    if (costsAbs < 0) {
      throw falha("summary.total_custos", "total_costs nao pode ser negativo", "NOTA_LOCAL_INVALIDA");
    }
    if (irrfDtAbs < 0) {
      throw falha("summary.irrf_dt", "irrf_day_trade nao pode ser negativo", "NOTA_LOCAL_INVALIDA");
    }
    if (irrfAbs !== null && irrfAbs < 0) {
      throw falha("summary.irrf", "irrf nao pode ser negativo", "NOTA_LOCAL_INVALIDA");
    }

    const totalNetAbs = centavos(resumo.r.total_liquido, "summary.total_liquido");
    const totalNet = sinalCentavos(
      totalNetAbs,
      resumo.dc.total_liquido_dc,
      "summary.total_liquido_dc"
    );
    if (typeof nota.total_liquido !== "number" || !Number.isSafeInteger(nota.total_liquido)) {
      throw falha("nota.total_liquido", "total liquido local ausente ou invalido", "NOTA_LOCAL_INVALIDA");
    }
    if (nota.total_liquido !== totalNet) {
      throw falha(
        "nota.total_liquido",
        "total liquido local diverge do resumo (" + nota.total_liquido + " != " + totalNet + ")",
        "TOTAL_DIVERGENTE"
      );
    }

    let totalConference = null;
    const conferenceVazia = resumo.r.total_conferencia === null ||
      resumo.r.total_conferencia === undefined ||
      (typeof resumo.r.total_conferencia === "string" && resumo.r.total_conferencia.trim() === "");
    if (!conferenceVazia) {
      const conferenceAbs = centavos(resumo.r.total_conferencia, "summary.total_conferencia");
      totalConference = sinalCentavos(
        conferenceAbs,
        resumo.dc.total_conferencia_dc,
        "summary.total_conferencia_dc"
      );
    }
    if (totalConference === null) {
      if (nota.total_conferencia !== null && nota.total_conferencia !== undefined) {
        throw falha(
          "nota.total_conferencia",
          "nota guarda total_conferencia sem valor correspondente no resumo",
          "TOTAL_DIVERGENTE"
        );
      }
    } else if (nota.total_conferencia !== totalConference) {
      throw falha(
        "nota.total_conferencia",
        "total de conferencia local diverge do resumo (" +
          nota.total_conferencia + " != " + totalConference + ")",
        "TOTAL_DIVERGENTE"
      );
    }

    const grossSigned = sinalCentavos(
      grossAbs,
      resumo.dc.valor_negocios_dc,
      "summary.valor_negocios_dc"
    );
    let somaLinhas = 0;
    nota.linhas.forEach(function (linha, indice) {
      somaLinhas += valorLinhaSigned(linha, indice);
    });

    /* Aritmetica bloqueante do contrato local (MIGRATION_06, §5.2 e §7.5):
       a soma assinada das linhas fecha com o valor dos negocios assinado e
       o total liquido e o valor dos negocios menos custos e IRRF Day Trade,
       que e informado separadamente de total_custos. Todos os valores estao
       em centavos inteiros, portanto a comparacao e exata e uma diferenca de
       um centavo ja bloqueia. total_conference permanece independente e
       nao entra em nenhuma das duas igualdades. */
    if (somaLinhas !== grossSigned) {
      throw falha(
        "summary.valor_negocios",
        "soma assinada das linhas (" + somaLinhas +
        ") difere do valor dos negocios assinado (" + grossSigned + ").",
        "TOTAL_DIVERGENTE"
      );
    }
    const totalLiquidoEsperado = grossSigned - costsAbs - irrfDtAbs;
    if (totalLiquidoEsperado !== totalNet) {
      throw falha(
        "summary.total_net",
        "valor dos negocios menos custos e IRRF Day Trade (" +
          totalLiquidoEsperado + ") difere de total_net (" + totalNet + ").",
        "TOTAL_DIVERGENTE"
      );
    }

    const avisos = [];

    return {
      notaRemota: notaRemota,
      conversoes: preparada.conversoes,
      irrfVazio: irrfVazio,
      totais: {
        gross_value: grossAbs,
        gross_value_signed: grossSigned,
        total_costs: costsAbs,
        irrf: irrfAbs,
        irrf_day_trade: irrfDtAbs,
        total_net: totalNet,
        total_conference: totalConference,
        sum_lines_signed: somaLinhas
      },
      avisos: avisos
    };
  }

  function indexarInstrumentos(instrumentos, tickers) {
    if (!Array.isArray(instrumentos)) {
      throw falha("instrumentos", "lista de instrumentos invalida", "CATALOGO_INVALIDO");
    }
    const mapa = new Map();
    const normalizados = [];
    instrumentos.forEach(function (row, indice) {
      if (!ehObjeto(row)) {
        throw falha("instrumentos", "instrumento " + (indice + 1) + " invalido", "CATALOGO_INVALIDO");
      }
      const chave = chaveTicker(row.ticker);
      if (chave === "") {
        throw falha("instrumentos", "instrumento sem ticker", "CATALOGO_INVALIDO");
      }
      if (mapa.has(chave)) {
        throw falha(
          "instrumentos",
          "mais de um instrumento para o ticker " + chave,
          "CATALOGO_AMBIGUO"
        );
      }
      const item = {
        id: uuid(row.id, "instrumento.id"),
        ticker: textoObrigatorio(row.ticker, "instrumento.ticker"),
        asset_category: row.asset_category === undefined || row.asset_category === null
          ? null
          : textoObrigatorio(row.asset_category, "instrumento.asset_category"),
        expiry_date: row.expiry_date === undefined || row.expiry_date === null
          ? null
          : String(row.expiry_date)
      };
      mapa.set(chave, item);
      normalizados.push(item);
    });

    const porTicker = {};
    const usados = [];
    (tickers || []).forEach(function (ticker) {
      const chave = chaveTicker(ticker);
      if (chave === "") {
        throw falha("nota.linhas", "linha sem ticker", "NOTA_LOCAL_INVALIDA");
      }
      if (!porTicker[chave]) {
        const encontrado = mapa.get(chave);
        if (!encontrado) {
          throw falha(
            "instrumentos",
            "instrumento ausente no catalogo para " + chave,
            "INSTRUMENTO_AUSENTE"
          );
        }
        porTicker[chave] = encontrado;
        usados.push(encontrado);
      }
    });

    return { porTicker: porTicker, usados: usados, todos: normalizados };
  }

  function validarBrokerConta(broker, conta) {
    if (!ehObjeto(broker)) {
      throw falha("broker", "corretora nao resolvida", "CATALOGO_AUSENTE");
    }
    if (!ehObjeto(conta)) {
      throw falha("conta", "conta nao resolvida", "CATALOGO_AUSENTE");
    }
    const brokerId = uuid(broker.id, "broker.id");
    const contaId = uuid(conta.id, "conta.id");
    const contaBrokerId = uuid(conta.broker_id, "conta.broker_id");
    if (contaBrokerId !== brokerId) {
      throw falha("conta.broker_id", "conta nao pertence a corretora resolvida", "CATALOGO_DIVERGENTE");
    }
    return { brokerId: brokerId, contaId: contaId };
  }

  async function resolverCatalogos(catalogo, opcoesAuth, parametros) {
    parametros = parametros || {};
    if (!catalogo ||
        typeof catalogo.localizarCorretora !== "function" ||
        typeof catalogo.localizarConta !== "function" ||
        typeof catalogo.listarInstrumentos !== "function") {
      throw falha("catalogo", "modulo de catalogos indisponivel", "CATALOGO_INDISPONIVEL");
    }
    const nomeCorretora = textoObrigatorio(parametros.corretora, "corretora");
    const labelConta = textoObrigatorio(parametros.conta, "conta");
    const tickers = Array.isArray(parametros.tickers) ? parametros.tickers : [];

    const broker = await catalogo.localizarCorretora(nomeCorretora, opcoesAuth);
    if (!broker) {
      throw falha(
        "corretora",
        "corretora " + JSON.stringify(nomeCorretora) + " nao encontrada no catalogo",
        "CATALOGO_AUSENTE"
      );
    }
    const brokerId = uuid(broker.id, "broker.id");
    const conta = await catalogo.localizarConta(brokerId, labelConta, opcoesAuth);
    if (!conta) {
      throw falha(
        "conta",
        "conta " + JSON.stringify(labelConta) + " nao encontrada para a corretora",
        "CATALOGO_AUSENTE"
      );
    }
    const ids = validarBrokerConta(broker, conta);
    const instrumentos = await catalogo.listarInstrumentos(opcoesAuth);
    const indexados = indexarInstrumentos(instrumentos, tickers);

    return {
      broker: { id: ids.brokerId, name: broker.name || nomeCorretora },
      conta: { id: ids.contaId, broker_id: ids.brokerId, label: conta.label || labelConta },
      instrumentos: indexados.todos,
      porTicker: indexados.porTicker,
      usados: indexados.usados
    };
  }

  function reais(centavosValor) {
    return centavosValor / 100;
  }

  function prepararPrevia(opcoes) {
    opcoes = opcoes || {};
    const analise = analisarNotaLocal(opcoes.nota);

    if (analise.irrfVazio && opcoes.irrfVazioComoZero !== true) {
      const erro = falha(
        "summary.irrf",
        "IRRF vazio exige confirmacao explicita: o contrato remoto exige numero >= 0 " +
        "e nao representa ausencia. Confirme que a nota nao teve retencao para enviar 0,00.",
        "IRRF_VAZIO_CONFIRMACAO"
      );
      erro.irrfVazio = true;
      throw erro;
    }

    const ids = validarBrokerConta(opcoes.broker, opcoes.conta);
    const tickers = analise.notaRemota.linhas.map(function (linha) {
      return linha.mercadoria;
    });
    const indexados = indexarInstrumentos(opcoes.instrumentos, tickers);
    const irrfConfirmado = analise.irrfVazio && opcoes.irrfVazioComoZero === true;

    const envelope = (opcoes.rpc || clienteRpc).prepararEnvelopeFiscal({
      nota: analise.notaRemota,
      brokerId: ids.brokerId,
      accountId: ids.contaId,
      supersedesId: opcoes.supersedesId,
      substitui: opcoes.substitui === true,
      irrfVazioComoZero: irrfConfirmado
    });

    const conteudo = envelope.p_content;
    const validacoes = [];
    validacoes.push(conferir("header.broker_id", ids.brokerId, conteudo.header.broker_id));
    validacoes.push(conferir("header.account_id", ids.contaId, conteudo.header.account_id));
    validacoes.push(conferir("header.mode", analise.notaRemota.modo, conteudo.header.mode));
    validacoes.push(conferir(
      "header.note_number",
      analise.notaRemota.nr_nota,
      conteudo.header.note_number
    ));
    validacoes.push(conferir(
      "header.note_sheet",
      Number(analise.notaRemota.folha),
      conteudo.header.note_sheet
    ));
    validacoes.push(conferir(
      "header.trade_date",
      analise.notaRemota.data_pregao,
      conteudo.header.trade_date
    ));
    validacoes.push(conferir("lines.length", analise.notaRemota.linhas.length, conteudo.lines.length));

    validacoes.push(conferir(
      "summary.total_net",
      reais(analise.totais.total_net),
      conteudo.summary.total_net
    ));
    validacoes.push(conferir(
      "summary.total_conference",
      analise.totais.total_conference === null
        ? null
        : reais(analise.totais.total_conference),
      conteudo.summary.total_conference
    ));
    validacoes.push(conferir(
      "summary.gross_value",
      reais(analise.totais.gross_value),
      conteudo.summary.gross_value
    ));
    validacoes.push(conferir(
      "summary.total_costs",
      reais(analise.totais.total_costs),
      conteudo.summary.total_costs
    ));
    validacoes.push(conferir(
      "summary.irrf_day_trade",
      reais(analise.totais.irrf_day_trade),
      conteudo.summary.irrf_day_trade
    ));
    validacoes.push(conferir(
      "summary.irrf",
      irrfConfirmado ? 0 : reais(analise.totais.irrf),
      conteudo.summary.irrf
    ));

    const idsLinhas = new Set();
    conteudo.lines.forEach(function (linha, indice) {
      const campo = "lines[" + indice + "]";
      validacoes.push(conferir(
        campo + ".line_number",
        indice + 1,
        linha.line_number
      ));
      validacoes.push(conferir(
        campo + ".modality",
        analise.notaRemota.linhas[indice].modalidade,
        linha.modality
      ));
      validacoes.push(conferir(
        campo + ".ticker",
        chaveTicker(analise.notaRemota.linhas[indice].mercadoria),
        chaveTicker(linha.ticker)
      ));
      if (idsLinhas.has(linha.client_line_id)) {
        validacoes.push({
          campo: campo + ".client_line_id",
          esperado: "unico",
          obtido: "duplicado",
          ok: false
        });
      }
      idsLinhas.add(linha.client_line_id);
      const instrumento = indexados.porTicker[chaveTicker(linha.ticker)];
      validacoes.push(conferir(
        campo + ".instrumento",
        chaveTicker(instrumento.ticker),
        chaveTicker(linha.ticker)
      ));
    });

    const falhas = validacoes.filter(function (item) { return item.ok !== true; });
    if (falhas.length) {
      const erro = falha(
        "preparacao",
        "envelope candidato nao passou na conferencia de campos/totais",
        "ENVELOPE_DIVERGENTE"
      );
      erro.validacoes = validacoes;
      throw erro;
    }

    const avisos = analise.avisos.slice();
    if (analise.conversoes.length) {
      avisos.push(
        "Modalidade derivada de \"tipo: DAY TRADE\" apenas no payload remoto; " +
        "a nota local/backup permanece inalterada."
      );
    }
    if (irrfConfirmado) {
      avisos.push(
        "IRRF vazio convertido em 0,00 por confirmacao explicita; " +
        "o contrato exige numero >= 0 e nao aceita null."
      );
    }
    if (analise.totais.total_conference !== null) {
      avisos.push(
        "total_conference e apenas conferencia e conserva o proprio marcador D/C; " +
        "o saldo da nota vem exclusivamente de total_net."
      );
    }

    return {
      envelope: envelope,
      json: JSON.stringify(envelope, null, 2),
      nota: analise.notaRemota,
      notaOriginal: opcoes.nota,
      conversoes: analise.conversoes,
      irrfVazio: analise.irrfVazio,
      irrfVazioComoZero: irrfConfirmado,
      broker: opcoes.broker,
      conta: opcoes.conta,
      instrumentos: indexados.usados,
      porTicker: indexados.porTicker,
      totais: analise.totais,
      validacoes: validacoes,
      avisos: avisos
    };
  }

  return {
    analisarNotaLocal: analisarNotaLocal,
    prepararNotaRemota: prepararNotaRemota,
    indexarInstrumentos: indexarInstrumentos,
    resolverCatalogos: resolverCatalogos,
    prepararPrevia: prepararPrevia
  };
});

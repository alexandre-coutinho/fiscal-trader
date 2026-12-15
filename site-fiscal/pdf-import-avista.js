/* Leitor específico Clear — ações à vista.
 * Recebe o layout textual já extraído pelo PDF.js local. Não lê arquivos,
 * não acessa DOM/rede e não calcula resultado fiscal.
 */
(function (root, factory) {
  "use strict";
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FiscalPdfImportAvista = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (root) {
  "use strict";

  const LAYOUT_ID = "clear_avista";
  const LAYOUT_VERSION = "1";
  const PARSER_VERSION = "1.0.1";
  const CABECALHO = [
    { chave: "negociacao", frase: ["NEGOCIACAO"] },
    { chave: "lado", frase: ["C", "V"], compacto: "CV" },
    { chave: "tipo_mercado", frase: ["TIPO", "MERCADO"] },
    { chave: "prazo", frase: ["PRAZO"] },
    { chave: "especificacao", frase: ["ESPECIFICACAO", "DO", "TITULO"] },
    { chave: "observacao", frase: ["OBS"] },
    { chave: "quantidade", frase: ["QUANTIDADE"] },
    { chave: "preco", frase: ["PRECO", "AJUSTE"] },
    { chave: "valor", frase: ["VALOR", "OPERACAO", "AJUSTE"] },
    { chave: "dc", frase: ["D", "C"], compacto: "DC" }
  ];

  const NEGOCIOS = [
    { chave: "debentures", aliases: [["DEBENTURES"]] },
    { chave: "vendas_a_vista", aliases: [["VENDAS", "A", "VISTA"]] },
    { chave: "compras_a_vista", aliases: [["COMPRAS", "A", "VISTA"]] },
    { chave: "opcoes_compras", aliases: [["OPCOES", "COMPRAS"]] },
    { chave: "opcoes_vendas", aliases: [["OPCOES", "VENDAS"]] },
    { chave: "operacoes_a_termo", aliases: [["OPERACOES", "A", "TERMO"]] },
    { chave: "titulos_publicos", aliases: [["VALOR", "DAS", "OPER", "C", "TITULOS", "PUBL"], ["VALOR", "DAS", "OPER", "C", "TITULOS", "PUBLICOS"], ["VALOR", "DAS", "OPERACOES", "COM", "TITULOS", "PUBLICOS"]] },
    { chave: "valor_operacoes", aliases: [["VALOR", "DAS", "OPERACOES"]] }
  ];

  const FINANCEIRO = [
    { grupo: "clearing", chave: "valor_liquido_operacoes", aliases: [["VALOR", "LIQUIDO", "DAS", "OPERACOES"]] },
    { grupo: "clearing", chave: "taxa_liquidacao", aliases: [["TAXA", "DE", "LIQUIDACAO"]] },
    { grupo: "clearing", chave: "taxa_registro", aliases: [["TAXA", "DE", "REGISTRO"], ["TAXA", "REGISTRO"]] },
    { grupo: "clearing", chave: "total_cblc", aliases: [["TOTAL", "CBLC"]] },
    { grupo: "bolsa", chave: "taxa_termo_opcoes", aliases: [["TAXA", "DE", "TERMOOPCOES"], ["TAXA", "TERMOOPCOES"], ["TAXA", "DE", "TERMO", "OPCOES"], ["TAXA", "TERMO", "OPCOES"]] },
    { grupo: "bolsa", chave: "taxa_ana", aliases: [["TAXA", "ANA"]] },
    { grupo: "bolsa", chave: "emolumentos", aliases: [["EMOLUMENTOS"]] },
    { grupo: "bolsa", chave: "taxa_transferencia_ativos", aliases: [["TAXA", "DE", "TRANSF", "DE", "ATIVOS"], ["TAXA", "DE", "TRANSFERENCIA", "DE", "ATIVOS"]] },
    { grupo: "bolsa", chave: "total_bovespa_soma", aliases: [["TOTAL", "BOVESPA", "SOMA"]] },
    { grupo: "custos_operacionais", chave: "taxa_operacional", aliases: [["TAXA", "OPERACIONAL"]] },
    { grupo: "custos_operacionais", chave: "execucao", aliases: [["EXECUCAO"]] },
    { grupo: "custos_operacionais", chave: "taxa_custodia", aliases: [["TAXA", "DE", "CUSTODIA"], ["TAXA", "CUSTODIA"]] },
    { grupo: "custos_operacionais", chave: "impostos", aliases: [["IMPOSTOS"]] },
    { grupo: "custos_operacionais", chave: "irrf_operacoes", aliases: [["IRRF", "S", "OPERACOES"], ["IRRF", "S", "OPERACOES", "BASE"]] },
    { grupo: "custos_operacionais", chave: "outros", aliases: [["OUTROS"]] },
    { grupo: "custos_operacionais", chave: "total_custos_despesas", aliases: [["TOTAL", "CUSTOS", "DESPESAS"]] },
    { grupo: "liquidacao", chave: "liquido_para", aliases: [["LIQUIDO", "PARA"]] }
  ];

  function normalizar(texto) {
    return String(texto == null ? "" : texto)
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[\u2212\u2013\u2014]/g, "-")
      .replace(/\u00a0/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .toUpperCase();
  }

  function compacto(texto) {
    return normalizar(texto).replace(/[^A-Z0-9]/g, "");
  }

  function textoTokens(tokens) {
    return (tokens || []).slice().sort(function (a, b) { return a.x - b.x; })
      .map(function (t) { return String(t.texto || ""); }).join(" ")
      .replace(/\s+/g, " ").trim();
  }

  function construirLinhasLocal(layout) {
    const linhas = [];
    (layout && layout.paginas || []).forEach(function (pagina) {
      const itens = (pagina.itens || []).slice().sort(function (a, b) {
        return (Number(a.top) - Number(b.top)) || (Number(a.x) - Number(b.x));
      });
      const grupos = [];
      itens.forEach(function (item) {
        const tolerancia = Math.max(2, Math.min(5, (Number(item.height) || 10) * 0.45));
        let grupo = grupos.find(function (g) { return Math.abs(g.top - item.top) <= tolerancia; });
        if (!grupo) { grupo = { top: item.top, itens: [] }; grupos.push(grupo); }
        grupo.itens.push(item);
      });
      grupos.sort(function (a, b) { return a.top - b.top; });
      grupos.forEach(function (grupo) {
        const tokens = [];
        const ordenados = grupo.itens.sort(function (a, b) { return a.x - b.x; });
        ordenados.forEach(function (item) {
          const bruto = String(item.str || "");
          const re = /\S+/g;
          let m;
          while ((m = re.exec(bruto)) !== null) {
            const proporcao = bruto.length ? (Number(item.width) || 0) / bruto.length : 0;
            tokens.push({
              texto: m[0],
              normalizado: normalizar(m[0]),
              x: Number(item.x) + m.index * proporcao,
              largura: m[0].length * proporcao,
              top: grupo.top
            });
          }
        });
        if (!tokens.length) return;
        const texto = textoTokens(tokens);
        linhas.push({
          pagina: pagina.numero,
          largura: pagina.largura,
          altura: pagina.altura,
          top: grupo.top,
          xIni: tokens[0].x,
          xFim: tokens[tokens.length - 1].x + tokens[tokens.length - 1].largura,
          texto: texto,
          normalizado: normalizar(texto),
          tokens: tokens
        });
      });
    });
    linhas.sort(function (a, b) { return (a.pagina - b.pagina) || (a.top - b.top); });
    linhas.forEach(function (linha, i) { linha.indice = i; });
    return linhas;
  }

  function construirLinhas(layout) {
    const comum = root && root.FiscalPdfImport;
    if (comum && typeof comum.construirLinhas === "function") {
      return comum.construirLinhas(layout);
    }
    return construirLinhasLocal(layout);
  }

  function sequenciaEncontrada(tokens, frase) {
    const desejados = frase.map(compacto).filter(Boolean);
    const compactados = (tokens || []).map(function (t, indice) {
      return { valor: compacto(t.texto), indice: indice, token: t };
    }).filter(function (item) { return !!item.valor; });
    for (let i = 0; i + desejados.length <= compactados.length; i++) {
      let ok = true;
      for (let j = 0; j < desejados.length; j++) {
        if (compactados[i + j].valor !== desejados[j]) { ok = false; break; }
      }
      if (ok) {
        return {
          inicio: compactados[i].indice,
          fim: compactados[i + desejados.length - 1].indice,
          token: compactados[i].token
        };
      }
    }
    return null;
  }

  function encontrarCabecalhos(linhas) {
    const encontrados = [];
    for (let i = 0; i < linhas.length; i++) {
      if (encontrados.some(function (c) {
        return c.pagina === linhas[i].pagina && i >= c.indice && i <= c.fimIndice;
      })) continue;
      const janela = linhas.slice(i, Math.min(i + 3, linhas.length));
      const mesmaPagina = janela.every(function (l) { return l.pagina === linhas[i].pagina; });
      if (!mesmaPagina) continue;
      const tokens = [];
      janela.forEach(function (l) { tokens.push.apply(tokens, l.tokens); });
      const texto = normalizar(janela.map(function (l) { return l.texto; }).join(" "));
      const obrigatorias = [
        ["C/V"], ["TIPO", "MERCADO"], ["ESPECIFICACAO"], ["QUANTIDADE"],
        ["PRECO"], ["VALOR", "OPERACAO"], ["D/C"]
      ];
      if (!obrigatorias.every(function (f) { return !!sequenciaEncontrada(tokens, f); })) continue;
      const futuras = /MERCADORIA/.test(texto) && /VENCIMENTO/.test(texto);
      if (futuras) continue;

      const ancoras = {};
      CABECALHO.forEach(function (def) {
        const achado = def.compacto
          ? (function () {
              const indice = tokens.findIndex(function (t) { return compacto(t.texto) === def.compacto; });
              return indice >= 0 ? { inicio: indice, fim: indice, token: tokens[indice] } : null;
            })()
          : sequenciaEncontrada(tokens, def.frase);
        if (achado) ancoras[def.chave] = { chave: def.chave, x: achado.token.x };
      });
      if (!ancoras.lado || !ancoras.tipo_mercado || !ancoras.especificacao ||
          !ancoras.quantidade || !ancoras.preco || !ancoras.valor || !ancoras.dc) continue;
      const marcadoresCabecalho = new Set([
        "CV", "TIPO", "MERCADO", "PRAZO", "ESPECIFICACAO", "DO", "TITULO",
        "OBS", "QUANTIDADE", "PRECO", "AJUSTE", "VALOR", "OPERACAO", "DC"
      ]);
      const linhasCabecalho = janela.filter(function (l) {
        return l.tokens.some(function (t) {
          return marcadoresCabecalho.has(compacto(t.texto));
        });
      });
      if (!linhasCabecalho.length) continue;
      const fimIndice = Math.max.apply(null, linhasCabecalho.map(function (l) { return l.indice; }));
      encontrados.push({ pagina: linhas[i].pagina, indice: i, fimIndice: fimIndice, ancoras: ancoras });
    }
    return encontrados;
  }

  function encontrarCabecalho(linhas) {
    return encontrarCabecalhos(linhas)[0] || null;
  }

  function detectarLayout(layout) {
    const linhas = construirLinhas(layout);
    return encontrarCabecalhos(linhas).length ? LAYOUT_ID + "_v" + LAYOUT_VERSION : null;
  }

  function montarCelulas(linha, ancoras) {
    const ordenadas = Object.keys(ancoras).map(function (k) { return ancoras[k]; })
      .sort(function (a, b) { return a.x - b.x; });
    const celulas = {};
    ordenadas.forEach(function (a) { celulas[a.chave] = []; });
    (linha.tokens || []).forEach(function (token) {
      const centro = token.x + (Number(token.largura) || 0) / 2;
      let escolhido = null;
      for (let i = 0; i < ordenadas.length; i++) {
        const chave = ordenadas[i].chave;
        const chaveNumericaAlinhada = ["quantidade", "preco", "valor"].indexOf(chave) >= 0;
        const limite = i + 1 < ordenadas.length
          ? (chave === "especificacao"
            ? ordenadas[i + 1].x - 12
            : chaveNumericaAlinhada
              ? ordenadas[i + 1].x
              : (ordenadas[i].x + ordenadas[i + 1].x) / 2)
          : Infinity;
        if (centro >= ordenadas[i].x - 0.5 && centro < limite) {
          escolhido = ordenadas[i].chave;
          break;
        }
      }
      if (escolhido) celulas[escolhido].push(token);
    });
    const resultado = {};
    Object.keys(celulas).forEach(function (k) { resultado[k] = textoTokens(celulas[k]); });
    return { tokens: celulas, texto: resultado };
  }

  function normalizarValor(texto) {
    let bruto = String(texto == null ? "" : texto).trim()
      .replace(/^R\$\s*/i, "").replace(/\s/g, "");
    if (!bruto) return null;
    if (!/^[+-]?(?:\d{1,3}(?:\.\d{3})+|\d+)(?:,\d{1,2})?$/.test(bruto)) return null;
    const numero = Number(bruto.replace(/\./g, "").replace(",", "."));
    if (!Number.isFinite(numero)) return null;
    const centavos = Math.round(numero * 100);
    const absoluto = Math.abs(centavos);
    const partes = (absoluto / 100).toFixed(2).split(".");
    partes[0] = partes[0].replace(/\B(?=(\d{3})+(?!\d))/g, ".");
    return (centavos < 0 ? "-" : "") + partes[0] + "," + partes[1];
  }

  function normalizarQuantidade(texto) {
    const bruto = String(texto == null ? "" : texto).trim().replace(/\s/g, "");
    if (!/^(?:\d{1,3}(?:\.\d{3})+|\d+)$/.test(bruto)) return null;
    const numero = Number(bruto.replace(/\./g, ""));
    return Number.isSafeInteger(numero) && numero > 0 ? String(numero) : null;
  }

  function valoresNumericos(tokens) {
    const valores = [];
    (tokens || []).forEach(function (token, indice) {
      const valor = normalizarValor(token.texto);
      if (valor !== null) valores.push({ valor: valor, indice: indice });
      else {
        const colado = /^(.+?)([DC])$/i.exec(String(token.texto || ""));
        if (colado) {
          const valorColado = normalizarValor(colado[1]);
          if (valorColado !== null) valores.push({ valor: valorColado, indice: indice, dc: colado[2].toUpperCase() });
        }
      }
    });
    return valores;
  }

  function valorDaCelula(tokens) {
    const encontrados = valoresNumericos(tokens);
    return encontrados.length === 1 ? encontrados[0].valor : null;
  }

  function dcDaCelula(tokens) {
    const lista = tokens || [];
    const dcs = lista.map(function (t) { return compacto(t.texto); }).filter(function (s) { return s === "D" || s === "C"; });
    if (dcs.length === 1) return dcs[0];
    const valores = valoresNumericos(lista);
    const colados = valores.filter(function (v) { return !!v.dc; });
    return colados.length === 1 ? colados[0].dc : null;
  }

  function tickerCandidato(especificacao) {
    const encontrados = String(especificacao || "").toUpperCase().match(/\b[A-Z]{4}\d{1,2}\b/g) || [];
    const unicos = Array.from(new Set(encontrados));
    return unicos.length === 1 ? unicos[0] : null;
  }

  function ehInicioResumo(linha) {
    return /RESUMO\s+DOS\s+NEGOCIOS|RESUMO\s+FINANCEIRO|ESPECIFICACOES\s+DIVERSAS/.test(linha.normalizado || "");
  }

  function interpretarOperacoes(linhas, cabecalhos, avisos) {
    const resultado = [];
    const candidatas = [];
    for (let h = 0; h < cabecalhos.length; h++) {
      const cabecalho = cabecalhos[h];
      const proximoCabecalho = cabecalhos.find(function (c) {
        return c.pagina === cabecalho.pagina && c.indice > cabecalho.indice;
      });
      for (const linha of linhas) {
        if (linha.pagina !== cabecalho.pagina || linha.indice <= cabecalho.fimIndice) continue;
        if (proximoCabecalho && linha.indice >= proximoCabecalho.indice) break;
        if (ehInicioResumo(linha)) break;
      const celulas = montarCelulas(linha, cabecalho.ancoras);
      const lado = String(celulas.texto.lado || "").trim().toUpperCase();
      if (lado !== "C" && lado !== "V") continue;

      const tipoMercado = String(celulas.texto.tipo_mercado || "").trim();
      const tipoNormalizado = normalizar(tipoMercado);
      const especificacao = String(celulas.texto.especificacao || "").trim();
      const quantidade = normalizarQuantidade(celulas.texto.quantidade);
      const preco = valorDaCelula(celulas.tokens.preco);
      const valor = valorDaCelula(celulas.tokens.valor);
      const dc = dcDaCelula(celulas.tokens.dc);
      const ticker = tickerCandidato(especificacao);
      const negociacao = String(celulas.texto.negociacao || "").trim();
      const prazo = String(celulas.texto.prazo || "").trim();
      const observacao = String(celulas.texto.observacao || "").trim();
      const mercadoAceito = ["VISTA", "FRACIONARIO"].indexOf(tipoNormalizado) >= 0;

      const operacao = {
        numero: resultado.length + 1,
        negociacao: negociacao,
        lado: lado,
        tipo_mercado: tipoMercado,
        prazo: prazo,
        especificacao_titulo: especificacao,
        observacao: observacao,
        ticker_candidato: ticker,
        ticker_confirmado: null,
        quantidade: quantidade,
        preco: preco,
        valor: valor,
        dc: dc,
        modalidade_fiscal: "nao_classificado",
        estrategia_operacional: "nao_informada"
      };
      resultado.push(operacao);
      if (ticker) candidatas.push(ticker);
      const faltantes = [];
      if (!mercadoAceito) faltantes.push("tipo de mercado à vista/fracionário");
      if (!especificacao) faltantes.push("especificação do título");
      if (!quantidade) faltantes.push("quantidade");
      if (!preco) faltantes.push("preço");
      if (!valor) faltantes.push("valor da operação");
      if (!dc) faltantes.push("D/C");
      if (faltantes.length) {
        avisos.push({
          nivel: "atencao",
          campo: "Operação " + operacao.numero,
          mensagem: "Campo(s) não identificado(s): " + faltantes.join(", ") + ". Confira a linha antes de salvar."
        });
      }
      if (tipoNormalizado && !mercadoAceito) {
        avisos.push({
          nivel: "erro",
          campo: "Operação " + operacao.numero,
          mensagem: "Tipo de mercado incompatível com o leitor de ações à vista; a nota não pode ser tratada como spot."
        });
      }
      if (!ticker) {
        avisos.push({
          nivel: "atencao",
          campo: "Ticker da operação " + operacao.numero,
          mensagem: "Não foi encontrado ticker explícito na especificação do título. O texto descritivo não será convertido em ticker; selecione/confirme o instrumento no formulário."
        });
      }
      }
    }
    if (resultado.length > 0 && candidatas.length && new Set(candidatas).size > 1) {
      avisos.push({
        nivel: "atencao",
        campo: "Ticker",
        mensagem: "Mais de um ticker candidato foi identificado. Todos exigem confirmação individual no catálogo."
      });
    }
    if (!resultado.length) {
      avisos.push({
        nivel: "erro",
        campo: "Negociações",
        mensagem: "O cabeçalho Clear à vista foi reconhecido, mas nenhuma linha de operação pôde ser associada às colunas."
      });
    }
    return resultado;
  }

  function extrairDataIso(texto) {
    const m = /(\d{2})\/(\d{2})\/(\d{4})/.exec(String(texto || ""));
    if (!m) return null;
    const dia = Number(m[1]), mes = Number(m[2]), ano = Number(m[3]);
    const d = new Date(Date.UTC(ano, mes - 1, dia));
    if (d.getUTCFullYear() !== ano || d.getUTCMonth() !== mes - 1 || d.getUTCDate() !== dia) return null;
    return m[3] + "-" + m[2] + "-" + m[1];
  }

  function extrairDadosGerais(linhas, avisos) {
    const texto = linhas.map(function (l) { return l.texto; }).join(" ");
    const normal = normalizar(texto);
    const dados = {
      corretora: /CLEAR\s+CTVM/.test(normal) ? "CLEAR CTVM S/A" : "",
      cnpj: "",
      nr_nota: "",
      folha: "",
      data_pregao: "",
      nr_corretora: ""
    };
    const cnpj = /(\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2})/.exec(texto);
    if (cnpj) dados.cnpj = cnpj[1];
    // Na nota Clear, os rótulos "Nr. nota", "Folha" e "Data pregão"
    // ficam em uma linha e os respectivos valores na linha logo abaixo.
    // A busca no texto integral da página aceita ambos os arranjos sem
    // depender de os valores estarem na mesma linha visual dos rótulos.
    const textoNormalizado = normalizar(texto);
    // Primeiro tenta os metadados em texto corrido. No PDF Clear original,
    // porém, o CNPJ aparece entre os rótulos e a linha dos valores. Nesse
    // caso, usa as colunas X dos rótulos para associar a linha seguinte.
    let m = /NR\.?\s*NOTA\s+FOLHA\s+DATA\s+(?:DO\s+)?PREGAO\s+(\d{4,})\s+(\d{1,4})\s+(\d{2}\/\d{2}\/\d{4})/.exec(textoNormalizado);
    if (m) {
      dados.nr_nota = m[1];
      dados.folha = m[2];
      dados.data_pregao = extrairDataIso(m[3]) || "";
    } else {
      const linhaRotulos = linhas.find(function (linha) {
        const n = normalizar(linha.texto);
        return /NR\.?\s+NOTA/.test(n) && /FOLHA/.test(n) && /DATA/.test(n) && /PREGAO/.test(n);
      });
      if (linhaRotulos) {
        const localizarRotulo = function (aliases) {
          const tokens = linhaRotulos.tokens || [];
          for (let i = 0; i < tokens.length; i++) {
            const frase = tokens.slice(i, i + aliases.length).map(function (t) { return compacto(t.texto); });
            if (aliases.every(function (alias, j) { return frase[j] === compacto(alias); })) return tokens[i];
          }
          return null;
        };
        const xNota = localizarRotulo(["Nr.", "nota"]);
        const xFolha = localizarRotulo(["Folha"]);
        const xData = localizarRotulo(["Data"]);
        const linhaValores = linhas.find(function (linha) {
          return linha.pagina === linhaRotulos.pagina &&
            linha.top > linhaRotulos.top &&
            linha.top - linhaRotulos.top <= 16;
        });
        if (linhaValores && xNota && xFolha && xData) {
          const tokens = linhaValores.tokens || [];
          const entre = function (token, inicio, fim) {
            const centro = token.x + (Number(token.largura) || 0) / 2;
            return centro >= inicio && centro < fim;
          };
          const tokenNota = tokens.find(function (t) {
            return entre(t, xNota.x - 1, xFolha.x - 1) && /^\d{4,}$/.test(String(t.texto || ""));
          });
          const tokenFolha = tokens.find(function (t) {
            return entre(t, xFolha.x - 1, xData.x - 1) && /^\d{1,4}$/.test(String(t.texto || ""));
          });
          const tokenData = tokens.find(function (t) {
            return t.x >= xData.x - 1 && !!extrairDataIso(t.texto);
          });
          if (tokenNota) dados.nr_nota = tokenNota.texto;
          if (tokenFolha) dados.folha = tokenFolha.texto;
          if (tokenData) dados.data_pregao = extrairDataIso(tokenData.texto) || "";
        }
      }
      if (!dados.nr_nota) {
        m = /NR\.?\s*NOTA\s*[:.]?\s*(\d{4,})/.exec(textoNormalizado);
        if (m) dados.nr_nota = m[1];
      }
      if (!dados.folha) {
        m = /FOLHA\s*[:.]?\s*(\d{1,4})/.exec(textoNormalizado);
        if (m) dados.folha = m[1];
      }
      if (!dados.data_pregao) {
        m = /DATA\s+(?:DO\s+)?PREGAO\s*[:.]?\s*(\d{2}\/\d{2}\/\d{4})/.exec(textoNormalizado);
        if (m) dados.data_pregao = extrairDataIso(m[1]) || "";
      }
    }
    if (!dados.corretora) avisos.push({
      nivel: "erro", campo: "Corretora",
      mensagem: "O leitor desta versão aceita somente notas do layout Clear CTVM."
    });
    if (!dados.nr_nota) avisos.push({ nivel: "atencao", campo: "Número da nota", mensagem: "Número da nota não identificado; confira antes de salvar." });
    if (!dados.folha) avisos.push({ nivel: "atencao", campo: "Folha", mensagem: "Folha não identificada; confira antes de salvar." });
    if (!dados.data_pregao) avisos.push({ nivel: "atencao", campo: "Data do pregão", mensagem: "Data do pregão não identificada; confira antes de salvar." });
    return dados;
  }

  function acharSplitResumo(linhas) {
    let xNegocios = null;
    let xFinanceiro = null;
    for (const linha of linhas) {
      const tokens = linha.tokens || [];
      for (let i = 0; i < tokens.length; i++) {
        const t = compacto(tokens[i].texto);
        if (t === "RESUMO") {
          const seguintes = tokens.slice(i, i + 3).map(function (x) { return compacto(x.texto); }).join(" ");
          if (/^RESUMO DOS NEGOCIOS/.test(seguinteNorm(tokens.slice(i)))) xNegocios = tokens[i].x;
          if (/^RESUMO FINANCEIRO/.test(seguinteNorm(tokens.slice(i)))) xFinanceiro = tokens[i].x;
        }
      }
    }
    if (xFinanceiro !== null) return Math.max(0, xFinanceiro - 8);
    const larguras = linhas.map(function (l) { return Number(l.largura) || 0; }).filter(Boolean);
    return larguras.length ? Math.max.apply(null, larguras) * 0.52 : 300;
  }

  function seguinteNorm(tokens) {
    return (tokens || []).map(function (t) { return normalizar(t.texto); }).join(" ");
  }

  function aliasEncontrado(tokens, aliases) {
    const compactados = (tokens || []).map(function (t, indice) {
      return { valor: compacto(t.texto), indice: indice };
    }).filter(function (item) { return !!item.valor; });
    for (const alias of aliases) {
      const desejados = alias.map(compacto).filter(Boolean);
      for (let i = 0; i + desejados.length <= compactados.length; i++) {
        let ok = true;
        for (let j = 0; j < desejados.length; j++) {
          if (compactados[i + j].valor !== desejados[j]) { ok = false; break; }
        }
        if (ok) return compactados[i + desejados.length - 1].indice + 1;
      }
    }
    return -1;
  }

  function valorDepoisDoRotulo(tokens, aliases) {
    const fimRotulo = aliasEncontrado(tokens, aliases);
    if (fimRotulo < 0) return null;
    const restantes = tokens.slice(fimRotulo);
    const valores = valoresNumericos(restantes);
    if (!valores.length) return null;
    const ultimo = valores[valores.length - 1];
    let dc = null;
    for (let i = ultimo.indice + 1; i < restantes.length; i++) {
      const token = compacto(restantes[i].texto);
      if (token === "D" || token === "C") { dc = token; break; }
    }
    if (!dc && ultimo.dc) dc = ultimo.dc;
    return { valor: ultimo.valor, dc: dc };
  }

  function linhaTokensNaColuna(linha, split, lado) {
    return (linha.tokens || []).filter(function (t) {
      const centro = t.x + (Number(t.largura) || 0) / 2;
      return lado === "esquerda" ? centro < split : centro >= split;
    }).sort(function (a, b) { return a.x - b.x; });
  }

  function analisarResumo(linhas) {
    const split = acharSplitResumo(linhas);
    const negocios = {};
    NEGOCIOS.forEach(function (campo) { negocios[campo.chave] = null; });
    const financeiro = {
      clearing: {},
      bolsa: {},
      custos_operacionais: {},
      liquidacao: {}
    };
    FINANCEIRO.forEach(function (campo) { financeiro[campo.grupo][campo.chave] = null; });
    let dataLiquidacao = null;

    for (const linha of linhas) {
      const esquerda = linhaTokensNaColuna(linha, split, "esquerda");
      const direita = linhaTokensNaColuna(linha, split, "direita");
      NEGOCIOS.forEach(function (campo) {
        if (negocios[campo.chave] !== null) return;
        const resultado = valorDepoisDoRotulo(esquerda, campo.aliases);
        if (resultado) negocios[campo.chave] = resultado;
      });
      FINANCEIRO.forEach(function (campo) {
        if (financeiro[campo.grupo][campo.chave] !== null) return;
        const resultado = valorDepoisDoRotulo(direita, campo.aliases);
        if (resultado) {
          financeiro[campo.grupo][campo.chave] = resultado;
          if (campo.chave === "liquido_para") {
            const texto = textoTokens(direita);
            dataLiquidacao = extrairDataIso(texto);
          }
        }
      });
    }
    financeiro.liquidacao.data = dataLiquidacao;
    return {
      negocios: negocios,
      financeiro: financeiro,
      observacao: "Valores do documento transcritos para conferência; não representam apuração ou cálculo fiscal."
    };
  }

  function interpretarNota(layout) {
    const linhas = construirLinhas(layout);
    const cabecalhos = encontrarCabecalhos(linhas);
    const cabecalho = cabecalhos[0] || null;
    const avisos = [];
    const erros = [];
    if (!cabecalho) {
      return {
        ok: false, reconhecida: false, perfil: LAYOUT_ID + "_v" + LAYOUT_VERSION,
        erros: [{ nivel: "erro", mensagem: "Layout Clear de ações à vista não reconhecido." }],
        avisos: [], dadosGerais: {}, operacoes: [], linhas: [], resumo: null,
        modo: null, mercado: null, pendentes: []
      };
    }

    const dadosGerais = extrairDadosGerais(linhas, avisos);
    const textoCompleto = normalizar(linhas.map(function (l) { return l.texto; }).join(" "));
    const marcaClear = /CLEAR\s+CTVM/.test(textoCompleto);
    if (!marcaClear) {
      return {
        ok: false, reconhecida: true, perfil: LAYOUT_ID + "_v" + LAYOUT_VERSION,
        erros: [{ nivel: "erro", mensagem: "Este leitor reconhece o formato de nota à vista, mas esta versão só aceita o cabeçalho da Clear CTVM." }],
        avisos: avisos, dadosGerais: dadosGerais, operacoes: [], linhas: [], resumo: null,
        modo: null, mercado: null, pendentes: ["Corretora"]
      };
    }

    const operacoes = interpretarOperacoes(linhas, cabecalhos, avisos);
    const tipoInvalido = operacoes.some(function (o) {
      return !["VISTA", "FRACIONARIO"].includes(normalizar(o.tipo_mercado));
    });
    if (tipoInvalido) erros.push({
      nivel: "erro",
      mensagem: "O documento contém operação cujo tipo de mercado não é VISTA/FRACIONARIO. O leitor não classificará a nota como ações à vista."
    });
    const resumo = analisarResumo(linhas);
    const pendentes = [];
    if (!dadosGerais.nr_nota) pendentes.push("Número da nota");
    if (!dadosGerais.folha) pendentes.push("Folha");
    if (!dadosGerais.data_pregao) pendentes.push("Data do pregão");
    if (!operacoes.length) pendentes.push("Operações");
    operacoes.forEach(function (o, i) {
      if (!o.ticker_candidato) pendentes.push("Ticker da operação " + (i + 1) + " (exige confirmação no catálogo)");
      if (!o.quantidade) pendentes.push("Quantidade da operação " + (i + 1));
      if (!o.preco) pendentes.push("Preço da operação " + (i + 1));
      if (!o.valor) pendentes.push("Valor da operação " + (i + 1));
      if (!o.dc) pendentes.push("D/C da operação " + (i + 1));
    });

    const linhasFormulario = operacoes.map(function (o) {
      return {
        lado: o.lado,
        mercadoria: "",
        qtd: o.quantidade || "",
        preco: o.preco || "",
        tipo: "",
        modalidade: "",
        operational_strategy: "nao_informada",
        valor: o.valor || "",
        dc: o.dc || "",
        taxa: ""
      };
    });
    if (!operacoes.length && !erros.length) erros.push({
      nivel: "erro", mensagem: "Nenhuma operação foi extraída; o formulário não foi alterado."
    });
    const ok = erros.length === 0 && operacoes.length > 0;
    if (operacoes.length) avisos.push({
      nivel: "info", campo: "Classificação",
      mensagem: "Mercado definido pelo layout da nota. Modalidade fiscal permanece não classificada e estratégia operacional não informada; nenhuma delas foi inferida."
    });

    return {
      ok: ok,
      reconhecida: true,
      perfil: LAYOUT_ID + "_v" + LAYOUT_VERSION,
      layoutId: LAYOUT_ID,
      layoutVersion: LAYOUT_VERSION,
      parserVersion: PARSER_VERSION,
      modo: "acoes_a_vista",
      market: "acoes_a_vista",
      entry_model: "acoes_a_vista_v1",
      dadosGerais: dadosGerais,
      operacoes: operacoes,
      linhas: linhasFormulario,
      resumo: resumo,
      avisos: avisos,
      erros: erros,
      pendentes: pendentes,
      contagem: {
        paginas: (layout && layout.paginas || []).length,
        linhasTexto: linhas.length,
        operacoes: operacoes.length
      }
    };
  }

  function diagnosticoEstrutural(layout, resultado) {
    const linhas = construirLinhas(layout);
    const cabecalho = encontrarCabecalho(linhas);
    const operacoes = (resultado && resultado.operacoes) || [];
    const resumo = (resultado && resultado.resumo) || { negocios: {}, financeiro: {} };
    const camposResumo = [];
    Object.keys(resumo.negocios || {}).forEach(function (chave) {
      camposResumo.push({ grupo: "negocios", campo: chave, preenchido: !!resumo.negocios[chave] });
    });
    Object.keys(resumo.financeiro || {}).forEach(function (grupo) {
      if (grupo === "observacao") return;
      const campos = resumo.financeiro[grupo] || {};
      Object.keys(campos).forEach(function (chave) {
        camposResumo.push({ grupo: grupo, campo: chave, preenchido: !!campos[chave] });
      });
    });
    return {
      tipo: "fiscal-trader-pdf-diagnostico",
      versao: 3,
      perfil: LAYOUT_ID + "_v" + LAYOUT_VERSION,
      parserVersion: PARSER_VERSION,
      contemValores: false,
      observacao: "Diagnóstico estrutural; não contém PDF, texto, valores, ticker, nome, CPF/CNPJ ou senha.",
      paginas: ((layout && layout.paginas) || []).map(function (p) {
        return { numero: p.numero, largura: Math.round(p.largura || 0), altura: Math.round(p.altura || 0) };
      }),
      linhasExtraidas: linhas.length,
      cabecalhoReconhecido: !!cabecalho,
      operacoes: {
        reconhecidas: operacoes.length,
        completas: operacoes.filter(function (o) {
          return !!(o.lado && o.tipo_mercado && o.quantidade && o.preco && o.valor && o.dc);
        }).length,
        tickerCandidatoPresente: operacoes.filter(function (o) { return !!o.ticker_candidato; }).length
      },
      resumo: { campos: camposResumo }
    };
  }

  return {
    LAYOUT_ID: LAYOUT_ID,
    LAYOUT_VERSION: LAYOUT_VERSION,
    PARSER_VERSION: PARSER_VERSION,
    detectarLayout: detectarLayout,
    interpretarNota: interpretarNota,
    diagnosticoEstrutural: diagnosticoEstrutural,
    normalizarValor: normalizarValor,
    normalizarQuantidade: normalizarQuantidade
  };
});
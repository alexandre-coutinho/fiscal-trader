/* Importação local de notas de negociação em PDF.
 *
 * Privacidade: o PDF é lido pelo PDF.js vendorizado no próprio site, com
 * worker, CMaps e fontes padrão servidos pelo mesmo domínio. O arquivo e o
 * texto extraído não são enviados ao Supabase nem a serviços externos.
 *
 * Escopo atual: a leitura é genérica e conservadora. O mapeamento específico
 * da nota Clear ainda depende do PDF original para validação. Campos que não
 * puderem ser lidos com segurança ficam vazios e são marcados para conferência.
 */
(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FiscalPdfImport = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const MAX_PDF_BYTES = 50 * 1024 * 1024;

  class PdfImportError extends Error {
    constructor(message, code, cause) {
      super(message);
      this.name = "PdfImportError";
      this.code = code || "pdf";
      if (cause) this.cause = cause;
    }
  }

  function localUrl(relative) {
    if (typeof document !== "undefined" && document.baseURI) {
      return new URL(relative, document.baseURI).href;
    }
    return relative;
  }

  let pdfjsPromise = null;

  async function carregarPdfjs() {
    if (!pdfjsPromise) {
      pdfjsPromise = import(localUrl("vendor/pdfjs/legacy/build/pdf.min.js"))
        .then(function (mod) {
          const pdfjs = mod && mod.getDocument ? mod : (mod && mod.default);
          if (!pdfjs || typeof pdfjs.getDocument !== "function") {
            throw new Error("API getDocument ausente no build local.");
          }
          pdfjs.GlobalWorkerOptions.workerSrc =
            localUrl("vendor/pdfjs/legacy/build/pdf.worker.min.js");
          return pdfjs;
        })
        .catch(function (error) {
          pdfjsPromise = null;
          throw new PdfImportError(
            "Não foi possível carregar a biblioteca local de leitura de PDF. " +
            "Recarregue a página e tente novamente.",
            "biblioteca",
            error
          );
        });
    }
    return pdfjsPromise;
  }

  function temAssinaturaPdf(bytes) {
    if (!bytes || bytes.length < 5) return false;
    const limite = Math.min(bytes.length - 5, 1024);
    for (let i = 0; i <= limite; i++) {
      if (bytes[i] === 0x25 && bytes[i + 1] === 0x50 && bytes[i + 2] === 0x44 &&
          bytes[i + 3] === 0x46 && bytes[i + 4] === 0x2d) {
        return true; // %PDF-
      }
    }
    return false;
  }

  function traduzirErroPdf(error) {
    if (error instanceof PdfImportError) return error;
    const nome = String((error && error.name) || "");
    const texto = String((error && error.message) || error || "").toLowerCase();
    const junto = (nome + " " + texto).toLowerCase();

    if (junto.includes("password")) {
      return new PdfImportError(
        "O PDF está protegido por senha. Informe a senha na interface para abrir.",
        "senha",
        error
      );
    }
    if (junto.includes("invalidpdf") || junto.includes("invalid pdf") ||
        junto.includes("corrupt") || junto.includes("structure")) {
      return new PdfImportError(
        "PDF inválido ou corrompido. Confirme se o arquivo abre normalmente em outro leitor.",
        "corrompido",
        error
      );
    }
    if (junto.includes("missingpdf") || junto.includes("not a pdf")) {
      return new PdfImportError("O arquivo selecionado não é um PDF válido.", "invalido", error);
    }
    return new PdfImportError(
      "Não foi possível ler o PDF. O arquivo pode estar corrompido ou usar um formato não suportado.",
      "leitura",
      error
    );
  }

  async function lerPdf(file, opcoes) {
    if (!file) {
      throw new PdfImportError("Selecione um arquivo PDF.", "arquivo");
    }
    if (typeof file.arrayBuffer !== "function") {
      throw new PdfImportError("Não foi possível abrir o arquivo selecionado.", "arquivo");
    }
    const tamanho = Number(file.size);
    if (!Number.isSafeInteger(tamanho) || tamanho < 1) {
      throw new PdfImportError("O arquivo selecionado está vazio ou não pode ser lido.", "arquivo");
    }
    if (tamanho > MAX_PDF_BYTES) {
      throw new PdfImportError(
        "O PDF excede o limite local de 50 MB. Divida o documento ou use uma versão menor.",
        "tamanho"
      );
    }

    let bytes;
    try {
      bytes = new Uint8Array(await file.arrayBuffer());
    } catch (error) {
      throw new PdfImportError("Não foi possível abrir o arquivo selecionado.", "arquivo", error);
    }
    if (!temAssinaturaPdf(bytes)) {
      throw new PdfImportError(
        "O arquivo não é um PDF válido (assinatura %PDF não encontrada).",
        "invalido"
      );
    }

    const pdfjs = (opcoes && opcoes.pdfjs) || await carregarPdfjs();
    const solicitarSenha = opcoes && typeof opcoes.solicitarSenha === "function"
      ? opcoes.solicitarSenha
      : null;
    let task = null;
    let doc = null;
    let destruido = false;
    let cancelado = false;
    let falhaSenha = null;
    let destruicao = null;

    function destruir() {
      if (destruicao) return destruicao;
      if (!task) return Promise.resolve();
      destruido = true;
      task.onPassword = null;
      destruicao = Promise.resolve()
        .then(function () { return task.destroy(); })
        .catch(function () {
          /* recurso local; não há dado a persistir */
        });
      return destruicao;
    }

    try {
      const base = localUrl("vendor/pdfjs/");
      task = pdfjs.getDocument({
        data: bytes,
        cMapUrl: base + "cmaps/",
        cMapPacked: true,
        standardFontDataUrl: base + "standard_fonts/",
        isEvalSupported: false,
        useSystemFonts: false,
        disableFontFace: true
      });
      bytes = null;

      task.onPassword = function (updatePassword, reason) {
        const respostas = pdfjs.PasswordResponses || {};
        const codigo = Number(reason);
        const precisaSenha = codigo === (respostas.NEED_PASSWORD || 1);
        const senhaIncorreta = codigo === (respostas.INCORRECT_PASSWORD || 2);

        if (!solicitarSenha) {
          falhaSenha = new PdfImportError(
            "PDF protegido por senha. Informe a senha na interface para abrir.",
            "senha"
          );
          destruir();
          return;
        }

        Promise.resolve()
          .then(function () {
            return solicitarSenha({
              primeira: precisaSenha,
              incorreta: senhaIncorreta,
              tentativa: senhaIncorreta ? 2 : 1
            });
          })
          .then(function (senha) {
            if (destruido || cancelado) return;
            if (senha === null || senha === undefined) {
              cancelado = true;
              senha = null;
              return destruir();
            }
            updatePassword(String(senha));
            senha = null;
          })
          .catch(function (error) {
            if (destruido || cancelado) return;
            falhaSenha = new PdfImportError(
              "Não foi possível solicitar a senha do PDF. Tente novamente.",
              "senha",
              error
            );
            destruir();
          });
      };

      doc = await task.promise;
      const paginas = [];
      let caracteres = 0;

      for (let numero = 1; numero <= doc.numPages; numero++) {
        const page = await doc.getPage(numero);
        const viewport = page.getViewport({ scale: 1 });
        const conteudo = await page.getTextContent();
        const itens = [];

        for (const item of conteudo.items || []) {
          const str = String(item.str || "").replace(/\u00a0/g, " ");
          if (!str.trim()) continue;
          const tr = item.transform || [1, 0, 0, 1, 0, 0];
          const altura = Math.abs(Number(tr[3])) || Math.abs(Number(tr[0])) ||
            Number(item.height) || 10;
          const x = Number(tr[4]) || 0;
          const topo = viewport.height - (Number(tr[5]) || 0);
          const largura = Number(item.width) || 0;
          itens.push({
            str: str,
            x: x,
            top: topo,
            width: largura,
            height: altura,
            fontName: String(item.fontName || "")
          });
          caracteres += str.replace(/\s/g, "").length;
        }

        paginas.push({
          numero: numero,
          largura: viewport.width,
          altura: viewport.height,
          itens: itens
        });
        if (typeof page.cleanup === "function") page.cleanup();
      }

      if (!paginas.length || caracteres < 20) {
        throw new PdfImportError(
          "O documento não contém texto extraível. Ele pode ser digitalizado (imagem). " +
          "A versão atual não aplica OCR; o PDF não foi importado.",
          "sem_texto"
        );
      }

      return {
        paginas: paginas,
        totalPaginas: paginas.length,
        caracteres: caracteres
      };
    } catch (error) {
      if (falhaSenha) throw falhaSenha;
      if (cancelado) {
        throw new PdfImportError(
          "Importação cancelada; o formulário não foi alterado.",
          "cancelado",
          error
        );
      }
      throw traduzirErroPdf(error);
    } finally {
      if (doc && typeof doc.cleanup === "function") {
        try { await doc.cleanup(); } catch (_) { /* recurso local */ }
      }
      doc = null;
      await destruir();
      task = null;
      bytes = null;
    }
  }

  /* ---------------- reconstrução de linhas e tokens ---------------- */

  function normalizar(s) {
    return String(s == null ? "" : s)
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[\u2212\u2013\u2014]/g, "-")
      .replace(/\u00a0/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .toUpperCase();
  }

  function construirLinhas(layout) {
    const linhas = [];
    const paginas = (layout && layout.paginas) || [];

    for (const pagina of paginas) {
      const itens = (pagina.itens || []).slice().sort(function (a, b) {
        return (a.top - b.top) || (a.x - b.x);
      });
      const grupos = [];

      for (const item of itens) {
        const tolerancia = Math.max(2, Math.min(5, (Number(item.height) || 10) * 0.45));
        let grupo = null;
        for (const candidato of grupos) {
          if (Math.abs(candidato.top - item.top) <= tolerancia) {
            grupo = candidato;
            break;
          }
        }
        if (!grupo) {
          grupo = { top: item.top, itens: [] };
          grupos.push(grupo);
        }
        grupo.itens.push(item);
      }

      grupos.sort(function (a, b) { return a.top - b.top; });

      for (const grupo of grupos) {
        const ordenados = grupo.itens.sort(function (a, b) { return a.x - b.x; });
        let texto = "";
        let anterior = null;
        const tokens = [];

        for (const item of ordenados) {
          if (anterior) {
            const fimAnterior = anterior.x + (Number(anterior.width) || 0);
            const espaco = item.x - fimAnterior;
            if (espaco > Math.max(1, (Number(item.height) || 10) * 0.12)) texto += " ";
          }
          texto += item.str;

          const bruto = String(item.str || "");
          const re = /\S+/g;
          let achado;
          while ((achado = re.exec(bruto)) !== null) {
            const proporcao = bruto.length ? (Number(item.width) || 0) / bruto.length : 0;
            tokens.push({
              texto: achado[0],
              normalizado: normalizar(achado[0]),
              x: item.x + achado.index * proporcao,
              largura: achado[0].length * proporcao,
              top: grupo.top
            });
          }
          anterior = item;
        }

        texto = texto.replace(/\s+/g, " ").trim();
        if (!texto) continue;
        let xIni = 0;
        let xFim = 0;
        if (tokens.length) {
          xIni = tokens[0].x;
          xFim = tokens[0].x + tokens[0].largura;
          for (const token of tokens) {
            if (token.x < xIni) xIni = token.x;
            if (token.x + token.largura > xFim) xFim = token.x + token.largura;
          }
        }
        linhas.push({
          pagina: pagina.numero,
          largura: pagina.largura,
          altura: pagina.altura,
          top: grupo.top,
          xIni: xIni,
          xFim: xFim,
          texto: texto,
          normalizado: normalizar(texto),
          itens: ordenados,
          tokens: tokens
        });
      }
    }

    linhas.sort(function (a, b) {
      return (a.pagina - b.pagina) || (a.top - b.top);
    });
    linhas.forEach(function (linha, indice) { linha.indice = indice; });
    return linhas;
  }

  /* ---------------- valores ---------------- */

  const RE_VALOR_BR = /^-?(?:\d{1,3}(?:\.\d{3})+|\d+)(?:,\d{2})?$/;
  const RE_VALOR_DECIMAL = /^-?\d+\.\d{2}$/;
  const RE_DATA = /\b(\d{2})\/(\d{2})\/(\d{4})\b/;

  function valorParaCentavos(bruto) {
    let s = String(bruto == null ? "" : bruto).trim()
      .replace(/^R\$\s*/i, "")
      .replace(/\s/g, "");
    if (!s) return NaN;
    let negativo = false;
    if (s.charAt(0) === "-") { negativo = true; s = s.slice(1); }
    if (s.charAt(0) === "+") s = s.slice(1);
    if (!s) return NaN;

    let numero;
    if (s.includes(",")) {
      if (!/^\d{1,3}(?:\.\d{3})*(?:,\d{1,2})?$|^\d+(?:,\d{1,2})?$/.test(s)) return NaN;
      numero = Number(s.replace(/\./g, "").replace(",", "."));
    } else if (RE_VALOR_BR.test("-" + s) || /^\d{1,3}(?:\.\d{3})+$/.test(s)) {
      // "1.234" e "1.234.567" são milhares no padrão brasileiro.
      numero = Number(s.replace(/\./g, ""));
    } else if (RE_VALOR_DECIMAL.test("-" + s)) {
      numero = Number(s);
    } else if (/^\d+$/.test(s)) {
      numero = Number(s);
    } else {
      return NaN;
    }
    if (!isFinite(numero)) return NaN;
    const centavos = Math.round(numero * 100);
    return negativo ? -centavos : centavos;
  }

  function formatarCentavos(centavos) {
    const negativo = centavos < 0;
    const absoluto = Math.abs(centavos);
    const partes = (absoluto / 100).toFixed(2).split(".");
    partes[0] = partes[0].replace(/\B(?=(\d{3})+(?!\d))/g, ".");
    return (negativo ? "-" : "") + partes[0] + "," + partes[1];
  }

  function normalizarValor(bruto) {
    if (bruto == null) return null;
    const limpo = String(bruto).trim().replace(/[.;:]+$/, "");
    if (!limpo) return null;
    const centavos = valorParaCentavos(limpo);
    if (!isFinite(centavos)) return null;
    return formatarCentavos(centavos);
  }

  function normalizarQtd(bruto) {
    const s = String(bruto == null ? "" : bruto).trim().replace(/\s/g, "");
    if (!s) return null;
    if (/^\d{1,3}(?:\.\d{3})+$/.test(s)) {
      const n = Number(s.replace(/\./g, ""));
      return Number.isSafeInteger(n) && n > 0 ? String(n) : null;
    }
    if (/^\d+$/.test(s)) {
      const n = Number(s);
      return Number.isSafeInteger(n) && n > 0 ? String(n) : null;
    }
    return null;
  }

  function dataIso(resto) {
    const m = RE_DATA.exec(String(resto || ""));
    if (!m) return null;
    const dia = Number(m[1]), mes = Number(m[2]), ano = Number(m[3]);
    const d = new Date(Date.UTC(ano, mes - 1, dia));
    if (d.getUTCFullYear() !== ano || d.getUTCMonth() !== mes - 1 || d.getUTCDate() !== dia) {
      return null;
    }
    return m[3] + "-" + m[2] + "-" + m[1];
  }

  function extrairDc(texto) {
    const bruto = String(texto || "");
    const encontrados = [];
    const re = /(?:^|\s)([DC])(?=\s|$)/g;
    let m;
    while ((m = re.exec(bruto)) !== null) {
      if (!encontrados.includes(m[1])) encontrados.push(m[1]);
    }
    if (!encontrados.length) {
      // Alguns geradores colam o indicador no valor: "90,00D".
      const colado = /(?:^|[\s\d,.])([DC])\s*$/.exec(bruto);
      if (colado) encontrados.push(colado[1]);
    }
    return encontrados.length === 1 ? encontrados[0] : null;
  }

  function extrairNumeros(texto) {
    const re = /-?\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|-?\d+,\d{1,2}|-?\d+\.\d{2}|-?\d+(?!\s*%)/g;
    const valores = [];
    let m;
    while ((m = re.exec(String(texto || ""))) !== null) {
      const valor = normalizarValor(m[0]);
      if (valor !== null) valores.push(valor);
    }
    return valores;
  }

  function unicos(itens) {
    const valores = [];
    const diferentes = [];
    for (const item of itens) {
      if (!valores.includes(item.valor)) {
        valores.push(item.valor);
        diferentes.push(item);
      }
    }
    return diferentes;
  }

  /* ---------------- dados gerais ---------------- */

  const ROTULOS_GERAIS = {
    nr_nota: [
      /(?:^|\s)NR\.?\s*NOTA\s*[:.]?\s*/,
      /(?:^|\s)N[ºO°]\.?\s*NOTA\s*[:.]?\s*/,
      /(?:^|\s)NUMERO\s+(?:DA\s+)?NOTA\s*[:.]?\s*/,
      /(?:^|\s)NOTA\s+(?:N[ºO°]\.?|NR\.?)\s*[:.]?\s*/
    ],
    folha: [/(?:^|\s)FOLHA\s*[:.]?\s*/],
    data_pregao: [
      /(?:^|\s)DATA\s+(?:DO\s+)?PREGAO\s*[:.]?\s*/,
      /(?:^|\s)PREGAO\s*[:.]?\s*/
    ],
    nr_corretora: [
      /(?:^|\s)N[ºO°]\.?\s*CORRETORA\s*[:.]?\s*/,
      /(?:^|\s)NUMERO\s+(?:DA\s+)?CORRETORA\s*[:.]?\s*/,
      /(?:^|\s)CODIGO\s+(?:DA\s+)?CORRETORA\s*[:.]?\s*/
    ]
  };

  const ROTULOS_QUE_INTERROMPEM = /^(FOLHA|DATA|PREGAO|NR\.?|N[ºO°]\.?|NUMERO|CODIGO|CNPJ|CPF|CLIENTE|CONTA|ASSESSOR|CORRETORA|NOTA)$/;

  function normalizarPalavraRotulo(palavra) {
    return normalizar(palavra).replace(/[.:;]+$/g, "");
  }

  function posicaoAproximadaRotulo(linha, match) {
    const palavras = normalizar(match[0]).split(/\s+/)
      .map(normalizarPalavraRotulo)
      .filter(Boolean);
    const tokens = linha.tokens.map(function (token) {
      return {
        token: token,
        palavra: normalizarPalavraRotulo(token.texto)
      };
    });
    for (let i = 0; i + palavras.length <= tokens.length; i++) {
      let combina = true;
      for (let j = 0; j < palavras.length; j++) {
        if (tokens[i + j].palavra !== palavras[j]) {
          combina = false;
          break;
        }
      }
      if (!combina) continue;
      const primeiro = tokens[i].token;
      const ultimo = tokens[i + palavras.length - 1].token;
      return { inicio: primeiro.x, fim: ultimo.x + ultimo.largura };
    }

    const largura = Math.max(1, (linha.xFim || 0) - (linha.xIni || 0));
    const comprimento = Math.max(1, linha.normalizado.length);
    const inicio = (linha.xIni || 0) + (match.index / comprimento) * largura;
    const fim = (linha.xIni || 0) + ((match.index + match[0].length) / comprimento) * largura;
    return { inicio: inicio, fim: fim };
  }

  function textoDosTokens(tokens) {
    return tokens
      .slice()
      .sort(function (a, b) { return a.x - b.x; })
      .map(function (t) { return t.texto; })
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
  }

  const MARGEM_CELULA = 2;
  const LIMITE_VERTICAL_CABECALHO = 60;
  const PREFIXOS_ROTULO = { "+": true, "-": true, "*": true };

  function tokenDentroDaFaixa(token, xEsq, xDir) {
    const inicio = Number(token.x) || 0;
    const largura = Math.max(0, Number(token.largura) || 0);
    const fim = inicio + largura;
    const centro = inicio + largura / 2;
    return centro >= xEsq - 2 && centro <= xDir + 2 &&
      inicio >= xEsq - 8 && fim <= xDir + 2;
  }

  function faixaDaCelula(linha, xIni, xFim, referencias) {
    const larguraPagina = Number(linha.largura) || 0;
    const fimPagina = larguraPagina > 0
      ? larguraPagina - 2
      : Math.max(Number(linha.xFim) || 0, xFim) + 60;
    let proximo = Infinity;
    let temAnterior = false;
    for (const referencia of referencias) {
      if (referencia.inicio < xIni - 2) temAnterior = true;
      if (referencia.inicio > xIni + 2 && referencia.inicio < proximo) {
        proximo = referencia.inicio;
      }
    }
    return {
      xEsq: temAnterior ? Math.max(0, xIni - 1) : 0,
      xDir: proximo < Infinity
        ? Math.max(xIni + 1, proximo - MARGEM_CELULA)
        : fimPagina
    };
  }

  function ocorrenciasRotulosGerais(linha) {
    const porChave = {};
    for (const chave of Object.keys(ROTULOS_GERAIS)) {
      for (const re of ROTULOS_GERAIS[chave]) {
        const m = re.exec(linha.normalizado);
        if (!m || m.index > 240) continue;
        const pos = posicaoAproximadaRotulo(linha, m);
        if (!porChave[chave] || pos.inicio < porChave[chave].inicio) {
          porChave[chave] = { chave: chave, inicio: pos.inicio, fim: pos.fim };
        }
      }
    }
    return Object.keys(porChave).map(function (chave) { return porChave[chave]; });
  }

  function linhaTemRotuloGeral(linha) {
    return ocorrenciasRotulosGerais(linha).length > 0;
  }

  function tokensAposRotulo(linha, xEsq, xRotuloFim, xDir) {
    const candidatos = linha.tokens
      .filter(function (t) {
        const centro = t.x + t.largura / 2;
        return centro >= xRotuloFim - 8 && centro <= xDir + 2 &&
          t.x >= xEsq - 8 && t.x + t.largura <= xDir + 4;
      })
      .sort(function (a, b) { return a.x - b.x; });
    const usados = [];
    for (const token of candidatos) {
      if (usados.length && ROTULOS_QUE_INTERROMPEM.test(token.normalizado)) break;
      usados.push(token);
    }
    return usados;
  }

  function extrairCampo(linhas, regexes, extrair, rotulo, avisos) {
    const achados = [];
    let rotuloEncontrado = false;

    for (const linha of linhas) {
      const referencias = ocorrenciasRotulosGerais(linha);
      for (const re of regexes) {
        const m = re.exec(linha.normalizado);
        if (!m || m.index > 240) continue;
        rotuloEncontrado = true;
        const pos = posicaoAproximadaRotulo(linha, m);
        const faixa = faixaDaCelula(linha, pos.inicio, pos.fim, referencias);

        const naLinha = tokensAposRotulo(linha, faixa.xEsq, pos.fim, faixa.xDir);
        const valorNaLinha = naLinha.length ? extrair(textoDosTokens(naLinha), linha) : "";
        if (valorNaLinha) {
          achados.push({ valor: valorNaLinha, linha: linha });
          continue;
        }

        for (let i = linha.indice + 1; i < linhas.length; i++) {
          const alvo = linhas[i];
          if (alvo.pagina !== linha.pagina) break;
          const distancia = alvo.top - linha.top;
          if (distancia <= 0) continue;
          if (distancia > LIMITE_VERTICAL_CABECALHO) break;
          if (linhaTemRotuloGeral(alvo) || linhaTemRotuloResumo(alvo) ||
              MARCADORES_FIM_RESUMO.test(alvo.normalizado)) {
            break;
          }

          const temNumero = alvo.tokens.some(function (token) {
            return /\d/.test(token.texto);
          });
          if (!temNumero) continue;

          const candidatos = [];
          for (const token of alvo.tokens) {
            if (ROTULOS_QUE_INTERROMPEM.test(token.normalizado)) continue;
            if (!tokenDentroDaFaixa(token, faixa.xEsq, faixa.xDir)) continue;
            const valor = extrair(token.texto, alvo);
            if (valor) {
              candidatos.push({
                valor: valor,
                linha: alvo,
                distancia: Math.abs((token.x + token.largura / 2) - pos.inicio)
              });
            }
          }
          for (const candidato of candidatos) achados.push(candidato);
          break;
        }
      }
    }

    const distintos = unicos(achados);
    if (distintos.length === 1) return distintos[0].valor;
    if (distintos.length > 1) {
      avisos.push({
        nivel: "atencao",
        campo: rotulo,
        mensagem: "Mais de um valor distinto encontrado na célula de " + rotulo +
          "; o campo ficou vazio para conferência."
      });
      return "";
    }
    if (rotuloEncontrado) {
      avisos.push({
        nivel: "atencao",
        campo: rotulo,
        mensagem: "Rótulo de " + rotulo + " encontrado, mas o valor não foi " +
          "associado com segurança; confira o campo."
      });
    }
    return "";
  }

  function extrairNrNota(resto) {
    const m = /^([0-9][0-9.\/-]*)\b/.exec(resto);
    return m ? m[1].replace(/[./-]+$/, "") : "";
  }

  function extrairFolha(resto) {
    const m = /^(\d{1,3}(?:\s*\/\s*\d{1,3})?)$/.exec(String(resto || "").trim());
    return m ? m[1].replace(/\s+/g, "") : "";
  }

  function extrairNrCorretora(resto) {
    const m = /^([A-Z0-9][A-Z0-9.\/-]{0,20})\b/.exec(resto);
    if (!m) return "";
    if (/^(CORRETORA|NOTA|FOLHA|DATA|CNPJ|CPF)$/.test(m[1])) return "";
    return m[1];
  }

  function extrairData(resto) {
    return dataIso(resto);
  }

  const RE_CNPJ = /\b\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}\b/g;

  function coletarCnpjs(linhas) {
    const achados = [];
    for (const linha of linhas) {
      RE_CNPJ.lastIndex = 0;
      let m;
      while ((m = RE_CNPJ.exec(linha.normalizado)) !== null) {
        const largura = Math.max(1, (linha.xFim || 0) - (linha.xIni || 0));
        const proporcao = m.index / Math.max(1, linha.normalizado.length);
        achados.push({
          valor: m[0],
          linha: linha,
          x: (linha.xIni || 0) + proporcao * largura
        });
      }
    }
    return achados;
  }

  function pareceCorretora(linha) {
    const t = linha.normalizado;
    if (!t || t.length < 4) return false;
    // O PDF pode colocar o CNPJ na mesma linha da corretora.
    const prefixo = t.replace(/\bCNPJ\b.*$/, "").trim();
    if (!prefixo) return false;
    if (/\b(CPF|CLIENTE|CONTA|ASSESSOR|NOTA|FOLHA|PREGAO|CORRETAGEM)\b/.test(prefixo)) return false;
    if (/\b(B3|BM&FBOVESPA|BOLSA)\b/.test(prefixo)) return false;
    if (/\b(NUMERO|N[ºO°]|CODIGO)\s+(?:DA\s+)?CORRETORA\b/.test(prefixo)) return false;
    return /\b(CORRETORA|CTVM|DTVM|S\/A|S\.A\.|CORRETORA DE VALORES)\b/.test(prefixo) &&
      !/^(CORRETORA|N[ºO°]\.?\s*CORRETORA)\s*[:.]?$/.test(prefixo);
  }

  function limparCorretora(texto) {
    let t = String(texto || "")
      .replace(/\s+/g, " ")
      .replace(/\bCNPJ\b.*$/i, "")
      .replace(/^CORRETORA\s*[:.]?\s*/i, "")
      .trim();
    t = t.replace(/[\s;,-]+$/, "");
    return t;
  }

  function extrairCorretoraECnpj(linhas, avisos) {
    const candidatas = [];
    for (const linha of linhas) {
      if (!pareceCorretora(linha)) continue;
      const valor = limparCorretora(linha.texto);
      if (valor) candidatas.push({ valor: valor, linha: linha });
    }
    const cnpjs = coletarCnpjs(linhas);

    if (!candidatas.length || !cnpjs.length) {
      if (candidatas.length || cnpjs.length) {
        avisos.push({
          nivel: "atencao",
          campo: "Corretora",
          mensagem: "Não foi possível associar com segurança o nome da corretora ao CNPJ " +
            "da instituição emissora; confira o campo."
        });
      }
      return null;
    }

    const estaNoTopo = function (item) {
      const altura = item.linha.altura || 1000;
      return item.linha.top <= altura * 0.45;
    };
    const candidatasTopo = candidatas.filter(estaNoTopo);
    const cnpjsTopo = cnpjs.filter(estaNoTopo);
    const candidatasUsadas = candidatasTopo.length ? candidatasTopo : [];
    const cnpjsUsados = cnpjsTopo.length ? cnpjsTopo : [];

    if (!candidatasUsadas.length || !cnpjsUsados.length) {
      avisos.push({
        nivel: "atencao",
        campo: "Corretora",
        mensagem: "Nome da corretora e CNPJ não aparecem juntos na região de cabeçalho; " +
          "o campo ficou vazio para conferência."
      });
      return null;
    }

    const pares = [];
    for (const candidata of candidatasUsadas) {
      for (const cnpj of cnpjsUsados) {
        if (candidata.linha.pagina !== cnpj.linha.pagina) continue;
        const dy = Math.abs(candidata.linha.top - cnpj.linha.top);
        const dx = Math.abs((candidata.linha.xIni || 0) - cnpj.x);
        let score = dy * 2 + Math.min(dx, 400) * 0.15;
        if (dy > 60) score += 500;
        pares.push({ candidata: candidata, cnpj: cnpj, score: score, dy: dy });
      }
    }
    if (!pares.length) return null;
    pares.sort(function (a, b) { return a.score - b.score; });
    const melhor = pares[0];
    if (melhor.dy > 60 || melhor.score > 260) {
      avisos.push({
        nivel: "atencao",
        campo: "Corretora",
        mensagem: "Não há proximidade suficiente entre um nome de instituição e o CNPJ " +
          "da corretora; o campo ficou vazio para conferência."
      });
      return null;
    }

    const empatados = pares.filter(function (par) {
      return Math.abs(par.score - melhor.score) < 5 &&
        (par.candidata.valor !== melhor.candidata.valor || par.cnpj.valor !== melhor.cnpj.valor);
    });
    if (empatados.length) {
      avisos.push({
        nivel: "atencao",
        campo: "Corretora",
        mensagem: "Mais de uma instituição aparece com proximidade semelhante do CNPJ; " +
          "o campo ficou vazio para conferência."
      });
      return null;
    }

    return {
      valor: melhor.candidata.valor,
      linha: melhor.candidata.linha,
      cnpj: melhor.cnpj.valor
    };
  }

  /* ---------------- resumo financeiro ---------------- */

  const CAMPOS_RESUMO = [
    { chave: "venda_disp", rotulos: ["VENDA DISPONIVEL", "VENDAS DISPONIVEIS"], rotulo: "VENDA DISPONIVEL", texto: "Venda disponível" },
    { chave: "compra_disp", rotulos: ["COMPRA DISPONIVEL", "COMPRAS DISPONIVEIS"], rotulo: "COMPRA DISPONIVEL", texto: "Compra disponível" },
    { chave: "venda_opc", rotulos: ["VENDA OPCOES", "VENDA OPCAO", "VENDAS OPCOES"], rotulo: "VENDA OPCOES", texto: "Venda opções" },
    { chave: "compra_opc", rotulos: ["COMPRA OPCOES", "COMPRA OPCAO", "COMPRAS OPCOES"], rotulo: "COMPRA OPCOES", texto: "Compra opções" },
    { chave: "valor_negocios", rotulo: "VALOR DOS NEGOCIOS", texto: "Valor dos negócios", dc: true },
    { chave: "irrf", rotulo: "IRRF", texto: "IRRF", excluir: /DAY TRADE|OPERACIONAL/ },
    { chave: "irrf_dt", rotulo: "IRRF DAY TRADE", texto: "IRRF day trade (proj.)" },
    { chave: "taxa_operacional", rotulo: "TAXA OPERACIONAL", texto: "Taxa operacional" },
    { chave: "taxa_registro", rotulos: ["TAXA DE REGISTRO BM&F", "TAXA REGISTRO BM&F"], rotulo: "TAXA DE REGISTRO BM&F", texto: "Taxa registro BM&F" },
    { chave: "taxas_bmf", rotulos: ["TAXAS BM&F", "TAXA BM&F"], rotulo: "TAXAS BM&F", texto: "Taxas BM&F" },
    { chave: "outros_custos", rotulo: "OUTROS CUSTOS", texto: "Outros custos", inicioCelula: true },
    { chave: "impostos", rotulo: "IMPOSTOS", texto: "Impostos" },
    { chave: "ajuste_posicao", rotulo: "AJUSTE DE POSICAO", texto: "Ajuste de posição" },
    { chave: "ajuste_dt", rotulo: "AJUSTE DAY TRADE", texto: "Ajuste day trade" },
    { chave: "total_custos", rotulos: ["TOTAL DE CUSTOS OPERACIONAIS", "TOTAL CUSTOS OPERACIONAIS"], rotulo: "TOTAL DE CUSTOS OPERACIONAIS", texto: "Total de custos operacionais" },
    { chave: "outros", rotulo: "OUTROS", texto: "Outros", excluir: /^CUSTOS\b/, excluirSeguinte: "CUSTOS", inicioCelula: true },
    { chave: "irrf_operacional", rotulo: "IRRF OPERACIONAL", texto: "IRRF operacional" },
    { chave: "total_conta_investimento", rotulo: "TOTAL CONTA INVESTIMENTO", texto: "Total Conta Investimento" },
    { chave: "total_conta_normal", rotulo: "TOTAL CONTA NORMAL", texto: "Total conta normal", dc: true },
    { chave: "total_conferencia", rotulo: "TOTAL LIQUIDO", texto: "Total líquido (#)", dc: true, excluir: /DA NOTA/ },
    { chave: "total_liquido", rotulo: "TOTAL LIQUIDO DA NOTA", texto: "Total líquido da nota", dc: true }
  ];

  const ROTULOS_FORTES_RESUMO = [
    "VENDA DISPONIVEL", "VENDAS DISPONIVEIS", "COMPRA DISPONIVEL",
    "COMPRAS DISPONIVEIS", "VENDA OPCOES", "COMPRA OPCOES",
    "VALOR DOS NEGOCIOS", "TOTAL LIQUIDO", "TOTAL CONTA NORMAL",
    "TOTAL DE CUSTOS OPERACIONAIS"
  ];

  const MARCADORES_FIM_RESUMO = /\b(B3|BM&FBOVESPA|OUVIDORIA|SAC|WWW\.|CEP|CAPITAIS E REGIOES)\b/;

  function localizarBlocoResumo(linhas) {
    let inicio = -1;
    for (let i = 0; i < linhas.length; i++) {
      if (/\bRESUMO\s+FINANCEIRO\b/.test(linhas[i].normalizado)) {
        inicio = i + 1;
        break;
      }
    }
    if (inicio < 0) {
      for (let i = 0; i < linhas.length; i++) {
        const texto = linhas[i].normalizado;
        if (ROTULOS_FORTES_RESUMO.some(function (rotulo) { return texto.includes(rotulo); })) {
          inicio = i;
          break;
        }
      }
    }
    if (inicio < 0) return null;

    let fim = linhas.length;
    for (let i = inicio; i < linhas.length; i++) {
      if (MARCADORES_FIM_RESUMO.test(linhas[i].normalizado)) {
        fim = i;
        break;
      }
    }
    return { inicio: inicio, fim: fim };
  }

  function inicioResumo(linhas) {
    const bloco = localizarBlocoResumo(linhas);
    return bloco ? bloco.inicio : -1;
  }

  function rotulosDoCampo(campo) {
    return campo.rotulos || [campo.rotulo];
  }

  function tokenCombinaPalavraRotulo(token, palavra, primeira) {
    if (!token) return false;
    const alvo = primeira ? String(palavra).replace(/^\+/, "") : palavra;
    const valor = primeira ? token.normalizado.replace(/^\+/, "") : token.normalizado;
    return valor === alvo;
  }

  function ocorrenciasRotulo(linha, campo) {
    const achados = [];
    for (const rotulo of rotulosDoCampo(campo)) {
      const palavras = rotulo.split(" ");
      for (let i = 0; i + palavras.length <= linha.tokens.length; i++) {
        let combina = true;
        for (let j = 0; j < palavras.length; j++) {
          if (!tokenCombinaPalavraRotulo(linha.tokens[i + j], palavras[j], j === 0)) {
            combina = false;
            break;
          }
        }
        if (!combina) continue;

        let inicioIdx = i;
        let primeiro = linha.tokens[i];
        const anteriorImediato = linha.tokens[i - 1];
        if (anteriorImediato && PREFIXOS_ROTULO[anteriorImediato.normalizado] &&
            primeiro.x - (anteriorImediato.x + anteriorImediato.largura) <= 12) {
          inicioIdx = i - 1;
          primeiro = anteriorImediato;
        }
        if (campo.inicioCelula) {
          const anterior = linha.tokens[inicioIdx - 1];
          if (anterior) {
            const gapAnterior = primeiro.x - (anterior.x + anterior.largura);
            if (gapAnterior <= 12) continue;
          }
        }

        const ultimo = linha.tokens[i + palavras.length - 1];
        const proximo = linha.tokens[i + palavras.length];
        if (campo.excluirSeguinte && proximo &&
            proximo.normalizado === campo.excluirSeguinte) {
          continue;
        }
        const gapProximo = proximo ? proximo.x - (ultimo.x + ultimo.largura) : Infinity;
        const mesmaCelula = gapProximo <= 12;
        const depois = mesmaCelula
          ? linha.tokens
            .slice(i + palavras.length, i + palavras.length + 4)
            .map(function (t) { return t.normalizado; })
            .join(" ")
          : "";
        if (campo.excluir && campo.excluir.test(depois)) continue;
        achados.push({
          linha: linha,
          xIni: primeiro.x,
          xFim: ultimo.x + ultimo.largura,
          xCentro: (primeiro.x + ultimo.x + ultimo.largura) / 2
        });
      }
    }
    return achados;
  }

  function linhaTemRotuloResumo(linha) {
    if (CAMPOS_RESUMO.some(function (campo) {
      return ocorrenciasRotulo(linha, campo).length > 0;
    })) {
      return true;
    }
    return ROTULOS_FORTES_RESUMO.some(function (rotulo) {
      return linha.normalizado.includes(rotulo);
    });
  }

  function valorDoTokenResumo(token) {
    const texto = String(token.texto || "").trim();
    if (!texto) return null;
    const colado = /^(.+?)([DC])$/.exec(texto);
    if (colado) {
      const valor = normalizarValor(colado[1]);
      if (valor !== null) return { valor: valor, dc: colado[2], token: token };
    }
    const valor = normalizarValor(texto);
    return valor !== null ? { valor: valor, dc: null, token: token } : null;
  }

  function valoresDaLinha(linha) {
    const valores = [];
    for (const token of linha.tokens) {
      const valor = valorDoTokenResumo(token);
      if (valor) valores.push(valor);
    }
    return valores;
  }

  function dcDoValor(linha, valor, xEsq, xDir) {
    if (valor.dc) return valor.dc;
    const centroValor = valor.token.x + valor.token.largura / 2;
    const candidatos = linha.tokens
      .filter(function (t) { return t.normalizado === "D" || t.normalizado === "C"; })
      .map(function (t) {
        return {
          dc: t.normalizado,
          x: t.x + t.largura / 2,
          distancia: Math.abs((t.x + t.largura / 2) - centroValor)
        };
      })
      .filter(function (c) {
        return c.x >= valor.token.x - 5 && c.x >= xEsq - 2 && c.x <= xDir + 2 &&
          c.distancia <= 100;
      })
      .sort(function (a, b) { return a.distancia - b.distancia; });
    if (!candidatos.length) return null;
    const letras = [];
    for (const candidato of candidatos) {
      if (!letras.includes(candidato.dc)) letras.push(candidato.dc);
    }
    if (letras.length > 1) return null;
    return candidatos[0].dc;
  }

  const LIMITE_VERTICAL_RESUMO = 60;

  function linhaInterrompeResumo(linha) {
    if (MARCADORES_FIM_RESUMO.test(linha.normalizado)) return true;
    if (/\bC\/V\b/.test(linha.normalizado) && /MERCADORIA/.test(linha.normalizado)) {
      return true;
    }
    return linhaTemRotuloGeral(linha);
  }

  function candidatosDaLinhaResumo(linha, ocorrencia, xEsq, xDir, mesmaLinha) {
    return valoresDaLinha(linha).map(function (valor) {
      const inicio = valor.token.x;
      const largura = Math.max(0, Number(valor.token.largura) || 0);
      const depoisDoRotulo = !mesmaLinha || inicio >= ocorrencia.xFim - 8;
      return {
        valor: valor.valor,
        dc: valor.dc,
        token: valor.token,
        linha: linha,
        dy: linha.top - ocorrencia.linha.top,
        dentro: depoisDoRotulo && tokenDentroDaFaixa(valor.token, xEsq, xDir)
      };
    });
  }

  function avaliarCandidatosResumo(candidatos, linhaValor, xEsq, xDir) {
    const dentro = candidatos.filter(function (c) { return c.dentro; });
    const distintos = unicosResumo(dentro);
    if (distintos.length > 1) {
      return {
        ambiguo: true,
        valor: null,
        dc: null,
        linha: null,
        candidatos: candidatos,
        candidatosNaCelula: dentro.length,
        motivo: "ambiguo"
      };
    }
    if (distintos.length === 1) {
      const escolhido = distintos[0];
      return {
        ambiguo: false,
        valor: escolhido.valor,
        dc: dcDoValor(linhaValor, escolhido, xEsq, xDir),
        linha: linhaValor,
        candidatos: candidatos,
        candidatosNaCelula: dentro.length,
        motivo: "associado"
      };
    }
    return {
      ambiguo: false,
      valor: null,
      dc: null,
      linha: null,
      candidatos: candidatos,
      candidatosNaCelula: 0,
      motivo: candidatos.length ? "sem_candidato_na_celula" : "sem_candidato"
    };
  }

  function encontrarValorResumo(linhas, ocorrencia, xEsq, xDir) {
    const linha = ocorrencia.linha;

    // Um valor na mesma linha do rótulo é a primeira evidência.
    const naMesmaLinha = candidatosDaLinhaResumo(linha, ocorrencia, xEsq, xDir, true);
    if (naMesmaLinha.length) {
      return avaliarCandidatosResumo(naMesmaLinha, linha, xEsq, xDir);
    }

    // Caso contrário, procure a primeira linha de valores abaixo do rótulo.
    // Ao encontrar uma nova região de rótulos, o rodapé ou uma distância
    // excessiva, interrompa para não capturar a linha financeira seguinte.
    for (let i = linha.indice + 1; i < linhas.length; i++) {
      const alvo = linhas[i];
      if (alvo.pagina !== linha.pagina) break;
      const distancia = alvo.top - linha.top;
      if (distancia <= 0) continue;
      if (distancia > LIMITE_VERTICAL_RESUMO) break;
      if (linhaInterrompeResumo(alvo) || linhaTemRotuloResumo(alvo)) break;

      const candidatos = candidatosDaLinhaResumo(alvo, ocorrencia, xEsq, xDir, false);
      if (!candidatos.length) continue;
      return avaliarCandidatosResumo(candidatos, alvo, xEsq, xDir);
    }

    return {
      ambiguo: false,
      valor: null,
      dc: null,
      linha: null,
      candidatos: [],
      candidatosNaCelula: 0,
      motivo: "sem_candidato"
    };
  }

  function unicosResumo(itens) {
    const chaves = [];
    const diferentes = [];
    for (const item of itens) {
      const chave = item.valor + "|" + (item.dc || "");
      if (!chaves.includes(chave)) {
        chaves.push(chave);
        diferentes.push(item);
      }
    }
    return diferentes;
  }

  function ocorrenciasComFaixas(linhas, bloco) {
    const bandas = [];
    const porCampo = {};

    function bandaDaLinha(linha) {
      for (const banda of bandas) {
        if (banda.pagina === linha.pagina && Math.abs(banda.top - linha.top) <= 12) {
          return banda;
        }
      }
      const banda = { pagina: linha.pagina, top: linha.top, itens: [] };
      bandas.push(banda);
      return banda;
    }

    function adicionar(campo, ocorrencia) {
      const lista = porCampo[campo.chave] = porCampo[campo.chave] || [];
      if (lista.some(function (existente) {
        return existente.linha === ocorrencia.linha &&
          Math.abs(existente.xIni - ocorrencia.xIni) <= 1;
      })) {
        return;
      }
      const item = {
        campo: campo,
        linha: ocorrencia.linha,
        xIni: ocorrencia.xIni,
        xFim: ocorrencia.xFim,
        xCentro: ocorrencia.xCentro,
        xEsq: 0,
        xDir: 0
      };
      bandaDaLinha(ocorrencia.linha).itens.push(item);
      lista.push(item);
    }

    // Todos os campos do resumo também delimitam as faixas geométricas.
    // Rótulos de campo não são adicionados novamente como limites.
    for (const campo of CAMPOS_RESUMO) {
      for (const linha of bloco) {
        for (const ocorrencia of ocorrenciasRotulo(linha, campo)) {
          adicionar(campo, ocorrencia);
        }
      }
    }

    for (const banda of bandas) {
      banda.itens.sort(function (a, b) { return a.xIni - b.xIni; });
      const larguraPagina = Number(banda.itens[0] && banda.itens[0].linha.largura) || 0;
      const fimPagina = larguraPagina > 0
        ? larguraPagina - 2
        : Math.max.apply(null, banda.itens.map(function (item) { return item.xFim; })
          .concat([Number(banda.itens[0] && banda.itens[0].linha.xFim) || 0])) + 60;

      for (let i = 0; i < banda.itens.length; i++) {
        const item = banda.itens[i];
        const anterior = banda.itens[i - 1];
        const proximo = banda.itens[i + 1];
        item.xEsq = anterior ? Math.max(0, item.xIni - 1) : 0;
        item.xDir = proximo
          ? Math.max(item.xEsq + 1, proximo.xIni - MARGEM_CELULA)
          : fimPagina;
      }
    }

    return porCampo;
  }

  function detalheDaOcorrencia(ocorrencia, analise) {
    return {
      rotulo: {
        x: Math.round(ocorrencia.xIni),
        y: Math.round(ocorrencia.linha.top)
      },
      faixa: {
        xEsq: Math.round(ocorrencia.xEsq),
        xDir: Math.round(ocorrencia.xDir)
      },
      candidatosEncontrados: analise.candidatos.length,
      candidatos: analise.candidatos.map(function (candidato) {
        return {
          x: Math.round(candidato.token.x),
          y: Math.round(candidato.linha.top),
          dy: Math.round(candidato.dy),
          dentro: !!candidato.dentro
        };
      }),
      candidatosNaCelula: analise.candidatosNaCelula,
      resultado: analise.motivo
    };
  }

  function analisarResumo(linhas, avisos) {
    const resumo = {};
    const detalhes = {};
    for (const campo of CAMPOS_RESUMO) {
      resumo[campo.chave] = { valor: null, dc: null, rotulo: campo.texto };
      detalhes[campo.chave] = [];
    }

    const blocoInfo = localizarBlocoResumo(linhas);
    if (!blocoInfo) {
      avisos.push({
        nivel: "atencao",
        campo: "Resumo financeiro",
        mensagem: "Seção \"Resumo financeiro\" não reconhecida; os valores do resumo ficaram vazios."
      });
      return { resumo: resumo, detalhes: detalhes };
    }

    const bloco = linhas.slice(blocoInfo.inicio, blocoInfo.fim);
    const ocorrenciasPorCampo = ocorrenciasComFaixas(linhas, bloco);
    for (const campo of CAMPOS_RESUMO) {
      const achados = [];
      for (const ocorrencia of (ocorrenciasPorCampo[campo.chave] || [])) {
        const analise = encontrarValorResumo(
          linhas, ocorrencia, ocorrencia.xEsq, ocorrencia.xDir
        );
        detalhes[campo.chave].push(detalheDaOcorrencia(ocorrencia, analise));
        if (analise.ambiguo) {
          avisos.push({
            nivel: "atencao",
            campo: campo.texto,
            mensagem: "Mais de um valor numérico na mesma célula de " + campo.texto +
              "; o campo ficou vazio para conferência."
          });
          achados.push({ valor: null, dc: null, linha: ocorrencia.linha, semValor: true });
        } else if (analise.valor !== null) {
          achados.push({ valor: analise.valor, dc: analise.dc, linha: analise.linha });
        } else {
          achados.push({ valor: null, dc: null, linha: ocorrencia.linha, semValor: true });
        }
      }

      const comValor = achados.filter(function (a) { return a.valor !== null; });
      const distintos = unicosResumo(comValor);
      if (distintos.length > 1) {
        avisos.push({
          nivel: "atencao",
          campo: campo.texto,
          mensagem: "Valores diferentes encontrados para " + campo.texto +
            "; o campo ficou vazio para conferência."
        });
        continue;
      }
      if (distintos.length === 1) {
        const item = distintos[0];
        resumo[campo.chave] = {
          valor: item.valor,
          dc: item.dc || null,
          rotulo: campo.texto
        };
        if (campo.dc && !item.dc) {
          avisos.push({
            nivel: "atencao",
            campo: campo.texto,
            mensagem: "Valor encontrado para " + campo.texto +
              ", mas o indicador D/C não foi identificado; selecione D ou C antes de salvar."
          });
        }
      } else if (achados.length && achados.every(function (a) { return a.semValor; })) {
        avisos.push({
          nivel: "atencao",
          campo: campo.texto,
          mensagem: "Rótulo de " + campo.texto +
            " encontrado, mas nenhum valor numérico ficou dentro da célula."
        });
      }
    }

    return { resumo: resumo, detalhes: detalhes };
  }

  function extrairResumo(linhas, avisos) {
    return analisarResumo(linhas, avisos).resumo;
  }

  /* ---------------- negociações ---------------- */

  const ANCORAS = [
    { chave: "lado", re: /^C\/V$|^CV$/ },
    { chave: "mercadoria", re: /^MERCADORIA/ },
    { chave: "vencimento", re: /^VENCIMENTO/ },
    { chave: "qtd", re: /^(QUANTIDADE|QTDE|QTD)/ },
    { chave: "preco", re: /^PRECO/ },
    { chave: "tipo", re: /^TIPO/ },
    { chave: "valor", re: /^(VALOR|VLR)/ },
    { chave: "dc", re: /^D\/C$|^DC$/ },
    { chave: "taxa", re: /^TAXA/ }
  ];

  function acharCabecalhoNegociacoes(linhas) {
    const limite = inicioResumo(linhas);
    const fim = limite < 0 ? linhas.length : limite;
    for (let i = 0; i < fim; i++) {
      const janela = linhas.slice(i, Math.min(i + 3, fim));
      const junto = janela.map(function (l) { return l.normalizado; }).join(" ");
      if (!/\bC\/V\b/.test(junto)) continue;
      if (!/MERCADORIA/.test(junto)) continue;
      if (!/(QUANTIDADE|QTDE|QTD)/.test(junto)) continue;
      if (!/D\/C/.test(junto)) continue;

      const usadas = [];
      for (const j of [0, 1, 2]) {
        const linha = janela[j];
        if (!linha) break;
        if (ANCORAS.some(function (a) {
          return linha.tokens.some(function (t) { return a.re.test(t.normalizado); });
        })) {
          usadas.push(linha);
        }
      }
      return { linhas: usadas, fimIndice: usadas.length ? usadas[usadas.length - 1].indice : i };
    }
    return null;
  }

  function montarAncoras(linhasCabecalho) {
    const ancoras = {};
    for (const linha of linhasCabecalho) {
      for (const token of linha.tokens) {
        for (const definicao of ANCORAS) {
          if (ancoras[definicao.chave]) continue;
          if (!definicao.re.test(token.normalizado)) continue;
          ancoras[definicao.chave] = {
            chave: definicao.chave,
            x: token.x
          };
        }
      }
    }
    return ancoras;
  }

  function celulasPorFaixa(linha, ancorasOrdenadas) {
    const celulas = {};
    const porChave = {};
    ancorasOrdenadas.forEach(function (a) {
      celulas[a.chave] = [];
      porChave[a.chave] = a;
    });

    for (const token of linha.tokens) {
      const centro = token.x + token.largura / 2;
      let indice = 0;
      while (indice + 1 < ancorasOrdenadas.length &&
             centro >= ancorasOrdenadas[indice + 1].x) {
        indice++;
      }
      let chave = ancorasOrdenadas[indice].chave;

      // D/C é um token isolado; não deve cair na coluna de valor.
      if ((token.normalizado === "D" || token.normalizado === "C") &&
          porChave.dc && centro >= (porChave.valor ? porChave.valor.x - 5 : -Infinity)) {
        chave = "dc";
      } else if (chave === "dc" && porChave.valor) {
        // Valores monetários alinhados à direita podem invadir a âncora D/C.
        const valorToken = valorDoTokenResumo(token);
        if (valorToken && !valorToken.dc) chave = "valor";
      }

      celulas[chave].push(token);
    }

    const texto = {};
    for (const chave of Object.keys(celulas)) {
      texto[chave] = celulas[chave]
        .sort(function (a, b) { return a.x - b.x; })
        .map(function (t) { return t.texto; })
        .join(" ")
        .replace(/\s+/g, " ")
        .trim();
    }
    return texto;
  }

  function primeiroValor(texto) {
    const numeros = extrairNumeros(texto);
    return numeros.length === 1 ? numeros[0] : null;
  }

  function primeiroDc(texto) {
    return extrairDc(texto);
  }

  function extrairNegociacoes(linhas, avisos) {
    const resultado = {
      linhas: [],
      candidatas: 0,
      naoInterpretadas: 0
    };
    const cabecalho = acharCabecalhoNegociacoes(linhas);
    if (!cabecalho) {
      avisos.push({
        nivel: "atencao",
        campo: "Negociações",
        mensagem: "Cabeçalho da tabela de negociações não reconhecido; nenhuma linha foi preenchida."
      });
      return resultado;
    }

    const ancoras = montarAncoras(cabecalho.linhas);
    const obrigatorias = ["lado", "mercadoria", "qtd", "valor", "dc", "taxa"];
    const faltando = obrigatorias.filter(function (c) { return !ancoras[c]; });
    if (faltando.length) {
      avisos.push({
        nivel: "atencao",
        campo: "Negociações",
        mensagem: "Colunas não reconhecidas no cabeçalho: " + faltando.join(", ") +
          "; nenhuma linha foi preenchida."
      });
      return resultado;
    }

    const ancorasOrdenadas = Object.keys(ancoras)
      .map(function (k) { return ancoras[k]; })
      .sort(function (a, b) { return a.x - b.x; });

    const fimResumo = inicioResumo(linhas);
    const fim = fimResumo < 0 ? linhas.length : fimResumo;
    const linhasNaoInterpretadas = [];

    for (let i = cabecalho.fimIndice + 1; i < fim; i++) {
      const linha = linhas[i];
      if (!linha.tokens.length) continue;
      // Cabeçalho repetido no início de outra página não é negociação.
      if (/\bC\/V\b/.test(linha.normalizado) && /MERCADORIA/.test(linha.normalizado)) continue;
      const primeira = linha.tokens[0].normalizado;
      if (!/^[CV]$/.test(primeira)) continue;
      resultado.candidatas++;

      const celulas = celulasPorFaixa(linha, ancorasOrdenadas);
      const lado = /^[CV]$/.test((celulas.lado || "").trim()) ? celulas.lado.trim() : primeira;

      let valorTexto = celulas.valor || "";
      let dc = primeiroDc(celulas.dc || "");
      if (!dc) {
        const limpo = valorTexto.trim();
        if (/[DC]$/.test(limpo) && /\d/.test(limpo.slice(0, -1))) {
          dc = limpo.slice(-1);
          valorTexto = limpo.slice(0, -1).trim();
        }
      }
      if (!dc) {
        // Não use a coluna C/V como indicador D/C: procure só depois dela.
        dc = primeiroDc(linha.tokens.slice(1).map(function (t) {
          return t.normalizado;
        }).join(" "));
      }

      const valor = primeiroValor(valorTexto);
      const qtd = normalizarQtd((celulas.qtd || "").split(/\s+/)[0]);
      const preco = primeiroValor(celulas.preco || "");
      const taxa = primeiroValor(celulas.taxa || "");
      const vencimento = (celulas.vencimento || "").split(/\s+/).slice(0, 2).join(" ");
      const mercadoria = (celulas.mercadoria || "").trim();
      const tipo = (celulas.tipo || "").trim();

      if (!mercadoria && !valor && !qtd) {
        linhasNaoInterpretadas.push(linha);
        continue;
      }

      const faltam = [];
      if (!mercadoria) faltam.push("mercadoria");
      if (!qtd) faltam.push("quantidade");
      if (!valor) faltam.push("valor da operação");
      if (!dc) faltam.push("D/C");
      if (!taxa) faltam.push("taxa operacional");
      if (faltam.length) {
        avisos.push({
          nivel: "atencao",
          campo: "Negociação (página " + linha.pagina + ")",
          mensagem: "Linha com " + faltam.join(", ") + " não identificado(s); " +
            "os campos correspondentes ficaram vazios para conferência."
        });
      }

      resultado.linhas.push({
        lado: lado,
        mercadoria: mercadoria,
        vencimento: vencimento === "" ? "" : vencimento,
        qtd: qtd || "",
        preco: preco || "",
        tipo: tipo,
        valor: valor || "",
        dc: dc || "",
        taxa: taxa || ""
      });
    }

    resultado.naoInterpretadas = linhasNaoInterpretadas.length;
    if (linhasNaoInterpretadas.length) {
      avisos.push({
        nivel: "atencao",
        campo: "Negociações",
        mensagem: linhasNaoInterpretadas.length + " linha(s) iniciada(s) por C/V não puderam ser " +
          "interpretadas (página(s): " +
          linhasNaoInterpretadas.map(function (l) { return l.pagina; }).join(", ") + ")."
      });
    }
    if (!resultado.linhas.length) {
      avisos.push({
        nivel: "atencao",
        campo: "Negociações",
        mensagem: "Nenhuma negociação foi reconhecida na tabela; o formulário não foi preenchido com linhas."
      });
    }

    return resultado;
  }

  /* ---------------- modo ---------------- */

  function classificarMercadoria(mercadoria) {
    const texto = String(mercadoria || "").trim().toUpperCase();
    if (!texto) return null;
    if (/^(WIN|WDO|IND|DOL|BGI|CCM|ICF|DI1|DAP|SOJ)\b/.test(texto) ||
        /^[A-Z]{2,5}\s*[FGHJKMNQUVXZ]\s*\d{2}$/.test(texto)) {
      return "futuro";
    }
    if (/^[A-Z]{4}\d{1,2}$/.test(texto)) {
      return "a_vista";
    }
    return null;
  }

  function inferirModo(linhas) {
    if (!linhas.length) return { modo: null, motivo: "sem negociações" };
    const classes = linhas.map(function (l) {
      return classificarMercadoria(l.mercadoria);
    });
    if (classes.some(function (c) { return c === null; })) {
      return {
        modo: null,
        motivo: "há mercadoria não classificada com segurança"
      };
    }
    const futuros = classes.filter(function (c) { return c === "futuro"; }).length;
    const aVista = classes.filter(function (c) { return c === "a_vista"; }).length;
    if (futuros === classes.length) {
      return { modo: "day_trade_futuros", motivo: "todas as mercadorias são contratos futuros identificados" };
    }
    if (aVista === classes.length) {
      return {
        modo: null,
        motivo: "tickers à vista detectados sem o cabeçalho específico; exige leitor próprio",
        bloqueio: true
      };
    }
    return { modo: null, motivo: "mercadorias de futuros e à vista misturadas" };
  }

  /* ---------------- interpretação ---------------- */

  function interpretarNota(layout) {
    const linhas = construirLinhas(layout);
    const avisos = [];
    const erros = [];
    const dadosGerais = {
      corretora: "",
      cnpj: "",
      nr_nota: "",
      folha: "",
      data_pregao: "",
      nr_corretora: ""
    };

    const textoCompleto = linhas.map(function (l) { return l.normalizado; }).join("\n");
    const cabecalhoAcoesAVista =
      /NEGOCIOS REALIZADOS/.test(textoCompleto) &&
      /C\/V/.test(textoCompleto) &&
      /TIPO\s+MERCADO/.test(textoCompleto) &&
      /ESPECIFICACAO/.test(textoCompleto) &&
      /QUANTIDADE/.test(textoCompleto) &&
      /PRECO/.test(textoCompleto) &&
      /VALOR\s+OPERACAO/.test(textoCompleto) &&
      /D\/C/.test(textoCompleto) &&
      !(/MERCADORIA/.test(textoCompleto) && /VENCIMENTO/.test(textoCompleto));
    if (cabecalhoAcoesAVista) {
      return {
        ok: false,
        reconhecida: false,
        erros: [{
          nivel: "erro",
          mensagem: "Layout de ações à vista detectado. Use o leitor específico Clear à vista; o resumo deste importador é exclusivo de futuros/Day Trade."
        }],
        avisos: [],
        dadosGerais: dadosGerais,
        linhas: [],
        resumo: {},
        modo: null,
        pendentes: ["Leitor específico de ações à vista"]
      };
    }
    if (!textoCompleto) {
      return {
        ok: false,
        reconhecida: false,
        erros: [{ nivel: "erro", mensagem: "Documento sem texto extraível." }],
        avisos: [],
        dadosGerais: dadosGerais,
        linhas: [],
        resumo: {},
        modo: null,
        pendentes: [],
        contagem: { paginas: (layout && layout.paginas || []).length, linhas: 0, candidatas: 0, naoInterpretadas: 0 }
      };
    }

    const corretora = extrairCorretoraECnpj(linhas, avisos);
    if (corretora) {
      dadosGerais.corretora = corretora.valor;
      dadosGerais.cnpj = corretora.cnpj;
    } else {
      avisos.push({
        nivel: "atencao",
        campo: "Corretora",
        mensagem: "Nome da corretora não identificado com evidência suficiente; " +
          "confira o campo antes de salvar."
      });
    }
    dadosGerais.nr_nota = extrairCampo(
      linhas, ROTULOS_GERAIS.nr_nota, extrairNrNota, "Número da nota", avisos
    );
    dadosGerais.folha = extrairCampo(
      linhas, ROTULOS_GERAIS.folha, extrairFolha, "Folha", avisos
    );
    dadosGerais.data_pregao = extrairCampo(
      linhas, ROTULOS_GERAIS.data_pregao, extrairData, "Data do pregão", avisos
    );
    dadosGerais.nr_corretora = extrairCampo(
      linhas, ROTULOS_GERAIS.nr_corretora, extrairNrCorretora, "Número da corretora", avisos
    );

    const reconhecida = /NOTA\s+DE\s+(?:NEGOCIACAO|CORRETAGEM)/.test(textoCompleto) ||
      (/\bRESUMO\s+FINANCEIRO\b/.test(textoCompleto) &&
        (/\bNEGOCIOS\s+REALIZADOS\b/.test(textoCompleto) || /MERCADORIA/.test(textoCompleto))) ||
      (dadosGerais.nr_nota && dadosGerais.cnpj && dadosGerais.data_pregao);

    if (!reconhecida) {
      erros.push({
        nivel: "erro",
        mensagem: "Nota não reconhecida. O PDF não contém os marcadores esperados de uma nota de " +
          "negociação. Nenhum campo foi preenchido."
      });
      return {
        ok: false,
        reconhecida: false,
        erros: erros,
        avisos: avisos,
        dadosGerais: dadosGerais,
        linhas: [],
        resumo: {},
        modo: null,
        pendentes: [],
        contagem: {
          paginas: (layout && layout.paginas || []).length,
          linhas: linhas.length,
          candidatas: 0,
          naoInterpretadas: 0
        }
      };
    }

    if (!dadosGerais.data_pregao) {
      avisos.push({
        nivel: "atencao",
        campo: "Data do pregão",
        mensagem: "Data do pregão não identificada; preencha antes de salvar."
      });
    }
    if (!dadosGerais.nr_nota) {
      avisos.push({
        nivel: "atencao",
        campo: "Número da nota",
        mensagem: "Número da nota não identificado; confira antes de salvar."
      });
    }
    if (!dadosGerais.cnpj) {
      avisos.push({
        nivel: "info",
        campo: "CNPJ da corretora",
        mensagem: "CNPJ não identificado com segurança. Ele não é gravado no formulário; " +
          "serve apenas para conferência da nota."
      });
    }

    const negociacoes = extrairNegociacoes(linhas, avisos);
    const resumo = extrairResumo(linhas, avisos);

    const algumDado = Object.keys(dadosGerais).some(function (chave) {
      return !!dadosGerais[chave];
    }) || negociacoes.linhas.length > 0 ||
      Object.keys(resumo).some(function (chave) { return !!resumo[chave].valor; });
    if (!algumDado) {
      erros.push({
        nivel: "erro",
        mensagem: "A nota foi reconhecida pelo título, mas nenhum campo pôde ser lido com " +
          "segurança. O formulário não foi preenchido."
      });
      return {
        ok: false,
        reconhecida: true,
        erros: erros,
        avisos: avisos,
        dadosGerais: dadosGerais,
        linhas: negociacoes.linhas,
        resumo: resumo,
        modo: null,
        pendentes: [],
        contagem: {
          paginas: (layout && layout.paginas || []).length,
          linhas: linhas.length,
          candidatas: negociacoes.candidatas,
          naoInterpretadas: negociacoes.naoInterpretadas
        }
      };
    }

    const modo = inferirModo(negociacoes.linhas);
    if (modo.bloqueio) {
      return {
        ok: false,
        reconhecida: true,
        erros: [{
          nivel: "erro",
          mensagem: "Ticker à vista detectado em tabela de outro formato. O importador de futuros não converterá essa tabela; use o leitor específico de ações à vista."
        }],
        avisos: avisos,
        dadosGerais: dadosGerais,
        linhas: [],
        resumo: {},
        modo: null,
        pendentes: ["Leitor específico de ações à vista"],
        contagem: {
          paginas: (layout && layout.paginas || []).length,
          linhas: linhas.length,
          candidatas: negociacoes.candidatas,
          naoInterpretadas: negociacoes.naoInterpretadas
        }
      };
    }
    if (modo.modo) {
      avisos.push({
        nivel: "info",
        campo: "Modo",
        mensagem: "Modo sugerido pela leitura: " +
          (modo.modo === "day_trade_futuros" ? "day trade futuros" : "ações à vista") +
          " (" + modo.motivo + "). Confira a seleção antes de salvar."
      });
    } else if (negociacoes.linhas.length) {
      avisos.push({
        nivel: "atencao",
        campo: "Modo",
        mensagem: "Não foi possível sugerir o modo com segurança (" + modo.motivo +
          "); selecione manualmente antes de salvar."
      });
    }

    const pendentes = [];
    const rotulosGerais = {
      corretora: "Corretora",
      cnpj: "CNPJ da corretora (informativo)",
      nr_nota: "Número da nota",
      folha: "Folha",
      data_pregao: "Data do pregão",
      nr_corretora: "Número da corretora"
    };
    for (const chave of Object.keys(dadosGerais)) {
      if (!dadosGerais[chave]) pendentes.push(rotulosGerais[chave]);
    }
    for (const chave of Object.keys(resumo)) {
      if (!resumo[chave].valor) pendentes.push(resumo[chave].rotulo);
    }
    if (!negociacoes.linhas.length) pendentes.push("Negociações");

    return {
      ok: true,
      reconhecida: true,
      erros: erros,
      avisos: avisos,
      dadosGerais: dadosGerais,
      linhas: negociacoes.linhas,
      resumo: resumo,
      modo: modo.modo,
      motivoModo: modo.motivo,
      pendentes: pendentes,
      contagem: {
        paginas: (layout && layout.paginas || []).length,
        linhas: linhas.length,
        candidatas: negociacoes.candidatas,
        naoInterpretadas: negociacoes.naoInterpretadas
      }
    };
  }

  function diagnosticoEstrutural(layout, resultado) {
    const linhas = construirLinhas(layout);
    const blocoResumo = localizarBlocoResumo(linhas);
    const cabecalho = acharCabecalhoNegociacoes(linhas);
    const ancoras = cabecalho ? montarAncoras(cabecalho.linhas) : {};
    const analise = analisarResumo(linhas, []);
    const resumo = (resultado && resultado.resumo) || analise.resumo;
    const dadosGerais = (resultado && resultado.dadosGerais) || {};
    const contagem = (resultado && resultado.contagem) || {};
    const negociacoes = (resultado && resultado.linhas) || [];

    const colunas = Object.keys(ancoras)
      .map(function (chave) {
        return { chave: chave, x: Math.round(ancoras[chave].x) };
      })
      .sort(function (a, b) { return a.x - b.x; });

    const camposResumo = CAMPOS_RESUMO.map(function (campo) {
      const ocorrencias = analise.detalhes[campo.chave] || [];
      const item = resumo[campo.chave] || {};
      return {
        campo: campo.texto,
        chave: campo.chave,
        rotulosEncontrados: ocorrencias.length,
        ocorrencias: ocorrencias,
        valorAssociado: !!item.valor,
        dcAssociado: !!item.dc
      };
    });

    const linhasNegociacao = negociacoes.map(function (linha) {
      const colunasPreenchidas = {
        lado: !!linha.lado,
        mercadoria: !!linha.mercadoria,
        vencimento: !!linha.vencimento,
        quantidade: !!linha.qtd,
        preco: !!linha.preco,
        tipo: !!linha.tipo,
        valor: !!linha.valor,
        dc: !!linha.dc,
        taxa: !!linha.taxa
      };
      return {
        colunas: colunasPreenchidas,
        completa: Object.keys(colunasPreenchidas).every(function (chave) {
          return colunasPreenchidas[chave];
        })
      };
    });

    return {
      tipo: "fiscal-trader-pdf-diagnostico",
      versao: 2,
      contemValores: false,
      observacao: "Diagnóstico estrutural v2: não contém PDF, texto, valores, senha ou dados pessoais.",
      paginas: ((layout && layout.paginas) || []).map(function (pagina) {
        return {
          numero: pagina.numero,
          largura: Math.round(pagina.largura),
          altura: Math.round(pagina.altura)
        };
      }),
      linhasExtraidas: linhas.length,
      caracteresExtraidos: (layout && layout.caracteres) || 0,
      tabelaNegociacoes: {
        cabecalhoReconhecido: !!cabecalho,
        colunas: colunas,
        linhasReconhecidas: negociacoes.length,
        linhas: linhasNegociacao,
        linhasCompletas: linhasNegociacao.filter(function (linha) {
          return linha.completa;
        }).length,
        candidatas: contagem.candidatas || 0,
        naoInterpretadas: contagem.naoInterpretadas || 0
      },
      resumoFinanceiro: {
        blocoReconhecido: !!blocoResumo,
        campos: camposResumo
      },
      dadosGerais: Object.keys(dadosGerais).map(function (chave) {
        return { campo: chave, preenchido: !!dadosGerais[chave] };
      }),
      modo: {
        sugerido: (resultado && resultado.modo) || null,
        motivo: (resultado && resultado.motivoModo) || ""
      },
      avisos: ((resultado && resultado.avisos) || []).map(function (aviso) {
        return {
          nivel: aviso.nivel || "",
          campo: aviso.campo || "",
          mensagem: aviso.mensagem || ""
        };
      }),
      erros: ((resultado && resultado.erros) || []).map(function (erro) {
        return { mensagem: erro.mensagem || "" };
      })
    };
  }

  return {
    PdfImportError: PdfImportError,
    MAX_PDF_BYTES: MAX_PDF_BYTES,
    lerPdf: lerPdf,
    interpretarNota: interpretarNota,
    diagnosticoEstrutural: diagnosticoEstrutural,
    construirLinhas: construirLinhas,
    normalizar: normalizar,
    normalizarValor: normalizarValor
  };
});

/* Adaptador local para o conteudo fiscal-nota-v2.
 *
 * Sem rede, sem Supabase, sem persistencia e sem geracao de UUIDs.
 * Recebe a nota local (centavos inteiros, textos brasileiros) e devolve um
 * envelope com os argumentos futuros da RPC e o conteudo v2 exato.
 *
 * O envelope e:
 *   { p_client_id, p_supersedes_id, p_content: { schema, header, lines, summary } }
 *
 * broker_id/account_id sao IDs remotos confirmados e devem ser fornecidos
 * explicitamente pelo chamador; este modulo nao consulta catalogo/contas.
 *
 * A modalidade local common e convertida para comum apenas no conteudo
 * remoto. Limites espelhados: folha 1..9999, 1..2000 linhas e p_content
 * com no maximo 1 MiB em UTF-8 (com margem conservadora).
 *
 * IRRF vazio: o contrato remoto exige summary.irrf numerico e >= 0; nao
 * existe null para esse campo. A opcao explicita irrf_vazio_como_zero
 * converte a ausencia local em 0.00. Sem essa confirmacao o adaptador
 * bloqueia a preparacao, para nao perder a informacao silenciosamente.
 */
(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FiscalNotaV2 = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const SCHEMA = "fiscal-nota-v2";
  const MODALIDADES = ["common", "day_trade"];
  const MODALIDADES_REMOTAS = ["comum", "day_trade"];
  const MODALIDADE_REMOTA = { common: "comum", day_trade: "day_trade" };
  const MAX_FOLHA = 9999;
  const MAX_LINHAS = 2000;
  const MAX_CONTENT_BYTES = 1024 * 1024;
  /* O texto jsonb do PostgreSQL acrescenta espacos e ordena chaves. A
     representacao canonica abaixo supera o JSON compacto; a margem evita
     que um conteudo aceito aqui ultrapasse notes.content no servidor. */
  const MARGEM_CANONICA_BYTES = 4096;
  const MAX_CONTENT_BYTES_CONSERVADOR = MAX_CONTENT_BYTES - MARGEM_CANONICA_BYTES;
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  const ID_LOCAL_RE = /^[A-Za-z0-9_-]{1,128}$/;
  const UUID_NAMESPACE = "6ba7b810-9dad-11d1-80b4-00c04fd430c8";

  function falha(campo, mensagem) {
    const erro = new Error(campo + ": " + mensagem);
    erro.campo = campo;
    return erro;
  }

  function exigirObjeto(valor, campo) {
    if (valor === null || typeof valor !== "object" || Array.isArray(valor)) {
      throw falha(campo, "objeto obrigatorio ausente ou invalido");
    }
    return valor;
  }

  function exigirTexto(valor, campo, obrigatorio) {
    if (valor === null || valor === undefined) {
      if (obrigatorio) throw falha(campo, "texto obrigatorio ausente");
      return "";
    }
    if (typeof valor !== "string") throw falha(campo, "texto invalido");
    if (obrigatorio && valor.trim() === "") throw falha(campo, "texto obrigatorio vazio");
    return valor;
  }

  function validarUuid(valor, campo) {
    if (typeof valor !== "string" || !UUID_RE.test(valor)) {
      throw falha(campo, "UUID local invalido");
    }
    return valor;
  }

  function validarUuidRemoto(valor, campo) {
    if (typeof valor !== "string" || !UUID_RE.test(valor)) {
      throw falha(campo, "UUID remoto confirmado invalido");
    }
    return valor;
  }

  function rotacionar32(valor, bits) {
    return ((valor << bits) | (valor >>> (32 - bits))) >>> 0;
  }

  function sha1Bytes(bytes) {
    const tamanhoBits = bytes.length * 8;
    const dados = bytes.slice();
    dados.push(0x80);
    while (dados.length % 64 !== 56) dados.push(0);
    const alto = Math.floor(tamanhoBits / 0x100000000);
    const baixo = tamanhoBits >>> 0;
    dados.push(
      (alto >>> 24) & 255, (alto >>> 16) & 255, (alto >>> 8) & 255, alto & 255,
      (baixo >>> 24) & 255, (baixo >>> 16) & 255, (baixo >>> 8) & 255, baixo & 255
    );

    let h0 = 0x67452301;
    let h1 = 0xEFCDAB89;
    let h2 = 0x98BADCFE;
    let h3 = 0x10325476;
    let h4 = 0xC3D2E1F0;
    const palavras = new Array(80);

    for (let bloco = 0; bloco < dados.length; bloco += 64) {
      for (let i = 0; i < 16; i++) {
        const p = bloco + i * 4;
        palavras[i] = ((dados[p] << 24) | (dados[p + 1] << 16) |
          (dados[p + 2] << 8) | dados[p + 3]) >>> 0;
      }
      for (let i = 16; i < 80; i++) {
        palavras[i] = rotacionar32(
          palavras[i - 3] ^ palavras[i - 8] ^ palavras[i - 14] ^ palavras[i - 16],
          1
        );
      }

      let a = h0;
      let b = h1;
      let c = h2;
      let d = h3;
      let e = h4;

      for (let i = 0; i < 80; i++) {
        let f;
        let k;
        if (i < 20) {
          f = (b & c) | ((~b) & d);
          k = 0x5A827999;
        } else if (i < 40) {
          f = b ^ c ^ d;
          k = 0x6ED9EBA1;
        } else if (i < 60) {
          f = (b & c) | (b & d) | (c & d);
          k = 0x8F1BBCDC;
        } else {
          f = b ^ c ^ d;
          k = 0xCA62C1D6;
        }
        const temp = (rotacionar32(a, 5) + f + e + k + palavras[i]) >>> 0;
        e = d;
        d = c;
        c = rotacionar32(b, 30);
        b = a;
        a = temp;
      }

      h0 = (h0 + a) >>> 0;
      h1 = (h1 + b) >>> 0;
      h2 = (h2 + c) >>> 0;
      h3 = (h3 + d) >>> 0;
      h4 = (h4 + e) >>> 0;
    }

    const saida = [];
    for (const palavra of [h0, h1, h2, h3, h4]) {
      saida.push((palavra >>> 24) & 255, (palavra >>> 16) & 255,
        (palavra >>> 8) & 255, palavra & 255);
    }
    return saida;
  }

  function bytesUtf8(texto) {
    const bytes = [];
    for (let i = 0; i < texto.length; i++) {
      let codigo = texto.charCodeAt(i);
      if (codigo >= 0xD800 && codigo <= 0xDBFF && i + 1 < texto.length) {
        const proximo = texto.charCodeAt(i + 1);
        if (proximo >= 0xDC00 && proximo <= 0xDFFF) {
          codigo = 0x10000 + ((codigo - 0xD800) << 10) + (proximo - 0xDC00);
          i++;
        }
      }
      if (codigo < 0x80) {
        bytes.push(codigo);
      } else if (codigo < 0x800) {
        bytes.push(0xC0 | (codigo >> 6), 0x80 | (codigo & 0x3F));
      } else if (codigo < 0x10000) {
        bytes.push(0xE0 | (codigo >> 12), 0x80 | ((codigo >> 6) & 0x3F),
          0x80 | (codigo & 0x3F));
      } else {
        bytes.push(0xF0 | (codigo >> 18), 0x80 | ((codigo >> 12) & 0x3F),
          0x80 | ((codigo >> 6) & 0x3F), 0x80 | (codigo & 0x3F));
      }
    }
    return bytes;
  }

  function uuidV5(nome) {
    const namespace = UUID_NAMESPACE.replace(/-/g, "");
    const bytes = [];
    for (let i = 0; i < namespace.length; i += 2) {
      bytes.push(parseInt(namespace.slice(i, i + 2), 16));
    }
    const hash = sha1Bytes(bytes.concat(bytesUtf8(nome))).slice(0, 16);
    hash[6] = (hash[6] & 0x0F) | 0x50;
    hash[8] = (hash[8] & 0x3F) | 0x80;
    const hex = hash.map(function (byte) {
      return byte.toString(16).padStart(2, "0");
    }).join("");
    return hex.slice(0, 8) + "-" + hex.slice(8, 12) + "-" +
      hex.slice(12, 16) + "-" + hex.slice(16, 20) + "-" + hex.slice(20);
  }

  function validarIdLocal(valor, campo) {
    if (typeof valor !== "string" || !ID_LOCAL_RE.test(valor)) {
      throw falha(campo, "identificador local ausente ou invalido");
    }
    return valor;
  }

  function resolverIdRemoto(valor, campo, nome) {
    validarIdLocal(valor, campo);
    if (UUID_RE.test(valor)) return valor;
    return uuidV5(nome);
  }

  function contarBytesUtf8(texto) {
    let bytes = 0;
    for (let i = 0; i < texto.length; i++) {
      const codigo = texto.charCodeAt(i);
      if (codigo < 0x80) {
        bytes += 1;
      } else if (codigo < 0x800) {
        bytes += 2;
      } else if (codigo >= 0xD800 && codigo <= 0xDBFF && i + 1 < texto.length) {
        const proximo = texto.charCodeAt(i + 1);
        if (proximo >= 0xDC00 && proximo <= 0xDFFF) {
          bytes += 4;
          i++;
        } else {
          bytes += 3;
        }
      } else {
        bytes += 3;
      }
    }
    return bytes;
  }

  function serializarCanonico(valor, vistos) {
    if (valor === null) return "null";
    const tipo = typeof valor;
    if (tipo === "number") {
      if (!Number.isFinite(valor)) throw falha("p_content", "numero nao finito");
      return JSON.stringify(valor);
    }
    if (tipo === "string" || tipo === "boolean") return JSON.stringify(valor);
    if (tipo !== "object") throw falha("p_content", "valor nao serializavel");
    if (vistos.has(valor)) throw falha("p_content", "estrutura ciclica");
    vistos.add(valor);
    let saida;
    if (Array.isArray(valor)) {
      saida = "[" + valor.map(function (item) {
        return serializarCanonico(item, vistos);
      }).join(", ") + "]";
    } else {
      const chaves = Object.keys(valor).sort();
      saida = "{" + chaves.map(function (chave) {
        return JSON.stringify(chave) + ": " + serializarCanonico(valor[chave], vistos);
      }).join(", ") + "}";
    }
    vistos.delete(valor);
    return saida;
  }

  function validarTamanhoConteudo(conteudo) {
    /* Pre-flight conservador; a constraint notes.content do PostgreSQL
       continua sendo a autoridade final. */
    let texto;
    try {
      texto = serializarCanonico(conteudo, new Set());
    } catch (e) {
      if (e && e.campo) throw e;
      throw falha("p_content", "conteudo nao serializavel");
    }
    const bytes = contarBytesUtf8(texto);
    if (bytes > MAX_CONTENT_BYTES_CONSERVADOR) {
      throw falha(
        "p_content",
        "conteudo excede o limite conservador de 1 MiB (" +
          MAX_CONTENT_BYTES_CONSERVADOR + " bytes UTF-8; limite remoto " +
          MAX_CONTENT_BYTES + ")"
      );
    }
    return true;
  }

  function normalizarTicker(valor) {
    const ticker = exigirTexto(valor, "linha.mercadoria", true).trim().toUpperCase();
    if (!/^[A-Z0-9][A-Z0-9 .-]{0,19}$/.test(ticker) || !/[A-Z]/.test(ticker)) {
      throw falha("linha.mercadoria", "ticker invalido");
    }
    return ticker;
  }

  function parseCentavosLocal(valor, campo) {
    if (typeof valor === "number") {
      if (!Number.isSafeInteger(valor)) throw falha(campo, "centavos nao sao inteiro seguro");
      return valor;
    }
    if (typeof valor !== "string") throw falha(campo, "valor monetario invalido");

    let bruto = valor.trim().replace(/^R\$\s*/i, "").replace(/\s/g, "");
    if (bruto === "") throw falha(campo, "valor monetario ausente");
    /* Mesma interpretacao de parseBR usada pelo formulario local:
       comma e o separador decimal; com comma, pontos sao milhares. */
    if (bruto.includes(",")) bruto = bruto.replace(/\./g, "").replace(",", ".");
    if (!/^-?\d+(\.\d+)?$/.test(bruto)) throw falha(campo, "valor monetario invalido");

    const numero = Number(bruto);
    if (!Number.isFinite(numero)) throw falha(campo, "valor monetario invalido");
    const centavos = Math.round(numero * 100);
    if (!Number.isSafeInteger(centavos)) {
      throw falha(campo, "valor monetario fora do limite seguro");
    }
    return centavos;
  }

  function centavosParaReais(centavos, campo) {
    if (!Number.isSafeInteger(centavos)) {
      throw falha(campo, "centavos nao sao inteiro seguro");
    }
    const reais = centavos / 100;
    if (!Number.isFinite(reais)) throw falha(campo, "valor monetario invalido");
    return reais;
  }

  /* Parser proprio do preco unitario: preserva ate 6 casas decimais, sem
     reutilizar parseBR (que arredonda para centavos). Rejeita formatos
     ambiguos, inclusive ponto unico sem comma. */
  function parsePrecoUnitario(valor) {
    const texto = exigirTexto(valor, "linha.preco", true).trim().replace(/^R\$\s*/i, "").replace(/\s/g, "");
    if (texto === "") throw falha("linha.preco", "preco ausente");

    let inteiro;
    let decimal = "";
    if (texto.includes(",")) {
      if ((texto.match(/,/g) || []).length !== 1) {
        throw falha("linha.preco", "formato de preco ambiguo");
      }
      const partes = texto.split(",");
      inteiro = partes[0];
      decimal = partes[1];
      if (!/^\d+$/.test(inteiro) && !/^\d{1,3}(\.\d{3})+$/.test(inteiro)) {
        throw falha("linha.preco", "parte inteira do preco invalida");
      }
      if (!/^\d{1,6}$/.test(decimal)) {
        throw falha("linha.preco", "preco deve ter de 1 a 6 casas decimais");
      }
      inteiro = inteiro.replace(/\./g, "");
    } else if (/^\d+$/.test(texto)) {
      inteiro = texto;
    } else if (/^\d{1,3}(\.\d{3}){2,}$/.test(texto)) {
      inteiro = texto.replace(/\./g, "");
    } else {
      throw falha("linha.preco", "formato de preco invalido ou ambiguo");
    }

    if (!/^\d+$/.test(inteiro)) throw falha("linha.preco", "preco invalido");
    const micro = Number(inteiro) * 1000000 + Number((decimal + "000000").slice(0, 6));
    if (!Number.isSafeInteger(micro)) {
      throw falha("linha.preco", "preco fora do limite seguro");
    }
    const numero = micro / 1000000;
    if (!Number.isFinite(numero)) throw falha("linha.preco", "preco invalido");
    if (Number(numero.toFixed(6)) !== numero) {
      throw falha("linha.preco", "preco nao pode ser serializado sem perda");
    }
    return numero;
  }

  function mapearModalidadeRemota(valor) {
    /* O modelo local usa common/day_trade; o banco aceita comum/day_trade.
       A conversao acontece somente nesta fronteira. */
    if (typeof valor !== "string" || MODALIDADES.indexOf(valor) === -1) {
      throw falha("linha.modalidade", "modalidade ausente ou invalida");
    }
    return MODALIDADE_REMOTA[valor];
  }

  function validarInteiroPositivo(valor, campo, maximo) {
    let numero;
    if (typeof valor === "number") numero = valor;
    else if (typeof valor === "string" && /^\d+$/.test(valor.trim())) numero = Number(valor.trim());
    else throw falha(campo, "inteiro positivo invalido");
    if (!Number.isSafeInteger(numero) || numero <= 0) {
      throw falha(campo, "inteiro positivo invalido");
    }
    if (maximo !== undefined && numero > maximo) {
      throw falha(campo, "inteiro positivo acima do limite permitido");
    }
    return numero;
  }

  function validarDataIso(valor) {
    if (typeof valor !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(valor)) {
      throw falha("nota.data_pregao", "data invalida");
    }
    const data = new Date(valor + "T00:00:00Z");
    if (Number.isNaN(data.getTime()) || data.toISOString().slice(0, 10) !== valor) {
      throw falha("nota.data_pregao", "data invalida");
    }
    return valor;
  }

  function resumoCentavos(nota, chave, opcional, zeroSeVazio) {
    const resumo = nota.resumo;
    if (resumo === null || typeof resumo !== "object" || resumo.r === null || typeof resumo.r !== "object") {
      if (opcional) return null;
      throw falha("summary." + chave, "origem local ausente");
    }
    if (!Object.prototype.hasOwnProperty.call(resumo.r, chave)) {
      if (opcional) return null;
      throw falha("summary." + chave, "origem local ausente");
    }
    const bruto = resumo.r[chave];
    if (bruto === null || bruto === undefined || (typeof bruto === "string" && bruto.trim() === "")) {
      /* O contrato remoto exige summary.irrf numerico e >= 0. Uma nota
         sem retencao pode deixar o campo vazio no formulario local; a
         conversao para 0.00 so acontece quando o chamador confirma
         explicitamente (irrf_vazio_como_zero), nunca por omissao. */
      if (zeroSeVazio === true) return 0;
      if (opcional) return null;
      throw falha("summary." + chave, "valor obrigatorio ausente");
    }
    return parseCentavosLocal(bruto, "summary." + chave);
  }

  function irrfSumarioVazio(nota) {
    if (!nota || typeof nota !== "object" ||
        !nota.resumo || typeof nota.resumo !== "object" ||
        !nota.resumo.r || typeof nota.resumo.r !== "object" ||
        !Object.prototype.hasOwnProperty.call(nota.resumo.r, "irrf")) {
      return false;
    }
    const bruto = nota.resumo.r.irrf;
    return bruto === null || bruto === undefined ||
      (typeof bruto === "string" && bruto.trim() === "");
  }

  function valorResumoComSinal(nota, chave, campoDc, opcional) {
    const centavos = resumoCentavos(nota, chave, opcional);
    if (centavos === null) return null;
    const dc = nota.resumo && nota.resumo.dc ? nota.resumo.dc[campoDc] : null;
    if (dc !== "D" && dc !== "C") {
      throw falha("summary." + chave, "indicador D/C ausente ou invalido");
    }
    if (centavos === 0) return 0;
    return dc === "D" ? -Math.abs(centavos) : Math.abs(centavos);
  }

  function montarLinha(linha, indice, notaId, notaUuid, identidades, modoNota) {
    exigirObjeto(linha, "linha");
    if (!Number.isSafeInteger(indice) || indice < 0) {
      throw falha("linha.line_number", "indice de linha invalido");
    }
    const lineNumber = indice + 1;
    let clientLineId;
    let identidadeLinha;

    if (linha.id === undefined) {
      if (!UUID_RE.test(notaId)) {
        throw falha("nota.id", "nota sem UUID valido para derivar client_line_id");
      }
      clientLineId = uuidV5(
        "fiscal-trader:note:" + notaUuid + ":line-number:" + lineNumber
      );
      identidadeLinha = "line-number:" + notaUuid + ":" + lineNumber;
    } else {
      clientLineId = resolverIdRemoto(
        linha.id,
        "linha.id",
        "fiscal-trader:note:" + notaId + ":line:" + linha.id
      );
      identidadeLinha = String(notaId) + "\u0000" + String(linha.id);
    }

    if (identidades.has(clientLineId)) {
      throw falha("linha.id", "client_line_id duplicado ou colisao de identificador");
    }
    identidades.set(clientLineId, identidadeLinha);

    const lado = exigirTexto(linha.lado, "linha.lado", true);
    const dc = exigirTexto(linha.dc, "linha.dc", true);
    if (lado !== "C" && lado !== "V") throw falha("linha.lado", "lado invalido");
    if (dc !== "D" && dc !== "C") throw falha("linha.dc", "direcao invalida");
    /* Em Acoes a Vista V2, conserva-se a regra historica. Em Day Trade/Futuros,
       side (compra/venda) e direction (D/C) sao campos independentes da nota. */
    if (modoNota === "acoes_a_vista") {
      if (lado === "C" && dc !== "D") throw falha("linha.dc", "compra exige direcao D");
      if (lado === "V" && dc !== "C") throw falha("linha.dc", "venda exige direcao C");
    }

    const modalidade = mapearModalidadeRemota(linha.modalidade);
    const ticker = normalizarTicker(linha.mercadoria);
    const quantidade = validarInteiroPositivo(linha.qtd, "linha.qtd");
    const preco = parsePrecoUnitario(linha.preco);
    if (!(preco > 0)) throw falha("linha.preco", "preco deve ser positivo");

    if (!Number.isSafeInteger(linha.valor)) throw falha("linha.valor", "centavos nao sao inteiro seguro");
    if (linha.valor < 0) throw falha("linha.valor", "gross_value nao pode ser negativo");
    if (!Number.isSafeInteger(linha.taxa)) throw falha("linha.taxa", "centavos nao sao inteiro seguro");
    if (linha.taxa < 0) throw falha("linha.taxa", "fees nao pode ser negativo");

    return {
      direction: dc,
      fees: centavosParaReais(linha.taxa, "linha.taxa"),
      gross_value: centavosParaReais(linha.valor, "linha.valor"),
      /* O modelo local nao guarda IRRF por linha; o contrato exige o campo
         e a nota nao indica retencao por operacao. O IRRF relevante para a
         nota e summary.irrf, tratado com confirmacao explicita. */
      irrf: 0,
      line_number: lineNumber,
      modality: modalidade,
      price: preco,
      quantity: quantidade,
      side: lado === "C" ? "compra" : "venda",
      ticker: ticker,
      client_line_id: clientLineId
    };
  }

  function montarConteudoV2(nota, opcoes) {
    exigirObjeto(nota, "nota");
    opcoes = opcoes === null || opcoes === undefined ? {} : exigirObjeto(opcoes, "opcoes");

    validarIdLocal(nota.id, "nota.id");
    const notaUuid = resolverIdRemoto(
      nota.id,
      "nota.id",
      "fiscal-trader:note:" + nota.id
    );
    const modo = exigirTexto(nota.modo, "nota.modo", true);
    if (modo !== "day_trade_futuros" && modo !== "acoes_a_vista") {
      throw falha("nota.modo", "modo de nota invalido");
    }
    const numeroNota = exigirTexto(nota.nr_nota, "nota.nr_nota", true).trim();
    if (!/^[A-Za-z0-9./-]{1,32}$/.test(numeroNota)) {
      throw falha("nota.nr_nota", "numero de nota invalido");
    }
    const folha = validarInteiroPositivo(nota.folha, "nota.folha", MAX_FOLHA);
    const dataPregao = validarDataIso(nota.data_pregao);

    if (typeof opcoes.broker_id !== "string" || !UUID_RE.test(opcoes.broker_id)) {
      throw falha("opcoes.broker_id", "broker_id remoto confirmado ausente ou invalido");
    }
    if (typeof opcoes.account_id !== "string" || !UUID_RE.test(opcoes.account_id)) {
      throw falha("opcoes.account_id", "account_id remoto confirmado ausente ou invalido");
    }

    const linhas = nota.linhas;
    if (!Array.isArray(linhas) || linhas.length === 0) {
      throw falha("nota.linhas", "nota sem linhas");
    }
    if (linhas.length > MAX_LINHAS) {
      throw falha("nota.linhas", "nota excede " + MAX_LINHAS + " linhas");
    }
    const identidadesLinhas = new Map();
    const linhasV2 = linhas.map(function (linha, indice) {
      return montarLinha(linha, indice, nota.id, notaUuid, identidadesLinhas, modo);
    });

    const grossValueCentavos = resumoCentavos(nota, "valor_negocios", false);
    const irrfCentavos = resumoCentavos(
      nota,
      "irrf",
      false,
      opcoes.irrf_vazio_como_zero === true
    );
    const irrfDtCentavos = resumoCentavos(nota, "irrf_dt", false);
    const totalCostsCentavos = resumoCentavos(nota, "total_custos", false);
    const totalNetCentavos = valorResumoComSinal(nota, "total_liquido", "total_liquido_dc", false);
    const totalConferenceCentavos = valorResumoComSinal(nota, "total_conferencia", "total_conferencia_dc", true);

    if (grossValueCentavos < 0) throw falha("summary.valor_negocios", "gross_value nao pode ser negativo");
    if (irrfCentavos < 0) throw falha("summary.irrf", "irrf nao pode ser negativo");
    if (irrfDtCentavos < 0) throw falha("summary.irrf_dt", "irrf_day_trade nao pode ser negativo");
    if (totalCostsCentavos < 0) throw falha("summary.total_custos", "total_costs nao pode ser negativo");

    const conteudo = {
      schema: SCHEMA,
      header: {
        account_id: opcoes.account_id,
        broker_id: opcoes.broker_id,
        mode: modo,
        note_number: numeroNota,
        note_sheet: folha,
        trade_date: dataPregao
      },
      lines: linhasV2,
      summary: {
        gross_value: centavosParaReais(grossValueCentavos, "summary.valor_negocios"),
        irrf: centavosParaReais(irrfCentavos, "summary.irrf"),
        irrf_day_trade: centavosParaReais(irrfDtCentavos, "summary.irrf_dt"),
        total_conference: totalConferenceCentavos === null
          ? null
          : centavosParaReais(totalConferenceCentavos, "summary.total_conferencia"),
        total_costs: centavosParaReais(totalCostsCentavos, "summary.total_custos"),
        total_net: centavosParaReais(totalNetCentavos, "summary.total_liquido")
      }
    };
    validarTamanhoConteudo(conteudo);
    return conteudo;
  }

  function validarNotaParaRemoto(nota, opcoes) {
    montarConteudoV2(nota, opcoes);
    return true;
  }

  function adaptarNotaParaRemoto(nota, opcoes) {
    const pClientId = resolverIdRemoto(
      nota.id,
      "nota.id",
      "fiscal-trader:note:" + nota.id
    );
    const pContent = montarConteudoV2(nota, opcoes);
    opcoes = opcoes === null || opcoes === undefined ? {} : opcoes;
    let supersedesId = null;
    if (opcoes.supersedes_id !== undefined && opcoes.supersedes_id !== null) {
      supersedesId = validarUuidRemoto(opcoes.supersedes_id, "opcoes.supersedes_id");
    }
    if (opcoes.substitui === true && supersedesId === null) {
      throw falha("opcoes.supersedes_id", "substituicao sem ID remoto confirmado da nota anterior");
    }
    return {
      p_client_id: pClientId,
      p_supersedes_id: supersedesId,
      p_content: pContent
    };
  }

  return {
    SCHEMA: SCHEMA,
    MODALIDADES: MODALIDADES,
    MODALIDADES_REMOTAS: MODALIDADES_REMOTAS,
    MAX_FOLHA: MAX_FOLHA,
    MAX_LINHAS: MAX_LINHAS,
    MAX_CONTENT_BYTES: MAX_CONTENT_BYTES,
    MAX_CONTENT_BYTES_CONSERVADOR: MAX_CONTENT_BYTES_CONSERVADOR,
    UUID_RE: UUID_RE,
    UUID_NAMESPACE: UUID_NAMESPACE,
    uuidV5: uuidV5,
    contarBytesUtf8: contarBytesUtf8,
    validarTamanhoConteudo: validarTamanhoConteudo,
    parseCentavosLocal: parseCentavosLocal,
    centavosParaReais: centavosParaReais,
    parsePrecoUnitario: parsePrecoUnitario,
    normalizarTicker: normalizarTicker,
    irrfSumarioVazio: irrfSumarioVazio,
    validarNotaParaRemoto: validarNotaParaRemoto,
    montarConteudoV2: montarConteudoV2,
    adaptarNotaParaRemoto: adaptarNotaParaRemoto
  };
});

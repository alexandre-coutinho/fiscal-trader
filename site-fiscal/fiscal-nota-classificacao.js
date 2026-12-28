/* Classificacao canonica das notas locais.
 *
 * O mercado por linha substitui a antiga estrategia operacional na interface.
 * Os campos operacionais legados sao mantidos apenas para leitura de backups
 * e notas ja gravadas; o cabecalho continua identificando o padrao da nota.
 */
(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FiscalNotaClassificacao = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const SCHEMA = "fiscal-note-classification-v1";
  const MERCADOS = ["a_vista", "futuros", "nao_classificado"];
  const MERCADOS_LINHA = ["a_vista", "opcoes", "futuro"];
  const MODELOS_ENTRADA = [
    "unificado_legado_v1",
    "acoes_a_vista_v1",
    "futuros_v1"
  ];
  const MODALIDADES_FISCAIS = ["comum", "day_trade", "nao_classificado"];
  const ESTRATEGIAS_LEGADAS = ["swing_trade", "outra", "nao_informada"];

  function objeto(v) {
    return v !== null && typeof v === "object" && !Array.isArray(v);
  }

  function mercadoDoModo(modo) {
    if (modo === "acoes_a_vista") return "a_vista";
    if (modo === "day_trade_futuros") return "futuros";
    return "nao_classificado";
  }

  function mercadoDaLinha(linha, modo) {
    const mercado = linha && linha.market;
    if (MERCADOS_LINHA.indexOf(mercado) !== -1) return mercado;
    // Compatibilidade: notas anteriores nao guardavam mercado por linha.
    return modo === "day_trade_futuros" ? "futuro" : "a_vista";
  }

  function modalidadeFiscalLegada(modalidade) {
    if (modalidade === "common") return "comum";
    if (modalidade === "day_trade") return "day_trade";
    return "nao_classificado";
  }

  function modalidadeLegada(modalidadeFiscal) {
    if (modalidadeFiscal === "comum") return "common";
    if (modalidadeFiscal === "day_trade") return "day_trade";
    return "";
  }

  function modalidadeFiscalDaLinha(linha, modo) {
    const explicita = modalidadeFiscalLegada(linha && linha.modalidade);
    const tipo = linha && typeof linha.tipo === "string"
      ? linha.tipo.trim().toUpperCase()
      : "";
    const tipoDayTradeFuturos = modo === "day_trade_futuros" && tipo === "DAY TRADE";

    if (tipoDayTradeFuturos) {
      if (explicita !== "nao_classificado" && explicita !== "day_trade") {
        throw new TypeError("tipo documental DAY TRADE diverge da modalidade legada");
      }
      return "day_trade";
    }
    if (explicita !== "nao_classificado") return explicita;
    return "nao_classificado";
  }

  function estrategiaLegada(linha) {
    const valor = linha && linha.operational_strategy;
    return ESTRATEGIAS_LEGADAS.indexOf(valor) !== -1 ? valor : "nao_informada";
  }

  function criarMetadadosNota(nota, modeloEntrada) {
    if (!objeto(nota) || !Array.isArray(nota.linhas)) {
      throw new TypeError("nota e linhas sao obrigatorias");
    }
    const mercado = mercadoDoModo(nota.modo);
    if (mercado === "nao_classificado") {
      throw new TypeError("modo legado nao identifica o mercado");
    }
    const modelo = modeloEntrada || "unificado_legado_v1";
    if (MODELOS_ENTRADA.indexOf(modelo) === -1) {
      throw new TypeError("modelo de documento invalido");
    }
    if (modelo === "acoes_a_vista_v1" && mercado !== "a_vista") {
      throw new TypeError("modelo de acoes a vista exige mercado a_vista");
    }
    if (modelo === "futuros_v1" && mercado !== "futuros") {
      throw new TypeError("modelo de futuros exige mercado futuros");
    }

    return {
      classification_schema: SCHEMA,
      market: mercado,
      entry_model: modelo,
      lines: nota.linhas.map(function (linha) {
        return {
          tax_modality: modalidadeFiscalDaLinha(linha, nota.modo),
          market: mercadoDaLinha(linha, nota.modo),
          // Campo interno legado mantido para compatibilidade com o contrato V3.
          operational_strategy: estrategiaLegada(linha)
        };
      })
    };
  }

  function classificarNota(nota) {
    if (!objeto(nota) || !Array.isArray(nota.linhas)) {
      throw new TypeError("nota invalida para classificacao");
    }

    const metadadosLegados = criarMetadadosNota(nota, "unificado_legado_v1");
    const temMetadados = nota.classification_schema !== undefined ||
      nota.market !== undefined || nota.entry_model !== undefined ||
      nota.linhas.some(function (linha) {
        return linha && (linha.tax_modality !== undefined ||
          linha.market !== undefined || linha.operational_strategy !== undefined);
      });

    if (!temMetadados) {
      return {
        classification_schema: SCHEMA,
        market: metadadosLegados.market,
        entry_model: "unificado_legado_v1",
        lines: metadadosLegados.lines,
        legacy_projection: true
      };
    }

    validarNota(nota);
    return {
      classification_schema: nota.classification_schema,
      market: nota.market,
      entry_model: nota.entry_model,
      lines: nota.linhas.map(function (linha) {
        return {
          tax_modality: linha.tax_modality,
          market: mercadoDaLinha(linha, nota.modo),
          operational_strategy: estrategiaLegada(linha)
        };
      }),
      legacy_projection: false
    };
  }

  function validarNota(nota) {
    if (!objeto(nota) || !Array.isArray(nota.linhas)) {
      throw new TypeError("nota invalida para classificacao");
    }
    const temMetadados = nota.classification_schema !== undefined ||
      nota.market !== undefined || nota.entry_model !== undefined ||
      nota.linhas.some(function (linha) {
        return linha && (linha.tax_modality !== undefined ||
          linha.market !== undefined || linha.operational_strategy !== undefined);
      });
    if (!temMetadados) return true;

    if (nota.classification_schema !== SCHEMA) {
      throw new TypeError("classification_schema ausente ou desconhecido");
    }
    if (MERCADOS.indexOf(nota.market) === -1 || nota.market === "nao_classificado") {
      throw new TypeError("market ausente ou invalido");
    }
    if (MODELOS_ENTRADA.indexOf(nota.entry_model) === -1) {
      throw new TypeError("entry_model ausente ou invalido");
    }
    const mercadoLegado = mercadoDoModo(nota.modo);
    if (mercadoLegado !== "nao_classificado" && mercadoLegado !== nota.market) {
      throw new TypeError("market diverge do modo legado");
    }
    if (nota.entry_model === "acoes_a_vista_v1" && nota.market !== "a_vista") {
      throw new TypeError("entry_model de acoes diverge do mercado");
    }
    if (nota.entry_model === "futuros_v1" && nota.market !== "futuros") {
      throw new TypeError("entry_model de futuros diverge do mercado");
    }

    nota.linhas.forEach(function (linha, indice) {
      if (!objeto(linha)) throw new TypeError("linha " + (indice + 1) + " invalida");
      if (MODALIDADES_FISCAIS.indexOf(linha.tax_modality) === -1) {
        throw new TypeError("tax_modality ausente ou invalida na linha " + (indice + 1));
      }
      const mercadoLinha = mercadoDaLinha(linha, nota.modo);
      if (MERCADOS_LINHA.indexOf(mercadoLinha) === -1) {
        throw new TypeError("market ausente ou invalido na linha " + (indice + 1));
      }
      if (nota.modo === "day_trade_futuros" && mercadoLinha !== "futuro") {
        throw new TypeError("nota Day Trade/Futuros exige mercado futuro na linha " + (indice + 1));
      }
      const modalidadeEsperada = modalidadeFiscalDaLinha(linha, nota.modo);
      if (modalidadeEsperada !== linha.tax_modality) {
        throw new TypeError("tax_modality diverge da modalidade legada ou do tipo documental na linha " + (indice + 1));
      }
      if (linha.operational_strategy !== undefined &&
          ESTRATEGIAS_LEGADAS.indexOf(linha.operational_strategy) === -1) {
        throw new TypeError("operational_strategy legada invalida na linha " + (indice + 1));
      }
    });
    return true;
  }

  return Object.freeze({
    SCHEMA: SCHEMA,
    MERCADOS: Object.freeze(MERCADOS.slice()),
    MERCADOS_LINHA: Object.freeze(MERCADOS_LINHA.slice()),
    MODELOS_ENTRADA: Object.freeze(MODELOS_ENTRADA.slice()),
    MODALIDADES_FISCAIS: Object.freeze(MODALIDADES_FISCAIS.slice()),
    ESTRATEGIAS: Object.freeze(ESTRATEGIAS_LEGADAS.slice()),
    mercadoDoModo: mercadoDoModo,
    mercadoDaLinha: mercadoDaLinha,
    modalidadeFiscalLegada: modalidadeFiscalLegada,
    modalidadeLegada: modalidadeLegada,
    criarMetadadosNota: criarMetadadosNota,
    classificarNota: classificarNota,
    validarNota: validarNota
  });
});

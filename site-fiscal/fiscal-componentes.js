/* Contador de componentes da RPC v3.
 *
 * Conta exclusivamente as sete colecoes cobertas por components_sha256:
 * p_costs, p_irrf, p_irrf_groups, p_documents, p_position_groups,
 * p_custody_transfers e p_allocations.
 *
 * Nao conta linhas/operacoes (p_content.lines) nem linhas derivadas
 * (reviews de custo ou position_adjustments de transferencias).
 *
 * Modulo puro: sem DOM, fetch, Supabase, storage ou RPC.
 */
(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FiscalComponentes = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const MAX_COMPONENTES_POR_NOTA = 1000;

  /* Limites por colecao do contrato SQL (fiscal.v3_validate_collections).
     O limite total de 1.000 continua sendo a regra operacional da etapa;
     estes limites evitam chamar a RPC com payload que o servidor recusaria. */
  const LIMITES_COLECOES = Object.freeze({
    p_costs: 2000,
    p_irrf: 2000,
    p_irrf_groups: 200,
    p_documents: 50,
    p_position_groups: 100,
    p_custody_transfers: 100,
    p_allocations: 2000
  });

  const COLECOES = Object.freeze([
    "p_costs",
    "p_irrf",
    "p_irrf_groups",
    "p_documents",
    "p_position_groups",
    "p_custody_transfers",
    "p_allocations"
  ]);

  function falha(codigo, campo, mensagem) {
    const erro = new Error(campo + ": " + mensagem);
    erro.codigo = codigo || "COMPONENTES_INVALIDOS";
    erro.campo = campo || null;
    return erro;
  }

  function contarComponentes(payload) {
    if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
      throw falha("COMPONENTES_INVALIDOS", "payload", "objeto obrigatorio ausente");
    }
    const porColecao = {};
    let total = 0;
    for (const chave of COLECOES) {
      const valor = payload[chave];
      if (!Array.isArray(valor)) {
        throw falha("COMPONENTES_INVALIDOS", chave, "colecao deve ser array");
      }
      porColecao[chave] = valor.length;
      total += valor.length;
    }
    return {
      total: total,
      porColecao: Object.freeze(porColecao),
      limite: MAX_COMPONENTES_POR_NOTA,
      excedeu: total > MAX_COMPONENTES_POR_NOTA
    };
  }

  function validarLimitesColecoes(payload) {
    const contagem = contarComponentes(payload);
    for (const chave of COLECOES) {
      const limite = LIMITES_COLECOES[chave];
      if (contagem.porColecao[chave] > limite) {
        throw falha(
          "LIMITE_COLECAO",
          chave,
          "colecao tem " + contagem.porColecao[chave] +
            " itens; o limite e " + limite
        );
      }
    }
    return contagem;
  }

  function validarLimite(payload) {
    const contagem = validarLimitesColecoes(payload);
    if (contagem.excedeu) {
      throw falha(
        "LIMITE_COMPONENTES_POR_NOTA",
        "componentes",
        "nota tem " + contagem.total + " componentes; o limite e " +
          MAX_COMPONENTES_POR_NOTA
      );
    }
    return contagem;
  }

  return Object.freeze({
    MAX_COMPONENTES_POR_NOTA: MAX_COMPONENTES_POR_NOTA,
    LIMITES_COLECOES: LIMITES_COLECOES,
    COLECOES: COLECOES,
    contarComponentes: contarComponentes,
    validarLimitesColecoes: validarLimitesColecoes,
    validarLimite: validarLimite
  });
});

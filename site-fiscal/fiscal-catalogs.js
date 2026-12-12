/* Catálogos locais do Fiscal Trader.
 *
 * Este módulo não cria cliente Supabase, não lê tokens e não expõe a sessão.
 * Ele recebe a API restrita de FiscalAuth e apenas localiza/cadastra os
 * registros do próprio usuário autenticado, sempre por ação explícita.
 */
(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FiscalCatalogs = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  const CORRETORA_CLEAR = "Clear";
  const CONTA_CLEAR = "Clear";

  function falha(campo, mensagem, codigo, status) {
    const erro = new Error(campo + ": " + mensagem);
    erro.campo = campo;
    erro.codigo = codigo || "CATALOGO";
    erro.status = status || 400;
    return erro;
  }

  function texto(valor, campo, maximo) {
    if (typeof valor !== "string" || valor.trim() === "" || valor.length > maximo) {
      throw falha(campo, "texto obrigatorio invalido", "22023", 400);
    }
    return valor.trim();
  }

  function uuid(valor, campo) {
    if (typeof valor !== "string" || !UUID_RE.test(valor)) {
      throw falha(campo, "UUID invalido", "22023", 400);
    }
    return valor;
  }

  function erroResposta(resposta, campo) {
    const erro = resposta && resposta.error;
    throw falha(
      campo,
      (erro && erro.message) || "operacao remota recusada",
      (erro && erro.code) || "CATALOGO",
      (erro && erro.status) || (resposta && resposta.status) || 400
    );
  }

  function dados(resposta, campo) {
    if (!resposta || resposta.error) erroResposta(resposta, campo);
    if (resposta.data === undefined) {
      throw falha(campo, "resposta sem data", "RESPOSTA_INVALIDA", 502);
    }
    return resposta.data;
  }

  function normalizarBroker(row) {
    if (!row || typeof row !== "object") {
      throw falha("broker", "registro invalido", "RESPOSTA_INVALIDA", 502);
    }
    return { id: uuid(row.id, "broker.id"), name: texto(row.name, "broker.name", 200) };
  }

  function normalizarConta(row) {
    if (!row || typeof row !== "object") {
      throw falha("conta", "registro invalido", "RESPOSTA_INVALIDA", 502);
    }
    return {
      id: uuid(row.id, "conta.id"),
      broker_id: uuid(row.broker_id, "conta.broker_id"),
      label: texto(row.label, "conta.label", 200)
    };
  }

  function normalizarInstrumento(row) {
    if (!row || typeof row !== "object") {
      throw falha("instrumento", "registro invalido", "RESPOSTA_INVALIDA", 502);
    }
    const expiry = row.expiry_date === null || row.expiry_date === undefined
      ? null
      : texto(row.expiry_date, "instrumento.expiry_date", 20);
    return {
      id: uuid(row.id, "instrumento.id"),
      ticker: texto(row.ticker, "instrumento.ticker", 20),
      asset_category: texto(row.asset_category, "instrumento.asset_category", 40),
      expiry_date: expiry
    };
  }

  function criarCatalogo(auth) {
    if (!auth || typeof auth.listBrokers !== "function" ||
        typeof auth.createBroker !== "function" ||
        typeof auth.listAccounts !== "function" ||
        typeof auth.createAccount !== "function" ||
        typeof auth.listInstruments !== "function") {
      throw falha("auth", "ponte de catalogo indisponivel", "PGRST106", 500);
    }

    function opcoes(expectedUserId) {
      if (typeof expectedUserId !== "string" || expectedUserId.trim() === "") {
        throw falha("expectedUserId", "usuario esperado ausente", "42501", 403);
      }
      return { expectedUserId: expectedUserId };
    }

    async function listarCorretoras(opcoesAuth) {
      const resposta = await auth.listBrokers(opcoesAuth);
      const rows = dados(resposta, "corretoras");
      if (!Array.isArray(rows)) {
        throw falha("corretoras", "lista invalida", "RESPOSTA_INVALIDA", 502);
      }
      return rows.map(normalizarBroker);
    }

    async function localizarCorretora(nome, opcoesAuth) {
      const alvo = texto(nome, "corretora", 200);
      const rows = (await listarCorretoras(opcoesAuth)).filter(function (row) {
        return row.name === alvo;
      });
      if (rows.length > 1) {
        throw falha("corretora", "mais de um registro com o mesmo nome", "AMBIGUIDADE", 409);
      }
      return rows.length === 1 ? rows[0] : null;
    }

    async function criarCorretora(nome, opcoesAuth) {
      const alvo = texto(nome, "corretora", 200);
      const existente = await localizarCorretora(alvo, opcoesAuth);
      if (existente) return { registro: existente, criado: false };

      const resposta = await auth.createBroker({ name: alvo }, opcoesAuth);
      if (resposta && resposta.error) {
        if (resposta.error.code === "23505") {
          const depois = await localizarCorretora(alvo, opcoesAuth);
          if (depois) return { registro: depois, criado: false };
        }
        erroResposta(resposta, "corretora");
      }
      return { registro: normalizarBroker(dados(resposta, "corretora")), criado: true };
    }

    async function listarContas(brokerId, opcoesAuth) {
      const broker_id = uuid(brokerId, "broker_id");
      const resposta = await auth.listAccounts({ broker_id: broker_id }, opcoesAuth);
      const rows = dados(resposta, "contas");
      if (!Array.isArray(rows)) {
        throw falha("contas", "lista invalida", "RESPOSTA_INVALIDA", 502);
      }
      return rows.map(normalizarConta);
    }

    async function localizarConta(brokerId, label, opcoesAuth) {
      const broker_id = uuid(brokerId, "broker_id");
      const alvo = texto(label, "conta", 200);
      const rows = (await listarContas(broker_id, opcoesAuth)).filter(function (row) {
        return row.broker_id === broker_id && row.label === alvo;
      });
      if (rows.length > 1) {
        throw falha("conta", "mais de um registro com o mesmo rotulo", "AMBIGUIDADE", 409);
      }
      return rows.length === 1 ? rows[0] : null;
    }

    async function criarConta(brokerId, label, opcoesAuth) {
      const broker_id = uuid(brokerId, "broker_id");
      const alvo = texto(label, "conta", 200);
      const existente = await localizarConta(broker_id, alvo, opcoesAuth);
      if (existente) return { registro: existente, criado: false };

      const resposta = await auth.createAccount(
        { broker_id: broker_id, label: alvo },
        opcoesAuth
      );
      if (resposta && resposta.error) {
        if (resposta.error.code === "23505") {
          const depois = await localizarConta(broker_id, alvo, opcoesAuth);
          if (depois) return { registro: depois, criado: false };
        }
        erroResposta(resposta, "conta");
      }
      return { registro: normalizarConta(dados(resposta, "conta")), criado: true };
    }

    async function listarInstrumentos(opcoesAuth) {
      const resposta = await auth.listInstruments(opcoesAuth);
      const rows = dados(resposta, "instrumentos");
      if (!Array.isArray(rows)) {
        throw falha("instrumentos", "lista invalida", "RESPOSTA_INVALIDA", 502);
      }
      return rows.map(normalizarInstrumento);
    }

    return Object.freeze({
      CORRETORA_CLEAR: CORRETORA_CLEAR,
      CONTA_CLEAR: CONTA_CLEAR,
      opcoes: opcoes,
      listarCorretoras: listarCorretoras,
      localizarCorretora: localizarCorretora,
      criarCorretora: criarCorretora,
      listarContas: listarContas,
      localizarConta: localizarConta,
      criarConta: criarConta,
      listarInstrumentos: listarInstrumentos
    });
  }

  return {
    CORRETORA_CLEAR: CORRETORA_CLEAR,
    CONTA_CLEAR: CONTA_CLEAR,
    criarCatalogo: criarCatalogo
  };
});

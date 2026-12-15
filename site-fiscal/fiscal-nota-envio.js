/* Envio manual, explicito e restrito da nota V3 ao Supabase.
 *
 * Este modulo nao cria cliente, nao le tokens e nao usa fetch/storage/DOM.
 * So admite uma nota local com origem manual, Acoes a Vista, envelope V3
 * raiz e preview ainda correspondente ao objeto local. A transmissao ocorre
 * exclusivamente quando a interface chama enviarNotaManualAvista().
 *
 * Timeout/rede/resposta ambigua nunca provoca retry automatico. A RPC V3
 * conserva o client_id deterministico para que uma reconciliacao ou replay
 * futuro possa usar a mesma identidade.
 */
(function (root, factory) {
  "use strict";
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FiscalNotaEnvio = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (root) {
  "use strict";

  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  const adaptador = (typeof module === "object" && module.exports && typeof require === "function")
    ? require("./fiscal-nota-v3.js")
    : (root && root.FiscalNotaV3);
  const rpcPadrao = (typeof module === "object" && module.exports && typeof require === "function")
    ? require("./fiscal-nota-v3-rpc.js")
    : (root && root.FiscalNotaV3Rpc);

  function rejeitado(codigo, campo, mensagem) {
    return {
      status: "rejected",
      ok: false,
      retryable: false,
      envelope: null,
      error: {
        kind: "validacao_local",
        code: codigo,
        campo: campo,
        message: mensagem
      }
    };
  }

  function indeterminado(mensagem, envelope) {
    return {
      status: "indeterminate",
      ok: false,
      retryable: false,
      envelope: envelope || null,
      error: {
        kind: "indeterminado",
        code: "RESULTADO_DESCONHECIDO",
        campo: "rpc",
        message: mensagem
      }
    };
  }

  function enviarNotaManualAvista(opcoes) {
    opcoes = opcoes || {};
    const nota = opcoes.nota;
    const ownerId = opcoes.ownerId;
    const envelope = opcoes.envelope;
    const bridge = opcoes.bridge;
    const rpc = opcoes.rpc || rpcPadrao;

    if (opcoes.previewValido !== true) {
      return Promise.resolve(rejeitado(
        "PREVIEW_INVALIDO", "previewValido",
        "A pre-visualizacao precisa corresponder a nota, catalogos e confirmacao de IRRF atuais."
      ));
    }
    if (!nota || typeof nota !== "object" || Array.isArray(nota)) {
      return Promise.resolve(rejeitado("NOTA_INVALIDA", "nota", "Nota local obrigatoria."));
    }
    if (nota.origem_dados !== "manual") {
      return Promise.resolve(rejeitado(
        "ORIGEM_NAO_MANUAL", "nota.origem_dados",
        "Somente notas comprovadamente lancadas manualmente podem ser enviadas nesta etapa. PDFs e historicos ficam bloqueados."
      ));
    }
    if (nota.modo !== "acoes_a_vista") {
      return Promise.resolve(rejeitado(
        "MERCADO_NAO_SUPORTADO", "nota.modo",
        "A RPC V3 aceita somente Acoes a Vista. Day Trade/Futuros permanece local."
      ));
    }
    if (typeof opcoes.notaSnapshot !== "string" ||
        opcoes.notaSnapshot !== JSON.stringify(nota)) {
      return Promise.resolve(rejeitado(
        "NOTA_ALTERADA", "notaSnapshot",
        "A nota mudou depois da pre-visualizacao. Prepare novamente antes do envio."
      ));
    }
    if (typeof ownerId !== "string" || !UUID_RE.test(ownerId)) {
      return Promise.resolve(rejeitado("OWNER_INVALIDO", "ownerId", "Owner autenticado invalido."));
    }
    if (!bridge || typeof bridge.createNoteV3 !== "function") {
      return Promise.resolve(rejeitado(
        "PONTE_INDISPONIVEL", "bridge",
        "Ponte autenticada FiscalAuthV3 indisponivel."
      ));
    }
    if (!rpc || typeof rpc.transmitirNotaFiscalV3 !== "function") {
      return Promise.resolve(rejeitado(
        "RPC_INDISPONIVEL", "rpc",
        "Cliente de transmissao V3 indisponivel."
      ));
    }
    if (!adaptador || typeof adaptador.validarPayload !== "function" ||
        typeof adaptador.uuidCliente !== "function") {
      return Promise.resolve(rejeitado(
        "ADAPTADOR_INDISPONIVEL", "adaptador",
        "Adaptador/validador V3 indisponivel."
      ));
    }
    if (!envelope || typeof envelope !== "object" || Array.isArray(envelope)) {
      return Promise.resolve(rejeitado("ENVELOPE_INVALIDO", "envelope", "Envelope V3 obrigatorio."));
    }

    const header = envelope.p_content && envelope.p_content.header;
    if (envelope.p_supersedes_id !== null ||
        envelope.p_correction_reason !== null) {
      return Promise.resolve(rejeitado(
        "CORRECAO_NAO_SUPORTADA", "envelope.p_supersedes_id",
        "O botao atual envia somente notas-raiz; correcoes exigem fluxo proprio."
      ));
    }
    if (!header || header.mode !== "acoes_a_vista" ||
        header.market !== "a_vista" || header.source !== "manual" ||
        header.source_import_id !== null || header.note_lineage_id !== null ||
        header.trade_date !== nota.data_pregao ||
        header.note_number !== nota.nr_nota ||
        header.note_sheet !== Number(nota.folha)) {
      return Promise.resolve(rejeitado(
        "ENVELOPE_DIVERGENTE", "envelope.p_content.header",
        "Cabecalho do envelope nao corresponde a nota manual A Vista selecionada."
      ));
    }

    let clientIdEsperado;
    try {
      clientIdEsperado = adaptador.uuidCliente(ownerId, nota.id, 1);
      if (envelope.p_client_id !== clientIdEsperado) {
        return Promise.resolve(rejeitado(
          "CLIENT_ID_DIVERGENTE", "envelope.p_client_id",
          "client_id nao corresponde a identidade deterministica desta nota/owner/versao."
        ));
      }
      adaptador.validarPayload(envelope);
    } catch (erro) {
      return Promise.resolve(rejeitado(
        (erro && erro.codigo) || "PAYLOAD_INVALIDO",
        (erro && erro.campo) || "envelope",
        (erro && erro.message) || "Payload V3 invalido."
      ));
    }

    /* Uma unica invocacao explicita. O cliente RPC classifica timeout/rede
       como indeterminado e nao repete a chamada. */
    return Promise.resolve().then(function () {
      return rpc.transmitirNotaFiscalV3({
        envelope: envelope,
        bridge: bridge,
        expectedUserId: ownerId
      });
    }).catch(function (erro) {
      return indeterminado(
        erro && erro.message
          ? "A chamada terminou sem resultado verificavel: " + erro.message
          : "A chamada terminou sem resultado verificavel. Nao tente novamente sem reconciliar.",
        envelope
      );
    });
  }

  return Object.freeze({
    enviarNotaManualAvista: enviarNotaManualAvista
  });
});

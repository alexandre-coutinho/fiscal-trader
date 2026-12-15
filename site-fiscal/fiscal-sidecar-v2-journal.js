/* Journal append-only do sidecar v2.
 *
 * O journal registra fatos locais: criacao de envelope, transicoes de estado,
 * inicio/fim de tentativa, persistencia de resposta, deteccao de divergencia e
 * quarentena. Este modulo NAO edita nem apaga eventos: a unica escrita exposta
 * e `anexar`; a camada de storage tambem bloqueia `put`/`delete` na loja
 * `journal`.
 *
 * A sequencia `seq` e gerada pelo storage (autoincrement), estritamente
 * crescente. Gaps globais entre owners sao normais; dentro de um envelope, a
 * ordem e a ordem de `seq`.
 */
(function (root, factory) {
  "use strict";
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FiscalSidecarV2Journal = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (root) {
  "use strict";

  const moduloNode = typeof module === "object" && module.exports && typeof require === "function";
  const estados = moduloNode ? require("./fiscal-sidecar-v2-estados.js") : (root && root.FiscalSidecarV2Estados);

  if (!estados || typeof estados.validarTransicao !== "function") {
    throw new Error("FiscalSidecarV2Estados indisponivel para o journal.");
  }

  const CONTRATO = "fiscal-sidecar-v2-journal-v1";

  const TIPOS_EVENTO = Object.freeze([
    "envelope_criado",
    "transicao",
    "tentativa_iniciada",
    "resposta_persistida",
    "resposta_confirmada",
    "tentativa_classificada",
    "lease_expirada",
    "divergencia_hash",
    "quarentena",
    "recuperacao"
  ]);

  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
  const SENSIVEL_RE = /token|senha|password|secret|cookie|authorization|service_role|apikey|api_key|jwt/i;
  /* Filtro de valor para segredos de alta assinatura. Nao substitui a
     disciplina de contexto; e uma barreira adicional contra valores obvios. */
  const SEGREDO_VALOR_RE = /^(bearer\s|basic\s|-----begin|eyJ[a-z0-9_-]+\.[a-z0-9_-]+\.|sk_live_|sk_test_|ghp_|xox[baprs]-)/i;
  /* Marca privada de evento produzido por `criarEvento`. `anexar` rejeita
     qualquer objeto que nao a carregue, mesmo com contrato/tipo corretos. */
  const MARCA = typeof Symbol === "function"
    ? Symbol("fiscal-sidecar-v2-journal-evento")
    : null;

  function FiscalSidecarV2JournalError(codigo, campo, mensagem) {
    this.name = "FiscalSidecarV2JournalError";
    this.codigo = codigo;
    this.campo = campo;
    this.message = mensagem;
    if (typeof Error.captureStackTrace === "function") {
      Error.captureStackTrace(this, FiscalSidecarV2JournalError);
    }
  }
  FiscalSidecarV2JournalError.prototype = Object.create(Error.prototype);
  FiscalSidecarV2JournalError.prototype.constructor = FiscalSidecarV2JournalError;

  function falha(codigo, campo, mensagem) {
    return new FiscalSidecarV2JournalError(codigo, campo, mensagem);
  }

  function uuid(valor, campo) {
    if (typeof valor !== "string" || !UUID_RE.test(valor)) {
      throw falha("EVENTO_INVALIDO", campo, "UUID canonico obrigatorio");
    }
    return valor;
  }

  function uuidOpcional(valor, campo) {
    if (valor === undefined || valor === null) return null;
    return uuid(valor, campo);
  }

  function isoCanonica(valor, campo) {
    if (typeof valor !== "string" || !ISO_RE.test(valor)) {
      throw falha(
        "EVENTO_INVALIDO",
        campo,
        "timestamp ISO canonico obrigatorio (YYYY-MM-DDTHH:mm:ss.sssZ)"
      );
    }
    const ms = Date.parse(valor);
    if (!Number.isFinite(ms) || new Date(ms).toISOString() !== valor) {
      throw falha("EVENTO_INVALIDO", campo, "timestamp ISO canonico invalido");
    }
    return valor;
  }

  function inteiroOpcional(valor, campo) {
    if (valor === undefined || valor === null) return null;
    if (!Number.isSafeInteger(valor) || valor < 1) {
      throw falha("EVENTO_INVALIDO", campo, "inteiro positivo obrigatorio");
    }
    return valor;
  }

  function textoOpcional(valor, campo, max) {
    if (valor === undefined || valor === null) return null;
    if (typeof valor !== "string" || valor.length > max) {
      throw falha("EVENTO_INVALIDO", campo, "texto de ate " + max + " caracteres ou null");
    }
    return valor;
  }

  function estadoOpcional(valor, campo) {
    if (valor === undefined || valor === null) return null;
    if (!estados.estadoValido(valor)) {
      throw falha("EVENTO_INVALIDO", campo, "estado desconhecido");
    }
    return valor;
  }

  function contextoSimples(contexto) {
    if (contexto === undefined || contexto === null) return Object.freeze({});
    if (typeof contexto !== "object" || Array.isArray(contexto) ||
        Object.getPrototypeOf(contexto) !== Object.prototype) {
      throw falha("EVENTO_INVALIDO", "contexto", "objeto simples obrigatorio");
    }
    const chaves = Object.keys(contexto);
    const saida = {};
    for (let i = 0; i < chaves.length; i++) {
      const chave = chaves[i];
      if (SENSIVEL_RE.test(chave)) {
        throw falha("EVENTO_INVALIDO", "contexto." + chave, "contexto nao aceita segredos");
      }
      const valor = contexto[chave];
      if (valor === null || typeof valor === "string" || typeof valor === "boolean" ||
          (typeof valor === "number" && Number.isFinite(valor))) {
        if (typeof valor === "string" && SEGREDO_VALOR_RE.test(valor)) {
          throw falha("EVENTO_INVALIDO", "contexto." + chave, "contexto nao aceita segredos");
        }
        saida[chave] = valor;
      } else {
        throw falha("EVENTO_INVALIDO", "contexto." + chave, "valor escalar obrigatorio");
      }
    }
    return Object.freeze(saida);
  }

  function criarEvento(entrada, opcoes) {
    if (!entrada || typeof entrada !== "object" || Array.isArray(entrada)) {
      throw falha("EVENTO_INVALIDO", "entrada", "objeto obrigatorio");
    }
    const opt = opcoes && typeof opcoes === "object" ? opcoes : {};
    const tipo = entrada.tipo;
    if (TIPOS_EVENTO.indexOf(tipo) === -1) {
      throw falha("EVENTO_INVALIDO", "tipo", "tipo de evento desconhecido");
    }
    const agora = opt.agora && typeof opt.agora === "function"
      ? opt.agora()
      : (entrada.registrado_em || new Date().toISOString());
    isoCanonica(agora, "registrado_em");
    const evento = {
      contrato: CONTRATO,
      owner_id: uuid(entrada.owner_id, "owner_id"),
      envelope_id: uuid(entrada.envelope_id, "envelope_id"),
      tipo: tipo,
      estado_anterior: estadoOpcional(entrada.estado_anterior, "estado_anterior"),
      estado_novo: estadoOpcional(entrada.estado_novo, "estado_novo"),
      motivo: textoOpcional(entrada.motivo, "motivo", 500),
      attempt_id: entrada.attempt_id === undefined || entrada.attempt_id === null
        ? null : uuid(entrada.attempt_id, "attempt_id"),
      attempt_seq: inteiroOpcional(entrada.attempt_seq, "attempt_seq"),
      response_id: uuidOpcional(entrada.response_id, "response_id"),
      fencing_token: inteiroOpcional(entrada.fencing_token, "fencing_token"),
      registrado_em: agora,
      contexto: contextoSimples(entrada.contexto)
    };
    if (tipo === "envelope_criado") {
      if (evento.estado_anterior !== null || evento.estado_novo !== "draft") {
        throw falha("EVENTO_INVALIDO", "transicao", "envelope_criado deve ir de null para draft");
      }
    } else if (tipo === "transicao") {
      estados.validarTransicao(
        { estado: evento.estado_anterior },
        evento.estado_novo,
        {
          motivo: evento.motivo,
          attempt_id: evento.attempt_id,
          response_id: evento.response_id,
          fencing_token: evento.fencing_token,
          prova_remota: entrada.prova_remota
        }
      );
    } else {
      if (evento.estado_anterior !== evento.estado_novo) {
        throw falha("EVENTO_INVALIDO", "transicao", "evento sem transicao nao altera estado");
      }
    }
    exigirCamposTipo(evento);
    if (MARCA === null) {
      throw falha("EVENTO_INVALIDO", "symbol", "Symbol obrigatorio para marca privada de evento");
    }
    Object.defineProperty(evento, MARCA, { value: true, enumerable: false });
    return Object.freeze(evento);
  }

  /* Campos minimos por tipo. Um "fato" sem os identificadores necessarios para
     auditoria/reconciliacao nao entra no journal. */
  function exigirCamposTipo(evento) {
    const tipo = evento.tipo;
    function exigir(campo) {
      if (evento[campo] === undefined || evento[campo] === null) {
        throw falha("EVENTO_INVALIDO", campo, "campo obrigatorio para evento " + tipo);
      }
    }
    if (tipo === "envelope_criado" || tipo === "transicao" || tipo === "recuperacao") {
      return;
    }
    if (tipo === "tentativa_iniciada") {
      exigir("attempt_id");
      exigir("attempt_seq");
      exigir("fencing_token");
      return;
    }
    if (tipo === "resposta_persistida" || tipo === "resposta_confirmada" ||
        tipo === "tentativa_classificada") {
      exigir("attempt_id");
      exigir("response_id");
      return;
    }
    if (tipo === "lease_expirada") {
      exigir("attempt_id");
      return;
    }
    if (tipo === "divergencia_hash" || tipo === "quarentena") {
      exigir("motivo");
    }
  }

  /* Revalidacao usada na anexacao e na leitura de historico. Transicoes para
     `synced` carregam prova remota validada em `criarEvento`; o evento
     persistido guarda apenas a transicao, entao aqui se valida a forma e a
     tabela formal (a prova ja foi exigida antes da escrita). */
  function validarTransicaoPersistida(evento) {
    const origem = evento.estado_anterior;
    const destino = evento.estado_novo;
    if (!estados.estadoValido(origem) || !estados.estadoValido(destino)) {
      throw falha("EVENTO_INVALIDO", "transicao", "estados da transicao invalidos");
    }
    if (!estados.podeTransicionar(origem, destino)) {
      throw falha("EVENTO_INVALIDO", "transicao", "transicao nao pertence a tabela formal");
    }
    if (destino === "synced") {
      if (origem !== "finalizing" && origem !== "reconciling") {
        throw falha("EVENTO_INVALIDO", "transicao", "synced exige prova e origem valida");
      }
      return;
    }
    estados.validarTransicao({ estado: origem }, destino, {
      motivo: evento.motivo,
      attempt_id: evento.attempt_id,
      response_id: evento.response_id,
      fencing_token: evento.fencing_token
    });
  }

  function validarFormaEvento(evento, permitirSeq) {
    if (!evento || typeof evento !== "object" || Array.isArray(evento)) {
      throw falha("EVENTO_INVALIDO", "evento", "objeto de evento obrigatorio");
    }
    if (evento.contrato !== CONTRATO) {
      throw falha("EVENTO_INVALIDO", "contrato", "contrato de journal desconhecido");
    }
    if (TIPOS_EVENTO.indexOf(evento.tipo) === -1) {
      throw falha("EVENTO_INVALIDO", "tipo", "tipo de evento desconhecido");
    }
    if (permitirSeq) {
      if (!Number.isSafeInteger(evento.seq) || evento.seq < 1) {
        throw falha("EVENTO_INVALIDO", "seq", "seq do storage deve ser inteiro positivo");
      }
    } else if (evento.seq !== undefined && evento.seq !== null) {
      throw falha("EVENTO_INVALIDO", "seq", "seq e gerado pelo storage e nao pode ser informado");
    }
    uuid(evento.owner_id, "owner_id");
    uuid(evento.envelope_id, "envelope_id");
    isoCanonica(evento.registrado_em, "registrado_em");
    estadoOpcional(evento.estado_anterior, "estado_anterior");
    estadoOpcional(evento.estado_novo, "estado_novo");
    textoOpcional(evento.motivo, "motivo", 500);
    uuidOpcional(evento.attempt_id, "attempt_id");
    inteiroOpcional(evento.attempt_seq, "attempt_seq");
    uuidOpcional(evento.response_id, "response_id");
    inteiroOpcional(evento.fencing_token, "fencing_token");
    contextoSimples(evento.contexto);
    if (evento.tipo === "envelope_criado") {
      if (evento.estado_anterior !== null || evento.estado_novo !== "draft") {
        throw falha("EVENTO_INVALIDO", "transicao", "envelope_criado deve ir de null para draft");
      }
    } else if (evento.tipo === "transicao") {
      validarTransicaoPersistida(evento);
    } else if (evento.estado_anterior !== evento.estado_novo) {
      throw falha("EVENTO_INVALIDO", "transicao", "evento sem transicao nao altera estado");
    }
    exigirCamposTipo(evento);
    return true;
  }

  function validarEvento(evento) {
    return validarFormaEvento(evento, false);
  }

  function validarEventoHistorico(evento) {
    return validarFormaEvento(evento, true);
  }

  /* Unica escrita de journal exposta. `ctx.inserir` aplica a sequencia
     autoincremental do storage e participa da transacao corrente. */
  function anexar(ctx, evento, cb) {
    if (!ctx || typeof ctx.inserir !== "function") {
      throw falha("CONTEXTO_INVALIDO", "ctx", "contexto transacional obrigatorio");
    }
    if (MARCA === null || !evento || typeof evento !== "object" || evento[MARCA] !== true) {
      throw falha("EVENTO_INVALIDO", "evento", "evento nao criado por criarEvento");
    }
    validarEvento(evento);
    return ctx.inserir("journal", evento, cb);
  }

  function listar(ctx, ownerId, envelopeId, cb) {
    uuid(ownerId, "owner_id");
    uuid(envelopeId, "envelope_id");
    return ctx.listarPorIndice("journal", "by_envelope", [ownerId, envelopeId], cb);
  }

  function listarPorOwner(ctx, ownerId, cb) {
    uuid(ownerId, "owner_id");
    return ctx.listarPorIndice("journal", "by_owner", ownerId, cb);
  }

  /* Verifica ordem e coerencia do historico de um unico envelope. Nao
     reescreve nada. Eventos de envelope unico: a sequencia e estritamente
     crescente e cada transicao parte do estado deixado pelo evento anterior. */
  function validarSequencia(eventos) {
    if (!Array.isArray(eventos)) {
      throw falha("JOURNAL_INCONSISTENTE", "eventos", "array obrigatorio");
    }
    const ordenados = eventos.slice().sort(function (a, b) { return a.seq - b.seq; });
    let ultimaSeq = null;
    let estadoCorrente = null;
    let envelopeId = null;
    let ownerId = null;
    for (let i = 0; i < ordenados.length; i++) {
      const evento = ordenados[i];
      if (!evento || !Number.isSafeInteger(evento.seq) || evento.seq < 1) {
        throw falha("JOURNAL_INCONSISTENTE", "seq", "sequencia invalida");
      }
      if (ultimaSeq !== null && evento.seq <= ultimaSeq) {
        throw falha("JOURNAL_INCONSISTENTE", "seq", "sequencia nao e estritamente crescente");
      }
      ultimaSeq = evento.seq;
      if (typeof evento.owner_id !== "string" || !UUID_RE.test(evento.owner_id)) {
        throw falha("JOURNAL_INCONSISTENTE", "owner_id", "owner invalido no historico");
      }
      if (ownerId === null) {
        ownerId = evento.owner_id;
      } else if (evento.owner_id !== ownerId) {
        throw falha("JOURNAL_INCONSISTENTE", "owner_id", "historico mistura owners distintos");
      }
      if (envelopeId === null) {
        envelopeId = evento.envelope_id;
      } else if (evento.envelope_id !== envelopeId) {
        throw falha("JOURNAL_INCONSISTENTE", "envelope_id", "historico mistura envelopes distintos");
      }
      try {
        validarEventoHistorico(evento);
      } catch (erro) {
        throw falha(
          "JOURNAL_INCONSISTENTE",
          erro && erro.campo ? erro.campo : "evento",
          "evento historico invalido: " + (erro && erro.message ? erro.message : "invalido")
        );
      }
      if (i === 0) {
        const ancoraRecuperacao = evento.tipo === "recuperacao" &&
          evento.estado_anterior !== null &&
          evento.estado_anterior === evento.estado_novo;
        if (evento.tipo !== "envelope_criado" && !ancoraRecuperacao) {
          throw falha(
            "JOURNAL_INCONSISTENTE",
            "inicio",
            "historico deve comecar por envelope_criado ou recuperacao de ancoragem"
          );
        }
      }
      if (evento.tipo === "envelope_criado") {
        if (estadoCorrente !== null || evento.estado_anterior !== null ||
            evento.estado_novo !== "draft") {
          throw falha("JOURNAL_INCONSISTENTE", "transicao", "criacao fora de ordem");
        }
        estadoCorrente = "draft";
        continue;
      }
      if (evento.tipo === "transicao") {
        if (evento.estado_anterior !== estadoCorrente) {
          throw falha("JOURNAL_INCONSISTENTE", "estado_anterior", "transicao nao parte do estado corrente");
        }
        try {
          validarTransicaoPersistida(evento);
        } catch (erro) {
          throw falha(
            "JOURNAL_INCONSISTENTE",
            erro && erro.campo ? erro.campo : "transicao",
            "transicao registrada invalida: " + (erro && erro.message ? erro.message : "invalida")
          );
        }
        estadoCorrente = evento.estado_novo;
        continue;
      }
      if (evento.tipo === "recuperacao" && estadoCorrente === null &&
          evento.estado_anterior !== null) {
        /* Journal ausente reconstruido: o evento de recuperacao ancora o
           estado observado, sem inventar transicoes retroativas. */
        if (!estados.estadoValido(evento.estado_anterior) ||
            evento.estado_anterior !== evento.estado_novo) {
          throw falha("JOURNAL_INCONSISTENTE", "estado_anterior", "estado de ancoragem desconhecido");
        }
        estadoCorrente = evento.estado_anterior;
        continue;
      }
      /* Eventos sem transicao nao mudam estado: precisam declarar o mesmo
         estado nos dois lados e, quando informam estado, coincidir com o
         corrente. Eventos sem estado (null/null) sao permitidos. */
      if (evento.estado_anterior !== evento.estado_novo) {
        throw falha(
          "JOURNAL_INCONSISTENTE",
          "transicao",
          "evento sem transicao nao altera estado"
        );
      }
      if (evento.estado_anterior !== null && evento.estado_anterior !== estadoCorrente) {
        throw falha(
          "JOURNAL_INCONSISTENTE",
          "estado_anterior",
          "evento sem transicao diverge do estado corrente"
        );
      }
    }
    const primeiro = ordenados.length ? ordenados[0].seq : null;
    const ultimo = ordenados.length ? ordenados[ordenados.length - 1].seq : null;
    return Object.freeze({
      ok: true,
      total: ordenados.length,
      primeira_seq: primeiro,
      ultima_seq: ultimo,
      estado_final: estadoCorrente
    });
  }

  return Object.freeze({
    CONTRATO: CONTRATO,
    TIPOS_EVENTO: TIPOS_EVENTO,
    FiscalSidecarV2JournalError: FiscalSidecarV2JournalError,
    criarEvento: criarEvento,
    anexar: anexar,
    listar: listar,
    listarPorOwner: listarPorOwner,
    validarSequencia: validarSequencia
  });
});

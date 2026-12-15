/* Nucleo local do sidecar v2.
 *
 * Composicao das responsabilidades: identidade/envelope congelado, maquina de
 * estados, persistencia IndexedDB, journal append-only, lease/fencing,
 * persistencia de resposta e reconciliacao local.
 *
 * Este modulo NAO transmite nada, NAO chama RPC/Supabase/fetch e NAO abre
 * conexao externa. `auto_send` e `transmissao_habilitada` sao constantes falsas.
 * Nao existe caminho operacional para `synced`: a classificacao aceita apenas
 * resultados locais e a unica transicao para `synced` exige prova remota
 * persistida, que esta etapa nao produz.
 *
 * Fluxo de tentativa:
 *   1. abrirParaEnvio  -> le e REEVERIFICA o hash do envelope congelado;
 *   2. iniciarTentativa-> attempt_seq/token crescentes + lease + pending->sending;
 *   3. registrarResposta -> grava resposta canonica + hash, confirma oncomplete;
 *   4. finalizarTentativa -> REEVERIFICA resposta, confirma persistencia e
 *      sending->finalizing;
 *   5. classificarTentativa -> finalizing->reconciling|indeterminate|conflict|rejected.
 *
 * Falha antes de 3 mantem o resultado indeterminado; a reconciliacao encontra
 * `sending` abandonado. Falha depois de 3 encontra a resposta persistida e
 * retoma pela mesma identidade, sem gerar outra.
 */
(function (root, factory) {
  "use strict";
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FiscalSidecarV2 = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (root) {
  "use strict";

  const moduloNode = typeof module === "object" && module.exports && typeof require === "function";
  const estados = moduloNode ? require("./fiscal-sidecar-v2-estados.js") : (root && root.FiscalSidecarV2Estados);
  const envelopeMod = moduloNode ? require("./fiscal-sidecar-v2-envelope.js") : (root && root.FiscalSidecarV2Envelope);
  const persistencia = moduloNode ? require("./fiscal-sidecar-v2-persistencia.js") : (root && root.FiscalSidecarV2Persistencia);
  const journal = moduloNode ? require("./fiscal-sidecar-v2-journal.js") : (root && root.FiscalSidecarV2Journal);
  const fencing = moduloNode ? require("./fiscal-sidecar-v2-fencing.js") : (root && root.FiscalSidecarV2Fencing);
  const reconciliacao = moduloNode ? require("./fiscal-sidecar-v2-reconciliacao.js") : (root && root.FiscalSidecarV2Reconciliacao);
  const canonico = moduloNode ? require("./fiscal-envelope-canonico.js") : (root && root.FiscalEnvelopeCanonico);

  if (!estados || !envelopeMod || !persistencia || !journal || !fencing || !reconciliacao || !canonico) {
    throw new Error("Dependencias do sidecar v2 indisponiveis.");
  }

  const CONTRATO = "fiscal-sidecar-v2-nucleo-v1";
  const CONTRATO_TENTATIVA = "fiscal-sidecar-v2-tentativa-v1";
  const CONTRATO_RESPOSTA_V1 = "fiscal-sidecar-v2-resposta-v1";
  const CONTRATO_RESPOSTA_V2 = "fiscal-sidecar-v2-resposta-v2";
  const CONTRATO_RESPOSTA = "fiscal-sidecar-v2-resposta-v3";
  const PREFIXO_RESPOSTA_V1 = "fiscal-sidecar-v2-resposta-v1\n";
  const PROFILE_RESPOSTA_V1 = "fiscal-sidecar-v2-resposta-v1";
  const PREFIXO_RESPOSTA_V2 = "fiscal-sidecar-v2-resposta-v2\n";
  const PROFILE_RESPOSTA_V2 = "fiscal-sidecar-v2-resposta-v2";
  const PREFIXO_RESPOSTA = "fiscal-sidecar-v2-resposta-v3\n";
  const PROFILE_RESPOSTA = "fiscal-sidecar-v2-resposta-v3";
  const AUTO_SEND = false;
  const TRANSMISSAO_HABILITADA = false;

  const CLASSIFICACOES_RESPOSTA = Object.freeze([
    "remota_confirmada",
    "rejeicao_definitiva",
    "conflito",
    "desconhecida"
  ]);
  const CLASSIFICACAO_INTERNA_PROVA = "prova_remota";

  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  const HASH_RE = /^[0-9a-f]{64}$/;

  function FiscalSidecarV2Error(codigo, campo, mensagem, causa) {
    this.name = "FiscalSidecarV2Error";
    this.codigo = codigo;
    this.campo = campo;
    this.message = mensagem;
    if (causa !== undefined) this.causa = causa;
    if (typeof Error.captureStackTrace === "function") {
      Error.captureStackTrace(this, FiscalSidecarV2Error);
    }
  }
  FiscalSidecarV2Error.prototype = Object.create(Error.prototype);
  FiscalSidecarV2Error.prototype.constructor = FiscalSidecarV2Error;

  function falha(codigo, campo, mensagem, causa) {
    return new FiscalSidecarV2Error(codigo, campo, mensagem, causa);
  }

  function uuid(valor, campo) {
    if (typeof valor !== "string" || !UUID_RE.test(valor)) {
      throw falha("UUID_INVALIDO", campo, "UUID canonico minusculo obrigatorio");
    }
    return valor;
  }

  function hashValido(valor, campo) {
    if (typeof valor !== "string" || !HASH_RE.test(valor)) {
      throw falha("HASH_INVALIDO", campo, "SHA-256 minusculo de 64 hex obrigatorio");
    }
    return valor;
  }

  function gerarIdPadrao() {
    const cryptoApi = (root && root.crypto) ||
      (typeof globalThis !== "undefined" ? globalThis.crypto : null);
    if (!cryptoApi || typeof cryptoApi.randomUUID !== "function") {
      throw falha("CRYPTO_INDISPONIVEL", "crypto", "crypto.randomUUID indisponivel");
    }
    return cryptoApi.randomUUID();
  }

  /* Estrutura canonica coberta pelo hash de resposta v2. Inclui o texto e os
     metadados que determinam a interpretacao, alem da identidade/tentativa. */
  function respostaCanonica(registro) {
    return {
      attempt_id: registro.attempt_id,
      attempt_seq: registro.attempt_seq,
      classificacao: registro.classificacao,
      codigo: registro.codigo,
      contrato: registro.contrato,
      envelope_id: registro.envelope_id,
      fencing_token: registro.fencing_token,
      http_status: registro.http_status,
      owner_id: registro.owner_id,
      response_id: registro.response_id,
      response_json: registro.response_json,
      response_profile: registro.response_profile
    };
  }

  function respostaCanonicaV2(registro) {
    return {
      attempt_id: registro.attempt_id,
      attempt_seq: registro.attempt_seq,
      classificacao: registro.classificacao,
      codigo: registro.codigo,
      contrato: registro.contrato,
      envelope_id: registro.envelope_id,
      fencing_token: registro.fencing_token,
      http_status: registro.http_status,
      owner_id: registro.owner_id,
      response_json: registro.response_json,
      response_profile: registro.response_profile
    };
  }

  async function hashRespostaV2(registro) {
    return canonico.sha256Texto(PREFIXO_RESPOSTA + canonico.canonicalJson(respostaCanonica(registro)));
  }

  async function verificarRespostaRegistro(registro) {
    if (!registro || typeof registro !== "object") return false;
    if (typeof registro.response_json !== "string") return false;
    if (typeof registro.response_hash !== "string" || !HASH_RE.test(registro.response_hash)) {
      return false;
    }
    if (CLASSIFICACOES_RESPOSTA.indexOf(registro.classificacao) === -1 &&
        registro.classificacao !== CLASSIFICACAO_INTERNA_PROVA) {
      return false;
    }
    if (registro.response_profile === PROFILE_RESPOSTA) {
      if (registro.contrato !== CONTRATO_RESPOSTA) return false;
      const recalculado = await hashRespostaV2(registro);
      return recalculado === registro.response_hash;
    }
    if (registro.response_profile === PROFILE_RESPOSTA_V2) {
      if (registro.contrato !== CONTRATO_RESPOSTA_V2) return false;
      const v2 = await canonico.sha256Texto(
        PREFIXO_RESPOSTA_V2 + canonico.canonicalJson(respostaCanonicaV2(registro))
      );
      return v2 === registro.response_hash;
    }
    if (registro.response_profile === PROFILE_RESPOSTA_V1) {
      if (registro.contrato !== CONTRATO_RESPOSTA_V1) return false;
      const legado = await canonico.sha256Texto(PREFIXO_RESPOSTA_V1 + registro.response_json);
      return legado === registro.response_hash;
    }
    return false;
  }

  /* Classificacao conservadora de registros legados v1. Nunca promove
     `synced` sem prova, nunca habilita envio automatico e nunca altera o
     registro recebido. */
  function classificarRegistroV1(registro) {
    const base = Object.freeze({
      auto_send: false,
      reenvio_automatico: false,
      confiar_em_synced: false,
      mutacao: false
    });
    if (!registro || typeof registro !== "object" || Array.isArray(registro)) {
      return Object.freeze(Object.assign({}, base, {
        ok: false,
        quarentena: true,
        codigo: "REGISTRO_V1_INVALIDO"
      }));
    }
    const clientId = registro.client_id;
    if (typeof clientId !== "string" || !UUID_RE.test(clientId)) {
      return Object.freeze(Object.assign({}, base, {
        ok: false,
        quarentena: true,
        codigo: "IDENTIDADE_AUSENTE"
      }));
    }
    const temEnvelope = typeof registro.envelope_json === "string" ||
      (registro.envelope && typeof registro.envelope === "object");
    if (!temEnvelope) {
      return Object.freeze(Object.assign({}, base, {
        ok: false,
        quarentena: true,
        codigo: "ENVELOPE_AUSENTE"
      }));
    }
    const estado = registro.estado;
    if (estado === "pending") {
      return Object.freeze(Object.assign({}, base, {
        ok: true,
        quarentena: false,
        estado_v2: "indeterminate",
        motivo: "RECUPERACAO_INTERROMPIDA",
        requer_prova: false,
        requer_revisao: true
      }));
    }
    if (estado === "indeterminate") {
      /* v1 `indeterminate` significa resultado remoto incerto: exige prova
         remota antes de qualquer promocao, como `synced`. */
      return Object.freeze(Object.assign({}, base, {
        ok: true,
        quarentena: false,
        estado_v2: "indeterminate",
        motivo: "RECUPERACAO_INTERROMPIDA",
        requer_prova: true,
        requer_revisao: true
      }));
    }
    if (estado === "synced") {
      return Object.freeze(Object.assign({}, base, {
        ok: true,
        quarentena: false,
        estado_v2: "indeterminate",
        motivo: "INCONCLUSIVO",
        requer_prova: true,
        requer_revisao: true
      }));
    }
    if (estado === "conflict") {
      return Object.freeze(Object.assign({}, base, {
        ok: true,
        quarentena: false,
        estado_v2: "conflict",
        motivo: "ESTADO_INCONSISTENTE",
        requer_prova: true,
        requer_revisao: true
      }));
    }
    if (estado === "local" || estado === "error") {
      return Object.freeze(Object.assign({}, base, {
        ok: true,
        quarentena: false,
        estado_v2: "draft",
        motivo: "DESISTENCIA_LOCAL",
        requer_prova: false,
        requer_revisao: true
      }));
    }
    return Object.freeze(Object.assign({}, base, {
      ok: false,
      quarentena: true,
      codigo: "ESTADO_V1_DESCONHECIDO"
    }));
  }

  function criarSidecarV2(opcoes) {
    const opt = opcoes && typeof opcoes === "object" ? opcoes : {};
    const backend = opt.backend || persistencia.criarBackendIndexedDB(
      opt.indexedDB || (root && root.indexedDB) ||
        (typeof indexedDB !== "undefined" ? indexedDB : null),
      { dbName: opt.dbName, versao: opt.versao }
    );
    if (!backend || typeof backend.transacao !== "function") {
      throw falha("BACKEND_INVALIDO", "backend", "backend transacional obrigatorio");
    }
    const agora = typeof opt.agora === "function"
      ? opt.agora
      : function () { return new Date().toISOString(); };
    const gerarId = typeof opt.gerarId === "function" ? opt.gerarId : gerarIdPadrao;
    const duracaoLeaseMs = opt.duracaoLeaseMs === undefined
      ? fencing.DURACAO_PADRAO_MS
      : opt.duracaoLeaseMs;

    function lerRelogio() {
      const valor = agora();
      if (typeof valor !== "string" || !Number.isFinite(Date.parse(valor)) ||
          new Date(Date.parse(valor)).toISOString() !== valor) {
        throw falha("RELOGIO_INVALIDO", "agora", "relogio deve devolver timestamp ISO canonico");
      }
      return valor;
    }

    /* Relogio logico observado por owner.
     *
     * `agora()` fornece o horario civil injetado (informativo). O watermark
     * `relogio:<owner>` guarda o MAIOR instante civil ja observado pelo sidecar
     * em uma transacao confirmada. Ele nao inventa horario: e sempre um valor
     * que o relogio civil realmente produziu. Se o relogio retroceder, a lease
     * e avaliada no maior instante observado, impedindo ressuscitar uma lease
     * que ja expirou aos olhos do sistema. O journal continua ordenado por
     * `seq`; timestamps civis podem repetir ou retroceder. */
    function chaveRelogio(ownerId) {
      return "relogio:" + ownerId;
    }

    function instanteWatermark(meta, ownerId) {
      if (!meta) return null;
      if (typeof meta !== "object" || Array.isArray(meta)) {
        throw falha("META_INVALIDA", "relogio", "watermark de relogio invalido");
      }
      if (meta.owner_id !== undefined && meta.owner_id !== ownerId) {
        throw falha("META_DIVERGENTE", "relogio", "watermark pertence a outro owner");
      }
      const valor = meta.ultimo_instante_observado;
      if (valor === undefined || valor === null) return null;
      if (typeof valor !== "string" || !Number.isFinite(Date.parse(valor)) ||
          new Date(Date.parse(valor)).toISOString() !== valor) {
        throw falha("RELOGIO_INVALIDO", "relogio", "watermark deve ser timestamp ISO canonico");
      }
      return valor;
    }

    function instanteLogico(civil, meta, ownerId) {
      const watermark = instanteWatermark(meta, ownerId);
      if (!watermark) return civil;
      return Date.parse(watermark) > Date.parse(civil) ? watermark : civil;
    }

    function registroRelogio(ownerId, instante) {
      return {
        key: chaveRelogio(ownerId),
        owner_id: ownerId,
        ultimo_instante_observado: instante,
        atualizado_em: instante
      };
    }

    /* Le o watermark na mesma transacao da escrita, avanca para o maior
       instante civil observado e devolve o instante logico resultante. */
    function atualizarRelogio(ctx, ownerId, civil, cb) {
      ctx.obter("meta", chaveRelogio(ownerId), function (meta) {
        const logico = instanteLogico(civil, meta, ownerId);
        ctx.gravar("meta", registroRelogio(ownerId, logico));
        if (typeof cb === "function") cb(logico);
      });
    }

    /* Compara os campos congelados de dois registros de envelope. Usado dentro
       das transacoes de escrita para provar que o envelope relido e o mesmo
       que foi verificado antes. */
    function envelopeCongeladoIgual(a, b) {
      if (!a || !b) return false;
      const campos = envelopeMod.CAMPOS_CONGELADOS;
      for (let i = 0; i < campos.length; i++) {
        const campo = campos[i];
        const va = a[campo] === undefined ? null : a[campo];
        const vb = b[campo] === undefined ? null : b[campo];
        if (va !== vb) return false;
      }
      return true;
    }

    /* Validacao da fundacao do journal. Precisa rodar com dados lidos NA MESMA
       transacao que fara a escrita: qualquer outro worker concorrente entra na
       fila do storage e nao consegue intercalar entre a leitura e o commit. */
    function validarDadosFundacao(ownerId, envelopeId, lido) {
      if (!lido.journal.length) {
        throw falha("JOURNAL_AUSENTE", "journal", "execute a reconciliacao antes de escrever");
      }
      if (!lido.envelope) {
        throw falha("ENVELOPE_NAO_ENCONTRADO", "envelope_id", "envelope nao existe");
      }
      if (lido.envelope.owner_id !== ownerId) {
        throw falha("ENVELOPE_NAO_PERTENCE", "owner_id", "envelope pertence a outro owner");
      }
      let sequencia;
      try {
        sequencia = journal.validarSequencia(lido.journal);
      } catch (erro) {
        throw falha(
          "JOURNAL_INCONSISTENTE",
          "journal",
          "journal sem fundacao valida: " + (erro && erro.message ? erro.message : "invalido")
        );
      }
      if (sequencia.estado_final !== lido.envelope.estado) {
        throw falha(
          "JOURNAL_INCONSISTENTE",
          "journal",
          "estado final do journal diverge do envelope: " +
            sequencia.estado_final + " != " + lido.envelope.estado
        );
      }

      const estadosCobertos = ["sending", "finalizing", "reconciling", "synced"];
      if (estadosCobertos.indexOf(lido.envelope.estado) === -1) return sequencia;
      const ancoragem = lido.journal.filter(function (e) {
        return e.tipo === "recuperacao" && e.contexto &&
          e.contexto.journal_reconstruido === true;
      })[0];
      /* Ancora nova grava a fronteira logica `attempt_seq_ate`; registros
         anteriores a ela dispensam cobertura. Ancoras legadas (A2.57.6.14)
         nao tem a fronteira e continuam usando o timestamp como compatibilidade
         documentada. */
      const watermark = ancoragem && ancoragem.contexto &&
        Number.isSafeInteger(ancoragem.contexto.attempt_seq_ate)
        ? ancoragem.contexto.attempt_seq_ate
        : null;
      const baseline = ancoragem && watermark === null
        ? Date.parse(ancoragem.registrado_em)
        : null;
      function tem(tipo, predicado) {
        return lido.journal.some(function (e) { return e.tipo === tipo && predicado(e); });
      }
      function tentativaDe(attemptId) {
        for (let i = 0; i < lido.tentativas.length; i++) {
          if (lido.tentativas[i].attempt_id === attemptId) return lido.tentativas[i];
        }
        return null;
      }
      function cobertaPorWatermark(tentativa) {
        if (watermark === null) return null;
        if (!tentativa) return false;
        return Number.isSafeInteger(tentativa.attempt_seq) &&
          tentativa.attempt_seq <= watermark;
      }
      function depois(iso) {
        if (baseline === null) return true;
        const ms = Date.parse(iso);
        return !Number.isFinite(ms) || ms > baseline;
      }
      for (const t of lido.tentativas) {
        const coberta = cobertaPorWatermark(t);
        if (coberta === true) continue;
        if (coberta === null && !depois(t.iniciada_em)) continue;
        if (!tem("tentativa_iniciada", function (e) {
          return e.attempt_id === t.attempt_id &&
            e.attempt_seq === t.attempt_seq &&
            e.fencing_token === t.fencing_token;
        })) {
          throw falha("JOURNAL_INCONSISTENTE", "journal", "tentativa_iniciada ausente: " + t.attempt_id);
        }
      }
      for (const resposta of lido.respostas) {
        const tentativa = tentativaDe(resposta.attempt_id);
        const coberta = cobertaPorWatermark(tentativa);
        if (coberta === true) continue;
        if (coberta === null && !depois(resposta.persistida_em)) continue;
        if (!tem("resposta_persistida", function (e) {
          return e.response_id === resposta.response_id &&
            e.attempt_id === resposta.attempt_id &&
            e.attempt_seq === resposta.attempt_seq &&
            e.fencing_token === resposta.fencing_token;
        })) {
          throw falha("JOURNAL_INCONSISTENTE", "journal", "resposta_persistida ausente: " + resposta.response_id);
        }
        if (resposta.confirmada_em && !tem("resposta_confirmada", function (e) {
          return e.response_id === resposta.response_id &&
            e.attempt_id === resposta.attempt_id &&
            e.attempt_seq === resposta.attempt_seq &&
            e.fencing_token === resposta.fencing_token;
        })) {
          throw falha("JOURNAL_INCONSISTENTE", "journal", "resposta_confirmada ausente: " + resposta.response_id);
        }
      }
      for (const t of lido.tentativas) {
        if (t.estado !== "concluida") continue;
        const coberta = cobertaPorWatermark(t);
        if (coberta === true) continue;
        if (coberta === null && !depois(t.iniciada_em)) continue;
        if (!tem("tentativa_classificada", function (e) {
          return e.attempt_id === t.attempt_id &&
            e.attempt_seq === t.attempt_seq &&
            e.fencing_token === t.fencing_token;
        })) {
          throw falha("JOURNAL_INCONSISTENTE", "journal", "tentativa_classificada ausente: " + t.attempt_id);
        }
      }
      return sequencia;
    }

    /* Le e valida a fundacao DENTRO da transacao corrente. As lojas
       `envelopes`, `journal`, `attempts` e `responses` precisam estar no escopo
       da transacao. */
    function exigirFundacao(ctx, ownerId, envelopeId, cb) {
      persistencia.coletar(ctx, [
        { op: "obter", loja: "envelopes", chave: envelopeId },
        { op: "listarPorIndice", loja: "journal", indice: "by_envelope", chave: [ownerId, envelopeId] },
        { op: "listarPorIndice", loja: "attempts", indice: "by_owner", chave: ownerId },
        { op: "listarPorIndice", loja: "responses", indice: "by_envelope", chave: [ownerId, envelopeId] }
      ], function (r) {
        const lido = {
          envelope: r[0],
          journal: r[1] || [],
          tentativas: (r[2] || []).filter(function (t) { return t.envelope_id === envelopeId; }),
          respostas: r[3] || []
        };
        validarDadosFundacao(ownerId, envelopeId, lido);
        cb(lido);
      });
    }

    /* Duas gravacoes da mesma resposta sao idempotentes apenas quando todos os
       campos de identidade e conteudo coincidem. Conteudo diferente e recusado
       com erro tipado, sem substituir o registro persistido. */
    function mesmaRespostaPersistida(a, b) {
      return !!a && !!b &&
        a.response_id === b.response_id &&
        a.owner_id === b.owner_id &&
        a.envelope_id === b.envelope_id &&
        a.attempt_id === b.attempt_id &&
        a.attempt_seq === b.attempt_seq &&
        a.fencing_token === b.fencing_token &&
        a.classificacao === b.classificacao &&
        a.http_status === b.http_status &&
        a.codigo === b.codigo &&
        a.response_json === b.response_json &&
        a.response_profile === b.response_profile &&
        a.contrato === b.contrato &&
        a.response_hash === b.response_hash;
    }

    function mesmaEstrutura(a, b) {
      const va = a === undefined ? null : a;
      const vb = b === undefined ? null : b;
      if (va === null || vb === null) return va === vb;
      try {
        return canonico.canonicalJson(va) === canonico.canonicalJson(vb);
      } catch (_) {
        return false;
      }
    }

    /* Le a tentativa e a resposta verificada DENTRO da transacao final de
       classificacao e recusa qualquer divergencia em relacao ao snapshot cujo
       hash ja foi conferido fora da transacao (crypto e assincrona). */
    function conferirRespostaClassificada(snapshot, atual, ownerId, attemptId) {
      if (!atual) {
        throw falha("RESPOSTA_NAO_CONFIRMADA", "response_id", "resposta nao confirmada");
      }
      if (atual.owner_id !== ownerId) {
        throw falha("RESPOSTA_NAO_PERTENCE", "owner_id", "resposta pertence a outro owner");
      }
      if (atual.response_id !== attemptId || atual.attempt_id !== attemptId) {
        throw falha("RESPOSTA_DIVERGENTE", "attempt_id", "resposta nao pertence a tentativa");
      }
      if (!atual.confirmada_em) {
        throw falha("RESPOSTA_NAO_CONFIRMADA", "response_id", "resposta nao confirmada");
      }
      if (atual.response_hash !== snapshot.response_hash ||
          atual.response_json !== snapshot.response_json ||
          atual.classificacao !== snapshot.classificacao ||
          atual.response_profile !== snapshot.response_profile ||
          atual.contrato !== snapshot.contrato ||
          atual.envelope_id !== snapshot.envelope_id ||
          atual.attempt_seq !== snapshot.attempt_seq ||
          atual.fencing_token !== snapshot.fencing_token ||
          atual.http_status !== snapshot.http_status ||
          atual.codigo !== snapshot.codigo ||
          atual.confirmada_em !== snapshot.confirmada_em) {
        throw falha("RESPOSTA_DIVERGENTE", "response_hash", "resposta mudou depois da verificacao");
      }
      return atual;
    }

    async function provaPersistidaValida(envelope, respostas, tentativas) {
      const lista = Array.isArray(respostas) ? respostas : [];
      const tentativasLista = Array.isArray(tentativas) ? tentativas : [];
      for (let i = 0; i < lista.length; i++) {
        const resposta = lista[i];
        if (resposta.response_profile !== PROFILE_RESPOSTA ||
            resposta.contrato !== CONTRATO_RESPOSTA) continue;
        if (resposta.owner_id !== envelope.owner_id ||
            resposta.envelope_id !== envelope.envelope_id) continue;
        if (resposta.classificacao !== CLASSIFICACAO_INTERNA_PROVA ||
            !resposta.confirmada_em) continue;
        const prova = resposta.prova_remota;
        if (!prova || prova.prova_persistida !== true) continue;
        try {
          estados.validarProvaRemota(prova, envelope);
        } catch (_) {
          continue;
        }
        if (prova.response_id !== resposta.response_id ||
            resposta.attempt_id !== resposta.response_id) continue;
        let tentativa = null;
        for (let j = 0; j < tentativasLista.length; j++) {
          const t = tentativasLista[j];
          if (t.attempt_id === resposta.attempt_id &&
              t.owner_id === envelope.owner_id &&
              t.envelope_id === envelope.envelope_id) {
            tentativa = t;
            break;
          }
        }
        if (!tentativa) continue;
        if (tentativa.attempt_seq !== resposta.attempt_seq ||
            tentativa.fencing_token !== resposta.fencing_token) continue;
        if (tentativa.client_id !== envelope.client_id ||
            tentativa.envelope_hash !== envelope.envelope_hash ||
            tentativa.note_version !== envelope.note_version) continue;
        if (tentativa.response_id && tentativa.response_id !== resposta.response_id) continue;
        if (tentativa.estado !== "finalizando" && tentativa.estado !== "concluida") continue;
        if (!(await verificarRespostaRegistro(resposta))) continue;
        return true;
      }
      return false;
    }

    async function validarEnvelopeConfiavel(registro, respostas, tentativas) {
      await envelopeMod.verificarEnvelopeCongelado(registro);
      if (registro.estado === "synced") {
        if (!(await provaPersistidaValida(registro, respostas, tentativas))) {
          throw falha("SYNC_SEM_PROVA", "estado", "synced sem prova remota persistida");
        }
      }
      return true;
    }

    async function lerEnvelope(ownerId, envelopeId) {
      uuid(ownerId, "owner_id");
      uuid(envelopeId, "envelope_id");
      const registro = await backend.transacao(["envelopes"], "readonly", function (ctx) {
        ctx.obter("envelopes", envelopeId, function (valor) {
          ctx.concluir(valor);
        });
      });
      if (!registro) {
        throw falha("ENVELOPE_NAO_ENCONTRADO", "envelope_id", "envelope nao existe");
      }
      if (registro.owner_id !== ownerId) {
        throw falha("ENVELOPE_NAO_PERTENCE", "owner_id", "envelope pertence a outro owner");
      }
      const aux = registro.estado === "synced"
        ? await backend.transacao(["responses", "attempts"], "readonly", function (ctx) {
          persistencia.coletar(ctx, [
            { op: "listarPorIndice", loja: "responses", indice: "by_envelope", chave: [ownerId, registro.envelope_id] },
            { op: "listarPorIndice", loja: "attempts", indice: "by_owner", chave: ownerId }
          ], function (r) {
            const tentativas = (r[1] || []).filter(function (t) {
              return t.envelope_id === registro.envelope_id;
            });
            ctx.concluir({ respostas: r[0] || [], tentativas: tentativas });
          });
        })
        : { respostas: [], tentativas: [] };
      const respostas = aux.respostas;
      const tentativas = aux.tentativas;
      try {
        await validarEnvelopeConfiavel(registro, respostas, tentativas);
      } catch (erro) {
        try {
          await quarentenarDivergencia(registro, erro, respostas);
        } catch (falhaQuarentena) {
          /* A falha de quarentena nao pode mascarar o erro original; fica
             registrada como causa para diagnostico. */
          if (erro && typeof erro === "object" && erro.causa === undefined) {
            erro.causa = falhaQuarentena;
          }
        }
        throw erro;
      }
      return registro;
    }

    async function quarentenarDivergencia(registro, erro) {
      const texto = typeof registro.envelope_json === "string" ? registro.envelope_json : "";
      const hashConteudo = await canonico.sha256Texto(texto);
      const tamanhoBytes = (function () {
        const Encoder = (root && root.TextEncoder) ||
          (typeof TextEncoder !== "undefined" ? TextEncoder : null);
        return typeof Encoder === "function" ? new Encoder().encode(texto).length : texto.length;
      })();
      const detectadoEm = lerRelogio();
      /* Ancora e leitura do journal na MESMA transacao readwrite: entre
         "journal vazio" e a insercao da ancora nao existe janela para outro
         worker anexar um evento e invalidar a sequencia (B-11). A fronteira
         logica `attempt_seq_ate` evita depender de timestamp civil. */
      if (estados.estadoValido(registro.estado)) {
        await backend.transacao(["journal", "attempts"], "readwrite", function (ctx) {
          persistencia.coletar(ctx, [
            { op: "listarPorIndice", loja: "journal", indice: "by_envelope", chave: [registro.owner_id, registro.envelope_id] },
            { op: "listarPorIndice", loja: "attempts", indice: "by_owner", chave: registro.owner_id }
          ], function (r) {
            const journalAtual = r[0] || [];
            if (journalAtual.length > 0) {
              ctx.concluir(false);
              return;
            }
            let attemptSeqAte = 0;
            (r[1] || []).forEach(function (t) {
              if (t.envelope_id === registro.envelope_id &&
                  Number.isSafeInteger(t.attempt_seq) &&
                  t.attempt_seq > attemptSeqAte) {
                attemptSeqAte = t.attempt_seq;
              }
            });
            journal.anexar(ctx, journal.criarEvento({
              owner_id: registro.owner_id,
              envelope_id: registro.envelope_id,
              tipo: "recuperacao",
              motivo: "JOURNAL_AUSENTE",
              estado_anterior: registro.estado,
              estado_novo: registro.estado,
              contexto: {
                journal_reconstruido: true,
                attempt_seq_ate: attemptSeqAte
              },
              registrado_em: detectadoEm
            }));
            ctx.concluir(true);
          });
        });
      }
      const codigo = erro && erro.codigo ? erro.codigo : "ENVELOPE_INVALIDO";
      const ehSynced = registro.estado === "synced";
      const incompativel = codigo === "SCHEMA_VERSION_INVALIDA" ||
        codigo === "CONTRATO_INVALIDO" ||
        codigo === "PERFIL_INVALIDO" ||
        codigo === "ENVELOPE_SCHEMA_INVALIDO" ||
        codigo === "ENVELOPE_NAO_CANONICO" ||
        codigo === "IDENTIDADE_DIVERGENTE" ||
        codigo === "ESQUEMA_IDENTIDADE_DESCONHECIDO";
      const tipo = (ehSynced && codigo !== "ESTADO_INVALIDO") || codigo === "SYNC_SEM_PROVA"
        ? "SYNCED_SEM_PROVA"
        : (codigo === "ESTADO_INVALIDO"
          ? "ESTADO_INVALIDO"
          : (incompativel ? "ENVELOPE_INCOMPATIVEL" : "HASH_DIVERGENTE"));
      const motivo = tipo === "SYNCED_SEM_PROVA"
        ? "SYNC_SEM_PROVA"
        : (tipo === "HASH_DIVERGENTE" ? "HASH_DIVERGENTE" : "ESTADO_INCONSISTENTE");
      const quarantineId = "q:" + tipo + ":" + registro.envelope_id;

      /* Fase 1: persistir a evidencia. Nao depende da transicao e nao pode ser
         abortada por uma saida de estado invalida. */
      const primeira = await backend.transacao(
        ["envelopes", "journal", "quarantine"],
        "readwrite",
        function (ctx) {
          ctx.obter("envelopes", registro.envelope_id, function (atual) {
            try {
              if (!atual ||
                  atual.envelope_hash !== registro.envelope_hash ||
                  atual.envelope_json !== registro.envelope_json ||
                  atual.estado !== registro.estado) {
                ctx.concluir({ aplicado: false, estado: atual ? atual.estado : null });
                return;
              }
              ctx.obter("quarantine", quarantineId, function (existente) {
                try {
                  const quarentena = {
                    quarantine_id: quarantineId,
                    contrato: "fiscal-sidecar-v2-quarantine-v1",
                    owner_id: registro.owner_id,
                    envelope_id: registro.envelope_id,
                    referencia: null,
                    tipo: tipo,
                    motivo: motivo + " (" + codigo + ")",
                    status: "bloqueado",
                    hash_conteudo: hashConteudo,
                    hash_conteudo_perfil: "sha256-texto-utf8",
                    tamanho_bytes: tamanhoBytes,
                    origem: "leitura",
                    criado_em: existente ? existente.criado_em : detectadoEm,
                    ultima_deteccao_em: detectadoEm,
                    ocorrencias: existente ? (existente.ocorrencias || 1) + 1 : 1,
                    analise: existente ? existente.analise : null
                  };
                  ctx.gravar("quarantine", quarentena);
                  if (!existente && estados.estadoValido(registro.estado)) {
                    journal.anexar(ctx, journal.criarEvento({
                      owner_id: registro.owner_id,
                      envelope_id: registro.envelope_id,
                      tipo: tipo === "HASH_DIVERGENTE" ? "divergencia_hash" : "quarentena",
                      motivo: motivo,
                      contexto: {
                        codigo: String(codigo),
                        tipo_quarentena: tipo
                      },
                      registrado_em: detectadoEm
                    }));
                  }
                  ctx.concluir({
                    aplicado: true,
                    estado: atual.estado,
                    tipo: tipo,
                    motivo: motivo
                  });
                } catch (falhaInterna) {
                  ctx.falhar(falhaInterna);
                }
              });
            } catch (falhaInterna) {
              ctx.falhar(falhaInterna);
            }
          });
        }
      );

      if (!primeira.aplicado || tipo === "ESTADO_INVALIDO") {
        return primeira;
      }

      /* Fase 2: transicao best-effort. Se o estado atual nao admitir conflict,
         a quarentena e o evento da fase 1 permanecem. */
      const segunda = await backend.transacao(
        ["envelopes", "journal"],
        "readwrite",
        function (ctx) {
          ctx.obter("envelopes", registro.envelope_id, function (atual) {
            try {
              if (!atual ||
                  atual.envelope_hash !== registro.envelope_hash ||
                  atual.envelope_json !== registro.envelope_json ||
                  atual.estado !== registro.estado ||
                  !estados.podeTransicionar(atual.estado, "conflict")) {
                ctx.concluir({ transicao: false, estado: atual ? atual.estado : null });
                return;
              }
              /* Nao piorar um journal ja invalido com uma transicao nova. A
                 evidencia da fase 1 ja esta persistida. */
              ctx.listarPorIndice("journal", "by_envelope", [registro.owner_id, registro.envelope_id], function (eventos) {
                try {
                  let sequenciaOk = true;
                  try {
                    const sequencia = journal.validarSequencia(eventos || []);
                    sequenciaOk = sequencia.estado_final === atual.estado;
                  } catch (_) {
                    sequenciaOk = false;
                  }
                  if (!sequenciaOk) {
                    /* Journal ja inconsistente: nao anexar transicao nova. A
                       excecao aprovada e a demissao de `synced` sem prova, que
                       precisa ocorrer mesmo assim; nesse caso o envelope muda
                       sem evento, preservando a evidencia da fase 1. */
                    if (atual.estado === "synced" && estados.podeTransicionar("synced", "conflict")) {
                      try {
                        estados.validarTransicao(atual, "conflict", { motivo: motivo });
                        ctx.gravar("envelopes", Object.assign({}, atual, { estado: "conflict" }));
                        ctx.concluir({ transicao: true, estado: "conflict", evento: false });
                        return;
                      } catch (_) { /* sem transicao valida */ }
                    }
                    ctx.concluir({ transicao: false, estado: atual.estado });
                    return;
                  }
                  let descritor;
                  try {
                    descritor = estados.validarTransicao(atual, "conflict", {
                      motivo: motivo
                    });
                  } catch (_) {
                    ctx.concluir({ transicao: false, estado: atual.estado });
                    return;
                  }
                  const atualizado = Object.assign({}, atual, { estado: descritor.para });
                  ctx.gravar("envelopes", atualizado);
                  journal.anexar(ctx, journal.criarEvento({
                    owner_id: registro.owner_id,
                    envelope_id: registro.envelope_id,
                    tipo: "transicao",
                    estado_anterior: descritor.de,
                    estado_novo: descritor.para,
                    motivo: descritor.motivo,
                    registrado_em: detectadoEm
                  }));
                  ctx.concluir({ transicao: true, estado: descritor.para });
                } catch (falhaInterna) {
                  ctx.falhar(falhaInterna);
                }
              });
            } catch (falhaInterna) {
              ctx.falhar(falhaInterna);
            }
          });
        }
      );

      return {
        aplicado: true,
        tipo: primeira.tipo,
        motivo: primeira.motivo,
        estado: segunda.estado,
        transicao: segunda.transicao
      };
    }

    async function prepararEnvelope(entrada) {
      return envelopeMod.prepararEnvelope(entrada, { agora: agora });
    }

    async function registrarEnvelope(registro) {
      /* Snapshot antes de verificar: o chamador nao consegue alterar o objeto
         entre a verificacao e a transacao. O snapshot e o registro verificado. */
      const base = Object.freeze(Object.assign({}, registro));
      await envelopeMod.verificarEnvelopeCongelado(base);
      if (base.estado !== "draft") {
        throw falha("ENVELOPE_INVALIDO", "estado", "registro deve estar em draft");
      }
      const ownerId = uuid(base.owner_id, "owner_id");
      const envelopeId = uuid(base.envelope_id, "envelope_id");
      const emitidoEm = lerRelogio();
      return backend.transacao(
        ["envelopes", "journal", "meta"],
        "readwrite",
        function (ctx) {
          atualizarRelogio(ctx, ownerId, emitidoEm, function () {
          ctx.obter("envelopes", envelopeId, function (existente) {
            try {
              if (existente) {
                if (existente.owner_id !== ownerId) {
                  throw falha("ENVELOPE_DIVERGENTE", "owner_id", "envelope_id pertence a outro owner");
                }
                envelopeMod.validarImutabilidade(existente, base);
                ctx.concluir({
                  contrato: CONTRATO,
                  owner_id: ownerId,
                  envelope_id: envelopeId,
                  estado: existente.estado,
                  idempotente: true,
                  envelope_hash: existente.envelope_hash
                });
                return;
              }
              const criado = Object.assign({}, base, { estado: "draft" });
              ctx.inserir("envelopes", criado);
              journal.anexar(ctx, journal.criarEvento({
                owner_id: ownerId,
                envelope_id: envelopeId,
                tipo: "envelope_criado",
                estado_anterior: null,
                estado_novo: "draft",
                contexto: {
                  note_version: base.note_version,
                  identidade_origem: base.identidade_origem,
                  esquema_identidade: base.esquema_identidade,
                  source_local_profile: base.source_local_profile,
                  envelope_profile: base.envelope_profile
                },
                registrado_em: emitidoEm
              }));
              const descritor = estados.validarTransicao(criado, "pending", {});
              const pendente = Object.assign({}, criado, { estado: descritor.para });
              ctx.gravar("envelopes", pendente);
              journal.anexar(ctx, journal.criarEvento({
                owner_id: ownerId,
                envelope_id: envelopeId,
                tipo: "transicao",
                estado_anterior: descritor.de,
                estado_novo: descritor.para,
                motivo: null,
                registrado_em: emitidoEm
              }));
              ctx.concluir({
                contrato: CONTRATO,
                owner_id: ownerId,
                envelope_id: envelopeId,
                estado: pendente.estado,
                idempotente: false,
                envelope_hash: pendente.envelope_hash
              });
            } catch (erro) {
              ctx.falhar(erro);
            }
          });
          });
        }
      );
    }

    async function abrirParaEnvio(ownerId, envelopeId) {
      const registro = await lerEnvelope(ownerId, envelopeId);
      if (registro.estado !== "pending") {
        throw falha(
          "ENVELOPE_NAO_ENVIAVEL",
          "estado",
          "envelope em " + registro.estado + " nao pode iniciar tentativa"
        );
      }
      return Object.freeze({
        envelope: registro,
        envelope_hash: registro.envelope_hash,
        verificado_em: lerRelogio()
      });
    }

    async function iniciarTentativa(ownerId, envelopeId) {
      const verificado = await abrirParaEnvio(ownerId, envelopeId);
      const attemptId = uuid(gerarId(), "attempt_id");
      const leaseId = uuid(gerarId(), "lease_id");
      const emitidoEm = lerRelogio();
      const chaveSeq = persistencia.chaveMetaSequencia(ownerId, envelopeId);
      return backend.transacao(
        ["envelopes", "attempts", "responses", "journal", "meta"],
        "readwrite",
        function (ctx) {
          ctx.obter("envelopes", envelopeId, function (env) {
            try {
              if (!env) throw falha("ENVELOPE_NAO_ENCONTRADO", "envelope_id", "envelope nao existe");
              if (env.owner_id !== ownerId) {
                throw falha("ENVELOPE_NAO_PERTENCE", "owner_id", "envelope pertence a outro owner");
              }
              if (!envelopeCongeladoIgual(env, verificado.envelope)) {
                throw falha("ENVELOPE_DIVERGENTE", "envelope", "envelope mudou depois da verificacao");
              }
              if (env.estado !== "pending") {
                throw falha(
                  "ENVELOPE_NAO_ENVIAVEL",
                  "estado",
                  "envelope em " + env.estado + " nao pode iniciar tentativa"
                );
              }
              /* A fundacao e relida e validada dentro desta transacao
                 readwrite: outro worker nao consegue alterar o journal entre a
                 validacao e o commit. */
              exigirFundacao(ctx, ownerId, envelopeId, function (fundacao) {
                try {
                  if (!envelopeCongeladoIgual(fundacao.envelope, verificado.envelope)) {
                    throw falha("ENVELOPE_DIVERGENTE", "envelope", "envelope mudou durante a validacao");
                  }
                  ctx.obter("meta", chaveSeq, function (meta) {
                    try {
                      atualizarRelogio(ctx, ownerId, emitidoEm, function (logico) {
                        try {
                          const attemptSeq = (meta && Number.isSafeInteger(meta.attempt_seq)
                            ? meta.attempt_seq : 0) + 1;
                          const token = (meta && Number.isSafeInteger(meta.fencing_token)
                            ? meta.fencing_token : 0) + 1;
                          const lease = fencing.criarLease({
                            owner_id: ownerId,
                            envelope_id: envelopeId,
                            attempt_id: attemptId,
                            fencing_token: token,
                            adquirida_em: logico,
                            duracao_ms: duracaoLeaseMs
                          }, { gerarId: function () { return leaseId; } });
                          const tentativa = {
                            contrato: CONTRATO_TENTATIVA,
                            attempt_id: attemptId,
                            owner_id: ownerId,
                            envelope_id: envelopeId,
                            client_id: env.client_id,
                            note_version: env.note_version,
                            envelope_hash: env.envelope_hash,
                            attempt_seq: attemptSeq,
                            fencing_token: token,
                            estado: "aberta",
                            lease: lease,
                            iniciada_em: emitidoEm,
                            fim_em: null,
                            resultado: null,
                            response_id: null,
                            motivo: null
                          };
                          ctx.inserir("attempts", tentativa);
                          ctx.gravar("meta", {
                            key: chaveSeq,
                            owner_id: ownerId,
                            envelope_id: envelopeId,
                            attempt_seq: attemptSeq,
                            fencing_token: token,
                            atualizado_em: emitidoEm
                          });
                          const descritor = estados.validarTransicao(env, "sending", {
                            attempt_id: attemptId,
                            fencing_token: token
                          });
                          const atualizado = Object.assign({}, env, { estado: descritor.para });
                          ctx.gravar("envelopes", atualizado);
                          journal.anexar(ctx, journal.criarEvento({
                            owner_id: ownerId,
                            envelope_id: envelopeId,
                            tipo: "transicao",
                            estado_anterior: descritor.de,
                            estado_novo: descritor.para,
                            attempt_id: attemptId,
                            attempt_seq: attemptSeq,
                            fencing_token: token,
                            registrado_em: emitidoEm
                          }));
                          journal.anexar(ctx, journal.criarEvento({
                            owner_id: ownerId,
                            envelope_id: envelopeId,
                            tipo: "tentativa_iniciada",
                            estado_anterior: descritor.para,
                            estado_novo: descritor.para,
                            attempt_id: attemptId,
                            attempt_seq: attemptSeq,
                            fencing_token: token,
                            contexto: { lease_expira_em: lease.expira_em },
                            registrado_em: emitidoEm
                          }));
                          ctx.concluir({
                            contrato: CONTRATO,
                            owner_id: ownerId,
                            envelope_id: envelopeId,
                            tentativa: tentativa,
                            lease: lease,
                            fencing_token: token
                          });
                        } catch (erro) {
                          ctx.falhar(erro);
                        }
                      });
                    } catch (erro) {
                      ctx.falhar(erro);
                    }
                  });
                } catch (erro) {
                  ctx.falhar(erro);
                }
              });
            } catch (erro) {
              ctx.falhar(erro);
            }
          });
        }
      );
    }

    async function lerTentativa(ownerId, attemptId) {
      uuid(ownerId, "owner_id");
      uuid(attemptId, "attempt_id");
      const tentativa = await backend.transacao(["attempts"], "readonly", function (ctx) {
        ctx.obter("attempts", attemptId, function (valor) { ctx.concluir(valor); });
      });
      if (!tentativa) {
        throw falha("TENTATIVA_NAO_ENCONTRADA", "attempt_id", "tentativa nao existe");
      }
      if (tentativa.owner_id !== ownerId) {
        throw falha("TENTATIVA_NAO_PERTENCE", "owner_id", "tentativa pertence a outro owner");
      }
      return tentativa;
    }

    async function lerResposta(ownerId, responseId) {
      uuid(ownerId, "owner_id");
      const resposta = await backend.transacao(["responses"], "readonly", function (ctx) {
        ctx.obter("responses", responseId, function (valor) { ctx.concluir(valor); });
      });
      if (!resposta) {
        throw falha("RESPOSTA_NAO_ENCONTRADA", "response_id", "resposta nao existe");
      }
      if (resposta.owner_id !== ownerId) {
        throw falha("RESPOSTA_NAO_PERTENCE", "owner_id", "resposta pertence a outro owner");
      }
      return resposta;
    }

    /* Persiste a resposta canonica e conclui SOMENTE depois de oncomplete.
       Nao transiciona estado: a finalizacao le a resposta em outra transacao. */
    async function registrarResposta(ownerId, attemptId, resposta, opcoes) {
      uuid(ownerId, "owner_id");
      uuid(attemptId, "attempt_id");
      const opt = opcoes && typeof opcoes === "object" ? opcoes : {};
      const classificacao = opt.classificacao;
      if (CLASSIFICACOES_RESPOSTA.indexOf(classificacao) === -1) {
        if (classificacao === CLASSIFICACAO_INTERNA_PROVA) {
          throw falha("PROVA_REMOTA_INDISPONIVEL", "classificacao", "prova remota nao existe nesta etapa");
        }
        throw falha("CLASSIFICACAO_INVALIDA", "classificacao", "classificacao de resposta desconhecida");
      }
      const tokenInformado = opt.fencing_token;
      if (!Number.isSafeInteger(tokenInformado) || tokenInformado < 1) {
        throw falha("FENCING_INVALIDO", "fencing_token", "fencing token obrigatorio");
      }
      let texto;
      try {
        texto = canonico.canonicalJson(resposta);
      } catch (erro) {
        throw falha("RESPOSTA_INVALIDA", "resposta", "resposta nao e JSON canonico", erro);
      }
      const persistidaEm = lerRelogio();
      const httpStatus = opt.http_status === undefined || opt.http_status === null
        ? null : opt.http_status;
      if (httpStatus !== null && (!Number.isSafeInteger(httpStatus) || httpStatus < 100 || httpStatus > 599)) {
        throw falha("RESPOSTA_INVALIDA", "http_status", "status HTTP invalido");
      }
      const codigo = opt.codigo === undefined || opt.codigo === null ? null : String(opt.codigo);

      /* Pre-leitura para compor o hash v2 com os metadados da tentativa. A
         transacao de escrita revalida tudo; nao ha crypto dentro dela. */
      const preLeitura = await backend.transacao(["attempts", "envelopes"], "readonly", function (ctx) {
        ctx.obter("attempts", attemptId, function (tentativa) {
          if (!tentativa) {
            ctx.concluir({ tentativa: null, envelope: null });
            return;
          }
          ctx.obter("envelopes", tentativa.envelope_id, function (env) {
            ctx.concluir({ tentativa: tentativa, envelope: env });
          });
        });
      });
      if (!preLeitura.tentativa) {
        throw falha("TENTATIVA_NAO_ENCONTRADA", "attempt_id", "tentativa nao existe");
      }
      if (preLeitura.tentativa.owner_id !== ownerId) {
        throw falha("TENTATIVA_NAO_PERTENCE", "owner_id", "tentativa pertence a outro owner");
      }
      fencing.validarPosse(preLeitura.tentativa, {
        owner_id: ownerId,
        attempt_id: attemptId,
        fencing_token: tokenInformado,
        agora_civil: persistidaEm
      }, { agora: agora });
      if (!preLeitura.envelope || preLeitura.envelope.owner_id !== ownerId) {
        throw falha("ENVELOPE_NAO_ENCONTRADO", "envelope_id", "envelope da tentativa ausente");
      }
      if (preLeitura.envelope.estado !== "sending") {
        throw falha("ESTADO_INCONSISTENTE", "estado", "envelope nao esta em sending");
      }
      const registroBase = {
        contrato: CONTRATO_RESPOSTA,
        response_id: attemptId,
        owner_id: ownerId,
        envelope_id: preLeitura.tentativa.envelope_id,
        attempt_id: attemptId,
        attempt_seq: preLeitura.tentativa.attempt_seq,
        fencing_token: preLeitura.tentativa.fencing_token,
        classificacao: classificacao,
        http_status: httpStatus,
        codigo: codigo,
        response_json: texto,
        response_profile: PROFILE_RESPOSTA,
        persistida_em: persistidaEm,
        confirmada_em: null,
        prova_remota: null
      };
      const registroHash = await hashRespostaV2(registroBase);

      return backend.transacao(
        ["envelopes", "attempts", "responses", "journal", "meta"],
        "readwrite",
        function (ctx) {
          ctx.obter("attempts", attemptId, function (tentativa) {
            try {
              if (!tentativa) {
                throw falha("TENTATIVA_NAO_ENCONTRADA", "attempt_id", "tentativa nao existe");
              }
              if (tentativa.owner_id !== ownerId) {
                throw falha("TENTATIVA_NAO_PERTENCE", "owner_id", "tentativa pertence a outro owner");
              }
              /* Fundacao relida dentro da transacao (B-11). */
              exigirFundacao(ctx, ownerId, tentativa.envelope_id, function (fundacao) {
                try {
                  ctx.obter("envelopes", tentativa.envelope_id, function (env) {
                    try {
                      if (!env || env.owner_id !== ownerId) {
                        throw falha("ENVELOPE_NAO_ENCONTRADO", "envelope_id", "envelope da tentativa ausente");
                      }
                      if (env.estado !== "sending") {
                        throw falha("ESTADO_INCONSISTENTE", "estado", "envelope nao esta em sending");
                      }
                      if (!envelopeCongeladoIgual(env, preLeitura.envelope) ||
                          !envelopeCongeladoIgual(fundacao.envelope, env)) {
                        throw falha("ENVELOPE_DIVERGENTE", "envelope", "envelope mudou entre leitura e escrita");
                      }
                      if (env.envelope_hash !== tentativa.envelope_hash ||
                          env.client_id !== tentativa.client_id ||
                          env.note_version !== tentativa.note_version) {
                        throw falha("ENVELOPE_DIVERGENTE", "envelope", "envelope nao corresponde a tentativa");
                      }
                      if (tentativa.envelope_id !== preLeitura.tentativa.envelope_id ||
                          tentativa.owner_id !== preLeitura.tentativa.owner_id ||
                          tentativa.client_id !== preLeitura.tentativa.client_id ||
                          tentativa.envelope_hash !== preLeitura.tentativa.envelope_hash ||
                          tentativa.note_version !== preLeitura.tentativa.note_version ||
                          tentativa.attempt_seq !== preLeitura.tentativa.attempt_seq ||
                          tentativa.fencing_token !== preLeitura.tentativa.fencing_token) {
                        throw falha("ESTADO_INCONSISTENTE", "tentativa", "tentativa mudou entre leitura e escrita");
                      }
                      atualizarRelogio(ctx, ownerId, persistidaEm, function (logico) {
                        try {
                          fencing.validarPosse(tentativa, {
                            owner_id: ownerId,
                            attempt_id: attemptId,
                            fencing_token: tokenInformado,
                            agora_civil: persistidaEm
                          }, { agora: function () { return logico; } });
                          const registro = Object.assign({}, registroBase, {
                            response_hash: registroHash
                          });
                          ctx.obter("responses", attemptId, function (existente) {
                            try {
                              if (existente) {
                                if (!mesmaRespostaPersistida(existente, registro)) {
                                  throw falha(
                                    "RESPOSTA_DIVERGENTE",
                                    "response",
                                    "resposta ja persistida com conteudo diferente"
                                  );
                                }
                                ctx.concluir({
                                  contrato: CONTRATO,
                                  response_id: attemptId,
                                  response_hash: existente.response_hash,
                                  persistida_em: existente.persistida_em,
                                  classificacao: existente.classificacao,
                                  idempotente: true
                                });
                                return;
                              }
                              ctx.inserir("responses", registro);
                              journal.anexar(ctx, journal.criarEvento({
                                owner_id: ownerId,
                                envelope_id: tentativa.envelope_id,
                                tipo: "resposta_persistida",
                                estado_anterior: "sending",
                                estado_novo: "sending",
                                attempt_id: attemptId,
                                attempt_seq: tentativa.attempt_seq,
                                response_id: attemptId,
                                fencing_token: tentativa.fencing_token,
                                contexto: { classificacao: classificacao },
                                registrado_em: persistidaEm
                              }));
                              ctx.concluir({
                                contrato: CONTRATO,
                                response_id: attemptId,
                                response_hash: registroHash,
                                persistida_em: persistidaEm,
                                classificacao: classificacao,
                                idempotente: false
                              });
                            } catch (erro) {
                              ctx.falhar(erro);
                            }
                          });
                        } catch (erro) {
                          ctx.falhar(erro);
                        }
                      });
                    } catch (erro) {
                      ctx.falhar(erro);
                    }
                  });
                } catch (erro) {
                  ctx.falhar(erro);
                }
              });
            } catch (erro) {
              ctx.falhar(erro);
            }
          });
        }
      );
    }

    /* Finalizacao: REEVERIFICA a resposta persistida, confirma a persistencia
       e transiciona sending->finalizing na mesma transacao. */
    async function finalizarTentativa(ownerId, attemptId, opcoes) {
      uuid(ownerId, "owner_id");
      uuid(attemptId, "attempt_id");
      const opt = opcoes && typeof opcoes === "object" ? opcoes : {};
      const tokenInformado = opt.fencing_token;
      if (!Number.isSafeInteger(tokenInformado) || tokenInformado < 1) {
        throw falha("FENCING_INVALIDO", "fencing_token", "fencing token obrigatorio");
      }
      const preLeitura = await backend.transacao(["attempts", "responses"], "readonly", function (ctx) {
        persistencia.coletar(ctx, [
          { op: "obter", loja: "attempts", chave: attemptId },
          { op: "obter", loja: "responses", chave: attemptId }
        ], function (r) {
          ctx.concluir({ tentativa: r[0], resposta: r[1] });
        });
      });
      if (!preLeitura.tentativa) {
        throw falha("TENTATIVA_NAO_ENCONTRADA", "attempt_id", "tentativa nao existe");
      }
      if (preLeitura.tentativa.owner_id !== ownerId) {
        throw falha("TENTATIVA_NAO_PERTENCE", "owner_id", "tentativa pertence a outro owner");
      }
      if (!preLeitura.resposta) {
        throw falha("RESPOSTA_AUSENTE", "response_id", "resposta ainda nao foi persistida");
      }
      if (!(await verificarRespostaRegistro(preLeitura.resposta))) {
        throw falha("RESPOSTA_DIVERGENTE", "response_hash", "hash da resposta nao confere");
      }
      if (preLeitura.resposta.response_profile !== PROFILE_RESPOSTA ||
          preLeitura.resposta.contrato !== CONTRATO_RESPOSTA) {
        throw falha("RESPOSTA_DIVERGENTE", "response_profile", "resposta legada nao pode transicionar estado");
      }
      const confirmadaEm = lerRelogio();
      return backend.transacao(
        ["envelopes", "attempts", "responses", "journal", "meta"],
        "readwrite",
        function (ctx) {
          persistencia.coletar(ctx, [
            { op: "obter", loja: "attempts", chave: attemptId },
            { op: "obter", loja: "responses", chave: attemptId },
            { op: "obter", loja: "envelopes", chave: preLeitura.tentativa.envelope_id }
          ], function (r) {
            try {
              const tentativa = r[0];
              const resposta = r[1];
              const env = r[2];
              if (!tentativa || !resposta || !env) {
                throw falha("ESTADO_INCONSISTENTE", "registros", "tentativa/resposta/envelope ausentes");
              }
              if (tentativa.owner_id !== ownerId || env.owner_id !== ownerId) {
                throw falha("TENTATIVA_NAO_PERTENCE", "owner_id", "registro pertence a outro owner");
              }
              /* Fundacao relida dentro da transacao (B-11). */
              exigirFundacao(ctx, ownerId, tentativa.envelope_id, function (fundacao) {
                try {
                  if (!envelopeCongeladoIgual(env, fundacao.envelope)) {
                    throw falha("ENVELOPE_DIVERGENTE", "envelope", "envelope mudou entre leitura e escrita");
                  }
                  /* A resposta relida precisa ser o MESMO registro coberto pelo
                     hash verificado fora da transacao: compara todos os campos
                     cobertos (inclusive http_status/codigo) e os vinculos de
                     identidade. Hash defasado com metadado trocado falha. */
                  if (!mesmaRespostaPersistida(preLeitura.resposta, resposta) ||
                      resposta.owner_id !== ownerId ||
                      resposta.response_id !== attemptId ||
                      resposta.envelope_id !== tentativa.envelope_id ||
                      resposta.attempt_id !== attemptId) {
                    throw falha("RESPOSTA_DIVERGENTE", "response_hash", "resposta mudou depois da verificacao");
                  }
                  if (preLeitura.resposta.confirmada_em !== null &&
                      resposta.confirmada_em !== preLeitura.resposta.confirmada_em) {
                    throw falha("RESPOSTA_DIVERGENTE", "confirmada_em", "confirmacao mudou depois da verificacao");
                  }
                  if (!mesmaEstrutura(preLeitura.resposta.prova_remota, resposta.prova_remota)) {
                    throw falha("RESPOSTA_DIVERGENTE", "prova_remota", "prova mudou depois da verificacao");
                  }
                  if (env.envelope_hash !== tentativa.envelope_hash ||
                      env.client_id !== tentativa.client_id ||
                      env.note_version !== tentativa.note_version) {
                    throw falha("ENVELOPE_DIVERGENTE", "envelope", "envelope nao corresponde a tentativa");
                  }
                  atualizarRelogio(ctx, ownerId, confirmadaEm, function (logico) {
                    try {
                      if (env.estado === "finalizing" && resposta.confirmada_em) {
                        if (tentativa.fencing_token !== tokenInformado) {
                          throw falha("FENCING_INVALIDO", "fencing_token", "fencing token obsoleto");
                        }
                        /* Retomada idempotente tambem repara a tentativa: uma
                           confirmacao vinda da reconciliacao pode ter deixado o
                           registro aberto e a classificacao posterior exige
                           `finalizando`. */
                        if (tentativa.estado !== "finalizando" ||
                            tentativa.response_id !== resposta.response_id) {
                          const reparada = Object.assign({}, tentativa, {
                            estado: "finalizando",
                            response_id: resposta.response_id
                          });
                          ctx.gravar("attempts", reparada);
                        }
                        ctx.concluir({
                          contrato: CONTRATO,
                          owner_id: ownerId,
                          envelope_id: env.envelope_id,
                          attempt_id: attemptId,
                          response_id: resposta.response_id,
                          estado: "finalizing",
                          confirmada_em: resposta.confirmada_em,
                          idempotente: true
                        });
                        return;
                      }
                      if (!resposta.confirmada_em) {
                        fencing.validarPosse(tentativa, {
                          owner_id: ownerId,
                          attempt_id: attemptId,
                          fencing_token: tokenInformado,
                          agora_civil: confirmadaEm
                        }, { agora: function () { return logico; } });
                      } else if (tentativa.fencing_token !== tokenInformado) {
                        throw falha("FENCING_INVALIDO", "fencing_token", "fencing token obsoleto");
                      }
                      if (env.estado !== "sending") {
                        throw falha("ESTADO_INCONSISTENTE", "estado", "envelope nao esta em sending");
                      }
                      if (env.envelope_hash !== tentativa.envelope_hash ||
                          env.client_id !== tentativa.client_id ||
                          env.note_version !== tentativa.note_version) {
                        throw falha("ENVELOPE_DIVERGENTE", "envelope", "envelope nao corresponde a tentativa");
                      }
                      const respostaConfirmada = Object.assign({}, resposta, { confirmada_em: confirmadaEm });
                      ctx.gravar("responses", respostaConfirmada);
                      const descritor = estados.validarTransicao(env, "finalizing", {
                        response_id: resposta.response_id
                      });
                      const envelopeAtualizado = Object.assign({}, env, { estado: descritor.para });
                      ctx.gravar("envelopes", envelopeAtualizado);
                      const tentativaAtualizada = Object.assign({}, tentativa, {
                        estado: "finalizando",
                        response_id: resposta.response_id,
                        fencing_token: tentativa.fencing_token
                      });
                      ctx.gravar("attempts", tentativaAtualizada);
                      journal.anexar(ctx, journal.criarEvento({
                        owner_id: ownerId,
                        envelope_id: env.envelope_id,
                        tipo: "resposta_confirmada",
                        estado_anterior: "sending",
                        estado_novo: "sending",
                        attempt_id: attemptId,
                        attempt_seq: tentativa.attempt_seq,
                        response_id: resposta.response_id,
                        fencing_token: tentativa.fencing_token,
                        contexto: { confirmada_em: confirmadaEm },
                        registrado_em: confirmadaEm
                      }));
                      journal.anexar(ctx, journal.criarEvento({
                        owner_id: ownerId,
                        envelope_id: env.envelope_id,
                        tipo: "transicao",
                        estado_anterior: descritor.de,
                        estado_novo: descritor.para,
                        attempt_id: attemptId,
                        response_id: resposta.response_id,
                        registrado_em: confirmadaEm
                      }));
                      ctx.concluir({
                        contrato: CONTRATO,
                        owner_id: ownerId,
                        envelope_id: env.envelope_id,
                        attempt_id: attemptId,
                        response_id: resposta.response_id,
                        estado: descritor.para,
                        confirmada_em: confirmadaEm
                      });
                    } catch (erro) {
                      ctx.falhar(erro);
                    }
                  });
                } catch (erro) {
                  ctx.falhar(erro);
                }
              });
            } catch (erro) {
              ctx.falhar(erro);
            }
          });
        }
      );
    }

    /* Classificacao local da resposta ja finalizada. Nunca produz `synced`:
       prova remota persistida nao existe nesta etapa. */
    async function classificarTentativa(ownerId, attemptId, opcoes) {
      uuid(ownerId, "owner_id");
      uuid(attemptId, "attempt_id");
      const opt = opcoes && typeof opcoes === "object" ? opcoes : {};
      const tokenInformado = opt.fencing_token;
      if (!Number.isSafeInteger(tokenInformado) || tokenInformado < 1) {
        throw falha("FENCING_INVALIDO", "fencing_token", "fencing token obrigatorio");
      }
      const preLeitura = await backend.transacao(["attempts", "responses"], "readonly", function (ctx) {
        persistencia.coletar(ctx, [
          { op: "obter", loja: "attempts", chave: attemptId },
          { op: "obter", loja: "responses", chave: attemptId }
        ], function (r) {
          ctx.concluir({ tentativa: r[0], resposta: r[1] });
        });
      });
      const tentativa = preLeitura.tentativa;
      const resposta = preLeitura.resposta;
      if (!tentativa) {
        throw falha("TENTATIVA_NAO_ENCONTRADA", "attempt_id", "tentativa nao existe");
      }
      if (tentativa.owner_id !== ownerId) {
        throw falha("TENTATIVA_NAO_PERTENCE", "owner_id", "tentativa pertence a outro owner");
      }
      if (tentativa.fencing_token !== tokenInformado) {
        throw falha("FENCING_INVALIDO", "fencing_token", "fencing token obsoleto");
      }
      if (!resposta || !resposta.confirmada_em) {
        throw falha("RESPOSTA_NAO_CONFIRMADA", "response_id", "resposta nao confirmada");
      }
      /* A classificacao e lida de storage: o hash precisa ser reverificado
         antes de qualquer destino. Erro/valor desconhecido nunca vira sucesso. */
      if (!(await verificarRespostaRegistro(resposta))) {
        throw falha("RESPOSTA_DIVERGENTE", "response_hash", "hash da resposta nao confere");
      }
      if (resposta.response_profile !== PROFILE_RESPOSTA ||
          resposta.contrato !== CONTRATO_RESPOSTA) {
        throw falha("RESPOSTA_DIVERGENTE", "response_profile", "resposta legada nao pode ser classificada");
      }
      function agrupamentoDe(classificacao) {
        if (classificacao === "remota_confirmada") return { destino: "reconciling", motivo: null };
        if (classificacao === "rejeicao_definitiva") {
          return { destino: "rejected", motivo: "REJEICAO_DEFINITIVA" };
        }
        if (classificacao === "conflito") return { destino: "conflict", motivo: "CONFLITO_REMOTO" };
        if (classificacao === "desconhecida") {
          return { destino: "indeterminate", motivo: "RESULTADO_DESCONHECIDO" };
        }
        return null;
      }
      if (!agrupamentoDe(resposta.classificacao)) {
        throw falha(
          "CLASSIFICACAO_INVALIDA",
          "classificacao",
          "classificacao desconhecida na resposta persistida"
        );
      }
      const emitidoEm = lerRelogio();
      return backend.transacao(
        ["envelopes", "attempts", "responses", "journal", "meta"],
        "readwrite",
        function (ctx) {
          persistencia.coletar(ctx, [
            { op: "obter", loja: "attempts", chave: attemptId },
            { op: "obter", loja: "responses", chave: attemptId },
            { op: "obter", loja: "envelopes", chave: tentativa.envelope_id }
          ], function (r) {
            try {
              const atual = r[0];
              const respostaAtual = r[1];
              const env = r[2];
              if (!atual) {
                throw falha("TENTATIVA_NAO_ENCONTRADA", "attempt_id", "tentativa nao existe");
              }
              if (atual.owner_id !== ownerId) {
                throw falha("TENTATIVA_NAO_PERTENCE", "owner_id", "tentativa pertence a outro owner");
              }
              if (atual.fencing_token !== tokenInformado) {
                throw falha("FENCING_INVALIDO", "fencing_token", "fencing token obsoleto");
              }
              if (!env || env.owner_id !== ownerId) {
                throw falha("ENVELOPE_NAO_ENCONTRADO", "envelope_id", "envelope ausente");
              }
              /* B-10: a resposta que efetivamente participa da transacao e
                 relida aqui e comparada com o snapshot cujo hash foi
                 verificado fora da transacao. */
              conferirRespostaClassificada(preLeitura.resposta, respostaAtual, ownerId, attemptId);
              if (respostaAtual.envelope_id !== atual.envelope_id ||
                  respostaAtual.attempt_seq !== atual.attempt_seq ||
                  respostaAtual.fencing_token !== atual.fencing_token) {
                throw falha("RESPOSTA_DIVERGENTE", "resposta", "resposta nao pertence a tentativa");
              }
              const agrupamentoAtual = agrupamentoDe(respostaAtual.classificacao);
              if (!agrupamentoAtual) {
                throw falha(
                  "CLASSIFICACAO_INVALIDA",
                  "classificacao",
                  "classificacao desconhecida na resposta persistida"
                );
              }
              /* Fundacao relida dentro da transacao (B-11). */
              exigirFundacao(ctx, ownerId, atual.envelope_id, function (fundacao) {
                try {
                  if (!envelopeCongeladoIgual(env, fundacao.envelope)) {
                    throw falha("ENVELOPE_DIVERGENTE", "envelope", "envelope mudou entre leitura e escrita");
                  }
                  atualizarRelogio(ctx, ownerId, emitidoEm, function () {
                    try {
                      if (env.envelope_hash !== atual.envelope_hash ||
                          env.client_id !== atual.client_id ||
                          env.note_version !== atual.note_version) {
                        throw falha("ENVELOPE_DIVERGENTE", "envelope", "envelope nao corresponde a tentativa");
                      }
                      if (atual.estado === "concluida") {
                        /* Idempotencia: a mesma classificacao preserva o
                           primeiro resultado; conteudo divergente nao substitui
                           silenciosamente o resultado anterior. */
                        if (atual.resultado !== respostaAtual.classificacao ||
                            atual.response_id !== respostaAtual.response_id) {
                          throw falha(
                            "ESTADO_INCONSISTENTE",
                            "tentativa",
                            "tentativa ja classificada com resultado divergente"
                          );
                        }
                        if (env.estado !== agrupamentoAtual.destino) {
                          throw falha(
                            "ESTADO_INCONSISTENTE",
                            "estado",
                            "envelope seguiu outro destino depois da classificacao"
                          );
                        }
                        ctx.concluir({
                          contrato: CONTRATO,
                          owner_id: ownerId,
                          envelope_id: env.envelope_id,
                          attempt_id: attemptId,
                          estado: env.estado,
                          classificacao: respostaAtual.classificacao,
                          idempotente: true
                        });
                        return;
                      }
                      if (atual.estado !== "finalizando") {
                        throw falha("ESTADO_INCONSISTENTE", "tentativa", "tentativa nao esta finalizando");
                      }
                      if (env.estado !== "finalizing") {
                        throw falha("ESTADO_INCONSISTENTE", "estado", "envelope nao esta em finalizing");
                      }
                      const descritor = estados.validarTransicao(env, agrupamentoAtual.destino, {
                        motivo: agrupamentoAtual.motivo,
                        response_id: respostaAtual.response_id
                      });
                      const envelopeAtualizado = Object.assign({}, env, { estado: descritor.para });
                      ctx.gravar("envelopes", envelopeAtualizado);
                      const tentativaFinal = Object.assign({}, atual, {
                        estado: "concluida",
                        resultado: respostaAtual.classificacao,
                        motivo: agrupamentoAtual.motivo,
                        response_id: respostaAtual.response_id,
                        fim_em: emitidoEm
                      });
                      ctx.gravar("attempts", tentativaFinal);
                      journal.anexar(ctx, journal.criarEvento({
                        owner_id: ownerId,
                        envelope_id: env.envelope_id,
                        tipo: "tentativa_classificada",
                        estado_anterior: "finalizing",
                        estado_novo: "finalizing",
                        attempt_id: attemptId,
                        attempt_seq: atual.attempt_seq,
                        response_id: respostaAtual.response_id,
                        fencing_token: atual.fencing_token,
                        motivo: agrupamentoAtual.motivo,
                        contexto: { classificacao: respostaAtual.classificacao },
                        registrado_em: emitidoEm
                      }));
                      journal.anexar(ctx, journal.criarEvento({
                        owner_id: ownerId,
                        envelope_id: env.envelope_id,
                        tipo: "transicao",
                        estado_anterior: descritor.de,
                        estado_novo: descritor.para,
                        motivo: descritor.motivo,
                        attempt_id: attemptId,
                        response_id: respostaAtual.response_id,
                        registrado_em: emitidoEm
                      }));
                      ctx.concluir({
                        contrato: CONTRATO,
                        owner_id: ownerId,
                        envelope_id: env.envelope_id,
                        attempt_id: attemptId,
                        estado: descritor.para,
                        classificacao: respostaAtual.classificacao,
                        idempotente: false
                      });
                    } catch (erro) {
                      ctx.falhar(erro);
                    }
                  });
                } catch (erro) {
                  ctx.falhar(erro);
                }
              });
            } catch (erro) {
              ctx.falhar(erro);
            }
          });
        }
      );
    }

    async function cancelarEnvelope(ownerId, envelopeId, motivo) {
      uuid(ownerId, "owner_id");
      uuid(envelopeId, "envelope_id");
      const motivoFinal = motivo === undefined || motivo === null ? "CANCELAMENTO_LOCAL" : motivo;
      if (estados.MOTIVOS.cancelled.indexOf(motivoFinal) === -1) {
        throw falha("MOTIVO_INVALIDO", "motivo", "motivo de cancelamento desconhecido");
      }
      /* Reverifica e valida estado/prova antes de permitir o cancelamento. */
      const confiavel = await lerEnvelope(ownerId, envelopeId);
      const base = Object.freeze(Object.assign({}, confiavel));
      const emitidoEm = lerRelogio();
      return backend.transacao(
        ["envelopes", "attempts", "responses", "journal", "meta"],
        "readwrite",
        function (ctx) {
          ctx.obter("envelopes", envelopeId, function (env) {
            try {
              if (!env) throw falha("ENVELOPE_NAO_ENCONTRADO", "envelope_id", "envelope nao existe");
              if (env.owner_id !== ownerId) {
                throw falha("ENVELOPE_NAO_PERTENCE", "owner_id", "envelope pertence a outro owner");
              }
              if (!envelopeCongeladoIgual(env, base) || env.estado !== base.estado) {
                throw falha("ESTADO_INCONSISTENTE", "envelope", "envelope mudou entre leitura e cancelamento");
              }
              /* Fundacao relida dentro da transacao (B-11). */
              exigirFundacao(ctx, ownerId, envelopeId, function (fundacao) {
                try {
                  if (!envelopeCongeladoIgual(env, fundacao.envelope)) {
                    throw falha("ESTADO_INCONSISTENTE", "envelope", "envelope mudou durante o cancelamento");
                  }
                  atualizarRelogio(ctx, ownerId, emitidoEm, function () {
                    try {
                      const descritor = estados.validarTransicao(env, "cancelled", { motivo: motivoFinal });
                      const atualizado = Object.assign({}, env, { estado: descritor.para });
                      ctx.gravar("envelopes", atualizado);
                      journal.anexar(ctx, journal.criarEvento({
                        owner_id: ownerId,
                        envelope_id: envelopeId,
                        tipo: "transicao",
                        estado_anterior: descritor.de,
                        estado_novo: descritor.para,
                        motivo: motivoFinal,
                        registrado_em: emitidoEm
                      }));
                      ctx.concluir({
                        contrato: CONTRATO,
                        owner_id: ownerId,
                        envelope_id: envelopeId,
                        estado: descritor.para
                      });
                    } catch (erro) {
                      ctx.falhar(erro);
                    }
                  });
                } catch (erro) {
                  ctx.falhar(erro);
                }
              });
            } catch (erro) {
              ctx.falhar(erro);
            }
          });
        }
      );
    }

    async function listarEnvelopes(ownerId) {
      uuid(ownerId, "owner_id");
      const lido = await backend.transacao(["envelopes", "responses", "attempts"], "readonly", function (ctx) {
        persistencia.coletar(ctx, [
          { op: "listarPorIndice", loja: "envelopes", indice: "by_owner", chave: ownerId },
          { op: "listarPorIndice", loja: "responses", indice: "by_owner", chave: ownerId },
          { op: "listarPorIndice", loja: "attempts", indice: "by_owner", chave: ownerId }
        ], function (r) {
          ctx.concluir({
            envelopes: r[0] || [],
            respostas: r[1] || [],
            tentativas: r[2] || []
          });
        });
      });
      const validos = [];
      for (let i = 0; i < lido.envelopes.length; i++) {
        const env = lido.envelopes[i];
        const respostas = lido.respostas.filter(function (resposta) {
          return resposta.envelope_id === env.envelope_id;
        });
        const tentativas = lido.tentativas.filter(function (tentativa) {
          return tentativa.envelope_id === env.envelope_id;
        });
        try {
          await validarEnvelopeConfiavel(env, respostas, tentativas);
          validos.push(env);
        } catch (erro) {
          try {
            await quarentenarDivergencia(env, erro, respostas);
          } catch (falhaQuarentena) {
            if (erro && typeof erro === "object" && erro.causa === undefined) {
              erro.causa = falhaQuarentena;
            }
            throw erro;
          }
        }
      }
      return validos;
    }

    async function listarTentativas(ownerId, envelopeId) {
      uuid(ownerId, "owner_id");
      uuid(envelopeId, "envelope_id");
      return backend.transacao(["attempts"], "readonly", function (ctx) {
        ctx.listarPorIndice("attempts", "by_owner", ownerId, function (lista) {
          ctx.concluir(lista.filter(function (t) {
            return t.envelope_id === envelopeId;
          }).sort(function (a, b) { return a.attempt_seq - b.attempt_seq; }));
        });
      });
    }

    async function listarJournal(ownerId, envelopeId) {
      uuid(ownerId, "owner_id");
      uuid(envelopeId, "envelope_id");
      const lista = await backend.transacao(["journal"], "readonly", function (ctx) {
        journal.listar(ctx, ownerId, envelopeId, function (eventos) {
          ctx.concluir(eventos.sort(function (a, b) { return a.seq - b.seq; }));
        });
      });
      return lista;
    }

    async function listarQuarentena(ownerId) {
      uuid(ownerId, "owner_id");
      return backend.transacao(["quarantine"], "readonly", function (ctx) {
        ctx.listarPorIndice("quarantine", "by_owner", ownerId, function (lista) {
          ctx.concluir(lista);
        });
      });
    }

    async function reconciliar(ownerId) {
      return reconciliacao.reconciliarLocal({
        backend: backend,
        owner_id: ownerId,
        agora: lerRelogio(),
        verificarResposta: verificarRespostaRegistro
      });
    }

    const SNAPSHOT_SCHEMA = "fiscal-sidecar-v2-backup-v1";
    const SNAPSHOT_VERSION = 1;
    const SNAPSHOT_PREFIX = "fiscal-sidecar-v2-backup-v1\n";
    const CHAVES_SNAPSHOT = Object.freeze([
      "schema", "schema_version", "database", "owner_id",
      "exported_at", "stores", "counts", "integrity_sha256"
    ]);
    const CHAVES_CONTAGEM_SNAPSHOT = Object.freeze([
      "envelopes", "journal", "attempts", "responses", "meta", "quarantine"
    ]);
    const ESTADOS_TENTATIVA_SNAPSHOT = Object.freeze([
      "aberta", "interrompida", "finalizando", "concluida"
    ]);
    const SENSITIVE_SNAPSHOT_KEY = /^(access_token|refresh_token|authorization|password|secret|api_key|apikey|cookie|pdf|base64|binary|blob)$/i;
    const SENSITIVE_SNAPSHOT_VALUE = /%PDF-|JVBERi|data:application\/pdf|Bearer\s+[A-Za-z0-9._-]{12,}/i;

    function exigirObjetoSnapshot(valor, campo) {
      if (!valor || typeof valor !== "object" || Array.isArray(valor) ||
          (Object.getPrototypeOf(valor) !== Object.prototype &&
           Object.getPrototypeOf(valor) !== null)) {
        throw falha("SNAPSHOT_INVALIDO", campo, "objeto simples obrigatorio");
      }
      return valor;
    }

    function chavesExatasSnapshot(valor, esperadas, campo) {
      exigirObjetoSnapshot(valor, campo);
      const recebidas = Object.keys(valor).sort();
      const permitidas = esperadas.slice().sort();
      if (recebidas.length !== permitidas.length ||
          recebidas.some(function (chave, i) { return chave !== permitidas[i]; })) {
        throw falha("SNAPSHOT_INVALIDO", campo, "chaves ausentes ou desconhecidas");
      }
    }

    function examinarSnapshotSensivel(valor, campo, profundidade) {
      if (profundidade > 40) {
        throw falha("SNAPSHOT_INVALIDO", campo, "profundidade excedida");
      }
      if (typeof valor === "string") {
        if (SENSITIVE_SNAPSHOT_VALUE.test(valor)) {
          throw falha("SNAPSHOT_SENSIVEL", campo, "conteudo binario ou credencial detectada");
        }
        return;
      }
      if (valor === null || typeof valor === "number" || typeof valor === "boolean") return;
      if (Array.isArray(valor)) {
        for (let i = 0; i < valor.length; i++) {
          examinarSnapshotSensivel(valor[i], campo + "[" + i + "]", profundidade + 1);
        }
        return;
      }
      exigirObjetoSnapshot(valor, campo);
      for (const chave of Object.keys(valor)) {
        if (SENSITIVE_SNAPSHOT_KEY.test(chave)) {
          throw falha("SNAPSHOT_SENSIVEL", campo + "." + chave, "campo de credencial proibido");
        }
        examinarSnapshotSensivel(valor[chave], campo + "." + chave, profundidade + 1);
      }
    }

    function hashSnapshotBase(snapshot) {
      const base = {};
      for (const chave of CHAVES_SNAPSHOT) {
        if (chave !== "integrity_sha256") base[chave] = snapshot[chave];
      }
      return canonico.sha256Texto(SNAPSHOT_PREFIX + canonico.canonicalJson(base));
    }

    function chavePrimariaSnapshot(loja, registro) {
      const definicao = persistencia.LOJAS[loja];
      if (!definicao || Array.isArray(definicao.keyPath)) {
        throw falha("SNAPSHOT_INVALIDO", "stores." + loja, "keyPath inesperado");
      }
      const chave = registro[definicao.keyPath];
      if (chave === undefined || chave === null || chave === "") {
        throw falha("SNAPSHOT_INVALIDO", "stores." + loja, "chave primaria ausente");
      }
      return String(chave);
    }

    function mesmoJsonCanonico(a, b) {
      return canonico.canonicalJson(a) === canonico.canonicalJson(b);
    }

    function examinarRespostaAninhada(registro) {
      if (typeof registro.response_json !== "string") {
        throw falha("SNAPSHOT_INVALIDO", "responses.response_json", "resposta textual ausente");
      }
      try {
        const valor = JSON.parse(registro.response_json);
        examinarSnapshotSensivel(valor, "responses.response_json", 0);
      } catch (erro) {
        if (erro && erro.codigo) throw erro;
        /* Respostas nao JSON podem representar erros HTTP em texto; o hash
           autenticado do registro continua sendo a autoridade de integridade. */
      }
    }

    async function validarSnapshotV2(ownerId, snapshot) {
      uuid(ownerId, "owner_id");
      chavesExatasSnapshot(snapshot, CHAVES_SNAPSHOT, "snapshot");
      if (snapshot.schema !== SNAPSHOT_SCHEMA ||
          snapshot.schema_version !== SNAPSHOT_VERSION) {
        throw falha("SNAPSHOT_SCHEMA_INVALIDO", "schema", "schema/versao do snapshot nao suportado");
      }
      if (snapshot.database !== persistencia.NOME_BANCO) {
        throw falha("SNAPSHOT_DATABASE_INVALIDO", "database", "snapshot de outro banco");
      }
      if (snapshot.owner_id !== ownerId) {
        throw falha("OWNER_DIVERGENTE", "owner_id", "snapshot pertence a outro owner");
      }
      if (typeof snapshot.exported_at !== "string" ||
          !Number.isFinite(Date.parse(snapshot.exported_at)) ||
          new Date(Date.parse(snapshot.exported_at)).toISOString() !== snapshot.exported_at) {
        throw falha("SNAPSHOT_DATA_INVALIDA", "exported_at", "timestamp ISO canonico obrigatorio");
      }
      chavesExatasSnapshot(snapshot.stores, persistencia.NOMES_LOJAS, "stores");
      chavesExatasSnapshot(snapshot.counts, CHAVES_CONTAGEM_SNAPSHOT, "counts");
      examinarSnapshotSensivel(snapshot.stores, "stores", 0);

      const mapas = {};
      for (const loja of persistencia.NOMES_LOJAS) {
        const registros = snapshot.stores[loja];
        if (!Array.isArray(registros)) {
          throw falha("SNAPSHOT_INVALIDO", "stores." + loja, "array obrigatorio");
        }
        if (snapshot.counts[loja] !== registros.length) {
          throw falha("SNAPSHOT_CONTAGEM_INVALIDA", "counts." + loja, "contagem divergente");
        }
        const mapa = new Map();
        for (const registro of registros) {
          exigirObjetoSnapshot(registro, "stores." + loja);
          if (loja === "meta") {
            const global = registro.key === "schema" || registro.key === "config";
            if (!global && registro.owner_id !== ownerId) {
              throw falha("OWNER_DIVERGENTE", "stores.meta", "metadata de outro owner");
            }
          } else if (registro.owner_id !== ownerId) {
            throw falha("OWNER_DIVERGENTE", "stores." + loja, "registro de outro owner");
          }
          const chave = chavePrimariaSnapshot(loja, registro);
          if (mapa.has(chave)) {
            throw falha("SNAPSHOT_DUPLICADO", "stores." + loja, "chave primaria duplicada");
          }
          mapa.set(chave, registro);
        }
        mapas[loja] = mapa;
      }

      const metaSchema = mapas.meta.get("schema");
      const metaConfig = mapas.meta.get("config");
      if (!metaSchema || metaSchema.contrato !== persistencia.CONTRATO ||
          metaSchema.schema_version !== persistencia.VERSAO_SCHEMA) {
        throw falha("SNAPSHOT_META_INVALIDA", "stores.meta.schema", "metadata de schema invalida");
      }
      if (!metaConfig || metaConfig.auto_send !== false ||
          metaConfig.transmissao_habilitada !== false) {
        throw falha("SNAPSHOT_CONFIG_INVALIDA", "stores.meta.config", "transmissao deve permanecer desabilitada");
      }

      const envelopes = mapas.envelopes;
      const tentativas = mapas.attempts;
      const respostas = mapas.responses;
      const journalPorEnvelope = new Map();
      const tentativasPorEnvelope = new Map();
      const respostasPorEnvelope = new Map();
      const seqGlobal = new Set();

      for (const tentativa of tentativas.values()) {
        if (tentativa.contrato !== CONTRATO_TENTATIVA ||
            !UUID_RE.test(String(tentativa.attempt_id || "")) ||
            tentativa.owner_id !== ownerId ||
            !Number.isSafeInteger(tentativa.attempt_seq) || tentativa.attempt_seq < 1 ||
            !Number.isSafeInteger(tentativa.fencing_token) || tentativa.fencing_token < 1 ||
            ESTADOS_TENTATIVA_SNAPSHOT.indexOf(tentativa.estado) === -1) {
          throw falha("SNAPSHOT_TENTATIVA_INVALIDA", "attempts", "tentativa fora do contrato");
        }
        const env = envelopes.get(tentativa.envelope_id);
        if (!env || env.owner_id !== ownerId ||
            tentativa.client_id !== env.client_id ||
            tentativa.note_version !== env.note_version ||
            tentativa.envelope_hash !== env.envelope_hash) {
          throw falha("SNAPSHOT_TENTATIVA_DIVERGENTE", "attempts", "tentativa sem envelope correspondente");
        }
        const lista = tentativasPorEnvelope.get(env.envelope_id) || [];
        if (lista.some(function (item) { return item.attempt_seq === tentativa.attempt_seq; })) {
          throw falha("SNAPSHOT_TENTATIVA_DUPLICADA", "attempts", "attempt_seq duplicado");
        }
        lista.push(tentativa);
        tentativasPorEnvelope.set(env.envelope_id, lista);
      }

      for (const resposta of respostas.values()) {
        if (resposta.owner_id !== ownerId ||
            resposta.response_id !== resposta.attempt_id ||
            !(await verificarRespostaRegistro(resposta))) {
          throw falha("SNAPSHOT_RESPOSTA_INVALIDA", "responses", "resposta/hash/identidade invalida");
        }
        examinarRespostaAninhada(resposta);
        const tentativa = tentativas.get(resposta.attempt_id);
        if (!tentativa || tentativa.owner_id !== ownerId ||
            tentativa.envelope_id !== resposta.envelope_id ||
            tentativa.attempt_seq !== resposta.attempt_seq ||
            tentativa.fencing_token !== resposta.fencing_token) {
          throw falha("SNAPSHOT_RESPOSTA_DIVERGENTE", "responses", "resposta sem tentativa correspondente");
        }
        if (tentativa.response_id !== resposta.response_id) {
          throw falha("SNAPSHOT_RESPOSTA_DIVERGENTE", "responses", "response_id diverge da tentativa");
        }
        const lista = respostasPorEnvelope.get(resposta.envelope_id) || [];
        lista.push(resposta);
        respostasPorEnvelope.set(resposta.envelope_id, lista);
      }

      for (const evento of mapas.journal.values()) {
        if (evento.owner_id !== ownerId || !envelopes.has(evento.envelope_id)) {
          throw falha("SNAPSHOT_JOURNAL_ORFAO", "journal", "evento sem envelope/owner correspondente");
        }
        if (seqGlobal.has(evento.seq)) {
          throw falha("SNAPSHOT_JOURNAL_DUPLICADO", "journal.seq", "seq global duplicado");
        }
        seqGlobal.add(evento.seq);
        const lista = journalPorEnvelope.get(evento.envelope_id) || [];
        lista.push(evento);
        journalPorEnvelope.set(evento.envelope_id, lista);
      }

      for (const [envelopeId, env] of envelopes) {
        const listaJournal = journalPorEnvelope.get(envelopeId) || [];
        if (listaJournal.length === 0) {
          throw falha("SNAPSHOT_JOURNAL_AUSENTE", "journal", "envelope sem historico");
        }
        const sequencia = journal.validarSequencia(listaJournal);
        if (sequencia.estado_final !== env.estado) {
          throw falha("SNAPSHOT_JOURNAL_DIVERGENTE", "journal", "estado final diverge do envelope");
        }
        await validarEnvelopeConfiavel(
          env,
          respostasPorEnvelope.get(envelopeId) || [],
          tentativasPorEnvelope.get(envelopeId) || []
        );
      }

      for (const quarentena of mapas.quarantine.values()) {
        if (quarentena.contrato !== "fiscal-sidecar-v2-quarantine-v1" ||
            quarentena.owner_id !== ownerId ||
            !UUID_RE.test(String(quarentena.quarantine_id || "")) ||
            !envelopes.has(quarentena.envelope_id)) {
          throw falha("SNAPSHOT_QUARENTENA_INVALIDA", "quarantine", "registro de quarentena invalido");
        }
      }

      for (const meta of snapshot.stores.meta) {
        if (meta.key === "schema" || meta.key === "config") continue;
        if (typeof meta.key !== "string" || !meta.key.startsWith(ownerId) &&
            !meta.key.startsWith("seq:" + ownerId + ":") &&
            !meta.key.startsWith("relogio:" + ownerId)) {
          throw falha("SNAPSHOT_META_INVALIDA", "stores.meta", "chave de metadata nao pertence ao owner");
        }
      }

      const hashAtual = await hashSnapshotBase(snapshot);
      if (typeof snapshot.integrity_sha256 !== "string" ||
          !HASH_RE.test(snapshot.integrity_sha256) ||
          hashAtual !== snapshot.integrity_sha256) {
        throw falha("SNAPSHOT_HASH_DIVERGENTE", "integrity_sha256", "hash do snapshot nao confere");
      }
      return Object.freeze({
        ok: true,
        owner_id: ownerId,
        counts: Object.freeze(Object.assign({}, snapshot.counts))
      });
    }

    async function exportarSnapshot(ownerId) {
      uuid(ownerId, "owner_id");
      const dados = await backend.transacao(
        persistencia.NOMES_LOJAS.slice(),
        "readonly",
        function (ctx) {
          persistencia.coletar(ctx, persistencia.NOMES_LOJAS.map(function (loja) {
            return { op: "listar", loja: loja };
          }), function (listas) {
            const stores = {};
            for (let i = 0; i < persistencia.NOMES_LOJAS.length; i++) {
              const loja = persistencia.NOMES_LOJAS[i];
              stores[loja] = (listas[i] || []).filter(function (registro) {
                if (loja === "meta") {
                  return registro.key === "schema" || registro.key === "config" ||
                    registro.owner_id === ownerId;
                }
                return registro.owner_id === ownerId;
              }).map(function (registro) {
                return JSON.parse(JSON.stringify(registro));
              });
            }
            const agoraIso = lerRelogio();
            if (!stores.meta.some(function (registro) { return registro.key === "schema"; })) {
              stores.meta.push({
                key: "schema",
                contrato: persistencia.CONTRATO,
                schema_version: persistencia.VERSAO_SCHEMA,
                criado_em: agoraIso
              });
            }
            if (!stores.meta.some(function (registro) { return registro.key === "config"; })) {
              stores.meta.push({
                key: "config",
                auto_send: false,
                transmissao_habilitada: false,
                atualizado_em: agoraIso
              });
            }
            for (const loja of persistencia.NOMES_LOJAS) {
              stores[loja].sort(function (a, b) {
                const ka = chavePrimariaSnapshot(loja, a);
                const kb = chavePrimariaSnapshot(loja, b);
                if (loja === "journal") return Number(ka) - Number(kb);
                return ka < kb ? -1 : ka > kb ? 1 : 0;
              });
            }
            ctx.concluir(stores);
          });
        }
      );

      const snapshot = {
        schema: SNAPSHOT_SCHEMA,
        schema_version: SNAPSHOT_VERSION,
        database: persistencia.NOME_BANCO,
        owner_id: ownerId,
        exported_at: lerRelogio(),
        stores: dados,
        counts: {}
      };
      for (const loja of persistencia.NOMES_LOJAS) {
        snapshot.counts[loja] = dados[loja].length;
      }
      snapshot.integrity_sha256 = await hashSnapshotBase(snapshot);
      await validarSnapshotV2(ownerId, snapshot);
      return JSON.parse(JSON.stringify(snapshot));
    }

    async function mesclarSnapshot(ownerId, snapshot) {
      await validarSnapshotV2(ownerId, snapshot);
      const lojas = persistencia.NOMES_LOJAS.slice();
      return backend.transacao(lojas, "readwrite", function (ctx) {
        persistencia.coletar(ctx, lojas.map(function (loja) {
          return { op: "listar", loja: loja };
        }), function (listas) {
          try {
            const existentes = {};
            for (let i = 0; i < lojas.length; i++) {
              const loja = lojas[i];
              existentes[loja] = new Map();
              for (const registro of (listas[i] || [])) {
                existentes[loja].set(chavePrimariaSnapshot(loja, registro), registro);
              }
            }

            const inseridos = {};
            const preservados = {};
            for (const loja of lojas) {
              inseridos[loja] = 0;
              preservados[loja] = 0;
              for (const registro of snapshot.stores[loja]) {
                const chave = chavePrimariaSnapshot(loja, registro);
                const atual = existentes[loja].get(chave);
                if (atual) {
                  if (loja === "meta" && chave === "schema") {
                    if (atual.contrato !== registro.contrato ||
                        atual.schema_version !== registro.schema_version) {
                      throw falha("SNAPSHOT_CONFLITO", "meta.schema", "contrato atual diverge");
                    }
                    preservados[loja]++;
                    continue;
                  }
                  if (loja === "meta" && chave === "config") {
                    if (atual.auto_send !== false || atual.transmissao_habilitada !== false) {
                      throw falha("SNAPSHOT_CONFIG_INVALIDA", "meta.config", "config atual permite transmissao");
                    }
                    preservados[loja]++;
                    continue;
                  }
                  if (!mesmoJsonCanonico(atual, registro)) {
                    throw falha("SNAPSHOT_CONFLITO", "stores." + loja,
                      "chave existente possui conteudo diferente; nada foi mesclado");
                  }
                  preservados[loja]++;
                  continue;
                }
                ctx.inserir(loja, registro);
                inseridos[loja]++;
              }
            }
            ctx.concluir({
              ok: true,
              owner_id: ownerId,
              inseridos: inseridos,
              preservados: preservados,
              modo: "merge-only",
              journal_apend_only: true,
              auto_send: false,
              transmissao_habilitada: false
            });
          } catch (erro) {
            ctx.falhar(erro);
          }
        });
      });
    }
    function fechar() {
      return typeof backend.fechar === "function" ? backend.fechar() : Promise.resolve();
    }

    return Object.freeze({
      contrato: CONTRATO,
      auto_send: AUTO_SEND,
      transmissao_habilitada: TRANSMISSAO_HABILITADA,
      backend_tipo: backend.tipo,
      prepararEnvelope: prepararEnvelope,
      registrarEnvelope: registrarEnvelope,
      lerEnvelope: lerEnvelope,
      abrirParaEnvio: abrirParaEnvio,
      iniciarTentativa: iniciarTentativa,
      lerTentativa: lerTentativa,
      lerResposta: lerResposta,
      registrarResposta: registrarResposta,
      finalizarTentativa: finalizarTentativa,
      classificarTentativa: classificarTentativa,
      cancelarEnvelope: cancelarEnvelope,
      listarEnvelopes: listarEnvelopes,
      listarTentativas: listarTentativas,
      listarJournal: listarJournal,
      listarQuarentena: listarQuarentena,
      reconciliar: reconciliar,
      verificarResposta: verificarRespostaRegistro,
      fechar: fechar,
      exportarSnapshot: exportarSnapshot,
      validarSnapshot: validarSnapshotV2,
      mesclarSnapshot: mesclarSnapshot
    });
  }

  return Object.freeze({
    CONTRATO: CONTRATO,
    CONTRATO_TENTATIVA: CONTRATO_TENTATIVA,
    CONTRATO_RESPOSTA: CONTRATO_RESPOSTA,
    CONTRATO_RESPOSTA_V1: CONTRATO_RESPOSTA_V1,
    CONTRATO_RESPOSTA_V2: CONTRATO_RESPOSTA_V2,
    PROFILE_RESPOSTA: PROFILE_RESPOSTA,
    PROFILE_RESPOSTA_V1: PROFILE_RESPOSTA_V1,
    PROFILE_RESPOSTA_V2: PROFILE_RESPOSTA_V2,
    PREFIXO_RESPOSTA: PREFIXO_RESPOSTA,
    PREFIXO_RESPOSTA_V1: PREFIXO_RESPOSTA_V1,
    PREFIXO_RESPOSTA_V2: PREFIXO_RESPOSTA_V2,
    AUTO_SEND: AUTO_SEND,
    TRANSMISSAO_HABILITADA: TRANSMISSAO_HABILITADA,
    CLASSIFICACOES_RESPOSTA: CLASSIFICACOES_RESPOSTA,
    FiscalSidecarV2Error: FiscalSidecarV2Error,
    classificarRegistroV1: classificarRegistroV1,
    criarSidecarV2: criarSidecarV2
  });
});

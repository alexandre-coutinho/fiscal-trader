/* Reconciliacao local do sidecar v2 e quarentena.
 *
 * Nao existe consulta remota nesta etapa. O resultado da reconciliacao NAO
 * prova ausencia de gravacao no servidor: ele apenas descreve o estado local e
 * encaminha inconsistencias para quarentena. Consultas locais vazias nunca sao
 * tratadas como prova de ausencia remota.
 *
 * Fases:
 *   1. leitura readonly de envelopes/attempts/responses/journal/quarantine;
 *   2. verificacao criptografica FORA de transacao (hash de envelope e de
 *      resposta);
 *   3. plano deterministico;
 *   4. transacao readwrite unica que rereserva o snapshot e aplica tudo
 *      (journal append-only + estado + quarentena). Se qualquer colecao mudou
 *      entre 1 e 4, a transacao aborta com ESTADO_INCONSISTENTE.
 */
(function (root, factory) {
  "use strict";
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FiscalSidecarV2Reconciliacao = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (root) {
  "use strict";

  const moduloNode = typeof module === "object" && module.exports && typeof require === "function";
  const estados = moduloNode ? require("./fiscal-sidecar-v2-estados.js") : (root && root.FiscalSidecarV2Estados);
  const journal = moduloNode ? require("./fiscal-sidecar-v2-journal.js") : (root && root.FiscalSidecarV2Journal);
  const envelopeMod = moduloNode ? require("./fiscal-sidecar-v2-envelope.js") : (root && root.FiscalSidecarV2Envelope);
  const persistencia = moduloNode ? require("./fiscal-sidecar-v2-persistencia.js") : (root && root.FiscalSidecarV2Persistencia);
  const fencing = moduloNode ? require("./fiscal-sidecar-v2-fencing.js") : (root && root.FiscalSidecarV2Fencing);
  const canonico = moduloNode ? require("./fiscal-envelope-canonico.js") : (root && root.FiscalEnvelopeCanonico);

  if (!estados || !journal || !envelopeMod || !persistencia || !fencing || !canonico) {
    throw new Error("Dependencias do sidecar v2 indisponiveis para reconciliacao.");
  }

  const CONTRATO = "fiscal-sidecar-v2-reconciliacao-v1";
  const LOJAS = Object.freeze(["envelopes", "attempts", "responses", "journal", "quarantine", "meta"]);
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  const HASH_RE = /^[0-9a-f]{64}$/;
  const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
  const CONTRATO_RESPOSTA_V1 = "fiscal-sidecar-v2-resposta-v1";
  const CONTRATO_RESPOSTA_V2 = "fiscal-sidecar-v2-resposta-v2";
  const CONTRATO_RESPOSTA = "fiscal-sidecar-v2-resposta-v3";
  const PREFIXO_RESPOSTA_V1 = "fiscal-sidecar-v2-resposta-v1\n";
  const PROFILE_RESPOSTA_V1 = "fiscal-sidecar-v2-resposta-v1";
  const PREFIXO_RESPOSTA_V2 = "fiscal-sidecar-v2-resposta-v2\n";
  const PROFILE_RESPOSTA_V2 = "fiscal-sidecar-v2-resposta-v2";
  const PREFIXO_RESPOSTA = "fiscal-sidecar-v2-resposta-v3\n";
  const PROFILE_RESPOSTA = "fiscal-sidecar-v2-resposta-v3";
  /* Vocabulario fechado de classificacao de resposta. `prova_remota` e o unico
     valor interno reservado a prova; os demais sao resultados locais. */
  const CLASSIFICACOES_RESPOSTA = Object.freeze([
    "remota_confirmada",
    "rejeicao_definitiva",
    "conflito",
    "desconhecida",
    "prova_remota"
  ]);

  const TIPOS_QUARENTENA = Object.freeze([
    "HASH_DIVERGENTE",
    "JOURNAL_AUSENTE",
    "JOURNAL_INCONSISTENTE",
    "SEQUENCIA_DUPLICADA",
    "SEQUENCIA_COM_LACUNA",
    "FINALIZING_SEM_RESPOSTA",
    "RESPOSTA_DIVERGENTE",
    "SYNCED_SEM_PROVA",
    "LEASE_INVALIDA",
    "ESTADO_INVALIDO",
    "ENVELOPE_INCOMPATIVEL",
    "TENTATIVA_SEM_RESPOSTA",
    "TENTATIVA_ORFA",
    "RESPOSTA_ORFA",
    "JOURNAL_ORFAO"
  ]);

  function FiscalSidecarV2ReconciliacaoError(codigo, campo, mensagem, causa) {
    this.name = "FiscalSidecarV2ReconciliacaoError";
    this.codigo = codigo;
    this.campo = campo;
    this.message = mensagem;
    if (causa !== undefined) this.causa = causa;
    if (typeof Error.captureStackTrace === "function") {
      Error.captureStackTrace(this, FiscalSidecarV2ReconciliacaoError);
    }
  }
  FiscalSidecarV2ReconciliacaoError.prototype = Object.create(Error.prototype);
  FiscalSidecarV2ReconciliacaoError.prototype.constructor = FiscalSidecarV2ReconciliacaoError;

  function falha(codigo, campo, mensagem, causa) {
    return new FiscalSidecarV2ReconciliacaoError(codigo, campo, mensagem, causa);
  }

  /* Verificacao criptografica padrao da resposta persistida. A reconciliacao
     NUNCA trata ausencia de verificador como integridade: se o chamador nao
     injetar um verificador, este perfil e aplicado. */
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

  async function verificarRespostaPadrao(resposta) {
    if (!resposta || typeof resposta !== "object" || Array.isArray(resposta)) return false;
    if (typeof resposta.response_json !== "string") return false;
    if (typeof resposta.response_hash !== "string" || !HASH_RE.test(resposta.response_hash)) {
      return false;
    }
    /* Classificacao fora do vocabulario nao e resposta confiavel: a
       reconciliacao nao pode confirma-la nem usa-la para transicionar. */
    if (CLASSIFICACOES_RESPOSTA.indexOf(resposta.classificacao) === -1) return false;
    if (resposta.response_profile === PROFILE_RESPOSTA) {
      if (resposta.contrato !== CONTRATO_RESPOSTA) return false;
      const recalculado = await canonico.sha256Texto(
        PREFIXO_RESPOSTA + canonico.canonicalJson(respostaCanonica(resposta))
      );
      return recalculado === resposta.response_hash;
    }
    if (resposta.response_profile === PROFILE_RESPOSTA_V2) {
      if (resposta.contrato !== CONTRATO_RESPOSTA_V2) return false;
      const v2 = await canonico.sha256Texto(
        PREFIXO_RESPOSTA_V2 + canonico.canonicalJson(respostaCanonicaV2(resposta))
      );
      return v2 === resposta.response_hash;
    }
    if (resposta.response_profile === PROFILE_RESPOSTA_V1) {
      if (resposta.contrato !== CONTRATO_RESPOSTA_V1) return false;
      const legado = await canonico.sha256Texto(PREFIXO_RESPOSTA_V1 + resposta.response_json);
      return legado === resposta.response_hash;
    }
    return false;
  }

  function bytesUtf8(texto) {
    const Encoder = (root && root.TextEncoder) ||
      (typeof TextEncoder !== "undefined" ? TextEncoder : null);
    if (typeof Encoder !== "function") {
      let total = 0;
      for (let i = 0; i < texto.length; i++) {
        const c = texto.charCodeAt(i);
        if (c < 0x80) total += 1;
        else if (c < 0x800) total += 2;
        else if (c >= 0xD800 && c <= 0xDBFF) { total += 4; i++; }
        else total += 3;
      }
      return total;
    }
    return new Encoder().encode(texto).length;
  }

  /* Watermark de relogio: se a chave existe, precisa ser um ISO canonico do
     mesmo owner. Corrupcao falha fechado em vez de desligar a protecao
     anti-rollback. */
  function lerWatermark(registro, ownerId) {
    if (!registro) return null;
    if (typeof registro !== "object" || Array.isArray(registro)) {
      throw falha("RELOGIO_INVALIDO", "relogio", "watermark de relogio invalido");
    }
    if (registro.owner_id !== undefined && registro.owner_id !== ownerId) {
      throw falha("RELOGIO_INVALIDO", "relogio", "watermark pertence a outro owner");
    }
    const valor = registro.ultimo_instante_observado;
    if (valor === undefined || valor === null) return null;
    if (typeof valor !== "string" || !ISO_RE.test(valor) ||
        !Number.isFinite(Date.parse(valor)) ||
        new Date(Date.parse(valor)).toISOString() !== valor) {
      throw falha("RELOGIO_INVALIDO", "relogio", "watermark deve ser timestamp ISO canonico");
    }
    return valor;
  }

  function ordenarPor(campo) {
    return function (a, b) {
      const va = a[campo];
      const vb = b[campo];
      if (va < vb) return -1;
      if (va > vb) return 1;
      return 0;
    };
  }

  /* Fingerprint estavel: ordem de chaves normalizada, tipos que JSON nao
     cobre (BigInt, ciclos, Date, bytes) representados explicitamente. O
     fallback constante antigo podia considerar iguais dois registros
     nao-serializaveis distintos e mascarar mudanca concorrente. */
  function serializarFingerprint(valor) {
    const vistos = new Set();
    function escrever(v, profundidade) {
      if (v === null) return "null";
      const tipo = typeof v;
      if (tipo === "string") return JSON.stringify(v);
      if (tipo === "number") {
        if (Number.isNaN(v)) return "number:NaN";
        if (!Number.isFinite(v)) return v > 0 ? "number:Infinity" : "number:-Infinity";
        return "number:" + String(v);
      }
      if (tipo === "boolean") return v ? "true" : "false";
      if (tipo === "undefined") return "undefined";
      if (tipo === "bigint") return "bigint:" + v.toString();
      if (tipo === "function" || tipo === "symbol") return tipo;
      if (profundidade > 24) return "[limite-profundidade]";
      if (vistos.has(v)) return "[ciclo]";
      const etiqueta = Object.prototype.toString.call(v);
      if (etiqueta === "[object Date]") {
        return "date:" + (Number.isFinite(v.getTime()) ? v.toISOString() : "invalid");
      }
      if (etiqueta === "[object ArrayBuffer]" || ArrayBuffer.isView(v)) {
        const bytes = etiqueta === "[object ArrayBuffer]"
          ? new Uint8Array(v)
          : new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
        return "bytes:" + Array.prototype.join.call(bytes, ",");
      }
      vistos.add(v);
      let saida;
      try {
        if (Array.isArray(v)) {
          saida = "[" + v.map(function (item) {
            return escrever(item, profundidade + 1);
          }).join(",") + "]";
        } else {
          const chaves = Object.keys(v).sort();
          saida = "{" + chaves.map(function (chave) {
            return JSON.stringify(chave) + ":" + escrever(v[chave], profundidade + 1);
          }).join(",") + "}";
        }
      } finally {
        vistos.delete(v);
      }
      return saida;
    }
    try {
      return escrever(valor, 0);
    } catch (_) {
      return "[registro-nao-serializavel]";
    }
  }

  function fingerprint(colecoes) {
    const saida = {};
    const chaves = Object.keys(colecoes);
    for (let i = 0; i < chaves.length; i++) {
      const lista = colecoes[chaves[i]].slice();
      const serializados = lista.map(serializarFingerprint);
      serializados.sort();
      saida[chaves[i]] = JSON.stringify(serializados);
    }
    return JSON.stringify(saida);
  }

  function coletarTudo(ctx, ownerId, cb) {
    persistencia.coletar(ctx, [
      { op: "listarPorIndice", loja: "envelopes", indice: "by_owner", chave: ownerId },
      { op: "listarPorIndice", loja: "attempts", indice: "by_owner", chave: ownerId },
      { op: "listarPorIndice", loja: "responses", indice: "by_owner", chave: ownerId },
      { op: "listarPorIndice", loja: "journal", indice: "by_owner", chave: ownerId },
      { op: "listarPorIndice", loja: "quarantine", indice: "by_owner", chave: ownerId },
      { op: "obter", loja: "meta", chave: "schema" },
      { op: "obter", loja: "meta", chave: "relogio:" + ownerId }
    ], function (r) {
      cb({
        envelopes: r[0] || [],
        attempts: r[1] || [],
        responses: r[2] || [],
        journal: r[3] || [],
        quarantine: r[4] || [],
        meta: r[5] || null,
        relogio: r[6] || null
      });
    });
  }

  async function prepararEvidencias(snapshot) {
    const mapa = new Map();
    for (let i = 0; i < snapshot.envelopes.length; i++) {
      const env = snapshot.envelopes[i];
      const texto = typeof env.envelope_json === "string" ? env.envelope_json : "";
      mapa.set("env:" + env.envelope_id, Object.freeze({
        hash_conteudo: await canonico.sha256Texto(texto),
        tamanho_bytes: bytesUtf8(texto)
      }));
    }
    async function registrarRegistro(chave, registro) {
      let texto;
      try {
        texto = canonico.canonicalJson(registro);
      } catch (erro) {
        /* Registro fora do dominio JSON: nao aborta a reconciliacao inteira.
           A quarentena recebe um marcador deterministico e o registro segue
           sendo referenciado por hash. */
        const marcador = "[registro nao canonico: " +
          (erro && erro.codigo ? erro.codigo : "INVALIDO") + "]";
        mapa.set(chave, Object.freeze({
          hash_conteudo: await canonico.sha256Texto(marcador),
          tamanho_bytes: bytesUtf8(marcador),
          nao_canonico: true
        }));
        return;
      }
      mapa.set(chave, Object.freeze({
        hash_conteudo: await canonico.sha256Texto(texto),
        tamanho_bytes: bytesUtf8(texto)
      }));
    }
    /* Registra evidencia de TODO registro relacionado, inclusive os que podem
       ser classificados como orfaos: o plano de quarentena precisa do hash do
       conteudo para qualquer referencia (att:/resp:/jour:). */
    for (let i = 0; i < snapshot.attempts.length; i++) {
      const a = snapshot.attempts[i];
      await registrarRegistro("att:" + a.attempt_id, a);
    }
    for (let i = 0; i < snapshot.responses.length; i++) {
      const r = snapshot.responses[i];
      await registrarRegistro("resp:" + r.response_id, r);
    }
    for (let i = 0; i < snapshot.journal.length; i++) {
      const j = snapshot.journal[i];
      await registrarRegistro("jour:" + j.seq, j);
    }
    return mapa;
  }

  function criarQuarentena(entrada) {
    return Object.freeze({
      quarantine_id: "q:" + entrada.tipo + ":" +
        (entrada.referencia || entrada.envelope_id),
      contrato: "fiscal-sidecar-v2-quarantine-v1",
      owner_id: entrada.owner_id,
      envelope_id: entrada.envelope_id || null,
      referencia: entrada.referencia || null,
      tipo: entrada.tipo,
      motivo: entrada.motivo,
      status: entrada.status || "aberto",
      hash_conteudo: entrada.evidencia.hash_conteudo,
      hash_conteudo_perfil: "sha256-texto-utf8",
      tamanho_bytes: entrada.evidencia.tamanho_bytes,
      origem: "reconciliacao_local",
      criado_em: entrada.agora,
      ultima_deteccao_em: entrada.agora,
      ocorrencias: 1,
      analise: null
    });
  }

  function ultimaTentativa(tentativas) {
    if (!tentativas.length) return null;
    const ordenadas = tentativas.slice().sort(ordenarPor("attempt_seq"));
    return ordenadas[ordenadas.length - 1];
  }

  function respostaDaTentativa(respostas, tentativa) {
    if (!tentativa) return null;
    for (let i = 0; i < respostas.length; i++) {
      if (respostas[i].attempt_id === tentativa.attempt_id) return respostas[i];
    }
    return null;
  }

  /* Verifica se existe prova remota persistida para um envelope `synced`.
     Sem store de prova nesta etapa, a unica forma valida e uma resposta
     confirmada com classificacao `prova_remota` e vinculos completos. */
  function provaPersistida(envelope, respostas, respostasOk, tentativas) {
    const lista = Array.isArray(respostas) ? respostas : [];
    const tentativasLista = Array.isArray(tentativas) ? tentativas : [];
    for (let i = 0; i < lista.length; i++) {
      const r = lista[i];
      if (r.response_profile !== PROFILE_RESPOSTA || r.contrato !== CONTRATO_RESPOSTA) continue;
      if (r.classificacao !== "prova_remota" || !r.confirmada_em) continue;
      const verificacao = respostasOk && respostasOk.get(r.response_id);
      if (!verificacao || verificacao.ok !== true) continue;
      const p = r.prova_remota;
      if (!p || p.prova_persistida !== true) continue;
      try {
        estados.validarProvaRemota(p, envelope);
      } catch (_) {
        continue;
      }
      if (p.response_id !== r.response_id || r.attempt_id !== r.response_id) continue;
      if (p.owner_id !== envelope.owner_id ||
          p.envelope_id !== envelope.envelope_id ||
          p.client_id !== envelope.client_id) continue;
      let tentativa = null;
      for (let j = 0; j < tentativasLista.length; j++) {
        const t = tentativasLista[j];
        if (t.attempt_id === r.attempt_id &&
            t.owner_id === envelope.owner_id &&
            t.envelope_id === envelope.envelope_id) {
          tentativa = t;
          break;
        }
      }
      if (!tentativa) continue;
      if (tentativa.attempt_seq !== r.attempt_seq ||
          tentativa.fencing_token !== r.fencing_token) continue;
      if (tentativa.client_id !== envelope.client_id ||
          tentativa.envelope_hash !== envelope.envelope_hash ||
          tentativa.note_version !== envelope.note_version) continue;
      if (tentativa.response_id && tentativa.response_id !== r.response_id) continue;
      if (tentativa.estado !== "finalizando" && tentativa.estado !== "concluida") continue;
      return r;
    }
    return null;
  }

  function tentarTransicao(envelope, destino, contexto) {
    try {
      return estados.validarTransicao(envelope, destino, contexto);
    } catch (_) {
      return null;
    }
  }

  function coberturaJournal(item, watermark) {
    const eventos = item.journal;
    const limite = Number.isSafeInteger(watermark) ? watermark : null;
    function anteriorAoLimite(tentativa) {
      return limite !== null && tentativa &&
        Number.isSafeInteger(tentativa.attempt_seq) &&
        tentativa.attempt_seq <= limite;
    }
    function tentativaDe(attemptId) {
      for (let i = 0; i < item.tentativas.length; i++) {
        if (item.tentativas[i].attempt_id === attemptId) return item.tentativas[i];
      }
      return null;
    }
    function tem(tipo, predicado) {
      return eventos.some(function (e) {
        return e.tipo === tipo && predicado(e);
      });
    }
    for (let i = 0; i < item.tentativas.length; i++) {
      const t = item.tentativas[i];
      if (anteriorAoLimite(t)) continue;
      if (!tem("tentativa_iniciada", function (e) {
        return e.attempt_id === t.attempt_id &&
          e.attempt_seq === t.attempt_seq &&
          e.fencing_token === t.fencing_token;
      })) {
        return "tentativa_iniciada ausente: " + t.attempt_id;
      }
    }
    for (let i = 0; i < item.respostas.length; i++) {
      const r = item.respostas[i];
      if (anteriorAoLimite(tentativaDe(r.attempt_id))) continue;
      if (!tem("resposta_persistida", function (e) {
        return e.response_id === r.response_id &&
          e.attempt_id === r.attempt_id &&
          e.attempt_seq === r.attempt_seq &&
          e.fencing_token === r.fencing_token;
      })) {
        return "resposta_persistida ausente: " + r.response_id;
      }
      if (r.confirmada_em && !tem("resposta_confirmada", function (e) {
        return e.response_id === r.response_id &&
          e.attempt_id === r.attempt_id &&
          e.attempt_seq === r.attempt_seq &&
          e.fencing_token === r.fencing_token;
      })) {
        return "resposta_confirmada ausente: " + r.response_id;
      }
    }
    for (let i = 0; i < item.tentativas.length; i++) {
      const t = item.tentativas[i];
      if (anteriorAoLimite(t)) continue;
      if (t.estado === "concluida" && !tem("tentativa_classificada", function (e) {
        return e.attempt_id === t.attempt_id &&
          e.attempt_seq === t.attempt_seq &&
          e.fencing_token === t.fencing_token;
      })) {
        return "tentativa_classificada ausente: " + t.attempt_id;
      }
    }
    return null;
  }

  function planejar(entrada) {
    const acoes = [];
    const resumoEnvelopes = [];
    const quarentenados = [];
    const eventosQuarentena = new Set();
    const snapshot = entrada.snapshot;
    const verificacoes = entrada.verificacoes;
    const respostasOk = entrada.respostasOk;
    const evidencias = entrada.evidencias;
    const agora = entrada.agora;
    /* Timestamp civil e informativo; a lease usa o instante logico (maior
       horario civil ja observado) para nao ressuscitar lease com rollback. */
    const agoraLogico = typeof entrada.agora_logico === "string"
      ? entrada.agora_logico
      : agora;
    const owner = entrada.owner_id;
    const estadoPlanejado = new Map();

    const porEnvelope = new Map();
    snapshot.envelopes.forEach(function (env) {
      estadoPlanejado.set(env.envelope_id, env.estado);
      porEnvelope.set(env.envelope_id, {
        envelope: env,
        tentativas: [],
        respostas: [],
        journal: []
      });
    });
    snapshot.attempts.forEach(function (a) {
      const alvo = porEnvelope.get(a.envelope_id);
      if (alvo) alvo.tentativas.push(a);
    });
    snapshot.responses.forEach(function (r) {
      const alvo = porEnvelope.get(r.envelope_id);
      if (alvo) alvo.respostas.push(r);
    });
    snapshot.journal.forEach(function (j) {
      const alvo = porEnvelope.get(j.envelope_id);
      if (alvo) alvo.journal.push(j);
    });

    function quarentenar(tipo, envelopeId, referencia, motivo, status, semEvento) {
      const chave = envelopeId ? "env:" + envelopeId : referencia;
      const evidencia = evidencias.get(chave);
      if (!evidencia) return;
      const registro = criarQuarentena({
        owner_id: owner,
        envelope_id: envelopeId,
        referencia: referencia,
        tipo: tipo,
        motivo: motivo,
        status: status,
        evidencia: evidencia,
        agora: agora
      });
      const existente = snapshot.quarantine.some(function (q) {
        return q.quarantine_id === registro.quarantine_id;
      });
      if (quarentenados.indexOf(registro.quarantine_id) === -1) {
        acoes.push({ tipo: "quarentena", registro: registro });
        quarentenados.push(registro.quarantine_id);
      }
      if (envelopeId && !semEvento && !existente && !eventosQuarentena.has(registro.quarantine_id)) {
        eventosQuarentena.add(registro.quarantine_id);
        acoes.push({
          tipo: "evento",
          envelope_id: envelopeId,
          evento: {
            tipo: "quarentena",
            motivo: tipo,
            contexto: {
              quarantine_id: registro.quarantine_id,
              tipo_quarentena: tipo
            }
          }
        });
      }
    }

    function transicionar(env, destino, contexto, detalhe) {
      const atual = estadoPlanejado.get(env.envelope_id);
      if (destino === atual) return false;
      const descritor = tentarTransicao(Object.assign({}, env, { estado: atual }), destino, contexto);
      if (!descritor) return false;
      estadoPlanejado.set(env.envelope_id, destino);
      acoes.push({
        tipo: "transicao",
        envelope_id: env.envelope_id,
        destino: destino,
        contexto: contexto,
        detalhe: detalhe || null
      });
      resumoEnvelopes.push({
        envelope_id: env.envelope_id,
        estado_anterior: atual,
        estado_novo: destino,
        motivo: contexto.motivo || null
      });
      return true;
    }

    const ids = Array.from(porEnvelope.keys()).sort();
    for (let i = 0; i < ids.length; i++) {
      const item = porEnvelope.get(ids[i]);
      const env = item.envelope;
      const ev = verificacoes.get(env.envelope_id) || { ok: false, codigo: "ENVELOPE_INVALIDO" };

      if (item.journal.length === 0 && estados.estadoValido(env.estado)) {
        /* Journal totalmente ausente: ancora primeiro, inclusive antes de uma
           eventual divergencia de hash, para nao criar journal sem origem.
           A fronteira `attempt_seq_ate` torna a dispensa de cobertura
           independente de timestamp civil: tentativas com seq ate a fronteira
           sao anteriores a reconstrucao; as seguintes exigem evento. */
        let attemptSeqAte = 0;
        item.tentativas.forEach(function (t) {
          if (Number.isSafeInteger(t.attempt_seq) && t.attempt_seq > attemptSeqAte) {
            attemptSeqAte = t.attempt_seq;
          }
        });
        acoes.push({
          tipo: "evento",
          envelope_id: env.envelope_id,
          evento: {
            tipo: "recuperacao",
            motivo: "JOURNAL_AUSENTE",
            estado_anterior: env.estado,
            estado_novo: env.estado,
            contexto: { journal_reconstruido: true, attempt_seq_ate: attemptSeqAte }
          }
        });
        quarentenar(
          "JOURNAL_AUSENTE",
          env.envelope_id,
          null,
          "envelope sem evento de journal",
          "aberto"
        );
      }

      if (!ev.ok) {
        const tipoEnvelope = ev.codigo === "ESTADO_INVALIDO" ? "ESTADO_INVALIDO" : "HASH_DIVERGENTE";
        const qid = "q:" + tipoEnvelope + ":" + env.envelope_id;
        const existente = snapshot.quarantine.some(function (q) {
          return q.quarantine_id === qid;
        });
        const estadoValido = estados.estadoValido(env.estado);
        quarentenar(
          tipoEnvelope,
          env.envelope_id,
          null,
          (tipoEnvelope === "ESTADO_INVALIDO"
            ? "estado do envelope invalido (" + ev.codigo + ")"
            : "hash do envelope nao confere (" + ev.codigo + ")"),
          "bloqueado",
          !estadoValido
        );
        if (!existente && estadoValido && tipoEnvelope === "HASH_DIVERGENTE") {
          acoes.push({
            tipo: "evento",
            envelope_id: env.envelope_id,
            evento: {
              tipo: "divergencia_hash",
              motivo: "HASH_DIVERGENTE",
              contexto: { codigo: String(ev.codigo) }
            }
          });
        }
        if (estadoValido) {
          /* A saida de `synced` so aceita SYNC_SEM_PROVA; um hash divergente ali
             tambem e ausencia de prova valida e NAO pode manter o selo synced. */
          const motivoHash = estadoPlanejado.get(env.envelope_id) === "synced"
            ? "SYNC_SEM_PROVA"
            : "HASH_DIVERGENTE";
          transicionar(env, "conflict", { motivo: motivoHash }, "envelope invalido");
        }
        continue;
      }

      let journalBloqueado = false;
      if (item.journal.length > 0) {
        let sequencia = null;
        try {
          sequencia = journal.validarSequencia(item.journal);
        } catch (erro) {
          quarentenar(
            "JOURNAL_INCONSISTENTE",
            env.envelope_id,
            null,
            "journal fora de ordem: " + (erro.message || "inconsistente"),
            "aberto"
          );
          journalBloqueado = true;
        }
        if (sequencia && sequencia.estado_final !== env.estado) {
          /* Perda parcial/adulteracao: o historico reconstrói um estado
             diferente do envelope. Nao planejar transicoes a partir do estado
             do envelope e nao reancorar automaticamente. */
          quarentenar(
            "JOURNAL_INCONSISTENTE",
            env.envelope_id,
            null,
            "estado final do journal diverge do envelope: " +
              sequencia.estado_final + " != " + env.estado,
            "aberto"
          );
          journalBloqueado = true;
        }
      }
      const ancoragem = item.journal.filter(function (e) {
        return e.tipo === "recuperacao" && e.contexto &&
          e.contexto.journal_reconstruido === true;
      })[0];
      /* Ancora nova traz a fronteira logica `attempt_seq_ate`. Ela NAO desliga
         a cobertura: apenas dispensa as tentativas anteriores a reconstrucao.
         Ancoras legadas sem a fronteira mantem a compatibilidade da
         A2.57.6.14 (cobertura dispensada), documentada em §R.2. */
      const watermarkAncora = ancoragem && ancoragem.contexto &&
        Number.isSafeInteger(ancoragem.contexto.attempt_seq_ate)
        ? ancoragem.contexto.attempt_seq_ate
        : null;
      const ancoraLegada = !!ancoragem && watermarkAncora === null;
      if (!journalBloqueado && !ancoraLegada && item.journal.length > 0 &&
          (env.estado === "sending" || env.estado === "finalizing" ||
           env.estado === "reconciling" || env.estado === "synced")) {
        const falta = coberturaJournal(item, watermarkAncora);
        if (falta) {
          quarentenar(
            "JOURNAL_INCONSISTENTE",
            env.envelope_id,
            null,
            "journal sem cobertura: " + falta,
            "aberto"
          );
          journalBloqueado = true;
        }
      }
      if (journalBloqueado && env.estado === "synced" &&
          !provaPersistida(env, item.respostas, respostasOk, item.tentativas)) {
        quarentenar(
          "SYNCED_SEM_PROVA",
          env.envelope_id,
          null,
          "synced sem prova com journal bloqueado",
          "bloqueado"
        );
        transicionar(env, "conflict", { motivo: "SYNC_SEM_PROVA" }, "synced sem prova");
      }
      if (journalBloqueado) continue;

      const ordenadas = item.tentativas.slice().sort(ordenarPor("attempt_seq"));
      const vistos = new Set();
      let lacuna = false;
      for (let j = 0; j < ordenadas.length; j++) {
        const t = ordenadas[j];
        if (vistos.has(t.attempt_seq)) {
          quarentenar(
            "SEQUENCIA_DUPLICADA",
            env.envelope_id,
            "att:" + t.attempt_id,
            "attempt_seq duplicado",
            "aberto"
          );
        }
        vistos.add(t.attempt_seq);
        if (j > 0 && t.attempt_seq !== ordenadas[j - 1].attempt_seq + 1) lacuna = true;
        if (t.attempt_seq !== j + 1 && j === 0) lacuna = true;
        if (t.estado === "concluida" && !respostaDaTentativa(item.respostas, t)) {
          quarentenar(
            "TENTATIVA_SEM_RESPOSTA",
            env.envelope_id,
            "att:" + t.attempt_id,
            "tentativa concluida sem resposta persistida",
            "aberto"
          );
        }
      }
      if (lacuna) {
        quarentenar(
          "SEQUENCIA_COM_LACUNA",
          env.envelope_id,
          null,
          "attempt_seq com lacuna",
          "aberto"
        );
      }
      if (vistos.size !== item.tentativas.length) {
        transicionar(env, "conflict", { motivo: "SEQUENCIA_INCONSISTENTE" }, "sequencia duplicada");
      }

      const estadoAtual = estadoPlanejado.get(env.envelope_id);

      if (estadoAtual === "sending") {
        const tentativa = ultimaTentativa(item.tentativas);
        const resposta = respostaDaTentativa(item.respostas, tentativa);
        const verificacaoResposta = resposta ? respostasOk.get(resposta.response_id) : null;
        if (resposta && verificacaoResposta && verificacaoResposta.ok) {
          acoes.push({
            tipo: "confirmar_resposta",
            response_id: resposta.response_id,
            attempt_id: tentativa.attempt_id,
            agora: agora
          });
          transicionar(
            env,
            "finalizing",
            { response_id: resposta.response_id },
            "recuperacao de resposta persistida"
          );
          acoes.push({
            tipo: "evento",
            envelope_id: env.envelope_id,
            evento: {
              tipo: "recuperacao",
              motivo: "RESPOSTA_RECUPERADA",
              attempt_id: tentativa.attempt_id,
              attempt_seq: tentativa.attempt_seq,
              response_id: resposta.response_id,
              contexto: { resposta_recuperada: true }
            }
          });
        } else if (resposta && verificacaoResposta && !verificacaoResposta.ok) {
          quarentenar(
            "RESPOSTA_DIVERGENTE",
            env.envelope_id,
            "resp:" + resposta.response_id,
            "hash da resposta nao confere",
            "bloqueado"
          );
          transicionar(env, "conflict", { motivo: "RESPOSTA_DIVERGENTE" }, "resposta divergente");
        } else if (!tentativa) {
          /* Sem tentativa registrada nao existe lease a respeitar; o envio
             ficou sem lastro local e nao pode ser tratado como sucesso. */
          transicionar(
            env,
            "indeterminate",
            { motivo: "SEM_RESPOSTA_PERSISTIDA" },
            "sending sem tentativa"
          );
        } else {
          /* Lease vigente = tentativa em voo. A reconciliacao NAO pode matar
             uma tentativa legitima: apenas o abandono comprovado (lease
             expirada) permite interromper e ir para indeterminate. A lease e
             revalidada internamente; expiracao adulterada nao vale. */
          let expirou = false;
          let leaseInvalida = false;
          let leaseFutura = false;
          try {
            fencing.validarLeaseInterna(tentativa.lease);
            leaseFutura = fencing.leaseNoFuturo(
              tentativa.lease,
              { agora: function () { return agora; } }
            );
            expirou = fencing.expirou(tentativa.lease, { agora: function () { return agoraLogico; } });
          } catch (_) {
            leaseInvalida = true;
            expirou = false;
          }
          if (leaseInvalida) {
            quarentenar(
              "LEASE_INVALIDA",
              env.envelope_id,
              "att:" + tentativa.attempt_id,
              "lease local inconsistente",
              "aberto"
            );
          } else if (leaseFutura) {
            /* Salto grande para o futuro seguido de retrocesso: a lease foi
               adquirida num instante civil inalcancavel. Tratar como expirada
               evita envelope travado ate o relogio alcancar o watermark. */
            quarentenar(
              "LEASE_INVALIDA",
              env.envelope_id,
              "att:" + tentativa.attempt_id,
              "lease adquirida no futuro; tratada como expirada",
              "aberto"
            );
            expirou = true;
          }
          if (expirou) {
            acoes.push({
              tipo: "interromper_tentativa",
              attempt_id: tentativa.attempt_id,
              motivo: "LEASE_EXPIRADA",
              agora: agora
            });
            acoes.push({
              tipo: "evento",
              envelope_id: env.envelope_id,
              evento: {
                tipo: "lease_expirada",
                motivo: "LEASE_EXPIRADA",
                attempt_id: tentativa.attempt_id,
                attempt_seq: tentativa.attempt_seq,
                fencing_token: tentativa.fencing_token,
                contexto: { sem_resposta: true, lease_futura: leaseFutura }
              }
            });
            transicionar(
              env,
              "indeterminate",
              { motivo: "LEASE_EXPIRADA" },
              "sending abandonado"
            );
          }
        }
      } else if (estadoAtual === "finalizing") {
        const tentativa = ultimaTentativa(item.tentativas);
        const resposta = respostaDaTentativa(item.respostas, tentativa);
        if (!resposta) {
          quarentenar(
            "FINALIZING_SEM_RESPOSTA",
            env.envelope_id,
            null,
            "finalizing sem resposta persistida",
            "bloqueado"
          );
          transicionar(env, "indeterminate", { motivo: "RESPOSTA_AUSENTE" }, "resposta ausente");
        } else {
          const verificacao = respostasOk.get(resposta.response_id);
          if (verificacao && !verificacao.ok) {
            quarentenar(
              "RESPOSTA_DIVERGENTE",
              env.envelope_id,
              "resp:" + resposta.response_id,
              "hash da resposta nao confere",
              "bloqueado"
            );
            transicionar(env, "conflict", { motivo: "RESPOSTA_DIVERGENTE" }, "resposta divergente");
          }
        }
      } else if (estadoAtual === "synced") {
        if (!provaPersistida(env, item.respostas, respostasOk, item.tentativas)) {
          quarentenar(
            "SYNCED_SEM_PROVA",
            env.envelope_id,
            null,
            "synced sem prova remota persistida",
            "bloqueado"
          );
          transicionar(env, "conflict", { motivo: "SYNC_SEM_PROVA" }, "synced sem prova");
        }
      }
    }

    /* Orfaos: registros sem envelope correspondente. */
    snapshot.attempts.forEach(function (a) {
      if (!porEnvelope.has(a.envelope_id)) {
        quarentenar(
          "TENTATIVA_ORFA",
          null,
          "att:" + a.attempt_id,
          "tentativa sem envelope",
          "aberto"
        );
      }
    });
    snapshot.responses.forEach(function (r) {
      const temEnvelope = porEnvelope.has(r.envelope_id);
      const temTentativa = snapshot.attempts.some(function (a) { return a.attempt_id === r.attempt_id; });
      if (!temEnvelope || !temTentativa) {
        quarentenar(
          "RESPOSTA_ORFA",
          null,
          "resp:" + r.response_id,
          "resposta sem tentativa/envelope",
          "aberto"
        );
      }
    });
    snapshot.journal.forEach(function (j) {
      if (!porEnvelope.has(j.envelope_id)) {
        quarentenar(
          "JOURNAL_ORFAO",
          null,
          "jour:" + j.seq,
          "evento de journal sem envelope",
          "aberto"
        );
      }
    });

    return { acoes: acoes, resumoEnvelopes: resumoEnvelopes, quarentenados: quarentenados };
  }

  function aplicarPlano(ctx, plano, atual, agora) {
    const ownerId = atual.owner_id;
    const envelopes = new Map();
    atual.envelopes.forEach(function (env) { envelopes.set(env.envelope_id, env); });
    const quarentenas = new Map();
    atual.quarantine.forEach(function (q) { quarentenas.set(q.quarantine_id, q); });
    const tentativas = new Map();
    atual.attempts.forEach(function (a) { tentativas.set(a.attempt_id, a); });
    const respostas = new Map();
    atual.responses.forEach(function (r) { respostas.set(r.response_id, r); });

    function anexar(envelopeId, entrada) {
      const evento = journal.criarEvento({
        owner_id: ownerId,
        envelope_id: envelopeId,
        tipo: entrada.tipo,
        estado_anterior: entrada.estado_anterior,
        estado_novo: entrada.estado_novo,
        motivo: entrada.motivo,
        attempt_id: entrada.attempt_id,
        attempt_seq: entrada.attempt_seq,
        response_id: entrada.response_id,
        fencing_token: entrada.fencing_token,
        contexto: entrada.contexto,
        registrado_em: agora
      });
      journal.anexar(ctx, evento);
    }

    for (let i = 0; i < plano.acoes.length; i++) {
      const acao = plano.acoes[i];
      if (acao.tipo === "quarentena") {
        const existente = quarentenas.get(acao.registro.quarantine_id);
        const registro = existente
          ? Object.assign({}, acao.registro, {
            criado_em: existente.criado_em,
            ocorrencias: (existente.ocorrencias || 1) + 1,
            analise: existente.analise
          })
          : acao.registro;
        quarentenas.set(registro.quarantine_id, registro);
        ctx.gravar("quarantine", registro);
      } else if (acao.tipo === "evento") {
        anexar(acao.envelope_id, acao.evento);
      } else if (acao.tipo === "transicao") {
        const env = envelopes.get(acao.envelope_id);
        if (!env) continue;
        const descritor = estados.validarTransicao(env, acao.destino, acao.contexto);
        const atualizado = Object.assign({}, env, { estado: descritor.para });
        envelopes.set(env.envelope_id, atualizado);
        ctx.gravar("envelopes", atualizado);
        anexar(env.envelope_id, {
          tipo: "transicao",
          estado_anterior: descritor.de,
          estado_novo: descritor.para,
          motivo: descritor.motivo,
          attempt_id: descritor.attempt_id,
          response_id: descritor.response_id,
          contexto: acao.detalhe ? { detalhe: acao.detalhe } : {}
        });
      } else if (acao.tipo === "confirmar_resposta") {
        const resposta = respostas.get(acao.response_id);
        if (!resposta) continue;
        const tentativa = tentativas.get(acao.attempt_id);
        if (!resposta.confirmada_em) {
          const atualizada = Object.assign({}, resposta, { confirmada_em: acao.agora });
          respostas.set(atualizada.response_id, atualizada);
          ctx.gravar("responses", atualizada);
          anexar(resposta.envelope_id, {
            tipo: "resposta_confirmada",
            estado_anterior: "sending",
            estado_novo: "sending",
            attempt_id: acao.attempt_id,
            attempt_seq: tentativa ? tentativa.attempt_seq : null,
            response_id: resposta.response_id,
            fencing_token: tentativa ? tentativa.fencing_token : null,
            contexto: { confirmada_em: acao.agora, recuperada: true }
          });
        }
        /* A retomada precisa deixar a tentativa em `finalizando`; sem isso a
           classificacao posterior recusaria o registro e o envelope ficaria
           preso em finalizing para sempre. */
        if (tentativa && tentativa.estado === "aberta") {
          const tentativaFinal = Object.assign({}, tentativa, {
            estado: "finalizando",
            response_id: resposta.response_id
          });
          tentativas.set(tentativaFinal.attempt_id, tentativaFinal);
          ctx.gravar("attempts", tentativaFinal);
        }
      } else if (acao.tipo === "interromper_tentativa") {
        const tentativa = tentativas.get(acao.attempt_id);
        if (!tentativa) continue;
        if (tentativa.estado === "aberta") {
          const atualizada = Object.assign({}, tentativa, {
            estado: "interrompida",
            resultado: "indeterminado",
            motivo: acao.motivo,
            fim_em: acao.agora
          });
          tentativas.set(atualizada.attempt_id, atualizada);
          ctx.gravar("attempts", atualizada);
        }
      }
    }
  }

  async function reconciliarLocal(entrada) {
    if (!entrada || typeof entrada !== "object" || Array.isArray(entrada)) {
      throw falha("ENTRADA_INVALIDA", "entrada", "objeto obrigatorio");
    }
    const backend = entrada.backend;
    if (!backend || typeof backend.transacao !== "function") {
      throw falha("BACKEND_INVALIDO", "backend", "backend transacional obrigatorio");
    }
    const ownerId = entrada.owner_id;
    if (typeof ownerId !== "string" || !UUID_RE.test(ownerId)) {
      throw falha("OWNER_INVALIDO", "owner_id", "UUID canonico obrigatorio");
    }
    const agora = typeof entrada.agora === "string"
      ? entrada.agora
      : (typeof entrada.agora === "function" ? entrada.agora() : new Date().toISOString());
    if (typeof agora !== "string" || !ISO_RE.test(agora) ||
        !Number.isFinite(Date.parse(agora)) ||
        new Date(Date.parse(agora)).toISOString() !== agora) {
      throw falha("RELOGIO_INVALIDO", "agora", "timestamp ISO canonico obrigatorio");
    }
    const verificarRespostaCustom = typeof entrada.verificarResposta === "function"
      ? entrada.verificarResposta
      : null;

    const snapshot = await backend.transacao(LOJAS, "readonly", function (ctx) {
      coletarTudo(ctx, ownerId, function (lido) {
        ctx.concluir(lido);
      });
    });

    const verificacoes = new Map();
    for (let i = 0; i < snapshot.envelopes.length; i++) {
      const env = snapshot.envelopes[i];
      try {
        await envelopeMod.verificarEnvelopeCongelado(env);
        verificacoes.set(env.envelope_id, { ok: true });
      } catch (erro) {
        verificacoes.set(env.envelope_id, {
          ok: false,
          codigo: erro && erro.codigo ? erro.codigo : "ENVELOPE_INVALIDO",
          mensagem: erro && erro.message ? erro.message : "falha de verificacao"
        });
      }
    }

    const respostasOk = new Map();
    for (let i = 0; i < snapshot.responses.length; i++) {
      const resposta = snapshot.responses[i];
      if (resposta.response_profile !== PROFILE_RESPOSTA ||
          resposta.contrato !== CONTRATO_RESPOSTA) {
        respostasOk.set(resposta.response_id, { ok: false, codigo: "RESPOSTA_LEGADA" });
        continue;
      }
      let internoOk = false;
      let internoCodigo = "RESPOSTA_DIVERGENTE";
      try {
        /* Verificacao interna SEMPRE obrigatoria. Um verificador customizado
           so pode complementar; nunca substituir. */
        internoOk = (await verificarRespostaPadrao(resposta)) === true;
      } catch (erro) {
        internoOk = false;
        internoCodigo = erro && erro.codigo ? erro.codigo : "RESPOSTA_DIVERGENTE";
      }
      let customOk = true;
      if (internoOk && verificarRespostaCustom) {
        try {
          customOk = (await verificarRespostaCustom(resposta)) === true;
        } catch (_) {
          customOk = false;
        }
      }
      respostasOk.set(resposta.response_id, {
        ok: internoOk === true && customOk === true,
        codigo: internoOk ? (customOk ? null : "RESPOSTA_INVALIDADA") : internoCodigo
      });
    }

    /* Instante logico: maior horario civil ja observado pelo sidecar para este
       owner. Nunca e maior que um valor que o relogio civil nao produziu. */
    const watermarkSnapshot = lerWatermark(snapshot.relogio, ownerId);
    const agoraLogico = watermarkSnapshot && Date.parse(watermarkSnapshot) > Date.parse(agora)
      ? watermarkSnapshot
      : agora;

    const evidencias = await prepararEvidencias(snapshot);
    const plano = planejar({
      owner_id: ownerId,
      snapshot: snapshot,
      verificacoes: verificacoes,
      respostasOk: respostasOk,
      evidencias: evidencias,
      agora: agora,
      agora_logico: agoraLogico
    });

    const baseFingerprint = fingerprint({
      envelopes: snapshot.envelopes,
      attempts: snapshot.attempts,
      responses: snapshot.responses,
      journal: snapshot.journal,
      quarantine: snapshot.quarantine
    });

    const aplicado = await backend.transacao(LOJAS, "readwrite", function (ctx) {
      coletarTudo(ctx, ownerId, function (atual) {
        const atualFingerprint = fingerprint({
          envelopes: atual.envelopes,
          attempts: atual.attempts,
          responses: atual.responses,
          journal: atual.journal,
          quarantine: atual.quarantine
        });
        if (atualFingerprint !== baseFingerprint) {
          ctx.falhar(falha(
            "ESTADO_INCONSISTENTE",
            "snapshot",
            "colecoes mudaram durante a reconciliacao; repita a operacao"
          ));
          return;
        }
        /* O watermark nao entra no fingerprint de colecoes; se outro worker
           observou um instante maior, o plano pode ter decidido expiracao com
           relogio obsoleto. Aborta e exige nova passagem. */
        const watermarkAtual = lerWatermark(atual.relogio, ownerId);
        if (watermarkAtual && Date.parse(watermarkAtual) > Date.parse(agoraLogico)) {
          ctx.falhar(falha(
            "ESTADO_INCONSISTENTE",
            "relogio",
            "instante observado avancou durante a reconciliacao; repita a operacao"
          ));
          return;
        }
        ctx.gravar("meta", {
          key: "relogio:" + ownerId,
          owner_id: ownerId,
          ultimo_instante_observado: agoraLogico,
          atualizado_em: agoraLogico
        });
        atual.owner_id = ownerId;
        aplicarPlano(ctx, plano, atual, agora);
        ctx.concluir({
          transicoes: plano.resumoEnvelopes,
          quarentenados: plano.quarentenados,
          eventos: plano.acoes.filter(function (a) {
            return a.tipo === "evento" || a.tipo === "transicao";
          }).length
        });
      });
    });

    return Object.freeze({
      contrato: CONTRATO,
      owner_id: ownerId,
      verificado_em: agora,
      prova_remota: false,
      ausencia_remota: "nao_verificada",
      transicoes: aplicado.transicoes,
      quarentenados: aplicado.quarentenados,
      journal_eventos: aplicado.eventos,
      resumo: Object.freeze({
        envelopes: snapshot.envelopes.length,
        attempts: snapshot.attempts.length,
        responses: snapshot.responses.length,
        journal: snapshot.journal.length,
        divergentes: verificacoes.size - Array.from(verificacoes.values()).filter(function (v) {
          return v.ok;
        }).length,
        transicionados: aplicado.transicoes.length,
        quarentenados: aplicado.quarentenados.length
      })
    });
  }

  return Object.freeze({
    CONTRATO: CONTRATO,
    TIPOS_QUARENTENA: TIPOS_QUARENTENA,
    FiscalSidecarV2ReconciliacaoError: FiscalSidecarV2ReconciliacaoError,
    reconciliarLocal: reconciliarLocal
  });
});

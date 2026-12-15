/* Lease e fencing local do sidecar v2.
 *
 * A lease controla apenas concorrencia LOCAL entre workers/abas do mesmo
 * navegador. Ela nao cancela, nao bloqueia e nao prova nada sobre uma chamada
 * RPC futura: o contrato remoto depende da idempotencia do servidor.
 *
 * Regras:
 *   - lease pertence a owner + envelope + tentativa;
 *   - fencing token e crescente por envelope e acompanha a tentativa;
 *   - expiracao usa relogio injetavel e nunca timers;
 *   - posse so vale se a tentativa esta aberta, o token confere e a lease nao
 *     expirou no instante informado;
 *   - lease expirada NAO prova ausencia de efeito remoto.
 */
(function (root, factory) {
  "use strict";
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FiscalSidecarV2Fencing = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (root) {
  "use strict";

  const CONTRATO = "fiscal-sidecar-v2-fencing-v1";
  const DURACAO_PADRAO_MS = 5 * 60 * 1000;
  const DURACAO_MAXIMA_MS = 24 * 60 * 60 * 1000;
  /* Tolerancia para lease adquirida com relogio civil adiantado. Um salto
     maior que isso seguido de retrocesso nao pode manter a lease imortal: a
     reconciliacao trata a lease como expirada e o chamador falha fechado. */
  const TOLERANCIA_FUTURO_MS = 24 * 60 * 60 * 1000;
  const MAX_DATE_MS = 8640000000000000;
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

  function FiscalSidecarV2FencingError(codigo, campo, mensagem) {
    this.name = "FiscalSidecarV2FencingError";
    this.codigo = codigo;
    this.campo = campo;
    this.message = mensagem;
    if (typeof Error.captureStackTrace === "function") {
      Error.captureStackTrace(this, FiscalSidecarV2FencingError);
    }
  }
  FiscalSidecarV2FencingError.prototype = Object.create(Error.prototype);
  FiscalSidecarV2FencingError.prototype.constructor = FiscalSidecarV2FencingError;

  function falha(codigo, campo, mensagem) {
    return new FiscalSidecarV2FencingError(codigo, campo, mensagem);
  }

  function lerAgora(opcoes) {
    const fn = opcoes && typeof opcoes.agora === "function" ? opcoes.agora : null;
    const valor = fn ? fn() : new Date().toISOString();
    if (typeof valor !== "string" || !ISO_RE.test(valor) ||
        !Number.isFinite(Date.parse(valor)) || new Date(Date.parse(valor)).toISOString() !== valor) {
      throw falha("RELOGIO_INVALIDO", "agora", "relogio deve devolver timestamp ISO canonico");
    }
    return valor;
  }

  function instante(iso, campo) {
    if (typeof iso !== "string" || !ISO_RE.test(iso)) {
      throw falha("LEASE_INVALIDA", campo, "timestamp ISO canonico obrigatorio");
    }
    const valor = Date.parse(iso);
    if (!Number.isFinite(valor) || new Date(valor).toISOString() !== iso) {
      throw falha("LEASE_INVALIDA", campo, "timestamp ISO canonico invalido");
    }
    return valor;
  }

  function uuid(valor, campo) {
    if (typeof valor !== "string" || !UUID_RE.test(valor)) {
      throw falha("LEASE_INVALIDA", campo, "UUID canonico obrigatorio");
    }
    return valor;
  }

  function token(valor, campo) {
    if (!Number.isSafeInteger(valor) || valor < 1) {
      throw falha("LEASE_INVALIDA", campo, "fencing token positivo obrigatorio");
    }
    return valor;
  }

  function duracao(valor, campo) {
    if (!Number.isSafeInteger(valor) || valor < 1) {
      throw falha("LEASE_INVALIDA", campo, "duracao positiva em milissegundos obrigatoria");
    }
    if (valor > DURACAO_MAXIMA_MS) {
      throw falha(
        "LEASE_INVALIDA",
        campo,
        "duracao excede o maximo de " + DURACAO_MAXIMA_MS + " ms"
      );
    }
    return valor;
  }

  function calcularExpiracao(inicio, dur) {
    const expira = inicio + dur;
    if (!Number.isFinite(expira) || expira > MAX_DATE_MS) {
      throw falha("LEASE_INVALIDA", "duracao_ms", "expiracao fora do intervalo de data valido");
    }
    return new Date(expira).toISOString();
  }

  /* Consistencia interna da lease: identidade completa, duracao valida e
     `expira_em` igual a `adquirida_em + duracao_ms`. Uma lease adulterada com
     expiracao fabricada nao passa. */
  function validarLeaseInterna(lease) {
    if (!lease || typeof lease !== "object" || Array.isArray(lease)) {
      throw falha("LEASE_INVALIDA", "lease", "lease obrigatoria");
    }
    uuid(lease.lease_id, "lease_id");
    uuid(lease.owner_id, "owner_id");
    uuid(lease.envelope_id, "envelope_id");
    uuid(lease.attempt_id, "attempt_id");
    token(lease.fencing_token, "fencing_token");
    const inicio = instante(lease.adquirida_em, "adquirida_em");
    const dur = duracao(lease.duracao_ms, "duracao_ms");
    const esperado = calcularExpiracao(inicio, dur);
    if (lease.expira_em !== esperado) {
      throw falha("LEASE_INVALIDA", "expira_em", "expiracao nao deriva de adquirida_em + duracao_ms");
    }
    return Object.freeze({
      lease_id: lease.lease_id,
      owner_id: lease.owner_id,
      envelope_id: lease.envelope_id,
      attempt_id: lease.attempt_id,
      fencing_token: lease.fencing_token,
      adquirida_em: lease.adquirida_em,
      duracao_ms: dur,
      expira_em: esperado
    });
  }

  function criarLease(entrada, opcoes) {
    if (!entrada || typeof entrada !== "object" || Array.isArray(entrada)) {
      throw falha("LEASE_INVALIDA", "entrada", "objeto obrigatorio");
    }
    const opt = opcoes && typeof opcoes === "object" ? opcoes : {};
    const gerarId = typeof opt.gerarId === "function" ? opt.gerarId : null;
    const leaseId = entrada.lease_id === undefined || entrada.lease_id === null
      ? (gerarId ? gerarId() : null)
      : entrada.lease_id;
    if (leaseId === null) {
      throw falha("LEASE_INVALIDA", "lease_id", "gerador de identificador obrigatorio");
    }
    uuid(leaseId, "lease_id");
    const adquiridaEm = entrada.adquirida_em === undefined
      ? lerAgora(opt)
      : entrada.adquirida_em;
    const inicio = instante(adquiridaEm, "adquirida_em");
    const dur = entrada.duracao_ms === undefined
      ? (opt.duracaoMs === undefined ? DURACAO_PADRAO_MS : opt.duracaoMs)
      : entrada.duracao_ms;
    duracao(dur, "duracao_ms");
    return Object.freeze({
      lease_id: leaseId,
      owner_id: uuid(entrada.owner_id, "owner_id"),
      envelope_id: uuid(entrada.envelope_id, "envelope_id"),
      attempt_id: uuid(entrada.attempt_id, "attempt_id"),
      fencing_token: token(entrada.fencing_token, "fencing_token"),
      adquirida_em: adquiridaEm,
      duracao_ms: dur,
      expira_em: calcularExpiracao(inicio, dur)
    });
  }

  function expirou(lease, opcoes) {
    const consistente = validarLeaseInterna(lease);
    return instante(lerAgora(opcoes), "agora") >= instante(consistente.expira_em, "expira_em");
  }

  function leaseAtiva(lease, opcoes) {
    return !expirou(lease, opcoes);
  }

  /* Detecta lease adquirida num instante civil futuro alem da tolerancia.
     Nao substitui a expiracao: complementa a protecao anti-rollback para que
     um salto grande seguido de retrocesso nao torne a lease imortal. */
  function leaseNoFuturo(lease, opcoes) {
    const consistente = validarLeaseInterna(lease);
    const agoraMs = instante(lerAgora(opcoes), "agora");
    const inicioMs = instante(consistente.adquirida_em, "adquirida_em");
    return inicioMs > agoraMs + TOLERANCIA_FUTURO_MS;
  }

  /* Valida que a tentativa ainda detem a posse local no instante informado.
     Nao consulta rede e nao conclui nada sobre efeito remoto. */
  function validarPosse(attempt, entrada, opcoes) {
    if (!attempt || typeof attempt !== "object" || Array.isArray(attempt)) {
      throw falha("TENTATIVA_INVALIDA", "attempt", "tentativa obrigatoria");
    }
    const ctx = entrada && typeof entrada === "object" ? entrada : {};
    if (attempt.owner_id !== uuid(ctx.owner_id, "owner_id")) {
      throw falha("TENTATIVA_NAO_PERTENCE", "owner_id", "tentativa pertence a outro owner");
    }
    if (attempt.attempt_id !== uuid(ctx.attempt_id, "attempt_id")) {
      throw falha("TENTATIVA_NAO_PERTENCE", "attempt_id", "tentativa nao confere");
    }
    if (attempt.estado !== "aberta") {
      throw falha("TENTATIVA_CONCLUIDA", "estado", "tentativa nao esta aberta");
    }
    if (!attempt.lease || typeof attempt.lease !== "object") {
      throw falha("LEASE_INVALIDA", "lease", "tentativa sem lease");
    }
    validarLeaseInterna(attempt.lease);
    if (attempt.lease.owner_id !== attempt.owner_id ||
        attempt.lease.envelope_id !== attempt.envelope_id ||
        attempt.lease.attempt_id !== attempt.attempt_id) {
      throw falha("LEASE_INVALIDA", "lease", "lease nao pertence a tentativa");
    }
    const tokenInformado = token(ctx.fencing_token, "fencing_token");
    if (attempt.fencing_token !== tokenInformado ||
        attempt.lease.fencing_token !== tokenInformado) {
      throw falha("FENCING_INVALIDO", "fencing_token", "fencing token obsoleto ou divergente");
    }
    if (ctx.agora_civil !== undefined && ctx.agora_civil !== null) {
      const civilMs = instante(ctx.agora_civil, "agora_civil");
      if (instante(attempt.lease.adquirida_em, "adquirida_em") >
          civilMs + TOLERANCIA_FUTURO_MS) {
        throw falha("LEASE_FUTURA", "lease", "lease adquirida no futuro em relacao ao relogio civil");
      }
    }
    if (expirou(attempt.lease, opcoes)) {
      throw falha("LEASE_EXPIRADA", "lease", "lease expirou no instante informado");
    }
    return Object.freeze({ ok: true, attempt_id: attempt.attempt_id, fencing_token: tokenInformado });
  }

  /* Renovacao exige posse no instante informado. Uma lease expirada ou de
     outra tentativa NAO pode ser ressuscitada. Nao usa timers. O mesmo instante
     e usado na validacao de posse e no calculo da nova expiracao. */
  function renovarLease(attempt, entrada, opcoes) {
    const opt = opcoes && typeof opcoes === "object" ? opcoes : {};
    const agora = opt.agora && typeof opt.agora === "function" ? opt.agora() : lerAgora(opt);
    const opcoesFixas = Object.assign({}, opt, {
      agora: function () { return agora; }
    });
    validarPosse(attempt, entrada, opcoesFixas);
    const inicio = instante(agora, "agora");
    const dur = opt.duracaoMs === undefined ? attempt.lease.duracao_ms : opt.duracaoMs;
    duracao(dur, "duracao_ms");
    return Object.freeze(Object.assign({}, attempt.lease, {
      adquirida_em: agora,
      duracao_ms: dur,
      expira_em: calcularExpiracao(inicio, dur)
    }));
  }

  return Object.freeze({
    CONTRATO: CONTRATO,
    DURACAO_PADRAO_MS: DURACAO_PADRAO_MS,
    DURACAO_MAXIMA_MS: DURACAO_MAXIMA_MS,
    TOLERANCIA_FUTURO_MS: TOLERANCIA_FUTURO_MS,
    FiscalSidecarV2FencingError: FiscalSidecarV2FencingError,
    criarLease: criarLease,
    validarLeaseInterna: validarLeaseInterna,
    expirou: expirou,
    leaseAtiva: leaseAtiva,
    leaseNoFuturo: leaseNoFuturo,
    validarPosse: validarPosse,
    renovarLease: renovarLease
  });
});

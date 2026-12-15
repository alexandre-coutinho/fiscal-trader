/* Envelope congelado do sidecar v2.
 *
 * Este modulo consome a identidade aprovada (`fiscal-identidade.js`) e a
 * fronteira textual aprovada (`fiscal-envelope-canonico.js`). Ele NAO le
 * storage, NAO chama RPC, NAO transmite nada e NAO reescreve identidade.
 *
 * Perfil de origem local (novo, separado do hash do envelope):
 *   source_local_sha256(sourceJsonText) =
 *     SHA-256(UTF-8("fiscal-source-local-v1\n" +
 *                   canonicalJsonFromText(sourceJsonText)))
 *
 * O hash do envelope continua sendo o perfil oficial `fiscal-envelope-json-v1`
 * (prefixo "fiscal-envelope-v1\n"). Os dois prefixos sao distintos: o hash da
 * origem local nunca se confunde com o hash do envelope nem com
 * content_sha256/components_sha256/components_payload_sha256 do PostgreSQL.
 *
 * Regras de congelamento:
 *   - o envelope e persistido como texto canonico + identificadores + hash,
 *     nunca como arvore mutavel compartilhada com o chamador;
 *   - `envelope_json` e a unica fonte de conteudo; reabrir exige recalcular o
 *     hash e comparar com `envelope_hash`;
 *   - `client_id` persistido e preservado sem recalculo; sem client_id, o
 *     esquema de identidade precisa ser explicito;
 *   - `supersedes_id`/`correction_reason` precisam bater com o envelope;
 *   - alteracao posterior da nota de origem nao altera o envelope congelado.
 */
(function (root, factory) {
  "use strict";
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FiscalSidecarV2Envelope = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (root) {
  "use strict";

  const moduloNode = typeof module === "object" && module.exports && typeof require === "function";
  const identidade = moduloNode ? require("./fiscal-identidade.js") : (root && root.FiscalIdentidade);
  const canonico = moduloNode ? require("./fiscal-envelope-canonico.js") : (root && root.FiscalEnvelopeCanonico);
  const notaV3 = moduloNode ? require("./fiscal-nota-v3.js") : (root && root.FiscalNotaV3);
  const estados = moduloNode ? require("./fiscal-sidecar-v2-estados.js") : (root && root.FiscalSidecarV2Estados);

  if (!identidade || typeof identidade.resolverClientId !== "function" ||
      typeof identidade.deriveEnvelopeId !== "function") {
    throw new Error("FiscalIdentidade indisponivel para o sidecar v2.");
  }
  if (!canonico || typeof canonico.canonicalJsonFromText !== "function" ||
      typeof canonico.hashEnvelope !== "function" ||
      typeof canonico.verifyEnvelopeHash !== "function") {
    throw new Error("FiscalEnvelopeCanonico indisponivel para o sidecar v2.");
  }
  if (!notaV3 || typeof notaV3.validarPayload !== "function") {
    throw new Error("FiscalNotaV3 indisponivel para o sidecar v2.");
  }
  if (!estados || typeof estados.estadoValido !== "function") {
    throw new Error("FiscalSidecarV2Estados indisponivel para o sidecar v2.");
  }

  const CONTRATO = "fiscal-sidecar-v2-envelope-v1";
  const SCHEMA_VERSION = 1;
  const PROFILE_ORIGEM = "fiscal-source-local-v1";
  const PREFIXO_ORIGEM = "fiscal-source-local-v1\n";
  const ESQUEMA_HISTORICO = "historico_preservado";
  const HASH_RE = /^[0-9a-f]{64}$/;
  const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

  const CAMPOS_CONGELADOS = Object.freeze([
    "contrato",
    "schema_version",
    "owner_id",
    "local_id",
    "note_version",
    "client_id",
    "envelope_id",
    "esquema_identidade",
    "identidade_origem",
    "source_local_sha256",
    "source_local_profile",
    "envelope_json",
    "envelope_hash",
    "envelope_profile",
    "supersedes_id",
    "correction_reason",
    "criado_em"
  ]);

  const CAMPOS_REGISTRO = Object.freeze(CAMPOS_CONGELADOS.concat(["estado"]));

  function FiscalSidecarV2EnvelopeError(codigo, campo, mensagem) {
    this.name = "FiscalSidecarV2EnvelopeError";
    this.codigo = codigo;
    this.campo = campo;
    this.message = mensagem;
    if (typeof Error.captureStackTrace === "function") {
      Error.captureStackTrace(this, FiscalSidecarV2EnvelopeError);
    }
  }
  FiscalSidecarV2EnvelopeError.prototype = Object.create(Error.prototype);
  FiscalSidecarV2EnvelopeError.prototype.constructor = FiscalSidecarV2EnvelopeError;

  function falha(codigo, campo, mensagem, causa) {
    const erro = new FiscalSidecarV2EnvelopeError(codigo, campo, mensagem);
    if (causa !== undefined) erro.causa = causa;
    return erro;
  }

  /* Leitura somente de propriedade propria de dados. Getter/setter e
     propriedade herdada nao sao aceitos na entrada do envelope. */
  function lerDados(entrada, nome) {
    let descritor;
    try {
      descritor = Object.getOwnPropertyDescriptor(entrada, nome);
    } catch (_) {
      throw falha("ENTRADA_INVALIDA", nome, "introspeccao da propriedade falhou");
    }
    if (!descritor) return undefined;
    if (Object.hasOwn(descritor, "get") || Object.hasOwn(descritor, "set")) {
      throw falha("ENTRADA_INVALIDA", nome, "getter/setter nao permitido");
    }
    return descritor.value;
  }

  function exigirObjetoSimples(entrada, campo) {
    if (!entrada || typeof entrada !== "object") {
      throw falha("ENTRADA_INVALIDA", campo, "objeto obrigatorio");
    }
    let ehArray;
    let proto;
    try {
      ehArray = Array.isArray(entrada);
      proto = Object.getPrototypeOf(entrada);
    } catch (_) {
      throw falha("ENTRADA_INVALIDA", campo, "introspeccao da entrada falhou");
    }
    if (ehArray || (proto !== Object.prototype && proto !== null)) {
      throw falha("ENTRADA_INVALIDA", campo, "objeto simples obrigatorio");
    }
    return entrada;
  }

  function isoCanonica(valor, campo) {
    if (typeof valor !== "string" || !ISO_RE.test(valor)) {
      throw falha("RELOGIO_INVALIDO", campo, "timestamp ISO canonico obrigatorio");
    }
    const ms = Date.parse(valor);
    if (!Number.isFinite(ms) || new Date(ms).toISOString() !== valor) {
      throw falha("RELOGIO_INVALIDO", campo, "timestamp ISO canonico invalido");
    }
    return valor;
  }

  function agoraIso(opcoes) {
    const fn = opcoes && typeof opcoes.agora === "function" ? opcoes.agora : null;
    const valor = fn ? fn() : new Date().toISOString();
    return isoCanonica(valor, "agora");
  }

  function parseCanonico(textoCanonico, campo) {
    let arvore;
    try {
      arvore = JSON.parse(textoCanonico);
    } catch (erro) {
      throw falha("JSON_INVALIDO", campo, "texto canonico invalido", erro);
    }
    if (!arvore || typeof arvore !== "object" || Array.isArray(arvore)) {
      throw falha("RAIZ_INVALIDA", campo, "objeto JSON obrigatorio na raiz");
    }
    return arvore;
  }

  function validarSchemaEnvelope(arvore) {
    try {
      notaV3.validarPayload(arvore);
    } catch (erro) {
      throw falha(
        "ENVELOPE_SCHEMA_INVALIDO",
        "envelope_json",
        "envelope nao satisfaz o contrato da RPC v3: " + (erro && erro.message ? erro.message : "invalido"),
        erro
      );
    }
  }

  /* Hash do conteudo local original. Perfil separado do hash do envelope. */
  function normalizarOrigem(sourceJsonText) {
    if (typeof sourceJsonText !== "string") {
      throw falha("TIPO_INVALIDO", "source_json", "texto JSON obrigatorio");
    }
    return canonico.canonicalJsonFromText(sourceJsonText);
  }

  async function hashOrigemCanonica(textoCanonico) {
    return canonico.sha256Texto(PREFIXO_ORIGEM + textoCanonico);
  }

  async function hashOrigemLocal(sourceJsonText) {
    return hashOrigemCanonica(normalizarOrigem(sourceJsonText));
  }

  function normalizarNulavel(valor, campo) {
    if (valor === undefined || valor === null) return null;
    if (typeof valor !== "string") {
      throw falha("ENTRADA_INVALIDA", campo, "texto ou null obrigatorio");
    }
    return valor;
  }

  /* Produz o registro congelado (ainda nao persistido).
     `entrada`:
       owner_id, local_id, note_version,
       envelope_json (texto JSON do payload RPC), source_json (texto JSON da
       nota local), client_id (opcional), esquema_identidade (obrigatorio sem
       client_id), supersedes_id/correction_reason (opcionais), criado_em.
  */
  async function prepararEnvelope(entrada, opcoes) {
    exigirObjetoSimples(entrada, "entrada");
    const opt = opcoes && typeof opcoes === "object" ? opcoes : {};

    const ownerId = identidade.validarOwnerId(lerDados(entrada, "owner_id"));
    const localId = identidade.validarLocalId(lerDados(entrada, "local_id"));
    const noteVersion = identidade.validarNoteVersion(lerDados(entrada, "note_version"));

    const envelopeTexto = lerDados(entrada, "envelope_json");
    if (typeof envelopeTexto !== "string") {
      throw falha("TIPO_INVALIDO", "envelope_json", "texto JSON obrigatorio");
    }
    const sourceTexto = lerDados(entrada, "source_json");
    if (typeof sourceTexto !== "string") {
      throw falha("TIPO_INVALIDO", "source_json", "texto JSON obrigatorio");
    }

    /* Fronteira confiavel: valida sintaxe, profundidade, nos, conteineres e
       bytes antes de qualquer inspecao estrutural. */
    const envelopeCanonico = canonico.canonicalJsonFromText(envelopeTexto);
    const sourceCanonico = canonico.canonicalJsonFromText(sourceTexto);
    const arvore = parseCanonico(envelopeCanonico, "envelope_json");
    validarSchemaEnvelope(arvore);

    const clientPersistido = lerDados(entrada, "client_id");
    const esquemaEntrada = lerDados(entrada, "esquema_identidade");
    let clientId;
    let esquemaIdentidade;
    let identidadeOrigem;
    if (clientPersistido !== undefined && clientPersistido !== null) {
      clientId = identidade.resolverClientId({ client_id: clientPersistido });
      identidadeOrigem = "persistida";
      if (esquemaEntrada === undefined || esquemaEntrada === null) {
        esquemaIdentidade = ESQUEMA_HISTORICO;
      } else if (esquemaEntrada === ESQUEMA_HISTORICO ||
                 identidade.ESQUEMAS_IDENTIDADE.indexOf(esquemaEntrada) !== -1) {
        esquemaIdentidade = esquemaEntrada;
      } else {
        throw falha("ESQUEMA_IDENTIDADE_DESCONHECIDO", "esquema_identidade", "esquema desconhecido");
      }
    } else {
      if (typeof esquemaEntrada !== "string" || esquemaEntrada === "") {
        throw falha(
          "ESQUEMA_IDENTIDADE_AUSENTE",
          "esquema_identidade",
          "esquema de identidade explicito obrigatorio sem client_id persistido"
        );
      }
      clientId = identidade.resolverClientId({
        owner_id: ownerId,
        local_id: localId,
        note_version: noteVersion,
        esquema_identidade: esquemaEntrada
      });
      esquemaIdentidade = esquemaEntrada;
      identidadeOrigem = "derivada";
    }

    if (arvore.p_client_id !== clientId) {
      throw falha(
        "IDENTIDADE_DIVERGENTE",
        "client_id",
        "client_id do envelope difere da identidade resolvida"
      );
    }

    const supersedesEnvelope = normalizarNulavel(arvore.p_supersedes_id, "p_supersedes_id");
    const motivoEnvelope = normalizarNulavel(arvore.p_correction_reason, "p_correction_reason");
    const supersedesEntrada = normalizarNulavel(lerDados(entrada, "supersedes_id"), "supersedes_id");
    const motivoEntrada = normalizarNulavel(lerDados(entrada, "correction_reason"), "correction_reason");
    if (supersedesEntrada !== supersedesEnvelope) {
      throw falha("CONTEUDO_DIVERGENTE", "supersedes_id", "supersedes_id diverge do envelope");
    }
    if (motivoEntrada !== motivoEnvelope) {
      throw falha("CONTEUDO_DIVERGENTE", "correction_reason", "correction_reason diverge do envelope");
    }

    const envelopeHash = await canonico.hashEnvelope(envelopeCanonico);
    const sourceHash = await hashOrigemCanonica(sourceCanonico);
    const envelopeId = identidade.deriveEnvelopeId(ownerId, localId, noteVersion);

    const criadoEm = opt.criado_em === undefined
      ? agoraIso(opt)
      : opt.criado_em;
    isoCanonica(criadoEm, "criado_em");

    const registro = {
      contrato: CONTRATO,
      schema_version: SCHEMA_VERSION,
      owner_id: ownerId,
      local_id: localId,
      note_version: noteVersion,
      client_id: clientId,
      envelope_id: envelopeId,
      esquema_identidade: esquemaIdentidade,
      identidade_origem: identidadeOrigem,
      source_local_sha256: sourceHash,
      source_local_profile: PROFILE_ORIGEM,
      envelope_json: envelopeCanonico,
      envelope_hash: envelopeHash,
      envelope_profile: canonico.PROFILE,
      supersedes_id: supersedesEnvelope,
      correction_reason: motivoEnvelope,
      estado: "draft",
      criado_em: criadoEm
    };
    return Object.freeze(registro);
  }

  /* Reabertura: recalcula o hash pela fronteira e compara com o persistido.
     Nao "conserta" hash. Divergencia gera erro proprio para o chamador
     registrar evento e mandar o registro para quarentena. */
  async function verificarEnvelopeCongelado(registro) {
    exigirObjetoSimples(registro, "registro");
    /* Mesma fronteira de leitura da preparacao: getter/setter e propriedade
       herdada nao podem executar codigo nem devolver valores inconsistentes. */
    const campos = {};
    for (let i = 0; i < CAMPOS_REGISTRO.length; i++) {
      campos[CAMPOS_REGISTRO[i]] = lerDados(registro, CAMPOS_REGISTRO[i]);
    }
    if (campos.contrato !== CONTRATO) {
      throw falha("CONTRATO_INVALIDO", "contrato", "contrato de envelope desconhecido");
    }
    if (campos.schema_version !== SCHEMA_VERSION) {
      throw falha("SCHEMA_VERSION_INVALIDA", "schema_version", "versao de schema nao suportada");
    }
    if (!estados.estadoValido(campos.estado)) {
      throw falha("ESTADO_INVALIDO", "estado", "estado ausente ou fora da maquina de estados");
    }
    if (typeof campos.envelope_json !== "string") {
      throw falha("ENVELOPE_INVALIDO", "envelope_json", "texto canonico obrigatorio");
    }
    if (typeof campos.envelope_hash !== "string" || !HASH_RE.test(campos.envelope_hash)) {
      throw falha("HASH_INVALIDO", "envelope_hash", "SHA-256 minusculo de 64 hex obrigatorio");
    }
    if (campos.envelope_profile !== canonico.PROFILE) {
      throw falha("PERFIL_INVALIDO", "envelope_profile", "perfil de hash desconhecido");
    }
    /* O texto persistido precisa ser exatamente a forma canonica. Hash de uma
       reordenacao/formatacao equivalente nao vale como envelope congelado. */
    let envelopeCanonico;
    try {
      envelopeCanonico = canonico.canonicalJsonFromText(campos.envelope_json);
    } catch (erro) {
      throw falha(
        erro && erro.codigo ? erro.codigo : "ENVELOPE_INVALIDO",
        "envelope_json",
        erro && erro.message ? erro.message : "falha ao normalizar envelope",
        erro
      );
    }
    if (envelopeCanonico !== campos.envelope_json) {
      throw falha(
        "ENVELOPE_NAO_CANONICO",
        "envelope_json",
        "texto persistido difere da forma canonica"
      );
    }
    let confere;
    try {
      confere = await canonico.verifyEnvelopeHash(campos.envelope_json, campos.envelope_hash);
    } catch (erro) {
      throw falha(
        erro && erro.codigo ? erro.codigo : "ENVELOPE_INVALIDO",
        "envelope_json",
        erro && erro.message ? erro.message : "falha ao verificar hash",
        erro
      );
    }
    if (!confere) {
      throw falha("ENVELOPE_HASH_DIVERGENTE", "envelope_hash", "hash recalculado difere do persistido");
    }
    const arvore = parseCanonico(envelopeCanonico, "envelope_json");
    /* Hash coerente nao basta: reabrir tambem revalida o contrato do payload.
       Um registro forjado com hash consistente e schema invalido nao entra. */
    validarSchemaEnvelope(arvore);
    if (arvore.p_client_id !== campos.client_id) {
      throw falha("IDENTIDADE_DIVERGENTE", "client_id", "client_id armazenado difere do envelope");
    }
    let envelopeDerivado;
    try {
      const owner = identidade.validarOwnerId(campos.owner_id);
      const local = identidade.validarLocalId(campos.local_id);
      const versao = identidade.validarNoteVersion(campos.note_version);
      envelopeDerivado = identidade.deriveEnvelopeId(owner, local, versao);
    } catch (erro) {
      throw falha(
        "IDENTIDADE_DIVERGENTE",
        "envelope_id",
        "identidade armazenada nao e derivavel: " + (erro && erro.message ? erro.message : "invalida")
      );
    }
    if (envelopeDerivado !== campos.envelope_id) {
      throw falha("IDENTIDADE_DIVERGENTE", "envelope_id", "envelope_id nao deriva de owner/local/versao");
    }
    if (campos.source_local_profile !== PROFILE_ORIGEM) {
      throw falha("PERFIL_INVALIDO", "source_local_profile", "perfil de origem local desconhecido");
    }
    if (typeof campos.source_local_sha256 !== "string" ||
        !HASH_RE.test(campos.source_local_sha256)) {
      throw falha("HASH_INVALIDO", "source_local_sha256", "SHA-256 minusculo de 64 hex obrigatorio");
    }
    /* Metadados de identidade e criacao tambem sao congelados e revalidados. */
    const esquemas = identidade.ESQUEMAS_IDENTIDADE;
    const esquemaOk = campos.esquema_identidade === ESQUEMA_HISTORICO ||
      (Array.isArray(esquemas) && esquemas.indexOf(campos.esquema_identidade) !== -1);
    if (!esquemaOk) {
      throw falha(
        "ESQUEMA_IDENTIDADE_DESCONHECIDO",
        "esquema_identidade",
        "esquema de identidade desconhecido na reabertura"
      );
    }
    if (campos.identidade_origem !== "persistida" && campos.identidade_origem !== "derivada") {
      throw falha("IDENTIDADE_DIVERGENTE", "identidade_origem", "origem de identidade desconhecida");
    }
    if (campos.identidade_origem === "derivada" && campos.esquema_identidade === ESQUEMA_HISTORICO) {
      throw falha(
        "IDENTIDADE_DIVERGENTE",
        "identidade_origem",
        "identidade derivada nao pode usar esquema historico"
      );
    }
    if (campos.identidade_origem === "derivada") {
      let clienteDerivado;
      try {
        clienteDerivado = identidade.resolverClientId({
          owner_id: campos.owner_id,
          local_id: campos.local_id,
          note_version: campos.note_version,
          esquema_identidade: campos.esquema_identidade
        });
      } catch (erro) {
        throw falha(
          "IDENTIDADE_DIVERGENTE",
          "client_id",
          "client_id derivado nao pode ser recomposto: " +
            (erro && erro.message ? erro.message : "invalido")
        );
      }
      if (clienteDerivado !== campos.client_id) {
        throw falha(
          "IDENTIDADE_DIVERGENTE",
          "client_id",
          "client_id nao deriva de owner/local/versao/esquema"
        );
      }
    }
    isoCanonica(campos.criado_em, "criado_em");
    const supersedes = normalizarNulavel(arvore.p_supersedes_id, "p_supersedes_id");
    const motivo = normalizarNulavel(arvore.p_correction_reason, "p_correction_reason");
    if (supersedes !== normalizarNulavel(campos.supersedes_id, "supersedes_id")) {
      throw falha("CONTEUDO_DIVERGENTE", "supersedes_id", "supersedes armazenado difere do envelope");
    }
    if (motivo !== normalizarNulavel(campos.correction_reason, "correction_reason")) {
      throw falha("CONTEUDO_DIVERGENTE", "correction_reason", "motivo armazenado difere do envelope");
    }
    return Object.freeze({
      ok: true,
      envelope_id: campos.envelope_id,
      client_id: campos.client_id,
      envelope_hash: campos.envelope_hash
    });
  }

  function valorComparavel(valor) {
    return valor === undefined ? null : valor;
  }

  /* Impede substituicao de qualquer campo congelado. Diferenca de `estado`
     ou de metadados de tentativa e permitida; conteudo e identidade nao. */
  function validarImutabilidade(anterior, novo) {
    if (!anterior || typeof anterior !== "object") {
      throw falha("ENVELOPE_INVALIDO", "anterior", "registro anterior obrigatorio");
    }
    if (!novo || typeof novo !== "object") {
      throw falha("ENVELOPE_INVALIDO", "novo", "registro novo obrigatorio");
    }
    for (let i = 0; i < CAMPOS_CONGELADOS.length; i++) {
      const campo = CAMPOS_CONGELADOS[i];
      if (valorComparavel(anterior[campo]) !== valorComparavel(novo[campo])) {
        throw falha("CAMPO_CONGELADO_ALTERADO", campo, "campo congelado nao pode ser substituido");
      }
    }
    return true;
  }

  return Object.freeze({
    CONTRATO: CONTRATO,
    SCHEMA_VERSION: SCHEMA_VERSION,
    PROFILE_ORIGEM: PROFILE_ORIGEM,
    PREFIXO_ORIGEM: PREFIXO_ORIGEM,
    ESQUEMA_HISTORICO: ESQUEMA_HISTORICO,
    CAMPOS_CONGELADOS: CAMPOS_CONGELADOS,
    FiscalSidecarV2EnvelopeError: FiscalSidecarV2EnvelopeError,
    hashOrigemLocal: hashOrigemLocal,
    prepararEnvelope: prepararEnvelope,
    verificarEnvelopeCongelado: verificarEnvelopeCongelado,
    validarImutabilidade: validarImutabilidade
  });
});

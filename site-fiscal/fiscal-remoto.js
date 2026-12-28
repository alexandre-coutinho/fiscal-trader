/* Sidecar fiscal remoto v1 + journal transacional.
 *
 * Chave logica estavel: fiscal-remoto-v1:<owner>.
 * Backend de producao: IndexedDB (transacao readwrite unica em registros,
 * journal e metadata). Nao existe fallback silencioso para localStorage.
 *
 * Este modulo NAO chama RPC, fetch ou Supabase. Ele prepara e guarda o
 * envelope exato que uma etapa futura podera enviar. A regra operacional e:
 * sem journal persistido e confirmado, nenhuma chamada RPC pode ser iniciada.
 */
(function (root, factory) {
  "use strict";
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FiscalRemoto = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (root) {
  "use strict";

  const SCHEMA = "fiscal-remoto-v1";
  const SCHEMA_VERSION = 1;
  const KEY_PREFIX = "fiscal-remoto-v1";
  const MAX_COMPONENTES = 1000;

  const ESTADOS = Object.freeze([
    "local", "pending", "synced", "conflict", "indeterminate", "error"
  ]);

  const TRANSICOES = Object.freeze({
    local: Object.freeze(["pending"]),
    pending: Object.freeze(["synced", "indeterminate", "conflict", "error"]),
    indeterminate: Object.freeze(["synced", "pending", "conflict", "error"]),
    conflict: Object.freeze(["pending", "synced", "error"]),
    error: Object.freeze(["local", "conflict"]),
    synced: Object.freeze([])
  });

  const COLECOES = Object.freeze([
    "cost_items", "irrf", "irrf_groups", "documents",
    "position_groups", "custody_transfers", "allocations"
  ]);
  const COLECOES_COMPONENTES = Object.freeze({
    cost_items: "p_costs",
    irrf: "p_irrf",
    irrf_groups: "p_irrf_groups",
    documents: "p_documents",
    position_groups: "p_position_groups",
    custody_transfers: "p_custody_transfers",
    allocations: "p_allocations"
  });

  const ENVELOPE_KEYS = Object.freeze([
    "p_client_id", "p_content", "p_costs", "p_irrf", "p_irrf_groups",
    "p_documents", "p_position_groups", "p_custody_transfers",
    "p_supersedes_id", "p_correction_reason", "p_allocations"
  ]);
  const CONTENT_KEYS = Object.freeze(["schema", "header", "lines", "summary"]);
  const HEADER_KEYS = Object.freeze([
    "account_id", "account_label", "broker_id", "irrf_section_status",
    "market", "mode", "note_lineage_id", "note_number", "note_sheet",
    "source", "source_import_id", "trade_date"
  ]);
  const LINE_KEYS = Object.freeze([
    "client_line_id", "direction", "executed_at", "execution_time_status",
    "gross_value", "line_lineage_id", "line_number", "lot_type", "market",
    "modality_original", "operational_strategy", "position_group_key",
    "price", "quantity", "side", "supersedes_line_id", "tax_modality", "ticker"
  ]);
  const SUMMARY_KEYS = Object.freeze([
    "gross_value", "total_conference", "total_costs", "total_net",
    "total_purchases", "total_sales"
  ]);
  const COST_KEYS = Object.freeze([
    "item_key", "item_kind", "original_label", "normalized_code", "section",
    "line_number", "parent_key", "amount_cents", "direction", "read_status",
    "financial_reconciliation_treatment", "tax_cost_treatment", "source_text",
    "justification", "documentary_reference", "normative_reference", "import_row_id"
  ]);
  const IRRF_KEYS = Object.freeze([
    "source_kind", "source_item_key", "tax_modality", "read_status",
    "document_value_cents", "document_base_cents", "calculated_value_cents",
    "withheld_value_cents", "compensable_balance_cents", "net_treatment",
    "group_key", "import_row_id", "evidence_document_id", "trade_line_number"
  ]);
  const IRRF_GROUP_KEYS = Object.freeze(["group_key", "status"]);
  const DOCUMENT_KEYS = Object.freeze(["document_id", "role", "import_id", "notes"]);
  const POSITION_KEYS = Object.freeze([
    "group_key", "ticker", "lot_type", "operational_strategy", "status", "notes"
  ]);
  const TRANSFER_KEYS = Object.freeze([
    "from_account_id", "to_account_id", "ticker", "quantity",
    "transferred_cost_basis_cents", "cost_status", "transfer_fee_item_key",
    "effective_date", "document_id", "status", "reason"
  ]);
  const ALLOCATION_KEYS = Object.freeze([
    "cost_item_key", "trade_line_number", "allocation_purpose",
    "amount_cents", "justification", "status"
  ]);
  const LINE_MAP_KEYS = Object.freeze([
    "local_line_id", "local_line_number", "line_lineage_id",
    "supersedes_line_id", "novo"
  ]);

  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  const HASH_RE = /^[0-9a-f]{64}$/;
  const SENSITIVE_KEY_RE = /token|secret|password|passphrase|credential|authorization|cookie|api[_-]?key|apikey|pdf|base64|binary|blob/i;
  const BINARY_VALUE_RE = /%PDF-|JVBERi|data:application\/pdf/i;
  const REPORT_STATUS = Object.freeze([
    "nao_encontrado",
    "encontrado_correspondente",
    "encontrado_hash_divergente",
    "identidade_divergente",
    "substituida",
    "duplicidade_ambiguidade"
  ]);

  class FiscalRemotoError extends Error {
    constructor(codigo, campo, mensagem) {
      super(campo ? campo + ": " + mensagem : mensagem);
      this.name = "FiscalRemotoError";
      this.codigo = codigo;
      this.campo = campo || null;
    }
  }

  function falha(codigo, campo, mensagem) {
    return new FiscalRemotoError(codigo, campo, mensagem);
  }

  function uuid(valor, campo, opcional) {
    if (valor === null || valor === undefined) {
      if (opcional) return null;
      throw falha("UUID_AUSENTE", campo, "UUID obrigatorio");
    }
    if (typeof valor !== "string" || !UUID_RE.test(valor)) {
      throw falha("UUID_INVALIDO", campo, "UUID minusculo invalido");
    }
    return valor;
  }

  function hash(valor, campo, opcional) {
    if (valor === null || valor === undefined) {
      if (opcional) return null;
      throw falha("HASH_AUSENTE", campo, "SHA-256 obrigatorio");
    }
    if (typeof valor !== "string" || !HASH_RE.test(valor)) {
      throw falha("HASH_INVALIDO", campo, "SHA-256 invalido");
    }
    return valor;
  }

  function inteiro(valor, campo, min, max) {
    if (!Number.isSafeInteger(valor) || valor < min || (max !== undefined && valor > max)) {
      throw falha("INTEIRO_INVALIDO", campo, "inteiro fora do intervalo");
    }
    return valor;
  }

  function iso(valor, campo, opcional) {
    if (valor === null || valor === undefined) {
      if (opcional) return null;
      throw falha("DATA_AUSENTE", campo, "data obrigatoria");
    }
    if (typeof valor !== "string" || Number.isNaN(Date.parse(valor))) {
      throw falha("DATA_INVALIDA", campo, "data ISO invalida");
    }
    return valor;
  }

  function objetoSimples(valor) {
    return valor !== null && typeof valor === "object" && !Array.isArray(valor);
  }

  function chavesExatas(obj, permitidas, campo) {
    if (!objetoSimples(obj)) {
      throw falha("ESTRUTURA_INVALIDA", campo, "objeto obrigatorio");
    }
    const extras = Object.keys(obj).filter(function (k) { return permitidas.indexOf(k) === -1; });
    if (extras.length > 0) {
      throw falha("CHAVE_DESCONHECIDA", campo, "chave nao permitida: " + extras.join(", "));
    }
    const faltantes = permitidas.filter(function (k) {
      return !Object.prototype.hasOwnProperty.call(obj, k);
    });
    if (faltantes.length > 0) {
      throw falha("CHAVE_AUSENTE", campo, "chave obrigatoria ausente: " + faltantes.join(", "));
    }
  }

  function textoLimpo(valor, campo, opcional) {
    if (valor === null || valor === undefined) {
      if (opcional) return null;
      throw falha("TEXTO_AUSENTE", campo, "texto obrigatorio");
    }
    if (typeof valor !== "string") {
      throw falha("TEXTO_INVALIDO", campo, "texto obrigatorio");
    }
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(valor) ||
        BINARY_VALUE_RE.test(valor)) {
      throw falha("CONTEUDO_BINARIO", campo, "texto contem binario/PDF");
    }
    return valor;
  }

  function examinarSensivel(valor, campo, profundidade) {
    if (profundidade > 20) {
      throw falha("ESTRUTURA_PROFUNDA", campo, "estrutura excessivamente profunda");
    }
    if (typeof valor === "string") {
      textoLimpo(valor, campo, false);
      return;
    }
    if (valor === null || typeof valor === "number" || typeof valor === "boolean") {
      return;
    }
    if (Array.isArray(valor)) {
      for (let i = 0; i < valor.length; i++) {
        examinarSensivel(valor[i], campo + "[" + i + "]", profundidade + 1);
      }
      return;
    }
    if (objetoSimples(valor)) {
      for (const chave of Object.keys(valor)) {
        if (SENSITIVE_KEY_RE.test(chave)) {
          throw falha("CAMPO_SENSIVEL", campo + "." + chave, "chave sensivel nao permitida");
        }
        examinarSensivel(valor[chave], campo + "." + chave, profundidade + 1);
      }
    }
  }

  function clonar(valor) {
    return valor === undefined ? undefined : JSON.parse(JSON.stringify(valor));
  }

  function chaveLogica(owner) {
    return KEY_PREFIX + ":" + uuid(owner, "owner");
  }

  function chaveRegistro(owner, localId) {
    return owner + ":" + localId;
  }

  function chaveJournal(owner, seq) {
    return owner + ":j:" + seq;
  }

  function chaveMeta(owner) {
    return KEY_PREFIX + ":" + owner;
  }

  function contarComponentes(envelope) {
    if (!objetoSimples(envelope)) {
      throw falha("ENVELOPE_INVALIDO", "envelope", "objeto obrigatorio");
    }
    if (typeof root !== "undefined" && root && root.FiscalComponentes &&
        typeof root.FiscalComponentes.contarComponentes === "function") {
      const resultado = root.FiscalComponentes.contarComponentes(envelope);
      if (!resultado || !objetoSimples(resultado.porColecao)) {
        throw falha("ENVELOPE_INVALIDO", "componentes", "contagem invalida");
      }
      const porColecao = {};
      let total = 0;
      for (const chave of COLECOES) {
        const valor = resultado.porColecao[COLECOES_COMPONENTES[chave]];
        if (!Number.isSafeInteger(valor) || valor < 0) {
          throw falha("ENVELOPE_INVALIDO", "componentes", "contagem ausente em " + chave);
        }
        porColecao[chave] = valor;
        total += valor;
      }
      if (total !== resultado.total) {
        throw falha("ENVELOPE_INVALIDO", "componentes", "total diverge das colecoes");
      }
      return {
        total: total,
        porColecao: porColecao,
        limite: resultado.limite,
        excedeu: total > resultado.limite
      };
    }
    let total = 0;
    const porColecao = {};
    const mapa = {
      cost_items: envelope.p_costs,
      irrf: envelope.p_irrf,
      irrf_groups: envelope.p_irrf_groups,
      documents: envelope.p_documents,
      position_groups: envelope.p_position_groups,
      custody_transfers: envelope.p_custody_transfers,
      allocations: envelope.p_allocations
    };
    for (const chave of COLECOES) {
      const valor = mapa[chave];
      if (!Array.isArray(valor)) {
        throw falha("ENVELOPE_INVALIDO", "p_" + chave, "colecao deve ser array");
      }
      porColecao[chave] = valor.length;
      total += valor.length;
    }
    return { total: total, porColecao: porColecao, limite: MAX_COMPONENTES, excedeu: total > MAX_COMPONENTES };
  }

  /* Stringify canonico: chaves ordenadas recursivamente, sem undefined. */
  function stringifyCanonico(valor) {
    if (valor === null) return "null";
    if (typeof valor === "number") {
      if (!Number.isFinite(valor)) throw falha("JSON_INVALIDO", "valor", "numero nao finito");
      return JSON.stringify(valor);
    }
    if (typeof valor === "string" || typeof valor === "boolean") {
      return JSON.stringify(valor);
    }
    if (Array.isArray(valor)) {
      return "[" + valor.map(function (item) {
        return item === undefined ? "null" : stringifyCanonico(item);
      }).join(",") + "]";
    }
    if (objetoSimples(valor)) {
      const chaves = Object.keys(valor).filter(function (k) { return valor[k] !== undefined; }).sort();
      return "{" + chaves.map(function (k) {
        return JSON.stringify(k) + ":" + stringifyCanonico(valor[k]);
      }).join(",") + "}";
    }
    throw falha("JSON_INVALIDO", "valor", "tipo nao serializavel");
  }

  async function sha256Texto(texto) {
    const cryptoApi = (typeof globalThis !== "undefined" && globalThis.crypto) ||
      (root && root.crypto);
    if (!cryptoApi || !cryptoApi.subtle || typeof cryptoApi.subtle.digest !== "function") {
      throw falha("CRYPTO_INDISPONIVEL", "crypto", "Web Crypto indisponivel");
    }
    const bytes = new TextEncoder().encode(String(texto));
    const digest = await cryptoApi.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest)).map(function (b) {
      return b.toString(16).padStart(2, "0");
    }).join("");
  }

  async function hashCanonico(valor) {
    return sha256Texto(stringifyCanonico(valor));
  }

  async function validarHashesEnvelopes(registros) {
    if (!Array.isArray(registros)) {
      throw falha("SNAPSHOT_INVALIDO", "registros", "registros precisam ser array");
    }
    for (const registro of registros) {
      if (!objetoSimples(registro)) {
        throw falha("REGISTRO_INVALIDO", "registro", "registro precisa ser objeto");
      }
      if (registro.envelope === undefined || registro.envelope === null) {
        continue;
      }
      if (!HASH_RE.test(String(registro.envelope_sha256 || ""))) {
        throw falha("HASH_INVALIDO", "envelope_sha256", "hash do envelope ausente ou invalido");
      }
      const hashAtual = await hashCanonico(registro.envelope);
      if (hashAtual !== registro.envelope_sha256) {
        throw falha(
          "ENVELOPE_ADULTERADO",
          "envelope_sha256",
          "envelope nao corresponde ao hash congelado"
        );
      }
    }
    return true;
  }

  function validarLineMap(valor, campo) {
    if (valor === null || valor === undefined) return null;
    if (objetoSimples(valor) && Object.keys(valor).length === 0) return {};
    if (!Array.isArray(valor)) {
      throw falha("LINEMAP_INVALIDO", campo, "line_map precisa ser array ou objeto vazio");
    }
    const vistos = new Set();
    for (let i = 0; i < valor.length; i++) {
      const entrada = valor[i];
      const base = campo + "[" + i + "]";
      if (!objetoSimples(entrada)) {
        throw falha("LINEMAP_INVALIDO", base, "entrada precisa ser objeto");
      }
      const extras = Object.keys(entrada).filter(function (k) {
        return LINE_MAP_KEYS.indexOf(k) === -1;
      });
      if (extras.length > 0) {
        throw falha("LINEMAP_INVALIDO", base, "chave desconhecida: " + extras.join(", "));
      }
      if (entrada.local_line_id === undefined || entrada.local_line_id === null) {
        if (entrada.local_line_number === undefined || entrada.local_line_number === null) {
          throw falha("LINEMAP_INVALIDO", base, "entrada sem linha local");
        }
      }
      if (entrada.local_line_id !== undefined && entrada.local_line_id !== null) {
        if (typeof entrada.local_line_id !== "string") {
          throw falha("LINEMAP_INVALIDO", base + ".local_line_id", "texto obrigatorio");
        }
        if (vistos.has("id:" + entrada.local_line_id)) {
          throw falha("LINEMAP_INVALIDO", base + ".local_line_id", "repetido");
        }
        vistos.add("id:" + entrada.local_line_id);
      }
      if (entrada.local_line_number !== undefined && entrada.local_line_number !== null) {
        if (!Number.isSafeInteger(entrada.local_line_number) || entrada.local_line_number < 1) {
          throw falha("LINEMAP_INVALIDO", base + ".local_line_number", "inteiro positivo");
        }
        if (vistos.has("n:" + entrada.local_line_number)) {
          throw falha("LINEMAP_INVALIDO", base + ".local_line_number", "repetido");
        }
        vistos.add("n:" + entrada.local_line_number);
      }
      if (entrada.line_lineage_id !== undefined && entrada.line_lineage_id !== null) {
        uuid(entrada.line_lineage_id, base + ".line_lineage_id");
      }
      if (entrada.supersedes_line_id !== undefined && entrada.supersedes_line_id !== null) {
        uuid(entrada.supersedes_line_id, base + ".supersedes_line_id");
      }
      if (entrada.novo !== undefined && typeof entrada.novo !== "boolean") {
        throw falha("LINEMAP_INVALIDO", base + ".novo", "booleano obrigatorio");
      }
      examinarSensivel(entrada, base, 0);
    }
    return clonar(valor);
  }

  function validarContagens(valor, campo) {
    if (!objetoSimples(valor)) {
      throw falha("CONTAGENS_INVALIDAS", campo, "component_counts obrigatorio");
    }
    const chaves = Object.keys(valor).sort();
    const esperadas = COLECOES.slice().sort();
    if (chaves.length !== esperadas.length ||
        chaves.some(function (k, i) { return k !== esperadas[i]; })) {
      throw falha("CONTAGENS_INVALIDAS", campo, "chaves de component_counts invalidas");
    }
    let total = 0;
    for (const chave of COLECOES) {
      const n = valor[chave];
      if (!Number.isSafeInteger(n) || n < 0) {
        throw falha("CONTAGENS_INVALIDAS", campo, "contagem invalida em " + chave);
      }
      total += n;
    }
    if (total > MAX_COMPONENTES) {
      throw falha("LIMITE_COMPONENTES", campo, "total de componentes excede 1000");
    }
    return { contagens: clonar(valor), total: total };
  }

  function validarLinhaV3(linha, campo) {
    chavesExatas(linha, LINE_KEYS, campo);
    uuid(linha.client_line_id, campo + ".client_line_id");
    uuid(linha.line_lineage_id, campo + ".line_lineage_id");
    uuid(linha.supersedes_line_id, campo + ".supersedes_line_id", true);
    inteiro(linha.line_number, campo + ".line_number", 1, 1000000);
    textoLimpo(linha.ticker, campo + ".ticker", false);
    if (!/^[A-Z0-9][A-Z0-9 .-]{0,19}$/.test(linha.ticker) ||
        !/[A-Z]/.test(linha.ticker)) {
      throw falha("LINHA_INVALIDA", campo + ".ticker", "ticker invalido");
    }
    if (["compra", "venda"].indexOf(linha.side) === -1) {
      throw falha("LINHA_INVALIDA", campo + ".side", "side invalido");
    }
    if (["D", "C"].indexOf(linha.direction) === -1) {
      throw falha("LINHA_INVALIDA", campo + ".direction", "direction invalido");
    }
    if (["a_vista", "opcoes", "futuro"].indexOf(linha.market) === -1) {
      throw falha("LINHA_INVALIDA", campo + ".market", "mercado precisa ser a_vista, opcoes ou futuro");
    }
    if (linha.lot_type !== null && ["padrao", "fracionario"].indexOf(linha.lot_type) === -1) {
      throw falha("LINHA_INVALIDA", campo + ".lot_type", "lot_type invalido");
    }
    if (linha.modality_original !== null &&
        ["comum", "day_trade"].indexOf(linha.modality_original) === -1) {
      throw falha("LINHA_INVALIDA", campo + ".modality_original", "modalidade original invalida");
    }
    if (["comum", "day_trade"].indexOf(linha.tax_modality) === -1) {
      throw falha("LINHA_INVALIDA", campo + ".tax_modality", "modalidade fiscal precisa ser classificada");
    }
    if (["swing_trade", "outra", "nao_informada"].indexOf(linha.operational_strategy) === -1) {
      throw falha("LINHA_INVALIDA", campo + ".operational_strategy", "estrategia invalida");
    }
    if (["nao_informada", "extraida", "confirmada"].indexOf(linha.execution_time_status) === -1) {
      throw falha("LINHA_INVALIDA", campo + ".execution_time_status", "status de execucao invalido");
    }
    if (linha.position_group_key !== null &&
        !/^[A-Za-z0-9_-]{1,64}$/.test(String(linha.position_group_key))) {
      throw falha("LINHA_INVALIDA", campo + ".position_group_key", "group key invalido");
    }
    if (linha.executed_at !== null) {
      if (typeof linha.executed_at !== "string" || Number.isNaN(Date.parse(linha.executed_at))) {
        throw falha("LINHA_INVALIDA", campo + ".executed_at", "executed_at invalido");
      }
    }
    if (typeof linha.quantity !== "number" || !Number.isFinite(linha.quantity) ||
        linha.quantity <= 0) {
      throw falha("LINHA_INVALIDA", campo + ".quantity", "quantity positiva obrigatoria");
    }
    if (typeof linha.price !== "number" || !Number.isFinite(linha.price) ||
        linha.price <= 0) {
      throw falha("LINHA_INVALIDA", campo + ".price", "price positivo obrigatorio");
    }
    if (typeof linha.gross_value !== "number" || !Number.isFinite(linha.gross_value) ||
        linha.gross_value <= 0) {
      throw falha("LINHA_INVALIDA", campo + ".gross_value", "gross_value positivo obrigatorio");
    }
    examinarSensivel(linha, campo, 0);
  }

  function validarColecoesEnvelope(envelope) {
    const mapas = [
      ["p_costs", COST_KEYS, "custo"],
      ["p_irrf", IRRF_KEYS, "IRRF"],
      ["p_irrf_groups", IRRF_GROUP_KEYS, "grupo de IRRF"],
      ["p_documents", DOCUMENT_KEYS, "documento"],
      ["p_position_groups", POSITION_KEYS, "grupo de posicao"],
      ["p_custody_transfers", TRANSFER_KEYS, "transferencia"],
      ["p_allocations", ALLOCATION_KEYS, "rateio"]
    ];
    for (const [chave, permitidas, rotulo] of mapas) {
      const lista = envelope[chave];
      if (!Array.isArray(lista)) {
        throw falha("ENVELOPE_INVALIDO", chave, "colecao precisa ser array");
      }
      for (let i = 0; i < lista.length; i++) {
        const item = lista[i];
        const campo = chave + "[" + i + "]";
        chavesExatas(item, permitidas, campo + " (" + rotulo + ")");
        examinarSensivel(item, campo, 0);
        if (chave === "p_costs") {
          if (typeof item.item_key !== "string" || item.item_key === "") {
            throw falha("ENVELOPE_INVALIDO", campo + ".item_key", "item_key obrigatorio");
          }
          if (item.amount_cents !== null &&
              (!Number.isSafeInteger(item.amount_cents) || item.amount_cents < 0)) {
            throw falha("ENVELOPE_INVALIDO", campo + ".amount_cents", "centavos invalidos");
          }
          if (item.import_row_id !== null) {
            throw falha("ENVELOPE_INVALIDO", campo + ".import_row_id", "origem manual nao aceita importacao");
          }
        } else if (chave === "p_irrf") {
          if (item.net_treatment !== "separado") {
            throw falha("ENVELOPE_INVALIDO", campo + ".net_treatment", "somente separado");
          }
          if (item.read_status === "ambiguo" ||
              ["comum", "day_trade"].indexOf(item.tax_modality) === -1) {
            throw falha("ENVELOPE_INVALIDO", campo, "IRRF ambiguo ou nao classificado");
          }
          if (item.import_row_id !== null) {
            throw falha("ENVELOPE_INVALIDO", campo + ".import_row_id", "origem manual nao aceita importacao");
          }
        } else if (chave === "p_documents") {
          uuid(item.document_id, campo + ".document_id");
          uuid(item.import_id, campo + ".import_id", true);
          if (item.import_id !== null) {
            throw falha("ENVELOPE_INVALIDO", campo + ".import_id", "origem manual nao aceita importacao");
          }
        } else if (chave === "p_custody_transfers") {
          uuid(item.from_account_id, campo + ".from_account_id");
          uuid(item.to_account_id, campo + ".to_account_id");
          if (typeof item.quantity !== "number" || !Number.isFinite(item.quantity) ||
              item.quantity <= 0) {
            throw falha("ENVELOPE_INVALIDO", campo + ".quantity", "quantidade positiva obrigatoria");
          }
        } else if (chave === "p_allocations") {
          if (!Number.isSafeInteger(item.amount_cents) || item.amount_cents <= 0) {
            throw falha("ENVELOPE_INVALIDO", campo + ".amount_cents", "rateio positivo obrigatorio");
          }
        }
      }
    }
  }

  function validarEnvelopeBasico(envelope, registro) {
    if (!objetoSimples(envelope)) {
      throw falha("ENVELOPE_INVALIDO", "envelope", "objeto obrigatorio");
    }
    chavesExatas(envelope, ENVELOPE_KEYS, "envelope");
    examinarSensivel(envelope, "envelope", 0);
    uuid(envelope.p_client_id, "p_client_id");
    uuid(envelope.p_supersedes_id, "p_supersedes_id", true);
    if (envelope.p_correction_reason !== null &&
        (typeof envelope.p_correction_reason !== "string" ||
         envelope.p_correction_reason.length > 2000)) {
      throw falha("ENVELOPE_INVALIDO", "p_correction_reason", "motivo invalido");
    }
    if (envelope.p_client_id !== registro.client_id) {
      throw falha("ENVELOPE_INVALIDO", "p_client_id", "client_id diverge do registro");
    }
    if ((envelope.p_supersedes_id === undefined ? null : envelope.p_supersedes_id) !== registro.supersedes_id) {
      throw falha("ENVELOPE_INVALIDO", "p_supersedes_id", "supersedes_id diverge do registro");
    }
    const content = envelope.p_content;
    if (!objetoSimples(content) || content.schema !== "fiscal-nota-v3") {
      throw falha("ENVELOPE_INVALIDO", "p_content", "schema fiscal-nota-v3 obrigatorio");
    }
    chavesExatas(content, CONTENT_KEYS, "p_content");
    const header = content.header;
    if (!objetoSimples(header)) {
      throw falha("ENVELOPE_INVALIDO", "p_content.header", "header obrigatorio");
    }
    chavesExatas(header, HEADER_KEYS, "p_content.header");
    uuid(header.account_id, "p_content.header.account_id");
    uuid(header.broker_id, "p_content.header.broker_id");
    uuid(header.note_lineage_id, "p_content.header.note_lineage_id", true);
    uuid(header.source_import_id, "p_content.header.source_import_id", true);
    if (header.source_import_id !== null || header.source !== "manual") {
      throw falha("ENVELOPE_INVALIDO", "source", "origem manual obrigatoria");
    }
    if (header.market !== "a_vista" || header.mode !== "acoes_a_vista") {
      throw falha("ENVELOPE_INVALIDO", "market/mode", "somente acoes a vista");
    }
    if (typeof header.note_number !== "string" ||
        !/^[A-Za-z0-9./-]{1,32}$/.test(header.note_number)) {
      throw falha("ENVELOPE_INVALIDO", "note_number", "note_number invalido");
    }
    if (!Number.isSafeInteger(header.note_sheet) ||
        header.note_sheet < 1 || header.note_sheet > 9999) {
      throw falha("ENVELOPE_INVALIDO", "note_sheet", "note_sheet invalido");
    }
    if (typeof header.trade_date !== "string" ||
        !/^\d{4}-\d{2}-\d{2}$/.test(header.trade_date) ||
        Number.isNaN(Date.parse(header.trade_date))) {
      throw falha("ENVELOPE_INVALIDO", "trade_date", "data invalida");
    }
    if (["nao_verificada", "ausente", "presente"].indexOf(header.irrf_section_status) === -1) {
      throw falha("ENVELOPE_INVALIDO", "irrf_section_status", "status de IRRF invalido");
    }
    if (header.account_label !== null && typeof header.account_label !== "string") {
      throw falha("ENVELOPE_INVALIDO", "account_label", "account_label invalido");
    }
    const summary = content.summary;
    if (!objetoSimples(summary)) {
      throw falha("ENVELOPE_INVALIDO", "p_content.summary", "summary obrigatorio");
    }
    chavesExatas(summary, SUMMARY_KEYS, "p_content.summary");
    for (const chave of ["gross_value", "total_costs", "total_purchases", "total_sales"]) {
      if (typeof summary[chave] !== "number" || !Number.isFinite(summary[chave]) || summary[chave] < 0) {
        throw falha("ENVELOPE_INVALIDO", "summary." + chave, "numero nao negativo obrigatorio");
      }
    }
    if (typeof summary.total_net !== "number" || !Number.isFinite(summary.total_net)) {
      throw falha("ENVELOPE_INVALIDO", "summary.total_net", "numero finito obrigatorio");
    }
    if (summary.total_conference !== null &&
        (typeof summary.total_conference !== "number" || !Number.isFinite(summary.total_conference))) {
      throw falha("ENVELOPE_INVALIDO", "summary.total_conference", "numero ou null");
    }
    if (summary.gross_value <= 0) {
      throw falha("ENVELOPE_INVALIDO", "summary.gross_value", "bruto positivo obrigatorio");
    }
    if (summary.gross_value !== summary.total_purchases + summary.total_sales) {
      throw falha("ENVELOPE_INVALIDO", "summary", "bruto difere de compras + vendas");
    }
    if (!Array.isArray(content.lines) || content.lines.length < 1 || content.lines.length > 2000) {
      throw falha("ENVELOPE_INVALIDO", "p_content.lines", "linhas devem ter 1 a 2000 itens");
    }
    for (let i = 0; i < content.lines.length; i++) {
      validarLinhaV3(content.lines[i], "p_content.lines[" + i + "]");
    }
    validarColecoesEnvelope(envelope);
    if (header.broker_id !== registro.broker_id) {
      throw falha("ENVELOPE_INVALIDO", "broker_id", "broker diverge do registro");
    }
    if (header.account_id !== registro.account_id) {
      throw falha("ENVELOPE_INVALIDO", "account_id", "conta diverge do registro");
    }
    if (header.source !== "manual" || header.source_import_id !== null) {
      throw falha("ENVELOPE_INVALIDO", "source", "origem manual obrigatoria");
    }
    if (header.market !== "a_vista" || header.mode !== "acoes_a_vista") {
      throw falha("ENVELOPE_INVALIDO", "market/mode", "somente acoes a vista");
    }
    if (registro.supersedes_id === null) {
      if (header.note_lineage_id !== null && header.note_lineage_id !== undefined) {
        throw falha("ENVELOPE_INVALIDO", "note_lineage_id", "nota raiz deve ter linhagem nula no envelope");
      }
    } else if (header.note_lineage_id !== registro.note_lineage_id) {
      throw falha("ENVELOPE_INVALIDO", "note_lineage_id", "linhagem diverge do registro");
    }
    const contagem = contarComponentes(envelope);
    if (contagem.excedeu) {
      throw falha("LIMITE_COMPONENTES", "componentes", "limite de 1000 excedido");
    }
    if (contagem.total !== registro.total_componentes) {
      throw falha("ENVELOPE_INVALIDO", "componentes", "total diverge do registro");
    }
    for (const chave of COLECOES) {
      if (contagem.porColecao[chave] !== registro.component_counts[chave]) {
        throw falha("ENVELOPE_INVALIDO", "componentes", "contagem diverge em " + chave);
      }
    }
    return { contagem: contagem };
  }

  function validarRegistro(registro, owner) {
    if (!objetoSimples(registro)) {
      throw falha("REGISTRO_INVALIDO", "registro", "objeto obrigatorio");
    }
    if (registro.schema !== SCHEMA) {
      throw falha("SCHEMA_INVALIDO", "schema", "schema precisa ser " + SCHEMA);
    }
    if (registro.schema_version !== SCHEMA_VERSION) {
      throw falha("SCHEMA_VERSION_INVALIDA", "schema_version", "versao nao suportada");
    }
    if (registro.owner !== owner) {
      throw falha("OWNER_DIVERGENTE", "owner", "registro de outro owner");
    }
    uuid(registro.local_id, "local_id");
    uuid(registro.client_id, "client_id");
    uuid(registro.note_lineage_id, "note_lineage_id");
    uuid(registro.supersedes_id, "supersedes_id", true);
    uuid(registro.broker_id, "broker_id");
    uuid(registro.account_id, "account_id");
    uuid(registro.remote_id, "remote_id", true);
    hash(registro.content_sha256, "content_sha256");
    hash(registro.components_sha256, "components_sha256");
    hash(registro.components_payload_sha256, "components_payload_sha256");
    const contagens = validarContagens(registro.component_counts, "component_counts");
    if (registro.total_componentes !== contagens.total) {
      throw falha("CONTAGENS_INVALIDAS", "total_componentes", "total diverge das contagens");
    }
    validarLineMap(registro.line_map, "line_map");
    if (ESTADOS.indexOf(registro.estado) === -1) {
      throw falha("ESTADO_INVALIDO", "estado", "estado desconhecido");
    }
    if (!Number.isSafeInteger(registro.local_revision) || registro.local_revision < 1) {
      throw falha("REVISAO_INVALIDA", "local_revision", "revisao local positiva obrigatoria");
    }
    if (registro.remote_version !== null && registro.remote_version !== undefined) {
      inteiro(registro.remote_version, "remote_version", 1);
    }
    if (registro.estado === "synced") {
      uuid(registro.remote_id, "remote_id");
      inteiro(registro.remote_version, "remote_version", 1);
      iso(registro.synced_at, "synced_at");
      if (!registro.envelope || !registro.envelope_sha256) {
        throw falha("ENVELOPE_AUSENTE", "envelope", "nota sincronizada exige envelope guardado");
      }
    }
    if (registro.estado === "pending" || registro.estado === "indeterminate") {
      if (!registro.envelope || !registro.envelope_sha256) {
        throw falha("ENVELOPE_AUSENTE", "envelope", "estado exige envelope imutavel");
      }
    }
    if (registro.envelope) {
      if (!HASH_RE.test(String(registro.envelope_sha256 || ""))) {
        throw falha("HASH_INVALIDO", "envelope_sha256", "hash do envelope invalido");
      }
      validarEnvelopeBasico(registro.envelope, registro);
    } else if (registro.envelope_sha256 !== null && registro.envelope_sha256 !== undefined) {
      throw falha("ENVELOPE_INVALIDO", "envelope", "hash sem envelope");
    } else if (registro.envelope_sha256 !== null) {
      throw falha("ENVELOPE_INVALIDO", "envelope_sha256", "envelope sem hash");
    }
    if (registro.estado === "local" && registro.remote_id !== null) {
      throw falha("ESTADO_INVALIDO", "remote_id", "estado local nao pode ter remote_id");
    }
    iso(registro.updated_at, "updated_at");
    return registro;
  }

  function validarSnapshot(snapshot, owner) {
    if (!objetoSimples(snapshot)) {
      throw falha("SNAPSHOT_INVALIDO", "snapshot", "objeto obrigatorio");
    }
    if (snapshot.schema !== SCHEMA) {
      throw falha("SCHEMA_INVALIDO", "schema", "snapshot de outro schema");
    }
    if (snapshot.schema_version !== SCHEMA_VERSION) {
      throw falha("SCHEMA_VERSION_INVALIDA", "schema_version", "versao do snapshot nao suportada");
    }
    if (snapshot.owner !== owner) {
      throw falha("OWNER_DIVERGENTE", "owner", "snapshot de outro owner");
    }
    if (snapshot.chave_logica !== chaveLogica(owner)) {
      throw falha("CHAVE_INVALIDA", "chave_logica", "chave logica do snapshot invalida");
    }
    if (!Number.isSafeInteger(snapshot.revision) || snapshot.revision < 0) {
      throw falha("REVISAO_INVALIDA", "revision", "revisao do snapshot invalida");
    }
    if (!Array.isArray(snapshot.registros) || !Array.isArray(snapshot.journal)) {
      throw falha("SNAPSHOT_INVALIDO", "snapshot", "registros/journal precisam ser arrays");
    }
    const vistos = new Set();
    for (const registro of snapshot.registros) {
      validarRegistro(registro, owner);
      if (vistos.has(registro.local_id)) {
        throw falha("SNAPSHOT_INVALIDO", "registros", "local_id duplicado");
      }
      vistos.add(registro.local_id);
    }
    const vistosJournal = new Set();
    for (const entrada of snapshot.journal) {
      if (!objetoSimples(entrada) || entrada.owner !== owner) {
        throw falha("SNAPSHOT_INVALIDO", "journal", "entrada de journal invalida");
      }
      if (!Number.isSafeInteger(entrada.seq) || entrada.seq < 1) {
        throw falha("SNAPSHOT_INVALIDO", "journal", "seq invalido");
      }
      if (vistosJournal.has(entrada.seq)) {
        throw falha("SNAPSHOT_INVALIDO", "journal", "seq duplicado");
      }
      vistosJournal.add(entrada.seq);
      if (entrada.local_id !== null) uuid(entrada.local_id, "journal.local_id", true);
      if (entrada.de !== null && ESTADOS.indexOf(entrada.de) === -1) {
        throw falha("SNAPSHOT_INVALIDO", "journal", "estado de origem invalido");
      }
      if (entrada.para !== null && ESTADOS.indexOf(entrada.para) === -1) {
        throw falha("SNAPSHOT_INVALIDO", "journal", "estado de destino invalido");
      }
      iso(entrada.at, "journal.at");
    }
    return snapshot;
  }

  function exigirTransicao(registro, novoEstado) {
    const permitidos = TRANSICOES[registro.estado] || [];
    if (permitidos.indexOf(novoEstado) === -1) {
      throw falha("TRANSICAO_INVALIDA", "estado",
        "transicao " + registro.estado + " -> " + novoEstado + " nao permitida");
    }
  }

  function exigirRevisao(meta, expectedRevision, campo) {
    if (expectedRevision === undefined || expectedRevision === null) return;
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
      throw falha("REVISAO_INVALIDA", campo, "expectedRevision invalido");
    }
    if (meta.revision !== expectedRevision) {
      const erro = falha("CONCORRENCIA", campo, "revisao divergente");
      erro.revisao_atual = meta.revision;
      throw erro;
    }
  }

  function agoraIso(opcoes) {
    if (typeof opcoes === "function") return opcoes();
    return new Date().toISOString();
  }

  /* --------------------------------------------------------------------- */
  /* Backend em memoria (somente testes explicitos; nunca fallback)         */
  /* --------------------------------------------------------------------- */
  function criarBackendMemoria(opcoes) {
    opcoes = opcoes || {};
    const estado = { registros: new Map(), journal: new Map(), meta: new Map() };
    let fila = Promise.resolve();
    let falharProximaEscrita = null;

    function cloneMapa(m) {
      const novo = new Map();
      for (const [k, v] of m) novo.set(k, clonar(v));
      return novo;
    }

    function executar(owner, callback) {
      const anterior = {
        registros: cloneMapa(estado.registros),
        journal: cloneMapa(estado.journal),
        meta: cloneMapa(estado.meta)
      };
      const rascunho = {
        owner: owner,
        registros: cloneMapa(estado.registros),
        journal: cloneMapa(estado.journal),
        meta: cloneMapa(estado.meta),
        sujoRegistros: new Set(),
        sujoJournal: new Set(),
        sujoMeta: new Set(),
        definirRegistro: function (registro) {
          const chave = chaveRegistro(owner, registro.local_id);
          this.registros.set(chave, clonar(registro));
          this.sujoRegistros.add(chave);
        },
        removerRegistro: function (localId) {
          const chave = chaveRegistro(owner, localId);
          this.registros.delete(chave);
          this.sujoRegistros.add(chave);
        },
        adicionarJournal: function (entrada) {
          const chave = chaveJournal(owner, entrada.seq);
          this.journal.set(chave, clonar(entrada));
          this.sujoJournal.add(chave);
        },
        definirMeta: function (meta) {
          const chave = chaveMeta(owner);
          this.meta.set(chave, clonar(meta));
          this.sujoMeta.add(chave);
        }
      };
      try {
        const resultado = callback(rascunho);
        if (falharProximaEscrita) {
          const erro = falharProximaEscrita;
          falharProximaEscrita = null;
          throw erro;
        }
        estado.registros = rascunho.registros;
        estado.journal = rascunho.journal;
        estado.meta = rascunho.meta;
        return Promise.resolve(resultado);
      } catch (e) {
        estado.registros = anterior.registros;
        estado.journal = anterior.journal;
        estado.meta = anterior.meta;
        return Promise.reject(e);
      }
    }

    return {
      tipo: "memoria",
      transacao: function (owner, callback, opcoes) {
        const proximo = fila.then(function () {
          if (opcoes && opcoes.leitura) {
            return callback({
              owner: owner,
              registros: cloneMapa(estado.registros),
              journal: cloneMapa(estado.journal),
              meta: cloneMapa(estado.meta)
            });
          }
          return executar(owner, callback);
        });
        fila = proximo.catch(function () {});
        return proximo;
      },
      falharNaProximaEscrita: function (erro) {
        falharProximaEscrita = erro;
      },
      injetarRegistro: function (registro) {
        estado.registros.set(chaveRegistro(registro.owner, registro.local_id), clonar(registro));
      },
      injetarMeta: function (meta) {
        estado.meta.set(chaveMeta(meta.owner), clonar(meta));
      },
      inspecionar: function () {
        return {
          registros: Array.from(estado.registros.values()).map(clonar),
          journal: Array.from(estado.journal.values()).map(clonar),
          meta: Array.from(estado.meta.values()).map(clonar)
        };
      }
    };
  }

  /* --------------------------------------------------------------------- */
  /* Backend IndexedDB                                                      */
  /* --------------------------------------------------------------------- */
  function criarBackendIndexedDB(idbFactory, dbName) {
    if (!idbFactory || typeof idbFactory.open !== "function") {
      throw falha("IDB_INDISPONIVEL", "indexedDB", "IndexedDB indisponivel");
    }
    const nome = dbName || "fiscal-remoto-v1";
    let dbPromise = null;

    function abrirDb() {
      if (dbPromise) return dbPromise;
      dbPromise = new Promise(function (resolve, reject) {
        const req = idbFactory.open(nome, 1);
        req.onupgradeneeded = function () {
          const db = req.result;
          if (!db.objectStoreNames.contains("registros")) db.createObjectStore("registros");
          if (!db.objectStoreNames.contains("journal")) db.createObjectStore("journal");
          if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta");
        };
        req.onsuccess = function () { resolve(req.result); };
        req.onerror = function () { reject(req.error || new Error("IndexedDB open falhou")); };
        req.onblocked = function () { reject(new Error("IndexedDB bloqueado por outra aba")); };
      });
      return dbPromise;
    }

    function carregarStore(store) {
      return new Promise(function (resolve, reject) {
        const req = store.getAll();
        req.onsuccess = function () { resolve(req.result || []); };
        req.onerror = function () { reject(req.error); };
      });
    }

    return {
      tipo: "indexeddb",
      transacao: function (owner, callback, opcoes) {
        const modo = opcoes && opcoes.leitura ? "readonly" : "readwrite";
        return abrirDb().then(function (db) {
          return new Promise(function (resolve, reject) {
            const tx = db.transaction(["registros", "journal", "meta"], modo);
            const storeRegistros = tx.objectStore("registros");
            const storeJournal = tx.objectStore("journal");
            const storeMeta = tx.objectStore("meta");
            let registros, journal, meta;
            let pendentes = 3;
            let terminou = false;
            let resultado;

            function abortar(erro) {
              if (terminou) return;
              terminou = true;
              try { tx.abort(); } catch (_) {}
              reject(erro);
            }

            function pronto() {
              if (pendentes > 0) return;
              const rascunho = {
                owner: owner,
                registros: new Map(),
                journal: new Map(),
                meta: new Map(),
                definirRegistro: function (registro) {
                  this.registros.set(chaveRegistro(owner, registro.local_id), clonar(registro));
                },
                removerRegistro: function (localId) {
                  this.registros.delete(chaveRegistro(owner, localId));
                },
                adicionarJournal: function (entrada) {
                  this.journal.set(chaveJournal(owner, entrada.seq), clonar(entrada));
                },
                definirMeta: function (m) {
                  this.meta.set(chaveMeta(owner), clonar(m));
                }
              };
              for (const item of registros) rascunho.registros.set(item.chave, item.valor);
              for (const item of journal) rascunho.journal.set(item.chave, item.valor);
              for (const item of meta) rascunho.meta.set(item.chave, item.valor);
              try {
                resultado = callback(rascunho);
              } catch (e) {
                abortar(e);
                return;
              }
              if (opcoes && opcoes.leitura) {
                return;
              }
              try {
                const manterReg = new Set();
                for (const [k, v] of rascunho.registros) {
                  storeRegistros.put(v, k);
                  manterReg.add(k);
                }
                const manterJ = new Set();
                for (const [k, v] of rascunho.journal) {
                  storeJournal.put(v, k);
                  manterJ.add(k);
                }
                const manterM = new Set();
                for (const [k, v] of rascunho.meta) {
                  storeMeta.put(v, k);
                  manterM.add(k);
                }
                // Remocoes: somente chaves do owner.
                for (const item of registros) {
                  if (!manterReg.has(item.chave)) storeRegistros.delete(item.chave);
                }
                for (const item of journal) {
                  if (!manterJ.has(item.chave)) storeJournal.delete(item.chave);
                }
                for (const item of meta) {
                  if (!manterM.has(item.chave)) storeMeta.delete(item.chave);
                }
              } catch (e) {
                abortar(e);
                return;
              }
            }

            function carregar(store, destino) {
              const req = store.getAll();
              const chaves = store.getAllKeys();
              let valores, chavesValores;
              let prontos = 0;
              function concluir() {
                if (++prontos < 2) return;
                destino.length = 0;
                for (let i = 0; i < valores.length; i++) {
                  destino.push({ chave: chavesValores[i], valor: valores[i] });
                }
                pendentes--;
                pronto();
              }
              req.onsuccess = function () { valores = req.result || []; concluir(); };
              chaves.onsuccess = function () { chavesValores = chaves.result || []; concluir(); };
              req.onerror = function () { abortar(req.error); };
              chaves.onerror = function () { abortar(chaves.error); };
            }

            tx.oncomplete = function () {
              if (!terminou) {
                terminou = true;
                resolve(resultado);
              }
            };
            tx.onerror = function () {
              if (!terminou) {
                terminou = true;
                reject(tx.error || new Error("IndexedDB transaction error"));
              }
            };
            tx.onabort = function () {
              if (!terminou) {
                terminou = true;
                reject(tx.error || new Error("IndexedDB transaction abort"));
              }
            };

            registros = [];
            journal = [];
            meta = [];
            try {
              carregar(storeRegistros, registros);
              carregar(storeJournal, journal);
              carregar(storeMeta, meta);
            } catch (e) {
              abortar(e);
            }
          });
        });
      }
    };
  }

  /* --------------------------------------------------------------------- */
  /* Sidecar                                                                */
  /* --------------------------------------------------------------------- */
  function criarSidecar(opcoes) {
    opcoes = opcoes || {};
    const owner = uuid(opcoes.owner, "owner");
    const relogio = opcoes.agora || function () { return new Date().toISOString(); };
    const backend = opcoes.backend || criarBackendIndexedDB(
      opcoes.indexedDB || (typeof globalThis !== "undefined" ? globalThis.indexedDB : null),
      opcoes.dbName
    );

    function metaInicial() {
      return {
        schema: SCHEMA,
        schema_version: SCHEMA_VERSION,
        owner: owner,
        chave_logica: chaveLogica(owner),
        revision: 0,
        next_seq: 1,
        estado: "ok",
        updated_at: relogio()
      };
    }

    function obterMeta(rascunho) {
      let meta = rascunho.meta.get(chaveMeta(owner));
      if (!meta) {
        meta = metaInicial();
        rascunho.definirMeta(meta);
      }
      if (meta.schema !== SCHEMA || meta.schema_version !== SCHEMA_VERSION ||
          meta.owner !== owner || meta.chave_logica !== chaveLogica(owner)) {
        throw falha("CORRUPCAO", "meta", "metadata do sidecar invalida");
      }
      return meta;
    }

    function exigirMetaOk(meta) {
      if (meta.estado === "corrupted") {
        throw falha("CORRUPCAO", "meta", "sidecar marcado como corrompido");
      }
    }

    function registrosDoOwner(rascunho) {
      const prefixo = owner + ":";
      const lista = [];
      for (const [chave, valor] of rascunho.registros) {
        if (chave.indexOf(prefixo) === 0) {
          lista.push(validarRegistro(valor, owner));
        }
      }
      return lista;
    }

    function journalDoOwner(rascunho) {
      const prefixo = owner + ":j:";
      const lista = [];
      for (const [chave, valor] of rascunho.journal) {
        if (chave.indexOf(prefixo) === 0) lista.push(clonar(valor));
      }
      return lista.sort(function (a, b) { return a.seq - b.seq; });
    }

    function registrarEvento(rascunho, meta, entrada) {
      const seq = meta.next_seq;
      meta.next_seq = seq + 1;
      meta.revision = meta.revision + 1;
      meta.updated_at = relogio();
      rascunho.definirMeta(meta);
      rascunho.adicionarJournal(Object.assign({
        seq: seq,
        owner: owner,
        at: relogio()
      }, entrada));
      return seq;
    }

    function definirRegistro(rascunho, registro, meta) {
      registro.updated_at = relogio();
      rascunho.definirRegistro(registro);
      meta.updated_at = registro.updated_at;
      meta.revision = meta.revision + 1;
      rascunho.definirMeta(meta);
    }

    function persistirRegistro(rascunho, registro, meta) {
      validarRegistro(registro, owner);
      definirRegistro(rascunho, registro, meta);
    }

    function registroDoOwner(rascunho, localId) {
      const chave = chaveRegistro(owner, uuid(localId, "local_id"));
      const valor = rascunho.registros.get(chave);
      if (!valor) throw falha("NAO_ENCONTRADO", "local_id", "registro inexistente");
      return validarRegistro(valor, owner);
    }

    async function abrir() {
      return backend.transacao(owner, function (rascunho) {
        const meta = obterMeta(rascunho);
        const registros = registrosDoOwner(rascunho);
        const journal = journalDoOwner(rascunho);
        return {
          ok: true,
          owner: owner,
          chave_logica: chaveLogica(owner),
          schema: SCHEMA,
          schema_version: SCHEMA_VERSION,
          revision: meta.revision,
          registros: registros,
          journal: journal
        };
      });
    }

    async function lerSnapshot() {
      return backend.transacao(owner, function (rascunho) {
        const meta = rascunho.meta.get(chaveMeta(owner));
        const prefixo = owner + ":";
        const temRegistros = Array.from(rascunho.registros.keys()).some(function (chave) {
          return chave.indexOf(prefixo) === 0;
        });
        if (!meta) {
          if (temRegistros) {
            throw falha("CORRUPCAO", "meta", "registros sem metadata do sidecar");
          }
          return {
            schema: SCHEMA,
            schema_version: SCHEMA_VERSION,
            owner: owner,
            chave_logica: chaveLogica(owner),
            revision: 0,
            exported_at: relogio(),
            registros: [],
            journal: []
          };
        }
        if (meta.schema !== SCHEMA || meta.schema_version !== SCHEMA_VERSION ||
            meta.owner !== owner || meta.chave_logica !== chaveLogica(owner)) {
          throw falha("CORRUPCAO", "meta", "metadata do sidecar invalida");
        }
        return {
          schema: SCHEMA,
          schema_version: SCHEMA_VERSION,
          owner: owner,
          chave_logica: chaveLogica(owner),
          revision: meta.revision,
          exported_at: relogio(),
          registros: registrosDoOwner(rascunho),
          journal: journalDoOwner(rascunho)
        };
      }, { leitura: true });
    }

    async function lerSnapshotBruto() {
      return backend.transacao(owner, function (rascunho) {
        const meta = rascunho.meta.get(chaveMeta(owner));
        const prefixo = owner + ":";
        const registros = [];
        for (const [chave, valor] of rascunho.registros) {
          if (chave.indexOf(prefixo) === 0) registros.push(clonar(valor));
        }
        return {
          schema: SCHEMA,
          schema_version: SCHEMA_VERSION,
          owner: owner,
          chave_logica: chaveLogica(owner),
          revision: meta && Number.isSafeInteger(meta.revision) ? meta.revision : 0,
          exported_at: relogio(),
          registros: registros,
          journal: journalDoOwner(rascunho)
        };
      }, { leitura: true });
    }

    async function validar() {
      const lote = await backend.transacao(owner, function (rascunho) {
        const meta = obterMeta(rascunho);
        const prefixo = owner + ":";
        const brutos = [];
        for (const [chave, valor] of rascunho.registros) {
          if (chave.indexOf(prefixo) === 0) brutos.push({ chave: chave, valor: clonar(valor) });
        }
        return { meta: meta, revision: meta.revision, brutos: brutos };
      });
      const erros = [];
      const registros = [];
      for (const item of lote.brutos) {
        try {
          const registro = validarRegistro(item.valor, owner);
          if (registro.envelope && registro.envelope_sha256) {
            const hashAtual = await hashCanonico(registro.envelope);
            if (hashAtual !== registro.envelope_sha256) {
              erros.push({
                chave: item.chave,
                codigo: "ENVELOPE_ADULTERADO",
                mensagem: "envelope nao corresponde ao envelope_sha256 congelado"
              });
              continue;
            }
          }
          registros.push(registro);
        } catch (e) {
          erros.push({ chave: item.chave, codigo: e.codigo || "REGISTRO_INVALIDO", mensagem: e.message });
        }
      }
      if (erros.length > 0) {
        await backend.transacao(owner, function (rascunho) {
          const meta = obterMeta(rascunho);
          meta.estado = "corrupted";
          meta.updated_at = relogio();
          rascunho.definirMeta(meta);
          return null;
        });
      }
      return {
        ok: erros.length === 0,
        erros: erros,
        registros: registros,
        revision: lote.revision,
        estado: erros.length ? "corrupted" : "ok"
      };
    }

    async function registrarLocal(entrada, opcoesEnvio) {
      opcoesEnvio = opcoesEnvio || {};
      const localId = uuid(entrada.local_id, "local_id");
      const clientId = uuid(entrada.client_id, "client_id");
      const lineMap = validarLineMap(entrada.line_map, "line_map");
      const contagens = validarContagens(entrada.component_counts, "component_counts");
      const total = entrada.total_componentes === undefined
        ? contagens.total : inteiro(entrada.total_componentes, "total_componentes", 0, MAX_COMPONENTES);
      if (total !== contagens.total) {
        throw falha("CONTAGENS_INVALIDAS", "total_componentes", "total diverge das contagens");
      }
      const registro = {
        schema: SCHEMA,
        schema_version: SCHEMA_VERSION,
        owner: owner,
        local_id: localId,
        client_id: clientId,
        remote_id: null,
        remote_version: null,
        note_lineage_id: uuid(entrada.note_lineage_id, "note_lineage_id"),
        supersedes_id: uuid(entrada.supersedes_id, "supersedes_id", true),
        content_sha256: hash(entrada.content_sha256, "content_sha256"),
        components_sha256: hash(entrada.components_sha256, "components_sha256"),
        components_payload_sha256: hash(entrada.components_payload_sha256, "components_payload_sha256"),
        broker_id: uuid(entrada.broker_id, "broker_id"),
        account_id: uuid(entrada.account_id, "account_id"),
        line_map: lineMap,
        component_counts: contagens.contagens,
        total_componentes: total,
        estado: "local",
        last_error: null,
        synced_at: null,
        local_revision: 1,
        envelope: null,
        envelope_sha256: null,
        updated_at: relogio()
      };
      validarRegistro(registro, owner);
      return backend.transacao(owner, function (rascunho) {
        const meta = obterMeta(rascunho);
        exigirMetaOk(meta);
        exigirRevisao(meta, opcoesEnvio.expectedRevision, "expectedRevision");
        const chave = chaveRegistro(owner, localId);
        const existente = rascunho.registros.get(chave);
        if (existente) {
          validarRegistro(existente, owner);
          if (existente.client_id === clientId &&
              existente.content_sha256 === registro.content_sha256 &&
              existente.components_sha256 === registro.components_sha256 &&
              existente.components_payload_sha256 === registro.components_payload_sha256) {
            return { ok: true, idempotente: true, registro: existente, revision: meta.revision };
          }
          throw falha("REGISTRO_EXISTENTE", "local_id", "local_id ja registrado com outro conteudo");
        }
        registrarEvento(rascunho, meta, {
          tipo: "registro",
          local_id: localId,
          de: null,
          para: "local",
          envelope_sha256: null,
          motivo: "registro local"
        });
        persistirRegistro(rascunho, registro, meta);
        return { ok: true, idempotente: false, registro: registro, revision: meta.revision };
      });
    }

    async function prepararEnvio(localId, envelope, opcoesEnvio) {
      opcoesEnvio = opcoesEnvio || {};
      const envelopeHash = await hashCanonico(envelope);
      return backend.transacao(owner, function (rascunho) {
        const meta = obterMeta(rascunho);
        exigirMetaOk(meta);
        exigirRevisao(meta, opcoesEnvio.expectedRevision, "expectedRevision");
        const registro = registroDoOwner(rascunho, localId);
        if (registro.estado === "pending") {
          if (registro.envelope_sha256 === envelopeHash) {
            return { ok: true, idempotente: true, registro: registro, revision: meta.revision };
          }
          throw falha("ENVELOPE_IMUTAVEL", "envelope", "pending ja tem outro envelope");
        }
        if (registro.estado !== "local") {
          throw falha("TRANSICAO_INVALIDA", "estado",
            "preparar envio exige estado local; atual=" + registro.estado);
        }
        if (registro.envelope_sha256 !== null) {
          throw falha("ENVELOPE_IMUTAVEL", "envelope", "registro ja possui envelope congelado");
        }
        validarEnvelopeBasico(envelope, registro);
        registro.envelope = clonar(envelope);
        registro.envelope_sha256 = envelopeHash;
        registro.estado = "pending";
        registro.last_error = null;
        validarRegistro(registro, owner);
        registrarEvento(rascunho, meta, {
          tipo: "transicao",
          local_id: registro.local_id,
          de: "local",
          para: "pending",
          envelope_sha256: envelopeHash,
          motivo: opcoesEnvio.motivo || "envelope persistido antes do envio"
        });
        persistirRegistro(rascunho, registro, meta);
        return { ok: true, idempotente: false, registro: registro, revision: meta.revision };
      });
    }

    async function podeIniciarRpc(localId) {
      const pre = await backend.transacao(owner, function (rascunho) {
        obterMeta(rascunho);
        const registro = registroDoOwner(rascunho, localId);
        return registro;
      });
      if (pre.estado !== "pending" || !pre.envelope || !pre.envelope_sha256) {
        return { ok: false, motivo: "registro nao esta pending com envelope" };
      }
      let hashAtual;
      try {
        hashAtual = await hashCanonico(pre.envelope);
      } catch (e) {
        return { ok: false, motivo: "envelope nao pode ser verificado: " + e.message };
      }
      if (hashAtual !== pre.envelope_sha256) {
        return {
          ok: false,
          motivo: "envelope adulterado",
          codigo: "ENVELOPE_ADULTERADO"
        };
      }
      return backend.transacao(owner, function (rascunho) {
        obterMeta(rascunho);
        const registro = registroDoOwner(rascunho, localId);
        if (registro.estado !== "pending" ||
            registro.envelope_sha256 !== hashAtual) {
          return { ok: false, motivo: "registro mudou durante a verificacao do envelope" };
        }
        if (stringifyCanonico(registro.envelope) !== stringifyCanonico(pre.envelope)) {
          return { ok: false, motivo: "envelope mudou durante a verificacao", codigo: "ENVELOPE_ADULTERADO" };
        }
        const journal = journalDoOwner(rascunho);
        const confirmado = journal.some(function (entrada) {
          return entrada.local_id === registro.local_id &&
            entrada.para === "pending" &&
            entrada.envelope_sha256 === registro.envelope_sha256;
        });
        return {
          ok: confirmado,
          motivo: confirmado ? "journal confirmado" : "journal nao confirmado",
          registro: registro
        };
      });
    }

    async function marcarIndeterminado(localId, dados, opcoesEnvio) {
      dados = dados || {};
      opcoesEnvio = opcoesEnvio || {};
      return backend.transacao(owner, function (rascunho) {
        const meta = obterMeta(rascunho);
        exigirMetaOk(meta);
        exigirRevisao(meta, opcoesEnvio.expectedRevision, "expectedRevision");
        const registro = registroDoOwner(rascunho, localId);
        exigirTransicao(registro, "indeterminate");
        if (!registro.envelope || !registro.envelope_sha256) {
          throw falha("ENVELOPE_AUSENTE", "envelope", "indeterminate exige envelope congelado");
        }
        const anterior = registro.estado;
        registro.estado = "indeterminate";
        registro.last_error = dados.erro ? String(dados.erro).slice(0, 2000) : "resultado indeterminado";
        registrarEvento(rascunho, meta, {
          tipo: "transicao",
          local_id: registro.local_id,
          de: anterior,
          para: "indeterminate",
          envelope_sha256: registro.envelope_sha256,
          motivo: registro.last_error
        });
        persistirRegistro(rascunho, registro, meta);
        return { ok: true, registro: registro, revision: meta.revision };
      });
    }

    async function marcarConflito(localId, dados, opcoesEnvio) {
      dados = dados || {};
      opcoesEnvio = opcoesEnvio || {};
      return backend.transacao(owner, function (rascunho) {
        const meta = obterMeta(rascunho);
        exigirMetaOk(meta);
        exigirRevisao(meta, opcoesEnvio.expectedRevision, "expectedRevision");
        const registro = registroDoOwner(rascunho, localId);
        exigirTransicao(registro, "conflict");
        const anterior = registro.estado;
        registro.estado = "conflict";
        registro.last_error = String(dados.motivo || "conflito de identidade/hash").slice(0, 2000);
        registrarEvento(rascunho, meta, {
          tipo: "transicao",
          local_id: registro.local_id,
          de: anterior,
          para: "conflict",
          envelope_sha256: registro.envelope_sha256 || null,
          motivo: registro.last_error
        });
        persistirRegistro(rascunho, registro, meta);
        return { ok: true, registro: registro, revision: meta.revision };
      });
    }

    async function marcarErro(localId, dados, opcoesEnvio) {
      dados = dados || {};
      opcoesEnvio = opcoesEnvio || {};
      return backend.transacao(owner, function (rascunho) {
        const meta = obterMeta(rascunho);
        exigirMetaOk(meta);
        exigirRevisao(meta, opcoesEnvio.expectedRevision, "expectedRevision");
        const registro = registroDoOwner(rascunho, localId);
        exigirTransicao(registro, "error");
        const anterior = registro.estado;
        registro.estado = "error";
        registro.last_error = String(dados.erro || "erro de validacao").slice(0, 2000);
        registrarEvento(rascunho, meta, {
          tipo: "transicao",
          local_id: registro.local_id,
          de: anterior,
          para: "error",
          envelope_sha256: registro.envelope_sha256 || null,
          motivo: registro.last_error
        });
        persistirRegistro(rascunho, registro, meta);
        return { ok: true, registro: registro, revision: meta.revision };
      });
    }

    function validarProva(registro, prova) {
      if (!objetoSimples(prova)) {
        throw falha("PROVA_INVALIDA", "prova", "prova de sincronizacao obrigatoria");
      }
      uuid(prova.remote_id, "prova.remote_id");
      inteiro(prova.remote_version, "prova.remote_version", 1);
      if (prova.client_id !== registro.client_id) {
        throw falha("PROVA_DIVERGENTE", "client_id", "client_id remoto diverge");
      }
      if (prova.owner !== registro.owner) {
        throw falha("PROVA_DIVERGENTE", "owner", "owner remoto diverge");
      }
      if (prova.content_sha256 !== registro.content_sha256) {
        throw falha("PROVA_DIVERGENTE", "content_sha256", "hash de conteudo diverge");
      }
      if (prova.components_sha256 !== registro.components_sha256) {
        throw falha("PROVA_DIVERGENTE", "components_sha256", "hash de componentes diverge");
      }
      if (prova.components_payload_sha256 !== registro.components_payload_sha256) {
        throw falha("PROVA_DIVERGENTE", "components_payload_sha256", "hash do payload diverge");
      }
      if (prova.supersedes_id !== registro.supersedes_id) {
        throw falha("PROVA_DIVERGENTE", "supersedes_id", "supersedes_id diverge");
      }
      if (prova.note_status !== "lancada") {
        throw falha("PROVA_DIVERGENTE", "note_status", "nota remota nao esta vigente");
      }
      if (prova.note_lineage_id !== registro.note_lineage_id) {
        throw falha("PROVA_DIVERGENTE", "note_lineage_id", "linhagem remota diverge");
      }
      return true;
    }

    async function confirmarSincronizacao(localId, prova, opcoesEnvio) {
      opcoesEnvio = opcoesEnvio || {};
      return backend.transacao(owner, function (rascunho) {
        const meta = obterMeta(rascunho);
        exigirMetaOk(meta);
        exigirRevisao(meta, opcoesEnvio.expectedRevision, "expectedRevision");
        const registro = registroDoOwner(rascunho, localId);
        if (registro.estado === "synced") {
          if (registro.remote_id === prova.remote_id &&
              registro.remote_version === prova.remote_version &&
              registro.content_sha256 === prova.content_sha256 &&
              registro.components_sha256 === prova.components_sha256) {
            return { ok: true, idempotente: true, registro: registro, revision: meta.revision };
          }
          throw falha("CONFLITO", "synced", "nota ja sincronizada com outra prova");
        }
        if (registro.estado === "conflict" && opcoesEnvio.decisaoHumana !== true) {
          throw falha("DECISAO_HUMANA", "conflict", "saida de conflict exige decisao humana explicita");
        }
        if (registro.estado === "indeterminate" && opcoesEnvio.reconciliacaoConfirmada !== true) {
          throw falha("RECONCILIACAO", "indeterminate", "indeterminate exige reconciliacao confirmada");
        }
        exigirTransicao(registro, "synced");
        validarProva(registro, prova);
        const anterior = registro.estado;
        registro.estado = "synced";
        registro.remote_id = prova.remote_id;
        registro.remote_version = prova.remote_version;
        registro.synced_at = relogio();
        registro.last_error = null;
        registrarEvento(rascunho, meta, {
          tipo: "transicao",
          local_id: registro.local_id,
          de: anterior,
          para: "synced",
          envelope_sha256: registro.envelope_sha256,
          motivo: "sincronizacao confirmada"
        });
        persistirRegistro(rascunho, registro, meta);
        return { ok: true, registro: registro, revision: meta.revision };
      });
    }

    async function reconciliar(localId, resultado, opcoesEnvio) {
      opcoesEnvio = opcoesEnvio || {};
      if (!objetoSimples(resultado) || REPORT_STATUS.indexOf(resultado.status) === -1) {
        throw falha("RESULTADO_INVALIDO", "resultado", "status de reconciliacao invalido");
      }
      if (resultado.owner !== undefined && resultado.owner !== owner) {
        throw falha("OWNER_DIVERGENTE", "resultado.owner", "resultado de outro owner");
      }
      if (resultado.client_id !== undefined) {
        // conferido no backend contra o registro
      }
      return backend.transacao(owner, function (rascunho) {
        const meta = obterMeta(rascunho);
        exigirMetaOk(meta);
        exigirRevisao(meta, opcoesEnvio.expectedRevision, "expectedRevision");
        const registro = registroDoOwner(rascunho, localId);
        if (resultado.client_id !== undefined && resultado.client_id !== registro.client_id) {
          throw falha("PROVA_DIVERGENTE", "client_id", "client_id do resultado diverge");
        }

        if (resultado.status === "encontrado_correspondente") {
          if (registro.estado === "conflict" && opcoesEnvio.decisaoHumana !== true) {
            throw falha("DECISAO_HUMANA", "conflict", "reconciliacao de conflict exige decisao humana");
          }
          validarProva(registro, resultado.prova || resultado);
          if (registro.estado === "pending" || registro.estado === "indeterminate" ||
              registro.estado === "conflict") {
            const anterior = registro.estado;
            registro.estado = "synced";
            registro.remote_id = (resultado.prova || resultado).remote_id;
            registro.remote_version = (resultado.prova || resultado).remote_version;
            registro.synced_at = relogio();
            registro.last_error = null;
            registrarEvento(rascunho, meta, {
              tipo: "reconciliacao",
              local_id: registro.local_id,
              de: anterior,
              para: "synced",
              envelope_sha256: registro.envelope_sha256,
              motivo: "reconciliacao read-only confirmou identidade e hashes"
            });
            persistirRegistro(rascunho, registro, meta);
            return { ok: true, estado: "synced", registro: registro, revision: meta.revision };
          }
          throw falha("TRANSICAO_INVALIDA", "estado", "estado atual nao aceita reconciliacao positiva");
        }

        if (resultado.status === "nao_encontrado") {
          // Nao muda automaticamente pending/indeterminate para synced.
          registro.last_error = "reconciliacao: nao encontrado no remoto";
          registrarEvento(rascunho, meta, {
            tipo: "reconciliacao",
            local_id: registro.local_id,
            de: registro.estado,
            para: registro.estado,
            envelope_sha256: registro.envelope_sha256 || null,
            motivo: registro.last_error
          });
          persistirRegistro(rascunho, registro, meta);
          return {
            ok: true,
            estado: registro.estado,
            nao_encontrado: true,
            retry_permitido: registro.estado === "indeterminate",
            registro: registro,
            revision: meta.revision
          };
        }

        const conflito = resultado.status === "encontrado_hash_divergente" ||
          resultado.status === "identidade_divergente" ||
          resultado.status === "substituida" ||
          resultado.status === "duplicidade_ambiguidade";
        if (!conflito) {
          throw falha("RESULTADO_INVALIDO", "resultado", "status nao tratado");
        }
        const anterior = registro.estado;
        registro.estado = "conflict";
        registro.last_error = "reconciliacao: " + resultado.status;
        registrarEvento(rascunho, meta, {
          tipo: "reconciliacao",
          local_id: registro.local_id,
          de: anterior,
          para: "conflict",
          envelope_sha256: registro.envelope_sha256 || null,
          motivo: registro.last_error
        });
        persistirRegistro(rascunho, registro, meta);
        return {
          ok: true,
          estado: "conflict",
          conflito: resultado.status,
          registro: registro,
          revision: meta.revision
        };
      });
    }

    async function permitirRetry(localId, dados, opcoesEnvio) {
      dados = dados || {};
      opcoesEnvio = opcoesEnvio || {};
      return backend.transacao(owner, function (rascunho) {
        const meta = obterMeta(rascunho);
        exigirMetaOk(meta);
        exigirRevisao(meta, opcoesEnvio.expectedRevision, "expectedRevision");
        const registro = registroDoOwner(rascunho, localId);
        if (registro.estado !== "indeterminate") {
          throw falha("TRANSICAO_INVALIDA", "estado", "retry exige indeterminate");
        }
        if (dados.remoteAbsent !== true) {
          throw falha("AUSENCIA_NAO_COMPROVADA", "remoteAbsent", "retry exige ausencia remota comprovada");
        }
        if (dados.envelope_sha256 !== undefined && dados.envelope_sha256 !== null &&
            dados.envelope_sha256 !== registro.envelope_sha256) {
          throw falha("ENVELOPE_IMUTAVEL", "envelope", "retry com envelope diferente");
        }
        if (!registro.envelope || !registro.envelope_sha256) {
          throw falha("ENVELOPE_AUSENTE", "envelope", "retry sem envelope original");
        }
        registro.estado = "pending";
        registro.last_error = null;
        registrarEvento(rascunho, meta, {
          tipo: "transicao",
          local_id: registro.local_id,
          de: "indeterminate",
          para: "pending",
          envelope_sha256: registro.envelope_sha256,
          motivo: "ausencia remota comprovada; envelope original mantido"
        });
        persistirRegistro(rascunho, registro, meta);
        return { ok: true, registro: registro, revision: meta.revision };
      });
    }

    async function resolverConflito(localId, dados, opcoesEnvio) {
      dados = dados || {};
      opcoesEnvio = opcoesEnvio || {};
      if (dados.decisaoHumana !== true) {
        throw falha("DECISAO_HUMANA", "decisaoHumana", "resolucao de conflito exige decisao humana");
      }
      const novoEstado = dados.novoEstado;
      if (["pending", "synced", "error"].indexOf(novoEstado) === -1) {
        throw falha("ESTADO_INVALIDO", "novoEstado", "estado de destino invalido");
      }
      return backend.transacao(owner, function (rascunho) {
        const meta = obterMeta(rascunho);
        exigirMetaOk(meta);
        exigirRevisao(meta, opcoesEnvio.expectedRevision, "expectedRevision");
        const registro = registroDoOwner(rascunho, localId);
        if (registro.estado !== "conflict") {
          throw falha("TRANSICAO_INVALIDA", "estado", "resolucao exige conflict");
        }
        exigirTransicao(registro, novoEstado);
        const anterior = registro.estado;
        if (novoEstado === "synced") {
          validarProva(registro, dados.prova);
          registro.remote_id = dados.prova.remote_id;
          registro.remote_version = dados.prova.remote_version;
          registro.synced_at = relogio();
        }
        if (novoEstado === "pending" && !registro.envelope) {
          throw falha("ENVELOPE_AUSENTE", "envelope", "pending exige envelope");
        }
        registro.estado = novoEstado;
        registro.last_error = null;
        registrarEvento(rascunho, meta, {
          tipo: "decisao_humana",
          local_id: registro.local_id,
          de: anterior,
          para: novoEstado,
          envelope_sha256: registro.envelope_sha256 || null,
          motivo: String(dados.motivo || "decisao humana").slice(0, 2000)
        });
        persistirRegistro(rascunho, registro, meta);
        return { ok: true, registro: registro, revision: meta.revision };
      });
    }

    async function novaVersao(localIdOriginal, entrada, opcoesEnvio) {
      opcoesEnvio = opcoesEnvio || {};
      const novoLocal = uuid(entrada.local_id, "local_id");
      const novoClient = uuid(entrada.client_id, "client_id");
      return backend.transacao(owner, function (rascunho) {
        const meta = obterMeta(rascunho);
        exigirMetaOk(meta);
        exigirRevisao(meta, opcoesEnvio.expectedRevision, "expectedRevision");
        const original = registroDoOwner(rascunho, localIdOriginal);
        const correcaoDeConflito = original.estado === "conflict";
        if (original.estado !== "synced" &&
            !(correcaoDeConflito && opcoesEnvio.decisaoHumana === true)) {
          throw falha("TRANSICAO_INVALIDA", "estado",
            "nova versao exige nota synced ou conflict com decisao humana");
        }
        if (novoLocal === original.local_id || novoClient === original.client_id) {
          throw falha("IDENTIDADE_REUTILIZADA", "local_id/client_id", "nova versao exige nova identidade");
        }
        let supersedes = original.remote_id;
        if (correcaoDeConflito && supersedes === null) {
          supersedes = uuid(entrada.supersedes_id, "supersedes_id", true);
          if (supersedes === null) supersedes = original.supersedes_id;
          if (supersedes === null) {
            throw falha("LINHAGEM_AUSENTE", "supersedes_id",
              "correcao de conflict sem remote_id exige supersedes_id remoto");
          }
        }
        if (rascunho.registros.has(chaveRegistro(owner, novoLocal))) {
          throw falha("REGISTRO_EXISTENTE", "local_id", "nova identidade ja existe");
        }
        const contagens = validarContagens(entrada.component_counts, "component_counts");
        const registro = {
          schema: SCHEMA,
          schema_version: SCHEMA_VERSION,
          owner: owner,
          local_id: novoLocal,
          client_id: novoClient,
          remote_id: null,
          remote_version: null,
          note_lineage_id: original.note_lineage_id,
          supersedes_id: supersedes,
          content_sha256: hash(entrada.content_sha256, "content_sha256"),
          components_sha256: hash(entrada.components_sha256, "components_sha256"),
          components_payload_sha256: hash(entrada.components_payload_sha256, "components_payload_sha256"),
          broker_id: uuid(entrada.broker_id || original.broker_id, "broker_id"),
          account_id: uuid(entrada.account_id || original.account_id, "account_id"),
          line_map: validarLineMap(entrada.line_map, "line_map"),
          component_counts: contagens.contagens,
          total_componentes: contagens.total,
          estado: "local",
          last_error: null,
          synced_at: null,
          local_revision: (original.local_revision || 1) + 1,
          envelope: null,
          envelope_sha256: null,
          updated_at: relogio()
        };
        validarRegistro(registro, owner);
        registrarEvento(rascunho, meta, {
          tipo: "nova_versao",
          local_id: original.local_id,
          de: original.estado,
          para: original.estado,
          envelope_sha256: original.envelope_sha256 || null,
          motivo: "nova versao " + novoLocal + " gerada; original preservada"
        });
        registrarEvento(rascunho, meta, {
          tipo: "registro",
          local_id: novoLocal,
          de: null,
          para: "local",
          envelope_sha256: null,
          motivo: "correcao da linhagem " + original.note_lineage_id
        });
        persistirRegistro(rascunho, registro, meta);
        return { ok: true, registro: registro, original: original, revision: meta.revision };
      });
    }

    async function exportar() {
      const snapshot = await backend.transacao(owner, function (rascunho) {
        const meta = obterMeta(rascunho);
        const registros = registrosDoOwner(rascunho);
        const journal = journalDoOwner(rascunho);
        return {
          schema: SCHEMA,
          schema_version: SCHEMA_VERSION,
          owner: owner,
          chave_logica: chaveLogica(owner),
          revision: meta.revision,
          exported_at: relogio(),
          registros: registros,
          journal: journal
        };
      }, { leitura: true });
      await validarHashesEnvelopes(snapshot.registros);
      return snapshot;
    }

    async function substituirSnapshot(snapshot, opcoesRestauracao) {
      opcoesRestauracao = opcoesRestauracao || {};
      validarSnapshot(snapshot, owner);
      await validarHashesEnvelopes(snapshot.registros);
      const estrategia = opcoesRestauracao.estrategia;
      if (estrategia !== "substituir" && estrategia !== "merge") {
        throw falha("ESTRATEGIA_OBRIGATORIA", "estrategia", "informe substituir ou merge");
      }
      return backend.transacao(owner, function (rascunho) {
        const meta = obterMeta(rascunho);
        exigirRevisao(meta, opcoesRestauracao.expectedRevision, "expectedRevision");
        const atuais = new Map();
        for (const [chave, valor] of rascunho.registros) {
          if (chave.indexOf(owner + ":") === 0 && objetoSimples(valor) &&
              typeof valor.local_id === "string") {
            atuais.set(valor.local_id, valor);
          }
        }
        const entrantes = new Map();
        for (const registro of snapshot.registros) entrantes.set(registro.local_id, registro);
        const preservados = [];
        const conflitos = [];
        const resultado = new Map();

        if (estrategia === "substituir") {
          for (const [localId, atual] of atuais) {
            if (["pending", "indeterminate", "conflict"].indexOf(atual.estado) !== -1 &&
                !entrantes.has(localId)) {
              resultado.set(localId, atual);
              preservados.push(localId);
            }
          }
          for (const [localId, entrante] of entrantes) {
            const atual = atuais.get(localId);
            if (atual && ["pending", "indeterminate", "conflict"].indexOf(atual.estado) !== -1 &&
                !(opcoesRestauracao.forcar === true && opcoesRestauracao.decisaoHumana === true)) {
              resultado.set(localId, atual);
              preservados.push(localId);
            } else if (atual && atual.client_id !== entrante.client_id) {
              resultado.set(localId, atual);
              conflitos.push({ local_id: localId, motivo: "client_id divergente" });
            } else if (atual && atual.local_revision > entrante.local_revision) {
              resultado.set(localId, atual);
              preservados.push(localId);
            } else {
              resultado.set(localId, entrante);
            }
          }
        } else {
          for (const [localId, atual] of atuais) resultado.set(localId, atual);
          for (const [localId, entrante] of entrantes) {
            const atual = resultado.get(localId);
            if (!atual) {
              resultado.set(localId, entrante);
              continue;
            }
            if (atual.client_id !== entrante.client_id ||
                atual.content_sha256 !== entrante.content_sha256 ||
                atual.components_sha256 !== entrante.components_sha256) {
              conflitos.push({ local_id: localId, motivo: "registro divergente" });
              continue;
            }
            if (["pending", "indeterminate", "conflict"].indexOf(atual.estado) !== -1) {
              preservados.push(localId);
              continue;
            }
            if (entrante.local_revision > atual.local_revision) {
              resultado.set(localId, entrante);
            }
          }
        }

        if (opcoesRestauracao.falharEmConflito === true && conflitos.length > 0) {
          throw falha(
            "CONFLITO_RESTAURACAO",
            "conflito",
            "restauracao substituir recusada por conflito de identidade"
          );
        }

        // Reconstroi somente registros do owner; journal e substituido pelo do snapshot.
        for (const localId of Array.from(atuais.keys())) rascunho.removerRegistro(localId);
        for (const registro of resultado.values()) rascunho.definirRegistro(registro);

        const prefixoJournal = owner + ":j:";
        for (const chave of Array.from(rascunho.journal.keys())) {
          if (chave.indexOf(prefixoJournal) === 0) rascunho.journal.delete(chave);
        }
        let maxSeq = 0;
        for (const entrada of snapshot.journal) {
          rascunho.adicionarJournal(entrada);
          if (entrada.seq > maxSeq) maxSeq = entrada.seq;
        }
        meta.revision = meta.revision + 1;
        meta.next_seq = Math.max(meta.next_seq, maxSeq + 1);
        meta.estado = "ok";
        meta.last_error = null;
        meta.updated_at = relogio();
        rascunho.definirMeta(meta);
        rascunho.adicionarJournal({
          seq: meta.next_seq,
          owner: owner,
          at: relogio(),
          tipo: "restauracao",
          local_id: null,
          de: null,
          para: null,
          envelope_sha256: null,
          motivo: "snapshot restaurado por " + estrategia
        });
        meta.next_seq = meta.next_seq + 1;
        meta.revision = meta.revision + 1;
        rascunho.definirMeta(meta);

        return {
          ok: true,
          estrategia: estrategia,
          preservados: preservados,
          conflitos: conflitos,
          registros: Array.from(resultado.values()),
          revision: meta.revision
        };
      });
    }

    return Object.freeze({
      SCHEMA: SCHEMA,
      SCHEMA_VERSION: SCHEMA_VERSION,
      MAX_COMPONENTES: MAX_COMPONENTES,
      owner: owner,
      chave_logica: chaveLogica(owner),
      backend_tipo: backend.tipo,
      abrir: abrir,
      lerSnapshot: lerSnapshot,
    lerSnapshotBruto: lerSnapshotBruto,
      validar: validar,
      registrarLocal: registrarLocal,
      prepararEnvio: prepararEnvio,
      podeIniciarRpc: podeIniciarRpc,
      marcarIndeterminado: marcarIndeterminado,
      marcarConflito: marcarConflito,
      marcarErro: marcarErro,
      confirmarSincronizacao: confirmarSincronizacao,
      reconciliar: reconciliar,
      permitirRetry: permitirRetry,
      resolverConflito: resolverConflito,
      novaVersao: novaVersao,
      exportar: exportar,
      substituirSnapshot: substituirSnapshot
    });
  }

  return Object.freeze({
    SCHEMA: SCHEMA,
    SCHEMA_VERSION: SCHEMA_VERSION,
    KEY_PREFIX: KEY_PREFIX,
    MAX_COMPONENTES: MAX_COMPONENTES,
    ESTADOS: ESTADOS,
    TRANSICOES: TRANSICOES,
    COLECOES: COLECOES,
    REPORT_STATUS: REPORT_STATUS,
    FiscalRemotoError: FiscalRemotoError,
    chaveLogica: chaveLogica,
    contarComponentes: contarComponentes,
    stringifyCanonico: stringifyCanonico,
    hashCanonico: hashCanonico,
    sha256Texto: sha256Texto,
    validarHashesEnvelopes: validarHashesEnvelopes,
    validarRegistro: validarRegistro,
    validarSnapshot: validarSnapshot,
    criarBackendMemoria: criarBackendMemoria,
    criarBackendIndexedDB: criarBackendIndexedDB,
    criarSidecar: criarSidecar
  });
});

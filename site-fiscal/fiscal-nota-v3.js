/* Adaptador puro da RPC fiscal.create_note_v3.
 *
 * Nao le armazenamento local, nao usa DOM, nao faz fetch, nao cria cliente
 * Supabase e nao chama RPC. Recebe a nota local (schema fiscal-site-v1) e
 * metadados
 * remotos explicitos (owner, broker, conta, instrumentos e linhagem) e devolve
 * o payload v3 ou uma lista estruturada de bloqueios.
 *
 * Regras principais:
 *   - somente notas acoes_a_vista; futuros ficam locais;
 *   - source manual nesta fase; PDF importado bloqueia por proveniencia;
 *   - uma unica fonte canonica de custos: resumo ou taxa por linha;
 *   - IRRF separado de custos, com ausencia/zero/positivo distinguidos;
 *   - total bruto positivo, total liquido assinado e conferencia independente;
 *   - UUIDv5 deterministico por owner/nota/versao/linha;
 *   - limite operacional de 1.000 componentes;
 *   - nenhuma escrita de dados e nenhuma alteracao do objeto local.
 */
(function (root, factory) {
  "use strict";
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FiscalNotaV3 = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (root) {
  "use strict";

  const v2 = (typeof module === "object" && module.exports && typeof require === "function")
    ? require("./fiscal-nota-v2.js")
    : (root && root.FiscalNotaV2);
  const componentes = (typeof module === "object" && module.exports && typeof require === "function")
    ? require("./fiscal-componentes.js")
    : (root && root.FiscalComponentes);

  if (!v2 || typeof v2.uuidV5 !== "function" ||
      typeof v2.parseCentavosLocal !== "function" ||
      typeof v2.parsePrecoUnitario !== "function" ||
      typeof v2.normalizarTicker !== "function" ||
      typeof v2.centavosParaReais !== "function" ||
      typeof v2.contarBytesUtf8 !== "function") {
    throw new Error("FiscalNotaV2 indisponivel para o adaptador v3.");
  }
  if (!componentes || typeof componentes.contarComponentes !== "function" ||
      typeof componentes.validarLimitesColecoes !== "function") {
    throw new Error("FiscalComponentes indisponivel para o adaptador v3.");
  }

  const SCHEMA = "fiscal-nota-v3";
  const MAX_LINHAS = 2000;
  const MAX_CONTENT_BYTES = 1024 * 1024;
  const MAX_COLECOES_BYTES = 2 * 1024 * 1024;
  /* Margem conservadora para a representacao jsonb::text do PostgreSQL,
     que inclui espacos apos ':' e ',' e pode ordenar chaves. O limite real
     do SQL e 1 MiB para o conteudo e 2 MiB para as colecoes. */
  const MARGEM_BYTES = 128 * 1024;
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  const ID_LOCAL_RE = /^[A-Za-z0-9_-]{1,128}$/;
  const TICKER_RE = /^(?=.*[A-Z])[A-Z0-9][A-Z0-9 .-]{0,19}$/;
  const NOTE_NUMBER_RE = /^[A-Za-z0-9./-]{1,32}$/;
  const GROUP_KEY_RE = /^[A-Za-z0-9_-]{1,64}$/;
  const ITEM_KEY_RE = /^[A-Za-z0-9_.:-]{1,128}$/;
  const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

  const ARGUMENT_KEYS = [
    "p_client_id", "p_content", "p_costs", "p_irrf", "p_irrf_groups",
    "p_documents", "p_position_groups", "p_custody_transfers",
    "p_supersedes_id", "p_correction_reason", "p_allocations"
  ];
  const CONTENT_KEYS = ["schema", "header", "lines", "summary"];
  const HEADER_KEYS = [
    "account_id", "account_label", "broker_id", "irrf_section_status",
    "market", "mode", "note_lineage_id", "note_number", "note_sheet",
    "source", "source_import_id", "trade_date"
  ];
  const LINE_KEYS = [
    "client_line_id", "direction", "executed_at", "execution_time_status",
    "gross_value", "line_lineage_id", "line_number", "lot_type", "market",
    "modality_original", "operational_strategy", "position_group_key",
    "price", "quantity", "side", "supersedes_line_id", "tax_modality", "ticker"
  ];
  const SUMMARY_KEYS = [
    "gross_value", "total_conference", "total_costs", "total_net",
    "total_purchases", "total_sales"
  ];
  const COST_KEYS = [
    "item_key", "item_kind", "original_label", "normalized_code", "section",
    "line_number", "parent_key", "amount_cents", "direction", "read_status",
    "financial_reconciliation_treatment", "tax_cost_treatment", "source_text",
    "justification", "documentary_reference", "normative_reference", "import_row_id"
  ];
  const IRRF_KEYS = [
    "source_kind", "source_item_key", "tax_modality", "read_status",
    "document_value_cents", "document_base_cents", "calculated_value_cents",
    "withheld_value_cents", "compensable_balance_cents", "net_treatment",
    "group_key", "import_row_id", "evidence_document_id", "trade_line_number"
  ];
  const IRRF_GROUP_KEYS = ["group_key", "status"];
  const DOCUMENT_KEYS = ["document_id", "role", "import_id", "notes"];
  const POSITION_GROUP_KEYS = [
    "group_key", "ticker", "lot_type", "operational_strategy", "status", "notes"
  ];
  const TRANSFER_KEYS = [
    "from_account_id", "to_account_id", "ticker", "quantity",
    "transferred_cost_basis_cents", "cost_status", "transfer_fee_item_key",
    "effective_date", "document_id", "status", "reason"
  ];
  const ALLOCATION_KEYS = [
    "cost_item_key", "trade_line_number", "allocation_purpose",
    "amount_cents", "justification", "status"
  ];
  const LINE_MAP_KEYS = [
    "local_line_id", "local_line_number", "line_lineage_id",
    "supersedes_line_id", "novo"
  ];

  const MODALIDADES_LOCAIS = ["common", "day_trade"];
  const TAX_MODALITIES = ["comum", "day_trade"];
  const MARKETS = ["a_vista", "opcoes", "futuro"];
  const ASSET_CATEGORIES_BY_MARKET = Object.freeze({
    a_vista: ["acao", "fii", "etf", "bdr"],
    opcoes: ["opcao"],
    futuro: ["futuro_dolar", "futuro_indice"]
  });
  const MODALITY_ORIGINALS = ["comum", "day_trade"];
  const LOT_TYPES = ["padrao", "fracionario"];
  const STRATEGIES = ["swing_trade", "outra", "nao_informada"];
  const EXECUTION_STATUS = ["nao_informada", "extraida", "confirmada"];
  const READ_STATUS = ["ausente", "presente_sem_valor", "ambiguo", "identificado"];
  const COST_KINDS = ["folha", "subtotal", "nao_classificado"];
  const FINANCIAL_TREATMENTS = ["incluir", "nao_incluir", "pendente", "nao_aplicavel"];
  const TAX_TREATMENTS = [
    "adicionar_custo_aquisicao", "deduzir_valor_venda",
    "nao_elegivel", "pendente_validacao"
  ];
  const IRRF_SOURCE_KINDS = ["resumo", "detalhado", "outro"];
  const IRRF_NET_TREATMENTS = ["separado", "ja_deduzido", "indeterminado"];
  const IRRF_GROUP_STATUS = ["pendente", "confirmado", "rejeitado"];
  const DOCUMENT_ROLES = ["original", "retificador", "complementar"];
  const TRANSFER_COST_STATUS = ["identificado", "pendente", "indeterminado"];
  const TRANSFER_STATUS = ["rascunho", "pendente_custo", "confirmada", "estornada"];
  const ALLOCATION_PURPOSES = ["finance", "fiscal"];
  const ALLOCATION_STATUS = ["proposta", "confirmada", "estornada"];
  const ALLOWED_ASSET_CATEGORIES = ["acao", "fii", "etf", "bdr"];

  const COST_FIELDS = [
    ["taxa_operacional", "Taxa operacional"],
    ["taxa_registro", "Taxa de registro"],
    ["taxas_bmf", "Taxas BM&F"],
    ["outros_custos", "Outros custos"]
  ];
  const UNMAPPED_COST_FIELDS = [
    ["impostos", "Impostos"],
    ["outros", "Outros"],
    ["ajuste_posicao", "Ajuste de posicao"],
    ["ajuste_dt", "Ajuste day trade"]
  ];
  const IRRF_FIELDS = [
    ["irrf", "comum", "IRRF"],
    ["irrf_dt", "day_trade", "IRRF day trade"]
  ];

  /* Clear à vista: custos documentais folha a folha. Subtotais
     (total_cblc, total_bovespa_soma e total_custos_despesas) nunca entram
     novamente na soma. O IRRF permanece em p_irrf, separado dos custos. */
  const PDF_CLEAR_COST_FIELDS = [
    { group: "clearing", key: "taxa_liquidacao", code: "taxa_liquidacao", label: "Taxa de liquidação", section: "clearing" },
    { group: "clearing", key: "taxa_registro", code: "taxa_registro", label: "Taxa de registro", section: "clearing" },
    { group: "bolsa", key: "taxa_termo_opcoes", code: "taxa_termo_opcoes", label: "Taxa de termo/opções", section: "bolsa" },
    { group: "bolsa", key: "taxa_ana", code: "taxa_ana", label: "Taxa A.N.A.", section: "bolsa" },
    { group: "bolsa", key: "emolumentos", code: "emolumentos", label: "Emolumentos", section: "bolsa" },
    { group: "bolsa", key: "taxa_transferencia_ativos", code: "taxa_transferencia_ativos", label: "Taxa de transferência de ativos", section: "bolsa" },
    { group: "custos_operacionais", key: "taxa_operacional", code: "taxa_operacional", label: "Taxa operacional", section: "custos_operacionais" },
    { group: "custos_operacionais", key: "execucao", code: "execucao", label: "Execução", section: "custos_operacionais" },
    { group: "custos_operacionais", key: "taxa_custodia", code: "taxa_custodia", label: "Taxa de custódia", section: "custos_operacionais" },
    { group: "custos_operacionais", key: "impostos", code: "impostos", label: "Impostos", section: "custos_operacionais" },
    { group: "custos_operacionais", key: "outros", code: "outros", label: "Outros custos", section: "custos_operacionais" }
  ];
  const PDF_CLEAR_REQUIRED_IRRF = { group: "custos_operacionais", key: "irrf_operacoes" };

  const RESUMO_KEYS = [
    "valor_negocios", "total_custos", "total_liquido", "total_conferencia",
    "irrf", "irrf_dt", "irrf_operacional", "irrf_base",
    "taxa_operacional", "taxa_registro", "taxas_bmf", "outros_custos",
    "impostos", "outros", "ajuste_posicao", "ajuste_dt",
    "venda_disp", "compra_disp", "venda_opc", "compra_opc",
    "total_conta_investimento", "total_conta_normal"
  ];

  function falha(codigo, campo, mensagem) {
    const erro = new Error(campo + ": " + mensagem);
    erro.codigo = codigo;
    erro.campo = campo;
    return erro;
  }

  function ehObjeto(v) {
    return v !== null && typeof v === "object" && !Array.isArray(v);
  }

  function chavesExatas(obj, esperadas, campo) {
    if (!ehObjeto(obj)) throw falha("SCHEMA", campo, "objeto obrigatorio ausente");
    const atuais = Object.keys(obj).sort();
    const alvo = esperadas.slice().sort();
    if (atuais.length !== alvo.length ||
        atuais.some(function (chave, i) { return chave !== alvo[i]; })) {
      throw falha("SCHEMA", campo, "chaves inesperadas ou ausentes");
    }
    for (const chave of atuais) {
      if (obj[chave] === undefined) {
        throw falha("SCHEMA", campo, "chave com valor undefined: " + chave);
      }
    }
  }

  function uuid(valor, campo, opcional) {
    if ((valor === null || valor === undefined) && opcional === true) return null;
    if (typeof valor !== "string" || !UUID_RE.test(valor)) {
      throw falha("UUID_INVALIDO", campo, "UUID minusculo invalido");
    }
    return valor;
  }

  function texto(valor, campo, opcoes) {
    opcoes = opcoes || {};
    if (valor === null || valor === undefined) {
      if (opcoes.opcional === true) return null;
      throw falha("TEXTO_INVALIDO", campo, "texto obrigatorio ausente");
    }
    if (typeof valor !== "string") throw falha("TEXTO_INVALIDO", campo, "texto invalido");
    const limpo = opcoes.trim === false ? valor : valor.trim();
    if (opcoes.obrigatorio !== false && limpo === "") {
      throw falha("TEXTO_INVALIDO", campo, "texto obrigatorio vazio");
    }
    if (opcoes.max !== undefined && limpo.length > opcoes.max) {
      throw falha("TEXTO_INVALIDO", campo, "texto excede o limite");
    }
    if (opcoes.pattern && !opcoes.pattern.test(limpo)) {
      throw falha("TEXTO_INVALIDO", campo, "formato invalido");
    }
    return limpo;
  }

  function inteiro(valor, campo, min, max, opcional) {
    if ((valor === null || valor === undefined) && opcional === true) return null;
    if (typeof valor !== "number" || !Number.isSafeInteger(valor) ||
        valor < min || valor > max) {
      throw falha("INTEIRO_INVALIDO", campo, "inteiro fora do limite");
    }
    return valor;
  }

  function numero(valor, campo, opcional) {
    if ((valor === null || valor === undefined) && opcional === true) return null;
    if (typeof valor !== "number" || !Number.isFinite(valor)) {
      throw falha("NUMERO_INVALIDO", campo, "numero invalido");
    }
    return valor;
  }

  function dinheiro2(valor, campo, opcional) {
    if ((valor === null || valor === undefined) && opcional === true) return null;
    numero(valor, campo, false);
    const centavos = Math.round(valor * 100);
    if (!Number.isSafeInteger(centavos) || centavos / 100 !== valor) {
      throw falha("DECIMAL_INVALIDO", campo, "valor com mais de duas casas");
    }
    return valor;
  }

  function centavos(valor, campo, opcional) {
    if ((valor === null || valor === undefined) && opcional === true) return null;
    return inteiro(valor, campo, 0, Number.MAX_SAFE_INTEGER, false);
  }

  function dataIso(valor, campo) {
    if (typeof valor !== "string" || !DATE_RE.test(valor)) {
      throw falha("DATA_INVALIDA", campo, "data invalida");
    }
    const data = new Date(valor + "T00:00:00Z");
    if (Number.isNaN(data.getTime()) || data.toISOString().slice(0, 10) !== valor) {
      throw falha("DATA_INVALIDA", campo, "data invalida");
    }
    return valor;
  }

  function timestampIso(valor, campo) {
    if (typeof valor !== "string" || Number.isNaN(Date.parse(valor))) {
      throw falha("DATA_HORA_INVALIDA", campo, "data/hora invalida");
    }
    return valor;
  }

  function ticker(valor, campo) {
    const normal = texto(valor, campo, { max: 20, pattern: TICKER_RE });
    return normal;
  }

  function itemKey(valor, campo) {
    return texto(valor, campo, { max: 128, pattern: ITEM_KEY_RE });
  }

  function groupKey(valor, campo, opcional) {
    if ((valor === null || valor === undefined) && opcional === true) return null;
    return texto(valor, campo, { max: 64, pattern: GROUP_KEY_RE });
  }

  function notaNumber(valor) {
    const numeroNota = texto(valor, "header.note_number", { max: 32, pattern: NOTE_NUMBER_RE });
    if (/^[0-9]{3}\.[0-9]{3}\.[0-9]{3}-[0-9]{2}$/.test(numeroNota) ||
        /^[0-9]{2}\.[0-9]{3}\.[0-9]{3}\/[0-9]{4}-[0-9]{2}$/.test(numeroNota) ||
        /^[0-9]{11}$/.test(numeroNota) ||
        /^[0-9]{14}$/.test(numeroNota)) {
      throw falha("NOTA_NUMERO_PII", "header.note_number", "numero de nota com formato de CPF/CNPJ");
    }
    return numeroNota;
  }

  function permitido(valor, lista, campo) {
    if (typeof valor !== "string" || lista.indexOf(valor) === -1) {
      throw falha("VALOR_INVALIDO", campo, "valor fora da allowlist");
    }
    return valor;
  }

  function textoOpcional(valor, campo, max) {
    if (valor === null || valor === undefined) return null;
    return texto(valor, campo, { max: max, opcional: true, obrigatorio: false });
  }

  function adicionarBloqueio(bloqueios, codigo, campo, mensagem) {
    bloqueios.push(Object.freeze({
      codigo: codigo,
      campo: campo,
      mensagem: mensagem
    }));
  }

  function lerCentavosResumo(nota, campo, bloqueios, opcional) {
    const resumo = nota && nota.resumo && nota.resumo.r;
    if (!ehObjeto(resumo)) {
      adicionarBloqueio(bloqueios, "RESUMO_INVALIDO", "nota.resumo.r", "resumo ausente");
      return null;
    }
    const bruto = resumo[campo];
    if (bruto === null || bruto === undefined ||
        (typeof bruto === "string" && bruto.trim() === "")) {
      if (opcional) return null;
      adicionarBloqueio(bloqueios, "VALOR_OBRIGATORIO", "resumo." + campo, "valor ausente");
      return null;
    }
    try {
      return v2.parseCentavosLocal(bruto, "resumo." + campo);
    } catch (e) {
      adicionarBloqueio(bloqueios, "VALOR_INVALIDO", "resumo." + campo, e.message);
      return null;
    }
  }

  function sinalCentavos(valor, dc, campo, bloqueios) {
    if (dc !== "D" && dc !== "C") {
      adicionarBloqueio(bloqueios, "DC_INVALIDO", campo, "indicador D/C ausente ou invalido");
      return null;
    }
    if (valor === null) return null;
    if (valor === 0) return 0;
    return dc === "D" ? -Math.abs(valor) : Math.abs(valor);
  }

  /* Calcula quantidade x preco em centavos usando unidades inteiras de
     1e-6. Evita o arredondamento binario de Math.round(qtd * preco * 100),
     que diverge do numeric do PostgreSQL em casos como 0,145 x 1. */
  function centavosDoProduto(quantidade, preco, campo) {
    const qtdMicro = Math.round(quantidade * 1000000);
    const precoMicro = Math.round(preco * 1000000);
    if (!Number.isSafeInteger(qtdMicro) || qtdMicro < 0 ||
        !Number.isSafeInteger(precoMicro) || precoMicro < 0) {
      throw falha("VALOR_INVALIDO", campo, "produto fora do limite seguro");
    }
    const produto = BigInt(qtdMicro) * BigInt(precoMicro);
    const centavos = Number((produto + 5000000000n) / 10000000000n);
    if (!Number.isSafeInteger(centavos) || centavos < 0) {
      throw falha("VALOR_INVALIDO", campo, "valor calculado invalido");
    }
    return centavos;
  }

  function lerDc(nota, campo) {
    return nota && nota.resumo && nota.resumo.dc ? nota.resumo.dc[campo] : null;
  }

  /* Namespace UUIDv5 fixo: 6ba7b810-9dad-11d1-80b4-00c04fd430c8 (DNS),
     o mesmo usado pelo adaptador v2. A identidade inclui owner, nota local,
     versao e linha; nao inclui o payload inteiro. */
  function nomeUuid(partes) {
    return partes.join(":");
  }

  function uuidCliente(ownerId, notaId, versao) {
    return v2.uuidV5(nomeUuid(["fiscal-trader", "v3", "client", ownerId, notaId, String(versao)]));
  }

  function uuidLinha(ownerId, notaId, versao, chaveLinha) {
    return v2.uuidV5(nomeUuid(["fiscal-trader", "v3", "line", ownerId, notaId, String(versao), chaveLinha]));
  }

  function uuidLinhagemNova(ownerId, notaId, versao, chaveLinha) {
    return v2.uuidV5(nomeUuid(["fiscal-trader", "v3", "lineage", ownerId, notaId, String(versao), chaveLinha]));
  }

  function uuidLinhagemRaiz(ownerId, notaId, chaveLinha) {
    return v2.uuidV5(nomeUuid(["fiscal-trader", "v3", "lineage", ownerId, notaId, chaveLinha]));
  }

  function chaveLinhaLocal(linha, indice) {
    if (linha && typeof linha.id === "string" && ID_LOCAL_RE.test(linha.id)) {
      return "id:" + linha.id;
    }
    return "line-number:" + String(indice + 1);
  }

  function normalizarChaveTicker(valor) {
    return typeof valor === "string" ? valor.trim().toUpperCase() : "";
  }

  function indexarInstrumentos(instrumentos, bloqueios) {
    if (!Array.isArray(instrumentos)) {
      adicionarBloqueio(bloqueios, "CATALOGO_INVALIDO", "instrumentos", "lista de instrumentos ausente");
      return null;
    }
    const mapa = new Map();
    for (const row of instrumentos) {
      if (!ehObjeto(row)) {
        adicionarBloqueio(bloqueios, "CATALOGO_INVALIDO", "instrumentos", "instrumento invalido");
        continue;
      }
      let id;
      let tk;
      let categoria;
      try {
        id = uuid(row.id, "instrumento.id");
        tk = ticker(row.ticker, "instrumento.ticker");
        categoria = texto(row.asset_category, "instrumento.asset_category", { max: 40 });
      } catch (e) {
        adicionarBloqueio(bloqueios, "CATALOGO_INVALIDO", "instrumentos", e.message);
        continue;
      }
      const chave = normalizarChaveTicker(tk);
      if (mapa.has(chave)) {
        adicionarBloqueio(bloqueios, "CATALOGO_AMBIGUO", "instrumentos", "ticker duplicado: " + chave);
        continue;
      }
      mapa.set(chave, {
        id: id,
        ticker: tk,
        asset_category: categoria,
        expiry_date: row.expiry_date === null || row.expiry_date === undefined
          ? null
          : String(row.expiry_date)
      });
    }
    return mapa;
  }

  function construirMapaLinhas(lineMap, bloqueios) {
    if (!Array.isArray(lineMap)) {
      adicionarBloqueio(bloqueios, "LINHAGEM_AUSENTE", "lineMap", "lineMap obrigatorio na correcao");
      return null;
    }
    const porId = new Map();
    const porNumero = new Map();
    for (const entrada of lineMap) {
      if (!ehObjeto(entrada)) {
        adicionarBloqueio(bloqueios, "LINHAGEM_INVALIDA", "lineMap", "entrada invalida");
        continue;
      }
      const chaves = Object.keys(entrada);
      if (chaves.some(function (k) { return LINE_MAP_KEYS.indexOf(k) === -1; })) {
        adicionarBloqueio(bloqueios, "LINHAGEM_INVALIDA", "lineMap", "chave desconhecida");
        continue;
      }
      if ((entrada.local_line_id === undefined || entrada.local_line_id === null) &&
          (entrada.local_line_number === undefined || entrada.local_line_number === null)) {
        adicionarBloqueio(bloqueios, "LINHAGEM_INVALIDA", "lineMap", "entrada sem linha local");
        continue;
      }
      if (entrada.local_line_id !== undefined && entrada.local_line_id !== null) {
        const chave = String(entrada.local_line_id);
        if (porId.has(chave)) {
          adicionarBloqueio(bloqueios, "LINHAGEM_AMBIGUA", "lineMap", "local_line_id repetido");
          continue;
        }
        porId.set(chave, entrada);
      }
      if (entrada.local_line_number !== undefined && entrada.local_line_number !== null) {
        const chave = String(entrada.local_line_number);
        if (porNumero.has(chave)) {
          adicionarBloqueio(bloqueios, "LINHAGEM_AMBIGUA", "lineMap", "local_line_number repetido");
          continue;
        }
        porNumero.set(chave, entrada);
      }
    }
    return { porId: porId, porNumero: porNumero };
  }

  function obterLinhaMap(mapa, linha, indice) {
    if (!mapa) return null;
    const porId = (linha && typeof linha.id === "string") ? mapa.porId.get(linha.id) : null;
    const porNumero = mapa.porNumero.get(String(indice + 1));
    if (porId && porNumero && porId !== porNumero) {
      throw falha("LINHAGEM_AMBIGUA", "lineMap", "linha " + (indice + 1) + " tem dois mapeamentos");
    }
    return porId || porNumero || null;
  }

  function extrairLinhaExtra(opcoes, linha, indice) {
    const extras = opcoes && opcoes.lineExtras;
    if (!ehObjeto(extras)) return {};
    if (linha && typeof linha.id === "string" && ehObjeto(extras[linha.id])) {
      return extras[linha.id];
    }
    if (ehObjeto(extras[String(indice + 1)])) return extras[String(indice + 1)];
    return {};
  }

  function validarLinhaMapEntrada(entrada, linha, indice, bloqueios) {
    const numero = indice + 1;
    if (!ehObjeto(entrada)) {
      adicionarBloqueio(bloqueios, "LINHAGEM_INVALIDA", "lineMap", "linha " + numero + " sem mapeamento");
      return null;
    }
    if (entrada.novo === true) {
      if (entrada.line_lineage_id !== undefined && entrada.line_lineage_id !== null) {
        adicionarBloqueio(bloqueios, "LINHAGEM_INVALIDA", "lineMap", "linha nova nao pode informar line_lineage_id");
      }
      if (entrada.supersedes_line_id !== undefined && entrada.supersedes_line_id !== null) {
        adicionarBloqueio(bloqueios, "LINHAGEM_INVALIDA", "lineMap", "linha nova nao pode informar supersedes_line_id");
      }
      return { nova: true, line_lineage_id: null, supersedes_line_id: null };
    }
    try {
      const lineLineage = uuid(entrada.line_lineage_id, "lineMap.line_lineage_id");
      const supersedes = uuid(entrada.supersedes_line_id, "lineMap.supersedes_line_id");
      return { nova: false, line_lineage_id: lineLineage, supersedes_line_id: supersedes };
    } catch (e) {
      adicionarBloqueio(bloqueios, "LINHAGEM_INVALIDA", "lineMap", "linha " + numero + ": " + e.message);
      return null;
    }
  }

  function lerCampoResumoPdfClear(nota, grupo, chave, campo, exigirDebito, exigirDirecao, permitirAusente) {
    const pdf = nota && nota.resumo && nota.resumo.pdf_clear;
    const bloco = pdf && pdf[grupo];
    const item = bloco && bloco[chave];
    if (!ehObjeto(item) || typeof item.valor !== "string" || item.valor.trim() === "") {
      if (permitirAusente === true) {
        return { amount_cents: 0, direction: null, ausente: true };
      }
      throw falha("PDF_RESUMO_INCOMPLETO", campo, "campo documental ausente ou sem valor");
    }
    let valorCentavos;
    try {
      valorCentavos = v2.parseCentavosLocal(item.valor, campo);
    } catch (_) {
      throw falha("PDF_VALOR_INVALIDO", campo, "valor documental invalido");
    }
    if (valorCentavos < 0) {
      throw falha("PDF_VALOR_INVALIDO", campo, "valor documental nao pode ser negativo");
    }
    const dc = item.dc === null || item.dc === undefined || item.dc === "" ? null : item.dc;
    if (dc !== null && dc !== "D" && dc !== "C") {
      throw falha("PDF_DC_INVALIDO", campo + ".dc", "indicador D/C documental invalido");
    }
    if (valorCentavos > 0 && exigirDirecao === true && dc !== "D" && dc !== "C") {
      throw falha("PDF_DC_INVALIDO", campo + ".dc", "valor positivo exige indicador D/C");
    }
    if (valorCentavos > 0 && exigirDebito === true && dc !== "D") {
      throw falha("PDF_DC_INVALIDO", campo + ".dc", "taxa positiva exige indicador D");
    }
    return { amount_cents: valorCentavos, direction: dc, ausente: false };
  }

  function valorPdfAssinado(item, campo) {
    if (!item || !Number.isSafeInteger(item.amount_cents) || item.amount_cents < 0) {
      throw falha("PDF_VALOR_INVALIDO", campo, "valor documental invalido");
    }
    if (item.amount_cents === 0) return 0;
    if (item.direction !== "D" && item.direction !== "C") {
      throw falha("PDF_DC_INVALIDO", campo + ".dc", "valor positivo exige indicador D/C");
    }
    return item.direction === "D" ? -item.amount_cents : item.amount_cents;
  }

  function analisarResumoPdfClear(nota, permitirCamposAusentes) {
    const pdf = nota && nota.resumo && nota.resumo.pdf_clear;
    if (!ehObjeto(pdf)) {
      throw falha("PDF_RESUMO_AUSENTE", "nota.resumo.pdf_clear", "resumo original Clear à vista ausente");
    }
    const valores = {};
    let totalCustos = 0;
    for (const campo of PDF_CLEAR_COST_FIELDS) {
      const key = "cost:" + campo.group + ":" + campo.key;
      const lido = lerCampoResumoPdfClear(
        nota, campo.group, campo.key,
        "pdf_clear." + campo.group + "." + campo.key,
        true, false, permitirCamposAusentes === true
      );
      valores[key] = Object.assign({}, campo, lido);
      totalCustos += lido.amount_cents;
    }
    if (!Number.isSafeInteger(totalCustos)) {
      throw falha("PDF_CUSTOS_INVALIDOS", "nota.resumo.pdf_clear", "soma de taxas excede o limite seguro");
    }
    const irrf = lerCampoResumoPdfClear(
      nota, PDF_CLEAR_REQUIRED_IRRF.group, PDF_CLEAR_REQUIRED_IRRF.key,
      "pdf_clear." + PDF_CLEAR_REQUIRED_IRRF.group + "." + PDF_CLEAR_REQUIRED_IRRF.key,
      true, false
    );
    const brutoPdf = lerCampoResumoPdfClear(
      nota, "negocios", "valor_operacoes", "pdf_clear.negocios.valor_operacoes", false, false
    );
    const liquidoOperacoes = lerCampoResumoPdfClear(
      nota, "clearing", "valor_liquido_operacoes",
      "pdf_clear.clearing.valor_liquido_operacoes", false, true, permitirCamposAusentes === true
    );
    const taxaLiquidacao = valores["cost:clearing:taxa_liquidacao"].amount_cents;
    const taxaRegistro = valores["cost:clearing:taxa_registro"].amount_cents;
    const totalCblc = lerCampoResumoPdfClear(
      nota, "clearing", "total_cblc", "pdf_clear.clearing.total_cblc", false, true,
      permitirCamposAusentes === true
    );
    const somaBolsa = PDF_CLEAR_COST_FIELDS
      .filter(function (x) { return x.group === "bolsa"; })
      .reduce(function (s, x) { return s + valores["cost:" + x.group + ":" + x.key].amount_cents; }, 0);
    const totalBolsa = lerCampoResumoPdfClear(
      nota, "bolsa", "total_bovespa_soma", "pdf_clear.bolsa.total_bovespa_soma", false, true,
      permitirCamposAusentes === true
    );
    const somaOperacional = PDF_CLEAR_COST_FIELDS
      .filter(function (x) { return x.group === "custos_operacionais"; })
      .reduce(function (s, x) { return s + valores["cost:" + x.group + ":" + x.key].amount_cents; }, 0);
    const totalOperacional = lerCampoResumoPdfClear(
      nota, "custos_operacionais", "total_custos_despesas",
      "pdf_clear.custos_operacionais.total_custos_despesas", false, true,
      permitirCamposAusentes === true
    );
    const liquido = lerCampoResumoPdfClear(
      nota, "liquidacao", "liquido_para", "pdf_clear.liquidacao.liquido_para", false, true
    );

    const brutoResumo = v2.parseCentavosLocal(nota.resumo.r.valor_negocios, "summary.valor_negocios");
    const liquidoResumo = v2.parseCentavosLocal(nota.resumo.r.total_liquido, "summary.total_liquido");
    if (brutoPdf.amount_cents !== brutoResumo) {
      throw falha("PDF_RESUMO_DIVERGENTE", "nota.resumo.r.valor_negocios", "valor de negocios diverge entre o resumo principal e o resumo Clear");
    }
    const dcBruto = nota.resumo.dc.valor_negocios_dc;
    const dcLiquido = nota.resumo.dc.total_liquido_dc;
    const signedGross = dcBruto === "D" ? -brutoResumo : dcBruto === "C" ? brutoResumo : null;
    const signedNet = dcLiquido === "D" ? -liquidoResumo : dcLiquido === "C" ? liquidoResumo : null;
    if (signedGross === null || signedNet === null ||
        valorPdfAssinado(liquido, "pdf_clear.liquidacao.liquido_para") !== signedNet) {
      throw falha("PDF_DC_DIVERGENTE", "pdf_clear.liquidacao.liquido_para", "D/C do liquido documental diverge do resumo principal");
    }

    if (!liquidoOperacoes.ausente && brutoPdf.amount_cents !== liquidoOperacoes.amount_cents) {
      throw falha("PDF_BRUTO_DIVERGENTE", "pdf_clear.clearing.valor_liquido_operacoes", "valor liquido das operacoes difere do bruto negociado");
    }
    const operacoesSigned = liquidoOperacoes.ausente
      ? signedGross
      : valorPdfAssinado(liquidoOperacoes, "pdf_clear.clearing.valor_liquido_operacoes");
    const cblcEsperado = operacoesSigned - taxaLiquidacao - taxaRegistro;
    if (!totalCblc.ausente &&
        valorPdfAssinado(totalCblc, "pdf_clear.clearing.total_cblc") !== cblcEsperado) {
      throw falha("PDF_SUBTOTAL_DIVERGENTE", "pdf_clear.clearing.total_cblc", "total CBLC nao fecha com operacoes e taxas de clearing");
    }
    if (!totalBolsa.ausente &&
        valorPdfAssinado(totalBolsa, "pdf_clear.bolsa.total_bovespa_soma") !== -somaBolsa) {
      throw falha("PDF_SUBTOTAL_DIVERGENTE", "pdf_clear.bolsa.total_bovespa_soma", "subtotal Bolsa nao fecha com as taxas discriminadas");
    }
    if (!totalOperacional.ausente &&
        valorPdfAssinado(totalOperacional, "pdf_clear.custos_operacionais.total_custos_despesas") !== -somaOperacional) {
      throw falha("PDF_SUBTOTAL_DIVERGENTE", "pdf_clear.custos_operacionais.total_custos_despesas", "subtotal operacional nao fecha com as taxas discriminadas");
    }
    if (!totalCblc.ausente && !totalBolsa.ausente && !totalOperacional.ausente) {
      const liquidoPdfSigned = valorPdfAssinado(totalCblc, "pdf_clear.clearing.total_cblc")
        + valorPdfAssinado(totalBolsa, "pdf_clear.bolsa.total_bovespa_soma")
        + valorPdfAssinado(totalOperacional, "pdf_clear.custos_operacionais.total_custos_despesas");
      if (valorPdfAssinado(liquido, "pdf_clear.liquidacao.liquido_para") !== liquidoPdfSigned) {
        throw falha("PDF_LIQUIDO_DIVERGENTE", "pdf_clear.liquidacao.liquido_para", "liquido para liquidacao nao fecha com os totais do documento");
      }
    }
    if (signedGross - totalCustos !== signedNet) {
      throw falha("PDF_LIQUIDO_DIVERGENTE", "nota.resumo.total_liquido", "total liquido nao fecha com o bruto assinado menos as taxas discriminadas");
    }
    return {
      custos: valores,
      totalCostsCents: totalCustos,
      irrf: irrf,
      documentId: null,
      sourceImportId: null
    };
  }

  function validarPayload(payload) {
    chavesExatas(payload, ARGUMENT_KEYS, "payload");
    const pClientId = uuid(payload.p_client_id, "p_client_id");
    const supersedes = uuid(payload.p_supersedes_id, "p_supersedes_id", true);
    const correctionReason = textoOpcional(payload.p_correction_reason, "p_correction_reason", 2000);
    if (supersedes !== null && (correctionReason === null || correctionReason === "")) {
      throw falha("CORRECAO_SEM_MOTIVO", "p_correction_reason", "correcao exige motivo");
    }
    if (supersedes === null && correctionReason !== null) {
      throw falha("CORRECAO_SEM_ORIGEM", "p_correction_reason", "motivo sem supersedes");
    }

    const content = payload.p_content;
    chavesExatas(content, CONTENT_KEYS, "p_content");
    if (content.schema !== SCHEMA) {
      throw falha("SCHEMA", "p_content.schema", "schema deve ser " + SCHEMA);
    }

    const header = content.header;
    chavesExatas(header, HEADER_KEYS, "p_content.header");
    const accountId = uuid(header.account_id, "header.account_id");
    const brokerId = uuid(header.broker_id, "header.broker_id");
    const accountLabel = header.account_label === null
      ? null
      : texto(header.account_label, "header.account_label", { max: 200, opcional: true, obrigatorio: false });
    if (accountLabel === "") {
      throw falha("TEXTO_INVALIDO", "header.account_label", "rotulo vazio; use null");
    }
    if (header.mode !== "acoes_a_vista") {
      throw falha("MODO_INVALIDO", "header.mode", "v3 aceita somente acoes_a_vista");
    }
    if (header.market !== "a_vista") {
      throw falha("MERCADO_INVALIDO", "header.market", "v3 exige a_vista");
    }
    const noteLineage = uuid(header.note_lineage_id, "header.note_lineage_id", true);
    if (supersedes === null && noteLineage !== null) {
      throw falha("LINHAGEM_INVALIDA", "header.note_lineage_id", "nota raiz nao pode informar linhagem");
    }
    if (supersedes !== null && noteLineage === null) {
      throw falha("LINHAGEM_INVALIDA", "header.note_lineage_id", "correcao exige note_lineage_id explicito");
    }
    const numeroNota = notaNumber(header.note_number);
    const noteSheet = inteiro(header.note_sheet, "header.note_sheet", 1, 9999, false);
    const tradeDate = dataIso(header.trade_date, "header.trade_date");
    const source = permitido(header.source, ["manual", "pdf_import"], "header.source");
    const sourceImport = uuid(header.source_import_id, "header.source_import_id", true);
    if (source === "manual" && sourceImport !== null) {
      throw falha("ORIGEM_INVALIDA", "header.source_import_id", "source manual nao aceita importacao");
    }
    if (source === "pdf_import" && sourceImport === null) {
      throw falha("ORIGEM_INVALIDA", "header.source_import_id", "PDF exige document_imports/source_import_id");
    }
    const irrfStatus = permitido(header.irrf_section_status, ["nao_verificada", "ausente", "presente", "ambiguo"], "header.irrf_section_status");
    if (irrfStatus === "ambiguo") {
      throw falha(
        "IRRF_AMBIGUO_BLOQUEADO", "header.irrf_section_status",
        "secao IRRF ambigua exige ocorrencia ambigua; bloqueada nesta fase"
      );
    }

    const lines = content.lines;
    if (!Array.isArray(lines) || lines.length < 1 || lines.length > MAX_LINHAS) {
      throw falha("LINHAS_INVALIDAS", "p_content.lines", "lines deve ter 1 a " + MAX_LINHAS);
    }
    const lineNumbers = new Set();
    const clientLineIds = new Set();
    const lineLineages = new Set();
    let purchasesCents = 0;
    let salesCents = 0;
    let signedCents = 0;
    for (let i = 0; i < lines.length; i++) {
      const linha = lines[i];
      const campo = "p_content.lines[" + i + "]";
      chavesExatas(linha, LINE_KEYS, campo);
      const clientLineId = uuid(linha.client_line_id, campo + ".client_line_id");
      if (clientLineIds.has(clientLineId)) {
        throw falha("LINHA_DUPLICADA", campo + ".client_line_id", "client_line_id repetido");
      }
      clientLineIds.add(clientLineId);
      const lineLineage = uuid(linha.line_lineage_id, campo + ".line_lineage_id");
      if (lineLineages.has(lineLineage)) {
        throw falha("LINHAGEM_DUPLICADA", campo + ".line_lineage_id", "line_lineage_id repetido");
      }
      lineLineages.add(lineLineage);
      const lineNumber = inteiro(linha.line_number, campo + ".line_number", 1, 1000000, false);
      if (lineNumber !== i + 1) {
        throw falha("LINHA_ORDEM", campo + ".line_number", "line_number deve ser sequencial");
      }
      if (lineNumbers.has(lineNumber)) {
        throw falha("LINHA_DUPLICADA", campo + ".line_number", "line_number repetido");
      }
      lineNumbers.add(lineNumber);
      const side = permitido(linha.side, ["compra", "venda"], campo + ".side");
      const direction = permitido(linha.direction, ["D", "C"], campo + ".direction");
      if (side === "compra" && direction !== "D") {
        throw falha("DC_INVALIDO", campo + ".direction", "compra exige D");
      }
      if (side === "venda" && direction !== "C") {
        throw falha("DC_INVALIDO", campo + ".direction", "venda exige C");
      }
      const quantity = numero(linha.quantity, campo + ".quantity", false);
      if (!(quantity > 0) || quantity > 1000000000) {
        throw falha("QUANTIDADE_INVALIDA", campo + ".quantity", "quantidade fora do limite");
      }
      if (Number(quantity.toFixed(6)) !== quantity) {
        throw falha("QUANTIDADE_INVALIDA", campo + ".quantity", "quantidade com mais de seis casas");
      }
      const price = numero(linha.price, campo + ".price", false);
      if (!(price > 0) || Number(price.toFixed(6)) !== price) {
        throw falha("PRECO_INVALIDO", campo + ".price", "preco invalido");
      }
      const gross = dinheiro2(linha.gross_value, campo + ".gross_value");
      if (gross < 0) throw falha("VALOR_NEGATIVO", campo + ".gross_value", "gross_value negativo");
      const grossCents = Math.round(gross * 100);
      if (!Number.isSafeInteger(grossCents) || grossCents < 0) {
        throw falha("VALOR_INVALIDO", campo + ".gross_value", "gross_value fora do limite seguro");
      }
      if (grossCents === 0) {
        throw falha("VALOR_NAO_POSITIVO", campo + ".gross_value", "gross_value deve ser positivo");
      }
      if (centavosDoProduto(quantity, price, campo + ".gross_value") !== grossCents) {
        throw falha("VALOR_LINHA_DIVERGENTE", campo + ".gross_value", "gross_value difere de quantidade x preco");
      }
      if (side === "compra") {
        purchasesCents += grossCents;
        signedCents -= grossCents;
      } else {
        salesCents += grossCents;
        signedCents += grossCents;
      }
      ticker(linha.ticker, campo + ".ticker");
      if (MARKETS.indexOf(linha.market) === -1) {
        throw falha("MERCADO_INVALIDO", campo + ".market", "mercado da linha deve ser À Vista, Opções ou Futuros");
      }
      permitido(linha.tax_modality, TAX_MODALITIES, campo + ".tax_modality");
      if (linha.modality_original !== null) {
        permitido(linha.modality_original, MODALITY_ORIGINALS, campo + ".modality_original");
      }
      if (linha.lot_type !== null) permitido(linha.lot_type, LOT_TYPES, campo + ".lot_type");
      permitido(linha.operational_strategy, STRATEGIES, campo + ".operational_strategy");
      const execStatus = permitido(linha.execution_time_status, EXECUTION_STATUS, campo + ".execution_time_status");
      if (execStatus === "nao_informada") {
        if (linha.executed_at !== null) {
          throw falha("EXECUCAO_INVALIDA", campo + ".executed_at", "executed_at deve ser nulo");
        }
      } else {
        timestampIso(linha.executed_at, campo + ".executed_at");
      }
      if (linha.position_group_key !== null) {
        groupKey(linha.position_group_key, campo + ".position_group_key");
      }
      if (linha.supersedes_line_id !== null) {
        uuid(linha.supersedes_line_id, campo + ".supersedes_line_id");
        if (supersedes === null) {
          throw falha("LINHAGEM_INVALIDA", campo + ".supersedes_line_id", "nota raiz nao pode ter supersedes_line_id");
        }
      }
    }

    const summary = content.summary;
    chavesExatas(summary, SUMMARY_KEYS, "p_content.summary");
    const summaryGross = dinheiro2(summary.gross_value, "summary.gross_value");
    const summaryCosts = dinheiro2(summary.total_costs, "summary.total_costs");
    const summaryNet = dinheiro2(summary.total_net, "summary.total_net");
    const summaryConference = dinheiro2(summary.total_conference, "summary.total_conference", true);
    const summaryPurchases = dinheiro2(summary.total_purchases, "summary.total_purchases");
    const summarySales = dinheiro2(summary.total_sales, "summary.total_sales");
    if (summaryGross < 0 || summaryPurchases < 0 || summarySales < 0 || summaryCosts < 0) {
      throw falha("VALOR_NEGATIVO", "summary", "bruto/custos nao podem ser negativos");
    }
    const grossCents = Math.round(summaryGross * 100);
    const costsCents = Math.round(summaryCosts * 100);
    const netCents = Math.round(summaryNet * 100);
    const purchasesSummaryCents = Math.round(summaryPurchases * 100);
    const salesSummaryCents = Math.round(summarySales * 100);
    if (![grossCents, costsCents, netCents, purchasesSummaryCents, salesSummaryCents]
      .every(Number.isSafeInteger)) {
      throw falha("VALOR_INVALIDO", "summary", "total fora do limite seguro");
    }
    if (grossCents === 0) {
      throw falha("VALOR_NAO_POSITIVO", "summary.gross_value", "total bruto deve ser positivo");
    }
    if (grossCents !== purchasesCents + salesCents ||
        purchasesSummaryCents !== purchasesCents ||
        salesSummaryCents !== salesCents) {
      throw falha("TOTAIS_DIVERGENTES", "summary", "bruto/compras/vendas divergem das linhas");
    }
    if (signedCents !== netCents + costsCents) {
      throw falha("TOTAIS_DIVERGENTES", "summary", "soma assinada das linhas difere de total_net + total_costs");
    }
    if (summaryConference !== null) dinheiro2(summaryConference, "summary.total_conference");

    const costs = payload.p_costs;
    const irrf = payload.p_irrf;
    const irrfGroups = payload.p_irrf_groups;
    const documents = payload.p_documents;
    const positionGroups = payload.p_position_groups;
    const transfers = payload.p_custody_transfers;
    const allocations = payload.p_allocations;
    for (const [nome, valor] of [
      ["p_costs", costs], ["p_irrf", irrf], ["p_irrf_groups", irrfGroups],
      ["p_documents", documents], ["p_position_groups", positionGroups],
      ["p_custody_transfers", transfers], ["p_allocations", allocations]
    ]) {
      if (!Array.isArray(valor)) throw falha("COLECAO_INVALIDA", nome, "colecao deve ser array");
    }

    /* Pre-checagem local; o limite total de 1.000 ainda nao existe no SQL.
       Migration 11 ou equivalente deve impor o limite server-side. */
    const contagem = componentes.validarLimitesColecoes(payload);
    if (contagem.excedeu) {
      throw falha(
        "LIMITE_COMPONENTES_POR_NOTA",
        "componentes",
        "nota tem " + contagem.total + " componentes; o limite e " + componentes.MAX_COMPONENTES_POR_NOTA
      );
    }

    const itemKeys = new Set();
    let costSum = 0;
    for (let i = 0; i < costs.length; i++) {
      const item = costs[i];
      const campo = "p_costs[" + i + "]";
      chavesExatas(item, COST_KEYS, campo);
      const key = itemKey(item.item_key, campo + ".item_key");
      if (itemKeys.has(key)) throw falha("ITEM_DUPLICADO", campo + ".item_key", "item_key repetido");
      itemKeys.add(key);
      const itemKind = permitido(item.item_kind, COST_KINDS, campo + ".item_kind");
      if (itemKind === "subtotal") {
        throw falha("CUSTO_SUBTOTAL_NAO_SUPORTADO", campo + ".item_kind", "subtotal exige hierarquia nao suportada nesta fase");
      }
      if (item.parent_key !== null) {
        throw falha("CUSTO_HIERARQUIA_NAO_SUPORTADA", campo + ".parent_key", "parent_key nao suportado nesta fase");
      }
      texto(item.original_label, campo + ".original_label", { max: 500 });
      textoOpcional(item.normalized_code, campo + ".normalized_code", 100);
      textoOpcional(item.section, campo + ".section", 100);
      const lineNumber = item.line_number === null ? null
        : inteiro(item.line_number, campo + ".line_number", 1, 1000000, true);
      if (lineNumber !== null && !lineNumbers.has(lineNumber)) {
        throw falha("REFERENCIA_INVALIDA", campo + ".line_number", "linha inexistente");
      }
      const amount = centavos(item.amount_cents, campo + ".amount_cents", true);
      if (item.direction !== null) permitido(item.direction, ["D", "C"], campo + ".direction");
      permitido(item.read_status, READ_STATUS, campo + ".read_status");
      permitido(item.financial_reconciliation_treatment, FINANCIAL_TREATMENTS, campo + ".financial_reconciliation_treatment");
      permitido(item.tax_cost_treatment, TAX_TREATMENTS, campo + ".tax_cost_treatment");
      if (item.financial_reconciliation_treatment === "incluir" &&
          (amount === null || item.read_status !== "identificado")) {
        throw falha("CUSTO_INCOMPLETO", campo, "custo incluido exige valor identificado");
      }
      if ((item.tax_cost_treatment === "adicionar_custo_aquisicao" ||
           item.tax_cost_treatment === "deduzir_valor_venda") && amount === null) {
        throw falha("CUSTO_INCOMPLETO", campo, "tratamento fiscal exige valor");
      }
      textoOpcional(item.source_text, campo + ".source_text", 2000);
      textoOpcional(item.justification, campo + ".justification", 2000);
      textoOpcional(item.documentary_reference, campo + ".documentary_reference", 1000);
      textoOpcional(item.normative_reference, campo + ".normative_reference", 1000);
      if (item.import_row_id !== null) uuid(item.import_row_id, campo + ".import_row_id");
      if (amount !== null) costSum += amount;
    }
    /* Pre-checagem local. A RPC ainda precisa validar esta soma no servidor
       (Migration 11 ou equivalente) antes de qualquer gravacao real. */
    if (costSum !== costsCents) {
      throw falha("CUSTOS_NAO_CONCILIADOS", "p_costs", "soma dos custos difere de total_costs");
    }

    const groupKeys = new Set();
    for (let i = 0; i < irrfGroups.length; i++) {
      const group = irrfGroups[i];
      const campo = "p_irrf_groups[" + i + "]";
      chavesExatas(group, IRRF_GROUP_KEYS, campo);
      const key = groupKey(group.group_key, campo + ".group_key");
      if (groupKeys.has(key)) throw falha("GRUPO_DUPLICADO", campo + ".group_key", "group_key repetido");
      groupKeys.add(key);
      permitido(group.status, IRRF_GROUP_STATUS, campo + ".status");
    }

    for (let i = 0; i < irrf.length; i++) {
      const item = irrf[i];
      const campo = "p_irrf[" + i + "]";
      chavesExatas(item, IRRF_KEYS, campo);
      permitido(item.source_kind, IRRF_SOURCE_KINDS, campo + ".source_kind");
      textoOpcional(item.source_item_key, campo + ".source_item_key", 200);
      permitido(item.tax_modality, TAX_MODALITIES, campo + ".tax_modality");
      const readStatus = permitido(item.read_status, ["presente_sem_valor", "ambiguo", "identificado"], campo + ".read_status");
      const docValue = centavos(item.document_value_cents, campo + ".document_value_cents", true);
      const docBase = centavos(item.document_base_cents, campo + ".document_base_cents", true);
      const calcValue = centavos(item.calculated_value_cents, campo + ".calculated_value_cents", true);
      const withheld = centavos(item.withheld_value_cents, campo + ".withheld_value_cents", true);
      const compensable = centavos(item.compensable_balance_cents, campo + ".compensable_balance_cents", true);
      if (readStatus === "presente_sem_valor" &&
          (docValue !== null || docBase !== null || calcValue !== null || withheld !== null || compensable !== null)) {
        throw falha("IRRF_INCOMPLETO", campo, "presente_sem_valor exige valores nulos");
      }
      if (readStatus === "identificado" && docValue === null && docBase === null) {
        throw falha("IRRF_INCOMPLETO", campo, "identificado exige document_value ou document_base");
      }
      permitido(item.net_treatment, IRRF_NET_TREATMENTS, campo + ".net_treatment");
      if (item.net_treatment !== "separado") {
        throw falha(
          "IRRF_TRATAMENTO_NAO_SUPORTADO", campo + ".net_treatment",
          "apenas net_treatment='separado' e suportado nesta fase"
        );
      }
      if (item.group_key !== null) {
        groupKey(item.group_key, campo + ".group_key");
        if (!groupKeys.has(item.group_key)) {
          throw falha("REFERENCIA_INVALIDA", campo + ".group_key", "grupo inexistente");
        }
      }
      if (item.import_row_id !== null) uuid(item.import_row_id, campo + ".import_row_id");
      if (item.evidence_document_id !== null) uuid(item.evidence_document_id, campo + ".evidence_document_id");
      if (item.trade_line_number !== null) {
        const n = inteiro(item.trade_line_number, campo + ".trade_line_number", 1, 1000000, true);
        if (!lineNumbers.has(n)) throw falha("REFERENCIA_INVALIDA", campo + ".trade_line_number", "linha inexistente");
      }
    }
    if (irrf.length > 0 && irrfStatus !== "presente") {
      throw falha("IRRF_STATUS_DIVERGENTE", "header.irrf_section_status", "IRRF presente exige status presente");
    }
    if (irrf.length === 0 && irrfStatus === "presente") {
      throw falha("IRRF_STATUS_DIVERGENTE", "header.irrf_section_status", "status presente sem ocorrencia");
    }

    const documentKeys = new Set();
    for (let i = 0; i < documents.length; i++) {
      const doc = documents[i];
      const campo = "p_documents[" + i + "]";
      chavesExatas(doc, DOCUMENT_KEYS, campo);
      const id = uuid(doc.document_id, campo + ".document_id");
      permitido(doc.role, DOCUMENT_ROLES, campo + ".role");
      const chave = id + "|" + doc.role;
      if (documentKeys.has(chave)) throw falha("DOCUMENTO_DUPLICADO", campo, "documento/role repetido");
      documentKeys.add(chave);
      if (doc.import_id !== null) uuid(doc.import_id, campo + ".import_id");
      textoOpcional(doc.notes, campo + ".notes", 2000);
    }

    if (source === "manual") {
      if (documents.some(function (doc) { return doc.import_id !== null; }) ||
          costs.some(function (item) { return item.import_row_id !== null; }) ||
          irrf.some(function (item) { return item.import_row_id !== null || item.evidence_document_id !== null; })) {
        throw falha("ORIGEM_INVALIDA", "proveniencia", "nota manual nao aceita import_id/import_row_id/evidence_document_id");
      }
    } else {
      if (documents.length !== 1) {
        throw falha("PROVENIENCIA_INCOMPLETA", "p_documents", "proveniencia PDF exige exatamente um documento original vinculado");
      }
      const doc = documents[0];
      if (doc.import_id !== sourceImport) {
        throw falha("PROVENIENCIA_DIVERGENTE", "p_documents[0].import_id", "documento deve apontar para a importacao de origem");
      }
      const roleEsperada = supersedes === null ? "original" : "retificador";
      if (doc.role !== roleEsperada) {
        throw falha("PROVENIENCIA_DIVERGENTE", "p_documents[0].role", "papel documental diverge da linhagem da nota");
      }
      if (costs.length !== PDF_CLEAR_COST_FIELDS.length ||
          costs.some(function (item) { return item.import_row_id === null; })) {
        throw falha("PROVENIENCIA_INCOMPLETA", "p_costs", "cada taxa documental Clear exige import_row_id aceito");
      }
      if (irrf.length === 0 || irrf.some(function (item) {
        return item.import_row_id === null || item.evidence_document_id !== doc.document_id;
      })) {
        throw falha("PROVENIENCIA_INCOMPLETA", "p_irrf", "IRRF PDF exige import_row_id e documento de evidencia");
      }
    }

    const positionKeys = new Set();
    for (let i = 0; i < positionGroups.length; i++) {
      const group = positionGroups[i];
      const campo = "p_position_groups[" + i + "]";
      chavesExatas(group, POSITION_GROUP_KEYS, campo);
      const key = groupKey(group.group_key, campo + ".group_key");
      if (positionKeys.has(key)) throw falha("GRUPO_DUPLICADO", campo + ".group_key", "group_key repetido");
      positionKeys.add(key);
      ticker(group.ticker, campo + ".ticker");
      permitido(group.lot_type, LOT_TYPES, campo + ".lot_type");
      permitido(group.operational_strategy, STRATEGIES, campo + ".operational_strategy");
      permitido(group.status, ["rascunho", "aberto", "encerrado", "cancelado"], campo + ".status");
      textoOpcional(group.notes, campo + ".notes", 2000);
    }
    for (const linha of lines) {
      if (linha.position_group_key !== null && !positionKeys.has(linha.position_group_key)) {
        throw falha("REFERENCIA_INVALIDA", "p_content.lines.position_group_key", "grupo inexistente");
      }
    }

    for (let i = 0; i < transfers.length; i++) {
      const transfer = transfers[i];
      const campo = "p_custody_transfers[" + i + "]";
      chavesExatas(transfer, TRANSFER_KEYS, campo);
      const from = uuid(transfer.from_account_id, campo + ".from_account_id");
      const to = uuid(transfer.to_account_id, campo + ".to_account_id");
      if (from === to) throw falha("TRANSFERENCIA_INVALIDA", campo, "contas iguais");
      ticker(transfer.ticker, campo + ".ticker");
      const qty = numero(transfer.quantity, campo + ".quantity", false);
      if (!(qty > 0)) throw falha("TRANSFERENCIA_INVALIDA", campo + ".quantity", "quantidade invalida");
      const basis = centavos(transfer.transferred_cost_basis_cents, campo + ".transferred_cost_basis_cents", true);
      permitido(transfer.cost_status, TRANSFER_COST_STATUS, campo + ".cost_status");
      if (transfer.cost_status === "identificado" && basis === null) {
        throw falha("TRANSFERENCIA_INVALIDA", campo, "custo identificado exige valor");
      }
      if (transfer.transfer_fee_item_key !== null) {
        itemKey(transfer.transfer_fee_item_key, campo + ".transfer_fee_item_key");
        if (!itemKeys.has(transfer.transfer_fee_item_key)) {
          throw falha("REFERENCIA_INVALIDA", campo + ".transfer_fee_item_key", "custo inexistente");
        }
      }
      dataIso(transfer.effective_date, campo + ".effective_date");
      if (transfer.document_id !== null) uuid(transfer.document_id, campo + ".document_id");
      const status = permitido(transfer.status, TRANSFER_STATUS, campo + ".status");
      if (status === "confirmada" && transfer.cost_status !== "identificado") {
        throw falha("TRANSFERENCIA_INVALIDA", campo, "transferencia confirmada exige custo identificado");
      }
      texto(transfer.reason, campo + ".reason", { max: 1000 });
    }

    for (let i = 0; i < allocations.length; i++) {
      const alloc = allocations[i];
      const campo = "p_allocations[" + i + "]";
      chavesExatas(alloc, ALLOCATION_KEYS, campo);
      itemKey(alloc.cost_item_key, campo + ".cost_item_key");
      if (!itemKeys.has(alloc.cost_item_key)) {
        throw falha("REFERENCIA_INVALIDA", campo + ".cost_item_key", "custo inexistente");
      }
      const n = inteiro(alloc.trade_line_number, campo + ".trade_line_number", 1, 1000000, false);
      if (!lineNumbers.has(n)) throw falha("REFERENCIA_INVALIDA", campo + ".trade_line_number", "linha inexistente");
      permitido(alloc.allocation_purpose, ALLOCATION_PURPOSES, campo + ".allocation_purpose");
      centavos(alloc.amount_cents, campo + ".amount_cents", false);
      if (alloc.amount_cents <= 0) throw falha("VALOR_INVALIDO", campo + ".amount_cents", "rateio deve ser positivo");
      texto(alloc.justification, campo + ".justification", { max: 2000 });
      permitido(alloc.status, ALLOCATION_STATUS, campo + ".status");
    }

    const bytesConteudo = v2.contarBytesUtf8(JSON.stringify(content));
    if (bytesConteudo > MAX_CONTENT_BYTES - MARGEM_BYTES) {
      throw falha("CONTEUDO_EXCEDE_LIMITE", "p_content", "conteudo excede o limite conservador de 1 MiB");
    }
    const bytesColecoes = v2.contarBytesUtf8(JSON.stringify(costs)) +
      v2.contarBytesUtf8(JSON.stringify(irrf)) +
      v2.contarBytesUtf8(JSON.stringify(irrfGroups)) +
      v2.contarBytesUtf8(JSON.stringify(documents)) +
      v2.contarBytesUtf8(JSON.stringify(positionGroups)) +
      v2.contarBytesUtf8(JSON.stringify(transfers)) +
      v2.contarBytesUtf8(JSON.stringify(allocations));
    if (bytesColecoes > MAX_COLECOES_BYTES - MARGEM_BYTES) {
      throw falha("COLECOES_EXCEDEM_LIMITE", "colecoes", "colecoes excedem o limite conservador de 2 MiB");
    }

    return {
      p_client_id: pClientId,
      account_id: accountId,
      broker_id: brokerId,
      account_label: accountLabel,
      note_number: numeroNota,
      note_sheet: noteSheet,
      trade_date: tradeDate,
      source: source,
      source_import_id: sourceImport,
      irrf_section_status: irrfStatus,
      note_lineage_id: noteLineage,
      totalComponentes: contagem.total,
      componentes: contagem.porColecao
    };
  }

  function validarPayloadOuFalhar(payload) {
    try {
      return validarPayload(payload);
    } catch (e) {
      if (e && e.codigo) throw e;
      throw falha("PAYLOAD_INVALIDO", "payload", e && e.message ? e.message : "payload invalido");
    }
  }

  function adaptarNota(nota, opcoes) {
    const bloqueios = [];
    const avisos = [];
    const bloquear = function (codigo, campo, mensagem) {
      adicionarBloqueio(bloqueios, codigo, campo, mensagem);
    };
    const resultadoVazio = function () {
      return { ok: false, payload: null, bloqueios: bloqueios, avisos: avisos };
    };

    if (!ehObjeto(nota)) {
      bloquear("NOTA_INVALIDA", "nota", "nota local ausente ou invalida");
      return resultadoVazio();
    }
    if (!ehObjeto(opcoes)) {
      bloquear("OPCOES_INVALIDAS", "opcoes", "metadados remotos ausentes");
      return resultadoVazio();
    }

    let ownerId;
    try {
      ownerId = uuid(opcoes.ownerId, "opcoes.ownerId");
    } catch (e) {
      bloquear("OWNER_INVALIDO", "opcoes.ownerId", e.message);
    }

    const modo = nota.modo;
    if (modo !== "acoes_a_vista") {
      bloquear("FUTUROS_BLOQUEADOS", "nota.modo", "v3 aceita somente acoes_a_vista; futuros permanecem locais");
    }

    const source = opcoes.source;
    let sourceImportId = null;
    let documentId = null;
    let importRowIds = null;
    let pdfClear = null;
    if (source !== "manual" && source !== "pdf_import") {
      bloquear("ORIGEM_NAO_INFORMADA", "opcoes.source", "informe explicitamente manual ou pdf_import");
    } else if (source === "manual") {
      if (opcoes.sourceImportId !== undefined && opcoes.sourceImportId !== null) {
        bloquear("ORIGEM_INVALIDA", "opcoes.sourceImportId", "source manual nao aceita source_import_id");
      }
      if (opcoes.documentId !== undefined && opcoes.documentId !== null) {
        bloquear("ORIGEM_INVALIDA", "opcoes.documentId", "source manual nao aceita document_id");
      }
      if (opcoes.importRowIds !== undefined && opcoes.importRowIds !== null) {
        bloquear("ORIGEM_INVALIDA", "opcoes.importRowIds", "source manual nao aceita import_row_ids");
      }
      if (opcoes.costSource === "manual_clear") {
        try {
          pdfClear = analisarResumoPdfClear(nota, true);
        } catch (e) {
          bloquear(e.codigo || "CLEAR_RESUMO_INVALIDO", e.campo || "nota.resumo.pdf_clear", e.message);
        }
      }
    } else {
      try { sourceImportId = uuid(opcoes.sourceImportId, "opcoes.sourceImportId"); }
      catch (e) { bloquear("PDF_PROVENIENCIA_BLOQUEADA", "opcoes.sourceImportId", e.message); }
      try { documentId = uuid(opcoes.documentId, "opcoes.documentId"); }
      catch (e) { bloquear("PDF_PROVENIENCIA_BLOQUEADA", "opcoes.documentId", e.message); }
      if (opcoes.costSource !== "pdf_clear") {
        bloquear("FONTE_CUSTOS_INDEFINIDA", "opcoes.costSource", "nota PDF exige costSource=pdf_clear");
      }
      try {
        pdfClear = analisarResumoPdfClear(nota);
      } catch (e) {
        bloquear(e.codigo || "PDF_RESUMO_INVALIDO", e.campo || "nota.resumo.pdf_clear", e.message);
      }
      if (!ehObjeto(opcoes.importRowIds)) {
        bloquear("PDF_PROVENIENCIA_BLOQUEADA", "opcoes.importRowIds", "import_rows aceitas da importacao ainda nao foram vinculadas");
      } else {
        const chavesEsperadas = PDF_CLEAR_COST_FIELDS.map(function (campo) {
          return "cost:" + campo.group + ":" + campo.key;
        }).concat(["irrf:irrf_operacoes"]).sort();
        const chavesRecebidas = Object.keys(opcoes.importRowIds).sort();
        if (chavesRecebidas.length !== chavesEsperadas.length ||
            chavesRecebidas.some(function (chave, i) { return chave !== chavesEsperadas[i]; })) {
          bloquear("PDF_PROVENIENCIA_BLOQUEADA", "opcoes.importRowIds", "mapa de import_rows incompleto ou com chaves desconhecidas");
        } else {
          importRowIds = {};
          const idsUnicos = new Set();
          for (const chave of chavesEsperadas) {
            try {
              const id = uuid(opcoes.importRowIds[chave], "opcoes.importRowIds." + chave);
              if (idsUnicos.has(id)) {
                bloquear("PROVENIENCIA_DUPLICADA", "opcoes.importRowIds." + chave, "um import_row_id nao pode representar duas ocorrencias");
              }
              idsUnicos.add(id);
              importRowIds[chave] = id;
            } catch (e) {
              bloquear("PDF_PROVENIENCIA_BLOQUEADA", "opcoes.importRowIds." + chave, e.message);
            }
          }
        }
      }
    }

    const versao = opcoes.version === undefined || opcoes.version === null ? 1 : opcoes.version;
    if (!Number.isSafeInteger(versao) || versao < 1) {
      bloquear("VERSAO_INVALIDA", "opcoes.version", "versao deve ser inteiro >= 1");
    }
    const supersedes = opcoes.supersedesId === undefined || opcoes.supersedesId === null
      ? null
      : opcoes.supersedesId;
    let supersedesValido = null;
    if (supersedes !== null) {
      try { supersedesValido = uuid(supersedes, "opcoes.supersedesId"); }
      catch (e) { bloquear("SUPERSEDES_INVALIDO", "opcoes.supersedesId", e.message); }
      if (versao < 2) bloquear("VERSAO_INVALIDA", "opcoes.version", "correcao exige versao >= 2");
    } else if (versao !== 1) {
      bloquear("VERSAO_INVALIDA", "opcoes.version", "nota raiz deve ter versao 1");
    }
    const motivo = opcoes.correctionReason === undefined || opcoes.correctionReason === null
      ? null
      : opcoes.correctionReason;
    if (supersedesValido !== null) {
      if (typeof motivo !== "string" || motivo.trim() === "") {
        bloquear("CORRECAO_SEM_MOTIVO", "opcoes.correctionReason", "correcao exige motivo");
      } else if (motivo.length > 2000) {
        bloquear("CORRECAO_SEM_MOTIVO", "opcoes.correctionReason", "motivo excede 2000 caracteres");
      }
    } else if (motivo !== null) {
      bloquear("CORRECAO_SEM_ORIGEM", "opcoes.correctionReason", "motivo sem supersedes");
    }
    let noteLineageId = null;
    if (supersedesValido !== null) {
      try { noteLineageId = uuid(opcoes.noteLineageId, "opcoes.noteLineageId"); }
      catch (e) { bloquear("LINHAGEM_AUSENTE", "opcoes.noteLineageId", "correcao exige noteLineageId"); }
    } else if (opcoes.noteLineageId !== undefined && opcoes.noteLineageId !== null) {
      bloquear("LINHAGEM_INVALIDA", "opcoes.noteLineageId", "nota raiz nao aceita noteLineageId");
    }

    const broker = opcoes.broker;
    const conta = opcoes.conta;
    let brokerId = null;
    let contaId = null;
    if (!ehObjeto(broker)) bloquear("BROKER_AUSENTE", "opcoes.broker", "broker remoto ausente");
    if (!ehObjeto(conta)) bloquear("CONTA_AUSENTE", "opcoes.conta", "conta remota ausente");
    if (ehObjeto(broker)) {
      try { brokerId = uuid(broker.id, "broker.id"); }
      catch (e) { bloquear("BROKER_INVALIDO", "broker.id", e.message); }
    }
    if (ehObjeto(conta)) {
      try { contaId = uuid(conta.id, "conta.id"); }
      catch (e) { bloquear("CONTA_INVALIDA", "conta.id", e.message); }
      if (brokerId !== null) {
        try {
          const contaBroker = uuid(conta.broker_id, "conta.broker_id");
          if (contaBroker !== brokerId) {
            bloquear("CONTA_BROKER_DIVERGENTE", "conta.broker_id", "conta nao pertence ao broker");
          }
        } catch (e) {
          bloquear("CONTA_INVALIDA", "conta.broker_id", e.message);
        }
      }
      if (conta.owner_id !== undefined && conta.owner_id !== null) {
        try {
          const contaOwner = uuid(conta.owner_id, "conta.owner_id");
          if (typeof ownerId === "string" && contaOwner !== ownerId) {
            bloquear("CONTA_OWNER_DIVERGENTE", "conta.owner_id", "conta nao pertence ao owner");
          }
        } catch (e) {
          bloquear("CONTA_INVALIDA", "conta.owner_id", e.message);
        }
      }
    }
    if (ehObjeto(broker) && broker.owner_id !== undefined && broker.owner_id !== null) {
      try {
        const brokerOwner = uuid(broker.owner_id, "broker.owner_id");
        if (typeof ownerId === "string" && brokerOwner !== ownerId) {
          bloquear("BROKER_OWNER_DIVERGENTE", "broker.owner_id", "broker nao pertence ao owner");
        }
      } catch (e) {
        bloquear("BROKER_INVALIDO", "broker.owner_id", e.message);
      }
    }

    const instrumentos = indexarInstrumentos(opcoes.instrumentos, bloqueios);
    const mapaCorrecao = supersedesValido !== null
      ? construirMapaLinhas(opcoes.lineMap, bloqueios)
      : null;
    if (supersedesValido === null && opcoes.lineMap !== undefined &&
        opcoes.lineMap !== null && (!Array.isArray(opcoes.lineMap) || opcoes.lineMap.length > 0)) {
      bloquear("LINE_MAP_INESPERADO", "opcoes.lineMap", "nota raiz nao aceita lineMap");
    }
    if (mapaCorrecao && Array.isArray(nota.linhas)) {
      const linhasPorId = new Map();
      for (let i = 0; i < nota.linhas.length; i++) {
        const l = nota.linhas[i];
        if (l && typeof l.id === "string" && l.id !== "") linhasPorId.set(l.id, i + 1);
      }
      const entradas = new Set();
      for (const e of mapaCorrecao.porId.values()) entradas.add(e);
      for (const e of mapaCorrecao.porNumero.values()) entradas.add(e);
      for (const entrada of entradas) {
        if (entrada.local_line_id !== undefined && entrada.local_line_id !== null &&
            entrada.local_line_number !== undefined && entrada.local_line_number !== null) {
          const porId = linhasPorId.get(String(entrada.local_line_id));
          const porNumero = Number(entrada.local_line_number);
          if (porId !== porNumero) {
            bloquear("LINHAGEM_AMBIGUA", "lineMap", "local_line_id e local_line_number apontam para linhas diferentes");
          }
        }
      }
    }

    const notaId = nota.id;
    if (typeof notaId !== "string" || !ID_LOCAL_RE.test(notaId)) {
      bloquear("NOTA_ID_INVALIDO", "nota.id", "id local invalido");
    }
    let numeroNota = null;
    try { numeroNota = notaNumber(nota.nr_nota); }
    catch (e) { bloquear("NOTA_NUMERO_INVALIDO", "nota.nr_nota", e.message); }
    let folha = null;
    try {
      const bruto = typeof nota.folha === "string" ? nota.folha.trim() : nota.folha;
      if (typeof bruto === "string" && !/^\d+$/.test(bruto)) throw new Error("folha invalida");
      folha = inteiro(typeof bruto === "string" ? Number(bruto) : bruto, "nota.folha", 1, 9999, false);
    } catch (e) {
      bloquear("FOLHA_INVALIDA", "nota.folha", e.message);
    }
    let dataPregao = null;
    try { dataPregao = dataIso(nota.data_pregao, "nota.data_pregao"); }
    catch (e) { bloquear("DATA_INVALIDA", "nota.data_pregao", e.message); }

    const linhasLocal = nota.linhas;
    if (!Array.isArray(linhasLocal) || linhasLocal.length < 1 || linhasLocal.length > MAX_LINHAS) {
      bloquear("LINHAS_INVALIDAS", "nota.linhas", "nota deve ter 1 a " + MAX_LINHAS + " linhas");
      if (Array.isArray(linhasLocal) && linhasLocal.length > MAX_LINHAS) {
        return resultadoVazio();
      }
    }
    const resumo = nota.resumo;
    if (!ehObjeto(resumo) || !ehObjeto(resumo.r) || !ehObjeto(resumo.dc)) {
      bloquear("RESUMO_INVALIDO", "nota.resumo", "resumo ausente ou invalido");
    } else {
      for (const chave of Object.keys(resumo.r)) {
        if (RESUMO_KEYS.indexOf(chave) === -1) {
          bloquear(
            "CAMPO_RESUMO_NAO_MAPEADO", "resumo." + chave,
            "campo de resumo sem mapeamento seguro; nota permanece local"
          );
        }
      }
    }

    const clearCostSource = source === "pdf_import" ||
      (source === "manual" && opcoes.costSource === "manual_clear");
    const totalCostsCents = clearCostSource
      ? (pdfClear ? pdfClear.totalCostsCents : null)
      : lerCentavosResumo(nota, "total_custos", bloqueios, false);
    if (clearCostSource && totalCostsCents === null) {
      bloquear("CLEAR_CUSTOS_INVALIDOS", "nota.resumo.pdf_clear", "nao foi possivel apurar a soma dos custos Clear");
    }
    const valorNegociosCents = lerCentavosResumo(nota, "valor_negocios", bloqueios, false);
    const totalLiquidoResumoCents = lerCentavosResumo(nota, "total_liquido", bloqueios, false);
    const totalConferenciaResumoCents = lerCentavosResumo(nota, "total_conferencia", bloqueios, true);
    if (totalCostsCents !== null && totalCostsCents < 0) {
      bloquear("CUSTO_NEGATIVO", "resumo.total_custos", "total de custos nao pode ser negativo");
    }
    if (valorNegociosCents !== null && valorNegociosCents < 0) {
      bloquear("VALOR_NEGATIVO", "resumo.valor_negocios", "valor dos negocios nao pode ser negativo");
    }
    for (const [chave, rotulo] of UNMAPPED_COST_FIELDS) {
      const valor = lerCentavosResumo(nota, chave, bloqueios, true);
      if (valor !== null && valor !== 0) {
        bloquear(
          "CAMPO_CUSTO_NAO_MAPEADO",
          "resumo." + chave,
          rotulo + " nao tem mapeamento canonico seguro; nota permanece local"
        );
      }
    }
    const valorNegociosSigned = sinalCentavos(
      valorNegociosCents, lerDc(nota, "valor_negocios_dc"), "resumo.dc.valor_negocios_dc", bloqueios
    );
    const totalLiquidoSigned = sinalCentavos(
      totalLiquidoResumoCents, lerDc(nota, "total_liquido_dc"), "resumo.dc.total_liquido_dc", bloqueios
    );
    const totalConferenciaSigned = totalConferenciaResumoCents === null
      ? null
      : sinalCentavos(
        totalConferenciaResumoCents,
        lerDc(nota, "total_conferencia_dc"),
        "resumo.dc.total_conferencia_dc",
        bloqueios
      );

    if (typeof nota.total_liquido !== "number" || !Number.isSafeInteger(nota.total_liquido) ||
        (totalLiquidoSigned !== null && nota.total_liquido !== totalLiquidoSigned)) {
      bloquear("TOTAL_LIQUIDO_DIVERGENTE", "nota.total_liquido", "total liquido local diverge do resumo");
    }
    if (totalConferenciaSigned === null) {
      if (nota.total_conferencia !== null && nota.total_conferencia !== undefined) {
        bloquear("TOTAL_CONFERENCIA_DIVERGENTE", "nota.total_conferencia", "conferencia sem valor no resumo");
      }
    } else if (nota.total_conferencia !== totalConferenciaSigned) {
      bloquear("TOTAL_CONFERENCIA_DIVERGENTE", "nota.total_conferencia", "conferencia local diverge do resumo");
    }

    let costSource = opcoes.costSource;
    if (source === "pdf_import") {
      if (costSource !== "pdf_clear") {
        bloquear("FONTE_CUSTOS_INDEFINIDA", "opcoes.costSource", "PDF Clear exige pdf_clear");
      }
    } else if (costSource !== "summary" && costSource !== "line" && costSource !== "manual_clear") {
      bloquear("FONTE_CUSTOS_INDEFINIDA", "opcoes.costSource", "informe summary, line ou manual_clear");
    }

    let irrfStatus = opcoes.irrfStatus;
    if (["nao_verificada", "ausente", "presente", "ambiguo"].indexOf(irrfStatus) === -1) {
      bloquear("IRRF_STATUS_AUSENTE", "opcoes.irrfStatus", "status de IRRF nao informado");
    } else if (irrfStatus === "ambiguo") {
      bloquear(
        "IRRF_AMBIGUO_BLOQUEADO", "opcoes.irrfStatus",
        "secao IRRF ambigua exige ocorrencia ambigua; bloqueada nesta fase"
      );
    }
    let netTreatment = opcoes.irrfNetTreatment;
    if (netTreatment !== undefined && netTreatment !== null &&
        ["separado", "ja_deduzido", "indeterminado"].indexOf(netTreatment) === -1) {
      bloquear("IRRF_TRATAMENTO_INVALIDO", "opcoes.irrfNetTreatment", "tratamento de IRRF invalido");
    }

    const linhas = [];
    const linhasDados = [];
    const idsLinhas = new Set();
    let purchasesCents = 0;
    let salesCents = 0;
    let signedCents = 0;
    let lineFeesTotal = 0;
    let lineMapUsados = new Set();

    if (Array.isArray(linhasLocal)) {
      for (let i = 0; i < linhasLocal.length; i++) {
        const linha = linhasLocal[i];
        const numeroLinha = i + 1;
        if (!ehObjeto(linha)) {
          bloquear("LINHA_INVALIDA", "nota.linhas[" + i + "]", "linha invalida");
          continue;
        }
        if (linha.id !== undefined && linha.id !== null &&
            (typeof linha.id !== "string" || !ID_LOCAL_RE.test(linha.id))) {
          bloquear("LINHA_ID_INVALIDO", "nota.linhas[" + i + "].id", "identificador local invalido");
        }
        const chaveLocal = chaveLinhaLocal(linha, i);
        if (idsLinhas.has(chaveLocal)) {
          bloquear("LINHA_DUPLICADA", "nota.linhas[" + i + "].id", "identificador local repetido");
          continue;
        }
        idsLinhas.add(chaveLocal);

        const mercadoLinha = linha.market ||
          (nota.modo === "day_trade_futuros" ? "futuro" : "a_vista");
        const categoriasMercado = ASSET_CATEGORIES_BY_MARKET[mercadoLinha] || [];
        if (MARKETS.indexOf(mercadoLinha) === -1) {
          bloquear("MERCADO_INVALIDO", "nota.linhas[" + i + "].market", "selecione À Vista, Opções ou Futuros");
        }
        if (nota.modo === "day_trade_futuros" && mercadoLinha !== "futuro") {
          bloquear("MERCADO_INVALIDO", "nota.linhas[" + i + "].market", "o padrão Day Trade/Futuros exige mercado Futuros");
        }
        const instrumento = instrumentos ? instrumentos.get(normalizarChaveTicker(linha.mercadoria)) : null;
        if (!instrumento) {
          bloquear("INSTRUMENTO_AUSENTE", "nota.linhas[" + i + "].mercadoria", "instrumento inexistente no catalogo");
        } else if (categoriasMercado.indexOf(instrumento.asset_category) === -1) {
          bloquear("INSTRUMENTO_MERCADO_DIVERGENTE", "instrumento.asset_category", "categoria do instrumento não corresponde ao mercado selecionado");
        }
        if (instrumento && linha.vencimento && instrumento.expiry_date) {
          const desejado = String(linha.vencimento).trim();
          const esperado = String(instrumento.expiry_date).trim();
          if (desejado !== esperado) {
            bloquear("VENCIMENTO_DIVERGENTE", "nota.linhas[" + i + "].vencimento", "vencimento difere do catalogo");
          }
        }

        const lado = linha.lado;
        const dc = linha.dc;
        if ((lado !== "C" && lado !== "V") || (dc !== "D" && dc !== "C")) {
          bloquear("LINHA_INVALIDA", "nota.linhas[" + i + "]", "lado ou D/C invalido");
          continue;
        }
        if ((lado === "C" && dc !== "D") || (lado === "V" && dc !== "C")) {
          bloquear("DC_INVALIDO", "nota.linhas[" + i + "].dc", "lado e D/C incompativeis");
          continue;
        }
        let quantidade = null;
        try {
          quantidade = typeof linha.qtd === "string" ? Number(linha.qtd) : linha.qtd;
          quantidade = inteiro(quantidade, "linha.qtd", 1, 1000000000, false);
        } catch (e) {
          bloquear("QUANTIDADE_INVALIDA", "nota.linhas[" + i + "].qtd", e.message);
        }
        let preco = null;
        try { preco = v2.parsePrecoUnitario(linha.preco); }
        catch (e) { bloquear("PRECO_INVALIDO", "nota.linhas[" + i + "].preco", e.message); }
        let valorCents = null;
        try { valorCents = v2.parseCentavosLocal(linha.valor, "linha.valor"); }
        catch (e) { bloquear("VALOR_INVALIDO", "nota.linhas[" + i + "].valor", e.message); }
        if (valorCents !== null && valorCents < 0) {
          bloquear("VALOR_NEGATIVO", "nota.linhas[" + i + "].valor", "valor da linha nao pode ser negativo");
        }
        let taxaCents = 0;
        try { taxaCents = v2.parseCentavosLocal(linha.taxa === undefined ? 0 : linha.taxa, "linha.taxa"); }
        catch (e) { bloquear("TAXA_INVALIDA", "nota.linhas[" + i + "].taxa", e.message); }
        if (taxaCents < 0) bloquear("TAXA_INVALIDA", "nota.linhas[" + i + "].taxa", "taxa negativa");
        lineFeesTotal += taxaCents;

        let grossCents = null;
        if (quantidade !== null && preco !== null) {
          let calculado = null;
          try {
            calculado = centavosDoProduto(
              quantidade, preco, "nota.linhas[" + i + "].valor"
            );
          } catch (e) {
            bloquear(e.codigo || "VALOR_LINHA_DIVERGENTE", "nota.linhas[" + i + "].valor", e.message);
          }
          if (calculado !== null) {
            if (!Number.isSafeInteger(calculado) || calculado < 0) {
              bloquear("VALOR_LINHA_DIVERGENTE", "nota.linhas[" + i + "]", "valor calculado invalido");
            } else if (calculado === 0) {
              bloquear("VALOR_NAO_POSITIVO", "nota.linhas[" + i + "].valor", "valor da linha deve ser positivo");
            } else if (valorCents !== null && calculado !== valorCents) {
              bloquear("VALOR_LINHA_DIVERGENTE", "nota.linhas[" + i + "].valor", "valor difere de quantidade x preco");
            } else {
              grossCents = calculado;
            }
          }
        }

        const modalidade = linha.modalidade === undefined || linha.modalidade === null
          ? ""
          : linha.modalidade;
        if (MODALIDADES_LOCAIS.indexOf(modalidade) === -1) {
          bloquear("MODALIDADE_INVALIDA", "nota.linhas[" + i + "].modalidade", "selecione Comum ou Day Trade");
        }
        const taxModality = modalidade === "common" ? "comum"
          : modalidade === "day_trade" ? "day_trade" : "nao_classificado";
        const modalityOriginal = modalidade === "common" ? "comum"
          : modalidade === "day_trade" ? "day_trade" : null;

        const extra = extrairLinhaExtra(opcoes, linha, i);
        let lotType = null;
        if (extra.lot_type !== undefined && extra.lot_type !== null) {
          if (LOT_TYPES.indexOf(extra.lot_type) === -1) {
            bloquear("LOTE_INVALIDO", "lineExtras.lot_type", "lot_type invalido");
          } else {
            lotType = extra.lot_type;
          }
        }
        let strategy = "nao_informada";
        if (extra.operational_strategy !== undefined && extra.operational_strategy !== null) {
          if (STRATEGIES.indexOf(extra.operational_strategy) === -1) {
            bloquear("ESTRATEGIA_INVALIDA", "lineExtras.operational_strategy", "estrategia invalida");
          } else {
            strategy = extra.operational_strategy;
          }
        }

        let lineMap = null;
        if (supersedesValido !== null && mapaCorrecao) {
          try {
            lineMap = obterLinhaMap(mapaCorrecao, linha, i);
          } catch (e) {
            bloquear("LINHAGEM_AMBIGUA", "lineMap", e.message);
          }
          if (!lineMap) {
            bloquear("LINHAGEM_AUSENTE", "lineMap", "linha " + numeroLinha + " sem mapeamento");
          } else {
            const entradaMapa = lineMap;
            const validado = validarLinhaMapEntrada(lineMap, linha, i, bloqueios);
            if (validado) {
              lineMap = validado;
              lineMapUsados.add(entradaMapa);
            }
          }
        }

        let lineLineageId;
        let supersedesLineId;
        if (supersedesValido === null) {
          lineLineageId = uuidLinhagemRaiz(ownerId || "owner", notaId || "nota", chaveLocal);
          supersedesLineId = null;
        } else if (lineMap && lineMap.nova) {
          lineLineageId = uuidLinhagemNova(ownerId || "owner", notaId || "nota", versao, chaveLocal);
          supersedesLineId = null;
        } else if (lineMap) {
          lineLineageId = lineMap.line_lineage_id;
          supersedesLineId = lineMap.supersedes_line_id;
        } else {
          lineLineageId = null;
          supersedesLineId = null;
        }

        if (grossCents !== null && lado === "C") {
          purchasesCents += grossCents;
          signedCents -= grossCents;
        } else if (grossCents !== null && lado === "V") {
          salesCents += grossCents;
          signedCents += grossCents;
        }
        if (linha.valor_signed !== undefined && linha.valor_signed !== null && grossCents !== null) {
          const esperado = dc === "D" ? -grossCents : grossCents;
          if (linha.valor_signed !== esperado) {
            bloquear("VALOR_SIGNADO_DIVERGENTE", "nota.linhas[" + i + "].valor_signed", "valor_signed diverge");
          }
        }

        const clientLineId = uuidLinha(ownerId || "owner", notaId || "nota", versao, chaveLocal);
        linhasDados.push({
          grossCents: grossCents,
          taxaCents: taxaCents,
          lineNumber: numeroLinha
        });
        linhas.push({
          client_line_id: clientLineId,
          direction: dc,
          executed_at: null,
          execution_time_status: "nao_informada",
          gross_value: grossCents === null ? 0 : v2.centavosParaReais(grossCents, "gross_value"),
          line_lineage_id: lineLineageId,
          line_number: numeroLinha,
          lot_type: lotType,
          market: mercadoLinha,
          modality_original: modalityOriginal,
          operational_strategy: "nao_informada",
          position_group_key: null,
          price: preco === null ? 0 : preco,
          quantity: quantidade === null ? 0 : quantidade,
          side: lado === "C" ? "compra" : "venda",
          supersedes_line_id: supersedesLineId,
          tax_modality: taxModality,
          ticker: instrumento ? instrumento.ticker : normalizarChaveTicker(linha.mercadoria)
        });
      }
    }
    if (supersedesValido !== null && mapaCorrecao) {
      for (const entrada of mapaCorrecao.porId.values()) {
        if (lineMapUsados.has(entrada) === false) {
          bloquear("LINHAGEM_SOBRANDO", "lineMap", "mapeamento sem linha local correspondente");
        }
      }
      for (const entrada of mapaCorrecao.porNumero.values()) {
        if (lineMapUsados.has(entrada) === false) {
          bloquear("LINHAGEM_SOBRANDO", "lineMap", "mapeamento sem linha local correspondente");
        }
      }
    }

    let totalCosts = totalCostsCents;
    if (totalCosts === null) totalCosts = 0;
    let totalLiquido = totalLiquidoSigned;
    if (totalLiquido === null) totalLiquido = 0;
    if (valorNegociosSigned === null) valorNegociosSigned = 0;

    if (valorNegociosSigned !== signedCents) {
      bloquear("VALOR_NEGOCIOS_DIVERGENTE", "resumo.valor_negocios", "valor dos negocios difere da soma das linhas");
    }
    if (purchasesCents + salesCents <= 0) {
      bloquear("VALOR_NAO_POSITIVO", "resumo.valor_negocios", "total bruto deve ser positivo");
    }
    if (totalLiquido !== signedCents - totalCosts) {
      bloquear("TOTAL_LIQUIDO_DIVERGENTE", "resumo.total_liquido", "total liquido difere de bruto assinado - custos");
    }

    const pCosts = [];
    const pIrrf = [];
    if (costSource === "summary") {
      let somaResumo = 0;
      for (const [chave, rotulo] of COST_FIELDS) {
        const valor = lerCentavosResumo(nota, chave, bloqueios, true);
        if (valor === null) continue;
        if (valor < 0) {
          bloquear("CUSTO_NEGATIVO", "resumo." + chave, "custo negativo");
          continue;
        }
        if (valor === 0) continue;
        somaResumo += valor;
        pCosts.push({
          item_key: "summary:" + chave,
          item_kind: "folha",
          original_label: rotulo,
          normalized_code: null,
          section: "custos_operacionais",
          line_number: null,
          parent_key: null,
          amount_cents: valor,
          direction: "D",
          read_status: "identificado",
          financial_reconciliation_treatment: "incluir",
          tax_cost_treatment: "pendente_validacao",
          source_text: rotulo,
          justification: "Custo agregado do resumo; classificacao fiscal pendente.",
          documentary_reference: null,
          normative_reference: null,
          import_row_id: null
        });
      }
      if (somaResumo !== totalCosts) {
        bloquear("CUSTOS_NAO_CONCILIADOS", "resumo.total_custos", "campos de custo nao fecham com total_custos");
      }
      if (lineFeesTotal > totalCosts) {
        bloquear("CUSTOS_NAO_CONCILIADOS", "nota.linhas.taxa", "taxas por linha excedem total_custos");
      } else if (lineFeesTotal > 0) {
        avisos.push("Taxas por linha nao foram somadas: a fonte canonica e o resumo.");
      }
    } else if (costSource === "line") {
      if (lineFeesTotal !== totalCosts) {
        bloquear("CUSTOS_NAO_CONCILIADOS", "nota.linhas.taxa", "taxas por linha nao fecham com total_custos");
      }
      for (const dados of linhasDados) {
        if (!(dados.taxaCents > 0)) continue;
        pCosts.push({
          item_key: "line:" + dados.lineNumber,
          item_kind: "folha",
          original_label: "Taxa operacional da linha " + dados.lineNumber,
          normalized_code: null,
          section: "custos_operacionais",
          line_number: dados.lineNumber,
          parent_key: null,
          amount_cents: dados.taxaCents,
          direction: "D",
          read_status: "identificado",
          financial_reconciliation_treatment: "incluir",
          tax_cost_treatment: "pendente_validacao",
          source_text: "Taxa da linha " + dados.lineNumber,
          justification: "Taxa detalhada da linha; classificacao fiscal pendente.",
          documentary_reference: null,
          normative_reference: null,
          import_row_id: null
        });
      }
      let somaResumo = 0;
      for (const [chave] of COST_FIELDS) {
        const valor = lerCentavosResumo(nota, chave, bloqueios, true);
        if (valor !== null && valor !== 0) somaResumo += valor;
      }
      if (somaResumo > 0) avisos.push("Campos de custo do resumo foram ignorados; a fonte canonica e a linha.");
    } else if (costSource === "pdf_clear" || costSource === "manual_clear") {
      const origemPdfClear = costSource === "pdf_clear";
      if (!pdfClear || (origemPdfClear && !ehObjeto(importRowIds))) {
        bloquear(
          origemPdfClear ? "PDF_PROVENIENCIA_BLOQUEADA" : "CLEAR_RESUMO_INVALIDO",
          origemPdfClear ? "opcoes.importRowIds" : "nota.resumo.pdf_clear",
          origemPdfClear
            ? "PDF exige resumo valido e import_rows aceitas vinculadas"
            : "nota manual exige resumo Clear completo e reconciliado"
        );
      } else {
        for (const campo of PDF_CLEAR_COST_FIELDS) {
          const key = "cost:" + campo.group + ":" + campo.key;
          const dados = pdfClear.custos[key];
          if (!origemPdfClear && dados.ausente === true) continue;
          const importRowId = origemPdfClear ? importRowIds[key] : null;
          pCosts.push({
            item_key: (origemPdfClear ? "pdf_clear:" : "manual_clear:") + campo.group + ":" + campo.key,
            item_kind: "folha",
            original_label: campo.label,
            normalized_code: "clear." + campo.code,
            section: campo.section,
            line_number: null,
            parent_key: null,
            amount_cents: dados.amount_cents,
            direction: dados.direction,
            read_status: "identificado",
            financial_reconciliation_treatment: "incluir",
            tax_cost_treatment: "pendente_validacao",
            source_text: campo.label,
            justification: origemPdfClear
              ? "Taxa transcrita do resumo original Clear; tratamento fiscal pendente de revisao."
              : "Campo Clear informado manualmente; tratamento fiscal pendente de revisao.",
            documentary_reference: origemPdfClear ? "Nota " + String(nota.nr_nota || "") : null,
            normative_reference: null,
            import_row_id: importRowId
          });
        }
      }
    }

    if (source === "pdf_import" || costSource === "manual_clear") {
      if (pdfClear) {
        const modalidades = Array.from(new Set((nota.linhas || []).map(function (linha) {
          if (linha.tax_modality === "comum" || linha.modalidade === "common") return "comum";
          if (linha.tax_modality === "day_trade" || linha.modalidade === "day_trade") return "day_trade";
          return "nao_classificado";
        })));
        if (modalidades.length !== 1 || modalidades[0] === "nao_classificado") {
          bloquear("IRRF_MODALIDADE_NAO_CLASSIFICADA", "nota.linhas", "IRRF Clear exige modalidade fiscal explicita e uniforme");
        }
        const taxModality = modalidades.length === 1 ? modalidades[0] : "nao_classificado";
        const importRowId = source === "pdf_import" && importRowIds
          ? importRowIds["irrf:irrf_operacoes"]
          : null;
        pIrrf.push({
          source_kind: "resumo",
          source_item_key: source === "pdf_import"
            ? "pdf_clear:irrf_operacoes"
            : "manual_clear:irrf_operacoes",
          tax_modality: taxModality,
          read_status: "identificado",
          document_value_cents: pdfClear.irrf.amount_cents,
          document_base_cents: null,
          calculated_value_cents: null,
          withheld_value_cents: pdfClear.irrf.amount_cents,
          compensable_balance_cents: null,
          net_treatment: netTreatment,
          group_key: null,
          import_row_id: importRowId,
          evidence_document_id: source === "pdf_import" ? documentId : null,
          trade_line_number: null
        });
      }
    } else {
      const irrfOperacional = lerCentavosResumo(nota, "irrf_operacional", bloqueios, true);
      if (irrfOperacional !== null && irrfOperacional !== 0) {
        bloquear("IRRF_OPERACIONAL_NAO_MAPEADO", "resumo.irrf_operacional", "IRRF operacional exige decisao especifica");
      }
      for (const [campo, taxModality, rotulo] of IRRF_FIELDS) {
        const valor = lerCentavosResumo(nota, campo, bloqueios, true);
        if (valor === null) continue;
        if (valor < 0) {
          bloquear("IRRF_NEGATIVO", "resumo." + campo, "IRRF negativo");
          continue;
        }
        const base = campo === "irrf" ? lerCentavosResumo(nota, "irrf_base", bloqueios, true) : null;
        pIrrf.push({
          source_kind: "resumo",
          source_item_key: "resumo." + campo,
          tax_modality: taxModality,
          read_status: "identificado",
          document_value_cents: valor,
          document_base_cents: base,
          calculated_value_cents: null,
          withheld_value_cents: valor,
          compensable_balance_cents: null,
          net_treatment: netTreatment,
          group_key: null,
          import_row_id: null,
          evidence_document_id: null,
          trade_line_number: null
        });
      }
    }
    if (pIrrf.length > 0 && (netTreatment === undefined || netTreatment === null)) {
      bloquear("IRRF_TRATAMENTO_AUSENTE", "opcoes.irrfNetTreatment", "IRRF presente exige tratamento explicito");
    }
    if (pIrrf.length > 0 && netTreatment !== undefined && netTreatment !== null &&
        netTreatment !== "separado") {
      bloquear(
        "IRRF_TRATAMENTO_NAO_SUPORTADO", "opcoes.irrfNetTreatment",
        "apenas net_treatment='separado' e suportado nesta fase"
      );
    }
    if (pIrrf.length > 0 && irrfStatus !== "presente") {
      bloquear("IRRF_STATUS_DIVERGENTE", "opcoes.irrfStatus", "IRRF presente exige status presente");
    }
    if (pIrrf.length === 0 && irrfStatus === "presente") {
      bloquear("IRRF_STATUS_DIVERGENTE", "opcoes.irrfStatus", "status presente sem valor");
    }

    if (bloqueios.length > 0) return resultadoVazio();

    const payload = {
      p_client_id: uuidCliente(ownerId, notaId, versao),
      p_content: {
        schema: SCHEMA,
        header: {
          account_id: contaId,
          account_label: conta && typeof conta.label === "string" && conta.label.trim() !== ""
            ? conta.label.trim()
            : null,
          broker_id: brokerId,
          irrf_section_status: irrfStatus,
          market: "a_vista",
          mode: "acoes_a_vista",
          note_lineage_id: noteLineageId,
          note_number: numeroNota,
          note_sheet: folha,
          source: source,
          source_import_id: source === "pdf_import" ? sourceImportId : null,
          trade_date: dataPregao
        },
        lines: linhas,
        summary: {
          gross_value: v2.centavosParaReais(purchasesCents + salesCents, "summary.gross_value"),
          total_conference: totalConferenciaSigned === null
            ? null
            : v2.centavosParaReais(totalConferenciaSigned, "summary.total_conference"),
          total_costs: v2.centavosParaReais(totalCosts, "summary.total_costs"),
          total_net: v2.centavosParaReais(totalLiquido, "summary.total_net"),
          total_purchases: v2.centavosParaReais(purchasesCents, "summary.total_purchases"),
          total_sales: v2.centavosParaReais(salesCents, "summary.total_sales")
        }
      },
      p_costs: pCosts,
      p_irrf: pIrrf,
      p_irrf_groups: [],
      p_documents: source === "pdf_import" ? [{
        document_id: documentId,
        role: supersedesValido === null ? "original" : "retificador",
        import_id: sourceImportId,
        notes: "Origem documental Clear; arquivo original e importacao vinculados."
      }] : [],
      p_position_groups: [],
      p_custody_transfers: [],
      p_supersedes_id: supersedesValido,
      p_correction_reason: supersedesValido === null ? null : motivo.trim(),
      p_allocations: []
    };

    try {
      const meta = validarPayload(payload);
      return {
        ok: true,
        payload: payload,
        totalComponentes: meta.totalComponentes,
        componentes: meta.componentes,
        avisos: avisos
      };
    } catch (e) {
      return {
        ok: false,
        payload: null,
        bloqueios: [{
          codigo: e.codigo || "PAYLOAD_INVALIDO",
          campo: e.campo || "payload",
          mensagem: e.message
        }],
        avisos: avisos
      };
    }
  }

  function exigirPayload(nota, opcoes) {
    const resultado = adaptarNota(nota, opcoes);
    if (resultado.ok) return resultado.payload;
    const erro = new Error("Payload v3 bloqueado.");
    erro.codigo = "PAYLOAD_BLOQUEADO";
    erro.bloqueios = resultado.bloqueios;
    throw erro;
  }

  return Object.freeze({
    SCHEMA: SCHEMA,
    MAX_LINHAS: MAX_LINHAS,
    MAX_CONTENT_BYTES: MAX_CONTENT_BYTES,
    MAX_COMPONENTES_POR_NOTA: componentes.MAX_COMPONENTES_POR_NOTA,
    ARGUMENT_KEYS: Object.freeze(ARGUMENT_KEYS.slice()),
    validarPayload: validarPayloadOuFalhar,
    adaptarNota: adaptarNota,
    exigirPayload: exigirPayload,
    uuidCliente: uuidCliente,
    uuidLinha: uuidLinha,
    uuidLinhagemNova: uuidLinhagemNova,
    uuidLinhagemRaiz: uuidLinhagemRaiz
  });
});

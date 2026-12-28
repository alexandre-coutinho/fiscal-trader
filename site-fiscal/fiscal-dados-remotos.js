(function (root) {
  "use strict";
  if (!root || typeof document === "undefined" || !document) return;
  if (root.__FISCAL_TESTE_LOCAL__ === true) return;
  if (typeof document.write !== "function") return;
  if (document.readyState && document.readyState !== "loading") return;
  if (root.FiscalNotasRemotas) return;
  document.write('<script src="fiscal-notas-remotas.js"><\/script>');
})(typeof window !== "undefined" ? window : (typeof globalThis !== "undefined" ? globalThis : null));

/* Dados consolidados remotos do Fiscal (abertura e conferencias mensais).
 *
 * Modulo isolado, sem cliente Supabase, sem fetch, sem tokens, sem DOM e sem
 * armazenamento local. Recebe apenas a ponte restrita FiscalAuthDados.
 * Nao le nem escreve a chave global legada; o estado local candidato precisa
 * ser fornecido pelo chamador, ja carregado para o owner autenticado.
 */
(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FiscalDadosRemotos = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  const HEX64_RE = /^[0-9a-f]{64}$/;
  const ISO_DATE_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
  const ISO_MONTH_RE = /^[0-9]{4}-(0[1-9]|1[0-2])$/;
  const TIMESTAMP_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,9})?(Z|[+-][0-9]{2}:[0-9]{2})$/;
  const MODALIDADES = Object.freeze(["day_trade", "comum"]);
  const STATUS_SALDO = Object.freeze(["pendente_conciliacao", "homologado", "rejeitado"]);
  const STATUS_CONFERENCIA = Object.freeze(["pendente", "conferido", "sem_operacoes"]);
  const FONTES = Object.freeze(["declaracao_irpf", "extrato", "relato_operador", "outro"]);

  function falha(codigo, mensagem, status) {
    const erro = new Error(mensagem);
    erro.codigo = codigo;
    erro.status = status || 500;
    return erro;
  }

  function objetoSimples(valor) {
    return valor !== null && typeof valor === "object" && !Array.isArray(valor);
  }

  function chavePerigosa(chave) {
    return chave === "__proto__" || chave === "prototype" || chave === "constructor";
  }

  function clonarJson(valor) {
    if (valor === undefined) return undefined;
    return JSON.parse(JSON.stringify(valor));
  }

  function validarDataIso(valor, campo) {
    if (typeof valor !== "string" || !ISO_DATE_RE.test(valor)) {
      throw falha("DADO_REMOTO_INVALIDO", campo + " invalido.", 502);
    }
    const data = new Date(valor + "T00:00:00Z");
    if (Number.isNaN(data.getTime()) || data.toISOString().slice(0, 10) !== valor) {
      throw falha("DADO_REMOTO_INVALIDO", campo + " invalido.", 502);
    }
    return valor;
  }

  function validarTimestamp(valor, campo) {
    if (typeof valor !== "string" || !TIMESTAMP_RE.test(valor) || Number.isNaN(Date.parse(valor))) {
      throw falha("DADO_REMOTO_INVALIDO", campo + " invalido.", 502);
    }
    return valor;
  }

  function validarMesCompetencia(mes) {
    if (typeof mes !== "string" || !ISO_MONTH_RE.test(mes)) {
      throw falha("DADO_LOCAL_INVALIDO", "competencia invalida.", 409);
    }
    return mes;
  }

  function primeiroDiaValido(valor, campo) {
    validarDataIso(valor, campo);
    if (valor.slice(8, 10) !== "01") {
      throw falha("DADO_REMOTO_INVALIDO", campo + " deve ser o primeiro dia do mes.", 502);
    }
    return valor;
  }

  function dataLocalParaIso(valor) {
    if (typeof valor !== "string") {
      throw falha("DADO_LOCAL_INVALIDO", "data-base local invalida.", 409);
    }
    if (ISO_DATE_RE.test(valor)) {
      try { return validarDataIso(valor, "data_base"); }
      catch (_) { throw falha("DADO_LOCAL_INVALIDO", "data-base local invalida.", 409); }
    }
    const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(valor);
    if (!m) throw falha("DADO_LOCAL_INVALIDO", "data-base local invalida.", 409);
    const iso = m[3] + "-" + m[2] + "-" + m[1];
    try { return validarDataIso(iso, "data_base"); }
    catch (_) { throw falha("DADO_LOCAL_INVALIDO", "data-base local invalida.", 409); }
  }

  function dataIsoParaLocal(iso) {
    return iso.slice(8, 10) + "/" + iso.slice(5, 7) + "/" + iso.slice(0, 4);
  }

  function inicioUtilizacaoParaPrimeiroDia(valor) {
    if (typeof valor !== "string") {
      throw falha("DADO_LOCAL_INVALIDO", "inicio de utilizacao local invalido.", 409);
    }
    if (ISO_MONTH_RE.test(valor)) return valor + "-01";
    if (/^[0-9]{4}-(0[1-9]|1[0-2])-01$/.test(valor)) return valor;
    throw falha("DADO_LOCAL_INVALIDO", "inicio de utilizacao local invalido.", 409);
  }

  function decimalParaCentavos(valor, campo, codigo) {
    const cod = codigo || "DADO_REMOTO_INVALIDO";
    if (typeof valor === "number") {
      if (!Number.isFinite(valor) || valor <= 0 || valor > 999999999999.99) {
        throw falha(cod, campo + " invalido.", 502);
      }
      const texto = valor.toFixed(2);
      if (Math.abs(valor - Number(texto)) > 1e-7) {
        throw falha(cod, campo + " possui mais de duas casas decimais.", 502);
      }
      return decimalParaCentavos(texto, campo, codigo);
    }
    if (typeof valor !== "string") throw falha(cod, campo + " invalido.", 502);
    const m = /^(0|[1-9][0-9]{0,15})(?:\.([0-9]{1,2}))?$/.exec(valor);
    if (!m) throw falha(cod, campo + " invalido.", 502);
    const inteiro = Number(m[1]);
    const centavos = Number(((m[2] || "") + "00").slice(0, 2));
    const total = inteiro * 100 + centavos;
    if (!Number.isSafeInteger(total) || total <= 0) {
      throw falha(cod, campo + " deve ser positivo.", 502);
    }
    return total;
  }

  function centavosParaDecimal(centavos) {
    if (!Number.isSafeInteger(centavos) || centavos <= 0) {
      throw falha("DADO_LOCAL_INVALIDO", "valor local invalido.", 409);
    }
    return Math.floor(centavos / 100).toString() + "." + String(centavos % 100).padStart(2, "0");
  }

  function decimalCanonico(valor, campo, codigo) {
    const centavos = decimalParaCentavos(valor, campo, codigo);
    return centavosParaDecimal(centavos);
  }

  function textoOuNulo(valor, campo, codigo, max) {
    if (valor === null || valor === undefined) return null;
    if (typeof valor !== "string" || valor.length > (max || 20000)) {
      throw falha(codigo || "DADO_REMOTO_INVALIDO", campo + " invalido.", 502);
    }
    return valor;
  }

  function validarHomologacaoRemota(valor, status) {
    if (valor === null || valor === undefined) {
      if (status === "homologado") {
        throw falha("DADO_REMOTO_INVALIDO", "Saldo homologado sem objeto de homologacao.", 502);
      }
      return null;
    }
    if (!objetoSimples(valor) || Object.keys(valor).some(chavePerigosa)) {
      throw falha("DADO_REMOTO_INVALIDO", "homologation invalida.", 502);
    }
    if (status === "homologado") {
      if (valor.confirmacao_independencia !== true ||
          typeof valor.who !== "string" || valor.who.trim() === "" ||
          typeof valor.at !== "string" || !TIMESTAMP_RE.test(valor.at) ||
          Number.isNaN(Date.parse(valor.at))) {
        throw falha("DADO_REMOTO_INVALIDO", "Homologacao remota incompleta.", 502);
      }
    }
    return clonarJson(valor);
  }

  function validarLinhaRemota(row, ownerEsperado, tabela) {
    if (!objetoSimples(row)) {
      throw falha("DADO_REMOTO_INVALIDO", "Registro remoto invalido em " + tabela + ".", 502);
    }
    if (typeof row.id !== "string" || !UUID_RE.test(row.id)) {
      throw falha("DADO_REMOTO_INVALIDO", "id remoto invalido.", 502);
    }
    if (typeof row.owner_id !== "string" || !UUID_RE.test(row.owner_id)) {
      throw falha("DADO_REMOTO_INVALIDO", "owner_id remoto invalido.", 502);
    }
    if (ownerEsperado !== undefined && ownerEsperado !== null && row.owner_id !== ownerEsperado) {
      throw falha("DADO_OWNER_DIVERGENTE", "Registro remoto pertence a outro owner.", 403);
    }
  }

  function mapearSaldoRemotoParaLocal(row, ownerEsperado) {
    validarLinhaRemota(row, ownerEsperado, "opening_balances");
    if (MODALIDADES.indexOf(row.modality) === -1) {
      throw falha("DADO_REMOTO_INVALIDO", "modalidade remota invalida.", 502);
    }
    const valor = decimalParaCentavos(row.amount, "amount");
    const baseDate = validarDataIso(row.base_date, "base_date");
    if (!Number.isSafeInteger(row.origin_year) || row.origin_year < 1990 || row.origin_year > 2100 ||
        !Number.isSafeInteger(row.tax_exercise) || row.tax_exercise < 1990 || row.tax_exercise > 2100) {
      throw falha("DADO_REMOTO_INVALIDO", "ano remoto invalido.", 502);
    }
    const primeiroDia = primeiroDiaValido(row.first_usable_month, "first_usable_month");
    if (STATUS_SALDO.indexOf(row.status) === -1) {
      throw falha("DADO_REMOTO_INVALIDO", "status remoto invalido.", 502);
    }
    if (FONTES.indexOf(row.source_kind) === -1) {
      throw falha("DADO_REMOTO_INVALIDO", "source_kind remoto invalido.", 502);
    }
    if (typeof row.source_reference !== "string" || row.source_reference.trim() === "") {
      throw falha("DADO_REMOTO_INVALIDO", "source_reference remoto invalido.", 502);
    }
    const evidenceReference = textoOuNulo(row.evidence_reference, "evidence_reference", "DADO_REMOTO_INVALIDO");
    if (!Array.isArray(row.evidence_items) ||
        row.evidence_items.some(function (item) { return typeof item !== "string"; })) {
      throw falha("DADO_REMOTO_INVALIDO", "evidence_items remoto invalido.", 502);
    }
    const observation = textoOuNulo(row.observation, "observation", "DADO_REMOTO_INVALIDO");
    const responsible = textoOuNulo(row.responsible, "responsible", "DADO_REMOTO_INVALIDO");
    const homologation = validarHomologacaoRemota(row.homologation, row.status);
    if (row.status === "homologado" &&
        (typeof evidenceReference !== "string" || evidenceReference.trim() === "")) {
      throw falha("DADO_REMOTO_INVALIDO", "Saldo homologado sem evidencia textual.", 502);
    }
    if (typeof row.legacy_record_id !== "string" || row.legacy_record_id.trim() === "") {
      throw falha("DADO_REMOTO_INVALIDO", "legacy_record_id remoto invalido.", 502);
    }
    if (typeof row.source_snapshot_sha256 !== "string" || !HEX64_RE.test(row.source_snapshot_sha256)) {
      throw falha("DADO_REMOTO_INVALIDO", "source_snapshot_sha256 remoto invalido.", 502);
    }
    const createdAt = validarTimestamp(row.created_at, "created_at");
    const updatedAt = validarTimestamp(row.updated_at, "updated_at");
    return {
      id: row.id,
      valor: valor,
      data_base: dataIsoParaLocal(baseDate),
      inicio_utilizacao: primeiroDia.slice(0, 7),
      ano_calendario: row.origin_year,
      exercicio: row.tax_exercise,
      modalidade: row.modality,
      referencia: row.source_reference,
      observacao: observation || "",
      responsavel: responsible || "",
      evidencias: row.evidence_items.slice(),
      status: row.status,
      homologacao: homologation,
      created_at: createdAt,
      remote_updated_at: updatedAt,
      source_kind: row.source_kind,
      evidence_reference: evidenceReference || "",
      legacy_record_id: row.legacy_record_id,
      source_snapshot_sha256: row.source_snapshot_sha256
    };
  }

  function normalizarTextoLocal(valor, campo) {
    if (typeof valor !== "string" || valor.length > 20000) {
      throw falha("DADO_LOCAL_INVALIDO", campo + " local invalido.", 409);
    }
    return valor;
  }

  function classificarFonte(local) {
    if (typeof local.source_kind === "string" && FONTES.indexOf(local.source_kind) !== -1) {
      return local.source_kind;
    }
    const partes = [
      local.referencia || "",
      local.observacao || "",
      local.homologacao && local.homologacao.evidence ? local.homologacao.evidence : "",
      Array.isArray(local.evidencias) ? local.evidencias.join(" ") : ""
    ].join(" ").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    if (/(^|[^a-z])(irpf|dirpf|declaracao|imposto de renda)([^a-z]|$)/.test(partes)) return "declaracao_irpf";
    if (/(^|[^a-z])extrato([^a-z]|$)/.test(partes)) return "extrato";
    return "outro";
  }

  function evidenciaTextualLocal(local) {
    if (typeof local.evidence_reference === "string" && local.evidence_reference.trim() !== "") {
      return local.evidence_reference;
    }
    if (objetoSimples(local.homologacao) &&
        typeof local.homologacao.evidence === "string" && local.homologacao.evidence.trim() !== "") {
      return local.homologacao.evidence;
    }
    if (Array.isArray(local.evidencias)) {
      for (let i = local.evidencias.length - 1; i >= 0; i--) {
        if (typeof local.evidencias[i] === "string" && local.evidencias[i].trim() !== "") {
          return local.evidencias[i];
        }
      }
    }
    return null;
  }

  function mapearSaldoLocalParaRemoto(local) {
    if (!objetoSimples(local)) {
      throw falha("DADO_LOCAL_INVALIDO", "saldo de abertura local invalido.", 409);
    }
    if (MODALIDADES.indexOf(local.modalidade) === -1) {
      throw falha("DADO_LOCAL_INVALIDO", "modalidade local invalida.", 409);
    }
    const baseDate = dataLocalParaIso(local.data_base);
    if (!Number.isSafeInteger(local.ano_calendario) || local.ano_calendario < 1990 || local.ano_calendario > 2100 ||
        !Number.isSafeInteger(local.exercicio) || local.exercicio < 1990 || local.exercicio > 2100) {
      throw falha("DADO_LOCAL_INVALIDO", "ano local invalido.", 409);
    }
    if (Number(baseDate.slice(0, 4)) !== local.ano_calendario) {
      throw falha("DADO_LOCAL_INVALIDO", "ano-calendario diverge da data-base local.", 409);
    }
    if (STATUS_SALDO.indexOf(local.status) === -1) {
      throw falha("DADO_LOCAL_INVALIDO", "status local invalido.", 409);
    }
    if (!Array.isArray(local.evidencias) ||
        local.evidencias.some(function (item) { return typeof item !== "string"; })) {
      throw falha("DADO_LOCAL_INVALIDO", "evidencias locais invalidas.", 409);
    }
    const referencia = normalizarTextoLocal(local.referencia, "referencia");
    if (referencia.trim() === "") {
      throw falha("DADO_LOCAL_INVALIDO", "referencia local obrigatoria para migracao.", 409);
    }
    const observacao = local.observacao === null || local.observacao === undefined
      ? null : normalizarTextoLocal(local.observacao, "observacao");
    const responsavel = local.responsavel === null || local.responsavel === undefined
      ? null : normalizarTextoLocal(local.responsavel, "responsavel");
    let homologation = null;
    if (local.homologacao !== null && local.homologacao !== undefined) {
      if (!objetoSimples(local.homologacao) ||
          Object.keys(local.homologacao).some(chavePerigosa)) {
        throw falha("DADO_LOCAL_INVALIDO", "homologacao local invalida.", 409);
      }
      homologation = clonarJson(local.homologacao);
    }
    if (local.status === "homologado") {
      if (!objetoSimples(homologation) ||
          homologation.confirmacao_independencia !== true ||
          typeof homologation.who !== "string" || homologation.who.trim() === "" ||
          typeof homologation.at !== "string" || !TIMESTAMP_RE.test(homologation.at) ||
          Number.isNaN(Date.parse(homologation.at))) {
        throw falha("DADO_LOCAL_INVALIDO", "Saldo homologado local sem confirmacao de independencia valida.", 409);
      }
    }
    const evidenceReference = evidenciaTextualLocal(local);
    if (local.status === "homologado" &&
        (typeof evidenceReference !== "string" || evidenceReference.trim() === "")) {
      throw falha("DADO_LOCAL_INVALIDO", "Saldo homologado local sem evidencia textual.", 409);
    }
    const legacy = typeof local.legacy_record_id === "string" && local.legacy_record_id.trim() !== ""
      ? local.legacy_record_id
      : local.id;
    if (typeof legacy !== "string" || legacy.trim() === "") {
      throw falha("DADO_LOCAL_INVALIDO", "legacy_record_id local ausente.", 409);
    }
    const payload = {
      modality: local.modalidade,
      amount: centavosParaDecimal(local.valor),
      base_date: baseDate,
      origin_year: local.ano_calendario,
      tax_exercise: local.exercicio,
      first_usable_month: inicioUtilizacaoParaPrimeiroDia(local.inicio_utilizacao),
      status: local.status,
      source_kind: classificarFonte(local),
      source_reference: referencia,
      evidence_reference: evidenceReference,
      evidence_items: local.evidencias.slice(),
      observation: observacao,
      responsible: responsavel,
      homologation: homologation,
      legacy_record_id: legacy
    };
    payload.source_snapshot_sha256 = sha256Hex(estavel(payload));
    return payload;
  }

  function mapearConferenciaRemotaParaLocal(row, ownerEsperado) {
    validarLinhaRemota(row, ownerEsperado, "monthly_conferences");
    primeiroDiaValido(row.competence_month, "competence_month");
    if (STATUS_CONFERENCIA.indexOf(row.status) === -1) {
      throw falha("DADO_REMOTO_INVALIDO", "status de conferencia remoto invalido.", 502);
    }
    const occurred = row.occurred_at === null || row.occurred_at === undefined
      ? null : validarTimestamp(row.occurred_at, "occurred_at");
    const reopened = row.reopened_at === null || row.reopened_at === undefined
      ? null : validarTimestamp(row.reopened_at, "reopened_at");
    const who = textoOuNulo(row.who, "who", "DADO_REMOTO_INVALIDO");
    const note = textoOuNulo(row.note, "note", "DADO_REMOTO_INVALIDO");
    if (row.status !== "pendente" &&
        (!occurred || typeof who !== "string" || who.trim() === "")) {
      throw falha("DADO_REMOTO_INVALIDO", "Conferencia remota concluida sem metadados.", 502);
    }
    if (row.source_snapshot_sha256 !== null && row.source_snapshot_sha256 !== undefined &&
        (typeof row.source_snapshot_sha256 !== "string" || !HEX64_RE.test(row.source_snapshot_sha256))) {
      throw falha("DADO_REMOTO_INVALIDO", "source_snapshot_sha256 remoto invalido.", 502);
    }
    const createdAt = validarTimestamp(row.created_at, "created_at");
    const updatedAt = validarTimestamp(row.updated_at, "updated_at");
    const registro = {
      status: row.status,
      at: occurred || createdAt || updatedAt,
      who: who || "",
      note: note || "",
      id: row.id,
      remote_updated_at: updatedAt,
      source_snapshot_sha256: row.source_snapshot_sha256 || null
    };
    if (reopened) registro.reaberta_em = reopened;
    return { mes: row.competence_month.slice(0, 7), registro: registro };
  }

  function mapearConferenciaLocalParaRemoto(mes, local) {
    validarMesCompetencia(mes);
    if (!objetoSimples(local) || Object.keys(local).some(chavePerigosa)) {
      throw falha("DADO_LOCAL_INVALIDO", "conferencia local invalida.", 409);
    }
    if (STATUS_CONFERENCIA.indexOf(local.status) === -1) {
      throw falha("DADO_LOCAL_INVALIDO", "status de conferencia local invalido.", 409);
    }
    if (typeof local.at !== "string" || !TIMESTAMP_RE.test(local.at) || Number.isNaN(Date.parse(local.at))) {
      throw falha("DADO_LOCAL_INVALIDO", "data da conferencia local invalida.", 409);
    }
    const who = local.who === null || local.who === undefined
      ? null : normalizarTextoLocal(local.who, "who");
    const note = local.note === null || local.note === undefined
      ? null : normalizarTextoLocal(local.note, "note");
    if (local.status !== "pendente" && (typeof who !== "string" || who.trim() === "")) {
      throw falha("DADO_LOCAL_INVALIDO", "Conferencia local concluida sem responsavel.", 409);
    }
    let reopenedAt = null;
    if (local.reaberta_em !== null && local.reaberta_em !== undefined) {
      if (typeof local.reaberta_em !== "string" || !TIMESTAMP_RE.test(local.reaberta_em) ||
          Number.isNaN(Date.parse(local.reaberta_em))) {
        throw falha("DADO_LOCAL_INVALIDO", "reabertura local invalida.", 409);
      }
      reopenedAt = local.reaberta_em;
    }
    const payload = {
      competence_month: mes + "-01",
      status: local.status,
      occurred_at: local.at,
      who: who,
      note: note,
      reopened_at: reopenedAt
    };
    payload.source_snapshot_sha256 = sha256Hex(estavel(payload));
    return payload;
  }

  function respostaErro(resposta, contexto) {
    const erro = resposta && resposta.error;
    const codigo = (erro && (erro.code || erro.codigo)) || "DADOS_REMOTOS_ERRO";
    const mensagem = (erro && erro.message) || ("Falha remota em " + contexto + ".");
    const status = (erro && erro.status) || (resposta && resposta.status) || 503;
    return falha(codigo, mensagem, status);
  }

  function exigirResposta(resposta, contexto) {
    if (!resposta || resposta.error) throw respostaErro(resposta, contexto);
    return resposta.data;
  }

  async function chamar(fn, contexto) {
    try {
      return await fn();
    } catch (erro) {
      if (erro && (erro.codigo || erro.code)) throw erro;
      throw falha("DADOS_REMOTO_FALHOU", "Falha de rede em " + contexto + "; resultado indeterminado.", 503);
    }
  }

  function criarServico(bridge) {
    if (!bridge || typeof bridge.carregar !== "function" ||
        typeof bridge.inserirAbertura !== "function" ||
        typeof bridge.salvarConferencia !== "function") {
      throw falha("DADOS_PONTE_INDISPONIVEL", "Ponte FiscalAuthDados indisponivel.", 500);
    }

    async function carregarEEmigrar(owner, estadoLocal, opcoes) {
      if (typeof owner !== "string" || owner.trim() === "") {
        throw falha("DADO_LOCAL_INVALIDO", "Owner autenticado obrigatorio.", 403);
      }
      const localValido = !(opcoes && opcoes.localValido === false);
      const local = objetoSimples(estadoLocal) ? estadoLocal : {};
      const opcoesAuth = { expectedUserId: owner };
      const resposta = await chamar(function () {
        return bridge.carregar(opcoesAuth);
      }, "leitura de saldos e conferencias");
      const dados = exigirResposta(resposta, "leitura de saldos e conferencias");
      if (!objetoSimples(dados) ||
          !Array.isArray(dados.opening_balances) ||
          !Array.isArray(dados.monthly_conferences)) {
        throw falha("DADOS_RESPOSTA_INVALIDA", "Resposta remota incompleta ou ambigua; nao tratar como vazio.", 502);
      }

      const linhasAbertura = dados.opening_balances;
      const linhasConferencia = dados.monthly_conferences;

      // Detecta bootstrap remoto parcial antes de a cópia local ser descartada.
      // A mera presença de uma linha remota não prova que todos os registros locais
      // elegíveis da carga inicial foram gravados. Não mescla nem reinsere: bloqueia
      // e exige reconciliação explícita.
      // Pre-valida tudo antes da primeira escrita: evita migracao parcial
      // quando um registro local/remoto esta invalido ou divergente.
      let aberturaRemota = null;
      let aberturaComumRemota = null;
      if (linhasAbertura.length > 0) {
        const porModalidade = {};
        linhasAbertura.forEach(function (row) {
          const mapeado = mapearSaldoRemotoParaLocal(row, owner);
          if (porModalidade[mapeado.modalidade]) {
            throw falha("DADOS_AMBIGUOS", "Ha mais de um saldo remoto para a mesma modalidade.", 409);
          }
          porModalidade[mapeado.modalidade] = mapeado;
        });
        aberturaRemota = porModalidade.day_trade || null;
        aberturaComumRemota = porModalidade.comum || null;
      }
      const conferenciasRemotas = {};
      if (linhasConferencia.length > 0) {
        linhasConferencia.forEach(function (row) {
          const mapeada = mapearConferenciaRemotaParaLocal(row, owner);
          if (Object.prototype.hasOwnProperty.call(conferenciasRemotas, mapeada.mes)) {
            throw falha("DADOS_AMBIGUOS", "Ha mais de uma conferencia remota para a mesma competencia.", 409);
          }
          conferenciasRemotas[mapeada.mes] = mapeada.registro;
        });
      }

      if (localValido && linhasAbertura.length > 0) {
        const idsLegadosRemotos = new Set(linhasAbertura.map(function (row) {
          return row && row.legacy_record_id;
        }));
        ["abertura", "abertura_comum"].forEach(function (chave) {
          const localAbertura = local[chave];
          if (localAbertura === null || localAbertura === undefined) return;
          const candidato = mapearSaldoLocalParaRemoto(localAbertura);
          if (!idsLegadosRemotos.has(candidato.legacy_record_id)) {
            throw falha(
              "DADOS_BOOTSTRAP_PARCIAL",
              "A tabela remota de saldos ja possui linhas, mas nao contem o saldo local " +
                candidato.modality + ". Nenhum dado local foi descartado nem reenviado; reconcilie antes de continuar.",
              409
            );
          }
        });
      }
      if (localValido && linhasConferencia.length > 0 && objetoSimples(local.conferencias)) {
        const mesesRemotos = new Set(linhasConferencia.map(function (row) {
          return row && row.competence_month;
        }));
        Object.keys(local.conferencias).forEach(function (mes) {
          validarMesCompetencia(mes);
          if (!mesesRemotos.has(mes + "-01")) {
            throw falha(
              "DADOS_BOOTSTRAP_PARCIAL",
              "A tabela remota de conferencias ja possui linhas, mas nao contem a competencia local " +
                mes + ". Nenhum dado local foi descartado nem reenviado; reconcilie antes de continuar.",
              409
            );
          }
        });
      }

      const candidatosSaldo = [];
      if (linhasAbertura.length === 0 && localValido) {
        if (local.abertura !== null && local.abertura !== undefined) {
          const payload = mapearSaldoLocalParaRemoto(local.abertura);
          if (payload.modality !== "day_trade") {
            throw falha("DADO_LOCAL_INVALIDO", "Saldo local principal precisa ser day_trade.", 409);
          }
          candidatosSaldo.push(payload);
        }
        if (local.abertura_comum !== null && local.abertura_comum !== undefined) {
          const payload = mapearSaldoLocalParaRemoto(local.abertura_comum);
          if (payload.modality !== "comum") {
            throw falha("DADO_LOCAL_INVALIDO", "Saldo local comum precisa ser comum.", 409);
          }
          candidatosSaldo.push(payload);
        }
      }
      const candidatosConferencia = [];
      if (linhasConferencia.length === 0 && localValido) {
        const entradas = objetoSimples(local.conferencias) ? local.conferencias : {};
        Object.keys(entradas).sort().forEach(function (mes) {
          candidatosConferencia.push(mapearConferenciaLocalParaRemoto(mes, entradas[mes]));
        });
      }

      let abertura = aberturaRemota;
      let aberturaComum = aberturaComumRemota;
      let origemSaldos = linhasAbertura.length > 0 ? "remoto" : "remoto_vazio";
      let bootstrapSaldos = 0;
      if (linhasAbertura.length === 0 && candidatosSaldo.length > 0) {
        origemSaldos = "bootstrap";
        for (let i = 0; i < candidatosSaldo.length; i++) {
          const payload = candidatosSaldo[i];
          const inserida = await chamar(function () {
            return bridge.inserirAbertura(payload, opcoesAuth);
          }, "insercao inicial de saldo de abertura");
          const linha = exigirResposta(inserida, "insercao inicial de saldo de abertura");
          const mapeado = mapearSaldoRemotoParaLocal(linha, owner);
          if (mapeado.modalidade !== payload.modality) {
            throw falha("DADOS_RESPOSTA_INVALIDA", "Modalidade retornada diverge da inserida.", 502);
          }
          if (mapeado.modalidade === "day_trade") abertura = mapeado;
          else aberturaComum = mapeado;
          bootstrapSaldos += 1;
        }
      }

      let conferencias = linhasConferencia.length > 0 ? conferenciasRemotas : {};
      let origemConferencias = linhasConferencia.length > 0
        ? "remoto" : (candidatosConferencia.length ? "bootstrap" : "remoto_vazio");
      let bootstrapConferencias = 0;
      if (linhasConferencia.length === 0 && candidatosConferencia.length > 0) {
        for (let i = 0; i < candidatosConferencia.length; i++) {
          const payload = candidatosConferencia[i];
          const salva = await chamar(function () {
            return bridge.salvarConferencia({ row: payload }, opcoesAuth);
          }, "insercao inicial de conferencia mensal");
          const linha = exigirResposta(salva, "insercao inicial de conferencia mensal");
          const mapeada = mapearConferenciaRemotaParaLocal(linha, owner);
          if (mapeada.mes !== payload.competence_month.slice(0, 7)) {
            throw falha("DADOS_RESPOSTA_INVALIDA", "Competencia retornada diverge da inserida.", 502);
          }
          conferencias[mapeada.mes] = mapeada.registro;
          bootstrapConferencias += 1;
        }
      }

      const localIgnorado = !localValido &&
        (linhasAbertura.length === 0 || linhasConferencia.length === 0);
      return {
        owner: owner,
        abertura: abertura,
        abertura_comum: aberturaComum,
        conferencias: conferencias,
        origem: { saldos: origemSaldos, conferencias: origemConferencias },
        bootstrap: { saldos: bootstrapSaldos, conferencias: bootstrapConferencias },
        localIgnorado: localIgnorado
      };
    }

    return Object.freeze({ carregarEEmigrar: carregarEEmigrar });
  }

  function hashBytes(bytes) {
    const K = [
      0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
      0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
      0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
      0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
      0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
      0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
      0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
      0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
    ];
    const H = [
      0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
      0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
    ];
    const l = bytes.length;
    const withPadding = new Uint8Array((((l + 8) >> 6) + 1) << 6);
    withPadding.set(bytes);
    withPadding[l] = 0x80;
    const bitLength = l * 8;
    const view = new DataView(withPadding.buffer);
    view.setUint32(withPadding.length - 8, Math.floor(bitLength / 0x100000000), false);
    view.setUint32(withPadding.length - 4, bitLength >>> 0, false);
    const w = new Uint32Array(64);
    for (let offset = 0; offset < withPadding.length; offset += 64) {
      for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4, false);
      for (let i = 16; i < 64; i++) {
        const s0 = ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^ ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^ (w[i - 15] >>> 3);
        const s1 = ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^ ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^ (w[i - 2] >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
      }
      let a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
      for (let i = 0; i < 64; i++) {
        const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
        const ch = (e & f) ^ ((~e) & g);
        const temp1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
        const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const temp2 = (S0 + maj) >>> 0;
        h = g; g = f; f = e; e = (d + temp1) >>> 0;
        d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
      }
      H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0;
      H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
      H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0;
      H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
    }
    return H.map(function (n) { return n.toString(16).padStart(8, "0"); }).join("");
  }

  function utf8Bytes(texto) {
    if (typeof TextEncoder !== "undefined") return new TextEncoder().encode(texto);
    const bin = unescape(encodeURIComponent(texto));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function sha256Hex(texto) {
    return hashBytes(utf8Bytes(String(texto)));
  }

  function estavel(valor) {
    if (valor === null || typeof valor !== "object") return JSON.stringify(valor);
    if (Array.isArray(valor)) return "[" + valor.map(estavel).join(",") + "]";
    const chaves = Object.keys(valor).sort();
    return "{" + chaves.map(function (chave) {
      return JSON.stringify(chave) + ":" + estavel(valor[chave]);
    }).join(",") + "}";
  }

  return Object.freeze({
    criarServico: criarServico,
    mapearSaldoRemotoParaLocal: mapearSaldoRemotoParaLocal,
    mapearSaldoLocalParaRemoto: mapearSaldoLocalParaRemoto,
    mapearConferenciaRemotaParaLocal: mapearConferenciaRemotaParaLocal,
    mapearConferenciaLocalParaRemoto: mapearConferenciaLocalParaRemoto,
    sha256Hex: sha256Hex,
    estavel: estavel
  });
});

/* Integração do cadastro fiscal remoto (notes/trades/credits).
 *
 * O hook é instalado antes do listener inline DOMContentLoaded e envolve
 * fiscalCarregarDadosRemotos. Depois da leitura confirmada de saldos e
 * conferências, lê notas, negociações, lotes e movimentos pelas pontes
 * autenticadas. O Supabase é a fonte oficial: cópias locais correspondentes
 * são substituídas pelas versões remotas; itens sem par ficam apenas como
 * pendências em memória e bloqueiam a apuração. Falhas remotas também
 * bloqueiam o cálculo, sem gravar nem apagar o arquivo local legado. */
(function (root) {
  "use strict";
  if (!root || typeof document === "undefined" || !document ||
      typeof document.addEventListener !== "function") return;
  if (root.__FISCAL_NOTAS_REMOTAS_HOOK_INSTALADO__) return;
  root.__FISCAL_NOTAS_REMOTAS_HOOK_INSTALADO__ = true;

  function criarAcessoGlobal() {
    try {
      return new Function(
        "return {" +
        " get state(){return state;}," +
        " get owner(){return fiscalOwnerAtual;}," +
        " get geracao(){return fiscalGeracao;}," +
        " get status(){return fiscalDadosRemotosStatus;}," +
        " set status(v){fiscalDadosRemotosStatus=v;}," +
        " get erro(){return fiscalDadosRemotosErro;}," +
        " set erro(v){fiscalDadosRemotosErro=v;}," +
        " get remoteOwner(){return fiscalDadosRemotosOwner;}," +
        " get remoteGeracao(){return fiscalDadosRemotosGeracao;}," +
        " get pendentes(){return fiscalDadosRemotosPendentes;}," +
        " set pendentes(v){fiscalDadosRemotosPendentes=v;}," +
        " get localValido(){return !dadosLocaisInvalidos;}," +
        " get modoAtivo(){return fiscalDadosRemotosModoAtivo();}," +
        " get pendentesNotas(){return fiscalNotasPendentesRemotas;}," +
        " set pendentesNotas(v){fiscalNotasPendentesRemotas=Array.isArray(v)?v:[];}," +
        " get pendentesCreditos(){return fiscalCreditosPendentesRemotas;}," +
        " set pendentesCreditos(v){fiscalCreditosPendentesRemotas=Array.isArray(v)?v:[];}," +
        " get statusCreditos(){return fiscalCreditosRemotosStatus;}," +
        " set statusCreditos(v){fiscalCreditosRemotosStatus=v;}," +
        " get erroCreditos(){return fiscalCreditosRemotosErro;}," +
        " set erroCreditos(v){fiscalCreditosRemotosErro=v;}," +
        " get statusApuracao(){return fiscalApuracaoRemotaStatus;}," +
        " set statusApuracao(v){fiscalApuracaoRemotaStatus=v;}," +
        " get erroApuracao(){return fiscalApuracaoRemotaErro;}," +
        " set erroApuracao(v){fiscalApuracaoRemotaErro=v;}," +
        " get ownerApuracao(){return fiscalApuracaoRemotaOwner;}," +
        " set ownerApuracao(v){fiscalApuracaoRemotaOwner=v;}," +
        " get geracaoApuracao(){return fiscalApuracaoRemotaGeracao;}," +
        " set geracaoApuracao(v){fiscalApuracaoRemotaGeracao=v;}," +
        " get pendenciasApuracao(){return fiscalApuracaoRemotaPendencias;}," +
        " set pendenciasApuracao(v){fiscalApuracaoRemotaPendencias=Array.isArray(v)?v:[];}," +
        " save: save," +
        " validarNota: validarNota," +
        " renderNotas: renderNotas," +
        " renderAudit: renderAudit," +
        " renderPainel: atualizarPainelApuracao," +
        " renderLotes: renderLotes," +
        " carregarCreditosRemotos: fiscalCreditosCarregarInicialRemoto," +
        " renderizarEstado: fiscalDadosRemotosRenderizarEstado" +
        "};"
      )();
    } catch (_) {
      return null;
    }
  }

  function instalarHook() {
    if (root.__FISCAL_TESTE_LOCAL__ === true) return;
    if (typeof root.fiscalCarregarDadosRemotos !== "function") return;
    const original = root.fiscalCarregarDadosRemotos;
    if (original.__fiscalNotasRemotasWrapped) return;
    const ctx = criarAcessoGlobal();
    if (!ctx) return;
    let tokenApuracao = 0;

    async function carregarApuracaoRemota(owner, geracao) {
      const token = ++tokenApuracao;
      function atual() {
        return token === tokenApuracao &&
          ctx.modoAtivo &&
          ctx.owner === owner && ctx.geracao === geracao &&
          ctx.ownerApuracao === owner && ctx.geracaoApuracao === geracao;
      }
      try {
        if (!ctx.modoAtivo) return;
        const api = root.FiscalAuthNotas;
        const mapper = root.FiscalNotasRemotas;
        if (!api || typeof api.listarNotasCompletas !== "function" ||
            typeof api.listarTradesCompletos !== "function" ||
            typeof api.listarCustosCompletos !== "function" ||
            typeof api.listarRevisoesCusto !== "function" ||
            typeof api.listarRateiosCusto !== "function" ||
            typeof api.listarIRRF !== "function" ||
            typeof api.listarGruposIRRF !== "function" ||
            !root.FiscalAuth || typeof root.FiscalAuth.listInstruments !== "function") {
          throw new Error("Ponte de leitura fiscal completa indisponível; apuração bloqueada.");
        }
        if (!mapper || typeof mapper.mapearRespostaNotas !== "function" ||
            typeof mapper.reconciliarNotasComoFonteOficial !== "function") {
          throw new Error("Módulo de notas remotas indisponível; apuração bloqueada.");
        }
        const opcoesLeitura = { expectedUserId: owner };
        const respostas = await Promise.all([
          api.listarNotasCompletas(opcoesLeitura),
          api.listarTradesCompletos(opcoesLeitura),
          api.listarCustosCompletos(opcoesLeitura),
          api.listarRevisoesCusto(opcoesLeitura),
          api.listarRateiosCusto(opcoesLeitura),
          api.listarIRRF(opcoesLeitura),
          api.listarGruposIRRF(opcoesLeitura),
          root.FiscalAuth.listInstruments(opcoesLeitura)
        ]);
        if (!atual()) return;
        const notasResp = respostas[0];
        const tradesResp = respostas[1];
        if (!notasResp || notasResp.error || !Array.isArray(notasResp.data)) {
          const msg = notasResp && notasResp.error && notasResp.error.message
            ? notasResp.error.message : "Falha ao ler notas completas no Supabase.";
          throw new Error(msg);
        }
        if (!tradesResp || tradesResp.error || !Array.isArray(tradesResp.data)) {
          const msg = tradesResp && tradesResp.error && tradesResp.error.message
            ? tradesResp.error.message : "Falha ao ler operacoes completas no Supabase.";
          throw new Error(msg);
        }
        const mapeado = mapper.mapearRespostaNotas({
          notes: notasResp.data,
          trades: tradesResp.data,
          owner: owner
        }, owner);
        const notasRemotas = mapeado.notas.map(function (nota) {
          return ctx.validarNota(nota);
        });
        if (!atual()) return;
        const colecoes = [
          ["itens de custo", respostas[2]],
          ["revisões fiscais de custo", respostas[3]],
          ["rateios fiscais", respostas[4]],
          ["retenções de IRRF", respostas[5]],
          ["grupos de IRRF", respostas[6]],
          ["instrumentos", respostas[7]]
        ];
        colecoes.forEach(function (item) {
          if (!item[1] || item[1].error || !Array.isArray(item[1].data)) {
            const msg = item[1] && item[1].error && item[1].error.message
              ? item[1].error.message : "Falha ao ler " + item[0] + " do Supabase.";
            throw new Error(msg);
          }
        });
        if (!root.FiscalApuracaoAdaptador ||
            typeof root.FiscalApuracaoAdaptador.mapear !== "function") {
          throw new Error("Adaptador de apuração mensal indisponível; DARF bloqueada.");
        }
        const argsAdaptador = {
          owner: owner,
          notes: notasResp.data,
          trades: tradesResp.data,
          instruments: respostas[7].data,
          costItems: respostas[2].data,
          costReviews: respostas[3].data,
          costAllocations: respostas[4].data,
          irrf: respostas[5].data,
          irrfGroups: respostas[6].data
        };
        let dadosApuracao;
        let pendencias = [];
        let novoStatus = "ready";
        if (typeof root.FiscalApuracaoAdaptador.mapearComPendencias === "function") {
          const parcial = root.FiscalApuracaoAdaptador.mapearComPendencias(argsAdaptador);
          if (!parcial || !Array.isArray(parcial.notes) ||
              !Array.isArray(parcial.trades) ||
              !Array.isArray(parcial.irrfRecords)) {
            throw new Error("O adaptador retornou dados mensais incompletos.");
          }
          dadosApuracao = {
            notes: parcial.notes,
            trades: parcial.trades,
            irrfRecords: parcial.irrfRecords
          };
          pendencias = Array.isArray(parcial.pendencias) ? parcial.pendencias : [];
          novoStatus = pendencias.length ? "partial" : "ready";
        } else {
          dadosApuracao = root.FiscalApuracaoAdaptador.mapear(argsAdaptador);
          if (!dadosApuracao || !Array.isArray(dadosApuracao.notes) ||
              !Array.isArray(dadosApuracao.trades) ||
              !Array.isArray(dadosApuracao.irrfRecords)) {
            throw new Error("O adaptador retornou dados mensais incompletos.");
          }
        }
        const estadoAtual = ctx.state;
        if (!estadoAtual || !Array.isArray(estadoAtual.notas)) {
          throw new Error("Estado fiscal local inválido; nenhuma alteração foi aplicada.");
        }

        // O Supabase é a fonte oficial das notas. A reconciliação do Módulo 2
        // não lê nem altera lotes/créditos do Módulo 3.
        const reconciliacaoNotas = mapper.reconciliarNotasComoFonteOficial(
          estadoAtual.notas, notasRemotas
        );
        if (!reconciliacaoNotas || !Array.isArray(reconciliacaoNotas.notas) ||
            !Array.isArray(reconciliacaoNotas.pendentes)) {
          throw new Error("Reconciliação de notas remotas inválida.");
        }
        if (!atual()) return;

        estadoAtual.notas = reconciliacaoNotas.notas;
        // Coleções fiscais enriquecidas são mantidas apenas em memória para
        // a apuração. Nenhuma dessas linhas é copiada para localStorage,
        // IndexedDB, sessão ou escrita remota.
        root.FiscalApuracaoDados = dadosApuracao;
        ctx.pendentesNotas = reconciliacaoNotas.pendentes;
        ctx.pendenciasApuracao = pendencias;
        ctx.statusApuracao = novoStatus;
        ctx.erroApuracao = novoStatus === "partial"
          ? (pendencias[0] && pendencias[0].message
            ? pendencias[0].message
            : "Há pendência fiscal que bloqueia a DARF.")
          : "";
        ctx.renderNotas();
        ctx.renderAudit();
        ctx.renderPainel();
      } catch (erro) {
        if (!atual()) return;
        root.FiscalApuracaoDados = null;
        ctx.statusApuracao = "error";
        ctx.erroApuracao = erro && erro.message
          ? erro.message
          : "Falha ao validar o cadastro fiscal remoto; a apuração foi bloqueada.";
        ctx.pendenciasApuracao = [];
        ctx.pendentesNotas = [];
        ctx.renderNotas();
        ctx.renderAudit();
        ctx.renderPainel();
      }
    }

    async function fiscalCarregarDadosRemotosComNotas(owner, geracao) {
      const argsOriginais = arguments;
      const self = this;
      if (!ctx.modoAtivo || typeof owner !== "string" || !Number.isSafeInteger(geracao)) {
        return original.apply(self, argsOriginais);
      }
      if (ctx.owner !== owner || ctx.geracao !== geracao) {
        // Chamada obsoleta de outra sessão/geração: nada do módulo é iniciado.
        return undefined;
      }
      ctx.ownerApuracao = owner;
      ctx.geracaoApuracao = geracao;
      ctx.statusApuracao = "loading";
      ctx.erroApuracao = "";
      ctx.pendenciasApuracao = [];
      ctx.pendentesNotas = [];
      ctx.renderNotas();
      ctx.renderPainel();

      // Três leituras independentes: abertura/conferências (Módulo 3A),
      // créditos (Módulo 3B) e notas/custos/IRRF (Módulo 2). Cada uma tem
      // estado, erro, proprietário e geração próprios.
      const pAbertura = Promise.resolve().then(function () {
        return original.apply(self, argsOriginais);
      }).catch(function (erro) {
        if (ctx.owner === owner && ctx.geracao === geracao &&
            ctx.remoteOwner === owner && ctx.remoteGeracao === geracao) {
          ctx.status = "error";
          ctx.erro = erro && erro.message
            ? erro.message
            : "Falha ao carregar saldos e conferências remotos.";
          if (typeof ctx.renderizarEstado === "function") ctx.renderizarEstado();
        }
        return undefined;
      });
      const pCreditos = typeof ctx.carregarCreditosRemotos === "function"
        ? Promise.resolve().then(function () {
            return ctx.carregarCreditosRemotos(owner, geracao);
          })
        : Promise.resolve().then(function () {
            if (ctx.owner === owner && ctx.geracao === geracao) {
              ctx.statusCreditos = "error";
              ctx.erroCreditos = "Carregador de créditos indisponível.";
              if (typeof ctx.renderLotes === "function") ctx.renderLotes();
              if (typeof ctx.renderPainel === "function") ctx.renderPainel();
            }
            return { ok: false, error: "Carregador de créditos indisponível." };
          });
      const pApuracao = carregarApuracaoRemota(owner, geracao);
      const resultados = await Promise.allSettled([pAbertura, pCreditos, pApuracao]);
      return resultados[0].status === "fulfilled" ? resultados[0].value : undefined;
    }
    fiscalCarregarDadosRemotosComNotas.__fiscalNotasRemotasWrapped = true;
    root.fiscalCarregarDadosRemotos = fiscalCarregarDadosRemotosComNotas;
  }

  document.addEventListener("DOMContentLoaded", instalarHook);
})(typeof window !== "undefined" ? window : (typeof globalThis !== "undefined" ? globalThis : null));

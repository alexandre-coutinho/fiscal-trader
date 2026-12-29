/* Login Fiscal — Supabase Auth obrigatório.
   A interface legada mantém os dados fiscais locais. A ponte restrita
   FiscalAuthV3 pode transmitir uma nota v3 quando chamada explicitamente,
   após validação local e confirmação da sessão.
   A sessão é gerenciada pelo SDK oficial; este arquivo não grava senha nem token.
   A aplicação só é exibida depois de auth.getUser() confirmar a identidade. */
(function () {
  "use strict";

  const state = {
    client: null,
    session: null,
    user: null,
    busy: false,
    configured: false,
    validated: false,
    ready: false,
    generation: 0,
    listeners: []
  };

  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  const CREATE_NOTE_KEYS = ["p_client_id", "p_content", "p_supersedes_id"];
  const CREATE_NOTE_V3_KEYS = [
    "p_client_id", "p_content", "p_costs", "p_irrf", "p_irrf_groups",
    "p_documents", "p_position_groups", "p_custody_transfers",
    "p_supersedes_id", "p_correction_reason", "p_allocations"
  ];
  const CREATE_NOTE_OPTION_KEYS = ["expectedUserId"];

  function avancarGeracaoAuth() {
    state.generation += 1;
  }

  function contextoAutenticacaoValido(userId, generation) {
    return state.ready === true &&
      state.configured === true &&
      state.busy === false &&
      state.validated === true &&
      !!state.session &&
      !!state.user &&
      state.user.id === userId &&
      state.generation === generation;
  }

  function notifyAuthChange() {
    const snapshot = state.listeners.slice();
    snapshot.forEach(function (cb) {
      try { cb(); } catch (_) {}
    });
  }

  const $ = (id) => document.getElementById(id);

  function badge(text, kind) {
    const el = $("authBadge");
    if (!el) return;
    el.textContent = text;
    el.className = "badge " + (kind || "local");
  }

  function hint(text) {
    const el = $("authHint");
    if (el) el.textContent = text;
  }

  function message(text, kind) {
    const box = $("authMsg");
    if (!box) return;
    box.innerHTML = "";
    if (!text) return;
    const li = document.createElement("li");
    li.className = kind || "muted";
    li.textContent = text;
    box.appendChild(li);
  }

  function setAppVisible(visible) {
    ["appContent", "regraInfo", "appFooter"].forEach((id) => {
      const el = $(id);
      if (el) el.hidden = !visible;
    });
  }

  function setRetryVisible(visible) {
    const retry = $("btnRetry");
    if (retry) retry.hidden = !visible;
  }

  function setLogoutVisible(visible) {
    const box = $("authLogout");
    if (box) box.hidden = !visible;
  }

  function setBusy(busy, label) {
    state.busy = busy;
    const form = $("loginForm");
    const email = $("authEmail");
    const pass = $("authPassword");
    const button = $("btnLogin");
    const logout = $("btnLogout");
    if (email) email.disabled = busy || !state.configured;
    if (pass) pass.disabled = busy || !state.configured;
    if (button) {
      button.disabled = busy || !state.configured;
      button.textContent = busy ? (label || "Aguardando…") : "Entrar";
    }
    if (logout) logout.disabled = busy || !state.configured;
    if (form) form.setAttribute("aria-busy", busy ? "true" : "false");
  }

  function showLogin(text, kind) {
    avancarGeracaoAuth();
    state.validated = false;
    state.session = null;
    state.user = null;
    notifyAuthChange();
    setAppVisible(false);
    badge("Sem sessão", "local");
    hint("Entre com sua conta para acessar o Fiscal Trader.");
    const form = $("loginForm");
    if (form) form.hidden = false;
    const user = $("authUser");
    if (user) user.hidden = true;
    const emailShow = $("authEmailShow");
    if (emailShow) emailShow.textContent = "";
    const pass = $("authPassword");
    if (pass) pass.value = "";
    setRetryVisible(false);
    setLogoutVisible(false);
    message(text || "", kind || "muted");
    setBusy(false);
  }

  function showUnavailable(reason) {
    avancarGeracaoAuth();
    state.configured = false;
    state.validated = false;
    state.ready = true;
    notifyAuthChange();
    setAppVisible(false);
    badge("Acesso indisponível", "erro");
    hint("Entre com sua conta para acessar o Fiscal Trader.");
    const form = $("loginForm");
    if (form) form.hidden = false;
    const user = $("authUser");
    if (user) user.hidden = true;
    setRetryVisible(true);
    setLogoutVisible(false);
    message(reason, "err");
    setBusy(false);
  }

  function showNetworkBlocked() {
    avancarGeracaoAuth();
    state.validated = false;
    state.session = null;
    state.user = null;
    state.ready = true;
    notifyAuthChange();
    setAppVisible(false);
    badge("Acesso bloqueado", "erro");
    hint("Entre com sua conta para acessar o Fiscal Trader.");
    const form = $("loginForm");
    if (form) form.hidden = false;
    const user = $("authUser");
    if (user) user.hidden = true;
    setRetryVisible(true);
    setLogoutVisible(false);
    message("Não foi possível validar seu acesso. Verifique a conexão e tente novamente.", "err");
    setBusy(false);
  }

  function applyAuthenticated(user, session) {
    avancarGeracaoAuth();
    state.session = session || null;
    state.user = user || null;
    state.validated = true;
    setAppVisible(true);
    badge("Conectado", "conectado");
    hint("");
    const form = $("loginForm");
    if (form) form.hidden = true;
    const userBox = $("authUser");
    if (userBox) userBox.hidden = false;
    const emailShow = $("authEmailShow");
    if (emailShow) emailShow.textContent = (user && user.email) || "(conta autenticada)";
    setRetryVisible(false);
    setLogoutVisible(true);
    message("", "muted");
    if (state.ready) {
      setBusy(false);
      notifyAuthChange();
    }
  }

  function isNetworkError(error) {
    const text = String((error && (error.message || error.name)) || "").toLowerCase();
    return text.includes("fetch") || text.includes("network") ||
      text.includes("load failed") || text.includes("timeout") ||
      text.includes("networkerror") || (error && error.status === 0);
  }

  function authError(error) {
    const text = String((error && error.message) || "").toLowerCase();
    if (text.includes("invalid login") || text.includes("invalid credentials")) {
      return "E-mail ou senha inválidos.";
    }
    if (text.includes("email not confirmed")) {
      return "Confirme o e-mail antes de entrar.";
    }
    if (text.includes("rate limit") || text.includes("too many")) {
      return "Muitas tentativas. Aguarde um pouco e tente novamente.";
    }
    if (isNetworkError(error)) {
      return "Não foi possível validar seu acesso. Verifique a conexão e tente novamente.";
    }
    return "Não foi possível entrar. Verifique o e-mail e a senha e tente novamente.";
  }

  async function discardLocalSession() {
    try { await state.client.auth.signOut({ scope: "local" }); } catch (_) {}
  }

  async function validateSession() {
    const { data: sessionData, error: sessionError } = await state.client.auth.getSession();
    if (sessionError) throw sessionError;
    const session = sessionData && sessionData.session;
    if (!session) {
      showLogin("", "muted");
      return;
    }

    const { data: userData, error: userError } = await state.client.auth.getUser();
    if (userError) throw userError;
    if (!userData || !userData.user) {
      await discardLocalSession();
      showLogin("Sua sessão não é válida. Entre com sua conta novamente.", "warn");
      return;
    }
    applyAuthenticated(userData.user, session);
  }

  async function onSubmit(event) {
    event.preventDefault();
    if (!state.configured || state.busy) return;

    const email = ($("authEmail").value || "").trim();
    const pass = $("authPassword").value || "";
    if (!email || !pass) {
      message("Informe e-mail e senha.", "err");
      return;
    }

    setBusy(true, "Entrando…");
    hint("Verificando acesso...");
    message("Verificando acesso...", "muted");
    try {
      const { data, error } = await state.client.auth.signInWithPassword({ email, password: pass });
      if (error) throw error;
      if (!data || !data.session || !data.session.user) {
        throw new Error("Sessão não retornada pelo Supabase.");
      }

      // A sessão devolvida pelo login também é validada no servidor.
      const { data: userData, error: userError } = await state.client.auth.getUser();
      if (userError) throw userError;
      if (!userData || !userData.user) {
        throw new Error("Identidade não confirmada pelo Supabase.");
      }

      $("authPassword").value = "";
      applyAuthenticated(userData.user, data.session);
    } catch (error) {
      avancarGeracaoAuth();
      setAppVisible(false);
      state.validated = false;
      state.session = null;
      state.user = null;
      hint("Entre com sua conta para acessar o Fiscal Trader.");
      setRetryVisible(isNetworkError(error));
      message(authError(error), "err");
      setBusy(false);
    }
  }

  async function onLogout() {
    if (!state.configured || state.busy) return;

    // Oculta a aplicação imediatamente, antes de qualquer chamada de rede.
    setBusy(true, "Saindo…");
    avancarGeracaoAuth();
    state.validated = false;
    state.session = null;
    state.user = null;
    state.ready = true;
    notifyAuthChange();
    setAppVisible(false);
    badge("Sem sessão", "local");
    hint("Entre com sua conta para acessar o Fiscal Trader.");
    const form = $("loginForm");
    if (form) form.hidden = false;
    const user = $("authUser");
    if (user) user.hidden = true;
    const pass = $("authPassword");
    if (pass) pass.value = "";
    setLogoutVisible(false);
    message("Sessão encerrada.", "ok");

    try {
      const { error } = await state.client.auth.signOut({ scope: "local" });
      if (error) {
        try { await state.client.auth.signOut({ scope: "local" }); } catch (_) {}
      }
    } catch (error) {
      // Sem rede, encerra ao menos a sessão local; os dados fiscais não são tocados.
      try { await state.client.auth.signOut({ scope: "local" }); } catch (_) {}
    } finally {
      setBusy(false);
      message("Sessão encerrada.", "ok");
    }
  }

  async function init() {
    // O watchdog inline de index.html usa esta marca para não exibir falso erro.
    window.__fiscalAuthReady = true;

    // Defesa em profundidade: o HTML já nasce com a aplicação oculta.
    setAppVisible(false);

    const retry = $("btnRetry");
    if (retry) retry.addEventListener("click", () => window.location.reload());

    const cfg = window.FISCAL_CONFIG || {};
    const sdk = window.supabase;

    if (!sdk || typeof sdk.createClient !== "function") {
      showUnavailable("Biblioteca de login indisponível. Recarregue a página para tentar novamente.");
      return;
    }
    if (!cfg.supabaseUrl || !cfg.supabasePublishableKey) {
      showUnavailable("Configuração de login ausente. Recarregue a página para tentar novamente.");
      return;
    }
    if (!String(cfg.supabaseUrl).startsWith("https://") ||
        !String(cfg.supabasePublishableKey).startsWith("sb_publishable_")) {
      showUnavailable("Configuração de login inválida. Recarregue a página para tentar novamente.");
      return;
    }

    try {
      // A sessao fica restrita a esta aba; nenhum token novo e persistido no localStorage.
      const authStorage = window.sessionStorage;
      if (!authStorage || typeof authStorage.getItem !== "function" ||
          typeof authStorage.setItem !== "function" ||
          typeof authStorage.removeItem !== "function") {
        throw new Error("sessionStorage indisponivel");
      }

      // Remove somente a chave padrao antiga do Supabase Auth. Dados fiscais legados
      // permanecem intactos ate a migracao controlada, com backup e reconciliacao.
      try {
        const projectRef = new URL(cfg.supabaseUrl).hostname.split(".")[0];
        const legacyAuthKey = "sb-" + projectRef + "-auth-token";
        if (window.localStorage && typeof window.localStorage.removeItem === "function") {
          window.localStorage.removeItem(legacyAuthKey);
        }
      } catch (_) {}

      state.client = sdk.createClient(cfg.supabaseUrl, cfg.supabasePublishableKey, {
        auth: {
          persistSession: true,
          autoRefreshToken: true,
          detectSessionInUrl: false,
          storage: authStorage,
          storageKey: "fiscal-auth-session-v1"
        }
      });
      state.configured = true;
    } catch (error) {
      showUnavailable("Não foi possível inicializar o login. Recarregue a página para tentar novamente.");
      return;
    }

    const form = $("loginForm");
    const logout = $("btnLogout");
    if (form) form.addEventListener("submit", onSubmit);
    if (logout) logout.addEventListener("click", onLogout);

    state.client.auth.onAuthStateChange((event, session) => {
      if (event === "SIGNED_OUT") {
        avancarGeracaoAuth();
        state.validated = false;
        state.session = null;
        state.user = null;
        state.ready = true;
        notifyAuthChange();
        setAppVisible(false);
        const loginForm = $("loginForm");
        if (loginForm && loginForm.hidden) {
          showLogin("Sessão encerrada.", "ok");
        }
        return;
      }
      if (state.validated && session && session.user) {
        if (!state.user || state.user.id !== session.user.id) {
          avancarGeracaoAuth();
          state.validated = false;
          state.session = null;
          state.user = null;
          notifyAuthChange();
          setAppVisible(false);
          showLogin("Sessão alterada. Entre com sua conta novamente.", "warn");
          return;
        }
        state.session = session;
        const emailShow = $("authEmailShow");
        if (emailShow) emailShow.textContent = session.user.email || "(conta autenticada)";
      }
    });

    setBusy(true, "Verificando…");
    badge("Verificando", "local");
    hint("Verificando acesso...");
    message("Verificando acesso...", "muted");

    try {
      await validateSession();
    } catch (error) {
      if (isNetworkError(error)) {
        showNetworkBlocked();
      } else {
        await discardLocalSession();
        showLogin("Sessão expirada ou inválida. Entre com sua conta novamente.", "warn");
      }
    } finally {
      state.ready = true;
      setBusy(false);
      notifyAuthChange();
    }
  }

  function fiscalAuthIsReady() { return state.ready === true; }
  function fiscalAuthIsAuthenticated() { return state.validated === true && !!state.user; }
  function fiscalAuthGetUserId() { return fiscalAuthIsAuthenticated() ? (state.user.id || null) : null; }
  function fiscalAuthWhenReady() {
    if (state.ready) return Promise.resolve();
    return new Promise(function (resolve) {
      const cb = function () { if (state.ready) { unsubscribe(); resolve(); } };
      const unsubscribe = (function () {
        state.listeners.push(cb);
        return function () {
          state.listeners = state.listeners.filter(function (x) { return x !== cb; });
        };
      })();
    });
  }
  function fiscalAuthOnAuthChange(callback) {
    if (typeof callback !== "function") return function () {};
    state.listeners.push(callback);
    return function () {
      state.listeners = state.listeners.filter(function (x) { return x !== callback; });
    };
  }


  const FISCAL_DADOS_ABERTURA_COLUNAS = "id,owner_id,modality,amount,base_date,origin_year,tax_exercise,first_usable_month,status,source_kind,source_reference,evidence_reference,evidence_items,observation,responsible,homologation,legacy_record_id,source_snapshot_sha256,created_at,updated_at";
  const FISCAL_DADOS_CONFERENCIAS_COLUNAS = "id,owner_id,competence_month,status,occurred_at,who,note,reopened_at,source_snapshot_sha256,created_at,updated_at";
  const FISCAL_DADOS_ABERTURA_KEYS = [
    "modality", "amount", "base_date", "origin_year", "tax_exercise",
    "first_usable_month", "status", "source_kind", "source_reference",
    "evidence_reference", "evidence_items", "observation", "responsible",
    "homologation", "legacy_record_id", "source_snapshot_sha256"
  ];
  const FISCAL_DADOS_PATCH_KEYS = [
    "evidence_reference", "evidence_items", "homologation", "observation",
    "responsible", "status"
  ];
  const FISCAL_DADOS_TIMESTAMP_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,9})?(Z|[+-][0-9]{2}:[0-9]{2})$/;

  function fiscalAuthDadosContexto(opcoes) {
    return fiscalAuthRiscoContexto(opcoes);
  }

  function fiscalAuthDadosDecimal(valor, codigo) {
    if (typeof valor === "number") {
      if (!Number.isFinite(valor) || valor <= 0 || valor > 999999999999.99) return null;
      const texto = valor.toFixed(2);
      if (Math.abs(valor - Number(texto)) > 1e-7) return null;
      return texto;
    }
    if (typeof valor !== "string") return null;
    const m = /^(0|[1-9][0-9]{0,15})(?:\.([0-9]{1,2}))?$/.exec(valor);
    if (!m) return null;
    const inteiro = Number(m[1]);
    const centavos = Number(((m[2] || "") + "00").slice(0, 2));
    const total = inteiro * 100 + centavos;
    if (!Number.isSafeInteger(total) || total <= 0) return null;
    return Math.floor(total / 100).toString() + "." + String(total % 100).padStart(2, "0");
  }

  function fiscalAuthDadosData(valor) {
    if (typeof valor !== "string" || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(valor)) return false;
    const d = new Date(valor + "T00:00:00Z");
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === valor;
  }

  function fiscalAuthDadosTimestamp(valor) {
    return typeof valor === "string" && FISCAL_DADOS_TIMESTAMP_RE.test(valor) &&
      !Number.isNaN(Date.parse(valor));
  }

  function fiscalAuthDadosTexto(v, max) {
    return v === null || v === undefined || (typeof v === "string" && v.length <= (max || 20000));
  }

  function fiscalAuthDadosClonar(v) {
    return v === null || v === undefined ? null : JSON.parse(JSON.stringify(v));
  }

  function fiscalAuthDadosEstavel(valor) {
    if (valor === null || typeof valor !== "object") return JSON.stringify(valor);
    if (Array.isArray(valor)) return "[" + valor.map(fiscalAuthDadosEstavel).join(",") + "]";
    return "{" + Object.keys(valor).sort().map(function (k) {
      return JSON.stringify(k) + ":" + fiscalAuthDadosEstavel(valor[k]);
    }).join(",") + "}";
  }

  function fiscalAuthDadosHomologacaoValida(valor, status) {
    if (valor === null || valor === undefined) return status !== "homologado";
    if (!ehObjetoSimples(valor)) return false;
    if (Object.keys(valor).some(function (k) { return k === "__proto__" || k === "prototype" || k === "constructor"; })) return false;
    if (status === "homologado") {
      return valor.confirmacao_independencia === true &&
        typeof valor.who === "string" && valor.who.trim() !== "" &&
        fiscalAuthDadosTimestamp(valor.at);
    }
    return true;
  }

  function fiscalAuthDadosAberturaValida(row, owner) {
    if (!ehObjetoSimples(row) || row.owner_id !== owner ||
        typeof row.id !== "string" || !UUID_RE.test(row.id) ||
        ["day_trade", "comum"].indexOf(row.modality) === -1 ||
        fiscalAuthDadosDecimal(row.amount) === null ||
        !Number.isSafeInteger(row.origin_year) || row.origin_year < 1990 || row.origin_year > 2100 ||
        !Number.isSafeInteger(row.tax_exercise) || row.tax_exercise < 1990 || row.tax_exercise > 2100 ||
        !fiscalAuthDadosData(row.base_date) ||
        !fiscalAuthDadosData(row.first_usable_month) || row.first_usable_month.slice(8, 10) !== "01" ||
        ["pendente_conciliacao", "homologado", "rejeitado"].indexOf(row.status) === -1 ||
        ["declaracao_irpf", "extrato", "relato_operador", "outro"].indexOf(row.source_kind) === -1 ||
        typeof row.source_reference !== "string" || row.source_reference.trim() === "" ||
        !fiscalAuthDadosTexto(row.evidence_reference, 20000) ||
        !Array.isArray(row.evidence_items) ||
        row.evidence_items.some(function (item) { return typeof item !== "string" || item.length > 20000; }) ||
        !fiscalAuthDadosTexto(row.observation, 20000) ||
        !fiscalAuthDadosTexto(row.responsible, 20000) ||
        !fiscalAuthDadosHomologacaoValida(row.homologation, row.status) ||
        (row.status === "homologado" &&
          (typeof row.evidence_reference !== "string" || row.evidence_reference.trim() === "")) ||
        (row.observation !== null && row.observation !== undefined && typeof row.observation !== "string") ||
        (row.responsible !== null && row.responsible !== undefined && typeof row.responsible !== "string") ||
        typeof row.legacy_record_id !== "string" || row.legacy_record_id.trim() === "" ||
        typeof row.source_snapshot_sha256 !== "string" || !/^[0-9a-f]{64}$/.test(row.source_snapshot_sha256) ||
        typeof row.updated_at !== "string" || !fiscalAuthDadosTimestamp(row.updated_at)) return false;
    if (row.created_at !== undefined && row.created_at !== null && !fiscalAuthDadosTimestamp(row.created_at)) return false;
    return true;
  }

  function fiscalAuthDadosConferenciaValida(row, owner) {
    if (!ehObjetoSimples(row) || row.owner_id !== owner ||
        typeof row.id !== "string" || !UUID_RE.test(row.id) ||
        !fiscalAuthDadosData(row.competence_month) || row.competence_month.slice(8, 10) !== "01" ||
        ["pendente", "conferido", "sem_operacoes"].indexOf(row.status) === -1 ||
        !(row.occurred_at === null || row.occurred_at === undefined || fiscalAuthDadosTimestamp(row.occurred_at)) ||
        !(row.reopened_at === null || row.reopened_at === undefined || fiscalAuthDadosTimestamp(row.reopened_at)) ||
        !(row.who === null || row.who === undefined || (typeof row.who === "string" && row.who.length <= 20000)) ||
        !(row.note === null || row.note === undefined || (typeof row.note === "string" && row.note.length <= 20000)) ||
        !(row.source_snapshot_sha256 === null || row.source_snapshot_sha256 === undefined ||
          (typeof row.source_snapshot_sha256 === "string" && /^[0-9a-f]{64}$/.test(row.source_snapshot_sha256))) ||
        typeof row.updated_at !== "string" || !fiscalAuthDadosTimestamp(row.updated_at)) return false;
    if (row.created_at !== undefined && row.created_at !== null && !fiscalAuthDadosTimestamp(row.created_at)) return false;
    if (row.status !== "pendente" &&
        (!fiscalAuthDadosTimestamp(row.occurred_at) ||
         typeof row.who !== "string" || row.who.trim() === "")) return false;
    return true;
  }

  function fiscalAuthDadosNormalizarSaldoPayload(payload) {
    if (!ehObjetoSimples(payload)) return null;
    const chaves = Object.keys(payload).sort();
    const esperadas = FISCAL_DADOS_ABERTURA_KEYS.slice().sort();
    if (chaves.length !== esperadas.length ||
        chaves.some(function (k, i) { return k !== esperadas[i]; })) return null;
    const amount = fiscalAuthDadosDecimal(payload.amount);
    if (amount === null) return null;
    if (["day_trade", "comum"].indexOf(payload.modality) === -1) return null;
    if (!fiscalAuthDadosData(payload.base_date)) return null;
    if (!Number.isSafeInteger(payload.origin_year) || payload.origin_year < 1990 || payload.origin_year > 2100 ||
        !Number.isSafeInteger(payload.tax_exercise) || payload.tax_exercise < 1990 || payload.tax_exercise > 2100) return null;
    if (!fiscalAuthDadosData(payload.first_usable_month) || payload.first_usable_month.slice(8, 10) !== "01") return null;
    if (["pendente_conciliacao", "homologado", "rejeitado"].indexOf(payload.status) === -1) return null;
    if (["declaracao_irpf", "extrato", "relato_operador", "outro"].indexOf(payload.source_kind) === -1) return null;
    if (typeof payload.source_reference !== "string" || payload.source_reference.trim() === "" || payload.source_reference.length > 20000) return null;
    if (!fiscalAuthDadosTexto(payload.evidence_reference, 20000)) return null;
    if (!Array.isArray(payload.evidence_items) ||
        payload.evidence_items.some(function (item) { return typeof item !== "string" || item.length > 20000; })) return null;
    if (!fiscalAuthDadosTexto(payload.observation, 20000) ||
        !fiscalAuthDadosTexto(payload.responsible, 20000)) return null;
    if (payload.observation !== null && payload.observation !== undefined && typeof payload.observation !== "string") return null;
    if (payload.responsible !== null && payload.responsible !== undefined && typeof payload.responsible !== "string") return null;
    if (!fiscalAuthDadosHomologacaoValida(payload.homologation, payload.status)) return null;
    if (payload.status === "homologado" &&
        (typeof payload.evidence_reference !== "string" || payload.evidence_reference.trim() === "")) return null;
    if (typeof payload.legacy_record_id !== "string" || payload.legacy_record_id.trim() === "" || payload.legacy_record_id.length > 20000) return null;
    if (typeof payload.source_snapshot_sha256 !== "string" || !/^[0-9a-f]{64}$/.test(payload.source_snapshot_sha256)) return null;
    return {
      modality: payload.modality,
      amount: amount,
      base_date: payload.base_date,
      origin_year: payload.origin_year,
      tax_exercise: payload.tax_exercise,
      first_usable_month: payload.first_usable_month,
      status: payload.status,
      source_kind: payload.source_kind,
      source_reference: payload.source_reference,
      evidence_reference: payload.evidence_reference === undefined ? null : payload.evidence_reference,
      evidence_items: payload.evidence_items.slice(),
      observation: payload.observation === undefined ? null : payload.observation,
      responsible: payload.responsible === undefined ? null : payload.responsible,
      homologation: payload.homologation === undefined ? null : fiscalAuthDadosClonar(payload.homologation),
      legacy_record_id: payload.legacy_record_id,
      source_snapshot_sha256: payload.source_snapshot_sha256
    };
  }

  function fiscalAuthDadosNormalizarPatchAbertura(patch) {
    if (!ehObjetoSimples(patch) || !Object.keys(patch).length) return null;
    const chaves = Object.keys(patch);
    if (chaves.some(function (k) { return FISCAL_DADOS_PATCH_KEYS.indexOf(k) === -1; })) return null;
    chaves.forEach(function (k) {
      const v = patch[k];
      if (k === "status") {
        if (["pendente_conciliacao", "homologado", "rejeitado"].indexOf(v) === -1) throw falhaPonte("22023", "Status de abertura invalido.", 400);
      } else if (k === "evidence_reference") {
        if (!fiscalAuthDadosTexto(v, 20000)) throw falhaPonte("22023", "evidence_reference invalido.", 400);
      } else if (k === "evidence_items") {
        if (!Array.isArray(v) || v.some(function (x) { return typeof x !== "string" || x.length > 20000; })) {
          throw falhaPonte("22023", "evidence_items invalido.", 400);
        }
      } else if (k === "homologation") {
        if (v !== null && !ehObjetoSimples(v)) throw falhaPonte("22023", "homologation invalido.", 400);
        if (v !== null && !fiscalAuthDadosHomologacaoValida(v, patch.status || "pendente_conciliacao")) {
          throw falhaPonte("22023", "homologation invalida.", 400);
        }
      } else if (k === "observation" || k === "responsible") {
        if (!fiscalAuthDadosTexto(v, 20000) || (v !== null && v !== undefined && typeof v !== "string")) {
          throw falhaPonte("22023", k + " invalido.", 400);
        }
      }
    });
    if (patch.status === "homologado" && patch.homologation !== undefined && patch.homologation !== null &&
        !fiscalAuthDadosHomologacaoValida(patch.homologation, "homologado")) {
      throw falhaPonte("22023", "homologation invalida.", 400);
    }
    return patch;
  }

  function fiscalAuthDadosNormalizarConferenciaRow(row, existe) {
    if (!ehObjetoSimples(row)) return null;
    const permitidas = ["competence_month", "status", "occurred_at", "who", "note", "reopened_at", "source_snapshot_sha256"];
    if (Object.keys(row).some(function (k) { return permitidas.indexOf(k) === -1; })) return null;
    if (!fiscalAuthDadosData(row.competence_month) || row.competence_month.slice(8, 10) !== "01") return null;
    if (["pendente", "conferido", "sem_operacoes"].indexOf(row.status) === -1) return null;
    if (!(row.occurred_at === null || row.occurred_at === undefined || fiscalAuthDadosTimestamp(row.occurred_at))) return null;
    if (!(row.reopened_at === null || row.reopened_at === undefined || fiscalAuthDadosTimestamp(row.reopened_at))) return null;
    if (!(row.who === null || row.who === undefined || (typeof row.who === "string" && row.who.length <= 20000))) return null;
    if (!(row.note === null || row.note === undefined || (typeof row.note === "string" && row.note.length <= 20000))) return null;
    if (!(row.source_snapshot_sha256 === null || row.source_snapshot_sha256 === undefined ||
      (typeof row.source_snapshot_sha256 === "string" && /^[0-9a-f]{64}$/.test(row.source_snapshot_sha256)))) return null;
    if (row.status !== "pendente" &&
        (!fiscalAuthDadosTimestamp(row.occurred_at) || typeof row.who !== "string" || row.who.trim() === "")) return null;
    return {
      competence_month: row.competence_month,
      status: row.status,
      occurred_at: row.occurred_at === undefined ? null : row.occurred_at,
      who: row.who === undefined ? null : row.who,
      note: row.note === undefined ? null : row.note,
      reopened_at: row.reopened_at === undefined ? null : row.reopened_at,
      source_snapshot_sha256: row.source_snapshot_sha256 === undefined ? null : row.source_snapshot_sha256
    };
  }

  function fiscalAuthDadosIgualValor(a, b, campo) {
    if (campo === "amount") return fiscalAuthDadosDecimal(a) !== null && fiscalAuthDadosDecimal(a) === fiscalAuthDadosDecimal(b);
    if (campo === "homologation") return fiscalAuthDadosEstavel(a === undefined ? null : a) === fiscalAuthDadosEstavel(b === undefined ? null : b);
    if (campo === "evidence_items") {
      const aa = Array.isArray(a) ? a : [];
      const bb = Array.isArray(b) ? b : [];
      return aa.length === bb.length && aa.every(function (v, i) { return v === bb[i]; });
    }
    if (campo === "occurred_at" || campo === "reopened_at") {
      if (a === null || a === undefined) return b === null || b === undefined;
      if (b === null || b === undefined) return false;
      return Date.parse(a) === Date.parse(b);
    }
    if (a === null || a === undefined) return b === null || b === undefined;
    if (b === null || b === undefined) return false;
    return a === b;
  }

  function fiscalAuthDadosSaldoIgualPayload(row, payload) {
    return fiscalAuthDadosIgualValor(row.modality, payload.modality, "modality") &&
      fiscalAuthDadosIgualValor(row.amount, payload.amount, "amount") &&
      fiscalAuthDadosIgualValor(row.base_date, payload.base_date, "base_date") &&
      fiscalAuthDadosIgualValor(row.origin_year, payload.origin_year, "origin_year") &&
      fiscalAuthDadosIgualValor(row.tax_exercise, payload.tax_exercise, "tax_exercise") &&
      fiscalAuthDadosIgualValor(row.first_usable_month, payload.first_usable_month, "first_usable_month") &&
      fiscalAuthDadosIgualValor(row.status, payload.status, "status") &&
      fiscalAuthDadosIgualValor(row.source_kind, payload.source_kind, "source_kind") &&
      fiscalAuthDadosIgualValor(row.source_reference, payload.source_reference, "source_reference") &&
      fiscalAuthDadosIgualValor(row.evidence_reference, payload.evidence_reference, "evidence_reference") &&
      fiscalAuthDadosIgualValor(row.evidence_items, payload.evidence_items, "evidence_items") &&
      fiscalAuthDadosIgualValor(row.observation, payload.observation, "observation") &&
      fiscalAuthDadosIgualValor(row.responsible, payload.responsible, "responsible") &&
      fiscalAuthDadosIgualValor(row.homologation, payload.homologation, "homologation") &&
      fiscalAuthDadosIgualValor(row.legacy_record_id, payload.legacy_record_id, "legacy_record_id") &&
      fiscalAuthDadosIgualValor(row.source_snapshot_sha256, payload.source_snapshot_sha256, "source_snapshot_sha256");
  }

  function fiscalAuthDadosConferenciaIgualPayload(row, payload) {
    return fiscalAuthDadosIgualValor(row.competence_month, payload.competence_month, "competence_month") &&
      fiscalAuthDadosIgualValor(row.status, payload.status, "status") &&
      fiscalAuthDadosIgualValor(row.occurred_at, payload.occurred_at, "occurred_at") &&
      fiscalAuthDadosIgualValor(row.who, payload.who, "who") &&
      fiscalAuthDadosIgualValor(row.note, payload.note, "note") &&
      fiscalAuthDadosIgualValor(row.reopened_at, payload.reopened_at, "reopened_at") &&
      fiscalAuthDadosIgualValor(row.source_snapshot_sha256, payload.source_snapshot_sha256, "source_snapshot_sha256");
  }

  function fiscalAuthDadosErroResposta(codigo, mensagem, status) {
    return respostaErroPonte(codigo, mensagem, status);
  }

  async function fiscalAuthDadosBuscarUm(ctx, tabela, filtros, colunas) {
    let resposta;
    try {
      let query = ctx.clienteFiscal.from(tabela).select(colunas).eq("owner_id", ctx.usuario.id);
      filtros.forEach(function (f) { query = query.eq(f[0], f[1]); });
      resposta = await query.maybeSingle();
    } catch (_) {
      if (!fiscalAuthRiscoContextoAindaValido(ctx)) {
        return { erro: fiscalAuthDadosErroResposta("AUTH_CONTEXT_CHANGED", "Contexto autenticado alterado durante a recuperacao de registro.", 503), row: null };
      }
      return { erro: fiscalAuthDadosErroResposta("FISCAL_LOOKUP_INDETERMINATE", "Nao foi possivel conferir o registro remoto existente.", 503), row: null };
    }
    if (!fiscalAuthRiscoContextoAindaValido(ctx)) {
      return { erro: fiscalAuthDadosErroResposta("AUTH_CONTEXT_CHANGED", "Contexto autenticado alterado durante a recuperacao de registro.", 503), row: null };
    }
    if (resposta && resposta.error) {
      if (resposta.error.code === "PGRST116") return { erro: null, row: null };
      return { erro: resposta, row: null };
    }
    if (!resposta || !resposta.data) return { erro: null, row: null };
    return { erro: null, row: resposta.data };
  }

  async function fiscalAuthDadosCarregar(opcoes) {
    const ctx = fiscalAuthDadosContexto(opcoes);
    if (ctx.error) return ctx.error;
    let respostas;
    try {
      respostas = await Promise.all([
        ctx.clienteFiscal.from("opening_balances").select(FISCAL_DADOS_ABERTURA_COLUNAS)
          .eq("owner_id", ctx.usuario.id).order("base_date", { ascending: true }).limit(20),
        ctx.clienteFiscal.from("monthly_conferences").select(FISCAL_DADOS_CONFERENCIAS_COLUNAS)
          .eq("owner_id", ctx.usuario.id).order("competence_month", { ascending: true }).limit(120)
      ]);
    } catch (_) {
      if (!fiscalAuthRiscoContextoAindaValido(ctx)) return respostaErroPonte("AUTH_CONTEXT_CHANGED", "Auth context changed during Fiscal data read.", 503);
      return respostaErroPonte("FISCAL_DATA_QUERY_FAILED", "Could not read remote opening balances and monthly conferences.", 503);
    }
    if (!fiscalAuthRiscoContextoAindaValido(ctx)) return respostaErroPonte("AUTH_CONTEXT_CHANGED", "Auth context changed during Fiscal data read.", 503);
    if (!Array.isArray(respostas) || respostas.length !== 2 ||
        respostas.some(function (r, i) { return !r || r.error || !Array.isArray(r.data) || r.data.length >= (i === 0 ? 20 : 120); })) {
      const erro = respostas && respostas.find(function (r) { return r && r.error; });
      return erro || respostaErroPonte("FISCAL_DATA_INDETERMINATE", "Remote response is incomplete or ambiguous; local fallback was not used.", 503);
    }
    const aberturas = respostas[0].data;
    const conferencias = respostas[1].data;
    if (aberturas.some(function (r) { return !fiscalAuthDadosAberturaValida(r, ctx.usuario.id); }) ||
        conferencias.some(function (r) { return !fiscalAuthDadosConferenciaValida(r, ctx.usuario.id); }) ||
        new Set(aberturas.map(function (r) { return r.modality + "|" + r.base_date; })).size !== aberturas.length ||
        new Set(conferencias.map(function (r) { return r.competence_month; })).size !== conferencias.length) {
      return respostaErroPonte("FISCAL_DATA_INVALID", "Remote Fiscal rows contain invalid owner, fields or duplicate keys.", 502);
    }
    return { data: { opening_balances: aberturas, monthly_conferences: conferencias }, error: null };
  }

  async function fiscalAuthDadosInserirAbertura(payload, opcoes) {
    const ctx = fiscalAuthDadosContexto(opcoes);
    if (ctx.error) return ctx.error;
    let normalizado;
    try { normalizado = fiscalAuthDadosNormalizarSaldoPayload(payload); }
    catch (e) { return respostaErroPonte(e.codigo || "22023", e.message, e.status || 400); }
    if (!normalizado) {
      return respostaErroPonte("22023", "Invalid opening balance payload.", 400);
    }
    const temUndefined = Object.keys(payload).some(function (k) { return payload[k] === undefined; });
    const envio = temUndefined ? normalizado : payload;
    let resposta;
    try {
      resposta = await ctx.clienteFiscal.from("opening_balances").insert(envio)
        .select(FISCAL_DADOS_ABERTURA_COLUNAS).single();
    } catch (_) {
      if (!fiscalAuthRiscoContextoAindaValido(ctx)) return respostaErroPonte("AUTH_CONTEXT_CHANGED", "Auth context changed during opening balance insert.", 503);
      return respostaErroPonte("FISCAL_OPENING_INSERT_INDETERMINATE", "Insert is unconfirmed; reconcile before retrying.", 503);
    }
    if (!fiscalAuthRiscoContextoAindaValido(ctx)) return respostaErroPonte("AUTH_CONTEXT_CHANGED", "Auth context changed during opening balance insert; reconcile the result.", 503);
    if (resposta && resposta.error) {
      const codigo = resposta.error.code || resposta.error.codigo;
      if (codigo !== "23505" && Number(resposta.status) !== 409) return resposta;
      let busca = await fiscalAuthDadosBuscarUm(ctx, "opening_balances", [["legacy_record_id", normalizado.legacy_record_id]], FISCAL_DADOS_ABERTURA_COLUNAS);
      if (busca.erro) return busca.erro;
      if (!busca.row) {
        busca = await fiscalAuthDadosBuscarUm(ctx, "opening_balances", [
          ["modality", normalizado.modality],
          ["base_date", normalizado.base_date]
        ], FISCAL_DADOS_ABERTURA_COLUNAS);
        if (busca.erro) return busca.erro;
      }
      if (!busca.row) {
        return respostaErroPonte("FISCAL_OPENING_CONFLICT", "Registro remoto em conflito nao pode ser recuperado para comparacao.", 409);
      }
      if (!fiscalAuthDadosAberturaValida(busca.row, ctx.usuario.id)) {
        return respostaErroPonte("FISCAL_OWNER_OR_RESPONSE_INVALID", "Registro remoto recuperado possui owner ou formato invalido.", 502);
      }
      if (!fiscalAuthDadosSaldoIgualPayload(busca.row, normalizado)) {
        return respostaErroPonte("FISCAL_OPENING_CONFLICT", "Registro remoto existente diverge do conteudo local; resolucao manual obrigatoria.", 409);
      }
      return { data: busca.row, error: null, idempotent: true };
    }
    if (!resposta || !fiscalAuthDadosAberturaValida(resposta.data, ctx.usuario.id) ||
        !fiscalAuthDadosSaldoIgualPayload(resposta.data, normalizado)) {
      return respostaErroPonte("FISCAL_OPENING_INSERT_UNCONFIRMED", "The server did not confirm one valid opening balance.", 503);
    }
    return { data: resposta.data, error: null };
  }

  async function fiscalAuthDadosAtualizarAbertura(args, opcoes) {
    const ctx = fiscalAuthDadosContexto(opcoes);
    if (ctx.error) return ctx.error;
    if (!ehObjetoSimples(args) || typeof args.id !== "string" || !UUID_RE.test(args.id) ||
        typeof args.expectedUpdatedAt !== "string" || !fiscalAuthDadosTimestamp(args.expectedUpdatedAt) ||
        !ehObjetoSimples(args.patch) || !Object.keys(args.patch).length) {
      return respostaErroPonte("22023", "Invalid opening balance update arguments.", 400);
    }
    let patch;
    try { patch = fiscalAuthDadosNormalizarPatchAbertura(args.patch); }
    catch (e) { return respostaErroPonte(e.codigo || "22023", e.message, e.status || 400); }
    if (!patch) return respostaErroPonte("22023", "Invalid opening balance patch.", 400);
    let resposta;
    try {
      resposta = await ctx.clienteFiscal.from("opening_balances").update(patch)
        .eq("id", args.id).eq("owner_id", ctx.usuario.id).eq("updated_at", args.expectedUpdatedAt)
        .select(FISCAL_DADOS_ABERTURA_COLUNAS).maybeSingle();
    } catch (_) {
      if (!fiscalAuthRiscoContextoAindaValido(ctx)) return respostaErroPonte("AUTH_CONTEXT_CHANGED", "Auth context changed during opening balance update.", 503);
      return respostaErroPonte("FISCAL_OPENING_UPDATE_INDETERMINATE", "Update was not confirmed; reload before retrying.", 503);
    }
    if (!fiscalAuthRiscoContextoAindaValido(ctx)) return respostaErroPonte("AUTH_CONTEXT_CHANGED", "Auth context changed during opening balance update.", 503);
    if (resposta && resposta.error) return resposta;
    if (!resposta || !resposta.data) return respostaErroPonte("FISCAL_OPENING_CONFLICT", "Opening balance changed in another session; reload first.", 409);
    if (!fiscalAuthDadosAberturaValida(resposta.data, ctx.usuario.id) || resposta.data.id !== args.id) {
      return respostaErroPonte("FISCAL_OPENING_UPDATE_INVALID", "Invalid opening balance returned by the server.", 502);
    }
    for (const chave of Object.keys(patch)) {
      if (!fiscalAuthDadosIgualValor(resposta.data[chave], patch[chave], chave)) {
        return respostaErroPonte("FISCAL_OPENING_UPDATE_UNCONFIRMED", "Server response does not match requested update.", 502);
      }
    }
    return { data: resposta.data, error: null };
  }

  async function fiscalAuthDadosSalvarConferencia(args, opcoes) {
    const ctx = fiscalAuthDadosContexto(opcoes);
    if (ctx.error) return ctx.error;
    if (!ehObjetoSimples(args) || !ehObjetoSimples(args.row)) return respostaErroPonte("22023", "Invalid monthly conference arguments.", 400);
    if (Object.keys(args).some(function (k) { return ["id", "expectedUpdatedAt", "row"].indexOf(k) === -1; })) {
      return respostaErroPonte("22023", "Invalid monthly conference arguments.", 400);
    }
    const row = fiscalAuthDadosNormalizarConferenciaRow(args.row, !!args.id);
    if (!row) return respostaErroPonte("22023", "Invalid monthly conference status or metadata.", 400);
    let resposta;
    try {
      if (args.id) {
        if (typeof args.id !== "string" || !UUID_RE.test(args.id) ||
            typeof args.expectedUpdatedAt !== "string" || !fiscalAuthDadosTimestamp(args.expectedUpdatedAt)) {
          return respostaErroPonte("22023", "Invalid monthly conference id/revision.", 400);
        }
        const patch = {
          status: row.status,
          occurred_at: row.occurred_at,
          who: row.who,
          note: row.note,
          reopened_at: row.reopened_at
        };
        resposta = await ctx.clienteFiscal.from("monthly_conferences").update(patch)
          .eq("id", args.id).eq("owner_id", ctx.usuario.id).eq("updated_at", args.expectedUpdatedAt)
          .select(FISCAL_DADOS_CONFERENCIAS_COLUNAS).maybeSingle();
      } else {
        const payload = {
          competence_month: row.competence_month,
          status: row.status,
          occurred_at: row.occurred_at,
          who: row.who,
          note: row.note,
          reopened_at: row.reopened_at,
          source_snapshot_sha256: row.source_snapshot_sha256
        };
        resposta = await ctx.clienteFiscal.from("monthly_conferences").insert(payload)
          .select(FISCAL_DADOS_CONFERENCIAS_COLUNAS).single();
      }
    } catch (_) {
      if (!fiscalAuthRiscoContextoAindaValido(ctx)) return respostaErroPonte("AUTH_CONTEXT_CHANGED", "Auth context changed during monthly conference save.", 503);
      return respostaErroPonte("FISCAL_CONFERENCE_SAVE_INDETERMINATE", "Conference save is unconfirmed; reconcile before retrying.", 503);
    }
    if (!fiscalAuthRiscoContextoAindaValido(ctx)) return respostaErroPonte("AUTH_CONTEXT_CHANGED", "Auth context changed during monthly conference save.", 503);
    if (resposta && resposta.error) {
      const codigo = resposta.error.code || resposta.error.codigo;
      if (!args.id && (codigo === "23505" || Number(resposta.status) === 409)) {
        const busca = await fiscalAuthDadosBuscarUm(ctx, "monthly_conferences", [
          ["competence_month", row.competence_month]
        ], FISCAL_DADOS_CONFERENCIAS_COLUNAS);
        if (busca.erro) return busca.erro;
        if (!busca.row) {
          return respostaErroPonte("FISCAL_CONFERENCE_CONFLICT", "Conferencia remota em conflito nao pode ser recuperada.", 409);
        }
        if (!fiscalAuthDadosConferenciaValida(busca.row, ctx.usuario.id)) {
          return respostaErroPonte("FISCAL_CONFERENCE_INVALID", "Conferencia remota recuperada invalida.", 502);
        }
        if (!fiscalAuthDadosConferenciaIgualPayload(busca.row, row)) {
          return respostaErroPonte("FISCAL_CONFERENCE_CONFLICT", "Conferencia remota existente diverge do conteudo local.", 409);
        }
        return { data: busca.row, error: null, idempotent: true };
      }
      return resposta;
    }
    if (!resposta || !resposta.data) return respostaErroPonte("FISCAL_CONFERENCE_CONFLICT", "Monthly conference changed in another session.", 409);
    if (!fiscalAuthDadosConferenciaValida(resposta.data, ctx.usuario.id)) return respostaErroPonte("FISCAL_CONFERENCE_INVALID", "Invalid monthly conference returned by server.", 502);
    if (args.id) {
      if (resposta.data.id !== args.id ||
          !fiscalAuthDadosConferenciaIgualPayload(resposta.data, {
            competence_month: resposta.data.competence_month,
            status: row.status,
            occurred_at: row.occurred_at,
            who: row.who,
            note: row.note,
            reopened_at: row.reopened_at,
            source_snapshot_sha256: resposta.data.source_snapshot_sha256
          })) {
        return respostaErroPonte("FISCAL_CONFERENCE_INVALID", "Server response does not match requested conference update.", 502);
      }
    } else if (!fiscalAuthDadosConferenciaIgualPayload(resposta.data, {
      competence_month: row.competence_month,
      status: row.status,
      occurred_at: row.occurred_at,
      who: row.who,
      note: row.note,
      reopened_at: row.reopened_at,
      source_snapshot_sha256: row.source_snapshot_sha256
    })) {
      return respostaErroPonte("FISCAL_CONFERENCE_INVALID", "Server response does not match inserted conference.", 502);
    }
    return { data: resposta.data, error: null };
  }
  function fiscalAuthRiscoContexto(opcoes) {
    if (state.ready !== true || state.configured !== true || !state.client ||
        state.busy === true || state.validated !== true ||
        !state.session || !state.user || !state.user.id) {
      return { error: respostaErroPonte("PGRST301", "Sessao autenticada e validada obrigatoria.", 401) };
    }
    const usuario = state.user;
    try {
      validarOpcoesCreateNote(opcoes, usuario.id);
    } catch (e) {
      return { error: respostaErroPonte(e.codigo || "42501", e.message, e.status || 403) };
    }
    const geracao = state.generation;
    if (!contextoAutenticacaoValido(usuario.id, geracao)) {
      return { error: respostaErroPonte("PGRST301", "Contexto autenticado alterado antes da operacao de Risco.", 401) };
    }
    if (typeof state.client.schema !== "function") {
      return { error: respostaErroPonte("PGRST106", "Cliente Supabase nao oferece schema().", 500) };
    }
    let clienteFiscal;
    try { clienteFiscal = state.client.schema("fiscal"); }
    catch (_) {
      return { error: respostaErroPonte("PGRST106", "Nao foi possivel selecionar o schema fiscal.", 500) };
    }
    if (!clienteFiscal || typeof clienteFiscal.from !== "function" ||
        typeof clienteFiscal.rpc !== "function") {
      return { error: respostaErroPonte("PGRST106", "API do schema fiscal indisponivel.", 500) };
    }
    return { usuario: usuario, geracao: geracao, clienteFiscal: clienteFiscal };
  }

  function fiscalAuthRiscoContextoAindaValido(ctx) {
    return !!ctx && contextoAutenticacaoValido(ctx.usuario.id, ctx.geracao);
  }

  async function fiscalAuthRiscoListarNotas(opcoes) {
    const ctx = fiscalAuthRiscoContexto(opcoes);
    if (ctx.error) return ctx.error;
    let resposta;
    try {
      resposta = await ctx.clienteFiscal
        .from("notes")
        .select("id,mode,trade_date,total_net,total_costs,irrf,irrf_day_trade,total_purchases,total_sales,created_at,status,version,supersedes_id,note_lineage_id")
        .eq("owner_id", ctx.usuario.id)
        .order("trade_date", { ascending: true })
        .limit(5000);
    } catch (_) {
      if (!fiscalAuthRiscoContextoAindaValido(ctx)) {
        return respostaErroPonte("AUTH_CONTEXT_CHANGED", "Sessao alterada durante a leitura das notas; resultado indeterminado.", 503);
      }
      return respostaErroPonte("RISCO_NOTES_QUERY_FAILED", "Falha na consulta read-only das notas para o Risco.", 503);
    }
    if (!fiscalAuthRiscoContextoAindaValido(ctx)) {
      return respostaErroPonte("AUTH_CONTEXT_CHANGED", "Sessao alterada durante a leitura das notas; resultado indeterminado.", 503);
    }
    if (resposta && resposta.error) return resposta;
    if (!resposta || !Array.isArray(resposta.data) || resposta.data.length >= 5000) {
      return respostaErroPonte("RISCO_NOTES_INDETERMINATE", "A consulta de notas excedeu o limite seguro ou retornou dados ambiguos; nao houve calculo parcial.", 503);
    }
    return { data: resposta.data, error: null };
  }

  async function fiscalAuthRiscoListarTrades(opcoes) {
    const ctx = fiscalAuthRiscoContexto(opcoes);
    if (ctx.error) return ctx.error;
    let resposta;
    try {
      resposta = await ctx.clienteFiscal
        .from("trades")
        .select("id,note_id,account_id,instrument_id,trade_date,executed_at,side,quantity,price,gross_value,direction,modality,market,operational_strategy,execution_time_status,line_number")
        .eq("owner_id", ctx.usuario.id)
        .order("trade_date", { ascending: true })
        .limit(5000);
    } catch (_) {
      if (!fiscalAuthRiscoContextoAindaValido(ctx)) {
        return respostaErroPonte("AUTH_CONTEXT_CHANGED", "Sessao alterada durante a leitura das operacoes; resultado indeterminado.", 503);
      }
      return respostaErroPonte("RISCO_TRADES_QUERY_FAILED", "Falha na consulta read-only das operacoes para o fator de lucro.", 503);
    }
    if (!fiscalAuthRiscoContextoAindaValido(ctx)) {
      return respostaErroPonte("AUTH_CONTEXT_CHANGED", "Sessao alterada durante a leitura das operacoes; resultado indeterminado.", 503);
    }
    if (resposta && resposta.error) return resposta;
    if (!resposta || !Array.isArray(resposta.data) || resposta.data.length >= 5000) {
      return respostaErroPonte("RISCO_TRADES_INDETERMINATE", "A consulta de operacoes excedeu o limite seguro ou retornou dados ambiguos; fator de lucro indisponivel.", 503);
    }
    return { data: resposta.data, error: null };
  }

  async function fiscalAuthRiscoConsultarSaldoDisponivel(opcoes) {
    const ctx = fiscalAuthRiscoContexto(opcoes);
    if (ctx.error) return ctx.error;
    let resposta;
    try {
      resposta = await ctx.clienteFiscal.rpc("get_risk_budget_v1");
    } catch (_) {
      if (!fiscalAuthRiscoContextoAindaValido(ctx)) {
        return respostaErroPonte("AUTH_CONTEXT_CHANGED", "Sessao alterada durante a consulta do saldo disponivel.", 503);
      }
      return respostaErroPonte("RISCO_BUDGET_QUERY_FAILED", "Falha na consulta autenticada do saldo disponivel.", 503);
    }
    if (!fiscalAuthRiscoContextoAindaValido(ctx)) {
      return respostaErroPonte("AUTH_CONTEXT_CHANGED", "Sessao alterada durante a consulta do saldo disponivel.", 503);
    }
    if (resposta && resposta.error) return resposta;

    const rows = Array.isArray(resposta && resposta.data)
      ? resposta.data
      : (resposta && resposta.data ? [resposta.data] : []);
    if (rows.length !== 1 || !ehObjetoSimples(rows[0])) {
      return respostaErroPonte("RISCO_BUDGET_INDETERMINATE", "A consulta nao confirmou uma unica resposta de saldo.", 503);
    }

    const row = rows[0];
    const balance = typeof row.balance === "number"
      ? row.balance
      : (typeof row.balance === "string" && /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(row.balance)
        ? Number(row.balance)
        : NaN);
    if (typeof row.complete !== "boolean" ||
        (row.complete && (!Number.isFinite(balance) || row.reason !== null)) ||
        (!row.complete && row.balance !== null) ||
        (row.reason !== null && typeof row.reason !== "string") ||
        typeof row.updated_at !== "string" || Number.isNaN(Date.parse(row.updated_at))) {
      return respostaErroPonte("RISCO_BUDGET_INVALID", "A resposta do saldo disponivel possui formato invalido.", 502);
    }
    return {
      data: {
        balance: row.complete ? balance : null,
        complete: row.complete,
        reason: row.reason,
        updated_at: row.updated_at
      },
      error: null
    };
  }

  async function fiscalAuthRiscoCarregarEstado(opcoes) {
    const ctx = fiscalAuthRiscoContexto(opcoes);
    if (ctx.error) return ctx.error;
    let resposta;
    try {
      resposta = await ctx.clienteFiscal
        .from("risk_state")
        .select("state,revision,updated_at")
        .eq("owner_id", ctx.usuario.id)
        .limit(2);
    } catch (_) {
      if (!fiscalAuthRiscoContextoAindaValido(ctx)) {
        return respostaErroPonte("AUTH_CONTEXT_CHANGED", "Sessao alterada durante a leitura do estado do Risco.", 503);
      }
      return respostaErroPonte("RISCO_STATE_QUERY_FAILED", "Falha na leitura do estado remoto do Risco.", 503);
    }
    if (!fiscalAuthRiscoContextoAindaValido(ctx)) {
      return respostaErroPonte("AUTH_CONTEXT_CHANGED", "Sessao alterada durante a leitura do estado do Risco.", 503);
    }
    if (resposta && resposta.error) return resposta;
    if (!resposta || !Array.isArray(resposta.data) || resposta.data.length > 1) {
      return respostaErroPonte("RISCO_STATE_INDETERMINATE", "Resposta ambigua ao ler o estado do Risco.", 503);
    }
    if (resposta.data.length === 0) return { data: null, error: null };
    const row = resposta.data[0];
    if (!ehObjetoSimples(row) || !ehObjetoSimples(row.state) ||
        !Number.isSafeInteger(row.revision) || row.revision < 1 ||
        typeof row.updated_at !== "string" || Number.isNaN(Date.parse(row.updated_at))) {
      return respostaErroPonte("RISCO_STATE_INVALID", "Estado remoto do Risco possui formato invalido.", 502);
    }
    return { data: row, error: null };
  }

  async function fiscalAuthRiscoSalvarEstado(args, opcoes) {
    const ctx = fiscalAuthRiscoContexto(opcoes);
    if (ctx.error) return ctx.error;
    if (!ehObjetoSimples(args) ||
        Object.keys(args).sort().join("|") !== "expectedRevision|state" ||
        !ehObjetoSimples(args.state) ||
        !Number.isSafeInteger(args.expectedRevision) || args.expectedRevision < 0) {
      return respostaErroPonte("22023", "Argumentos de gravacao do Risco invalidos.", 400);
    }
    let tamanho;
    try { tamanho = new TextEncoder().encode(JSON.stringify(args.state)).length; }
    catch (_) { return respostaErroPonte("22023", "Estado do Risco nao pode ser serializado.", 400); }
    if (tamanho > 5242880) {
      return respostaErroPonte("22023", "Estado do Risco excede 5 MiB.", 400);
    }
    let resposta;
    try {
      resposta = await ctx.clienteFiscal.rpc("save_risk_state_v1", {
        p_state: args.state,
        p_expected_revision: args.expectedRevision
      });
    } catch (_) {
      if (!fiscalAuthRiscoContextoAindaValido(ctx)) {
        return respostaErroPonte("AUTH_CONTEXT_CHANGED", "Sessao alterada durante a gravacao do Risco; resultado indeterminado.", 503);
      }
      return respostaErroPonte("RISCO_STATE_SAVE_INDETERMINATE", "A gravacao do Risco nao foi confirmada; recarregue antes de repetir.", 503);
    }
    if (!fiscalAuthRiscoContextoAindaValido(ctx)) {
      return respostaErroPonte("AUTH_CONTEXT_CHANGED", "Sessao alterada durante a gravacao do Risco; resultado indeterminado.", 503);
    }
    if (resposta && resposta.error) return resposta;
    const rows = Array.isArray(resposta && resposta.data)
      ? resposta.data
      : (resposta && resposta.data ? [resposta.data] : []);
    if (rows.length !== 1 || !ehObjetoSimples(rows[0]) ||
        !ehObjetoSimples(rows[0].state) ||
        !Number.isSafeInteger(rows[0].revision) ||
        rows[0].revision !== args.expectedRevision + 1) {
      return respostaErroPonte("RISCO_STATE_SAVE_UNCONFIRMED", "O banco nao confirmou uma unica revisao nova do estado do Risco.", 503);
    }
    return { data: rows[0], error: null };
  }

  const FISCAL_NOTAS_COMPLETAS_COLUNAS = "id,owner_id,broker_id,account_id,mode,note_number,note_sheet,trade_date,status,source,version,supersedes_id,gross_value,total_costs,total_net,irrf,irrf_day_trade,total_conference,total_purchases,total_sales,account_label_snapshot,content,content_sha256,created_at,updated_at";
  const FISCAL_TRADES_COMPLETOS_COLUNAS = "id,owner_id,note_id,line_number,client_line_id,account_id,instrument_id,executed_at,side,direction,quantity,price,gross_value,fees,irrf,modality,tax_modality,market,operational_strategy,execution_time_status,created_at,updated_at";

  async function fiscalAuthNotasListarColecao(opcoes, tabela, colunas, codigo, rotulo) {
    const ctx = fiscalAuthRiscoContexto(opcoes);
    if (ctx.error) return ctx.error;
    let resposta;
    try {
      resposta = await ctx.clienteFiscal.from(tabela)
        .select(colunas)
        .eq("owner_id", ctx.usuario.id)
        .limit(10000);
    } catch (_) {
      if (!fiscalAuthRiscoContextoAindaValido(ctx)) {
        return respostaErroPonte("AUTH_CONTEXT_CHANGED", "Sessao alterada durante a leitura de " + rotulo + ".", 503);
      }
      return respostaErroPonte(codigo + "_QUERY_FAILED", "Falha na consulta read-only de " + rotulo + ".", 503);
    }
    if (!fiscalAuthRiscoContextoAindaValido(ctx)) {
      return respostaErroPonte("AUTH_CONTEXT_CHANGED", "Sessao alterada durante a leitura de " + rotulo + ".", 503);
    }
    if (resposta && resposta.error) return resposta;
    if (!resposta || !Array.isArray(resposta.data) || resposta.data.length >= 10000) {
      return respostaErroPonte(codigo + "_INDETERMINATE", "A leitura de " + rotulo + " excedeu o limite seguro ou retornou dados ambiguos.", 503);
    }
    for (const row of resposta.data) {
      if (!ehObjetoSimples(row) || row.owner_id !== ctx.usuario.id) {
        return respostaErroPonte(codigo + "_INVALID", "Registro de " + rotulo + " sem proprietario/identidade valida.", 502);
      }
    }
    return { data: resposta.data, error: null };
  }

  async function fiscalAuthNotasListarCustosCompletos(opcoes) {
    return fiscalAuthNotasListarColecao(opcoes, "note_cost_items",
      "id,owner_id,note_id,item_key,line_number,item_kind,amount_cents,direction,read_status,tax_cost_treatment,current_review_id",
      "FISCAL_COST_ITEMS", "itens de custo");
  }

  async function fiscalAuthNotasListarRevisoesCusto(opcoes) {
    return fiscalAuthNotasListarColecao(opcoes, "note_cost_item_reviews",
      "id,owner_id,cost_item_id,tax_treatment,tax_status,documentary_reference,normative_reference,justification",
      "FISCAL_COST_REVIEWS", "revisoes fiscais de custo");
  }

  async function fiscalAuthNotasListarRateiosCusto(opcoes) {
    return fiscalAuthNotasListarColecao(opcoes, "note_cost_allocations",
      "id,owner_id,note_id,cost_item_id,trade_id,allocation_purpose,amount_cents,status,justification",
      "FISCAL_COST_ALLOCATIONS", "rateios fiscais de custo");
  }

  async function fiscalAuthNotasListarIRRF(opcoes) {
    return fiscalAuthNotasListarColecao(opcoes, "note_irrf",
      "id,owner_id,note_id,tax_modality,irrf_group_id,trade_id,read_status,withheld_value_cents,compensable_balance_cents,net_treatment,validation_status",
      "FISCAL_NOTE_IRRF", "retenções IRRF");
  }

  async function fiscalAuthNotasListarGruposIRRF(opcoes) {
    return fiscalAuthNotasListarColecao(opcoes, "note_irrf_groups",
      "id,owner_id,note_id,group_key,status",
      "FISCAL_IRRF_GROUPS", "grupos de IRRF");
  }

  async function fiscalAuthNotasListarNotasCompletas(opcoes) {
    const ctx = fiscalAuthRiscoContexto(opcoes);
    if (ctx.error) return ctx.error;
    let resposta;
    try {
      resposta = await ctx.clienteFiscal
        .from("notes")
        .select(FISCAL_NOTAS_COMPLETAS_COLUNAS)
        .eq("owner_id", ctx.usuario.id)
        .order("trade_date", { ascending: true })
        .limit(5000);
    } catch (_) {
      if (!fiscalAuthRiscoContextoAindaValido(ctx)) {
        return respostaErroPonte("AUTH_CONTEXT_CHANGED", "Sessao alterada durante a leitura das notas completas; resultado indeterminado.", 503);
      }
      return respostaErroPonte("FISCAL_NOTAS_QUERY_FAILED", "Falha na consulta read-only das notas completas.", 503);
    }
    if (!fiscalAuthRiscoContextoAindaValido(ctx)) {
      return respostaErroPonte("AUTH_CONTEXT_CHANGED", "Sessao alterada durante a leitura das notas completas; resultado indeterminado.", 503);
    }
    if (resposta && resposta.error) return resposta;
    if (!resposta || !Array.isArray(resposta.data) || resposta.data.length >= 5000) {
      return respostaErroPonte("FISCAL_NOTAS_INDETERMINATE", "A consulta de notas completas excedeu o limite seguro ou retornou dados ambiguos.", 503);
    }
    const ids = new Set();
    for (const row of resposta.data) {
      if (!ehObjetoSimples(row) || row.owner_id !== ctx.usuario.id ||
          typeof row.id !== "string" || !UUID_RE.test(row.id) ||
          !ehObjetoSimples(row.content) || ids.has(row.id)) {
        return respostaErroPonte("FISCAL_NOTAS_INVALID", "Registros remotos de notas contem owner, formato ou identidade invalidos.", 502);
      }
      ids.add(row.id);
    }
    return { data: resposta.data, error: null };
  }

  async function fiscalAuthNotasListarTradesCompletos(opcoes) {
    const ctx = fiscalAuthRiscoContexto(opcoes);
    if (ctx.error) return ctx.error;
    let resposta;
    try {
      resposta = await ctx.clienteFiscal
        .from("trades")
        .select(FISCAL_TRADES_COMPLETOS_COLUNAS)
        .eq("owner_id", ctx.usuario.id)
        .order("trade_date", { ascending: true })
        .limit(5000);
    } catch (_) {
      if (!fiscalAuthRiscoContextoAindaValido(ctx)) {
        return respostaErroPonte("AUTH_CONTEXT_CHANGED", "Sessao alterada durante a leitura completa das operacoes; resultado indeterminado.", 503);
      }
      return respostaErroPonte("FISCAL_TRADES_QUERY_FAILED", "Falha na consulta read-only das operacoes completas.", 503);
    }
    if (!fiscalAuthRiscoContextoAindaValido(ctx)) {
      return respostaErroPonte("AUTH_CONTEXT_CHANGED", "Sessao alterada durante a leitura completa das operacoes; resultado indeterminado.", 503);
    }
    if (resposta && resposta.error) return resposta;
    if (!resposta || !Array.isArray(resposta.data) || resposta.data.length >= 5000) {
      return respostaErroPonte("FISCAL_TRADES_INDETERMINATE", "A consulta de operacoes completas excedeu o limite seguro ou retornou dados ambiguos.", 503);
    }
    const ids = new Set();
    for (const row of resposta.data) {
      if (!ehObjetoSimples(row) || row.owner_id !== ctx.usuario.id ||
          typeof row.id !== "string" || !UUID_RE.test(row.id) ||
          (row.note_id !== null && row.note_id !== undefined &&
            (typeof row.note_id !== "string" || !UUID_RE.test(row.note_id))) ||
          ids.has(row.id)) {
        return respostaErroPonte("FISCAL_TRADES_INVALID", "Registros remotos de operacoes contem owner, formato ou identidade invalidos.", 502);
      }
      ids.add(row.id);
    }
    return { data: resposta.data, error: null };
  }

  /* Ponte restrita para a RPC fiscal.create_note. Nao e chamada pela
     interface nesta fase; nao expoe cliente, sessao nem tokens. */
  function ehObjetoSimples(valor) {
    return valor !== null && typeof valor === "object" && !Array.isArray(valor);
  }

  function falhaPonte(codigo, mensagem, status) {
    const e = new Error(mensagem);
    e.codigo = codigo;
    e.status = status;
    return e;
  }

  function respostaErroPonte(codigo, mensagem, status) {
    return {
      data: null,
      error: {
        code: codigo,
        message: mensagem,
        status: status === undefined ? 400 : status
      }
    };
  }

  function validarOpcoesCreateNote(opcoes, usuarioAtual) {
    if (!ehObjetoSimples(opcoes)) {
      throw falhaPonte("42501", "expectedUserId obrigatorio.", 403);
    }
    const chaves = Object.keys(opcoes).sort();
    const esperadas = CREATE_NOTE_OPTION_KEYS.slice().sort();
    if (chaves.length !== esperadas.length ||
        chaves.some(function (chave, i) { return chave !== esperadas[i]; })) {
      throw falhaPonte("42501", "Opcoes de autenticacao invalidas.", 403);
    }
    const expected = opcoes.expectedUserId;
    if (typeof expected !== "string" || expected.trim() === "") {
      throw falhaPonte("42501", "expectedUserId invalido.", 403);
    }
    if (expected !== usuarioAtual) {
      throw falhaPonte("42501", "expectedUserId diverge do usuario autenticado.", 403);
    }
    return expected;
  }

  function validarArgumentosCreateNote(args) {
    if (!ehObjetoSimples(args)) {
      throw falhaPonte("22023", "Argumentos da RPC invalidos.", 400);
    }
    const chaves = Object.keys(args).sort();
    const esperadas = CREATE_NOTE_KEYS.slice().sort();
    if (chaves.length !== esperadas.length ||
        chaves.some(function (chave, i) { return chave !== esperadas[i]; })) {
      throw falhaPonte("22023", "Argumentos da RPC contem chaves inesperadas ou ausentes.", 400);
    }
    if (typeof args.p_client_id !== "string" || !UUID_RE.test(args.p_client_id)) {
      throw falhaPonte("22023", "p_client_id invalido.", 400);
    }
    if (args.p_supersedes_id !== null &&
        (typeof args.p_supersedes_id !== "string" || !UUID_RE.test(args.p_supersedes_id))) {
      throw falhaPonte("22023", "p_supersedes_id invalido.", 400);
    }
    if (!ehObjetoSimples(args.p_content)) {
      throw falhaPonte("22023", "p_content invalido.", 400);
    }
  }

  async function fiscalAuthCreateNote(args, opcoes) {
    if (state.ready !== true) {
      return respostaErroPonte("PGRST301", "Autenticacao ainda nao inicializada.", 401);
    }
    if (state.configured !== true || !state.client) {
      return respostaErroPonte("PGRST106", "Cliente Supabase indisponivel.", 500);
    }
    if (state.busy === true) {
      return respostaErroPonte("PGRST301", "Operacao de autenticacao em andamento.", 401);
    }
    if (state.validated !== true || !state.session || !state.user || !state.user.id) {
      return respostaErroPonte("PGRST301", "Sessao nao autenticada ou nao validada.", 401);
    }

    const usuario = state.user;
    try {
      validarOpcoesCreateNote(opcoes, usuario.id);
    } catch (e) {
      return respostaErroPonte(e.codigo || "42501", e.message, e.status || 403);
    }
    try {
      validarArgumentosCreateNote(args);
    } catch (e) {
      return respostaErroPonte(e.codigo || "22023", e.message, e.status || 400);
    }

    const geracao = state.generation;
    if (!contextoAutenticacaoValido(usuario.id, geracao)) {
      return respostaErroPonte("PGRST301", "Contexto de autenticacao alterado antes da RPC.", 401);
    }
    if (typeof state.client.schema !== "function") {
      return respostaErroPonte("PGRST106", "Cliente Supabase nao oferece schema().", 500);
    }

    let clienteFiscal;
    try {
      clienteFiscal = state.client.schema("fiscal");
    } catch (e) {
      return respostaErroPonte("PGRST106", "Nao foi possivel selecionar o schema fiscal.", 500);
    }
    if (!clienteFiscal || typeof clienteFiscal.rpc !== "function") {
      return respostaErroPonte("PGRST106", "Schema fiscal indisponivel para RPC.", 500);
    }

    let resposta;
    try {
      resposta = await clienteFiscal.rpc("create_note", args);
    } catch (e) {
      if (!contextoAutenticacaoValido(usuario.id, geracao)) {
        return respostaErroPonte(
          "AUTH_CONTEXT_CHANGED",
          "Contexto de autenticacao alterado durante a RPC; resultado indeterminado.",
          503
        );
      }
      throw e;
    }

    if (!contextoAutenticacaoValido(usuario.id, geracao)) {
      return respostaErroPonte(
        "AUTH_CONTEXT_CHANGED",
        "Contexto de autenticacao alterado durante a RPC; resultado indeterminado.",
        503
      );
    }
    return resposta;
  }

  function validarTextoCatalogo(valor, campo, maximo) {
    if (typeof valor !== "string" || valor.trim() === "" || valor.length > maximo) {
      throw falhaPonte("22023", campo + " invalido.", 400);
    }
    return valor.trim();
  }

  function validarChavesCatalogo(args, esperadas, campo) {
    if (!ehObjetoSimples(args)) {
      throw falhaPonte("22023", campo + " invalido.", 400);
    }
    const chaves = Object.keys(args).sort();
    const alvo = esperadas.slice().sort();
    if (chaves.length !== alvo.length ||
        chaves.some(function (chave, i) { return chave !== alvo[i]; })) {
      throw falhaPonte("22023", campo + " contem chaves inesperadas ou ausentes.", 400);
    }
  }

  function validarBrokerIdCatalogo(valor, campo) {
    if (typeof valor !== "string" || !UUID_RE.test(valor)) {
      throw falhaPonte("22023", campo + " invalido.", 400);
    }
    return valor;
  }

  function validarUuidCatalogo(valor, campo) {
    return validarBrokerIdCatalogo(valor, campo);
  }

  function validarArgumentosBroker(args) {
    validarChavesCatalogo(args, ["name"], "Corretora");
    return { name: validarTextoCatalogo(args.name, "name", 200) };
  }

  function validarArgumentosListaContas(args) {
    validarChavesCatalogo(args, ["broker_id"], "Consulta de conta");
    return { broker_id: validarBrokerIdCatalogo(args.broker_id, "broker_id") };
  }

  function validarArgumentosConta(args) {
    validarChavesCatalogo(args, ["broker_id", "label"], "Conta");
    return {
      broker_id: validarBrokerIdCatalogo(args.broker_id, "broker_id"),
      label: validarTextoCatalogo(args.label, "label", 200)
    };
  }

  async function fiscalAuthCatalogo(opcoes, validarArgs, operacao) {
    if (state.ready !== true) {
      return respostaErroPonte("PGRST301", "Autenticacao ainda nao inicializada.", 401);
    }
    if (state.configured !== true || !state.client) {
      return respostaErroPonte("PGRST106", "Cliente Supabase indisponivel.", 500);
    }
    if (state.busy === true) {
      return respostaErroPonte("PGRST301", "Operacao de autenticacao em andamento.", 401);
    }
    if (state.validated !== true || !state.session || !state.user || !state.user.id) {
      return respostaErroPonte("PGRST301", "Sessao nao autenticada ou nao validada.", 401);
    }

    const usuario = state.user;
    try {
      validarOpcoesCreateNote(opcoes, usuario.id);
      validarArgs();
    } catch (e) {
      return respostaErroPonte(e.codigo || "22023", e.message, e.status || 400);
    }

    const geracao = state.generation;
    if (!contextoAutenticacaoValido(usuario.id, geracao)) {
      return respostaErroPonte("PGRST301", "Contexto de autenticacao alterado antes do catalogo.", 401);
    }
    if (typeof state.client.schema !== "function") {
      return respostaErroPonte("PGRST106", "Cliente Supabase nao oferece schema().", 500);
    }

    let clienteFiscal;
    try {
      clienteFiscal = state.client.schema("fiscal");
    } catch (_) {
      return respostaErroPonte("PGRST106", "Nao foi possivel selecionar o schema fiscal.", 500);
    }
    if (!clienteFiscal || typeof clienteFiscal.from !== "function") {
      return respostaErroPonte("PGRST106", "Schema fiscal indisponivel para catalogo.", 500);
    }

    let resposta;
    try {
      resposta = await operacao(clienteFiscal, usuario);
    } catch (e) {
      if (!contextoAutenticacaoValido(usuario.id, geracao)) {
        return respostaErroPonte(
          "AUTH_CONTEXT_CHANGED",
          "Contexto de autenticacao alterado durante o catalogo; resultado indeterminado.",
          503
        );
      }
      throw e;
    }

    if (!contextoAutenticacaoValido(usuario.id, geracao)) {
      return respostaErroPonte(
        "AUTH_CONTEXT_CHANGED",
        "Contexto de autenticacao alterado durante o catalogo; resultado indeterminado.",
        503
      );
    }
    return resposta;
  }

  function fiscalAuthListBrokers(opcoes) {
    return fiscalAuthCatalogo(opcoes, function () {}, function (cliente) {
      return cliente.from("brokers").select("id,name").order("name", { ascending: true });
    });
  }

  function fiscalAuthCreateBroker(args, opcoes) {
    let dados;
    return fiscalAuthCatalogo(opcoes, function () {
      dados = validarArgumentosBroker(args);
    }, function (cliente) {
      return cliente.from("brokers").insert({ name: dados.name })
        .select("id,name").single();
    });
  }

  function fiscalAuthListAccounts(args, opcoes) {
    let dados;
    return fiscalAuthCatalogo(opcoes, function () {
      dados = validarArgumentosListaContas(args);
    }, function (cliente) {
      return cliente.from("accounts").select("id,broker_id,label")
        .eq("broker_id", dados.broker_id).order("label", { ascending: true });
    });
  }

  function fiscalAuthCreateAccount(args, opcoes) {
    let dados;
    return fiscalAuthCatalogo(opcoes, function () {
      dados = validarArgumentosConta(args);
    }, async function (cliente, usuario) {
      const broker = await cliente.from("brokers").select("id")
        .eq("id", dados.broker_id).eq("owner_id", usuario.id).maybeSingle();
      if (broker && broker.error) return broker;
      if (!broker || !broker.data) {
        return respostaErroPonte(
          "42501",
          "Corretora nao encontrada para o usuario autenticado.",
          403
        );
      }
      return cliente.from("accounts").insert({
        broker_id: dados.broker_id,
        label: dados.label
      }).select("id,broker_id,label").single();
    });
  }

  function fiscalAuthListInstruments(opcoes) {
    return fiscalAuthCatalogo(opcoes, function () {}, function (cliente) {
      return cliente.from("instruments")
        .select("id,ticker,asset_category,expiry_date")
        .order("ticker", { ascending: true });
    });
  }

  function validarArgumentosCreateDayTradeNote(args) {
    validarArgumentosCreateNote(args);
    if (args.p_supersedes_id !== null) {
      throw falhaPonte("22023", "O RPC Day Trade nao aceita substituicao nesta etapa.", 400);
    }
    if (args.p_content.schema !== "fiscal-nota-v2" ||
        !ehObjetoSimples(args.p_content.header) ||
        args.p_content.header.mode !== "day_trade_futuros") {
      throw falhaPonte(
        "22023",
        "O RPC dedicado aceita somente fiscal-nota-v2 / day_trade_futuros.",
        400
      );
    }
    if (!Array.isArray(args.p_content.lines) || args.p_content.lines.length < 1) {
      throw falhaPonte("22023", "A nota Day Trade precisa conter ao menos uma linha.", 400);
    }
    const validador = (typeof window !== "undefined" && window.FiscalNotaRpc)
      || (typeof globalThis !== "undefined" && globalThis.FiscalNotaRpc);
    if (!validador || typeof validador.validarEnvelope !== "function") {
      throw falhaPonte("PGRST106", "Validador FiscalNotaRpc indisponivel.", 500);
    }
    try {
      validador.validarEnvelope(args);
    } catch (e) {
      throw falhaPonte("22023", "Envelope Day Trade invalido: " + (e.message || "erro"), 400);
    }
  }

  async function fiscalAuthCreateDayTradeNote(args, opcoes) {
    if (state.ready !== true) {
      return respostaErroPonte("PGRST301", "Autenticacao ainda nao inicializada.", 401);
    }
    if (state.configured !== true || !state.client) {
      return respostaErroPonte("PGRST106", "Cliente Supabase indisponivel.", 500);
    }
    if (state.busy === true) {
      return respostaErroPonte("PGRST301", "Operacao de autenticacao em andamento.", 401);
    }
    if (state.validated !== true || !state.session || !state.user || !state.user.id) {
      return respostaErroPonte("PGRST301", "Sessao nao autenticada ou nao validada.", 401);
    }

    const usuario = state.user;
    try {
      validarOpcoesCreateNote(opcoes, usuario.id);
      validarArgumentosCreateDayTradeNote(args);
    } catch (e) {
      return respostaErroPonte(e.codigo || "22023", e.message, e.status || 400);
    }

    const geracao = state.generation;
    if (!contextoAutenticacaoValido(usuario.id, geracao)) {
      return respostaErroPonte("PGRST301", "Contexto de autenticacao alterado antes da RPC Day Trade.", 401);
    }
    if (typeof state.client.schema !== "function") {
      return respostaErroPonte("PGRST106", "Cliente Supabase nao oferece schema().", 500);
    }

    let clienteFiscal;
    try {
      clienteFiscal = state.client.schema("fiscal");
    } catch (_) {
      return respostaErroPonte("PGRST106", "Nao foi possivel selecionar o schema fiscal.", 500);
    }
    if (!clienteFiscal || typeof clienteFiscal.rpc !== "function") {
      return respostaErroPonte("PGRST106", "Schema fiscal indisponivel para RPC Day Trade.", 500);
    }

    let resposta;
    try {
      resposta = await clienteFiscal.rpc("create_daytrade_note", args);
    } catch (e) {
      if (!contextoAutenticacaoValido(usuario.id, geracao)) {
        return respostaErroPonte(
          "AUTH_CONTEXT_CHANGED",
          "Contexto de autenticacao alterado durante a RPC Day Trade; resultado indeterminado.",
          503
        );
      }
      throw e;
    }

    if (!contextoAutenticacaoValido(usuario.id, geracao)) {
      return respostaErroPonte(
        "AUTH_CONTEXT_CHANGED",
        "Contexto de autenticacao alterado durante a RPC Day Trade; resultado indeterminado.",
        503
      );
    }
    return resposta;
  }

  function validarArgumentosCreateDayTradePdfNote(args) {
    if (!ehObjetoSimples(args)) {
      throw falhaPonte("22023", "Argumentos da RPC PDF Day Trade invalidos.", 400);
    }
    const chaves = Object.keys(args).sort();
    const esperadas = ["p_client_id", "p_content", "p_supersedes_id", "p_source_import_id"].sort();
    if (chaves.length !== esperadas.length ||
        chaves.some(function (chave, i) { return chave !== esperadas[i]; })) {
      throw falhaPonte("22023", "Argumentos da RPC PDF Day Trade contem chaves inesperadas ou ausentes.", 400);
    }
    if (typeof args.p_source_import_id !== "string" || !UUID_RE.test(args.p_source_import_id)) {
      throw falhaPonte("22023", "p_source_import_id invalido.", 400);
    }
    validarArgumentosCreateDayTradeNote({
      p_client_id: args.p_client_id,
      p_content: args.p_content,
      p_supersedes_id: args.p_supersedes_id
    });
  }

  async function fiscalAuthCreateDayTradePdfNote(args, opcoes) {
    if (state.ready !== true || state.configured !== true || !state.client) {
      return respostaErroPonte("PGRST301", "Sessao autenticada e validada obrigatoria.", 401);
    }
    if (state.busy === true || state.validated !== true || !state.session || !state.user || !state.user.id) {
      return respostaErroPonte("PGRST301", "Sessao autenticada e validada obrigatoria.", 401);
    }
    const usuario = state.user;
    try {
      validarOpcoesCreateNote(opcoes, usuario.id);
      validarArgumentosCreateDayTradePdfNote(args);
    } catch (e) {
      return respostaErroPonte(e.codigo || "22023", e.message, e.status || 400);
    }
    const geracao = state.generation;
    if (!contextoAutenticacaoValido(usuario.id, geracao)) {
      return respostaErroPonte("PGRST301", "Contexto autenticado alterado antes da RPC PDF Day Trade.", 401);
    }
    if (typeof state.client.schema !== "function") {
      return respostaErroPonte("PGRST106", "Cliente Supabase nao oferece schema().", 500);
    }
    let clienteFiscal;
    try {
      clienteFiscal = state.client.schema("fiscal");
    } catch (_) {
      return respostaErroPonte("PGRST106", "Nao foi possivel selecionar o schema fiscal.", 500);
    }
    if (!clienteFiscal || typeof clienteFiscal.rpc !== "function") {
      return respostaErroPonte("PGRST106", "Schema fiscal indisponivel para RPC PDF Day Trade.", 500);
    }
    let resposta;
    try {
      resposta = await clienteFiscal.rpc("create_daytrade_note_pdf", args);
    } catch (e) {
      if (!contextoAutenticacaoValido(usuario.id, geracao)) {
        return respostaErroPonte("AUTH_CONTEXT_CHANGED", "Contexto de autenticacao alterado durante a RPC PDF Day Trade; resultado indeterminado.", 503);
      }
      throw e;
    }
    if (!contextoAutenticacaoValido(usuario.id, geracao)) {
      return respostaErroPonte("AUTH_CONTEXT_CHANGED", "Contexto de autenticacao alterado durante a RPC PDF Day Trade; resultado indeterminado.", 503);
    }
    return resposta;
  }

  function validarRegistroPdfDayTrade(args) {
    if (!ehObjetoSimples(args)) throw falhaPonte("22023", "Registro PDF Day Trade invalido.", 400);
    const chaves = Object.keys(args).sort();
    const esperadas = ["documentId", "importId", "file", "filename", "tradeDate", "noteNumber", "report"].sort();
    if (chaves.length !== esperadas.length || chaves.some(function (k, i) { return k !== esperadas[i]; })) {
      throw falhaPonte("22023", "Registro PDF Day Trade contem chaves inesperadas ou ausentes.", 400);
    }
    if (typeof args.documentId !== "string" || !UUID_RE.test(args.documentId) ||
        typeof args.importId !== "string" || !UUID_RE.test(args.importId)) {
      throw falhaPonte("22023", "IDs de documento/importacao invalidos.", 400);
    }
    const file = args.file;
    if (!file || typeof file.size !== "number" || file.size < 1 || file.size > 52428800 ||
        typeof file.arrayBuffer !== "function") {
      throw falhaPonte("22023", "Arquivo deve ser PDF de 1 byte a 50 MiB.", 400);
    }
    if (typeof args.filename !== "string" || !args.filename.trim() || args.filename.length > 255 ||
        /[\\/\u0000-\u001f]/.test(args.filename) || (file.name && file.name !== args.filename)) {
      throw falhaPonte("22023", "Nome original do PDF invalido.", 400);
    }
    if (typeof args.tradeDate !== "string" || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(args.tradeDate) ||
        Number.isNaN(Date.parse(args.tradeDate + "T00:00:00Z"))) {
      throw falhaPonte("22023", "Data da nota PDF invalida.", 400);
    }
    if (typeof args.noteNumber !== "string" || !/^[A-Za-z0-9./-]{1,32}$/.test(args.noteNumber)) {
      throw falhaPonte("22023", "Numero da nota PDF invalido.", 400);
    }
    if (!ehObjetoSimples(args.report) ||
        Object.keys(args.report).sort().join("|") !== ["mode", "note_number", "trade_date", "user_reviewed"].sort().join("|") ||
        args.report.mode !== "day_trade_futuros" ||
        args.report.note_number !== args.noteNumber ||
        args.report.trade_date !== args.tradeDate ||
        args.report.user_reviewed !== true) {
      throw falhaPonte("22023", "Relatorio de revisao PDF Day Trade invalido.", 400);
    }
    return true;
  }

  async function fiscalAuthRegistrarPdfDayTrade(args, opcoes) {
    if (state.ready !== true || state.configured !== true || !state.client ||
        state.busy === true || state.validated !== true || !state.session || !state.user || !state.user.id) {
      return respostaErroPonte("PGRST301", "Sessao autenticada e validada obrigatoria.", 401);
    }
    const usuario = state.user;
    try {
      validarOpcoesCreateNote(opcoes, usuario.id);
      validarRegistroPdfDayTrade(args);
    } catch (e) {
      return respostaErroPonte(e.codigo || "22023", e.message, e.status || 400);
    }
    const geracao = state.generation;
    if (!contextoAutenticacaoValido(usuario.id, geracao)) {
      return respostaErroPonte("PGRST301", "Contexto autenticado alterado antes do upload.", 401);
    }
    if (!window.crypto || !window.crypto.subtle || typeof window.crypto.randomUUID !== "function") {
      return respostaErroPonte("CRYPTO_INDISPONIVEL", "Web Crypto indisponivel; upload bloqueado.", 500);
    }

    let hash;
    let arquivoPdfUpload;
    try {
      const buffer = await args.file.arrayBuffer();
      if (buffer.byteLength !== args.file.size) throw new Error("Tamanho alterado");
      const magic = new Uint8Array(buffer);
      if (magic.length < 5 || magic[0] !== 37 || magic[1] !== 80 || magic[2] !== 68 || magic[3] !== 70 || magic[4] !== 45) {
        throw new Error("Assinatura PDF invalida");
      }
      // O File original pode carregar application/octet-stream no Linux.
      // Recria o arquivo a partir dos mesmos bytes, fixando o MIME validado.
      if (typeof File === "function") {
        arquivoPdfUpload = new File([buffer], args.filename, { type: "application/pdf" });
      } else if (typeof Blob === "function") {
        arquivoPdfUpload = new Blob([buffer], { type: "application/pdf" });
      } else {
        throw new Error("API File/Blob indisponivel");
      }
      if (arquivoPdfUpload.type !== "application/pdf" || arquivoPdfUpload.size !== args.file.size) {
        throw new Error("Nao foi possivel normalizar o MIME e tamanho do PDF");
      }
      const digest = await window.crypto.subtle.digest("SHA-256", new Uint8Array(buffer));
      hash = Array.from(new Uint8Array(digest)).map(function (b) { return b.toString(16).padStart(2, "0"); }).join("");
    } catch (_) {
      return respostaErroPonte("PDF_HASH_FAILED", "Nao foi possivel validar o PDF, preparar o arquivo application/pdf e calcular SHA-256.", 400);
    }
    if (!contextoAutenticacaoValido(usuario.id, geracao)) {
      return respostaErroPonte("AUTH_CONTEXT_CHANGED", "Sessao mudou durante a leitura do PDF.", 503);
    }

    const safeName = args.filename.normalize("NFKC").replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 180) || "nota.pdf";
    const storagePath = usuario.id + "/" + args.documentId + "/" + safeName;
    let upload;
    let erroUpload = null;
    try {
      upload = await state.client.storage.from("fiscal-documents").upload(storagePath, arquivoPdfUpload, {
        contentType: "application/pdf",
        upsert: false,
        cacheControl: "3600"
      });
    } catch (e) {
      erroUpload = e;
    }
    if (!erroUpload && upload && upload.error) erroUpload = upload.error;
    if (erroUpload) {
      const statusUpload = Number(erroUpload.statusCode || erroUpload.status || (upload && upload.status) || 0);
      const codigoUpload = String(erroUpload.code || erroUpload.errorCode || erroUpload.error || "").toLowerCase();
      const mensagemUpload = String(erroUpload.message || "Falha sem detalhe retornado pelo Storage.");
      const erroMime = statusUpload === 415 ||
        codigoUpload === "invalidmimetype" || codigoUpload === "invalid_mime_type" ||
        /invalid_mime_type|mime type .* not supported/i.test(mensagemUpload);
      // 409/Asset Already Exists pode representar um upload anterior cuja
      // resposta se perdeu: a RPC abaixo faz a reconciliacao idempotente.
      // Falhas 4xx deterministicas e MIME recusado abortam antes da RPC.
      if (erroMime || (statusUpload >= 400 && statusUpload < 500 && statusUpload !== 409)) {
        return respostaErroPonte(
          "PDF_UPLOAD_REJECTED",
          "O Supabase Storage recusou o PDF; a proveniencia e a nota nao foram registradas. " + mensagemUpload,
          statusUpload >= 400 && statusUpload <= 599 ? statusUpload : 400
        );
      }
    } else if (!upload || !upload.data ||
        (upload.data.path !== storagePath && upload.data.fullPath !== "fiscal-documents/" + storagePath)) {
      return respostaErroPonte(
        "PDF_UPLOAD_UNCONFIRMED",
        "O Storage nao confirmou o caminho do PDF; a RPC de proveniencia nao foi iniciada.",
        503
      );
    }
    // Em caso de 409 ou erro de transporte/5xx, a RPC so prossegue para
    // reconciliar um upload possivelmente concluido; o banco confirma a
    // existencia, o MIME e a correspondencia do objeto antes de registrar.
    if (!contextoAutenticacaoValido(usuario.id, geracao)) {
      try { await state.client.storage.from("fiscal-documents").remove([storagePath]); } catch (_) {}
      return respostaErroPonte("AUTH_CONTEXT_CHANGED", "Sessao mudou durante o upload; objeto removido quando possivel.", 503);
    }

    let resposta;
    try {
      resposta = await state.client.schema("fiscal").rpc("register_daytrade_pdf_import_v1", {
        p_document_id: args.documentId,
        p_import_id: args.importId,
        p_original_filename: args.filename,
        p_storage_path: storagePath,
        p_sha256: hash,
        p_byte_size: args.file.size,
        p_mime_type: "application/pdf",
        p_period_start: args.tradeDate,
        p_period_end: args.tradeDate,
        p_report: args.report
      });
    } catch (e) {
      return {
        data: null,
        error: { code: "PDF_REGISTER_INDETERMINATE", message: e.message || "Registro PDF sem confirmacao." },
        indeterminate: true,
        reconciliation: { document_id: args.documentId, import_id: args.importId, storage_path: storagePath, sha256: hash }
      };
    }
    if (!resposta || !resposta.data && !resposta.error) {
      return {
        data: null,
        error: { code: "PDF_REGISTER_INDETERMINATE", message: "Resposta ausente ao registrar proveniencia; o registro pode ter sido concluido." },
        indeterminate: true,
        reconciliation: { document_id: args.documentId, import_id: args.importId, storage_path: storagePath, sha256: hash }
      };
    }
    if (resposta.error) {
      const httpStatus = Number(resposta.status || resposta.error.status || 0);
      if (httpStatus >= 400 && httpStatus < 500) {
        try { await state.client.storage.from("fiscal-documents").remove([storagePath]); } catch (_) {}
        return resposta;
      }
      return {
        data: null,
        error: { code: "PDF_REGISTER_INDETERMINATE", message: "Registro de proveniencia sem confirmacao; reconcilie antes de repetir." },
        indeterminate: true,
        reconciliation: { document_id: args.documentId, import_id: args.importId, storage_path: storagePath, sha256: hash }
      };
    }
    if (!contextoAutenticacaoValido(usuario.id, geracao)) {
      return respostaErroPonte("AUTH_CONTEXT_CHANGED", "Registro PDF pode ter sido concluido, mas a sessao mudou; reconcilie antes de repetir.", 503);
    }
    const registro = resposta.data;
    if (!ehObjetoSimples(registro) || !["created", "replayed"].includes(registro.status) ||
        typeof registro.document_id !== "string" || !UUID_RE.test(registro.document_id) ||
        typeof registro.import_id !== "string" || !UUID_RE.test(registro.import_id) ||
        typeof registro.storage_path !== "string" || !registro.storage_path.startsWith(usuario.id + "/")) {
      return {
        data: null,
        error: { code: "PDF_REGISTER_INDETERMINATE", message: "Resposta de registro PDF fora do contrato; reconcilie antes de repetir." },
        indeterminate: true,
        reconciliation: { document_id: args.documentId, import_id: args.importId, storage_path: storagePath, sha256: hash }
      };
    }
    if (registro.storage_path !== storagePath) {
      try { await state.client.storage.from("fiscal-documents").remove([storagePath]); } catch (_) {}
    }
    return {
      data: {
        status: registro.status,
        document_id: registro.document_id,
        import_id: registro.import_id,
        storage_path: registro.storage_path,
        sha256: hash,
        byte_size: args.file.size
      },
      error: null
    };
  }

  function obterValidadorV3() {
    try {
      const api = (typeof window !== "undefined" && window.FiscalNotaV3)
        || (typeof globalThis !== "undefined" && globalThis.FiscalNotaV3);
      return api && typeof api.validarPayload === "function" ? api : null;
    } catch (_) {
      return null;
    }
  }

  function obterComponentesV3() {
    try {
      const api = (typeof window !== "undefined" && window.FiscalComponentes)
        || (typeof globalThis !== "undefined" && globalThis.FiscalComponentes);
      return api && typeof api.contarComponentes === "function" ? api : null;
    } catch (_) {
      return null;
    }
  }

  function validarArgumentosCreateNoteV3(args) {
    if (!ehObjetoSimples(args)) {
      throw falhaPonte("22023", "Argumentos da RPC v3 invalidos.", 400);
    }
    validarChavesCatalogo(args, CREATE_NOTE_V3_KEYS, "Argumentos da RPC v3");    validarUuidCatalogo(args.p_client_id, "p_client_id");
    if (args.p_supersedes_id !== null) {
      validarUuidCatalogo(args.p_supersedes_id, "p_supersedes_id");
    }
    if (!ehObjetoSimples(args.p_content)) {
      throw falhaPonte("22023", "p_content v3 invalido.", 400);
    }
    for (const chave of [
      "p_costs", "p_irrf", "p_irrf_groups", "p_documents",
      "p_position_groups", "p_custody_transfers", "p_allocations"
    ]) {
      if (!Array.isArray(args[chave])) {
        throw falhaPonte("22023", chave + " deve ser array.", 400);
      }
    }
    if (args.p_correction_reason !== null &&
        typeof args.p_correction_reason !== "string") {
      throw falhaPonte("22023", "p_correction_reason invalido.", 400);
    }
    const validador = obterValidadorV3();
    if (!validador) {
      throw falhaPonte("PGRST106", "Validador FiscalNotaV3 indisponivel.", 500);
    }
    try {
      validador.validarPayload(args);
    } catch (e) {
      throw falhaPonte("22023", "Payload v3 invalido: " + (e.message || "erro"), 400);
    }
    const contador = obterComponentesV3();
    if (!contador) {
      throw falhaPonte("PGRST106", "Contador de componentes v3 indisponivel.", 500);
    }
    let contagem;
    try {
      contagem = contador.contarComponentes(args);
    } catch (e) {
      throw falhaPonte("22023", "Componentes v3 invalidos: " + (e.message || "erro"), 400);
    }
    if (contagem.excedeu) {
      throw falhaPonte(
        "22023",
        "Nota excede o limite de " + contador.MAX_COMPONENTES_POR_NOTA +
          " componentes (" + contagem.total + ").",
        400
      );
    }
    return contagem;
  }

  function validarArgumentosConsultaReconciliacao(args) {
    if (!ehObjetoSimples(args)) {
      throw falhaPonte("22023", "Argumentos da consulta de reconciliacao invalidos.", 400);
    }
    const chaves = Object.keys(args).sort();
    const esperadas = ["clientId", "expectedUserId"].sort();
    if (chaves.length !== esperadas.length ||
        chaves.some(function (chave, i) { return chave !== esperadas[i]; })) {
      throw falhaPonte(
        "22023",
        "Consulta de reconciliacao contem chaves inesperadas ou ausentes.",
        400
      );
    }
    validarUuidCatalogo(args.clientId, "clientId");
    validarUuidCatalogo(args.expectedUserId, "expectedUserId");
    return { clientId: args.clientId, expectedUserId: args.expectedUserId };
  }

  async function fiscalAuthConsultarNotaPorClientId(args, opcoes) {
    if (state.ready !== true) {
      return respostaErroPonte("PGRST301", "Autenticacao ainda nao inicializada.", 401);
    }
    if (state.configured !== true || !state.client) {
      return respostaErroPonte("PGRST106", "Cliente Supabase indisponivel.", 500);
    }
    if (state.busy === true) {
      return respostaErroPonte("PGRST301", "Operacao de autenticacao em andamento.", 401);
    }
    if (state.validated !== true || !state.session || !state.user || !state.user.id) {
      return respostaErroPonte("PGRST301", "Sessao nao autenticada ou nao validada.", 401);
    }

    const usuario = state.user;
    const opcoesEfetivas = opcoes === undefined
      ? { expectedUserId: args && args.expectedUserId }
      : opcoes;
    try {
      validarOpcoesCreateNote(opcoesEfetivas, usuario.id);
    } catch (e) {
      return respostaErroPonte(e.codigo || "42501", e.message, e.status || 403);
    }

    let dados;
    try {
      dados = validarArgumentosConsultaReconciliacao(args);
    } catch (e) {
      return respostaErroPonte(e.codigo || "22023", e.message, e.status || 400);
    }
    if (dados.expectedUserId !== usuario.id) {
      return respostaErroPonte(
        "42501",
        "expectedUserId diverge do usuario autenticado.",
        403
      );
    }

    const geracao = state.generation;
    if (!contextoAutenticacaoValido(usuario.id, geracao)) {
      return respostaErroPonte(
        "PGRST301",
        "Contexto de autenticacao alterado antes da consulta de reconciliacao.",
        401
      );
    }
    if (typeof state.client.schema !== "function") {
      return respostaErroPonte("PGRST106", "Cliente Supabase nao oferece schema().", 500);
    }

    let clienteFiscal;
    try {
      clienteFiscal = state.client.schema("fiscal");
    } catch (e) {
      return respostaErroPonte("PGRST106", "Nao foi possivel selecionar o schema fiscal.", 500);
    }
    if (!clienteFiscal || typeof clienteFiscal.from !== "function") {
      return respostaErroPonte(
        "PGRST106",
        "Schema fiscal indisponivel para consulta de reconciliacao.",
        500
      );
    }

    let resposta;
    try {
      let consulta = clienteFiscal
        .from("notes")
        .select(
          "id,client_id,owner_id,content_sha256,components_sha256," +
          "components_payload_sha256,version,status,supersedes_id,note_lineage_id"
        )
        .eq("client_id", dados.clientId)
        .eq("owner_id", usuario.id);
      if (consulta && typeof consulta.limit === "function") {
        consulta = consulta.limit(2);
      }
      resposta = await consulta;
    } catch (e) {
      if (!contextoAutenticacaoValido(usuario.id, geracao)) {
        return respostaErroPonte(
          "AUTH_CONTEXT_CHANGED",
          "Contexto de autenticacao alterado durante a consulta de reconciliacao; resultado indeterminado.",
          503
        );
      }
      return respostaErroPonte(
        "CONSULTA_FALHOU",
        "Falha na consulta read-only de reconciliacao.",
        503
      );
    }

    if (!contextoAutenticacaoValido(usuario.id, geracao)) {
      return respostaErroPonte(
        "AUTH_CONTEXT_CHANGED",
        "Contexto de autenticacao alterado durante a consulta de reconciliacao; resultado indeterminado.",
        503
      );
    }
    if (resposta && resposta.error) {
      return resposta;
    }
    if (!resposta || !Array.isArray(resposta.data)) {
      return respostaErroPonte(
        "CONSULTA_INDETERMINADA",
        "Resposta ambigua ou nula da consulta read-only; nao tratar como inexistencia.",
        503
      );
    }
    return { data: resposta.data, error: null };
  }

  async function fiscalAuthListarNotasEnviadas(opcoes) {
    if (state.ready !== true) {
      return respostaErroPonte("PGRST301", "Autenticacao ainda nao inicializada.", 401);
    }
    if (state.configured !== true || !state.client) {
      return respostaErroPonte("PGRST106", "Cliente Supabase indisponivel.", 500);
    }
    if (state.busy === true) {
      return respostaErroPonte("PGRST301", "Operacao de autenticacao em andamento.", 401);
    }
    if (state.validated !== true || !state.session || !state.user || !state.user.id) {
      return respostaErroPonte("PGRST301", "Sessao nao autenticada ou nao validada.", 401);
    }

    const usuario = state.user;
    try {
      validarOpcoesCreateNote(opcoes, usuario.id);
    } catch (e) {
      return respostaErroPonte(e.codigo || "42501", e.message, e.status || 403);
    }

    const geracao = state.generation;
    if (!contextoAutenticacaoValido(usuario.id, geracao)) {
      return respostaErroPonte("PGRST301", "Contexto autenticado alterado antes da listagem.", 401);
    }
    if (typeof state.client.schema !== "function") {
      return respostaErroPonte("PGRST106", "Cliente Supabase nao oferece schema().", 500);
    }

    let clienteFiscal;
    try {
      clienteFiscal = state.client.schema("fiscal");
    } catch (_) {
      return respostaErroPonte("PGRST106", "Nao foi possivel selecionar o schema fiscal.", 500);
    }
    if (!clienteFiscal || typeof clienteFiscal.from !== "function") {
      return respostaErroPonte("PGRST106", "Schema fiscal indisponivel para consulta.", 500);
    }

    let resposta;
    try {
      const consulta = clienteFiscal
        .from("notes")
        .select("note_number,created_at")
        .eq("owner_id", usuario.id)
        .order("created_at", { ascending: false })
        .limit(1000);
      resposta = await consulta;
    } catch (_) {
      if (!contextoAutenticacaoValido(usuario.id, geracao)) {
        return respostaErroPonte(
          "AUTH_CONTEXT_CHANGED",
          "Contexto de autenticacao alterado durante a listagem.",
          503
        );
      }
      return respostaErroPonte("CONSULTA_FALHOU", "Falha na consulta read-only das notas enviadas.", 503);
    }

    if (!contextoAutenticacaoValido(usuario.id, geracao)) {
      return respostaErroPonte(
        "AUTH_CONTEXT_CHANGED",
        "Contexto de autenticacao alterado durante a listagem.",
        503
      );
    }
    if (resposta && resposta.error) return resposta;
    if (!resposta || !Array.isArray(resposta.data)) {
      return respostaErroPonte(
        "CONSULTA_INDETERMINADA",
        "Resposta ambigua ou nula da listagem; nao tratar como ausencia de notas.",
        503
      );
    }

    const numeros = [];
    const vistos = new Set();
    for (const linha of resposta.data) {
      if (!ehObjetoSimples(linha) ||
          typeof linha.note_number !== "string" ||
          linha.note_number.trim() === "" ||
          linha.note_number.length > 100) {
        return respostaErroPonte(
          "RESPOSTA_INVALIDA",
          "A listagem retornou numero de nota invalido.",
          502
        );
      }
      const numero = linha.note_number.trim();
      if (!vistos.has(numero)) {
        vistos.add(numero);
        numeros.push(numero);
      }
    }
    return { data: numeros, error: null };
  }

  async function fiscalAuthCreateNoteV3(args, opcoes) {
    if (state.ready !== true) {
      return respostaErroPonte("PGRST301", "Autenticacao ainda nao inicializada.", 401);
    }
    if (state.configured !== true || !state.client) {
      return respostaErroPonte("PGRST106", "Cliente Supabase indisponivel.", 500);
    }
    if (state.busy === true) {
      return respostaErroPonte("PGRST301", "Operacao de autenticacao em andamento.", 401);
    }
    if (state.validated !== true || !state.session || !state.user || !state.user.id) {
      return respostaErroPonte("PGRST301", "Sessao nao autenticada ou nao validada.", 401);
    }

    const usuario = state.user;
    try {
      validarOpcoesCreateNote(opcoes, usuario.id);
    } catch (e) {
      return respostaErroPonte(e.codigo || "42501", e.message, e.status || 403);
    }
    try {
      validarArgumentosCreateNoteV3(args);
    } catch (e) {
      return respostaErroPonte(e.codigo || "22023", e.message, e.status || 400);
    }

    const geracao = state.generation;
    if (!contextoAutenticacaoValido(usuario.id, geracao)) {
      return respostaErroPonte("PGRST301", "Contexto de autenticacao alterado antes da RPC v3.", 401);
    }
    if (typeof state.client.schema !== "function") {
      return respostaErroPonte("PGRST106", "Cliente Supabase nao oferece schema().", 500);
    }

    let clienteFiscal;
    try {
      clienteFiscal = state.client.schema("fiscal");
    } catch (e) {
      return respostaErroPonte("PGRST106", "Nao foi possivel selecionar o schema fiscal.", 500);
    }
    if (!clienteFiscal || typeof clienteFiscal.rpc !== "function") {
      return respostaErroPonte("PGRST106", "Schema fiscal indisponivel para RPC v3.", 500);
    }

    let resposta;
    try {
      resposta = await clienteFiscal.rpc("create_note_v3", args);
    } catch (e) {
      if (!contextoAutenticacaoValido(usuario.id, geracao)) {
        return respostaErroPonte(
          "AUTH_CONTEXT_CHANGED",
          "Contexto de autenticacao alterado durante a RPC v3; resultado indeterminado.",
          503
        );
      }
      throw e;
    }

    if (!contextoAutenticacaoValido(usuario.id, geracao)) {
      return respostaErroPonte(
        "AUTH_CONTEXT_CHANGED",
        "Contexto de autenticacao alterado durante a RPC v3; resultado indeterminado.",
        503
      );
    }
    return resposta;
  }

  function validarRegistroPdfClear(args, usuarioAtual) {
    if (!ehObjetoSimples(args)) throw falhaPonte("22023", "Registro PDF invalido.", 400);
    const chaves = Object.keys(args).sort();
    const esperadas = ["expectedUserId","documentId","importId","file","filename","periodStart","periodEnd","parser","parserVersion","report","rows"].sort();
    if (chaves.length !== esperadas.length || chaves.some(function(k,i){return k!==esperadas[i];})) throw falhaPonte("22023","Registro PDF contem chaves inesperadas ou ausentes.",400);
    if (args.expectedUserId !== usuarioAtual) throw falhaPonte("42501","expectedUserId diverge do usuario autenticado.",403);
    if(typeof args.documentId!=="string"||!UUID_RE.test(args.documentId)||typeof args.importId!=="string"||!UUID_RE.test(args.importId)) throw falhaPonte("22023","IDs de documento/importacao invalidos.",400);
    const file=args.file;
    if(!file||typeof file.size!=="number"||file.size<1||file.size>52428800||typeof file.arrayBuffer!=="function") throw falhaPonte("22023","Arquivo deve ser PDF de 1 byte a 50 MiB.",400);
    if(typeof args.filename!=="string"||!args.filename.trim()||args.filename.length>255||/[\\/\u0000-\u001f]/.test(args.filename)) throw falhaPonte("22023","Nome original do PDF invalido.",400);
    if(args.parser!=="clear_avista_v1"||args.parserVersion!=="1.0.1") throw falhaPonte("22023","Parser Clear A Vista nao suportado.",400);
    if(!Array.isArray(args.rows)||args.rows.length!==12||!ehObjetoSimples(args.report)) throw falhaPonte("22023","Manifesto Clear deve conter 12 linhas e relatorio.",400);
    if((args.periodStart!==null&&!/^\d{4}-\d{2}-\d{2}$/.test(args.periodStart))||(args.periodEnd!==null&&!/^\d{4}-\d{2}-\d{2}$/.test(args.periodEnd))) throw falhaPonte("22023","Periodo documental invalido.",400);
    const ids=new Set(); let custos=0; let irrf=0;
    args.rows.forEach(function(row,i){
      const keys=ehObjetoSimples(row)?Object.keys(row).sort().join("|"):"";
      if(!ehObjetoSimples(row)||keys!==["id","row_number","row_kind","raw","normalized","source_page","source_line"].sort().join("|")||typeof row.id!=="string"||!UUID_RE.test(row.id)||ids.has(row.id)||row.row_number!==i+1||!["custo","irrf"].includes(row.row_kind)||!ehObjetoSimples(row.raw)||!ehObjetoSimples(row.normalized)||(row.source_page!==null&&(!Number.isSafeInteger(row.source_page)||row.source_page<1))||(row.source_line!==null&&(!Number.isSafeInteger(row.source_line)||row.source_line<1))) throw falhaPonte("22023","Linha de proveniencia invalida na posicao "+(i+1)+".",400);
      ids.add(row.id);
      if(row.row_kind==="custo"){custos++;if(typeof row.normalized.component_key!=="string"||!row.normalized.component_key.startsWith("cost:")||!Number.isSafeInteger(row.normalized.amount_cents)||row.normalized.amount_cents<0||![null,"D","C"].includes(row.normalized.direction))throw falhaPonte("22023","Snapshot normalizado de custo invalido.",400);}
      else{irrf++;if(row.normalized.component_key!=="irrf:irrf_operacoes"||!Number.isSafeInteger(row.normalized.withheld_value_cents)||row.normalized.withheld_value_cents<0||!["comum","day_trade"].includes(row.normalized.tax_modality)||row.normalized.net_treatment!=="separado")throw falhaPonte("22023","Snapshot normalizado de IRRF invalido.",400);}
    });
    if(custos!==11||irrf!==1)throw falhaPonte("22023","Manifesto exige 11 taxas e 1 linha IRRF.",400);
  }

  async function fiscalAuthLocalizarPdfClear(args, opcoes) {
    if (state.ready !== true || state.configured !== true || !state.client ||
        state.busy === true || state.validated !== true || !state.session || !state.user || !state.user.id) {
      return respostaErroPonte("PGRST301", "Sessao autenticada e validada obrigatoria.", 401);
    }
    const usuario = state.user;
    const file = args && args.file;
    try {
      validarOpcoesCreateNote(opcoes, usuario.id);
      if (!ehObjetoSimples(args) ||
          Object.keys(args).sort().join("|") !== ["expectedUserId", "file", "tradeDate"].sort().join("|") ||
          args.expectedUserId !== usuario.id ||
          typeof args.tradeDate !== "string" ||
          !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(args.tradeDate) ||
          Number.isNaN(Date.parse(args.tradeDate + "T00:00:00Z")) ||
          new Date(args.tradeDate + "T00:00:00Z").toISOString().slice(0, 10) !== args.tradeDate) {
        throw falhaPonte("22023", "Consulta de proveniencia PDF Clear invalida.", 400);
      }

      if (!file || !Number.isSafeInteger(file.size) || file.size < 1 || file.size > 52428800 ||
          typeof file.arrayBuffer !== "function") {
        throw falhaPonte("22023", "Arquivo deve ser PDF de 1 byte a 50 MiB.", 400);
      }
    } catch (e) {
      return respostaErroPonte(e.codigo || "22023", e.message, e.status || 400);
    }

    const geracao = state.generation;
    if (!contextoAutenticacaoValido(usuario.id, geracao)) {
      return respostaErroPonte("AUTH_CONTEXT_CHANGED", "Contexto autenticado alterado antes da consulta PDF.", 401);
    }
    if (!window.crypto || !window.crypto.subtle) {
      return respostaErroPonte("CRYPTO_INDISPONIVEL", "Web Crypto indisponivel para localizar a proveniencia PDF.", 500);
    }

    let hash;
    try {
      const buffer = await file.arrayBuffer();
      if (buffer.byteLength !== file.size) throw new Error("Tamanho do arquivo alterado.");
      const magic = new Uint8Array(buffer);
      if (magic.length < 5 || magic[0] !== 37 || magic[1] !== 80 ||
          magic[2] !== 68 || magic[3] !== 70 || magic[4] !== 45) {
        throw new Error("Assinatura PDF invalida.");
      }
      const digest = await window.crypto.subtle.digest("SHA-256", new Uint8Array(buffer));
      hash = Array.from(new Uint8Array(digest)).map(function (b) {
        return b.toString(16).padStart(2, "0");
      }).join("");
    } catch (_) {
      return respostaErroPonte("PDF_HASH_FAILED", "Nao foi possivel validar e calcular SHA-256 do PDF.", 400);
    }
    if (!contextoAutenticacaoValido(usuario.id, geracao)) {
      return respostaErroPonte("AUTH_CONTEXT_CHANGED", "Sessao mudou durante a leitura do PDF.", 503);
    }

    let clienteFiscal;
    try {
      clienteFiscal = state.client.schema("fiscal");
    } catch (_) {
      return respostaErroPonte("PGRST106", "Nao foi possivel selecionar o schema fiscal.", 500);
    }
    if (!clienteFiscal || typeof clienteFiscal.from !== "function") {
      return respostaErroPonte("PGRST106", "Schema fiscal indisponivel para consulta PDF.", 500);
    }

    let documentos;
    try {
      documentos = await clienteFiscal.from("documents")
        .select("id,owner_id,kind,original_filename,storage_path,sha256,byte_size,mime_type,period_start,period_end,status")
        .eq("owner_id", usuario.id)
        .eq("sha256", hash)
        .eq("byte_size", file.size)
        .eq("mime_type", "application/pdf")
        .eq("kind", "nota_corretagem")
        .limit(2);
    } catch (_) {
      return respostaErroPonte("CONSULTA_FALHOU", "Falha na consulta read-only de documentos PDF.", 503);
    }
    if (!contextoAutenticacaoValido(usuario.id, geracao)) {
      return respostaErroPonte("AUTH_CONTEXT_CHANGED", "Sessao mudou durante a consulta de documentos PDF.", 503);
    }
    if (documentos && documentos.error) return documentos;
    if (!documentos || !Array.isArray(documentos.data)) {
      return respostaErroPonte("CONSULTA_INDETERMINADA", "Resposta ambigua da consulta de documentos; nao tratar como ausencia.", 503);
    }
    if (documentos.data.length === 0) {
      return { data: { found: false, sha256: hash }, error: null };
    }
    if (documentos.data.length !== 1) {
      return respostaErroPonte("PROVENIENCIA_AMBIGUA", "Mais de um documento corresponde ao mesmo PDF; revisao manual obrigatoria.", 409);
    }

    const documento = documentos.data[0];
    if (!ehObjetoSimples(documento) ||
        typeof documento.id !== "string" || !UUID_RE.test(documento.id) ||
        documento.owner_id !== usuario.id ||
        documento.kind !== "nota_corretagem" ||
        documento.sha256 !== hash || Number(documento.byte_size) !== file.size ||
        documento.mime_type !== "application/pdf" ||
        typeof documento.storage_path !== "string" ||
        !documento.storage_path.startsWith(usuario.id + "/" + documento.id + "/") ||
        !["validado", "conciliado"].includes(documento.status) ||
        typeof documento.period_start !== "string" ||
        typeof documento.period_end !== "string" ||
        documento.period_start > args.tradeDate ||
        documento.period_end < args.tradeDate) {
      return respostaErroPonte("PROVENIENCIA_INVALIDA", "Documento PDF existente nao corresponde ao usuario, arquivo, estado ou data da nota.", 409);
    }

    let importacoes;
    try {
      importacoes = await clienteFiscal.from("document_imports")
        .select("id,owner_id,document_id,parser,parser_version,status,rows_accepted,report")
        .eq("owner_id", usuario.id)
        .eq("document_id", documento.id)
        .eq("parser", "clear_avista_v1")
        .eq("parser_version", "1.0.1")
        .eq("status", "concluida")
        .limit(2);
    } catch (_) {
      return respostaErroPonte("CONSULTA_FALHOU", "Falha na consulta read-only da importacao PDF.", 503);
    }
    if (!contextoAutenticacaoValido(usuario.id, geracao)) {
      return respostaErroPonte("AUTH_CONTEXT_CHANGED", "Sessao mudou durante a consulta da importacao PDF.", 503);
    }
    if (importacoes && importacoes.error) return importacoes;
    if (!importacoes || !Array.isArray(importacoes.data)) {
      return respostaErroPonte("CONSULTA_INDETERMINADA", "Resposta ambigua da consulta de importacao; nao tratar como ausencia.", 503);
    }
    if (importacoes.data.length !== 1) {
      return respostaErroPonte("PROVENIENCIA_INCOMPLETA", "Documento PDF existente sem uma unica importacao Clear concluida; bloqueado para evitar duplicidade.", 409);
    }

    const importacao = importacoes.data[0];
    const relatorio = importacao && importacao.report;
    if (!ehObjetoSimples(importacao) ||
        typeof importacao.id !== "string" || !UUID_RE.test(importacao.id) ||
        importacao.owner_id !== usuario.id || importacao.document_id !== documento.id ||
        importacao.parser !== "clear_avista_v1" || importacao.parser_version !== "1.0.1" ||
        importacao.status !== "concluida" || Number(importacao.rows_accepted) !== 12 ||
        !ehObjetoSimples(relatorio) ||
        relatorio.parser !== "clear_avista_v1" ||
        relatorio.parser_version !== "1.0.1" ||
        relatorio.user_reviewed !== true) {
      return respostaErroPonte("PROVENIENCIA_INVALIDA", "Metadados da importacao Clear nao correspondem ao contrato V3.", 409);
    }

    let vinculos;
    try {
      vinculos = await clienteFiscal.from("note_documents")
        .select("id,note_id,document_id,import_id")
        .eq("owner_id", usuario.id)
        .eq("document_id", documento.id)
        .limit(2);
    } catch (_) {
      return respostaErroPonte("CONSULTA_FALHOU", "Falha na consulta read-only dos vinculos documentais.", 503);
    }
    if (!contextoAutenticacaoValido(usuario.id, geracao)) {
      return respostaErroPonte("AUTH_CONTEXT_CHANGED", "Sessao mudou durante a consulta dos vinculos documentais.", 503);
    }
    if (vinculos && vinculos.error) return vinculos;
    if (!vinculos || !Array.isArray(vinculos.data)) {
      return respostaErroPonte("CONSULTA_INDETERMINADA", "Resposta ambigua dos vinculos documentais; nao tratar como ausencia.", 503);
    }
    if (vinculos.data.length !== 0) {
      return respostaErroPonte("PROVENIENCIA_JA_VINCULADA", "Este PDF ja esta vinculado a uma nota. Reconcilie a nota existente antes de qualquer novo envio.", 409);
    }
    let linhas;
    try {
      linhas = await clienteFiscal.from("import_rows")
        .select("id,owner_id,import_id,row_number,row_kind,status,normalized")
        .eq("owner_id", usuario.id)
        .eq("import_id", importacao.id)
        .eq("status", "aceita")
        .limit(13);
    } catch (_) {
      return respostaErroPonte("CONSULTA_FALHOU", "Falha na consulta read-only das linhas de proveniencia PDF.", 503);
    }
    if (!contextoAutenticacaoValido(usuario.id, geracao)) {
      return respostaErroPonte("AUTH_CONTEXT_CHANGED", "Sessao mudou durante a consulta das linhas PDF.", 503);
    }
    if (linhas && linhas.error) return linhas;
    if (!linhas || !Array.isArray(linhas.data)) {
      return respostaErroPonte("CONSULTA_INDETERMINADA", "Resposta ambigua das linhas de proveniencia; nao tratar como ausencia.", 503);
    }

    const chavesCusto = [
      "cost:clearing:taxa_liquidacao",
      "cost:clearing:taxa_registro",
      "cost:bolsa:taxa_termo_opcoes",
      "cost:bolsa:taxa_ana",
      "cost:bolsa:emolumentos",
      "cost:bolsa:taxa_transferencia_ativos",
      "cost:custos_operacionais:taxa_operacional",
      "cost:custos_operacionais:execucao",
      "cost:custos_operacionais:taxa_custodia",
      "cost:custos_operacionais:impostos",
      "cost:custos_operacionais:outros"
    ];
    const chavesEsperadas = chavesCusto.concat(["irrf:irrf_operacoes"]);
    if (linhas.data.length !== 12) {
      return respostaErroPonte("PROVENIENCIA_INCOMPLETA", "Importacao Clear nao possui exatamente 12 linhas aceitas; bloqueado para evitar novo upload.", 409);
    }
    const importRowIds = {};
    const numeros = new Set();
    for (const linha of linhas.data) {
      const normalizado = linha && linha.normalized;
      const chave = normalizado && normalizado.component_key;
      const numero = Number(linha && linha.row_number);
      const indiceEsperado = chavesEsperadas.indexOf(chave);
      const ehCusto = indiceEsperado >= 0 && indiceEsperado < 11;
      const ehIrrf = chave === "irrf:irrf_operacoes";
      if (!ehObjetoSimples(linha) ||
          typeof linha.id !== "string" || !UUID_RE.test(linha.id) ||
          linha.owner_id !== usuario.id || linha.import_id !== importacao.id ||
          linha.status !== "aceita" ||
          !Number.isSafeInteger(numero) || numero < 1 || numero > 12 || numeros.has(numero) ||
          indiceEsperado < 0 || Object.prototype.hasOwnProperty.call(importRowIds, chave) ||
          !ehObjetoSimples(normalizado) ||
          (ehCusto && (linha.row_kind !== "custo" ||
            !Number.isSafeInteger(normalizado.amount_cents) || normalizado.amount_cents < 0 ||
            ![null, "D", "C"].includes(normalizado.direction))) ||
          (ehIrrf && (linha.row_kind !== "irrf" ||
            !Number.isSafeInteger(normalizado.withheld_value_cents) || normalizado.withheld_value_cents < 0 ||
            !["comum", "day_trade"].includes(normalizado.tax_modality) ||
            normalizado.net_treatment !== "separado"))) {
        return respostaErroPonte("PROVENIENCIA_INVALIDA", "Linhas aceitas da importacao Clear estao incompletas, duplicadas ou fora do contrato.", 409);
      }
      numeros.add(numero);
      importRowIds[chave] = linha.id;
    }
    if (chavesEsperadas.some(function (chave) { return !importRowIds[chave]; }) || numeros.size !== 12) {
      return respostaErroPonte("PROVENIENCIA_INCOMPLETA", "Mapa de import_rows Clear incompleto; nenhum novo upload sera iniciado.", 409);
    }
    if (!contextoAutenticacaoValido(usuario.id, geracao)) {
      return respostaErroPonte("AUTH_CONTEXT_CHANGED", "Sessao mudou antes da conclusao da consulta PDF.", 503);
    }

    return {
      data: {
        found: true,
        sha256: hash,
        document: {
          document_id: documento.id,
          original_filename: documento.original_filename,
          storage_path: documento.storage_path,
          sha256: documento.sha256,
          byte_size: Number(documento.byte_size),
          period_start: documento.period_start,
          period_end: documento.period_end,
          status: documento.status
        },
        import: {
          import_id: importacao.id,
          parser: importacao.parser,
          parser_version: importacao.parser_version,
          status: importacao.status,
          report: relatorio
        },
        importRowIds: importRowIds
      },
      error: null
    };
  }
  async function fiscalAuthRegistrarPdfClear(args, opcoes) {
    if(state.ready!==true||state.validated!==true||!state.session||!state.user||!state.user.id||state.busy===true)return respostaErroPonte("PGRST301","Sessao autenticada e validada obrigatoria.",401);
    if(!state.client||state.configured!==true)return respostaErroPonte("PGRST106","Cliente Supabase indisponivel.",500);
    const usuario=state.user;
    try{validarOpcoesCreateNote(opcoes,usuario.id);validarRegistroPdfClear(args,usuario.id);}catch(e){return respostaErroPonte(e.codigo||"22023",e.message,e.status||400);}
    const geracao=state.generation;
    if(!contextoAutenticacaoValido(usuario.id,geracao))return respostaErroPonte("PGRST301","Contexto autenticado alterado antes do upload.",401);
    if(!window.crypto||!window.crypto.subtle||typeof window.crypto.randomUUID!=="function")return respostaErroPonte("CRYPTO_INDISPONIVEL","Web Crypto indisponivel; upload bloqueado.",500);
    let hash;
    let arquivoPdfUpload;
    try {
      const buffer = await args.file.arrayBuffer();
      if (buffer.byteLength !== args.file.size) throw new Error("Tamanho alterado");
      const magic = new Uint8Array(buffer);
      if (magic.length < 5 || magic[0] !== 37 || magic[1] !== 80 || magic[2] !== 68 || magic[3] !== 70 || magic[4] !== 45) {
        throw new Error("Assinatura PDF invalida");
      }
      // O arquivo original pode carregar application/octet-stream no Linux.
      // Recria o arquivo a partir dos mesmos bytes, fixando o MIME validado.
      if (typeof File === "function") {
        arquivoPdfUpload = new File([buffer], args.filename, { type: "application/pdf" });
      } else if (typeof Blob === "function") {
        arquivoPdfUpload = new Blob([buffer], { type: "application/pdf" });
      } else {
        throw new Error("API File/Blob indisponivel");
      }
      if (arquivoPdfUpload.type !== "application/pdf" || arquivoPdfUpload.size !== args.file.size) {
        throw new Error("Nao foi possivel normalizar o MIME e tamanho do PDF");
      }
      const digest = await window.crypto.subtle.digest("SHA-256", new Uint8Array(buffer));
      hash = Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, "0")).join("");
    } catch (_) {
      return respostaErroPonte("PDF_HASH_FAILED", "Nao foi possivel validar o PDF, preparar o arquivo application/pdf e calcular SHA-256.", 400);
    }
    if(!contextoAutenticacaoValido(usuario.id,geracao))return respostaErroPonte("AUTH_CONTEXT_CHANGED","Sessao mudou durante a leitura do PDF.",503);
    const documentId=args.documentId, importId=args.importId;
    const safeName=args.filename.normalize("NFKC").replace(/[^A-Za-z0-9._-]+/g,"_").slice(0,180)||"nota.pdf";
    const storagePath=usuario.id+"/"+documentId+"/"+safeName;
    let upload;
    try{upload=await state.client.storage.from("fiscal-documents").upload(storagePath,arquivoPdfUpload,{contentType:"application/pdf",upsert:false,cacheControl:"3600"});}catch(_){return respostaErroPonte("PDF_UPLOAD_FAILED","Falha ao enviar PDF ao armazenamento privado.",503);}
    if(!upload||upload.error)return respostaErroPonte("PDF_UPLOAD_FAILED",(upload&&upload.error&&upload.error.message)||"Falha ao enviar PDF ao armazenamento privado.",503);
    if(!contextoAutenticacaoValido(usuario.id,geracao)){try{await state.client.storage.from("fiscal-documents").remove([storagePath]);}catch(_){}return respostaErroPonte("AUTH_CONTEXT_CHANGED","Sessao mudou durante o upload; objeto removido quando possivel.",503);}
    let resposta;
    try{resposta=await state.client.schema("fiscal").rpc("register_pdf_import_v1",{p_document_id:documentId,p_import_id:importId,p_original_filename:args.filename,p_storage_path:storagePath,p_sha256:hash,p_byte_size:args.file.size,p_mime_type:"application/pdf",p_period_start:args.periodStart,p_period_end:args.periodEnd,p_parser:args.parser,p_parser_version:args.parserVersion,p_report:args.report,p_rows:args.rows});}
    catch(e){resposta={data:null,error:{code:"PDF_REGISTER_FAILED",message:e.message||"Registro de proveniencia falhou."}};}
    if(!resposta)return {data:null,error:{code:"PDF_REGISTER_INDETERMINATE",message:"Resposta ausente ao registrar proveniencia; o registro pode ter sido concluido."},indeterminate:true,reconciliation:{document_id:documentId,import_id:importId,storage_path:storagePath,sha256:hash}};
    if(resposta.error){
      const httpStatus=Number(resposta.status||resposta.error.status||0);
      if(httpStatus>=400&&httpStatus<500){
        try{await state.client.storage.from("fiscal-documents").remove([storagePath]);}catch(_){}
        return resposta;
      }
      return {data:null,error:{code:"PDF_REGISTER_INDETERMINATE",message:"Resposta de rede/servidor sem confirmacao do registro; o documento pode ter sido registrado. Reconcilie antes de repetir."},indeterminate:true,reconciliation:{document_id:documentId,import_id:importId,storage_path:storagePath,sha256:hash}};
    }
    if(!contextoAutenticacaoValido(usuario.id,geracao))return respostaErroPonte("AUTH_CONTEXT_CHANGED","Registro pode ter sido concluido, mas a sessao mudou; reconcilie antes de repetir.",503);
    return {data:{document_id:documentId,import_id:importId,storage_path:storagePath,sha256:hash,byte_size:args.file.size,registration:resposta.data},error:null};
  }
  const FISCAL_CREDITO_LOTE_COLUNAS = [
    "id", "owner_id", "client_id", "kind", "modality", "asset_category", "market",
    "origin_year", "origin_month", "original_amount", "source_kind",
    "source_reference", "source_document_id", "creation_reason", "status", "requires_analysis",
    "divergence", "notes", "evidence_reference", "created_at", "updated_at"
  ].join(",");
  const FISCAL_CREDITO_MOVIMENTO_COLUNAS = [
    "id", "owner_id", "credit_id", "kind", "delta", "occurred_on",
    "competence_month", "reason", "document_id", "reverses_movement_id",
    "created_by", "created_at"
  ].join(",");
  const FISCAL_CREDITO_SALDO_COLUNAS = [
    "credit_id", "owner_id", "kind", "modality", "asset_category", "market",
    "origin_year", "origin_month", "original_amount", "balance",
    "movement_count", "has_original_entry", "status", "requires_analysis", "divergence"
  ].join(",");

  function fiscalAuthCreditoCentavos(valor, permitirZero) {
    return Number.isSafeInteger(valor) && (permitirZero ? valor >= 0 : valor > 0);
  }

  function fiscalAuthCreditoDecimal(centavos) {
    return Math.floor(centavos / 100).toString() + "." +
      String(centavos % 100).padStart(2, "0");
  }

  function fiscalAuthCreditoCarregar(opcoes) {
    return fiscalAuthCreditoCarregarInterno(opcoes);
  }

  async function fiscalAuthCreditoCarregarInterno(opcoes) {
    const ctx = fiscalAuthRiscoContexto(opcoes);
    if (ctx.error) return ctx.error;
    let respostas;
    try {
      respostas = await Promise.all([
        ctx.clienteFiscal.from("credit_lots")
          .select(FISCAL_CREDITO_LOTE_COLUNAS)
          .eq("owner_id", ctx.usuario.id)
          .order("created_at", { ascending: true })
          .limit(5000),
        ctx.clienteFiscal.from("credit_movements")
          .select(FISCAL_CREDITO_MOVIMENTO_COLUNAS)
          .eq("owner_id", ctx.usuario.id)
          .order("created_at", { ascending: true })
          .limit(10000),
        ctx.clienteFiscal.from("credit_balances")
          .select(FISCAL_CREDITO_SALDO_COLUNAS)
          .eq("owner_id", ctx.usuario.id)
          .limit(5000)
      ]);
    } catch (_) {
      if (!fiscalAuthRiscoContextoAindaValido(ctx)) {
        return respostaErroPonte("AUTH_CONTEXT_CHANGED", "Sessão alterada durante a leitura dos créditos.", 503);
      }
      return respostaErroPonte("CREDIT_READ_FAILED", "Falha ao ler lotes, movimentos e saldos de crédito no Supabase.", 503);
    }
    if (!fiscalAuthRiscoContextoAindaValido(ctx)) {
      return respostaErroPonte("AUTH_CONTEXT_CHANGED", "Sessão alterada durante a leitura dos créditos.", 503);
    }
    for (let i = 0; i < respostas.length; i++) {
      if (respostas[i] && respostas[i].error) return respostas[i];
      if (!respostas[i] || !Array.isArray(respostas[i].data)) {
        return respostaErroPonte("CREDIT_READ_INDETERMINATE", "Resposta incompleta ao ler créditos no Supabase.", 503);
      }
    }
    const lotes = respostas[0].data;
    const movimentos = respostas[1].data;
    const saldos = respostas[2].data;
    if (lotes.length >= 5000 || movimentos.length >= 10000 || saldos.length >= 5000) {
      return respostaErroPonte("CREDIT_READ_LIMIT", "Leitura de créditos atingiu o limite seguro; nenhum cálculo parcial foi liberado.", 503);
    }
    const ids = new Set();
    for (const row of lotes) {
      if (!ehObjetoSimples(row) || row.owner_id !== ctx.usuario.id ||
          typeof row.id !== "string" || !UUID_RE.test(row.id) || ids.has(row.id)) {
        return respostaErroPonte("CREDIT_READ_INVALID", "Lote remoto inválido, duplicado ou de outro proprietário.", 502);
      }
      ids.add(row.id);
    }
    for (const row of movimentos) {
      if (!ehObjetoSimples(row) || row.owner_id !== ctx.usuario.id ||
          typeof row.id !== "string" || !UUID_RE.test(row.id) ||
          typeof row.credit_id !== "string" || !ids.has(row.credit_id)) {
        return respostaErroPonte("CREDIT_READ_INVALID", "Movimento remoto inválido ou sem lote do proprietário.", 502);
      }
    }
    for (const row of saldos) {
      if (!ehObjetoSimples(row) || row.owner_id !== ctx.usuario.id ||
          typeof row.credit_id !== "string" || !ids.has(row.credit_id)) {
        return respostaErroPonte("CREDIT_READ_INVALID", "Saldo remoto inválido ou sem lote do proprietário.", 502);
      }
    }
    return {
      data: { owner: ctx.usuario.id, lots: lotes, movements: movimentos, balances: saldos },
      error: null
    };
  }

  async function fiscalAuthCreditoCriarLote(args, opcoes) {
    const ctx = fiscalAuthRiscoContexto(opcoes);
    if (ctx.error) return ctx.error;
    const chaves = [
      "alreadyCompensatedCents", "assetCategory", "clientId", "kind", "market",
      "modality", "occurredOn", "originMonth", "originYear", "originalAmountCents",
      "reason", "sourceKind", "sourceReference"
    ].sort().join("|");
    if (!ehObjetoSimples(args) || Object.keys(args).sort().join("|") !== chaves ||
        typeof args.clientId !== "string" || !UUID_RE.test(args.clientId) ||
        ["prejuizo", "irrf"].indexOf(args.kind) < 0 ||
        ["comum", "day_trade"].indexOf(args.modality) < 0 ||
        !["acao", "bdr", "etf", "fii", "futuro_dolar", "futuro_indice", "opcao", "outro"].includes(args.assetCategory) ||
        !["a_vista", "fracionario", "futuro", "opcoes", "outro", "termo"].includes(args.market) ||
        !fiscalAuthCreditoCentavos(args.originalAmountCents, false) ||
        !fiscalAuthCreditoCentavos(args.alreadyCompensatedCents, true) ||
        args.alreadyCompensatedCents > args.originalAmountCents ||
        (!Number.isSafeInteger(args.originYear) || args.originYear < 1990 || args.originYear > 2100) ||
        (args.originMonth !== null && (!Number.isSafeInteger(args.originMonth) || args.originMonth < 1 || args.originMonth > 12)) ||
        (args.originMonth !== null && args.originYear === null) ||
        typeof args.sourceReference !== "string" || !args.sourceReference.trim() || args.sourceReference.length > 1000 ||
        args.sourceKind !== "relato_operador" ||
        typeof args.reason !== "string" || !args.reason.trim() || args.reason.length > 1000 ||
        typeof args.occurredOn !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(args.occurredOn) ||
        Number.isNaN(Date.parse(args.occurredOn + "T00:00:00Z")) ||
        new Date(args.occurredOn + "T00:00:00Z").toISOString().slice(0, 10) !== args.occurredOn) {
      return respostaErroPonte("22023", "Dados do lote de crédito inválidos.", 400);
    }
    let resposta;
    try {
      resposta = await ctx.clienteFiscal.rpc("create_credit_lot_v1", {
        p_client_id: args.clientId,
        p_kind: args.kind,
        p_modality: args.modality,
        p_asset_category: args.assetCategory,
        p_market: args.market,
        p_origin_year: args.originYear,
        p_origin_month: args.originMonth,
        p_original_amount: fiscalAuthCreditoDecimal(args.originalAmountCents),
        p_initial_compensated: fiscalAuthCreditoDecimal(args.alreadyCompensatedCents),
        p_source_kind: args.sourceKind,
        p_source_reference: args.sourceReference.trim(),
        p_reason: args.reason.trim(),
        p_occurred_on: args.occurredOn
      });
    } catch (_) {
      if (!fiscalAuthRiscoContextoAindaValido(ctx)) {
        return respostaErroPonte("AUTH_CONTEXT_CHANGED", "A sessão mudou durante a criação do crédito.", 503);
      }
      return respostaErroPonte("CREDIT_CREATE_INDETERMINATE", "O Supabase não confirmou a criação. Recarregue e reconcilie o lote antes de tentar novamente.", 503);
    }
    if (!fiscalAuthRiscoContextoAindaValido(ctx)) {
      return respostaErroPonte("AUTH_CONTEXT_CHANGED", "A sessão mudou durante a criação do crédito; reconcilie antes de repetir.", 503);
    }
    if (resposta && resposta.error) return resposta;
    const row = resposta && resposta.data;
    if (!ehObjetoSimples(row) || !UUID_RE.test(row.credit_id || "") ||
        row.owner_id !== ctx.usuario.id || row.client_id !== args.clientId ||
        typeof row.idempotent !== "boolean") {
      return respostaErroPonte("CREDIT_CREATE_UNCONFIRMED", "A RPC não confirmou um único lote do proprietário autenticado.", 503);
    }
    return { data: row, error: null };
  }

  async function fiscalAuthCreditoAtualizarLote(args, opcoes) {
    const ctx = fiscalAuthRiscoContexto(opcoes);
    if (ctx.error) return ctx.error;
    const permitidas = ["divergence", "evidence_reference", "notes", "requires_analysis", "status"];
    if (!ehObjetoSimples(args) ||
        Object.keys(args).sort().join("|") !== "expectedUpdatedAt|id|patch" ||
        typeof args.id !== "string" || !UUID_RE.test(args.id) ||
        typeof args.expectedUpdatedAt !== "string" || !fiscalAuthDadosTimestamp(args.expectedUpdatedAt) ||
        !ehObjetoSimples(args.patch) || Object.keys(args.patch).length === 0 ||
        Object.keys(args.patch).some(function (k) { return permitidas.indexOf(k) < 0; })) {
      return respostaErroPonte("22023", "Argumentos de atualização do lote inválidos.", 400);
    }
    const patch = Object.assign({}, args.patch);
    if (Object.prototype.hasOwnProperty.call(patch, "status") &&
        ["pendente_conciliacao", "homologado", "rejeitado"].indexOf(patch.status) < 0) {
      return respostaErroPonte("22023", "Status do lote inválido.", 400);
    }
    if (Object.prototype.hasOwnProperty.call(patch, "requires_analysis") &&
        typeof patch.requires_analysis !== "boolean") {
      return respostaErroPonte("22023", "requires_analysis inválido.", 400);
    }
    const campoInvalido = ["evidence_reference", "divergence", "notes"].find(function (campo) {
      return Object.prototype.hasOwnProperty.call(patch, campo) &&
        patch[campo] !== null &&
        (typeof patch[campo] !== "string" || patch[campo].length > (campo === "notes" ? 20000 : 1000));
    });
    if (campoInvalido) {
      return respostaErroPonte("22023", "Campo " + campoInvalido + " inválido.", 400);
    }
    if (patch.status === "homologado" &&
        (patch.requires_analysis !== false ||
         typeof patch.evidence_reference !== "string" ||
         !patch.evidence_reference.trim())) {
      return respostaErroPonte("22023", "Homologação exige análise concluída e evidência independente.", 400);
    }
    if (patch.status === "rejeitado" && patch.requires_analysis !== false) {
      return respostaErroPonte("22023", "Rejeição exige análise concluída.", 400);
    }

    let resposta;
    try {
      resposta = await ctx.clienteFiscal.from("credit_lots").update(patch)
        .eq("id", args.id)
        .eq("owner_id", ctx.usuario.id)
        .eq("updated_at", args.expectedUpdatedAt)
        .select(FISCAL_CREDITO_LOTE_COLUNAS)
        .maybeSingle();
    } catch (_) {
      if (!fiscalAuthRiscoContextoAindaValido(ctx)) {
        return respostaErroPonte("AUTH_CONTEXT_CHANGED", "A sessão mudou durante a atualização do crédito.", 503);
      }
      return respostaErroPonte("CREDIT_UPDATE_INDETERMINATE", "A atualização do crédito não foi confirmada; recarregue antes de repetir.", 503);
    }
    if (!fiscalAuthRiscoContextoAindaValido(ctx)) {
      return respostaErroPonte("AUTH_CONTEXT_CHANGED", "A sessão mudou durante a atualização do crédito.", 503);
    }
    if (resposta && resposta.error) return resposta;
    if (!resposta || !resposta.data) {
      return respostaErroPonte("CREDIT_LOT_CONFLICT", "O lote mudou em outra sessão ou não pertence ao usuário autenticado.", 409);
    }
    if (resposta.data.id !== args.id || resposta.data.owner_id !== ctx.usuario.id ||
        typeof resposta.data.updated_at !== "string" ||
        !fiscalAuthDadosTimestamp(resposta.data.updated_at)) {
      return respostaErroPonte("CREDIT_UPDATE_INVALID", "Resposta de atualização do crédito inválida.", 502);
    }
    for (const key of Object.keys(patch)) {
      if (resposta.data[key] !== patch[key]) {
        return respostaErroPonte("CREDIT_UPDATE_INVALID", "O banco não confirmou o campo " + key + ".", 502);
      }
    }
    return { data: resposta.data, error: null };
  }

  window.FiscalAuth = Object.freeze({
    isReady: fiscalAuthIsReady,
    isAuthenticated: fiscalAuthIsAuthenticated,
    getUserId: fiscalAuthGetUserId,
    whenReady: fiscalAuthWhenReady,
    createNote: fiscalAuthCreateNote,
    listBrokers: fiscalAuthListBrokers,
    createBroker: fiscalAuthCreateBroker,
    listAccounts: fiscalAuthListAccounts,
    createAccount: fiscalAuthCreateAccount,
    listInstruments: fiscalAuthListInstruments,
    onAuthChange: fiscalAuthOnAuthChange
  });

  window.FiscalAuthV3 = Object.freeze({
    createNoteV3: fiscalAuthCreateNoteV3,
    consultarNotaPorClientId: fiscalAuthConsultarNotaPorClientId,
    listarNotasEnviadas: fiscalAuthListarNotasEnviadas,
    localizarPdfClear: fiscalAuthLocalizarPdfClear,
    registrarPdfClear: fiscalAuthRegistrarPdfClear
  });

  window.FiscalAuthDayTrade = Object.freeze({
    createDayTradeNote: fiscalAuthCreateDayTradeNote,
    createDayTradePdfNote: fiscalAuthCreateDayTradePdfNote,
    registrarPdfDayTrade: fiscalAuthRegistrarPdfDayTrade
  });

  window.FiscalAuthDados = Object.freeze({
    carregar: fiscalAuthDadosCarregar,
    inserirAbertura: fiscalAuthDadosInserirAbertura,
    atualizarAbertura: fiscalAuthDadosAtualizarAbertura,
    salvarConferencia: fiscalAuthDadosSalvarConferencia
  });

  window.FiscalAuthRisco = Object.freeze({
    consultarSaldoDisponivel: fiscalAuthRiscoConsultarSaldoDisponivel,
    listarNotas: fiscalAuthRiscoListarNotas,
    listarTrades: fiscalAuthRiscoListarTrades,
    carregarEstado: fiscalAuthRiscoCarregarEstado,
    salvarEstado: fiscalAuthRiscoSalvarEstado
  });

  window.FiscalAuthNotas = Object.freeze({
    listarNotasCompletas: fiscalAuthNotasListarNotasCompletas,
    listarTradesCompletos: fiscalAuthNotasListarTradesCompletos,
    listarCustosCompletos: fiscalAuthNotasListarCustosCompletos,
    listarRevisoesCusto: fiscalAuthNotasListarRevisoesCusto,
    listarRateiosCusto: fiscalAuthNotasListarRateiosCusto,
    listarIRRF: fiscalAuthNotasListarIRRF,
    listarGruposIRRF: fiscalAuthNotasListarGruposIRRF
  });

  window.FiscalAuthCredito = Object.freeze({
    carregar: fiscalAuthCreditoCarregar,
    criarLote: fiscalAuthCreditoCriarLote,
    atualizarLote: fiscalAuthCreditoAtualizarLote
  });

  document.addEventListener("DOMContentLoaded", init);
})();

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
      const { error } = await state.client.auth.signOut();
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
        file.type !== "application/pdf" || typeof file.arrayBuffer !== "function") {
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
    try {
      const buffer = await args.file.arrayBuffer();
      if (buffer.byteLength !== args.file.size) throw new Error("Tamanho alterado");
      const magic = new Uint8Array(buffer);
      if (magic.length < 5 || magic[0] !== 37 || magic[1] !== 80 || magic[2] !== 68 || magic[3] !== 70 || magic[4] !== 45) {
        throw new Error("Assinatura PDF invalida");
      }
      const digest = await window.crypto.subtle.digest("SHA-256", new Uint8Array(buffer));
      hash = Array.from(new Uint8Array(digest)).map(function (b) { return b.toString(16).padStart(2, "0"); }).join("");
    } catch (_) {
      return respostaErroPonte("PDF_HASH_FAILED", "Nao foi possivel validar e calcular SHA-256 do PDF.", 400);
    }
    if (!contextoAutenticacaoValido(usuario.id, geracao)) {
      return respostaErroPonte("AUTH_CONTEXT_CHANGED", "Sessao mudou durante a leitura do PDF.", 503);
    }

    const safeName = args.filename.normalize("NFKC").replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 180) || "nota.pdf";
    const storagePath = usuario.id + "/" + args.documentId + "/" + safeName;
    try {
      await state.client.storage.from("fiscal-documents").upload(storagePath, args.file, {
        contentType: "application/pdf",
        upsert: false,
        cacheControl: "3600"
      });
    } catch (_) {
      // O registro remoto validará se o objeto já existe no bucket privado.
    }
    // Um upload anterior pode ter sido concluido mesmo sem a resposta (ou a
    // chamada pode retornar conflito por caminho já existente). Prosseguimos
    // somente para a RPC de registro, que valida a existencia do objeto no
    // bucket privado antes de aceitar qualquer proveniencia.
    // Se o objeto nao existir, a RPC recusara e o fluxo nao cria a nota.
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
    if(!file||typeof file.size!=="number"||file.size<1||file.size>52428800||file.type!=="application/pdf"||typeof file.arrayBuffer!=="function") throw falhaPonte("22023","Arquivo deve ser PDF de 1 byte a 50 MiB.",400);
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
          file.type !== "application/pdf" || typeof file.arrayBuffer !== "function") {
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
    try{const buffer=await args.file.arrayBuffer();if(buffer.byteLength!==args.file.size)throw new Error("Tamanho alterado");const magic=new Uint8Array(buffer);if(magic.length<5||magic[0]!==37||magic[1]!==80||magic[2]!==68||magic[3]!==70||magic[4]!==45)throw new Error("Assinatura PDF invalida");const digest=await window.crypto.subtle.digest("SHA-256",buffer);hash=Array.from(new Uint8Array(digest)).map(b=>b.toString(16).padStart(2,"0")).join("");}catch(_){return respostaErroPonte("PDF_HASH_FAILED","Nao foi possivel calcular SHA-256 do PDF.",400);}
    if(!contextoAutenticacaoValido(usuario.id,geracao))return respostaErroPonte("AUTH_CONTEXT_CHANGED","Sessao mudou durante a leitura do PDF.",503);
    const documentId=args.documentId, importId=args.importId;
    const safeName=args.filename.normalize("NFKC").replace(/[^A-Za-z0-9._-]+/g,"_").slice(0,180)||"nota.pdf";
    const storagePath=usuario.id+"/"+documentId+"/"+safeName;
    let upload;
    try{upload=await state.client.storage.from("fiscal-documents").upload(storagePath,args.file,{contentType:"application/pdf",upsert:false,cacheControl:"3600"});}catch(_){return respostaErroPonte("PDF_UPLOAD_FAILED","Falha ao enviar PDF ao armazenamento privado.",503);}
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

  window.FiscalAuthRisco = Object.freeze({
    listarNotas: fiscalAuthRiscoListarNotas,
    listarTrades: fiscalAuthRiscoListarTrades,
    carregarEstado: fiscalAuthRiscoCarregarEstado,
    salvarEstado: fiscalAuthRiscoSalvarEstado
  });

  document.addEventListener("DOMContentLoaded", init);
})();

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
    notifyAuthChange();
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
    setBusy(false);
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
      state.client = sdk.createClient(cfg.supabaseUrl, cfg.supabasePublishableKey, {
        auth: {
          persistSession: true,
          autoRefreshToken: true,
          detectSessionInUrl: false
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
      notifyAuthChange();
      setBusy(false);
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
    consultarNotaPorClientId: fiscalAuthConsultarNotaPorClientId
  });

  document.addEventListener("DOMContentLoaded", init);
})();

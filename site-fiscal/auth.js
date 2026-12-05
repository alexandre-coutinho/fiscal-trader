/* Login Fiscal — Supabase Auth obrigatório (somente autenticação; dados fiscais ficam locais).
   A sessão é gerenciada pelo SDK oficial; este arquivo não grava senha nem token.
   Nenhuma nota, operação ou dado financeiro é enviado ao Supabase.
   A aplicação só é exibida depois de auth.getUser() confirmar a identidade. */
(function () {
  "use strict";

  const state = {
    client: null,
    session: null,
    user: null,
    busy: false,
    configured: false,
    validated: false
  };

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
    state.validated = false;
    state.session = null;
    state.user = null;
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
    state.configured = false;
    state.validated = false;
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
    state.validated = false;
    state.session = null;
    state.user = null;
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
    state.validated = false;
    state.session = null;
    state.user = null;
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
        state.validated = false;
        state.session = null;
        state.user = null;
        setAppVisible(false);
        const loginForm = $("loginForm");
        if (loginForm && loginForm.hidden) {
          showLogin("Sessão encerrada.", "ok");
        }
        return;
      }
      if (state.validated && session && session.user) {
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
      setBusy(false);
    }
  }

  document.addEventListener("DOMContentLoaded", init);
})();

/* Login Fiscal — Supabase Auth (somente autenticação; dados fiscais ficam locais).
   A sessão é gerenciada pelo SDK oficial; este arquivo não grava senha nem token.
   Nenhuma nota, operação ou dado financeiro é enviado ao Supabase. */
(function () {
  "use strict";

  const state = {
    client: null,
    session: null,
    busy: false,
    configured: false,
    unavailable: false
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

  function setBusy(busy) {
    state.busy = busy;
    const form = $("loginForm");
    const email = $("authEmail");
    const pass = $("authPassword");
    const button = $("btnLogin");
    const logout = $("btnLogout");
    if (email) email.disabled = busy || state.unavailable || !state.configured;
    if (pass) pass.disabled = busy || state.unavailable || !state.configured;
    if (button) {
      button.disabled = busy || state.unavailable || !state.configured;
      button.textContent = busy ? "Entrando…" : "Entrar";
    }
    if (logout) logout.disabled = busy || state.unavailable || !state.configured;
    if (form && state.unavailable) form.setAttribute("aria-disabled", "true");
  }

  function unavailable(reason) {
    state.unavailable = true;
    state.configured = false;
    badge("Modo local", "local");
    hint(reason + " O modo local continua disponível; os dados fiscais não dependem do login.");
    const user = $("authUser");
    if (user) user.hidden = true;
    const form = $("loginForm");
    if (form) form.hidden = false;
    setBusy(false);
    message("", "muted");
  }

  function applySession(session) {
    state.session = session || null;
    const user = $("authUser");
    const form = $("loginForm");
    const emailShow = $("authEmailShow");
    const pass = $("authPassword");

    if (state.session && state.session.user) {
      badge("Conectado", "conectado");
      hint("Sessão Supabase Auth ativa. Nenhuma nota ou dado fiscal é enviado nesta versão.");
      if (form) form.hidden = true;
      if (user) user.hidden = false;
      if (emailShow) emailShow.textContent = state.session.user.email || "(conta autenticada)";
    } else {
      badge("Modo local", "local");
      hint("Modo local: os dados fiscais ficam neste dispositivo. O login apenas identifica a conta.");
      if (form) form.hidden = false;
      if (user) user.hidden = true;
      if (emailShow) emailShow.textContent = "";
      if (pass) pass.value = "";
    }
    setBusy(state.busy);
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
    if (text.includes("fetch") || text.includes("network") || text.includes("load failed")) {
      return "Falha de conexão. O modo local e os dados deste dispositivo continuam disponíveis.";
    }
    return "Não foi possível entrar. Verifique o e-mail e a senha e tente novamente.";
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

    setBusy(true);
    message("Autenticando…", "muted");
    try {
      const { data, error } = await state.client.auth.signInWithPassword({ email, password: pass });
      if (error) throw error;
      $("authPassword").value = "";
      applySession(data && data.session);
      message("Login realizado. Nenhum dado fiscal foi enviado.", "ok");
    } catch (error) {
      message(authError(error), "err");
    } finally {
      setBusy(false);
    }
  }

  async function onLogout() {
    if (!state.configured || state.busy) return;
    setBusy(true);
    message("Encerrando sessão…", "muted");
    try {
      const { error } = await state.client.auth.signOut();
      if (error) {
        // Sem rede, encerra ao menos a sessão local; os dados fiscais não são tocados.
        try { await state.client.auth.signOut({ scope: "local" }); } catch (_) {}
        applySession(null);
        message("Sessão encerrada neste dispositivo; o servidor não confirmou. Seus dados locais foram preservados.", "warn");
      } else {
        applySession(null);
        message("Sessão encerrada. Seus dados locais foram preservados.", "ok");
      }
    } catch (error) {
      try { await state.client.auth.signOut({ scope: "local" }); } catch (_) {}
      applySession(null);
      message("Sessão encerrada neste dispositivo; houve falha de conexão. Seus dados locais foram preservados.", "warn");
    } finally {
      setBusy(false);
    }
  }

  async function init() {
    const cfg = window.FISCAL_CONFIG || {};
    const sdk = window.supabase;

    if (!sdk || typeof sdk.createClient !== "function") {
      unavailable("Biblioteca de login não carregada.");
      return;
    }
    if (!cfg.supabaseUrl || !cfg.supabasePublishableKey) {
      unavailable("Login não configurado neste ambiente.");
      return;
    }
    if (!String(cfg.supabaseUrl).startsWith("https://") ||
        !String(cfg.supabasePublishableKey).startsWith("sb_publishable_")) {
      unavailable("Configuração de login inválida; use apenas URL e chave publicável.");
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
      unavailable("Não foi possível inicializar o login.");
      return;
    }

    const form = $("loginForm");
    const logout = $("btnLogout");
    if (form) form.addEventListener("submit", onSubmit);
    if (logout) logout.addEventListener("click", onLogout);

    state.client.auth.onAuthStateChange((_event, session) => {
      applySession(session);
    });

    try {
      const { data, error } = await state.client.auth.getSession();
      if (error) throw error;
      applySession(data && data.session);
      if (!data || !data.session) {
        hint("Modo local: os dados fiscais ficam neste dispositivo. Entre para identificar a conta; nenhuma nota é enviada.");
      }
    } catch (error) {
      applySession(null);
      badge("Modo local", "local");
      hint("Não foi possível verificar a sessão agora. O modo local continua disponível.");
      message("Falha de conexão ao verificar a sessão. Tente entrar novamente quando a rede voltar.", "warn");
    } finally {
      setBusy(false);
    }
  }

  document.addEventListener("DOMContentLoaded", init);
})();

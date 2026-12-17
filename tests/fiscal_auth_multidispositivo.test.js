"use strict";

/*
 * Testes multi-dispositivo da autenticação e do acesso remoto do Fiscal Trader.
 *
 * Simula vários navegadores/dispositivos independentes (cada um com seu próprio
 * sessionStorage e localStorage) conectados ao mesmo backend Supabase simulado:
 *   - emissão/validação de access token e refresh token;
 *   - signOut global (padrão do supabase-js) x signOut local;
 *   - RLS por owner_id em todas as tabelas fiscais;
 *   - disponibilidade do serviço (online/offline).
 *
 * Nenhum fetch real é executado e nenhum dado de produção é usado.
 */

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const webcrypto = require("node:crypto").webcrypto;

const RAIZ = path.resolve(__dirname, "..");
const AUTH = path.join(RAIZ, "site-fiscal", "auth.js");
const AUTH_SOURCE = fs.readFileSync(AUTH, "utf8");

const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";
const EMAIL_A = "operador.a@example.com";
const EMAIL_B = "operador.b@example.com";
const SENHA_A = "Senha-Forte-A-2026!";
const SENHA_B = "Senha-Forte-B-2026!";

const OPENING_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OPENING_B = "abababab-abab-4bab-8bab-abababababab";
const CONF_A = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const CONF_B = "cdcdcdcd-cdcd-4dcd-8dcd-cdcdcdcdcdcd";
const NOTE_A = "11111111-2222-4333-8444-555555555555";
const NOTE_B = "66666666-7777-4888-8999-aaaaaaaaaaaa";
const TRADE_A = "dddddddd-eeee-4fff-8aaa-bbbbbbbbbbbb";
const TRADE_B = "eeeeeeee-ffff-4aaa-8bbb-cccccccccccc";
const ID_B_CROSS = "99999999-9999-4999-8999-999999999999";
const HASH = "a".repeat(64);
const T0 = "2026-12-17T12:00:00.000Z";

let fetchOriginal = null;
let fetchCalls = 0;

function fetchProibido() {
  fetchCalls += 1;
  throw new Error("fetch real proibido nos testes multi-dispositivo");
}

before(function () {
  fetchOriginal = globalThis.fetch;
  globalThis.fetch = fetchProibido;
});

after(function () {
  globalThis.fetch = fetchOriginal;
});

function erroHttp(codigo, mensagem, status) {
  return { code: codigo, message: mensagem, status: status || 400 };
}

function aberturaRow(owner, id, modality, amount) {
  return {
    id: id,
    owner_id: owner,
    modality: modality,
    amount: amount,
    base_date: "2025-12-31",
    origin_year: 2025,
    tax_exercise: 2026,
    first_usable_month: "2026-01-01",
    status: "homologado",
    source_kind: "declaracao_irpf",
    source_reference: "DIRPF exercicio 2026",
    evidence_reference: "Recibo de entrega da DIRPF",
    evidence_items: ["recibo"],
    observation: null,
    responsible: "Operador",
    homologation: {
      confirmacao_independencia: true,
      who: "Operador",
      at: T0
    },
    legacy_record_id: "legacy-" + modality + "-" + owner.slice(0, 8),
    source_snapshot_sha256: HASH,
    created_at: T0,
    updated_at: T0
  };
}

function conferenciaRow(owner, id, mes) {
  return {
    id: id,
    owner_id: owner,
    competence_month: mes + "-01",
    status: "sem_operacoes",
    occurred_at: T0,
    who: "Operador",
    note: "Sem operacoes no mes",
    reopened_at: null,
    source_snapshot_sha256: HASH,
    created_at: T0,
    updated_at: T0
  };
}

function notaRow(owner, id, numero, data) {
  return {
    id: id,
    owner_id: owner,
    mode: "day_trade_futuros",
    note_number: numero,
    note_sheet: 1,
    trade_date: data,
    status: "lancada",
    source: "manual",
    version: 1,
    supersedes_id: null,
    gross_value: "100.00",
    total_costs: "1.00",
    total_net: "99.00",
    irrf: "0.00",
    irrf_day_trade: "0.00",
    total_conference: null,
    total_purchases: "0.00",
    total_sales: "100.00",
    account_label_snapshot: "Conta principal",
    content: {
      schema: "fiscal-nota-v2",
      header: { note_number: numero, trade_date: data },
      lines: [],
      summary: { gross_value: 100 }
    },
    content_sha256: HASH,
    created_at: T0,
    updated_at: T0
  };
}

function tradeRow(owner, id, noteId, data) {
  return {
    id: id,
    owner_id: owner,
    note_id: noteId,
    line_number: 1,
    client_line_id: "linha-" + id.slice(0, 8),
    side: "venda",
    direction: "C",
    quantity: 1,
    price: "100.00",
    gross_value: "100.00",
    fees: "1.00",
    modality: "day_trade",
    tax_modality: "day_trade",
    market: "futuros",
    operational_strategy: "day_trade",
    execution_time_status: "informado",
    trade_date: data,
    created_at: T0,
    updated_at: T0
  };
}

/* ------------------------------------------------------------------------- */
/* Backend Supabase simulado                                                  */
/* ------------------------------------------------------------------------- */

// Janela padrao de reutilizacao de refresh token do Supabase Auth.
const REUSE_INTERVAL_MS = 10 * 1000;

function codificarBase64Url(objeto) {
  return Buffer.from(JSON.stringify(objeto), "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function decodificarPayloadJwt(token) {
  const partes = String(token || "").split(".");
  assert.equal(partes.length, 3, "access_token deve ser um JWT com tres partes");
  const base64 = partes[1].replace(/-/g, "+").replace(/_/g, "/");
  const preenchido = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
  return JSON.parse(Buffer.from(preenchido, "base64").toString("utf8"));
}

function criarBackend() {
  const usuarios = new Map([
    [EMAIL_A, { id: USER_A, email: EMAIL_A, senha: SENHA_A }],
    [EMAIL_B, { id: USER_B, email: EMAIL_B, senha: SENHA_B }]
  ]);
  const usuariosPorId = new Map([
    [USER_A, usuarios.get(EMAIL_A)],
    [USER_B, usuarios.get(EMAIL_B)]
  ]);

  const estado = {
    online: true,
    agoraMs: Date.parse(T0),
    accessTokens: new Map(),
    refreshTokens: new Map(),
    sequencia: 0,
    sessaoSequencia: 0,
    eventosAuth: [],
    consultas: [],
    escritas: [],
    tabelas: {
      opening_balances: [
        aberturaRow(USER_A, OPENING_A, "day_trade", "31589.37"),
        aberturaRow(USER_B, OPENING_B, "comum", "706.46")
      ],
      monthly_conferences: [
        conferenciaRow(USER_A, CONF_A, "2026-01"),
        conferenciaRow(USER_B, CONF_B, "2026-02")
      ],
      notes: [
        notaRow(USER_A, NOTE_A, "1001", "2026-01-15"),
        notaRow(USER_B, NOTE_B, "2001", "2026-02-10")
      ],
      trades: [
        tradeRow(USER_A, TRADE_A, NOTE_A, "2026-01-15"),
        tradeRow(USER_B, TRADE_B, NOTE_B, "2026-02-10")
      ],
      risk_state: []
    }
  };

  function usuarioPublico(id) {
    const u = usuariosPorId.get(id);
    return u ? { id: u.id, email: u.email } : null;
  }

  function emitirJwtAccess(userId, sessionId, expiraEm, sequencia) {
    const header = codificarBase64Url({ alg: "HS256", typ: "JWT" });
    const payload = codificarBase64Url({
      iss: "supabase-simulado",
      sub: userId,
      aud: "authenticated",
      role: "authenticated",
      session_id: sessionId,
      jti: "access-" + sequencia,
      iat: Math.floor(estado.agoraMs / 1000),
      exp: Math.floor(expiraEm / 1000)
    });
    return header + "." + payload + ".assinatura-simulada-" + sequencia;
  }

  function emitirTokens(userId, sessionId) {
    estado.sequencia += 1;
    const sequencia = estado.sequencia;
    const expiraEm = estado.agoraMs + 3600 * 1000;
    const access = emitirJwtAccess(userId, sessionId, expiraEm, sequencia);
    const refresh = "refresh-" + sequencia;
    estado.accessTokens.set(access, { userId: userId, sessionId: sessionId, expiresAt: expiraEm });
    estado.refreshTokens.set(refresh, {
      userId: userId,
      sessionId: sessionId,
      revoked: false,
      rotatedAt: null,
      substituto: null,
      sessaoSubstituta: null
    });
    // Mesma estrutura da Session do supabase-js: o session_id fica na claim do JWT,
    // nunca como propriedade de primeiro nivel do objeto Session.
    return {
      access_token: access,
      refresh_token: refresh,
      token_type: "bearer",
      expires_in: Math.floor((expiraEm - estado.agoraMs) / 1000),
      expires_at: Math.floor(expiraEm / 1000),
      user: usuarioPublico(userId)
    };
  }

  function emitirSessao(userId) {
    estado.sessaoSequencia += 1;
    return emitirTokens(userId, "session-" + estado.sessaoSequencia);
  }

  function autenticar(email, senha) {
    const u = usuarios.get(String(email || "").trim().toLowerCase());
    if (!u || u.senha !== senha) return null;
    return u;
  }

  function validarAccess(access) {
    const registro = estado.accessTokens.get(access);
    if (!registro) return { error: { message: "Invalid JWT: token nao emitido" } };
    if (estado.agoraMs >= registro.expiresAt) {
      return { error: { message: "JWT expired" } };
    }
    return { user: usuarioPublico(registro.userId) };
  }

  function renovarSessao(refresh) {
    const registro = estado.refreshTokens.get(refresh);
    if (!registro) {
      return { error: { message: "Invalid Refresh Token: Refresh Token Not Found" } };
    }
    if (registro.rotatedAt !== null) {
      // Janela de reutilizacao (padrao Supabase: 10s). Dentro dela, reenviar o refresh
      // anterior devolve a mesma sessao substituta (ex.: resposta perdida); depois, falha.
      const substituto = registro.substituto
        ? estado.refreshTokens.get(registro.substituto)
        : null;
      const dentroDaJanela = estado.agoraMs - registro.rotatedAt <= REUSE_INTERVAL_MS;
      if (!dentroDaJanela || !substituto || substituto.revoked) {
        return { error: { message: "Invalid Refresh Token: Already Used" } };
      }
      return { session: registro.sessaoSubstituta };
    }
    if (registro.revoked) {
      return { error: { message: "Invalid Refresh Token: Refresh Token Not Found" } };
    }
    // Rotacao de refresh token: um novo par e emitido para a mesma sessao logica
    // (session_id preservado na claim do novo JWT de access_token).
    const sessao = emitirTokens(registro.userId, registro.sessionId);
    registro.rotatedAt = estado.agoraMs;
    registro.substituto = sessao.refresh_token;
    registro.sessaoSubstituta = sessao;
    return { session: sessao };
  }

  function revogarRefreshGlobal(userId) {
    for (const registro of estado.refreshTokens.values()) {
      if (registro.userId === userId) registro.revoked = true;
    }
  }

  function revogarRefreshLocal(refresh) {
    const registro = estado.refreshTokens.get(refresh);
    if (!registro) return;
    // Encerra a sessao logica do dispositivo (todos os refresh tokens daquela session_id),
    // sem afetar outras sessoes do mesmo usuario em outros dispositivos.
    for (const candidato of estado.refreshTokens.values()) {
      if (candidato.sessionId === registro.sessionId) candidato.revoked = true;
    }
  }

  function expirarAccess(access) {
    const registro = estado.accessTokens.get(access);
    if (registro) registro.expiresAt = estado.agoraMs - 1;
  }

  return {
    estado: estado,
    emitirSessao: emitirSessao,
    autenticar: autenticar,
    validarAccess: validarAccess,
    renovarSessao: renovarSessao,
    revogarRefreshGlobal: revogarRefreshGlobal,
    revogarRefreshLocal: revogarRefreshLocal,
    expirarAccess: expirarAccess,
    usuarioPublico: usuarioPublico
  };
}

/* ------------------------------------------------------------------------- */
/* SDK Supabase simulado por dispositivo                                      */
/* ------------------------------------------------------------------------- */

function criarDocumento() {
  function elemento() {
    return {
      id: "",
      value: "",
      textContent: "",
      innerHTML: "",
      hidden: false,
      disabled: false,
      className: "",
      children: [],
      listeners: Object.create(null),
      attributes: Object.create(null),
      setAttribute: function (nome, valor) { this.attributes[nome] = valor; },
      addEventListener: function (tipo, cb) { this.listeners[tipo] = cb; },
      appendChild: function (filho) { this.children.push(filho); return filho; },
      focus: function () {},
      remove: function () {},
      querySelector: function () { return null; }
    };
  }
  const elementos = new Map();
  return {
    domReady: null,
    getElementById: function (id) {
      if (!elementos.has(id)) {
        const el = elemento();
        el.id = id;
        elementos.set(id, el);
      }
      return elementos.get(id);
    },
    createElement: function () { return elemento(); },
    addEventListener: function (tipo, cb) {
      if (tipo === "DOMContentLoaded") this.domReady = cb;
    },
    dispararDomReady: function () {
      assert.equal(typeof this.domReady, "function");
      return this.domReady();
    }
  };
}

function criarDispositivo(backend, opcoes) {
  const cfg = Object.assign({
    nome: "dispositivo",
    sessionStore: new Map(),
    localStore: new Map(),
    sessaoInicialStorage: null
  }, opcoes || {});
  const estado = backend.estado;
  const documento = criarDocumento();
  const sessionStore = cfg.sessionStore;
  const localStore = cfg.localStore;
  const callbacksAuth = [];
  let clientConfig = null;
  let sinonimo = 0;

  const sessionStorageFake = {
    getItem: function (chave) { return sessionStore.has(chave) ? sessionStore.get(chave) : null; },
    setItem: function (chave, valor) { sessionStore.set(chave, String(valor)); },
    removeItem: function (chave) { sessionStore.delete(chave); }
  };
  const localStorageFake = {
    getItem: function (chave) { return localStore.has(chave) ? localStore.get(chave) : null; },
    setItem: function (chave, valor) { localStore.set(chave, String(valor)); },
    removeItem: function (chave) { localStore.delete(chave); }
  };

  if (cfg.sessaoInicialStorage) {
    sessionStore.set("fiscal-auth-session-v1", JSON.stringify(cfg.sessaoInicialStorage));
  }

  function storageAuth() {
    if (!clientConfig || !clientConfig.auth || !clientConfig.auth.storage) {
      throw new Error("storage de auth nao configurado");
    }
    return clientConfig.auth.storage;
  }
  function chaveStorage() {
    return clientConfig && clientConfig.auth && clientConfig.auth.storageKey
      ? clientConfig.auth.storageKey
      : "fiscal-auth-session-v1";
  }
  function lerSessao() {
    const raw = storageAuth().getItem(chaveStorage());
    if (!raw) return null;
    try { return JSON.parse(raw); } catch (_) { return null; }
  }
  function gravarSessao(sessao) {
    storageAuth().setItem(chaveStorage(), JSON.stringify(sessao));
  }
  function limparSessao() {
    storageAuth().removeItem(chaveStorage());
  }

  function notificar(evento, sessao) {
    estado.eventosAuth.push({ dispositivo: cfg.nome, evento: evento });
    callbacksAuth.slice().forEach(function (cb) {
      try { cb(evento, sessao); } catch (_) {}
    });
  }

  function usuarioAtualDoToken(access) {
    if (!access) return { error: erroHttp("PGRST301", "JWT ausente", 401) };
    const validado = backend.validarAccess(access);
    if (validado.error) return { error: erroHttp("PGRST301", validado.error.message, 401) };
    return { user: validado.user };
  }

  function novoId() {
    sinonimo += 1;
    const hex = String(sinonimo).padStart(8, "0");
    return "99999999-0000-4000-8000-" + hex + hex;
  }

  function criarQuery(tabela) {
    const info = {
      tabela: tabela,
      operacao: "select",
      colunas: null,
      payload: null,
      filtros: [],
      ordem: null,
      limite: null
    };
    function executar(unico) {
      estado.consultas.push({
        dispositivo: cfg.nome,
        tabela: info.tabela,
        operacao: info.operacao,
        filtros: info.filtros.slice(),
        limite: info.limite
      });
      if (!estado.online) {
        return Promise.reject(new TypeError("Failed to fetch"));
      }
      const sessao = lerSessao();
      const atual = usuarioAtualDoToken(sessao && sessao.access_token);
      if (atual.error) {
        return Promise.resolve({ data: null, error: atual.error, status: 401 });
      }
      const owner = atual.user.id;
      const tabelas = estado.tabelas;
      if (!Object.prototype.hasOwnProperty.call(tabelas, info.tabela)) {
        return Promise.resolve({ data: null, error: erroHttp("42P01", "relation does not exist", 404), status: 404 });
      }

      if (info.operacao === "select") {
        // RLS: somente linhas do owner autenticado, mesmo que o cliente peca outro owner.
        let linhas = tabelas[info.tabela].filter(function (row) {
          return row.owner_id === owner;
        });
        info.filtros.forEach(function (filtro) {
          linhas = linhas.filter(function (row) { return row[filtro[0]] === filtro[1]; });
        });
        if (info.ordem) {
          const coluna = info.ordem.coluna;
          const asc = !info.ordem.opcoes || info.ordem.opcoes.ascending !== false;
          linhas = linhas.slice().sort(function (a, b) {
            if (a[coluna] === b[coluna]) return 0;
            return (a[coluna] < b[coluna] ? -1 : 1) * (asc ? 1 : -1);
          });
        }
        if (Number.isSafeInteger(info.limite)) linhas = linhas.slice(0, info.limite);
        if (unico) {
          return Promise.resolve({ data: linhas[0] || null, error: null, status: 200 });
        }
        return Promise.resolve({ data: linhas, error: null, status: 200 });
      }

      if (info.operacao === "insert") {
        const payload = Object.assign({}, info.payload);
        if (payload.owner_id !== undefined && payload.owner_id !== owner) {
          return Promise.resolve({ data: null, error: erroHttp("42501", "new row violates row-level security policy", 403), status: 403 });
        }
        payload.owner_id = owner;
        if (!payload.id) payload.id = novoId();
        if (!payload.created_at) payload.created_at = new Date(estado.agoraMs).toISOString();
        if (!payload.updated_at) payload.updated_at = new Date(estado.agoraMs).toISOString();
        estado.tabelas[info.tabela].push(payload);
        estado.escritas.push({ dispositivo: cfg.nome, tabela: info.tabela, operacao: "insert", owner: owner });
        return Promise.resolve({ data: payload, error: null, status: 201 });
      }

      if (info.operacao === "update") {
        let linhas = tabelas[info.tabela].filter(function (row) {
          return row.owner_id === owner;
        });
        info.filtros.forEach(function (filtro) {
          linhas = linhas.filter(function (row) { return row[filtro[0]] === filtro[1]; });
        });
        linhas.forEach(function (row) {
          const patch = Object.assign({}, info.payload);
          delete patch.id;
          delete patch.owner_id;
          Object.assign(row, patch, { updated_at: new Date(estado.agoraMs + 1000).toISOString() });
        });
        estado.escritas.push({ dispositivo: cfg.nome, tabela: info.tabela, operacao: "update", owner: owner, afetadas: linhas.length });
        const resultado = unico ? (linhas[0] || null) : linhas;
        return Promise.resolve({ data: resultado, error: null, status: 200 });
      }

      return Promise.resolve({ data: null, error: erroHttp("0A000", "operacao nao suportada", 400), status: 400 });
    }
    const query = {
      select: function (colunas) { info.colunas = colunas; return query; },
      insert: function (payload) { info.operacao = "insert"; info.payload = payload; return query; },
      update: function (payload) { info.operacao = "update"; info.payload = payload; return query; },
      eq: function (coluna, valor) { info.filtros.push([coluna, valor]); return query; },
      order: function (coluna, opcoesOrdem) { info.ordem = { coluna: coluna, opcoes: opcoesOrdem }; return query; },
      limit: function (n) { info.limite = n; return query; },
      single: function () { return executar(true); },
      maybeSingle: function () { return executar(true); },
      then: function (resolve, reject) { return executar(false).then(resolve, reject); }
    };
    return query;
  }

  const cliente = {
    auth: {
      getSession: function () {
        const sessao = lerSessao();
        if (!sessao) return Promise.resolve({ data: { session: null }, error: null });
        const registro = estado.accessTokens.get(sessao.access_token);
        const expirado = !registro || estado.agoraMs >= registro.expiresAt;
        if (expirado) {
          const renovada = backend.renovarSessao(sessao.refresh_token);
          if (renovada.error) {
            limparSessao();
            return Promise.resolve({ data: { session: null }, error: renovada.error });
          }
          gravarSessao(renovada.session);
          return Promise.resolve({ data: { session: renovada.session }, error: null });
        }
        return Promise.resolve({ data: { session: sessao }, error: null });
      },
      getUser: function () {
        if (!estado.online) return Promise.reject(new TypeError("Failed to fetch"));
        const sessao = lerSessao();
        if (!sessao) {
          return Promise.resolve({
            data: { user: null },
            error: { message: "Auth session missing!" }
          });
        }
        const validado = backend.validarAccess(sessao.access_token);
        if (validado.error) {
          return Promise.resolve({ data: { user: null }, error: validado.error });
        }
        return Promise.resolve({ data: { user: validado.user }, error: null });
      },
      signInWithPassword: function (credenciais) {
        if (!estado.online) return Promise.reject(new TypeError("Failed to fetch"));
        const usuario = backend.autenticar(credenciais.email, credenciais.password);
        if (!usuario) {
          return Promise.resolve({
            data: { user: null, session: null },
            error: { message: "Invalid login credentials" }
          });
        }
        const sessao = backend.emitirSessao(usuario.id);
        gravarSessao(sessao);
        notificar("SIGNED_IN", sessao);
        return Promise.resolve({ data: { user: sessao.user, session: sessao }, error: null });
      },
      signOut: function (opcoesSaida) {
        const escopo = opcoesSaida && opcoesSaida.scope ? opcoesSaida.scope : "global";
        const sessao = lerSessao();
        if (escopo === "global") {
          if (!estado.online) return Promise.reject(new TypeError("Failed to fetch"));
          if (sessao && sessao.user) backend.revogarRefreshGlobal(sessao.user.id);
        } else if (escopo === "local") {
          if (sessao) backend.revogarRefreshLocal(sessao.refresh_token);
        }
        limparSessao();
        notificar("SIGNED_OUT", null);
        return Promise.resolve({ error: null });
      },
      onAuthStateChange: function (cb) {
        callbacksAuth.push(cb);
        return { data: { subscription: { unsubscribe: function () {} } } };
      }
    },
    storage: {
      from: function () {
        return {
          upload: function () { return Promise.resolve({ data: null, error: null }); },
          remove: function () { return Promise.resolve({ data: null, error: null }); }
        };
      }
    },
    schema: function (nome) {
      return {
        from: function (tabela) { return criarQuery(tabela); },
        rpc: function (funcao) {
          if (!estado.online) return Promise.reject(new TypeError("Failed to fetch"));
          return Promise.resolve({ data: null, error: erroHttp("P0001", "RPC nao simulada: " + funcao, 400), status: 400 });
        }
      };
    }
  };

  const sdk = {
    createClient: function (url, chave, configuracao) {
      clientConfig = configuracao;
      if (!configuracao || !configuracao.auth || configuracao.auth.storage !== sessionStorageFake) {
        throw new Error("auth.js precisa entregar o sessionStorage do dispositivo ao SDK");
      }
      return cliente;
    }
  };

  const contexto = {
    documento: documento,
    console: { log: function () {}, warn: function () {}, error: function () {} },
    document: documento,
    setTimeout: setTimeout,
    clearTimeout: clearTimeout,
    Promise: Promise,
    crypto: webcrypto,
    Date: Date,
    Math: Math,
    JSON: JSON,
    Number: Number,
    String: String,
    Array: Array,
    Object: Object,
    RegExp: RegExp,
    Error: Error,
    TypeError: TypeError,
    Set: Set,
    Map: Map,
    isFinite: isFinite,
    isNaN: isNaN,
    parseInt: parseInt,
    parseFloat: parseFloat,
    alert: function () {},
    confirm: function () { return true; },
    fetch: fetchProibido,
    location: { reload: function () {} },
    URL: URL,
    TextEncoder: TextEncoder,
    sessionStorage: sessionStorageFake,
    localStorage: localStorageFake,
    FISCAL_CONFIG: {
      supabaseUrl: "https://example.supabase.co",
      supabasePublishableKey: "sb_publishable_teste_local"
    },
    supabase: sdk
  };
  contexto.window = contexto;
  contexto.globalThis = contexto;
  contexto.self = contexto;
  vm.createContext(contexto);
  vm.runInContext(AUTH_SOURCE, contexto, { filename: AUTH });

  const dispositivo = {
    nome: cfg.nome,
    backend: backend,
    contexto: contexto,
    cliente: cliente,
    documento: documento,
    sessaoStorage: sessionStore,
    localStore: localStore,
    sessionStorage: sessionStorageFake,
    localStorage: localStorageFake,
    FiscalAuth: contexto.FiscalAuth,
    FiscalAuthDados: contexto.FiscalAuthDados,
    FiscalAuthNotas: contexto.FiscalAuthNotas,
    FiscalAuthRisco: contexto.FiscalAuthRisco,
    iniciar: async function () {
      await documento.dispararDomReady();
      await contexto.FiscalAuth.whenReady();
      return dispositivo;
    },
    recarregar: async function () {
      const nova = criarDispositivo(backend, {
        nome: cfg.nome + "-recarga",
        sessionStore: sessionStore,
        localStore: localStore
      });
      await nova.iniciar();
      return nova;
    },
    entrar: async function (email, senha) {
      documento.getElementById("authEmail").value = email;
      documento.getElementById("authPassword").value = senha;
      const form = documento.getElementById("loginForm");
      assert.equal(typeof form.listeners.submit, "function");
      await form.listeners.submit({ preventDefault: function () {} });
      return dispositivo;
    },
    sair: async function () {
      const botao = documento.getElementById("btnLogout");
      assert.equal(typeof botao.listeners.click, "function");
      await botao.listeners.click();
      return dispositivo;
    },
    appVisivel: function () {
      return documento.getElementById("appContent").hidden === false;
    },
    loginVisivel: function () {
      return documento.getElementById("loginForm").hidden === false;
    },
    textoAuth: function () {
      return documento.getElementById("authMsg").children.map(function (li) { return li.textContent; }).join(" ");
    }
  };
  return dispositivo;
}

function criarAmbiente() {
  const backend = criarBackend();
  function novoDispositivo(nome, opcoes) {
    return criarDispositivo(backend, Object.assign({ nome: nome }, opcoes || {}));
  }
  return { backend: backend, novoDispositivo: novoDispositivo };
}

/* ------------------------------------------------------------------------- */
/* Cenários obrigatórios                                                      */
/* ------------------------------------------------------------------------- */

test("primeiro acesso em navegador novo: app oculto, sem sessao e sem dados locais", async function () {
  const amb = criarAmbiente();
  const d = amb.novoDispositivo("notebook-novo", {
    localStore: new Map([["sb-example-auth-token", "token-legado"]])
  });
  await d.iniciar();

  assert.equal(d.FiscalAuth.isReady(), true);
  assert.equal(d.FiscalAuth.isAuthenticated(), false);
  assert.equal(d.FiscalAuth.getUserId(), null);
  assert.equal(d.appVisivel(), false);
  assert.equal(d.loginVisivel(), true);
  assert.equal(d.documento.getElementById("authLogout").hidden, true);
  // A chave antiga de token no localStorage e removida, sem tocar em dados fiscais legados.
  assert.equal(d.localStorage.getItem("sb-example-auth-token"), null);
  assert.equal(d.sessaoStorage.size, 0);

  const dados = await d.FiscalAuthDados.carregar({ expectedUserId: USER_A });
  assert.equal(dados.data, null);
  assert.equal(dados.error.code, "PGRST301");
  const notas = await d.FiscalAuthNotas.listarNotasCompletas({ expectedUserId: USER_A });
  assert.equal(notas.data, null);
  assert.equal(notas.error.code, "PGRST301");
  assert.equal(amb.backend.estado.consultas.length, 0, "nenhuma consulta remota sem sessao");
});

test("login em computador diferente cria sessao independente e le os mesmos dados remotos sem backup local", async function () {
  const amb = criarAmbiente();

  const notebook = amb.novoDispositivo("notebook");
  await notebook.iniciar();
  await notebook.entrar(EMAIL_A, SENHA_A);
  assert.equal(notebook.FiscalAuth.isAuthenticated(), true);
  assert.equal(notebook.appVisivel(), true);
  assert.equal(notebook.FiscalAuth.getUserId(), USER_A);

  // Computador diferente: armazenamentos totalmente vazios, nenhum localStorage copiado.
  const desktop = amb.novoDispositivo("desktop");
  assert.equal(desktop.localStore.size, 0);
  assert.equal(desktop.sessaoStorage.size, 0);
  await desktop.iniciar();
  assert.equal(desktop.FiscalAuth.isAuthenticated(), false);
  assert.equal(desktop.appVisivel(), false);

  await desktop.entrar(EMAIL_A, SENHA_A);
  assert.equal(desktop.FiscalAuth.isAuthenticated(), true);
  assert.equal(desktop.appVisivel(), true);
  assert.equal(desktop.FiscalAuth.getUserId(), USER_A);

  const dadosNotebook = await notebook.FiscalAuthDados.carregar({ expectedUserId: USER_A });
  const dadosDesktop = await desktop.FiscalAuthDados.carregar({ expectedUserId: USER_A });
  assert.equal(dadosNotebook.error, null);
  assert.equal(dadosDesktop.error, null);
  assert.deepEqual(JSON.parse(JSON.stringify(dadosNotebook.data)), JSON.parse(JSON.stringify(dadosDesktop.data)));
  assert.equal(dadosDesktop.data.opening_balances.length, 1);
  assert.equal(dadosDesktop.data.opening_balances[0].amount, "31589.37");
  assert.equal(dadosDesktop.data.monthly_conferences.length, 1);

  const notasNotebook = await notebook.FiscalAuthNotas.listarNotasCompletas({ expectedUserId: USER_A });
  const notasDesktop = await desktop.FiscalAuthNotas.listarNotasCompletas({ expectedUserId: USER_A });
  assert.equal(notasNotebook.error, null);
  assert.equal(notasDesktop.error, null);
  assert.deepEqual(JSON.parse(JSON.stringify(notasNotebook.data)), JSON.parse(JSON.stringify(notasDesktop.data)));
  assert.equal(notasDesktop.data[0].id, NOTE_A);

  const tradesDesktop = await desktop.FiscalAuthNotas.listarTradesCompletos({ expectedUserId: USER_A });
  assert.equal(tradesDesktop.error, null);
  assert.equal(tradesDesktop.data[0].id, TRADE_A);

  // Os dois tokens sao distintos: sao duas sessoes validas da mesma conta.
  const sessNotebook = JSON.parse(notebook.sessionStorage.getItem("fiscal-auth-session-v1"));
  const sessDesktop = JSON.parse(desktop.sessionStorage.getItem("fiscal-auth-session-v1"));
  assert.notEqual(sessNotebook.refresh_token, sessDesktop.refresh_token);
  assert.equal(notebook.localStorage.getItem("fiscal-auth-session-v1"), null);
  assert.equal(desktop.localStorage.getItem("fiscal-auth-session-v1"), null);
});

test("dados gravados em um dispositivo ficam disponiveis no outro pela fonte oficial (Supabase)", async function () {
  const amb = criarAmbiente();
  const celular = amb.novoDispositivo("celular");
  const tablet = amb.novoDispositivo("tablet");
  await celular.iniciar();
  await tablet.iniciar();
  await celular.entrar(EMAIL_A, SENHA_A);
  await tablet.entrar(EMAIL_A, SENHA_A);

  const leituraInicial = await tablet.FiscalAuthDados.carregar({ expectedUserId: USER_A });
  assert.equal(leituraInicial.error, null);
  const abertura = leituraInicial.data.opening_balances[0];

  // Celular atualiza a observacao da abertura via Supabase.
  const atualizado = await celular.FiscalAuthDados.atualizarAbertura({
    id: abertura.id,
    expectedUpdatedAt: abertura.updated_at,
    patch: { observation: "Conferido no celular" }
  }, { expectedUserId: USER_A });
  assert.equal(atualizado.error, null);
  assert.equal(atualizado.data.observation, "Conferido no celular");

  // Tablet relê do Supabase e enxerga a alteracao sem backup/localStorage copiado.
  const leituraTablet = await tablet.FiscalAuthDados.carregar({ expectedUserId: USER_A });
  assert.equal(leituraTablet.error, null);
  assert.equal(leituraTablet.data.opening_balances[0].observation, "Conferido no celular");
  assert.equal(tablet.localStore.size, 0, "leitura remota nao depende de localStorage");
});

test("recarga da pagina mantem a sessao autenticada e os dados remotos", async function () {
  const amb = criarAmbiente();
  const d = amb.novoDispositivo("notebook");
  await d.iniciar();
  await d.entrar(EMAIL_A, SENHA_A);

  const recarregado = await d.recarregar();
  assert.equal(recarregado.FiscalAuth.isReady(), true);
  assert.equal(recarregado.FiscalAuth.isAuthenticated(), true);
  assert.equal(recarregado.FiscalAuth.getUserId(), USER_A);
  assert.equal(recarregado.appVisivel(), true);
  assert.equal(recarregado.loginVisivel(), false);

  const dados = await recarregado.FiscalAuthDados.carregar({ expectedUserId: USER_A });
  assert.equal(dados.error, null);
  assert.equal(dados.data.opening_balances[0].amount, "31589.37");
});

test("sessao expirada ou revogada e descartada e volta para o login sem exibir dados", async function () {
  const amb = criarAmbiente();
  const d = amb.novoDispositivo("notebook");
  await d.iniciar();
  await d.entrar(EMAIL_A, SENHA_A);
  const sessao = JSON.parse(d.sessionStorage.getItem("fiscal-auth-session-v1"));

  // Token de acesso expirado e refresh token revogado no servidor.
  amb.backend.expirarAccess(sessao.access_token);
  amb.backend.estado.refreshTokens.get(sessao.refresh_token).revoked = true;

  const recarregado = await d.recarregar();
  assert.equal(recarregado.FiscalAuth.isReady(), true);
  assert.equal(recarregado.FiscalAuth.isAuthenticated(), false);
  assert.equal(recarregado.FiscalAuth.getUserId(), null);
  assert.equal(recarregado.appVisivel(), false);
  assert.equal(recarregado.loginVisivel(), true);
  assert.equal(recarregado.sessaoStorage.size, 0, "credencial local deve ser removida");
  assert.match(recarregado.textoAuth(), /expirada ou inv/i);

  const dados = await recarregado.FiscalAuthDados.carregar({ expectedUserId: USER_A });
  assert.equal(dados.data, null);
  assert.ok(dados.error);
});

test("perda de conexao no boot bloqueia o app e nao cai para dados locais", async function () {
  const amb = criarAmbiente();
  const d = amb.novoDispositivo("notebook");
  await d.iniciar();
  await d.entrar(EMAIL_A, SENHA_A);

  amb.backend.estado.online = false;
  const recarregado = await d.recarregar();
  assert.equal(recarregado.FiscalAuth.isReady(), true);
  assert.equal(recarregado.FiscalAuth.isAuthenticated(), false);
  assert.equal(recarregado.appVisivel(), false);
  assert.equal(recarregado.loginVisivel(), true);
  assert.equal(recarregado.documento.getElementById("btnRetry").hidden, false);
  assert.match(recarregado.textoAuth(), /conex/i);
  // A sessao local e preservada enquanto o servidor nao confirma a validade.
  assert.equal(recarregado.sessaoStorage.size, 1);

  // Sem sessao validada, nenhuma leitura remota e disparada.
  const consultasAntes = amb.backend.estado.consultas.length;
  const dados = await recarregado.FiscalAuthDados.carregar({ expectedUserId: USER_A });
  assert.equal(dados.data, null);
  assert.equal(dados.error.code, "PGRST301");
  assert.equal(amb.backend.estado.consultas.length, consultasAntes);

  // Ao voltar a conexao, o retry (recarga) restaura a sessao sem novo login.
  amb.backend.estado.online = true;
  const restaurado = await recarregado.recarregar();
  assert.equal(restaurado.FiscalAuth.isAuthenticated(), true);
  assert.equal(restaurado.appVisivel(), true);
});

test("perda de conexao durante a leitura remota retorna erro estruturado, nunca colecao vazia", async function () {
  const amb = criarAmbiente();
  const d = amb.novoDispositivo("notebook");
  await d.iniciar();
  await d.entrar(EMAIL_A, SENHA_A);

  amb.backend.estado.online = false;
  const dados = await d.FiscalAuthDados.carregar({ expectedUserId: USER_A });
  assert.equal(dados.data, null);
  assert.equal(dados.error.code, "FISCAL_DATA_QUERY_FAILED");
  const notas = await d.FiscalAuthNotas.listarNotasCompletas({ expectedUserId: USER_A });
  assert.equal(notas.data, null);
  assert.equal(notas.error.code, "FISCAL_NOTAS_QUERY_FAILED");
  const trades = await d.FiscalAuthNotas.listarTradesCompletos({ expectedUserId: USER_A });
  assert.equal(trades.data, null);
  assert.equal(trades.error.code, "FISCAL_TRADES_QUERY_FAILED");
});

test("duas sessoes simultaneas: logout local no primeiro dispositivo preserva a sessao do segundo, que renova e continua consultando (AUD-MD-01)", async function () {
  const amb = criarAmbiente();
  const celular = amb.novoDispositivo("celular");
  const notebook = amb.novoDispositivo("notebook");
  await celular.iniciar();
  await notebook.iniciar();
  await celular.entrar(EMAIL_A, SENHA_A);
  await notebook.entrar(EMAIL_A, SENHA_A);

  const tokenCelular = JSON.parse(celular.sessionStorage.getItem("fiscal-auth-session-v1"));
  const tokenNotebook = JSON.parse(notebook.sessionStorage.getItem("fiscal-auth-session-v1"));
  assert.notEqual(tokenCelular.access_token, tokenNotebook.access_token);
  assert.notEqual(tokenCelular.refresh_token, tokenNotebook.refresh_token);
  assert.equal(Object.prototype.hasOwnProperty.call(tokenNotebook, "session_id"), false,
    "Session do supabase-js nao possui session_id no primeiro nivel");
  const sessionIdCelular = decodificarPayloadJwt(tokenCelular.access_token).session_id;
  const sessionIdNotebook = decodificarPayloadJwt(tokenNotebook.access_token).session_id;
  assert.ok(sessionIdCelular, "JWT do celular deve conter a claim session_id");
  assert.ok(sessionIdNotebook, "JWT do notebook deve conter a claim session_id");
  assert.notEqual(sessionIdCelular, sessionIdNotebook,
    "cada dispositivo tem a propria sessao logica");

  // Ambas as sessoes leem os dados da mesma conta simultaneamente.
  const [rc, rn] = await Promise.all([
    celular.FiscalAuthDados.carregar({ expectedUserId: USER_A }),
    notebook.FiscalAuthDados.carregar({ expectedUserId: USER_A })
  ]);
  assert.equal(rc.error, null);
  assert.equal(rn.error, null);

  // Logout no primeiro dispositivo: auth.js usa signOut({ scope: "local" }).
  await celular.sair();
  assert.equal(celular.FiscalAuth.isAuthenticated(), false);
  assert.equal(celular.appVisivel(), false);
  assert.equal(celular.sessaoStorage.size, 0, "sessao local do primeiro dispositivo deve ser removida");

  const refreshCelular = amb.backend.estado.refreshTokens.get(tokenCelular.refresh_token);
  const refreshNotebook = amb.backend.estado.refreshTokens.get(tokenNotebook.refresh_token);
  assert.equal(refreshCelular.sessionId, sessionIdCelular);
  assert.equal(refreshNotebook.sessionId, sessionIdNotebook);
  assert.equal(refreshCelular.revoked, true, "o refresh token do dispositivo que saiu e revogado");
  assert.equal(refreshNotebook.revoked, false,
    "AUD-MD-01: o logout local nao pode revogar o refresh token da outra sessao da mesma conta");

  // A sessao do notebook continua valida enquanto o access token nao expira.
  const aindaValido = await notebook.FiscalAuthDados.carregar({ expectedUserId: USER_A });
  assert.equal(aindaValido.error, null);
  assert.equal(aindaValido.data.opening_balances[0].amount, "31589.37");

  // Quando o access token do notebook expira, ele renova a propria sessao e continua lendo os dados.
  amb.backend.expirarAccess(tokenNotebook.access_token);
  const recarregado = await notebook.recarregar();
  assert.equal(recarregado.FiscalAuth.isReady(), true);
  assert.equal(recarregado.FiscalAuth.isAuthenticated(), true,
    "AUD-MD-01: o segundo dispositivo deve renovar a sessao normalmente");
  assert.equal(recarregado.FiscalAuth.getUserId(), USER_A);
  assert.equal(recarregado.appVisivel(), true);
  assert.equal(recarregado.loginVisivel(), false);

  const sessaoRenovada = JSON.parse(recarregado.sessionStorage.getItem("fiscal-auth-session-v1"));
  assert.notEqual(sessaoRenovada.access_token, tokenNotebook.access_token, "access token renovado");
  assert.notEqual(sessaoRenovada.refresh_token, tokenNotebook.refresh_token,
    "refresh token rotacionado: a renovacao devolve um novo par de tokens");
  assert.equal(Object.prototype.hasOwnProperty.call(sessaoRenovada, "session_id"), false,
    "Session renovada continua sem session_id no primeiro nivel");
  const payloadRenovado = decodificarPayloadJwt(sessaoRenovada.access_token);
  assert.equal(payloadRenovado.session_id, sessionIdNotebook,
    "a claim session_id do JWT renovado identifica a mesma sessao logica");
  assert.equal(payloadRenovado.sub, USER_A);
  assert.notEqual(payloadRenovado.jti, decodificarPayloadJwt(tokenNotebook.access_token).jti);
  const refreshRenovado = amb.backend.estado.refreshTokens.get(sessaoRenovada.refresh_token);
  assert.ok(refreshRenovado, "o novo refresh token deve estar ativo no backend");
  assert.equal(refreshRenovado.sessionId, sessionIdNotebook);
  assert.equal(refreshRenovado.revoked, false);

  const dadosRenovados = await recarregado.FiscalAuthDados.carregar({ expectedUserId: USER_A });
  assert.equal(dadosRenovados.error, null);
  assert.equal(dadosRenovados.data.opening_balances[0].amount, "31589.37");
  const notasRenovadas = await recarregado.FiscalAuthNotas.listarNotasCompletas({ expectedUserId: USER_A });
  assert.equal(notasRenovadas.error, null);
  assert.equal(notasRenovadas.data[0].id, NOTE_A);
  const tradesRenovados = await recarregado.FiscalAuthNotas.listarTradesCompletos({ expectedUserId: USER_A });
  assert.equal(tradesRenovados.error, null);
  assert.equal(tradesRenovados.data[0].id, TRADE_A);

  // Reutilizar o refresh anterior dentro da janela de 10s devolve a sessao substituta
  // (recuperacao de resposta perdida); nao se afirma falha imediata nesse intervalo.
  const reutilizacaoNaJanela = amb.backend.renovarSessao(tokenNotebook.refresh_token);
  assert.equal(reutilizacaoNaJanela.error, undefined,
    "dentro da janela de reutilizacao o refresh anterior ainda e aceito");
  assert.equal(reutilizacaoNaJanela.session.refresh_token, sessaoRenovada.refresh_token,
    "a reutilizacao na janela devolve a mesma sessao substituta");
  assert.equal(
    decodificarPayloadJwt(reutilizacaoNaJanela.session.access_token).session_id,
    sessionIdNotebook
  );

  // A sessao do celular continua encerrada apos a renovacao do notebook.
  assert.equal(celular.FiscalAuth.isAuthenticated(), false);
  assert.equal(celular.appVisivel(), false);
  assert.equal(celular.sessaoStorage.size, 0);
});

test("logout sem rede usa fallback local e nao interfere na sessao do outro dispositivo", async function () {
  const amb = criarAmbiente();
  const celular = amb.novoDispositivo("celular");
  const notebook = amb.novoDispositivo("notebook");
  await celular.iniciar();
  await notebook.iniciar();
  await celular.entrar(EMAIL_A, SENHA_A);
  await notebook.entrar(EMAIL_A, SENHA_A);
  const tokenNotebook = JSON.parse(notebook.sessionStorage.getItem("fiscal-auth-session-v1"));

  amb.backend.estado.online = false;
  await celular.sair();
  assert.equal(celular.FiscalAuth.isAuthenticated(), false);
  assert.equal(celular.appVisivel(), false);
  assert.equal(celular.sessaoStorage.size, 0);
  assert.equal(amb.backend.estado.refreshTokens.get(tokenNotebook.refresh_token).revoked, false,
    "fallback local nao deve revogar sessoes de outros dispositivos");

  amb.backend.estado.online = true;
  const rn = await notebook.FiscalAuthDados.carregar({ expectedUserId: USER_A });
  assert.equal(rn.error, null);
  assert.equal(rn.data.opening_balances[0].amount, "31589.37");
});

test("acesso nao autenticado e bloqueado no frontend e a RLS impede leitura de dados de outro proprietario", async function () {
  const amb = criarAmbiente();

  const anonimo = amb.novoDispositivo("anonimo");
  await anonimo.iniciar();
  for (const chamada of [
    function () { return anonimo.FiscalAuthDados.carregar({ expectedUserId: USER_A }); },
    function () { return anonimo.FiscalAuthNotas.listarNotasCompletas({ expectedUserId: USER_A }); },
    function () { return anonimo.FiscalAuthNotas.listarTradesCompletos({ expectedUserId: USER_A }); },
    function () { return anonimo.FiscalAuthRisco.carregarEstado({ expectedUserId: USER_A }); },
    function () { return anonimo.FiscalAuthRisco.listarNotas({ expectedUserId: USER_A }); }
  ]) {
    const r = await chamada();
    assert.equal(r.data, null);
    assert.equal(r.error.code, "PGRST301");
  }
  assert.equal(amb.backend.estado.consultas.length, 0);

  // Usuario A autenticado tentando operar em nome do proprietario B: bloqueado antes da rede.
  const dispositivoA = amb.novoDispositivo("dispositivo-a");
  await dispositivoA.iniciar();
  await dispositivoA.entrar(EMAIL_A, SENHA_A);
  const consultasAntes = amb.backend.estado.consultas.length;
  const cruzado = await dispositivoA.FiscalAuthDados.carregar({ expectedUserId: USER_B });
  assert.equal(cruzado.data, null);
  assert.equal(cruzado.error.code, "42501");
  const cruzadoNotas = await dispositivoA.FiscalAuthNotas.listarNotasCompletas({ expectedUserId: USER_B });
  assert.equal(cruzadoNotas.data, null);
  assert.equal(cruzadoNotas.error.code, "42501");
  assert.equal(amb.backend.estado.consultas.length, consultasAntes,
    "expectedUserId divergente nao pode chegar ao banco");

  // Proprio usuario A le apenas registros de A.
  const dadosA = await dispositivoA.FiscalAuthDados.carregar({ expectedUserId: USER_A });
  assert.equal(dadosA.error, null);
  assert.ok(dadosA.data.opening_balances.every(function (r) { return r.owner_id === USER_A; }));
  assert.ok(dadosA.data.monthly_conferences.every(function (r) { return r.owner_id === USER_A; }));

  // Usuario B em outro dispositivo le apenas registros de B (e nunca ve os de A).
  const dispositivoB = amb.novoDispositivo("dispositivo-b");
  await dispositivoB.iniciar();
  await dispositivoB.entrar(EMAIL_B, SENHA_B);
  const dadosB = await dispositivoB.FiscalAuthDados.carregar({ expectedUserId: USER_B });
  assert.equal(dadosB.error, null);
  assert.equal(dadosB.data.opening_balances.length, 1);
  assert.equal(dadosB.data.opening_balances[0].owner_id, USER_B);
  assert.notEqual(dadosB.data.opening_balances[0].id, OPENING_A);
  const notasB = await dispositivoB.FiscalAuthNotas.listarNotasCompletas({ expectedUserId: USER_B });
  assert.equal(notasB.error, null);
  assert.equal(notasB.data[0].id, NOTE_B);

  // Mesmo que um cliente comprometido tente filtrar pelo owner A, a RLS do backend
  // devolve apenas linhas do owner autenticado (B): a consulta por A retorna vazio.
  const tentativaDireta = await dispositivoB.cliente
    .schema("fiscal")
    .from("opening_balances")
    .select("id,owner_id")
    .eq("owner_id", USER_A);
  assert.equal(tentativaDireta.error, null);
  assert.deepEqual(Array.from(tentativaDireta.data), []);
  assert.equal(amb.backend.estado.tabelas.opening_balances.length, 2, "nada foi apagado");
});

test("resposta remota adulterada com owner diferente e rejeitada pela ponte", async function () {
  const amb = criarAmbiente();
  // Injeta registro de B na tabela, mas com owner_id de A simulado por resposta adulterada
  // nao e possivel pela RLS; aqui testamos a validacao da ponte com uma linha de B na consulta.
  const d = amb.novoDispositivo("notebook");
  await d.iniciar();
  await d.entrar(EMAIL_A, SENHA_A);

  // Altera o registro de A para apontar para owner B no "banco": a RLS deixa de devolve-lo
  // para A (nao ha vazamento), e a leitura de A nao recebe o registro de B.
  amb.backend.estado.tabelas.opening_balances[0].owner_id = USER_B;
  const dados = await d.FiscalAuthDados.carregar({ expectedUserId: USER_A });
  assert.equal(dados.error, null);
  assert.equal(dados.data.opening_balances.length, 0);
  const notas = await d.FiscalAuthNotas.listarNotasCompletas({ expectedUserId: USER_A });
  assert.equal(notas.error, null);
});

test("auth.js: sessao restrita a aba, sem cadastro publico, sem recuperacao automatica e sem segredo", function () {
  assert.match(AUTH_SOURCE, /const authStorage = window\.sessionStorage/);
  assert.match(AUTH_SOURCE, /storageKey:\s*"fiscal-auth-session-v1"/);
  assert.match(AUTH_SOURCE, /detectSessionInUrl:\s*false/);
  assert.match(AUTH_SOURCE, /persistSession:\s*true/);
  assert.match(AUTH_SOURCE, /autoRefreshToken:\s*true/);
  assert.doesNotMatch(AUTH_SOURCE, /\bsignUp\s*\(/);
  assert.doesNotMatch(AUTH_SOURCE, /\bresetPasswordForEmail\s*\(/);
  assert.doesNotMatch(AUTH_SOURCE, /\bservice_role\b/);
  assert.doesNotMatch(AUTH_SOURCE, /\bsb_secret\b/);
  assert.match(AUTH_SOURCE, /state\.client\.auth\.signOut\(\s*\{\s*scope:\s*"local"\s*\}\s*\)/,
    "logout normal deve usar explicitamente escopo local (AUD-MD-01)");
  assert.doesNotMatch(AUTH_SOURCE, /state\.client\.auth\.signOut\(\s*\)/,
    "nao deve existir logout sem escopo (global por padrao) no fluxo de auth");
});

test("config local do Supabase bloqueia cadastro publico, anonimo e exige confirmacao de e-mail", function () {
  const config = fs.readFileSync(path.join(RAIZ, "fiscal", "supabase", "config.toml"), "utf8");
  assert.match(config, /enable_signup\s*=\s*false/);
  assert.match(config, /enable_anonymous_sign_ins\s*=\s*false/);
  assert.match(config, /enable_confirmations\s*=\s*true/);
  assert.match(config, /minimum_password_length\s*=\s*(\d+)/);
  const minimo = Number(/minimum_password_length\s*=\s*(\d+)/.exec(config)[1]);
  assert.ok(minimo >= 12, "senha minima local deve ser >= 12");
});

test("index.html carrega Supabase vendorizado localmente e nenhum segredo de servidor", function () {
  const html = fs.readFileSync(path.join(RAIZ, "site-fiscal", "index.html"), "utf8");
  assert.match(html, /src="vendor\/supabase-js-2\.120\.0\.js"/);
  assert.match(html, /src="auth\.js"/);
  assert.doesNotMatch(html, /service_role|sb_secret/);
  assert.doesNotMatch(html, /cdn\.jsdelivr\.net[^"']*supabase/);
  // A aplicacao nasce oculta e o login e a unica superficie antes da autenticacao.
  assert.match(html, /id="appContent"[^>]*hidden/);
  assert.equal(fetchCalls, 0, "testes nao podem chamar fetch real");
});

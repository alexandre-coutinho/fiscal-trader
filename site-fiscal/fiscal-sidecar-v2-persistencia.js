/* Persistencia do sidecar v2 (IndexedDB) e backend de memoria para testes.
 *
 * Banco proprio: `fiscal-trader-sidecar-v2`, schema v1. Este modulo NAO abre,
 * migra, apaga ou reutiliza `fiscal-remoto-v1` nem o objeto local
 * `fiscal-site-v1`.
 *
 * Contrato transacional:
 *   - o resultado de uma transacao so existe quando `transaction.oncomplete`
 *     ocorre; sucesso de request isolado NAO e commit;
 *   - o script da transacao e sincrono: devolver Promise aborta com
 *     TRANSACAO_ASSINCRONA. Trabalho criptografico acontece antes da transacao;
 *   - `abort`, `error`, `blocked`, quota e fechamento do banco sao tratados com
 *     codigos proprios;
 *   - `journal` e append-only na camada de storage: `gravar`/`remover` sobre a
 *     loja de journal sao rejeitados; so `inserir` e permitido.
 *
 * O backend de memoria nunca toca dados do usuario: e um dublê de teste com as
 * mesmas regras de commit/abort e chaves autoincrementais.
 */
(function (root, factory) {
  "use strict";
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FiscalSidecarV2Persistencia = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (root) {
  "use strict";

  const CONTRATO = "fiscal-sidecar-v2-persistencia-v1";
  const NOME_BANCO = "fiscal-trader-sidecar-v2";
  const VERSAO_SCHEMA = 1;

  const LOJAS = Object.freeze({
    envelopes: Object.freeze({
      keyPath: "envelope_id",
      autoIncrement: false,
      indexes: Object.freeze([
        Object.freeze({ name: "by_owner", keyPath: "owner_id" }),
        Object.freeze({ name: "by_owner_state", keyPath: ["owner_id", "estado"] }),
        Object.freeze({ name: "by_linhagem", keyPath: ["owner_id", "local_id", "note_version"] }),
        Object.freeze({ name: "by_client", keyPath: "client_id" })
      ])
    }),
    journal: Object.freeze({
      keyPath: "seq",
      autoIncrement: true,
      indexes: Object.freeze([
        Object.freeze({ name: "by_owner", keyPath: "owner_id" }),
        Object.freeze({ name: "by_envelope", keyPath: ["owner_id", "envelope_id"] }),
        Object.freeze({ name: "by_attempt", keyPath: "attempt_id" })
      ])
    }),
    attempts: Object.freeze({
      keyPath: "attempt_id",
      autoIncrement: false,
      indexes: Object.freeze([
        Object.freeze({ name: "by_envelope_seq", keyPath: ["owner_id", "envelope_id", "attempt_seq"] }),
        Object.freeze({ name: "by_owner", keyPath: "owner_id" }),
        Object.freeze({ name: "by_owner_state", keyPath: ["owner_id", "estado"] }),
        Object.freeze({ name: "by_lease", keyPath: "lease_id" })
      ])
    }),
    responses: Object.freeze({
      keyPath: "response_id",
      autoIncrement: false,
      indexes: Object.freeze([
        Object.freeze({ name: "by_attempt", keyPath: "attempt_id" }),
        Object.freeze({ name: "by_owner", keyPath: "owner_id" }),
        Object.freeze({ name: "by_envelope", keyPath: ["owner_id", "envelope_id"] })
      ])
    }),
    meta: Object.freeze({
      keyPath: "key",
      autoIncrement: false,
      indexes: Object.freeze([
        Object.freeze({ name: "by_owner", keyPath: "owner_id" })
      ])
    }),
    quarantine: Object.freeze({
      keyPath: "quarantine_id",
      autoIncrement: false,
      indexes: Object.freeze([
        Object.freeze({ name: "by_owner", keyPath: "owner_id" }),
        Object.freeze({ name: "by_owner_status", keyPath: ["owner_id", "status"] }),
        Object.freeze({ name: "by_envelope", keyPath: ["owner_id", "envelope_id"] })
      ])
    })
  });

  const NOMES_LOJAS = Object.freeze(Object.keys(LOJAS));

  function FiscalSidecarV2PersistenciaError(codigo, campo, mensagem, causa) {
    this.name = "FiscalSidecarV2PersistenciaError";
    this.codigo = codigo;
    this.campo = campo;
    this.message = mensagem;
    if (causa !== undefined) this.causa = causa;
    if (typeof Error.captureStackTrace === "function") {
      Error.captureStackTrace(this, FiscalSidecarV2PersistenciaError);
    }
  }
  FiscalSidecarV2PersistenciaError.prototype = Object.create(Error.prototype);
  FiscalSidecarV2PersistenciaError.prototype.constructor = FiscalSidecarV2PersistenciaError;

  function falha(codigo, campo, mensagem, causa) {
    return new FiscalSidecarV2PersistenciaError(codigo, campo, mensagem, causa);
  }

  function ehErroDeDominio(erro) {
    return !!erro && typeof erro === "object" &&
      typeof erro.codigo === "string" && erro.codigo !== "";
  }

  function traduzirErro(erro, codigoPadrao) {
    if (!erro) {
      return falha(codigoPadrao, "indexeddb", "falha sem detalhe");
    }
    if (ehErroDeDominio(erro)) return erro;
    const nome = erro.name;
    if (nome === "QuotaExceededError") {
      return falha("QUOTA_EXCEDIDA", "indexeddb", "quota de armazenamento excedida", erro);
    }
    if (nome === "ConstraintError") {
      return falha("VIOLACAO_UNICA", "indexeddb", "restricao unica violada", erro);
    }
    if (nome === "VersionError") {
      return falha("VERSAO_INCOMPATIVEL", "indexeddb", "versao de banco incompativel", erro);
    }
    if (nome === "DataCloneError") {
      return falha("DADO_NAO_CLONAVEL", "indexeddb", "registro nao clonavel", erro);
    }
    if (nome === "InvalidStateError") {
      return falha("IDB_INVALIDO", "indexeddb", "banco em estado invalido", erro);
    }
    if (nome === "NotFoundError") {
      return falha("LOJA_INEXISTENTE", "indexeddb", "loja inexistente", erro);
    }
    if (nome === "AbortError") {
      return falha("TRANSACAO_ABORTADA", "indexeddb", "transacao abortada", erro);
    }
    return falha(codigoPadrao, "indexeddb", erro.message || "falha de IndexedDB", erro);
  }

  function exigirLojaConhecida(nome) {
    if (typeof nome !== "string" || !LOJAS[nome]) {
      throw falha("LOJA_INEXISTENTE", "loja", "loja desconhecida: " + String(nome));
    }
    return LOJAS[nome];
  }

  function exigirEscritaPermitida(nome, modo) {
    if (modo !== "readwrite") {
      throw falha("TRANSACAO_SOMENTE_LEITURA", "transacao", "escrita exige transacao readwrite");
    }
  }

  /* Journal e append-only: `add` e permitido, `put`/`delete` nao. */
  function exigirAppendOnly(nome) {
    if (nome === "journal") {
      throw falha("JOURNAL_SOMENTE_APPEND", "journal", "journal e append-only");
    }
  }

  function chavePrimaria(nome, registro) {
    const def = exigirLojaConhecida(nome);
    if (Array.isArray(def.keyPath)) {
      return def.keyPath.map(function (campo) { return registro[campo]; });
    }
    return registro[def.keyPath];
  }

  function chaveIndice(nome, indice, registro) {
    const def = exigirLojaConhecida(nome);
    let alvo = null;
    for (let i = 0; i < def.indexes.length; i++) {
      if (def.indexes[i].name === indice) {
        alvo = def.indexes[i];
        break;
      }
    }
    if (!alvo) throw falha("INDICE_INEXISTENTE", "indice", "indice desconhecido: " + String(indice));
    const partes = Array.isArray(alvo.keyPath) ? alvo.keyPath : [alvo.keyPath];
    const saida = [];
    for (let i = 0; i < partes.length; i++) {
      const valor = registro[partes[i]];
      if (valor === undefined || valor === null) return null;
      saida.push(valor);
    }
    return partes.length === 1 ? saida[0] : saida;
  }

  function chavesIguais(a, b) {
    if (Array.isArray(a) && Array.isArray(b)) {
      if (a.length !== b.length) return false;
      for (let i = 0; i < a.length; i++) {
        if (a[i] !== b[i]) return false;
      }
      return true;
    }
    return a === b;
  }

  function criarContextoIdb(tx, concluir, falharTx, lojas) {
    function loja(nome) {
      if (!LOJAS[nome]) throw falha("LOJA_INEXISTENTE", "loja", "loja desconhecida: " + String(nome));
      return tx.objectStore(nome);
    }
    function pedir(req, cb) {
      req.onsuccess = function () {
        if (typeof cb !== "function") return;
        let retorno;
        try {
          retorno = cb(req.result === undefined ? null : req.result);
        } catch (erro) {
          falharTx(erro);
          return;
        }
        if (retorno !== undefined) concluir(retorno);
      };
      req.onerror = function () {
        falharTx(traduzirErro(req.error, "REQUISICAO_FALHOU"));
      };
      return req;
    }
    const ctx = {
      modo: tx.mode,
      lojas: lojas.slice(),
      concluir: concluir,
      falhar: falharTx,
      obter: function (nome, chave, cb) { return pedir(loja(nome).get(chave), cb); },
      listar: function (nome, cb) { return pedir(loja(nome).getAll(), cb); },
      listarPorIndice: function (nome, indice, chave, cb) {
        return pedir(loja(nome).index(indice).getAll(chave), cb);
      },
      contar: function (nome, cb) { return pedir(loja(nome).count(), cb); },
      inserir: function (nome, valor, cb) {
        exigirEscritaPermitida(nome, tx.mode);
        return pedir(loja(nome).add(valor), cb);
      },
      gravar: function (nome, valor, cb) {
        exigirEscritaPermitida(nome, tx.mode);
        exigirAppendOnly(nome);
        return pedir(loja(nome).put(valor), cb);
      },
      remover: function (nome, chave, cb) {
        exigirEscritaPermitida(nome, tx.mode);
        exigirAppendOnly(nome);
        return pedir(loja(nome).delete(chave), cb);
      }
    };
    return Object.freeze(ctx);
  }

  function criarEsquema(db, tx) {
    const agora = new Date().toISOString();
    for (let i = 0; i < NOMES_LOJAS.length; i++) {
      const nome = NOMES_LOJAS[i];
      const def = LOJAS[nome];
      let store;
      if (!db.objectStoreNames.contains(nome)) {
        store = db.createObjectStore(nome, {
          keyPath: def.keyPath,
          autoIncrement: !!def.autoIncrement
        });
      } else {
        store = tx.objectStore(nome);
      }
      for (let j = 0; j < def.indexes.length; j++) {
        const indice = def.indexes[j];
        if (!store.indexNames.contains(indice.name)) {
          store.createIndex(indice.name, indice.keyPath);
        }
      }
    }
    const meta = tx.objectStore("meta");
    meta.put({
      key: "schema",
      contrato: CONTRATO,
      schema_version: VERSAO_SCHEMA,
      criado_em: agora
    });
    meta.put({
      key: "config",
      auto_send: false,
      transmissao_habilitada: false,
      atualizado_em: agora
    });
  }

  function abrirBanco(idbFactory, nome, versao) {
    return new Promise(function (resolve, reject) {
      let req;
      let finalizado = false;
      let bloqueado = false;
      try {
        req = idbFactory.open(nome, versao);
      } catch (erro) {
        reject(traduzirErro(erro, "IDB_INDISPONIVEL"));
        return;
      }
      req.onupgradeneeded = function () {
        try {
          criarEsquema(req.result, req.transaction);
        } catch (erro) {
          if (!finalizado) {
            finalizado = true;
            try { req.transaction.abort(); } catch (_) {}
            reject(traduzirErro(erro, "IDB_UPGRADE_FALHOU"));
          }
        }
      };
      req.onsuccess = function () {
        /* Se o bloqueio ja rejeitou a promessa, a conexao que chegar depois
           precisa ser fechada para nao ficar orfa. */
        if (finalizado || bloqueado) {
          try { req.result.close(); } catch (_) {}
          return;
        }
        finalizado = true;
        resolve(req.result);
      };
      req.onerror = function () {
        if (finalizado) return;
        finalizado = true;
        reject(traduzirErro(req.error, "IDB_ABERTURA_FALHOU"));
      };
      req.onblocked = function () {
        if (finalizado) return;
        finalizado = true;
        bloqueado = true;
        reject(falha("IDB_BLOQUEADO", "indexeddb", "banco bloqueado por outra conexao"));
      };
    });
  }

  function criarBackendIndexedDB(idbFactory, opcoes) {
    if (!idbFactory || typeof idbFactory.open !== "function") {
      throw falha("IDB_INDISPONIVEL", "indexedDB", "IndexedDB indisponivel");
    }
    const opt = opcoes || {};
    const nome = opt.dbName || NOME_BANCO;
    const versao = opt.versao || VERSAO_SCHEMA;
    let promessaDb = null;

    function abrir() {
      if (promessaDb) return promessaDb;
      promessaDb = abrirBanco(idbFactory, nome, versao).then(function (db) {
        db.onversionchange = function () {
          try { db.close(); } catch (_) {}
          promessaDb = null;
        };
        db.onclose = function () {
          promessaDb = null;
        };
        return db;
      }).catch(function (erro) {
        promessaDb = null;
        throw erro;
      });
      return promessaDb;
    }

    function transacao(lojas, modo, script) {
      return abrir().then(function (db) {
        return new Promise(function (resolve, reject) {
          let tx;
          try {
            tx = db.transaction(lojas, modo);
          } catch (erro) {
            reject(traduzirErro(erro, "TRANSACAO_INVALIDA"));
            return;
          }
          let resultado;
          let finalizado = false;
          function concluir(valor) { resultado = valor; }
          function falharTx(erro) {
            if (finalizado) return;
            finalizado = true;
            try { tx.abort(); } catch (_) {}
            reject(traduzirErro(erro, "TRANSACAO_ABORTADA"));
          }
          tx.oncomplete = function () {
            if (finalizado) return;
            finalizado = true;
            resolve(resultado);
          };
          tx.onerror = function () { /* o abort correspondente decide o erro */ };
          tx.onabort = function () {
            if (finalizado) return;
            finalizado = true;
            reject(traduzirErro(tx.error, "TRANSACAO_ABORTADA"));
          };
          const ctx = criarContextoIdb(tx, concluir, falharTx, lojas);
          let retorno;
          try {
            retorno = script(ctx);
          } catch (erro) {
            falharTx(erro);
            return;
          }
          if (retorno && typeof retorno.then === "function") {
            falharTx(falha(
              "TRANSACAO_ASSINCRONA",
              "script",
              "aguardar promessa dentro da transacao e proibido"
            ));
            return;
          }
          if (retorno !== undefined) concluir(retorno);
        });
      });
    }

    function fechar() {
      if (!promessaDb) return Promise.resolve();
      const atual = promessaDb;
      promessaDb = null;
      return atual.then(function (db) {
        try { db.close(); } catch (_) {}
      }, function () {});
    }

    return Object.freeze({
      tipo: "indexeddb",
      nome: nome,
      versao: versao,
      esquema: LOJAS,
      abrir: abrir,
      transacao: transacao,
      fechar: fechar
    });
  }

  function criarBackendMemoria(opcoes) {
    const opt = opcoes || {};
    const estado = {};
    for (let i = 0; i < NOMES_LOJAS.length; i++) estado[NOMES_LOJAS[i]] = new Map();
    const chaves = { journal: 0 };
    let fila = Promise.resolve();
    let falhaEscrita = null;
    let falhaLeitura = null;
    let abortarDepois = false;
    let desligado = !!opt.desligado;
    let operacoes = 0;

    function clonar(valor) {
      if (valor === undefined) return undefined;
      return JSON.parse(JSON.stringify(valor));
    }

    function criarContextoMemoria(drafts, modo, chavesTx, concluir, lojas) {
      function mapaDe(nome) {
        if (!LOJAS[nome]) throw falha("LOJA_INEXISTENTE", "loja", "loja desconhecida: " + String(nome));
        if (!drafts.has(nome)) {
          throw falha("LOJA_FORA_ESCOPO", "loja", "loja fora do escopo da transacao: " + String(nome));
        }
        return drafts.get(nome);
      }
      function inserir(nome, valor, cb) {
        exigirEscritaPermitida(nome, modo);
        const mapa = mapaDe(nome);
        const def = LOJAS[nome];
        const registro = clonar(valor);
        let chave;
        if (def.autoIncrement) {
          const atual = registro[def.keyPath];
          if (atual === undefined || atual === null) {
            chavesTx[nome] = chavesTx[nome] + 1;
            registro[def.keyPath] = chavesTx[nome];
          } else if (Number.isSafeInteger(atual) && atual > chavesTx[nome]) {
            chavesTx[nome] = atual;
          }
          chave = registro[def.keyPath];
        } else {
          chave = chavePrimaria(nome, registro);
          if (chave === undefined || chave === null || chave === "") {
            throw falha("CHAVE_AUSENTE", "chave", "chave primaria ausente em " + nome);
          }
        }
        if (mapa.has(chave)) {
          throw falha("VIOLACAO_UNICA", "chave", "registro duplicado em " + nome);
        }
        mapa.set(chave, registro);
        if (typeof cb === "function") {
          const retorno = cb(chave);
          if (retorno !== undefined) concluir(retorno);
        }
      }
      const ctx = {
        modo: modo,
        lojas: lojas.slice(),
        concluir: concluir,
        falhar: function (erro) { throw erro; },
        obter: function (nome, chave, cb) {
          const mapa = mapaDe(nome);
          const valor = mapa.has(chave) ? clonar(mapa.get(chave)) : null;
          if (typeof cb === "function") {
            const retorno = cb(valor);
            if (retorno !== undefined) concluir(retorno);
          }
        },
        listar: function (nome, cb) {
          const mapa = mapaDe(nome);
          const saida = [];
          mapa.forEach(function (valor) { saida.push(clonar(valor)); });
          if (typeof cb === "function") {
            const retorno = cb(saida);
            if (retorno !== undefined) concluir(retorno);
          }
        },
        listarPorIndice: function (nome, indice, chave, cb) {
          const mapa = mapaDe(nome);
          const saida = [];
          mapa.forEach(function (valor) {
            const k = chaveIndice(nome, indice, valor);
            if (k !== null && chavesIguais(k, chave)) saida.push(clonar(valor));
          });
          if (typeof cb === "function") {
            const retorno = cb(saida);
            if (retorno !== undefined) concluir(retorno);
          }
        },
        contar: function (nome, cb) {
          const mapa = mapaDe(nome);
          if (typeof cb === "function") {
            const retorno = cb(mapa.size);
            if (retorno !== undefined) concluir(retorno);
          }
        },
        inserir: inserir,
        gravar: function (nome, valor, cb) {
          exigirEscritaPermitida(nome, modo);
          exigirAppendOnly(nome);
          const mapa = mapaDe(nome);
          const chave = chavePrimaria(nome, valor);
          if (chave === undefined || chave === null || chave === "") {
            throw falha("CHAVE_AUSENTE", "chave", "chave primaria ausente em " + nome);
          }
          mapa.set(chave, clonar(valor));
          if (typeof cb === "function") {
            const retorno = cb(chave);
            if (retorno !== undefined) concluir(retorno);
          }
        },
        remover: function (nome, chave, cb) {
          exigirEscritaPermitida(nome, modo);
          exigirAppendOnly(nome);
          mapaDe(nome).delete(chave);
          if (typeof cb === "function") {
            const retorno = cb(undefined);
            if (retorno !== undefined) concluir(retorno);
          }
        }
      };
      return Object.freeze(ctx);
    }

    function executar(lojas, modo, script) {
      if (desligado) throw falha("IDB_INDISPONIVEL", "backend", "backend desligado");
      operacoes++;
      /* Consome as falhas injetadas no inicio da transacao. Se o script lançar,
         a falha nao "vaza" para a transacao seguinte. */
      const falhaLeituraTx = falhaLeitura;
      falhaLeitura = null;
      const falhaEscritaTx = modo === "readwrite" ? falhaEscrita : null;
      if (falhaEscritaTx) falhaEscrita = null;
      const abortarTx = modo === "readwrite" ? abortarDepois : false;
      if (abortarTx) abortarDepois = false;
      const drafts = new Map();
      for (let i = 0; i < lojas.length; i++) {
        const nome = lojas[i];
        if (!LOJAS[nome]) throw falha("LOJA_INEXISTENTE", "loja", "loja desconhecida: " + String(nome));
        drafts.set(nome, new Map(estado[nome]));
      }
      const chavesTx = { journal: chaves.journal };
      let resultado;
      const ctx = criarContextoMemoria(drafts, modo, chavesTx, function (valor) {
        resultado = valor;
      }, lojas);
      const retorno = script(ctx);
      if (retorno && typeof retorno.then === "function") {
        throw falha("TRANSACAO_ASSINCRONA", "script", "aguardar promessa dentro da transacao e proibido");
      }
      if (retorno !== undefined) resultado = retorno;
      if (falhaLeituraTx) {
        throw traduzirErro(falhaLeituraTx, "REQUISICAO_FALHOU");
      }
      if (falhaEscritaTx) {
        throw traduzirErro(falhaEscritaTx, "TRANSACAO_FALHOU");
      }
      if (abortarTx) {
        throw falha("TRANSACAO_ABORTADA", "backend", "abort injetado depois do sucesso das requisicoes");
      }
      if (modo === "readwrite") {
        drafts.forEach(function (mapa, nome) { estado[nome] = mapa; });
        chaves.journal = chavesTx.journal;
      }
      return resultado;
    }

    function transacao(lojas, modo, script) {
      const proximo = fila.then(function () {
        return executar(lojas, modo, script);
      });
      fila = proximo.catch(function () {});
      return proximo;
    }

    return Object.freeze({
      tipo: "memoria",
      nome: "memoria",
      versao: VERSAO_SCHEMA,
      esquema: LOJAS,
      transacao: transacao,
      fechar: function () { return Promise.resolve(); },
      falharNaProximaEscrita: function (erro) { falhaEscrita = erro || new Error("falha injetada"); },
      falharNaProximaLeitura: function (erro) { falhaLeitura = erro || new Error("falha injetada"); },
      abortarNaProximaConfirmacao: function () { abortarDepois = true; },
      desligar: function () { desligado = true; },
      religar: function () { desligado = false; },
      operacoes: function () { return operacoes; },
      instantaneo: function () {
        const saida = {};
        NOMES_LOJAS.forEach(function (nome) {
          saida[nome] = Array.from(estado[nome].values()).map(clonar);
        });
        return saida;
      },
      injetar: function (nome, registro) {
        exigirLojaConhecida(nome);
        const chave = chavePrimaria(nome, registro);
        estado[nome].set(chave, clonar(registro));
        /* No IndexedDB real uma chave explicita maior avanca o gerador
           autoincremental; o dublê precisa imitar isso. */
        if (nome === "journal" && Number.isSafeInteger(registro.seq) &&
            registro.seq > chaves.journal) {
          chaves.journal = registro.seq;
        }
      }
    });
  }

  function chaveMetaSequencia(ownerId, envelopeId) {
    return "seq:" + ownerId + ":" + envelopeId;
  }

  /* Coleta leituras independentes dentro de uma unica transacao e entrega o
     array na ordem dos pedidos. Usado pelos modulos de reconciliacao/nucleo;
     os callbacks continuam sincronos (nada de await dentro da transacao). */
  function coletar(ctx, pedidos, cb) {
    if (!ctx || typeof ctx !== "object") {
      throw falha("CONTEXTO_INVALIDO", "ctx", "contexto transacional obrigatorio");
    }
    if (!Array.isArray(pedidos)) {
      throw falha("PEDIDO_INVALIDO", "pedidos", "array obrigatorio");
    }
    if (pedidos.length === 0) {
      cb([]);
      return;
    }
    const resultados = new Array(pedidos.length);
    let pendentes = pedidos.length;
    function continuar(indice) {
      return function (valor) {
        resultados[indice] = valor;
        pendentes--;
        if (pendentes === 0) cb(resultados);
      };
    }
    for (let i = 0; i < pedidos.length; i++) {
      const pedido = pedidos[i];
      const cbPedido = continuar(i);
      if (pedido.op === "obter") {
        ctx.obter(pedido.loja, pedido.chave, cbPedido);
      } else if (pedido.op === "listar") {
        ctx.listar(pedido.loja, cbPedido);
      } else if (pedido.op === "listarPorIndice") {
        ctx.listarPorIndice(pedido.loja, pedido.indice, pedido.chave, cbPedido);
      } else if (pedido.op === "contar") {
        ctx.contar(pedido.loja, cbPedido);
      } else {
        throw falha("PEDIDO_INVALIDO", "pedido", "operacao desconhecida");
      }
    }
  }

  return Object.freeze({
    CONTRATO: CONTRATO,
    NOME_BANCO: NOME_BANCO,
    VERSAO_SCHEMA: VERSAO_SCHEMA,
    LOJAS: LOJAS,
    NOMES_LOJAS: NOMES_LOJAS,
    FiscalSidecarV2PersistenciaError: FiscalSidecarV2PersistenciaError,
    chaveMetaSequencia: chaveMetaSequencia,
    coletar: coletar,
    criarBackendIndexedDB: criarBackendIndexedDB,
    criarBackendMemoria: criarBackendMemoria
  });
});

"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const rpc = require("../site-fiscal/fiscal-nota-rpc.js");

const NOTA_ID = "11111111-1111-4111-8111-111111111111";
const LINHA_1 = "22222222-2222-4222-8222-222222222222";
const LINHA_2 = "33333333-3333-4333-8333-333333333333";
const BROKER_ID = "44444444-4444-4444-8444-444444444444";
const ACCOUNT_ID = "55555555-5555-4555-8555-555555555555";
const SUPERSEDES_ID = "66666666-6666-4666-8666-666666666666";
const REMOTE_NOTE_ID = "77777777-7777-4777-8777-777777777777";
const TRADE_1 = "88888888-8888-4888-8888-888888888888";
const TRADE_2 = "99999999-9999-4999-8999-999999999999";
const OUTRO_UUID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function linha(overrides) {
  return Object.assign({
    id: LINHA_1,
    lado: "C",
    mercadoria: "WDO F27",
    vencimento: "04/01/2027",
    qtd: 1,
    preco: "100,00",
    tipo: "DAY TRADE",
    modalidade: "day_trade",
    valor: 10000,
    dc: "D",
    taxa: 0,
    valor_signed: -10000
  }, overrides || {});
}

function nota(overrides) {
  return Object.assign({
    id: NOTA_ID,
    modo: "day_trade_futuros",
    nr_nota: "000.000",
    folha: "1",
    data_pregao: "2026-12-03",
    corretora: "Clear",
    nr_corretora: "",
    linhas: [linha()],
    resumo: {
      r: {
        valor_negocios: "100,00",
        irrf: "0,00",
        irrf_dt: "0,00",
        total_conferencia: "100,00",
        total_custos: "0,00",
        total_liquido: "100,00"
      },
      dc: {
        total_liquido_dc: "C",
        total_conferencia_dc: "C"
      }
    },
    total_liquido: 10000,
    total_conferencia: 10000,
    salva_em: "2026-12-03T12:00:00.000Z"
  }, overrides || {});
}

function notaDuasLinhas() {
  return nota({
    linhas: [linha(), linha({ id: LINHA_2, lado: "V", dc: "C" })]
  });
}

function opcoes(overrides) {
  return Object.assign({
    nota: nota(),
    brokerId: BROKER_ID,
    accountId: ACCOUNT_ID
  }, overrides || {});
}

function tradeId(indice) {
  if (indice === 0) return TRADE_1;
  if (indice === 1) return TRADE_2;
  return "99999999-9999-4999-8999-" + String(indice + 1).padStart(12, "0");
}

function respostaPara(args, status, overrides) {
  const linhas = args.p_content.lines;
  const data = {
    status: status || "created",
    replayed: (status || "created") === "replayed",
    id: REMOTE_NOTE_ID,
    client_id: args.p_client_id,
    version: 1,
    note_status: "lancada",
    supersedes_id: args.p_supersedes_id,
    line_count: linhas.length,
    content_sha256: "a".repeat(64),
    line_ids: linhas.map((l, i) => ({
      line_number: l.line_number,
      client_line_id: l.client_line_id,
      trade_id: tradeId(i)
    })),
    created_at: "2026-12-08T12:00:00.000Z"
  };
  return Object.assign(data, overrides || {});
}

function cliente(handler) {
  const chamadas = [];
  return {
    chamadas,
    rpc(funcao, argumentos) {
      chamadas.push({ funcao, argumentos });
      return handler ? handler(funcao, argumentos, chamadas.length) : Promise.resolve({ data: null, error: null });
    }
  };
}

function clienteSucesso(status, overrides) {
  return cliente((_fn, args) => Promise.resolve({
    data: respostaPara(args, status, overrides),
    error: null
  }));
}

function clienteErro(code, message, status) {
  return cliente(() => Promise.resolve({
    data: null,
    error: { code, message: message || "erro simulado" },
    status: status === undefined ? 400 : status
  }));
}

function uuidLinha(indice) {
  return "22222222-2222-4222-8222-" + String(indice).padStart(12, "0");
}

function linhaComIndice(indice) {
  return linha({ id: uuidLinha(indice) });
}

function notaComLinhas(quantidade) {
  return nota({
    linhas: Array.from({ length: quantidade }, function (_, indice) {
      return linhaComIndice(indice + 1);
    })
  });
}

function copiar(valor) {
  return JSON.parse(JSON.stringify(valor));
}

function envelopeClonado(overrides) {
  return copiar(rpc.prepararEnvelopeFiscal(opcoes(overrides)));
}

function notaComCentavos(valorCentavos) {
  const reais = (valorCentavos / 100).toFixed(2).replace(".", ",");
  return nota({
    linhas: [linha({ valor: valorCentavos, taxa: valorCentavos })],
    resumo: {
      r: {
        valor_negocios: reais,
        irrf: "0,00",
        irrf_dt: "0,00",
        total_conferencia: "",
        total_custos: "0,00",
        total_liquido: "0,00"
      },
      dc: {
        total_liquido_dc: "C"
      }
    }
  });
}

/* -------------------------------------------------------------------------
 * Preparacao, contrato e sucesso
 * ---------------------------------------------------------------------- */

test("1. preparacao correta do envelope v2", () => {
  const env = rpc.prepararEnvelopeFiscal(opcoes());
  assert.deepEqual(Object.keys(env).sort(), ["p_client_id", "p_content", "p_supersedes_id"]);
  assert.equal(env.p_client_id, NOTA_ID);
  assert.equal(env.p_supersedes_id, null);
  assert.deepEqual(Object.keys(env.p_content).sort(), ["header", "lines", "schema", "summary"]);
  assert.equal(env.p_content.schema, "fiscal-nota-v2");
  assert.equal(env.p_content.header.account_id, ACCOUNT_ID);
  assert.equal(env.p_content.header.broker_id, BROKER_ID);
  assert.equal(env.p_content.header.mode, "day_trade_futuros");
  assert.equal(env.p_content.header.note_number, "000.000");
  assert.equal(env.p_content.header.note_sheet, 1);
  assert.equal(env.p_content.header.trade_date, "2026-12-03");
  assert.equal(env.p_content.lines[0].client_line_id, LINHA_1);
  assert.equal(env.p_content.lines[0].modality, "day_trade");
  assert.equal(env.p_content.lines[0].side, "compra");
  assert.equal(env.p_content.lines[0].direction, "D");
  assert.equal(env.p_content.lines[0].irrf, 0);
  assert.equal(Object.isFrozen(env), true);
  assert.equal(Object.isFrozen(env.p_content), true);
});

test("1b. RPC Day Trade transmite compra/C preservando direction original", async () => {
  const notaMista = nota({
    linhas: [
      linha({ lado: "C", dc: "C" }),
      linha({ id: LINHA_2, lado: "V", dc: "D" })
    ]
  });
  const mock = clienteSucesso("created");
  const resultado = await rpc.transmitirNotaDayTrade(opcoes({
    nota: notaMista,
    client: mock
  }));

  assert.equal(resultado.ok, true);
  assert.equal(mock.chamadas.length, 1);
  assert.equal(mock.chamadas[0].funcao, "create_daytrade_note");
  assert.equal(mock.chamadas[0].argumentos.p_content.lines[0].side, "compra");
  assert.equal(mock.chamadas[0].argumentos.p_content.lines[0].direction, "C");
  assert.equal(mock.chamadas[0].argumentos.p_content.lines[1].side, "venda");
  assert.equal(mock.chamadas[0].argumentos.p_content.lines[1].direction, "D");
});

test("1c. validador V2 mantém regra lado/D-C em Acoes a Vista", () => {
  const envelope = envelopeClonado();
  envelope.p_content.header.mode = "acoes_a_vista";
  envelope.p_content.lines[0].direction = "C";
  assert.throws(() => rpc.validarEnvelope(envelope), /compra exige direction D/);
});

test("2. chamada simulada com os tres parametros da RPC", async () => {
  const env = rpc.prepararEnvelopeFiscal(opcoes());
  const mock = clienteSucesso("created");
  const resultado = await rpc.transmitirNotaFiscal(opcoes({ client: mock }));
  assert.equal(resultado.ok, true);
  assert.equal(mock.chamadas.length, 1);
  const { funcao, argumentos } = mock.chamadas[0];
  assert.equal(funcao, "create_note");
  assert.deepEqual(Object.keys(argumentos).sort(), ["p_client_id", "p_content", "p_supersedes_id"]);
  assert.equal(argumentos.p_client_id, NOTA_ID);
  assert.equal(argumentos.p_supersedes_id, null);
  assert.deepEqual(argumentos.p_content, env.p_content);
});

test("3. criacao bem-sucedida", async () => {
  const mock = clienteSucesso("created");
  const resultado = await rpc.transmitirNotaFiscal(opcoes({ client: mock }));
  assert.equal(resultado.status, "created");
  assert.equal(resultado.ok, true);
  assert.equal(resultado.retryable, false);
  assert.equal(resultado.replayed, false);
  assert.equal(resultado.id, REMOTE_NOTE_ID);
  assert.equal(resultado.client_id, NOTA_ID);
  assert.equal(resultado.version, 1);
  assert.equal(resultado.line_count, 1);
  assert.equal(resultado.response.status, "created");
  assert.equal(resultado.envelope.p_client_id, NOTA_ID);
});

test("4. replay bem-sucedido", async () => {
  const mock = clienteSucesso("replayed");
  const resultado = await rpc.transmitirNotaFiscal(opcoes({ client: mock }));
  assert.equal(resultado.status, "replayed");
  assert.equal(resultado.ok, true);
  assert.equal(resultado.replayed, true);
  assert.equal(resultado.response.replayed, true);
  assert.equal(resultado.id, REMOTE_NOTE_ID);
  assert.equal(resultado.line_ids.length, 1);
});

test("5. recuperacao de line_ids", async () => {
  const mock = clienteSucesso("created");
  const resultado = await rpc.transmitirNotaFiscal(opcoes({ nota: notaDuasLinhas(), client: mock }));
  assert.equal(resultado.line_count, 2);
  assert.equal(resultado.line_ids.length, 2);
  assert.deepEqual(resultado.line_ids.map((l) => l.line_number), [1, 2]);
  assert.deepEqual(resultado.line_ids.map((l) => l.client_line_id), [LINHA_1, LINHA_2]);
  assert.deepEqual(resultado.line_ids.map((l) => l.trade_id), [TRADE_1, TRADE_2]);
});

/* -------------------------------------------------------------------------
 * Respostas invalidas: nao considerar transmitida
 * ---------------------------------------------------------------------- */

test("6. divergencia de client_id na resposta", async () => {
  const mock = clienteSucesso("created", { client_id: OUTRO_UUID });
  const resultado = await rpc.transmitirNotaFiscal(opcoes({ client: mock }));
  assert.equal(resultado.status, "indeterminate");
  assert.equal(resultado.ok, false);
  assert.equal(resultado.retryable, true);
  assert.equal(resultado.error.kind, "resposta_invalida");
  assert.equal(resultado.error.campo, "client_id");
  assert.equal(resultado.envelope.p_client_id, NOTA_ID);
});

test("7. UUID remoto invalido", async () => {
  const mock = clienteSucesso("created", { id: "nao-e-uuid" });
  const resultado = await rpc.transmitirNotaFiscal(opcoes({ client: mock }));
  assert.equal(resultado.status, "indeterminate");
  assert.equal(resultado.error.kind, "resposta_invalida");
  assert.equal(resultado.error.campo, "id");

  const mockTrade = clienteSucesso("created", {
    line_ids: [{ line_number: 1, client_line_id: LINHA_1, trade_id: "invalido" }]
  });
  const resultadoTrade = await rpc.transmitirNotaFiscal(opcoes({ client: mockTrade }));
  assert.equal(resultadoTrade.status, "indeterminate");
  assert.equal(resultadoTrade.error.campo, "line_ids.trade_id");
});

test("8. line_count incorreto", async () => {
  const mock = clienteSucesso("created", { line_count: 2 });
  const resultado = await rpc.transmitirNotaFiscal(opcoes({ client: mock }));
  assert.equal(resultado.status, "indeterminate");
  assert.equal(resultado.error.kind, "resposta_invalida");
  assert.equal(resultado.error.campo, "line_count");
});

test("9. client_line_id divergente", async () => {
  const mock = clienteSucesso("created", {
    line_ids: [{ line_number: 1, client_line_id: OUTRO_UUID, trade_id: TRADE_1 }]
  });
  const resultado = await rpc.transmitirNotaFiscal(opcoes({ client: mock }));
  assert.equal(resultado.status, "indeterminate");
  assert.equal(resultado.error.campo, "line_ids.client_line_id");
});

test("10. trade_id ausente", async () => {
  const mock = clienteSucesso("created", {
    line_ids: [{ line_number: 1, client_line_id: LINHA_1 }]
  });
  const resultado = await rpc.transmitirNotaFiscal(opcoes({ client: mock }));
  assert.equal(resultado.status, "indeterminate");
  assert.equal(resultado.error.kind, "resposta_invalida");
  assert.equal(resultado.error.campo, "line_ids.trade_id");
});

test("11. line_number duplicado", async () => {
  const mock = clienteSucesso("created", {
    line_ids: [
      { line_number: 1, client_line_id: LINHA_1, trade_id: TRADE_1 },
      { line_number: 1, client_line_id: LINHA_2, trade_id: TRADE_2 }
    ]
  });
  const resultado = await rpc.transmitirNotaFiscal(opcoes({ nota: notaDuasLinhas(), client: mock }));
  assert.equal(resultado.status, "indeterminate");
  assert.equal(resultado.error.campo, "line_ids.line_number");
});

/* -------------------------------------------------------------------------
 * Erros da RPC
 * ---------------------------------------------------------------------- */

test("12. erro 23505 e classificado como identidade", async () => {
  const mock = clienteErro("23505", "duplicate key value violates unique constraint");
  const resultado = await rpc.transmitirNotaFiscal(opcoes({ client: mock }));
  assert.equal(resultado.status, "rejected");
  assert.equal(resultado.ok, false);
  assert.equal(resultado.retryable, false);
  assert.equal(resultado.error.kind, "identidade");
  assert.equal(resultado.error.code, "23505");
  assert.equal(mock.chamadas.length, 1);
});

test("13. erro P0001 e classificado como conflito", async () => {
  const mock = clienteErro("P0001", "Conflito: client_id já existe com conteúdo diferente.");
  const resultado = await rpc.transmitirNotaFiscal(opcoes({ client: mock }));
  assert.equal(resultado.status, "rejected");
  assert.equal(resultado.error.kind, "conflito");
  assert.equal(resultado.error.code, "P0001");
});

test("14. erro 42501 e classificado como autorizacao", async () => {
  const mock = clienteErro("42501", "Contexto autenticado obrigatório.");
  const resultado = await rpc.transmitirNotaFiscal(opcoes({ client: mock }));
  assert.equal(resultado.status, "rejected");
  assert.equal(resultado.error.kind, "autorizacao");
  assert.equal(resultado.error.code, "42501");
});

/* -------------------------------------------------------------------------
 * Timeout, rede e retry
 * ---------------------------------------------------------------------- */

test("15. timeout e indeterminado, nunca confirmacao", async () => {
  const mock = cliente(() => new Promise(() => {}));
  const resultado = await rpc.transmitirNotaFiscal(opcoes({ client: mock, timeoutMs: 10 }));
  assert.equal(resultado.status, "indeterminate");
  assert.equal(resultado.ok, false);
  assert.equal(resultado.retryable, true);
  assert.equal(resultado.error.kind, "timeout");
  assert.equal(resultado.id, undefined);
  assert.ok(resultado.envelope);
  assert.equal(resultado.envelope.p_client_id, NOTA_ID);
});

test("16. falha de rede e indeterminada", async () => {
  const mock = cliente(() => Promise.reject(new Error("falha de rede simulada")));
  const resultado = await rpc.transmitirNotaFiscal(opcoes({ client: mock }));
  assert.equal(resultado.status, "indeterminate");
  assert.equal(resultado.ok, false);
  assert.equal(resultado.retryable, true);
  assert.equal(resultado.error.kind, "network");
  assert.match(resultado.error.message, /rede simulada/);
});

test("17. repeticao usa exatamente o mesmo envelope", async () => {
  const primeiro = cliente(() => new Promise(() => {}));
  const r1 = await rpc.transmitirNotaFiscal(opcoes({ client: primeiro, timeoutMs: 10 }));
  assert.equal(r1.status, "indeterminate");
  const env = r1.envelope;
  assert.ok(env);

  const segundo = clienteSucesso("created");
  const r2 = await rpc.transmitirNotaFiscal({ envelope: env, client: segundo });
  assert.equal(r2.status, "created");
  assert.deepEqual(segundo.chamadas[0].argumentos, primeiro.chamadas[0].argumentos);
  assert.equal(r2.envelope.p_client_id, NOTA_ID);
});

test("18. timeout seguido de resposta replayed", async () => {
  const primeiro = cliente(() => new Promise(() => {}));
  const r1 = await rpc.transmitirNotaFiscal(opcoes({ client: primeiro, timeoutMs: 10 }));
  assert.equal(r1.status, "indeterminate");
  const segundo = clienteSucesso("replayed");
  const r2 = await rpc.transmitirNotaFiscal({ envelope: r1.envelope, client: segundo });
  assert.equal(r2.status, "replayed");
  assert.equal(r2.ok, true);
  assert.equal(r2.response.replayed, true);
});

test("19. resposta incompleta nao e considerada transmitida", async () => {
  const mock = clienteSucesso("created");
  mock.rpc = function (funcao, argumentos) {
    mock.chamadas.push({ funcao, argumentos });
    const data = respostaPara(argumentos, "created");
    delete data.created_at;
    return Promise.resolve({ data, error: null });
  };
  const resultado = await rpc.transmitirNotaFiscal(opcoes({ client: mock }));
  assert.equal(resultado.status, "indeterminate");
  assert.equal(resultado.error.kind, "resposta_invalida");
  assert.equal(resultado.error.campo, "created_at");
});

test("20. nota alterada depois da preparacao nao reconstroi o envelope", async () => {
  const notaOriginal = nota();
  const env = rpc.prepararEnvelopeFiscal({
    nota: notaOriginal,
    brokerId: BROKER_ID,
    accountId: ACCOUNT_ID
  });
  const precoOriginal = env.p_content.lines[0].price;
  notaOriginal.linhas[0].preco = "999,00";
  notaOriginal.linhas[0].modalidade = "common";

  const mock = clienteSucesso("created");
  const resultado = await rpc.transmitirNotaFiscal({ envelope: env, client: mock });
  assert.equal(resultado.status, "created");
  assert.equal(mock.chamadas[0].argumentos.p_content.lines[0].price, precoOriginal);
  assert.equal(mock.chamadas[0].argumentos.p_content.lines[0].modality, "day_trade");
  assert.equal(notaOriginal.linhas[0].preco, "999,00");
  assert.equal(notaOriginal.linhas[0].modalidade, "common");
});

/* -------------------------------------------------------------------------
 * Substituicao, ausencia de auto-envio e rede real
 * ---------------------------------------------------------------------- */

test("21. substituicao com supersedes_id remoto", async () => {
  const mock = clienteSucesso("created");
  const resultado = await rpc.transmitirNotaFiscal(opcoes({
    client: mock,
    supersedesId: SUPERSEDES_ID
  }));
  assert.equal(resultado.status, "created");
  assert.equal(mock.chamadas[0].argumentos.p_supersedes_id, SUPERSEDES_ID);
  assert.equal(resultado.envelope.p_supersedes_id, SUPERSEDES_ID);
  assert.equal(Object.prototype.hasOwnProperty.call(resultado.envelope.p_content, "p_supersedes_id"), false);
});

test("22. ausencia de envio automatico", async () => {
  const mock = clienteSucesso("created");
  const resultado = await rpc.transmitirNotaFiscal(opcoes({ client: mock }));
  assert.equal(resultado.status, "created");
  assert.equal(mock.chamadas.length, 1);
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(mock.chamadas.length, 1);
});

test("23. zero chamadas de rede real durante os testes", async () => {
  const fetchOriginal = globalThis.fetch;
  let chamadasFetch = 0;
  globalThis.fetch = function () {
    chamadasFetch += 1;
    throw new Error("fetch real nao permitido");
  };
  try {
    const mock = clienteSucesso("created");
    const resultado = await rpc.transmitirNotaFiscal(opcoes({ client: mock }));
    assert.equal(resultado.status, "created");
    assert.equal(chamadasFetch, 0);
    assert.equal(mock.chamadas.length, 1);
  } finally {
    globalThis.fetch = fetchOriginal;
  }
});

/* -------------------------------------------------------------------------
 * Bloqueios locais e configuracao
 * ---------------------------------------------------------------------- */

test("extra: P0001 de validacao de conteudo e distinto de conflito", async () => {
  const mock = clienteErro("P0001", "Conteúdo da nota tem chave desconhecida ou ausente.");
  const resultado = await rpc.transmitirNotaFiscal(opcoes({ client: mock }));
  assert.equal(resultado.status, "rejected");
  assert.equal(resultado.error.kind, "validacao");
  assert.equal(resultado.error.code, "P0001");
});

test("extra: bloqueio local antes da RPC", async () => {
  const notaInvalida = nota();
  notaInvalida.linhas[0].modalidade = "";
  const mock = clienteSucesso("created");
  const resultado = await rpc.transmitirNotaFiscal(opcoes({ nota: notaInvalida, client: mock }));
  assert.equal(resultado.status, "rejected");
  assert.equal(resultado.error.kind, "validacao_local");
  assert.equal(mock.chamadas.length, 0);
});

test("extra: cliente injetado ausente", async () => {
  const resultado = await rpc.transmitirNotaFiscal(opcoes());
  assert.equal(resultado.status, "rejected");
  assert.equal(resultado.error.kind, "configuracao");
  assert.equal(resultado.envelope, null);
});

/* -------------------------------------------------------------------------
 * A2.4: modalidade, limites, envelope, resposta e erros
 * ---------------------------------------------------------------------- */

test("24. modalidade common local vira comum no contrato RPC", async () => {
  const mock = clienteSucesso("created");
  const resultado = await rpc.transmitirNotaFiscal(opcoes({
    nota: nota({ linhas: [linha({ modalidade: "common" })] }),
    client: mock
  }));
  assert.equal(resultado.status, "created");
  assert.equal(mock.chamadas[0].argumentos.p_content.lines[0].modality, "comum");
});

test("25. folha 9999 e aceita; 10000 e bloqueada antes da RPC", async () => {
  const mockOk = clienteSucesso("created");
  const ok = await rpc.transmitirNotaFiscal(opcoes({
    nota: nota({ folha: "9999" }),
    client: mockOk
  }));
  assert.equal(ok.status, "created");
  assert.equal(ok.envelope.p_content.header.note_sheet, 9999);

  const mockErro = clienteSucesso("created");
  const erro = await rpc.transmitirNotaFiscal(opcoes({
    nota: nota({ folha: "10000" }),
    client: mockErro
  }));
  assert.equal(erro.status, "rejected");
  assert.equal(erro.error.kind, "validacao_local");
  assert.equal(mockErro.chamadas.length, 0);
});

test("26. 2000 linhas sao aceitas; 2001 sao bloqueadas antes da RPC", async () => {
  const mockOk = clienteSucesso("created");
  const ok = await rpc.transmitirNotaFiscal(opcoes({
    nota: notaComLinhas(2000),
    client: mockOk
  }));
  assert.equal(ok.status, "created");
  assert.equal(ok.line_count, 2000);
  assert.equal(ok.line_ids.length, 2000);

  const mockErro = clienteSucesso("created");
  const erro = await rpc.transmitirNotaFiscal(opcoes({
    nota: notaComLinhas(2001),
    client: mockErro
  }));
  assert.equal(erro.status, "rejected");
  assert.equal(erro.error.kind, "validacao_local");
  assert.equal(mockErro.chamadas.length, 0);
});

test("26b. valores altos em centavos preservam escala 2", async () => {
  const mock = clienteSucesso("created");
  const resultado = await rpc.transmitirNotaFiscal(opcoes({
    nota: notaComCentavos(7926541935826),
    client: mock
  }));
  assert.equal(resultado.status, "created");
  assert.equal(mock.chamadas[0].argumentos.p_content.lines[0].gross_value, 79265419358.26);
  assert.equal(mock.chamadas[0].argumentos.p_content.summary.gross_value, 79265419358.26);
});

test("26c. preco alto com seis casas nao e rechacado por falso negativo", async () => {
  const mock = clienteSucesso("created");
  const resultado = await rpc.transmitirNotaFiscal(opcoes({
    nota: nota({ linhas: [linha({ preco: "4361085738,131702" })] }),
    client: mock
  }));
  assert.equal(resultado.status, "created");
  assert.equal(mock.chamadas[0].argumentos.p_content.lines[0].price, 4361085738.131702);
});

test("26d. escala de tres casas no envelope e bloqueada", () => {
  const env = envelopeClonado();
  env.p_content.lines[0].gross_value = 1.234;
  assert.throws(() => rpc.validarEnvelope(env), /escala/);

  const grande = envelopeClonado();
  grande.p_content.summary.gross_value = 999999999999.999;
  assert.throws(() => rpc.validarEnvelope(grande), /escala/);
});

test("27. validarEnvelope exige chaves exatas em todos os niveis", () => {
  const alteracoes = [
    function (env) { env.extra = true; },
    function (env) { delete env.p_supersedes_id; },
    function (env) { env.p_content.extra = true; },
    function (env) { delete env.p_content.schema; },
    function (env) { env.p_content.header.extra = true; },
    function (env) { delete env.p_content.header.account_id; },
    function (env) { env.p_content.lines[0].extra = true; },
    function (env) { delete env.p_content.lines[0].price; },
    function (env) { env.p_content.summary.extra = true; },
    function (env) { delete env.p_content.summary.total_net; }
  ];
  alteracoes.forEach(function (alterar) {
    const env = envelopeClonado();
    alterar(env);
    assert.throws(() => rpc.validarEnvelope(env));
  });


});

test("28. envelope adulterado e bloqueado antes da RPC", async () => {
  const env = envelopeClonado();
  env.p_content.lines[0].modality = "common";
  const mock = clienteSucesso("created");
  const resultado = await rpc.transmitirNotaFiscal({ envelope: env, client: mock });
  assert.equal(resultado.status, "rejected");
  assert.equal(resultado.error.kind, "validacao_local");
  assert.equal(mock.chamadas.length, 0);
});

test("29. client_line_id duplicado e bloqueado", () => {
  const env = envelopeClonado({ nota: notaDuasLinhas() });
  env.p_content.lines[1].client_line_id = env.p_content.lines[0].client_line_id;
  assert.throws(() => rpc.validarEnvelope(env), /client_line_id/);
});

test("30. line_number fora de sequencia e bloqueado", () => {
  const env = envelopeClonado();
  env.p_content.lines[0].line_number = 2;
  assert.throws(() => rpc.validarEnvelope(env), /line_number/);
});

test("30b. valores invalidos no envelope sao bloqueados", () => {
  const alteracoes = [
    function (env) { env.p_content.header.note_sheet = 10000; },
    function (env) { env.p_content.header.account_id = "nao-e-uuid"; },
    function (env) { env.p_content.lines[0].price = "100"; },
    function (env) { env.p_content.lines[0].quantity = 0; },
    function (env) { env.p_content.lines[0].side = "invalid"; },
    function (env) { env.p_content.lines[0].ticker = "wdo"; },
    function (env) { env.p_content.summary.total_net = "0"; }
  ];
  alteracoes.forEach(function (alterar) {
    const env = envelopeClonado();
    alterar(env);
    assert.throws(() => rpc.validarEnvelope(env));
  });

  const aVista = envelopeClonado();
  aVista.p_content.header.mode = "acoes_a_vista";
  aVista.p_content.lines[0].direction = "C";
  assert.throws(() => rpc.validarEnvelope(aVista), /compra exige direction D/);
});

test("31. supersedes_id divergente na resposta e indeterminado", async () => {
  const mock = clienteSucesso("created", { supersedes_id: OUTRO_UUID });
  const resultado = await rpc.transmitirNotaFiscal(opcoes({ client: mock }));
  assert.equal(resultado.status, "indeterminate");
  assert.equal(resultado.error.kind, "resposta_invalida");
  assert.equal(resultado.error.campo, "supersedes_id");
  assert.ok(resultado.envelope);
});

test("32. note_status lancada e aceito como nota vigente", async () => {
  const mock = clienteSucesso("replayed", { note_status: "lancada" });
  const resultado = await rpc.transmitirNotaFiscal(opcoes({ client: mock }));
  assert.equal(resultado.status, "replayed");
  assert.equal(resultado.ok, true);
  assert.equal(resultado.note_status, "lancada");
  assert.equal(resultado.supersedes_id, null);
});

test("33. note_status substituida nao e apresentado como vigente", async () => {
  const mock = clienteSucesso("replayed", { note_status: "substituida" });
  const resultado = await rpc.transmitirNotaFiscal(opcoes({ client: mock }));
  assert.equal(resultado.status, "rejected");
  assert.equal(resultado.ok, false);
  assert.equal(resultado.retryable, false);
  assert.equal(resultado.error.kind, "versao_nao_vigente");
  assert.equal(resultado.replayed, true);
  assert.equal(resultado.note_status, "substituida");
  assert.equal(resultado.response.note_status, "substituida");
});

test("34. created com note_status substituida e resposta invalida", async () => {
  const mock = clienteSucesso("created", { note_status: "substituida" });
  const resultado = await rpc.transmitirNotaFiscal(opcoes({ client: mock }));
  assert.equal(resultado.status, "indeterminate");
  assert.equal(resultado.error.kind, "resposta_invalida");
  assert.equal(resultado.error.campo, "note_status");
});

test("35. replay por hash com outro client_id nao e sucesso local", async () => {
  const mock = clienteSucesso("replayed", { client_id: OUTRO_UUID });
  const resultado = await rpc.transmitirNotaFiscal(opcoes({ client: mock }));
  assert.equal(resultado.status, "rejected");
  assert.equal(resultado.ok, false);
  assert.equal(resultado.retryable, false);
  assert.equal(resultado.error.kind, "conteudo_ja_registrado_outra_identidade");
  assert.equal(resultado.remote_client_id, OUTRO_UUID);
  assert.equal(resultado.response.client_id, OUTRO_UUID);
});

test("35b. line_ids fora de ordem e resposta invalida", async () => {
  const mock = clienteSucesso("created");
  mock.rpc = function (funcao, argumentos) {
    mock.chamadas.push({ funcao, argumentos });
    const data = respostaPara(argumentos, "created");
    data.line_ids.reverse();
    return Promise.resolve({ data, error: null });
  };
  const resultado = await rpc.transmitirNotaFiscal(opcoes({
    nota: notaDuasLinhas(),
    client: mock
  }));
  assert.equal(resultado.status, "indeterminate");
  assert.equal(resultado.error.kind, "resposta_invalida");
  assert.equal(resultado.error.campo, "line_ids.line_number");
});

test("35c. trade_id duplicado na resposta e invalido", async () => {
  const mock = clienteSucesso("created");
  mock.rpc = function (funcao, argumentos) {
    mock.chamadas.push({ funcao, argumentos });
    const data = respostaPara(argumentos, "created");
    data.line_ids[1].trade_id = data.line_ids[0].trade_id;
    return Promise.resolve({ data, error: null });
  };
  const resultado = await rpc.transmitirNotaFiscal(opcoes({
    nota: notaDuasLinhas(),
    client: mock
  }));
  assert.equal(resultado.status, "indeterminate");
  assert.equal(resultado.error.kind, "resposta_invalida");
  assert.equal(resultado.error.campo, "line_ids.trade_id");
});

test("36. HTTP 401 e classificado como sessao expirada", async () => {
  const mock = clienteErro(null, "Unauthorized", 401);
  const resultado = await rpc.transmitirNotaFiscal(opcoes({ client: mock }));
  assert.equal(resultado.status, "rejected");
  assert.equal(resultado.retryable, false);
  assert.equal(resultado.reauthRequired, true);
  assert.equal(resultado.error.kind, "sessao_expirada");
  assert.equal(resultado.error.http_status, 401);
  assert.ok(resultado.envelope);
  assert.equal(mock.chamadas.length, 1);
});

test("36b. codigo 401 tambem e sessao expirada", async () => {
  const mock = clienteErro("401", "Unauthorized", 400);
  const resultado = await rpc.transmitirNotaFiscal(opcoes({ client: mock }));
  assert.equal(resultado.status, "rejected");
  assert.equal(resultado.error.kind, "sessao_expirada");
  assert.equal(resultado.reauthRequired, true);
});

test("37. PGRST301 e classificado como sessao expirada", async () => {
  const mock = clienteErro("PGRST301", "JWT expired", 400);
  const resultado = await rpc.transmitirNotaFiscal(opcoes({ client: mock }));
  assert.equal(resultado.status, "rejected");
  assert.equal(resultado.error.kind, "sessao_expirada");
  assert.equal(resultado.reauthRequired, true);
});

test("38. PGRST106 e classificado como configuracao", async () => {
  const mock = clienteErro("PGRST106", "The schema must be one of the following", 406);
  const resultado = await rpc.transmitirNotaFiscal(opcoes({ client: mock }));
  assert.equal(resultado.status, "rejected");
  assert.equal(resultado.error.kind, "configuracao");
  assert.equal(resultado.retryable, false);
});

test("39. PGRST202 e classificado como configuracao", async () => {
  const mock = clienteErro("PGRST202", "Could not find the function", 404);
  const resultado = await rpc.transmitirNotaFiscal(opcoes({ client: mock }));
  assert.equal(resultado.status, "rejected");
  assert.equal(resultado.error.kind, "configuracao");
  assert.equal(resultado.retryable, false);
});

test("40. HTTP 408, 429 e 5xx sao transitorios", async () => {
  for (const status of [408, 429, 500, 503]) {
    const mock = clienteErro(null, "indisponivel", status);
    const resultado = await rpc.transmitirNotaFiscal(opcoes({ client: mock }));
    assert.equal(resultado.status, "indeterminate", "status HTTP " + status);
    assert.equal(resultado.retryable, true, "status HTTP " + status);
    assert.equal(resultado.error.kind, "transitorio", "status HTTP " + status);
    assert.equal(resultado.error.http_status, status);
    assert.ok(resultado.envelope);
  }
});

test("41. SQLSTATE da classe 40 e transitorio", async () => {
  const mock = clienteErro("40001", "serialization failure", 400);
  const resultado = await rpc.transmitirNotaFiscal(opcoes({ client: mock }));
  assert.equal(resultado.status, "indeterminate");
  assert.equal(resultado.retryable, true);
  assert.equal(resultado.error.kind, "transitorio");
  assert.equal(resultado.error.code, "40001");
});

test("41b. codigo desconhecido nao e convertido em timeout", async () => {
  const mock = clienteErro("XX999", "erro nao classificado", 400);
  const resultado = await rpc.transmitirNotaFiscal(opcoes({ client: mock }));
  assert.equal(resultado.status, "rejected");
  assert.equal(resultado.retryable, false);
  assert.equal(resultado.error.kind, "rpc");
  assert.equal(resultado.error.code, "XX999");
});

test("41c. falha de rede nao e classificada como timeout", () => {
  const erro = rpc.classificarErroRpc(new Error("Failed to fetch"));
  assert.equal(erro.kind, "network");
  assert.equal(erro.retryable, true);
});

test("42. retry preserva envelope congelado e payload original", async () => {
  const primeiro = cliente(() => new Promise(() => {}));
  const r1 = await rpc.transmitirNotaFiscal(opcoes({ client: primeiro, timeoutMs: 10 }));
  assert.equal(r1.status, "indeterminate");
  assert.equal(Object.isFrozen(r1.envelope), true);
  assert.equal(Object.isFrozen(r1.envelope.p_content), true);
  const payloadOriginal = copiar(primeiro.chamadas[0].argumentos);

  const segundo = clienteSucesso("created");
  const r2 = await rpc.transmitirNotaFiscal({ envelope: r1.envelope, client: segundo });
  assert.equal(r2.status, "created");
  assert.equal(Object.isFrozen(r2.envelope), true);
  assert.deepEqual(segundo.chamadas[0].argumentos, payloadOriginal);
  assert.deepEqual(r2.envelope, r1.envelope);
});

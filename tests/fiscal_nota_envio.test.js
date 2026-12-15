"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const adapter = require("../site-fiscal/fiscal-nota-v3.js");
const rpc = require("../site-fiscal/fiscal-nota-v3-rpc.js");
const envio = require("../site-fiscal/fiscal-nota-envio.js");
const fixture = require("./fixtures/nota-v3-sintetica.js");

function preparar(overrides) {
  const nota = Object.assign(fixture.nota(), { origem_dados: "manual" }, overrides || {});
  const opcoes = fixture.opcoes();
  const adaptado = adapter.adaptarNota(nota, opcoes);
  assert.equal(adaptado.ok, true, JSON.stringify(adaptado.bloqueios));
  return { nota, envelope: adaptado.payload };
}

function bridge(handler) {
  const chamadas = [];
  return {
    chamadas,
    createNoteV3: function (payload, opcoes) {
      chamadas.push({ payload, opcoes });
      return handler(payload, opcoes);
    }
  };
}

function respostaCreated(payload) {
  return {
    data: fixture.respostaCriada(payload),
    error: null,
    status: 201
  };
}

test("envio V3: nota manual A Vista valida chama RPC uma vez", async function () {
  const { nota, envelope } = preparar();
  let rpcCalls = 0;
  const impl = bridge(function (payload) {
    return Promise.resolve(respostaCreated(payload));
  });
  const rpcFake = {
    transmitirNotaFiscalV3: async function (args) {
      rpcCalls += 1;
      return rpc.transmitirNotaFiscalV3(args);
    }
  };
  const resultado = await envio.enviarNotaManualAvista({
    nota,
    notaSnapshot: JSON.stringify(nota),
    previewValido: true,
    ownerId: fixture.OWNER_ID,
    envelope,
    bridge: impl,
    rpc: rpcFake
  });
  assert.equal(resultado.ok, true);
  assert.equal(resultado.status, "created");
  assert.equal(rpcCalls, 1);
  assert.equal(impl.chamadas.length, 1);
  assert.equal(impl.chamadas[0].opcoes.expectedUserId, fixture.OWNER_ID);
});

test("envio V3: PDF importado bloqueia antes da ponte", async function () {
  const { nota, envelope } = preparar({ origem_dados: "pdf_import" });
  let chamadas = 0;
  const resultado = await envio.enviarNotaManualAvista({
    nota, notaSnapshot: JSON.stringify(nota), previewValido: true,
    ownerId: fixture.OWNER_ID, envelope,
    bridge: bridge(function () { chamadas += 1; return Promise.resolve(respostaCreated(envelope)); })
  });
  assert.equal(resultado.status, "rejected");
  assert.equal(resultado.error.code, "ORIGEM_NAO_MANUAL");
  assert.equal(chamadas, 0);
});

test("envio V3: Day Trade/Futuros bloqueia antes da ponte", async function () {
  const { nota, envelope } = preparar();
  nota.modo = "day_trade_futuros";
  let chamadas = 0;
  const resultado = await envio.enviarNotaManualAvista({
    nota, notaSnapshot: JSON.stringify(nota), previewValido: true,
    ownerId: fixture.OWNER_ID, envelope,
    bridge: bridge(function () { chamadas += 1; return Promise.resolve(respostaCreated(envelope)); })
  });
  assert.equal(resultado.status, "rejected");
  assert.equal(resultado.error.code, "MERCADO_NAO_SUPORTADO");
  assert.equal(chamadas, 0);
});

test("envio V3: nota historica sem origem manual bloqueia", async function () {
  const { nota, envelope } = preparar();
  delete nota.origem_dados;
  let chamadas = 0;
  const resultado = await envio.enviarNotaManualAvista({
    nota, notaSnapshot: JSON.stringify(nota), previewValido: true,
    ownerId: fixture.OWNER_ID, envelope,
    bridge: bridge(function () { chamadas += 1; return Promise.resolve(respostaCreated(envelope)); })
  });
  assert.equal(resultado.status, "rejected");
  assert.equal(resultado.error.code, "ORIGEM_NAO_MANUAL");
  assert.equal(chamadas, 0);
});

test("envio V3: preview ausente ou nota alterada bloqueia", async function () {
  const { nota, envelope } = preparar();
  let chamadas = 0;
  const call = function (changes) {
    return envio.enviarNotaManualAvista(Object.assign({
      nota, notaSnapshot: JSON.stringify(nota), previewValido: true,
      ownerId: fixture.OWNER_ID, envelope,
      bridge: bridge(function () { chamadas += 1; return Promise.resolve(respostaCreated(envelope)); })
    }, changes || {}));
  };
  const semPreview = await call({ previewValido: false });
  assert.equal(semPreview.error.code, "PREVIEW_INVALIDO");
  const alterada = await call({ notaSnapshot: "{}" });
  assert.equal(alterada.error.code, "NOTA_ALTERADA");
  assert.equal(chamadas, 0);
});

test("envio V3: client_id e cabecalho divergentes bloqueiam", async function () {
  const { nota, envelope } = preparar();
  let chamadas = 0;
  const impl = bridge(function () { chamadas += 1; return Promise.resolve(respostaCreated(envelope)); });
  const divergente = JSON.parse(JSON.stringify(envelope));
  divergente.p_client_id = "99999999-9999-4999-8999-999999999999";
  const resultadoId = await envio.enviarNotaManualAvista({
    nota, notaSnapshot: JSON.stringify(nota), previewValido: true,
    ownerId: fixture.OWNER_ID, envelope: divergente, bridge: impl
  });
  assert.equal(resultadoId.error.code, "CLIENT_ID_DIVERGENTE");
  const sourcePdf = JSON.parse(JSON.stringify(envelope));
  sourcePdf.p_content.header.source = "pdf_import";
  const resultadoFonte = await envio.enviarNotaManualAvista({
    nota, notaSnapshot: JSON.stringify(nota), previewValido: true,
    ownerId: fixture.OWNER_ID, envelope: sourcePdf, bridge: impl
  });
  assert.equal(resultadoFonte.error.code, "ENVELOPE_DIVERGENTE");
  assert.equal(chamadas, 0);
});

test("envio V3: resultado indeterminado nao dispara retry", async function () {
  const { nota, envelope } = preparar();
  let chamadas = 0;
  const resultado = await envio.enviarNotaManualAvista({
    nota, notaSnapshot: JSON.stringify(nota), previewValido: true,
    ownerId: fixture.OWNER_ID, envelope,
    bridge: bridge(function () {
      chamadas += 1;
      return new Promise(function () {});
    }),
    rpc: {
      transmitirNotaFiscalV3: async function (args) {
        return rpc.transmitirNotaFiscalV3(Object.assign({}, args, { timeoutMs: 5 }));
      }
    }
  });
  assert.equal(resultado.status, "indeterminate");
  assert.equal(chamadas, 1);
});


test("interface: botao explicito, confirmacao, modulo de envio e bloqueio de retry indeterminado", function () {
  const html = fs.readFileSync(
    path.join(__dirname, "..", "site-fiscal", "index.html"),
    "utf8"
  );
  const rpcScript = html.indexOf('src="fiscal-nota-v3-rpc.js"');
  const envioScript = html.indexOf('src="fiscal-nota-envio.js"');
  assert.ok(rpcScript >= 0 && envioScript > rpcScript);
  assert.ok(html.includes('id="btnPrepEnviarSupabase"'));
  assert.ok(html.includes("function preparoMostrarEnvioBloqueado"));
  assert.ok(html.includes("Envio bloqueado: "));
  assert.ok(html.includes("btnPrepEnviarSupabase: preparoEnviarSupabaseUI"));
  assert.ok(html.includes("window.confirm("));
  assert.ok(html.includes("window.FiscalNotaEnvio.enviarNotaManualAvista"));
  assert.ok(html.includes('resultado.status === "indeterminate"'));
  assert.ok(html.includes("repita o envio agora"));
});

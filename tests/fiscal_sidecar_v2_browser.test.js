"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { webcrypto } = require("node:crypto");
const { TextEncoder, TextDecoder } = require("node:util");

const RAIZ = path.join(__dirname, "..");
const SITE = path.join(RAIZ, "site-fiscal");
const INDEX = path.join(SITE, "index.html");
const FIXTURE = require("./fixtures/nota-v3-sintetica.js");

const SCRIPTS_V2 = Object.freeze([
  "fiscal-identidade.js",
  "fiscal-envelope-canonico.js",
  "fiscal-sidecar-v2-estados.js",
  "fiscal-sidecar-v2-fencing.js",
  "fiscal-sidecar-v2-persistencia.js",
  "fiscal-sidecar-v2-envelope.js",
  "fiscal-sidecar-v2-journal.js",
  "fiscal-sidecar-v2-reconciliacao.js",
  "fiscal-sidecar-v2-nucleo.js",
  "fiscal-remoto.js",
  "fiscal-backup-integrado.js",
  "fiscal-backup-completo-v2.js"
]);

function criarContextoNavegador() {
  const contexto = vm.createContext({
    crypto: webcrypto,
    TextEncoder,
    TextDecoder,
    console,
    setTimeout,
    clearTimeout,
    URL,
    Date
  });

  const scripts = [
    "fiscal-nota-v2.js",
    "fiscal-componentes.js",
    "fiscal-nota-v3.js",
    ...SCRIPTS_V2
  ];

  for (const arquivo of scripts) {
    const fonte = fs.readFileSync(path.join(SITE, arquivo), "utf8");
    vm.runInContext(fonte, contexto, { filename: arquivo });
  }

  return contexto;
}

function converterParaRealm(contexto, valor) {
  const texto = JSON.stringify(valor);
  return vm.runInContext("JSON.parse(" + JSON.stringify(texto) + ")", contexto);
}

test("index.html carrega V2 depois do adaptador FiscalNotaV3 e na ordem de dependencias", function () {
  const html = fs.readFileSync(INDEX, "utf8");
  const tags = Array.from(html.matchAll(/<script\s+src=["']([^"']+)["']\s*><\/script>/g))
    .map(function (m) { return m[1]; });

  const required = [
    "fiscal-nota-v2.js",
    "fiscal-componentes.js",
    "fiscal-nota-v3.js",
    ...SCRIPTS_V2
  ];

  let anterior = -1;
  for (const arquivo of required) {
    const indice = tags.indexOf(arquivo);
    assert.notEqual(indice, -1, arquivo + " ausente de index.html");
    assert.ok(indice > anterior, arquivo + " fora da ordem de dependencias");
    anterior = indice;
  }
});

test("scripts V2 carregam como globals de navegador e registram envelope local sem transmissao", async function () {
  const contexto = criarContextoNavegador();

  for (const globalName of [
    "FiscalNotaV2",
    "FiscalComponentes",
    "FiscalNotaV3",
    "FiscalIdentidade",
    "FiscalEnvelopeCanonico",
    "FiscalSidecarV2Estados",
    "FiscalSidecarV2Fencing",
    "FiscalSidecarV2Persistencia",
    "FiscalSidecarV2Envelope",
    "FiscalSidecarV2Journal",
    "FiscalSidecarV2Reconciliacao",
    "FiscalSidecarV2",
    "FiscalRemoto",
    "FiscalBackupIntegrado",
    "FiscalBackupCompletoV2"
  ]) {
    assert.ok(contexto[globalName], globalName + " nao foi publicado no global do navegador");
  }

  assert.equal(contexto.FiscalSidecarV2.AUTO_SEND, false);
  assert.equal(contexto.FiscalSidecarV2.TRANSMISSAO_HABILITADA, false);

  const notaLocal = FIXTURE.nota();
  notaLocal.origem_dados = "manual";
  const opcoes = FIXTURE.opcoes();
  const nota = converterParaRealm(contexto, notaLocal);
  const opcoesNoRealm = converterParaRealm(contexto, opcoes);
  const adaptado = contexto.FiscalNotaV3.adaptarNota(nota, opcoesNoRealm);

  assert.equal(adaptado.ok, true, JSON.stringify(adaptado.bloqueios));

  /* Backend de memoria intencional: o teste nao abre IndexedDB, nao cria
     stores reais e nao acessa rede, RPC ou Supabase. */
  const backend = contexto.FiscalSidecarV2Persistencia.criarBackendMemoria();
  assert.equal(backend.tipo, "memoria");

  let id = 0;
  const sidecar = contexto.FiscalSidecarV2.criarSidecarV2({
    backend,
    agora: function () { return "2026-12-14T12:00:00.000Z"; },
    gerarId: function () {
      id += 1;
      return "aaaaaaaa-0000-4000-8000-" + String(id).padStart(12, "0");
    }
  });

  const entrada = converterParaRealm(contexto, {
    owner_id: FIXTURE.OWNER_ID,
    local_id: notaLocal.id,
    note_version: 1,
    esquema_identidade: "fiscal-v3-client",
    envelope_json: JSON.stringify(adaptado.payload),
    source_json: JSON.stringify(notaLocal),
    supersedes_id: null
  });

  const registro = await sidecar.prepararEnvelope(entrada);
  const gravado = await sidecar.registrarEnvelope(registro);
  const relido = await sidecar.lerEnvelope(FIXTURE.OWNER_ID, registro.envelope_id);
  const journal = await sidecar.listarJournal(FIXTURE.OWNER_ID, registro.envelope_id);

  assert.equal(gravado.estado, "pending");
  assert.equal(gravado.idempotente, false);
  assert.equal(relido.estado, "pending");
  assert.equal(relido.envelope_hash, registro.envelope_hash);
  assert.equal(journal.length, 2);
  assert.equal(journal[0].tipo, "envelope_criado");
  assert.equal(journal[1].tipo, "transicao");
  assert.equal(sidecar.auto_send, false);
  assert.equal(sidecar.transmissao_habilitada, false);
  assert.equal(typeof sidecar.enviar, "undefined");
  assert.equal(typeof sidecar.sincronizar, "undefined");
});
test("index.html carrega backup completo V2 depois do backup V1 e preserva ambos os formatos", function () {
  const html = fs.readFileSync(INDEX, "utf8");
  const tags = Array.from(html.matchAll(/<script\s+src=["']([^"']+)["']\s*><\/script>/g))
    .map(function (m) { return m[1]; });
  const v1 = tags.indexOf("fiscal-backup-integrado.js");
  const v2 = tags.indexOf("fiscal-backup-completo-v2.js");
  assert.notEqual(v1, -1);
  assert.notEqual(v2, -1);
  assert.ok(v2 > v1);

  const contexto = criarContextoNavegador();
  const backupV2 = converterParaRealm(contexto, { schema: "fiscal-trader-backup-v2" });
  const backupV1 = converterParaRealm(contexto, { schema: "fiscal-trader-backup-v1" });
  assert.equal(contexto.FiscalBackupCompletoV2.classificarBackup(backupV2), "completo-v2");
  assert.equal(contexto.FiscalBackupCompletoV2.classificarBackup(backupV1), "integrado");
});

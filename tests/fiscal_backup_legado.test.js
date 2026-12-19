"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const BackupLegado = require("../site-fiscal/fiscal-backup-legado.js");
const BackupIntegrado = require("../site-fiscal/fiscal-backup-integrado.js");

const FISCAL_KEY = "fiscal-robosinais-v1";
const RISCO_KEY = "fiscal-risco-v1";

function fiscalLegado() {
  const notes = [
    { id: "n1", linhas: [{ ticker: "WIN G27" }, { ticker: "WDO F27" }] },
    { id: "n2", linhas: Array.from({ length: 10 }, () => ({ ticker: "WIN Z26" })) },
    { id: "n3", linhas: Array.from({ length: 14 }, () => ({ ticker: "WDO F27" })) },
    { id: "n4", linhas: Array.from({ length: 15 }, () => ({ ticker: "WIN Z26" })) }
  ];
  return {
    schema: "fiscal-site-v1",
    notas: notes,
    lotes: [{ id: "legacy-lot", valor: 3158937 }],
    abertura: { valor: 3158937 },
    abertura_comum: null,
    conferencias: {
      "2026-01": { status: "sem_operacoes", at: "2026-12-06T16:54:52.446Z" },
      "2026-12": {
        status: "pendente",
        at: "2026-12-06T16:54:52.446Z",
        reaberta_em: "2026-12-09T09:50:06.661Z",
        note: "Notas conferidas."
      }
    },
    comp: { comum_acum: 0 },
    audit: [],
    exported_at: null,
    regra: { versao: "legado" },
    // Metadado legado deve ser preservado mesmo sem ser interpretado/importado.
    pdf_metadata: { source: "historical-note" }
  };
}

function riscoLegado() {
  return {
    schema: "fiscal-risco-v1",
    saldo_caixa: 1983.71,
    percentual_limite: 5,
    posicoes: [],
    movimentos: [{ id: "fee-1", tipo: "taxa", valor: 16.45 }],
    abertura: null,
    painel_semanal: { saldo_inicial_centavos: 200016 },
    audit: []
  };
}

function storageFake(rawFiscal, rawRisco) {
  const values = new Map([
    [FISCAL_KEY, rawFiscal],
    [RISCO_KEY, rawRisco]
  ]);
  const calls = { reads: [], writes: 0, removals: 0, clears: 0 };
  return {
    calls,
    getItem(key) {
      calls.reads.push(key);
      return values.has(key) ? values.get(key) : null;
    },
    setItem() { calls.writes += 1; },
    removeItem() { calls.removals += 1; },
    clear() { calls.clears += 1; }
  };
}

async function arquivoTeste() {
  const rawFiscal = "  " + JSON.stringify(fiscalLegado(), null, 2) + "\n";
  const rawRisco = JSON.stringify(riscoLegado()) + "\n";
  const storage = storageFake(rawFiscal, rawRisco);
  const arquivo = await BackupLegado.exportarLocalStorage(storage, {
    exportedAt: "2026-12-19T10:00:00.000Z",
    origin: "https://alexandre-coutinho.github.io"
  });
  return { arquivo, storage, rawFiscal, rawRisco };
}

test("exporta as duas chaves globais preservando o texto bruto exato", async () => {
  const { arquivo, storage, rawFiscal, rawRisco } = await arquivoTeste();
  assert.equal(arquivo.schema, "fiscal-trader-legacy-archive-v1");
  assert.equal(arquivo.archive_type, "legacy_local_storage_preservation");
  assert.deepEqual(storage.calls.reads, [FISCAL_KEY, RISCO_KEY]);
  assert.equal(arquivo.entries.fiscal.key, FISCAL_KEY);
  assert.equal(arquivo.entries.risco.key, RISCO_KEY);
  assert.equal(arquivo.entries.fiscal.raw, rawFiscal);
  assert.equal(arquivo.entries.risco.raw, rawRisco);
  assert.deepEqual(arquivo.entries.fiscal.counts, {
    notas: 4,
    linhas: 41,
    lotes: 1,
    aberturas: 1,
    conferencias_mensais: 2,
    conferencias_pendentes: 1,
    conferencias_reabertas: 1
  });
  assert.deepEqual(arquivo.entries.risco.counts, {
    posicoes: 0,
    movimentos: 1,
    audit: 0
  });
  assert.equal(storage.calls.writes, 0);
  assert.equal(storage.calls.removals, 0);
  assert.equal(storage.calls.clears, 0);
  assert.deepEqual(await BackupLegado.validarArquivo(arquivo), {
    ok: true,
    schema: BackupLegado.SCHEMA,
    counts: {
      fiscal: arquivo.entries.fiscal.counts,
      risco: arquivo.entries.risco.counts
    }
  });
});

test("falha sem qualquer uma das duas chaves globais", async () => {
  const rawFiscal = JSON.stringify(fiscalLegado());
  const rawRisco = JSON.stringify(riscoLegado());
  await assert.rejects(
    BackupLegado.exportarLocalStorage(storageFake(null, rawRisco)),
    (erro) => erro.codigo === "CHAVE_AUSENTE" && erro.campo === FISCAL_KEY
  );
  await assert.rejects(
    BackupLegado.exportarLocalStorage(storageFake(rawFiscal, null)),
    (erro) => erro.codigo === "CHAVE_AUSENTE" && erro.campo === RISCO_KEY
  );
});

test("recusa JSON invalido e schemas que nao sejam os legados esperados", async () => {
  const rawRisco = JSON.stringify(riscoLegado());
  await assert.rejects(
    BackupLegado.montarArquivo({ rawFiscal: "{", rawRisco }),
    (erro) => erro.codigo === "JSON_INVALIDO"
  );
  await assert.rejects(
    BackupLegado.montarArquivo({
      rawFiscal: JSON.stringify({ ...fiscalLegado(), schema: "fiscal-site-v2" }),
      rawRisco
    }),
    (erro) => erro.codigo === "SCHEMA_INVALIDO"
  );
  await assert.rejects(
    BackupLegado.montarArquivo({
      rawFiscal: JSON.stringify(fiscalLegado()),
      rawRisco: JSON.stringify({ ...riscoLegado(), schema: "risco-site-v2" })
    }),
    (erro) => erro.codigo === "SCHEMA_INVALIDO"
  );
});

test("validador detecta adulteracao do conteudo bruto, contagens e integridade geral", async () => {
  const { arquivo } = await arquivoTeste();
  const brutoAlterado = structuredClone(arquivo);
  brutoAlterado.entries.fiscal.raw += " ";
  await assert.rejects(BackupLegado.validarArquivo(brutoAlterado), (erro) => erro.codigo === "HASH_DIVERGENTE");

  const contagemAlterada = structuredClone(arquivo);
  contagemAlterada.entries.fiscal.counts.linhas += 1;
  await assert.rejects(BackupLegado.validarArquivo(contagemAlterada), (erro) => erro.codigo === "CONTAGENS_DIVERGENTES");

  const integridadeAlterada = structuredClone(arquivo);
  integridadeAlterada.integrity.sha256 = "0".repeat(64);
  await assert.rejects(BackupLegado.validarArquivo(integridadeAlterada), (erro) => erro.codigo === "HASH_DIVERGENTE");
});

test("recusa campos desconhecidos e preserva propriedades JSON especiais", async () => {
  const { arquivo, rawRisco } = await arquivoTeste();
  const comCampoExtra = structuredClone(arquivo);
  comCampoExtra.restaurar_automaticamente = true;
  await assert.rejects(BackupLegado.validarArquivo(comCampoExtra), (erro) => erro.codigo === "CHAVES_INVALIDAS");

  const fiscalComPropriedadesEspeciais = fiscalLegado();
  Object.defineProperty(fiscalComPropriedadesEspeciais.conferencias, "__proto__", {
    value: { status: "pendente", origem: "registro historico" }, enumerable: true
  });
  Object.defineProperty(fiscalComPropriedadesEspeciais.conferencias, "prototype", {
    value: { observacao: "preservar" }, enumerable: true
  });
  Object.defineProperty(fiscalComPropriedadesEspeciais.conferencias, "constructor", {
    value: { legado: true }, enumerable: true
  });
  const rawFiscal = JSON.stringify(fiscalComPropriedadesEspeciais);
  const arquivado = await BackupLegado.montarArquivo({ rawFiscal, rawRisco });
  assert.equal(arquivado.entries.fiscal.raw, rawFiscal);
  const recuperado = JSON.parse(arquivado.entries.fiscal.raw);
  assert.equal(Object.hasOwn(recuperado.conferencias, "__proto__"), true);
  assert.equal(Object.hasOwn(recuperado.conferencias, "prototype"), true);
  assert.equal(Object.hasOwn(recuperado.conferencias, "constructor"), true);
  assert.deepEqual(recuperado.conferencias.__proto__, { status: "pendente", origem: "registro historico" });
  assert.deepEqual(recuperado.conferencias.prototype, { observacao: "preservar" });
  assert.deepEqual(recuperado.conferencias.constructor, { legado: true });
  assert.equal((await BackupLegado.validarArquivo(arquivado)).ok, true);
});

test("modulo nao disponibiliza API de importacao, restauracao ou exclusao", () => {
  assert.equal(typeof BackupLegado.importar, "undefined");
  assert.equal(typeof BackupLegado.restaurar, "undefined");
  assert.equal(typeof BackupLegado.aplicar, "undefined");
  assert.equal(typeof BackupLegado.exportarLocalStorage, "function");
  assert.equal(typeof BackupLegado.validarArquivo, "function");
});

test("arquivo legado nao e reconhecido como backup importavel pelo aplicativo", async () => {
  const { arquivo } = await arquivoTeste();
  assert.equal(BackupIntegrado.classificarBackup(arquivo), "desconhecido");
  const html = fs.readFileSync(require.resolve("../site-fiscal/index.html"), "utf8");
  assert.match(html, /<script src="fiscal-backup-legado\.js"><\/script>/);
  assert.match(html, /id="btnExportLegado"/);
  assert.match(html, /onclick = exportarArquivoLegado/);
});

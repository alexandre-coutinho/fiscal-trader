"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");

const ROOT = require("node:path").join(__dirname, "..");
const INDEX = fs.readFileSync(require("node:path").join(ROOT, "site-fiscal", "index.html"), "utf8");
const V3 = require("../site-fiscal/fiscal-nota-v3.js");
const Classificacao = require("../site-fiscal/fiscal-nota-classificacao.js");
const FIXTURE = require("./fixtures/nota-v3-sintetica.js");

function functionSource(name, nextName) {
  const start = INDEX.indexOf("function " + name + "(");
  const end = INDEX.indexOf("function " + nextName + "(", start + 1);
  assert.notEqual(start, -1, name + " missing");
  assert.notEqual(end, -1, nextName + " missing");
  return INDEX.slice(start, end);
}

test("nota salva registra a origem manual e a importacao PDF marca pdf_import", function () {
  assert.match(INDEX, /let origemNotaFormularioAtual = "manual";/);
  assert.match(INDEX, /origem_dados:\s*origemNotaFormularioAtual/);
  assert.match(INDEX, /function aplicarImportacaoPdf\(resultado\)\s*\{\s*origemNotaFormularioAtual = "pdf_import";/);
  assert.match(INDEX, /function iniciarNovaNotaManualUI\(\)/);
  assert.match(functionSource("iniciarNovaNotaManualUI", "aplicarImportacaoPdf"), /origemNotaFormularioAtual = "manual";/);
});

test("validador preserva a origem e não classifica registros históricos", function () {
  const start = INDEX.indexOf("function validarNota(nota) {");
  const end = INDEX.indexOf("function validarAbertura(", start);
  assert.notEqual(start, -1);
  assert.ok(end > start);
  const source = INDEX.slice(start, end);

  const sandbox = {
    FiscalNotaClassificacao: Classificacao,
    ehObjetoSimples: (x) => x !== null && typeof x === "object" && !Array.isArray(x),
    temChavePerigosa: () => false,
    chavesDesconhecidas: (obj, allow) => Object.keys(obj).some((key) => !allow.has(key)),
    validarIdSeguro: (x) => x,
    validarTextoSeguro: (x) => x,
    MODOS_NOTA: ["acoes_a_vista", "day_trade_futuros"],
    MAX_LINHAS_NOTA: 500,
    validarArray: (x) => x,
    validarLinhaNota: (x) => x,
    validarResumoNota: (x) => x,
    validarInteiroSeguro: (x) => x,
    validarDataIso: (x) => x,
    validarDataHoraIso: (x) => x
  };
  const vm = require("node:vm");
  vm.createContext(sandbox);
  vm.runInContext(source + "\nthis.validarNotaTeste = validarNota;", sandbox);

  const base = {
    id: "123e4567-e89b-42d3-a456-426614174000",
    modo: "acoes_a_vista",
    nr_nota: "123",
    folha: "1",
    data_pregao: "2026-12-14",
    corretora: "Corretora",
    nr_corretora: "",
    linhas: [],
    resumo: { r: {}, dc: {} },
    total_liquido: -100,
    total_conferencia: null,
    salva_em: "2026-12-14T12:00:00.000Z"
  };

  const legado = sandbox.validarNotaTeste({ ...base });
  assert.equal(legado.origem_dados, undefined);

  const manual = sandbox.validarNotaTeste({ ...base, origem_dados: "manual" });
  assert.equal(manual.origem_dados, "manual");

  const pdf = sandbox.validarNotaTeste({ ...base, origem_dados: "pdf_import" });
  assert.equal(pdf.origem_dados, "pdf_import");

  assert.throws(
    () => sandbox.validarNotaTeste({ ...base, origem_dados: "desconhecida" }),
    /origem de nota inválida/
  );
});

test("validador preserva classificação canônica aditiva e rejeita conflito de mercado", function () {
  const start = INDEX.indexOf("function validarNota(nota) {");
  const end = INDEX.indexOf("function validarAbertura(", start);
  const source = INDEX.slice(start, end);
  const vm = require("node:vm");
  const sandbox = {
    FiscalNotaClassificacao: Classificacao,
    ehObjetoSimples: (x) => x !== null && typeof x === "object" && !Array.isArray(x),
    temChavePerigosa: () => false,
    chavesDesconhecidas: (obj, allow) => Object.keys(obj).some((key) => !allow.has(key)),
    validarIdSeguro: (x) => x,
    validarTextoSeguro: (x) => x,
    MODOS_NOTA: ["acoes_a_vista", "day_trade_futuros"],
    MAX_LINHAS_NOTA: 500,
    validarArray: (x) => x,
    validarLinhaNota: (x) => x,
    validarResumoNota: (x) => x,
    validarInteiroSeguro: (x) => x,
    validarDataIso: (x) => x,
    validarDataHoraIso: (x) => x
  };
  vm.createContext(sandbox);
  vm.runInContext(source + "\nthis.validarNotaTeste = validarNota;", sandbox);

  const linha = {
    id: "linha-1", lado: "C", mercadoria: "PETR4", qtd: 100,
    preco: "40,32", valor: 403200, dc: "D", taxa: 0,
    modalidade: "common", tax_modality: "comum",
    operational_strategy: "swing_trade"
  };
  const base = {
    id: "123e4567-e89b-42d3-a456-426614174000",
    modo: "acoes_a_vista",
    nr_nota: "123", folha: "1", data_pregao: "2026-12-14",
    corretora: "Clear", nr_corretora: "", linhas: [linha],
    resumo: { r: {}, dc: {} }, total_liquido: -403200,
    total_conferencia: null, salva_em: "2026-12-14T12:00:00.000Z",
    classification_schema: Classificacao.SCHEMA,
    market: "a_vista", entry_model: "acoes_a_vista_v1"
  };
  const resultado = sandbox.validarNotaTeste(base);
  assert.equal(resultado.market, "a_vista");
  assert.equal(resultado.entry_model, "acoes_a_vista_v1");
  assert.equal(resultado.linhas[0].tax_modality, "comum");
  assert.equal(resultado.linhas[0].operational_strategy, "swing_trade");

  assert.throws(
    () => sandbox.validarNotaTeste({ ...base, market: "futuros" }),
    /market diverge do modo legado/
  );
});

test("UI libera registro V2 somente para proveniencia manual e prévia válida", function () {
  const gate = functionSource("preparoAtualizarDisponibilidadeV2", "preparoRegistrarV2UI");
  assert.match(gate, /nota\.origem_dados !== "manual"/);
  assert.match(gate, /nota histórica sem proveniência registrada/);
  assert.match(gate, /nota originada de PDF/);
  assert.match(gate, /preparoResultadoCorresponde\(nota\)/);
  assert.match(gate, /FiscalNotaV3\.adaptarNota/);
  assert.match(gate, /botao\.disabled = false/);
});

test("registro V2 usa apenas prepararEnvelope e registrarEnvelope locais", function () {
  const action = functionSource("preparoRegistrarV2UI", "preparoPrepararUI");
  assert.match(action, /nota\.origem_dados !== "manual"/);
  assert.match(action, /FiscalNotaV3\.adaptarNota/);
  assert.match(action, /sidecar\.prepararEnvelope\(/);
  assert.match(action, /sidecar\.registrarEnvelope\(/);
  assert.match(action, /obterSidecarV2\(owner\)/);
  assert.doesNotMatch(action, /\bfetch\s*\(/);
  assert.doesNotMatch(action, /\.sincronizar\s*\(/);
  assert.doesNotMatch(action, /\.enviar\s*\(/);
  assert.doesNotMatch(action, /create_note_v3|create_note/);
});

test("V3 aceita uma nota manual à vista e bloqueia a mesma nota em Day Trade futuros", function () {
  const nota = FIXTURE.nota();
  nota.origem_dados = "manual";
  const opcoes = FIXTURE.opcoes();
  const manual = V3.adaptarNota(nota, opcoes);
  assert.equal(manual.ok, true, JSON.stringify(manual.bloqueios));

  const futuros = FIXTURE.nota();
  futuros.origem_dados = "manual";
  futuros.modo = "day_trade_futuros";
  const bloqueada = V3.adaptarNota(futuros, opcoes);
  assert.equal(bloqueada.ok, false);
  assert.ok(bloqueada.bloqueios.some((item) => item.codigo === "FUTUROS_BLOQUEADOS"));
});

test("UI Day Trade prepara manual e PDF V2 com proveniencia e bloqueia historico sem origem", function () {
  const gate = functionSource(
    "preparoAtualizarDisponibilidadeDayTrade",
    "preparoAtualizarDisponibilidadeV2"
  );
  assert.match(gate, /nota\.modo !== "day_trade_futuros"/);
  assert.match(gate, /nota\.origem_dados === "pdf_import"/);
  assert.match(gate, /nota\.origem_dados !== "manual"/);
  assert.match(gate, /preparoUltimoPdfRegistroDayTrade/);
  assert.match(gate, /transmitirNotaDayTradePdf/);
  assert.match(gate, /FiscalNotaRpc\.transmitirNotaDayTrade/);
  assert.match(gate, /FiscalAuthDayTrade\.createDayTradeNote/);
  assert.match(gate, /createDayTradePdfNote/);
  assert.match(gate, /registrarPdfDayTrade/);
  assert.match(gate, /fiscal-nota-v2/);
  assert.match(gate, /day_trade_futuros/);
  assert.match(gate, /preparoCatalogosCorrespondem\(nota\)/);
  assert.match(gate, /botao\.disabled = false/);
});

test("UI Day Trade exige confirmacao, usa RPC dedicada e nao repete resultado indeterminado", function () {
  const action = functionSource(
    "preparoEnviarDayTradeSupabaseUI",
    "preparoEnviarSupabaseUI"
  );
  assert.match(action, /window\.confirm\(/);
  assert.match(action, /transmitirNotaDayTrade/);
  assert.match(action, /transmitirNotaDayTradePdf/);
  assert.match(action, /create_daytrade_note/);
  assert.match(action, /DAYTRADE_PDF_RPC_NAME/);
  assert.match(action, /p_source_import_id/);
  assert.match(action, /registrarPdfDayTrade/);
  assert.match(action, /status === "indeterminate"/);
  assert.match(action, /Não repita o envio/);
  assert.match(action, /preparoUltimoPayloadDayTradeSnapshot/);
  assert.match(action, /expectedUserId: owner/);
  assert.doesNotMatch(action, /create_note_v3|create_note\(/);
  assert.doesNotMatch(action, /\.sincronizar\s*\(/);
});
test("preparador V3 usa resumo Clear manual e mantém IRRF separado sem mutar a nota", function () {
  const source = functionSource("preparoEntradaAdaptadorV3", "preparoAtualizarDisponibilidadeV2");
  const vm = require("node:vm");
  const catalogos = FIXTURE.opcoes();
  const sandbox = {
    preparoUltimoResultado: null,
    preparoCatalogosResolvidos: {
      broker: catalogos.broker,
      conta: catalogos.conta,
      instrumentos: catalogos.instrumentos
    },
    document: {
      getElementById: function () { return { value: "summary" }; }
    }
  };
  vm.createContext(sandbox);
  vm.runInContext(source + "\nthis.preparoEntradaTeste = preparoEntradaAdaptadorV3;", sandbox);

  const original = FIXTURE.nota();
  original.origem_dados = "manual";
  original.modo = "acoes_a_vista";
  original.resumo.pdf_clear = {
    custos_operacionais: {
      irrf_operacoes: { valor: "0,20", dc: "D" }
    }
  };
  const antes = JSON.stringify(original);
  const entrada = sandbox.preparoEntradaTeste(original, FIXTURE.OWNER_ID);

  assert.equal(JSON.stringify(original), antes);
  assert.equal(entrada.opcoes.source, "manual");
  assert.equal(entrada.opcoes.costSource, "manual_clear");
  assert.equal(entrada.opcoes.irrfStatus, "presente");
  assert.equal(entrada.opcoes.irrfNetTreatment, "separado");
  assert.equal(entrada.opcoes.sourceImportId, undefined);
  assert.equal(entrada.opcoes.documentId, undefined);
  assert.equal(entrada.opcoes.importRowIds, undefined);
});

test("confirmação de IRRF vazio permanece no fluxo manual legado sem mutar a nota", function () {
  const source = functionSource("preparoEntradaAdaptadorV3", "preparoAtualizarDisponibilidadeV2");
  const vm = require("node:vm");
  const catalogos = FIXTURE.opcoes();
  const sandbox = {
    preparoUltimoResultado: {
      irrfVazio: true,
      irrfVazioComoZero: true
    },
    preparoCatalogosResolvidos: {
      broker: catalogos.broker,
      conta: catalogos.conta,
      instrumentos: catalogos.instrumentos
    },
    document: {
      getElementById: function () { return { value: "summary" }; }
    }
  };
  vm.createContext(sandbox);
  vm.runInContext(source + "\nthis.preparoEntradaTeste = preparoEntradaAdaptadorV3;", sandbox);

  const original = FIXTURE.nota();
  original.origem_dados = "manual";
  original.modo = "day_trade_futuros";
  original.resumo.r.irrf = "";
  const entrada = sandbox.preparoEntradaTeste(original, FIXTURE.OWNER_ID);

  assert.equal(original.resumo.r.irrf, "");
  assert.equal(entrada.nota.resumo.r.irrf, "0,00");
  assert.equal(entrada.opcoes.source, "manual");
  assert.equal(entrada.opcoes.costSource, "summary");
  assert.equal(entrada.opcoes.irrfStatus, "presente");
  assert.equal(entrada.opcoes.irrfNetTreatment, "separado");
});

test("prévia Ações à Vista usa V3 e não exige o preparador legado de totais genéricos", function () {
  const source = functionSource("preparoPrepararUI", "preparoCopiarUI");
  assert.match(source, /if \(nota\.modo === "acoes_a_vista"\)/);
  assert.match(source, /preparoEntradaAdaptadorV3\(nota, owner\)/);
  assert.match(source, /preparoRenderResultadoV3\(adaptado\)/);
  assert.match(source, /preparoAtualizarDisponibilidadeV2\(nota, adaptado\)/);
  assert.match(source, /preparoModulo\(\)\.prepararPrevia\(/);
  assert.match(source, /Pré-visualização V3 pronta\. Nada foi enviado nem gravado\./);
});


test("Day Trade trata IRRF da nota vazio como zero sem checkbox e preserva o valor projetado", function () {
  const exibir = functionSource("preparoExibirIrrf", "preparoResolverCatalogosUI");
  const vm = require("node:vm");

  function executarExibicao(modo) {
    const wrap = { hidden: false };
    const check = { checked: true };
    const sandbox = {
      document: {
        getElementById: function (id) {
          return id === "prepIrrfWrap" ? wrap : check;
        }
      },
      preparoModulo: function () {
        return { analisarNotaLocal: function () { return { irrfVazio: true }; } };
      }
    };
    vm.createContext(sandbox);
    vm.runInContext(exibir.slice(0, exibir.lastIndexOf("async ")) + "\nthis.executar = preparoExibirIrrf;", sandbox);
    const resultado = sandbox.executar({ modo: modo });
    return { resultado: resultado, wrap: wrap, check: check };
  }

  const dayTrade = executarExibicao("day_trade_futuros");
  assert.equal(dayTrade.resultado, true);
  assert.equal(dayTrade.wrap.hidden, true);
  assert.equal(dayTrade.check.checked, false);

  const outroModo = executarExibicao("outro_modo");
  assert.equal(outroModo.resultado, true);
  assert.equal(outroModo.wrap.hidden, false);
  assert.equal(outroModo.check.checked, true);

  const preparar = functionSource("preparoPrepararUI", "preparoCopiarUI");
  assert.match(preparar, /irrfZeroAutomatico = nota\.modo === "day_trade_futuros" && irrfVazio/);
  assert.match(preparar, /irrfVazioComoZero: confirmado/);

  const corresponde = functionSource("preparoResultadoCorresponde", "preparoCamposCatalogoAlterados");
  const sandbox = {
    preparoUltimoResultado: {
      irrfVazio: true,
      irrfVazioComoZero: true,
      irrfZeroAutomatico: true
    },
    preparoResultadoContexto: {},
    preparoContextoCorresponde: function () { return true; },
    preparoCatalogosCorrespondem: function () { return true; },
    document: {
      getElementById: function () { return { checked: false }; }
    }
  };
  vm.createContext(sandbox);
  vm.runInContext(corresponde + "\nthis.executar = preparoResultadoCorresponde;", sandbox);
  assert.equal(sandbox.executar({ modo: "day_trade_futuros" }), true);
});

test("preparador Clear oculta a confirmação legada de IRRF vazio em Ações à Vista", function () {
  const source = functionSource("preparoExibirIrrf", "preparoResolverCatalogosUI");
  assert.match(source, /nota\.modo === "acoes_a_vista"/);
  assert.match(source, /wrap\.hidden = true/);
  assert.match(source, /return false/);
});


test("envio Day Trade confirmado mostra somente a mensagem verde de sucesso", function () {
  const action = functionSource(
    "preparoEnviarDayTradeSupabaseUI",
    "preparoEnviarSupabaseUI"
  );
  const inicio = action.indexOf('if (resultado && resultado.ok === true');
  const fim = action.indexOf('botao.textContent = "Envio Day Trade recusado', inicio);
  assert.ok(inicio >= 0 && fim > inicio, "bloco de sucesso precisa existir");
  const sucesso = action.slice(inicio, fim);

  assert.match(sucesso, /status\.textContent = "Enviado com sucesso!"/);
  assert.match(sucesso, /status\.className = "ok"/);
  assert.match(sucesso, /statusV2\.textContent = ""/);
  assert.match(sucesso, /preparoStatus\("", ""\)/);
  assert.match(sucesso, /\["prepCatalogos", "prepIrrfWrap", "prepConferencia", "prepEnvelope", "prepAvisos"\]/);
  assert.match(sucesso, /botao\.hidden = true/);
  assert.match(sucesso, /copiar\.hidden = true/);
});


test("envio V3 de Ações à Vista confirmado usa a mesma confirmação verde resumida", function () {
  const action = functionSource("preparoEnviarSupabaseUI", "preparoRegistrarV2UI");
  const inicio = action.indexOf('if (resultado && resultado.ok === true');
  const fim = action.indexOf('if (resultado && resultado.status === "indeterminate"', inicio);
  assert.ok(inicio >= 0 && fim > inicio, "bloco de sucesso V3 precisa existir");
  const sucesso = action.slice(inicio, fim);

  assert.match(sucesso, /status\.textContent = "Enviado com sucesso!"/);
  assert.match(sucesso, /status\.className = "ok"/);
  assert.match(sucesso, /statusV2\.textContent = ""/);
  assert.match(sucesso, /preparoStatus\("", ""\)/);
  assert.match(sucesso, /\["prepCatalogos", "prepIrrfWrap", "prepConferencia", "prepEnvelope", "prepAvisos"\]/);
  assert.match(sucesso, /botao\.hidden = true/);
  assert.match(sucesso, /copiar\.hidden = true/);
});

test("UI V3 diferencia prévia local de envio remoto e protege proveniência PDF já registrada", function () {
  const gate = functionSource(
    "preparoAtualizarDisponibilidadeV2",
    "preparoEnviarDayTradeSupabaseUI"
  );
  assert.match(gate, /Prévia V3 aprovada localmente/);
  assert.match(gate, /somente após a confirmação do envio/);
  assert.match(gate, /Nada foi gravado ainda/);
  assert.doesNotMatch(gate, /PDF aprovado para envio V3 com proveniência/);

  const send = functionSource("preparoEnviarSupabaseUI", "preparoRegistrarV2UI");
  assert.match(send, /resultado && resultado\.document && resultado\.document\.import_id/);
  assert.match(send, /Proveniência registrada — recuperação pendente/);
  assert.match(send, /Não reenvie o PDF/);
  assert.match(send, /reutilizar a importação existente/);
});
test("prévia A Vista consulta por hash e bloqueia duplicidade antes de montar o envelope V3", function () {
  const start = INDEX.indexOf("async function preparoPrepararUI()");
  const end = INDEX.indexOf("function preparoCopiarUI(", start);
  assert.ok(start >= 0 && end > start);
  const source = INDEX.slice(start, end);
  assert.match(source, /await window\.FiscalAuthV3\.localizarPdfClear/);
  assert.match(source, /Nenhum novo upload será iniciado/);
  assert.match(source, /PROVENIENCIA|localizacaoPdf\.error/);
  assert.match(source, /alreadyRegistered:\s*true/);
  assert.match(source, /preparoUltimoPdfRegistro = null/);
});

test("adaptador V3 reutiliza document_id, import_id e import_row_ids já localizados", function () {
  const source = functionSource("preparoEntradaAdaptadorV3", "preparoMostrarEnvioBloqueado");
  const vm = require("node:vm");
  const file = {
    name: "nota-clear.pdf",
    size: 5,
    type: "",
    arrayBuffer: function () { return Promise.resolve(new ArrayBuffer(5)); }
  };
  const ids = {
    "cost:clearing:taxa_liquidacao": "10000000-0000-4000-8000-000000000001",
    "cost:clearing:taxa_registro": "10000000-0000-4000-8000-000000000002",
    "cost:bolsa:taxa_termo_opcoes": "10000000-0000-4000-8000-000000000003",
    "cost:bolsa:taxa_ana": "10000000-0000-4000-8000-000000000004",
    "cost:bolsa:emolumentos": "10000000-0000-4000-8000-000000000005",
    "cost:bolsa:taxa_transferencia_ativos": "10000000-0000-4000-8000-000000000006",
    "cost:custos_operacionais:taxa_operacional": "10000000-0000-4000-8000-000000000007",
    "cost:custos_operacionais:execucao": "10000000-0000-4000-8000-000000000008",
    "cost:custos_operacionais:taxa_custodia": "10000000-0000-4000-8000-000000000009",
    "cost:custos_operacionais:impostos": "10000000-0000-4000-8000-000000000010",
    "cost:custos_operacionais:outros": "10000000-0000-4000-8000-000000000011",
    "irrf:irrf_operacoes": "10000000-0000-4000-8000-000000000012"
  };
  const registro = {
    file, ownerId: "30000000-0000-4000-8000-000000000001",
    periodStart: "2026-12-08", periodEnd: "2026-12-08",
    documentId: "20000000-0000-4000-8000-000000000051",
    importId: "20000000-0000-4000-8000-000000000052",
    importRowIds: ids, alreadyRegistered: true,
    documentData: {
      document_id: "20000000-0000-4000-8000-000000000051",
      import_id: "20000000-0000-4000-8000-000000000052",
      storage_path: "30000000-0000-4000-8000-000000000001/20000000-0000-4000-8000-000000000051/nota.pdf",
      sha256: "a".repeat(64), byte_size: 5
    }
  };
  const sandbox = {
    preparoUltimoResultado: null,
    preparoUltimoPdfFile: file,
    preparoUltimoPdfContext: { nr_nota: "150704139", data_pregao: "2026-12-08" },
    preparoUltimoPdfRegistro: registro,
    preparoCatalogosResolvidos: { broker: {}, conta: {}, instrumentos: [] },
    window: { crypto: { randomUUID: () => { throw new Error("nao deve gerar IDs novos"); } } },
    JSON, String, Object
  };
  vm.createContext(sandbox);
  vm.runInContext(source + "\nthis.preparoTeste = preparoEntradaAdaptadorV3;", sandbox);
  const nota = {
    modo: "acoes_a_vista", origem_dados: "pdf_import",
    nr_nota: "150704139", data_pregao: "2026-12-08",
    resumo: { r: { irrf: "0,00" }, pdf_clear: { custos_operacionais: { irrf_operacoes: { valor: "0,00" } } } }
  };
  const result = sandbox.preparoTeste(nota, registro.ownerId);
  assert.equal(result.opcoes.documentId, registro.documentId);
  assert.equal(result.opcoes.sourceImportId, registro.importId);
  assert.deepEqual(result.opcoes.importRowIds, ids);
});

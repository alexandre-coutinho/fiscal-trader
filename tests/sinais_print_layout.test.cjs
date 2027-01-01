const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const html = fs.readFileSync(
  path.join(__dirname, "../site-fiscal/sinais.html"),
  "utf8"
);
const printCssMatch = html.match(/@media print\s*\{([\s\S]*?)\n\}/);
assert.ok(printCssMatch, "deve existir uma folha de estilos de impressão");
const printCss = printCssMatch[1];

test("oculta as colunas Resultado H1 e Diagnóstico somente na impressão", () => {
  assert.match(
    printCss,
    /#diagnosticPrintWrap th:nth-child\(3\),#diagnosticPrintWrap td:nth-child\(3\),#diagnosticPrintWrap th:nth-child\(4\),#diagnosticPrintWrap td:nth-child\(4\)\s*\{\s*display:none!important/
  );
  assert.match(html, /<th>Resultado H1<\/th>/);
  assert.match(html, /<th>Diagnóstico<\/th>/);
});

test("posiciona Tendência do lucro entre Diagnóstico e P/L atual", () => {
  assert.match(html, /<th>Diagnóstico<\/th><th>Tendência do lucro<\/th><th>P\/L atual<\/th>/);
  assert.match(printCss, /#diagnosticPrintWrap th:nth-child\(9\)\{width:18%\}/);
});

test("mantém as regras detalhadas na tela, mas oculta os trechos solicitados no PDF", () => {
  const title = html.indexOf("<h3>Diagnóstico por ativo — resultados da sessão</h3>");
  const guide = html.indexOf('class="diagnostic-rules-guide"', title);
  const metrics = html.indexOf('id="diagnosticSummary"', title);
  assert.ok(title >= 0, "título do diagnóstico deve existir");
  assert.ok(guide > title && guide < metrics, "resumo técnico deve permanecer na tela");
  assert.match(html, /<b>Filtro D1:<\/b>[\s\S]*EMA50[\s\S]*EMA9[\s\S]*EMA21/);
  assert.match(html, /class="print-hide-filter-d1-note">Com histórico suficiente,[\s\S]*indisponível\.<\/span>/);
  assert.match(html, /class="print-hide-result-h1"><b>Resultado H1:<\/b>[\s\S]*Pullback[\s\S]*Rompimento direto[\s\S]*Rompimento com reteste/);
  assert.match(printCss, /#diagnosticPrintWrap \.print-hide-filter-d1-note,#diagnosticPrintWrap \.print-hide-result-h1\{display:none!important\}/);
});

test("preserva orientação fundamentalista abaixo da tabela", () => {
  const table = html.indexOf('class="diagnostic-table-wrap"', html.indexOf('id="diagnosticPrintWrap"'));
  const guide = html.indexOf('class="fundamentalist-guide"', table);
  assert.ok(table >= 0 && guide > table);
  assert.match(html, /Como analisar P\/L e ROE/);
});

test("usa o próprio controle da etapa 2 para abrir diretamente o PowerShell", () => {
  assert.match(
    html,
    /<a id="btnValuationStep2" class="ghost valuation-step-launch" aria-disabled="true" tabindex="-1">[\s\S]*?Executar no PowerShell[\s\S]*?<\/a>/
  );
  assert.match(
    html,
    /function updateValuationStepButtons\(\)[\s\S]*?launchLink\.setAttribute\("href",launchUri\)/
  );
  assert.match(
    html,
    /function prepareValuationBridge\(\)[\s\S]*?valuationLaunchPrepared=true[\s\S]*?updateValuationStepButtons\(\)/
  );
  assert.match(
    html,
    /function copyValuationTickers\(\)[\s\S]*?prepareValuationBridge\(\)/
  );
  assert.match(
    html,
    /\$\("btnValuationStep2"\)\.addEventListener\("click",openValuationBridge\)/
  );
  assert.doesNotMatch(html, /valuationLaunchLink|copyValuationCommand|Abrir PowerShell/);
});


test("destaca em verde no PDF o Filtro D1 aprovado, ROE acima de 15% e P/L máximo acima de 100x", () => {
  assert.match(
    printCss,
    /#diagnosticPrintWrap td\.print-highlight-green\{background:#d9ead3!important;color:#14532d!important;border-color:#6aa84f!important;font-weight:700!important;-webkit-print-color-adjust:exact!important;print-color-adjust:exact!important\}/
  );
  assert.match(html, /const filterApproved=row\.filterLabel==="Aprovado";/);
  assert.match(html, /const roeAbove15=typeof \(pl&&pl\.roe\)==="number"&&Number\.isFinite\(pl\.roe\)&&pl\.roe>15;/);
  assert.ok(html.includes('const maxPlAbove100=typeof (pl&&pl.maximum)==="number"&&Number.isFinite(pl.maximum)&&pl.maximum>100;'));
  assert.ok(html.includes("'<td'+(maxPlAbove100?' class=\"print-highlight-green\"':'')+'>'+valuationCell(pl&&pl.maximum,pl&&pl.maximumPeriod)+'</td>'+"));
  assert.match(html, /filterApproved\?' class="print-highlight-green"':''/);
  assert.match(html, /roeAbove15\?' class="print-highlight-green"':''/);
});

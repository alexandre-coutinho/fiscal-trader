"""Verificações estáticas da interface fiscal e do importador PDF local."""

from __future__ import annotations

import re
import shutil
import subprocess
from pathlib import Path

import pytest

RAIZ = Path(__file__).resolve().parents[1]
SITE = RAIZ / "site-fiscal"
INDEX = SITE / "index.html"
AUTH = SITE / "auth.js"
PDF_IMPORT = SITE / "pdf-import.js"
NODE = shutil.which("node")


def _texto(caminho: Path) -> str:
    return caminho.read_text(encoding="utf-8")


def _node_tem_test_runner() -> bool:
    if not NODE:
        return False
    try:
        versao = subprocess.run(
            [NODE, "--version"], capture_output=True, text=True, timeout=5
        ).stdout.strip()
    except (OSError, subprocess.SubprocessError):
        return False
    achado = re.match(r"v?(\d+)", versao)
    return bool(achado and int(achado.group(1)) >= 18)


def test_todos_os_modulos_usam_a_mesma_largura_no_fiscal_e_no_risco() -> None:
    risco = _texto(SITE / "risco.html")
    for html in (_texto(INDEX), risco):
        assert "width:100%;max-width:1150px;margin:0 auto;padding:8px 15px 60px" in html
        assert "main > section,main > .card{width:100%;max-width:none;margin-left:0;margin-right:0}" in html
        assert "width:100%;max-width:1150px;margin:24px auto 0" in html
        assert "header .header-inner,header .risk-header-inner{width:100%;max-width:none" in html
        assert "header #authSection{width:100%;max-width:1120px" in html
        assert "grid-template-columns:max-content minmax(0,1120px) max-content;justify-content:space-between;" in html
        assert "@media(max-width:1800px)" in html
        assert "grid-template-columns:minmax(0,1fr) auto" in html
        assert "<main>" in html and "</main>" in html


def test_sdk_supabase_da_pagina_risco_usa_a_mesma_versao_local_do_fiscal() -> None:
    fiscal = _texto(INDEX)
    risco = _texto(SITE / "risco.html")
    sdk_local = '<script src="vendor/supabase-js-2.120.0.js"></script>'

    assert (SITE / "vendor" / "supabase-js-2.120.0.js").is_file()
    assert fiscal.count(sdk_local) == 1
    assert risco.count(sdk_local) == 1
    assert "cdn.jsdelivr.net/npm/@supabase/supabase-js" not in risco
    links = [linha for linha in risco.splitlines() if "<link" in linha.lower()]
    assert all(".js" not in linha.lower() for linha in links), (
        "tags de stylesheet nao devem carregar arquivos JavaScript"
    )

    ordem_esperada = [
        '<script src="config.js"></script>',
        sdk_local,
        '<script src="auth.js"></script>',
        '<script src="risco.js"></script>',
    ]
    posicoes = [risco.index(tag) for tag in ordem_esperada]
    assert posicoes == sorted(posicoes), "a ordem de inicializacao dos scripts deve ser preservada"


def test_login_fica_em_uma_faixa_com_identificacao_e_logout_alinhados() -> None:
    risco = _texto(SITE / "risco.html")
    for html in (_texto(INDEX), risco):
        header = html[html.index("<header>"):html.index("</header>")]
        auth = header[header.index('<section id="authSection">'):header.index('</section>')]
        actions = header[header.index('<div class="header-actions">'): ]
        marca = 'class="header-brand"' if 'class="header-brand"' in header else 'class="risk-brand"'
        assert header.index(marca) < header.index('<section id="authSection">') < header.index('<div class="header-actions">')
        assert 'id="authBadge"' in header
        assert '<p>Conectado como <b id="authEmailShow"></b></p>' in auth
        assert 'id="authLogout"' not in auth
        assert 'id="authLogout"' in actions and 'id="btnLogout"' in actions
        assert actions.index('<div class="nav">') < actions.index('id="authLogout"')
        assert 'id="authEmail"' in auth and 'id="authPassword"' in auth and 'id="btnLogin"' in auth
        assert 'id="authHint" class="muted" hidden' in auth
        assert 'Notas, lotes e auditoria do Fiscal' not in html
        assert 'O Risco e as notas fiscais' not in html
        assert 'grid-template-columns:minmax(150px,1fr) minmax(150px,1fr) auto' in html
        assert "0. Acesso" not in html
        assert 'src="auth.js"' in html
        css = html[html.index('<style>'):html.index('</style>')]
        cabecalho = css[css.index('header{'):css.index('h1{')]
        assert 'border-bottom' not in cabecalho and 'box-shadow' not in cabecalho

def test_rotulo_total_liquido_nao_quebra_e_nao_tem_rolagem() -> None:
    html = _texto(INDEX)
    assert 'class="label-total-liquido"' in html
    assert 'class="rotulo-agora">Total líquido da nota (D/C) — base do DARF</span>' in html
    assert ".label-total-liquido{grid-column:1/-1;min-width:0}" in html
    assert ".rotulo-agora{display:block;white-space:nowrap;overflow:visible;" in html
    assert "font-size:clamp(9px,2.3vw,12px)" in html
    assert 'class="controle-total"' in html
    assert "overflow-x:auto" not in html[html.index(".rotulo-agora"):html.index(".pdf-import-actions")]


def test_secao_acesso_mostra_identidade_e_logout_na_faixa_de_navegacao() -> None:
    html = _texto(INDEX)
    auth = _texto(AUTH)
    assert "Acesso autorizado." not in html
    assert "Acesso autorizado." not in auth
    assert "Conectado como" in html
    assert "saldos de abertura e confer&ecirc;ncias mensais s&atilde;o lidos e gravados no Supabase" not in html

    header = html[html.index("<header>"):html.index("</header>")]
    secao = header[header.index('<section id="authSection">'):header.index('</section>')]
    actions = header[header.index('<div class="header-actions">'): ]
    assert 'id="authEmailShow"' in secao
    assert 'id="authLogout"' not in secao
    assert '<p id="authLogout" hidden><button id="btnLogout" class="ghost" type="button">Sair da conta</button></p>' in actions

def test_resumo_formulario_tem_21_campos_na_ordem_da_nota() -> None:
    html = _texto(INDEX)
    inicio = html.index('<div class="grid" id="gridResumo">')
    fim = html.index("</div>", inicio)
    bloco = html[inicio:fim]
    campos = re.findall(r'data-r="([^"]+)"', bloco)
    assert campos == [
        "venda_disp",
        "compra_disp",
        "venda_opc",
        "compra_opc",
        "valor_negocios",
        "irrf",
        "irrf_dt",
        "taxa_operacional",
        "taxa_registro",
        "taxas_bmf",
        "outros_custos",
        "impostos",
        "ajuste_posicao",
        "ajuste_dt",
        "total_custos",
        "outros",
        "irrf_operacional",
        "total_conta_investimento",
        "total_conta_normal",
        "total_conferencia",
        "total_liquido",
    ]
    assert len(campos) == len(set(campos)) == 21
    assert '<label>Outros <input data-r="outros"' in html
    assert '<label>IRRF operacional <input data-r="irrf_operacional"' in html
    assert (
        '<label>Total Conta Investimento <input data-r="total_conta_investimento"'
        in html
    )
    for campo in ("outros", "irrf_operacional", "total_conta_investimento"):
        assert f'data-rs="{campo}_dc"' not in html


def test_resumo_persistencia_e_json_usam_o_objeto_resumo() -> None:
    html = _texto(INDEX)
    assert "resumo: leituraResumo.pdf_clear" in html
    assert "? { r, dc, pdf_clear: leituraResumo.pdf_clear }" in html
    assert ": { r, dc }," in html
    assert "notas: state.notas" in html
    assert "validarBackup(s)" in html
    assert "state = novoEstado" in html
    assert "document.querySelectorAll(\"#gridResumo [data-r]\").forEach" in html


def test_importacao_pdf_independente_do_backup_json() -> None:
    html = _texto(INDEX)
    assert 'id="btnImportPdf"' in html
    assert 'id="fileImportPdf" accept="application/pdf,.pdf"' in html
    assert 'id="btnImport"' in html and 'id="fileImport"' in html
    assert 'id="btnExportPdfDiagnostico"' in html
    assert "Sem valores, PDF ou senha." in html

    pos_app = html.index('<div id="appContent"')
    pos_pdf = html.index('id="btnImportPdf"')
    assert pos_pdf > pos_app


def test_processamento_pdf_nao_referencia_supabase_nem_servico_externo() -> None:
    js = _texto(PDF_IMPORT)
    assert "supabase.co" not in js.lower()
    assert "supabase-js" not in js.lower()
    assert "createClient" not in js
    assert not re.search(r"https?://", js)
    assert "fetch(" not in js
    assert "XMLHttpRequest" not in js
    assert "sendBeacon" not in js
    assert "localStorage" not in js
    assert "sessionStorage" not in js
    assert "indexedDB" not in js
    assert "window.prompt" not in js


def test_formulario_de_senha_do_pdf_esta_integrado_e_nao_persiste() -> None:
    html = _texto(INDEX)
    assert 'id="pdfPasswordForm"' in html
    assert 'id="pdfPassword"' in html
    assert 'type="password"' in html
    assert 'autocomplete="off"' in html
    assert 'id="btnPdfPasswordSubmit"' in html
    assert 'id="btnPdfPasswordCancel"' in html
    assert "Este PDF está protegido por senha" in html
    assert "Senha incorreta. Tente novamente." in html
    assert "A senha é usada somente nesta leitura; não é armazenada nem enviada." in html
    assert "3 últimos dígitos do CPF" in html

    inicio = html.index("let pdfSenhaResolver = null;")
    fim = html.index("function exibirStatusPdf", inicio)
    bloco = html[inicio:fim]
    assert "prompt(" not in bloco
    assert "localStorage" not in bloco
    assert "sessionStorage" not in bloco
    assert "indexedDB" not in bloco
    assert "input.value = \"\"" in bloco
    assert "pdfSenhaResolver = null" in bloco

    assert "solicitarSenha: solicitarSenhaPdf" in html


def test_secao_3_tem_saldo_de_abertura_e_conferencias() -> None:
    html = _texto(INDEX)
    assert "Saldo de abertura" in html
    assert "31/12/2025" in html
    assert "state.abertura" in html
    assert "state.conferencias" in html
    assert "reabrirCompetenciasAPartirDe" in html
    assert "statusConferencia" in html
    assert "pendente" in html
    assert "conferido" in html
    assert "sem_operacoes" in html


def test_backup_json_preserva_abertura_e_conferencias() -> None:
    html = _texto(INDEX)
    assert "abertura: state.abertura" in html
    assert "conferencias: state.conferencias" in html
    assert "validarBackup(s)" in html
    assert "state = novoEstado" in html


def test_backup_integrado_e_dry_run_somente_leitura() -> None:
    html = _texto(INDEX)
    for modulo in (
        "fiscal-remoto.js",
        "fiscal-reconciliacao.js",
        "fiscal-backup-integrado.js",
        "fiscal-dry-run.js",
    ):
        assert f'src="{modulo}"' in html
    assert 'id="btnExportIntegrado"' in html
    assert 'id="btnImportIntegrado"' in html
    assert 'id="btnDryRun"' in html
    assert "function exportarIntegrado" in html
    assert "function importarIntegrado" in html
    assert "function executarDryRunUI" in html
    assert "fiscal-remoto-v1:" in html
    assert "Estado do Risco ainda não existe no Supabase" in html
    assert "async function lerRiscoPagina(owner)" in html
    assert "async function gravarRiscoPagina(owner, novo, revisaoEsperada)" in html
    assert "window.FiscalAuthRisco.carregarEstado" in html
    assert "window.FiscalAuthRisco.salvarEstado" in html
    assert "revisaoRiscoAtual" in html
    assert "if (!save()) throw new Error(\"Não foi possível restaurar o Fiscal.\")" in html
    assert "localStorage.removeItem(riscoKey)" not in html
    assert "localStorage.setItem(riscoKey" not in html

    sidecar = _texto(SITE / "fiscal-remoto.js")
    assert "fiscal-remoto-v1" in sidecar
    assert "indexedDB" in sidecar
    assert "localStorage.setItem" not in sidecar
    assert "localStorage.getItem" not in sidecar
    assert "envelope_sha256" in sidecar

    dry = _texto(SITE / "fiscal-dry-run.js")
    assert "fetch(" not in dry
    assert "localStorage.setItem" not in dry
    assert "indexedDB.open" not in dry
    assert "indexedDB.deleteDatabase" not in dry
    assert "create_note_v3" not in dry
    assert "somente_leitura: true" in dry



def test_pdf_import_usa_onpassword_e_limpa_referencias() -> None:
    js = _texto(PDF_IMPORT)
    assert "task.onPassword" in js
    assert "PasswordResponses" in js
    assert "NEED_PASSWORD" in js
    assert "INCORRECT_PASSWORD" in js
    assert "updatePassword(String(senha))" in js
    assert "solicitarSenha" in js
    assert "cancelado" in js
    assert "task.onPassword = null" in js
    assert "task.destroy()" in js
    assert "await doc.cleanup()" in js
    assert "bytes = null" in js
    assert "senha = null" in js
    assert "PdfImportError" in js and '"cancelado"' in js
    assert "/^(VALOR|VLR)/" in js
    assert "localizarBlocoResumo" in js
    assert "ocorrenciasRotulo" in js
    assert "diagnosticoEstrutural" in js
    assert "contemValores: false" in js
    assert "versao: 2" in js
    assert "candidatosNaCelula" in js
    assert "linhasCompletas" in js
    assert "excluirSeguinte" in js
    assert "vendor/pdfjs/legacy/build/pdf.min.js" in js
    assert "vendor/pdfjs/legacy/build/pdf.worker.min.js" in js
    assert 'localUrl("vendor/pdfjs/")' in js
    assert '"cmaps/"' in js
    assert '"standard_fonts/"' in js


def test_pdfjs_esta_vendorizado_e_sem_dependencia_de_cdn() -> None:
    base = SITE / "vendor" / "pdfjs"
    assert (base / "LICENSE").is_file()
    assert (base / "README.md").is_file()
    assert (base / "legacy" / "build" / "pdf.min.js").is_file()
    assert (base / "legacy" / "build" / "pdf.worker.min.js").is_file()
    assert (base / "cmaps").is_dir() and any((base / "cmaps").glob("*.bcmap"))
    assert (base / "standard_fonts").is_dir() and any(
        (base / "standard_fonts").glob("*.ttf")
    )
    assert not list(base.rglob("*.mjs"))
    readme = _texto(base / "README.md")
    assert "6.5.438" in readme


def test_modo_sem_inferencia_exige_escolha_manual() -> None:
    html = _texto(INDEX)
    assert '<option value="">—</option>' in html
    assert 'document.getElementById("f_modo").value = resultado.modo || "";' in html
    assert "Modo da nota não informado." in html


def test_importacao_pdf_nao_salva_a_nota_automaticamente() -> None:
    html = _texto(INDEX)
    inicio = html.index("function aplicarImportacaoPdf(")
    fim = html.index("function renderResultadoPdf(", inicio)
    corpo = html[inicio:fim]
    assert "state.notas.push" not in corpo
    assert "save(" not in corpo
    assert "salvarNota(" not in corpo
    assert "PDF importado" in corpo

    inicio = html.index("async function importarPdf(")
    fim = html.index("/* ---------- apuração ---------- */", inicio)
    corpo = html[inicio:fim]
    assert "aplicarImportacaoPdf(resultado)" in corpo
    assert "salvarNota(" not in corpo


def test_catalogos_preparacao_local_sem_chamada_automatica() -> None:
    html = _texto(INDEX)
    auth = _texto(AUTH)
    catalogs = _texto(SITE / "fiscal-catalogs.js")
    seed = RAIZ / "fiscal" / "supabase" / "admin" / "seed_instruments_nota_951287.sql"

    assert '<script src="auth.js"></script>\n<script src="fiscal-catalogs.js"></script>' in html
    for element_id in (
        "catalogoPrep",
        "cat_nome",
        "cat_conta",
        "catStatus",
        "catResultado",
        "catInstrumentos",
        "btnCatLocalizarCorretora",
        "btnCatCriarCorretora",
        "btnCatLocalizarConta",
        "btnCatCriarConta",
        "btnCatInstrumentos",
    ):
        assert f'id="{element_id}"' in html
    assert 'id="cat_nome" value="Clear"' in html
    assert 'id="cat_conta" value="Clear"' in html
    assert "window.FiscalCatalogs.criarCatalogo(window.FiscalAuth)" in html
    assert "window.FiscalAuth.onAuthChange(catalogoLimparSelecao)" in html

    inicio = html.index("const botoesCatalogo = {")
    fim = html.index("const btnTentarSalvar", inicio)
    bloco = html[inicio:fim]
    for nome in (
        "catalogoLocalizarCorretora",
        "catalogoCriarCorretora",
        "catalogoLocalizarConta",
        "catalogoCriarConta",
        "catalogoListarInstrumentos",
    ):
        assert f"{nome}(" not in bloco

    assert "createClient" not in catalogs
    assert "fetch(" not in catalogs
    assert "localStorage" not in catalogs
    assert "access_token" not in catalogs
    assert "owner_id" not in catalogs
    assert "listInstruments" in catalogs
    assert "criarInstrumento" not in catalogs
    assert "actualizarInstrumento" not in catalogs

    assert "listBrokers" in auth
    assert "createBroker" in auth
    assert "listAccounts" in auth
    assert "createAccount" in auth
    assert "listInstruments" in auth
    assert "createInstrument" not in auth
    assert "updateInstrument" not in auth
    assert "deleteBroker" not in auth
    assert "deleteAccount" not in auth

    assert seed.exists()
    assert "migrations" not in seed.parts
    sql = _texto(seed)
    assert "AINDA NÃO FOI EXECUTADO" in sql
    assert "WDO F27" in sql and "futuro_dolar" in sql and "2027-01-04" in sql
    assert "WIN Z26" in sql and "futuro_indice" in sql and "2026-12-16" in sql
    assert re.search(r"on conflict \(ticker\) do nothing", sql, re.IGNORECASE)
    assert re.search(r"raise exception", sql, re.IGNORECASE)
    assert re.search(r"^begin;", sql, re.MULTILINE)
    assert re.search(r"^commit;", sql, re.MULTILINE)
    assert "owner_id" not in sql
    assert "insert into fiscal.brokers" not in sql.lower()
    assert "insert into fiscal.accounts" not in sql.lower()

    correcao_win = RAIZ / "fiscal" / "supabase" / "admin" / "correct_instrument_win_g27_expiry.sql"
    assert correcao_win.exists()
    assert "migrations" not in correcao_win.parts
    sql_win = _texto(correcao_win)
    assert "WIN G27" in sql_win
    assert "futuro_indice" in sql_win
    assert "2027-02-18" in sql_win and "2027-02-17" in sql_win
    assert re.search(r"for update", sql_win, re.IGNORECASE)
    assert re.search(r"raise exception", sql_win, re.IGNORECASE)
    assert re.search(r"^begin;", sql_win, re.MULTILINE | re.IGNORECASE)
    assert re.search(r"^commit;", sql_win, re.MULTILINE | re.IGNORECASE)
    assert "owner_id" not in sql_win
    assert not re.search(r"delete\s+from", sql_win, re.IGNORECASE)


def test_auth_preserva_validacao_da_sessao_e_logout() -> None:
    auth = _texto(AUTH)
    assert "auth.getSession()" in auth
    assert "auth.getUser()" in auth
    assert "persistSession: true" in auth
    assert "storage: authStorage" in auth
    assert 'storageKey: "fiscal-auth-session-v1"' in auth
    assert 'await state.client.auth.signOut({ scope: "local" })' in auth
    assert 'scope: "local"' in auth
    assert "setAppVisible(false)" in auth
    assert "setAppVisible(true)" in auth


def test_persistencia_fiscal_expoe_aviso_e_retry_sem_gravacao_local() -> None:
    html = _texto(INDEX)
    assert 'id="persistenciaStatus"' in html
    assert 'id="btnTentarSalvar"' in html
    assert "tentarSalvarPendente" in html
    assert "function save()" in html
    assert "localStorage.setItem" not in html
    assert "estadoLocalFiscalParaPersistir" not in html
    assert "function fiscalListarChavesLegadasLocalStorage" in html
    assert 'const prefixos = [LS_KEY_BASE, "fiscal-risco-v1"]' in html
    assert "storage.removeItem(chave)" in html
    assert 'document.getElementById("btnLimpar").onclick = limparDadosFiscaisLegadosDesteDispositivo' in html
    assert "localStorage.clear" not in html


def test_persistencia_risco_expoe_aviso_e_retry() -> None:
    html = _texto(SITE / "risco.html")
    assert 'id="persistenciaStatusRisco"' in html
    assert 'id="btnTentarSalvarRisco"' in html
    assert "async function salvarRisco()" in html
    assert "window.FiscalAuthRisco.salvarEstado" in html
    assert "const revisaoEsperada = riscoRevision" in html
    assert "riscoTentarSalvarPendente" in html
    assert "riscoCarregar()" not in html
    assert "localStorage.setItem" not in html
    assert "fiscal-robosinais-v1" not in html
    assert "const ownerDaGravacao = riscoOwnerAtivo" in html
    assert "{ expectedUserId: ownerDaGravacao }" in html
    assert "riscoOwnerAtivo !== ownerDaGravacao" in html
    assert "function limparRiscoMemoria()" in html
    assert "riscoAplicarEstadoRemoto(null)" in html
    assert "riscoDefinirNotasFiscaisBanco(null)" in html
    assert "riscoGeracaoBoot++;" in html
    assert "globalSemVinculo" not in html
    assert "fiscal-risco-copias-legadas-v1" not in html
    assert "baixarBackupLegadoRisco" not in html
    assert "C?pias locais antigas detectadas" not in html
    assert "btnBaixarLegadoRisco" not in html
    assert "localStorage.removeItem" not in html
    # Seções e botões removidos da interface não podem voltar nem ser recriados.
    for removido in [
        'tPosicoes', 'alertasRisco', 'btnSaldo', 'btnPosicao', 'btnCompra',
        'btnVenda', 'btnDeposito', 'btnRetirada', 'btnCotacao', 'btnStop',
        'btnExportar', 'btnImportar', 'fileImportar',
    ]:
        assert f'id="{removido}"' not in html, removido
    assert "<h2>Posições</h2>" not in html
    assert "<h2>Cadastro e operações</h2>" not in html
    assert "<h2>Alertas</h2>" not in html
    assert "data-cot" not in html
    assert "data-stop" not in html
    assert "pacoteLegadoConferido" not in html
    assert "riscoImportar(" not in html
    # Demonstrativo semanal e Resumo de risco permanecem.
    assert 'id="tPainelSemanal"' in html
    assert 'id="kpiSaldo"' in html
    assert 'id="kpiRisco"' in html
    assert html.index('<h2>Resumo de risco atual</h2>') < html.index('<h2>Saldo inicial da corretora</h2>')
    for removido in ['id="situacaoGeral"', 'id="resultadoDayTrade"', 'id="composicaoSaldo"',
                     'Situa\u00e7\u00e3o: risco efetivo dentro do limite configurado',
                     'Resultado l\u00edquido Day Trade:', 'Composi\u00e7\u00e3o:']:
        assert removido not in html, removido
    assert 'id="btnConfigurarPainelSemanal"' in html
    assert 'id="btnRetiradaSemanal"' in html
    assert 'id="btnTaxaSemanal"' in html
    assert 'id="btnDepositoSemanal"' in html
    assert '<button id="btnDepositoSemanal" type="button" class="small">Registrar depósito</button>' in html
    assert 'riscoDepositar(window.riscoState, valor, $("semSemanaLancamento").value)' in html
    assert '$("btnDepositoSemanal").onclick = async () => {' in html


@pytest.mark.skipif(
    not _node_tem_test_runner(), reason="Node.js 18+ não disponível"
)
def test_interpretador_pdf_em_node() -> None:
    resultado = subprocess.run(
        [NODE, "--test", str(RAIZ / "tests" / "pdf_import.test.js")],
        cwd=RAIZ,
        capture_output=True,
        text=True,
        timeout=60,
    )
    assert resultado.returncode == 0, resultado.stdout + resultado.stderr

def test_saldos_e_conferencias_usa_supabase_com_fallback_fail_closed() -> None:
    html = _texto(INDEX)
    auth = _texto(AUTH)
    assert "window.FiscalAuthDados.carregar" in html
    assert "window.FiscalAuthDados.salvarConferencia" in html
    assert "window.FiscalAuthDados.atualizarAbertura" in html
    assert "window.FiscalAuthDados.inserirAbertura" in html
    assert "fiscalDadosRemotosExigirPronto" in html
    assert 'fiscalDadosRemotosStatus = "error"' in html
    assert "state.abertura = null;" in html
    assert "state.abertura_comum = null;" in html
    assert "state.conferencias = {};" in html
    assert "Apuração bloqueada" in html
    assert "Aguardando confirmação no Supabase" in html
    assert "remotoValidado" in html
    assert "creditoHomologadoSemMovimentosRemotos" in html
    assert "utilização/estorno ainda não está integrada ao ledger remoto" in html
    assert "novoEstado.abertura = estadoAnterior.abertura;" in html
    assert "novoEstado.conferencias = estadoAnterior.conferencias;" in html
    assert "novo.abertura = state.abertura;" in html
    assert "novo.conferencias = state.conferencias;" in html
    assert "expectedUpdatedAt" in html
    assert "fiscalDadosRemotosPendentes" in html
    assert "window.FiscalAuthDados = Object.freeze({" in auth
    assert "fiscalAuthDadosCarregar" in auth
    assert '.eq("owner_id", ctx.usuario.id)' in auth
    assert "FISCAL_DATA_INVALID" in auth
    assert "FISCAL_OPENING_CONFLICT" in auth
    assert "FISCAL_CONFERENCE_CONFLICT" in auth


def test_sinais_ordena_series_por_ativo_e_imprime_diagnostico_completo_retrato() -> None:
    sinais = _texto(SITE / "sinais.html")
    assert 'id="seriesTableWrap"' in sinais
    assert 'id="btnPrintDiagnostics"' in sinais
    assert '$("btnPrintDiagnostics").addEventListener("click",function(){window.print();});' in sinais
    assert 'id="diagnosticPrintWrap"' in sinais
    assert 'id="diagnosticSummary"' in sinais
    assert 'id="diagnosticRows"' in sinais
    assert "const sortedList=[...list].sort" in sinais
    assert 'a.symbol.localeCompare(b.symbol,"pt-BR")' in sinais
    assert '(a.timeframe==="D1"?0:1)-(b.timeframe==="D1"?0:1)' in sinais
    assert "@media print{" in sinais
    assert "@page{size:A4 portrait;margin:7mm}" in sinais
    assert "body *{visibility:hidden!important}" not in sinais
    assert "body>header,body>footer{display:none!important}" in sinais
    assert "#appContent>section{display:none!important}" in sinais
    assert "#appContent>section#signalsSection{display:block!important" in sinais
    assert "#signalsSection>*{display:none!important}" in sinais
    assert "#signalsSection>#diagnosticsPanel{display:block!important" in sinais
    assert "#diagnosticsPanel>*{display:none!important}" in sinais
    assert "#diagnosticsPanel>#diagnosticPrintWrap{display:block!important;visibility:visible!important;position:static!important" in sinais
    assert "#diagnosticPrintWrap,#diagnosticPrintWrap *{visibility:visible!important}" in sinais
    assert "#diagnosticPrintWrap thead{display:table-header-group}" in sinais
    assert "#diagnosticPrintWrap #diagnosticRows th{position:static!important" in sinais
    assert "#diagnosticPrintWrap #diagnosticRows td:last-child{min-width:0!important}" in sinais
    assert "#diagnosticSummary{display:grid!important;grid-template-columns:repeat(3,minmax(0,1fr))!important" in sinais
    assert "#diagnosticPrintWrap .diagnostic-table-wrap{max-height:none!important;overflow:visible!important" in sinais
    assert "Imprimir diagnóstico completo / PDF" in sinais
    assert "A4 retrato" in sinais
    assert "#seriesTableWrap,#seriesTableWrap *{visibility:visible!important}" not in sinais


def test_sinais_mostra_diagnostico_por_ativo_em_tabela() -> None:
    sinais = _texto(SITE / "sinais.html")
    assert 'id="diagnosticsPanel"' in sinais
    assert 'id="diagnosticSummary"' in sinais
    assert 'id="diagnosticRows"' in sinais
    assert "<th>Ativo</th><th>Filtro D1</th><th>Resultado H1</th><th>Diagnóstico</th><th>P/L atual</th><th>P/L mínimo histórico</th><th>P/L máximo histórico</th>" in sinais
    assert '["Filtro D1 reprovado"]' not in sinais
    assert "renderDiagnostics(diagnostics,pairs.length)" in sinais
    assert "Com gatilho D-061" in sinais
    assert "D1 aprovado, sem gatilho" in sinais
    assert "Filtro D1 indisponível" in sinais
    assert "Falhas de análise" in sinais
    assert "Nenhum gatilho elegível foi confirmado no último pregão (" in sinais
    assert "analyzeLastSession" in sinais
    assert "Orçamento individual" in sinais
    assert "não cumulativos" in sinais
    assert "diagnostics.join" not in sinais
    assert "escapeHtml(row.detail)" in sinais
    assert "Pelo menos uma condição não foi atendida" in sinais


def test_sinais_consulta_somente_saldo_do_risco_sem_exigir_outra_aba() -> None:
    sinais = _texto(SITE / "sinais.html")
    auth = _texto(AUTH)
    migration = (
        RAIZ
        / "fiscal"
        / "supabase"
        / "migrations"
        / "20261226174137_fiscal_17_risk_budget_read_v1.sql"
    )
    sql = _texto(migration)

    assert '<script src="auth.js"></script>' in sinais
    assert "const api=window.FiscalAuthRisco" in sinais
    assert "api.consultarSaldoDisponivel" in sinais
    assert "RISK_BUDGET_REFRESH_MS=15000" in sinais
    assert "saldo disponível do Risco" in sinais
    assert "BroadcastChannel" not in sinais
    assert "riskBudgetChannel" not in sinais
    assert "RISK_BUDGET_CHANNEL" not in sinais
    assert "localStorage" not in sinais
    assert "sessionStorage" not in sinais
    assert "indexedDB" not in sinais
    assert "risk_state" not in sinais
    assert '.rpc("get_risk_budget_v1")' in auth

    assert "create or replace function fiscal.get_risk_budget_v1()" in sql.lower()
    assert "security invoker" in sql.lower()
    assert "auth.uid()" in sql
    assert "revoke all on function fiscal.get_risk_budget_v1() from public, anon;" in sql.lower()
    assert "grant execute on function fiscal.get_risk_budget_v1() to authenticated;" in sql.lower()
    assert "returns table" in sql.lower()
    assert "balance numeric" in sql.lower()
    assert "complete boolean" in sql.lower()
    assert "reason text" in sql.lower()
    assert "updated_at timestamptz" in sql.lower()
    assert "insert into fiscal." not in sql.lower()
    assert "update fiscal." not in sql.lower()
    assert "delete from fiscal." not in sql.lower()


def test_sinais_exibe_pl_atual_e_extremos_historicos_sem_bloquear_gatilho() -> None:
    html = _texto(SITE / "sinais.html")
    parser = _texto(SITE / "sinais-valuation-file.js")
    exporter = _texto(RAIZ / "tools" / "lummios-pl-export.ps1")
    assert "<th>P/L atual</th>" in html
    assert "<th>P/L mínimo histórico</th>" in html
    assert "<th>P/L máximo histórico</th>" in html
    assert 'id="filesValuation"' in html
    assert 'id="btnValuationStep1"' in html
    assert 'id="btnValuationStep2"' in html
    assert "Set-Location" not in html
    assert "fiscaltrader://lummios?port=" in html
    assert "ponte local" in html
    assert 'id="valuationApiKeyPanel"' in html
    assert 'id="valuationApiKey"' in html
    assert 'type="password"' in html
    assert 'id="btnConfirmValuationApiKey"' in html
    assert 'id="btnValuationStep3"' in html
    assert 'id="btnValuationStep4"' in html
    assert "valuationStep1Done" in html and "valuationStep2Done" in html
    assert "valuationFileReady" in html
    assert "valuationJsonPayload" in html
    assert "new DataTransfer()" in html
    assert "input.files=transfer.files" in html
    assert 'targetAddressSpace:"loopback"' in html
    assert 'name:"loopback-network"' in html
    assert "Chrome" not in html
    assert '$(\"filesValuation\").click()' not in html
    assert "SinaisValuationFile.parse" in html
    assert "carregados em memória" in html
    assert "sinais-valuation-file.js" in html
    assert "localStorage" not in parser
    assert "sessionStorage" not in parser
    assert "indexedDB" not in parser
    assert "X-Api-Key" in exporter
    assert "Read-Host -Prompt" in exporter
    assert "[System.Security.SecureString]$SecureApiKey" in exporter
    assert "$SecureKey = $SecureApiKey" in exporter
    assert 'ForEach-Object { $_ -split "[,;\\s]+" }' in exporter
    assert "fundamentals?mode=recent" in exporter
    assert "multiplos-historico?freq=quarterly" in exporter
    assert (
        "$History = Invoke-RestMethod -Method Get -Uri $HistoryUrl "
        "-Headers $Headers -TimeoutSec 30"
    ) in exporter
    assert "$History = @(Invoke-RestMethod" not in exporter
    assert 'min_period = if ($null -ne $Minimum) { [string]$Minimum.periodo }' in exporter
    assert 'max_period = if ($null -ne $Maximum) { [string]$Maximum.periodo }' in exporter
    assert "pl_ratio" in exporter
    assert "ZeroFreeBSTR" in exporter
    assert "FiscalTrader-Lummios-PL.json" in exporter
    assert "SUA_CHAVE" not in exporter
    assert "Nenhum sinal é inferido por ranking ou P/L." in html


def test_sinais_ponte_local_lummios_com_token_e_origem_restrita() -> None:
    bridge = _texto(RAIZ / "tools" / "lummios-local-bridge.ps1")
    installer = _texto(RAIZ / "tools" / "install-lummios-bridge.ps1")
    assert "TcpListener" in bridge
    assert "IPAddress]::Loopback" in bridge
    assert "https://alexandre-coutinho.github.io" in bridge
    assert "x-fiscal-token" in bridge
    assert "Access-Control-Allow-Origin" in bridge
    assert "Access-Control-Allow-Private-Network" not in bridge
    assert "ConvertTo-SecureString" in bridge
    assert "-SecureApiKey $secureKey" in bridge
    assert "FiscalTrader-Lummios-PL-" in bridge
    assert "token + \".json\"" in bridge
    assert "Write-Host $apiKeyText" not in bridge
    assert "HKCU:\\Software\\Classes\\fiscaltrader" in installer
    assert "lummios-local-bridge.ps1" in installer


def test_aviso_da_darf_nao_mistura_indicadores_de_operacoes_comuns() -> None:
    html = _texto(INDEX)
    assert "O resultado financeiro das Operações Comuns é apresentado separadamente" not in html
    assert 'id="painelComumMes"' in html
    assert 'id="painelComumAno"' in html
    assert 'id="painelDarf"' in html
    assert "A DARF permanece bloqueada até a resolução das pendências fiscais identificadas." in html


def test_vencimento_darf_considera_feriados_nacionais_e_fechamento_financeiro() -> None:
    html = _texto(INDEX)
    calendario = _texto(SITE / "fiscal-calendario.js")

    assert '<script src="fiscal-calendario.js"></script>' in html
    assert "window.FiscalCalendario.vencimentoDarf(mes)" in html
    assert "feriados nacionais ainda precisam ser considerados" not in html
    assert "calendário de feriados nacionais ainda não incluído" not in html
    assert "Dia Nacional de Zumbi e da Consciência Negra" in calendario
    assert "Sexta-feira da Paixão (fechamento bancário)" in calendario
    assert "Carnaval (segunda-feira, fechamento bancário)" in calendario
    assert "Corpus Christi (fechamento bancário)" in calendario


def test_descricao_saldo_prejuizos_identifica_periodos_de_referencia() -> None:
    html = _texto(INDEX)
    assert "prejuízos acumulados até 31/12/2025 e dos apurados em 2026" in html
    assert "livros separados para operações comuns e Day Trade" in html

def test_painel_exibe_resultados_day_trade_anuais_e_mensais() -> None:
    html = _texto(INDEX)

    assert "Resultado de Operações Day Trade (ano corrente)" in html
    assert "Resultado de Operações Day Trade (mês vigente)" in html
    assert 'id="painelSaldoMes"' in html
    assert 'id="painelSaldoMesInfo"' in html
    assert "monthResultCents: mesCalculado.dayTradeResultCents" in html
    assert "yearResultCents: mensal.reduce" in html
    assert ' · Modalidade fiscal Day Trade · resultado líquido realizado, com custos financeiros documentados.' in html
    assert 'fmt(resultadosDayTrade.monthResultCents)' in html

def test_painel_apuracao_exibe_cards_em_duas_linhas_na_ordem_solicitada() -> None:
    html = _texto(INDEX)
    painel = html.split('<div class="res" id="painelApuracao">', 1)[1].split(
        '<div id="painelApuracaoAviso"', 1
    )[0]
    titulos = [
        "DARF do mês (6015)",
        "Resultado de Operações Comuns (mês vigente)",
        "Resultado de Operações Day Trade (mês vigente)",
        "Saldo de prejuízo acumulado",
        "Resultado de Operações Comuns (ano corrente)",
        "Resultado de Operações Day Trade (ano corrente)",
    ]
    posicoes = [painel.index(f'<div class="k">{titulo}</div>') for titulo in titulos]

    assert posicoes == sorted(posicoes)
    assert "#painelApuracao{grid-template-columns:repeat(3,minmax(0,1fr))}" in html
    assert (
        "@media(max-width:900px){#painelApuracao{grid-template-columns:repeat(2,minmax(0,1fr))}}"
        in html
    )
    assert (
        "@media(max-width:560px){#painelApuracao{grid-template-columns:minmax(0,1fr)}}"
        in html
    )

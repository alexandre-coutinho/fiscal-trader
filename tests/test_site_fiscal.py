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


def test_cabecalho_tem_a_mesma_largura_do_conteudo_principal() -> None:
    html = _texto(INDEX)
    assert 'header .header-inner{max-width:1080px;margin:0 auto' in html
    assert "header .header-inner" in html
    assert re.search(r"main\{padding:[^}]*max-width:1080px;margin:0 auto", html)
    inicio = html.index('<div class="header-inner">')
    fim = html.index("</header>")
    assert inicio < fim
    assert html.index("<main>") > fim


def test_rotulo_total_liquido_nao_quebra_e_nao_tem_rolagem() -> None:
    html = _texto(INDEX)
    assert 'class="label-total-liquido"' in html
    assert 'class="rotulo-agora">Total líquido da nota (D/C) — base do DARF</span>' in html
    assert ".label-total-liquido{grid-column:1/-1;min-width:0}" in html
    assert ".rotulo-agora{display:block;white-space:nowrap;overflow:visible;" in html
    assert "font-size:clamp(9px,2.3vw,12px)" in html
    assert 'class="controle-total"' in html
    assert "overflow-x:auto" not in html[html.index(".rotulo-agora"):html.index(".pdf-import-actions")]


def test_secao_acesso_remove_mensagem_duplicada_e_logout_fica_por_ultimo() -> None:
    html = _texto(INDEX)
    auth = _texto(AUTH)
    assert "Acesso autorizado." not in html
    assert "Acesso autorizado." not in auth
    assert "Conectado como" in html
    assert (
        "Sessão Supabase Auth validada. Nenhum dado fiscal foi enviado; "
        "as notas continuam no localStorage."
    ) in html

    secao = html[html.index('<section id="authSection">'):html.index("</section>")]
    pos_logout = secao.index('id="authLogout"')
    pos_texto_final = secao.index("O acesso é obrigatório")
    assert pos_logout > pos_texto_final
    assert re.search(
        r'<p id="authLogout"[^>]*>\s*<button[^>]*>Sair da conta</button>\s*</p>\s*$',
        secao,
    )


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
    assert "resumo: { r, dc }" in html
    assert "notas: state.notas" in html
    assert "notas: s.notas || []" in html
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
    assert "abertura: s.abertura || null" in html
    assert "conferencias: s.conferencias || {}" in html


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


def test_auth_preserva_validacao_da_sessao_e_logout() -> None:
    auth = _texto(AUTH)
    assert "auth.getSession()" in auth
    assert "auth.getUser()" in auth
    assert "persistSession: true" in auth
    assert "await state.client.auth.signOut()" in auth
    assert 'scope: "local"' in auth
    assert "setAppVisible(false)" in auth
    assert "setAppVisible(true)" in auth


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

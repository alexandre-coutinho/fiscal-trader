# Fiscal Trader

Módulo Fiscal independente para registro, organização e apuração de operações de renda variável. Este repositório contém o núcleo Python, migrations e evidências do schema Supabase, testes e a interface web estática.

O projeto foi extraído do Robô Trader Sinais B3 em 04/12/2026. A partir daqui, seu desenvolvimento é independente: o motor de sinais não é dependência do Fiscal e não faz parte deste repositório.

## Estrutura

- `src/fiscal/` — núcleo fiscal Python, créditos históricos e caminhos locais.
- `src/robo_swing_trade_b3/` e `src/daytrade_swingtrade/` — shims de compatibilidade antigos, sem importação do motor de sinais.
- `fiscal/supabase/migrations/` — migrations 01 a 12 do schema e das RPCs; 01–11 aplicadas no remoto (08 em 09/12/2026, A2.19R; 09/10 no ledger; 11 na A2.57.5.3) e 12 criada/testada no clone, ainda não aplicada.
- `fiscal/scripts/` — execução controlada de migrations, verificação, backup/restauração e leitura de credenciais locais.
- `docs/fiscal/` — arquitetura, banco, contratos, decisões e evidências de homologação/aplicação.
- `site-fiscal/` — interface HTML/CSS/JavaScript e login Supabase Auth.
- `tests/` — testes unitários, de integração simulada e de schema.

## Desenvolvimento local

Requer Python 3.12 ou superior. Instale as dependências e execute os testes:

```bash
python -m venv .venv
# Linux/macOS
. .venv/bin/activate
# Windows (PowerShell)
.\.venv\Scripts\Activate.ps1

pip install -e '.[dev,ops]'
python -m pytest -q -rs
```

A suíte usa PostgreSQL/parser somente nos testes que os exigem. Sem os extras instalados, esses testes serão marcados como ignorados pelo `pytest`. Testes de permissão `0600` e de link simbólico dependem de recursos POSIX: no Windows, as verificações equivalentes são condicionais e o motivo do skip é explícito.

## Supabase

A aplicação web usa apenas a URL do projeto e a chave `publishable` pública em `site-fiscal/config.js`. Nunca coloque `service_role`, `sb_secret`, senha de banco ou credencial administrativa no navegador ou neste repositório. A segurança dos dados depende de Supabase Auth, RLS, grants e políticas de Storage; a chave publicável não substitui esses controles.

As migrations 01–07 e a RPC `fiscal.create_note` foram aplicadas e verificadas no projeto documentado em `docs/fiscal/evidencias/` em 04/12/2026. Em especial, o cabeçalho da migration 07 preserva literalmente o aviso de candidato da versão originalmente revisada; o relatório de aplicação da mesma data registra que ela foi aplicada e verificada. O SQL é mantido byte a byte para preservar o checksum registrado no ledger.

A **Migration 08** (`20261207180000_fiscal_08_client_line_id.sql`, SHA-256 `94543f919517e28c83d753e5663f40742525311de3bacf5a9059726cb01afd19`, LF) foi **aplicada em 09/12/2026 (A2.19R)** no projeto `nvdijjpgbuzacnnjqxbo` (`sa-east-1`), com 41 comandos, commit da transação confirmado e verificações estruturais posteriores aprovadas. O ledger remoto tem **01–11**; as Migrations 09 e 10 foram aplicadas posteriormente e confirmadas por leitura read-only na A2.57.4; a Migration 11 foi aplicada na A2.57.5.3. O dry-run da A2.18 foi aprovado; a A2.13 registrou a foto histórica anterior (ledger 01–07, ausência da 08), preservada como histórico. Os finais de linha LF são obrigatórios e garantidos por `.gitattributes`; o hash CRLF histórico `e600ae2c3b2dd4dd31c4645db40f1e0c1bebb54c71f054ff65eb80c18218e19c` não é aceito pelo runner. A integração do frontend com a RPC `fiscal.create_note` permanece etapa separada e ainda não concluída.

A **A2.57.3** criou e testou a Migration 11 (`20261212190000_fiscal_11_server_protections.sql`, SHA-256 `112dfcf7df30f200a07b36b147b02ce5fab52999796169edf07cd1e4def2ed25`) e o contrato v3 no ambiente local. A **A2.57.5.3** aplicou a Migration 11 no Supabase remoto; o ledger passa a **01–11**. A **A2.57.5.7** criou, testou e reverteu no clone a Migration 12 (`20261212200000_fiscal_12_revoke_legacy_writes.sql`, SHA-256 `fa1f5f9a5b42b6d7efed43066c7a4822e8e49e5f0566344ea2d4f4a5cf7c035e`), que **ainda não foi aplicada no remoto**. A **A2.57.5.8** realizou a revisão independente desse pacote; a **A2.57.5.9** reconciliou manifestos, inventários, checksums e documentação; a **A2.57.5.10** auditou a identificação; a **A2.57.5.11** corrigiu a identificação do release, que permanece **A2.57.5.9**. O cliente ganhou sidecar/journal em IndexedDB (`fiscal-remoto-v1:<owner>`), reconciliação read-only, backup manual integrado Fiscal + Risco + sidecar e dry-run; **não há sincronização real nem gravação remota integrada** no frontend. Ver `docs/fiscal/SIDECAR_REMOTO.md` e `docs/fiscal/BANCO.md`.

**Estado atual da interface:** o Supabase é usado apenas para autenticação. Notas, operações e cálculos continuam no `localStorage` deste navegador; ainda não existe sincronização com as tabelas ou chamada à RPC `fiscal.create_note`. O login é **obrigatório** para liberar a interface: `#appContent` nasce oculto e só é exibido depois que `auth.getUser()` valida a sessão no servidor. Sem configuração, sem SDK ou com falha de validação, a aplicação permanece bloqueada. Não há modo local alternativo.

## GitHub Pages

O diretório publicado da interface é `site-fiscal/`. O workflow manual em `.github/workflows/pages.yml` publica apenas esse diretório; o restante do repositório não é copiado para o site. O site é público como arquivo estático; o login bloqueia a interface, mas não torna o código-fonte secreto nem substitui RLS/controle de acesso no Supabase. Não execute o workflow até que o controle de acesso para uso exclusivo do operador seja concluído.

## Dados e segredos

Dados fiscais pessoais, documentos, backups e arquivos locais de credenciais não pertencem ao Git. `.env` e `.env.local` são ignorados; use `fiscal/.env.example` somente como modelo. O `config.js` do frontend contém configuração publicável, nunca uma chave secreta.

O fixture `tests/fixtures/creditos-2019.json` é **sintético**: valores, datas e operações foram inventados exclusivamente para os testes e não correspondem a declaração ou relato real. Nenhum valor financeiro real é usado na suíte.

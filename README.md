# Fiscal Trader

Módulo Fiscal independente para registro, organização e apuração de operações de renda variável. Este repositório contém o núcleo Python, migrations e evidências do schema Supabase, testes e a interface web estática.

O projeto foi extraído do Robô Trader Sinais B3 em 04/12/2026. A partir daqui, seu desenvolvimento é independente: o motor de sinais não é dependência do Fiscal e não faz parte deste repositório.

## Estrutura

- `src/fiscal/` — núcleo fiscal Python, créditos históricos e caminhos locais.
- `src/robo_swing_trade_b3/` e `src/daytrade_swingtrade/` — shims de compatibilidade antigos, sem importação do motor de sinais.
- `fiscal/supabase/migrations/` — migrations 01 a 07 do schema e da RPC `fiscal.create_note`.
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

As migrations 01–07 e a RPC `fiscal.create_note` foram aplicadas e verificadas no projeto documentado em `docs/fiscal/evidencias/` em 04/12/2026. Em especial, o cabeçalho da migration 07 preserva literalmente o aviso de candidato da versão originalmente revisada; o relatório de aplicação da mesma data registra que ela foi aplicada e verificada. O SQL é mantido byte a byte para preservar o checksum registrado no ledger. Não reaplique migrations no projeto existente sem verificar o ledger e o estado remoto.

**Estado atual da interface:** o Supabase é usado apenas para autenticação. Notas, operações e cálculos continuam no `localStorage` deste navegador; ainda não existe sincronização com as tabelas ou chamada à RPC `fiscal.create_note`. O login é **obrigatório** para liberar a interface: `#appContent` nasce oculto e só é exibido depois que `auth.getUser()` valida a sessão no servidor. Sem configuração, sem SDK ou com falha de validação, a aplicação permanece bloqueada. Não há modo local alternativo.

## GitHub Pages

O diretório publicado da interface é `site-fiscal/`. O workflow manual em `.github/workflows/pages.yml` publica apenas esse diretório; o restante do repositório não é copiado para o site. O site é público como arquivo estático; o login bloqueia a interface, mas não torna o código-fonte secreto nem substitui RLS/controle de acesso no Supabase. Não execute o workflow até que o controle de acesso para uso exclusivo do operador seja concluído.

## Dados e segredos

Dados fiscais pessoais, documentos, backups e arquivos locais de credenciais não pertencem ao Git. `.env` e `.env.local` são ignorados; use `fiscal/.env.example` somente como modelo. O `config.js` do frontend contém configuração publicável, nunca uma chave secreta.

O fixture `tests/fixtures/creditos-2019.json` é **sintético**: valores, datas e operações foram inventados exclusivamente para os testes e não correspondem a declaração ou relato real. Nenhum valor financeiro real é usado na suíte.

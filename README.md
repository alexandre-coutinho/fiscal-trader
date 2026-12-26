# Fiscal Trader

Módulo Fiscal independente para registro, organização e apuração de operações de renda variável. Este repositório contém o núcleo Python, as migrations e evidências do schema Supabase, os testes e a interface web estática.

O núcleo fiscal permanece independente. A página Sinais passa a ser desenvolvida aqui; seu núcleo técnico D-061 foi extraído seletivamente do robo-swing-trade-sinais-piloto para src/trading_signals, com proveniência em docs/trading/PROVENIENCIA_NUCLEO_D061.md. O piloto original permanece preservado como histórico de backtests e experimentos; não há dependência em tempo de execução entre os repositórios.

## Estrutura

- `src/fiscal/` — núcleo fiscal Python, créditos históricos e caminhos locais.
- src/trading_signals/ — núcleo técnico D-061 extraído e isolado (modelos, indicadores, estrutura, setups, sinais, dimensionamento e scanner).
- `src/robo_swing_trade_b3/` e `src/daytrade_swingtrade/` — shims antigos de compatibilidade, sem importação do motor de sinais.
- `fiscal/supabase/` — migrations, snapshots aplicados, propostas, rascunhos, SQL administrativo, diagnósticos e testes.
- `fiscal/scripts/` — execução controlada de migrations, verificação, backup/restauração e leitura de credenciais locais.
- `docs/fiscal/` — arquitetura, banco, contratos, decisões e evidências de homologação/aplicação.
- docs/trading/ — proveniência, escopo e evidências da extração do módulo técnico para a página Sinais.
- `site-fiscal/` — interface HTML/CSS/JavaScript, autenticação e integração com as APIs do Supabase.
- `tests/` — testes unitários, de integração simulada e de schema.

**Atenção às migrations:** a existência de um arquivo SQL no repositório não comprova que ele foi aplicado no projeto remoto. Antes de qualquer operação, confira o ledger remoto, o checksum exato e o relatório da etapa correspondente. Não execute migrations manualmente nem use comandos de lote sem autorização específica.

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

## Sincronização Windows/Linux

O desenvolvimento utiliza uma única branch compartilhada nos computadores Windows e Linux: `work/fiscal-trader-sync`. O VS Code do Linux deve abrir `/home/alexandre/Documents/GitHub/fiscal-trader`; a cópia Windows fica em `C:\Users\User\GitHub\fiscal-trader`. O GitHub é o ponto comum: alterações só chegam ao outro computador depois de commit e push, seguidos de fetch/pull. Trabalhar em um computador por vez e confirmar o mesmo SHA antes de editar no outro.

A `main` permanece estável e reservada à integração/publicação autorizada. A cópia secundária `fiscal-trader-publish` não deve ser usada para desenvolvimento. Regras, comandos de sincronização, proteção de alterações locais e fluxo de publicação estão em [`docs/WORKFLOW_WINDOWS_LINUX_GITHUB.md`](docs/WORKFLOW_WINDOWS_LINUX_GITHUB.md).

## Supabase e persistência

A interface usa Supabase Auth e acessa os dados remotos com a sessão autenticada, respeitando RLS, grants e as APIs/RPCs autorizadas. O navegador recebe somente a URL do projeto e a chave `publishable` pública em `site-fiscal/config.js`. Nunca coloque `service_role`, `sb_secret`, senha de banco ou credencial administrativa no navegador ou neste repositório.

O Supabase é a fonte oficial dos conjuntos já integrados à aplicação. Entre eles estão o estado do Risco (`risk_state`), notas e operações consultadas pela página de Risco, créditos, saldos de abertura e conferências mensais. Os fluxos suportados de envio de notas usam ações explícitas do operador; isso não significa que todos os formulários e importadores tenham sincronização automática ou restauração remota integrada.

### Armazenamento no navegador

- **`sessionStorage`:** guarda a sessão de autenticação na aba/sessão do navegador. O token não é persistido em `localStorage`.
- **`localStorage`:** o aplicativo não grava novos dados fiscais ou de Risco nesse armazenamento. Ainda existe leitura de compatibilidade para chaves fiscais antigas e uso pontual em exportação/backup e limpeza do legado. Essa leitura não é um mecanismo de persistência atual.
- **Limpeza do legado:** o botão da interface remove somente as chaves dos namespaces `fiscal-robosinais-v1` e `fiscal-risco-v1`, inclusive suas variantes por conta. Não limpa `localStorage` inteiro e não altera Supabase, sessão, IndexedDB ou dados de outros aplicativos.
- **IndexedDB:** mantém dados locais auxiliares do sidecar/journal, como envelopes e estados de reconciliação. O sidecar não é a fonte oficial dos dados fiscais e não executa sincronização automática com o Supabase.

Sem sessão válida ou quando uma leitura remota necessária falha, as áreas dependentes do Supabase ficam bloqueadas; não devem usar uma cópia antiga do navegador como fallback silencioso. A função legada `save()` da interface não grava dados em `localStorage`; as operações remotas são feitas pelas APIs/RPCs específicas e pelos fluxos explícitos disponíveis.

## GitHub Pages

O diretório publicado é `site-fiscal/`. O workflow `.github/workflows/pages.yml` publica somente esse diretório e é acionado automaticamente por push na branch `main` quando há alterações em `site-fiscal/**` ou no próprio workflow; também aceita execução manual (`workflow_dispatch`). Alterações apenas em documentação, testes ou arquivos fora desses caminhos não acionam esse deploy.

O site é público como arquivo estático. O login controla a entrada na interface, mas não torna o código-fonte secreto nem substitui RLS e os controles de acesso no Supabase. Toda consulta ou gravação remota deve continuar protegida no servidor/banco.

## Dados e segredos

Dados fiscais pessoais, documentos, backups e arquivos locais de credenciais não pertencem ao Git. `.env` e `.env.local` são ignorados; use `fiscal/.env.example` somente como modelo. O `config.js` do frontend contém configuração publicável, nunca uma chave secreta.

O fixture `tests/fixtures/creditos-2019.json` é **sintético**: valores, datas e operações foram inventados exclusivamente para os testes e não correspondem a declaração ou relato real. Nenhum valor financeiro real é usado na suíte.

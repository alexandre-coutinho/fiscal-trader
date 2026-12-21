# Fluxo canônico de desenvolvimento e sincronização

**Vigente desde:** 21/12/2026
**Repositório:** `alexandre-coutinho/fiscal-trader`
**Remoto oficial:** `origin` — `https://github.com/alexandre-coutinho/fiscal-trader.git`

Este documento define como manter Windows, Linux, VS Code e GitHub alinhados. Ele substitui o uso de cópias paralelas como método de desenvolvimento.

## 1. Cópias oficiais

| Ambiente | Pasta | Função |
|---|---|---|
| Linux / Zorin OS | `/home/alexandre/Documents/GitHub/fiscal-trader` | Cópia principal de desenvolvimento; o VS Code deve abrir esta pasta. |
| Windows | `C:\Users\User\GitHub\fiscal-trader` | Cópia de trabalho sincronizada com a mesma branch do Linux. |
| GitHub | `alexandre-coutinho/fiscal-trader` | Ponto comum de sincronização e histórico oficial. |

O projeto deve ser aberto no VS Code por **File → Open Folder** usando exatamente a pasta principal do Linux indicada acima. Não abrir uma cópia antiga ou a pasta de publicação.

### Cópias que não são ambientes de trabalho

- `fiscal-trader-publish` é uma cópia secundária antiga. Fica preservada por enquanto, mas não deve receber edições, commits ou publicação. Não apagá-la sem autorização específica.
- `archive/linux-pre-sync-2026-12-21` é um checkpoint de segurança do estado anterior à reconciliação. É arquivo histórico, não branch de desenvolvimento. Não continuar trabalho nela.

## 2. Política de branches

- **`main`:** branch estável. É a base de publicação do GitHub Pages. Não desenvolver diretamente nela.
- **`work/fiscal-trader-sync`:** única branch normal de desenvolvimento. Windows e Linux devem usar exatamente essa branch e acompanhar o mesmo commit remoto.
- Branches temporárias adicionais só serão criadas quando uma tarefa exigir isolamento e houver decisão explícita. Não manter branches paralelas como cópias permanentes do mesmo trabalho.

O push para `work/fiscal-trader-sync` não publica o site. A publicação continua vinculada à integração autorizada na `main`.

## 3. Regra central de sincronização

GitHub é o ponto de sincronização entre os computadores; Windows e Linux não compartilham automaticamente seus arquivos.

**Somente alterações commitadas e enviadas com `git push` ficam disponíveis no GitHub para o outro computador.** Arquivos staged, unstaged ou não rastreados permanecem somente no computador de origem.

Por isso:

1. Trabalhar em um computador por vez na branch compartilhada.
2. Concluir uma etapa, revisar as alterações e rodar os testes pertinentes.
3. Fazer commit e push na branch de trabalho.
4. Só então mudar para o outro computador, executar fetch/pull e confirmar o mesmo hash.
5. Não começar novas edições no segundo computador antes de a sincronização ser confirmada.

Se houver alterações locais pendentes em qualquer computador, interromper a sincronização automática e auditar o estado. Nunca sobrescrever essas alterações para “forçar” igualdade.

## 4. Início de uma sessão de trabalho

Antes de editar, executar na cópia que será usada:

### Linux (Zorin OS)

```bash
cd /home/alexandre/Documents/GitHub/fiscal-trader
git status --short --branch
git branch --show-current
git fetch origin
git pull --ff-only origin work/fiscal-trader-sync
git status --short --branch
git rev-parse HEAD
git rev-parse origin/work/fiscal-trader-sync
```

### Windows (PowerShell)

```powershell
Set-Location 'C:\Users\User\GitHub\fiscal-trader'
git status --short --branch
git branch --show-current
git fetch origin
git pull --ff-only origin work/fiscal-trader-sync
git status --short --branch
git rev-parse HEAD
git rev-parse origin/work/fiscal-trader-sync
```

Condição para começar: branch atual `work/fiscal-trader-sync`, árvore limpa e hashes locais/remotos iguais. A contagem abaixo deve retornar `0 0`:

```bash
git rev-list --left-right --count HEAD...origin/work/fiscal-trader-sync
```

Se o pull não for fast-forward, se o hash divergir ou se a árvore estiver suja, parar e investigar. Não resolver divergências por descarte de arquivos.

## 5. Encerramento de uma etapa

Antes de criar o commit:

```bash
git status --short --branch
git diff --check
git diff -- <arquivos-revisados>
git add -- <arquivo-1> <arquivo-2>
git diff --cached --check
git diff --cached --stat
```

Adicionar somente os caminhos explicitamente revisados. Não usar `git add .` ou `git add -A` por conveniência.

Depois dos testes e da revisão:

```bash
git commit -m "tipo(escopo): descrição objetiva"
git push origin work/fiscal-trader-sync
git status --short --branch
git rev-parse HEAD
git rev-parse origin/work/fiscal-trader-sync
```

O commit só está sincronizado com o outro computador após o push ser confirmado. Se o push falhar, não começar a editar no outro ambiente.

## 6. Troca de computador

Depois de o computador ativo concluir o push, no outro computador:

```bash
git status --short --branch
git fetch origin
git pull --ff-only origin work/fiscal-trader-sync
git rev-parse HEAD
git rev-parse origin/work/fiscal-trader-sync
git status --short --branch
```

Confirmar árvore limpa, branch correta e hashes iguais. Só então continuar o trabalho.

Não editar simultaneamente a mesma branch nos dois computadores. Se a necessidade de trabalho paralelo surgir, criar uma branch isolada para a tarefa e planejar sua integração separadamente.

## 7. Proteção do trabalho existente

Antes de qualquer troca de branch, merge, rebase ou sincronização:

- Registrar raiz do repositório, branch, HEAD, estado staged/unstaged/não rastreado e diferenças.
- Examinar os diffs; não presumir que arquivos marcados pelo VS Code são descartáveis.
- Fazer um checkpoint versionado de alterações que precisem ser preservadas antes da reconciliação.
- Integrar somente após comparar com a versão remota atual e rodar os testes pertinentes.

É proibido como rotina automática:

- `git reset --hard`, `git clean -fd` ou comandos equivalentes de descarte;
- `git stash` para esconder alterações sem revisão;
- `git checkout --` ou restauração de arquivos sem identificar exatamente o conteúdo que será substituído;
- `git add .` / `git add -A` sem auditoria dos caminhos.

Qualquer operação destrutiva ou que substitua trabalho local exige análise e autorização explícita.

## 8. Integração e publicação

A branch de trabalho não deve ser enviada diretamente para `main`. Antes de integrar:

1. Auditar commits e diffs da branch.
2. Rodar os testes adequados e revisar migrations, documentação e alterações de dados.
3. Confirmar que nenhum arquivo sensível, backup pessoal ou segredo foi incluído.
4. Obter autorização explícita para a integração na `main`.

O GitHub Pages é publicado a partir da `main`, conforme `.github/workflows/pages.yml`. Push apenas na branch de trabalho não deve ser tratado como deploy. Publicação, migrations e gravações remotas são operações distintas e precisam da autorização correspondente.

## 9. Verificação rápida de alinhamento

Em cada computador, os quatro pontos devem coincidir:

- Pasta correta do repositório.
- Branch `work/fiscal-trader-sync`.
- Árvore limpa (`git status --short` sem saída).
- Mesmo SHA de commit no computador e em `origin/work/fiscal-trader-sync`.

O identificador do commit é a prova de sincronização; a semelhança visual dos arquivos no VS Code, por si só, não é.

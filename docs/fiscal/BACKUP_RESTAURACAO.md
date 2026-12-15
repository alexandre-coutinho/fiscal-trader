# Backup e restauração do módulo fiscal

**Status:** procedimento executado e restauração verificada em banco local isolado (22/11/2026). Não é restauração integral do Supabase: Auth e Storage não foram restaurados.
**Cobertura:** o caminho HTTP com JWT real está homologado para Auth e RLS. O fluxo de Storage por URL assinada **não** está homologado e não faz parte deste backup.
**Escopo:** dados do schema `fiscal` e o livro histórico `data/fiscal/creditos.jsonl`.
**Automação:** nenhuma. Periodicidade e retenção dependem de decisão do operador.

> **Escopo da publicação A2.57.4.1/.2 (A2.57.4.4):** este documento acompanha o
> backup integrado da página (§16) e as decisões de restauração do sidecar. O
> pipeline GPG do PostgreSQL (§§1–15) é operacional e permanece em publicação
> separada; `fiscal/scripts/backup_fiscal.py`, `fiscal_verificacao.py` e
> `restore_fiscal.py` **não** integram o commit desta etapa. As seções GPG são
> referência operacional/histórica e não devem ser lidas como arquivos
> publicados agora.

## 1. Escopo e conteúdo do backup

Incluído:

- dump lógico do schema `fiscal` (tabelas, view, políticas de RLS, triggers, funções, índices e privilégios);
- quando existir, o schema interno `fiscal_internal` (fila transacional `v3_hash_pending`, vazia ao fim de cada transação), necessário para as funções de hash da A2.54;
- manifesto JSON com contagens, linhas por tabela, ledger de migrations e checksums;
- `data/fiscal/creditos.jsonl`, o livro local de créditos históricos (fora do Git).

Não incluído:

- Supabase Auth (`auth.users`, `auth.identities`) e senhas;
- objetos do bucket `fiscal-documents` e as três políticas de Storage;
- configuração do projeto (região, plano, chaves, SMTP, rate limits);
- histórico Git e documentação.

Na data do backup validado não havia objeto no bucket nem linha em `fiscal.documents`.

## 2. Pré-requisitos e ferramentas

| Item | Requisito |
|---|---|
| PostgreSQL | cliente 17.x (`pg_dump`, `pg_restore`, `psql`, `createdb`) |
| GPG | 2.x, criptografia simétrica AES-256 |
| Python | 3.11+ com `psycopg` no `.venv` do projeto |
| Credencial | `SUPABASE_DB_URL` em `fiscal/.env.local`, `0600`, fora do Git |
| Senha GPG | digitada no terminal; nunca em argumento, arquivo versionado ou log |
| Destino local | `/home/openbot/Backups/DayTrade-SwingTrade/`, permissão `0700` |
| Destino externo | Google Drive, transferência manual pelo operador |

TLS: a conexão exige `sslmode=require` e negocia TLS 1.3 pelo pooler `aws-0-sa-east-1.pooler.supabase.com`. O projeto não tem certificado CA fixado para `verify-full`; não desabilite a verificação nem troque para `sslmode=disable`.

A `SUPABASE_SERVICE_ROLE_KEY` permanece vazia. Nenhum script usa `service_role`.

Higiene do diretório: em 22/11/2026 existia `fiscal/.env.local.save` com credenciais antigas e **sem** cobertura do `.gitignore`. A regra `fiscal/.env.local.*` foi adicionada; o arquivo em si deve ser removido pelo operador, porque contém segredo e não é criado por nenhum script.

## 3. Geração do dump

```bash
cd /home/openbot/OpenBot/Agents/agent-57ea88b9-582a-4b91-8b46-b0a9676ad7d7/robo-swing-trade-sinais-piloto
.venv/bin/python fiscal/scripts/backup_fiscal.py \
  --env fiscal/.env.local \
  --out /home/openbot/Backups/DayTrade-SwingTrade
```

O script, em sequência:

1. valida o arquivo de credencial (regular, do usuário, `0600`/`0400`, dentro do projeto, não versionado, coberto pelo `.gitignore`); em Windows, dono e bits POSIX não são verificáveis e valem as ACLs NTFS do perfil;
2. confere que a URI aponta para `nvdijjpgbuzacnnjqxbo`;
3. executa `pg_dump -Fc -n fiscal --no-owner` e, se `fiscal_internal.v3_hash_pending` existir, inclui também `-n fiscal_internal`;
4. compara o checksum de cada migration local no banco com o arquivo correspondente e **aborta** se divergir;
5. grava o manifesto JSON;
6. empacota dump, manifesto e JSONL em `tar.gz`;
7. criptografa com GPG AES-256 para um arquivo `.partial`;
8. calcula o SHA-256 do `.partial` e **publica o `.sha256` antes** de renomear o pacote para o nome final, de modo que um backup nunca exista sem checksum verificável;
9. renomeia o `.partial` para o nome final e apaga o diretório temporário e o `tar.gz` em claro.

Nome do arquivo: `daytrade-swingtrade-fiscal-<AAAAMMDDTHHMMSSZ>.tar.gz.gpg`. O script recusa sobrescrever um backup com o mesmo carimbo.

## 4. Inclusão do JSONL histórico

`data/fiscal/creditos.jsonl` é copiado para o pacote como `creditos.jsonl`, com o SHA-256 registrado no manifesto. Se o arquivo não existir, o backup continua e imprime aviso — nesse caso o pacote **não** cobre o histórico e isso precisa ser registrado.

O arquivo tem 14 linhas na versão validada. O conteúdo financeiro não é impresso em log nem na documentação.

## 5. Criptografia GPG

- Cifra simétrica, `--cipher-algo AES256`, `--s2k-digest-algo SHA512`.
- A senha é pedida no terminal e entregue ao GPG pela entrada padrão (`--passphrase-fd 0`), nunca por `--passphrase` em argumento. O mesmo caminho funciona no Windows, sem `pass_fds`.
- Senha mínima de 12 caracteres; recomendação: 20+ ou frase-senha.
- Sem terminal (execução não interativa), o script recusa. `--passphrase-file` existe apenas para teste automatizado e exige arquivo `0600` em POSIX; no Windows, a restrição por bits não é aplicável e valem as ACLs NTFS.
- A senha não fica no repositório, no histórico do shell, no `ps` nem no log. Guarde-a fora do equipamento e do repositório; sem ela o backup é irrecuperável.

## 6. Geração e verificação SHA-256

O script grava `<arquivo>.sha256` ao lado do pacote, antes de publicar o pacote com o nome final. Se houver interrupção entre as duas etapas, sobra um `.sha256` apontando para um arquivo ausente: o restore falha ao abrir o backup, em vez de aceitar um pacote sem verificação. Arquivos `.partial` remanescentes podem ser apagados manualmente; eles são ignorados pelo Git.

Verificação:

```bash
cd /home/openbot/Backups/DayTrade-SwingTrade
sha256sum -c daytrade-swingtrade-fiscal-<carimbo>.tar.gz.gpg.sha256
```

Resultado esperado: `SUCESSO` / `OK`. Divergência invalida a cópia.

## 7. Transferência manual para o Google Drive

Não existe integração de Drive disponível para o OpenBot. A etapa é manual:

1. envie o `.tar.gz.gpg` **e** o `.sha256` para a pasta definida pelo operador;
2. não envie o dump em claro, o diretório de staging, a senha ou o `.env.local`;
3. registre data, nome do arquivo, checksum e responsável.

## 8. Download e verificação da cópia

1. baixe os dois arquivos de volta para uma pasta local;
2. rode `sha256sum -c` no par baixado;
3. compare com o checksum registrado no envio.

O teste de 22/11 fez esse ciclo (ida e volta pelo Drive) e o SHA-256 confirmou identidade entre original e cópia baixada.

## 9. Descriptografia

```bash
gpg --output pacote.tar.gz --decrypt daytrade-swingtrade-fiscal-<carimbo>.tar.gz.gpg
tar tzf pacote.tar.gz
```

Conteúdo esperado: `fiscal.dump`, `manifesto.json` e `creditos.jsonl`.
`pg_restore --list pacote/fiscal.dump` deve listar o TOC sem erro.

## 10. Restauração em banco isolado

```bash
.venv/bin/python fiscal/scripts/restore_fiscal.py \
  --backup /caminho/daytrade-swingtrade-fiscal-<carimbo>.tar.gz.gpg \
  --target-db dts_restore_<AAAAMMDD> \
  --create \
  --local-url "postgresql://postgres@/postgres?host=/var/run/postgresql"
```

A URL local precisa apontar para uma role com permissão de criar banco no cluster (por exemplo, `postgres`). Ajuste o host/socket ao seu cluster.

Regras de segurança do script:

- verifica o SHA-256 antes de qualquer coisa;
- só aceita destino local (`localhost`, `127.0.0.1`, `::1` ou socket); host remoto é recusado;
- exige nome `dts_restore_<sufixo>` e **recusa** banco existente, sem `drop`;
- cria papéis `anon`, `authenticated`, `service_role` e um `auth.uid()` local mínimo, porque o dump referencia `auth.uid()` e concede privilégios a esses papéis;
- restaura com `--single-transaction --exit-on-error`, então falha parcial não deixa schema pela metade;
- não altera o projeto remoto.

Observação: `auth.uid()` local lê `request.jwt.claims`; isso permite testar RLS, mas **não** restaura o serviço Supabase Auth.

## 11. Verificações estruturais, de dados, RLS e triggers

O script compara o destino com o manifesto:

| Verificação | Esperado na versão validada |
|---|---:|
| Tabelas em `fiscal` | 21 |
| Tabelas com RLS | 21 |
| Políticas em `fiscal` | 48 |
| Triggers | 20 |
| Views | 1 |
| Registros em `fiscal.schema_migrations` | 5, com checksums iguais aos arquivos locais |

Contagens de linhas conferidas em 22/11: `asset_categories` 8, `markets` 6, `audit_log` 2, `schema_migrations` 5; as outras 17 tabelas vazias.

Teste de fumaça, em transação revertida:

- identidade A insere e enxerga o próprio `settings`;
- identidade B enxerga 0 linhas de A;
- B tenta inserir com `owner_id` de A e é recusada pela política;
- `anon` é recusado ao ler tabela fiscal;
- rollback deixa o banco sem resíduo.

Testes de trigger executados na restauração validada: crédito nasce pendente, utilização antes da homologação é bloqueada, movimentação e auditoria não aceitam alteração ou exclusão.

Para pular o teste de fumaça (por exemplo, em banco sem os papéis criados): `--no-smoke`. A verificação estrutural continua obrigatória.

## 12. Limitações conhecidas e itens não homologados

- **Auth não restaurado.** Recriar usuários e senhas é procedimento separado, no painel; nenhuma senha está no backup.
- **Storage não restaurado nem homologado.** Objetos e políticas do bucket não fazem parte do dump. O fluxo de upload, leitura e exclusão por URL assinada continua sem teste ponta a ponta; o backup não cobre esse serviço.
- **Sem restauração integral do Supabase.** O que foi validado é o conteúdo fiscal e o JSONL em PostgreSQL local.
- **Sem agendamento e sem retenção automática.** A cadência é semanal (D-073), mas a execução é manual; a política de retenção continua pendente de decisão do operador.
- **Sem CA fixado.** A conexão usa TLS com `sslmode=require`, sem `verify-full` por certificado do Supabase.
- **Controle de migrations divergente do CLI.** O projeto registra as migrations em `fiscal.schema_migrations`; o schema `supabase_migrations` não existe, então `supabase migration list` retorna vazio. Nada foi alterado para "corrigir" isso.
- **A2.54:** o dump inclui `fiscal_internal` somente quando a tabela `v3_hash_pending` existe. A fila é transacional e fica vazia ao fim de cada commit; o restore recria a estrutura. Backups anteriores à A2.54 (01–08) não têm esse schema e continuam restauráveis; o manifesto antigo não contém `tabelas_internas`, e a verificação ignora a chave ausente.

## 13. Evidência da execução de 22/11/2026

| Item | Resultado |
|---|---|
| Pacote | `daytrade-swingtrade-fiscal-20261122T182012Z.tar.gz.gpg` |
| Local | `/home/openbot/Backups/DayTrade-SwingTrade/` |
| Tamanho | 18.977 bytes |
| Criptografia | GPG simétrica AES-256 |
| SHA-256 | confere com o arquivo `.sha256` (verificado de novo em 22/11) |
| Ida e volta pelo Drive | checksum idêntico entre original e cópia baixada (etapa manual do operador) |
| `pg_restore --list` | executado sobre a cópia baixada, sem erro |
| Banco de restauração | `dts_restore_test_20261122`, PostgreSQL 17.12 |
| Estrutura | 21 tabelas, 21 com RLS, 48 políticas, 20 triggers, 1 view, 5 migrations então existentes com checksums iguais |
| Dados | contagens do manifesto conferidas |
| JSONL | SHA-256 do arquivo extraído igual ao original |
| RLS e triggers | isolamento A/B e bloqueios testados com rollback |
| Resíduo | nenhum registro de teste permaneceu |

## 14. Teste do pipeline em ambiente descartável (22/11)

Para verificar os scripts, foi criado um cluster PostgreSQL 17.12 isolado em `/tmp`, com backup gerado a partir do projeto real **somente por leitura**, criptografado com senha de teste, restaurado e conferido:

- 21 tabelas, 48 políticas, 20 triggers, 5 migrations então existentes com checksums iguais;
- teste de fumaça de RLS aprovado (A vê o próprio registro, B vê 0, injeção de `owner_id` recusada, `anon` recusado);
- `settings` voltou a 0 linhas após o rollback;
- SHA-256 adulterado recusado;
- restauração sobre banco existente recusada;
- destino remoto recusado.

O cluster e os arquivos temporários foram removidos ao final. Nenhum dado foi gravado no projeto remoto.

## 15. Rotina operacional recomendada (não implementada)

- backup antes de qualquer migration ou alteração de RLS;
- backup **semanal** de rotina, conforme decisão D-073;
- conferir SHA-256 na geração, no envio e no download;
- testar uma restauração por trimestre;
- guardar a senha GPG em local distinto do backup.

A cadência é **semanal** (D-073). Agendamento automático, retenção e exclusão continuam **não implementados**: a execução é manual, com a senha GPG digitada no terminal, e a retenção ainda depende de decisão do operador.

## 16. Backup manual integrado da página (Fiscal + Risco + sidecar)

**Este é o caminho incluído na publicação A2.57.4.1/.2.** O backup GPG do banco
(§§1–15) permanece em publicação separada.

A página Fiscal ganhou, na A2.57.3, um caminho separado do backup GPG do banco: **Exportar backup integrado (Fiscal + Risco + Remoto)**. Ele lê os três módulos do navegador, valida os schemas e gera `fiscal-trader-backup-v1` com:

- `modules.fiscal`: estado `fiscal-site-v1`, notas, lotes, abertura, conferências, compensação e auditoria;
- `modules.risco`: estado `fiscal-risco-v1`, saldo, posições, movimentos, abertura e auditoria;
- `modules.remoto`: snapshot `fiscal-remoto-v1:<owner>` com registros, journal, envelopes `pending`/`indeterminate`, hashes e contagens;
- `counts` e `sha256` por módulo e hash global de integridade.

O arquivo não inclui token, credencial, PDF ou conteúdo de documento. A validação é recursiva: allowlists estritas em `p_content`, `lines`, `line_map` e nas sete coleções, com rejeição de chaves desconhecidas, chaves sensíveis (`token`, `password`, `pdf`, `base64`, etc.) e valores com `%PDF-`/base64 de PDF em qualquer nível. Se Fiscal, Risco ou sidecar não puderem ser lidos, a exportação **falha**; não é gerado um arquivo aparentemente válido. A exportação também recalcula o hash canônico de cada envelope e recusa `ENVELOPE_ADULTERADO`; a importação e a restauração usam a mesma regra antes de qualquer normalização. O backup GPG do banco continua sendo o caminho de recuperação do PostgreSQL e do schema `fiscal`; os dois caminhos são complementares.

A importação integrada valida o arquivo inteiro antes de alterar qualquer estado. Ela exige estratégia explícita: **substituir** (com confirmação humana) ou **merge**. Um backup legado `fiscal-site-v1` continua aceito e substitui somente o Fiscal; um backup legado `fiscal-risco-v1` substitui somente o Risco. Em qualquer caso, a ausência de sidecar em um backup antigo **não apaga** o sidecar atual. Registros `pending`, `indeterminate` e `conflict` do sidecar são preservados; a gravação do sidecar é atômica em IndexedDB e, se a gravação de Fiscal/Risco falhar, o estado anterior dos três módulos é restaurado por rollback compensatório. A captura do estado anterior usa `lerSnapshotBruto()` (read-only e sem validar hashes/envelopes), então um sidecar já corrompido — inclusive com hash malformado ou ausente — não impede a importação de um backup válido; o registro protegido corrompido é preservado e reportado, não removido silenciosamente. Na estratégia `substituir`, a página usa `falharEmConflito: true`: um conflito de `client_id` faz a operação falhar antes de gravar e o snapshot anterior é mantido; em `merge`, os conflitos e preservados são reportados na interface, sem falso sucesso.

Testes: `tests/fiscal_backup_integrado.test.js` cobre três módulos, journal/envelope pending, ausência de módulo, token/campo desconhecido, owner/versão/hash adulterados, backup legado, estratégia explícita, merge e rollback em quota. `tests/fiscal_backup_ciclo.test.js` (A2.57.4.2) executa o ciclo completo exportar → montar → validar → importar → restaurar, com `pending`/`indeterminate`/`conflict`, journal, preservação, rollback e quota. A restauração **não** foi executada sobre dados reais do usuário; todos os testes usam fixtures sintéticas.

## 17. Backup completo V2 com Sidecar V2 local (14/12/2026)

A aplicação local acrescenta fiscal-trader-backup-v2, que envolve o backup integrado V1 preservado (modules.base) e um snapshot independente do Sidecar V2 (modules.sidecar_v2). O arquivo tem hash global sobre os dois módulos. O validador confere o hash global antes de executar validadores legados que possam normalizar os dados.

O Sidecar V2 usa o IndexedDB fiscal-trader-sidecar-v2 com seis lojas: envelopes, journal, tentativas, respostas, metadata e quarentena. O snapshot inclui somente dados do owner autenticado, contagens e hashes; recusa divergências de envelope/resposta, vínculos quebrados, journal inconsistente, prova synced ausente, credenciais e dados binários/PDF.

A importação de fiscal-trader-backup-v2 mantém compatibilidade com backups fiscal-trader-backup-v1 e arquivos legados. O módulo base permite a decisão humana de substituir/merge. O Sidecar V2 **sempre usa merge-only**: nunca apaga nem sobrescreve, preserva journal append-only e aborta diante de colisão. Se a mesclagem V2 for recusada, o fluxo tenta restaurar Fiscal, Risco e Sidecar V1 para o snapshot anterior. Esse rollback é compensatório, não uma transação atômica entre localStorage e os dois bancos IndexedDB.

Testes dedicados: tests/fiscal_backup_completo_v2.test.js (6 casos) e tests/fiscal_sidecar_v2_backup.test.js (5 casos), além do teste de carregamento/ordem em tests/fiscal_sidecar_v2_browser.test.js. Não confundir esses testes automatizados com homologação do IndexedDB real ou sincronização Supabase.

**Integração do formulário:** existe uma ação explícita “Registrar localmente no Sidecar V2 (sem envio)” após a pré-visualização. Ela só fica disponível para nota à vista com origem manual, proveniência persistida e aprovação do FiscalNotaV3. A ação grava pending no IndexedDB local; não chama RPC nem Supabase. Importações PDF (pdf_import), notas históricas sem proveniência e Day Trade/futuros são bloqueados. Quando IRRF está vazio, a confirmação explícita envia 0,00 somente na cópia destinada ao payload V3; o documento local original permanece intacto. O backup V2 inclui esses registros locais. Ainda falta homologar a operação com IndexedDB real no navegador autenticado; sincronização Supabase permanece desabilitada.

# Backup e restauração do módulo fiscal

**Status:** procedimento executado e restauração verificada em banco local isolado (22/11/2026). Não é restauração integral do Supabase: Auth e Storage não foram restaurados.
**Cobertura:** o caminho HTTP com JWT real está homologado para Auth e RLS. O fluxo de Storage por URL assinada **não** está homologado e não faz parte deste backup.
**Escopo:** dados do schema `fiscal` e o livro histórico `data/fiscal/creditos.jsonl`.
**Automação:** nenhuma. Periodicidade e retenção dependem de decisão do operador.

## 1. Escopo e conteúdo do backup

Incluído:

- dump lógico do schema `fiscal` (tabelas, view, políticas de RLS, triggers, funções, índices e privilégios);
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
3. executa `pg_dump -Fc -n fiscal --no-owner`;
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

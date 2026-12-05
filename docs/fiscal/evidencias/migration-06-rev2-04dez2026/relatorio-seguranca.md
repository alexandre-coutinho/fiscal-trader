# Relatório de segurança — Migration 06 (rev2)

Extraído de `docs/fiscal/MIGRATION_06.md` (04/12/2026).

## Relatório de segurança

### 8.1 Modelo de ameaça

| Ameaça | Controle |
|---|---|
| Usuário B lê nota de A | RLS `owner_id = auth.uid()`; teste T19 (0 linhas) |
| Usuário B escreve com `owner_id` de A | `WITH CHECK` + FK composta + checagem da trigger; teste T20 |
| Sem contexto autenticado | trigger exige `auth.uid()` não nulo; teste T27 |
| B substitui nota de A | trigger busca a anterior por `owner_id = auth.uid()`; teste T28 |
| A substitui nota de B | mesma checagem; teste T29; B permanece `lancada` |
| Chamada direta da função privilegiada | `EXECUTE` revogado; teste T39 |
| `anon` lê/escreve | sem `USAGE`/grant; teste T22 |
| Cliente reescreve nota lançada | sem `GRANT UPDATE`/`DELETE`; triggers recusam; testes T10, T11, T21 |
| Cliente apaga linha de nota | linha imutável após vínculo; teste T12 |
| Cliente inventa linha fora do conteúdo | trigger de insert confere com `content.lines`; testes T24, T25 |
| Cliente vincula operação antiga a uma nota | trigger proíbe vínculo retroativo; teste T26 |
| Reenvio duplica a nota | `client_id` e hash únicos; testes T01–T03 |
| Correção concorrente sobrescreve | unique em `supersedes_id` + versão +1; T16–T18 |
| PII no conteúdo | allowlist fechada; chave desconhecida/estrutura aninhada recusadas; testes T06, T31–T37 |
| CPF/CNPJ em campo de referência | formato de CPF/CNPJ (inclusive 11/14 dígitos) recusado em `note_number`; ticker precisa de letra; testes T40–T42 |
| Conteúdo fiscal no log | `log_change()` grava só `id`/`status`; T14 e T23 |
| Injeção via `search_path` | todas as funções com `search_path = ''` e nomes qualificados |
| Segredo no front-end | só `sb_publishable`; `service_role` e `SUPABASE_DB_URL` ficam fora do navegador |

### 8.2 Dados proibidos

A rev2 não usa blacklist de palavras como defesa principal. O validador `validate_note_content()` aceita **somente** a estrutura do §3.2:

- topo com exatamente `schema`, `header`, `summary`, `lines`;
- `header` com exatamente 6 chaves, `summary` com exatamente 6, cada linha com exatamente 10;
- tipos fechados (data, UUID, enum, número, string curta) e limites de tamanho/valor;
- nenhum objeto ou array dentro de `header`, `summary` ou linha;
- nenhuma chave livre, nenhum campo de observação, nome, CPF, endereço, conta, senha, arquivo ou documento.

Qualquer chave desconhecida, estrutura aninhada, tipo errado ou string acima do limite é recusada. Como reforço semântico, `note_number` não pode ter formato de CPF/CNPJ (com ou sem máscara, inclusive 11/14 dígitos) e `ticker` precisa conter ao menos uma letra.

Limite honesto: a allowlist impede **estruturas** de PII; ela não prova que um número de nota ou ticker não seja, semanticamente, um dado pessoal digitado no campo errado. Os formatos mais óbvios (CPF, CNPJ, ticker só numérico) são bloqueados, e o formulário não tem campo para PII. A política de dados da página continua necessária.

### 8.3 Hash e idempotência

- `content_sha256 = encode(sha256(convert_to(content::text, 'UTF8')), 'hex')`.
- `jsonb::text` é canônico (ordem de chaves estável), então o mesmo conteúdo semântico gera o mesmo hash; teste T05.
- O hash é atribuído no `BEFORE INSERT`; um valor enviado pelo cliente é sobrescrito; teste T04.
- `unique (owner_id, content_sha256)` bloqueia reenvio com `client_id` novo; teste T02.
- `unique (owner_id, client_id)` bloqueia reenvio do mesmo dispositivo; teste T01.
- A nota vigente é única por identidade; teste T03.
- O hash gravado não pode ser alterado por `UPDATE`; teste T38.

### 8.4 Testes executados

Ambiente: PostgreSQL 17.12 descartável em `/tmp/opencode`, com stub de `auth.uid()`, roles `anon`/`authenticated`, schema `storage` mínimo; migrations 01–05 + 06 aplicadas do zero; nenhum acesso ao projeto real.

| # | Teste | Resultado |
|---|---|---|
| T01 | reenvio com mesmo `client_id` | recusado (`unique`) |
| T02 | conteúdo idêntico com `client_id` novo | recusado (`unique` do hash) |
| T03 | mesma identidade de nota, conteúdo diferente | recusado (`notes_identity_uq`) |
| T04 | hash enviado pelo cliente | ignorado; banco recalculou |
| T05 | hash com ordem de chaves diferente | igual (canônico) |
| T06 | chave `cpf` aninhada no conteúdo | recusada |
| T07 | data do pregão futura | recusada |
| T08 | resumo divergente das colunas | recusado |
| T09 | nota sem linhas em `trades` | recusada no commit (trigger adiado) |
| T10 | alteração de conteúdo por `UPDATE` | recusada |
| T11 | exclusão de nota | recusada |
| T12 | alteração de preço de linha de nota | recusada |
| T13 | `direction` incoerente com `side` | recusada |
| T14 | auditoria de insert | só `id`/`status`, sem conteúdo |
| T15 | substituição v1 → v2 como usuário autenticado | aceita; v1 `substituida`, v2 `lancada`, hash mudou |
| T16 | correção com `version` fora de sequência | recusada |
| T17 | correção sem alterar conteúdo | recusada |
| T18 | substituir versão já substituída | recusada |
| T19 | usuário B lendo notas de A | 0 linhas |
| T20 | usuário B inserindo com `owner_id` de A | recusado pela RLS |
| T21 | cliente `UPDATE`/`DELETE` em `notes` | recusados por privilégio |
| T22 | `anon` lendo `notes` | recusado |
| T23 | auditoria de update | `changed = {status}`, sem conteúdo |
| T24 | linha com `line_number` fora do conteúdo | recusada |
| T25 | linha com preço divergente | recusada |
| T26 | vínculo retroativo de `trade` antigo | recusado |
| T27 | operação sem contexto autenticado | recusada (`42501`) |
| T28 | B tentando substituir nota de A | recusada (`42501`) |
| T29 | A tentando substituir nota de B | recusada; nota de B continua `lancada` |
| T30 | linha inválida na mesma transação da nota | rollback integral; nota não existe |
| T31 | chave desconhecida no topo | recusada |
| T32 | chave desconhecida no `header` | recusada |
| T33 | chave desconhecida na linha | recusada |
| T34 | objeto aninhado em campo numérico | recusado |
| T35 | tipo errado no `summary` | recusado |
| T36 | ticker acima do limite | recusado |
| T37 | chave `cpf` no conteúdo | recusada pela allowlist |
| T38 | alteração do `content_sha256` | recusada |
| T39 | chamada direta de `guard_note_insert()` | recusada por privilégio |
| T40 | `note_number` com formato de CPF | recusado |
| T41 | ticker só numérico | recusado |
| T42 | `note_number` com 11 dígitos (CPF sem máscara) | recusado |

Total: **42 testes**, todos executados do zero após a rev2. Log completo: `docs/fiscal/evidencias/migration-06-rev2-04dez2026/testes-locais.txt`; inventário: `inventario.txt`.

### 8.5 Riscos residuais

1. **Escrita atômica obrigatória.** `notes_lines_complete` é adiado e falha no commit se nota e linhas forem enviadas em requisições separadas. A página precisa de RPC ou insert aninhado (§9.2).
2. **Normalização do número da nota.** `000.000` e `000000` são identidades diferentes no índice. O cliente deve normalizar; a migration não altera o texto digitado.
3. **Aritmética do resumo.** O banco confere a igualdade resumo × colunas, não a soma das linhas. A validação bloqueante continua na página.
4. **Catálogo de instrumentos.** `instruments` é somente leitura para o operador; a carga de tickers novos é do backend. Sem catálogo, a linha não entra (FK).
5. **PII em campo permitido.** A allowlist e os formatos bloqueiam CPF/CNPJ em `note_number` e ticker só numérico, mas não fazem leitura semântica de todo valor. A página continua responsável por não oferecer campos de PII.
6. **Sem conta Auth ainda.** A migration não cria usuário; a conta dedicada e o cadastro fechado são configuração do painel.
7. **Uma única função privilegiada.** `guard_note_insert` é a única `SECURITY DEFINER`; qualquer função futura que precise do mesmo poder deve repetir as checagens de `auth.uid()`/dono e `search_path`.
8. **Nada foi aplicado.** O banco real continua com as cinco migrations; este parecer não é uma homologação.

---

# Relatório de segurança — Migration 06

Extraído de `docs/fiscal/MIGRATION_06.md` (04/12/2026).

## Relatório de segurança

### 8.1 Modelo de ameaça

| Ameaça | Controle |
|---|---|
| Usuário B lê nota de A | RLS `owner_id = auth.uid()`; teste T19 (0 linhas) |
| Usuário B escreve com `owner_id` de A | `WITH CHECK` + FK composta; teste T20 |
| `anon` lê/escreve | sem `USAGE`/grant; teste T22 |
| Cliente reescreve nota lançada | sem `GRANT UPDATE`/`DELETE`; triggers recusam; testes T10, T11, T21 |
| Cliente apaga linha de nota | linha imutável após vínculo; teste T12 |
| Cliente inventa linha fora do conteúdo | trigger de insert confere com `content.lines`; testes T24, T25 |
| Cliente vincula operação antiga a uma nota | trigger proíbe vínculo retroativo; teste T26 |
| Reenvio duplica a nota | `client_id` e hash únicos; testes T01–T03 |
| Correção concorrente sobrescreve | unique em `supersedes_id` + versão +1; T16–T18 |
| PII no conteúdo | guarda recursiva de chaves proibidas; teste T06 |
| Conteúdo fiscal no log | `log_change()` grava só `id`/`status`; T14 e T23 |
| Injeção via `search_path` | todas as funções com `search_path = ''` e nomes qualificados |
| Segredo no front-end | só `sb_publishable`; `service_role` e `SUPABASE_DB_URL` ficam fora do navegador |

### 8.2 Dados proibidos

A guarda `note_has_forbidden_key()` percorre objetos e arrays e recusa chaves (comparação exata, sem diferenciar maiúsculas) como `cpf`, `cnpj`, `nome`, `name`, `endereco`, `conta`, `numero_conta`, `account_number`, `agencia`, `senha`, `password`, `token`, `secret`, `pdf`, `arquivo`, `file`, `storage_path`, `email`, `telefone`, `rg`, `passaporte`, `documento_identidade`, `data_nascimento`.

Limite honesto: é uma guarda por **nome de chave**, não uma varredura de CPF dentro de um valor. Um cliente malicioso poderia pôr um CPF no valor de um campo permitido. Por isso o formulário não tem esses campos, o app não os envia e a revisão de segurança da página continua necessária. A migration reduz o risco; não substitui a política de dados.

### 8.3 Hash e idempotência

- `content_sha256 = encode(sha256(convert_to(content::text, 'UTF8')), 'hex')`.
- `jsonb::text` é canônico (ordem de chaves estável), então o mesmo conteúdo semântico gera o mesmo hash; teste T05.
- O hash é atribuído no `BEFORE INSERT`; um valor enviado pelo cliente é sobrescrito; teste T04.
- `unique (owner_id, content_sha256)` bloqueia reenvio com `client_id` novo; teste T02.
- `unique (owner_id, client_id)` bloqueia reenvio do mesmo dispositivo; teste T01.
- A nota vigente é única por identidade; teste T03.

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

Log completo: `docs/fiscal/evidencias/migration-06-04dez2026/testes-locais.txt`; inventário de objetos: `inventario.txt`.

### 8.5 Riscos residuais

1. **Escrita atômica obrigatória.** `notes_lines_complete` é adiado e falha no commit se nota e linhas forem enviadas em requisições separadas. A página precisa de RPC ou insert aninhado (§9.2).
2. **Normalização do número da nota.** `000.000` e `000000` são identidades diferentes no índice. O cliente deve normalizar; a migration não altera o texto digitado.
3. **Aritmética do resumo.** O banco confere a igualdade resumo × colunas, não a soma das linhas. A validação bloqueante continua na página.
4. **Catálogo de instrumentos.** `instruments` é somente leitura para o operador; a carga de tickers novos é do backend. Sem catálogo, a linha não entra (FK).
5. **Guardar PII em valor.** A guarda é por chave, não por conteúdo textual.
6. **Sem conta Auth ainda.** A migration não cria usuário; a conta dedicada e o cadastro fechado são configuração do painel.
7. **Nada foi aplicado.** O banco real continua com as cinco migrations; este parecer não é uma homologação.

---

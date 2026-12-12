# Checklist visual do Dashboard Supabase

**Objetivo:** conferir os avisos do Dashboard sem alterar políticas, funções,
índices, Auth, Data API ou configurações nesta etapa.

**Regra:** os itens abaixo são de **conferência**. Nenhuma remoção de índice,
alteração de função/política ou mudança de Auth deve ser feita sem análise e
autorização separadas.

## 1. `authenticated_security_definer_function_executable`

- **O que é:** função `SECURITY DEFINER` executável pelo papel `authenticated`.
- **Situação esperada:** `fiscal.create_note_v3` (owner `postgres`,
  `search_path=""`, `auth.uid()` presente, ACL `postgres` + `authenticated`).
  É o endpoint intencional da RPC v3.
- **Classificação:** **avaliar/aceitar como intencional**, não alterar nesta
  etapa. Conferir se a função listada é apenas essa e se não há função de
  manutenção executável por cliente.

## 2. `auth_leaked_password_protection`

- **O que é:** proteção contra senhas vazadas no Auth.
- **Situação esperada:** configuração do Auth/Dashboard; `auth.config` não
  existe no banco. Pode depender do plano Free.
- **Classificação:** **informativo/limitação de plano**. Se o controle não
  estiver disponível no plano, registrar a limitação. Não alterar Auth nesta
  etapa.

## 3. `rls_enabled_no_policy`

- **O que é:** tabela com RLS habilitada e sem policy.
- **Situação esperada:** `fiscal.schema_migrations` e
  `fiscal_internal.v3_hash_pending`, por design, sem acesso para `anon` ou
  `authenticated`.
- **Classificação:** **informativo**, desde que o SQL confirme ausência de
  USAGE/SELECT para `anon`/`authenticated`. Não criar policy sem necessidade
  documentada.

## 4. `unindexed_foreign_keys`

- **O que é:** FKs sem índice de apoio.
- **Situação esperada:** 68 ocorrências aproximadas na leitura anterior.
- **Classificação:** **avaliar após volume real**. Não criar índices
  automaticamente; medir consultas e volume antes de qualquer alteração.

## 5. `unused_index`

- **O que é:** índices com `idx_scan=0` na janela observada.
- **Situação esperada:** baseline 10 no Dashboard; leitura SQL anterior
  mostrou 80 índices com `idx_scan=0`, diferença de escopo/estatística.
- **Classificação:** **informativo; não remover**. Índices podem ser usados por
  constraints, manutenção ou consultas futuras. A decisão exige análise de
  uso, plano de execução e autorização separada.

## Registro da conferência

| Item | Aviso visível? | Observação | Ação nesta etapa |
|---|---|---|---|
| `authenticated_security_definer_function_executable` |  |  | Nenhuma |
| `auth_leaked_password_protection` |  |  | Nenhuma |
| `rls_enabled_no_policy` |  |  | Nenhuma |
| `unindexed_foreign_keys` |  |  | Nenhuma |
| `unused_index` |  |  | Nenhuma |

Se algum item divergir do esperado, registrar a captura de tela e o horário,
sem alterar o projeto. Qualquer correção será uma etapa separada, com
autorização específica.

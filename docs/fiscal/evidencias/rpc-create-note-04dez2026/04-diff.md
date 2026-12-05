# Diff — RPC `fiscal.create_note` (fase 3)

- **Base:** Migration 06 rev2 aplicada (`20261204150000`, checksum `f4dcae69…`)
- **Natureza:** candidato; nada aplicado no Supabase real
- **SQL:** `create_note.sql`, 313 linhas, SHA-256 `25c6635ba6d5d00ac36f7bd4de651c17026c0a38c3b7c873614cac73c8444a49`

## Objetos

| Item | Mudança |
|---|---|
| `fiscal.create_note(p_client_id uuid, p_content jsonb, p_supersedes_id uuid)` | nova função `SECURITY INVOKER`, `search_path=''`, retorno `jsonb` |
| `EXECUTE` de `create_note` | revogado de `public`/`anon`; concedido a `authenticated` |
| `EXECUTE` de `fiscal.validate_note_content(jsonb)` | concedido a `authenticated` (função pura, sem tabelas) |
| `EXECUTE` de `fiscal.note_number_field(jsonb,text)` | concedido a `authenticated` (função pura, sem tabelas) |
| `EXECUTE` de `fiscal.sha256_text(text)` | concedido a `authenticated` (função pura, sem tabelas) |
| Tabelas, colunas, RLS, políticas, triggers, índices | **nenhuma alteração** |
| Migrations 01–06 | **nenhuma alteração** |

## Por que os grants nos helpers

A RPC é `SECURITY INVOKER` e chama `validate_note_content()`, que por sua vez chama `note_number_field()`, além de `sha256_text()` para o hash. A Migration 06 havia revogado `EXECUTE` dessas funções de `authenticated`; sem os grants, a RPC invoker falharia com `permission denied`.

As três funções são puras: não leem nem escrevem tabelas, não expõem dados e têm `search_path=''`. O grant é só para `authenticated`; `anon` e `public` continuam sem execução. A alternativa seria duplicar a validação/hash na RPC ou torná-la `SECURITY DEFINER`; ambas foram rejeitadas por risco de divergência ou privilégio maior.

## Sem alteração de dados

O script não insere catálogo, nota, operação, regra fiscal ou usuário. A aplicação real exigirá, antes da primeira nota, catálogo de corretora/conta/instrumentos (hoje vazio no projeto).

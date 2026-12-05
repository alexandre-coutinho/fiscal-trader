# Supabase do módulo Fiscal — diagnóstico e validação local (04/12/2026)

## 1. Estado do projeto registrado

- Ref registrado: `nvdijjpgbuzacnnjqxbo` (`https://nvdijjpgbuzacnnjqxbo.supabase.co`), homologação autorizada em 21/11/2026.
- **Não resolve mais**: `dig` via 8.8.8.8 e 1.1.1.1 sem resposta (NXDOMAIN); `curl` → `Could not resolve host`; health da API sem resposta.
- `fiscal/.env.local` existe com permissão `0600`, fora do Git (`.gitignore:13-14`), com `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_DB_URL`, contas de teste — todas apontando para o ref morto. Nenhum valor foi impresso nesta verificação.
- OpenBot: `list_api_keys` só tem `OPENCODE_API_KEY`; Vault sem logins/cartões/contatos; nenhuma aba do Supabase aberta no navegador.
- Conclusão: o projeto foi excluído ou suspenso no painel; as credenciais existentes não servem para um projeto novo.

## 2. Validação independente das migrations (sem nuvem)

Cluster PostgreSQL 17.12 descartável em `/tmp/opencode`, com stub mínimo de Supabase (roles `anon`/`authenticated`/`service_role`, schema `auth` com `auth.uid()`, schema `storage` com `buckets`/`objects`/`foldername`).

| Verificação | Resultado |
|---|---|
| Migrations 01–05, primeira passada | 5/5 aplicadas sem erro |
| Tabelas no schema `fiscal` | 20 |
| Tabelas sem RLS | 0 |
| Políticas RLS `fiscal` / `storage` | 48 / 3 |
| Triggers | 20 |
| Views | 1 |
| Índices | 47 |
| Constraints CHECK | 79 |

Segunda passada crua (psql `-f`): 01, 04 e 05 idempotentes; **02 e 03 falham em `create policy` já existente**. Isso não contradiz a evidência de 21/11: a idempotência registrada é a do runner (`apply_migrations.py`), que mantém `fiscal.schema_migrations` com checksum e **pula** migration já aplicada. Registro a distinção para quem aplicar SQL manualmente.

## 3. Bloqueio

Falta um projeto Supabase vivo (novo ref) e a credencial de conexão. Só o operador pode criar o projeto no painel e fornecer `SUPABASE_DB_URL` pelo canal seguro (`openbot.request_api_key`), gravando em `fiscal/.env.local` com `0600`.

Depois disso: `apply_migrations.py --env fiscal/.env.local --ref <novo-ref> --verify`, `fiscal_verificacao.py`, conferência de schema/RLS e atualização de `docs/fiscal/BANCO.md` e `APLICACAO_HOMOLOGACAO.md`.

## 4. Página Fiscal

A página publicada em 04/12/2026 é estática e guarda dados só no dispositivo (localStorage), decisão aprovada; não há uso de Supabase no navegador hoje. O item de aceite "página usando o banco" fica **não aplicável** até existir um backend definido — e a proposta proíbe dados de nota/CPF/conta fora do dispositivo.

## 5. Arquivos temporários

Cluster descartável em `/tmp/opencode/pgcheck` (encerrado e removido após a verificação) e `/tmp/opencode/bootstrap_supabase_stub.sql`. Nada foi alterado no repositório.

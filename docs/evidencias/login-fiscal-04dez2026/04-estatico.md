# Verificação estática — página Fiscal com login

- Arquivos publicáveis: 7; total 283.511 bytes (limite do host: 20 arquivos/2 MB).
- `index.html`: 50.957 bytes; `auth.js`: 7.571; `config.js`: 318; vendor: 222.811; licença/README: 1.503.
- Versão do SDK: `@supabase/supabase-js` 2.120.0, bundle UMD oficial do npm, SHA-256 `41d8bb734a812c41b876a55beb410fe817b5f3910effa2c0cae5199efdd1e474`.
- `node --check` passou em `auth.js`, `config.js` e no script inline da página.
- `config.js`: somente `supabaseUrl` e `supabasePublishableKey` com prefixo `sb_publishable`; nenhum `sb_secret`, JWT, `SUPABASE_DB_URL` ou senha. As palavras `service_role`/`sb_secret` aparecem apenas em comentários de aviso.
- `auth.js`: sem `localStorage`/`sessionStorage`; a sessão é do SDK oficial.
- Chamadas de Auth presentes: `signInWithPassword`, `getSession`, `onAuthStateChange`, `signOut` (e `signOut({scope:"local"})` no fallback).
- Código da página/Auth sem `create_note`, `.from(`, `.rpc(` ou `fetch(`; nenhuma nota/operação é transmitida.
- Nenhum cadastro (`signUp`/criar conta) no código.

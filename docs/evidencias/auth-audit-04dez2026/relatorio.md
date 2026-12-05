# Auditoria da conta Supabase Auth — 04/12/2026

- **Projeto:** `nvdijjpgbuzacnnjqxbo`
- **Natureza:** somente leitura; nenhuma alteração no Supabase, código, Git ou publicação
- **Fonte dos usuários:** `auth.users`/`auth.identities` por conexão direta (SELECT)
- **Fonte da configuração:** endpoint público `/auth/v1/settings` do projeto
- **Segredos:** nenhuma senha, token ou chave foi exibida ou registrada

## Resultado por verificação

| # | Verificação | Resultado |
|---|---|---|
| 1 | Usuário dedicado existe | **Sim, como única conta** — `co***@gmail.com`, criada em 04/12/2026 16:04 UTC; se a dedicada esperada for outro e-mail, ela não existe |
| 2 | E-mail confirmado | **Sim** — `email_confirmed_at` e `confirmed_at` preenchidos |
| 3 | Cadastro público desabilitado | **NÃO** — `disable_signup = false` (cadastro aberto) |
| 4 | Provedor Email habilitado | **Sim** — `external.email = true`; confirmação exigida (`mailer_autoconfirm = false`) |
| 5 | Usuários fictícios de teste | **Nenhum** — só a conta dedicada; 1 identidade, provedor `email` |
| 6 | Conta pronta para o login Fiscal | **Ainda não** — falta desabilitar o cadastro público |

## Detalhes da conta

- ID final: `ca0d9c12` (identificador interno; não é segredo)
- E-mail: mascarado (`co***@gmail.com`); o operador reconhece a conta
- `email_confirmed_at`: preenchido
- `confirmed_at`: preenchido
- Conta anônima: não
- SSO: não
- Banida: não
- Excluída: não
- Último login: nulo — a conta ainda não foi usada; isso não impede o login, mas ele não foi testado nesta etapa
- Identidades: 1, provedor `email`

## Configuração do Auth

- `disable_signup`: **false** — qualquer pessoa com a URL e a chave publicável pode criar conta. A RLS continua isolando dados por `owner_id`, mas o cadastro aberto contraria o requisito e expõe a página a contas não autorizadas.
- `mailer_autoconfirm`: false — confirmação de e-mail exigida; a conta já está confirmada.
- `external.email`: true — provedor Email habilitado.
- `external.phone`: false.
- `external.anonymous`: não habilitado.

## Conclusão

A única conta existente está com e-mail confirmado e o provedor Email está habilitado. Ela é a candidata a conta dedicada; o operador deve confirmar o e-mail mascarado `co***@gmail.com`. **A configuração ainda não está pronta** porque o cadastro público está aberto (`disable_signup = false`).

**Correção necessária (sem executar nesta etapa):** no painel do Supabase, em Authentication > Providers/Settings, desabilitar “Allow new users to sign up”. Depois disso, a conta estará pronta para a implementação do login Fiscal. Nenhum usuário deve ser criado ou excluído para isso.

## Limites

- Não criei, alterei ou excluí usuários.
- Não enviei e-mails.
- Não alterei policies, tabelas, configurações ou a página.
- Não usei `service_role`.
- Não testei login com senha; a senha não foi lida nem usada.
- Nenhuma alteração no Git; o relatório e a saída estão fora do repositório, em `evidencias/auth-audit-04dez2026/`.

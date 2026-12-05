# Testes de login — 04/12/2026

> **Atualização de 05/12/2026:** este relatório descreve a versão em que o login era opcional. A versão atual exige autenticação: a aplicação nasce em `#appContent hidden` e só é liberada depois de `auth.getUser()` validar a sessão. Os cenários novos estão em `testes/README.md` e no harness atualizado.

Ambiente: página servida localmente em `http://127.0.0.1:8765` (config real) e cópia sem `config.js` em `8767`; fluxos de Auth com um SDK Supabase simulado em `http://127.0.0.1:8766/login-tests/harness.html`. Nenhum login real, nenhuma senha do operador.

| # | Teste | Resultado |
|---|---|---|
| 1 | Página sem `config.js` | Abriu em modo local; badge "Modo local"; campos de login desabilitados; aviso "Login não configurado neste ambiente"; todo o formulário fiscal continuou visível. |
| 2 | Configuração correta | `window.supabase` e `window.FISCAL_CONFIG` presentes; chave com prefixo `sb_publishable`; formulário habilitado; sessão inicial nula; nenhum token no localStorage. |
| 3 | Envio por e-mail/senha | O SDK simulado registrou `signInWithPassword` com o e-mail; UI passou a "Conectado"; senha limpa; armazenamento local só com a chave fiscal, sem senha. |
| 4 | Credenciais inválidas | Mensagem "E-mail ou senha inválidos."; badge permaneceu "Modo local"; formulário reabilitado; nenhum dado local alterado. |
| 5 | Restauração de sessão | Após recarregar com sessão simulada, badge "Conectado", e-mail exibido e formulário oculto. |
| 6 | Logout | `signOut` chamado; badge voltou a "Modo local"; formulário visível; mensagem de sessão encerrada; dados locais preservados. |
| 7 | Dados locais | Rascunho `fiscal-robosinais-v1` permaneceu idêntico após login, logout, restauração e falhas de rede. |
| 8 | Cadastro | Nenhum botão/link de criar conta ou cadastro na seção de Auth; apenas "Entrar" e "Sair da conta". |
| 9 | Segredos | `config.js` contém apenas URL e chave `sb_publishable`; sem `sb_secret`, `service_role` como valor, `SUPABASE_DB_URL`, JWT ou senha. O bundle vendorizado é a biblioteca pública MIT, sem chave do projeto. |
| 10 | Escrita financeira remota | Nenhum `create_note`, `.from(`, `.rpc(` ou `fetch(` no código da página/Auth; o Auth só chama métodos de autenticação. |
| 11 | Tentativa dupla | Com atraso simulado, dois submits geraram **uma** chamada; botão ficou desabilitado e "Entrando…" durante a tentativa. |
| 12 | Falha ao verificar sessão | Badge "Modo local"; aviso de falha de conexão; formulário disponível; dados locais intactos. |
| 13 | Falha no logout | Sessão local encerrada (`scope: local`), aviso de que o servidor não confirmou; dados locais intactos. |

## Limite dos testes

Os fluxos 3–7, 11–13 usaram um SDK simulado para não usar credenciais reais. O teste 2 usou o SDK oficial vendorizado e a configuração real. **O login real com a senha do operador não foi executado**; fica para teste manual, conforme a autorização. A restauração real de sessão depende do comportamento oficial do SDK, que é o mesmo caminho `getSession` exercitado.

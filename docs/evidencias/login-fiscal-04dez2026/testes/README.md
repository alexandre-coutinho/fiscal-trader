# Teste de UI do login obrigatório (SDK simulado)

O harness usa uma cópia de `site-fiscal/auth.js` e um SDK Supabase simulado. Ele não usa conta nem senha reais e não faz chamadas ao Supabase.

## Execução manual

1. Sirva esta pasta em HTTP (ex.: `python -m http.server 8766`).
2. Abra `harness.html?scenario=<cenário>`.
3. O resultado aparece em `#testResult` e no título da página como `PASS <cenário>` ou `FAIL <cenário>`.

## Cenários

| Cenário | URL | Verificação |
|---|---|---|
| Visitante sem sessão | `?scenario=visitor` | Aplicação oculta; login visível; mensagem "Entre com sua conta..." |
| Credenciais inválidas | `?scenario=invalid` | Aplicação continua oculta; mensagem "E-mail ou senha inválidos." |
| Login válido | `?scenario=valid` | Aplicação aparece somente após `getUser()`; mensagem "Acesso autorizado." |
| Sessão persistida válida | `?scenario=persisted` | `getSession` + `getUser` liberam a aplicação após validação |
| Sessão expirada/inválida | `?scenario=expired` | `getUser` falha; aplicação permanece oculta |
| Falha de rede em `getSession` | `?scenario=geterr` | Aplicação oculta; mensagem de conexão; recarregar disponível |
| Falha de rede em `getUser` | `?scenario=usernetwork` | Aplicação oculta; mensagem de conexão; recarregar disponível |
| Falha de rede no login | `?scenario=netfail` | Aplicação oculta; mensagem de conexão |
| Configuração ausente | `?scenario=nocfg` | Aplicação oculta; login desabilitado; recarregar disponível |
| SDK ausente | `?scenario=nosdk` | Aplicação oculta; login desabilitado; recarregar disponível |
| Configuração inválida | `?scenario=invalidcfg` | Aplicação oculta; login desabilitado; recarregar disponível |
| Logout | `?scenario=logout` | Aplicação oculta imediatamente; mensagem "Sessão encerrada." |
| Falha no logout | `?scenario=logoutfail` | Logout local; aplicação oculta |
| Logout + recarregamento | `?scenario=logout_reload` | Após recarregar, aplicação continua oculta e login aparece |

## Execução automatizada (Chrome headless)

Com a pasta servida em `http://127.0.0.1:8766`:

```powershell
$chrome = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
& $chrome --headless=new --disable-gpu --virtual-time-budget=10000 `
  --dump-dom 'http://127.0.0.1:8766/harness.html?scenario=visitor' 2>&1 |
  Select-String '<title>'
```

Repita trocando `scenario`. O harness também verifica que a aplicação não aparece antes da conclusão de `getUser()`.

O rascunho fiscal de teste em `localStorage` (`fiscal-robosinais-v1`) é conferido pelo próprio harness e não contém dados reais.

# Teste de UI do login (SDK simulado)

1. Sirva esta pasta em HTTP (ex.: `python3 -m http.server 8766`).
2. Abra `harness.html`.
3. O mock permite: login válido, credenciais inválidas (`?bad=1`), sessão inicial (`localStorage.mock-session`), atraso (`?delay=1`), falha de `getSession` (`?geterr=1`) e falha de logout (`?badlogout=1`).

O harness grava um rascunho em `localStorage` e verifica que ele sobrevive a login, logout e falhas. É um teste de UI; não usa a conta real nem a senha do operador.

# Teste manual da ponte `consultarNotaPorClientId`

**Objetivo:** verificar, com uma sessão Supabase autenticada real, que a
consulta read-only de reconciliação funciona sem expor tokens e sem alterar
notas ou o sidecar.

**Escopo:** somente leitura. Não crie nota, não execute RPC de escrita e não
marque registros como sincronizados. O procedimento pode ser repetido sem
alterar dados.

## Pré-requisitos

1. Abrir a página do Fiscal autenticada no navegador.
2. Confirmar que o painel do Fiscal carregou e que `FiscalAuth.isAuthenticated()`
   é `true` no console do navegador.
3. Usar um `clientId` UUID sintético sem correspondência com nota real. O valor
   abaixo é apenas um exemplo; não use o `client_id` de uma nota existente:

   `00000000-0000-4000-8000-000000000001`

4. Não copiar tokens, cookies, headers, `localStorage` ou credenciais. O
   `expectedUserId` é obtido pela própria página com `FiscalAuth.getUserId()`.

## Comando

No console do navegador, com a página do Fiscal aberta:

```js
const userId = FiscalAuth.getUserId();
const resultado = await FiscalAuthV3.consultarNotaPorClientId({
  clientId: "00000000-0000-4000-8000-000000000001",
  expectedUserId: userId
});
console.log(resultado);
```

Não use `createNoteV3`, `FiscalAuth.createNote` ou qualquer chamada de escrita.

## Interpretação

| Resultado | Significado |
|---|---|
| `{ data: [], error: null }` | Sessão válida, consulta concluída e nenhuma nota com o `clientId` sintético. É o resultado esperado para este teste. |
| `{ data: null, error: { code: "CONSULTA_INDETERMINADA" } }` | Resposta ambígua/nula do servidor. Não tratar como inexistência; repetir a consulta e, se persistir, registrar o horário e o erro (sem tokens). |
| `{ data: null, error: { code: "PGRST301" } }` | Sessão ausente, expirada ou ainda não validada. Fazer login novamente e repetir. |
| `{ data: null, error: { code: "42501" } }` | `expectedUserId` divergente do usuário autenticado. Conferir `FiscalAuth.getUserId()`. |
| `{ data: null, error: { code: "CONSULTA_FALHOU" } }` | Falha de consulta (rede/permissão/schema). Registrar a mensagem exibida, sem tokens. |
| `{ data: null, error: { code: "AUTH_CONTEXT_CHANGED" } }` | A sessão mudou durante a consulta. Repetir após estabilizar o login. |

Uma lista com mais de uma linha é ambígua e deve ser tratada como
`duplicidade_ambiguidade` pelo módulo de reconciliação; não promover
automaticamente.

## O que o teste **não** faz

- Não cria nota, não executa RPC de escrita e não altera o Supabase.
- Não altera o sidecar local, o journal ou o estado `synced`.
- Não exige copiar token, cookie, header ou credencial.
- Não usa dados reais de nota; o UUID é sintético.

## Se precisar de ambiente isolado

O teste pode ser executado em uma sessão de homologação. Se a página estiver
apontando para dados reais, o UUID sintético continua sem correspondência e a
consulta é read-only. Para evitar qualquer dúvida, faça o teste em um navegador
com um perfil separado e não reutilize o `localStorage` da sessão principal.

## Execução real em 14/12/2026

O operador executou o comando read-only na página autenticada, usando o UUID sintético documentado. Resultado observado:

{ data: [], error: null }

**Veredito:** PASS. A sessão autenticada foi aceita e a consulta retornou zero linhas para o clientId sintético. Não houve chamada de RPC de escrita, criação de nota, alteração do sidecar ou transmissão. O undefined exibido após o resultado foi o retorno de console.log, não um erro da consulta.

# Contrato de testes C01–C23 — `fiscal.create_note_v3`

- **Versão:** 1.0
- **Etapa:** A2.57.6.17
- **Natureza:** especificação **nova** de testes, formalizada a partir das
  migrations 01–12 e do contrato SQL.
- **Aviso de origem:** a definição histórica original dos cenários C01–C23
  **não foi localizada** no repositório, no histórico Git local nem nos
  relatórios/evidências temporárias disponíveis. Este documento **não** recupera
  uma especificação anterior; ele formaliza a matriz proposta na A2.57.6.16 e
  corrige/expande sua camada de execução. Nenhum documento histórico ou
  migration foi alterado para sugerir que este contrato já existia.

## 1. Camadas de teste

As camadas são distintas e não se substituem:

| Camada | O que comprova | O que não comprova |
|---|---|---|
| SQL direto | PostgreSQL, constraints, funções, triggers, RLS e transações sob o role/claims usados | fronteira HTTP, JWT do GoTrue, mapeamento de status do PostgREST |
| HTTP/PostgREST | HTTP, JWT, role, RPC, status HTTP, retorno após commit/rollback | fluxo de login/refresh do GoTrue |
| Auth/GoTrue | signup/login/refresh/logout, emissão e aceitação do token | regras fiscais da RPC |
| Integrado local | GoTrue + PostgREST + PostgreSQL no clone | produção, Auth/RLS/RPC remotos ou frontend |

## 2. Regras gerais

- Dados exclusivamente sintéticos; emails de domínio `.invalid`.
- Nenhum cenário pode usar `service_role` como identidade do usuário testado.
- `owner_id` é sempre derivado de `auth.uid()`; nunca é parâmetro.
- `23505` não é tratado automaticamente como replay: a constraint de origem
  deve ser identificada. `P0001` não vira sucesso nem `pending`.
- PASS exige verificação do estado persistido (notas, trades, componentes e
  linhagem), não apenas do status HTTP/SQLSTATE.
- Falha de chamada exige ausência de gravação parcial.
- Testes SQL diretos e HTTP/PostgREST devem declarar a camada efetivamente
  exercitada.

## 3. Matriz C01–C23

| Código | Finalidade | Camada mínima | Entrada sintética | Esperado | SQLSTATE / status | Evidência de PASS |
|---|---|---|---|---|---|---|
| C01 | criação raiz v3 válida | HTTP/PostgREST + Auth/GoTrue | owner G, broker/conta G, 1 linha `PETR4`, `acoes_a_vista`/`a_vista`, origem `manual`, 1 custo ou vazio | `created`, versão 1, 1 nota, 1 trade | 200 | resposta com `id`, `line_ids`, `content_sha256`; contagens G `(1,1,0)` |
| C02 | replay idêntico | HTTP/PostgREST + Auth | mesmo `client_id`, conteúdo e origem de C01 | `replayed`, mesma nota | 200 | sem nova nota/trade; contagens inalteradas |
| C03 | dedupe por conteúdo com `client_id` novo | HTTP/PostgREST + Auth | mesmo conteúdo de C01, novo `client_id` | `replayed`, sem duplicar | 200 | contagens inalteradas |
| C04 | mesmo `client_id`, conteúdo diferente | HTTP/PostgREST + Auth | `client_id` de C01, conteúdo alterado | conflito | `P0001` / 400 | nenhuma escrita; contagens inalteradas |
| C05 | modo/mercado fora do contrato | HTTP/PostgREST + Auth | `mode=day_trade_futuros` | rejeição do wrapper | `23514` / 400 | nenhuma escrita |
| C06 | categoria de instrumento inválida | HTTP/PostgREST + Auth | `WINZ26` com categoria `futuro_indice` | rejeição do wrapper | `23514` / 400 | nenhuma escrita |
| C07 | origem não manual | HTTP/PostgREST + Auth | `source=pdf_import`, `source_import_id` | rejeição do wrapper | `23514` / 400 | nenhuma escrita |
| C08 | bruto diferente de compras+vendas | HTTP/PostgREST + Auth | `gross=100`, `total_sales=90` | rejeição do wrapper | `23514` / 400 | nenhuma escrita |
| C09 | limite de 1.000 componentes | HTTP/PostgREST + Auth | 1.001 custos sintéticos | rejeição do wrapper | `23514` / 400 | nenhuma escrita |
| C10 | correção legítima e linhagem | HTTP/PostgREST + Auth | novo `client_id`, mesmo cabeçalho, conteúdo alterado, `supersedes_id` da raiz, `correction_reason` | versão 2; raiz `substituida`; linhagem da raiz | 200 | v1 `substituida`, v2 `lancada`, `note_lineage_id` = raiz |
| C11 | correção sem motivo | HTTP/PostgREST + Auth | `supersedes_id` vigente, `correction_reason` nulo/vazio | rejeição | `22023` / 400 | nenhuma nova versão |
| C12 | `supersedes_id` inexistente | HTTP/PostgREST + Auth | UUID aleatório não existente | rejeição de autorização | `42501` / 403 | nenhuma escrita |
| C13 | correção de nota de outro owner | HTTP/PostgREST + Auth | owner H com `supersedes_id` de G | rejeição | `42501` / 403 | G e H inalterados |
| C14 | duas criações idênticas concorrentes | HTTP/PostgREST concorrente + Auth | duas requisições independentes, mesma identidade | 1 `created` + 1 `replayed`; 1 nota | 200/200 | contagem +1; nenhuma duplicação |
| C15 | duas correções concorrentes da mesma versão | HTTP/PostgREST concorrente + Auth | duas sessões HTTP, `supersedes_id` comum, conteúdos diferentes | 1 vencedora; 1 conflito; linhagem única | 200 + `P0001`/400 | uma única v2; raiz `substituida`; mesma linhagem |
| C16 | constraint deferred e rollback no commit | HTTP/PostgREST + objeto de teste no clone | resposta que passa na RPC e dispara constraint trigger deferida criada só no clone e removida depois | erro HTTP; nenhuma nota/trade/componente | `P0001` / 400 ou 500 | contagens 0 para o `client_id`; objeto de teste removido; SQLSTATE correto |
| C17 | `client_line_id` reutilizado | HTTP/PostgREST + Auth | linha com UUID já usado por outro trade do mesmo owner | `23505`, sem escrita | `23505` / 409 | nenhuma nota nova |
| C18 | `P0001` de conflito não vira replay | HTTP/PostgREST + Auth | mesmo `client_id`, conteúdo diferente | conflito | `P0001` / 400 | nenhuma escrita |
| C19 | erro SQL inesperado não vira sucesso | HTTP/PostgREST + Auth | `account_id` com formato inválido | erro de conversão, sem escrita | `22P02` / 400 | nenhuma escrita |
| C20 | RLS de leitura/isolamento entre owners | HTTP/PostgREST + Auth/GoTrue e SQL | JWT real de G e H; notas/trades de G | H vê 0; G vê os próprios; H não altera componentes de G | 200 / 0 linhas ou 401/403 | consultas por owner e por `client_id`; H não altera G |
| C21 | grants, `SECURITY DEFINER` e anon | SQL/catálogo + HTTP/PostgREST | catálogo local; chamada sem JWT | wrapper `authenticated` sim; impl/legado/INSERT/UPDATE diretos não; anon negado | catálogo booleano; 401/403 | ACLs e `prosecdef`; resposta anon |
| C22 | leitura após correção/replay | HTTP/PostgREST + Auth/GoTrue e SQL | consulta por `client_id` e owner | raiz v1 `substituida` + correção v2 `lancada` com linhagem | 200 | campos `client_id`, `status`, `version`, `note_lineage_id`, hashes; bridge read-only quando existir/for exercitável |
| C23 | ausência de efeitos parciais | HTTP/PostgREST + SQL | clientes das chamadas C05/C06/C08/C16/C17B/C19 | nenhuma nota/trade/componente residual | consulta 0 linhas | contagens por `client_id`/`note_number`; estado do clone |

## 4. Observações da implementação de teste

- C16 na A2.57.6.16 foi validado por SQL direto. Na A2.57.6.17 foi repetido pela
  fronteira HTTP/PostgREST usando uma constraint trigger temporária,
  `DEFERRABLE INITIALLY DEFERRED`, criada exclusivamente no clone para o
  `note_number` sintético `C16HTTP` e removida ao final. A resposta HTTP foi
  erro `P0001` e as contagens de notas/trades foram zero.
- A bridge read-only do frontend (`FiscalAuthV3.consultarNotaPorClientId`, em
  `site-fiscal/auth.js`) existe, mas não foi exercitada integrada a este clone
  sem executar o frontend/autenticação de navegador. C22 usa SQL/PostgREST; a
  validação da bridge permanece pendência de etapa própria, sem alterar
  `site-fiscal/index.html`.
- C14/C15 devem ser repetidos com barreira determinística nas sessões cliente,
  além de execução concorrente simples.
- A versão PostgreSQL de referência é 17.12; a imagem local `postgres:17` usada
  na A2.57.6.17 é 17.12. A versão 17.6 da etapa anterior não é equivalente
  declarada.

## 5. Fora de escopo

Este contrato não autoriza produção, Supabase remoto, RPC remoto, service_role,
dados reais, sincronização, alteração de frontend, migrations novas, commit,
push ou deploy.

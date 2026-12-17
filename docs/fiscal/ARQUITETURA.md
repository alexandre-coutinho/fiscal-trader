# Módulo fiscal DayTrade-SwingTrade — arquitetura

**Status:** proposta técnica da Unidade 1, aprovada apenas no que a missão de 20/11/2026 e a D-072 já fixam. Itens marcados **[decisão do operador]** ainda dependem de escolha.
**Base:** missão do operador de 20/11/2026; D-072.
**Componente:** independente do motor de sinais. Não recebe dados de mercado, não conversa com corretora, não executa ordens.

## 1. Decisões estruturantes

1. **Banco próprio.** Projeto Supabase novo, organização `alexandre-coutinho`, região `sa-east-1`, plano Free. Nenhuma tabela, schema, role ou bucket é criado no projeto do LolaControle, e nada do LolaControle é lido ou copiado.
2. **Aplicação separada.** O módulo tem identidade, telas e ciclo de deploy próprios. Não compartilha sessão, banco nem credenciais com o ERP comercial.
3. **Segredo só no backend.** O navegador recebe apenas a chave publicável (`anon`), que não é segredo. `service_role` nunca sai do servidor.
4. **Motor determinístico.** Apuração, compensação, imposto e DARF são calculados por código versionado e testado. Modelo de IA não calcula valor fiscal.
5. **Saldo é derivado.** Crédito não tem "saldo final editável": tem movimentos append-only e um saldo calculado. Correção é novo movimento com motivo, nunca alteração do passado.
6. **Homologação é estado, não texto.** Uma apuração só é `homologada` quando dados, regras e testes estiverem completos; o banco guarda o estado, a aplicação o verifica.

## 2. Componentes

```
Navegador (operador autenticado)
        │  HTTPS, JWT de sessão
        ▼
Aplicação web  ──────────────►  Supabase Auth
   │  (chave publicável)              │
   │  chamadas com JWT                │
   ▼                                  ▼
PostgREST / API do backend ────► PostgreSQL (schema fiscal)
   │                                  │
   │  URLs assinadas                  ├── Storage privado (documentos)
   ▼                                  │
Backup criptografado independente ◄───┘
```

- **Aplicação web:** interface responsiva, prioridade desktop e celular. Login, painel, operações, documentos, apuração, DARF, declaração anual e histórico.
- **Backend:** regras que não podem viver no navegador — cálculo fiscal, geração de DARF, relatórios, importação, alertas de capacidade, backup. Recebe o JWT do operador; não usa `service_role` no fluxo comum.
- **PostgreSQL:** schema `fiscal`, com RLS em todas as tabelas e histórico append-only.
- **Storage:** bucket privado `fiscal-documents`, sem URL pública, acesso por URL assinada de curta duração.
- **Backup:** exportação criptografada fora do Supabase, com teste de restauração documentado. Executado em 22/11/2026: pacote local e cópia manual no Google Drive. Periodicidade, retenção e exclusão automática são **[decisão do operador]**. Ver `docs/fiscal/BACKUP_RESTAURACAO.md`.

## 3. Ambientes

| Ambiente | Banco | Uso | Situação |
|---|---|---|---|
| Local | sem Supabase; domínio em Python + persistência local | desenvolvimento e testes | disponível hoje, sem PostgreSQL |
| Homologação | projeto Supabase `nvdijjpgbuzacnnjqxbo` | migrations, RLS, carga fictícia | migrations 01-11 aplicadas; Migration 08 em 09/12/2026 (A2.19R); 09/10 no ledger; 11 aplicada na A2.57.5.3; 12 local/testada no clone, não aplicada; ver `APLICACAO_HOMOLOGACAO.md` e `BANCO.md` |
| Produção | projeto Supabase do módulo | dados reais do operador | depende de homologação e autorização |

Enquanto não houver projeto remoto, o desenvolvimento roda localmente com o motor determinístico e um repositório local. O adaptador PostgreSQL será escrito e testado quando existir ambiente; não se declara homologado antes disso.

## 4. Modelo de dados

Schema `fiscal`. As tabelas de dados do operador possuem `owner_id`, RLS habilitada e nenhuma política para `anon`; onde aplicável, `owner_id` usa `default auth.uid()`. Em `risk_state`, a RPC obtém o proprietário diretamente da sessão autenticada. São **32 tabelas de negócio**: 5 de referência e 27 de dados do operador, incluindo `notes` e `risk_state`; o runner mantém ainda a tabela técnica `schema_migrations`.

### 4.1 Referência (leitura para autenticados, escrita só por migration)

| Tabela | Conteúdo |
|---|---|
| `asset_categories` | `acao`, `fii`, `etf`, `bdr`, `opcao`, `futuro_indice`, `futuro_dolar`, `outro` |
| `markets` | `a_vista`, `fracionario`, `opcoes`, `futuro`, `termo` |
| `instruments` | ticker e categoria; sem preço, sem posição |
| `tax_rules` | regra versionada: código, versão, vigência, fonte, data de consulta, `payload` |

`tax_rules` é a única forma de introduzir alíquota, limite de isenção, prazo, código de receita ou regra de compensação. Cada linha tem `source_name`, `source_url`, `consulted_on`, `valid_from` e `valid_to`. Regra sem fonte não entra.

### 4.2 Cadastro do operador

| Tabela | Conteúdo |
|---|---|
| `settings` | fuso, nome de exibição, preferências |
| `brokers` | corretora |
| `accounts` | conta por corretora, com rótulo; sem número completo de conta |

### 4.3 Operações e posição

| Tabela | Conteúdo |
|---|---|
| `trades` | execução real: ativo, lado, data/hora, quantidade, preço, bruto, custos, IRRF, modalidade, documento de origem, identificação da execução |
| `corporate_actions` | split, grupamento, bonificação, dividendo, JCP |
| `position_adjustments` | transferência, ajuste de quantidade ou de custo, com motivo e documento; pernas de transferência têm `transfer_id`, `leg_role` e `cost_status` |
| `notes` | nota de corretagem digitada, conteúdo validado, hash de conteúdo/componentes, versão, linhagem e vínculo transacional com as operações (`trades`) |
| `position_groups` | campanha operacional Swing: conta, instrumento, mercado, lote, estratégia, ciclo de vida; não guarda quantidade, custo ou saldo |
| `custody_transfers` | transferência de custódia: origem, destino, quantidade, custo transportado, referência de tarifa e status |

Regras:

- `trades` representa **execução efetivamente realizada**. Preço de sinal não é preço de execução.
- Execução parcial é uma linha; a ordem não é armazenada como se fosse execução.
- `modality` é o valor legado/original (`comum` ou `day_trade`, ou nulo); `tax_modality` é a classificação fiscal corrente (`comum`, `day_trade` ou `nao_classificado`). A v2 continua usando `modality`; a v3 usa `tax_modality`.
- Na v3, `components_sha256` representa o estado persistido de custos/IRRF/documentos/grupos/transferências/rateios, validado por triggers adiáveis; `components_payload_sha256` é o fingerprint do payload para replay. `parent_key` é resolvido antes do INSERT. A RPC v3 é `SECURITY DEFINER` com `search_path=''` e escrita de componentes reservada a ela. A partir da A2.54, os triggers de componente apenas enfileiram `(transaction_id, note_id)` em `fiscal_internal.v3_hash_pending`; a validação integral ocorre uma vez por nota no commit, eliminando as `3N+2` reconstruções repetidas. Os índices por `note_id` em `note_irrf`, `note_cost_allocations`, `position_groups` e `note_irrf_groups` mantêm a validação multi-nota aproximadamente linear; o INSERT da RPC ainda é superlinear (P3, fora do P2-01). O limite operacional da primeira versão é `MAX_COMPONENTES_POR_NOTA = 1000` (soma de todos os componentes do hash, não operações nem apenas custos); a A2.57.3 implementou esse total no caminho de gravação da RPC e no estado persistido.
- A linhagem de notas é canônica em todos os caminhos: nota sem `supersedes_id` recebe o próprio `id`; toda substituta herda o `note_lineage_id` da raiz da cadeia. `note_lineage_id` é `NOT NULL`, uma raiz não pode reutilizar a linhagem de outra e cabeçalho/coluna precisam coincidir. O backfill da Migration 09 valida autorreferência, ciclos, referências, ramificações, versões e linhagens preexistentes antes de atualizar, preservando `updated_at` e auditoria.
- Notas com `account_id NULL` são legado explícito: continuam atualizáveis em `irrf_section_status`, não recebem conta automática e não podem ser contornadas por uma nota nova com conta preenchida e demais campos de identidade iguais. Contas explicitamente distintas do mesmo proprietário continuam permitidas.
- `taxable_trades` representa apenas a versão vigente de cada cadeia e exclui notas substituídas ou com sucessora. UPDATE de trade não pode reescrever linhagem, supersessão ou autoria de revisão; a correção é uma nova versão.
- `execution_ref` unique por conta e proprietário evita importar o mesmo negócio duas vezes.
- Posição e preço médio são **calculados** a partir de trades, eventos corporativos e ajustes; não há campo de posição editável.

### 4.4 Documentos e importação

| Tabela | Conteúdo |
|---|---|
| `documents` | arquivo, tipo, período, `sha256`, tamanho, status, caminho no Storage |
| `document_imports` | execução do parser: versão, configuração, status, linhas lidas/aceitas/rejeitadas, relatório; tentativas append-only |
| `import_rows` | linha extraída, normalizada, com status de revisão manual; linha aceita é imutável |
| `note_documents` | vínculo N:N entre nota e documento, com papel `original`, `retificador` ou `complementar` e importação de origem do vínculo |
| `note_cost_items` | item de custo documental: folha, subtotal ou não classificado; valor original, leitura e classificações financeira/fiscal independentes |
| `note_cost_item_reviews` | revisão append-only das classificações de custo, com origem, responsável, justificativa e referências |
| `note_cost_allocations` | rateio manual por finalidade `finance` ou `fiscal`, com soma controlada e rastreabilidade |
| `note_irrf` | ocorrência documental de IRRF, valores nullable, estado de leitura, tratamento do líquido e vínculo opcional com operação |
| `note_irrf_groups` | agrupamento lógico de ocorrências de IRRF da mesma nota, confirmado por revisão humana |

Fluxo obrigatório: arquivo → hash e detecção de duplicidade → parser → linhas em área de revisão → conferência do operador → confirmação → `trades`. Parser sem erro não confirma dado. Duplicidade é recusada por `sha256` e por `execution_ref`.

### 4.5 Créditos históricos — núcleo da Unidade 3

| Tabela | Conteúdo |
|---|---|
| `credit_lots` | um crédito e sua origem: tipo (`prejuizo`/`irrf`), modalidade, mercado, categoria, ano e mês de origem, valor original, documento, status, divergência |
| `credit_movements` | inclusão, ajuste, utilização e estorno; `delta` assinado, data, competência, motivo, documento, autor |
| `credit_balances` (view) | saldo por crédito, calculado da soma dos movimentos |

Invariantes:

- `credit_movements` é append-only: `UPDATE` e `DELETE` são bloqueados por trigger.
- O saldo de um crédito é `sum(delta)`; não existe coluna de saldo final editável.
- `utilizacao` é negativa e nunca ultrapassa o saldo disponível; a verificação é feita em transação.
- Prejuízo e IRRF são tipos distintos e não se misturam.
- Crédito nasce `pendente_conciliacao`; só vira `homologado` com evidência registrada.
- `requires_analysis = true` bloqueia compensação até análise de compatibilidade entre mercado/categoria.
- Estorno de utilização é movimento novo, com referência ao movimento estornado.

### 4.5.1 Saldos consolidados de abertura e conferências mensais

| Tabela | Conteúdo |
|---|---|
| `opening_balances` | saldo fiscal consolidado de abertura por modalidade (`day_trade` ou `comum`), com data-base, exercício, origem IRPF, evidências, observações e homologação preservadas; não é lote individualizado por ativo |
| `monthly_conferences` | checklist mensal de conferência (`pendente`, `conferido` ou `sem_operacoes`), separado da apuração tributária em `monthly_assessments` |

Os saldos consolidados não são inseridos em `credit_lots`, pois não há categoria de ativo ou mercado individual a atribuir. O estado `homologado` exige evidência textual e o registro da confirmação de independência já existente na homologação. A trilha local de atividade permanece preservada no backup enquanto não houver migração própria. A conferência `sem_operacoes` é um estado de checklist e não gera uma apuração fiscal; competência sem registro permanece pendente por ausência.
### 4.6 Apuração, DARF e declaração

| Tabela | Conteúdo |
|---|---|
| `monthly_assessments` | competência, modalidade, categoria/mercado, resultado, despesas, prejuízo e IRRF usados, base, alíquota, imposto, pago, saldo transportado, status, versão de regra e hash das entradas |
| `darfs` | competência, código de receita, principal, multa, juros, total, vencimento, status, pagamento e comprovante |
| `annual_statements` | ano-calendário, demonstrativos gerados, status e documento |

Regras:

- Categorias permanecem separadas até a regra aplicável permitir encontro.
- `monthly_assessments.inputs_hash` identifica a versão dos dados que produziu o número; mudar entrada muda o hash.
- `status = homologada` exige regra vigente com fonte, dados completos e suíte aprovada.
- DARF gerado não é DARF pago: `pago` exige data e comprovante.
- Relatório anual é derivado das apurações, nunca digitado.

### 4.7 Gerenciamento de Risco

| Tabela | Conteúdo |
|---|---|
| `risk_state` | estado operacional agregado do Risco por proprietário: saldo de caixa, posições de controle, movimentos, parâmetros e configuração do painel semanal; uma linha por usuário, com revisão monotônica |

- `risk_state` não substitui nem duplica `trades`: as posições do Risco são controles operacionais e as execuções fiscais permanecem no livro de operações.
- O painel semanal lê `notes` diretamente no Supabase, sob RLS, e considera somente a última versão válida de cada linhagem. Notas substituídas não entram na soma; linhagem inconsistente bloqueia o cálculo.
- Quando `painel_semanal` está ausente, o demonstrativo assume a base própria de R$ 2.000,16 em `2026-W49` (primeira semana exibida `2026-W49`), sem alterar o saldo inicial da corretora, e persiste o padrão pela mesma RPC com revisão otimista. Configurações existentes nunca são sobrescritas. A tabela exibe as semanas ISO da primeira semana selecionada até a semana atual (com teto de segurança de 520 passos, cerca de dez anos), em ordem cronológica, transportando o saldo entre anos e eventuais semanas 53; semanas sem movimento são indicadas por `—`. A rolagem é horizontal e a coluna “Movimento” permanece fixa.
- O saldo disponível é composto em centavos por `saldo inicial da corretora + resultado líquido Day Trade/Futuros + movimentações de caixa Swing (compras, vendas, depósitos, retiradas e taxas) + valor de mercado das posições Swing`. O resultado Swing das notas não é somado novamente porque compras e vendas Swing já impactam caixa e posições. Sem saldo inicial da corretora configurado, ou com dados ausentes/inconsistentes, o saldo disponível e o risco agregado ficam bloqueados (`n/c`); a base do demonstrativo semanal não substitui o saldo inicial da corretora.
- A gravação usa a RPC `save_risk_state_v1`, `SECURITY INVOKER` e comparação atômica de revisão. Conflito entre abas é recusado, sem sobrescrita silenciosa.
- O estado do Risco não tem fallback persistente em `localStorage`. A sessão Auth usa `sessionStorage`; dados legados do Risco só são lidos para backup e migração confirmada.

### 4.8 Auditoria e capacidade

| Tabela | Conteúdo |
|---|---|
| `audit_log` | quem, quando, ação, entidade, situação antes/depois e nomes dos campos alterados; append-only, sem conteúdo fiscal |
| `capacity_checks` | data/hora, banco, storage, egress, limites oficiais, percentual e nível de alerta |

## 5. Segurança

| Controle | Implementação |
|---|---|
| Autenticação | Supabase Auth, sem cadastro público; usuário criado pelo operador |
| Autorização | RLS habilitada em todas as tabelas; política por `auth.uid()`; append-only bloqueia mutação por trigger |
| Exposição | schema `fiscal` exposto apenas a `authenticated` no PostgREST; `anon` sem `usage` e sem política |
| Backend | JWT do operador; `service_role` só em tarefa administrativa de servidor, nunca no navegador |
| Storage | bucket privado, caminho `owner_id/...`, política por pasta, URL assinada curta |
| Documentos no Git | proibidos; `data/` fora do índice e teste de guarda |
| Segredos | ambiente do servidor; nenhum no repositório, nenhum em log |
| Logs e auditoria | sem conteúdo fiscal: `audit_log` guarda identificadores, situação e nomes dos campos alterados, nunca valores, documentos ou observações |
| Backup | exportação criptografada, checksum e teste de restauração |
| Cálculo | determinístico, versionado, reproduzível por `inputs_hash` |

### 5.1 Política de RLS por classe de tabela

| Classe | SELECT | INSERT | UPDATE | DELETE |
|---|---|---|---|---|
| Dados do operador | dono | dono, `with check` | dono | sem política |
| Append-only (`credit_movements`, `audit_log`) | dono | dono | trigger recusa | trigger recusa |
| Referência (`instruments`, `tax_rules`, categorias) | autenticado | sem política | sem política | sem política |
| Área de revisão (`import_rows`) | dono | dono | dono | dono |
| Capacidade | autenticado | sem política | sem política | sem política |

Exclusão de dado fiscal não é operação de interface: correção é movimento, estado ou documento substituto. A única exclusão permitida é a de linha de revisão ainda não confirmada.

### 5.2 Contrato v3, sidecar e journal (A2.57.3)

A Migration 11 é a fonte server-side das invariantes do contrato v3 remoto. Ela não substitui a RLS nem o adaptador: acrescenta triggers, constraints e um wrapper de RPC que recusam o estado inválido antes e depois da gravação. O limite de 1.000 componentes, a soma exata de custos em centavos, o mercado à vista, a origem manual, o bruto positivo e o IRRF `separado` são verificados na RPC e no estado persistido da nota. A fila `fiscal_internal.v3_hash_pending` da A2.54 continua sendo a única validação adiada por nota. A Migration 11 foi aplicada em produção na A2.57.5.3; a Migration 12, que revoga as escritas legadas de `authenticated`, permanece local e testada somente no clone.

No navegador, o sidecar `fiscal-remoto-v1:<owner>` usa IndexedDB e mantém um registro por nota com `local_id`, `client_id`, `remote_id`, hashes, contagens das sete coleções, estado, envelope exato e journal append-only. Os estados são `local`, `pending`, `synced`, `conflict`, `indeterminate` e `error`. O envelope é congelado em `pending`/`indeterminate`; retry usa o mesmo `client_id` e o mesmo envelope. `synced` não volta automaticamente a `local`; correção cria nova versão com a mesma linhagem. O journal é confirmado na mesma transação IndexedDB antes de qualquer chamada RPC futura.

A reconciliação é uma ponte read-only por `client_id`, injetada e sem token; ela só promove a `synced` quando owner, `client_id`, hashes, versão/status e identificadores remotos conferem. Divergência vira `conflict`, nunca sucesso por aproximação. O backup manual da página exporta Fiscal + Risco + sidecar, incluindo journal e envelopes pendentes/indeterminados; a restauração exige estratégia explícita (`substituir` ou `merge`) e preserva o sidecar atual quando um backup legado não o contém. O dry-run é uma função pura, sem fetch/RPC/storage, que classifica cada nota antes de uma etapa futura de sincronização. Não há sincronização real nesta fase.

## 6. Limites gratuitos e alertas de capacidade

Números oficiais consultados em 20/11/2026 na página de preços do Supabase (plano Free):

| Recurso | Limite Free | Alerta 70% | Alerta 85% | Alerta 95% |
|---|---|---|---|---|
| Banco | 500 MB | 350 MB | 425 MB | 475 MB |
| Storage | 1 GB | 700 MB | 850 MB | 950 MB |
| Egress | 5 GB/mês | 3,5 GB | 4,25 GB | 4,75 GB |
| Egress em cache | 5 GB/mês | 3,5 GB | 4,25 GB | 4,75 GB |
| Upload máximo por arquivo | 50 MB | — | — | — |

Outras condições do plano: até 2 projetos ativos; projeto pausado após 1 semana sem atividade; backups automáticos não incluídos. O backup independente é obrigatório, não opcional.

Os limites são **versionados em configuração** e a tabela `capacity_checks` guarda a medição. Se o Supabase mudar os valores, muda a configuração e o histórico permanece.

## 7. Interface prevista

| Tela | Conteúdo |
|---|---|
| Entrada | login privado, sem cadastro |
| Painel | resultado do ano e do mês, imposto estimado, prejuízo por modalidade, IRRF, DARFs, conciliação, alertas |
| Operações | lista com filtros, inclusão manual e importação |
| Documentos | envio, conferência, duplicidade, vínculo com operação |
| Créditos | origem, movimentos, saldo, status, divergências |
| Apuração | mês, categoria, memória de cálculo, versão de regra |
| DARFs | geração, vencimento, pagamento, comprovante |
| Declaração anual | demonstrativos e exportação |
| Histórico | alterações e auditoria |

Sem página pública, sem indexação, sem compartilhamento aberto. Identidade visual própria `DayTrade-SwingTrade`.

## 8. Tecnologia proposta

| Camada | Proposta | Situação |
|---|---|---|
| Frontend | TypeScript com Next.js (App Router) e Supabase JS | **[decisão do operador]** |
| Backend | rotas de servidor do próprio Next.js, ou FastAPI em Python | **[decisão do operador]** |
| Banco | PostgreSQL no Supabase, schema `fiscal` | aprovado pela missão |
| Storage | Supabase Storage privado | aprovado pela missão |
| Testes | pytest para o motor; testes de RLS contra Postgres quando houver ambiente | definido |
| Deploy | procedimento documentado, não executado | aprovado pela missão |

Enquanto a stack não for decidida, o motor fiscal é escrito em Python puro, sem dependência de framework, para poder ser usado por qualquer backend.

## 9. Plano das unidades

| Unidade | Entrega | Critério de aceite |
|---|---|---|
| 1 | Auditoria, arquitetura, modelo de dados, plano | Documentos revisados; decisão registrada |
| 2 | Schema, migrations, RLS, Storage, documentação de conexão, validação estática | Toda tabela com RLS e política; bucket privado; nenhum segredo; nenhum teste não executado declarado como executado |
| 3 | Créditos históricos: importação, movimentos, conciliação, divergências | **Entregue em 20/11/2026**: saldo reconstruível, valores pendentes, divergência preservada, testes com os valores da missão |
| 4 | Operações, posição, custo médio, conciliação documental | Execução parcial, compra e venda, evento corporativo; sem posição editável |
| 5 | Motor fiscal, regras versionadas, apuração, compensação, DARF | Regra com fonte e vigência; categorias separadas; DARF pago só com comprovante |
| 6 | Declaração anual | Demonstrativos conciliáveis com o programa da Receita |
| 4A | Auth, Data API e RLS por HTTP | **Concluída em 22/11/2026**: duas contas, JWT real, `anon` recusado, ledger negado |
| 7 | Segurança e homologação | RLS testada em banco real, backup restaurado, dados fictícios, revisão independente |

## 10. Pendências de decisão do operador

1. Stack da aplicação web e do backend (Next.js, FastAPI ou outra).
2. Método de autenticação e política de sessão.
3. Periodicidade, retenção e exclusão automática dos backups; o destino local e a cópia manual no Drive já existem.
4. ~~Autorização para criar o projeto Supabase de homologação e executar migrations~~ - concedida em 21/11/2026; migrations 01-11 aplicadas (08 em 09/12/2026, A2.19R; 09/10 no ledger; 11 na A2.57.5.3). A Migration 12 permanece local/testada no clone e não aplicada.
5. Manutenção do projeto Free ativo, considerando a pausa após uma semana sem uso.
6. Destino do legado `fiscal.py`: manter como está ou aposentar quando o módulo novo entrar em operação.


### 4.5.2 Integração atual da interface

A tela principal lê `opening_balances` e `monthly_conferences` do Supabase sob o owner autenticado. Os resultados remotos substituem os valores locais dessas duas áreas em memória. Ausência de sessão, erro de rede, resposta inválida ou conflito de revisão bloqueiam a apuração que depende desses dados; não há fallback silencioso para a cópia local.

As gravações de conferências e dos saldos usam a API restrita `FiscalAuthDados`. Atualizações conferem simultaneamente `id`, `owner_id` e `updated_at`, retornando conflito quando outra sessão já modificou a linha. Não há operação de exclusão nas tabelas novas. A restauração de backup pode atualizar os demais dados locais, mas mantém os saldos e conferências do Supabase como fonte de verdade. Exportação e restauração ficam bloqueadas enquanto a leitura remota não estiver confirmada.

**Limite desta etapa:** o estado usado para notas, lotes, compensação e auditoria local ainda é mantido no `localStorage` com chave por owner. Após a leitura confirmada dos saldos e conferências, as notas e operações já cadastradas no Supabase são lidas em modo restrito e reconciliadas com as notas locais sem apagar nem sobrescrever dados locais. A aplicação permanece híbrida para o restante do estado de cálculo. As chaves locais e o backup original permanecem preservados, sem limpeza automática.

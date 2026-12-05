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
| Homologação | projeto Supabase `nvdijjpgbuzacnnjqxbo` | migrations, RLS, carga fictícia | migrations aplicadas em 21/11/2026; ver `APLICACAO_HOMOLOGACAO.md` |
| Produção | projeto Supabase do módulo | dados reais do operador | depende de homologação e autorização |

Enquanto não houver projeto remoto, o desenvolvimento roda localmente com o motor determinístico e um repositório local. O adaptador PostgreSQL será escrito e testado quando existir ambiente; não se declara homologado antes disso.

## 4. Modelo de dados

Schema `fiscal`. Todas as tabelas de dados do operador têm `owner_id uuid not null default auth.uid()`, RLS habilitada e nenhuma política para `anon`. São **21 tabelas de negócio**: 5 de referência e 16 de dados do operador, incluindo `notes`; o runner mantém ainda a tabela técnica `schema_migrations`.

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
| `position_adjustments` | transferência, ajuste de quantidade ou de custo, com motivo e documento |
| `notes` | nota de corretagem digitada, conteúdo validado, hash, versão e vínculo transacional com as operações (`trades`) |

Regras:

- `trades` representa **execução efetivamente realizada**. Preço de sinal não é preço de execução.
- Execução parcial é uma linha; a ordem não é armazenada como se fosse execução.
- `modality` é `comum` ou `day_trade`, declarada na importação e conferida pelo motor.
- `execution_ref` unique por conta e proprietário evita importar o mesmo negócio duas vezes.
- Posição e preço médio são **calculados** a partir de trades, eventos corporativos e ajustes; não há campo de posição editável.

### 4.4 Documentos e importação

| Tabela | Conteúdo |
|---|---|
| `documents` | arquivo, tipo, período, `sha256`, tamanho, status, caminho no Storage |
| `document_imports` | execução do parser: versão, status, linhas lidas/aceitas/rejeitadas, relatório |
| `import_rows` | linha extraída, normalizada, com status de revisão manual |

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

### 4.7 Auditoria e capacidade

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
4. ~~Autorização para criar o projeto Supabase de homologação e executar migrations~~ — concedida em 21/11/2026; migrations 01–05 aplicadas.
5. Manutenção do projeto Free ativo, considerando a pausa após uma semana sem uso.
6. Destino do legado `fiscal.py`: manter como está ou aposentar quando o módulo novo entrar em operação.

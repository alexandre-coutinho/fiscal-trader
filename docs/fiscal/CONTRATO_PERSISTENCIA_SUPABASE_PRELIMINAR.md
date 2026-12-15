# Contrato preliminar de persistencia — Fiscal Trader

**Status:** proposta local para revisao; nao implementada.  
**Data:** 15/12/2026.  
**Escopo autorizado:** contrato e rascunho SQL locais. Nenhuma alteracao remota, no frontend publicado, commit ou push.

## 1. Estado confirmado no repositorio

- A persistencia Fiscal publicada continua em `localStorage`, isolada pela chave `fiscal-robosinais-v1:<owner_id>`.
- O modulo Risco da pagina independente usa `fiscal-risco-v1` sem owner na chave. O codigo local de backup integrado procura `fiscal-risco-v1:<owner_id>`. Essa divergencia precisa ser resolvida antes de qualquer migracao ou leitura/escrita remota.
- O Risco hoje persiste `saldo_caixa`, `percentual_limite`, `posicoes` e `movimentos`. As posicoes aceitam somente `swing_trade`; as operacoes de compra/venda tambem bloqueiam modalidades diferentes de Swing Trade.
- Ha uma inconsistência de validacao a resolver antes do cutover: movimentos de deposito/retirada sao criados com ativo e modalidade nulos, mas riscoValidarMovimento() atualmente exige texto nesses campos. O contrato de persistencia deve representar movimentos de caixa sem ativo/modalidade e incluir teste de regressao; nao corrigir dados antigos por inferencia.
- O Risco calcula `Saldo disponivel = saldo_caixa + valor de mercado das posicoes Swing Trade + resultado realizado Day Trade lido do Fiscal`. O resultado Day Trade e dado derivado e deve continuar somente leitura no modulo Risco.
- O Fiscal guarda valores monetarios localmente em centavos inteiros; o Risco atual guarda valores numericos em reais. A fronteira de persistencia deve converter para decimal exato (strings decimais ou centavos inteiros) e nunca depender de arredondamento binario de `Number`.
- O repositorio possui seu proprio runner fiscal em `fiscal/scripts/apply_migrations.py`, com migrations em `fiscal/supabase/migrations`. Nao usar `supabase migration new` na raiz padrao nem criar uma segunda pasta `supabase/migrations`.

## 2. Limites do contrato Fiscal

As migrations existentes ja criaram `fiscal.notes`, `fiscal.trades`, `fiscal.accounts`, `fiscal.brokers`, `fiscal.documents`, `fiscal.document_imports` e tabelas componentes.

A RPC `fiscal.create_note_v3` nao e um gravador universal:

- o contrato V3 atual aceita `mode = acoes_a_vista` e `market = a_vista`;
- a origem manual e permitida no escopo atual; importacao PDF depende de `document_imports` e `source_import_id` e continua bloqueada pelo adaptador publicado;
- notas Day Trade/Futuros continuam bloqueadas no adaptador V3 atual;
- a Migration 12 revogou a escrita legada direta em `fiscal.notes`/`fiscal.trades` e a execucao de `fiscal.create_note` para `authenticated`.

**Decisao:** nao conceder INSERT/UPDATE direto nas tabelas fiscais, nao reativar `create_note` e nao contornar a Migration 12. Antes da integracao completa, fechar contratos separados e testados para: (a) a vista manual; (b) a vista importada, com documento/importacao rastreavel; (c) Day Trade/Futuros. A RPC V3 atual permanece restrita ao caso que ja suporta.

## 3. Modelo proposto para Risco

O Risco deve ter armazenamento separado das notas e operacoes fiscais:

| Entidade proposta | Conteudo | Regra |
|---|---|---|
| `fiscal.risk_settings` | conta, percentual limite e saldo de caixa atual | uma configuracao por conta; saldo e snapshot reconciliado com eventos |
| `fiscal.risk_positions` | posicoes abertas Swing Trade, quantidade, preco medio, cotacao, horario da cotacao, stop e custos | somente Swing Trade; nao inserir Day Trade aqui |
| `fiscal.risk_movements` | compras, vendas, depositos, retiradas e saldo inicial | historico append-only; chave local unica para idempotencia |

A conta deve referenciar `fiscal.accounts (id, owner_id)`. Nao associar automaticamente a conta atual so porque existe apenas uma conta cadastrada: a aplicacao precisa confirmar explicitamente qual conta de corretora pertence ao conjunto de dados de Risco.

O ativo de cada posicao deve resolver para `fiscal.instruments.id` pelo ticker. Se o catalogo nao tiver o ativo, bloquear a migracao daquela posicao e solicitar cadastro/conferencia; nao criar ativo silenciosamente.

### Regras de calculo preservadas

1. `Saldo disponivel` = saldo de caixa + valor de mercado das posicoes Swing Trade + resultado realizado Day Trade do Fiscal.
2. `Posicoes` no Risco contem apenas Swing Trade aberto; Day Trade nunca e representado como posicao de garantia.
3. Nao aplicar haircut de corretora nem fator de margem presumido.
4. Limite padrao de risco: 5% do Saldo disponivel; cotacao com mais de 60 minutos continua sinalizando dado desatualizado.
5. Resultado Day Trade e consultado do Fiscal e nao duplicado em `risk_movements` nem em `risk_positions`.

### Idempotencia e auditoria

- Preservar `local_position_id` e `local_movement_id` originais como identificadores de origem.
- Unicidade por `(owner_id, account_id, local_id)` evita duplicacao em repeticao de sincronizacao.
- `owner_id` remoto sempre deriva de `auth.uid()`; nunca confiar em owner enviado pelo navegador.
- Eventos de movimento nao podem ser atualizados nem apagados pelo cliente. Correcoes devem ser eventos compensatorios, definidos no contrato de escrita.
- Snapshot de caixa, posicoes e eventos devem ser gravados atomicamente por uma RPC transacional futura. Nao permitir que o frontend atualize as tres tabelas em chamadas independentes.
- `SECURITY INVOKER` e RLS sao preferidos. Qualquer necessidade comprovada de `SECURITY DEFINER` exige funcao em schema nao exposto, `search_path = ''`, validacao explicita de `auth.uid()`, grants minimos e revisao independente.

## 4. Proposta de migracao de schema

O arquivo `fiscal/supabase/drafts/20261215_risk_persistence_proposal.sql` cria apenas as tres tabelas, indices e politicas de leitura propria. Ele intencionalmente:

- nao cria RPC de escrita;
- nao concede INSERT, UPDATE ou DELETE;
- nao faz backfill nem le/grava localStorage;
- nao altera tabelas, policies, grants ou funcoes fiscais existentes;
- nao esta na pasta oficial de migrations e nao e reconhecido pelo runner;
- nao esta aprovado para aplicacao.

A migration formal so deve ser criada depois de fechar a selecao explicita de conta, os formatos de sincronizacao, a RPC transacional e os testes. Nesse momento usar o runner fiscal do repositorio e atualizar sua allowlist/checksum em etapa separada e autorizada.

## 5. Plano de implementacao em etapas

1. **Identidade e compatibilidade local:** corrigir a separacao por owner no Risco; ler a chave antiga global apenas em modo de migracao, validar, comparar e copiar para a chave do owner sem apagar a origem. Resolver a divergencia entre `risco.js` e backup integrado. Bloquear acesso quando nao houver owner autenticado.
2. **Contrato Fiscal:** definir payloads e RPCs para os tres fluxos (avista manual, avista PDF, Day Trade/Futuros), preservando a Migration 12 e a linhagem/idempotencia do Sidecar V2.
3. **Contrato Risco:** definir RPC transacional de snapshot/eventos, resolucao de conta e ativo, idempotencia, conflito e recuperacao. Resultado Day Trade segue somente leitura do Fiscal.
4. **Migrations e testes locais:** aplicar em banco local descartavel, testar RLS cross-owner, anon, grants, idempotencia, concorrencia, rollback e invariantes contabeis. Nao usar banco remoto para testes exploratorios.
5. **Integracao sem envio automatico:** adapter de leitura e escrita explicita, local fallback preservado, sem auto-send; homologar export/import e recuperacao.
6. **Homologacao remota controlada:** somente apos autorizacao separada, backup verificado, checksum aprovado e plano de rollback. Testar com dados sinteticos antes de qualquer nota real.

## 6. Matriz minima de testes

- `anon` nao le nem escreve nenhuma tabela Risco/Fiscal.
- Usuario A nao le, altera ou referencia registros do usuario B (incluindo account_id e instrument_id em combinacoes cruzadas).
- Usuario autenticado nao consegue mudar `owner_id` por payload.
- Repetir o mesmo movimento local nao duplica evento nem altera saldo duas vezes.
- Falha entre snapshot e journal reverte toda a transacao.
- Journal de movimentos nao aceita UPDATE/DELETE do cliente.
- Posicao Day Trade ou modalidade diferente de Swing Trade e recusada.
- Ativo sem correspondencia no catalogo nao e importado automaticamente.
- Cotacao ausente/desatualizada mantem o calculo incompleto; nao preencher com preco medio.
- Resultado Day Trade e lido do Fiscal uma unica vez e nao duplicado no Risco.
- A migracao local nao remove, regrava ou converte a chave global antiga nem a chave Fiscal local.
- Teste de restore a partir do backup integrado e do backup do Fiscal/Risco antes do cutover.

## 7. Bloqueios antes de qualquer escrita remota

- Resolver a chave global `fiscal-risco-v1` versus `fiscal-risco-v1:<owner_id>`.
- Definir a conta de corretora do Risco por escolha explicita.
- Definir como os saldos e movimentos historicos locais serao conciliados, incluindo saldo inicial.
- Completar os contratos de persistencia para Day Trade/Futuros e PDF importado.
- Definir a RPC transacional do Risco e os grants/RLS correspondentes.
- Homologar IndexedDB real do Sidecar V2 e o ciclo de recuperacao; `pending` local nao e prova de persistencia remota.

**Conclusao:** o banco ja tem o nucleo fiscal, mas a persistencia integral nao pode ser habilitada com a RPC atual. A proposta separa Risco de Fiscal e preserva os bloqueios de seguranca existentes. Nenhuma escrita remota esta autorizada por este documento.

## 8. Adendo da auditoria remota — 15/12/2026

Este adendo complementa o contrato e prevalece quando detalha a compatibilidade real do banco remoto. A auditoria foi somente de leitura; nenhuma tabela Risco foi criada ou aplicada.

### 8.1 Compatibilidade confirmada

- `fiscal.accounts` possui chave única `(id, owner_id)`; a FK proposta no rascunho para essa combinação é compatível com o schema remoto.
- `fiscal.instruments` é catálogo compartilhado, com leitura para usuários autenticados e FK por `instrument_id`, sem vínculo de proprietário na própria linha. A resolução do ativo deve usar o cadastro canônico; ticker não encontrado ou ambíguo bloqueia a migração da posição, sem criação silenciosa.
- O catálogo fiscal usa `futuro` (singular) como código de mercado, enquanto a classificação local usa `futuros`. O adaptador deve fazer essa tradução explícita no domínio Fiscal. Isso não altera a regra de que as posições do módulo Risco são exclusivamente Swing Trade.
- As tabelas propostas `risk_settings`, `risk_positions` e `risk_movements` não existem no remoto. O rascunho continua fora da pasta oficial de migrations, sem aplicação.

### 8.2 Pontos do rascunho que exigem decisão antes de uma migration formal

1. **Ciclo de vida da posição:** o rascunho descreve posições abertas, mas ainda não possui coluna de estado/fechamento nem regra SQL que impeça representar posição encerrada. Definir se o fechamento será derivado integralmente dos movimentos ou se haverá estado explícito, sempre atualizado na mesma RPC transacional.
2. **Vínculo movimento/posição:** compras e vendas precisam apontar para a posição Swing Trade afetada. O rascunho ainda não possui `position_id` em `risk_movements`; sem essa relação, a reconstrução e a auditoria da posição ficam incompletas.
3. **Estornos:** o contrato exige eventos compensatórios, mas `risk_movements` ainda não tem referência ao movimento revertido. Definir `reverses_movement_id` ou estrutura equivalente, unicidade e validação de sinal, sem UPDATE/DELETE do histórico.
4. **Quantidade:** a proposta exige quantidade inteira. Confirmar que essa regra representa todos os instrumentos e posições suportados pelo módulo antes de formalizar a constraint; não truncar nem arredondar quantidades existentes.
5. **Saldo inicial e snapshot:** `cash_balance` é um snapshot em `risk_settings`; o evento `saldo_inicial` existe em `risk_movements`. A RPC futura deve criar/reconciliar ambos atomicamente e impedir que uma repetição aplique o saldo inicial duas vezes.
6. **Integridade de compra/venda:** acrescentar regras para coerência de lado, quantidade, preço, valor bruto e custos, além da associação com a posição. O sinal contábil de depósito/retirada deve decorrer do tipo de evento, pois o valor armazenado é positivo.
7. **Append-only efetivo:** grants somente de SELECT para o cliente impedem escrita direta, mas a implementação privilegiada futura precisa preservar o histórico e permitir correção apenas por estorno compensatório. Não criar uma rota genérica de UPDATE/DELETE.

### 8.3 Regras de cálculo e isolamento preservadas

- `Saldo disponível = saldo de caixa + valor de mercado das posições Swing Trade + resultado realizado Day Trade lido do Fiscal`.
- `risk_positions` não recebe operações ou posições Day Trade. O resultado Day Trade é somente leitura e não pode ser duplicado em `risk_movements`.
- Não aplicar haircut, margem presumida ou fator de garantia não confirmado pela corretora.
- Limite de risco padrão: 5% do Saldo disponível. Cotação com mais de 60 minutos permanece desatualizada; cotação ausente não deve ser substituída pelo preço médio.
- A sincronização deve reconciliar `risk_settings.cash_balance`, posições abertas e movimentos em uma transação. Nenhuma gravação separada pelo navegador nas três tabelas.
- A seleção da conta permanece explícita. A compatibilidade da FK não autoriza escolher automaticamente uma conta por ser a única encontrada.

### 8.4 Bloqueios locais que continuam válidos

- Resolver, sem apagar a chave antiga, a divergência entre `fiscal-risco-v1` e `fiscal-risco-v1:<owner_id>`; o backup integrado atualmente procura a segunda forma, enquanto o módulo local usa a primeira.
- Corrigir e testar a validação de movimentos de depósito/retirada para aceitar ausência de ativo/modalidade, conforme o modelo de caixa. Não inferir nem regravar dados históricos.
- Definir a conciliação do saldo inicial e dos movimentos locais antes de importar qualquer posição ou movimento.
- Completar o teste real de IndexedDB, backup e restauração antes de qualquer cutover.

### 8.5 Estado remoto observado

As tabelas fiscais consultadas estavam sem registros nas entidades centrais de notas, operações, documentos, importações, créditos e apurações mensais. As 12 migrations oficiais estão registradas no histórico remoto. Não foi observada nenhuma tabela de persistência do Risco; o rascunho SQL não foi aplicado.

---



## 9. Modelo do saldo de abertura de Day Trade

A persistência do saldo de abertura não deve ser resolvida inserindo o valor diretamente em `credit_lots` sem mapeamento. O aplicativo mantém um saldo consolidado com data-base, exercício e confirmação do responsável; o motor utiliza esse saldo antes do pool de prejuízos do ano corrente, em sequência mensal. O saldo é distinto de IRRF e de dinheiro em caixa.

A proposta local é manter uma entidade própria para o saldo consolidado e registrar seu consumo como parte da apuração mensal versionada/hashada, sem gerar movimentos permanentes a cada recálculo. `credit_lots` permanece para prejuízos históricos individualizados e com origem/evidência próprias. A granularidade mensal atual (`asset_category` obrigatória e índice por categoria) precisa ser resolvida antes de qualquer migration, pois o motor local agrega o modo `day_trade_futuros` sem divisão por categoria.

Especificação preliminar: `docs/fiscal/MODELO_SALDO_ABERTURA_DAY_TRADE_PRELIMINAR.md`. Nenhuma tabela, RPC ou migration foi criada; a proposta não está aprovada para execução remota.



## 10. Granularidade da apuração mensal de Day Trade em Futuros

A auditoria do código local confirmou que resultadoDtMes e irrfDtMes trabalham com o total líquido integral de cada nota no modo day_trade_futuros. Embora as linhas guardem ticker/mercadoria e modalidade fiscal individual, o motor não distribui o total líquido da nota entre categorias WIN/Índice e WDO/Dólar.

Como fiscal.monthly_assessments exige asset_category e usa essa categoria na chave única, não existe mapeamento fiel para a apuração agregada atual. A recomendação é uma estrutura separada, proposta como fiscal.monthly_assessment_scopes, com scope_code explícito day_trade_futuros_v1 e chave owner_id + competence_month + scope_code. A tabela atual permanece reservada para resultados cuja categoria tenha sido efetivamente apurada; não usar asset_category='outro' nem duplicar o mesmo resultado por categoria.

Foi encontrado um segundo bloqueio: tax_modality é classificada por linha, mas o cálculo mensal atual soma a nota inteira sem filtrar essa classificação. A transmissão futura deve bloquear notas com linhas comuns ou não classificadas, a menos que o motor seja alterado para uma separação confiável por modalidade. Também permanece pendente definir o tratamento do IRRF retido que exceda o imposto mensal, pois o motor calcula IRRF diário, mas não explicita um saldo transportado.

A entidade de snapshot deverá preservar, separadamente, saldo de abertura usado/restante e pool de prejuízos do próprio ano usado/restante, além de inputs_hash, rule_set, status, aprovação e auditoria. O valor de utilização continua derivado da apuração cronológica; não deve virar movimento permanente em credit_movements.

Especificação preliminar: docs/fiscal/MODELO_APURACAO_MENSAL_AGREGADA_DAY_TRADE_FUTUROS_PRELIMINAR.md. Nenhuma migration oficial foi criada ou modificada; nenhuma gravação remota ocorreu.

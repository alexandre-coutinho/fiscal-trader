# Modelo preliminar de persistência — Saldo de abertura de Day Trade

**Status:** proposta local para revisão; não implementada.  
**Data:** 15/12/2026.  
**Escopo:** modelagem do saldo consolidado de prejuízo de Day Trade levado para o exercício seguinte. Nenhuma migration oficial, alteração remota, integração de escrita, commit, push ou deploy está autorizada por este documento.

## 1. Decisão proposta

O saldo de abertura atual deve ser persistido como um **saldo consolidado de prejuízo de Day Trade**, com confirmação explícita do responsável e uma data-base. Ele não deve ser tratado como:

- dinheiro em caixa ou patrimônio;
- IRRF a compensar;
- nota de corretagem ou operação individual;
- prejuízo de um único ativo/contrato sem essa discriminação;
- soma automática de todos os registros históricos de `credit_lots`.

Recomendo uma entidade própria, proposta como `fiscal.day_trade_opening_balances`, e a identificação explícita de sua utilização nos snapshots mensais de apuração. A estrutura atual `credit_lots` continua sendo adequada aos créditos históricos individualizados, com origem, categoria e evidência próprias; não deve receber uma cópia artificial do saldo consolidado.

A proposta preserva o formulário simplificado já existente: **valor + confirmação explícita**. A confirmação é uma declaração do responsável autenticado, não uma afirmação de que o sistema examinou independentemente uma declaração fiscal anexada.

## 2. Comportamento local confirmado

A implementação atual em `site-fiscal/index.html` e os testes em `tests/section3_functional.test.mjs` confirmam:

- Existe somente um `state.abertura` no estado local atual.
- O formulário pede o valor e a marcação de confirmação. Valor ausente, zero/negativo ou ausência de confirmação são rejeitados; uma segunda inclusão é bloqueada.
- Ao confirmar, o sistema grava um identificador local, o valor em centavos inteiros, a data-base `31/12/2025`, o início de utilização `2026-01`, ano-calendário 2025 e exercício 2026, modalidade `day_trade`, responsável, referência, status `homologado` e data/hora da confirmação.
- A referência local é “Declarações apresentadas pelo usuário”. O registro contém a confirmação do responsável; não contém um `document_id` de declaração no Supabase.
- O motor considera o saldo somente quando o status é `homologado`.

O campo `ano_calendario=2025` representa o ano de fechamento/data-base do saldo. **Não significa que todo o prejuízo tenha sido originado em 2025.** O saldo pode consolidar prejuízos de períodos anteriores já transportados até 31/12/2025. Por isso, não deve ser convertido automaticamente em um lote com `origin_year=2025`.

## 3. Regra cronológica que precisa ser preservada

O motor local calcula o resultado mensal somando as notas cujo modo é `day_trade_futuros`. A simulação começa em janeiro de 2026 para o saldo de abertura e percorre as competências cronologicamente.

1. Se o resultado líquido do mês for negativo ou zero, o prejuízo do próprio ano aumenta o pool corrente. O saldo de abertura não é consumido.
2. Se o resultado líquido do mês for positivo, o motor consome primeiro o saldo de abertura.
3. Somente depois de esgotar o saldo de abertura, o resultado positivo consome o pool de prejuízos acumulados no próprio ano.
4. O saldo disponível de prejuízo é a soma do saldo de abertura ainda não consumido com o pool de prejuízos do ano corrente.
5. A utilização é derivada das notas e da simulação. Uma correção de nota reabre a competência afetada e as posteriores e exige recalcular a sequência.

### Exemplo de regressão baseado no comportamento atual

Saldo de abertura confirmado em 31/12/2025: **R$ 31.589,37**.  
Resultado líquido Day Trade de janeiro/2026: **D – R$ 18,76**.

O resultado negativo aumenta o pool corrente em R$ 18,76. Nenhuma parte do saldo de abertura foi consumida. O saldo disponível total passa a ser:

`R$ 31.589,37 + R$ 18,76 = R$ 31.608,13`.

Esse resultado deve permanecer igual após recarregar, recalcular ou restaurar o backup. Uma apuração repetida não pode somar novamente os mesmos R$ 18,76.

## 4. Por que não gravar diretamente em `fiscal.credit_lots`

A auditoria remota confirmou que `credit_lots` aceita `kind='prejuizo'` e `modality='day_trade'`, mas o registro também exige:

- `asset_category` e `market` obrigatórios;
- um único `origin_year` e, opcionalmente, mês de origem;
- `source_kind` e `source_reference`;
- criação em `pendente_conciliacao`, com análise obrigatória;
- evidência para homologação; para `source_kind='relato_operador'`, a evidência não pode ser apenas repetição do relato de origem.

Essas regras são apropriadas a lotes históricos individualizados. Não correspondem diretamente ao estado atual, que é um **total consolidado em uma data de corte**, sem divisão de valor por ativo ou ano de origem e com confirmação do responsável.

Há ainda um conflito de granularidade:

- O motor local calcula um resultado mensal agregado para `day_trade_futuros`, sem dividir o saldo de abertura por `futuro_indice` e `futuro_dolar`.
- O banco tem essas categorias separadas e exige `asset_category` em `monthly_assessments`; o índice único da apuração também inclui a categoria.
- Duplicar o saldo consolidado em duas categorias duplicaria o valor disponível. Distribuí-lo entre categorias sem dado de origem inventaria uma divisão.
- Usar `asset_category='outro'` apenas para contornar a constraint esconderia a semântica de “saldo agregado” e não resolveria a granularidade da apuração mensal.

Portanto, não inserir o saldo de abertura em `credit_lots` nem em `credit_movements` até existir um mapeamento explícito e sem duplicidade. Lotes reais, documentalmente identificados e por origem permanecem no modelo `credit_lots`.

## 5. Modelo lógico proposto

### 5.1 Entidade principal — `fiscal.day_trade_opening_balances`

Nome proposto; ainda não existe no banco remoto.

Campos conceituais:

| Campo | Finalidade |
|---|---|
| `id` | Identificador remoto UUID |
| `owner_id` | Proprietário derivado exclusivamente de `auth.uid()` |
| `local_balance_id` | ID estável do registro `state.abertura`, para idempotência |
| `scope_code` | Escopo agregado atual: Day Trade no mercado futuro |
| `base_date` | Data de corte do saldo; no registro atual, 2025-12-31 |
| `first_competence` | Primeira competência autorizada a consumir o saldo; no registro atual, 2026-01-01 |
| `calendar_year` | Ano-calendário da data-base; no registro atual, 2025 |
| `tax_exercise` | Exercício relacionado; no registro atual, 2026 |
| `amount` | Valor inicial positivo, em `numeric(18,2)` |
| `status` | Estado explícito de confirmação pelo responsável |
| `confirmed_by` | Usuário autenticado que confirmou, definido no servidor |
| `confirmed_at` | Data/hora da confirmação, definida no servidor |
| `confirmation_version` | Versão do texto/termo de confirmação apresentado ao usuário |
| `source_reference` | Referência textual declarada, sem afirmar que um documento foi anexado |
| `supersedes_id` | Saldo anterior substituído, quando houver correção |
| `correction_reason` | Motivo obrigatório quando houver substituição |
| `created_at` | Data/hora de criação remota |

O escopo atual deve ser identificado como agregado, sem associar o saldo a uma corretora ou conta. O código local não faz essa separação por `account_id`; não criar vínculo com uma conta Clear ou outra conta por inferência.

### 5.2 Identidade, confirmação e imutabilidade

- A inclusão só ocorre após o usuário informar valor válido e confirmar expressamente.
- A RPC futura deriva `owner_id`, `confirmed_by` e `confirmed_at` da sessão. Não aceita esses valores como autoridade enviados pelo navegador.
- O valor é armazenado como `numeric(18,2)`; a origem local continua em centavos inteiros. A conversão usa decimal exato (string decimal ou conversão inteira controlada), nunca arredondamento binário de `Number`.
- O mesmo `local_balance_id` repetido com o mesmo conteúdo é idempotente; o mesmo ID com valor ou escopo diferente é conflito.
- Deve existir no máximo um saldo vigente para cada proprietário, escopo e primeira competência. A proteção deve ser também no banco, não apenas na interface.
- O valor e a data-base de um saldo confirmado não são editados silenciosamente. Correção cria novo registro que referencia o anterior, exige motivo e nova confirmação. O anterior permanece auditável.
- O status remoto deve distinguir confirmação do próprio responsável de homologação baseada em evidência documental independente. A interface pode apresentar o saldo confirmado como elegível para a simulação local, mas o banco não deve afirmar que verificou documento que não recebeu.

### 5.3 Relação com apuração mensal

A tabela `monthly_assessments` já possui `prior_loss_used`, `carried_loss`, `inputs_hash` e `competence_month`, mas ainda não identifica quanto da perda utilizada veio especificamente do saldo de abertura.

O modelo futuro precisa registrar, em cada snapshot mensal:

- qual saldo de abertura foi considerado;
- quanto desse saldo foi utilizado na competência;
- quanto restou do saldo de abertura após a competência;
- quanto de prejuízo do próprio ano foi acumulado/utilizado;
- o hash dos insumos usados na simulação.

Isso pode ser implementado por colunas específicas em `monthly_assessments` ou por uma tabela filha de alocações ligada à apuração. A decisão depende de como será representado o escopo agregado mensal.

**Bloqueio de schema:** não usar o `asset_category='outro'` como atalho. Antes da migration formal, definir uma dimensão explícita de agregação para a apuração Day Trade/Futuros (ou uma estrutura mensal específica), porque o índice atual de `monthly_assessments` é por categoria de ativo e mercado.

### 5.4 Utilização derivada, não movimento permanente

O código atual recalcula as utilizações do saldo de abertura a partir das notas. `movimentosExport()` regenera movimentos derivados para `state.lotes`, mas não converte as aplicações de `state.abertura` em movimentos de lote.

Preservar essa separação:

- A inclusão/confirmacão do saldo de abertura é dado de origem persistente.
- A aplicação mensal é resultado derivado das notas, da regra e das competências.
- Não criar um `credit_movements.kind='utilizacao'` para cada recálculo do saldo de abertura.
- O snapshot mensal registra a aplicação e o hash dos insumos. Recalcular após correção de nota deve substituir/revisar o snapshot de forma transacional e reabrir as competências posteriores, sem acumular utilização duplicada.
- `credit_movements` continua append-only para movimentos reais dos lotes de crédito individualizados em `credit_lots`.

## 6. Não duplicidade com créditos históricos

O saldo consolidado e os lotes de prejuízo históricos não podem representar o mesmo valor simultaneamente.

- O motor local atual usa o saldo de abertura como crédito mais antigo e não aplica automaticamente lotes legados, justamente para evitar duplicidade.
- A persistência remota deve preservar essa regra durante a primeira migração.
- Se, no futuro, houver documentação suficiente para decompor o saldo consolidado em lotes por origem/ano/categoria, essa conversão exige conciliação explícita, soma de controle, vínculo com o saldo substituído e garantia de que o saldo agregado deixa de ser aplicado. Nunca copiar o total para `day_trade_opening_balances` e também para `credit_lots`.
- IRRF permanece em crédito separado (`kind='irrf'`); não entra no saldo de prejuízo Day Trade.

## 7. Segurança e fronteira de escrita

- Não conceder INSERT/UPDATE/DELETE direto ao navegador.
- A RPC futura recebe apenas valor, ID local estável, escopo permitido e confirmação expressa; a data-base/competência devem ser conferidas contra o período permitido no contrato.
- A RPC valida sessão, proprietário, unicidade, valor positivo, precisão de duas casas e consistência do escopo.
- A inclusão do saldo e a criação do recibo/registro de confirmação são atômicas.
- A leitura respeita RLS por proprietário.
- Não ativar transmissão automática do Sidecar V2. O envio permanece explícito e desligado até homologação específica.
- A persistência local continua preservada até leitura remota, reconciliação, backup e restauração serem homologados.

## 8. Matriz mínima de testes

1. Valor positivo com confirmação explícita gera um único saldo confirmado.
2. Valor zero, negativo, inválido ou sem confirmação não cria registro elegível.
3. Repetição do mesmo `local_balance_id` e mesmo hash retorna replay; conteúdo divergente gera conflito.
4. Usuário A não lê nem referencia o saldo de B; `owner_id` não pode ser falsificado no payload.
5. O saldo só entra na simulação a partir de `first_competence`; competências anteriores não o utilizam.
6. Resultado mensal negativo aumenta o pool corrente e não consome o saldo de abertura.
7. Resultado mensal positivo consome primeiro o saldo de abertura e depois o pool corrente, conforme o motor atual.
8. O exemplo de R$ 31.589,37 + prejuízo de R$ 18,76 produz R$ 31.608,13 de saldo disponível de prejuízo.
9. Mês sem operações não altera o saldo.
10. Apuração repetida não duplica valor utilizado nem altera o resultado.
11. Correção de nota reabre a competência e as posteriores; os saldos mensais são recalculados em ordem cronológica.
12. Correção do saldo de abertura cria substituição auditável, não UPDATE silencioso.
13. Lotes de `credit_lots` e saldo de abertura não são somados em duplicidade.
14. Restore do backup local preserva ID, valor, data-base, primeira competência e confirmação.

## 9. Regras fiscais de referência

A Receita Federal informa que perdas de operações Day Trade só podem ser compensadas com ganhos líquidos de operações da mesma espécie (Day Trade), no próprio mês ou nos meses seguintes. Perdas de períodos anteriores devem permanecer informadas no Demonstrativo de Renda Variável da declaração, desde o mês de origem e nos períodos seguintes até a compensação. O Manual do Meu Imposto de Renda também apresenta o “Prejuízo do Ano Anterior” separado por modalidade, incluindo Day Trade.

Fontes oficiais consultadas em 15/12/2026:

- Receita Federal — [Compensações de perdas em operações comuns e Day Trade](https://www.gov.br/receitafederal/pt-br/assuntos/meu-imposto-de-renda/pagamento/renda-variavel/bolsa-de-valores-1/compensacoes).
- Receita Federal — [Manual do Meu Imposto de Renda, Rendimentos do Capital / Renda Variável](https://www.gov.br/receitafederal/pt-br/assuntos/meu-imposto-de-renda/preenchimento/manual-mir/rendimentos/rendimentos-do-capital).
- Receita Federal — [Perguntas e Respostas IRPF 2026, orientações sobre compensação de perdas em bolsa e Day Trade](https://www.gov.br/receitafederal/pt-br/centrais-de-conteudo/publicacoes/perguntas-e-respostas/dirpf/p-r-irpf-2026-v1-00-2026-04-23.pdf).

Este documento trata de persistência e preservação do comportamento do aplicativo; não substitui validação fiscal do saldo informado nem orientação tributária individual.

## 10. Pendências antes de qualquer SQL

1. Fechar a forma de representar a apuração mensal agregada Day Trade/Futuros sem duplicar o saldo entre categorias.
2. Definir a RPC de inclusão, leitura, substituição e reconciliação do saldo.
3. Definir como snapshots mensais preservam `opening_balance_used` e `opening_balance_remaining` dentro de `inputs_hash`.
4. Definir o roll-forward do saldo remanescente de 2026 para o exercício seguinte; não criar automaticamente um segundo saldo até que a regra de fechamento esteja implementada.
5. Testar em banco local descartável: RLS, idempotência, correção, concorrência, reprocessamento cronológico e restauração.
6. Atualizar o contrato formal, preparar migration em `fiscal/supabase/drafts/` e submeter a revisão independente. Não mover para `migrations/`, alterar allowlist/checksum ou aplicar no Supabase sem autorização específica.

**Conclusão:** o saldo de abertura é um saldo consolidado de prejuízo Day Trade, confirmado pelo responsável e utilizado pelo motor em ordem cronológica. A recomendação é persistir a origem numa entidade própria, registrar a aplicação como parte da apuração mensal e manter os lotes históricos individualizados em `credit_lots`. Nenhuma mudança no banco está aprovada ou executada.

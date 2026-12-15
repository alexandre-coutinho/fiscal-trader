# Modelo preliminar — apuração mensal agregada de Day Trade em Futuros

**Status:** proposta local para revisão; não implementada.  
**Data:** 15/12/2026.  
**Escopo:** representar no Supabase o resultado mensal que o motor atual calcula para notas de Futuros, sem inventar divisão entre categorias de ativo. Não altera código, banco remoto, migrations oficiais, permissões ou deploy.

## 1. Decisão proposta

Manter fiscal.monthly_assessments para apurações que tenham uma categoria de ativo definida e criar, em migration futura e após revisão independente, uma estrutura própria de snapshots por escopo agregado. Nome conceitual proposto: fiscal.monthly_assessment_scopes.

O primeiro escopo seria identificado por código fechado day_trade_futuros_v1, com modalidade day_trade e mercado remoto futuro. O código representa a granularidade atualmente usada pelo aplicativo; não afirma que o banco tenha apurado ou validado cada ativo individualmente.

Não preencher asset_category='outro', não duplicar uma apuração entre futuro_indice e futuro_dolar e não distribuir valores proporcionalmente sem dados de origem que sustentem essa divisão.

## 2. Evidências do modelo local

A leitura do código atual confirma:

1. Cada nota de Futuros tem modo='day_trade_futuros', market='futuros', entry_model='futuros_v1', um total_liquido assinado em centavos inteiros e uma lista de linhas.
2. Cada linha armazena mercadoria (por exemplo, WIN ou WDO) e classificação fiscal independente (tax_modality: comum, day_trade ou nao_classificado).
3. resultadoDtMes(mes) soma o total_liquido integral de todas as notas com modo='day_trade_futuros' na competência. Não separa por ticker, categoria, corretora ou classificação fiscal das linhas.
4. irrfDtMes(mes) agrupa esses totais integrais por dia e calcula 1% sobre o resultado diário positivo agregado.
5. simularCreditosAte(mes) usa o resultado mensal agregado: resultado negativo aumenta o pool de prejuízos do próprio ano; resultado positivo consome primeiro o saldo de abertura e depois esse pool.
6. O total líquido é da nota inteira. Uma nota pode conter linhas de mais de um contrato; o código não grava uma parcela do total líquido atribuída separadamente a WIN, WDO ou outra categoria.

Consequência: o dado persistido atualmente não permite produzir, com fidelidade, duas apurações mensais separadas por categoria de ativo. O resultado agregado é a única granularidade que o motor consegue reproduzir sem inventar rateios.

## 3. Incompatibilidade com fiscal.monthly_assessments

O schema oficial atual define:

- asset_category text not null, com FK para fiscal.asset_categories;
- market opcional;
- modalidade comum ou day_trade;
- índice único por proprietário, competência, modalidade, categoria e mercado;
- campos de resultado, prejuízo usado, IRRF usado, base tributável, imposto, saldo transportado, status, rule_set e inputs_hash.

Esse modelo é adequado quando a apuração é realmente identificada por uma categoria. Não representa diretamente a apuração mensal agregada do motor de Futuros.

Alterar a coluna existente para aceitar NULL e modificar o índice único também seria uma mudança de contrato em tabela já exposta por RLS e grants; não recomendo como primeiro caminho. Uma tabela separada reduz o impacto sobre os usos atuais e torna explícita a diferença entre granularidade por categoria e por escopo fiscal agregado.

## 4. Estrutura conceitual proposta

### 4.1 Identidade e chave

A estrutura futura fiscal.monthly_assessment_scopes teria, conceitualmente:

| Campo | Finalidade |
|---|---|
| id | UUID do snapshot |
| owner_id | Proprietário derivado da sessão no servidor |
| competence_month | Primeiro dia do mês |
| scope_code | Código fechado, inicialmente day_trade_futuros_v1 |
| modality | day_trade |
| market | Código remoto futuro |
| result | Resultado líquido agregado da competência |
| irrf_withheld | IRRF Day Trade calculado a partir dos resultados diários |
| irrf_applied | Parcela efetivamente abatida do imposto mensal |
| opening_balance_id | Saldo de abertura utilizado, quando aplicável |
| opening_balance_start | Saldo de abertura no início da competência |
| opening_balance_used | Parcela consumida na competência |
| opening_balance_remaining | Saldo de abertura após a competência |
| current_year_loss_start | Pool do próprio ano no início da competência |
| current_year_loss_added | Prejuízo negativo incorporado no mês |
| current_year_loss_used | Pool do próprio ano consumido no mês |
| current_year_loss_remaining | Pool do próprio ano após a competência |
| losses_used_total | Soma de saldo de abertura usado e pool do ano usado |
| taxable_base | Base positiva após a compensação considerada |
| tax_due | DARF calculado após IRRF aplicado |
| status | Estado do snapshot |
| rule_set | Versão identificável das regras de cálculo |
| inputs_hash | Hash canônico de todos os insumos relevantes |
| computed_at | Instante de cálculo |
| approved_at, approved_by | Homologação explícita, se houver |
| created_at, updated_at | Auditoria temporal |

A chave lógica seria (owner_id, competence_month, scope_code). A constraint deve impedir duplicidade mesmo em chamadas concorrentes. A FK de opening_balance_id deve ser composta com owner_id, para impedir referência cruzada entre proprietários.

Não criar account_id: o motor local agrega notas sem particionar a apuração por conta. O fato de uma nota conter nome de corretora não autoriza deduzir uma conta remota.

### 4.2 Regras do snapshot

- result preserva o valor líquido mensal agregado calculado a partir das notas elegíveis.
- Resultado mensal negativo alimenta current_year_loss_added; não consome opening_balance.
- Resultado positivo consome primeiro opening_balance e depois current_year_loss.
- opening_balance_remaining e current_year_loss_remaining devem reconciliar exatamente com os saldos de entrada, adições e utilizações.
- losses_used_total = opening_balance_used + current_year_loss_used.
- A base tributável não pode ser negativa; o imposto deve ser calculado com a alíquota versionada.
- irrf_withheld e irrf_applied ficam separados. O motor local calcula o IRRF por dia, mas não mantém explicitamente um saldo transportado de IRRF não utilizado. Não presumir que eventual excedente desaparece nem inventar regra de transporte: esse comportamento precisa ser revisto antes da homologação fiscal.
- O snapshot de cada competência deve registrar o saldo de abertura considerado e a utilização derivada. Não criar movimentos permanentes em credit_movements para cada recálculo.

### 4.3 Idempotência, revisão e homologação

- Mesmo proprietário, competência, escopo e inputs_hash: repetição deve retornar o snapshot já calculado, sem duplicar resultado, utilização ou IRRF.
- Mesmo escopo com inputs_hash diferente: recalcular em sequência cronológica, auditar os valores anterior e novo e invalidar a homologação anterior até nova conferência.
- Mudança de nota em uma competência exige recalcular aquela competência e todas as posteriores afetadas.
- homologada só pode ser definida após cálculo íntegro, competências anteriores conferidas e aprovação explícita pelo responsável.
- A estratégia de atualização/revisão e o trigger de auditoria devem ser definidos na migration e na RPC; não permitir escrita direta do navegador.

## 5. Bloqueio de classificação das linhas

Há uma diferença crítica entre o modelo de dados e o cálculo atual:

- A classificação fiscal é feita por linha: tax_modality pode ser comum, day_trade ou nao_classificado.
- O cálculo mensal atual soma o total líquido integral da nota por modo='day_trade_futuros', sem testar se todas as linhas são Day Trade.

Portanto, a futura transmissão de uma nota para o escopo day_trade_futuros_v1 deve ser bloqueada quando houver linha comum ou não classificada, até que uma regra formal resolva a nota mista. Há duas alternativas de projeto, ainda não aprovadas:

1. Exigir e validar que todas as linhas da nota sejam Day Trade e impedir inclusão no escopo agregado de notas que não cumpram essa condição; ou
2. Redesenhar a apuração para separar resultados e IRRF por modalidade com dados de origem suficientes, antes de persistir snapshots.

Não dividir o total_liquido proporcionalmente pelo valor das linhas, nem usar a soma de valor_signed como substituto automático. O total da nota pode conter custos e ajustes de resumo que não são distribuídos de forma comprovada por linha.

A validação deve também observar a definição fiscal de Day Trade por ativo, dia e instituição intermediadora. O escopo agregado mensal é apenas a granularidade de compensação/snapshot do aplicativo; não substitui a conciliação de cada operação.

## 6. Segurança e fronteira de escrita

- owner_id é derivado exclusivamente de auth.uid() no servidor.
- RLS permite leitura somente pelo proprietário.
- Nenhum INSERT/UPDATE/DELETE direto deve ser concedido ao navegador para a tabela nova.
- Inclusão e recálculo passam por RPC server-side com validação de escopo, competência, valores, hash, propriedade e estado de homologação.
- A função deve ser revisada quanto a SECURITY DEFINER, search_path, grants, transação, concorrência e idempotência.
- A persistência local continua preservada até leitura remota, reconciliação, backup e restauração serem homologados.
- AUTO_SEND=false e TRANSMISSAO_HABILITADA=false permanecem obrigatórios.

## 7. Compatibilidade e vocabulário

| Conceito | Código local | Código remoto |
|---|---|---|
| Mercado futuro | futuros | futuro |
| Escopo da apuração | day_trade_futuros | day_trade_futuros_v1 |
| Modalidade fiscal | day_trade | day_trade |
| Categoria WIN | não usada pelo total mensal | não atribuir ao snapshot agregado |
| Categoria WDO | não usada pelo total mensal | não atribuir ao snapshot agregado |

Não cadastrar WIN/WDO como ativos genéricos apenas para satisfazer a FK da apuração agregada. O catálogo de instrumentos continua sendo uma dimensão própria da operação, não um mecanismo de rateio do resultado da nota.

## 8. Matriz mínima de testes futuros

1. Uma nota exclusivamente Day Trade, com total líquido positivo, gera um único snapshot agregado.
2. Uma nota exclusivamente Day Trade, com total líquido negativo, aumenta o pool do próprio ano e não consome saldo de abertura.
3. Uma nota com WIN e WDO preserva um único total líquido, sem rateio artificial.
4. Linhas comuns ou não classificadas bloqueiam a transmissão ao escopo até regra aprovada.
5. O mesmo mês com duas corretoras não duplica a competência agregada, salvo mudança futura e aprovada da granularidade.
6. O saldo de abertura é consumido antes do pool do próprio ano.
7. O exemplo de R$ 31.589,37 de abertura e resultado negativo de R$ 18,76 mantém R$ 31.608,13 disponíveis.
8. Repetir o mesmo hash não duplica valores.
9. Alterar uma nota recalcula a competência e os meses posteriores, sem manter utilizações obsoletas.
10. O valor de opening_balance_start, usado e restante reconcilia em todas as competências.
11. O pool do ano inicial, adicionado, usado e restante reconcilia em todas as competências.
12. IRRF retido e aplicado são distintos; excedente não é perdido sem regra explícita.
13. Usuário não lê, altera ou referencia snapshots de outro proprietário.
14. Snapshot homologado exige hash, cálculo, conferência e aprovação rastreáveis.
15. Correções de saldo de abertura e notas mantêm histórico suficiente para auditoria e restauração.

## 9. Referência fiscal e limite deste desenho

A Receita Federal trata a compensação de perdas Day Trade separadamente das operações comuns. O material de Perguntas e Respostas IRPF 2026 também define Day Trade a partir de operações com o mesmo ativo e na mesma instituição intermediadora, e permite compensar perdas de Day Trade com ganhos da mesma espécie. Isso sustenta a separação entre modalidade comum e Day Trade, mas não dispensa validar o pareamento das operações e a classificação de cada linha.

Fontes oficiais consultadas em 15/12/2026:

- Receita Federal — Perguntas e Respostas IRPF 2026, perguntas 705 e 709, páginas 326–327: https://www.gov.br/receitafederal/pt-br/centrais-de-conteudo/publicacoes/perguntas-e-respostas/dirpf/p-r-irpf-2026-v1-00-2026-04-23.pdf
- Receita Federal — IN RFB nº 1.585/2015, arts. 64 e 65: https://normas.receita.fazenda.gov.br/sijut2consulta/link.action?idAto=67494

Este documento descreve a persistência e a granularidade do aplicativo; não homologa os cálculos fiscais nem substitui revisão tributária individual.

## 10. Pendências antes de qualquer SQL

1. Auditar as notas locais existentes e verificar se todas as linhas das notas de Futuros estão classificadas como Day Trade; bloquear ou corrigir notas mistas/não classificadas.
2. Definir e testar o tratamento de IRRF não utilizado, inclusive seu eventual saldo remanescente.
3. Confirmar o contrato da entidade day_trade_opening_balances e sua FK com os snapshots.
4. Definir RPC de cálculo/revisão/homologação e auditoria transacional.
5. Criar migration apenas em fiscal/supabase/drafts/, depois de aprovação específica e revisão independente.
6. Testar RLS, concorrência, idempotência, recálculo cronológico, correção de notas, restauração e isolamento entre proprietários em banco local descartável.
7. Não mover migration para migrations/, atualizar allowlist/checksum ou aplicar no Supabase sem autorização específica.

**Conclusão:** a granularidade fiel ao motor atual é uma apuração mensal agregada por escopo Day Trade em Futuros, não uma linha por categoria WIN/WDO. A proposta é manter monthly_assessments para categorias efetivamente separadas e modelar o escopo agregado numa entidade própria, condicionando qualquer persistência futura à resolução do bloqueio de classificação das linhas e do IRRF não utilizado. Nenhuma mudança remota foi executada.

# Créditos fiscais históricos

**Status:** núcleo Python local implementado e testado; ponte autenticada Supabase para leitura/criação/atualização de lotes implementada; integração da utilização de créditos à apuração mensal ainda **não homologada**. O fixture permanece exclusivamente sintético.
**Base:** D-072 e missão do operador de 20/11/2026, §3.
**Código:** `src/fiscal/credits.py` (shim: `src/daytrade_swingtrade/credits.py`) · **Testes:** `tests/test_fiscal_credits.py` · **Fixture sintético:** `tests/fixtures/creditos-2019.json`

## 1. O que foi entregue

- Cadastro de crédito com valor original, tipo, modalidade, categoria, mercado, ano e mês de origem, origem, documento de referência, situação, necessidade de análise e divergência.
- Movimento append-only com inclusão, ajuste, utilização e estorno.
- Saldo **derivado** da soma dos movimentos; não existe saldo final editável.
- Livro local em JSONL com encadeamento de hash: alterar uma linha quebra a cadeia e o carregamento recusa o arquivo.
- Importação idempotente do relato, com conferência do total declarado antes de aceitar.
- Homologação com evidência e análise de compatibilidade separadas.
- Recusa de uso de crédito pendente, rejeitado ou ainda não analisado.

## 2. Modelo de dados e fronteiras de integração

O domínio separa três entidades: **lote de crédito**, **movimento** e **saldo derivado**. O mesmo conceito existe no PostgreSQL, mas o livro Python JSONL e a ponte web/Supabase são componentes distintos; não presumir sincronização automática entre eles.

### 2.1 Lote de crédito — CreditLot / fiscal.credit_lots

| Campo | Conteúdo e regra |
|---|---|
| id | UUID estável do lote |
| client_id | **campo remoto**: chave idempotente para criação; não faz parte do CreditLot Python |
| kind | prejuizo ou irrf; nunca misturados |
| modality | comum ou day_trade; modalidade fiscal, não estratégia operacional |
| asset_category | acao, fii, etf, bdr, opcao, futuro_indice, futuro_dolar, outro |
| market | a_vista, fracionario, opcoes, futuro, termo, outro |
| origin_year / origin_month | ano e mês de origem; o núcleo Python permite ano desconhecido quando documentado como lacuna; o caminho remoto atual exige ano inteiro |
| original_amount | valor original em decimal exato, com duas casas; o frontend trabalha em centavos inteiros |
| source_kind | declaracao_irpf, darf, extrato ou relato_operador no domínio Python |
| source_reference | referência textual da origem; não substitui o arquivo probatório |
| source_document_id | **campo remoto**: vínculo opcional com fiscal.documents; não existe no CreditLot Python e ainda não é aceito pelo payload atual de criação |
| creation_reason / notes | creation_reason é campo remoto; notes existe no domínio Python e nas observações remotas |
| status | pendente_conciliacao, homologado ou rejeitado |
| requires_analysis | bloqueia utilização enquanto a compatibilidade não estiver concluída |
| evidence_reference | evidência independente usada na homologação |
| divergence | lacuna ou divergência preservada, nunca resolvida por suposição |
| created_at / updated_at | created_at existe no domínio local/remoto; updated_at é campo remoto usado na comparação otimista |

### 2.2 Movimento — CreditMovement / fiscal.credit_movements

| Campo | Conteúdo e regra |
|---|---|
| credit_id | lote ao qual o movimento pertence |
| kind | inclusao, ajuste, utilizacao ou estorno |
| delta | valor assinado: inclusão/estorno positivo; utilização negativo; ajuste positivo ou negativo com justificativa |
| occurred_on | data do fato |
| competence_month | competência de utilização, quando aplicável |
| reason | motivo obrigatório |
| reverses_movement_id | referência ao movimento de utilização que está sendo estornado |
| document_id | **campo remoto**: documento que sustenta o movimento, quando aplicável; ainda não existe no CreditMovement Python |
| actor / created_by | actor existe no domínio Python; created_by é a identidade remota autenticada |

O primeiro movimento é sempre a inclusão, única e igual ao valor original. O livro Python é append-only e encadeado por hash. No banco, triggers e índices protegem a inclusão inicial, a soma do saldo, a imutabilidade do histórico e o estorno. O modelo remoto também registra owner_id, created_by e document_id; o domínio Python ainda não transporta todos esses campos, portanto o adaptador/sincronizador deverá mapear a proveniência sem inventar documento ou autor.

### 2.3 Saldo — credit_balances

O saldo disponível é derivado de SUM(credit_movements.delta) por lote. Não existe saldo final editável. O saldo derivado deve coincidir com o valor original, o movimento inicial e a contagem de movimentos. Utilização não pode exceder o saldo.

### 2.4 Estados e autorização de uso

- Crédito novo nasce exclusivamente pendente_conciliacao.
- homologado exige evidência independente, análise concluída e referência registrada.
- rejeitado exige análise concluída e justificativa.
- pendente_conciliacao, rejeitado ou requires_analysis=true bloqueiam utilização fiscal.
- prejuizo e irrf são controles distintos. IRRF não aumenta nem reduz o saldo de prejuízo.
- Prejuízo day_trade e prejuízo comum também permanecem separados. Categoria/mercado não podem ser inferidos a partir do nome informal da estratégia.

### 2.5 O que existe hoje em cada camada

| Camada | Situação confirmada no código |
|---|---|
| Núcleo Python (src/fiscal/credits.py) | cria lotes, valida origem/estado, calcula saldo por movimentos, homologa, registra compatibilidade, utiliza/estorna e persiste JSONL com hash |
| Fixture/testes Python | exercitam sete créditos sintéticos, conferência de total, idempotência, bloqueio de uso, homologação, utilização, estorno e integridade do JSONL |
| Ponte web (site-fiscal/auth.js) | FiscalAuthCredito.carregar, criarLote e atualizarLote; leitura por proprietário, criação por RPC e atualização com CAS por id, owner_id e updated_at |
| Mapeador remoto (site-fiscal/fiscal-creditos-remotos.js) | valida proprietário, lote, movimentos e saldo derivado; bloqueia movimentos remotos utilizacao/estorno com erro CREDIT_REMOTE_UNSUPPORTED_MOVEMENT |
| PostgreSQL (credit_lots, credit_movements, credit_balances) | Migration remota 20261218203121 aplicada; criação atômica via RPC; índice único atual por owner_id + origin_year limita todo o proprietário a um único lote por ano, independentemente de tipo/modalidade/categoria/mercado; INSERT direto revogado. A integração de utilização/estorno e a apuração mensal ainda não estão homologadas |

**Restrições atuais da ponte remota que precisam ser resolvidas antes de uso real:**

1. A criação por FiscalAuthCredito.criarLote aceita atualmente sourceKind = relato_operador; não aceita ainda declaracao_irpf, darf ou extrato no mesmo contrato.
2. O payload de criação exige originYear inteiro. Um saldo anterior cuja origem/ano não foi comprovado pode ser registrado no núcleo Python como desconhecido, mas não pode ser criado pelo fluxo remoto atual sem uma decisão explícita de modelo.
3. O payload de criação não recebe source_document_id; a vinculação de uma evidência documental real ainda precisa de fluxo próprio e validação server-side.
4. O mapeador remoto aceita apenas movimentos inclusao e ajuste; se houver utilizacao ou estorno, a leitura da carteira falha de forma fechada. A interface não deve tratar a carteira como integrada à apuração até suportar e testar esses movimentos.
5. A ponte remota não substitui o ledger JSONL Python nem importa automaticamente seus eventos. Uma reconciliação/migração entre fontes precisa de contrato idempotente, soma de controle e trilha de origem.


### 2.6 Auditoria da integração remota — 20/12/2026

**Estado remoto conferido por consulta somente de leitura:**
- Migration 16 20261218203121_fiscal_16_credit_lot_atomic_create consta no ledger remoto do Supabase.
- As tabelas credit_lots, credit_movements e a view credit_balances existem.
- Na consulta desta data: nenhum lote, movimento ou saldo derivado foi cadastrado; monthly_assessments também não contém apurações. Há registros em opening_balances e monthly_conferences, que são entidades distintas.
- A interface carrega lotes/movimentos/saldos remotos e reconcilia os lotes com o estado local, mas não há referência no frontend a leitura ou escrita de monthly_assessments.

**Achado crítico de granularidade:**
- O índice remoto credit_lots_owner_origin_year_uidx impõe unicidade em (owner_id, origin_year). Ele impede mais de um lote por proprietário no mesmo ano, mesmo que sejam créditos de prejuízo e IRRF, modalidades Day Trade e comum, ou mercados/categorias diferentes.
- O formulário web também bloqueia qualquer segundo lote com o mesmo origin_year e cria apenas kind=prejuizo, modality=day_trade, source_kind=relato_operador.
- Esse contrato não comporta o inventário necessário de créditos históricos. O índice/regra de unicidade precisa ser redesenhado antes de cadastrar lotes reais; não remover o índice nem aplicar mudança de schema sem definir chave de negócio, idempotência e estratégia de reconciliação.

**Bloqueios funcionais confirmados:**
1. A RPC create_credit_lot_v1 aceita apenas source_kind=relato_operador, exige origin_year não nulo e não recebe source_document_id; declarações, DARFs e extratos não entram como fonte documental formal neste fluxo.
2. O formulário remoto só cria prejuízo Day Trade. Não cria prejuízo comum nem créditos IRRF.
3. O valor alreadyCompensatedCents, quando informado, vira um ajuste negativo inicial. O movimento fica protegido por chave idempotente, mas sua origem atual é o relato do operador; ainda falta vínculo com documento e competência comprováveis.
4. O banco possui trigger de integridade para utilização e estorno, mas não há RPC/API web para gravar esses movimentos. INSERT direto em credit_movements está revogado.
5. fiscal-creditos-remotos.js aceita somente inclusão e ajuste; encontra utilização, estorno ou tipo desconhecido e falha fechado com CREDIT_REMOTE_UNSUPPORTED_MOVEMENT.
6. A simulação do navegador calcula a utilização em memória e os movimentos derivados são regenerados no JSON de exportação. Não são persistidos no ledger remoto; assim, a sequência de utilizações/estornos não está auditável no banco nem pode ser reconstituída ali.
7. monthly_assessments não tem registros e o frontend não contém chamadas para essa tabela. A apuração mensal mostrada na interface é calculada no cliente; não há snapshot mensal remoto com inputs_hash, saldo inicial, utilização e saldo final.

**Controles de segurança verificados como presentes:**
- RLS habilitada em credit_lots e credit_movements.
- Políticas SELECT por owner_id = auth.uid() e política UPDATE de lotes com USING e WITH CHECK pelo mesmo proprietário.
- Inserção direta revogada para authenticated; criação de lote via RPC transacional.
- create_credit_lot_v1 é SECURITY DEFINER, usa search_path vazio, deriva proprietário de auth.uid(), não é executável por anon e é executável por authenticated.
- Funções de guarda dos lotes/movimentos não têm EXECUTE para authenticated.
- A view credit_balances está configurada com security_invoker=true, e o SELECT é concedido apenas a authenticated; a leitura respeita as RLS das tabelas base.
Esses controles são um bom ponto de partida, mas não substituem a conclusão funcional acima.

**Divergência de caminho do teste da Migration 16:**
- O ledger remoto registra a versão 20261218203121.
- O arquivo canônico está em fiscal/supabase/migrations/20261218203121_fiscal_16_credit_lot_atomic_create.sql.
- tests/test_fiscal_migration_16.py aponta para fiscal/supabase/proposed-migrations/20261218120000_fiscal_16_credit_lot_atomic_create.sql.
- Na comparação atual, o conteúdo SQL dos dois arquivos é idêntico; os hashes/bytes diferem por formatação/line endings. O teste passa, mas aponta para o caminho de proposta e não para o arquivo canônico aplicado. Corrigir a referência do teste em tarefa própria para reduzir risco de deriva futura.

**Testes executados nesta auditoria (20/12/2026):**
- tests/test_fiscal_credits.py: 31 aprovados.
- tests/test_fiscal_migration_16.py: 12 aprovados (o teste atual lê o caminho proposed-migrations).
- tests/fiscal_creditos_remotos.test.js + tests/fiscal_auth_rpc_bridge.test.js: 75 aprovados.
Os testes confirmam as proteções e o comportamento de falha fechada existentes; não homologam a integração de utilização/estorno nem a apuração mensal de ponta a ponta.

**Conclusão:** o ledger remoto está vazio e possui boas barreiras de propriedade/integridade, porém ainda não está pronto para ser usado como fonte fiscal de créditos reais. Resolver primeiro o conflito de unicidade anual e a proveniência documental; depois implementar movimentos remotos e sua reconciliação; por fim persistir snapshots mensais e homologar a integração com o motor.
## 3. Fixture sintético de importação

O arquivo tests/fixtures/creditos-2019.json é um **fixture integralmente sintético**. Seus valores, datas, categorias e operações são dados artificiais criados exclusivamente para testes automatizados. Não correspondem a declaração, relato, nota, comprovante ou situação fiscal real de qualquer operador.

| Crédito sintético | Origem no cenário | Quantidade |
|---|---|---:|
| Prejuízo Day Trade anterior ao período — futuro/índices | ano e mês desconhecidos no próprio cenário | 1 |
| Prejuízo Day Trade — futuro/índices | quatro competências de 2019 | 4 |
| IRRF Day Trade | acumulado no ano, mês não detalhado | 1 |
| IRRF operações comuns — Lei 11.033/2004 | acumulado no ano, mês não detalhado | 1 |
| **Total** | | **7** |

A soma do saldo anterior sintético e dos quatro prejuízos mensais fecha com o total sintético declarado de Day Trade no próprio relatório. Os valores de IRRF são declarados separadamente e nunca somados ao prejuízo.

O fixture exercita:
- importação de relatório versionado credits-report-v1;
- origem mensal e origem anterior sem ano conhecido;
- categorias e modalidades distintas;
- IRRF Day Trade separado de IRRF comum;
- total declarado com as_of;
- idempotência, conflito de valor, rejeição de origem posterior à data de corte;
- estados pendentes, evidência independente, análise de compatibilidade;
- utilização/estorno e persistência append-only com verificação de hash.

**Limites do cenário:** o fixture atual não contém prejuízo de modalidade comum, não exercita um ano com transporte completo entre declarações, não representa saldo de abertura consolidado e não é evidência para homologação. Para ampliar a regressão, criar novos fixtures sintéticos separados para: (a) prejuízo comum em mercado futuro/outros; (b) abertura anual e continuidade de prejuízo Day Trade; (c) IRRF por modalidade, ano e competência; (d) divergência entre saldo de fechamento e saldo de abertura. Não copiar dados de declarações reais para fixtures versionados.

**Regra de privacidade:** PDFs, arquivos DEC/REC, recibos, números de recibo, CPF, nomes, valores reais, extratos, notas e saldos pessoais ficam apenas no armazenamento privado/local autorizado. O repositório deve conter somente fixtures artificiais e contratos técnicos.

## 4. Divergências preservadas no cenário

1. **Exercício anterior sem renda variável × prejuízo anterior.** No cenário sintético, a declaração simulada do exercício anterior registra "Sem Informações" e não identifica prejuízo; a declaração simulada seguinte começa com um prejuízo anterior de day trade. Origem e ano não comprovados.
2. **Prejuízo de futuro/índices × ações.** Os prejuízos mensais sintéticos estão em Mercado Futuro — Índices, dentro de day trade. A compatibilidade com operações de ações **não foi analisada** e o crédito está marcado com `requires_analysis = true`.
3. **IRRF sem mês e sem mercado.** Os valores sintéticos de IRRF foram apresentados de forma acumulada; a categoria e o mercado ficaram como `outro`, sem inventar detalhe.

Essas divergências fazem parte do cenário de teste e não descrevem situação fiscal real. Nenhuma delas é resolvida por suposição.

## 5. Regras de uso

- Crédito pendente, rejeitado ou que exige análise **não pode** ser utilizado.
- Homologação exige uma evidência diferente do próprio relato de origem. Usar o relato como "prova" é recusado.
- Análise de compatibilidade exige referência e conclusão; se incompatível, o crédito vira `rejeitado` e a justificativa entra em `divergence`.
- Utilização não pode exceder o saldo.
- Estorno é movimento novo, aponta a utilização original e não pode ser repetido.
- Prejuízo e IRRF não se compensam entre si; cada crédito é usado isoladamente.
- Crédito novo **só** pode nascer `pendente_conciliacao`, exigindo análise e sem evidência. O domínio recusa a criação em qualquer outro estado, e o banco repete a regra por trigger.
- Cada crédito é gravado em um **lote atômico** com a inclusão inicial na mesma linha do livro. Um lote interrompido no fim do arquivo é descartado no carregamento; um crédito sem inclusão é recusado.
- O total declarado é conferido contra os créditos **do próprio relatório**, não contra o livro inteiro. Reimportar um relatório antigo depois de créditos posteriores não falha por causa deles.
- O `as_of` do total declarado é validado: crédito com origem posterior à data declarada é recusado.
- No banco, índices únicos garantem uma inclusão por crédito e um estorno por utilização, além das verificações de saldo na trigger.
- Quando o banco existir, as mesmas invariantes ficam fechadas por trigger no PostgreSQL: saldo, estorno do mesmo crédito, homologação com evidência e imutabilidade dos campos de origem. A aplicação não é a única barreira.

## 6. Comandos

```bash
# Linux/macOS
PYTHONPATH=src .venv/bin/python -m fiscal.credits import \
    --report tests/fixtures/creditos-2019.json --actor operador

# Windows (PowerShell)
$env:PYTHONPATH="src"; .\.venv\Scripts\python.exe -m fiscal.credits import `
    --report tests/fixtures/creditos-2019.json --actor operador

# conferir saldos, situação e divergências
PYTHONPATH=src .venv/bin/python -m fiscal.credits show

# ver o log append-only e os hashes
PYTHONPATH=src .venv/bin/python -m fiscal.credits events
```

Livro padrão: `data/fiscal/creditos.jsonl`, fora do Git. Em POSIX o arquivo é criado com permissão `0600`; no Windows os bits POSIX não se aplicam e a proteção vem das ACLs NTFS herdadas do perfil do usuário.

A importação é idempotente: repetir o comando não duplica crédito. Valor diferente para o mesmo crédito gera conflito e nada é gravado. Cada gravação é um lote único, com `fsync`; um lote interrompido não deixa crédito pela metade.

## 7. O que falta para um crédito real ser utilizável

A implementação do domínio não homologa automaticamente nenhum crédito real. O caminho de trabalho ainda exige:

1. Cadastrar o crédito a partir de uma fonte identificável, preservando origem, competência, modalidade, categoria, mercado e referência documental.
2. Vincular o documento original em Storage privado e a linha/importação correspondente, quando a origem vier de PDF/declaração.
3. Conciliar o saldo do documento com o demonstrativo e com a sequência dos períodos seguintes, registrando cada diferença sem estimativa silenciosa.
4. Concluir a análise de compatibilidade fiscal por modalidade, mercado e categoria, com fonte normativa e revisão registrada.
5. Homologar com evidência independente e responsável identificável.
6. Implementar a movimentação remota de utilização/estorno e integrar o saldo homologado à apuração mensal, com competência, memória de cálculo e inputs_hash.
7. Só então liberar a compensação no cálculo efetivo e no relatório de DARF.

O fixture contém sete créditos **sintéticos** e pendentes; isso não significa que existam sete créditos reais cadastrados. A ponte web/Supabase já lê, cria e atualiza lotes, mas ainda não suporta integralmente utilização/estorno nem ligação documental na criação. Até a conclusão dessas etapas, o saldo real não pode reduzir DARF automaticamente. A simulação de saldo pendente deve permanecer identificada como provisória e sem autorização para deixar de recolher tributo.

## 8. Limitações e pendências técnicas atuais

- O livro Python data/fiscal/creditos.jsonl é local, append-only e encadeado por hash. Não existe ainda adaptador que sincronize seus eventos com o PostgreSQL; a ponte web/Supabase é outra implementação, com operações próprias.
- O frontend possui ponte autenticada para leitura, criação e atualização de credit_lots; a leitura do ledger remoto rejeita movimentos utilizacao e estorno. A integração completa com o motor de apuração não está homologada.
- A criação remota atual limita source_kind a relato_operador, exige origin_year informado e não recebe source_document_id. É necessário ampliar o contrato e as RPCs sem enfraquecer RLS, idempotência, evidência e invariantes.
- Não existe importador automático de declarações anuais de IRPF para credit_lots; o fixture JSON é estruturado manualmente e é sintético.
- O parser de notas não deve ser confundido com importador de declaração de imposto. A importação de Clear A Vista, Day Trade/Futuros e a classificação fiscal das operações têm contratos e homologações separados.
- A persistência em credit_lots não resolve por si só o saldo de abertura consolidado. opening_balances deve continuar separado de lotes individualizados até haver regra que evite duplicidade e defina sua participação nos snapshots mensais.
- O schema monthly_assessments existe, mas a presença de monthly_conferences (inclusive sem_operacoes) não constitui apuração tributária. A apuração mensal e o consumo de créditos precisam de implementação, testes e homologação próprios.
- tests/fixtures/creditos-2019.json continua totalmente sintético e não contém documentos, CPF, dados pessoais ou saldos reais.

## 9. Regra permanente — prejuízo Day Trade pode reduzir DARFs de anos posteriores

**Regra fiscal a preservar no domínio e no motor de apuração:** prejuízo fiscal líquido de operações Day Trade, quando válido, conciliado e corretamente informado nas declarações, pode ser compensado com ganhos líquidos de Day Trade de meses posteriores, inclusive em anos-calendário seguintes, até sua completa utilização. A passagem de ano não extingue, por si só, o prejuízo acumulado.

### 9.1 Efeito na apuração e no DARF

- O prejuízo acumulado é abatido do ganho líquido tributável de Day Trade antes da aplicação da alíquota de 20%.
- Se o prejuízo disponível for igual ou superior ao ganho líquido tributável do período, a base tributável de Day Trade fica zerada e o imposto calculado sobre esse ganho é R$ 0,00, antes dos demais ajustes aplicáveis.
- Quando o ganho superar o prejuízo disponível, somente o excedente positivo compõe a base tributável; o prejuízo é consumido até zero.
- O valor do prejuízo compensável não é dinheiro, restituição ou crédito de IRRF. O benefício econômico potencial corresponde à redução de imposto que seria calculado sobre ganhos tributáveis, e não ao valor nominal do prejuízo.
- A regra é restrita à mesma modalidade fiscal: prejuízo Day Trade não pode reduzir ganho de operações comuns/Swing Trade. IRRF Day Trade é tratado em controle separado e não deve ser somado ao saldo de prejuízo.

### 9.2 Continuidade cronológica obrigatória

O motor deve conservar o saldo de prejuízo por competência e atravessar o encerramento anual até a utilização completa. Para cada mês, deve ser possível reconstruir:
1. saldo de prejuízo de períodos anteriores no início do mês;
2. prejuízo líquido adicionado na competência;
3. parcela de prejuízo anterior utilizada contra ganhos positivos;
4. saldo remanescente transportado para a competência seguinte;
5. base tributável remanescente e imposto estimado após a compensação.

Uma retificação, exclusão ou correção em mês anterior deve provocar recálculo cronológico da competência afetada e de todas as competências posteriores relacionadas, sem duplicar perdas nem utilizações.

### 9.3 Bloqueio de segurança antes de reduzir DARF real

- A regra fiscal deve existir no sistema, mas crédito em estado pendente_conciliacao, rejeitado ou com análise obrigatória não pode ser utilizado como saldo homologado.
- Lacunas de transporte entre declarações, divergências de saldo ou ausência de evidência devem manter a apuração como provisória e sinalizar o valor como pendente.
- O sistema pode apresentar uma simulação hipotética do efeito do saldo pendente, claramente identificada como não autorizada para recolhimento, mas não deve indicar que o usuário pode deixar de pagar DARF com base nela.
- Somente saldo reconciliado, elegível e corretamente transportado pode reduzir a base tributável e o DARF efetivamente apurado.
- Não transportar IRRF Day Trade de ano anterior como se fosse prejuízo; são controles fiscais independentes.

### 9.4 Testes de aceite obrigatórios

1. Prejuízo Day Trade válido de períodos anteriores pode ser consumido por ganho líquido Day Trade de ano posterior.
2. Lucro integralmente absorvido pelo prejuízo válido resulta em base tributável zero e imposto de 20% igual a zero para esse ganho.
3. Ganho superior ao prejuízo disponível tributa somente a diferença positiva.
4. Prejuízo não utilizado permanece disponível no fechamento anual e abre o ano seguinte.
5. Correção de competência anterior recalcula os saldos posteriores em sequência.
6. Prejuízo de modalidade comum não reduz Day Trade e prejuízo Day Trade não reduz operações comuns.
7. IRRF não é incorporado ao saldo de prejuízo.
8. Crédito pendente ou com cadeia declaratória incompleta não libera redução de DARF real; deve aparecer como simulação provisória.
9. Reprocessar a mesma apuração não duplica saldo inicial, prejuízo incluído, utilização ou saldo final.

**Referência fiscal:** Receita Federal — Compensações de perdas em operações comuns e Day Trade: https://www.gov.br/receitafederal/pt-br/assuntos/meu-imposto-de-renda/pagamento/renda-variavel/bolsa-de-valores-1/compensacoes

**Observação de implementação:** este registro formaliza uma regra de negócio e critérios de aceite. Não altera código, banco, migrations, apurações já persistidas ou permissões. A implementação deverá passar por tarefa própria, testes e revisão independente.

## 2.7 Contrato proposto de identidade e criação de lotes — P1.2 (documental)

**Estado:** proposta de domínio para revisão; não é migration, contrato de API implementado nem autorização de escrita no Supabase.

### Princípio de granularidade

Um lote representa uma unidade de crédito fiscal que pode ser conciliada e homologada independentemente. Sua identidade de negócio considera, no mínimo, tipo (prejuízo/IRRF), modalidade, categoria/mercado quando aplicáveis, período de origem, valor e proveniência. **owner_id + origin_year não é chave de negócio**: um mesmo titular pode legitimamente ter vários lotes no mesmo ano, inclusive prejuízo Day Trade, prejuízo comum e IRRF.

### Identificadores e idempotência

1. **id** continua sendo a identidade interna UUID do lote, gerada no servidor.
2. **client_id** passa a ser tratado como chave de idempotência da intenção de criação, única por proprietário. A repetição do mesmo client_id com o mesmo payload canônico deve devolver o lote já criado, sem inserir nova inclusão. O mesmo client_id com payload materialmente diferente deve retornar conflito explícito; nunca atualizar silenciosamente o lote existente.
3. A comparação do replay deve usar representação canônica dos campos relevantes, normalizando enumerações, datas e valores em centavos, sem incluir campos voláteis como timestamp de envio.
4. Para origem documental, source_document_id sozinho não identifica uma linha: um documento pode conter vários demonstrativos/itens de crédito. Quando houver extração estruturada, usar também um source_item_key estável (página/seção/linha lógica ou identificador do item produzido pelo parser) e preservar a versão/hash do documento e do parser. A restrição de proveniência candidata é (owner_id, source_document_id, source_item_key) quando os três componentes existirem.
5. Não criar UNIQUE por owner_id + origin_year, nem substituir por uma combinação simplista de ano/tipo/modalidade que possa impedir itens legítimos distintos. Para entradas manuais sem source_item_key, a idempotência é pelo client_id; possível duplicidade semântica deve gerar alerta/revisão, não bloqueio baseado apenas em valor/data.

### Origem e período

- O domínio deve aceitar origin_year = NULL quando a documentação não permite determinar o ano. O lote nasce pendente, requires_analysis=true, sem uso em apuração homologada.
- origin_month só pode existir se origin_year existir. Não preencher ano/mês por aproximação nem pelo ano em que o operador cadastrou o lote.
- source_kind do domínio deve continuar distinguindo declaracao_irpf, darf, extrato e relato_operador. A ponte remota só deve aceitar uma origem documental após validar documento, proprietário, hash, tipo, estado e item de origem no servidor.
- Relato do operador pode registrar uma informação a investigar, mas não constitui evidência independente para homologar.

### Ajustes de saldo anterior / já compensado

O campo informado como “já compensado” não deve gerar automaticamente ajuste negativo utilizável apenas porque foi digitado no formulário. Se o valor for mantido como relato inicial, deve ficar claramente identificado como não conciliado, vinculado à competência e evidência que o sustenta; sem essa comprovação, não se deve materializar como movimento contábil definitivo. A inclusão inicial continua única e igual ao valor original. Ajustes posteriores devem ser movimentos separados, justificados e documentados.

### Contrato transacional futuro

- A operação de criação deve validar a sessão e derivar owner_id exclusivamente de auth.uid(); ignorar/rejeitar owner_id enviado pelo cliente.
- Inserir lote e movimento de inclusão na mesma transação; falha em qualquer etapa deve reverter tudo.
- Repetição idempotente deve ser resolvida no servidor, protegida por constraint/lock apropriado; não depender de consulta prévia do navegador.
- Uma fonte documental deve pertencer ao mesmo owner autenticado e estar em estado permitido; validar source_item_key dentro da versão/hash do documento.
- SECURITY DEFINER, se tecnicamente indispensável para a RPC, exige search_path fixo/vazio, qualificação explícita dos objetos, verificação de auth.uid(), grants mínimos e teste de isolamento. Não conceder INSERT direto como atalho.

### Cenários mínimos de contrato/teste

1. Criar prejuízo Day Trade e prejuízo comum no mesmo ano para o mesmo owner: ambos aceitos como lotes distintos.
2. Criar IRRF no mesmo ano sem misturar com prejuízo: aceito como controle separado.
3. Mesmo client_id + payload idêntico: retorna o mesmo lote e mantém uma única inclusão.
4. Mesmo client_id + payload divergente: conflito explícito, sem mutação.
5. Mesmo documento + source_item_key igual: replay idempotente; mesmo documento + item diferente: permite lote distinto.
6. Mesmo documento pertencente a outro owner: rejeitado sem revelar existência/conteúdo do documento.
7. Ano desconhecido: lote pendente, sem mês, sem uso; origem não é inferida.
8. Falha entre inserir lote e inclusão: rollback integral.
9. Duas requisições concorrentes com mesmo client_id: apenas um lote/inclusão.
10. Duas requisições concorrentes com client_id diferentes e itens de origem distintos: ambas podem ser aceitas.
11. Ajuste de “já compensado” sem evidência/competência: não é homologado nem reduz saldo utilizável.
12. owner_id adulterado pelo cliente, sessão ausente ou RPC chamada por anon: rejeição.

### Decisões ainda abertas antes de migration

- Confirmar se client_id permanece UUID e se a unicidade será (owner_id, client_id) (índice atual já existente) ou se a tabela terá um request_key separado.
- Definir formalmente source_item_key, incluindo sua estabilidade entre reprocessamentos de parser e revisões documentais.
- Definir como armazenar hash/versão do payload canônico para detectar replay divergente sem guardar dados sensíveis desnecessários.
- Definir tratamento de duplicidade semântica de lançamentos manuais e como o alerta será apresentado.
- Rever o fluxo de “já compensado” e eventual ajuste inicial com documentos reais.
- Só então desenhar migration de remoção do índice anual e atualização da RPC; nada foi aplicado nesta etapa.

## 2.8 Fechamento proposto das decisões de identidade — P1.3 (documental)

Esta seção fecha as decisões de desenho recomendadas para orientar os futuros testes de contrato. Continua sendo proposta; não altera o comportamento implementado.

### 1. client_id: reutilizar o campo existente

- Reutilizar client_id UUID como chave de idempotência da solicitação, com unicidade por owner_id, aproveitando o índice remoto já existente (owner_id, client_id) para valores não nulos.
- O cliente gera um UUID uma única vez por intenção lógica de criação e o conserva durante retries/reenvios. Uma nova intenção de criação recebe novo UUID.
- O servidor calcula e guarda o fingerprint do payload canônico na criação. O cliente não escolhe nem pode sobrescrever esse fingerprint.
- Replay com mesmo owner_id + client_id e fingerprint igual retorna o lote existente. Fingerprint diferente resulta em conflito HTTP/API equivalente; não altera o lote nem cria movimento.
- Não criar request_key separado nesta fase. Reavaliar apenas se houver necessidade comprovada de operações além de criação ou de idempotência entre dispositivos sem compartilhamento do client_id.

### 2. Payload canônico e fingerprint

Versão inicial proposta: credit-lot-create:v1. Serializar em formato determinístico (chaves ordenadas, enums normalizados, valores monetários em centavos inteiros, datas ISO, nulos explícitos). Incluir apenas campos imutáveis da intenção de criação: tipo de crédito, modalidade, categoria/mercado quando aplicáveis, origem/período, valor original em centavos, source_kind, source_document_id e source_item_key. Excluir id gerado, owner_id (derivado da sessão), timestamps, status inicial derivado e dados voláteis de interface.

O servidor calcula SHA-256 sobre a serialização canônica e persiste versão + hash. Não armazenar cópia redundante de dados pessoais no hash. Mudança futura na lista/normalização de campos exige nova versão do contrato. O hash é controle de integridade/idempotência, não prova fiscal nem substitui a evidência original.

### 3. source_item_key: chave estável do item de origem

- Não usar número da página isoladamente, posição visual, ordem de extração ou índice de array como chave permanente: esses valores podem mudar em nova versão do PDF/parser.
- Definir source_item_key como identificador determinístico do conceito/linha fiscal dentro do documento, formado por namespace do tipo documental + exercício/ano-calendário ou competência + código/descrição normalizada do campo/linha + discriminadores necessários (modalidade, categoria/mercado, mês e subitem quando existirem).
- Guardar separadamente parser_name/parser_version, document_sha256 e locator de página/seção/trecho para auditoria. Esses dados explicam como o item foi localizado, mas não devem alterar a identidade semântica do item quando o parser apenas melhora a extração.
- Se o documento não oferecer identificador semântico suficientemente estável, não inventar chave automática: manter o item em revisão manual e usar client_id para impedir replay da mesma solicitação.
- Restrição candidata: UNIQUE(owner_id, source_document_id, source_item_key) quando document_id e chave estiverem presentes. Antes de adotar, testar documentos substituídos/reimportados e decidir se a identidade do documento será por registro ou por hash de conteúdo.

### 4. Duplicidade semântica em lançamentos manuais

Sem source_item_key, não haverá bloqueio UNIQUE por combinação de ano/valor/modalidade/data. A interface/serviço poderá emitir alerta não bloqueante quando encontrar lote do mesmo owner com atributos próximos (tipo, modalidade, categoria/mercado, período, valor em centavos e origem). O alerta deve mostrar apenas os dados do próprio titular, não fundir registros e permitir seguir após confirmação explícita. A revisão deverá comparar documentos e competências; coincidência de valor/período, sozinha, não prova duplicidade.

### 5. Valor “já compensado”

A criação v1 não deve receber already_compensated como movimento contábil automático. A inclusão inicial registra o valor original documentado. Um valor alegado como já utilizado fica como informação pendente de conciliação, fora do saldo utilizável, até ser comprovado por competência/apuração e evidência. A forma de persistir essa alegação (campo de revisão ou entidade de conciliação) será definida em desenho próprio; não reutilizar ajuste negativo sem trilha documental.

### 6. Critérios de aceite adicionados

- Mesmo client_id com payload igual é idempotente inclusive sob concorrência; payload diferente conflita.
- O fingerprint é sempre calculado no servidor e inclui versão explícita do contrato.
- Mudança de versão do parser não muda source_item_key se o item fiscal for o mesmo; mudança real do item fiscal gera chave distinta.
- Reimportação do mesmo documento e do mesmo item não duplica lote; item diferente no mesmo documento é permitido.
- Entrada manual semelhante gera alerta revisável, não bloqueio ou fusão automática.
- Valor alegado já compensado não diminui saldo utilizável antes da conciliação.


## 2.9 Plano técnico da migration aditiva de identidade — P1.4 (proposta, não aplicada)

**Estado:** planejamento técnico baseado na leitura das migrations 01, 04, 05 e 16, do esquema de documentos/importações e da ponte remota. Nenhum SQL foi criado ou executado; nenhuma aplicação ou registro remoto foi alterado.

### Correção factual sobre ano desconhecido

A Migration 04 já executou `ALTER COLUMN origin_year DROP NOT NULL` e criou a regra `origin_month IS NULL OR origin_year IS NOT NULL`. Portanto, a coluna remota já aceita ano desconhecido. A limitação atual foi reintroduzida no contrato da RPC da Migration 16, que rejeita `p_origin_year IS NULL`. A migration futura deve corrigir a RPC, não repetir a alteração de nulabilidade.

### Estruturas já existentes que devem ser reutilizadas

- `credit_lots.source_document_id` já existe e possui FK composta com `owner_id` para `documents`.
- `documents.sha256` já registra o hash do arquivo e é único por owner.
- `document_imports` já registra `document_id`, parser, parser_version e estado da importação, com vínculo composto de proprietário.
- `credit_lots.client_id` e o índice único parcial `(owner_id, client_id)` já existem; não criar uma segunda chave de requisição.
- `origin_year` já é anulável; `origin_month` não pode existir sem ano.
- A Migration 16 criou o índice anual indevido e a RPC v1 que exige ano, limita a origem a relato do operador e materializa ajuste negativo quando recebe valor já compensado.

### Alterações de esquema propostas

1. Remover `credit_lots_owner_origin_year_uidx`. Não substituir por outra unicidade baseada apenas no ano, tipo, modalidade, categoria ou valor.
2. Adicionar `source_item_key` nullable a `credit_lots`, com limite de tamanho e validação de conteúdo. Exigir que `source_document_id` e `source_item_key` sejam ambos nulos ou ambos preenchidos.
3. Criar índice único parcial `(owner_id, source_document_id, source_item_key)` quando os três campos forem não nulos. Isso impede repetir o mesmo item documental, mas permite itens diferentes do mesmo documento.
4. Considerar `source_import_id` nullable, com FK composta para `document_imports(id, owner_id)`. Quando a origem vier de extração automática, a RPC deverá exigir importação concluída e confirmar que ela pertence ao mesmo documento e owner. Para item identificado manualmente a partir de documento, poderá permanecer nulo, desde que a revisão humana esteja registrada.
5. Adicionar `payload_fingerprint_version` e `payload_fingerprint_sha256`, inicialmente nulos para compatibilidade estrutural, mas obrigatórios em toda nova criação pela RPC v2. O hash deve ser hexadecimal SHA-256 de 64 caracteres; a versão deve ser explícita.
6. Preservar o índice atual de `client_id`. A chave documental não substitui a idempotência da requisição.
7. Atualizar a guarda de imutabilidade para proteger `source_item_key`, `source_import_id`, versão e fingerprint, além dos campos de origem que a Migration 16 já protege.

### RPC de criação v2 e concorrência

- Criar uma RPC nova, versionada, em vez de mudar silenciosamente o contrato de parâmetros da v1.
- Receber valores monetários em centavos inteiros; converter para numeric(18,2) no servidor. Ano e mês podem ser nulos conforme a regra de domínio.
- Derivar owner exclusivamente de `auth.uid()`. Validar enums, limites, documento do mesmo owner, tipo/estado compatível e importação vinculada quando informada.
- Construir o payload canônico no servidor, calcular o SHA-256 e persistir versão + hash. Além dos campos definidos em P1.3, a revisão da RPC deve decidir explicitamente se `source_reference`, `creation_reason` e a data do movimento inicial integram o fingerprint; como são dados imutáveis ou afetam o movimento inicial, a recomendação é incluí-los para que replay divergente não seja aceito.
- Serializar replay pelo par owner/client_id. Mesmo identificador e mesmo fingerprint devolvem o lote existente; fingerprint diferente gera conflito sem mutação.
- A unicidade documental é protegida pelo índice parcial, inclusive sob concorrência. Conflito de item deve ser convertido em resposta de domínio segura, sem revelar documento de outro titular.
- Remover lock e verificação de existência por owner/ano. Não pode haver serialização global por ano.
- Criar lote e inclusão inicial na mesma transação. Falha em qualquer etapa deve reverter ambos.
- A RPC v2 não recebe `initial_compensated` e não cria ajuste negativo. O fluxo de alegação de compensação anterior permanece separado, pendente e fora do saldo utilizável até desenho e conciliação próprios.

### Duplicidade manual sem bloqueio

Para lote manual sem source_item_key, a RPC pode detectar candidatos do mesmo owner por tipo, modalidade, categoria/mercado, período, valor em centavos e origem. A proposta é retornar uma confirmação necessária, sem inserir o lote; após confirmação explícita, o cliente repete a mesma intenção com o mesmo client_id e um sinal de confirmação que não integra o fingerprint. O servidor repete a consulta e cria o lote sem fundir ou bloquear automaticamente. Os candidatos retornados devem ser limitados aos registros do owner autenticado.

### Compatibilidade e ordem de implantação

1. Criar e revisar a migration localmente; não aplicar no remoto nesta fase.
2. Incluir testes SQL/contrato para a nova RPC, constraints, owner, concorrência, rollback e replay.
3. Na migration de cutover, disponibilizar a RPC v2 e bloquear a escrita pela v1 para impedir que versões antigas continuem criando ajustes negativos ou usando o contrato anual. Leituras permanecem disponíveis; criação pode ficar temporariamente indisponível durante a janela de atualização.
4. Atualizar a ponte e a interface para v2, incluindo ano nulo, origem documental e confirmação de possível duplicidade. Remover o campo de compensação inicial do payload de criação.
5. Executar testes locais e de integração em ambiente controlado; revisar RLS, grants, SECURITY DEFINER, search_path, funções auxiliares e advisors.
6. Só então solicitar autorização específica para aplicar a migration remota. Depois da aplicação, publicar a interface e verificar criação/replay/isolamento com dados de teste autorizados.

### Rollback e proteção de dados

A migration deve ser transacional e incluir verificações prévias para confirmar que não existem duplicidades documentais antes de criar o índice. Se falhar, a transação deve deixar o banco no estado anterior. Após o cutover, não reativar a RPC v1 como rollback automático: sua semântica permite regras que P1.3 rejeitou. Em caso de falha após aplicação, manter criação bloqueada e corrigir por migration aditiva de avanço, preservando leituras e dados.

### Limites desta etapa

Este plano não autoriza criar o arquivo SQL, executar Supabase CLI, alterar grants, aplicar migration, alterar frontend, gravar dados, fazer commit/push ou publicar. Cada uma dessas ações exigirá autorização própria.

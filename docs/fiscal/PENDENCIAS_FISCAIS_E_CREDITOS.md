# Pendências do Fiscal Trader — créditos, apuração e documentos

**Data da consolidação:** 20/12/2026\
**Estado:** plano técnico de pendências; não é autorização para alterar dados, executar migrations, transmitir declarações, criar PER/DCOMP, fazer commit ou publicar.\
**Escopo:** trabalho restante para tornar os créditos históricos, saldos de abertura, importação documental e apuração mensal confiáveis de ponta a ponta.

> **Privacidade:** este documento é técnico e pode ser versionado. Não incluir CPF, nome de contribuinte, valores fiscais reais, números de recibo, DARFs, PDFs, arquivos DEC/REC, extratos ou identificadores de conta. Os dados pessoais e a reconciliação individual permanecem em histórico privado/local não versionado.

## 1. Estado confirmado do produto

| Componente | O que existe | O que ainda não está concluído |
|---|---|---|
| Núcleo de créditos Python | src/fiscal/credits.py; lotes, movimentos, saldo derivado, homologação, compatibilidade, uso/estorno e livro JSONL append-only | Sincronização direta do livro JSONL com o PostgreSQL; importação de evidência documental real |
| Modelo remoto | credit_lots, credit_movements, credit_balances; invariantes e criação atômica por RPC | Cobertura ponta a ponta de todos os movimentos e integração com apuração mensal |
| Ponte web de créditos | FiscalAuthCredito.carregar, criarLote, atualizarLote; leitura por proprietário, criação por RPC, atualização por CAS | Criar lote com origem documental real e source_document_id; movimentar utilização/estorno; reconciliação com livro Python |
| Mapeador remoto | Valida proprietário, lotes, movimentos, saldos e consistência de inclusão | fiscal-creditos-remotos.js recusa movimentos utilizacao/estorno; a carteira falha fechada quando encontra esses tipos |
| Saldos de abertura | opening_balances remoto; fluxo autenticado de leitura/inclusão/atualização; estado de conciliação | Critério final de evidência/homologação, ligação explícita com o snapshot mensal e proteção contra duplicidade com credit_lots |
| Conferência mensal | monthly_conferences como checklist | Não confundir checklist sem_operacoes/conferido com apuração tributária |
| Apuração mensal | Estrutura monthly_assessments e modelos preliminares | Cálculo persistido, memória de cálculo, fonte/hash dos insumos, consumo de saldo de abertura e créditos, recálculo cronológico e homologação |
| Importação de notas | Leitores Clear A Vista e Day Trade/Futuros; fluxo V3, parser, proveniência e RPCs em etapas próprias | Homologar extração PDF.js e upload no navegador com documentos reais; classificar corretamente modalidade e linhas; validar ponta a ponta no ambiente publicado |
| Importação de declarações | Leitura manual e fixtures JSON para o domínio de créditos | Extrair demonstrativos de IRPF em estrutura auditável, associar recibo/documento, comparar fechamento/abertura e preservar divergências |
| Backup | Exportação Fiscal + Risco + sidecar e procedimentos documentados | Homologar restauração integral dos registros remotos, documentos privados, ledger de créditos e snapshots, com conferência de hashes e idempotência |

## 2. Pendências prioritárias

### P0 — Fechar a situação da declaração retificadora fora do aplicativo

1. Consultar o Meu Imposto de Renda para confirmar que a declaração retificadora aparece no exercício correto e que o recibo é reconhecido pelo portal.
2. Consultar o extrato de processamento e eventuais pendências após o envio.
3. Não retransmitir por causa de indicador local desatualizado do PGD; usar o recibo e a consulta oficial para resolver qualquer divergência.
4. Guardar DEC, REC, PDF da declaração e PDF do recibo somente em armazenamento privado/local autorizado; não copiar para fixtures, data/, logs ou Git.

**Situação verificada em 20/12/2026 (acompanhamento ainda aberto):**

- O Portal MIR mostra o exercício **IRPF 2026 — Recepcionada**. A declaração foi reconhecida no portal, mas a tela ainda não a identifica como Processada.
- Em **Pendências de Malha**, o portal mostrou “Nenhuma pendência no momento”, acompanhado do aviso de que revisões posteriores podem gerar novas pendências.
- Em **Documentos > exercício 2026**, continuam listados somente os arquivos da declaração original, todos com emissão em 18/04/2026. Ainda não apareceu uma cópia/recibo com data da retificadora de 20/12/2026.
- Em **Extrato do Processamento**, a lista de exercícios disponível começa em 2025 e segue para anos anteriores; não oferece 2026. O extrato aberto para 2025 corresponde ao exercício 2025/ano-calendário 2024 e não serve para concluir o processamento da retificadora 2026/ano-calendário 2025.
- O PGD local já confirmou a transmissão e gerou os arquivos RETIF.DEC/RETIF.REC e o recibo em PDF, arquivados privadamente. Não retransmitir por causa da ausência temporária da cópia no Portal MIR.

**Próxima conferência:** retornar ao Portal MIR em consulta futura e confirmar se o exercício 2026 passa a mostrar a cópia/recibo da retificadora nº 1 e se há informação de processamento específica do exercício 2026. Registrar eventual mudança de situação e nova consulta de malha.

**Aceite final:** a recepção aparece no portal; os arquivos oficiais e o recibo estão preservados; quando o serviço disponibilizar o processamento do exercício 2026, a situação e eventuais pendências serão registradas no histórico privado.

### P1 — Tornar o ledger remoto utilizável de ponta a ponta


0. **Resolver o conflito de unicidade anual antes de cadastrar créditos reais:** a Migration 16 aplicada impõe UNIQUE (owner_id, origin_year). Isso impede mais de um lote no mesmo ano, mesmo quando tipo, modalidade, categoria ou mercado são diferentes. Redesenhar a chave de negócio e os testes para permitir coexistência legítima de prejuízo Day Trade, prejuízo comum e IRRF no mesmo ano, mantendo idempotência por client_id. Não remover o índice remotamente sem migration revisada, teste de regressão e autorização específica.
1. **Movimentos remotos completos:** implementar fluxo transacional e auditável para inclusao, ajuste, utilizacao e estorno. O cliente não pode gravar uma sequência parcial de movimentos. Cada operação deve validar proprietário, lote, saldo, competência, motivo e referência de estorno no servidor.
2. **Leitura completa:** ampliar mapRemote para aceitar movimentos de utilização/estorno, conferir o sinal, saldo, movimento inicial, contagem e relação entre utilização e estorno; manter fail-closed para tipos desconhecidos.
3. **Idempotência:** definir client_id para cada movimento e chave de replay; mesma requisição deve retornar o mesmo resultado, conteúdo divergente deve gerar conflito.
4. **Origem documental:** ampliar create_credit_lot_v1 e FiscalAuthCredito.criarLote para origens declaracao_irpf, darf e extrato; validar source_document_id, proprietário, hash, tipo do documento e estado de importação/revisão. O formulário web atual cria somente prejuízo Day Trade com source_kind=relato_operador; não cria prejuízo comum nem IRRF.
5. **Ano de origem desconhecido:** decidir um contrato para créditos antigos sem ano comprovado. O núcleo Python aceita origin_year=None, mas a ponte web atual exige ano inteiro. A solução deve permitir preservar a lacuna como pendência, sem liberar o uso e sem inventar data.
6. **Evidência independente:** formalizar a transição de pendente_conciliacao para homologado com documento de evidência, análise concluída, responsável, data, fonte e justificativa. O próprio relato não pode homologar o lote.
7. **Atualização concorrente:** preservar CAS por id, owner_id e updated_at; cobrir conflitos entre abas e dispositivos.
8. **Reconciliação JSONL ↔ Supabase:** definir se o ledger local será apenas backup/exportação ou fonte importável. Se houver importação, comparar IDs, eventos, sequência e hashes; nunca deduplicar apenas por valor/data.

**Aceite:** leitura, criação, atualização, utilização e estorno têm testes de unidade, RPC, RLS, concorrência, replay e restauração; a aplicação não calcula com movimento parcial ou desconhecido.

### P1 — Integrar créditos e saldos à apuração

1. **Saldo de abertura consolidado:** manter opening_balances separado de credit_lots enquanto a origem não estiver individualizada. Definir explicitamente qual saldo entra em cada modalidade/escopo e impedir que o mesmo valor seja contado duas vezes.
2. **Granularidade Day Trade/Futuros:** resolver o conflito entre o resultado mensal agregado do motor (day_trade_futuros) e o schema monthly_assessments segmentado por categoria/mercado. Não duplicar saldo em futuro de índice e futuro de dólar e não usar outro apenas para contornar constraints.
3. **Classificação fiscal:** nenhuma nota com tax_modality=nao_classificado pode alimentar uma apuração homologada. Classificação deve ser explícita, com evidência da nota, revisão humana e possibilidade de correção versionada.
4. **Operações comuns:** manter prejuízo comum separado de Day Trade, com mercado/categoria exatos. Não converter automaticamente Mercado Futuro — Outros em ações à vista ou estratégia Swing.
5. **Roll-forward:** para cada competência, persistir saldo inicial, prejuízo do mês, saldo de abertura utilizado, prejuízo do ano utilizado, saldo final, base tributável, alíquota, imposto, IRRF aplicável e hash dos dados/regras.
6. **Reprocessamento:** correção de nota, crédito ou saldo de abertura deve recalcular a competência afetada e todas as posteriores relacionadas, sem duplicar perda nem utilização obsoleta.
7. **Estados:** separar checklist mensal, apuração calculada, apuração conferida e apuração homologada. monthly_conferences.sem_operacoes não cria nem homologa monthly_assessments.
8. **DARF:** separar imposto calculado, DARF emitido, DARF pago e comprovante de pagamento. Nunca inferir pagamento pela existência de cálculo ou emissão.

**Aceite:** cada mês pode ser reconstituído por seus insumos; saldos inicial + perdas − utilizações = saldo final; o cálculo é determinístico, versionado e reproduzível por inputs_hash.

### P1 — Tratar IRRF sem misturá-lo com prejuízo

1. Modelar IRRF Day Trade, IRRF de operações comuns (incluindo Lei 11.033/2004) e outras retenções como controles distintos.
2. Determinar para cada espécie a regra de aproveitamento, competência, período de apuração, prazo e tratamento do saldo anual; não aplicar a todos os IRRF a regra de uma única modalidade.
3. No caso Day Trade, não transportar IRRF de um ano-calendário para o seguinte como se fosse prejuízo. A eventual restituição/compensação deve seguir procedimento próprio e documentação específica.
4. Registrar utilização mensal da retenção contra imposto da modalidade correspondente, saldo a solicitar e estado do pedido, sem supor que saldo declarado ainda está disponível.
5. Criar relatório de conciliação entre IRRF declarado, informes/notas, imposto apurado, pagamentos, compensações e pedidos PER/DCOMP.

**Aceite:** nenhuma retenção é somada ao saldo de prejuízo; não há dupla utilização; prazo e situação de pedidos são demonstráveis por documento.

### P2 — Completar ingestão e classificação documental

1. **DIRPF anual:** criar leitor/importador de demonstrativos mensais de renda variável e comprovantes/recibos, com revisão humana, referência de página/campo e preservação do arquivo original privado.
2. **Day Trade/Futuros:** validar o parser com PDFs reais de layouts autorizados, inclusive tabelas em várias páginas, custos, IRRF e totais; manter as regras de sinal D/C e evitar confundir resumo da nota com resultado tributável.
3. **Clear A Vista:** completar homologação ponta a ponta no navegador com PDF.js, prévia, confirmação humana, upload privado, registro de proveniência e criação da nota V3. A migration de proveniência existente não substitui o teste real do fluxo publicado.
4. **Outros layouts:** somente adicionar corretora/layout à allowlist depois de amostra, contrato, testes e confirmação da interface.
5. **Formulários manuais:** oferecer caminho próprio por tipo de documento/operação (Day Trade/Futuros, ações à vista, outras operações comuns), sem reutilizar campos de um mercado para outro.
6. **Revisão de linhas:** linhas sem ativo, modalidade, D/C ou mercado suficientes permanecem pendentes; não criar instrumentos automaticamente nem classificar por ticker isolado.

**Aceite:** hash do documento, versão do parser, linha extraída, correção manual e confirmação ficam rastreáveis; parser não salva automaticamente e não envia documento sem ação explícita.

### P2 — Relatórios, interface e alertas

1. Painel de créditos por tipo, modalidade, ano de origem, status, saldo e divergência.
2. Diferenciar visualmente saldo declarado, saldo conciliado, saldo homologado, saldo utilizado e saldo pendente.
3. Exibir motivo bloqueador quando o crédito não puder reduzir a apuração.
4. Disponibilizar memória de cálculo mensal/anual e comparação com a declaração original/retificadora, sem expor número de recibo em telas/logs desnecessários.
5. Alertar sobre competência sem nota, nota não classificada, IRRF sem conciliação, diferença entre saldo final e abertura e documentos pendentes.
6. Não apresentar simulação de crédito pendente como valor autorizado para deixar de pagar DARF.

### P2 — Segurança, backup e publicação

1. Preservar Auth, RLS, owner_id derivado da sessão e escrita por RPC/contratos previstos.
2. Testar isolamento entre proprietários, tentativa de falsificar owner_id, concorrência, replay, falhas de rede e resultado indeterminado.
3. Incluir lotes, movimentos, referências de documentos e snapshots no plano de backup; documentos permanecem em bucket privado ou cópia local protegida.
4. Testar restauração em ambiente descartável, comparar hashes/contagens e demonstrar que reimportar não duplica registros.
5. Só publicar após suíte local, teste de integração, revisão independente e confirmação de escopo; deploy automático por push não substitui homologação.

## 3. Regras de domínio que não podem regredir

- Day Trade compensa somente Day Trade; operações comuns compensam somente operações comuns.
- Prejuízo é diferente de IRRF, dinheiro em caixa ou imposto já pago.
- Prejuízo pendente/rejeitado/com análise obrigatória não reduz DARF real.
- Período de origem desconhecido permanece desconhecido; não inferir ano ou mês.
- Mercado/categoria da operação não é deduzido a partir da estratégia informal.
- Saldo consolidado de abertura não deve ser duplicado em lotes individualizados.
- Uma alteração anterior recalcula meses posteriores de forma cronológica e auditável.
- D/C, custos e IRRF devem manter semântica independente; nenhum subtotal pode ser contado duas vezes.
- Declaração processada ou ausência de aviso impeditivo do PGD não equivale a homologação definitiva do crédito.
- Não transmitir declaração, PER/DCOMP, pedido ou retificação sem autorização específica.

## 4. Sequência recomendada de execução

| Ordem | Etapa | Saída esperada |
|---:|---|---|
| 1 | Confirmar a recepção/processamento da retificadora no portal oficial | Situação externa confirmada e recibo arquivado privadamente |
| 2 | Fechar contrato de créditos remotos e movimentos | Especificação de RPCs, idempotência, documento e movimentos completos |
| 3 | Resolver saldo de abertura e granularidade mensal | Modelo sem duplicidade, com snapshots reconciliáveis |
| 4 | Integrar créditos homologados à apuração | Memória mensal/anual, consumo cronológico e hash |
| 5 | Separar e conciliar IRRF | Livro anual de retenções, uso e eventual pedido |
| 6 | Completar importadores de DIRPF e notas | Ingestão com proveniência e revisão humana |
| 7 | Homologar relatórios, backup e restauração | Evidência de ponta a ponta |
| 8 | Revisão independente e publicação | Liberação controlada da versão |

## 5. Fronteiras de autorização

Este arquivo apenas organiza trabalho pendente. Não autoriza:
- migrations fora de fiscal/supabase/drafts/ ou aplicação remota;
- alterações em registros reais, saldos, créditos ou notas;
- homologar crédito com base apenas em relato;
- usar crédito pendente para reduzir imposto/DARF;
- retificar declarações anteriores;
- enviar PER/DCOMP, pedido de restituição ou compensação;
- commit, push, deploy ou publicação.

Cada etapa de escrita exige escopo e autorização específicos, além de auditoria independente quando aplicável.

## 6. Auditoria read-only do ledger remoto — 20/12/2026

A conferência do banco remoto, migrations, policies, grants e frontend confirmou:

| Verificação | Resultado |
|---|---|
| Migration 16 | Aplicada no Supabase na versão 20261218203121 |
| credit_lots | 0 registros |
| credit_movements | 0 registros |
| credit_balances | 0 registros |
| monthly_assessments | 0 registros |
| opening_balances | 2 registros |
| monthly_conferences | 11 registros; checklist, não apuração |
| RLS | habilitada em lotes e movimentos |
| View credit_balances | security_invoker=true; leitura só para authenticated |
| RPC de criação | SECURITY DEFINER, search_path vazio, owner derivado de auth.uid(), anon sem EXECUTE |
| Movimentos diretos | INSERT revogado; sem RPC web de utilização/estorno |
| Apuração mensal no frontend | nenhuma chamada a monthly_assessments encontrada |

**Impedimentos para avançar com dados reais:**
1. UNIQUE(owner_id, origin_year) limita um lote por ano por usuário, apesar de o domínio separar tipo e modalidade.
2. A interface cria somente prejuízo Day Trade; a RPC aceita apenas relato do operador, exige ano de origem e não recebe source_document_id.
3. O mapeador remoto bloqueia movimentos de utilização/estorno; a simulação apenas deriva utilizações no navegador/exportação JSON.
4. Não há persistência de apuração mensal no frontend nem snapshots remotos com hash de insumos.
5. O teste da Migration 16 aponta para proposed-migrations/20261218120000..., enquanto o ledger remoto e o arquivo canônico usam migrations/20261218203121.... Os conteúdos SQL foram comparados e estão iguais nesta data, mas o teste deve apontar para o arquivo canônico em correção futura.

**Controles positivos:** policies usam auth.uid(); UPDATE de lotes tem USING e WITH CHECK; INSERT direto revogado; view de saldo usa security_invoker; funções de guarda não são executáveis pelo papel authenticated. Não foi observada exposição pública pelo caminho consultado.

**Testes:** 31 testes Python do núcleo de créditos, 12 testes da Migration 16 e 75 testes Node da ponte remota passaram. Eles validam o código atual; não comprovam integração de ponta a ponta nem autorização fiscal para usar créditos.

**Sequência técnica recomendada:** (1) corrigir o modelo de unicidade e o contrato do formulário; (2) ligar lotes a fontes documentais e preservar origem desconhecida como pendência; (3) criar RPCs transacionais idempotentes para uso/estorno e ampliar o mapeador; (4) persistir monthly_assessments com memória de cálculo/inputs_hash; (5) reprocessar cronologicamente, restaurar backup e fazer revisão independente. Cada alteração de código/schema/banco exige autorização específica.

## 7. Contrato proposto para criação e identidade de lotes — P1.2

**Estado:** desenho documental sujeito a revisão. Nenhuma migration, RPC, tabela, índice, registro remoto, código ou teste executável foi alterado nesta etapa.

### Decisões de domínio propostas

- Remover do modelo futuro a regra de unicidade global (owner_id, origin_year): ela impede coexistência de prejuízo Day Trade, prejuízo comum e IRRF no mesmo ano. O ano é atributo de origem, não identificador único.
- Manter client_id como chave de idempotência por proprietário. Replay com mesmo identificador e payload canônico igual retorna o lote existente; payload divergente com mesmo identificador retorna conflito e não altera dados.
- Para itens extraídos de documentos, adotar uma chave de proveniência composta por proprietário, documento e source_item_key estável. Documento sozinho não basta, pois pode conter mais de um item. Itens diferentes do mesmo PDF podem originar lotes diferentes.
- Para entrada manual sem item documental, não impor unicidade por ano, tipo, modalidade, valor ou data. Usar client_id para replay e alerta de possível duplicidade semântica para revisão humana.
- Permitir ano desconhecido como pendência: origin_year=NULL, origin_month=NULL, requires_analysis=true; sem uso em apuração até prova e homologação.
- Manter tipo, modalidade, categoria/mercado e IRRF separados. Não inferir mercado/categoria pelo nome informal da estratégia.
- Não transformar valor “já compensado” digitado pelo operador em ajuste definitivo/homologado sem evidência independente e competência identificável.

### Contrato transacional futuro

1. Servidor deriva owner_id da sessão (auth.uid()); não confia em owner enviado pelo navegador.
2. RPC valida campos, enumerações, origem, documento e item de origem; documentos precisam pertencer ao owner autenticado e estar em estado permitido.
3. Criação do lote e movimento inicial de inclusão ocorrem na mesma transação.
4. Idempotência é resolvida no servidor e protegida contra concorrência; payload igual retorna o registro existente, payload divergente conflita.
5. Falha em qualquer etapa causa rollback completo; não pode haver lote sem inclusão nem inclusão duplicada.
6. Escrita direta continua revogada; grants e RLS permanecem mínimos. Qualquer SECURITY DEFINER requer revisão de search_path, qualificação de objetos, autenticação, grants e testes de isolamento.

### Testes de contrato necessários

- Mesmo ano, mesmo owner: prejuízo Day Trade + prejuízo comum + IRRF coexistem.
- Mesmo client_id e payload idêntico: um lote e uma inclusão; payload divergente: conflito sem alteração.
- Mesmo documento e mesmo source_item_key: idempotente; mesmo documento com item diferente: aceito.
- Documento de outro owner, usuário não autenticado, owner adulterado ou chamada anon: rejeitados.
- Ano desconhecido permanece pendente e não utilizável.
- Falha parcial e requisições concorrentes não produzem órfãos ou duplicatas.
- Ajuste de saldo anterior sem documento/competência não é tratado como saldo homologado.

### Pendências para fechar o desenho

1. Especificar o formato e a estabilidade de source_item_key entre versões do parser.
2. Decidir se client_id atual é suficiente como request key ou se haverá campo separado.
3. Definir canonicalização/hash do payload para detectar replay divergente.
4. Definir alerta de possível duplicidade em lançamentos manuais.
5. Especificar prova e competência exigidas para ajustes de saldo já compensado.
6. Preparar migration revisada e plano de rollback somente após revisão independente e autorização específica.

**Próxima etapa recomendada:** revisão do contrato e fechamento das decisões abertas acima; depois, elaborar os testes de contrato e a proposta de migration como artefatos não aplicados. A alteração remota continuará bloqueada até autorização específica.

## 8. Decisões recomendadas para fechar o contrato — P1.3

**Proposta para revisão, ainda não implementada:**

1. **client_id:** reutilizar o UUID e o índice único existente por owner_id. O navegador gera uma vez por intenção e mantém o mesmo identificador nos retries. Não criar request_key separado agora.
2. **Replay:** o servidor calcula SHA-256 de payload canônico versionado (credit-lot-create:v1). Mesmo client_id + mesmo hash retorna o lote existente; mesmo client_id + hash diferente retorna conflito sem mutação. Hash não é prova fiscal.
3. **Payload:** inclui apenas atributos imutáveis da criação (tipo, modalidade, categoria/mercado, período, valor em centavos, source_kind, source_document_id e source_item_key). Owner é derivado de auth.uid(); ids gerados, timestamps e status não entram no hash.
4. **source_item_key:** usar namespace documental + exercício/competência + identificador normalizado da linha/campo fiscal + discriminadores necessários. Não usar página ou posição de extração como identidade. Guardar separadamente hash do documento, parser e versão, além do localizador para auditoria. Se não houver identidade semântica estável, exigir revisão manual.
5. **Duplicidade manual:** alerta não bloqueante por semelhança de tipo, modalidade, mercado/categoria, período, valor e origem. Nunca bloquear, fundir ou descartar automaticamente apenas por coincidência.
6. **Já compensado:** retirar esse valor do contrato de criação como movimento automático. Registrar apenas como alegação pendente, fora do saldo utilizável, até existir competência e evidência conciliadas. O mecanismo de persistência dessa alegação exige desenho próprio.

### Testes adicionais derivados

- Hash idêntico e hash divergente para o mesmo client_id.
- Normalização estável de centavos, datas, enums, nulos e ordem das chaves.
- Versionamento explícito do fingerprint; atualização do contrato não altera retroativamente fingerprints antigos.
- Mesmo item documental em reprocessamento de parser permanece idempotente; itens fiscais diferentes no mesmo documento são aceitos.
- Página/ordem do PDF muda sem alterar identidade semântica.
- Documento sem chave estável permanece em revisão manual.
- Alerta de possível duplicidade manual é não bloqueante, não altera lotes e só consulta registros do owner autenticado.
- Valor já compensado não cria movimento negativo nem reduz saldo utilizável sem conciliação.

**Bloqueio para implementação:** antes de migration, confirmar compatibilidade do índice existente com a semântica de retries, definir a representação de source_item_key para cada tipo documental realmente suportado e revisar o fluxo de ajustes históricos. Depois, testes de contrato e proposta de migration devem ser revisados independentemente. Aplicação remota exige autorização específica.


## 9. Plano da migration aditiva de identidade de lotes — P1.4

**Estado:** desenho técnico local, não aplicado. A revisão confirmou que a Migration 04 já tornou `credit_lots.origin_year` nullable. A Migration 16 não alterou essa nulabilidade; ela apenas voltou a rejeitar ano nulo na RPC v1. Portanto, a correção futura deve ocorrer no contrato da RPC, sem repetir DDL desnecessário na coluna.

### Reutilizar estruturas existentes

- `source_document_id` já existe em `credit_lots`, com FK composta por owner.
- `documents.sha256` já identifica o conteúdo do documento por owner.
- `document_imports` já armazena documento, parser, versão e estado da importação.
- `client_id` e o índice único parcial por owner já resolvem idempotência da intenção; não criar request_key paralelo.
- `origin_month` já tem constraint que exige ano quando mês está preenchido.

### Mudanças previstas na migration seguinte

1. Remover o índice único `credit_lots_owner_origin_year_uidx` da Migration 16.
2. Adicionar `source_item_key` e, se confirmado no desenho final, `source_import_id` com FK composta para a importação do mesmo owner.
3. Exigir source_document_id e source_item_key em conjunto; criar UNIQUE parcial por owner/documento/item, permitindo itens diferentes no mesmo documento.
4. Adicionar versão do fingerprint e SHA-256 calculados no servidor, obrigatórios para novas criações v2.
5. Atualizar a guarda de imutabilidade para os novos campos.
6. Criar RPC v2: ano/mês nulos permitidos conforme domínio; owner derivado de auth.uid(); valores em centavos inteiros; documento/importação validados; replay por owner/client_id e fingerprint; lote + inclusão atômicos.
7. Remover lock e bloqueio por owner/ano.
8. Não receber valor já compensado na RPC v2 nem criar ajuste negativo sem conciliação documental.
9. Para possíveis duplicidades manuais, oferecer confirmação não bloqueante consultando exclusivamente lotes do próprio owner.

### Cutover seguro

A migration deverá disponibilizar v2 e bloquear novas escritas pela RPC v1, para impedir que clientes antigos continuem usando a regra anual e o ajuste negativo automático. A interface/ponte será atualizada imediatamente depois; durante a janela, leituras permanecem disponíveis e a criação pode falhar de forma segura. Não reativar v1 como rollback automático. Falha pós-aplicação será corrigida por migration aditiva de avanço, mantendo escrita bloqueada até a correção.

### Critérios de aceite

- Prejuízo Day Trade, prejuízo comum e IRRF do mesmo ano coexistem.
- Ano desconhecido é persistido como NULL, sem mês, pendente e não utilizável.
- Mesmo client_id + mesmo fingerprint é replay; conteúdo divergente conflita.
- Mesmo documento + mesmo item não duplica; itens distintos do mesmo documento coexistem.
- Documento/importação de outro owner é rejeitado sem vazamento de existência.
- Requisições concorrentes não geram lotes ou inclusões duplicados.
- Falha na inclusão inicial reverte a criação do lote.
- Alegação de compensação anterior não reduz saldo utilizável.
- Alerta de possível duplicidade manual não funde nem bloqueia automaticamente.

### Ordem e autorização

A próxima entrega autorizável é elaborar o SQL local da migration e os testes de integração, ainda sem executar no Supabase. A migration deve ser criada pelo comando oficial `supabase migration new`, após verificar a versão/ajuda da CLI. Revisão independente e autorização específica serão necessárias antes de aplicar no remoto. Atualização da interface, commit, push e deploy também não estão autorizados por este plano.

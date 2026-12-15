# Contrato preliminar de persistencia das notas — Fiscal Trader

**Status:** desenho para revisao; nao implementado.  
**Data:** 15/12/2026.  
**Escopo:** somente documentacao local. Nao altera RPC, schema, dados, frontend, migrations oficiais ou deploy.

## 1. Principios invariantes

1. A nota local continua sendo a fonte de trabalho ate a confirmacao remota integral. Falha de rede, timeout ou resposta incompleta nao pode marcar nota como sincronizada.
2. A identidade do proprietario vem exclusivamente da sessao autenticada (`auth.uid()` no servidor). O `owner_id` local e contexto de particionamento/validacao, nunca uma autorizacao enviada pelo cliente.
3. O `client_id`/`p_client_id` e estavel para a identidade logica da nota e a versao. Reenvio da mesma versao deve ser idempotente; alteracao/correcao cria nova versao ligada por linhagem, nunca sobrescreve silenciosamente a nota anterior.
4. O contrato canonico e estrito: schema versionado, chaves exatas, limites de tamanho/colecoes, UUIDs canonicos, datas validadas e valores decimais exatos. Campos desconhecidos ou classificacao ambigua bloqueiam a transmissao.
5. O Sidecar V2 registra localmente envelope, hash canonico, journal, tentativas, fencing e quarentena. `AUTO_SEND=false` e `TRANSMISSAO_HABILITADA=false` permanecem obrigatorios. `pending` significa apenas pendente local, nao persistido no Supabase.
6. Nao conceder INSERT/UPDATE/DELETE direto nas tabelas fiscais ao navegador. Nao reativar `fiscal.create_note` legado nem alterar a Migration 12 para contornar as restricoes.
7. Um recibo remoto so e aceito quando a resposta for validada e reconciliada com `client_id`, identidade/linhagem, versao, hash do payload e identificadores remotos esperados. Divergencia vai para conflito/quarentena; nao se repete cegamente uma escrita de resultado desconhecido.

## 2. Classificacao canonica e roteamento

A classificacao local `fiscal-note-classification-v1` distingue:

- `market=a_vista`, `entry_model=acoes_a_vista_v1`;
- `market=futuros`, `entry_model=futuros_v1`;
- `tax_modality` por linha: `comum`, `day_trade` ou `nao_classificado`;
- `operational_strategy` por linha: `swing_trade`, `outra` ou `nao_informada`.

`modo=acoes_a_vista` mapeia para mercado a vista. `modo=day_trade_futuros` mapeia para futuros. A modalidade fiscal da linha nao deve ser confundida com o mercado: uma linha `day_trade` nao transforma por si so uma nota de acoes a vista em nota de futuros.

Nota com mercado/modelo desconhecido, classificacao contraditoria, modalidade nao classificada ou campos legados incompatíveis permanece local para revisao. Nao inferir mercado apenas pelo ticker, texto do PDF, corretora ou nome do arquivo.

## Regra canônica de sinais D/C — aprovada em 15/12/2026

A interpretação é documental e campo a campo. Cada valor monetário utiliza exclusivamente o seu próprio indicador D/C:

- D torna negativo somente o valor ao qual está associado; C torna positivo somente o valor ao qual está associado; zero permanece zero.
- O total líquido usa resumo.dc.total_liquido_dc; o total de conferência usa resumo.dc.total_conferencia_dc. Os indicadores podem divergir legitimamente. Não existe regra que obrigue os dois totais a ter o mesmo sinal.
- Em cada linha de Futuros, lado (C/V) identifica compra/venda; dc identifica o sinal financeiro do valor daquela linha. São dimensões independentes. Não exigir compra/D ou venda/C para Futuros.
- O valor assinado da linha deve ser calculado pelo dc da própria linha; o valor assinado de cada total deve ser calculado pelo dc daquele total. Não transportar o sinal de um campo para outro.
- Indicador ausente, inválido ou ilegível bloqueia a validação daquele campo. Nenhum campo deve ser recalculado a partir de outro sem regra formal específica.

Esta regra substitui a formulação preliminar que exigia sinais iguais para total líquido e conferência. Ela não altera retroativamente os registros existentes e não autoriza qualquer gravação remota.

## 3. Fluxo A — Acoes a vista, lancamento manual

**Situacao:** e o unico fluxo de escrita abrangido pela RPC remota atual `fiscal.create_note_v3`; ainda nao e persistencia automatica/publicada do aplicativo. O frontend publicado atualmente prepara/valida dados, mas nao deve ser descrito como sincronizando notas ate existir chamada de escrita homologada.

### Pre-condicoes

- Sessao Supabase valida e owner atual conhecido.
- Conta e corretora remotas resolvidas e pertencentes ao owner autenticado.
- `market=a_vista`, `mode=acoes_a_vista`, `source=manual`, `source_import_id=null`.
- Nota e linhas classificadas; instrumentos/tickers resolvidos no catalogo; sem classificacao ambigua.
- Payload produzido pelo adaptador V3 puro e validado novamente pelo cliente RPC.
- Limites de linhas, bytes, colecoes e componentes respeitados.
- Totais, custos, IRRF, conferencia e linhagem validados sem alterar o objeto local.

### Contrato atual conhecido

A chamada existente e `fiscal.create_note_v3` com `p_client_id`, `p_content`, `p_costs`, `p_irrf`, `p_irrf_groups`, `p_documents`, `p_position_groups`, `p_custody_transfers`, `p_supersedes_id`, `p_correction_reason` e `p_allocations`.

A funcao atual e uma RPC restrita: exige schema `fiscal-nota-v3`, acoes a vista e origem manual sem importacao. O wrapper da Migration 11 valida antes de chamar a implementacao protegida. A Migration 12 manteve a escrita direta legada revogada. A RPC nao deve ser ampliada por suposicao nem chamada para outros mercados/origens.

### Restricoes especificas das operacoes a vista

- Na RPC V3 de acoes a vista, compra exige lado `compra` e direcao `D`; venda exige lado `venda` e direcao `C`. Essa validacao pertence ao contrato de acoes a vista e nao deve ser reutilizada em Futuros.
- O adaptador normaliza o sinal sem dupla inversao quando a origem ja apresenta valor negativo. Ausencia ou conflito entre o valor local assinado e o indicador D/C do mesmo campo bloqueia.
- Mesmo no fluxo a vista, total liquido e total de conferencia sao campos independentes e cada um respeita seu proprio indicador D/C.

### Confirmacao

A nota so muda para estado remoto confirmado depois de validar o recibo V3, conferir IDs/hash/linhagem e registrar a resposta no Sidecar. Timeout ou resultado desconhecido conserva estado indeterminado e exige reconciliacao/leitura antes de novo envio.

## 4. Fluxo B — Acoes a vista importadas por PDF

**Situacao:** bloqueado para escrita remota. O adaptador reconhece valores de origem de importacao, mas os bloqueia por falta de fluxo completo de proveniencia; a Migration 11 tambem restringe a RPC atual a `source=manual` e `source_import_id IS NULL`.

### Contrato necessario antes de habilitar

1. Validar o PDF localmente e classificar explicitamente o modelo de entrada `acoes_a_vista_v1`. A senha do PDF, quando necessaria, e usada localmente e nunca persistida como dado fiscal ou enviada ao Supabase.
2. Gerar hash criptografico do arquivo original e guardar localmente a evidencia de que o documento analisado corresponde ao arquivo selecionado.
3. Fazer upload somente do arquivo original autorizado para o bucket privado `fiscal-documents`, usando caminho isolado pelo owner e nome opaco. Nao usar URL publica; nao confiar em caminho/owner fornecidos pelo cliente.
4. Criar registro de importacao e documento por operacao server-side controlada, com owner derivado da sessao, hash, tamanho, tipo, caminho privado, modelo/parser e versao do parser. O cliente nao pode fabricar `source_import_id` nem anexar documento de outro owner.
5. Validar a nota extraida contra o documento: numero/data/conta, linhas, quantidades, precos, custos, IRRF, total liquido, total de conferencia e sinais D/C. Divergencia ou campo ambiguo exige revisao humana e bloqueia commit fiscal.
6. Persistir importacao + nota + linhas + custos/IRRF + relacao documental em uma transacao atomica, com idempotencia por importacao/nota/versao e hash. A RPC deve verificar que a importacao pertence ao mesmo owner e ainda nao foi consumida por outra nota incompatível.
7. Se a transacao fiscal falhar depois do upload, manter documento em estado orfao/pendente de conciliacao com rotina segura de limpeza; nunca apagar arquivo ou nota ja confirmados por simples timeout.

### Decisao de API

Nao definir ainda nome, assinatura ou SQL da RPC de importacao. A proxima migration deve primeiro mapear as colunas/constraints atuais de `fiscal.documents` e `fiscal.document_imports`, o fluxo de upload e o ciclo de vida do objeto no Storage. A RPC atual `create_note_v3` nao e um atalho para esse fluxo.

## 5. Fluxo C — Day Trade / Futuros

**Situacao:** bloqueado para escrita remota. A classificacao local identifica `market=futuros` e `entry_model=futuros_v1`, enquanto o adaptador V3 e a funcao remota atual exigem `market=a_vista` e `mode=acoes_a_vista`.

### Contrato funcional necessario

- Preservar `modo=day_trade_futuros` e a classificacao `market=futuros`; nao converter em acoes a vista para caber na RPC existente.
- Preservar data de pregao, numero/folha da nota, conta/corretora, total liquido, total de conferencia, custos, IRRF day trade e demais campos efetivamente presentes no documento.
- Aplicar a regra documental D/C campo a campo: cada linha, total liquido, total de conferencia, custo, IRRF e demais valores utilizam seu proprio indicador; D torna aquele valor negativo e C positivo. Indicadores diferentes entre campos sao validos.
- Preservar `lado` (C/V) como direcao compra/venda e `dc` como sinal financeiro do valor da linha. Em Futuros, os dois campos nao sao intercambiaveis; qualquer combinacao observada no documento deve ser preservada.
- Preservar a diferenca entre valor bruto, custos, IRRF, total liquido e total de conferencia. Nao derivar um campo ausente a partir de outro sem regra fiscal homologada.
- Preservar a semantica do saldo de abertura/credito e dos resultados por pregao. A nota e o evento fiscal de origem; o painel mensal e o saldo de credito sao projecoes derivadas, nao novas notas.
- Nao misturar posicoes Swing Trade do modulo Risco com contratos/ajustes Day Trade de Futuros.

### Trabalho de schema ainda necessario

Antes de propor RPC ou migration, mapear DDL completo, constraints, triggers, policies e uso atual de `fiscal.notes`, `fiscal.trades`, custos, IRRF, credit lots/movements, annual/monthly assessments e documentos para notas de futuros. A existencia de tabela `trades` nao prova que ela represente corretamente a nota Day Trade/Futuros atual. O contrato precisa cobrir nota, linhas/ajustes, totais, IRRF e efeitos fiscais de forma atomica, sem duplicar o saldo de abertura ou os creditos.

A API futura deve ser distinta do caminho V3 a vista ou ser um novo contrato versionado com discriminacao estrita e testes completos. Nao relaxar `create_note_v3` para aceitar futuros sem uma revisao independente de todas as invariantes.

## 6. Leitura, sincronizacao e reconciliacao

- Leitura remota deve filtrar por owner no servidor/RLS; a UI nao pode confiar em filtro de cliente como controle de acesso.
- O adapter de leitura deve reconstruir o mesmo modelo local/canonico sem perder campos fiscais ou a linhagem das correcoes.
- A sincronizacao inicial e incremental precisa de cursor/versao/hash estaveis; conflito entre remoto e local nunca deve ser resolvido por `last write wins`.
- Uma nota remota ausente nao autoriza excluir a local. Uma nota local ausente nao autoriza excluir a remota.
- Exclusoes fiscais devem seguir fluxo de estorno/correcao auditavel, nunca DELETE em cascata disparado pela UI.
- O backup integrado deve incluir Fiscal, Risco, Sidecar/journal e versoes/hash; restauracao deve validar tudo antes de substituir qualquer estado local.
- Manter localStorage/IndexedDB como fallback durante a homologacao. A retirada do armazenamento local exige etapa e autorizacao especificas, apos restore testado.

## 7. Matriz de testes obrigatoria

### A — Manual a vista

- Payload valido aceito pela RPC atual e recibo conferido.
- `mode`, `market`, `source` e `source_import_id` fora do contrato rejeitados no cliente e no servidor.
- Owner/conta/corretora/instrumento cruzados entre usuarios rejeitados.
- `D` e `C` em total liquido e conferencia; compra/D e venda/C; sinal negativo preexistente sem dupla inversao.
- Custos em resumo versus por linha sem dupla contagem; IRRF ausente/zero/positivo/ambiguo preservados.
- Reenvio do mesmo envelope idempotente; mesmo client_id com hash diferente gera conflito.
- Timeout apos commit e timeout antes do commit tratados como resultado indeterminado e reconciliados sem duplicar.
- Correcao/substituicao exige nota anterior, linhagem e motivo; nota anterior permanece auditavel.

### B — PDF a vista

- Arquivo permitido, hash/tamanho/MIME validados e objeto em bucket privado.
- `source_import_id` falso, de outro owner, inexistente, reutilizado ou divergente rejeitado.
- Parser/versao/hash diferentes da evidencia homologada bloqueiam.
- PDF sem senha, protegido por senha, corrompido, multipagina e com paginas/linhas ambiguas.
- Diferenca entre PDF e valores extraidos bloqueia confirmacao ate revisao.
- Falha entre upload, criacao da importacao e transacao da nota nao gera nota parcial nem perda de evidencia.
- Repetir importacao do mesmo arquivo/nota nao duplica documento, importacao ou nota.

### C — Futuros / Day Trade

- `market=futuros` e `entry_model=futuros_v1` preservados; tentativa de enviar pela RPC a vista rejeitada.
- D/C, total liquido, conferencia, custos e IRRF day trade conciliados contra nota de origem.
- Credito/saldo de abertura nao duplicado na importacao da nota.
- Agregacao mensal e por pregao reproduz os valores locais homologados.
- Nota/linhas/efeitos fiscais gravados atomicamente ou integralmente rejeitados.
- RLS, idempotencia, correcoes, concorrencia, timeout e recuperacao testados como no fluxo A.

### Seguranca transversal

- `anon` nao le nem grava dados fiscais.
- Usuario A nao le nem altera dados de B, nem por UUID conhecido, `client_id`, `source_import_id`, caminho de Storage ou relacao documental.
- `owner_id` sempre derivado de `auth.uid()`; grants minimos e RLS em todas as tabelas envolvidas.
- Funcoes privilegiadas, se inevitaveis, com `search_path` vazio, validacao de sessao/owner, implementacao nao executavel diretamente e revisao independente.
- Migration 12 continua efetiva; nenhuma escrita direta legada e reabilitada.

## 8. Ordem de implementacao proposta

1. Concluir inventario read-only de DDL e fluxos remotos para as tabelas fiscais de futuros, importacao e documentos.
2. Fechar e testar o fluxo A (manual a vista) isoladamente, sem ativar envio automatico.
3. Projetar o fluxo B com Storage privado, registro de importacao e transacao fiscal atomica.
4. Projetar o fluxo C com mapeamento fiscal completo de futuros/Day Trade e conciliacao dos creditos.
5. Preparar migrations em pasta de drafts e testes em banco local descartavel; nao atualizar allowlist/checksums oficiais ate revisao e autorizacao.
6. Integrar leitura e escrita explicita atras do Sidecar V2, mantendo `AUTO_SEND=false`.
7. Homologar com dados sinteticos; depois solicitar autorizacao especifica para qualquer migration remota, teste com dado real, publicacao ou ativacao de envio.

## 9. Bloqueios atuais

- A RPC V3 atual atende somente a vista manual; o frontend ainda nao deve ser considerado sincronizador fiscal completo.
- O fluxo PDF/importacao ainda nao tem proveniencia ponta a ponta aprovada.
- O fluxo Day Trade/Futuros ainda nao tem contrato remoto validado nem mapeamento de schema fechado.
- O Sidecar V2 permanece local e sem transmissao; o teste IndexedDB real e a homologacao de recuperacao precisam ser concluidos.
- A leitura remota e a reconciliacao integral das notas ainda precisam ser especificadas.

**Conclusao:** nao existe hoje um unico endpoint seguro para gravar todas as notas. O caminho correto e manter tres fluxos explicitamente separados, reaproveitar a RPC existente apenas para a vista manual e nao alterar a Migration 12 nem habilitar envio automatico.

## 10. Adendo da auditoria remota — 15/12/2026

Este adendo complementa as secções anteriores e prevalece quando detalha limites físicos ou permissões efetivamente encontrados no projeto remoto. A auditoria foi somente de leitura.

### 10.1 Estado observado

- O histórico remoto `fiscal.schema_migrations` contém as 12 migrations oficiais esperadas, até a Migration 12.
- Nas tabelas centrais consultadas, os registros estavam zerados: `notes`, `trades`, `documents`, `document_imports`, `import_rows`, `credit_lots`, `credit_movements` e `monthly_assessments`. Não houve backfill nem migração de dados locais.
- O banco já contém relações entre notas, operações, documentos, importações, custos, IRRF, grupos de posição, créditos e apurações. A existência dessas tabelas não significa que os fluxos de gravação estejam habilitados ou homologados.

### 10.2 Domínio remoto e classificação

- `fiscal.notes.mode` aceita `acoes_a_vista` e `day_trade_futuros`; `source` aceita `manual`, `pdf_import` e `importacao_assistida`.
- O catálogo `fiscal.markets` usa os códigos `a_vista`, `fracionario`, `futuro`, `opcoes`, `outro` e `termo`. A classificação local usa `market=futuros`; a fronteira precisa mapear explicitamente `futuros` para o código remoto `futuro`. Não gravar o valor local diretamente no catálogo.
- `fiscal.trades.tax_modality` distingue `comum`, `day_trade` e `nao_classificado`. `market` e `tax_modality` são dimensões distintas; a modalidade tributária de uma linha não determina sozinha o mercado da nota.
- `fiscal.credit_lots.kind` aceita somente `prejuizo` e `irrf`; portanto, não representa diretamente o saldo de abertura de Day Trade. `credit_movements` possui eventos de inclusão, ajuste, utilização e estorno, com controles de sinal e proteção append-only. Não reutilizar um lote de prejuízo/IRRF como saldo de abertura.
- `monthly_assessments` já diferencia as modalidades `comum` e `day_trade`. `annual_statements` mantém um `payload` JSON genérico; isso não substitui um modelo operacional e auditável para o saldo de abertura e sua movimentação.

### 10.3 PDF, documentos e Storage

- O bucket `fiscal-documents` foi confirmado como privado, com limite de 52.428.800 bytes (50 MiB) e MIME types permitidos: PDF, PNG, JPEG, CSV, XLSX e XLS.
- As políticas de `storage.objects` permitem INSERT, SELECT e DELETE somente para objetos sob a primeira pasta igual ao `auth.uid()`. Não foi encontrada política de UPDATE. O fluxo deve usar upload sem substituição (`upsert=false`) e tratar colisão/reenvio por reconciliação, nunca por sobrescrita automática.
- `fiscal.documents` registra nome original, caminho, SHA-256, tamanho, MIME e status. Há unicidade por `(owner_id, sha256)`, unicidade de `storage_path`, limite de 50 MiB e verificação de que o caminho começa com `owner_id/`.
- `fiscal.document_imports` registra parser, versão, contagens, estado, relatório, hash de configuração e tentativa. `fiscal.import_rows` preserva conteúdo bruto/normalizado e localização de página/linha.
- Atenção às permissões observadas: `authenticated` possui INSERT/UPDATE em `documents` e `document_imports`; possui INSERT/UPDATE/DELETE em `import_rows`, embora um trigger bloqueie UPDATE/DELETE das linhas. RLS restringe por proprietário, mas isso não equivale a um fluxo transacional server-side. Antes de habilitar PDF, revisar/restringir essas permissões e centralizar a criação/consumo da importação em operação controlada.
- `notes`, `trades`, componentes de custo/IRRF e `note_documents` estão com leitura concedida a `authenticated`; a escrita fiscal direta permanece bloqueada no contrato da Migration 12. O fluxo de importação precisa criar nota, linhas, custos, IRRF e vínculos documentais atomicamente por API privilegiada estritamente limitada, sem conceder escrita direta nas tabelas fiscais.
- Existem constraints marcadas `NOT VALID`, incluindo vínculos de `import_rows` com notas/operações, vínculos nota-conta/corretora e nota-operação-conta, além de verificações de IRRF e hashes de componentes. Novas gravações ainda precisam respeitar as constraints; antes do cutover, documentar a validação das constraints e executar testes de integridade em banco local descartável.

### 10.4 Segurança da RPC atual

- `fiscal.create_note_v3` é `SECURITY DEFINER`, usa `search_path` vazio, exige `auth.uid()` e valida de forma estrita `mode=acoes_a_vista`, `market=a_vista`, `source=manual` e `source_import_id=null`. A implementação interna não tem EXECUTE concedido a `authenticated`; o wrapper é o único ponto autorizado para esse caso.
- O linter remoto apontou o aviso `authenticated_security_definer_function_executable` para o wrapper. O aviso deve permanecer registrado para revisão independente, apesar das proteções observadas no corpo e nos grants. Qualquer nova função privilegiada requer revisão específica de identidade, grants, search_path, transação e RLS.
- A Migration 12 continua sendo limite obrigatório: não reativar `fiscal.create_note` legado nem conceder INSERT/UPDATE direto em `notes` ou `trades`.

### 10.5 Consequências para o fluxo B

O fluxo PDF permanece bloqueado até que exista uma sequência transacional e idempotente que:
1. faça upload privado sem upsert, usando caminho opaco na pasta do owner;
2. confirme hash, tamanho e MIME do objeto enviado antes de registrar o documento;
3. crie documento e importação com owner derivado da sessão, parser/versão e configuração identificados;
4. preserve linhas de origem imutáveis e associe cada nota/operação/custo/IRRF à evidência correta;
5. consuma a importação uma única vez, validando owner, hash, conta, nota, número, data e classificação;
6. grave nota e componentes em uma única transação ou deixe a importação/documento em estado recuperável sem nota parcial;
7. trate upload órfão, timeout, repetição e duplicidade sem apagar evidência já confirmada.

As permissões atuais de INSERT/UPDATE em documentos/importações não devem ser tomadas como autorização para o frontend montar livremente esse fluxo. A API final e seus grants ainda precisam ser desenhados e testados.

### 10.6 Consequências para o fluxo C — Futuros

O modelo remoto oferece blocos reutilizáveis para notas, operações, custos, IRRF, créditos e apuração mensal, mas ainda falta fechar o mapeamento do saldo de abertura. O contrato de Futuros deve especificar a origem, o valor, a competência, a modalidade, a evidência documental, os eventos de consumo/ajuste/estorno e a reconciliação do saldo. Não classificar esse saldo como prejuízo ou IRRF para acomodar o schema existente.

---



### 10.7 Outros avisos de segurança observados

- As visões `fiscal.credit_balances`, `fiscal.notes_identity_conflicts` e `fiscal.taxable_trades` foram encontradas com `security_invoker=true` e concessão de SELECT a `authenticated`. Manter esse comportamento em futuras visões que exponham dados sujeitos a RLS.
- O linter remoto também apontou `auth_leaked_password_protection`: a proteção contra senhas comprometidas está desativada no Supabase Auth. É uma pendência de configuração de autenticação, independente do desenho das tabelas, que deve ser revisada antes da homologação de produção. Nenhuma configuração de Auth foi alterada nesta etapa.



### 10.8 Precisão sobre o saldo de abertura Day Trade

A afirmação da seção 10.2 de que `credit_lots` não representa diretamente o saldo de abertura deve ser entendida como uma incompatibilidade de mapeamento direto, e não como ausência de suporte a prejuízos Day Trade. O banco aceita `kind='prejuizo'` e `modality='day_trade'`; porém, o saldo `state.abertura` do aplicativo é um snapshot consolidado em 31/12/2025, potencialmente composto por prejuízos de mais de um ano, sem divisão por categoria de ativo. `credit_lots` exige categoria, ano de origem e fluxo de evidência/homologação de lote.

O código local confirma ainda que o saldo de abertura é utilizado como a fonte de prejuízo mais antiga, antes do pool de prejuízos gerados no próprio ano. O consumo é recalculado cronologicamente a partir das notas; não é um movimento permanente de crédito. A utilização não deve ser duplicada em `credit_movements` a cada recálculo.

A modelagem recomendada está em `docs/fiscal/MODELO_SALDO_ABERTURA_DAY_TRADE_PRELIMINAR.md`: entidade própria para o saldo consolidado, confirmação autenticada do responsável e decomposição da utilização nos snapshots mensais. O documento também registra a pendência de granularidade: `monthly_assessments` exige `asset_category`, enquanto o motor local agrega `day_trade_futuros` sem divisão por categoria. Não usar `asset_category='outro'` nem replicar o saldo por categoria como atalho.



### 10.9 Escopo da apuração mensal agregada de Futuros

O motor local usa uma única competência mensal para notas com modo `day_trade_futuros`: soma o total líquido integral da nota e calcula o IRRF diário sobre os totais dessas notas. As linhas preservam mercadoria/ticker e classificação fiscal, mas o total líquido não é rateado entre WIN, WDO ou categorias remotas.

A tabela remota `fiscal.monthly_assessments` exige `asset_category` e sua chave única inclui a categoria. Não representar a apuração agregada com `asset_category='outro'`, nem criar registros duplicados para `futuro_indice` e `futuro_dolar`. A proposta é manter a tabela atual para apurações realmente separadas por categoria e criar, após revisão, snapshots próprios por escopo agregado em `fiscal.monthly_assessment_scopes`, com chave por owner, competência e código de escopo.

Foi identificado também um bloqueio de classificação: a modalidade fiscal existe por linha, mas as funções atuais de resultado mensal e IRRF somam a nota inteira sem filtrar `tax_modality`. Até que o motor exija todas as linhas como Day Trade ou separe corretamente a apuração por modalidade, notas mistas/com linhas não classificadas devem bloquear a transmissão ao escopo agregado.

O snapshot futuro deve distinguir o saldo de abertura utilizado do pool de prejuízos gerados no próprio ano, preservar o hash dos insumos e manter IRRF retido separado do IRRF efetivamente aplicado. O tratamento do IRRF não utilizado ainda precisa de regra explícita; não descartar ou transportar saldo por suposição.

Especificação: `docs/fiscal/MODELO_APURACAO_MENSAL_AGREGADA_DAY_TRADE_FUTUROS_PRELIMINAR.md`. Nenhuma tabela ou RPC foi criada e nenhuma migration foi aplicada.

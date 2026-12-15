# Formulários manuais especializados — Etapa 2

**Status:** implementada localmente; sem alterações remotas.  
**Contrato de classificação:** fiscal-note-classification-v1.

## Formulários

A área de lançamento oferece dois formulários selecionáveis:

- **Ações à vista:** ao selecionar esse mercado, a tabela de importação Clear reproduz os dez campos da tabela do PDF, na mesma ordem: Negociação, C/V, Tipo mercado, Prazo, Especificação do título, Observação, Quantidade, Preço/Ajuste, Valor operação/Ajuste e D/C. Em um grupo separado ficam os dados complementares do aplicativo: ticker confirmado, modalidade fiscal por linha e estratégia operacional por linha.
- **Futuros / Day Trade:** mantém o formulário e o leitor genérico atuais: lado C/V, contrato, vencimento, quantidade, preço/ajuste, tipo de negócio, modalidade fiscal por linha, estratégia operacional por linha, valor da operação/ajuste, D/C e taxa.

Os formulários têm tabelas separadas. Trocar de mercado oculta o outro formulário sem apagar as linhas que ainda não foram salvas. O seletor visual define o campo legado modo para manter a compatibilidade com a aplicação atual. A seleção também determina qual leitor de PDF será usado: o leitor Clear de ações à vista ou o leitor atual de Futuros; um PDF detectado no mercado oposto é recusado sem trocar o formulário automaticamente.

## Classificação independente

Em ambos os formulários, modalidade fiscal e estratégia operacional são campos separados.

- Modalidade fiscal: comum, day_trade ou nao_classificado.
- Estratégia operacional: swing_trade, outra ou nao_informada.

A estratégia inicial é nao_informada. Não se presume Swing Trade por ser ação à vista, nem Day Trade por ser futuro. A modalidade fiscal também não é inferida pelo mercado ou pelo texto do tipo de negócio.

A compatibilidade legada permanece: common espelha comum, day_trade espelha day_trade, e modalidade não classificada permanece como string vazia no campo legado modalidade.

## Modelo de entrada gravado

As notas salvas pelo formulário de ações recebem entry_model = acoes_a_vista_v1; notas salvas pelo formulário de futuros recebem entry_model = futuros_v1. O market acompanha o mercado correspondente. Os campos legados continuam sendo gravados para não interromper leitores, backups e adaptadores atuais.

Notas históricas não são regravadas. O backup JSON conserva os campos novos. O CSV mantém as colunas anteriores e os campos canônicos acrescentados na Etapa 1.

## Importação de PDF por mercado

- Ações à vista usa o leitor especializado Clear (`pdf-import-avista.js`). As dez colunas de operações e os grupos de resumo do PDF são apresentados em campos editáveis. Os campos originais do PDF são preservados na nota sob os campos `pdf_*` e em `resumo.pdf_clear`; não são achatados no resumo legado de Futuros.
- O resumo à vista preserva os grupos Resumo dos negócios, Clearing, Bolsa, Custos operacionais e Liquidação, cada valor com seu próprio indicador D/C e a data de liquidação.
- A linha só pode ser salva depois da confirmação do ticker no campo complementar do aplicativo, além da validação de C/V, tipo de mercado, quantidade, preço, valor e D/C.
- Day Trade/Futuros continua usando o leitor genérico atual e o formulário existente, sem alteração de campos.
- A importação segue local ao navegador. PDFs digitalizados sem camada de texto continuam sem leitura automática: OCR não foi adicionado.
- A origem PDF continua bloqueada para gravação remota V3 enquanto não existir proveniência completa de documento/importação (`documents`, `document_imports`, hash e `source_import_id`).

## Limites desta etapa

- O leitor Clear à vista é específico do layout reconhecido; não deve ser apresentado como parser universal de qualquer corretora ou modelo de nota.
- Nenhuma regra de apuração ou compensação foi alterada. A separação do cálculo comum e Day Trade por linha continua reservada à Etapa 4.
- A modalidade fiscal por operação é gravada, mas ainda não é consumida pelo cálculo do DARF: o painel segue agrupando pelo modo legado da nota. Assim, o DARF de notas em que a modalidade de alguma linha não corresponda ao agrupamento legado da nota, ou esteja não classificada, não deve ser tratado como definitivo até a Etapa 4.
- Nenhuma transmissão remota, RPC, migration, gravação no Supabase, commit, push ou deploy foi executado.
- O campo legado modo = day_trade_futuros é mantido por compatibilidade, embora o seletor visual passe a chamar o mercado simplesmente de Futuros. A modalidade fiscal efetiva está no campo separado da linha.

## Arquivos centrais

- site-fiscal/index.html: seletor de mercado, formulários separados, gravação do modelo de entrada e estratégia por linha.
- site-fiscal/fiscal-nota-classificacao.js: preserva estratégia operacional explicitamente informada e usa nao_informada como fallback conservador.
- tests/fiscal_nota_v2.test.js: salvamento e estrutura dos formulários, inclusive nota de ações à vista.
- tests/fiscal_nota_classificacao.test.js: integração do modelo de entrada.
- tests/section3_functional.test.mjs: compatibilidade com o fluxo de apuração existente.

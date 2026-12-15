# Etapa 3 — Leitores de PDF por mercado

## Escopo entregue

A importação passa a distinguir dois caminhos após uma única extração local do PDF pelo PDF.js:

- **Clear ações à vista — `clear_avista_v1`**: `site-fiscal/pdf-import-avista.js`.
- **Clear Day Trade/futuros**: permanece no leitor existente `site-fiscal/pdf-import.js`.

O módulo novo recebe somente o layout textual já extraído. Não lê o arquivo PDF, não acessa DOM, rede, Supabase ou armazenamento. A interface escolhe o leitor por meio do cabeçalho específico, sem executar duas extrações do mesmo documento.

## Contrato do leitor à vista

Versão do layout: `clear_avista` / `1`. Versão do parser: `1.0.1`.

O leitor identifica as colunas de negociação da nota Clear à vista: negociação, C/V, tipo de mercado, prazo, especificação do título, observação, quantidade, preço/ajuste, valor da operação/ajuste e D/C. Cabeçalhos repetidos em páginas subsequentes são reconhecidos para continuar a leitura da tabela.

Cada operação preserva os campos extraídos e mantém classificação separada:
- mercado: ações à vista;
- modalidade fiscal: não classificada;
- estratégia operacional: não informada.

A especificação do título não é convertida em ticker. Quando houver um ticker explícito e único na especificação, ele é apenas um candidato informativo. O campo de instrumento no formulário permanece vazio até a confirmação humana no catálogo. A ausência de ticker impede a gravação da linha pelo validador do formulário, em vez de criar um instrumento ou usar uma inferência.

## Resumo financeiro

O resumo próprio do documento à vista aparece em uma prévia temporária, com grupos separados:

- Resumo dos negócios;
- Clearing;
- Bolsa;
- Custos operacionais;
- Liquidação.

Taxas, emolumentos, impostos, IRRF e valores de liquidação não são somados nem tratados como dedutibilidade fiscal. Os valores transcritos não são resultado de apuração. O resumo não é copiado para os campos legados do resumo de futuros, pois esses campos têm semântica diferente. A prévia é eliminada ao iniciar outra importação ou limpar a interface; não é persistida na nota.

## Segurança e bloqueios

- O leitor novo aceita nesta versão somente o cabeçalho Clear CTVM e operações com tipo de mercado `VISTA` ou `FRACIONARIO`.
- PDF de outro broker ou tabela incompatível não deve preencher o formulário à vista.
- O leitor genérico bloqueia o cabeçalho específico spot e também bloqueia tabelas legadas cuja única evidência sejam tickers de ações. Não sugere mais ações à vista por ticker isolado.
- O leitor genérico continua dedicado a Day Trade/futuros. O leitor à vista não classifica modalidade fiscal nem estratégia operacional.
- A importação somente preenche os campos não salvos após confirmação quando há dados anteriores no formulário. Não salva automaticamente.
- O diagnóstico estrutural do leitor spot é versão 3 e exclui texto bruto, valores, ticker, nome, CNPJ e senha.

## Testes e evidências

Os testes de unidade cobrem cabeçalho/colunas, uma operação Clear, dados gerais, resumo em grupos separados, valores brasileiros, ticker candidato sem autopreenchimento, bloqueios de broker/layout, diagnóstico sem valores pessoais e tabela com cabeçalho repetido em mais de uma página. Há testes cruzados demonstrando que o leitor genérico recusa o layout à vista.

A fixture de regressão reproduz os textos e as coordenadas das colunas e dos valores extraídos da página de exemplo Clear à vista, incluindo alinhamento à direita dos campos numéricos, cabeçalho de identificação em duas linhas, CNPJ intercalado no fluxo de texto e rótulos abreviados do resumo. O cenário de múltiplas páginas é adicional e sintético.

### Homologação da amostra Clear

Foi executado o parser com o layout textual e as coordenadas da página original extraídos para análise. O leitor reconheceu `clear_avista_v1` e identificou a corretora, número da nota, folha e data do pregão. Reconheceu uma compra à vista, com quantidade, preço, valor e D/C conferidos contra a página. Os grupos de negócios, Clearing, Bolsa, custos operacionais e liquidação também foram conferidos, incluindo o total CBLC e o líquido para liquidação. Não houve erro de parsing. Como o título não contém ticker explícito, o instrumento permaneceu em branco e foi emitido o aviso para confirmação no catálogo; modalidade fiscal e estratégia continuaram sem classificação.

**Limite desta homologação:** o layout efetivamente usado no teste do parser foi extraído da página original com uma ferramenta de leitura de PDF e passado ao contrato do leitor. Não foi possível executar os bytes originais pelo PDF.js dentro do navegador nem confirmar visualmente a prévia na interface nesta sessão. Portanto, a extração estrutural e a interpretação dos campos foram homologadas contra a amostra real, mas a abertura ponta a ponta no navegador/PDF.js continua pendente. Nenhuma nota foi salva.

Variações de layout, fontes, páginas digitalizadas e outros brokers devem ser validadas com novas amostras antes de ampliar a allowlist de corretoras.

## Fora do escopo

Nenhuma regra de cálculo fiscal foi alterada nesta etapa. O agrupamento e a apuração por operação continuam dependendo da Etapa 4. Nenhum dado foi gravado remotamente; nenhuma migration, RPC, upload de PDF ou chamada ao Supabase foi executada. Sem commit, push ou deploy nesta etapa.

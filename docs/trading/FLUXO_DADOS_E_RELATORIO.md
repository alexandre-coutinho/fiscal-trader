# Página Sinais — fluxo manual de dados e relatório

## Decisão de produto

A página Sinais funcionará sem banco de dados e sem persistência de dados de trading. O operador controla a importação e o arquivamento diário.

## Entrada de dados de mercado

1. O operador extrai manualmente os históricos necessários no Profit Pro instalado no Windows.
2. O operador salva os arquivos exportados em sua pasta do Google Drive.
3. Na página Sinais, seleciona e importa os arquivos pelo seletor de arquivos do navegador.
4. A aplicação valida formato, ativo, período, timeframe, integridade, duplicidades, lacunas e estado de ajuste antes de calcular qualquer sinal.
5. Os cálculos D-061 e o cruzamento com os dados fundamentalistas acontecem localmente no navegador, somente em memória.

A estratégia D-061 exige séries D1 e H1 fechadas e coerentes. A especificação dos CSVs nativos do Profit Pro e o primeiro importador local estão documentados em IMPORTACAO_CSV_PROFIT_PRO.md. M30 é aceito como série separada e não é convertido automaticamente em H1.

## Privacidade e persistência

- Nenhum dado importado será enviado a backend, Supabase ou serviço externo.
- Não usar banco de dados, localStorage, sessionStorage, IndexedDB, cookies de aplicação ou cache persistente para armazenar arquivos, candles, indicadores, rankings ou relatórios.
- Não integrar Google Drive API, OAuth ou sincronização automática. O Drive é usado pelo operador antes e depois da sessão, fora da aplicação.
- Os dados existirão apenas na memória da aba durante a sessão. Recarregar/fechar a página encerra a sessão e exige nova importação.
- Deve existir ação explícita para limpar os dados e os resultados mantidos em memória.

## Relatório diário

- Depois de validar os arquivos e executar os cálculos, a página produzirá um relatório diário consolidado em uma única página.
- O relatório terá layout específico de impressão, formato A4, com data/hora de geração, fontes, período e ativos importados, situação do D-061, ranking fundamentalista, oportunidades candidatas e avisos de qualidade/indisponibilidade.
- O relatório deve distinguir sinais técnicos, classificação fundamentalista e oportunidades que combinam os dois critérios.
- O preço de entrada e o stop são referências técnicas calculadas pelo motor integrado; o P/L não gera preço de compra nem sinal.
- O operador usará a impressão do navegador para imprimir ou salvar o relatório e arquivá-lo manualmente no Google Drive.
- O aplicativo não salvará relatórios, não os enviará ao Drive e não manterá histórico.

## Falhas e bloqueio seguro

Arquivos inválidos, dados incompletos, ajuste desconhecido, timestamp ambíguo, falta de histórico de aquecimento, fundamento ausente/desatualizado ou falha de cálculo devem ser apresentados como indisponíveis. A página não deve inventar valores, completar candles, usar silenciosamente dados antigos ou emitir oportunidade quando um requisito essencial não estiver validado.

## Limites

Este fluxo não altera o D-061, não autoriza execução automática, corretora, OMS ou OCO, não altera o núcleo fiscal e não cria migrations, tabelas, RPCs ou serviços remotos.

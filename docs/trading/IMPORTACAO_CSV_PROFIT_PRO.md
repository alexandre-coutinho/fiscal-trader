# Importação de CSV nativo do Profit Pro

## Formatos observados

A especificação foi conferida em exemplos reais de PETR4, BBAS3 e VALE3 no repositório histórico `robo-swing-trade-sinais-piloto/data/fontes_originais`.

| Timeframe | Campos | Estrutura |
|---|---:|---|
| D1 / Diário | 8 | ticker;data;abertura;máxima;mínima;fechamento;volume financeiro;quantidade |
| H1 / 60 minutos | 9 | ticker;data;hora;abertura;máxima;mínima;fechamento;volume financeiro;quantidade |
| M30 / 30 minutos | 9 | ticker;data;hora;abertura;máxima;mínima;fechamento;volume financeiro;quantidade |

Características:
- Sem cabeçalho.
- Delimitador `;`.
- Data `DD/MM/AAAA`; hora `HH:MM:SS`.
- Decimais com vírgula e, quando necessário, ponto de milhar.
- Alguns volumes financeiros aparecem em notação científica, por exemplo `1,002719339E10`.
- Um ativo por arquivo.
- A ordem de exportação observada é decrescente; o parser normaliza a série em ordem cronológica crescente.
- UTF-8 e BOM UTF-8 são aceitos.

## Ajustes corporativos — declaração obrigatória

O conteúdo do CSV não registra as opções do Profit Pro. O operador declara, para cada lote importado:
1. Dividendos, juros e bonificações (Ctrl+J).
2. Splits e grupamentos (Ctrl+K).

A seleção vale para todos os arquivos do lote. Arquivos com perfis diferentes devem ser importados em lotes separados. A configuração atual da plataforma não é evidência da configuração de exportações anteriores.

Os dois estados são preservados separadamente. Um perfil misto (uma opção ligada e outra desligada) não é silenciosamente convertido em `raw` ou `adjusted`; até validação específica, esse perfil bloqueia a elegibilidade automática no D-061. D1 e H1 precisam ter perfis idênticos.

## Validações do importador

- Timeframe informado explicitamente pela área de seleção, pois H1 e M30 têm a mesma quantidade de colunas.
- Quantidade de campos, ticker único por arquivo, data/hora válida e ausência de data/candle futuro.
- OHLC positivo e coerente.
- Volume financeiro finito e não negativo; quantidade inteira não negativa.
- Rejeição de candles duplicados.
- Ordenação cronológica.
- O candle intradiário incompleto mais recente pode ser descartado; candle incompleto anterior bloqueia o arquivo.
- Para D1, a barra da data corrente é tratada como incompleta e descartada.
- Nenhum candle é sintetizado; lacunas permanecem lacunas.
- D1, H1 e M30 são mantidos como timeframes distintos. M30 não é agregado automaticamente para H1.

## Arquitetura e privacidade

- Implementação em `site-fiscal/sinais-import.js`, sem chamadas de rede ou bibliotecas externas.
- Interface em `site-fiscal/sinais.html`, protegida pelo fluxo de autenticação existente.
- Arquivos e candles permanecem em memória na aba. A sessão oferece limpeza explícita e é apagada quando a autenticação termina.
- Nenhum dado de trading é gravado em Supabase, banco, `localStorage`, `sessionStorage`, IndexedDB ou Drive.
- O SDK/Auth existente continua sendo utilizado somente para validar a sessão de acesso ao produto; o módulo importador não acessa o cliente Supabase.

## Testes e limites desta etapa

- 7 testes unitários Node para formatos, parsing numérico brasileiro, notação científica, timezone BRT, perfil de ajuste, candles incompletos, duplicidade e bloqueios.
- Validação do parser contra 5 exemplos reais: PETR4 H1 (4.010), PETR4 D1 (498), PETR4 M30 (1.844), BBAS3 H1 (3.600) e VALE3 D1 (497) candles.
- A etapa entrega importação e inventário de séries. Ainda não calcula D-061 no navegador, não calcula fundamentos, não gera oportunidades nem relatório diário.
- A validação visual em navegador e a integração do formato de ajuste com o contrato do motor permanecem pendentes.

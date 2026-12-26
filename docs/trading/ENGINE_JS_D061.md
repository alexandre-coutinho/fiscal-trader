# Motor JavaScript D-061, dimensionamento D-070 e snapshot D-081

## Escopo implementado
- Execucao exclusiva no navegador, em memoria, sem rede ou persistencia de dados de trading.
- Adaptacao dos datasets Profit Pro importados manualmente para o contrato D1/H1.
- Mapeamento do ajuste: Ctrl+J e Ctrl+K ambos desligados = raw; ambos ligados = adjusted; perfil misto bloqueia a analise.
- Filtro direcional D1 por EMA 9/21/50, com elegibilidade temporal estrita.
- ATR(14) de Wilder no H1.
- Estrutura de pivos 2+2 e classificacao HL/LH.
- Detectores Pullback, Rompimento Direto e Rompimento com Reteste.
- Varredura limitada ao ultimo H1 fechado e filtro D1 aprovado.
- Dimensionamento D-070: preco e stop arredondados por half-up ao centavo; risco por acao; orcamento dinamico obrigatoriamente informado pelo saldo disponivel da pagina Risco (sem fallback fixo; saldo zero gera sinal nao executavel); quantidade inteira maxima via divisao decimal; compra bruta; saldo nao utilizado; Stop Gain +1R; variacoes percentuais e perda/ganho brutos.
- A pagina Sinais recebe o saldo calculado de Risco por BroadcastChannel entre abas da mesma origem. O valor e transmitido somente em memoria; nao usa localStorage, sessionStorage, IndexedDB, URL, backend ou Supabase para dados de trading. Risco permanece aberto, publica atualizacoes/heartbeat e Sinais bloqueia o dimensionamento quando a comunicacao ou o saldo ficam indisponiveis. O acesso e filtrado pelo mesmo usuario autenticado.
- Campos de custos, encargos e slippage permanecem indisponiveis. A qualidade MPQS permanece explicitamente pendente de calibracao.
- Snapshot D-081 imutavel com alinhamento D1 (fechamento e EMAs), RSI/Estocastico, setup e estrutura, origem, ajuste e instante de captura.
- A pagina apresenta o dimensionamento e permite expandir o retrato D-081. Nenhuma ordem e enviada ou simulada.

## Paridade e testes
- 12 cenarios golden estruturais dos tres detectores, gerados pelo motor Python.
- 3 cenarios golden ponta a ponta do scanner D-061, com os mesmos indices, ATR, stop bruto e risco bruto do Python.
- 4 cenarios golden de dimensionamento D-070: base, arredondamento, quantidade nao executavel e orcamento personalizado.
- 3 sinais golden com comparacao do rascunho D-070 e snapshot D-081 completos, campo a campo, incluindo os valores numericos.
- node --test tests/sinais_engine.test.cjs tests/sinais_import.test.cjs: 18 testes aprovados.
- pytest -q tests/trading_signals: 356 aprovados, 3 ignorados.

## Verificacao com CSVs reais
- PETR4: 127 candles D1 e 923 H1 foram importados e avaliados em uma verificacao tecnica; JavaScript e Python retornaram a mesma lista vazia no ultimo candle.
- Nessa verificacao, Ctrl+J/Ctrl+K recebeu perfil uniforme ficticio (ambos desligados), apenas como metadado tecnico. Isso nao prova o perfil usado na exportacao historica e nao habilita uso operacional desse resultado.

## Limites restantes
- A tela de acesso e o layout desktop/mobile foram verificados no Chrome sem autenticacao real. A importacao depois do login ainda precisa de teste manual em sessao autenticada.
- Exportacoes cuja configuracao historica de ajustes esteja comprovada ainda precisam ser verificadas.
- M30 permanece separado; nao e convertido automaticamente para H1.
- Relatorio diario A4 e camada fundamentalista/ranking point-in-time ainda nao foram implementados.
- A qualidade MPQS nao recebe nota ou classificacao ate que pesos, cortes e base real estejam aprovados.

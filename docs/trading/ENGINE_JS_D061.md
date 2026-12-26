# Motor JavaScript D-061, dimensionamento D-070 e snapshot D-081

## Escopo implementado
- Execucao de importacao, candles, indicadores, analise e sinais exclusivamente no navegador e em memoria; os dados de trading nao sao enviados nem persistidos. A unica consulta remota adicional e o saldo agregado de Risco, por RPC separada e somente leitura.
- Adaptacao dos datasets Profit Pro importados manualmente para o contrato D1/H1.
- Mapeamento do ajuste: Ctrl+J e Ctrl+K ambos desligados = raw; ambos ligados = adjusted; perfil misto bloqueia a analise.
- Filtro direcional D1 por EMA 9/21/50, com elegibilidade temporal estrita.
- ATR(14) de Wilder no H1.
- Estrutura de pivos 2+2 e classificacao HL/LH.
- Detectores Pullback, Rompimento Direto e Rompimento com Reteste.
- Varredura limitada ao ultimo H1 fechado e filtro D1 aprovado.
- Dimensionamento D-070: preco e stop arredondados por half-up ao centavo; risco por acao; orcamento dinamico obrigatoriamente informado pelo saldo disponivel da pagina Risco (sem fallback fixo; saldo zero gera sinal nao executavel); quantidade inteira maxima via divisao decimal; compra bruta; saldo nao utilizado; Stop Gain +1R; variacoes percentuais e perda/ganho brutos.
- Sinais consulta diretamente `fiscal.get_risk_budget_v1()` por `FiscalAuthRisco.consultarSaldoDisponivel`. A RPC usa `SECURITY INVOKER`, `auth.uid()` e RLS; somente `authenticated` pode executa-la. Retorna exclusivamente saldo, completude, motivo e `updated_at`, nunca `risk_state`, posicoes, movimentos ou notas. A tela atualiza a cada 15 segundos e bloqueia o dimensionamento se a consulta falhar ou o saldo estiver incompleto. Nao exige Risco aberto em outra aba. A consulta nao grava dados e nao persiste informacoes de trading.
- Campos de custos, encargos e slippage permanecem indisponiveis. A qualidade MPQS permanece explicitamente pendente de calibracao.
- Snapshot D-081 imutavel com alinhamento D1 (fechamento e EMAs), RSI/Estocastico, setup e estrutura, origem, ajuste e instante de captura.
- A pagina apresenta o dimensionamento e permite expandir o retrato D-081. Nenhuma ordem e enviada ou simulada.
- Otimizacao de desempenho (26/12/2026): a busca do ultimo gatilho evita percorrer historicamente todos os candles para os detectores Pullback e Rompimento Direto, preservando a regra de primeira emissao por par de pivôs; o resultado tecnico por par D1/H1 imutavel e preparado uma vez e mantido em `WeakMap` somente na memoria da aba. Alteracoes do saldo recalculam apenas o dimensionamento D-070; a consulta periodica nao re-renderiza sinais quando saldo, usuario e estado de disponibilidade nao mudam. A avaliacao D1 duplicada da interface foi removida. Os formatadores de data BRT do importador e os formatadores numericos/data da interface sao reutilizados. Nenhum cache de trading e persistido.

## Paridade e testes
- 12 cenarios golden estruturais dos tres detectores, gerados pelo motor Python.
- 3 cenarios golden ponta a ponta do scanner D-061, com os mesmos indices, ATR, stop bruto e risco bruto do Python.
- 4 cenarios golden de dimensionamento D-070: base, arredondamento, quantidade nao executavel e orcamento personalizado.
- 3 sinais golden com comparacao do rascunho D-070 e snapshot D-081 completos, campo a campo, incluindo os valores numericos.
- Regressao direcionada atual (FiscalAuth RPC, Risco, motor e importador): 190 testes Node aprovados, sem falhas.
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

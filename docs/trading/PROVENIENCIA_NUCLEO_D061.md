# Proveniência — núcleo técnico D-061

## Origem
- Repositório-fonte: alexandre-coutinho/robo-swing-trade-sinais-piloto.
- Commit-fonte auditado: dac3e87 (branch main).
- Extração realizada da cópia Windows, sem alterar nem remover os arquivos de origem.
- Escopo: modelos de mercado, indicadores, estrutura, setups, análise de mercado, snapshot, contrato de sinal, dimensionamento e scanner/backtest necessário.
- Excluídos: Telegram/outbox, ciclo operacional, agendadores, Profit Web/CDP, integrações de corretora/ordens e protótipos não homologados.

## Arquivos de código e hashes SHA-256 na origem
| Origem | Destino no Fiscal Trader | SHA-256 da origem |
|---|---|---|
| src\shared\errors.py | src\trading_signals\shared\errors.py | 7FC762D91322AC5BBF87405F0F22FC1B8CA7348B627FB9C8CF3F4E2A9ECBA169 |
| src\shared\market.py | src\trading_signals\shared\market.py | C83D67298CC6D9A9295FE925D0EC66E1218D16089A0A5CA2E0A2518CAD9AE98C |
| src\shared\market_data.py | src\trading_signals\shared\market_data.py | 8F59E8BCB21374FEA226632D65AEAB0AE948CE9D0213B8FFC9F3B6EEEC49F917 |
| src\shared\model.py | src\trading_signals\shared\model.py | 25BABBA3A7B2FF0935707D6896FFBD45B4585BEF72E72658EFCEB655E7B5D059 |
| src\risk\sizing.py | src\trading_signals\risk\sizing.py | 63F82FA3A7CBBEFAAD128AB48EFC8BE830341A1C8EAFFA4D154F56C2916F8C68 |
| src\risk\ports.py | src\trading_signals\risk\ports.py | 01EC6C32B6149E5FB3ED30C792AE59A7DA6266FA6AD7509F3E4B31E9DFA0D4E6 |
| src\risk\backtest.py | src\trading_signals\risk\backtest.py | B453F7E00825D06B93CA9F28C37E34673070179C9EF2CD32E63C102CE39D3D04 |
| src\robo_swing_trade_b3\errors.py | src\trading_signals\engine\errors.py | AA9756E0328A33A804A6349E7FF54F68ABB27A4797C00256507F40576E855685 |
| src\robo_swing_trade_b3\indicators.py | src\trading_signals\engine\indicators.py | 3395974A38424404016888608D8EAF1C687CAB83AF91535E876E734AD3DBB17F |
| src\robo_swing_trade_b3\structure.py | src\trading_signals\engine\structure.py | AD601809795FF98D1CE5E2992DC6AC3554C276017B608172B66E3C1C3D8E88A3 |
| src\robo_swing_trade_b3\setups.py | src\trading_signals\engine\setups.py | 62587EBFEFC717925AFF923D4AB80EDE9822C7E1DE3962AF523229F241BC334F |
| src\robo_swing_trade_b3\market_structure.py | src\trading_signals\engine\market_structure.py | 484876D1311BD9DA1C5B22292C754A1435601A2F3F69674A34F21DAED8B1C65B |
| src\robo_swing_trade_b3\signals.py | src\trading_signals\engine\signals.py | EED4DEF9E981D5307438B5A65DEB209DE73E17919DF00E9AAF15FDD6EB28EB08 |
| src\robo_swing_trade_b3\snapshot.py | src\trading_signals\engine\snapshot.py | 1D0E458E2A9FFC54F0348796DB6157EC59F7E70066A9571C4B5614159B6556AA |
| src\robo_swing_trade_b3\backtest.py | src\trading_signals\engine\backtest.py | 2BAD19FFF19DC92123B14C7F6E7272B2E5FB0F0B51FACCD8E76A132263AFAEBE |

## Testes unitários extraídos
| Origem | SHA-256 da origem |
|---|---|
| tests\test_market_data.py | AFF59AEB71B003A99CBA2501B8BC9B058DFAA5F2234A8DBE890DA2DC5C34AE04 |
| tests\test_indicators.py | E1C368FAE0C36E227C5A5FD2A76C9CFB039B781EB62381F37114B2BFFFBAC8AE |
| tests\test_structure.py | 66D902CB06FD7F9585D0153B863CDDE6B6829A41AF4A643B2FCF20E051636EEF |
| tests\test_setups.py | 977049D04C167B6C6F8FB0AF844C7E530A661C9B3E925CD7EAE736A7EF152410 |
| tests\test_market_structure.py | 3CB98767DE921D8ED5C6963EA95FF4B12AE54D25CD189C4D1BB3F31D9307FDFA |
| tests\test_signals.py | FA656B06254B22D8CFE969948C8560D62CDEED83DF4C11F7ED63C088AD67CB09 |
| tests\test_snapshot.py | 3CFE4737EF36FC306194610A8DC660BBF1D260116AE32D0A0A5D1F28D07F38A2 |
| tests\test_risk_sizing.py | 52954AD8E0157109BE20A516BF26151A90298C439D0A71E388887DD383E8958A |
| tests\test_backtest.py | 5D3FE2249624DBC024DAFCEDAC337EA9275E52952F7F3EA27148331FEC821F1A |

## Adaptações
- Imports absolutos shared.* e risk.* foram isolados sob trading_signals.shared.* e trading_signals.risk.*.
- Os imports relativos de mercado do motor são mantidos por facades locais engine/market.py e engine/market_data.py.
- O namespace extraído não importa o pacote fiscal nem usa caminhos do repositório-piloto em tempo de execução.
- Os arquivos de teste foram copiados para tests/trading_signals/ e tiveram apenas as raízes dos imports ajustadas.

## Fluxo de dados definido para a página Sinais
- O operador fará a extração manual dos dados no Profit Pro, armazenará os arquivos no Google Drive e os importará pela interface Sinais.
- O processamento será exclusivamente no navegador e em memória durante a sessão. Nenhum arquivo, candle, indicador, ranking ou relatório será persistido em banco de dados, Supabase, localStorage, sessionStorage ou IndexedDB.
- Não haverá integração automática com Google Drive, API de nuvem, upload para servidor ou histórico de relatórios no aplicativo.
- A saída será um relatório diário de página única, preparado para impressão em A4. O operador imprimirá/salvará o arquivo e fará seu arquivamento manual no Drive.

## Estado de implementacao da pagina Sinais
- Importador JavaScript dos CSVs Profit Pro implementado, com 9 testes e validacao pontual de 5 arquivos historicos de exemplo.
- Motor JavaScript D-061 integrado a pagina, com comparacao Python/JS em 12 cenarios estruturais e 3 cenarios ponta a ponta do scanner.
- Dimensionamento D-070 integrado: orcamento automatico obtido do saldo disponivel calculado na pagina Risco, quantidade inteira, arredondamento comercial half-up, Stop Loss, Stop Gain +1R, valores brutos e indisponibilidades explicitas. Nao existe valor fixo de fallback; saldo zero produz sinal nao executavel.
- Snapshot D-081 integrado na apresentacao: filtro D1/EMAs, RSI/Estocastico, setup e estrutura, origem e ajuste.
- Sinais consulta diretamente `fiscal.get_risk_budget_v1()` por RPC autenticada e somente leitura. A funcao usa `SECURITY INVOKER`, `auth.uid()` e RLS, permite execucao apenas a `authenticated` e retorna somente saldo, completude, motivo e `updated_at`. Nao expõe `risk_state`, posicoes, movimentos ou notas; nao altera tabelas nem persiste dados de trading. Sinais atualiza a cada 15 segundos e bloqueia o D-070 quando o saldo estiver incompleto. Nao exige manter Risco aberto em outra aba.
- Fixture Python/JavaScript D-070/D-081 cobre quatro casos de dimensionamento e tres sinais completos; testes comparam todos os campos e valores.
- Regressao direcionada atual (FiscalAuth RPC, Risco, motor e importador): 189 testes Node aprovados, sem falhas. Suite Python previamente validada: 356 aprovados e 3 ignorados.
- Chrome desktop e mobile verificados sem autenticacao real; a importacao apos login ainda requer teste manual em sessao autenticada.
- CSVs reais de PETR4: 127 candles D1 e 923 H1 aceitos. A verificacao tecnica usou perfil uniforme ficticio (Ctrl+J/Ctrl+K ambos desligados); nao comprova a configuracao historica exportada.
- Permanecem pendentes: teste autenticado, perfil de ajuste historico comprovado, relatorio diario A4 e camada fundamentalista/ranking point-in-time.
- O fluxo continua manual Profit Pro -> Google Drive -> importacao local -> calculos em memoria -> impressao/salvamento A4 pelo operador -> arquivamento manual no Drive.
- Esta extracao nao altera o D-061 de origem, nao autoriza ordens e nao altera o Supabase ou o repositorio piloto.

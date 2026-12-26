# Instruções para agentes — Fiscal Trader

## Escopo e arquitetura
- Este repositório mantém o núcleo fiscal, as integrações Supabase existentes e a interface web estática em `site-fiscal/`.
- A página **Sinais** passa a ser uma página adicional do produto Fiscal Trader, hospedada exclusivamente em `site-fiscal/`; seu código de integração e apresentação será desenvolvido neste repositório.
- A página Sinais é um módulo de mercado/trading informativo e isolado. Sua presença neste repositório não incorpora dados de trading ao núcleo fiscal nem altera a finalidade dos módulos fiscais.
- A partir desta decisão, o Fiscal Trader será o repositório de trabalho da página Sinais e do módulo de integração técnica/fundamentalista necessário a ela. O piloto `robo-swing-trade-sinais-piloto` permanece preservado como origem histórica do motor D-061, backtests, experimentos e evidências.
- Fica autorizada a extração seletiva e rastreável do código puro necessário para reproduzir/consumir os sinais D-061, seus modelos, indicadores, setups, estrutura, dimensionamento, scanner estritamente necessário, testes correspondentes e documentação normativa. A extração deve ocorrer para um namespace próprio e isolado em `src/`, sem importar arquivos do outro repositório em tempo de execução.
- Não copiar o repositório inteiro. Ficam fora da extração, salvo decisão posterior específica: Telegram/outbox, ciclo operacional e agendadores, integrações Profit Web/CDP abandonadas, mecanismos experimentais sem homologação, ferramentas de ordem/corretora, arquivos de segredos e dados pessoais. O adaptador Profit Pro CSV só será portado se fizer parte da fonte de dados escolhida para a página.
- Cada arquivo extraído/adaptado deve registrar origem, commit e hash do arquivo original, alterações realizadas e testes que comprovem equivalência. Preservar a licença e os avisos de autoria existentes.
- O módulo integrado do Fiscal Trader não altera o baseline D-061. Mudanças futuras em regras técnicas dependem das mesmas decisões e validações exigidas no projeto de origem; não tratar resultados exploratórios como parâmetros aprovados.
- A integração entre o motor extraído e a página deve usar APIs internas/contratos de dados explícitos, versionados e testáveis. Não usar imports por caminho externo, dependência do diretório do outro repositório ou leitura arbitrária de arquivos externos.

## Regras da página Sinais
- Apresentar os resultados técnicos do baseline D-061 sem alterar seus critérios, parâmetros, histórico ou resultados.
- No painel principal, apresentar os resultados técnicos D-061 e o ranking fundamentalista lado a lado. O ranking deve mostrar métricas, fonte, data-base, data de divulgação e estado de atualização.
- Abaixo dos dois painéis, apresentar as oportunidades que combinam sinal técnico válido e elegibilidade fundamentalista, com papel, justificativa, preço de entrada, stop e demais referências disponíveis no contrato do motor. Identificar expressamente que são recomendações/candidatas para avaliação do operador, nunca ordens.
- A análise fundamentalista inicial pode utilizar P/L calculado com lucro dos últimos 12 meses e cotações históricas, desde que cada cálculo use somente informações que já eram públicas na data avaliada (point-in-time). Reapresentações posteriores não podem sobrescrever silenciosamente o que era conhecido no passado.
- Os dados de mercado serão extraídos manualmente pelo operador no Profit Pro, guardados por ele no Google Drive e importados na página Sinais por seleção de arquivos. A página não acessará o Drive por API nem terá conexão automática com conta Google.
- Toda leitura, validação, cálculo técnico e cruzamento fundamentalista ocorrerá no navegador, em memória, durante a sessão. Não enviar arquivos ou séries para servidor, Supabase ou serviço de terceiros; não persistir dados importados, resultados ou relatórios em banco de dados, `localStorage`, `sessionStorage` ou IndexedDB.
- Ao recarregar ou fechar a página, os dados da sessão deixam de estar disponíveis e precisarão ser importados novamente. A interface deve oferecer uma ação clara para limpar os arquivos/resultados em memória antes de encerrar a sessão.
- A saída será um relatório diário consolidado em uma única página, com layout de impressão (A4) e conteúdo suficiente para registrar data, ativos, dados de origem, D-061, ranking fundamentalista, oportunidades candidatas e limitações/avisos. O operador imprimirá ou salvará o relatório e o arquivará manualmente no Google Drive.
- A aplicação não gravará arquivos diretamente no Drive, não fará upload automático e não manterá histórico de relatórios. A organização e a retenção dos arquivos no Drive serão responsabilidade do operador.
- A lista de oportunidades deve distinguir: sinal técnico D-061; classificação fundamentalista; e interseção dos dois. Um bom ranking fundamentalista, por si só, não gera sinal nem recomendação de entrada.
- O preço de entrada, stop e demais referências técnicas devem vir do contrato do motor D-061. O P/L não define preço de compra, gatilho, stop ou alvo.
- Dados ausentes, desatualizados, inconsistentes, lucro não positivo ou P/L não significativo devem ser exibidos como indisponíveis/não comparáveis, sem estimativas ou classificação artificial.
- A página é informativa e destinada à análise do operador. Não envia, cria, altera ou simula ordens; não executa operações; não implementa OMS, OCO ou automação de corretora.
- Manter a página protegida pelo fluxo de autenticação já existente no site. Não publicar dados personalizados ou snapshots privados em endpoints públicos sem autorização específica.

## Isolamento fiscal, dados e segurança
- A página Sinais não deve alterar cálculos, telas, tabelas, RPCs, políticas RLS ou fluxos fiscais existentes.
- Exceção explicitamente autorizada em 26/12/2026: a RPC `fiscal.get_risk_budget_v1()` é uma consulta estritamente read-only para retornar somente saldo disponível, completude, motivo e `updated_at` do usuário autenticado. Deve permanecer `SECURITY INVOKER`, usar `auth.uid()`/RLS e permitir execução apenas a `authenticated`. Não pode retornar `risk_state`, posições, movimentos ou notas, nem gravar/alterar dados. Esta exceção não autoriza outras leituras, persistências ou integrações de trading.
- Não armazenar sinais, rankings, cotações ou fundamentos nas tabelas fiscais do Supabase. Qualquer persistência, novo schema, API, credencial ou serviço dedicado exige decisão e autorização explícitas, exceto a RPC de saldo exatamente delimitada acima.
- Não gravar dados de trading em `localStorage` ou `sessionStorage`. A sessão de autenticação existente permanece sob as regras atuais.
- Não introduzir chaves privadas, tokens, `service_role`, credenciais ou segredos no frontend ou no repositório.
- Preservar o comportamento, a acessibilidade, a responsividade e os controles de segurança já existentes em `site-fiscal/`.
- Não alterar migrations, banco remoto, permissões, RLS, autenticação, publicação ou serviços externos sem autorização específica.

## Governança e fluxo de trabalho
- Começar por auditoria somente leitura: confirmar raiz, branch, HEAD, estado do working tree, arquivos relevantes e diferenças existentes.
- Preservar alterações locais, arquivos não rastreados, backups e evidências. Nunca usar `git add .` ou operações destrutivas.
- Trabalhar na cópia Windows `C:\Users\User\GitHub\fiscal-trader`; a cópia Linux e o GitHub só devem ser sincronizados conforme o fluxo documentado em `docs/WORKFLOW_WINDOWS_LINUX_GITHUB.md`.
- Alterações da página Sinais devem ficar isoladas em arquivos próprios de interface, módulos e testes dedicados, evitando acoplamento com os módulos fiscais.
- Executar testes direcionados da página e a suíte pertinente do Fiscal Trader; verificar especialmente que os fluxos fiscais e de autenticação não sofreram regressões.
- Não considerar uma mudança concluída apenas por compilar: documentar fontes, datas, limitações, testes e evidências.
- Commit, push, merge, deploy, alterações externas e operações no Supabase dependem das regras de autorização e do fluxo de trabalho vigente do Fiscal Trader.
- Quando uma decisão de produto, regra de mercado, fórmula fundamentalista ou contrato de integração não estiver definida, registrar como proposta/pendência e não promovê-la silenciosamente a regra operacional.

# Unidade 1 — Auditoria da página fiscal e da estrutura de dados

**Data:** 2026-11-20
**Base:** missão do operador de 20/11/2026 (módulo fiscal DayTrade-SwingTrade, opção C), registrada na D-072.
**Método:** leitura do repositório piloto, do código, dos testes e da documentação; inspeção do conteúdo local de `data/` sem abrir documentos pessoais. Nenhum acesso ao LolaControle, ao seu banco, ao repositório oficial ou a serviços externos de dados fiscais.

## 1. Resumo

O projeto tem uma página fiscal **mínima e funcional por linha de comando**, implementada em `fiscal.py`, que guarda apenas o acumulado mensal de vendas brutas em um arquivo JSON. Não existe banco de dados, schema relacional, migration, autenticação, interface web nem armazenamento de documentos.

O novo módulo não é uma evolução desse arquivo: é outro componente, com modelo de dados relacional, histórico imutável de créditos e documentos privados. O que pode ser reaproveitado é a semântica já testada (mês fiscal em BRT, centavos, arredondamento, alertas de R$ 19.500 e R$ 20.000, correção com motivo) e o padrão de escrita atômica, não o formato de persistência.

A missão também amplia o escopo da D-060 §10, que vedava operações individuais, prejuízo e cálculo de imposto. Essa ampliação está registrada na D-072; sem ela, o módulo novo seria incompatível com a decisão vigente.

## 2. O que existe hoje

| Artefato | Conteúdo | Situação |
|---|---|---|
| `src/robo_swing_trade_b3/fiscal.py` | Núcleo de cálculo e persistência local: `set`, `show`, `history` | Implementado e testado |
| `tests/test_fiscal.py` | Testes do núcleo | Implementado |
| `docs/operacao/PAGINA_FISCAL.md` | Especificação do núcleo e pendências | Atualizado em 19/11/2026 |
| `OPEN_ITEMS.md` seção G | Pendências da página fiscal | Parcialmente concluída |
| `DECISIONS.md` D-060 §10 | Escopo original da página fiscal | Substituído pela D-072 |

### 2.1 Comportamento implementado

- Acumulado de **vendas brutas mensais** por mês de referência `AAAA-MM`.
- Alertas informativos em **R$ 19.500,00** e **R$ 20.000,00**, com distância até o nível.
- Virada de mês pelo fuso brasileiro (UTC−3), não por UTC.
- Correção de mês encerrado com **motivo obrigatório** e registro de operador, data/hora, valor anterior e valor novo.
- Recusa de valor negativo e de valor não finito; arredondamento para centavos, meio para cima.
- Gravação atômica em arquivo temporário com permissão `0600`, seguida de `os.replace`.
- Histórico de alterações do **agregado**, não de operações.

### 2.2 O que não existe

- Banco de dados, schema, tabela, índice, migration ou ORM.
- Autenticação real: `--operator` é rótulo, não identidade.
- Interface web, API, sessão, permissões.
- Armazenamento de documentos, importação de arquivo, parser, conferência.
- Cálculo de resultado, prejuízo, IRRF, imposto, DARF ou declaração anual.
- Backup, restauração testada, retenção definida, proteção em repouso.
- Registro de auditoria imutável no nível de banco.

## 3. Estrutura de dados — situação real

### 3.1 Não há banco relacional

Busca no repositório por `supabase`, `postgres`, `psycopg`, `sqlite`, `migration` e `schema` não encontra configuração de banco no projeto. O ambiente também não tem PostgreSQL, Docker nem Supabase CLI instalados, então **não é possível executar migration localmente hoje**. Isso está declarado como limitação da Unidade 2, não contornado com banco improvisado.

### 3.2 Persistência atual, por componente

| Componente | Formato | Caminho | Situação |
|---|---|---|---|
| Página fiscal | JSON único (`fiscal-v1`) | `data/fiscal/livro.json` | **Arquivo não existe** — nenhum registro foi feito |
| Dados B3 | JSONL + originais | `data/b3/` | Fora do Git (D-071) |
| Telegram | JSONL de auditoria + JSON de estado | `data/telegram/` | Fora do Git |

`data/` está inteiro no `.gitignore`. O livro fiscal, se existir, nunca é versionado. Não há rotina de backup do livro fiscal, nem teste de restauração.

### 3.3 Limites do modelo JSON atual para a missão

| Requisito da missão | Modelo atual |
|---|---|
| Operações individuais, execuções parciais | Não suporta (vedado pela D-060 §10) |
| Posição e preço médio | Não suporta |
| Créditos com movimentação e saldo reconstruível | Não suporta (só agregado mensal) |
| Documentos fiscais e duplicidade | Não suporta |
| Apuração mensal, IRRF, DARF | Não suporta |
| Multiusuário, autenticação, RLS | Não suporta |
| Concorrência e transação | Não suporta: um único arquivo, última escrita vence |
| Consulta por período, ativo, categoria | Não suporta |
| Trilha de auditoria imutável | Só histórico de agregado, sem imutabilidade técnica |

Conclusão: o arquivo JSON não comporta o módulo novo. Ele permanece como **legado read-only** e não será migrado para o banco como se fosse operação, porque não contém operação.

## 4. Reaproveitamento

### 4.1 Reaproveitar como regra e como teste

- **Mês fiscal em BRT** e a distinção entre data do negócio e instante de registro.
- **Dinheiro em centavos** com `Decimal` e `ROUND_HALF_UP`; nunca `float` em cálculo fiscal.
- **Alertas de R$ 19.500,00 e R$ 20.000,00** como níveis informativos, agora acompanhados dos limites de capacidade do Supabase.
- **Correção de período encerrado com motivo** — vira exigência de justificativa em ajustes e retificações.
- **Escrita atômica e permissão restrita** — o mesmo cuidado vale para backups e exportações locais.
- **Estilo de teste**: recusa de entrada inválida, virada de mês, ida e volta de serialização, ausência de campos proibidos.

### 4.2 Não reaproveitar

- O formato `fiscal-v1` e o arquivo único.
- O comando `set --total`, que trata o total como valor editável: no módulo novo o saldo é **derivado** de movimentos.
- A ausência de autenticação.
- A ideia de que o agregado mensal basta.

## 5. Conflito com a decisão vigente e como foi tratado

A D-060 §10 vedava expressamente armazenar operação individual, ativo, quantidade, preço, resultado e prejuízo, importar arquivo de corretora e calcular imposto, DARF ou obrigação acessória.

A missão de 20/11/2026 determina exatamente o contrário e foi aprovada pelo operador. Para não deixar duas regras contraditórias no mesmo repositório, a **D-072** registra a substituição daquela parte da D-060, preservando as vedações que continuam válidas: sem integração com corretora, sem execução de ordens, sem banco compartilhado com o LolaControle, sem plano pago, sem criação de projeto remoto sem autorização.

Nenhuma vedação de segurança foi relaxada: documentos continuam privados, segredos continuam fora do Git, cálculo continua determinístico.

## 6. Documentos fiscais históricos

A missão informa que duas declarações de IRPF foram localizadas em conversas anteriores:

- exercício 2019 / ano-calendário 2018 — renda variável "Sem Informações", sem prejuízo identificado;
- exercício 2020 / ano-calendário 2019 — prejuízo de day trade anterior, quatro prejuízos mensais em Mercado Futuro — Índices, saldo de dezembro e dois valores de IRRF (day trade e operações comuns).

Os valores exatos nunca foram reproduzidos neste documento. O fixture de teste foi substituído em 05/12/2026 por dados sintéticos, criados exclusivamente para os testes; o conteúdo versionado não contém valores financeiros reais.

**Busca realizada:** não há PDF, planilha, imagem ou arquivo de declaração no repositório piloto, no diretório do agente nem nos arquivos compartilhados da plataforma. Os únicos arquivos encontrados são textos colados em conversas.

Consequências:

1. No momento da auditoria, os valores entravam como **relato do operador**, com `source_kind = relato_operador`, e permaneciam **pendentes de conciliação**.
2. Nenhum valor será tratado como homologado sem o documento ou outra evidência suficiente.
3. A divergência entre a declaração de 2018 ("Sem Informações") e o prejuízo anterior informado em 2019 fica registrada como divergência aberta, sem explicação inventada.
4. A soma dos prejuízos mensais de 2019 confere com o saldo declarado. Essa conferência aritmética é evidência de consistência interna, não de homologação fiscal; o cenário sintético reproduz a mesma propriedade nos testes, sem reutilizar os valores originais.

**Retenção (atualizada em 05/12/2026):** o fixture `tests/fixtures/creditos-2019.json` agora é sintético e não contém os valores do relato original. O livro local `data/fiscal/creditos.jsonl`, se existir, permanece fora do Git. Não há valores financeiros reais no conteúdo versionado deste repositório; as referências históricas desta auditoria descrevem a origem do relato, não dados de teste.

## 7. Riscos identificados

| Risco | Impacto | Tratamento |
|---|---|---|
| Tratar relato como crédito homologado | Compensação indevida | Status inicial `pendente_conciliacao`; nenhuma compensação automática |
| Prejuízo de futuro/índices usado em ações sem análise | Autuação | Categoria e mercado no crédito; regra de compatibilidade explícita; uso bloqueado até análise |
| Documento fiscal vazando para o Git | Exposição de dados pessoais | `data/` e storage privado; teste de guarda; nenhum documento no repositório |
| Cálculo fiscal feito por modelo de IA | Resultado não reproduzível | Motor determinístico em código; IA só explica, nunca apura |
| Limite gratuito estourado | Bloqueio do projeto | Alertas em 70%, 85% e 95% dos limites oficiais |
| Projeto Free pausado por inatividade | Indisponibilidade | Rotina de verificação e documentação; decisão de manter ativo é do operador |
| Migration sem ambiente para testar | Erro só descoberto em produção | Validação estática agora; execução e teste de RLS só após autorização e ambiente |
| Duas implementações divergirem | Números diferentes | Fonte única: banco para dados; motor determinístico; testes com os mesmos casos |

## 8. Conclusão da auditoria

- A página fiscal existente **não é base** para o módulo novo; é um componente legado que continua válido apenas como controle manual de vendas brutas.
- A estrutura de dados atual é **arquivo JSON**, não banco; a missão exige banco relacional, histórico imutável e documentos privados.
- O ambiente **não permite executar PostgreSQL localmente** hoje. A Unidade 2 entrega schema, migrations, RLS e testes estáticos; a execução real fica condicionada a ambiente e autorização.
- O histórico de créditos será a **Unidade 3**, imediatamente após o banco, com os valores pendentes de conciliação e a divergência preservada.

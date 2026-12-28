# Classificação por modalidade fiscal e mercado

Atualizado em 28/12/2026.

## Decisão de interface

O seletor **Formulário da nota** foi mantido como identificador do padrão documental. Ele não substitui a classificação fiscal nem o mercado da operação.

Cada linha possui dois campos complementares:

| Campo | Valores exibidos | Código interno |
|---|---|---|
| Modalidade fiscal | Comum / Day Trade | `comum` / `day_trade` |
| Mercado | À Vista / Opções / Futuros | `a_vista` / `opcoes` / `futuro` |

A modalidade fiscal não oferece mais a opção “Não classificado”. A linha precisa ter Comum ou Day Trade antes do envio.

No padrão **Day Trade/Futuros**, o mercado da linha permanece fixo em Futuros, pois esse formulário é específico para contratos futuros. No padrão **Ações à vista**, o mercado é escolhido individualmente por linha, podendo ser À Vista, Opções ou Futuros.

## Compatibilidade documental

O cabeçalho V3 continua identificando o padrão documental `acoes_a_vista` e conserva `header.market = a_vista`. O mercado efetivo da operação é gravado em `lines[].market` e em `fiscal.trades.market`.

Notas legadas V1/V2 não possuíam mercado explícito por linha. Na leitura, o mercado é reconstruído pelo padrão da nota: `day_trade_futuros` resulta em `futuro`; o padrão de ações à vista resulta em `a_vista`. Novas gravações V1/V2 também usam essa correspondência.

## Compatibilidade com o campo operacional legado

A estrutura existente ainda contém `operational_strategy`, que é NOT NULL e possui uma restrição de valores usada por registros anteriores. Para não alterar o schema nem quebrar a compatibilidade:

- o campo deixou de ser apresentado como seletor;
- os valores antigos continuam sendo lidos quando existem;
- novas operações recebem internamente `nao_informada` nesse campo legado;
- o novo mercado é gravado em `market`, não em `operational_strategy`.

O banco também continua aceitando `tax_modality = nao_classificado` para preservar registros históricos. Esse valor não é oferecido no formulário e novas linhas são bloqueadas enquanto não forem classificadas como Comum ou Day Trade.

## Validação de instrumentos

O mercado precisa corresponder à categoria do instrumento no catálogo:

- À Vista: `acao`, `fii`, `etf`, `bdr`;
- Opções: `opcao`;
- Futuros: `futuro_dolar`, `futuro_indice`.

O catálogo atual contém a categoria `opcao`, mas não possui instrumentos cadastrados nessa categoria em 28/12/2026. Assim, a seleção de Opções só poderá ser gravada depois que o ticker/opção correspondente estiver cadastrado no catálogo existente.

## Alterações aplicadas

Migrações registradas no projeto Supabase:

- `20261228225015_extend_v3_line_market_classification`: atualiza as validações existentes do conteúdo V3, criação V3, contrato de inserção, invariantes do servidor e proteção das linhas V3 para aceitar os três mercados e validar a categoria correspondente.
- `20261228225038_persist_v2_note_market_from_pattern`: atualiza a RPC existente `fiscal.create_note` para gravar o mercado a partir do padrão documental nas notas V1/V2.

Nenhuma tabela, coluna, RPC ou trigger nova foi criada. As funções existentes foram substituídas com `CREATE OR REPLACE FUNCTION`. Nenhuma nota ou operação histórica foi atualizada por essas migrações.

## Verificações

- As definições SQL registradas nos dois arquivos de migração foram comparadas com as definições das funções ativas no Supabase.
- A validação de sintaxe JavaScript foi executada nos módulos, scripts inline e testes alterados.
- Testes de execução pontuais confirmaram a geração de payloads V3 para Opções e Futuros com categorias compatíveis e o bloqueio de modalidade fiscal vazia.
- A suíte completa de testes Node não foi executada neste ambiente; a cópia local do repositório não estava disponível e o acesso direto ao GitHub pelo terminal estava indisponível.

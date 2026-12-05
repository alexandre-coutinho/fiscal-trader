# Créditos fiscais históricos

**Status:** implementado e testado localmente em 20/11/2026. Todos os créditos importados permanecem **pendentes de conciliação**.
**Base:** D-072 e missão do operador de 20/11/2026, §3.
**Código:** `src/fiscal/credits.py` (shim: `src/daytrade_swingtrade/credits.py`) · **Testes:** `tests/test_fiscal_credits.py` · **Fixture sintético:** `tests/fixtures/creditos-2019.json`

## 1. O que foi entregue

- Cadastro de crédito com valor original, tipo, modalidade, categoria, mercado, ano e mês de origem, origem, documento de referência, situação, necessidade de análise e divergência.
- Movimento append-only com inclusão, ajuste, utilização e estorno.
- Saldo **derivado** da soma dos movimentos; não existe saldo final editável.
- Livro local em JSONL com encadeamento de hash: alterar uma linha quebra a cadeia e o carregamento recusa o arquivo.
- Importação idempotente do relato, com conferência do total declarado antes de aceitar.
- Homologação com evidência e análise de compatibilidade separadas.
- Recusa de uso de crédito pendente, rejeitado ou ainda não analisado.

## 2. Modelo

| Campo | Conteúdo |
|---|---|
| `kind` | `prejuizo` ou `irrf` — nunca misturados |
| `modality` | `comum` ou `day_trade` |
| `asset_category` | ação, FII, ETF, BDR, opção, futuro de índice, futuro de dólar, outro |
| `market` | à vista, fracionário, opções, futuro, termo, outro |
| `origin_year` / `origin_month` | ano e mês de origem; mês pode faltar, ano pode ser desconhecido |
| `original_amount` | valor original, em centavos |
| `source_kind` | declaração, DARF, extrato ou relato do operador |
| `source_reference` | documento ou relato que originou o crédito |
| `status` | `pendente_conciliacao`, `homologado` ou `rejeitado` |
| `requires_analysis` | bloqueia uso até análise de compatibilidade |
| `evidence_reference` | evidência usada na homologação |
| `divergence` | divergência preservada, nunca resolvida por suposição |

Movimentos: `inclusao` (positivo), `ajuste` (positivo ou negativo, com motivo), `utilizacao` (negativo) e `estorno` (positivo, apontando a utilização estornada). O primeiro movimento de todo crédito é a inclusão.

## 3. Fixture sintético de importação

O arquivo `tests/fixtures/creditos-2019.json` é um **fixture sintético**. Valores, datas e operações foram inventados exclusivamente para os testes; o conteúdo não corresponde a declaração, relato ou documento de qualquer operador e não foi derivado de dados reais.

| Crédito | Origem no cenário | Quantidade |
|---|---|---|
| Prejuízo day trade anterior ao período — futuro/índices | ano não informado | 1 |
| Prejuízo day trade — abril a agosto de 2019 | 2019-04, 2019-05, 2019-07, 2019-08 | 4 |
| IRRF day trade | 2019 | 1 |
| IRRF operações comuns (Lei 11.033/2004) | 2019 | 1 |

São **sete créditos**. A soma dos quatro prejuízos mensais mais o saldo anterior confere com o total de prejuízo de day trade declarado no próprio fixture, e a importação recusa o relatório se essa soma não fechar. O fixture existe para exercitar a importação, a conferência de totais, a idempotência, o bloqueio de uso e a persistência append-only — não para reproduzir números de terceiros.

## 4. Divergências preservadas no cenário

1. **Exercício anterior sem renda variável × prejuízo anterior.** No cenário sintético, a declaração simulada do exercício anterior registra "Sem Informações" e não identifica prejuízo; a declaração simulada seguinte começa com um prejuízo anterior de day trade. Origem e ano não comprovados.
2. **Prejuízo de futuro/índices × ações.** Os prejuízos mensais sintéticos estão em Mercado Futuro — Índices, dentro de day trade. A compatibilidade com operações de ações **não foi analisada** e o crédito está marcado com `requires_analysis = true`.
3. **IRRF sem mês e sem mercado.** Os valores sintéticos de IRRF foram apresentados de forma acumulada; a categoria e o mercado ficaram como `outro`, sem inventar detalhe.

Essas divergências fazem parte do cenário de teste e não descrevem situação fiscal real. Nenhuma delas é resolvida por suposição.

## 5. Regras de uso

- Crédito pendente, rejeitado ou que exige análise **não pode** ser utilizado.
- Homologação exige uma evidência diferente do próprio relato de origem. Usar o relato como "prova" é recusado.
- Análise de compatibilidade exige referência e conclusão; se incompatível, o crédito vira `rejeitado` e a justificativa entra em `divergence`.
- Utilização não pode exceder o saldo.
- Estorno é movimento novo, aponta a utilização original e não pode ser repetido.
- Prejuízo e IRRF não se compensam entre si; cada crédito é usado isoladamente.
- Crédito novo **só** pode nascer `pendente_conciliacao`, exigindo análise e sem evidência. O domínio recusa a criação em qualquer outro estado, e o banco repete a regra por trigger.
- Cada crédito é gravado em um **lote atômico** com a inclusão inicial na mesma linha do livro. Um lote interrompido no fim do arquivo é descartado no carregamento; um crédito sem inclusão é recusado.
- O total declarado é conferido contra os créditos **do próprio relatório**, não contra o livro inteiro. Reimportar um relatório antigo depois de créditos posteriores não falha por causa deles.
- O `as_of` do total declarado é validado: crédito com origem posterior à data declarada é recusado.
- No banco, índices únicos garantem uma inclusão por crédito e um estorno por utilização, além das verificações de saldo na trigger.
- Quando o banco existir, as mesmas invariantes ficam fechadas por trigger no PostgreSQL: saldo, estorno do mesmo crédito, homologação com evidência e imutabilidade dos campos de origem. A aplicação não é a única barreira.

## 6. Comandos

```bash
# Linux/macOS
PYTHONPATH=src .venv/bin/python -m fiscal.credits import \
    --report tests/fixtures/creditos-2019.json --actor operador

# Windows (PowerShell)
$env:PYTHONPATH="src"; .\.venv\Scripts\python.exe -m fiscal.credits import `
    --report tests/fixtures/creditos-2019.json --actor operador

# conferir saldos, situação e divergências
PYTHONPATH=src .venv/bin/python -m fiscal.credits show

# ver o log append-only e os hashes
PYTHONPATH=src .venv/bin/python -m fiscal.credits events
```

Livro padrão: `data/fiscal/creditos.jsonl`, fora do Git. Em POSIX o arquivo é criado com permissão `0600`; no Windows os bits POSIX não se aplicam e a proteção vem das ACLs NTFS herdadas do perfil do usuário.

A importação é idempotente: repetir o comando não duplica crédito. Valor diferente para o mesmo crédito gera conflito e nada é gravado. Cada gravação é um lote único, com `fsync`; um lote interrompido não deixa crédito pela metade.

## 7. O que falta para o crédito ser utilizável

1. Obter a declaração ou outra evidência documental e registrar a referência.
2. Homologar o crédito com essa evidência.
3. Analisar a compatibilidade fiscal do prejuízo de futuro/índices com ações, com fonte oficial e parecer registrado.
4. Só então a utilização é liberada, com competência e motivo.

Nada disso foi feito: os sete créditos estão pendentes e bloqueados para uso. A análise jurídica não é decisão do Coordinator.

## 8. Limitações

- O livro local ainda não tem adaptador PostgreSQL; a versão no Supabase entra quando houver projeto autorizado.
- Não há importação automática de PDF de declaração; o cenário sintético do fixture é estruturado manualmente em JSON.
- O arquivo de teste `tests/fixtures/creditos-2019.json` é **totalmente sintético**: contém apenas valores agregados inventados, sem CPF, documento, dado pessoal ou valor financeiro real. Ele não é o documento fiscal e não foi derivado de um.
- **Retenção:** o conteúdo versionado atual do fixture é sintético. Não há valores reais de IRPF no repositório; a substituição removeu o fixture anterior antes do primeiro commit desta etapa.

# Classificação canônica das notas — Etapa 1

**Status:** implementada localmente; sem migration ou alteração remota.  
**Contrato:** `fiscal-note-classification-v1`.

## Objetivo

Separar conceitos hoje parcialmente misturados no campo legado `modo`:

1. **Mercado da nota:** `a_vista` ou `futuros`.
2. **Modalidade fiscal de cada linha:** `comum`, `day_trade` ou `nao_classificado`.
3. **Estratégia operacional de cada linha:** `swing_trade`, `outra` ou `nao_informada`.
4. **Modelo de entrada utilizado:** `unificado_legado_v1`, `acoes_a_vista_v1` ou `futuros_v1`.

O campo `entry_model` identifica a estrutura/formulário que capturou os dados. Ele **não** identifica o layout específico do PDF da corretora. A identificação do parser/layout será tratada separadamente quando os leitores especializados forem implementados.

## Estrutura aditiva

A nota pode conter:

```json
{
  "classification_schema": "fiscal-note-classification-v1",
  "market": "a_vista",
  "entry_model": "acoes_a_vista_v1",
  "modo": "acoes_a_vista",
  "linhas": [
    {
      "modalidade": "common",
      "tax_modality": "comum",
      "operational_strategy": "swing_trade"
    }
  ]
}
```

Os três campos legados `modo`, `modalidade` e o restante do formato local continuam presentes. A classificação nova não substitui os campos já consumidos pela apuração atual e pelo adaptador V3.

### Valores permitidos

| Campo | Valores |
|---|---|
| `market` | `a_vista`, `futuros` |
| `entry_model` | `unificado_legado_v1`, `acoes_a_vista_v1`, `futuros_v1` |
| `tax_modality` | `comum`, `day_trade`, `nao_classificado` |
| `operational_strategy` | `swing_trade`, `outra`, `nao_informada` |

## Regras de compatibilidade

As notas existentes não são regravadas ou enriquecidas automaticamente.

A função `classificarNota()` produz uma projeção somente em memória para registros antigos:

- `modo = acoes_a_vista` implica apenas `market = a_vista`.
- `modo = day_trade_futuros` implica apenas `market = futuros`.
- `modalidade = common` projeta `tax_modality = comum`.
- `modalidade = day_trade` projeta `tax_modality = day_trade`.
- modalidade vazia ou ausente normalmente projeta `tax_modality = nao_classificado`.
- exceção documental estrita: em nota com `modo = day_trade_futuros`, uma linha cujo campo original `tipo`, após trim e normalização de caixa, seja exatamente `DAY TRADE` projeta `tax_modality = day_trade`. A regra usa o tipo explícito da linha no documento; não usa apenas o mercado, ticker, nome do PDF ou total da nota.
- outro texto, ausência de `tipo` ou modalidade conflitante permanece não classificado/bloqueado para validação.
- estratégia antiga ausente projeta `operational_strategy = nao_informada`.

**Não** se presume Day Trade apenas porque a nota é de futuros, nem Swing Trade porque uma linha é comum. A modalidade fiscal documental e a estratégia operacional permanecem classificações independentes por linha. A projeção é somente em memória; não regrava notas legadas.

Notas novas salvas enquanto o formulário único ainda é utilizado recebem `entry_model = unificado_legado_v1`. As modalidades antigas continuam espelhadas: `common` para `comum`, `day_trade` para `day_trade` e string vazia para `nao_classificado`.

O CSV mantém as 13 colunas legadas nas mesmas posições e acrescenta ao final `market`, `entry_model`, `tax_modality` e `operational_strategy`. Para registros antigos, esses quatro campos usam a projeção conservadora em memória.

A validação aceita notas antigas sem os campos novos. Quando qualquer parte da classificação canônica estiver presente, exige o schema, o mercado, o modelo de entrada e a classificação completa de cada linha; também rejeita conflitos entre o mercado novo e o `modo` legado ou entre a modalidade nova e a modalidade antiga.

## Limites desta etapa

- Nenhum formulário especializado foi criado nesta etapa.
- Nenhum layout PDF da Clear foi adicionado ao parser.
- Nenhuma regra de apuração foi alterada. Em particular, a separação efetiva do cálculo comum e Day Trade por linha pertence à Etapa 4.
- O adaptador V3 continua consumindo os campos legados e mantém seus bloqueios atuais. A nova classificação não habilita envio remoto.
- A classificação e o validador locais não fazem chamadas de rede nem acessam o Supabase.

## Arquivos desta etapa

- `site-fiscal/fiscal-nota-classificacao.js`: contrato, projeção legada, criação e validação da classificação.
- `site-fiscal/index.html`: carrega o módulo, preserva os campos novos no validador e grava metadados canônicos nas notas novas.
- `tests/fiscal_nota_classificacao.test.js`: testes do contrato e compatibilidade.
- `tests/fiscal_sidecar_v2_ui.test.js`: testes do validador local com metadados.
- `tests/section3_functional.test.mjs`: teste de integração do salvamento de nota com metadados aditivos.

## Evolução para as próximas etapas

A Etapa 2 criará formulários específicos e passará a gravar `entry_model = acoes_a_vista_v1` ou `futuros_v1`. A Etapa 3 adicionará perfis de parser/layout por corretora. A Etapa 4 usará `tax_modality` para separar as apurações por operação e validar a estratégia sem inferências silenciosas.

A futura integração remota deverá mapear explicitamente os campos canônicos para o contrato V3 adequado. Ela não está autorizada nem implementada por este documento.

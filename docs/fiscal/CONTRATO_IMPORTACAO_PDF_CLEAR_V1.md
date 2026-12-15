# Contrato de importação Clear Ações à Vista — V1

**Estado:** proposta local para implementação e homologação. Não aplicado ao Supabase e não habilita envio de notas PDF na interface.

## Objetivo

Preservar a proveniência do PDF original e dos componentes extraídos, para que a RPC V3 consiga provar que cada custo/ocorrência veio da importação do mesmo documento. A origem não pode ser simulada por UUIDs criados no navegador.

## Sequência exigida

1. O usuário seleciona explicitamente o PDF original da nota Clear.
2. A aplicação calcula SHA-256 localmente e envia o arquivo ao bucket privado `fiscal-documents`, em caminho iniciado pelo UUID do usuário autenticado. O upload não é público e não usa service role no navegador.
3. A aplicação registra `fiscal.documents` com `kind=nota_corretagem`, caminho, hash, tamanho e MIME type. O documento só pode avançar para `validado` depois de confirmar a existência do objeto e a integridade do arquivo.
4. Registra `fiscal.document_imports` para o parser `clear_avista_v1`, versão `1.0.1`, e termina com `status=concluida` após a revisão das linhas.
5. Registra em `fiscal.import_rows` as linhas aceitas que irão compor a nota: 11 taxas/folhas de custo e uma ocorrência de IRRF. Cada linha tem `owner_id` e `import_id` correspondentes à importação, `status=aceita` e `row_kind` correto.
6. O usuário confirma PETR4, modalidade comum e estratégia Swing Trade; o adaptador cria o envelope V3 com o documento, a importação e os 12 IDs de importação distintos.
7. A RPC valida novamente arquivo, proprietário, parser, importação, import_rows, custos, IRRF e instrumento antes de delegar à implementação V3.

## Contrato de `import_rows.normalized`

As chaves abaixo precisam ser persistidas quando as linhas importadas são revisadas/aceitas.

**Cada custo** deve guardar:

```json
{
  "component_key": "cost:clearing:taxa_liquidacao",
  "amount_cents": 90,
  "direction": "D"
}
```

O `component_key` corresponde ao mapa explícito de IDs do adaptador. O custo é confrontado com o item V3 por chave, centavos e D/C. As 11 chaves permitidas estão enumeradas no rascunho da RPC; subtotais não são importados como custos adicionais.

**IRRF** é uma ocorrência separada, inclusive quando o valor documental for zero:

```json
{
  "component_key": "irrf:irrf_operacoes",
  "withheld_value_cents": 0,
  "tax_modality": "comum",
  "net_treatment": "separado"
}
```

A ocorrência IRRF precisa referenciar o documento original em `evidence_document_id`; a modalidade deve coincidir com a classificação explícita da linha da nota.

IDs repetidos, linhas de outra importação, linhas rejeitadas/pendentes, importação não concluída, documento inexistente no Storage, proprietário divergente ou diferença entre os valores normalizados e o payload devem bloquear a chamada.

## Regras financeiras da amostra PETR4

| Campo | Valor |
|---|---:|
| Compra bruta (100 × R$ 40,32) | R$ 4.032,00 |
| Liquidação | R$ 0,90 |
| Emolumentos | R$ 0,20 |
| Transferência de ativos | R$ 0,10 |
| Soma das taxas discriminadas | R$ 1,20 |
| Total Custos / Despesas operacionais do documento | R$ 0,00 |
| Líquido para liquidação | R$ 4.033,20 D |

O campo de custos operacionais R$ 0,00 não substitui a soma das taxas de clearing e bolsa. A soma canônica dos 11 itens de custo é R$ 1,20; IRRF não compõe esse valor.

Classificação confirmada pelo usuário: `tax_modality=comum`, `operational_strategy=swing_trade`.

## Segurança e estado

- `owner_id` é sempre obtido de `auth.uid()`; nenhum owner vindo do navegador é confiado.
- O bucket permanece privado e a pasta do objeto deve iniciar com o UUID do proprietário.
- A aplicação usa somente sessão autenticada e chave publicável; service role nunca vai para o frontend.
- A V3 continua sendo o único caminho de gravação da nota e seus componentes; não há INSERT direto em `notes`, `trades`, `note_cost_items` ou `note_irrf` pelo navegador.
- A Migration 12 e os grants preexistentes nao foram alterados por esta migration.
- Os triggers de validação de referência em `note_cost_items` e `note_irrf` são constraint triggers diferíveis e inicialmente deferred; eles confirmam o vínculo `note_documents` no fim da transação.

## Implementação local do fluxo autenticado — 15/12/2026

A interface agora prepara um fluxo específico para PDF Clear A Vista:

1. O arquivo original permanece no navegador durante a sessão; a importação local continua sem upload automático.
2. O botão de envio apresenta confirmação explícita informando que o PDF será enviado ao bucket privado.
3. A ponte `FiscalAuthV3.registrarPdfClear` exige sessão validada e `expectedUserId` igual ao usuário autenticado. Ela calcula SHA-256 no navegador, limita o PDF a 50 MiB, faz upload sem upsert no bucket `fiscal-documents` e chama `fiscal.register_pdf_import_v1`.
4. A RPC de registro é SECURITY INVOKER e grava, em uma única transação, `documents`, `document_imports` e 12 `import_rows` aceitas. Os snapshots normalizados das 11 taxas e do IRRF são gravados já revisados e imutáveis; as posições de página/linha ficam nulas quando o parser não fornece coordenadas verificáveis.
5. Somente depois do registro da proveniência a interface chama `fiscal.create_note_v3`, cuja proposta de atualização exige o arquivo real no bucket, documento do próprio usuário, importação Clear concluída e vínculo de cada custo/IRRF à sua linha de origem.

### Limites e estado

- O fluxo foi implementado localmente, mas a interface ainda não foi publicada.
- A Migration 11 oficial permanece inalterada.
- A Migration 13 foi aplicada no Supabase em 15/12/2026, versão 20261215194402; arquivo oficial: fiscal/supabase/migrations/20261215194402_fiscal_13_pdf_clear_storage_provenance.sql.
- Nenhum PDF real foi enviado, nenhum registro remoto foi criado, nenhuma nota foi transmitida e nenhum commit/push/deploy foi feito.
- A autorização do usuário para concluir o desenvolvimento não substitui a confirmação específica para aplicar a migration nem a confirmação apresentada na interface para cada PDF enviado.
- Em rejeição SQL explícita, a ponte tenta remover o upload. Em falha de rede/servidor sem confirmação, preserva o objeto e sinaliza resultado indeterminado; não repete automaticamente e exige reconciliação.
- A aplicação da Migration 13 está concluída. O teste integrado com o PDF real continua pendente de publicação da interface e confirmação explícita no botão de envio.

## Verificação posterior à aplicação — 15/12/2026

- Supabase registrou a migration 20261215194402 (fiscal_13_pdf_clear_storage_provenance).
- fiscal.register_pdf_import_v1 existe com SECURITY INVOKER, search_path vazio e EXECUTE para authenticated; anon não possui EXECUTE.
- fiscal.create_note_v3 preserva SECURITY DEFINER e EXECUTE para authenticated; create_note_v3_impl continua sem EXECUTE para authenticated.
- Bucket fiscal-documents: privado, limite de 50 MiB; políticas INSERT/SELECT/DELETE continuam restritas à pasta do usuário autenticado.
- Contagens verificadas após a aplicação: documents=0, document_imports=0, import_rows=0, notes=0.
- Nenhum PDF foi enviado e nenhuma nota foi criada durante a aplicação/verificação.
- A suíte local completa: 819 testes aprovados, zero falhas. A verificação de sintaxe dos scripts JavaScript e dos dois scripts inline também passou.
- A migration 11 oficial permaneceu inalterada. Não houve commit, push ou deploy.
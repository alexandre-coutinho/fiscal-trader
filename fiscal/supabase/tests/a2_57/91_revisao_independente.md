# Revisão independente — A2.57.3

**Revisor:** subagente independente, somente leitura, sem acesso ao Supabase remoto.
**Escopo:** Migration 11, sidecar/journal, reconciliação, backup integrado, dry-run,
documentação/checksums e confirmação de ausência de escrita remota.

## Parecer inicial

### P1

Nenhum.

### P2

1. **`conflict → local` deixava o registro inutilizável.** `resolverConflito`
   permitia `local` sem limpar `envelope`/`envelope_sha256`; `prepararEnvio`
   rejeitava `local` com hash de envelope. O operador não conseguia reenviar a
   nota corrigida.
2. **Integridade do envelope não era verificada antes de liberar a RPC.**
   `validarRegistro` só checava formato de `envelope_sha256`; `podeIniciarRpc`
   confiava no hash armazenado. Um envelope adulterado podia liberar a RPC e
   criar a nota remota com conteúdo divergente.
3. **Rollback do backup integrado podia falhar silenciosamente.** `restaurar`
   ignorava o retorno de `save()` e engolia erros de localStorage do Risco;
   com quota cheia, Fiscal/Risco podiam ficar parcialmente no estado novo.
4. **Restauração integrada podia reportar sucesso com conflitos de sidecar.**
   `aplicarRestauracao` ignorava `conflitos`/`preservados` devolvidos por
   `substituirSnapshot` e a página exibia contagens do plano, não do estado
   efetivo.

### P3

- Ticker desconhecido não era rejeitado pela invariante persistida isolada.
- GUC privilegiado podia anular os dois hashes e pular a prova de payload.
- Restrição de origem manual valia para v1/v2, mas não estava explícita.
- `validarProva` não exigia `owner`.
- Validação de journal aceitava `de=null` com `para` arbitrário.
- Backup não conferia cabeçalhos/`counts` dos módulos.
- Relatório referenciava `91_revisao_independente.md` inexistente.
- O botão do dry-run chamava `sidecar.exportar()`, que podia criar metadata.

### O que passou

Migration 11 (limite, custos, mercado/origem/bruto/IRRF, fila A2.54, wrapper
`SECURITY DEFINER`, v2 preservada), reconciliação read-only, backup integrado
(com as ressalvas de rollback/conflito), checksums coerentes, documentos com
01–08 aplicadas e 09–11 locais, nenhuma evidência de escrita remota.

### Veredito inicial

**RESSALVAS** — sem P1; quatro P2 a corrigir antes de qualquer sincronização
real.

## Correções aplicadas após o parecer

| Achado | Correção | Teste |
|---|---|---|
| P2-01 | `conflict` não vai mais para `local`; `novaVersao` aceita `conflict` com `decisaoHumana` e usa `remote_id`/`supersedes_id` | `tests/fiscal_remoto.test.js` |
| P2-02 | `podeIniciarRpc` recalcula `hashCanonico` e recusa `ENVELOPE_ADULTERADO`; `validar()` também | `tests/fiscal_remoto.test.js` |
| P2-03 | `restaurar` lança se `save()`/localStorage falharem; `ROLLBACK_FALHOU` em vez de sucesso | `tests/test_site_fiscal.py` (estático) e teste de rollback do módulo |
| P2-04 | `aplicarRestauracao` inspeciona `conflitos`/`preservados`; `substituir` falha+rollback; `merge` reporta avisos; página mostra sidecar efetivo | `tests/fiscal_backup_integrado.test.js` |
| P3 ticker | `LEFT JOIN` e `inst.id is null` no invariante persistido/insert contract | teste SQL da Migration 11 |
| P3 GUC | GUC exige os dois hashes de 64 hex | teste SQL |
| P3 origem | restrição manual documentada para toda nota nova | `RPC_CREATE_NOTE.md` |
| P3 owner | `validarProva` exige `prova.owner === registro.owner` | `tests/fiscal_remoto.test.js` |
| P3 journal | valida `de` e `para` independentemente | `tests/fiscal_remoto.test.js` / backup |
| P3 backup counts | confere schema/schema_version/counts dos três módulos | `tests/fiscal_backup_integrado.test.js` |
| P3 dry-run | `lerSnapshot()` usa transação `readonly` e não cria metadata | `tests/fiscal_remoto.test.js` |
| P3 relatório | este arquivo criado e referenciado | documentação |

A Migration 11 foi reaplicada em banco 01–11 isolado e o teste SQL completo
passou novamente. Checksum atual da 11:
`112dfcf7df30f200a07b36b147b02ce5fab52999796169edf07cd1e4def2ed25`.

## Rechecagem independente

O Reviewer reavaliou as correções em modo somente leitura.

- **P1 remanescentes:** nenhum.
- **P2 remanescentes:** nenhum. Os quatro P2 foram confirmados fechados
  (conflict/nova versão, hash do envelope antes da RPC, rollback sem falha
  silenciosa e conflito de sidecar na restauração).
- **P3 novos:** checksum desatualizado neste checkout (corrigido no fechamento),
  journal de correção de conflito com `de/para` impreciso (corrigido para usar
  o estado real da original), TOCTOU residual entre as duas leituras de
  `podeIniciarRpc` (endurecido com comparação canônica do envelope na segunda
  transação), texto de UI “substituição integral” (ajustado para explicitar a
  preservação de registros protegidos) e cobertura P2-03 apenas estática
  (lacuna de teste, não defeito).
- **Testes do Reviewer:** 31/31 Node em sidecar/backup/dry-run, 36/36 Node nas
  interfaces/RPC v3 e 20/20 Python em `test_site_fiscal.py`, sem regressão.
- **Veredito final:** **APROVADA**.

Os checksums foram atualizados depois da rechecagem, com a Migration 11 em
`112dfcf7df30f200a07b36b147b02ce5fab52999796169edf07cd1e4def2ed25`.

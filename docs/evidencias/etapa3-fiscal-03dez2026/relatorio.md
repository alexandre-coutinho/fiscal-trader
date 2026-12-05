# Entrega — Etapa 3 da divisão de módulos (Fiscal)

**Módulo:** Fiscal — Robô Trader Sinais
**Data:** 03/12/2026
**Branch:** `modulo-fiscal-etapa3` · **Commits:** `9135726` (migração) + `6021260` (ressalva do parecer), base `b558a1e` (main do piloto)
**Worktree:** `/home/openbot/OpenBot/Agents/agent-48c57212-9a10-4d77-b8a6-34caf7b0a007/etapa3-fiscal`
**Repositório piloto (integração):** `/home/openbot/OpenBot/Agents/agent-57ea88b9-582a-4b91-8b46-b0a9676ad7d7/robo-swing-trade-sinais-piloto`

## 1. O que foi feito (etapa 3 do plano)

Mover `fiscal.py` e `credits.py` para o namespace `fiscal`, preservando CLI,
schemas e caminhos, sem nenhum import do motor.

| Arquivo | Mudança |
|---|---|
| `src/fiscal/fiscal.py` | **movido** de `src/robo_swing_trade_b3/fiscal.py` (rename preserva histórico) |
| `src/fiscal/credits.py` | **movido** de `src/daytrade_swingtrade/credits.py` (rename preserva histórico) |
| `src/robo_swing_trade_b3/fiscal.py` | novo: shim de compatibilidade (reexporta + CLI `python -m`) |
| `src/daytrade_swingtrade/credits.py` | novo: shim de compatibilidade (reexporta + CLI `python -m`) |
| `src/shared/paths.py` | novo: `PROJECT_ROOT`/`DEFAULT_ROOT` (casa canônica apontada pelo mapa do plano) |
| `src/fiscal/__init__.py` | docstring da etapa 3; `__all__ = ["credits", "fiscal"]` sem import antecipado (evita aviso do `runpy` em `python -m`) |
| `tests/test_fiscal.py`, `tests/test_fiscal_credits.py` | imports apontam para o namespace novo |
| `tests/test_fiscal_migration.py` | **novo**: garantias da etapa (ver §3) |

### Imports corrigidos (critério "nenhum import do motor")

- `fiscal.py`: `from .market_data import BRT` → `FISCAL_TZ = ZoneInfo("America/Sao_Paulo")`
  no próprio módulo (o mês fiscal é mês civil brasileiro; nenhum teste dependia
  da identidade com `market_data.BRT`).
- `fiscal.py` (CLI): `from .paths import DEFAULT_ROOT` → `from shared.paths import DEFAULT_ROOT`.
- `credits.py` (`default_path`): `from robo_swing_trade_b3.paths import DEFAULT_ROOT` → `from shared.paths import DEFAULT_ROOT`.

`src/robo_swing_trade_b3/paths.py` **não foi alterado** (área de outro módulo);
`tests/test_fiscal_migration.py::test_raiz_nova_equivale_a_antiga` garante que
as duas raízes continuam iguais. A unificação fica para a etapa 5.

## 2. Critérios de aceite da etapa 3

| Critério | Status | Evidência |
|---|---|---|
| Testes fiscais verdes | ✓ | 68 testes fiscais/de fronteira/de migração (subset §4) |
| Nenhum import do motor em `fiscal/` | ✓ | `test_fiscal_nao_importa_o_motor` (estático, AST) + grafo do `test_module_boundaries` |
| CLI preservada | ✓ | §3.2 |
| Schemas preservados | ✓ | `SCHEMA_VERSION` `fiscal-v1`/`credits-v1` intocados; testes `test_fiscal_schema`/`test_fiscal_credits` verdes |
| Caminhos preservados | ✓ | §3.3 |
| Suíte completa verde | ✓ | **1038 passed** (`evidencias/.../suite-completa.txt`) |

## 3. Verificações executadas

### 3.1 Testes (worktree, HEAD `9135726`)

```
pytest -q  →  1038 passed in 53.87s
```

### 3.2 CLIs (subprocesso real, `PYTHONPATH=src`, com `-W error::RuntimeWarning`)

```
python -m robo_swing_trade_b3.fiscal show --month 2026-12   → exit 0, saída normal   (antiga)
python -m fiscal.fiscal show --month 2026-12                → exit 0, saída normal   (nova)
python -m robo_swing_trade_b3.fiscal --help                 → usage: python -m fiscal.fiscal ... (via shim)
python -m daytrade_swingtrade.credits --help                → exit 0                 (antiga)
python -m fiscal.credits --help                             → exit 0                 (nova)
```

Os quatro comandos rodam sem nenhum `RuntimeWarning`.

### 3.3 Caminhos

- `fiscal.credits.default_path()` = `<repo>/data/fiscal/creditos.jsonl` (inalterado).
- `--file` padrão do núcleo fiscal = `<repo>/data/fiscal/livro.json` (inalterado).
- `shared.paths.DEFAULT_ROOT == robo_swing_trade_b3.paths.DEFAULT_ROOT` (teste dedicado).

## 4. Garantias cobertas por `tests/test_fiscal_migration.py`

1. `src/fiscal/` e `src/shared/` não importam `robo_swing_trade_b3` nem `daytrade_swingtrade`.
2. Shims exportam **os mesmos objetos** (`is`) dos módulos novos.
3. Caminho padrão dos créditos preservado.
4. Raiz nova equivalente à antiga.
5. CLI antiga executa e grava (`set` → `R$ 500,00`).

## 5. Fora do escopo desta entrega (não feito de propósito)

- **Cálculo de imposto/DARF**: continua não implementado — o plano §7 o trata
  como decisão de produto/especificação nova (contrato do módulo Fiscal em
  `contrato-modulo-fiscal.md`, meu workspace; especificação D-072 em `docs/fiscal/`).
- **Remoção dos shims e atualização de docs** (`docs/operacao/PAGINA_FISCAL.md`,
  `docs/fiscal/*`): etapa 5 do plano; os comandos documentados seguem funcionando.
- **Unificação de `robo_swing_trade_b3.paths` em `shared.paths`**: etapa 5.
- Nenhum push, nenhum repositório oficial, nenhuma alteração no `main` do
  piloto nem no working tree do Coordinator (trabalho em worktree próprio,
  conforme regra I.3 do `OPEN_ITEMS.md`).

## 6. Integração (pendência do Coordinator)

`git merge modulo-fiscal-etapa3` (ou cherry-pick de `9135726`) no piloto.
A branch nasce de `b558a1e`; eventuais conflitos serão só em
`tests/test_module_boundaries.py` caso a etapa 1 edite o mesmo arquivo.

## 7. Como conferir do zero

```bash
git -C <worktree> checkout modulo-fiscal-etapa3
cd <worktree>
<piloto>/.venv/bin/pytest -q                      # espera-se 1038 passed
PYTHONPATH=src <piloto>/.venv/bin/python -m robo_swing_trade_b3.fiscal show --month 2026-12
PYTHONPATH=src <piloto>/.venv/bin/python -m fiscal.fiscal show --month 2026-12
```

## 8. Parecer do Reviewer e correção da ressalva

**Parecer final: `APROVADA`** (03/12/2026) — revisão estática sobre o patch em
Shared; o Reviewer confirmou o alias `BRT = FISCAL_TZ` no novo módulo, o
reexport no shim e a identidade verificada pelo teste
(`test_fiscal_migration.py:52–54`). A suíte (1038) é evidência reportada; o
Reviewer não a executou de forma independente.

**Parecer anterior:** `APROVADA_COM_RESSALVAS`.

**Ressalva (corrigida):** o módulo antigo `robo_swing_trade_b3.fiscal` expunha o nome
público `BRT` (reexport de `market_data`); com `FISCAL_TZ` novo e shim por
`import *`, `from robo_swing_trade_b3.fiscal import BRT` deixou de funcionar.

**Correção (commit `6021260`):**

- `src/fiscal/fiscal.py` define `BRT = FISCAL_TZ` (alias público legado);
- `tests/test_fiscal_migration.py` passa a cobrir `fiscal.BRT is FISCAL_TZ` e
  `shim.BRT is FISCAL_TZ`;
- verificação manual: `from robo_swing_trade_b3.fiscal import BRT` → OK;
- suíte completa reexecutada: **1038 passed** (`suite-completa.txt`, HEAD `6021260`).

**Patch atualizado em Shared:** `etapa3-fiscal-6021260.patch`
(`/home/openbot/OpenBot/Shared/etapa3-fiscal-03dez2026/`), `git apply --check`
→ APPLIES-OK; o patch anterior foi removido por estar superado.

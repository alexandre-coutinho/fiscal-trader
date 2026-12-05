"""Compatibilidade da etapa 3 da divisão: os créditos mudaram de casa.

O código vive em :mod:`fiscal.credits` (namespace ``fiscal``). Este módulo
mantém o CLI ``python -m daytrade_swingtrade.credits`` e os imports antigos
funcionando até a limpeza da etapa 5.
"""

from __future__ import annotations

from fiscal.credits import *  # noqa: F401,F403 — reexporta a API antiga

if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())

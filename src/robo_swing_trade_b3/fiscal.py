"""Compatibilidade da etapa 3 da divisão: o núcleo fiscal mudou de casa.

O código vive em :mod:`fiscal.fiscal` (namespace ``fiscal``). Este módulo
mantém o CLI ``python -m robo_swing_trade_b3.fiscal`` e os imports antigos
funcionando até a limpeza da etapa 5.
"""

from __future__ import annotations

from fiscal.fiscal import *  # noqa: F401,F403 — reexporta a API antiga

if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())

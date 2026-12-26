"""Compatibilidade: a exceção pública agora vive em ``shared.errors``."""

from __future__ import annotations

from trading_signals.shared.errors import InvalidDataError

__all__ = ["InvalidDataError"]

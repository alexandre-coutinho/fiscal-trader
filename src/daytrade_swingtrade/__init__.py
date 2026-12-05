"""Módulo fiscal DayTrade-SwingTrade — motor e repositório local.

O módulo é independente do motor de sinais. Nesta fase ele cobre os créditos
fiscais históricos (prejuízo e IRRF): importação do relato, movimentos
append-only, saldo derivado, conciliação e preservação de divergências.
"""

from __future__ import annotations

__all__ = ["credits"]

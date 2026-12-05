"""Caminhos locais do módulo fiscal, sem dependência do motor de sinais."""

from __future__ import annotations

from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[2]
"""Raiz do repositório independente fiscal-trader."""

DEFAULT_ROOT = PROJECT_ROOT / "data" / "b3"
"""Raiz dos dados históricos legados do módulo (fora do Git)."""

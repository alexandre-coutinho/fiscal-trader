"""Compatibilidade: os caminhos locais agora vivem em :mod:`fiscal.paths`.

Este módulo mantém os nomes antigos usados por CLI e imports legados. A fonte
única da raiz e de ``DEFAULT_ROOT`` é ``fiscal.paths``; não há cópia de lógica.
"""

from __future__ import annotations

from fiscal.paths import DEFAULT_ROOT, PROJECT_ROOT

TELEGRAM_STATE_DIR = DEFAULT_ROOT.parent / "telegram"
"""Diretório legado de outbox, fila e auditoria do Telegram."""

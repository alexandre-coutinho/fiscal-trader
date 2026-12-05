"""Módulo Fiscal — apuração de vendas e créditos tributários.

Etapa 3 da divisão aprovada: o núcleo de acumulado mensal de vendas e alertas
de isenção está em :mod:`fiscal.fiscal` (antes ``robo_swing_trade_b3.fiscal``)
e os créditos históricos de prejuízo/IRRF em :mod:`fiscal.credits` (antes
``daytrade_swingtrade.credits``). Os caminhos antigos permanecem como shims
de compatibilidade — CLI e imports preservados — até a limpeza da etapa 5.

Escopo atual do código: não calcula imposto/DARF, não lê sinais e não
acompanha posições. Fronteira: pode importar apenas ``shared``; não importa
``signals`` nem ``risk``.
"""

from __future__ import annotations

__all__ = ["credits", "fiscal"]

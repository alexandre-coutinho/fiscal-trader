"""Backtest exploratório dos gatilhos com o filtro D1 (D-068).

O motor não tem alvo aprovado (D-013 veda Stop Gain fixo) e não tem
dimensionamento. Por isso este módulo **não** calcula lucro: mede o que a
estratégia aprovada permite medir sem inventar regra.

Para cada candle H1 fechado, na ordem cronológica:

1. o filtro D1 é avaliado apenas com barras D1 elegíveis até aquele candle;
2. a estrutura e os três gatilhos são recalculados apenas com os candles já
   fechados até ali, para que nenhum pivô posterior confirme estrutura antiga;
3. um gatilho com D1 ``APROVADO`` vira uma entrada simulada no fechamento do
   candle de gatilho, com o stop de referência da D-032;
4. o desfecho é medido em múltiplos de risco ``R``: stop tocado pela mínima
   (``-1R``) ou fechamento ao fim da janela, além das excursões favorável e
   adversa.

Decisões de medição, não regras de operação:

- **Entrada:** fechamento do candle de gatilho. O motor emite sinal, não
  executa; o operador entra depois, possivelmente a preço diferente.
- **Stop:** ``mínima do HL − 0,50 × ATR_H1(14)`` da D-032.
- **Janela:** número de candles H1 após o gatilho, parâmetro do harness.
- **Saída:** primeiro candle cuja mínima toca o stop; caso contrário, o
  fechamento do último candle da janela. Sem alvo, não há saída por alvo.
- **Sem custos nem slippage:** esses parâmetros não estão aprovados, então o
  resultado é bruto e não serve para decisão de capital.

Nenhum resultado deste módulo é recomendação, previsão ou autorização de
operação.
"""

from __future__ import annotations

import csv
import sys
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from datetime import date, datetime, timezone
from pathlib import Path
from statistics import mean, median

from trading_signals.shared.errors import InvalidDataError
from trading_signals.shared.market_data import MarketBar
from trading_signals.shared.model import D1FilterState, SetupKind, SetupTrigger

from .ports import StrategyRules
from .sizing import stop_loss_reference

DEFAULT_HORIZON = 20
"""Candles H1 de acompanhamento após o gatilho; escolha de medição."""


@dataclass(frozen=True, slots=True)
class BacktestEntry:
    """Um gatilho com D1 aprovado e o desfecho medido em risco.

    Attributes:
        signal_id: Identificador estável derivado de ativo, setup e candle.
        setup: Setup que gerou o gatilho.
        trigger_start_at: Início do candle H1 de gatilho, em UTC.
        entry_price: Fechamento do candle de gatilho, usado como referência.
        stop_price: Stop de referência da D-032.
        risk_per_share: ``entry_price - stop_price``.
        horizon_bars: Candles observados depois do gatilho.
        stopped: Verdadeiro quando a mínima tocou o stop na janela.
        exit_price: Preço do desfecho medido.
        r_multiple: Resultado em múltiplos de risco.
        max_favorable_r: Máxima excursão favorável, em R.
        max_adverse_r: Mínima excursão adversa, em R.
    """

    signal_id: str
    setup: SetupKind
    trigger_start_at: datetime
    entry_price: float
    stop_price: float
    risk_per_share: float
    horizon_bars: int
    stopped: bool
    exit_price: float
    r_multiple: float
    max_favorable_r: float
    max_adverse_r: float


@dataclass(frozen=True, slots=True)
class BacktestReport:
    """Resumo de uma execução do harness.

    Attributes:
        symbol: Ativo avaliado.
        bars: Candles H1 usados.
        d1_bars: Barras D1 usadas no filtro.
        horizon: Janela de acompanhamento em candles H1.
        triggers: Gatilhos encontrados, com ou sem D1 aprovado.
        approved: Gatilhos cujo filtro D1 estava ``APROVADO``.
        skipped: Gatilhos aprovados sem risco positivo, fora da medição.
        truncated: Gatilhos aprovados sem janela completa de candles após o
            gatilho; ficam fora para que todas as entradas sejam comparáveis.
        entries: Entradas medidas.
        first_bar_at: Início da primeira barra H1 avaliada, em UTC.
        last_bar_at: Início da última barra H1 avaliada, em UTC. Sem essas
            duas datas, duas execuções do mesmo papel em períodos diferentes
            ficariam indistinguíveis no resumo.
    """

    symbol: str
    bars: int
    d1_bars: int
    horizon: int
    triggers: int
    approved: int
    skipped: int
    truncated: int
    entries: tuple[BacktestEntry, ...]
    first_bar_at: datetime | None = None
    last_bar_at: datetime | None = None


def summarize(report: BacktestReport) -> dict[str, float | int]:
    """Resume as entradas medidas, sem julgar a estratégia.

    Devolve contagens, taxa de stop, média e mediana de R e as excursões
    médias. Lista vazia devolve apenas as contagens.
    """
    entries = report.entries
    summary: dict[str, float | int] = {
        "entries": len(entries),
        "stopped": sum(1 for entry in entries if entry.stopped),
        "approved": report.approved,
        "triggers": report.triggers,
        "truncated": report.truncated,
    }
    if not entries:
        return summary
    summary["stop_rate"] = sum(1 for entry in entries if entry.stopped) / len(entries)
    summary["mean_r"] = mean(entry.r_multiple for entry in entries)
    summary["median_r"] = median(entry.r_multiple for entry in entries)
    summary["mean_mfe_r"] = mean(entry.max_favorable_r for entry in entries)
    summary["mean_mae_r"] = mean(entry.max_adverse_r for entry in entries)
    return summary


@dataclass(frozen=True, slots=True)
class EntryContext:
    """Uma entrada elegível, do gatilho ao desfecho, sem medição própria.

    Existe para que o harness da D-068 e a instrumentação da D-069 percorram
    exatamente a mesma varredura, sem duplicar a lógica livre de look-ahead.
    """

    index: int
    trigger: SetupTrigger
    bar: MarketBar
    future: tuple[MarketBar, ...]
    atr: float
    d1_state: D1FilterState


def _signal_id(symbol: str, trigger: SetupTrigger, moment: datetime) -> str:
    stamp = moment.astimezone(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    return f"{symbol}-{trigger.setup.value}-{stamp}"


def _measure(
    trigger: SetupTrigger,
    bar: MarketBar,
    future: Sequence[MarketBar],
    *,
    symbol: str,
    atr: float,
) -> BacktestEntry | None:
    """Mede o desfecho de uma entrada simulada.

    Devolve ``None`` quando o risco não é positivo: a D-032 não admite stop
    acima da referência nem distância nula, e esses casos ficam fora da
    medição em vez de virarem resultado artificial.
    """
    entry = bar.close
    stop = stop_loss_reference(trigger.higher_low_price, atr)
    risk = entry - stop
    if risk <= 0:
        return None

    stopped = False
    exit_price = future[-1].close if future else entry
    best = 0.0
    worst = 0.0
    for candidate in future:
        best = max(best, (candidate.high - entry) / risk)
        worst = min(worst, (candidate.low - entry) / risk)
        if candidate.low <= stop:
            stopped = True
            exit_price = stop
            break

    return BacktestEntry(
        signal_id=_signal_id(symbol, trigger, bar.start_at),
        setup=trigger.setup,
        trigger_start_at=bar.start_at,
        entry_price=entry,
        stop_price=stop,
        risk_per_share=risk,
        horizon_bars=len(future),
        stopped=stopped,
        exit_price=exit_price,
        r_multiple=(exit_price - entry) / risk,
        max_favorable_r=best,
        max_adverse_r=worst,
    )


def _prepare_series(
    h1_bars: Iterable[MarketBar],
    d1_bars: Iterable[MarketBar],
    horizon: int,
    symbol: str,
) -> tuple[tuple[MarketBar, ...], tuple[MarketBar, ...]]:
    if not isinstance(horizon, int) or isinstance(horizon, bool) or horizon <= 0:
        raise ValueError("horizon deve ser um inteiro positivo.")
    h1 = tuple(h1_bars)
    d1 = tuple(d1_bars)
    if any(not isinstance(bar, MarketBar) for bar in h1 + d1):
        raise TypeError("As séries devem conter somente MarketBar.")
    for serie, nome in ((h1, "H1"), (d1, "D1")):
        for position, bar in enumerate(serie):
            if not bar.is_complete:
                raise InvalidDataError(
                    f"A série {nome} tem candle incompleto na posição {position}; "
                    "o harness só mede candles fechados."
                )
        if serie and serie[0].symbol != symbol:
            raise InvalidDataError(
                f"O símbolo pedido ({symbol}) não coincide com o da série {nome} "
                f"({serie[0].symbol})."
            )
    return h1, d1


def _unique_triggers(triggers: Sequence[SetupTrigger]) -> tuple[SetupTrigger, ...]:
    """Mantém um gatilho por setup no mesmo candle.

    A D-060 §9 trata ativo + setup + candle como um único sinal. O detector de
    reteste pode completar a sequência para duas resistências de mesmo preço no
    mesmo candle; sem esta deduplicação, o mesmo sinal entraria duas vezes na
    contagem e na base de calibração.
    """
    seen: set[tuple[SetupKind, int]] = set()
    unique: list[SetupTrigger] = []
    for trigger in triggers:
        key = (trigger.setup, trigger.trigger_index)
        if key in seen:
            continue
        seen.add(key)
        unique.append(trigger)
    return tuple(unique)


def _scan(h1, d1, horizon, rules: StrategyRules):
    """Percorre candles sem reconstruir a mesma estrutura a cada prefixo.

    Os três detectores recebem a série completa, mas cada um respeita o
    instante de confirmação do sinal: Pullback e Rompimento consultam
    snapshots por candle; Reteste só emite depois da confirmação do HL e do
    candle de gatilho. Assim, um gatilho no índice i depende apenas dos
    candles até i, embora a estrutura seja pré-calculada uma única vez.
    """
    if not h1:
        return

    atr_series = rules.atr14_h1(h1)
    candles = tuple(item.to_candle() for item in h1)
    analysis = rules.analyze_structure(candles)

    by_index: dict[int, list[SetupTrigger]] = {}
    for detector in (
        rules.detect_pullback_triggers,
        rules.detect_breakout_triggers,
        rules.detect_breakout_retest_triggers,
    ):
        for trigger in detector(candles, analysis):
            if 0 <= trigger.trigger_index < len(h1):
                by_index.setdefault(trigger.trigger_index, []).append(trigger)

    for index in sorted(by_index):
        bar = h1[index]
        current = _unique_triggers(by_index[index])
        if not current:
            continue
        state = rules.evaluate_d1_filter(d1, bar)
        yield (
            index,
            bar,
            current,
            state,
            atr_series[index],
            h1[index + 1 : index + 1 + horizon],
        )


def iter_entry_contexts(
    symbol: str,
    h1_bars: Iterable[MarketBar],
    d1_bars: Iterable[MarketBar],
    *,
    rules: StrategyRules,
    horizon: int = DEFAULT_HORIZON,
):
    """Entradas elegíveis com janela completa e risco positivo.

    Mesma varredura de :func:`run_backtest`, exposta para a instrumentação.
    """
    h1, d1 = _prepare_series(h1_bars, d1_bars, horizon, symbol)
    for index, bar, triggers, state, atr, future in _scan(h1, d1, horizon, rules):
        if state is not D1FilterState.APROVADO or atr is None:
            continue
        if len(future) < horizon:
            continue
        for trigger in triggers:
            stop = stop_loss_reference(trigger.higher_low_price, atr)
            if bar.close - stop <= 0:
                continue
            yield EntryContext(
                index=index,
                trigger=trigger,
                bar=bar,
                future=tuple(future),
                atr=atr,
                d1_state=state,
            )


def scan_last_closed(
    symbol: str,
    h1_bars: Iterable[MarketBar],
    d1_bars: Iterable[MarketBar],
    *,
    rules: StrategyRules,
) -> tuple[EntryContext, ...]:
    """Gatilhos confirmados apenas no último candle H1 fechado.

    É a mesma varredura de :func:`run_backtest`, limitada ao último candle:
    estrutura e gatilhos são recalculados sobre o prefixo já fechado e o
    filtro D1 usa as barras anteriores à sessão. Serve ao ciclo operacional,
    que não tem janela futura para medir desfecho.

    Devolve uma tupla vazia quando não há gatilho no último candle, quando o
    D1 não está aprovado ou quando o ATR do candle não está disponível.
    """
    h1, d1 = _prepare_series(h1_bars, d1_bars, 1, symbol)
    if not h1:
        return ()
    index = len(h1) - 1
    bar = h1[index]
    prefix = tuple(item.to_candle() for item in h1)
    analysis = rules.analyze_structure(prefix)
    found: list[SetupTrigger] = []
    for detector in (
        rules.detect_pullback_triggers,
        rules.detect_breakout_triggers,
        rules.detect_breakout_retest_triggers,
    ):
        found.extend(detector(prefix, analysis))
    current = _unique_triggers(
        [item for item in found if item.trigger_index == index]
    )
    if not current:
        return ()
    atr = rules.atr14_h1(h1)[index]
    if atr is None:
        return ()
    state = rules.evaluate_d1_filter(d1, bar)
    if state is not D1FilterState.APROVADO:
        return ()
    contexts = []
    for trigger in current:
        if bar.close - stop_loss_reference(trigger.higher_low_price, atr) <= 0:
            continue
        contexts.append(
            EntryContext(
                index=index,
                trigger=trigger,
                bar=bar,
                future=(),
                atr=atr,
                d1_state=state,
            )
        )
    return tuple(contexts)


def run_backtest(
    symbol: str,
    h1_bars: Iterable[MarketBar],
    d1_bars: Iterable[MarketBar],
    *,
    rules: StrategyRules,
    horizon: int = DEFAULT_HORIZON,
) -> BacktestReport:
    """Executa o harness sem look-ahead.

    A cada candle H1 fechado, a estrutura e os gatilhos são recalculados
    apenas com o prefixo já conhecido, e o filtro D1 recebe a série completa
    porque ele próprio seleciona apenas as barras anteriores à referência.

    Args:
        symbol: Ativo avaliado; precisa coincidir com o das séries.
        h1_bars: Candles H1 fechados, em ordem cronológica.
        d1_bars: Barras D1 fechadas, em ordem cronológica.
        horizon: Candles H1 observados após cada gatilho.

    Returns:
        :class:`BacktestReport` com os gatilhos e as entradas medidas.

    Raises:
        ValueError: Se ``horizon`` não for positivo.
        TypeError: Se as séries não contiverem ``MarketBar``.
    """
    h1, d1 = _prepare_series(h1_bars, d1_bars, horizon, symbol)
    if not h1:
        return BacktestReport(
            symbol=symbol, bars=0, d1_bars=len(d1),
            horizon=horizon, triggers=0, approved=0, skipped=0, truncated=0,
            entries=(),
        )

    entries: list[BacktestEntry] = []
    triggers_total = 0
    approved_total = 0
    skipped = 0
    truncated = 0

    for index, bar, current, state, atr, future in _scan(h1, d1, horizon, rules):
        triggers_total += len(current)
        if state is not D1FilterState.APROVADO:
            continue
        approved_total += len(current)
        if atr is None:
            skipped += len(current)
            continue
        if len(future) < horizon:
            # Janela truncada não é comparável com as demais entradas.
            truncated += len(current)
            continue
        for trigger in current:
            measured = _measure(trigger, bar, future, symbol=symbol, atr=atr)
            if measured is None:
                skipped += 1
                continue
            entries.append(measured)

    return BacktestReport(
        symbol=symbol,
        bars=len(h1),
        d1_bars=len(d1),
        horizon=horizon,
        triggers=triggers_total,
        approved=approved_total,
        skipped=skipped,
        truncated=truncated,
        entries=tuple(entries),
        first_bar_at=h1[0].start_at,
        last_bar_at=h1[-1].start_at,
    )


def _format_moment(moment: datetime) -> str:
    return moment.astimezone(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")


ENTRY_COLUMNS: tuple[str, ...] = (
    "symbol",
    "setup",
    "trigger_utc",
    "entry_price",
    "stop_price",
    "risk_per_share",
    "horizon_bars",
    "stopped",
    "exit_price",
    "r_multiple",
    "max_favorable_r",
    "max_adverse_r",
)
"""Colunas do CSV de entradas, uma linha por entrada medida."""

SUMMARY_COLUMNS: tuple[str, ...] = (
    "symbol",
    "bars",
    "d1_bars",
    "horizon",
    "first_bar_utc",
    "last_bar_utc",
    "triggers",
    "approved",
    "skipped",
    "truncated",
    "entries",
    "stopped",
    "stop_rate",
    "mean_r",
    "median_r",
    "mean_mfe_r",
    "mean_mae_r",
)
"""Colunas do CSV de resumo, uma linha por papel."""


def _number(value: float | int | None) -> str:
    if value is None:
        return ""
    if isinstance(value, float):
        return f"{value:.6f}"
    return str(value)


def write_entries_csv(reports: Sequence[BacktestReport], path: str | Path) -> Path:
    """Grava as entradas medidas de um ou mais papéis em CSV.

    O arquivo é reescrito a cada chamada, com cabeçalho, separador ``;`` e
    ponto decimal — o mesmo formato dos demais dados do projeto. Datas vão em
    UTC no formato ISO 8601.
    """
    destino = Path(path)
    destino.parent.mkdir(parents=True, exist_ok=True)
    with destino.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.writer(handle, delimiter=";")
        writer.writerow(ENTRY_COLUMNS)
        for report in reports:
            for entry in report.entries:
                writer.writerow(
                    [
                        report.symbol,
                        entry.setup.value,
                        entry.trigger_start_at.astimezone(timezone.utc).isoformat(),
                        _number(entry.entry_price),
                        _number(entry.stop_price),
                        _number(entry.risk_per_share),
                        entry.horizon_bars,
                        "sim" if entry.stopped else "nao",
                        _number(entry.exit_price),
                        _number(entry.r_multiple),
                        _number(entry.max_favorable_r),
                        _number(entry.max_adverse_r),
                    ]
                )
    return destino


def write_summary_csv(reports: Sequence[BacktestReport], path: str | Path) -> Path:
    """Grava uma linha de resumo por papel, para comparação entre ativos."""
    destino = Path(path)
    destino.parent.mkdir(parents=True, exist_ok=True)
    with destino.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.writer(handle, delimiter=";")
        writer.writerow(SUMMARY_COLUMNS)
        for report in reports:
            summary = summarize(report)
            writer.writerow(
                [
                    report.symbol,
                    report.bars,
                    report.d1_bars,
                    report.horizon,
                    report.first_bar_at.astimezone(timezone.utc).isoformat()
                    if report.first_bar_at
                    else "",
                    report.last_bar_at.astimezone(timezone.utc).isoformat()
                    if report.last_bar_at
                    else "",
                    report.triggers,
                    report.approved,
                    report.skipped,
                    report.truncated,
                    summary["entries"],
                    summary["stopped"],
                    _number(summary.get("stop_rate")),
                    _number(summary.get("mean_r")),
                    _number(summary.get("median_r")),
                    _number(summary.get("mean_mfe_r")),
                    _number(summary.get("mean_mae_r")),
                ]
            )
    return destino


DEFAULT_CAPITAL = 1000.0
"""Capital inicial da simulação em reais."""

DEFAULT_RISK_FRACTION = 0.01
"""Risco por sinal na simulação: 1%, a faixa inferior aprovada pela D-007."""


@dataclass(frozen=True, slots=True)
class EquityPoint:
    """Um ponto da curva de capital, após o desfecho de uma entrada."""

    at: datetime
    equity: float
    signal_id: str
    r_multiple: float


@dataclass(frozen=True, slots=True)
class EquityResult:
    """Resultado da simulação de capital.

    Attributes:
        capital: Capital inicial.
        risk_fraction: Fração do capital arriscada por sinal.
        points: Curva de capital, em ordem cronológica.
        final_equity: Capital ao fim da sequência.
        total_return: Variação percentual sobre o capital inicial.
        max_drawdown: Maior queda percentual desde um pico anterior.
    """

    capital: float
    risk_fraction: float
    points: tuple[EquityPoint, ...]
    final_equity: float
    total_return: float
    max_drawdown: float


def simulate_equity_series(
    points: Sequence[tuple[datetime, str, float]],
    *,
    capital: float = DEFAULT_CAPITAL,
    risk_fraction: float = DEFAULT_RISK_FRACTION,
) -> EquityResult:
    """Núcleo da simulação: instante, identificador e R por entrada."""
    if capital <= 0:
        raise ValueError("capital deve ser positivo.")
    if not 0 < risk_fraction < 1:
        raise ValueError("risk_fraction deve estar entre 0 e 1, exclusivo.")

    ordered = sorted(points, key=lambda item: (item[0], item[1]))
    equity = float(capital)
    peak = equity
    max_drawdown = 0.0
    curve: list[EquityPoint] = []
    for moment, signal_id, r_multiple in ordered:
        equity += r_multiple * equity * risk_fraction
        peak = max(peak, equity)
        if peak > 0:
            max_drawdown = max(max_drawdown, (peak - equity) / peak)
        curve.append(
            EquityPoint(
                at=moment, equity=equity, signal_id=signal_id, r_multiple=r_multiple
            )
        )
    return EquityResult(
        capital=float(capital),
        risk_fraction=risk_fraction,
        points=tuple(curve),
        final_equity=equity,
        total_return=equity / capital - 1.0,
        max_drawdown=max_drawdown,
    )


def simulate_equity(
    entries: Sequence[BacktestEntry],
    *,
    capital: float = DEFAULT_CAPITAL,
    risk_fraction: float = DEFAULT_RISK_FRACTION,
) -> EquityResult:
    """Simula a evolução do capital aplicando risco fixo por sinal.

    Premissas declaradas, não regras aprovadas:

    - cada entrada arrisca ``risk_fraction`` do capital **no momento do
      gatilho**; o resultado em R é aplicado a esse valor;
    - as entradas são processadas em ordem cronológica, uma de cada vez;
    - entradas simultâneas não disputam capital nem limite de risco agregado,
      porque a D-008 trata do teto do operador e não é calculada pelo motor;
    - sem custos, slippage, emolumentos ou imposto.

    Args:
        entries: Entradas medidas pela D-068.
        capital: Capital inicial em reais.
        risk_fraction: Fração do capital arriscada por sinal.

    Returns:
        :class:`EquityResult` com a curva e as medidas de retorno.

    Raises:
        ValueError: Se ``capital`` não for positivo ou ``risk_fraction`` não
            estiver entre 0 e 1, exclusivo.
    """
    return simulate_equity_series(
        [(entry.trigger_start_at, entry.signal_id, entry.r_multiple) for entry in entries],
        capital=capital,
        risk_fraction=risk_fraction,
    )

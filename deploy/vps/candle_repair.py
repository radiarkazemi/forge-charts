"""Drop a close the candles on both sides reject.

Yahoo's gold minute sometimes settles tens of dollars off the price that
was trading, and the next session opens back at that price. The close and
the wick that belongs to it are not a traded candle. A wick whose close
stays with its neighbors is kept, and so is a move the next candle continues.
No bar is created for a gap.
"""

from __future__ import annotations


def repair_reverted_closes(bars: list[dict]) -> list[dict]:
    if len(bars) < 3:
        return bars
    out = [dict(bar) for bar in bars]
    for i in range(len(out) - 1):
        prev = float(bars[i - 1]["close"]) if i else float(bars[i]["open"])
        nxt = float(bars[i + 1]["open"])
        mid = (prev + nxt) / 2.0
        tol = max(12.0, abs(mid) * 0.0035)
        if abs(prev - nxt) > tol:
            continue
        bar = out[i]
        o = float(bar["open"])
        h = float(bar["high"])
        l = float(bar["low"])
        c = float(bar["close"])

        def near(price: float) -> bool:
            return abs(price - mid) <= tol

        def same_print(price: float, outlier: float) -> bool:
            return abs(price - outlier) <= max(1.0, tol * 0.25)

        changed = False
        if not near(c) and near(o):
            outlier = c
            c = o
            changed = True
            if not near(l) and same_print(l, outlier):
                l = min(o, c)
            if not near(h) and same_print(h, outlier):
                h = max(o, c)
        elif not near(o) and near(c):
            outlier = o
            o = c
            changed = True
            if not near(l) and same_print(l, outlier):
                l = min(o, c)
            if not near(h) and same_print(h, outlier):
                h = max(o, c)
        if not changed:
            continue
        h = max(o, h, l, c)
        l = min(o, h, l, c)
        bar["open"] = o
        bar["high"] = h
        bar["low"] = l
        bar["close"] = c
    return out

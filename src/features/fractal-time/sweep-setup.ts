/**
 * XAUUSD London range sweep. Rules were chosen on Dukascopy one-minute gold,
 * Dec 2024 – Nov 2026 (bid fills: 80% winners, +0.22R). On untouched
 * Jan 2022 – Nov 2024 data with bid/ask fills: 76 trades, 59% winners,
 * −0.03R per trade, so treat it as unproven.
 *
 * Rules (New York time, trade date rolls at 17:00):
 *  1. H4 bias: the latest H4 close beyond a confirmed 2/2 fractal swing.
 *  2. London range = 02:00–05:00 high / low.
 *  3. Sweep: the first M5 candle opening 08:50–09:05 that trades beyond the
 *     London side against the bias and closes back inside.
 *  4. CISD: open of the first candle in the latest opposite-color run at or
 *     before the sweep. A deeper sweep before confirmation moves the extreme
 *     and the level. Confirmation = M5 close through the level by 10:10.
 *  5. Enter at the confirmation close. Stop one tick beyond the sweep. Skip
 *     when the stop is under 0.05% of price.
 *  6. Take half at 0.5R and move the stop to entry; the rest targets 2R.
 *     Flat at 11:00. One trade per day.
 */

import { nyLocalSec, nyWallToUtc, type IctBar } from "./ict-time";

const DAY = 86_400;
const M5 = 300;

export const SWEEP_RULES = {
  londonStart: 2 * 60,
  londonEnd: 5 * 60,
  sweepStart: 8 * 60 + 50,
  sweepEnd: 9 * 60 + 10,
  cancelAt: 10 * 60 + 10,
  flatAt: 11 * 60,
  swingK: 2,
  runLookback: 24,
  tick: 0.01,
  minRiskFrac: 0.0005,
  tp1R: 0.5,
  tp2R: 2,
} as const;

export type SweepOutcome = "tp2" | "breakeven" | "stop" | "time" | "open";

export type SweepSetup = {
  tradeDate: number;
  side: 1 | -1;
  londonHigh: number;
  londonLow: number;
  londonFrom: number;
  londonTo: number;
  sweepTime: number;
  extreme: number;
  cisdFrom: number;
  cisdLevel: number;
  entryTime: number;
  entry: number;
  stop: number;
  tp1: number;
  tp2: number;
  flatTime: number;
  tp1Hit: boolean;
  outcome: SweepOutcome;
  exitTime: number;
  exitPrice: number;
  r: number;
};

export type SweepStage = "london" | "noBias" | "watch" | "armed" | "open" | "done" | "none";

export type SweepDayStatus = {
  tradeDate: number;
  bias: 1 | -1 | 0;
  text: string;
  stage: SweepStage;
  londonHigh: number | null;
  londonLow: number | null;
  londonFrom: number;
  londonTo: number;
  windowFrom: number;
  windowTo: number;
  cancelAt: number;
  flatAt: number;
  sweepTime: number | null;
  extreme: number | null;
  cisdFrom: number | null;
  cisdLevel: number | null;
  setup: SweepSetup | null;
};

export type SweepScan = { setups: SweepSetup[]; today: SweepDayStatus | null };

type Agg = { t: number; end: number; o: number; h: number; l: number; c: number };

function aggregate(bars: readonly IctBar[], keyOf: (t: number) => number, span: (key: number) => number): Agg[] {
  const out: Agg[] = [];
  let cur: Agg | null = null;
  let curKey = Number.NaN;
  for (const b of bars) {
    const key = keyOf(b.time);
    if (cur && key === curKey) {
      cur.h = Math.max(cur.h, b.high);
      cur.l = Math.min(cur.l, b.low);
      cur.c = b.close;
      continue;
    }
    cur = { t: b.time, end: span(key), o: b.open, h: b.high, l: b.low, c: b.close };
    curKey = key;
    out.push(cur);
  }
  return out;
}

/** H4 blocks on the 17:00 NY grid; the key is the block start in UTC seconds. */
function h4Key(t: number): number {
  const local = nyLocalSec(t);
  const fromRoll = (((local - 17 * 3_600) % DAY) + DAY) % DAY;
  return t - (fromRoll % (4 * 3_600));
}

type BreakEvent = { end: number; side: 1 | -1 };

function h4Breaks(h4: readonly Agg[], k: number): BreakEvent[] {
  const events: BreakEvent[] = [];
  let sh: number | null = null;
  let sl: number | null = null;
  for (let i = 0; i < h4.length; i += 1) {
    const j = i - k;
    if (j >= k) {
      let isHigh = true;
      let isLow = true;
      for (let x = j - k; x <= j + k; x += 1) {
        if (x === j) continue;
        if (h4[x]!.h >= h4[j]!.h) isHigh = false;
        if (h4[x]!.l <= h4[j]!.l) isLow = false;
      }
      if (isHigh) sh = h4[j]!.h;
      if (isLow) sl = h4[j]!.l;
    }
    const bar = h4[i]!;
    if (sh != null && bar.c > sh) {
      events.push({ end: bar.end, side: 1 });
      sh = null;
    } else if (sl != null && bar.c < sl) {
      events.push({ end: bar.end, side: -1 });
      sl = null;
    }
  }
  return events;
}

function biasAt(events: readonly BreakEvent[], at: number): 1 | -1 | 0 {
  let side: 1 | -1 | 0 = 0;
  for (const e of events) {
    if (e.end > at) break;
    side = e.side;
  }
  return side;
}

function tradeDateOf(t: number): number {
  const local = nyLocalSec(t);
  const tod = ((local % DAY) + DAY) % DAY;
  return local - tod + (tod >= 17 * 3_600 ? DAY : 0);
}

function fmtPrice(p: number): string {
  return p.toFixed(2);
}

/**
 * Scan five-minute (or finer, aggregated) bars. `nowSec` limits the scan so a
 * setup still forming is reported as open instead of being resolved early.
 */
export function scanSweepSetups(bars: readonly IctBar[], nowSec = Math.floor(Date.now() / 1000)): SweepScan {
  const R = SWEEP_RULES;
  // Only fully closed M5 buckets can confirm a sweep or CISD. A forming
  // candle can cross then retract; future data supplied by replay must not
  // affect the historical as-of scan. H4 break timestamps are also closed.
  const available = bars.filter(b=>Number.isFinite(b.time) && b.time <= nowSec &&
    [b.open,b.high,b.low,b.close].every(Number.isFinite) && b.high>=b.low);
  if (available.length < 50) return { setups: [], today: null };
  const m5Available = aggregate(available, (t) => Math.floor(t / M5), (key) => key * M5 + M5);
  const m5 = m5Available.filter(b=>b.end <= nowSec);
  const h4 = aggregate(available, h4Key, (key) => key + 4 * 3_600).filter(b=>b.end <= nowSec);
  if (!m5.length) return {setups:[],today:null};
  const events = h4Breaks(h4, R.swingK);

  const byDate = new Map<number, number[]>();
  m5.forEach((b, i) => {
    const d = tradeDateOf(b.t);
    const list = byDate.get(d);
    if (list) list.push(i);
    else byDate.set(d, [i]);
  });

  const setups: SweepSetup[] = [];
  let today: SweepDayStatus | null = null;
  const dates = [...byDate.keys()].sort((a, b) => a - b);
  const lastDate = dates[dates.length - 1];

  for (const date of dates) {
    const dow = new Date(date * 1000).getUTCDay();
    if (dow === 0 || dow === 6) continue;
    const idx = byDate.get(date)!;
    const at = (min: number) => nyWallToUtc(date, min);
    const lonFrom = at(R.londonStart);
    const lonTo = at(R.londonEnd);
    const winFrom = at(R.sweepStart);
    const winTo = at(R.sweepEnd);
    const cancelTs = at(R.cancelAt);
    const flatTs = at(R.flatAt);
    let lh = -Infinity;
    let ll = Infinity;
    let lonBars = 0;
    for (const i of idx) {
      const b = m5[i]!;
      if (b.t >= lonFrom && b.t < lonTo) {
        lh = Math.max(lh, b.h);
        ll = Math.min(ll, b.l);
        lonBars += 1;
      }
    }
    const day: SweepDayStatus = {
      tradeDate: date,
      bias: 0,
      text: "",
      stage: "none",
      londonHigh: Number.isFinite(lh) ? lh : null,
      londonLow: Number.isFinite(ll) ? ll : null,
      londonFrom: lonFrom,
      londonTo: lonTo,
      windowFrom: winFrom,
      windowTo: winTo,
      cancelAt: cancelTs,
      flatAt: flatTs,
      sweepTime: null,
      extreme: null,
      cisdFrom: null,
      cisdLevel: null,
      setup: null,
    };
    const status = (bias: 1 | -1 | 0, text: string, stage: SweepStage, extra: Partial<SweepDayStatus> = {}) => {
      if (date === lastDate) today = { ...day, ...extra, bias, text, stage };
    };
    const bias = biasAt(events, winFrom);
    const biasText = bias === 1 ? "H4 bullish" : bias === -1 ? "H4 bearish" : "H4 no break yet";
    if (nowSec < lonTo) {
      status(bias, `${biasText} · London building`, "london");
      continue;
    }
    if (lonBars < 30) {
      status(bias, `${biasText} · London range incomplete`, "none");
      continue;
    }
    if (bias === 0) {
      status(0, "No H4 structure break yet", "noBias");
      continue;
    }
    const watch = bias === 1 ? `London low ${fmtPrice(ll)}` : `London high ${fmtPrice(lh)}`;
    if (nowSec < winFrom) {
      status(bias, `${biasText} · watch 08:50–09:05 sweep of ${watch}`, "watch");
      continue;
    }

    let sweepI = -1;
    for (const i of idx) {
      const b = m5[i]!;
      if (b.t < winFrom || b.t >= winTo) continue;
      if (bias === 1 ? b.l < ll && b.c > ll : b.h > lh && b.c < lh) {
        sweepI = i;
        break;
      }
    }
    if (sweepI < 0) {
      if (nowSec < winTo) status(bias, `${biasText} · waiting for sweep of ${watch}`, "watch");
      else status(bias, `No trade · ${watch} not swept and closed back inside 08:50–09:05`, "none");
      continue;
    }

    const against = (i: number) => (bias === 1 ? m5[i]!.c < m5[i]!.o : m5[i]!.c > m5[i]!.o);
    const runStart = (end: number): number | null => {
      let k = end;
      while (k >= 0 && end - k < R.runLookback && !against(k)) k -= 1;
      let first: number | null = null;
      while (k >= 0 && end - k < R.runLookback && against(k)) {
        first = k;
        k -= 1;
      }
      return first;
    };
    let first = runStart(sweepI);
    if (first == null) {
      status(bias, "No trade · no opposite run before the sweep", "none", { sweepTime: m5[sweepI]!.t });
      continue;
    }
    let level = m5[first]!.o;
    let extreme = bias === 1 ? m5[sweepI]!.l : m5[sweepI]!.h;
    let conf = -1;
    for (let q = sweepI; q < m5.length; q += 1) {
      const b = m5[q]!;
      if (b.end > cancelTs || tradeDateOf(b.t) !== date) break;
      if (q !== sweepI && (bias === 1 ? b.l < extreme : b.h > extreme)) {
        extreme = bias === 1 ? b.l : b.h;
        const nf = runStart(q);
        if (nf != null) {
          first = nf;
          level = m5[nf]!.o;
        }
      }
      if (bias === 1 ? b.c > level : b.c < level) {
        conf = q;
        break;
      }
    }
    const armed = { sweepTime: m5[sweepI]!.t, extreme, cisdFrom: m5[first]!.t, cisdLevel: level };
    if (conf < 0) {
      if (nowSec < cancelTs) {
        status(bias, `${bias === 1 ? "Long" : "Short"} armed · wait for M5 close ${bias === 1 ? "above" : "below"} CISD ${fmtPrice(level)}`, "armed", armed);
      } else {
        status(bias, "No trade · no CISD close by 10:10", "none", armed);
      }
      continue;
    }

    const entry = m5[conf]!.c;
    const stop = bias === 1 ? extreme - R.tick : extreme + R.tick;
    const risk = Math.abs(entry - stop);
    if (risk < R.minRiskFrac * entry) {
      status(bias, "No trade · stop too tight (< 0.05% of price)", "none", armed);
      continue;
    }
    const tp1 = entry + bias * R.tp1R * risk;
    const tp2 = entry + bias * R.tp2R * risk;
    const setup: SweepSetup = {
      tradeDate: date,
      side: bias,
      londonHigh: lh,
      londonLow: ll,
      londonFrom: lonFrom,
      londonTo: lonTo,
      sweepTime: m5[sweepI]!.t,
      extreme,
      cisdFrom: m5[first]!.t,
      cisdLevel: level,
      entryTime: m5[conf]!.end,
      entry,
      stop,
      tp1,
      tp2,
      flatTime: flatTs,
      tp1Hit: false,
      outcome: "open",
      exitTime: flatTs,
      exitPrice: entry,
      r: 0,
    };
    let curStop = stop;
    let resolved = false;
    for (let q = conf + 1; q < m5.length; q += 1) {
      const b = m5[q]!;
      if (tradeDateOf(b.t) !== date || b.t > flatTs) break;
      if (b.t === flatTs) {
        const px = b.o;
        const rest = ((px - entry) * bias) / risk;
        setup.outcome = "time";
        setup.exitTime = b.t;
        setup.exitPrice = px;
        setup.r = setup.tp1Hit ? 0.5 * R.tp1R + 0.5 * rest : rest;
        resolved = true;
        break;
      }
      const hitStop = bias === 1 ? b.l <= curStop : b.h >= curStop;
      if (hitStop) {
        setup.outcome = setup.tp1Hit ? "breakeven" : "stop";
        setup.exitTime = b.t;
        setup.exitPrice = curStop;
        setup.r = setup.tp1Hit ? 0.5 * R.tp1R : -1;
        resolved = true;
        break;
      }
      if (!setup.tp1Hit && (bias === 1 ? b.h >= tp1 : b.l <= tp1)) {
        setup.tp1Hit = true;
        curStop = entry;
      }
      if (bias === 1 ? b.h >= tp2 : b.l <= tp2) {
        setup.outcome = "tp2";
        setup.exitTime = b.t;
        setup.exitPrice = tp2;
        setup.r = 0.5 * R.tp1R + 0.5 * R.tp2R;
        resolved = true;
        break;
      }
    }
    if (!resolved && nowSec >= flatTs) {
      // The scheduled exit needs only the actual 11:00 open, not that
      // candle's future close. Never use a later day's open for this exit.
      const flat = m5Available.find(b=>b.t===flatTs);
      if(flat){
        const rest=((flat.o-entry)*bias)/risk;
        setup.outcome="time";
        setup.exitTime=flatTs;
        setup.exitPrice=flat.o;
        setup.r=setup.tp1Hit ? 0.5*R.tp1R+0.5*rest : rest;
        resolved=true;
      }
    }
    if (!resolved) {
      const lastBar = m5.slice(conf).filter(b=>tradeDateOf(b.t)===date && b.t<flatTs).at(-1) ?? m5[conf]!;
      setup.exitTime = Math.min(flatTs, lastBar.end, nowSec);
      setup.exitPrice = lastBar.c;
      setup.r = setup.tp1Hit ? 0.5 * R.tp1R + (0.5 * ((lastBar.c - entry) * bias)) / risk : ((lastBar.c - entry) * bias) / risk;
    }
    setups.push(setup);
    const dir = bias === 1 ? "Long" : "Short";
    status(
      bias,
      setup.outcome === "open"
        ? `${dir} @ ${fmtPrice(entry)} · SL ${fmtPrice(stop)} · TP1 ${fmtPrice(tp1)} · TP2 ${fmtPrice(tp2)}`
        : `${dir} done · ${setup.outcome} · ${setup.r >= 0 ? "+" : ""}${setup.r.toFixed(2)}R`,
      setup.outcome === "open" ? "open" : "done",
      { ...armed, setup },
    );
  }
  return { setups, today };
}

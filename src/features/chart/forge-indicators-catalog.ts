/**
 * Catalog of Forge custom studies for the Indicators dialog.
 * `studyId` is what Charting Library createStudy expects for custom indicators.
 */

import { ORCA_STRUCTURE_STUDY_ID, ORCA_STRUCTURE_STUDY_NAME } from "./orca-structure-indicator";
import { BOS_MSS_STUDY_ID, BOS_MSS_STUDY_NAME } from "./bos-mss-indicator";
import { OB_CISD_STUDY_ID, OB_CISD_STUDY_NAME } from "./order-block-cisd-indicator";
import { IFVG_BPR_STUDY_ID, IFVG_BPR_STUDY_NAME } from "./ifvg-bpr-indicator";
import { DEALING_RANGES_STUDY_ID, DEALING_RANGES_STUDY_NAME } from "./dealing-ranges-indicator";
import { GOLD_FORGE_STUDY_ID, GOLD_FORGE_STUDY_NAME } from "./gold-forge-indicator";
import { isDevSite } from "@/dev-site";
import { FRACTAL_IGOR_STUDY_ID, FRACTAL_IGOR_STUDY_NAME } from "./fractal-igor-indicator";
import { WILLIAMS_FRACTALS_STUDY_ID, WILLIAMS_FRACTALS_STUDY_NAME } from "./williams-fractals-indicator";
import { ZIGZAG_STUDY_ID, ZIGZAG_STUDY_NAME } from "./zigzag-indicator";
import { CERTAINTY_STUDY_ID, CERTAINTY_STUDY_NAME } from "./forge-certainty-indicator";
import { FTA_STUDY_ID, FTA_STUDY_NAME } from "./forge-trading-assistant-indicator";
import { HTF_CANDLES_STUDY_ID, HTF_CANDLES_STUDY_NAME } from "./htf-candles-indicator";
import { IRL_ERL_STUDY_ID, IRL_ERL_STUDY_NAME } from "./irl-erl-indicator";
import { REAL_SWINGS_STUDY_ID, REAL_SWINGS_STUDY_NAME } from "./real-swings-indicator";
import { REPLAY_MENTOR_STUDY_ID, REPLAY_MENTOR_STUDY_NAME } from "./replay-mentor-indicator";
import { SESSIONS_STUDY_ID, SESSIONS_STUDY_NAME } from "./sessions-indicator";
import { FRACTAL_TIME_STUDY_ID, FRACTAL_TIME_STUDY_NAME } from "./fractal-time-indicator";
import { SWEEP_SETUP_STUDY_ID, SWEEP_SETUP_STUDY_NAME } from "./sweep-setup-indicator";
import { SI_STUDY_ID, SI_STUDY_NAME } from "./structure-intelligence-indicator";
import { WATERMARK_STUDY_ID, WATERMARK_STUDY_NAME } from "./watermark-indicator";

export type IndicatorNavId =
  | "favorites"
  | "myScripts"
  | "technicals"
  | "editorsPicks"
  | "top"
  | "trending";

export interface ForgeIndicatorEntry {
  readonly id: string;
  readonly name: string;
  /** createStudy target (metainfo id for custom studies). */
  readonly studyId: string;
  readonly author: string;
  readonly shortDescription: string;
  readonly tags: readonly string[];
  readonly favorite: boolean;
  /** Soft popularity label for TV-like list (display only). */
  readonly usesLabel: string;
  readonly section: "forge" | "builtin";
}

/** Built-in CL studies we surface alongside Forge scripts. */
export const BUILTIN_INDICATORS: readonly ForgeIndicatorEntry[] = [
  {
    id: "builtin-volume",
    name: "Volume",
    studyId: "Volume",
    author: "Forge",
    shortDescription: "Volume histogram",
    tags: ["volume", "technicals"],
    favorite: false,
    usesLabel: "—",
    section: "builtin",
  },
  {
    id: "builtin-sma",
    name: "Moving Average",
    studyId: "Moving Average",
    author: "Forge",
    shortDescription: "Simple moving average",
    tags: ["ma", "sma", "technicals"],
    favorite: false,
    usesLabel: "—",
    section: "builtin",
  },
  {
    id: "builtin-ema",
    name: "Moving Average Exponential",
    studyId: "Moving Average Exponential",
    author: "Forge",
    shortDescription: "EMA",
    tags: ["ema", "ma", "technicals"],
    favorite: false,
    usesLabel: "—",
    section: "builtin",
  },
  {
    id: "builtin-rsi",
    name: "Relative Strength Index",
    studyId: "Relative Strength Index",
    author: "Forge",
    shortDescription: "RSI",
    tags: ["rsi", "momentum", "technicals"],
    favorite: false,
    usesLabel: "—",
    section: "builtin",
  },
  {
    id: "builtin-macd",
    name: "MACD",
    studyId: "MACD",
    author: "Forge",
    shortDescription: "MACD",
    tags: ["macd", "momentum", "technicals"],
    favorite: false,
    usesLabel: "—",
    section: "builtin",
  },
  {
    id: "builtin-bb",
    name: "Bollinger Bands",
    studyId: "Bollinger Bands",
    author: "Forge",
    shortDescription: "Bollinger Bands",
    tags: ["bb", "bands", "technicals"],
    favorite: false,
    usesLabel: "—",
    section: "builtin",
  },
  {
    id: "builtin-atr",
    name: "Average True Range",
    studyId: "Average True Range",
    author: "Forge",
    shortDescription: "ATR",
    tags: ["atr", "volatility", "technicals"],
    favorite: false,
    usesLabel: "—",
    section: "builtin",
  },
  {
    id: "builtin-wma",
    name: "Moving Average Weighted",
    studyId: "Moving Average Weighted",
    author: "Forge",
    shortDescription: "Weighted moving average",
    tags: ["wma", "ma", "technicals"],
    favorite: false,
    usesLabel: "—",
    section: "builtin",
  },
  {
    id: "builtin-hull",
    name: "Hull Moving Average",
    studyId: "Hull Moving Average",
    author: "Forge",
    shortDescription: "Hull moving average",
    tags: ["hull", "hma", "ma", "technicals"],
    favorite: false,
    usesLabel: "—",
    section: "builtin",
  },
  {
    id: "builtin-vwma",
    name: "VWMA",
    studyId: "VWMA",
    author: "Forge",
    shortDescription: "Volume weighted moving average",
    tags: ["vwma", "ma", "volume", "technicals"],
    favorite: false,
    usesLabel: "—",
    section: "builtin",
  },
  {
    id: "builtin-vwap",
    name: "VWAP",
    studyId: "VWAP",
    author: "Forge",
    shortDescription: "Volume weighted average price",
    tags: ["vwap", "volume", "technicals"],
    favorite: false,
    usesLabel: "—",
    section: "builtin",
  },
  {
    id: "builtin-stoch",
    name: "Stochastic",
    studyId: "Stochastic",
    author: "Forge",
    shortDescription: "Stochastic oscillator",
    tags: ["stochastic", "momentum", "technicals"],
    favorite: false,
    usesLabel: "—",
    section: "builtin",
  },
  {
    id: "builtin-stoch-rsi",
    name: "Stochastic RSI",
    studyId: "Stochastic RSI",
    author: "Forge",
    shortDescription: "Stochastic RSI",
    tags: ["stochrsi", "rsi", "momentum", "technicals"],
    favorite: false,
    usesLabel: "—",
    section: "builtin",
  },
  {
    id: "builtin-cci",
    name: "Commodity Channel Index",
    studyId: "Commodity Channel Index",
    author: "Forge",
    shortDescription: "CCI",
    tags: ["cci", "momentum", "technicals"],
    favorite: false,
    usesLabel: "—",
    section: "builtin",
  },
  {
    id: "builtin-adx",
    name: "Average Directional Index",
    studyId: "Average Directional Index",
    author: "Forge",
    shortDescription: "ADX",
    tags: ["adx", "trend", "technicals"],
    favorite: false,
    usesLabel: "—",
    section: "builtin",
  },
  {
    id: "builtin-momentum",
    name: "Momentum",
    studyId: "Momentum",
    author: "Forge",
    shortDescription: "Momentum",
    tags: ["momentum", "technicals"],
    favorite: false,
    usesLabel: "—",
    section: "builtin",
  },
  {
    id: "builtin-roc",
    name: "Rate Of Change",
    studyId: "Rate Of Change",
    author: "Forge",
    shortDescription: "Rate of change",
    tags: ["roc", "momentum", "technicals"],
    favorite: false,
    usesLabel: "—",
    section: "builtin",
  },
  {
    id: "builtin-willr",
    name: "Williams %R",
    studyId: "Williams %R",
    author: "Forge",
    shortDescription: "Williams Percent Range",
    tags: ["williams", "momentum", "technicals"],
    favorite: false,
    usesLabel: "—",
    section: "builtin",
  },
  {
    id: "builtin-ao",
    name: "Awesome Oscillator",
    studyId: "Awesome Oscillator",
    author: "Forge",
    shortDescription: "Awesome Oscillator",
    tags: ["ao", "momentum", "technicals"],
    favorite: false,
    usesLabel: "—",
    section: "builtin",
  },
  {
    id: "builtin-uo",
    name: "Ultimate Oscillator",
    studyId: "Ultimate Oscillator",
    author: "Forge",
    shortDescription: "Ultimate Oscillator",
    tags: ["ultimate", "momentum", "technicals"],
    favorite: false,
    usesLabel: "—",
    section: "builtin",
  },
  {
    id: "builtin-trix",
    name: "TRIX",
    studyId: "TRIX",
    author: "Forge",
    shortDescription: "TRIX",
    tags: ["trix", "momentum", "technicals"],
    favorite: false,
    usesLabel: "—",
    section: "builtin",
  },
  {
    id: "builtin-mfi",
    name: "Money Flow Index",
    studyId: "Money Flow Index",
    author: "Forge",
    shortDescription: "Money Flow Index",
    tags: ["mfi", "volume", "technicals"],
    favorite: false,
    usesLabel: "—",
    section: "builtin",
  },
  {
    id: "builtin-obv",
    name: "On Balance Volume",
    studyId: "On Balance Volume",
    author: "Forge",
    shortDescription: "On Balance Volume",
    tags: ["obv", "volume", "technicals"],
    favorite: false,
    usesLabel: "—",
    section: "builtin",
  },
  {
    id: "builtin-cmf",
    name: "Chaikin Money Flow",
    studyId: "Chaikin Money Flow",
    author: "Forge",
    shortDescription: "Chaikin Money Flow",
    tags: ["cmf", "volume", "technicals"],
    favorite: false,
    usesLabel: "—",
    section: "builtin",
  },
  {
    id: "builtin-ad",
    name: "Accumulation/Distribution",
    studyId: "Accumulation/Distribution",
    author: "Forge",
    shortDescription: "Accumulation/Distribution",
    tags: ["ad", "volume", "technicals"],
    favorite: false,
    usesLabel: "—",
    section: "builtin",
  },
  {
    id: "builtin-ichimoku",
    name: "Ichimoku Cloud",
    studyId: "Ichimoku Cloud",
    author: "Forge",
    shortDescription: "Ichimoku Cloud",
    tags: ["ichimoku", "trend", "technicals"],
    favorite: false,
    usesLabel: "—",
    section: "builtin",
  },
  {
    id: "builtin-psar",
    name: "Parabolic SAR",
    studyId: "Parabolic SAR",
    author: "Forge",
    shortDescription: "Parabolic SAR",
    tags: ["sar", "trend", "technicals"],
    favorite: false,
    usesLabel: "—",
    section: "builtin",
  },
  {
    id: "builtin-supertrend",
    name: "SuperTrend",
    studyId: "SuperTrend",
    author: "Forge",
    shortDescription: "SuperTrend",
    tags: ["supertrend", "trend", "technicals"],
    favorite: false,
    usesLabel: "—",
    section: "builtin",
  },
  {
    id: "builtin-donchian",
    name: "Donchian Channels",
    studyId: "Donchian Channels",
    author: "Forge",
    shortDescription: "Donchian Channels",
    tags: ["donchian", "bands", "technicals"],
    favorite: false,
    usesLabel: "—",
    section: "builtin",
  },
  {
    id: "builtin-keltner",
    name: "Keltner Channels",
    studyId: "Keltner Channels",
    author: "Forge",
    shortDescription: "Keltner Channels",
    tags: ["keltner", "bands", "technicals"],
    favorite: false,
    usesLabel: "—",
    section: "builtin",
  },
  {
    id: "builtin-envelopes",
    name: "Envelopes",
    studyId: "Envelopes",
    author: "Forge",
    shortDescription: "Moving average envelopes",
    tags: ["envelope", "bands", "technicals"],
    favorite: false,
    usesLabel: "—",
    section: "builtin",
  },
  {
    id: "builtin-bb-width",
    name: "Bollinger Bands Width",
    studyId: "Bollinger Bands Width",
    author: "Forge",
    shortDescription: "Bollinger Band width",
    tags: ["bb", "bands", "volatility", "technicals"],
    favorite: false,
    usesLabel: "—",
    section: "builtin",
  },
  {
    id: "builtin-pivots",
    name: "Pivot Points Standard",
    studyId: "Pivot Points Standard",
    author: "Forge",
    shortDescription: "Standard pivot points",
    tags: ["pivot", "technicals"],
    favorite: false,
    usesLabel: "—",
    section: "builtin",
  },
  {
    id: "builtin-vortex",
    name: "Vortex Indicator",
    studyId: "Vortex Indicator",
    author: "Forge",
    shortDescription: "Vortex Indicator",
    tags: ["vortex", "trend", "technicals"],
    favorite: false,
    usesLabel: "—",
    section: "builtin",
  },
  {
    id: "builtin-stddev",
    name: "Standard Deviation",
    studyId: "Standard Deviation",
    author: "Forge",
    shortDescription: "Standard deviation",
    tags: ["stddev", "volatility", "technicals"],
    favorite: false,
    usesLabel: "—",
    section: "builtin",
  },
] as const;

export const FORGE_INDICATORS: readonly ForgeIndicatorEntry[] = [
  {
    id: "builtin-williams-fractal",
    name: WILLIAMS_FRACTALS_STUDY_NAME,
    studyId: WILLIAMS_FRACTALS_STUDY_ID,
    author: "Forge",
    shortDescription: "Williams fractal up and down marks on the pivot candle",
    tags: ["fractal", "williams", "technicals"],
    favorite: true,
    usesLabel: "Forge",
    section: "forge",
  },
  {
    id: "builtin-zigzag",
    name: ZIGZAG_STUDY_NAME,
    studyId: ZIGZAG_STUDY_ID,
    author: "Forge",
    shortDescription: "Zigzag reversals, projected pivot, price and volume",
    tags: ["zigzag", "swing", "technicals"],
    favorite: true,
    usesLabel: "Forge",
    section: "forge",
  },
  {
    id: "forge-fractal-time",
    name: FRACTAL_TIME_STUDY_NAME,
    studyId: FRACTAL_TIME_STUDY_ID,
    author: "Forge VIP",
    shortDescription: "Season, kill zones, macro times, and clocks",
    tags: ["fractal", "time", "season", "session", "macro", "killzone", "ny", "tehran", "london", "tokyo"],
    favorite: true,
    usesLabel: "Forge VIP",
    section: "forge",
  },
  {
    id: "forge-sweep-setup",
    name: SWEEP_SETUP_STUDY_NAME,
    studyId: SWEEP_SETUP_STUDY_ID,
    author: "Forge VIP",
    shortDescription: "Gold London sweep → CISD · entry, SL, TP1, TP2, exit",
    tags: ["sweep", "setup", "london", "cisd", "gold", "xauusd", "ict", "entry", "ny"],
    favorite: true,
    usesLabel: "Forge VIP",
    section: "forge",
  },
  {
    id: "forge-ifvg-bpr",
    name: IFVG_BPR_STUDY_NAME,
    studyId: IFVG_BPR_STUDY_ID,
    author: "Forge VIP",
    shortDescription: "Inversion FVG · balanced price range",
    tags: ["ifvg", "fvg", "bpr", "ict", "imbalance"],
    favorite: true,
    usesLabel: "Forge VIP",
    section: "forge",
  },
  {
    id: "forge-ob-cisd",
    name: OB_CISD_STUDY_NAME,
    studyId: OB_CISD_STUDY_ID,
    author: "Forge VIP",
    shortDescription: "Order block · dashed CISD level",
    tags: ["orderblock", "ob", "cisd", "ict", "smc"],
    favorite: true,
    usesLabel: "Forge VIP",
    section: "forge",
  },
  {
    id: "forge-bos-mss",
    name: BOS_MSS_STUDY_NAME,
    studyId: BOS_MSS_STUDY_ID,
    author: "Forge VIP",
    shortDescription: "BOS+ · BOS- · MSS+ · MSS-",
    tags: ["bos", "mss", "structure", "ict"],
    favorite: true,
    usesLabel: "Forge VIP",
    section: "forge",
  },
  {
    id: "forge-irl-erl",
    name: IRL_ERL_STUDY_NAME,
    studyId: IRL_ERL_STUDY_ID,
    author: "Forge VIP",
    shortDescription: "Internal & external range liquidity",
    tags: ["irl", "erl", "liquidity", "ict"],
    favorite: true,
    usesLabel: "Forge VIP",
    section: "forge",
  },
  {
    id: "forge-real-swings",
    name: REAL_SWINGS_STUDY_NAME,
    studyId: REAL_SWINGS_STUDY_ID,
    author: "Forge VIP",
    shortDescription: "Styleable swing high / low markers",
    tags: ["swing", "hl", "structure"],
    favorite: true,
    usesLabel: "Forge VIP",
    section: "forge",
  },
  {
    id: "forge-fractal",
    name: FRACTAL_IGOR_STUDY_NAME,
    studyId: FRACTAL_IGOR_STUDY_ID,
    author: "Forge VIP",
    shortDescription: "Chart Champions fractal swings",
    tags: ["fractal", "igor", "swing"],
    favorite: true,
    usesLabel: "Forge VIP",
    section: "forge",
  },
  {
    id: "forge-dr",
    name: DEALING_RANGES_STUDY_NAME,
    studyId: DEALING_RANGES_STUDY_ID,
    author: "Forge VIP",
    shortDescription: "ICT dealing ranges · 0 / 0.5 / 1",
    tags: ["dealing", "range", "dr", "ict", "ote"],
    favorite: true,
    usesLabel: "Forge VIP",
    section: "forge",
  },
  {
    id: "forge-gold",
    name: GOLD_FORGE_STUDY_NAME,
    studyId: GOLD_FORGE_STUDY_ID,
    author: "Forge VIP",
    shortDescription: "Dealing range, BOS / MSS, liquidity, FVG, order block, and CISD",
    tags: ["gold", "forge", "dealing", "range", "mtf"],
    favorite: true,
    usesLabel: "Forge VIP",
    section: "forge",
  },
  {
    id: "forge-si",
    name: SI_STUDY_NAME,
    studyId: SI_STUDY_ID,
    author: "Forge VIP",
    shortDescription: "Structure Intelligence POI 1:3",
    tags: ["structure", "poi", "si", "fvg", "ob"],
    favorite: true,
    usesLabel: "Forge VIP",
    section: "forge",
  },
  {
    id: "forge-sessions",
    name: SESSIONS_STUDY_NAME,
    studyId: SESSIONS_STUDY_ID,
    author: "Forge VIP",
    shortDescription: "Asia · London · New York sessions",
    tags: ["sessions", "asia", "london", "ny"],
    favorite: true,
    usesLabel: "Forge VIP",
    section: "forge",
  },
  {
    id: "forge-htf",
    name: HTF_CANDLES_STUDY_NAME,
    studyId: HTF_CANDLES_STUDY_ID,
    author: "Forge VIP",
    shortDescription: "Higher-timeframe candles, FVG, and volume imbalance",
    tags: ["htf", "candles", "ict", "fadi"],
    favorite: true,
    usesLabel: "Forge VIP",
    section: "forge",
  },
  {
    id: "forge-fta",
    name: FTA_STUDY_NAME,
    studyId: FTA_STUDY_ID,
    author: "Forge VIP",
    shortDescription: "Texas · Manual Buy/Sell · Stop entry",
    tags: ["assistant", "buy", "sell", "texas"],
    favorite: true,
    usesLabel: "Forge VIP",
    section: "forge",
  },
  {
    id: "forge-certainty",
    name: CERTAINTY_STUDY_NAME,
    studyId: CERTAINTY_STUDY_ID,
    author: "Forge VIP",
    shortDescription: "Certainty · SI POI · DR bias · 1:3",
    tags: ["certainty", "signal", "dr", "si"],
    favorite: true,
    usesLabel: "Forge VIP",
    section: "forge",
  },
  {
    id: "forge-mentor",
    name: REPLAY_MENTOR_STUDY_NAME,
    studyId: REPLAY_MENTOR_STUDY_ID,
    author: "Forge VIP",
    shortDescription: "Beginner ICT overlays for replay",
    tags: ["mentor", "replay", "ict", "fvg"],
    favorite: true,
    usesLabel: "Forge VIP",
    section: "forge",
  },
  {
    id: "forge-orca",
    name: ORCA_STRUCTURE_STUDY_NAME,
    studyId: ORCA_STRUCTURE_STUDY_ID,
    author: "Forge",
    shortDescription: "Confirmed BOS/MSS · protected swing · 50% · live only (hidden in replay)",
    tags: ["orca", "ict", "structure", "bos", "mss"],
    favorite: true,
    usesLabel: "Forge",
    section: "forge",
  },
  {
    id: "forge-watermark",
    name: WATERMARK_STUDY_NAME,
    studyId: WATERMARK_STUDY_ID,
    author: "Forge VIP",
    shortDescription: "Chart watermark title / subtitle",
    tags: ["watermark", "brand"],
    favorite: true,
    usesLabel: "Forge VIP",
    section: "forge",
  },
] as const;

export const ALL_INDICATORS: readonly ForgeIndicatorEntry[] = [
  ...FORGE_INDICATORS,
  ...BUILTIN_INDICATORS,
];

/** Williams Fractals and Zigzag stay on the product chart. */
const SHARED_STUDY_IDS = new Set(["builtin-williams-fractal", "builtin-zigzag"]);

/** Watermark, Forge Sessions and Forge Orca are on the product chart. The other VIP studies stay on dev and team. */
const PRODUCT_STUDY_IDS = new Set(["forge-watermark", "forge-sessions", "forge-orca"]);

const keyOf = (value: string) => value.trim().toLowerCase().split("@")[0]!.replace(/[^a-z0-9]/g, "");
const aliases: Record<string, string> = {
  "fractaltimealignment": "forge-fractal-time",
  "fractalandtime": "forge-fractal-time",
  "fractaltime": "forge-fractal-time",
  "forgesi": "forge-si",
  "sessionsluxalgo": "forge-sessions",
  "forgewatermark": "forge-watermark",
  "agfxwatermark": "forge-watermark",
  "forgeta": "forge-fta",
  "replaymentor": "forge-mentor",
  "realSwings": "forge-real-swings",
};
const forgeIndex = new Map<string, ForgeIndicatorEntry>();
for (const entry of FORGE_INDICATORS) {
  for (const token of [entry.id, entry.name, entry.studyId]) forgeIndex.set(keyOf(token), entry);
}
for (const [alias, id] of Object.entries(aliases)) {
  const match = FORGE_INDICATORS.find(entry => entry.id === id);
  if (match) forgeIndex.set(keyOf(alias), match);
}
export function findForgeIndicator(name: string): ForgeIndicatorEntry | undefined {
  return forgeIndex.get(keyOf(name));
}

const PINNED_FAVORITES = [WILLIAMS_FRACTALS_STUDY_NAME, ZIGZAG_STUDY_NAME];
const PRODUCT_FAVORITES = [WATERMARK_STUDY_NAME, SESSIONS_STUDY_NAME, ORCA_STRUCTURE_STUDY_NAME];

/** True for a Forge VIP study name, catalog id, or metainfo id. */
export function isVipForgeIndicator(name: string): boolean {
  const entry = findForgeIndicator(name);
  return Boolean(entry && !SHARED_STUDY_IDS.has(entry.id) && !PRODUCT_STUDY_IDS.has(entry.id));
}

/** Resolve every registered custom study, including an older metainfo version. */
export function studyIdForName(name: string): string {
  return findForgeIndicator(name)?.studyId ?? name;
}
export function indicatorAllowedForSite(name: string, dev = isDevSite()): boolean {
  return dev || !isVipForgeIndicator(name);
}

/** Product charts keep exactly the five shared custom studies. */
export function indicatorsForThisSite(dev = isDevSite()): readonly ForgeIndicatorEntry[] {
  if (dev) return ALL_INDICATORS;
  return ALL_INDICATORS.filter(entry => entry.section !== "forge" || SHARED_STUDY_IDS.has(entry.id) || PRODUCT_STUDY_IDS.has(entry.id))
    .map(entry => SHARED_STUDY_IDS.has(entry.id) ? { ...entry, section: "builtin" as const } : entry);
}

export function favoritesForThisSite(names: readonly string[], dev = isDevSite()): string[] {
  const kept = names.filter(name => indicatorAllowedForSite(name, dev));
  const pinned = dev ? PINNED_FAVORITES : [...PINNED_FAVORITES, ...PRODUCT_FAVORITES];
  for (const name of [...pinned].reverse()) {
    const index = kept.findIndex((item) => item.toLowerCase() === name.toLowerCase());
    if (index >= 0) kept.splice(index, 1);
    kept.unshift(name);
  }
  return kept;
}

import type { ThemeMode } from "@/application";
import type { Interval } from "@/domain";
import { FONT_FAMILY, TOKENS } from "@/shared/theme/tokens";
import type {
  ChartingLibraryFeatureset,
  ChartingLibraryWidgetOptions,
  CustomIndicator,
  DrawingToolIdentifier,
  IBasicDataFeed,
  IExternalSaveLoadAdapter,
  ResolutionString,
  TimeFrameItem,
} from "./types";
import { createDealingRangesIndicator } from "@/features/chart/dealing-ranges-indicator";
import { createGoldForgeIndicator } from "@/features/chart/gold-forge-indicator";
import { createSessionsIndicator } from "@/features/chart/sessions-indicator";
import { isDevSite } from "@/dev-site";
import { favoritesForThisSite } from "@/features/chart/forge-indicators-catalog";
import { createFractalTimeIndicator } from "@/features/chart/fractal-time-indicator";
import { createWilliamsFractalsIndicator } from "@/features/chart/williams-fractals-indicator";
import { createZigzagIndicator } from "@/features/chart/zigzag-indicator";
import { createSweepSetupIndicator } from "@/features/chart/sweep-setup-indicator";
import { createHtfCandlesIndicator } from "@/features/chart/htf-candles-indicator";
import { createStructureIntelligenceIndicator } from "@/features/chart/structure-intelligence-indicator";
import { createReplayMentorIndicator } from "@/features/chart/replay-mentor-indicator";
import { createForgeTradingAssistantIndicator } from "@/features/chart/forge-trading-assistant-indicator";
import { createForgeCertaintyIndicator } from "@/features/chart/forge-certainty-indicator";
import { createFractalIgorIndicator } from "@/features/chart/fractal-igor-indicator";
import { createRealSwingsIndicator } from "@/features/chart/real-swings-indicator";
import { createOrcaStructureIndicator } from "@/features/chart/orca-structure-indicator";
import { createBosMssIndicator } from "@/features/chart/bos-mss-indicator";
import { createOrderBlockCisdIndicator } from "@/features/chart/order-block-cisd-indicator";
import { createIfvgBprIndicator } from "@/features/chart/ifvg-bpr-indicator";
import { createIrlErlIndicator } from "@/features/chart/irl-erl-indicator";
import { createWatermarkIndicator } from "@/features/chart/watermark-indicator";
import type { ISettingsAdapter } from "./types";
import { DEFAULT_FAVORITE_INDICATORS } from "@/features/profile-sync";

export interface WidgetOptionsInput {
  readonly container: HTMLElement;
  readonly datafeed: IBasicDataFeed;
  readonly saveLoadAdapter: IExternalSaveLoadAdapter;
  readonly libraryPath: string;
  readonly symbol: string;
  readonly interval: Interval;
  readonly theme: ThemeMode;
  readonly savedState?: object;
  /** Narrow viewports get adaptive header labels and mobile chart features. */
  readonly isMobile?: boolean;
  /** No left drawing toolbar (secondary panes). */
  readonly secondaryPane?: boolean;
  /**
   * Hide the Charting Library top header (multi-layout uses a shared Forge bar
   * above the grid). Left toolbar can still be enabled on the primary pane.
   */
  readonly hideHeader?: boolean;
  /**
   * Persists CL favorites / user settings into ScopedStorage (and cloud sync).
   * Takes precedence over localStorage favorites.
   */
  readonly settingsAdapter?: ISettingsAdapter;
}

const ENABLED_FEATURES: ChartingLibraryFeatureset[] = [
  "header_widget",
  "header_symbol_search",
  "header_resolutions",
  "header_chart_type",
  "header_indicators",
  "header_compare",
  "header_undo_redo",
  "header_quick_search",
  "header_screenshot",
  "header_settings",
  "header_fullscreen_button",
  "header_saveload",
  "header_in_fullscreen_mode",
  "side_toolbar_in_fullscreen_mode",
  "left_toolbar",
  "show_object_tree",
  "object_tree_legend_mode",
  "study_templates",
  "chart_template_storage",
  "items_favoriting",
  "pre_post_market_sessions",
  "seconds_resolution",
  "display_market_status",
  "show_interval_dialog_on_key_press",
  "legend_widget",
  "edit_buttons_in_legend",
  // Drawings follow the symbol (and its broker), not one device's chart layout.
  "saveload_separate_drawings_storage",
  "always_show_legend_values_on_mobile",
  "show_zoom_and_move_buttons_on_touch",
  // Candle close countdown on the price scale (intraday resolutions).
  "countdown",
  // "USD" (quote currency) on the price scale, as on TradingView mobile.
  "pricescale_currency",
];

const DISABLED_FEATURES: ChartingLibraryFeatureset[] = [
  // Chart properties and drawing defaults belong to the account, not this browser.
  "use_localstorage_for_settings",
  "save_chart_properties_to_local_storage",
  "popup_hints",
  "symbol_info_price_source",
  // Forge has its own right rail. The library toolbar is an empty strip
  // between the price scale and that rail. The featureset is declared on the
  // trading-platform list; the chart CSS collapses the same strip either way.
  "hide_right_toolbar" as ChartingLibraryFeatureset,
  // Keep the drawing toolbar visible on first visit (matches TradingView).
  "hide_left_toolbar_by_default",
  // Do not auto-create a Volume pane — user adds it via Indicators if wanted.
  "create_volume_indicator_by_default",
  // Runtime featureset (not always in public d.ts): hides bottom-left TradingView logo.
  "widget_logo" as ChartingLibraryFeatureset,
];

const HEADER_FEATURES: ChartingLibraryFeatureset[] = [
  "header_widget",
  "header_symbol_search",
  "header_resolutions",
  "header_chart_type",
  "header_indicators",
  "header_compare",
  "header_undo_redo",
  "header_quick_search",
  "header_screenshot",
  "header_settings",
  "header_fullscreen_button",
  "header_saveload",
  "header_in_fullscreen_mode",
];

const SECONDARY_DISABLED: ChartingLibraryFeatureset[] = [
  ...DISABLED_FEATURES,
  ...HEADER_FEATURES,
  // Keep bottom time-axis / rangeframes on each layer (matches TV multi-chart).
  // One favorite-tools bar lives on the main chart and can be dragged onto
  // any pane. Secondary panes do not grow their own strip.
  "left_toolbar",
  "side_toolbar_in_fullscreen_mode",
];

const NO_HEADER_DISABLED: ChartingLibraryFeatureset[] = [
  ...DISABLED_FEATURES,
  ...HEADER_FEATURES,
];

/**
 * Top-bar favorites — include 5S so seconds are one click away.
 * Keep unique: CL stores `"1"` (1 minute) and `"1M"` (1 month). A corrupted
 * localStorage list that duplicated `"1"` rendered as two "1m" buttons.
 */
const FAVORITE_INTERVALS = [
  "5S",
  "1",
  "5",
  "15",
  "30",
  "60",
  "240",
  "1D",
  "1W",
  "1M",
  "3M",
  "6M",
  "12M",
] as ResolutionString[];

/** Bump to re-seed TV `chart.favoriteIntervals` when the default strip changes. */
export const INTERVAL_FAVORITES_SEED = "forge.intervalFavorites.v3";

/** Clear stale / duplicate interval favorites so Widget `favorites.intervals` apply. */
export function seedFavoriteIntervals(
  intervals: readonly ResolutionString[] = FAVORITE_INTERVALS,
): void {
  if (typeof window === "undefined" || typeof localStorage === "undefined") return;
  try {
    const unique = [...new Set(intervals.map((x) => String(x)))];
    const payload = JSON.stringify(unique);
    const firstSeed = localStorage.getItem(INTERVAL_FAVORITES_SEED) !== "1";
    const keys = new Set<string>(["chart.favoriteIntervals", "favoriteIntervals"]);
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (key && /favoriteIntervals/i.test(key)) keys.add(key);
    }
    const writeNormalized = (raw: string | null): string => {
      if (firstSeed || !raw) return payload;
      try {
        const parsed = JSON.parse(raw) as unknown;
        if (!Array.isArray(parsed)) return payload;
        const asStr = parsed.map((x) => String(x));
        const deduped = [...new Set(asStr)];
        for (const extra of ["3M", "6M", "12M"]) {
          if (!deduped.includes(extra)) deduped.push(extra);
        }
        // Always strip duplicate "1" / "1m" entries; keep user order otherwise.
        if (deduped.length !== asStr.length || deduped.some((item, index) => item !== asStr[index])) {
          return JSON.stringify(deduped);
        }
        return raw;
      } catch {
        return payload;
      }
    };
    for (const key of keys) {
      try {
        const next = writeNormalized(localStorage.getItem(key));
        if (localStorage.getItem(key) !== next) localStorage.setItem(key, next);
      } catch {
        /* ignore quota / private mode */
      }
    }
    // Also scrub nested user settings bags used by settings_adapter / profile sync.
    for (const bagKey of ["forge.tv.userSettings.v1", "forge.userSettings"]) {
      try {
        const settingsRaw = localStorage.getItem(bagKey);
        if (!settingsRaw) continue;
        const map = JSON.parse(settingsRaw) as Record<string, string>;
        if (!map || typeof map !== "object") continue;
        let changed = false;
        for (const k of Object.keys(map)) {
          if (!/favoriteIntervals/i.test(k)) continue;
          const next = writeNormalized(map[k] ?? null);
          if (map[k] !== next) {
            map[k] = next;
            changed = true;
          }
        }
        if (changed) localStorage.setItem(bagKey, JSON.stringify(map));
      } catch {
        /* ignore */
      }
    }
    localStorage.setItem(INTERVAL_FAVORITES_SEED, "1");
  } catch {
    /* ignore */
  }
}

/**
 * Stars in the left drawing toolbar flyouts — match tradingview.com Supercharts
 * (Lines / Channels groups). Icons, labels, shortcuts, and draw behavior come
 * from the Charting Library; favorites only control which tools are starred.
 *
 * LINES starred: Trendline, Ray, Horizontal line, Horizontal ray
 * CHANNELS starred: Parallel channel, Flat top/bottom, Disjoint channel
 */
const FAVORITE_DRAWING_TOOLS = [
  "LineToolTrendLine",
  "LineToolRay",
  "LineToolHorzLine",
  "LineToolHorzRay",
  "LineToolParallelChannel",
  "LineToolFlatBottom",
  "LineToolDisjointAngle",
] as DrawingToolIdentifier[];

/** Bump to re-seed TV `chart.favoriteDrawings` when the default star set changes. */
export const DRAWING_FAVORITES_SEED = "forge.drawingFavorites.v2";

/** Clear stale Charting Library drawing favorites so Widget `favorites` apply. */
export function seedDrawingFavorites(tools: readonly DrawingToolIdentifier[] = FAVORITE_DRAWING_TOOLS): void {
  if (typeof window === "undefined" || typeof localStorage === "undefined") return;
  try {
    if (localStorage.getItem(DRAWING_FAVORITES_SEED) === "1") return;
    const payload = JSON.stringify([...tools]);
    const keys = new Set<string>(["chart.favoriteDrawings"]);
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (key && /favoriteDrawings/i.test(key)) keys.add(key);
    }
    for (const key of keys) {
      try {
        localStorage.setItem(key, payload);
      } catch {
        /* ignore quota / private mode */
      }
    }
    localStorage.setItem(DRAWING_FAVORITES_SEED, "1");
  } catch {
    /* ignore */
  }
}

const TIME_FRAMES: TimeFrameItem[] = [
  { text: "1d", resolution: "5" as ResolutionString, description: "1 Day", title: "1D" },
  { text: "5d", resolution: "15" as ResolutionString, description: "5 Days", title: "5D" },
  { text: "1m", resolution: "60" as ResolutionString, description: "1 Month", title: "1M" },
  { text: "3m", resolution: "240" as ResolutionString, description: "3 Months", title: "3M" },
  { text: "6m", resolution: "1D" as ResolutionString, description: "6 Months", title: "6M" },
  { text: "12m", resolution: "1D" as ResolutionString, description: "1 Year", title: "1Y" },
  { text: "60m", resolution: "1W" as ResolutionString, description: "5 Years", title: "5Y" },
  { text: "100y", resolution: "1M" as ResolutionString, description: "All", title: "All" },
];

/** Countdown and the price line. Colors are not pinned: a saved candle or theme must stay. */
export function pinnedChartOverrides(): Record<string, string | number | boolean> {
  return {
    "mainSeriesProperties.showCountdown": true,
    "mainSeriesProperties.showPriceLine": true,
    "mainSeriesProperties.priceLineWidth": 1,
    "scalesProperties.showSeriesLastValue": true,
  };
}

/**
 * First visit only. A saved chart already has the user's candle colors and
 * theme; putting those keys in `overrides` paints them back to the defaults
 * on every refresh and every timeframe change.
 */
export function widgetAppearanceOverrides(
  theme: ThemeMode,
  restoreSaved: boolean,
): ChartingLibraryWidgetOptions["overrides"] {
  const pinned = pinnedChartOverrides();
  if (restoreSaved) return pinned;
  return { ...chartOverrides(theme), ...pinned };
}

/** Chart-canvas overrides derived from the shared design tokens. */
export function chartOverrides(theme: ThemeMode): ChartingLibraryWidgetOptions["overrides"] {
  const t = TOKENS[theme];
  return {
    "paneProperties.background": t.background,
    "paneProperties.backgroundType": "solid",
    "paneProperties.vertGridProperties.color": t.grid,
    "paneProperties.horzGridProperties.color": t.grid,
    "paneProperties.crossHairProperties.color": t.crosshair,
    "scalesProperties.textColor": t.textMuted,
    "scalesProperties.lineColor": t.border,
    "scalesProperties.showSeriesLastValue": true,
    "mainSeriesProperties.showPriceLine": true,
    "mainSeriesProperties.priceLineColor": theme === "dark" ? "#d1d4dc" : "#000000",
    "mainSeriesProperties.priceLineWidth": 1,
    "mainSeriesProperties.showCountdown": true,
    "mainSeriesProperties.candleStyle.upColor": t.up,
    "mainSeriesProperties.candleStyle.downColor": t.down,
    "mainSeriesProperties.candleStyle.borderUpColor": t.up,
    "mainSeriesProperties.candleStyle.borderDownColor": t.down,
    "mainSeriesProperties.candleStyle.wickUpColor": t.up,
    "mainSeriesProperties.candleStyle.wickDownColor": t.down,
    "mainSeriesProperties.candleStyle.drawWick": true,
    "mainSeriesProperties.candleStyle.drawBorder": true,
    "mainSeriesProperties.candleStyle.drawBody": true,
    "mainSeriesProperties.hollowCandleStyle.upColor": t.up,
    "mainSeriesProperties.hollowCandleStyle.downColor": t.down,
    "mainSeriesProperties.hollowCandleStyle.borderUpColor": t.up,
    "mainSeriesProperties.hollowCandleStyle.borderDownColor": t.down,
    "mainSeriesProperties.hollowCandleStyle.wickUpColor": t.up,
    "mainSeriesProperties.hollowCandleStyle.wickDownColor": t.down,
    "mainSeriesProperties.barStyle.upColor": t.up,
    "mainSeriesProperties.barStyle.downColor": t.down,
    "mainSeriesProperties.lineStyle.color": t.accent,
    "mainSeriesProperties.areaStyle.linecolor": t.accent,
  };
}

export function studiesOverrides(theme: ThemeMode): ChartingLibraryWidgetOptions["studies_overrides"] {
  const t = TOKENS[theme];
  return {
    "volume.volume.color.0": t.volumeDown,
    "volume.volume.color.1": t.volumeUp,
  };
}

/** Assemble the full widget options object (Builder-style factory). */
export function buildWidgetOptions(input: WidgetOptionsInput): ChartingLibraryWidgetOptions {
  const tokens = TOKENS[input.theme];
  const mobile = Boolean(input.isMobile);
  const secondary = Boolean(input.secondaryPane);
  // One chart navbar. Phones use the library header; a second bar covered it.
  const hideHeader = Boolean(input.hideHeader) || secondary;

  const enabled = ENABLED_FEATURES.filter((f) => {
    if (hideHeader && HEADER_FEATURES.includes(f)) return false;
    if (secondary && (f === "left_toolbar" || f === "side_toolbar_in_fullscreen_mode")) return false;
    return true;
  });

  const baseDisabled = secondary ? SECONDARY_DISABLED : hideHeader ? NO_HEADER_DISABLED : DISABLED_FEATURES;
  // The chart's own bottom bar is the date-range footer on every screen.
  const disabled =
    mobile && !secondary
      ? baseDisabled.filter((f) => f !== "hide_left_toolbar_by_default")
      : baseDisabled;

  const customCss = mobile && !secondary
    ? "/charts/tv-header-mobile.css?v=19"
    : hideHeader
      ? "/charts/tv-header-secondary.css?v=9"
      : "/charts/tv-header.css?v=10";

  return {
    container: input.container,
    datafeed: input.datafeed,
    library_path: input.libraryPath,
    symbol: input.symbol,
    interval: input.interval as ResolutionString,
    locale: "en",
    timezone: "Etc/UTC",
    theme: input.theme,
    autosize: true,
    fullscreen: false,
    debug: false,
    custom_font_family: FONT_FAMILY,
    // Desktop primary: full labels; mobile / secondary panes: compact.
    header_widget_buttons_mode: mobile || secondary || hideHeader ? "adaptive" : "fullsize",
    custom_css_url: customCss,
    // Match TradingView.com flyout wording (Forecasting / Measurers / Sector…).
    custom_translate_function: (originalText) => {
      const map: Record<string, string> = {
        Projection: "Sector",
        Forecast: "Position forecast",
        Measurer: "Measurers",
        "Long Position": "Long position",
        "Short Position": "Short position",
        "Bars Pattern": "Bars pattern",
        "Ghost Feed": "Ghost feed",
        "Fixed Range Volume Profile": "Fixed range volume profile",
        "Price Range": "Price range",
        "Date Range": "Date range",
        "Date and Price Range": "Date and price range",
      };
      return map[originalText] ?? null;
    },
    enabled_features: enabled,
    disabled_features: disabled,
    favorites: {
      intervals: FAVORITE_INTERVALS,
      chartTypes: ["Candles", "Heiken Ashi", "Line", "Area", "Bars"],
      drawingTools: FAVORITE_DRAWING_TOOLS,
      // Titles must match study `description` / UI name exactly.
      indicators: favoritesForThisSite([...DEFAULT_FAVORITE_INDICATORS]),
    },
    ...(input.settingsAdapter ? { settings_adapter: input.settingsAdapter } : {}),
    time_frames: TIME_FRAMES,
    loading_screen: { backgroundColor: tokens.background, foregroundColor: tokens.accent },
    overrides: widgetAppearanceOverrides(input.theme, Boolean(input.savedState)),
    // Beat localStorage / autosave that may have turned countdown off.
    // Candle colors and the theme are not listed: settings_overrides win over
    // the saved chart and were putting yellow / the default theme back.
    settings_overrides: pinnedChartOverrides(),
    studies_overrides: studiesOverrides(input.theme),
    save_load_adapter: input.saveLoadAdapter,
    // Only the primary pane restores autosaved single-chart state.
    saved_data: secondary ? undefined : input.savedState,
    // Persist indicators / drawings quickly so a hard refresh does not wipe them.
    auto_save_delay: 1,
    charts_storage_api_version: "1.1",
    client_id: "forge-charts",
    user_id: secondary ? `local-pane-${input.symbol}` : "local",
    custom_indicators_getter: (PineJS) => {
      const pine = PineJS as never;
      const technicals = [
        createWilliamsFractalsIndicator(pine) as CustomIndicator,
        createZigzagIndicator(pine) as CustomIndicator,
        createOrcaStructureIndicator(pine) as CustomIndicator,
      ];
      if (!isDevSite()) {
        return Promise.resolve([
          ...technicals,
          createWatermarkIndicator(pine) as CustomIndicator,
          createSessionsIndicator(pine) as CustomIndicator,
        ]);
      }
      return Promise.resolve([
        ...technicals,
        createBosMssIndicator(pine) as CustomIndicator,
        createOrderBlockCisdIndicator(pine) as CustomIndicator,
        createIfvgBprIndicator(pine) as CustomIndicator,
        createIrlErlIndicator(pine) as CustomIndicator,
        createRealSwingsIndicator(pine) as CustomIndicator,
        createFractalIgorIndicator(pine) as CustomIndicator,
        createDealingRangesIndicator(pine) as CustomIndicator,
        createGoldForgeIndicator(pine) as CustomIndicator,
        createStructureIntelligenceIndicator(pine) as CustomIndicator,
        createSessionsIndicator(pine) as CustomIndicator,
        createFractalTimeIndicator(pine) as CustomIndicator,
        createSweepSetupIndicator(pine) as CustomIndicator,
        createHtfCandlesIndicator(pine) as CustomIndicator,
        createReplayMentorIndicator(pine) as CustomIndicator,
        createForgeTradingAssistantIndicator(pine) as CustomIndicator,
        createForgeCertaintyIndicator(pine) as CustomIndicator,
        createWatermarkIndicator(pine) as CustomIndicator,
      ]);
    },
  };
}

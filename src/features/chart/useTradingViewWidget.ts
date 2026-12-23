import { productRestoreWithoutVip, siteChartAutosaveKey } from "./indicator-study-actions";
import { useEffect, useEffectEvent, type RefObject } from "react";
import type { ChartLayoutId, KeyValueStorage, ThemeMode, UserProfile } from "@/application";
import type { Interval } from "@/domain";
import {
  buildWidgetOptions,
  chartOverrides,
  scopeDatafeed,
  loadChartingLibrary,
  seedDrawingFavorites,
  seedFavoriteIntervals,
  type IBasicDataFeed,
  type IChartingLibraryWidget,
  type IExternalSaveLoadAdapter,
  libraryChartState,
  LocalSaveLoadAdapter,
  packSavedChartState,
  pinSavedChartSymbol,
  type ISettingsAdapter,
  type WidgetConstructor,
} from "@/infrastructure/tradingview";
import type { ChartController } from "./chart-controller";
import {
  activateDealingRange,
  claimDealingRangeShape,
  disarmDealingRange,
  forgetDealingRangeId,
  isDealingRangeShape,
  mountDealingRangeFlyoutInjector,
  rememberDealingRangesOnChart,
  watchDealingRangeFrame,
  noteSelectedFibFamily,
  seedDealingRangeTemplate,
  settleFibFamilyEdit,
} from "./dealing-range";
import { mountPositionToolIconPatcher } from "./position-tool-icons";
import {
  defaultToolProperties,
  mountDrawingTemplateToolbar,
  type DrawingTemplateChart,
} from "./drawing-template-toolbar";
import { mountHeaderToolbar, type HeaderToolbarApi } from "./header-toolbar";
import { mountFavoriteToolbar, mountFloatingChromePin } from "./chart-layout-geometry";
import { mountForgeChartLogo } from "./forge-chart-logo";
import {
  mountSymbolSearchExchangeReset,
  purgeStickySymbolSearchFilters,
} from "./symbol-search-defaults";
import { mountIndicatorsIntercept } from "./indicators-intercept";
import {
  forgetDrawingStyle,
  readDrawingStyles,
  sameDrawingSymbol,
  stampLineToolStyles,
  writeDrawingStyle,
} from "@/infrastructure/tradingview/drawing-styles";
import {
  defaultFillStyle,
  isFilledTool,
  lineStrokeWrites,
  overridesFor,
  overridesFromStyles,
  readToolStyles,
  sameToolStyle,
  shapeProperties,
  shapeUsesLineColor,
  styleFromProperties,
  toolKey,
  toolStyleFor,
  writeToolStyle,
  type ToolStyle,
} from "@/infrastructure/tradingview/tool-styles";
import { createPortableDrawingHydrator, isPortableDrawingRestore, markPortableDrawingContextChange } from "./portable-drawing-hydrator";
import { resolvedDrawingSymbol, resolvedLineToolsState } from "@/infrastructure/tradingview/local-save-load-adapter";
import { watchHistoryGaps } from "./history-gap-reload";
import { isChartPaintBusy } from "./study-paint-gate";
import { isDevSite } from "@/dev-site";
import { favoritesForThisSite } from "./forge-indicators-catalog";
import {
  DEFAULT_FAVORITE_INDICATORS,
  DRAWINGS_UPDATED_EVENT,
  profilePersistHeld,
  readUserSettings,
  SETTINGS_UPDATED_EVENT,
  USER_SETTINGS_KEY,
} from "@/features/profile-sync";
import { candleOverridesFromSettings, candleOverridesFromState, CANDLE_COLORS_KEY } from "@/infrastructure/tradingview/candle-colors";

export interface TradingViewWidgetDeps {
  readonly controller: ChartController;
  readonly datafeed: IBasicDataFeed;
  readonly saveLoadAdapter: IExternalSaveLoadAdapter;
  readonly storage: KeyValueStorage;
  readonly settingsAdapter?: ISettingsAdapter;
  /** Push chart/favorites changes to the cloud Radiar profile. */
  readonly notifyProfileDirty?: () => void;
  readonly libraryPath: string;
  readonly initialSymbol: string;
  readonly initialInterval: Interval;
  readonly theme: ThemeMode;
  readonly alertCount: number;
  /** Primary pane mounts Forge header tools; secondary panes stay library-only. */
  readonly isPrimary?: boolean;
  readonly paneIndex?: number;
  /** Multi-layout: hide CL header on secondary panes (primary keeps original navbar). */
  readonly hideHeader?: boolean;
  readonly onCreateAlert: () => void;
  readonly onToggleTheme: () => void;
  readonly onOpenAlertsPanel: () => void;
  readonly onOpenWatchlist: () => void;
  readonly onOpenObjectTree: () => void;
  readonly onOpenProfile: () => void;
  readonly getProfile: () => UserProfile;
  readonly onSaveNamedLayout?: (name?: string) => void;
  readonly onEnterBarReplay: () => void;
  readonly onSetChartLayout: (layout: ChartLayoutId) => void;
  readonly onToggleLayoutSync?: (
    key:
      | "symbol"
      | "interval"
      | "crosshair"
      | "time"
      | "dateRange"
      | "drawings"
      | "indicators",
  ) => void;
  readonly getLayoutSync?: () => {
    symbol: boolean;
    interval: boolean;
    crosshair: boolean;
    time: boolean;
    dateRange: boolean;
    drawings: boolean;
    indicators: boolean;
  };
  readonly getChartLayout?: () => ChartLayoutId;
  readonly onSymbolChanged?: (paneIndex: number, symbol: string) => void;
  readonly getLastPrice: () => number | null;
  readonly onHeaderReady?: (api: HeaderToolbarApi) => void;
  /** Fired once when the primary chart widget is ready (Bar Replay attach). */
  readonly onWidgetReady?: (widget: IChartingLibraryWidget) => void;
}

/** Bump when autosave recovery needs a clean slate for all browsers. */
const AUTOSAVE_KEY = siteChartAutosaveKey(isDevSite());
/** Save, and turning Autosave on, asks every layer to write the drawings it has. */
const FLUSH_LAYER_DRAWINGS_EVENT = "forge:flush-layer-drawings";
const LEGACY_AUTOSAVE_KEYS = [
  "forge.tv.autosave.v2",
  "forge.tv.autosave",
  "forge.tv.autosave.pane.1",
  "forge.tv.autosave.pane.2",
  "forge.tv.autosave.pane.3",
] as const;
/** Soft timeout only — never wipe autosave (slow feeds after deploy must not erase layouts). */
const READY_TIMEOUT_MS = 45_000;
const AUTOSAVE_BAK_KEY = `${AUTOSAVE_KEY}.bak`;

function purgeLegacyAutosaves(storage: KeyValueStorage): void {
  for (const key of LEGACY_AUTOSAVE_KEYS) {
    try {
      storage.remove(key);
    } catch {
      /* ignore */
    }
  }
}


/** Reject corrupt / incomplete library snapshots that leave the chart spinning forever. */
function readAutosave(storage: KeyValueStorage): object | undefined {
  purgeLegacyAutosaves(storage);
  const heal = (key: string, raw: unknown): object | undefined => {
    const state = libraryChartState(raw);
    if (!state) return undefined;
    if (state !== raw) {
      try {
        storage.set(key, state);
      } catch {
        /* ignore */
      }
    }
    return state;
  };
  const primary = heal(AUTOSAVE_KEY, storage.get<unknown>(AUTOSAVE_KEY, undefined));
  if (primary) return primary;
  const bak = heal(AUTOSAVE_BAK_KEY, storage.get<unknown>(AUTOSAVE_BAK_KEY, undefined));
  if (bak) {
    try {
      storage.set(AUTOSAVE_KEY, bak);
    } catch {
      /* ignore */
    }
    return bak;
  }
  // Existing shared account snapshots are a read-only cold seed in Product.
  if (!isDevSite()) {
    for (const key of ["forge.tv.autosave.v3", "forge.tv.autosave.v3.bak"]) {
      const state=libraryChartState(storage.get(key,undefined));
      if(state) return productRestoreWithoutVip(state,false).value;
    }
  }
  return undefined;
}

/**
 * Owns the TradingView widget lifecycle: script loading, construction,
 * auto-save, TradingView-style header controls, and teardown.
 */
export function useTradingViewWidget(containerRef: RefObject<HTMLDivElement | null>, deps: TradingViewWidgetDeps): void {
  const {
    controller,
    datafeed,
    saveLoadAdapter,
    storage,
    settingsAdapter,
    notifyProfileDirty,
    libraryPath,
    theme,
  } = deps;
  const isPrimary = deps.isPrimary !== false;
  const hideHeader = Boolean(deps.hideHeader);
  const paneIndex = deps.paneIndex ?? 0;

  const onCreateAlert = useEffectEvent(() => deps.onCreateAlert());
  const onToggleTheme = useEffectEvent(() => deps.onToggleTheme());
  const onOpenAlertsPanel = useEffectEvent(() => deps.onOpenAlertsPanel());
  const onOpenWatchlist = useEffectEvent(() => deps.onOpenWatchlist());
  const onOpenObjectTree = useEffectEvent(() => deps.onOpenObjectTree());
  const onOpenProfile = useEffectEvent(() => deps.onOpenProfile());
  const getProfile = useEffectEvent(() => deps.getProfile());
  const onEnterBarReplay = useEffectEvent(() => deps.onEnterBarReplay());
  const onHeaderReady = useEffectEvent((api: HeaderToolbarApi) => deps.onHeaderReady?.(api));
  const onWidgetReady = useEffectEvent((widget: IChartingLibraryWidget) => deps.onWidgetReady?.(widget));
  const onSetChartLayout = useEffectEvent((layout: ChartLayoutId) => deps.onSetChartLayout(layout));
  const onToggleLayoutSync = useEffectEvent(
    (
      key:
        | "symbol"
        | "interval"
        | "crosshair"
        | "time"
        | "dateRange"
        | "drawings"
        | "indicators",
    ) => deps.onToggleLayoutSync?.(key),
  );
  const getLayoutSync = useEffectEvent(
    () =>
      deps.getLayoutSync?.() ?? {
        symbol: true,
        interval: false,
        crosshair: false,
        time: false,
        dateRange: false,
        drawings: true,
        indicators: false,
      },
  );
  const getChartLayout = useEffectEvent(() => deps.getChartLayout?.() ?? "s");
  const onSymbolChanged = useEffectEvent((symbol: string) => deps.onSymbolChanged?.(paneIndex, symbol));
  const getLastPrice = useEffectEvent(() => deps.getLastPrice());
  const readInitial = useEffectEvent(() => ({
    symbol: deps.initialSymbol,
    interval: deps.initialInterval,
    theme: deps.theme,
    alertCount: deps.alertCount,
  }));

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const initial = readInitial();
    let widget: IChartingLibraryWidget | null = null;
    let cancelled = false;
    let ready = false;
    let readyTimer = 0;
    let unmountDealingRange: (() => void) | null = null;
    let unmountPositionIcons: (() => void) | null = null;
    let unmountSymbolSearchReset: (() => void) | null = null;
    let unmountIndicatorsIntercept: (() => void) | null = null;
    let unmountForgeLogo: (() => void) | null = null;
    let unmountFloatingPin: (() => void) | null = null;
    let unmountFavoriteToolbar: (() => void) | null = null;
    let unmountDrawingTemplates: (() => void) | null = null;
    let unmountGapReload: (() => void) | null = null;
    const isMobile = typeof window !== "undefined" && window.matchMedia("(max-width: 900px)").matches;
    const autosaveKey = isPrimary ? AUTOSAVE_KEY : `${AUTOSAVE_KEY}.pane.${paneIndex}`;
    const rememberChart = (state: object): object => {
      const safe = productRestoreWithoutVip(packSavedChartState(state) ?? state,isDevSite()).value;
      storage.set(autosaveKey, safe);
      // The chart snapshot is not what the library paints on the next open
      // when chart properties still hold the default green and red. Keep the
      // colors the user saved in the profile, and put them back after ready.
      try {
        const colors = candleOverridesFromState(safe);
        if (Object.keys(colors).length && settingsAdapter && !profilePersistHeld()) {
          settingsAdapter.setValue(CANDLE_COLORS_KEY, JSON.stringify(colors));
        }
      } catch {
        /* the snapshot had no series style */
      }
      return safe;
    };
    const applySavedCandleColors = (chartWidget: IChartingLibraryWidget) => {
      try {
        const colors = candleOverridesFromSettings(readUserSettings(storage));
        chartWidget.applyOverrides({
          ...colors,
          "mainSeriesProperties.showCountdown": true,
        });
      } catch {
        /* chart tearing down */
      }
    };

    seedDealingRangeTemplate(storage);
    purgeStickySymbolSearchFilters();

    const mount = (Widget: WidgetConstructor, savedState: object | undefined) => {
      try {
        widget?.remove();
      } catch {
        /* previous instance may already be torn down */
      }
      // Force TV-matching drawing stars + interval strip before the iframe reads localStorage.
      seedDrawingFavorites();
      seedFavoriteIntervals();
      if (isPrimary) {
        (saveLoadAdapter as LocalSaveLoadAdapter).setDefaultLayoutName(getProfile().displayName?.trim() || "Layout");
      }
      const opened = isPrimary && savedState && initial.symbol
        ? pinSavedChartSymbol(packSavedChartState(savedState) ?? savedState, initial.symbol)
        : savedState;
      const options = buildWidgetOptions({
        container,
        datafeed: scopeDatafeed(datafeed),
        saveLoadAdapter,
        libraryPath,
        symbol: initial.symbol,
        interval: initial.interval,
        theme: initial.theme,
        savedState: isPrimary ? productRestoreWithoutVip(opened, isDevSite()).value : undefined,
        isMobile,
        secondaryPane: !isPrimary,
        hideHeader,
        settingsAdapter,
      });
      options.overrides = {
        ...(options.overrides ?? {}),
        ...overridesFromStyles(readToolStyles(storage)),
      };
      const unwatchDealingRange = watchDealingRangeFrame(container);
      widget = new Widget(options);
      (
        widget as unknown as { __forgeDealingRangeUnwatch?: () => void }
      ).__forgeDealingRangeUnwatch = unwatchDealingRange;

      ready = false;
      window.clearTimeout(readyTimer);
      readyTimer = window.setTimeout(() => {
        if (cancelled || ready) return;
        // Slow feed after deploy: keep waiting with saved_data intact.
        // Never remount blank + persist — that overwrote indicators/layout/profile.
        if (savedState) {
          try {
            storage.set(AUTOSAVE_BAK_KEY, savedState);
          } catch {
            /* ignore */
          }
          console.warn(
            "[forge-charts] chart ready timed out; keeping autosave (Radiar layout) for next load",
          );
        }
      }, READY_TIMEOUT_MS);

      widget.onChartReady(() => {
        if (cancelled || !widget) return;
        ready = true;
        window.clearTimeout(readyTimer);
        controller.attach(widget);
        controller.restoreAutoScale();
        if (!savedState) {
          try {
            widget.applyOverrides(chartOverrides(initial.theme) ?? {});
          } catch {
            /* chart tearing down */
          }
        }
        applySavedCandleColors(widget);
        const applyToolColors = () => {
          if (cancelled || !widget) return;
          try {
            widget.applyOverrides(overridesFromStyles(readToolStyles(storage)));
          } catch {
            /* chart tearing down */
          }
          rememberDealingRangesOnChart(widget, storage);
        };
        applyToolColors();
        window.setTimeout(() => {
          if (!cancelled && widget) {
            applySavedCandleColors(widget);
            applyToolColors();
          }
        }, 400);
        const restoreDrawingStyles = () => {
          if (cancelled || !widget) return;
          try {
            const chart = widget.activeChart();
            let symbol = "";
            try {
              symbol = resolvedDrawingSymbol(chart);
            } catch {
              symbol = chart.symbol();
            }
            const styles = readDrawingStyles(storage);
            for (const info of chart.getAllShapes()) {
              const entry = styles[String(info.id)];
              if (!entry || !sameDrawingSymbol(entry.symbol, symbol)) continue;
              try {
                const shape = chart.getShapeById(info.id);
                const current = (shape.getProperties() ?? {}) as Record<string, unknown>;
                const savedStyle = styleFromProperties(entry.props);
                const live = styleFromProperties(current);
                if (!savedStyle || (live && sameToolStyle(savedStyle, live))) continue;
                shape.setProperties(shapeProperties(savedStyle, current));
              } catch {
                /* shape is not on this chart yet */
              }
            }
          } catch {
            /* drawings are not ready */
          }
        };
        try {
          const chart = widget.activeChart();
          chart.onSymbolChanged().subscribe(null, () => controller.restoreAutoScale());
          const keepDrawingStyles = () => {
            applyToolColors();
            restoreDrawingStyles();
          };
          chart.onIntervalChanged().subscribe(null, () => {
            controller.restoreAutoScale();
            for (const delay of [60, 400, 1_200, 2_500, 5_000]) {
              window.setTimeout(keepDrawingStyles, delay);
            }
          });
          try {
            chart.onDataLoaded().subscribe(null, () => {
              window.setTimeout(keepDrawingStyles, 40);
            });
          } catch {
            /* this library build has no data-loaded hook */
          }
        } catch {
          /* ignore */
        }
        window.setTimeout(restoreDrawingStyles, 700);
        window.setTimeout(restoreDrawingStyles, 1800);
        if (!isDevSite()) {
          const stripVip = () => controller.removeProductVipStudies();
          stripVip();
          window.setTimeout(stripVip, 600);
          try {
            widget.subscribe("study_event", () => stripVip());
          } catch {
            /* study events unavailable */
          }
        }
        onWidgetReady(widget);
        // Bottom-left Forge mark inside the chart pane (TV / Faraz logo slot).
        unmountForgeLogo?.();
        unmountForgeLogo = mountForgeChartLogo(widget);
        unmountFloatingPin?.();
        unmountFloatingPin = mountFloatingChromePin(container);
        unmountFavoriteToolbar?.();
        unmountFavoriteToolbar = isPrimary ? mountFavoriteToolbar(container) : null;
        unmountGapReload?.();
        unmountGapReload = watchHistoryGaps(datafeed, widget);
        // Always route Indicators button / insertIndicator → Forge TV-style dialog.
        unmountIndicatorsIntercept?.();
        unmountIndicatorsIntercept = mountIndicatorsIntercept(widget);
        // Volume is disabled by featureset; also strip any leftover Volume from
        // layouts that migrated from older autosave keys once.
        try {
          const clearedKey = "forge.charts.volumeDefaultCleared.v2";
          const readyWidget = widget;
          if (typeof localStorage !== "undefined" && localStorage.getItem(clearedKey) !== "1") {
            const stripAndSave = () => {
              try {
                controller.removeVolumeStudy();
                if (isPrimary && readyWidget) {
                  readyWidget.save((state) => {
                    if (state && typeof state === "object") rememberChart(state);
                  });
                }
              } catch {
                /* ignore */
              }
            };
            stripAndSave();
            window.setTimeout(stripAndSave, 1000);
            window.setTimeout(() => {
              stripAndSave();
              try {
                localStorage.setItem(clearedKey, "1");
              } catch {
                /* ignore */
              }
            }, 3000);
          }
        } catch {
          /* ignore */
        }
        // Drawing flyout patches on every pane (each widget has its own iframe).
        unmountDealingRange?.();
        unmountDealingRange = mountDealingRangeFlyoutInjector(
          container,
          storage,
          () => {
            if (widget) void activateDealingRange(widget, storage);
          },
          () => {
            if (widget) disarmDealingRange(widget, storage);
          },
        );
        unmountPositionIcons?.();
        unmountPositionIcons = mountPositionToolIconPatcher(container);
        unmountSymbolSearchReset?.();
        unmountSymbolSearchReset = mountSymbolSearchExchangeReset(container);
        if (isPrimary) {
          // Full widget.save() is expensive. Never run it on every study/drawing
          // event (indicator add / shape paint storms) — coalesce instead.
          let persistTimer: number | undefined;
          let persistQueued = false;
          const AUTOSAVE_IDLE_MS = 4_000;

          const runPersist = () => {
            try {
              if (profilePersistHeld()) return;
              // Wait out active shape paints so we don't save mid-storm.
              if (isChartPaintBusy()) {
                persistQueued = true;
                window.clearTimeout(persistTimer);
                persistTimer = window.setTimeout(flushPersist, 600);
                return;
              }
              widget?.save(
                (state) => {
                  if (!state || typeof state !== "object") return;
                  // Refuse to persist a hollow layout (no panes / charts) — protects
                  // study templates and drawings when history temporarily returns noData.
                  const charts = (state as { charts?: unknown }).charts;
                  if (Array.isArray(charts) && charts.length === 0) return;
                  const safe = rememberChart(state);
                  try {
                    storage.set(AUTOSAVE_BAK_KEY, safe);
                  } catch {
                    /* ignore */
                  }
                  notifyProfileDirty?.();
                },
                storage.get("forge.tv.drawingsSeparate.v1", null) ? { includeDrawings: false } : undefined,
              );
            } catch {
              /* ignore */
            }
          };

          const flushPersist = () => {
            persistTimer = undefined;
            if (!persistQueued) return;
            persistQueued = false;
            runPersist();
          };

          const schedulePersist = () => {
            persistQueued = true;
            if (persistTimer != null) return;
            persistTimer = window.setTimeout(flushPersist, AUTOSAVE_IDLE_MS);
          };

          const persistNow = () => {
            persistQueued = false;
            window.clearTimeout(persistTimer);
            persistTimer = undefined;
            runPersist();
          };

          widget.subscribe("onAutoSaveNeeded", schedulePersist);
          // Coalesce — do NOT save synchronously on every study/drawing tick.
          let drawingSyncTimer: number | undefined;
          let ignoreDrawingsUntil = 0;

          const rememberShapeStyle = (sourceId: string, user = false, props?: Record<string, unknown>) => {
            if (!widget) return;
            try {
              const chart = widget.activeChart();
              const read = props ?? (chart.getShapeById(sourceId as never).getProperties() as Record<string, unknown>);
              let symbol = "";
              try {
                symbol = resolvedDrawingSymbol(chart);
              } catch {
                symbol = chart.symbol();
              }
              writeDrawingStyle(storage, sourceId, symbol, read ?? {}, { user });
            } catch {
              /* the shape was removed before its style could be read */
            }
          };
          const toolOf = (sourceId: string): string => {
            try {
              const info = widget
                ?.activeChart()
                .getAllShapes()
                .find((shape: { id?: unknown; name?: unknown }) => String(shape.id) === sourceId);
              return String(info?.name ?? "");
            } catch {
              return "";
            }
          };
          const gestures = new Map<string, { origin: ToolStyle | null; latest: ToolStyle; at: number }>();
          const gestureTimers = new Map<string, number>();
          const heldStyles = new Map<string, { style: ToolStyle; previous: ToolStyle | null; until: number }>();
          let applyingStyle = false;
          const putStyle = (sourceId: string, style: ToolStyle, previous?: ToolStyle | null) => {
            const existing = heldStyles.get(sourceId);
            heldStyles.set(sourceId, {
              style,
              previous: previous === undefined ? (existing?.previous ?? null) : previous,
              until: Date.now() + 2_000,
            });
            applyingStyle = true;
            try {
              const shape = widget?.activeChart().getShapeById(sourceId as never);
              const current = (shape?.getProperties() ?? {}) as Record<string, unknown>;
              if (shape && style.color && shapeUsesLineColor(current)) {
                const width = typeof current.linewidth === "number" ? current.linewidth : 1;
                const [bump, restore] = lineStrokeWrites(style.color, width);
                shape.setProperties(bump);
                shape.setProperties(restore);
              } else {
                shape?.setProperties(shapeProperties(style, current));
              }
            } catch {
              /* shape is not on this chart yet */
            }
            window.setTimeout(() => {
              applyingStyle = false;
            }, 80);
          };
          // The library applies its template after the shape exists. Put the
          // saved color back until that template stops winning.
          const keepStyle = (sourceId: string, style: ToolStyle) => {
            putStyle(sourceId, style);
            for (const delay of [120, 400, 900, 1_800]) {
              window.setTimeout(() => {
                if (!widget) return;
                const held = heldStyles.get(sourceId);
                if (!held || !sameToolStyle(held.style, style)) return;
                try {
                  const again = styleFromProperties(
                    (widget.activeChart().getShapeById(sourceId as never).getProperties() ?? {}) as Record<
                      string,
                      unknown
                    >,
                  );
                  if (again && !sameToolStyle(again, style)) putStyle(sourceId, style);
                } catch {
                  /* the shape was removed */
                }
              }, delay);
            }
          };
          // The picker writes the color, then the library puts the factory
          // color back. Keep the color from this gesture and write it again.
          const captureToolColor = (sourceId: string, fromCreate = false, attempt = 0) => {
            if (!widget || applyingStyle) return;
            const tool = toolOf(sourceId);
            if (fromCreate && !tool && attempt < 6) {
              window.setTimeout(() => captureToolColor(sourceId, true, attempt + 1), 40 * (attempt + 1));
              return;
            }
            let props: Record<string, unknown> = {};
            try {
              props = (widget.activeChart().getShapeById(sourceId as never).getProperties() ?? {}) as Record<
                string,
                unknown
              >;
            } catch {
              return;
            }
            const now = styleFromProperties(props, Date.now());
            const saved = tool ? toolStyleFor(readToolStyles(storage), tool) : null;
            const held = heldStyles.get(sourceId);
            if (
              held &&
              now &&
              Date.now() < held.until &&
              !sameToolStyle(now, held.style) &&
              held.previous &&
              sameToolStyle(now, held.previous)
            ) {
              keepStyle(sourceId, held.style);
              return;
            }
            if (fromCreate && tool) {
              const want = saved ?? (isFilledTool(tool) ? defaultFillStyle(Date.now()) : null);
              if (want && !sameToolStyle(now, want)) {
                rememberShapeStyle(sourceId, true, shapeProperties(want));
                // Fib Retracement shares its template with Dealing Range.
                if (toolKey(tool) !== "fibretracement") {
                  try {
                    widget.applyOverrides(overridesFor(tool, want));
                  } catch {
                    /* overrides are not available on this library build */
                  }
                }
                keepStyle(sourceId, want);
                if (now) {
                  const heldNow = heldStyles.get(sourceId);
                  if (heldNow) heldStyles.set(sourceId, { ...heldNow, previous: now });
                }
                return;
              }
            }
            if (!now) return;
            const gesture = gestures.get(sourceId);
            const fresh = !gesture || Date.now() - gesture.at > 900;
            if (
              !fresh &&
              gesture &&
              sameToolStyle(now, gesture.origin) &&
              !sameToolStyle(gesture.latest, gesture.origin)
            ) {
              putStyle(sourceId, gesture.latest);
              return;
            }
            const origin = fresh ? (saved ?? now) : gesture?.origin ?? now;
            const latest = now;
            gestures.set(sourceId, { origin, latest, at: Date.now() });
            const colorChanged = Boolean(
              latest.color &&
                ((gesture && gesture.latest.color !== latest.color) ||
                  (fresh && saved?.color != null && saved.color !== latest.color)),
            );
            if (shapeUsesLineColor(props) && colorChanged) putStyle(sourceId, latest);
            window.clearTimeout(gestureTimers.get(sourceId));
            gestureTimers.set(
              sourceId,
              window.setTimeout(() => {
              const current = gestures.get(sourceId);
              if (!current || !widget) return;
              let live: Record<string, unknown> | undefined;
              try {
                live = (widget.activeChart().getShapeById(sourceId as never).getProperties() ?? {}) as Record<
                  string,
                  unknown
                >;
              } catch {
                live = undefined;
              }
              const body = shapeProperties(current.latest, live);
              rememberShapeStyle(sourceId, true, body);
              const resolved = tool || toolOf(sourceId);
              if (resolved) {
                const stored = writeToolStyle(storage, resolved, body, Date.now());
                if (stored && toolKey(resolved) !== "fibretracement") {
                  try {
                    widget.applyOverrides(overridesFor(resolved, stored));
                  } catch {
                    /* overrides are not available on this library build */
                  }
                }
              }
              window.setTimeout(() => {
                if (!widget) return;
                try {
                  const again = styleFromProperties(
                    (widget.activeChart().getShapeById(sourceId as never).getProperties() ?? {}) as Record<
                      string,
                      unknown
                    >,
                  );
                  if (again && !sameToolStyle(again, current.latest)) putStyle(sourceId, current.latest);
                } catch {
                  /* the shape was removed */
                }
              }, 180);
            }, 160),
            );
          };
          const syncDrawingsNow = () => {
            if (cancelled || !widget || hydratingDrawings || Date.now() < ignoreDrawingsUntil) return;
            try {
              const drawn = resolvedLineToolsState(widget.activeChart());
              if (!drawn?.sources) return;
              stampLineToolStyles(drawn, readDrawingStyles(storage));
              const layouts = saveLoadAdapter as LocalSaveLoadAdapter;
              void layouts.saveFullLineToolsState(drawn);
              layouts.saveDrawingsOntoLayout(drawn.symbol || "");
            } catch {
              /* separate drawing storage is not available on this library build */
            }
          };
          let hydratingDrawings = false;
          const layouts = saveLoadAdapter as LocalSaveLoadAdapter;
          const hydrator = createPortableDrawingHydrator({
            chart: () => !cancelled && widget ? widget.activeChart() : null,
            load: (symbol) => layouts.loadPortableDrawingState(symbol),
            // Let a local drawing gesture finish and persist before applying remote state.
            blocked: () => drawingSyncTimer !== undefined || Date.now() < ignoreDrawingsUntil,
            onApplyStart: () => { hydratingDrawings = true; },
            onApplyEnd: () => { hydratingDrawings = false; ignoreDrawingsUntil = Date.now() + 150; },
            afterApply: () => window.setTimeout(restoreDrawingStyles, 80),
          });
          const paintRemoteDrawings = () => hydrator.request();
          const invalidateDrawingContext = () => {
            if (widget) markPortableDrawingContextChange(widget.activeChart());
            hydrator.invalidate();
          };
          try {
            const api = widget.activeChart();
            api.onSymbolChanged().subscribe(null, invalidateDrawingContext);
            api.onIntervalChanged().subscribe(null, invalidateDrawingContext);
            api.onDataLoaded().subscribe(null, paintRemoteDrawings);
          } catch { /* Older vendor builds use startup/event retries below. */ }
          const onSettingsUpdated = () => {
            if (!widget) return;
            applySavedCandleColors(widget);
            applyToolColors();
          };
          window.addEventListener(DRAWINGS_UPDATED_EVENT, paintRemoteDrawings);
          window.addEventListener(SETTINGS_UPDATED_EVENT, onSettingsUpdated);
          // The library asks for drawings on its own schedule. Ask again so a
          // refresh paints the symbol's lines even when that request was empty.
          hydrator.request(300);
          try {
            widget.subscribe("onSelectedLineToolChanged", applyToolColors as never);
            try {
              const selection = (
                widget.activeChart() as {
                  selection?: () => { onChanged?: () => { subscribe: (obj: null, cb: () => void) => void } };
                }
              ).selection?.();
              selection?.onChanged?.().subscribe(null, () => {
                if (widget) noteSelectedFibFamily(widget, storage);
              });
            } catch {
              /* this library build has no selection subscription */
            }
            const paintSelectedLineStroke = (hex: string) => {
              if (!widget) return;
              try {
                const api = widget.activeChart();
                const selected =
                  (api as { selection?: () => { allSources?: () => string[] } }).selection?.().allSources?.() ?? [];
                const lines = selected.flatMap((id) => {
                  try {
                    const shape = api.getShapeById(id as never);
                    const current = (shape.getProperties() ?? {}) as Record<string, unknown>;
                    return shapeUsesLineColor(current) ? [{ id, shape, current }] : [];
                  } catch {
                    return [];
                  }
                });
                if (lines.length === 0) return;
                applyingStyle = true;
                for (const { id, shape, current } of lines) {
                  const width = typeof current.linewidth === "number" ? current.linewidth : 1;
                  const [bump, restore] = lineStrokeWrites(hex, width);
                  shape.setProperties(bump);
                  shape.setProperties(restore);
                  const styled = styleFromProperties({ linecolor: hex, linewidth: width }, Date.now());
                  if (styled) gestures.set(String(id), { origin: styled, latest: styled, at: Date.now() });
                  rememberShapeStyle(String(id), true, { linecolor: hex, linewidth: width });
                  const tool = toolOf(String(id));
                  if (tool && toolKey(tool) !== "fibretracement") {
                    writeToolStyle(storage, tool, { linecolor: hex, linewidth: width }, Date.now());
                  }
                }
                window.setTimeout(() => {
                  applyingStyle = false;
                }, 120);
              } catch {
                /* the selection moved while the color was applied */
              }
            };
            unmountDrawingTemplates?.();
            unmountDrawingTemplates = mountDrawingTemplateToolbar({
              container,
              chart: () => {
                try {
                  return (widget?.activeChart() ?? null) as DrawingTemplateChart | null;
                } catch {
                  return null;
                }
              },
              templates: saveLoadAdapter as LocalSaveLoadAdapter,
              defaults: (toolName) => {
                const frame = container.querySelector("iframe")?.contentWindow as
                  | (Window & { TVSettings?: { getJSON?: (key: string, fallback: null) => unknown } })
                  | null
                  | undefined;
                return defaultToolProperties(toolName, (key) => frame?.TVSettings?.getJSON?.(key, null) ?? null);
              },
              onCreateAlert: () => onCreateAlert(),
              onLineStroke: paintSelectedLineStroke,
              onApply: (ids, props) => {
                if (!widget) return;
                const stamp = () => {
                  applyingStyle = true;
                  for (const id of ids) {
                    try {
                      widget?.activeChart().getShapeById(id as never).setProperties(props);
                    } catch {
                      /* the line was removed */
                    }
                  }
                  window.setTimeout(() => {
                    applyingStyle = false;
                  }, 80);
                };
                stamp();
                for (const id of ids) {
                  rememberShapeStyle(id, true, props);
                  heldStyles.delete(id);
                  const styled = styleFromProperties(props, Date.now());
                  if (styled) gestures.set(id, { origin: styled, latest: styled, at: Date.now() });
                }
                for (const delay of [120, 400, 900]) {
                  window.setTimeout(stamp, delay);
                }
              },
            });
            widget.subscribe("study_event", schedulePersist as never);
            widget.subscribe("drawing_event", ((sourceId: string, eventType: string) => {
              if (!widget || isPortableDrawingRestore(widget.activeChart(), sourceId, eventType)) return;
              const symbol = resolvedDrawingSymbol(widget.activeChart());
              if (!symbol) return;
              if (eventType === "remove") {
                forgetDrawingStyle(storage, String(sourceId));
                forgetDealingRangeId(storage, String(sourceId));
                try {
                  (saveLoadAdapter as LocalSaveLoadAdapter).forgetLineTool(String(sourceId), symbol);
                } catch {
                  /* the chart already dropped the drawing */
                }
                return;
              }
              if (["create", "move", "properties_changed", "points_changed", "show", "hide"].includes(eventType)) {
                layouts.markLineToolEdited(String(sourceId), symbol);
              }
              if (eventType === "create") {
                try {
                  (saveLoadAdapter as LocalSaveLoadAdapter).reviveLineTool(String(sourceId), symbol);
                } catch {
                  /* a brand new drawing has nothing to revive */
                }
              }
              if (eventType === "properties_changed" || eventType === "create") {
                const shapeId = String(sourceId);
                const claimed = eventType === "create" && widget ? claimDealingRangeShape(widget, storage, shapeId) : false;
                const dealing = widget ? isDealingRangeShape(widget, storage, shapeId) : false;
                const fib = /fibretracement/i.test(toolOf(shapeId));
                if (widget && !claimed && eventType === "properties_changed" && (dealing || fib)) {
                  settleFibFamilyEdit(widget, storage, shapeId);
                }
                if (!claimed && !dealing) captureToolColor(shapeId, eventType === "create");
              }
              if (hydratingDrawings) {
                const drawn = resolvedLineToolsState(widget.activeChart());
                const source = drawn?.sources?.get(sourceId as never);
                if (drawn && source) void layouts.saveFullLineToolsState({ ...drawn, sources: new Map([[sourceId as never,source]]) });
              }
              schedulePersist();
              window.clearTimeout(drawingSyncTimer);
              drawingSyncTimer = window.setTimeout(() => { drawingSyncTimer = undefined; syncDrawingsNow(); }, 350);
            }) as never);
            widget.subscribe("study_properties_changed", schedulePersist as never);
          } catch {
            /* older CL builds */
          }
          const onLeave = () => {
            syncDrawingsNow();
            persistNow();
          };
          const watchSelectedStyle = window.setInterval(() => {
            if (cancelled || !widget || Date.now() < ignoreDrawingsUntil) return;
            try {
              const api = widget.activeChart();
              const selected =
                (api as { selection?: () => { allSources?: () => string[] } }).selection?.().allSources?.() ?? [];
              noteSelectedFibFamily(widget, storage);
              for (const id of selected) {
                const entry = readDrawingStyles(storage)[String(id)];
                if (entry?.userAt) {
                  const gesture = gestures.get(String(id));
                  if (gesture && Date.now() - gesture.at < 1_000) continue;
                  try {
                    const shape = api.getShapeById(id as never);
                    const current = (shape.getProperties() ?? {}) as Record<string, unknown>;
                    const savedStyle = styleFromProperties(entry.props);
                    const live = styleFromProperties(current);
                    if (savedStyle && live && !sameToolStyle(savedStyle, live)) {
                      putStyle(String(id), savedStyle);
                    }
                  } catch {
                    /* the selection moved off this chart */
                  }
                  continue;
                }
                rememberShapeStyle(String(id));
              }
            } catch {
              /* selection is not available on this library build */
            }
          }, 700);
          const onVisibility = () => {
            if (document.visibilityState === "hidden") persistNow();
          };
          window.addEventListener("pagehide", onLeave);
          window.addEventListener("beforeunload", onLeave);
          document.addEventListener("visibilitychange", onVisibility);
          (widget as unknown as { __forgePersistLeave?: () => void }).__forgePersistLeave = () => {
            window.clearInterval(watchSelectedStyle);
            for (const timer of gestureTimers.values()) window.clearTimeout(timer);
            window.clearTimeout(persistTimer);
            window.clearTimeout(drawingSyncTimer);
            hydrator.dispose();
            window.removeEventListener(DRAWINGS_UPDATED_EVENT, paintRemoteDrawings);
            window.removeEventListener(SETTINGS_UPDATED_EVENT, onSettingsUpdated);
            window.removeEventListener("pagehide", onLeave);
            window.removeEventListener("beforeunload", onLeave);
            document.removeEventListener("visibilitychange", onVisibility);
          };
          // Baseline snapshot after ready (still deferred so first paint stays smooth).
          window.setTimeout(schedulePersist, 1_200);
          // Move drawings out of this device's layout and onto the symbol, so the
          // other device can load the same trendline for the same broker.
          const migrateTimer = window.setTimeout(() => {
            if (cancelled || !widget || hydratingDrawings || Date.now() < ignoreDrawingsUntil) return;
            const flag = "forge.tv.drawingsSeparate.v1";
            if (storage.get(flag, null)) return;
            try {
              const chartApi = widget.activeChart();
              const drawn = resolvedLineToolsState(chartApi);
              if (!drawn) return;
              const count = drawn.sources
                ? [...drawn.sources.values()].filter((entry) => entry != null).length
                : 0;
              if (count === 0) return;
              void saveLoadAdapter.saveLineToolsAndGroups(undefined, "1", drawn).then(() => {
                if (cancelled || !widget) return;
                widget.save(
                  (state) => {
                    if (!state || typeof state !== "object") return;
                    const safe = rememberChart(state);
                    try {
                      storage.set(AUTOSAVE_BAK_KEY, safe);
                    } catch {
                      /* ignore */
                    }
                    storage.set(flag, 1);
                    notifyProfileDirty?.();
                  },
                  { includeDrawings: false },
                );
              });
            } catch {
              /* separate drawing storage is not available on this library build */
            }
          }, 2_000);
          const onFlushDrawings = () => syncDrawingsNow();
          window.addEventListener(FLUSH_LAYER_DRAWINGS_EVENT, onFlushDrawings);
          const prevLeave = (widget as unknown as { __forgePersistLeave?: () => void }).__forgePersistLeave;
          (widget as unknown as { __forgePersistLeave?: () => void }).__forgePersistLeave = () => {
            window.removeEventListener(FLUSH_LAYER_DRAWINGS_EVENT, onFlushDrawings);
            window.clearTimeout(migrateTimer);
            prevLeave?.();
          };
        }
        if (!isPrimary) {
          let layerTimer = 0;
          const layouts = saveLoadAdapter as LocalSaveLoadAdapter;
          const flushLayerDrawings = (force = false) => {
            if (cancelled || !widget || layerHydrating || Date.now() < layerIgnoreUntil) return;
            if (!force && !layouts.isAutosaveEnabled()) return;
            try {
              const chart = widget.activeChart();
              const drawn = resolvedLineToolsState(chart);
              if (!drawn?.sources) return;
              stampLineToolStyles(drawn, readDrawingStyles(storage));
              void layouts.saveFullLineToolsState(drawn);
              layouts.saveDrawingsOntoLayout(drawn.symbol || "", force);
            } catch {
              /* this layer has no drawing storage */
            }
          };
          let layerHydrating = false;
          let layerIgnoreUntil = 0;
          const layerHydrator = createPortableDrawingHydrator({
            chart: () => !cancelled && widget ? widget.activeChart() : null,
            load: (symbol) => layouts.loadPortableDrawingState(symbol),
            blocked: () => Boolean(layerTimer) || Date.now() < layerIgnoreUntil,
            onApplyStart: () => { layerHydrating = true; },
            onApplyEnd: () => { layerHydrating = false; layerIgnoreUntil = Date.now() + 150; },
          });
          const loadLayerDrawings = () => layerHydrator.request();
          const invalidateLayerDrawings = () => {
            if (widget) markPortableDrawingContextChange(widget.activeChart());
            layerHydrator.invalidate();
          };
          window.addEventListener(DRAWINGS_UPDATED_EVENT, loadLayerDrawings);
          try {
            const api = widget.activeChart();
            api.onSymbolChanged().subscribe(null, invalidateLayerDrawings);
            api.onIntervalChanged().subscribe(null, invalidateLayerDrawings);
            api.onDataLoaded().subscribe(null, loadLayerDrawings);
          } catch { /* startup retries remain available */ }
          try {
            widget.subscribe("drawing_event", ((sourceId: string, eventType: string) => {
              if (!widget || !layouts.isAutosaveEnabled() || isPortableDrawingRestore(widget.activeChart(), sourceId, eventType)) return;
              const symbol = resolvedDrawingSymbol(widget.activeChart());
              if (!symbol) return;
              if (eventType === "remove") layouts.forgetLineTool(String(sourceId), symbol);
              else if (["create", "move", "properties_changed", "points_changed", "show", "hide"].includes(eventType)) layouts.markLineToolEdited(String(sourceId), symbol);
              if (eventType === "create") layouts.reviveLineTool(String(sourceId),symbol);
              if (layerHydrating && eventType !== "remove") {
                const drawn = resolvedLineToolsState(widget.activeChart());
                const source = drawn?.sources?.get(sourceId as never);
                if (drawn && source) void layouts.saveFullLineToolsState({ ...drawn, sources: new Map([[sourceId as never,source]]) });
              }
              window.clearTimeout(layerTimer);
              layerTimer = window.setTimeout(() => { layerTimer = 0; flushLayerDrawings(); }, 400);
            }) as never);
          } catch {
            /* older CL builds */
          }
          layerHydrator.request(300);
          const onFlushLayer = () => flushLayerDrawings(true);
          window.addEventListener(FLUSH_LAYER_DRAWINGS_EVENT, onFlushLayer);
          const prevLayerLeave = (widget as unknown as { __forgePersistLeave?: () => void }).__forgePersistLeave;
          (widget as unknown as { __forgePersistLeave?: () => void }).__forgePersistLeave = () => {
            window.clearTimeout(layerTimer);
            layerHydrator.dispose();
            window.removeEventListener(DRAWINGS_UPDATED_EVENT, loadLayerDrawings);
            window.removeEventListener(FLUSH_LAYER_DRAWINGS_EVENT, onFlushLayer);
            prevLayerLeave?.();
          };
        }
        try {
          widget
            .activeChart()
            .onSymbolChanged()
            .subscribe(null, () => {
              try {
                const api = widget?.activeChart();
                const ticker = api ? resolvedDrawingSymbol(api) : "";
                if (ticker) onSymbolChanged(ticker);
              } catch {
                /* ignore */
              }
            });
        } catch {
          /* chart API unavailable */
        }
      });

      // One library header on desktop and on the phone. The symbol list is wired here.
      if (isPrimary && !hideHeader) {
        void widget.headerReady().then(() => {
          if (cancelled || !widget) return;
          const chartWidget = widget;
          const layouts = saveLoadAdapter as LocalSaveLoadAdapter;
          const displayName = getProfile().displayName?.trim() || "";
          if (displayName && !/^(save|saved|layout|untitled|unnamed|radiar|forge|trader)$/i.test(displayName)) {
            layouts.setDefaultLayoutName(displayName);
          }
          try {
            const symbolInterval = chartWidget.symbolInterval();
            layouts.ensureNamedLayout(symbolInterval.symbol, symbolInterval.interval);
          } catch {
            /* chart not ready */
          }
          const api = mountHeaderToolbar(chartWidget, {
            onCreateAlert,
            onToggleTheme,
            onOpenAlertsPanel,
            onOpenWatchlist,
            onOpenObjectTree,
            onOpenProfile,
            onEnterBarReplay,
            onSetChartLayout,
            onToggleLayoutSync,
            getLayoutSync,
            getChartLayout,
            getLastPrice,
            getProfile,
            onSaveNamedLayout: (name) => {
              const profileName = getProfile().displayName?.trim() || "";
              const realProfile = /^(radiar|layout|forge|trader|untitled|save|saved)$/i.test(profileName) ? "" : profileName;
              if (realProfile) layouts.setDefaultLayoutName(realProfile);
              const requested = (name || "").trim();
              const chosen = !requested || /^(layout|untitled|unnamed|radiar|forge|save|saved)$/i.test(requested)
                ? realProfile || requested || "Layout"
                : requested;
              const layoutId = layouts.currentLayoutId();
              window.dispatchEvent(new CustomEvent(FLUSH_LAYER_DRAWINGS_EVENT));
              chartWidget.save((state) => {
                layouts.markExplicitSave();
                const symbolInterval = chartWidget.symbolInterval();
                const account = storage.get<{
                  chartLayout?: string;
                  paneSymbols?: string[];
                  layoutSync?: object;
                }>("forge.settings.v1", {});
                void layouts
                  .saveChart({
                    id: layoutId,
                    name: chosen,
                    content: JSON.stringify(state),
                    symbol: symbolInterval.symbol,
                    resolution: symbolInterval.interval,
                    timestamp: Math.round(Date.now() / 1000),
                    forgeLayout: {
                      chartLayout: account.chartLayout,
                      paneSymbols: account.paneSymbols,
                      layoutSync: account.layoutSync,
                    },
                  } as never)
                  .then(() => notifyProfileDirty?.())
                  .catch(error=>window.alert(error instanceof Error ? error.message : "Could not safely save layout."));
              });
            },
            currentLayoutName: () => layouts.currentLayoutName(),
            currentLayoutId: () => layouts.currentLayoutId(),
            onCopyLayout: (name) => {
              chartWidget.save((state) => {
                layouts.markExplicitSave();
                const symbolInterval = chartWidget.symbolInterval();
                void layouts
                  .saveChart({
                    name,
                    content: JSON.stringify(state),
                    symbol: symbolInterval.symbol,
                    resolution: symbolInterval.interval,
                    timestamp: Math.round(Date.now() / 1000),
                  })
                  .then(() => notifyProfileDirty?.())
                  .catch(error=>window.alert(error instanceof Error ? error.message : "Could not safely copy layout."));
              });
            },
            onLoadLayout: (id) => {
              const charts = storage.get<
                Array<{
                  id?: string | number;
                  name?: string;
                  content?: string;
                  forgeLayout?: {
                    chartLayout?: unknown;
                    paneSymbols?: unknown;
                    layoutSync?: unknown;
                  };
                }>
              >("forge.tv.charts", []);
              const chart = charts.find((item) => String(item.id) === String(id));
              if (!chart) return;
              const state = libraryChartState(chart.content);
              if (state) {
                storage.set(AUTOSAVE_KEY, productRestoreWithoutVip(state,isDevSite()).value);
                storage.set(AUTOSAVE_BAK_KEY, productRestoreWithoutVip(state,isDevSite()).value);
              }
              if (chart.forgeLayout) {
                const current = storage.get<Record<string, unknown>>("forge.settings.v1", {});
                storage.set("forge.settings.v1", {
                  ...current,
                  chartLayout: chart.forgeLayout.chartLayout ?? current.chartLayout,
                  paneSymbols: chart.forgeLayout.paneSymbols ?? current.paneSymbols,
                  layoutSync: chart.forgeLayout.layoutSync ?? current.layoutSync,
                });
              }
              if (chart.id != null && chart.name) {
                storage.set("forge.layout.current.v1", { id: chart.id, name: chart.name });
              }
              window.dispatchEvent(new CustomEvent(SETTINGS_UPDATED_EVENT));
            },
            onDownloadChartData: () => {
              void chartWidget
                .activeChart()
                .exportData({ includeTime: true, includeUserTime: true })
                .then((exported) => {
                  const header = exported.schema
                    .map((field) => ("plotTitle" in field ? field.plotTitle : field.type))
                    .join(",");
                  const rows = exported.displayedData?.length
                    ? exported.displayedData.map((row) => row.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(","))
                    : exported.data.map((row) => [...row].join(","));
                  const blob = new Blob([[header, ...rows].join("\n")], { type: "text/csv" });
                  const url = URL.createObjectURL(blob);
                  const link = document.createElement("a");
                  link.href = url;
                  link.download = "chart-data.csv";
                  link.click();
                  URL.revokeObjectURL(url);
                })
                .catch(() => undefined);
            },
            getSavedLayouts: () => layouts.getAllCharts(),
            isAutosaveOn: () => layouts.isAutosaveEnabled(),
            setAutosaveOn: (on) => {
              layouts.setAutosaveEnabled(on);
              if (on) window.dispatchEvent(new CustomEvent(FLUSH_LAYER_DRAWINGS_EVENT));
            },
            getFavoriteIndicators: () => {
              const map = storage.get<Record<string, string> | null>(USER_SETTINGS_KEY, null);
              const raw = map?.["chart.favoriteIndicators"];
              if (raw) {
                try {
                  const parsed = JSON.parse(raw) as unknown;
                  if (Array.isArray(parsed) && parsed.length) {
                    return favoritesForThisSite(parsed.map((item) => String(item)));
                  }
                } catch {
                  /* use defaults */
                }
              }
              return favoritesForThisSite([...DEFAULT_FAVORITE_INDICATORS]);
            },
            getStudyTemplates: () => layouts.getAllStudyTemplates(),
            onSaveStudyTemplate: (name) => {
              const template = chartWidget.activeChart().createStudyTemplate({ saveSymbol: false, saveInterval: false });
              void layouts.saveStudyTemplate({ name, content: JSON.stringify(template) });
            },
            onApplyStudyTemplate: (name) => {
              void layouts.getStudyTemplateContent({ name }).then((content) => {
                const template = JSON.parse(content) as object;
                // Don't auto-apply a partial template that could replace
                // existing Product studies. Keep the saved original untouched.
                if (productRestoreWithoutVip(template, isDevSite()).removed) {
                  window.alert("This template contains development-only indicators. Open Dev to use it.");
                  return;
                }
                chartWidget.activeChart().applyStudyTemplate(template);
              }).catch(() => window.alert("Could not load indicator template."));
            },
            themeLabel: initial.theme === "dark" ? "Dark" : "Light",
            alertCount: initial.alertCount,
            compact: false,
            mobile: isMobile,
          });
          onHeaderReady(api);
        });
      }
    };

    loadChartingLibrary(libraryPath)
      .then((Widget) => {
        if (cancelled) return;
        const saved = isPrimary ? packSavedChartState(readAutosave(storage)) : undefined;
        if (isPrimary && saved) {
          try {
            storage.set(autosaveKey, saved);
          } catch {
            /* keep the in-memory copy even if storage is full */
          }
        }
        try {
          mount(Widget, saved);
        } catch {
          // Keep autosave; blank mount this session only.
          if (saved) {
            try {
              storage.set(AUTOSAVE_BAK_KEY, saved);
            } catch {
              /* ignore */
            }
          }
          mount(Widget, undefined);
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) controller.fail(error instanceof Error ? error.message : String(error));
      });

    return () => {
      cancelled = true;
      window.clearTimeout(readyTimer);
      unmountDealingRange?.();
      unmountPositionIcons?.();
      unmountSymbolSearchReset?.();
      unmountIndicatorsIntercept?.();
      unmountIndicatorsIntercept = null;
      unmountForgeLogo?.();
      unmountForgeLogo = null;
      unmountFloatingPin?.();
      unmountFloatingPin = null;
      unmountFavoriteToolbar?.();
      unmountFavoriteToolbar = null;
      unmountDrawingTemplates?.();
      unmountDrawingTemplates = null;
      unmountGapReload?.();
      unmountGapReload = null;
      try {
        (widget as unknown as { __forgePersistLeave?: () => void; __forgeDealingRangeUnwatch?: () => void } | null)
          ?.__forgeDealingRangeUnwatch?.();
        (widget as unknown as { __forgePersistLeave?: () => void } | null)?.__forgePersistLeave?.();
      } catch {
        /* ignore */
      }
      // Flush latest chart state before tearing down (layout switches / HMR).
      if (isPrimary && widget && !profilePersistHeld()) {
        try {
          widget.save(
            (state) => {
              if (state && typeof state === "object") rememberChart(state);
            },
            storage.get("forge.tv.drawingsSeparate.v1", null) ? { includeDrawings: false } : undefined,
          );
        } catch {
          /* ignore */
        }
      }
      controller.detach();
      try {
        widget?.remove();
      } catch {
        /* ignore */
      }
      widget = null;
    };
    // Keep the widget alive across layout / symbol changes (TradingView in-place).
    // Symbol updates go through chart.setSymbol via TradingViewChart effect.
  }, [
    containerRef,
    controller,
    datafeed,
    libraryPath,
    saveLoadAdapter,
    storage,
    settingsAdapter,
    notifyProfileDirty,
    isPrimary,
    paneIndex,
    hideHeader,
  ]);

  useEffect(() => {
    void (async () => {
      await controller.changeTheme(theme);
      // Theme is in forge.settings; also snapshot chart so CL chrome matches after refresh.
      try {
        const widget = controller.getWidget();
        if (widget && !profilePersistHeld()) {
          const key = isPrimary ? AUTOSAVE_KEY : `${AUTOSAVE_KEY}.pane.${paneIndex}`;
          widget.save(
            (state) => storage.set(key, state),
            storage.get("forge.tv.drawingsSeparate.v1", null) ? { includeDrawings: false } : undefined,
          );
        }
      } catch {
        /* ignore */
      }
    })();
  }, [controller, theme, storage, isPrimary, paneIndex]);
}

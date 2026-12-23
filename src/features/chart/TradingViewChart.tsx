import { siteChartAutosaveKey, productRestoreWithoutVip } from "./indicator-study-actions";
import { bindChartStudyReplayContext, notifyStudyReplayAdvance } from "./chart-export-cache";
import { isDevSite } from "@/dev-site";
import { useEffect, useMemo, useRef } from "react";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Chip from "@mui/material/Chip";
import CircularProgress from "@mui/material/CircularProgress";
import Tooltip from "@mui/material/Tooltip";
import { useServices } from "@/app/use-services";
import { activeProfile } from "@/application";
import { ChartController } from "@/features/chart/chart-controller";
import { useStore } from "@/shared/hooks/useStore";
import type { HeaderToolbarApi } from "./header-toolbar";
import { layoutSyncBus } from "./layout-sync";
import { useChartAlertLines } from "./useChartAlertLines";
import { useDealingRangesStudy, useGoldForgeStudy } from "./useDealingRangesStudy";
import { GoldForgeProfile } from "@/features/gold-forge/GoldForgeProfile";
import { useSessionsStudy } from "./useSessionsStudy";
import { useFractalTimeStudy } from "./useFractalTimeStudy";
import { useSweepSetupStudy } from "./useSweepSetupStudy";
import { useHtfCandlesStudy } from "./useHtfCandlesStudy";
import { useStructureIntelligenceStudy } from "./useStructureIntelligenceStudy";
import { useReplayMentorStudy } from "./useReplayMentorStudy";
import { useForgeTradingAssistantStudy } from "./useForgeTradingAssistantStudy";
import { useForgeCertaintyStudy } from "./useForgeCertaintyStudy";
import { useFractalIgorStudy } from "./useFractalIgorStudy";
import { useWilliamsFractalsStudy } from "./useWilliamsFractalsStudy";
import { useZigzagStudy } from "./useZigzagStudy";
import { useOrcaStructureStudy } from "./useOrcaStructureStudy";
import { useRealSwingsStudy } from "./useRealSwingsStudy";
import { useBosMssStudy } from "./useBosMssStudy";
import { useOrderBlockCisdStudy } from "./useOrderBlockCisdStudy";
import { useIfvgBprStudy } from "./useIfvgBprStudy";
import { useIrlErlStudy } from "./useIrlErlStudy";
import { SessionsDashboard } from "@/features/sessions/SessionsDashboard";
import { FractalTimeDashboard } from "@/features/fractal-time/FractalTimeDashboard";
import { SweepSetupPanel } from "@/features/fractal-time/SweepSetupPanel";
import { WatermarkOverlay } from "@/features/watermark/WatermarkOverlay";
import { useWatermarkStudy } from "./useWatermarkStudy";
import { publishChartSurface, readChartSurface } from "./chart-surface";
import { useTradingViewWidget } from "./useTradingViewWidget";
import type { LocalSaveLoadAdapter } from "@/infrastructure/tradingview";
interface TradingViewChartProps {
  readonly onCreateAlert: () => void;
  readonly onOpenProfile: () => void;
  /** 0 = primary (alerts, Forge header, shared controller). */
  readonly paneIndex?: number;
  readonly initialSymbol?: string;
  /** Multi-layout: hide Charting Library header on secondary panes. */
  readonly hideHeader?: boolean;
  /**
   * Multi-layout primary shell must be see-through outside the clipped plot
   * so raising z-index for header menus does not cover secondary layers.
   */
  readonly transparentShell?: boolean;
}

export function TradingViewChart({
  onCreateAlert,
  onOpenProfile,
  paneIndex = 0,
  initialSymbol,
  hideHeader = false,
  transparentShell = false,
}: TradingViewChartProps) {
  const {
    chart,
    barReplay,
    datafeed,
    saveLoadAdapter,
    storage,
    settings,
    settingsAdapter,
    notifyProfileDirty,
    alerts,
    quotes,
    config,
  } =
    useServices();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const headerApiRef = useRef<HeaderToolbarApi | null>(null);
  const theme = useStore(settings.settings, (s) => s.theme);
  const profile = useStore(settings.settings, (s) => activeProfile(s));
  const isPrimary = paneIndex === 0;

  const localController = useMemo(
    () => (isPrimary ? null : new ChartController(initialSymbol ?? "XAUUSD", settings.settings.get().lastInterval)),
    // One controller per secondary pane lifetime; symbol updates via setSymbol.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- pane identity only
    [isPrimary, paneIndex],
  );
  const controller = isPrimary ? chart : (localController as ChartController);

  const { ready, error, symbol } = useStore(controller.state);
  const source = useStore(datafeed.source);
  const alertCount = useStore(alerts.alerts, (list) => list.filter((a) => a.status === "active").length);
  const quote = useStore(quotes.quotes, (book) => book[symbol]);

  const symbolForPane =
    initialSymbol ??
    settings.settings.get().paneSymbols[paneIndex] ??
    settings.settings.get().lastSymbol;

  useEffect(() => {
    const unregister = layoutSyncBus.register(paneIndex, controller);
    controller.setSyncHooks({
      onSymbolChanged: (ticker, previous) => {
        const bare = (value: string) =>
          (value.includes(":") ? value.slice(value.lastIndexOf(":") + 1) : value).trim().toUpperCase();
        // The library reports the current symbol again when candles reload.
        // That report is not a request to switch the other windows.
        if (previous && bare(ticker) === bare(previous)) return;
        if (paneIndex === 0) {
          const active = layoutSyncBus.getActivePane();
          layoutSyncBus.handlePrimarySymbolChanged(ticker, previous);
          const applied = layoutSyncBus.getPaneState(active).symbol || ticker;
          settings.setPaneSymbol(active, applied);
          if (active === 0) {
            settings.rememberChart(applied, settings.settings.get().lastInterval);
          }
          return;
        }
        settings.setPaneSymbol(paneIndex, ticker);
        layoutSyncBus.recordPaneSymbol(paneIndex, ticker);
        // Only mirrors when Symbol sync is ON.
        layoutSyncBus.notifySymbol(paneIndex, ticker);
      },
      onIntervalChanged: (interval, previous) => {
        if (paneIndex === 0) {
          // Pass `previous` so we can restore pane 0 when the header TF was meant
          // for another selected pane (CL always mutates the primary widget first).
          layoutSyncBus.handlePrimaryIntervalChanged(interval, previous);
          // After routing, active pane may have been corrected (header focus steal).
          if (layoutSyncBus.getActivePane() === 0) {
            settings.rememberChart(settings.settings.get().lastSymbol, interval);
            // Bar Replay must rebind its buffer to the new TF (5m steps on 5m, etc.).
            if (barReplay.state.get().active) {
              datafeed.expectReplayResolution(String(interval));
              void barReplay.onResolutionChanged(String(interval));
            }
          }
          return;
        }
        layoutSyncBus.recordPaneInterval(paneIndex, interval);
        // Only mirrors when Interval sync is ON (default OFF).
        layoutSyncBus.notifyInterval(paneIndex, interval);
        if (barReplay.state.get().active && layoutSyncBus.getActivePane() === paneIndex) {
          datafeed.expectReplayResolution(String(interval));
          void barReplay.onResolutionChanged(String(interval));
        }
      },
      onVisibleRangeChanged: (from, to) => layoutSyncBus.notifyVisibleRange(paneIndex, from, to),
      onCrosshairMoved: (time, price) => layoutSyncBus.notifyCrosshair(paneIndex, time, price),
    });
    return () => {
      unregister();
      controller.setSyncHooks({});
      barReplay.unregisterPane(paneIndex);
    };
  }, [controller, paneIndex, settings, barReplay]);

  // Primary left toolbar → shared tool for all panes in the layout.
  useEffect(() => {
    if (!ready || !isPrimary) return;
    const sync = () => {
      // layoutSyncBus one-shot lock drops drawing-tool echoes after a create
      // so Cross sticks (TV default) instead of re-arming rectangle/trend.
      layoutSyncBus.notifyToolSelected(paneIndex, controller.selectedLineTool());
    };
    sync();
    return controller.onSelectedLineToolChanged(sync);
  }, [controller, isPrimary, paneIndex, ready]);

  // The saved layout can paint a white pane while the app theme is still dark.
  // The right rail and the replay bar follow the pane that is on screen.
  useEffect(() => {
    if (!ready || !isPrimary) return;
    const tick = () => publishChartSurface(readChartSurface(containerRef.current));
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [ready, isPrimary]);

  // After a pane is ready, seed drawings from the primary onto new panes.
  useEffect(() => {
    if (!ready) return;
    layoutSyncBus.notifyPaneReady(paneIndex);
  }, [paneIndex, ready]);

  // Click / touch on any pane focuses it (React shell — iframe uses mouse_down too).
  useEffect(() => {
    const el = containerRef.current;
    if (!el || !ready) return;
    const onPointer = (event: PointerEvent) => {
      // Primary iframe also hosts the shared header — ignore chrome clicks.
      if (paneIndex === 0 && (event.clientY < 52 || event.clientX < 56)) return;
      layoutSyncBus.focusPaneFromPlot(paneIndex);
    };
    el.addEventListener("pointerdown", onPointer, true);
    return () => el.removeEventListener("pointerdown", onPointer, true);
  }, [paneIndex, ready]);

  // Apply symbol without remounting the widget (TradingView in-place behavior).
  useEffect(() => {
    if (!ready || !symbolForPane) return;
    const current = controller.state.get().symbol;
    const bare = symbolForPane.includes(":")
      ? symbolForPane.slice(symbolForPane.lastIndexOf(":") + 1)
      : symbolForPane;
    const requested = symbolForPane.trim().toUpperCase();
    const exact = controller.state.get().studySymbol;
    if (requested.includes(":") ? exact !== requested : current.toUpperCase() !== bare.toUpperCase()) {
      controller.setSymbol(symbolForPane);
    }
  }, [controller, ready, symbolForPane]);

  // Keep corner avatar in sync when the active profile changes.
  useEffect(() => {
    headerApiRef.current?.updateProfile(profile);
  }, [profile]);

  useEffect(() => {
    if (!isPrimary) return;
    return () => {
      barReplay.pause();
    };
  }, [isPrimary, barReplay]);

  // Layout / replay bridge (original CL header stays on the primary pane).
  useEffect(() => {
    if (!isPrimary) return;
    const onReplay = () => {
      const w = chart.getWidget() ?? controller.getWidget();
      if (w) barReplay.attach(w, datafeed);
      void barReplay.enter();
    };
    window.addEventListener("forge:enter-bar-replay", onReplay);
    return () => window.removeEventListener("forge:enter-bar-replay", onReplay);
  }, [isPrimary, barReplay, chart, controller, datafeed]);

  useTradingViewWidget(containerRef, {
    controller,
    datafeed,
    saveLoadAdapter,
    storage,
    settingsAdapter,
    notifyProfileDirty,
    libraryPath: config.tvLibraryPath,
    initialSymbol: symbolForPane,
    initialInterval: settings.settings.get().lastInterval,
    theme,
    alertCount,
    isPrimary,
    paneIndex,
    hideHeader,
    onCreateAlert,
    onOpenProfile,
    getProfile: () => activeProfile(settings.settings.get()),
    onSaveNamedLayout: (name) => {
      const widget = controller.getWidget();
      if (!widget) return;
      const profile = activeProfile(settings.settings.get());
      const layoutName = name?.trim() || profile.displayName?.trim() || "Layout";
      const layouts = saveLoadAdapter as LocalSaveLoadAdapter;
      layouts.setDefaultLayoutName(profile.displayName?.trim() || layoutName);
      try {
        layouts.markExplicitSave();
        widget.saveChartToServer(
          () => {
            widget.save((state) => {
              storage.set(siteChartAutosaveKey(isDevSite()), productRestoreWithoutVip(state,isDevSite()).value);
              storage.set(siteChartAutosaveKey(isDevSite(),0,true), productRestoreWithoutVip(state,isDevSite()).value);
              notifyProfileDirty();
            });
          },
          undefined,
          { chartName: layoutName },
        );
      } catch {
        /* ignore */
      }
    },
    onEnterBarReplay: () => {
      const w = chart.getWidget();
      if (w) barReplay.attach(w, datafeed);
      void barReplay.enter();
    },
    onToggleTheme: () => settings.toggleTheme(),
    onOpenAlertsPanel: () => settings.setSidePanel("alerts"),
    onOpenWatchlist: () => settings.setSidePanel("watchlist"),
    onOpenObjectTree: () => chart.openObjectTree(),
    onSetChartLayout: (layout) => settings.setChartLayout(layout),
    onToggleLayoutSync: (key) => settings.toggleLayoutSync(key),
    getLayoutSync: () => settings.settings.get().layoutSync,
    getChartLayout: () => settings.settings.get().chartLayout,
    onSymbolChanged: (index, ticker) => settings.setPaneSymbol(index, ticker),
    getLastPrice: () => quote?.price ?? null,
    onHeaderReady: (api) => {
      headerApiRef.current = api;
      api.updateProfile(activeProfile(settings.settings.get()));
    },
    onWidgetReady: (widget) => {
      const api = widget.activeChart();
      bindChartStudyReplayContext(api, () => {
        const replay = barReplay.state.get();
        const native=datafeed.getReplayStudyContext();
        return { active: replay.active || native.active, cutoff: datafeed.getReplayCutoff(),
          resolution: replay.resolution, cursor: replay.cursorIndex, phase: replay.phase, formProgress: replay.formProgress,
          closeAt:native.closeAt,datafeedKey:native.key };
      });
      barReplay.registerPane(paneIndex, widget);
      if (isPrimary) {
        barReplay.attach(widget, datafeed);
      }
    },
  });

  useEffect(() => {
    if (!ready) return;
    let prev = barReplay.state.get();
    let lastForward = 0;
    let forwardTimer: number | undefined;
    const advance = () => {
      const api = controller.getWidget()?.activeChart();
      if (api) notifyStudyReplayAdvance(api);
      lastForward = Date.now();
    };
    const stop = barReplay.state.subscribe(() => {
      const current = barReplay.state.get();
      const changed = current.cursorIndex !== prev.cursorIndex;
      const unsafe = current.active !== prev.active || current.phase === "selecting" && prev.phase !== "selecting" ||
        current.resolution !== prev.resolution || (current.active && changed && current.cursorIndex < prev.cursorIndex);
      if (unsafe || current.active && changed && current.phase === "ready") {
        window.clearTimeout(forwardTimer);
        controller.invalidateStudyContext();
      } else if (current.active && changed && current.phase === "playing") {
        window.clearTimeout(forwardTimer);
        const wait = Math.max(0, 900 - (Date.now() - lastForward));
        forwardTimer = window.setTimeout(advance, wait);
      }
      prev = current;
    });
    return () => { stop(); window.clearTimeout(forwardTimer); };
  }, [ready, controller, barReplay]);

  useChartAlertLines(isPrimary ? controller : null, alerts);
  // Each pane paints against its own widget — required after Indicators migrate /
  // Indicators-sync clones studies onto secondaries (and avoids 4× primary work).
  const vipController = isDevSite() ? controller : null;
  useDealingRangesStudy(vipController);
  useGoldForgeStudy(vipController, isPrimary);
  useStructureIntelligenceStudy(vipController);
  useSessionsStudy(controller);
  useFractalTimeStudy(vipController);
  useSweepSetupStudy(vipController);
  useHtfCandlesStudy(vipController);
  useReplayMentorStudy(vipController);
  useForgeTradingAssistantStudy(vipController);
  useForgeCertaintyStudy(vipController);
  useFractalIgorStudy(vipController);
  useWilliamsFractalsStudy(controller);
  useZigzagStudy(controller);
  useRealSwingsStudy(vipController);
  useBosMssStudy(vipController);
  useOrcaStructureStudy(controller);
  useOrderBlockCisdStudy(vipController);
  useIfvgBprStudy(vipController);
  useIrlErlStudy(vipController);
  // Global overlay publishers — primary only (secondaries would fight the HUD).
  useWatermarkStudy(isPrimary ? controller : null);

  return (
    <Box
      sx={{
        position: "relative",
        flex: 1,
        minWidth: 0,
        minHeight: 0,
        width: "100%",
        height: "100%",
        bgcolor: transparentShell ? "transparent" : "background.default",
        borderRight: isPrimary ? 0 : 1,
        borderBottom: transparentShell ? 0 : 1,
        borderColor: "divider",
        overflow: "hidden",
      }}
    >
      <Box ref={containerRef} sx={{ position: "absolute", inset: 0 }} />

      {/* Main candle countdown = TV native price-scale countdown (showCountdown).
          Do NOT mount blue overlay / HTF remain strip — they duplicate & bleed into OHLC. */}
      {isPrimary ? <GoldForgeProfile /> : null}
      <SessionsDashboard />
      <FractalTimeDashboard />
      <SweepSetupPanel />
      <WatermarkOverlay />

      {!ready && !error ? (
        <Box
          sx={{
            position: "absolute",
            inset: 0,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            bgcolor: "background.default",
            zIndex: 2,
          }}
        >
          <CircularProgress size={36} />
        </Box>
      ) : null}

      {error ? (
        <Alert severity="error" sx={{ position: "absolute", top: 8, left: 8, right: 8, zIndex: 3 }}>
          {error}
        </Alert>
      ) : null}

      {ready && isPrimary && source?.isSynthetic ? (
        <Tooltip title="No live provider covers this symbol; showing deterministic demo data.">
          <Chip
            size="small"
            color="warning"
            variant="outlined"
            label="Demo data"
            sx={{
              position: "absolute",
              left: { xs: 8, sm: 56 },
              bottom: { xs: 12, sm: 44 },
              zIndex: 2,
            }}
          />
        </Tooltip>
      ) : null}
    </Box>
  );
}

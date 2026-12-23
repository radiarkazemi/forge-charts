import { resolvedDrawingSymbol } from "@/infrastructure/tradingview/local-save-load-adapter";
import {
  AlertService,
  MarketDataService,
  QuoteService,
  SettingsService,
  type KeyValueStorage,
  type MarketDataProvider,
  type Notifier,
  type SymbolRepository,
} from "@/application";
import type { SymbolInfo } from "@/domain";
import {
  BinanceProvider,
  BrowserNotifier,
  CpFetcherProvider,
  GermanyMarketProvider,
  IranGoldProvider,
  TsetmcProvider,
  generateId,
  LocalSaveLoadAdapter,
  LocalStorageAdapter,
  StaticSymbolRepository,
  SyntheticProvider,
  TradingViewBrokerProvider,
  TradingViewDatafeed,
  YahooProvider,
  type IExternalSaveLoadAdapter,
} from "@/infrastructure";
import { hydrateTsetmcBoard } from "@/infrastructure/market-data/tsetmc-catalog";
import { ChartController } from "@/features/chart/chart-controller";
import { BarReplayController } from "@/features/chart/bar-replay/bar-replay-controller";
import { DemoSpaceController, DemoTradingService } from "@/features/demo-trading";
import {
  createProfileSyncPusher,
  createSettingsAdapter,
} from "@/features/profile-sync";
import type { ISettingsAdapter } from "@/infrastructure/tradingview";
import { readConfig, type AppConfig } from "./config";

/** Everything the UI layer may depend on, wired once at startup. */
export interface Services {
  readonly config: AppConfig;
  readonly storage: KeyValueStorage;
  readonly notifier: Notifier;
  readonly symbols: SymbolRepository;
  readonly marketData: MarketDataService;
  readonly quotes: QuoteService;
  readonly alerts: AlertService;
  readonly settings: SettingsService;
  readonly chart: ChartController;
  readonly barReplay: BarReplayController;
  readonly demoTrading: DemoTradingService;
  readonly demoSpace: DemoSpaceController;
  readonly datafeed: TradingViewDatafeed;
  readonly saveLoadAdapter: IExternalSaveLoadAdapter;
  /** CL favorites / user settings (synced across devices). */
  readonly settingsAdapter: ISettingsAdapter;
  /** Notify after local chart/settings mutations so cloud sync can push. */
  readonly notifyProfileDirty: () => void;
  /** Tear down timers and subscriptions (tests / HMR). */
  dispose(): void;
}

function buildProviders(config: AppConfig): MarketDataProvider[] {
  // Iran domestic gold (آبشده / گرم ۱۸ / سکه) before international feeds.
  // TradingView broker books (FOREXCOM/CAPITALCOM/OANDA/…) before Mongo/Yahoo
  // so NAS100/US30/FX match each exchange’s TV source — not NQ=F/YM=F proxies.
  const providers: MarketDataProvider[] = [
    new TsetmcProvider(),
    new IranGoldProvider(),
    new GermanyMarketProvider(),
    new TradingViewBrokerProvider(),
  ];
  if (config.cpFetcherEnabled) providers.push(new CpFetcherProvider());
  // Direct Binance is often geo-blocked from the VPS; Yahoo is delayed fallback.
  providers.push(new BinanceProvider(), new YahooProvider());
  providers.push(new SyntheticProvider());
  return providers;
}

/**
 * Composition root. This is the only place that knows about concrete
 * infrastructure classes; everything else depends on ports and services.
 * Pass a ScopedStorage when a user is signed in so accounts cannot share chart data.
 */
export function createServices(
  config: AppConfig = readConfig(),
  storage: KeyValueStorage = new LocalStorageAdapter(),
): Services {
  const notifier = new BrowserNotifier();
  const symbols = new StaticSymbolRepository();
  hydrateTsetmcBoard(symbols);
  const providers = buildProviders(config);

  const marketData = new MarketDataService(providers);
  const quotes = new QuoteService(providers, { refreshMs: 2_000 });
  const alerts = new AlertService({ storage, symbols, notifier, generateId });
  const settings = new SettingsService(storage);

  const { lastSymbol, lastInterval } = settings.settings.get();
  const chart = new ChartController(lastSymbol, lastInterval);
  const barReplay = new BarReplayController();
  const demoTrading = new DemoTradingService(storage);
  const demoSpace = new DemoSpaceController();
  const datafeed = new TradingViewDatafeed(marketData, symbols);
  const saveLoadAdapter = new LocalSaveLoadAdapter(storage);

  const disposers: Array<() => void> = [];
  const profilePusher = createProfileSyncPusher(storage);
  disposers.push(() => profilePusher.dispose());
  const notifyProfileDirty = () => profilePusher.notifyLocalChange();
  // A new trendline should reach the other device without waiting out the chart autosave.
  saveLoadAdapter.setOnChange(() => profilePusher.notifyLocalChange(400));
  const settingsAdapter = createSettingsAdapter(storage, notifyProfileDirty);

  // Quotes feed alert evaluation.
  disposers.push(quotes.quotes.subscribe(() => alerts.evaluate(quotes.quotes.get())));

  // Quote polling covers the watchlist, every alerted ticker and every chart pane symbol.
  const syncTrackedSymbols = () => {
    const { watchlist, paneSymbols } = settings.settings.get();
    const tickers = new Set<string>([
      ...(Array.isArray(watchlist) ? watchlist : []),
      ...(Array.isArray(paneSymbols) ? paneSymbols : []),
      ...alerts.alerts.get().map((a) => a.ticker),
      chart.state.get().symbol,
    ]);
    const tracked = [...tickers].map((t) => symbols.findByTicker(t)).filter((s): s is SymbolInfo => s !== undefined);
    quotes.track(tracked);
  };
  disposers.push(settings.settings.subscribe(syncTrackedSymbols));
  disposers.push(alerts.alerts.subscribe(syncTrackedSymbols));
  disposers.push(chart.state.subscribe(syncTrackedSymbols));
  syncTrackedSymbols();
  // Let the first getBars own the TV/Mongo sockets (Chartix-style). Quotes
  // after 2.5s is enough for the watchlist and does not stall first paint.
  if (typeof window !== "undefined") {
    const quoteBoot = window.setTimeout(() => quotes.start(), 2_500);
    disposers.push(() => window.clearTimeout(quoteBoot));
  } else {
    quotes.start();
  }

  // Remember the last charted symbol/interval for the next session.
  disposers.push(
    chart.state.subscribe(() => {
      const { interval, ready } = chart.state.get();
      const api = chart.getWidget()?.activeChart();
      const exact = api ? resolvedDrawingSymbol(api) : "";
      if (ready && exact) settings.rememberChart(exact, interval);
    }),
  );
  // Settings / watchlist / layout changes also belong in the cloud profile.
  disposers.push(settings.settings.subscribe(() => notifyProfileDirty()));

  return {
    config,
    storage,
    notifier,
    symbols,
    marketData,
    quotes,
    alerts,
    settings,
    chart,
    barReplay,
    demoTrading,
    demoSpace,
    datafeed,
    saveLoadAdapter,
    settingsAdapter,
    notifyProfileDirty,
    dispose: () => {
      quotes.stop();
      datafeed.dispose();
      void barReplay.exit();
      barReplay.detach();
      void demoSpace.deactivate();
      demoSpace.detach();
      for (const dispose of disposers) dispose();
    },
  };
}

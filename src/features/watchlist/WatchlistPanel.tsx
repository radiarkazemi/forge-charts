import { useMemo, useState } from "react";
import Autocomplete from "@mui/material/Autocomplete";
import Box from "@mui/material/Box";
import IconButton from "@mui/material/IconButton";
import TextField from "@mui/material/TextField";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import AddIcon from "@mui/icons-material/Add";
import CloseIcon from "@mui/icons-material/Close";
import { useServices } from "@/app/use-services";
import { isMarketSessionOpen, type SymbolInfo } from "@/domain";
import { chartSurface } from "@/features/chart/chart-surface";
import { useStore } from "@/shared/hooks/useStore";
import { EmptyState } from "@/shared/ui/EmptyState";
import { TOKENS } from "@/shared/theme/tokens";
import { formatPercent } from "@/shared/utils/format";
import { groupWatchlist, sessionChange, watchlistSectionLabel } from "./watchlist-model";

interface WatchlistPanelProps {
  readonly onClose: () => void;
}

function tvPrice(value: number | undefined, precision: number): string {
  if (value === undefined || !Number.isFinite(value)) return "—";
  return value.toLocaleString("en-US", {
    minimumFractionDigits: precision,
    maximumFractionDigits: precision,
  });
}

function signedChange(value: number, precision: number): string {
  const sign = value > 0 ? "+" : "";
  return sign + tvPrice(value, precision);
}

function markFor(symbol: SymbolInfo): { text: string; color: string } {
  const ticker = symbol.ticker.toUpperCase();
  if (ticker.includes("XAU") || ticker === "GOLD") return { text: "Au", color: "#c8871a" };
  if (ticker.includes("XAG") || ticker === "SILVER") return { text: "Ag", color: "#8d97a3" };
  if (ticker.includes("OIL")) return { text: "Oi", color: "#6d4c41" };
  if (symbol.type === "crypto") return { text: ticker.slice(0, 1), color: "#f0b90b" };
  if (symbol.type === "index") return { text: ticker.slice(0, 2), color: "#1e88e5" };
  if (symbol.type === "stock") return { text: ticker.slice(0, 1), color: "#5c6bc0" };
  if (symbol.type === "forex") return { text: ticker.slice(0, 2), color: "#2962ff" };
  return { text: ticker.slice(0, 2), color: "#787b86" };
}

function isCurrent(current: string, entry: string, symbol: SymbolInfo): boolean {
  const key = `${symbol.exchange}:${symbol.ticker}`;
  return current === symbol.ticker || current === key || current === entry;
}

export function WatchlistPanel({ onClose }: WatchlistPanelProps) {
  const { settings, symbols, quotes, chart } = useServices();
  const watchlist = useStore(settings.settings, (s) => s.watchlist);
  const book = useStore(quotes.quotes);
  const current = useStore(chart.state, (s) => s.symbol);
  const appMode = useStore(settings.settings, (s) => s.theme);
  const paneMode = useStore(chartSurface, (s) => s.mode);
  const tokens = TOKENS[paneMode ?? appMode];
  const [pending, setPending] = useState<SymbolInfo | null>(null);
  const [adding, setAdding] = useState(false);

  const rows = useMemo(() => {
    return watchlist.flatMap((entry) => {
      const symbol = symbols.findByTicker(entry);
      if (!symbol) return [];
      return [{ entry, symbol }];
    });
  }, [symbols, watchlist]);

  const sections = useMemo(() => groupWatchlist(rows.map((row) => ({ ...row, type: row.symbol.type }))), [rows]);

  const options = useMemo(
    () =>
      symbols.all().filter((s) => {
        const key = `${s.exchange}:${s.ticker}`;
        return !watchlist.includes(s.ticker) && !watchlist.includes(key);
      }),
    [symbols, watchlist],
  );

  const active = rows.find((row) => isCurrent(current, row.entry, row.symbol)) ?? null;
  const detail = active?.symbol ?? (current ? symbols.findByTicker(current) : undefined);
  const detailQuote = detail ? book[detail.ticker] ?? book[`${detail.exchange}:${detail.ticker}`] : undefined;
  const detailChange =
    detail && detailQuote ? sessionChange(detailQuote.price, detailQuote.changePercent) : undefined;
  const detailUp = (detailQuote?.changePercent ?? 0) > 0;
  const detailDown = (detailQuote?.changePercent ?? 0) < 0;
  const detailColor = detailUp ? tokens.up : detailDown ? tokens.down : tokens.textMuted;
  const marketOpen = detail ? isMarketSessionOpen(detail) : false;

  const add = (symbol: SymbolInfo | null) => {
    if (!symbol) return;
    settings.addToWatchlist(`${symbol.exchange}:${symbol.ticker}`);
    setPending(null);
    setAdding(false);
  };

  const quoteOf = (entry: string, symbol: SymbolInfo) => book[symbol.ticker] ?? book[entry.includes(":") ? entry : `${symbol.exchange}:${symbol.ticker}`];

  return (
    <Box
      sx={{
        display: "flex",
        flexDirection: "column",
        flex: 1,
        minHeight: 0,
        height: "100%",
        containerType: "inline-size",
        "& .wl-row": {
          display: "grid",
          gridTemplateColumns: "minmax(72px,1fr) 4.25rem 3.15rem",
          columnGap: "8px",
          alignItems: "center",
        },
        "& .wl-chg": { display: "none" },
        "@container (min-width: 320px)": {
          "& .wl-row": { gridTemplateColumns: "minmax(96px,1fr) 4.35rem 3.45rem 3.15rem" },
          "& .wl-chg": { display: "block" },
        },
      }}
    >
      <Box
        sx={{
          display: "flex",
          alignItems: "center",
          gap: 0.5,
          pl: 1.25,
          pr: 0.5,
          minHeight: 36,
          borderBottom: 1,
          borderColor: tokens.border,
        }}
      >
        <Typography sx={{ flex: 1, fontSize: 14, fontWeight: 600, color: tokens.text }}>Watchlist</Typography>
        <Tooltip title="Add symbol">
          <IconButton size="small" aria-label="Add symbol" onClick={() => setAdding((open) => !open)} sx={{ color: tokens.textMuted }}>
            <AddIcon sx={{ fontSize: 18 }} />
          </IconButton>
        </Tooltip>
        <Tooltip title="Close panel">
          <IconButton size="small" aria-label="Close panel" onClick={onClose} sx={{ color: tokens.textMuted }}>
            <CloseIcon sx={{ fontSize: 18 }} />
          </IconButton>
        </Tooltip>
      </Box>

      {adding ? (
        <Box sx={{ px: 1, py: 0.75, borderBottom: 1, borderColor: tokens.border }}>
          <Autocomplete
            size="small"
            openOnFocus
            options={options}
            value={pending}
            onChange={(_, value) => add(value)}
            getOptionLabel={(s) => `${s.ticker} ${s.name}`}
            isOptionEqualToValue={(a, b) => a.ticker === b.ticker && a.exchange === b.exchange}
            renderOption={(props, s) => (
              <li {...props} key={`${s.exchange}:${s.ticker}`}>
                <Box sx={{ display: "flex", flexDirection: "column", minWidth: 0 }}>
                  <Typography sx={{ fontSize: 13, fontWeight: 600 }}>{s.ticker}</Typography>
                  <Typography sx={{ fontSize: 11, color: tokens.textMuted }} noWrap>
                    {s.name} · {s.exchange}
                  </Typography>
                </Box>
              </li>
            )}
            renderInput={(params) => <TextField {...params} autoFocus placeholder="Add symbol" />}
          />
        </Box>
      ) : null}

      <Box
        className="wl-row"
        sx={{
          px: 1,
          minHeight: 28,
          borderBottom: 1,
          borderColor: tokens.border,
          color: tokens.textMuted,
          fontSize: 11,
        }}
      >
        <span>Symbol</span>
        <Box sx={{ textAlign: "right" }}>Last</Box>
        <Box className="wl-chg" sx={{ textAlign: "right" }}>
          Chg
        </Box>
        <Box sx={{ textAlign: "right" }}>Chg%</Box>
      </Box>

      {rows.length === 0 ? (
        <EmptyState title="Your watchlist is empty" description="Add a symbol to follow it here." />
      ) : (
        <Box
          sx={{ flex: 1, minHeight: 0, overflowY: "auto" }}
        >
          {sections.map((section) => (
            <Box key={section.type}>
              <Typography
                sx={{
                  px: 1,
                  pt: 1,
                  pb: 0.25,
                  fontSize: 11,
                  fontWeight: 600,
                  letterSpacing: "0.04em",
                  color: tokens.textMuted,
                }}
              >
                {watchlistSectionLabel(section.type)}
              </Typography>
              {section.rows.map(({ entry, symbol }) => {
                const quote = quoteOf(entry, symbol);
                const selected = isCurrent(current, entry, symbol);
                const change = quote ? sessionChange(quote.price, quote.changePercent) : undefined;
                const up = (quote?.changePercent ?? 0) > 0;
                const down = (quote?.changePercent ?? 0) < 0;
                const color = up ? tokens.up : down ? tokens.down : tokens.text;
                const mark = markFor(symbol);
                const title = /[\u0600-\u06FF]/.test(symbol.name) ? symbol.name : symbol.ticker;
                const sub = /[\u0600-\u06FF]/.test(symbol.name)
                  ? `${symbol.ticker} · ${symbol.exchange}`
                  : `${symbol.name} · ${symbol.exchange}`;
                return (
                  <Box
                    key={entry}
                    className="wl-row"
                    role="button"
                    tabIndex={0}
                    aria-current={selected ? "true" : undefined}
                    onClick={() => chart.setSymbol(`${symbol.exchange}:${symbol.ticker}`)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        chart.setSymbol(`${symbol.exchange}:${symbol.ticker}`);
                      }
                    }}
                    sx={{
                      px: 1,
                      py: 0.45,
                      cursor: "pointer",
                      position: "relative",
                      boxShadow: selected ? `inset 0 0 0 1px ${tokens.accent}` : "none",
                      bgcolor: selected ? tokens.surface : "transparent",
                      "&:hover": { bgcolor: tokens.surfaceRaised },
                      "&:hover .wl-remove": { opacity: 1 },
                    }}
                  >
                    <Box sx={{ display: "flex", alignItems: "center", gap: 0.75, minWidth: 0, position: "relative" }}>
                      <Box
                        aria-hidden
                        sx={{
                          width: 22,
                          height: 22,
                          borderRadius: "50%",
                          flexShrink: 0,
                          bgcolor: mark.color,
                          color: "#fff",
                          fontSize: 9,
                          fontWeight: 700,
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "center",
                          letterSpacing: "-0.03em",
                        }}
                      >
                        {mark.text}
                      </Box>
                      <Box sx={{ minWidth: 0 }}>
                        <Typography noWrap sx={{ fontSize: 13, fontWeight: 600, lineHeight: 1.2, color: tokens.text }}>
                          {title}
                        </Typography>
                        <Typography noWrap sx={{ fontSize: 11, lineHeight: 1.2, color: tokens.textMuted }}>
                          {sub}
                        </Typography>
                      </Box>
                      <Tooltip title="Remove">
                        <IconButton
                          className="wl-remove"
                          size="small"
                          aria-label={`Remove ${symbol.ticker}`}
                          onClick={(event) => {
                            event.stopPropagation();
                            settings.removeFromWatchlist(entry);
                          }}
                          sx={{
                            position: "absolute",
                            right: 0,
                            top: 0,
                            opacity: 0,
                            p: 0.25,
                            color: tokens.textMuted,
                          }}
                        >
                          <CloseIcon sx={{ fontSize: 14 }} />
                        </IconButton>
                      </Tooltip>
                    </Box>
                    <Typography
                      sx={{
                        textAlign: "right",
                        fontSize: 13,
                        fontVariantNumeric: "tabular-nums",
                        color: tokens.text,
                        fontStyle: quote?.synthetic ? "italic" : "normal",
                      }}
                    >
                      {tvPrice(quote?.price, symbol.pricePrecision)}
                    </Typography>
                    <Typography
                      className="wl-chg"
                      sx={{ textAlign: "right", fontSize: 13, fontVariantNumeric: "tabular-nums", color }}
                    >
                      {change === undefined ? "—" : signedChange(change, symbol.pricePrecision)}
                    </Typography>
                    <Typography sx={{ textAlign: "right", fontSize: 13, fontVariantNumeric: "tabular-nums", color }}>
                      {formatPercent(quote?.changePercent)}
                    </Typography>
                  </Box>
                );
              })}
            </Box>
          ))}
        </Box>
      )}

      {detail ? (
        <Box sx={{ borderTop: 1, borderColor: tokens.border, px: 1.25, py: 1.1, flexShrink: 0 }}>
          <Typography sx={{ fontSize: 13, fontWeight: 700, color: tokens.text }}>{detail.ticker}</Typography>
          <Typography noWrap sx={{ fontSize: 12, color: tokens.textMuted, mb: 0.75 }}>
            {detail.name} · {detail.exchange}
          </Typography>
          <Typography sx={{ fontSize: 28, fontWeight: 700, lineHeight: 1.1, color: tokens.text, fontVariantNumeric: "tabular-nums" }}>
            {tvPrice(detailQuote?.price, detail.pricePrecision)}
          </Typography>
          <Typography sx={{ mt: 0.25, fontSize: 13, fontWeight: 600, color: detailColor, fontVariantNumeric: "tabular-nums" }}>
            {detailChange === undefined ? "—" : signedChange(detailChange, detail.pricePrecision)}
            <Box component="span" sx={{ ml: 0.75 }}>
              {formatPercent(detailQuote?.changePercent)}
            </Box>
          </Typography>
          <Box sx={{ display: "flex", alignItems: "center", gap: 0.6, mt: 0.75 }}>
            <Box
              sx={{
                width: 7,
                height: 7,
                borderRadius: "50%",
                bgcolor: marketOpen ? tokens.up : tokens.textMuted,
              }}
            />
            <Typography sx={{ fontSize: 12, color: marketOpen ? tokens.up : tokens.textMuted }}>
              {marketOpen ? "Market open" : "Market closed"}
            </Typography>
          </Box>
        </Box>
      ) : null}
    </Box>
  );
}

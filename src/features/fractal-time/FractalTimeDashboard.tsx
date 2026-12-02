import { useSyncExternalStore, type ReactElement } from "react";
import { Box, Typography } from "@mui/material";
import {
  getFractalTimeDashboard,
  subscribeFractalTimeDashboard,
  type FractalTimeDashboardState,
  type FractalTimeWindow,
} from "./runtime";

function useDash(): FractalTimeDashboardState | null {
  return useSyncExternalStore(subscribeFractalTimeDashboard, getFractalTimeDashboard, () => null);
}

function Windows({ title, rows }: { title: string; rows: FractalTimeWindow[] }): ReactElement | null {
  if (!rows.length) return null;
  return (
    <Box>
      <Typography sx={{ px: 1, pt: 0.45, pb: 0.2, color: "#A2B3C9", fontSize: 10, fontWeight: 700, letterSpacing: 0.4 }}>
        {title}
      </Typography>
      <Box sx={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "1px", bgcolor: "#243246" }}>
        {rows.map((row) => (
          <Box
            key={row.name}
            data-active={row.active ? "true" : "false"}
            sx={{
              bgcolor: row.active ? "#1C3148" : "#121D2C",
              borderLeft: `2px solid ${row.active ? row.color : "transparent"}`,
              px: 0.75,
              py: 0.35,
            }}
          >
            <Typography sx={{ color: row.active ? row.color : "#E9F0FA", fontSize: 11, fontWeight: 700, lineHeight: 1.2 }}>
              {row.name}
            </Typography>
            <Typography sx={{ color: "#E9F0FA", fontSize: 10, lineHeight: 1.25 }}>{row.ny} NY</Typography>
            {row.tehran ? (
              <Typography sx={{ color: "#A2B3C9", fontSize: 10, lineHeight: 1.25 }}>{row.tehran} Tehran</Typography>
            ) : null}
          </Box>
        ))}
      </Box>
    </Box>
  );
}

/**
 * Sits inside the candle pane. On a phone it is a short card above the time
 * scale, clear of the symbol legend. On a desktop it stays in the bottom-right
 * corner, clear of the price scale and of the sessions table at the top.
 */
export function FractalTimeDashboard(): ReactElement | null {
  const state = useDash();
  if (!state || state.rows.length === 0) return null;
  const season = state.rows.find((row) => row.layer === "Season")?.current ?? "";
  const month = state.rows.find((row) => row.layer === "Month")?.current ?? "";
  const week = state.rows.find((row) => row.layer === "Week")?.current ?? "";
  const power = state.rows.find((row) => row.layer === "Power of 3")?.current ?? "";

  return (
    <Box
      data-testid="fractal-time-dashboard"
      sx={{
        position: "absolute",
        zIndex: 5,
        pointerEvents: "none",
        fontFamily: "Outfit, Vazirmatn, sans-serif",
        bgcolor: "rgba(18, 29, 44, 0.94)",
        border: "1px solid #34445C",
        borderRadius: 0.5,
        boxShadow: "0 4px 18px rgba(0,0,0,0.45)",
        overflow: "hidden",
        bottom: { xs: 32, md: 36 },
        right: { xs: 8, md: 68 },
        left: { xs: 8, md: "auto" },
        width: { xs: "auto", md: "min(300px, calc(100% - 84px))" },
        maxHeight: { xs: "46%", md: "min(72%, 520px)" },
      }}
    >
      <Box sx={{ display: "flex", justifyContent: "space-between", gap: 1, px: 1, py: 0.45, borderBottom: "1px solid #34445C" }}>
        <Typography sx={{ color: state.aligned ? "#49DBC2" : "#88B5FF", fontSize: 12, fontWeight: 700, lineHeight: 1.2 }}>
          Time Fractal
        </Typography>
        <Typography sx={{ color: "#A2B3C9", fontSize: 10, lineHeight: 1.25, textAlign: "right" }}>
          {season}
          {month ? ` · ${month}` : ""}
        </Typography>
      </Box>
      <Box sx={{ display: "flex", flexWrap: "wrap", columnGap: 1, rowGap: 0.15, px: 1, py: 0.35 }}>
        {state.clocks.map((clock) => (
          <Typography key={clock.zone} sx={{ color: "#E9F0FA", fontSize: 11, lineHeight: 1.3 }}>
            <Box component="span" sx={{ color: "#A2B3C9" }}>
              {clock.zone}{" "}
            </Box>
            {clock.time}
          </Typography>
        ))}
      </Box>
      <Typography sx={{ px: 1, pb: 0.25, color: "#E9F0FA", fontSize: 10, lineHeight: 1.2 }}>{week}</Typography>
      <Windows title="Kill zones" rows={state.killzones} />
      <Windows title="Macros" rows={state.macros} />
      {power ? (
        <Typography sx={{ px: 1, py: 0.35, color: "#A2B3C9", fontSize: 10, lineHeight: 1.2 }}>Power of 3 · {power}</Typography>
      ) : null}
    </Box>
  );
}

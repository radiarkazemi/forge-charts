import { useSyncExternalStore, type ReactElement } from "react";
import { Box, Typography } from "@mui/material";
import {
  getFractalTimeDashboard,
  subscribeFractalTimeDashboard,
  type FractalTimeDashboardRow,
  type FractalTimeDashboardState,
} from "./runtime";

const TONE: Record<FractalTimeDashboardRow["tone"], string> = {
  good: "#49DBC2",
  warn: "#F1BD75",
  muted: "#A2B3C9",
  info: "#88B5FF",
};

function useDash(): FractalTimeDashboardState | null {
  return useSyncExternalStore(subscribeFractalTimeDashboard, getFractalTimeDashboard, () => null);
}

export function FractalTimeDashboard(): ReactElement | null {
  const state = useDash();
  if (!state) return null;

  return (
    <Box
      data-testid="fractal-time-dashboard"
      sx={{
        position: "absolute",
        zIndex: 4,
        top: 48,
        left: 12,
        minWidth: 300,
        maxWidth: "min(460px, calc(100% - 24px))",
        bgcolor: "#121D2C",
        border: "1px solid #34445C",
        borderRadius: 0.5,
        overflow: "hidden",
        pointerEvents: "none",
        fontFamily: "Outfit, Vazirmatn, sans-serif",
        boxShadow: "0 4px 18px rgba(0,0,0,0.45)",
      }}
    >
      <Box sx={{ display: "flex", justifyContent: "space-between", gap: 1.5, px: 1.25, py: 0.6, borderBottom: "1px solid #34445C" }}>
        <Typography sx={{ color: state.aligned ? "#49DBC2" : "#88B5FF", fontSize: 12, fontWeight: 700 }}>{state.title}</Typography>
        <Typography sx={{ color: "#E9F0FA", fontSize: 11 }}>{state.subtitle}</Typography>
      </Box>
      <Box
        component="table"
        sx={{
          width: "100%",
          borderCollapse: "collapse",
          "& td": { px: 1, py: 0.35, fontSize: 11, color: "#E9F0FA", whiteSpace: "nowrap" },
          "& tr:nth-of-type(even)": { bgcolor: "#192639" },
          "& td:first-of-type": { color: "#A2B3C9" },
          "& td:last-of-type": { textAlign: "right" },
        }}
      >
        <tbody>
          {state.rows.map((row) => (
            <tr key={row.layer}>
              <td>{row.layer}</td>
              <td style={{ whiteSpace: "normal" }}>{row.current}</td>
              <td style={{ color: TONE[row.tone] }}>{row.status}</td>
            </tr>
          ))}
        </tbody>
      </Box>
    </Box>
  );
}

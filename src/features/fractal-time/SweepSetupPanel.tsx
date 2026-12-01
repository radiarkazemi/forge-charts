import { useSyncExternalStore, type ReactElement } from "react";
import { Box, Typography } from "@mui/material";
import { getSweepPanel, subscribeSweepPanel, type SweepPanelRow } from "./sweep-runtime";

const TONE: Record<SweepPanelRow["tone"], string> = {
  good: "#3DCC8C",
  bad: "#E06C75",
  warn: "#F1BD75",
  muted: "#A2B3C9",
  info: "#88B5FF",
};

export function SweepSetupPanel(): ReactElement | null {
  const state = useSyncExternalStore(subscribeSweepPanel, getSweepPanel, () => null);
  if (!state) return null;
  const accent = state.stage === "open" ? "#88B5FF" : state.side === 1 ? "#3DCC8C" : state.side === -1 ? "#E06C75" : "#A2B3C9";

  return (
    <Box
      data-testid="sweep-setup-panel"
      sx={{
        position: "absolute",
        zIndex: 4,
        bottom: 40,
        left: 12,
        width: 340,
        maxWidth: "calc(100% - 96px)",
        bgcolor: "#121D2C",
        border: "1px solid #34445C",
        borderTop: `2px solid ${accent}`,
        borderRadius: 0.5,
        overflow: "hidden",
        pointerEvents: "none",
        fontFamily: "Outfit, Vazirmatn, sans-serif",
        boxShadow: "0 4px 18px rgba(0,0,0,0.45)",
      }}
    >
      <Box sx={{ px: 1.25, py: 0.6, borderBottom: "1px solid #34445C" }}>
        <Typography sx={{ color: accent, fontSize: 12, fontWeight: 700 }}>{state.title}</Typography>
        <Typography sx={{ color: "#E9F0FA", fontSize: 11 }}>{state.subtitle}</Typography>
      </Box>
      <Box
        component="table"
        sx={{
          width: "100%",
          borderCollapse: "collapse",
          "& td": { px: 1, py: 0.35, fontSize: 11, verticalAlign: "top" },
          "& tr:nth-of-type(even)": { bgcolor: "#192639" },
          "& td:first-of-type": { color: "#A2B3C9", whiteSpace: "nowrap" },
        }}
      >
        <tbody>
          {state.rows.map((row) => (
            <tr key={row.label}>
              <td>{row.label}</td>
              <td style={{ color: TONE[row.tone] }}>{row.value}</td>
            </tr>
          ))}
        </tbody>
      </Box>
    </Box>
  );
}

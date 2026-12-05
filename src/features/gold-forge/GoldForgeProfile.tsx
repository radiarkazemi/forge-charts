/**
 * Gold Forge table.
 * Market Profile follows the chart timeframe's last real BOS / MSS.
 * Delivery follows the latest CISD. Time, alignment, and the signal follow
 * the Gold Forge time and signal modules.
 */

import { useSyncExternalStore, type ReactElement } from "react";
import { Box } from "@mui/material";
import { getGoldFlow, subscribeGoldFlow, type GoldFlowState } from "./arrays";
import { getGoldHud, subscribeGoldHud, type GoldHudState } from "./hud";
import type { HudTone } from "./time";
import { getGoldProfile, subscribeGoldProfile, type GoldProfileState } from "./structure";

const BULL = "#089981";
const BEAR = "#F23645";
const MUTED = "#808080";
const TONE: Record<HudTone, string> = {
  bull: BULL,
  bear: BEAR,
  info: "#D1D4DC",
  warn: "#F1BD75",
  muted: MUTED,
};

function useProfile(): GoldProfileState | null {
  return useSyncExternalStore(subscribeGoldProfile, getGoldProfile, () => null);
}

function useFlow(): GoldFlowState | null {
  return useSyncExternalStore(subscribeGoldFlow, getGoldFlow, () => null);
}

function useHud(): GoldHudState | null {
  return useSyncExternalStore(subscribeGoldHud, getGoldHud, () => null);
}

function Row({ name, value, tone }: { name: string; value: string; tone: string }): ReactElement {
  return (
    <tr>
      <Box component="td" sx={{ color: MUTED, fontWeight: 500 }}>
        {name}
      </Box>
      <Box component="td" sx={{ color: tone, fontWeight: 700, textAlign: "right" }}>
        {value}
      </Box>
    </tr>
  );
}

export function GoldForgeProfile(): ReactElement | null {
  const state = useProfile();
  const flow = useFlow();
  const hud = useHud();
  if (!state) return null;

  return (
    <Box
      data-testid="gold-forge-profile"
      data-profile={state.profile}
      data-interval={state.interval}
      sx={{
        position: "absolute",
        zIndex: 6,
        top: 50,
        right: 72,
        pointerEvents: "none",
        bgcolor: "rgba(18, 18, 18, 0.94)",
        border: "1px solid #2E2E2E",
        borderRadius: 0.5,
        boxShadow: "0 4px 18px rgba(0,0,0,0.45)",
        overflow: "hidden",
        fontFamily: "Outfit, Vazirmatn, sans-serif",
      }}
    >
      <Box
        component="table"
        sx={{
          borderCollapse: "collapse",
          "& td": {
            px: 1,
            py: 0.45,
            fontSize: 12,
            whiteSpace: "nowrap",
            lineHeight: 1.2,
          },
        }}
      >
        <tbody>
          <Row name="Market Profile" value={state.profile} tone={state.profile === "Bullish" ? BULL : BEAR} />
          {flow?.delivery ? (
            <Row
              name="Delivery"
              value={`${flow.delivery.dir === 1 ? "Bullish" : "Bearish"} · CISD ${flow.delivery.price.toFixed(2)}`}
              tone={flow.delivery.dir === 1 ? BULL : BEAR}
            />
          ) : null}
          {hud?.rows.map((row) => <Row key={row.name} name={row.name} value={row.value} tone={TONE[row.tone]} />)}
        </tbody>
      </Box>
    </Box>
  );
}

/**
 * Gold Forge table.
 * Market Profile follows the chart timeframe's last real BOS / MSS.
 * Delivery follows the latest CISD. Order Blocks names the chains that hold
 * and the chain that broke last, which the candles alone do not show.
 */

import { useSyncExternalStore, type ReactElement } from "react";
import { Box } from "@mui/material";
import { getGoldFlow, subscribeGoldFlow, type GoldFlowState } from "./arrays";
import { getGoldProfile, subscribeGoldProfile, type GoldProfileState } from "./structure";

const BULL = "#089981";
const BEAR = "#F23645";
const MUTED = "#808080";

function useProfile(): GoldProfileState | null {
  return useSyncExternalStore(subscribeGoldProfile, getGoldProfile, () => null);
}

function useFlow(): GoldFlowState | null {
  return useSyncExternalStore(subscribeGoldFlow, getGoldFlow, () => null);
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
  if (!state) return null;
  const blocks = flow
    ? [flow.demand ? `${flow.demand} holds` : "", flow.supply ? `${flow.supply} holds` : "", flow.broken ?? ""]
      .filter(Boolean)
      .join(" · ")
    : "";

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
          {blocks ? <Row name="Order Blocks" value={blocks} tone="#D1D4DC" /> : null}
        </tbody>
      </Box>
    </Box>
  );
}

/**
 * One-row Market Profile table for Gold Forge.
 * Bullish or bearish follows the chart timeframe's last real BOS / MSS.
 */

import { useSyncExternalStore, type ReactElement } from "react";
import { Box } from "@mui/material";
import { getGoldProfile, subscribeGoldProfile, type GoldProfileState } from "./structure";

function useProfile(): GoldProfileState | null {
  return useSyncExternalStore(subscribeGoldProfile, getGoldProfile, () => null);
}

export function GoldForgeProfile(): ReactElement | null {
  const state = useProfile();
  if (!state) return null;
  const bullish = state.profile === "Bullish";
  const tone = bullish ? "#089981" : "#F23645";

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
          <tr>
            <Box component="td" sx={{ color: "#808080", fontWeight: 500 }}>
              Market Profile
            </Box>
            <Box component="td" sx={{ color: tone, fontWeight: 700, textAlign: "right" }}>
              {state.profile}
            </Box>
          </tr>
        </tbody>
      </Box>
    </Box>
  );
}

import Paper from "@mui/material/Paper";
import type { SidePanelId } from "@/application";
import { useServices } from "@/app/use-services";
import { chartSurface } from "@/features/chart/chart-surface";
import { AlertsPanel } from "@/features/alerts/AlertsPanel";
import { DataWindowPanel } from "@/features/data-window/DataWindowPanel";
import { PineEditorPanel } from "@/features/pine/PineEditorPanel";
import { WatchlistPanel } from "@/features/watchlist/WatchlistPanel";
import { useStore } from "@/shared/hooks/useStore";
import { TOKENS } from "@/shared/theme/tokens";
import { RAIL_WIDTH_COMPACT } from "./mobile-chrome";

interface SidePanelProps {
  readonly panel: SidePanelId;
  readonly onClose: () => void;
  readonly onCreateAlert: () => void;
  readonly onOpenObjectTree?: () => void;
  readonly onRunPine?: (code: string) => Promise<{ ok: boolean; message: string }>;
  /** When true, panel floats over the chart (mobile) instead of shrinking it. */
  readonly overlay?: boolean;
  /** Offset from the right edge when overlaying (matches compact rail). */
  readonly overlayRight?: number;
}

const PANEL_WIDTH = 420;

export function SidePanel({
  panel,
  onClose,
  onCreateAlert,
  onOpenObjectTree,
  onRunPine,
  overlay = false,
  overlayRight = RAIL_WIDTH_COMPACT,
}: SidePanelProps) {
  const { settings } = useServices();
  const appMode = useStore(settings.settings, (s) => s.theme);
  const paneMode = useStore(chartSurface, (s) => s.mode);
  const tokens = TOKENS[paneMode ?? appMode];
  const pine = panel === "pine";
  return (
    <Paper
      square
      elevation={overlay ? 8 : 0}
      sx={{
        width: pine
          ? "100%"
          : { xs: `min(100%, ${PANEL_WIDTH}px)`, sm: 320 },
        height: "100%",
        display: "flex",
        flexDirection: "column",
        bgcolor: tokens.background,
        color: tokens.text,
        borderLeft: pine || overlay ? 0 : 1,
        borderColor: tokens.border,
        minHeight: 0,
        flex: 1,
        ...(overlay
          ? {
              position: "absolute",
              top: 0,
              right: overlayRight,
              bottom: 0,
              zIndex: 20,
              // Mobile: full width minus the rail (desktop keeps a capped panel).
              width: `calc(100% - ${overlayRight}px)`,
              maxWidth: `calc(100% - ${overlayRight}px)`,
              boxShadow: "-8px 0 24px rgba(0,0,0,0.35)",
            }
          : {}),
      }}
    >
      {panel === "watchlist" ? <WatchlistPanel onClose={onClose} /> : null}
      {panel === "alerts" ? <AlertsPanel onClose={onClose} onCreate={onCreateAlert} /> : null}
      {panel === "data" ? <DataWindowPanel onClose={onClose} /> : null}
      {panel === "pine" ? (
        <PineEditorPanel onClose={onClose} onOpenObjectTree={onOpenObjectTree} onRun={onRunPine} />
      ) : null}
    </Paper>
  );
}

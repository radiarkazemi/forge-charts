import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import Box from "@mui/material/Box";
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
import { clampSidePanelWidth, SIDE_PANEL_DEFAULT } from "./side-panel-width";

const WIDTH_KEY = "forge.sidePanelWidth";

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

function readPreferredWidth(): number {
  try {
    const saved = Number(localStorage.getItem(WIDTH_KEY));
    return Number.isFinite(saved) && saved > 0 ? saved : SIDE_PANEL_DEFAULT;
  } catch {
    return SIDE_PANEL_DEFAULT;
  }
}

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
  const dock = !pine && !overlay;
  const [preferred, setPreferred] = useState(readPreferredWidth);
  const [viewport, setViewport] = useState(() => (typeof window === "undefined" ? 1280 : window.innerWidth));
  const preferredRef = useRef(preferred);
  preferredRef.current = preferred;
  useEffect(() => {
    const onResize = () => setViewport(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  const width = clampSidePanelWidth(preferred, viewport);

  const beginResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = width;
    const move = (ev: PointerEvent) => {
      const next = clampSidePanelWidth(startWidth + (startX - ev.clientX), window.innerWidth);
      preferredRef.current = next;
      setPreferred(next);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      try {
        localStorage.setItem(WIDTH_KEY, String(preferredRef.current));
      } catch {
        /* private mode */
      }
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  return (
    <Paper
      square
      elevation={overlay ? 8 : 0}
      sx={{
        width: dock ? width : pine ? "100%" : `calc(100% - ${overlayRight}px)`,
        height: "100%",
        display: "flex",
        flexDirection: "column",
        bgcolor: tokens.background,
        color: tokens.text,
        borderLeft: pine || overlay ? 0 : 1,
        borderColor: tokens.border,
        minHeight: 0,
        flex: dock ? "0 0 auto" : 1,
        position: dock ? "relative" : undefined,
        ...(overlay
          ? {
              position: "absolute",
              top: 0,
              right: overlayRight,
              bottom: 0,
              zIndex: 20,
              maxWidth: `calc(100% - ${overlayRight}px)`,
              boxShadow: "-8px 0 24px rgba(0,0,0,0.35)",
            }
          : {}),
      }}
    >
      {dock ? (
        <Box
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize panel"
          title="Drag to resize"
          onPointerDown={beginResize}
          sx={{
            position: "absolute",
            top: 0,
            bottom: 0,
            left: 0,
            width: 6,
            cursor: "col-resize",
            zIndex: 2,
            touchAction: "none",
            "&:hover": { bgcolor: "rgba(41,98,255,0.35)" },
          }}
        />
      ) : null}
      {panel === "watchlist" ? <WatchlistPanel onClose={onClose} /> : null}
      {panel === "alerts" ? <AlertsPanel onClose={onClose} onCreate={onCreateAlert} /> : null}
      {panel === "data" ? <DataWindowPanel onClose={onClose} /> : null}
      {panel === "pine" ? (
        <PineEditorPanel onClose={onClose} onOpenObjectTree={onOpenObjectTree} onRun={onRunPine} />
      ) : null}
    </Paper>
  );
}

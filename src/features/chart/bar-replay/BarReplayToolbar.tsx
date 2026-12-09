import Box from "@mui/material/Box";
import ButtonBase from "@mui/material/ButtonBase";
import Checkbox from "@mui/material/Checkbox";
import ListItemIcon from "@mui/material/ListItemIcon";
import ListItemText from "@mui/material/ListItemText";
import Menu from "@mui/material/Menu";
import MenuItem from "@mui/material/MenuItem";
import Typography from "@mui/material/Typography";
import { useState, type MouseEvent } from "react";
import { useServices } from "@/app/use-services";
import { isDevSite } from "@/dev-site";
import { chartSurface } from "@/features/chart/chart-surface";
import { MOBILE_BOTTOM_BAR_HEIGHT } from "@/features/layout/mobile-chrome";
import { useStore } from "@/shared/hooks/useStore";
import { TOKENS } from "@/shared/theme/tokens";
import type { BarReplayController, BarReplaySpeed } from "./bar-replay-controller";

interface BarReplayToolbarProps {
  readonly controller: BarReplayController;
  /** Show even if controller.active is briefly false (React click → enter race). */
  readonly forceVisible?: boolean;
}

/** Candles (checkbox OFF) — TF duration ÷ speed. */
const FORM_SPEED_OPTIONS: readonly { value: BarReplaySpeed; label: string }[] = [
  { value: 5, label: "5x" },
  { value: 10, label: "10x" },
  { value: 15, label: "15x" },
  { value: 20, label: "20x" },
];

/** Bar (checkbox ON / 1 bar) — ×N ≈ N closed bars / second. */
const CANDLE_SPEED_OPTIONS: readonly { value: BarReplaySpeed; label: string }[] = [
  { value: 2, label: "2x" },
  { value: 3, label: "3x" },
  { value: 4, label: "4x" },
  { value: 5, label: "5x" },
];

function replayChrome(mode: "dark" | "light") {
  const tokens = TOKENS[mode];
  const hover = mode === "dark" ? "rgba(255,255,255,0.06)" : "rgba(19,23,34,0.06)";
  return {
    tokens,
    menuPaper: {
      bgcolor: tokens.surface,
      border: `1px solid ${tokens.border}`,
      color: tokens.text,
      mt: 0.5,
    },
    iconBtn: {
      width: 28,
      height: 28,
      minWidth: 28,
      borderRadius: "4px",
      color: tokens.textMuted,
      transition: "background .12s ease, color .12s ease",
      "&:hover": { bgcolor: hover, color: tokens.text },
      "&.Mui-disabled": { opacity: 0.28 },
      "&:focus-visible": { outline: `2px solid ${tokens.accent}`, outlineOffset: 1 },
    },
    hover,
  };
}

/**
 * TradingView Bar Replay navbar — full-width bottom strip, controls right-aligned:
 * [Select bar ▾] | ▶  ▶|  ☑ 5x  5m | ▶||  ✕
 */
export function BarReplayToolbar({ controller, forceVisible = false }: BarReplayToolbarProps) {
  const { settings } = useServices();
  const appMode = useStore(settings.settings, (s) => s.theme);
  const paneMode = useStore(chartSurface, (s) => s.mode);
  const mode = paneMode ?? appMode;
  const chrome = replayChrome(mode);
  const snap = useStore(controller.state);
  const [speedAnchor, setSpeedAnchor] = useState<null | HTMLElement>(null);
  const [selectAnchor, setSelectAnchor] = useState<null | HTMLElement>(null);

  if (!snap.active && !forceVisible) return null;

  const playing = snap.phase === "playing";
  const candleByCandle = snap.candleByCandle;
  const canStep = snap.cursorIndex >= 0 && snap.cursorIndex < snap.bufferLength - 1;
  const canStepBack = snap.cursorIndex > 0 || snap.formProgress > 0 || playing;
  const devReplay = isDevSite();
  const resolutionLabel = controller.resolutionLabel();
  const speedOptions = candleByCandle ? CANDLE_SPEED_OPTIONS : FORM_SPEED_OPTIONS;
  const speedMeta =
    speedOptions.find((s) => s.value === snap.speed) ??
    (candleByCandle ? CANDLE_SPEED_OPTIONS[0]! : FORM_SPEED_OPTIONS[0]!);
  const speedLabel = speedMeta.label;

  const openSpeed = (e: MouseEvent<HTMLElement>) => setSpeedAnchor(e.currentTarget);
  const openSelect = (e: MouseEvent<HTMLElement>) => setSelectAnchor(e.currentTarget);

  return (
    <Box
      data-testid="bar-replay-toolbar"
      sx={{
        // TradingView-style strip pinned to the bottom of the chart pane.
        position: "absolute",
        left: 0,
        right: 0,
        bottom: {
          xs: `calc(${MOBILE_BOTTOM_BAR_HEIGHT}px + env(safe-area-inset-bottom, 0px))`,
          sm: 0,
        },
        zIndex: 40,
        display: "flex",
        alignItems: "center",
        justifyContent: "flex-end",
        height: 36,
        px: 1.25,
        bgcolor: chrome.tokens.background,
        color: chrome.tokens.text,
        borderTop: `1px solid ${chrome.tokens.border}`,
        pointerEvents: "auto",
        userSelect: "none",
        whiteSpace: "nowrap",
      }}
    >
      <Box
        sx={{
          display: "flex",
          alignItems: "center",
          gap: 0.25,
          maxWidth: "100%",
        }}
      >
        {/* Select bar — primary click selects; chevron opens jump menu */}
        <Box
          sx={{
            display: "flex",
            alignItems: "stretch",
            height: 28,
            borderRadius: "6px",
            overflow: "hidden",
            bgcolor: snap.selecting ? "rgba(41,98,255,0.16)" : chrome.tokens.surfaceRaised,
          }}
        >
          <ButtonBase
            onClick={() => void controller.selectBar()}
            title="Select bar"
            aria-label="Select bar"
            sx={{
              height: 28,
              px: 1,
              gap: 0.65,
              color: snap.selecting ? chrome.tokens.accent : chrome.tokens.text,
              fontSize: 13,
              fontWeight: 500,
              letterSpacing: 0.1,
              "&:hover": { bgcolor: chrome.hover, color: chrome.tokens.text },
            }}
          >
            <SelectBarIcon />
            <Box component="span" sx={{ display: { xs: "none", sm: "inline" }, lineHeight: 1 }}>
              Select bar
            </Box>
          </ButtonBase>
          <ButtonBase
            onClick={openSelect}
            title="More replay options"
            aria-label="More replay options"
            aria-haspopup="menu"
            sx={{
              width: 22,
              height: 28,
              color: snap.selecting ? chrome.tokens.accent : chrome.tokens.textMuted,
              borderLeft: `1px solid ${chrome.tokens.border}`,
              "&:hover": { bgcolor: chrome.hover, color: chrome.tokens.text },
            }}
          >
            <ChevronIcon />
          </ButtonBase>
        </Box>
        <Menu
          anchorEl={selectAnchor}
          open={Boolean(selectAnchor)}
          onClose={() => setSelectAnchor(null)}
          anchorOrigin={{ vertical: "bottom", horizontal: "left" }}
          transformOrigin={{ vertical: "top", horizontal: "left" }}
          slotProps={{ paper: { sx: { ...chrome.menuPaper, minWidth: 220 } } }}
        >
          <MenuItem
            onClick={() => {
              setSelectAnchor(null);
              void controller.selectBar();
            }}
          >
            Select bar
          </MenuItem>
          {devReplay ? (
            <MenuItem
              disabled={!canStepBack}
              onClick={() => {
                setSelectAnchor(null);
                void controller.stepBackward();
              }}
            >
              Step back one bar
            </MenuItem>
          ) : null}
          <MenuItem
            disabled={snap.startIndex < 0}
            onClick={() => {
              setSelectAnchor(null);
              void controller.jumpToStart();
            }}
          >
            Jump to start
          </MenuItem>
          <MenuItem
            onClick={() => {
              setSelectAnchor(null);
              void controller.jumpToRealtime();
            }}
          >
            Jump to realtime
          </MenuItem>
          <MenuItem
            onClick={() => {
              controller.setCandleByCandle(!candleByCandle);
            }}
            title="1-bar play: one closed bar per step; speed ×2–×5"
          >
            <ListItemIcon sx={{ minWidth: 34 }}>
              <Checkbox
                edge="start"
                checked={candleByCandle}
                tabIndex={-1}
                disableRipple
                size="small"
                sx={{
                  p: 0,
                  color: chrome.tokens.textMuted,
                  "&.Mui-checked": { color: chrome.tokens.accent },
                }}
              />
            </ListItemIcon>
            <ListItemText
              primary="Candle by candle"
              secondary={
                candleByCandle
                  ? "Bar · ×2 / ×3 / ×4 / ×5"
                  : "Candles · ×5 / ×10 / ×15 / ×20"
              }
              slotProps={{
                primary: { sx: { fontSize: 13, fontWeight: 500 } },
                secondary: { sx: { fontSize: 11, color: chrome.tokens.textMuted } },
              }}
            />
          </MenuItem>
        </Menu>

        <Rule color={chrome.tokens.border} />

        {/* Play / Pause */}
        <ButtonBase
          sx={{
            ...chrome.iconBtn,
            color: playing ? chrome.tokens.accent : chrome.tokens.textMuted,
          }}
          title={playing ? "Pause" : "Play"}
          aria-label={playing ? "Pause" : "Play"}
          disabled={snap.cursorIndex < 0}
          onClick={() => void controller.play()}
        >
          {playing ? <PauseIcon /> : <PlayIcon />}
        </ButtonBase>

        {devReplay ? (
          <ButtonBase
            sx={chrome.iconBtn}
            title="Back one bar"
            aria-label="Back one bar"
            disabled={!canStepBack}
            onClick={() => void controller.stepBackward()}
          >
            <StepBackIcon />
          </ButtonBase>
        ) : null}

        {/* Step forward */}
        <ButtonBase
          sx={chrome.iconBtn}
          title="Forward one bar"
          aria-label="Forward one bar"
          disabled={!canStep && snap.formProgress <= 0}
          onClick={() => void controller.stepForward()}
        >
          <StepIcon />
        </ButtonBase>

        {/* Candle-by-candle toggle (tick box on the strip) */}
        <ButtonBase
          sx={{
            ...chrome.iconBtn,
            width: "auto",
            minWidth: 28,
            px: 0.5,
            gap: 0.25,
            color: candleByCandle ? chrome.tokens.accent : chrome.tokens.textMuted,
            bgcolor: candleByCandle ? "rgba(41,98,255,0.14)" : "transparent",
          }}
          title={
            candleByCandle
              ? "Bar ON — one closed bar per step (×2–×5)"
              : "Candles — each candle forms over TF duration (×5–×20)"
          }
          aria-label="Candle by candle play"
          aria-pressed={candleByCandle}
          onClick={() => controller.setCandleByCandle(!candleByCandle)}
        >
          <Checkbox
            checked={candleByCandle}
            tabIndex={-1}
            disableRipple
            size="small"
            sx={{
              p: 0,
              color: "inherit",
              "&.Mui-checked": { color: chrome.tokens.accent },
              "& .MuiSvgIcon-root": { fontSize: 16 },
            }}
          />
          <Box
            component="span"
            sx={{
              display: { xs: "none", sm: "inline" },
              fontSize: 12,
              fontWeight: 600,
              lineHeight: 1,
              pr: 0.25,
            }}
          >
            1 bar
          </Box>
        </ButtonBase>

        {/* Speed */}
        <ButtonBase
          sx={{
            ...chrome.iconBtn,
            width: "auto",
            minWidth: 28,
            px: 0.65,
            fontSize: 13,
            fontWeight: 500,
            color: chrome.tokens.text,
          }}
          title={
            candleByCandle
              ? "Bar speed (×2 / ×3 / ×4 / ×5)"
              : "Candle speed (×5 / ×10 / ×15 / ×20)"
          }
          aria-label="Replay speed"
          aria-haspopup="menu"
          onClick={openSpeed}
        >
          {speedLabel}
        </ButtonBase>
        <Menu
          anchorEl={speedAnchor}
          open={Boolean(speedAnchor)}
          onClose={() => setSpeedAnchor(null)}
          anchorOrigin={{ vertical: "bottom", horizontal: "center" }}
          transformOrigin={{ vertical: "top", horizontal: "center" }}
          slotProps={{ paper: { sx: { ...chrome.menuPaper, minWidth: 96 } } }}
        >
          {speedOptions.map((s) => (
            <MenuItem
              key={s.value}
              selected={s.value === snap.speed}
              onClick={() => {
                controller.setSpeed(s.value);
                setSpeedAnchor(null);
              }}
              sx={{ "&.Mui-selected": { bgcolor: "rgba(41,98,255,0.18)" } }}
            >
              <Typography component="span" sx={{ fontWeight: 600, fontSize: 13 }}>
                {s.label}
              </Typography>
            </MenuItem>
          ))}
        </Menu>

        {/* Timeframe */}
        <Box
          component="span"
          title="Chart interval"
          sx={{
            px: 0.65,
            fontSize: 13,
            fontWeight: 500,
            color: chrome.tokens.text,
            lineHeight: "28px",
            minWidth: 28,
            textAlign: "center",
          }}
        >
          {resolutionLabel}
        </Box>

        <Rule color={chrome.tokens.border} />

        {/* Jump to realtime */}
        <ButtonBase
          sx={chrome.iconBtn}
          title="Jump to realtime"
          aria-label="Jump to realtime"
          onClick={() => void controller.jumpToRealtime()}
        >
          <JumpRealtimeIcon />
        </ButtonBase>

        {/* Close */}
        <ButtonBase
          sx={chrome.iconBtn}
          title="Exit Bar Replay"
          aria-label="Exit Bar Replay"
          onClick={() => void controller.exit()}
        >
          <CloseIcon />
        </ButtonBase>
      </Box>
    </Box>
  );
}

function Rule({ color }: { readonly color: string }) {
  return (
    <Box
      sx={{
        width: "1px",
        height: 18,
        bgcolor: color,
        mx: 0.55,
        flexShrink: 0,
      }}
    />
  );
}

/** Vertical bar with arrow pointing left into it (TV “Select bar”). */
function SelectBarIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 18 18" fill="none" aria-hidden>
      <path d="M12.5 3.5v11" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      <path
        d="M10 9H4.5M6.2 6.6L3.6 9l2.6 2.4"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function ChevronIcon() {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
      <path
        d="M2.2 3.6L5 6.4L7.8 3.6"
        stroke="currentColor"
        strokeWidth="1.35"
        fill="none"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function PlayIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 18 18" fill="none" aria-hidden>
      <path
        d="M6 4.2v9.6l8-4.8-8-4.8z"
        stroke="currentColor"
        strokeWidth="1.45"
        strokeLinejoin="round"
        fill="none"
      />
    </svg>
  );
}

function PauseIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 18 18" fill="currentColor" aria-hidden>
      <rect x="5" y="4" width="2.8" height="10" rx="0.6" />
      <rect x="10.2" y="4" width="2.8" height="10" rx="0.6" />
    </svg>
  );
}

function StepBackIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 18 18" fill="none" aria-hidden>
      <path d="M4.8 4.2v9.6" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" />
      <path
        d="M13.8 4.4v9.2L7.2 9l6.6-4.6z"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinejoin="round"
        fill="none"
      />
    </svg>
  );
}

function StepIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 18 18" fill="none" aria-hidden>
      <path
        d="M4.2 4.4v9.2l6.6-4.6-6.6-4.6z"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinejoin="round"
        fill="none"
      />
      <path d="M13.2 4.2v9.6" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" />
    </svg>
  );
}

/** ▶|| — jump to live / end replay (TradingView). */
function JumpRealtimeIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 18 18" fill="none" aria-hidden>
      <path
        d="M3.5 4.4v9.2l6.2-4.6-6.2-4.6z"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinejoin="round"
        fill="none"
      />
      <path d="M11.6 4.2v9.6M14.2 4.2v9.6" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" />
    </svg>
  );
}

function CloseIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 14 14" fill="none" aria-hidden>
      <path d="M3 3l8 8M11 3L3 11" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" />
    </svg>
  );
}

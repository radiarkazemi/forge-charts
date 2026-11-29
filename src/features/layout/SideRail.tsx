import type { ComponentType } from "react";
import Box from "@mui/material/Box";
import Divider from "@mui/material/Divider";
import IconButton from "@mui/material/IconButton";
import Tooltip from "@mui/material/Tooltip";
import type { SvgIconProps } from "@mui/material/SvgIcon";
import type { SidePanelId } from "@/application";
import { useServices } from "@/app/use-services";
import { chartSurface } from "@/features/chart/chart-surface";
import { useStore } from "@/shared/hooks/useStore";
import { TOKENS } from "@/shared/theme/tokens";
import {
  AlertsRailIcon,
  AppsRailIcon,
  CalendarRailIcon,
  ChatsRailIcon,
  HelpRailIcon,
  HotlistsRailIcon,
  IdeasRailIcon,
  NewsRailIcon,
  NotificationsRailIcon,
  ObjectTreeRailIcon,
  PineRailIcon,
  ScreenerRailIcon,
  WatchlistRailIcon,
} from "./rail-icons";
import { railWidth } from "./mobile-chrome";

interface SideRailProps {
  readonly active: SidePanelId | null;
  readonly onToggle: (id: SidePanelId) => void;
  readonly onOpenObjectTree: () => void;
  readonly onOpenPine: () => void;
  readonly compact?: boolean;
}

interface RailItem {
  readonly id?: SidePanelId;
  readonly label: string;
  readonly icon: ComponentType<SvgIconProps>;
  readonly action?: "objectTree" | "pine" | "external";
  readonly href?: string;
  readonly group: "top" | "mid" | "bottom";
  readonly mobile?: boolean;
}

/**
 * TradingView right widget bar order:
 * top — Watchlist, Alerts, Object tree / Data window
 * mid — Hotlists, Screener, Ideas, Calendar, News, Notifications, Chats, Products (+ Pine)
 * bottom — Help
 */
const ITEMS: readonly RailItem[] = [
  { id: "watchlist", label: "Watchlist, details, and news", icon: WatchlistRailIcon, group: "top", mobile: true },
  { id: "alerts", label: "Alerts", icon: AlertsRailIcon, group: "top", mobile: true },
  { label: "Object tree and data window", icon: ObjectTreeRailIcon, action: "objectTree", group: "top", mobile: true },
  { label: "Hotlists", icon: HotlistsRailIcon, action: "external", href: "https://forgechart.ir/", group: "mid" },
  { label: "Screener", icon: ScreenerRailIcon, action: "external", href: "https://forgechart.ir/", group: "mid" },
  { label: "Ideas", icon: IdeasRailIcon, action: "external", href: "https://forgechart.ir/", group: "mid" },
  { label: "Calendar", icon: CalendarRailIcon, action: "external", href: "https://forgechart.ir/", group: "mid" },
  { label: "News flow", icon: NewsRailIcon, action: "external", href: "https://forgechart.ir/", group: "mid" },
  { label: "Notifications", icon: NotificationsRailIcon, action: "external", href: "https://forgechart.ir/", group: "mid" },
  { label: "Chats", icon: ChatsRailIcon, action: "external", href: "https://forgechart.ir/", group: "mid" },
  { label: "Pine Editor", icon: PineRailIcon, action: "pine", group: "mid", mobile: true },
  { label: "Products", icon: AppsRailIcon, action: "external", href: "https://forgechart.ir/", group: "mid" },
  {
    label: "Help Center",
    icon: HelpRailIcon,
    action: "external",
    href: "https://forgechart.ir/",
    group: "bottom",
    mobile: true,
  },
];

/** Right icon rail. Colors follow the chart theme (same pane background). */
export function SideRail({ active, onToggle, onOpenObjectTree, onOpenPine, compact = false }: SideRailProps) {
  const { settings } = useServices();
  const appMode = useStore(settings.settings, (s) => s.theme);
  const paneMode = useStore(chartSurface, (s) => s.mode);
  const mode = paneMode ?? appMode;
  const tokens = TOKENS[mode];
  const idle = tokens.text;
  const activeColor = tokens.accent;
  const hoverBg = mode === "dark" ? "rgba(209, 212, 220, 0.08)" : "rgba(19, 23, 34, 0.06)";
  const activeBg = "rgba(41, 98, 255, 0.12)";
  const visible = compact ? ITEMS.filter((item) => item.mobile) : ITEMS;
  const top = visible.filter((i) => i.group === "top");
  const mid = visible.filter((i) => i.group === "mid");
  const bottom = visible.filter((i) => i.group === "bottom");

  const renderButton = (item: RailItem) => {
    const Icon = item.icon;
    const pressed =
      (item.id != null && active === item.id) || (item.action === "pine" && active === "pine");
    const onClick = () => {
      if (item.id) onToggle(item.id);
      else if (item.action === "objectTree") onOpenObjectTree();
      else if (item.action === "pine") onOpenPine();
      else if (item.href) window.open(item.href, "_blank", "noopener");
    };
    return (
      <Tooltip
        key={`${item.group}-${item.label}`}
        title={item.label}
        placement="left"
        disableHoverListener={compact}
        disableFocusListener={compact}
        disableTouchListener
      >
        <IconButton
          size="small"
          aria-label={item.label}
          aria-pressed={pressed}
          onClick={onClick}
          disableRipple
          sx={{
            position: "relative",
            width: compact ? 36 : 40,
            height: compact ? 36 : 40,
            color: pressed ? activeColor : idle,
            bgcolor: pressed ? activeBg : "transparent",
            borderRadius: "4px",
            "&:hover": {
              bgcolor: pressed ? activeBg : hoverBg,
              color: pressed ? activeColor : tokens.text,
            },
            // TV active indicator: thin blue bar on the left edge of the rail button
            "&::before": pressed
              ? {
                  content: '""',
                  position: "absolute",
                  left: -6,
                  top: 8,
                  bottom: 8,
                  width: 2,
                  borderRadius: 1,
                  bgcolor: activeColor,
                }
              : undefined,
          }}
        >
          <Icon sx={{ fontSize: compact ? 26 : 32, color: "inherit" }} />
        </IconButton>
      </Tooltip>
    );
  };

  return (
    <Box
      component="nav"
      aria-label="Side panels"
      sx={{
        width: railWidth(compact),
        height: "100%",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        gap: compact ? 0.2 : 0.35,
        py: compact ? 0.75 : 1.25,
        px: 0.5,
        pb: compact ? "calc(8px + env(safe-area-inset-bottom, 0px))" : 1.25,
        bgcolor: tokens.background,
        color: tokens.text,
        borderLeft: `1px solid ${tokens.border}`,
        flexShrink: 0,
        zIndex: 21,
      }}
    >
      {top.map(renderButton)}
      {mid.length > 0 ? (
        <>
          <Box sx={{ flex: 1, minHeight: compact ? 12 : 32 }} />
          {mid.map(renderButton)}
        </>
      ) : (
        <Box sx={{ flex: 1 }} />
      )}
      <Divider flexItem sx={{ my: 0.75, borderColor: tokens.border, width: "48%" }} />
      {bottom.map(renderButton)}
    </Box>
  );
}

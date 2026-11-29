import SvgIcon from "@mui/material/SvgIcon";
import type { SvgIconProps } from "@mui/material/SvgIcon";

/**
 * Right-rail glyphs from the Forge toolbar set (34×34, currentColor).
 * https://forge-toolbar-icons.radiar.chatgpt.site
 */

const stroke = {
  fill: "none" as const,
  stroke: "currentColor",
  strokeWidth: 1,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
};

function RailIcon({ children, ...props }: SvgIconProps) {
  return (
    <SvgIcon {...props} viewBox="0 0 34 34" inheritViewBox>
      {children}
    </SvgIcon>
  );
}

export function WatchlistRailIcon(props: SvgIconProps) {
  return (
    <RailIcon {...props}>
      <path {...stroke} d="M7.5 6.5h19v22L17 24.4l-9.5 4.1zM11.5 11.5h11m-11 6h11" />
    </RailIcon>
  );
}

export function AlertsRailIcon(props: SvgIconProps) {
  return (
    <RailIcon {...props}>
      <circle {...stroke} cx="17" cy="18" r="10.75" />
      <path {...stroke} d="m4.5 11 5-5m15 0 5 5M17.5 12.5v7h-5" />
    </RailIcon>
  );
}

export function ObjectTreeRailIcon(props: SvgIconProps) {
  return (
    <RailIcon {...props}>
      <path {...stroke} d="m5.75 14.5 11.25-6.5 11.25 6.5L17 21zm0 6L17 27l11.25-6.5" />
    </RailIcon>
  );
}

/** Four-point sparkle — Hotlists. */
export function HotlistsRailIcon(props: SvgIconProps) {
  return (
    <RailIcon {...props}>
      <path
        {...stroke}
        d="M17 5.5c1.4 7.1 4.4 10.1 11.5 11.5-7.1 1.4-10.1 4.4-11.5 11.5C15.6 21.4 12.6 18.4 5.5 17 12.6 15.6 15.6 12.6 17 5.5z"
      />
    </RailIcon>
  );
}

/** Radar — Screener. */
export function ScreenerRailIcon(props: SvgIconProps) {
  return (
    <RailIcon {...props}>
      <circle {...stroke} cx="17" cy="17" r="13.5" />
      <circle {...stroke} cx="17" cy="17" r="7.75" />
      <path {...stroke} d="m17 17 9.4-9.6" />
      <circle cx="17" cy="17" r="1.75" fill="currentColor" stroke="none" />
    </RailIcon>
  );
}

/** Mountain peaks — Ideas. */
export function IdeasRailIcon(props: SvgIconProps) {
  return (
    <RailIcon {...props}>
      <path {...stroke} d="m7.25 18.15 9.75-11.85 9.5 11.15-5.95 4-6.2-5.45zm1.6 3.95-4.35 6.1h25l-4.4-6.1" />
    </RailIcon>
  );
}

/** Mountain with a radar — Pine. */
export function PineRailIcon(props: SvgIconProps) {
  return (
    <RailIcon {...props}>
      <g transform="translate(0 3.65)">
        <path {...stroke} d="M19.8 15.6 14.6 11l-7 3L17 2.7l9.8 11.2m-17.9 3.5-4.4 6.1h11.9" />
        <circle {...stroke} cx="23.4" cy="20.8" r="6.2" />
        <circle {...stroke} cx="23.4" cy="20.8" r="3.25" />
        <path {...stroke} d="m23.4 20.8 4.3-4.5" />
        <circle cx="23.4" cy="20.8" r=".85" fill="currentColor" stroke="none" />
      </g>
    </RailIcon>
  );
}

export function CalendarRailIcon(props: SvgIconProps) {
  return (
    <RailIcon {...props}>
      <path {...stroke} d="M9.5 8H8a2.5 2.5 0 0 0-2.5 2.5v16A2.5 2.5 0 0 0 8 29h18a2.5 2.5 0 0 0 2.5-2.5v-16A2.5 2.5 0 0 0 26 8h-1.5m-12 0h9m-16 7h23" />
      <rect {...stroke} x="9.5" y="6" width="3" height="5" rx=".6" />
      <rect {...stroke} x="21.5" y="6" width="3" height="5" rx=".6" />
    </RailIcon>
  );
}

export function NewsRailIcon(props: SvgIconProps) {
  return (
    <RailIcon {...props}>
      <circle {...stroke} cx="8" cy="25.5" r="1.5" />
      <path {...stroke} d="M6.5 18a9.5 9.5 0 0 1 9.5 9.5M6.5 12a15.5 15.5 0 0 1 15.5 15.5M6.5 6a21.5 21.5 0 0 1 21.5 21.5" />
    </RailIcon>
  );
}

export function NotificationsRailIcon(props: SvgIconProps) {
  return (
    <RailIcon {...props}>
      <path {...stroke} d="M17 5.25a8.5 8.5 0 0 1 8.5 8.5v4.1c0 2.2 3 3 3 5.25a2.35 2.35 0 0 1-2.35 2.35H7.85A2.35 2.35 0 0 1 5.5 23.1c0-2.25 3-3.05 3-5.25v-4.1A8.5 8.5 0 0 1 17 5.25zm-3.75 20.2a3.75 3.75 0 0 0 7.5 0" />
    </RailIcon>
  );
}

export function ChatsRailIcon(props: SvgIconProps) {
  return (
    <RailIcon {...props}>
      <path {...stroke} d="M9 7h12.5a2.5 2.5 0 0 1 2.5 2.5v8a2.5 2.5 0 0 1-2.5 2.5H10.4l-3.9 3.55V9.5A2.5 2.5 0 0 1 9 7zm15 6h1.5a2 2 0 0 1 2 2v12.5L23.65 24H14a2 2 0 0 1-2-2v-2" />
    </RailIcon>
  );
}

/** Products: disc with a 3×3 grid cut out so the rail color shows through. */
export function AppsRailIcon(props: SvgIconProps) {
  return (
    <RailIcon {...props}>
      <path
        fill="currentColor"
        fillRule="evenodd"
        d="M17 .25a16.75 16.75 0 1 1 0 33.5 16.75 16.75 0 1 1 0-33.5z M8.75 8h2.5q.75 0 .75 .75v2.5q0 .75-.75 .75h-2.5q-.75 0-.75-.75v-2.5q0-.75 .75-.75z M15.75 8h2.5q.75 0 .75 .75v2.5q0 .75-.75 .75h-2.5q-.75 0-.75-.75v-2.5q0-.75 .75-.75z M22.75 8h2.5q.75 0 .75 .75v2.5q0 .75-.75 .75h-2.5q-.75 0-.75-.75v-2.5q0-.75 .75-.75z M8.75 15h2.5q.75 0 .75 .75v2.5q0 .75-.75 .75h-2.5q-.75 0-.75-.75v-2.5q0-.75 .75-.75z M15.75 15h2.5q.75 0 .75 .75v2.5q0 .75-.75 .75h-2.5q-.75 0-.75-.75v-2.5q0-.75 .75-.75z M22.75 15h2.5q.75 0 .75 .75v2.5q0 .75-.75 .75h-2.5q-.75 0-.75-.75v-2.5q0-.75 .75-.75z M8.75 22h2.5q.75 0 .75 .75v2.5q0 .75-.75 .75h-2.5q-.75 0-.75-.75v-2.5q0-.75 .75-.75z M15.75 22h2.5q.75 0 .75 .75v2.5q0 .75-.75 .75h-2.5q-.75 0-.75-.75v-2.5q0-.75 .75-.75z M22.75 22h2.5q.75 0 .75 .75v2.5q0 .75-.75 .75h-2.5q-.75 0-.75-.75v-2.5q0-.75 .75-.75z"
      />
    </RailIcon>
  );
}

export function HelpRailIcon(props: SvgIconProps) {
  return (
    <RailIcon {...props}>
      <circle {...stroke} cx="17" cy="17" r="13.5" />
      <path {...stroke} d="M12.4 13a4.6 4.6 0 1 1 7.3 3.75c-1.65 1.16-2.7 2.08-2.7 3.75" />
      <circle cx="17" cy="23.8" r="1.35" fill="currentColor" stroke="none" />
    </RailIcon>
  );
}

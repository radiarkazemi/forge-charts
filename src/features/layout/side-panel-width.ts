/** TradingView's right widget sits in a narrow column and can be dragged wider. */
export const SIDE_PANEL_DEFAULT = 360;
export const SIDE_PANEL_MIN = 248;
export const SIDE_PANEL_MAX = 520;

/** Keep the dock inside the window so a wide screen cannot leave a fixed slab. */
export function clampSidePanelWidth(width: number, viewport: number): number {
  const view = Number.isFinite(viewport) && viewport > 0 ? viewport : 1280;
  const cap = Math.max(SIDE_PANEL_MIN, Math.min(SIDE_PANEL_MAX, Math.floor(view * 0.42)));
  const preferred = Number.isFinite(width) ? width : SIDE_PANEL_DEFAULT;
  return Math.min(cap, Math.max(SIDE_PANEL_MIN, Math.round(preferred)));
}

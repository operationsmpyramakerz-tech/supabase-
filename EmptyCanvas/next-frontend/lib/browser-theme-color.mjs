import { OPERATIONS_ORDER_PAGES } from "./operations-order-pages.mjs";

export const browserThemeColors = Object.freeze({
  dark: "#080b11",
  light: "#ffffff",
  events: "#eff0f2",
});
export const eventsBrowserThemePaths = Object.freeze(["/events-calendar", "/next/events-calendar"]);

// Exact workspace paths only. Other Operations routes (e.g. purchasing) keep
// the default color even though they share an Operations navigation entry.
export const grayBrowserThemePaths = Object.freeze([
  ...eventsBrowserThemePaths, "/operations-orders", "/next/operations-orders",
  ...OPERATIONS_ORDER_PAGES.flatMap(({ route }) => [route, route.slice("/next".length)]),
]);

export function browserThemeColor(pathname, theme) {
  if (theme === "dark") return browserThemeColors.dark;
  const path = (pathname || "").replace(/\/+$/, "");
  return grayBrowserThemePaths.includes(path) ? browserThemeColors.events : browserThemeColors.light;
}

export function syncBrowserThemeColor(pathname, root = document.documentElement) {
  const meta = root.ownerDocument.getElementById("ops-theme-color");
  const color = browserThemeColor(pathname, root.dataset.theme);
  if (meta && meta.content !== color) meta.content = color;
}

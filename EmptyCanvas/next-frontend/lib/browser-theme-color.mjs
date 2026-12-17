export const browserThemeColors = Object.freeze({
  dark: "#080b11",
  light: "#ffffff",
  events: "#eff0f2",
});
export const eventsBrowserThemePaths = Object.freeze(["/events-calendar", "/next/events-calendar"]);

export function browserThemeColor(pathname, theme) {
  if (theme === "dark") return browserThemeColors.dark;
  const path = (pathname || "").replace(/\/+$/, "");
  return eventsBrowserThemePaths.includes(path) ? browserThemeColors.events : browserThemeColors.light;
}

export function syncBrowserThemeColor(pathname, root = document.documentElement) {
  const meta = root.ownerDocument.getElementById("ops-theme-color");
  const color = browserThemeColor(pathname, root.dataset.theme);
  if (meta && meta.content !== color) meta.content = color;
}

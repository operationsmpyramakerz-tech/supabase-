export const browserThemeColors = Object.freeze({
  dark: "#080b11",
  light: "#ffffff",
  workspace: "#eff0f2",
});

// Internal ERP page families. Keep public event signup, labels, sign-in,
// and other standalone pages on their existing browser chrome colors.
// The same pattern drives the bootstrap and client-side route changes.
export const workspaceThemePath = /^\/(?:next\/)?(?:(?:home|orders|orders-review|operations-orders|accounts-orders|warehouse-orders|maintenance-orders|procurement-orders|stocktaking|products|kits|proposals|projects-preparing|expenses|kpis|users-center|history|backup|notifications|how-it-works|account|approvals|approval-settings|app-install|events|events-calendar|event-components|b2c|task-management|migration-status|sla-settings)(?:\/.*)?|event-team)\/?$/;

export function browserThemeColor(pathname, theme) {
  if (theme === "dark") return browserThemeColors.dark;
  return workspaceThemePath.test(pathname || "") ? browserThemeColors.workspace : browserThemeColors.light;
}

export function syncBrowserThemeColor(pathname, root = document.documentElement) {
  const meta = root.ownerDocument.getElementById("ops-theme-color");
  const color = browserThemeColor(pathname, root.dataset.theme);
  if (meta && meta.content !== color) meta.content = color;
}

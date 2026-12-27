export const EVENT_COMPONENT_STYLES = Object.freeze([
  "/next/css/events.css?v=nav-20261016",
  "/next/css/events-add-dock-v1.css?v=3",
  "/next/css/event-components-compact-v1.css?v=asset-progress-settings-20261227",
]);

export function eventComponentStylesReady(doc, styles = EVENT_COMPONENT_STYLES) {
  if (!doc?.baseURI || !doc.body?.classList?.contains("events-components-page") ||
      !doc.body.classList.contains("events-page")) return false;
  const remaining = new Set(styles.map(href => new URL(href, doc.baseURI).href));
  for (const sheet of Array.from(doc.styleSheets || [])) {
    if (!sheet.href || sheet.disabled) continue;
    const url = new URL(sheet.href, doc.baseURI).href;
    if (!remaining.has(url)) continue;
    try {
      if (sheet.cssRules?.length) remaining.delete(url);
    } catch { /* CSS is not ready yet. */ }
  }
  return remaining.size === 0;
}

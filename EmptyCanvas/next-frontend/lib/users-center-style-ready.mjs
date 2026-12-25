// Styles are route resources. The presence of a <link> alone cannot prove
// its CSS is loaded, and the directory's selectors need its body class.
export function usersCenterStylesReady(doc, requiredStyles) {
  if (!doc?.body?.classList?.contains("user-access-page") || !doc.baseURI) return false;
  const expected = new Set(requiredStyles.map(href => new URL(href, doc.baseURI).href));
  for (const sheet of Array.from(doc.styleSheets || [])) {
    if (!sheet.href || sheet.disabled) continue;
    const href = new URL(sheet.href, doc.baseURI).href;
    if (!expected.has(href)) continue;
    try {
      if (sheet.cssRules?.length > 0) expected.delete(href);
    } catch {
      // Unreadable or not-yet-loaded sheets do not count as ready.
    }
  }
  return expected.size === 0;
}

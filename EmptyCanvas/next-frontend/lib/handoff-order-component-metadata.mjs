// Handoff detail data has already passed the exact-order authorization and
// row-identity checks. Reuse Operations' catalog/grouping resolver but only
// project component metadata; Warehouse must never receive catalog costs.
export function safeHandoffComponentUrl(value) {
  try {
    const url = new URL(String(value ?? "").trim());
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : "";
  } catch { return ""; }
}

export async function enrichHandoffOrderItems(items, resolveGrouping) {
  const source = items.map(item => ({
    id: item.id,
    productId: item.productId,
    productName: item.productName,
    productUrl: safeHandoffComponentUrl(item.url) || null,
    productTag: item.productTag,
    kitTag: item.kitTag,
    kitFolderName: item.kitFolderName,
    quantity: item.qty,
  }));
  let resolved;
  try { resolved = await resolveGrouping(source); }
  catch { return items; } // A catalog outage must not block an eligible order.
  const byId = new Map((Array.isArray(resolved) ? resolved : []).map(item => [String(item.id), item]));
  const text = value => typeof value === "string" ? value.trim() : "";
  return items.map(item => {
    const metadata = byId.get(String(item.id));
    if (!metadata) return item;
    return {
      ...item,
      url: safeHandoffComponentUrl(item.url) || safeHandoffComponentUrl(metadata.productUrl),
      productId: text(metadata.productId) || item.productId,
      productTag: text(metadata.productTag) || item.productTag,
      kitTag: text(metadata.kitTag) || item.kitTag,
      kitFolderName: text(metadata.kitFolderName) || item.kitFolderName,
    };
  });
}

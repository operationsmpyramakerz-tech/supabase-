// Resolve only the component metadata for exact, previously authorized order
// rows. Prices remain the order's recorded price, never today's catalog price.
export function safeHandoffComponentUrl(value) {
  try {
    const url = new URL(String(value ?? "").trim());
    return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password ? url.href : "";
  } catch { return ""; }
}

const text = value => String(value ?? "").trim();
const nameKey = value => text(value).normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
const codeKey = value => text(value).toLowerCase();

// Ambiguous display codes or names must not send the user to another product.
function uniqueIndex(products, key) {
  const index = new Map();
  for (const product of products) {
    const k = key(product);
    if (!k) continue;
    index.set(k, index.has(k) ? null : product);
  }
  return index;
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
  // The shared Operations resolver already loads the product catalog snapshot.
  // Consume that very snapshot rather than depending on its name-only URL
  // enrichment, which can miss historical names or choose a duplicate name.
  const products = [];
  let resolved;
  try { resolved = await resolveGrouping(source, { productsSink: products }); }
  catch { return items; } // Catalog outages do not block opening an eligible order.
  const byRowId = new Map((Array.isArray(resolved) ? resolved : []).map(item => [String(item.id), item]));
  const byProductId = uniqueIndex(products, product => text(product.id));
  const byCode = uniqueIndex(products, product => codeKey(product.displayId));
  const byName = uniqueIndex(products, product => nameKey(product.name));
  return items.map(item => {
    const metadata = byRowId.get(String(item.id));
    const named = nameKey(item.productName || item.name);
    const code = codeKey(item.idCode);
    const byId = byProductId.get(text(item.productId));
    // Match an ID with its saved name/code when possible: older IDs may have
    // been reused. A matching display code also handles renamed products.
    const product = (byId && ((!named && !code) || nameKey(byId.name) === named ||
      (code && codeKey(byId.displayId) === code)) ? byId : null)
      || byCode.get(code)
      || byCode.get(codeKey(item.productId)) // historical orders may store a display code
      || byName.get(named);
    const catalogUrl = safeHandoffComponentUrl(product?.url)
      || (Array.isArray(product?.attachments) ? product.attachments.map(file => safeHandoffComponentUrl(file?.url)).find(Boolean) : "")
      || "";
    // Prefer a valid saved order link, then the matched product's real resource.
    // When a catalog was loaded, never use a name-only fallback from a different
    // duplicate product. The legacy resolver is retained for empty snapshots.
    const url = safeHandoffComponentUrl(item.url) || catalogUrl
      || (!products.length ? safeHandoffComponentUrl(metadata?.productUrl) : "");
    if (!metadata && !product) return { ...item, url };
    return {
      ...item,
      url,
      productId: text(product?.id) || (!products.length ? text(metadata?.productId) : "") || item.productId,
      idCode: text(item.idCode) || text(product?.displayId),
      productTag: text(item.productTag) || text(product?.tags?.[0]) || text(metadata?.productTag),
      kitTag: text(metadata?.kitTag) || item.kitTag,
      kitFolderName: text(metadata?.kitFolderName) || item.kitFolderName,
    };
  });
}

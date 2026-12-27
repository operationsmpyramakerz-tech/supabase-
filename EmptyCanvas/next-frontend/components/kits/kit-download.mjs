// Download the existing authenticated export response directly, without a popup.
const MIME_TYPES = {
  pdf: "application/pdf",
  excel: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

function exportFilename(disposition, kind, name) {
  const extension = kind === "pdf" ? ".pdf" : ".xlsx";
  const encoded = /filename\*\s*=\s*UTF-8''([^;]+)/i.exec(disposition || "")?.[1];
  const quoted = /filename\s*=\s*"([^"]+)"/i.exec(disposition || "")?.[1];
  let value = quoted || "";
  if (encoded) {
    try { value = decodeURIComponent(encoded.trim()); } catch { /* Use the ordinary filename. */ }
  }
  const safe = String(value).replace(/[\\/\x00-\x1f\x7f]/g, "_").trim();
  if (safe && safe.toLowerCase().endsWith(extension)) return safe;
  return (String(name || "Kit").replace(/[\\/:*?"<>|\x00-\x1f\x7f]/g, "_").trim() || "Kit") + extension;
}

export async function downloadKitFile({ id, name, kind, columns, groupBy, signal }) {
  if (!id || !MIME_TYPES[kind]) throw new Error("Invalid kit or download format.");
  const params = new URLSearchParams({ scope: "kit", id, kind, columns: columns.join(","), groupBy });
  const response = await fetch(`/next/api/products/export-direct?${params}`, {
    credentials: "same-origin",
    cache: "no-store",
    signal,
  });
  if (response.status === 401) throw new Error("Your session has expired. Please sign in again.");
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(String(body?.error || body?.message || `Download failed (HTTP ${response.status}). Please try again.`));
  }
  const mime = (response.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  if (mime !== MIME_TYPES[kind]) throw new Error("The server did not return the requested file. Please try again.");
  const blob = await response.blob();
  if (!blob.size) throw new Error("The downloaded file is empty. Please try again.");
  if (signal?.aborted) return;
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = exportFilename(response.headers.get("content-disposition"), kind, name);
  try {
    document.body.appendChild(anchor);
    anchor.click();
  } finally {
    anchor.remove();
    // Android Chrome may consume the blob after click() returns.
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
}

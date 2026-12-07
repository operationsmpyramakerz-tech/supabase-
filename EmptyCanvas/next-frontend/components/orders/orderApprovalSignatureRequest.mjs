// Keep the existing details loader on screen while this optional certificate
// request settles. A stalled service must not trap users in the loader.
const timeoutMs = 6000;
const imageSource = png => `data:image/png;base64,${png}`;
export { imageSource as approvalSignatureImageSource };

export function readOrderApprovalSignatures(request, orderNumber, onSettled) {
  const controller = new AbortController();
  let settled = false;
  function finish(signatures) {
    if (settled) return;
    settled = true;
    clearTimeout(timeout);
    onSettled(signatures);
  }
  const timeout = setTimeout(() => {
    controller.abort();
    finish([]);
  }, timeoutMs);

  (async () => {
    try {
      const response = await fetch("/next/api/orders/approval-signatures", {
        method: "POST", credentials: "same-origin", cache: "no-store",
        headers: { "Content-Type": "application/json" }, body: request, signal: controller.signal,
      });
      const data = response.ok ? await response.json() : null;
      if (settled) return;
      const signatures = data?.orderNumber === orderNumber && Array.isArray(data.signatures)
        ? data.signatures : [];

      // Prepare the verified data PNGs before the first details render so
      // the block doesn't appear with a blank signature on a slower phone.
      if (typeof Image === "function" && typeof Image.prototype.decode === "function") {
        await Promise.all(signatures.map(async ({ png }) => {
          const img = new Image();
          img.src = imageSource(png);
          await img.decode().catch(() => {});
        }));
      }
      finish(signatures);
    } catch {
      finish([]);
    }
  })();

  return () => {
    settled = true;
    clearTimeout(timeout);
    controller.abort();
  };
}

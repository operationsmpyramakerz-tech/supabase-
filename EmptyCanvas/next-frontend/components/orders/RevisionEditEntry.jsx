"use client";

import { useEffect, useState } from "react";
import { revisionEntryPath, storeRevisionEditTransfer } from "../../lib/order-revision-link.mjs";

export default function RevisionEditEntry({ link }) {
  const [error, setError] = useState(link ? "" : "This order revision link is invalid.");
  useEffect(() => {
    if (!link) return;
    const controller = new AbortController();
    async function openEdit() {
      try {
        const response = await fetch("/next/api/orders/current/revision-edit-direct", {
          method: "POST", credentials: "same-origin", cache: "no-store",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ order: link.order, type: link.type, revision: link.revision }),
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (response.status === 401) {
          window.location.replace("/next/login?next=" + encodeURIComponent(revisionEntryPath(link)));
          return;
        }
        const data = await response.json().catch(() => ({}));
        if (controller.signal.aborted) return;
        if (!response.ok) throw new Error(data.error || "This order could not be opened for revision.");
        const editKey = "revision-" + window.crypto.randomUUID();
        const stores = [];
        for (const name of ["sessionStorage", "localStorage"]) {
          try { stores.push(window[name]); } catch {}
        }
        if (!storeRevisionEditTransfer(data, link, stores, editKey)) {
          throw new Error("The full order could not be loaded. Please reopen the revision link.");
        }
        // Replace the loading entry, not Current Orders, with the existing
        // fully populated edit screen. The server-issued signed token stays
        // in the browser transfer, never in the email or navigation URL.
        window.location.replace(`/next/orders/new/${link.type}?edit=1&editKey=${encodeURIComponent(editKey)}`);
      } catch (failure) {
        if (!controller.signal.aborted) setError(failure.message || "Unable to open this order. Please try again.");
      }
    }
    openEdit();
    return () => controller.abort();
  }, [link]);

  return (
    <main className="standalone-state">
      <section className="state-card" aria-live="polite">
        <span className={error ? "status-dot warning" : "status-dot"} />
        <h1>{error ? "Order revision unavailable" : `Opening ${link.order} for revision…`}</h1>
        <p>{error || "Please wait while your order opens in edit mode."}</p>
        {error ? <div className="actions">
          {link ? <a className="primary-button" href={revisionEntryPath(link)}>Try again</a> : null}
          <a className="secondary-button" href="/next/home">Return to Home</a>
        </div> : null}
      </section>
    </main>
  );
}

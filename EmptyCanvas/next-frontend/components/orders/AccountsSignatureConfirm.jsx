"use client";

import { useEffect, useState } from "react";
import styles from "../approvals/OrderSignPanel.module.css";
import { approvalSignatureImageSource } from "./orderApprovalSignatureRequest.mjs";

export default function AccountsSignatureConfirm({ orderNumber, revision, busy, onCancel, onConfirm }) {
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ number: orderNumber });
    const timeout = setTimeout(() => {
      controller.abort();
      setError("Could not load your signature. Try again.");
    }, 8000);
    (async () => {
      try {
        const response = await fetch(`/next/api/orders/accounts/signature-preview?${params}`, {
          credentials: "same-origin", cache: "no-store", signal: controller.signal,
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Could not load your signature.");
        if (data.orderNumber !== orderNumber || data.revision !== revision) throw new Error("The order changed. Reopen its details before approving.");
        if (data.signature) {
          const image = new Image();
          image.src = approvalSignatureImageSource(data.signature.png);
          await image.decode();
        }
        if (!controller.signal.aborted) setPreview(data);
      } catch (failure) {
        if (!controller.signal.aborted) setError(failure.message || "Could not load your signature.");
      } finally { clearTimeout(timeout); }
    })();
    return () => { clearTimeout(timeout); controller.abort(); };
  }, [orderNumber, revision, attempt]);

  const signature = preview?.signature;
  return <div className="oh-confirm" aria-label="Confirm Accounts signature">
    <strong>Confirm your signed Accounts approval</strong>
    {signature ? <section className={styles.signature}><img src={approvalSignatureImageSource(signature.png)} alt="Your saved signature" /></section> :
      error ? <p className={styles.error} role="alert">{error} <button type="button" className={styles.link} onClick={() => {
        setError(""); setPreview(null); setAttempt(n => n + 1);
      }}>Retry</button></p> :
      preview ? <p className={styles.muted}>Register your signature in <a href="/next/account">Account</a> before approving.</p> :
      <p className={styles.muted} role="status">Loading saved signature…</p>}
    <div>
      <button type="button" disabled={busy} onClick={onCancel}>Cancel</button>
      <button type="button" className="oh-primary" disabled={busy || !signature} onClick={() => {
        if (signature && !busy) onConfirm(signature.version);
      }}>{busy ? "Saving…" : "Confirm"}</button>
    </div>
  </div>;
}

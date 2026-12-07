"use client";

import { useEffect, useState } from "react";
import styles from "./OrderApprovalSignatures.module.css";

const none = [];
const formatDate = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Africa/Cairo", day: "2-digit", month: "short", year: "numeric",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

export function useOrderApprovalSignatures({ scope, orderLabel, orderIds, enabled = true, refreshKey = "" }) {
  const orderNumber = /^ORD-([1-9]\d{0,9})$/i.exec(String(orderLabel || ""))?.[1];
  const handoff = scope === "accounts" || scope === "warehouse";
  const ids = handoff ? [] : [...new Set((orderIds || []).map(String).filter(Boolean))].sort();
  const request = enabled && orderNumber && (handoff || (ids.length > 0 && ids.length <= 500 &&
    ids.every(id => /^[1-9]\d{0,18}$/.test(id))))
    ? JSON.stringify({ scope, orderNumber, ...(handoff ? {} : { orderIds: ids }) }) : "";
  const [result, setResult] = useState(null);
  useEffect(() => {
    if (!request) {
      setResult(null);
      return;
    }
    const controller = new AbortController();
    fetch("/next/api/orders/approval-signatures", {
      method: "POST", credentials: "same-origin", cache: "no-store",
      headers: { "Content-Type": "application/json" }, body: request, signal: controller.signal,
    }).then(response => response.ok ? response.json() : null).then(data => {
      if (!controller.signal.aborted && data?.orderNumber === orderNumber && Array.isArray(data.signatures)) {
        setResult({ request, refreshKey, signatures: data.signatures });
      }
    }).catch(() => {}); // The existing order details remain usable.
    return () => controller.abort();
  }, [request, orderNumber, refreshKey]);
  return request && result?.request === request && result.refreshKey === refreshKey ? result.signatures : none;
}

export function OrderApprovalSignatureCards({ signatures }) {
  if (!signatures.length) return null;
  return <section className={styles.stack} aria-label="Verified order approval signatures" dir="ltr">
    {signatures.map(({ ordinal, png, name, decidedAt }) =>
      <article className={styles.card} key={ordinal}>
        <div className={styles.signedArea}>
          <span className={styles.accent} aria-hidden="true"/>
          {/* Validated historical PNG from this order, not a public/profile URL. */}
          <img className={styles.ink} src={`data:image/png;base64,${png}`} alt="" draggable={false}/>
          <span className={styles.signatureLabel}>SIGNATURE</span>
        </div>
        <footer className={styles.footer}>
          <div><span>HEAD OF DEPARTMENT</span><strong dir="auto">{name}</strong></div>
          <div><span>DATE</span><time dateTime={decidedAt}>{formatDate.format(new Date(decidedAt))}</time></div>
        </footer>
      </article>
    )}
  </section>;
}

export default function OrderApprovalSignatures(props) {
  const signatures = useOrderApprovalSignatures(props);
  return <OrderApprovalSignatureCards signatures={signatures}/>;
}

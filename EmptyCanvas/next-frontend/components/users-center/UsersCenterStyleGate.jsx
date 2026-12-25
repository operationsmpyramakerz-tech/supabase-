"use client";

import { useLayoutEffect, useState } from "react";
import { usersCenterStylesReady } from "../../lib/users-center-style-ready.mjs";

// The same compact loader is used before the route data is available and
// while the final route CSS is loading. Its size doesn't depend on CSS links.
export function UsersCenterLoadingIndicator({ delayed = false, onRetry } = {}) {
  return (
    <div role="status" aria-label="Loading Users Center" aria-busy={!delayed}
      style={{ display: "grid", placeItems: "center", alignContent: "center", gap: 12, width: "100%", minHeight: "min(50vh, 320px)", boxSizing: "border-box" }}>
      <style>{`
        @keyframes ua-style-wait-spin { to { transform: rotate(360deg); } }
        @media (prefers-reduced-motion: reduce) { .ua-style-wait-ring { animation-duration: 2s !important; } }
      `}</style>
      <span className="ua-style-wait-ring" aria-hidden="true" style={{
        boxSizing: "border-box", display: "block", width: 30, height: 30,
        border: "3px solid rgba(244, 118, 23, .18)", borderTopColor: "#f47617",
        borderRadius: "50%", animation: "ua-style-wait-spin .8s linear infinite",
      }} />
      {delayed ? <button type="button" onClick={onRetry}
        style={{ minHeight: 44, border: 0, borderRadius: 12, padding: "10px 18px", background: "#121722", color: "#fff", fontWeight: 700 }}>Retry loading</button> : null}
    </div>
  );
}

export default function UsersCenterStyleGate({ styles, children }) {
  // Never stream the unstyled directory or huge intrinsic SVGs to the screen.
  // On warm navigation, the layout effect can settle before the first paint.
  const [ready, setReady] = useState(false);
  const [delayed, setDelayed] = useState(false);
  useLayoutEffect(() => {
    let closed = false;
    let poll = 0;
    let timeout = 0;
    function releaseIfStyled() {
      if (closed) return;
      // The page AppShell owns this class and removes it on navigation.
      // Ensure it exists even when the loading shell's cleanup raced hydration.
      document.body.classList.add("user-access-page");
      if (!usersCenterStylesReady(document, styles)) return;
      closed = true;
      window.clearInterval(poll);
      window.clearTimeout(timeout);
      setReady(true);
    }
    poll = window.setInterval(releaseIfStyled, 80);
    timeout = window.setTimeout(() => {
      if (!closed) setDelayed(true);
    }, 12000);
    releaseIfStyled();
    return () => {
      closed = true;
      window.clearInterval(poll);
      window.clearTimeout(timeout);
    };
  }, [styles]);

  if (!ready) return <UsersCenterLoadingIndicator delayed={delayed} onRetry={() => window.location.reload()}/>;
  return children;
}

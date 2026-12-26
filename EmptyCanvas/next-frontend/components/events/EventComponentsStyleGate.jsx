"use client";

import { useLayoutEffect, useState } from "react";
import { eventComponentStylesReady } from "../../lib/event-components-style-ready.mjs";

export function EventComponentsLoadingIndicator({ delayed = false, onRetry } = {}) {
  return <div role="status" aria-label="Loading Event Components" aria-busy={!delayed}
    style={{ display:"grid", placeItems:"center", alignContent:"center", gap:12, width:"100%", minHeight:"min(50vh, 320px)", boxSizing:"border-box" }}>
    <style>{`@keyframes event-components-loading-spin { to { transform: rotate(360deg); } }
      @media (prefers-reduced-motion: reduce) { .event-components-loading-ring { animation: none !important; } }`}</style>
    <span aria-hidden="true" className="event-components-loading-ring" style={{ display:"block", boxSizing:"border-box", width:30, height:30, border:"3px solid rgba(244,118,23,.18)", borderTopColor:"#f47617", borderRadius:"50%", animation:"event-components-loading-spin .8s linear infinite" }}/>
    {delayed ? <button type="button" onClick={onRetry} style={{ minHeight:44, border:0, borderRadius:12, padding:"10px 18px", color:"#fff", background:"#121722", fontWeight:700 }}>Retry loading</button> : null}
  </div>;
}

export default function EventComponentsStyleGate({ children }) {
  const [ready, setReady] = useState(false);
  const [delayed, setDelayed] = useState(false);
  useLayoutEffect(() => {
    let stopped = false;
    let poll, timeout;
    function release() {
      if (stopped) return;
      // AppShell owns these classes; repair the loading-shell cleanup race.
      document.body.classList.add("events-page", "events-components-page");
      if (!eventComponentStylesReady(document)) return;
      stopped = true;
      clearInterval(poll);
      clearTimeout(timeout);
      setReady(true);
    }
    poll = setInterval(release, 80);
    timeout = setTimeout(() => { if (!stopped) setDelayed(true); }, 12000);
    release();
    return () => { stopped = true; clearInterval(poll); clearTimeout(timeout); };
  }, []);
  return ready ? children : <EventComponentsLoadingIndicator delayed={delayed} onRetry={() => window.location.reload()}/>;
}

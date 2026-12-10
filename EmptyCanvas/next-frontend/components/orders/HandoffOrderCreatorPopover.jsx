"use client";

import { useEffect, useState } from "react";
import UnifiedOrderCreatorPopover from "./UnifiedOrderCreatorPopover";

export default function HandoffOrderCreatorPopover({ creator, onClose }) {
  const [state, setState] = useState({loading:true});
  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams(creator.request);
    fetch(`/next/api/orders/handoff/creator?${query}`,{
      signal:controller.signal,credentials:"same-origin",cache:"no-store",
    }).then(async response => {
      const data = await response.json();
      if (!response.ok || !data.profile) throw new Error("Creator details are unavailable.");
      if (!controller.signal.aborted) setState({profile:data.profile});
    }).catch(() => {
      if (!controller.signal.aborted) setState({error:true});
    });
    return () => controller.abort();
  }, [creator]);
  return <UnifiedOrderCreatorPopover state={{...state,name:creator.name,placement:creator.placement,hideFiles:true}} onClose={onClose}/>;
}

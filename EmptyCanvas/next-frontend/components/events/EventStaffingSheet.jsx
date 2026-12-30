"use client";

import {useLayoutEffect, useId, useRef, useState} from "react";
import {createPortal} from "react-dom";
import EventIcon from "./EventIcon";
import styles from "./EventStaffingDailyPlan.module.css";

// Mount in the actual Event Details overlay, outside the scrolled body and
// outside the browser native-dialog top layer (which can clip the Android
// gesture area even when its measured bounds match).
export default function EventStaffingSheet({title,icon,busy,onClose,onEdit,children,footer,closeLabel="Close role page",compact=false}) {
  const anchor=useRef(null);
  const [host,setHost]=useState(null);
  const dialog=useRef(null);
  const latest=useRef({busy,onClose});
  latest.current={busy,onClose};
  const closeButton=useRef(null);
  const titleId=useId();
  const backdropStart=useRef(false);

  useLayoutEffect(()=>{
    const overlay=anchor.current?.closest(".event-detail-overlay--sheet");
    setHost(overlay || document.body);
  },[]);
  useLayoutEffect(()=>{
    const node=dialog.current;
    if(!host || !node) return;
    const restore=document.activeElement;
    // Portal siblings are the underlying details and any earlier sheet.
    // Keep them visible through the scrim but inert, including their dock.
    const madeInert=[...host.children].filter(el=>el!==node && !el.inert);
    madeInert.forEach(el=>{el.inert=true;});
    const topmost=()=>[...host.querySelectorAll(":scope > dialog[data-event-staffing-sheet][open]")].at(-1)===node;
    const focusable=()=>[...node.querySelectorAll("button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex]")].filter(el=>el.tabIndex>=0 && el.getClientRects().length && !el.closest("[hidden],[inert]"));
    function keys(e){
      if(!topmost() || e.defaultPrevented) return;
      if(e.key==="Escape"){
        e.preventDefault();e.stopPropagation();
        if(!latest.current.busy) latest.current.onClose();
      }else if(e.key==="Tab"){
        const controls=focusable(),first=controls[0],last=controls.at(-1);
        if(!first){e.preventDefault();return;}
        if(!node.contains(document.activeElement) || (e.shiftKey && document.activeElement===first) || (!e.shiftKey && document.activeElement===last)){
          e.preventDefault();(e.shiftKey?last:first).focus({preventScroll:true});
        }
      }
    }
    function containFocus(e){if(topmost() && !node.contains(e.target)) closeButton.current?.focus({preventScroll:true});}
    closeButton.current?.focus({preventScroll:true});
    // Chrome Android may dispatch a close request for the hardware back
    // gesture. Retain the small-page behavior without entering its top layer.
    let watcher;
    if(typeof window.CloseWatcher==="function"){
      try{
        watcher=new window.CloseWatcher();
        watcher.addEventListener("cancel",e=>{if(!topmost() || latest.current.busy) e.preventDefault();});
        watcher.addEventListener("close",()=>{if(topmost() && !latest.current.busy) latest.current.onClose();});
      }catch{/* ESC, close button and backdrop remain available. */}
    }
    document.addEventListener("keydown",keys);
    document.addEventListener("focusin",containFocus);
    return ()=>{
      watcher?.destroy();
      document.removeEventListener("keydown",keys);
      document.removeEventListener("focusin",containFocus);
      madeInert.forEach(el=>{el.inert=false;});
      if(restore?.isConnected && !restore.closest("[inert]")) restore.focus({preventScroll:true});
    };
  },[host]);

  function onBackdrop(e){
    // The dialog itself is the full viewport overlay, not the small page.
    // Only a press outside the actual page should dismiss it.
    return e.target===e.currentTarget;
  }
  function close(){if(!busy) onClose();}
  return <><span ref={anchor} hidden aria-hidden="true"/>{host && createPortal(<dialog open ref={dialog} className={`${styles.sheet} ${styles.plan} event-staffing event-staffing--daily`} data-event-staffing-sheet data-compact={compact || undefined} data-viewport-fallback={host===document.body || undefined} aria-modal="true" aria-labelledby={titleId}
    onCancel={e=>{e.preventDefault();e.stopPropagation();close();}}
    onPointerDown={e=>{backdropStart.current=onBackdrop(e);if(backdropStart.current) e.stopPropagation();}}
    onClick={e=>{if(backdropStart.current && onBackdrop(e)){e.stopPropagation();close();}backdropStart.current=false;}}>
    <div className={styles.sheetFrame}>
    <div className={styles.sheetSurface}>
      <header className={styles.sheetHeader}>
        <span className={styles.sheetIcon} aria-hidden="true"><EventIcon name={icon}/></span>
        {onEdit ? <button type="button" className={styles.sheetAction} aria-label="Edit role requirement" disabled={busy} onClick={onEdit}><EventIcon name="edit-3"/></button> : <span/>}
        <h3 id={titleId}>{title}</h3>
        <button ref={closeButton} type="button" className={styles.sheetAction} aria-label={closeLabel} disabled={busy} onClick={close}><EventIcon name="x"/></button>
      </header>
      <div className={styles.sheetContent}>{children}</div>
      {footer && <footer className={styles.sheetFooter}>{footer}</footer>}
    </div>
    </div>
  </dialog>,host)}</>;
}

"use client";

import {useEffect, useId, useRef} from "react";
import EventIcon from "./EventIcon";
import styles from "./EventStaffingDailyPlan.module.css";

// A native modal makes the Event Details underneath inert, without replacing
// the selected Staffing tab or scrolling its list.
export default function EventStaffingSheet({title,icon,busy,onClose,onEdit,children,footer,closeLabel="Close role page",compact=false}) {
  const dialog=useRef(null);
  const closeButton=useRef(null);
  const titleId=useId();
  const backdropStart=useRef(false);

  useEffect(()=>{
    const node=dialog.current;
    if(!node) return;
    const restore=document.activeElement;
    const vv=window.visualViewport;
    function fit(){
      // Calendar Event Details sets its measured top, height and Android
      // gesture extension on the ancestor overlay. CSS below inherits those
      // values; these are only the fallback for other event pages.
      const top=Math.max(0,vv?.offsetTop || 0);
      const height=Math.min(vv?.height || window.innerHeight,Math.max(1,window.innerHeight-top));
      node.style.setProperty("--staff-sheet-top",Math.floor(top)+"px");
      node.style.setProperty("--staff-sheet-height",Math.floor(height)+"px");
    }
    fit();
    window.addEventListener("resize",fit);
    vv?.addEventListener("resize",fit);
    vv?.addEventListener("scroll",fit);
    if(!node.open) node.showModal();
    closeButton.current?.focus({preventScroll:true});
    return ()=>{
      window.removeEventListener("resize",fit);
      vv?.removeEventListener("resize",fit);
      vv?.removeEventListener("scroll",fit);
      if(node.open) node.close();
      if(restore?.isConnected) restore.focus({preventScroll:true});
    };
  },[]);

  function onBackdrop(e){
    // The dialog itself is the full viewport overlay, not the small page.
    // Only a press outside the actual page should dismiss it.
    return e.target===e.currentTarget;
  }
  function close(){if(!busy) onClose();}
  return <dialog ref={dialog} className={styles.sheet} data-event-staffing-sheet data-compact={compact || undefined} aria-labelledby={titleId}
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
  </dialog>;
}

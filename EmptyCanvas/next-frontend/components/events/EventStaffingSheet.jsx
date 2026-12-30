"use client";

import {useEffect, useId, useRef} from "react";
import EventIcon from "./EventIcon";
import styles from "./EventStaffingDailyPlan.module.css";

// A native modal makes the Event Details underneath inert, without replacing
// the selected Staffing tab or scrolling its list.
export default function EventStaffingSheet({title,icon,busy,onClose,onEdit,children}) {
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
      const height=vv?.height || window.innerHeight;
      const bottom=Math.max(0,window.innerHeight - (height + (vv?.offsetTop || 0)));
      node.style.setProperty("--staff-sheet-height",Math.floor(height)+"px");
      node.style.setProperty("--staff-sheet-bottom",Math.floor(bottom)+"px");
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
    const box=e.currentTarget.getBoundingClientRect();
    return e.target===e.currentTarget && (e.clientY<box.top || e.clientY>box.bottom || e.clientX<box.left || e.clientX>box.right);
  }
  function close(){if(!busy) onClose();}
  return <dialog ref={dialog} className={styles.sheet} data-event-staffing-sheet aria-labelledby={titleId}
    onCancel={e=>{e.preventDefault();close();}}
    onPointerDown={e=>{backdropStart.current=onBackdrop(e);}}
    onClick={e=>{if(backdropStart.current && onBackdrop(e)) close();backdropStart.current=false;}}>
    <div className={styles.sheetSurface}>
      <header className={styles.sheetHeader}>
        <span className={styles.sheetIcon} aria-hidden="true"><EventIcon name={icon}/></span>
        {onEdit ? <button type="button" className={styles.sheetAction} aria-label="Edit role requirement" disabled={busy} onClick={onEdit}><EventIcon name="edit-3"/></button> : <span/>}
        <h3 id={titleId}>{title}</h3>
        <button ref={closeButton} type="button" className={styles.sheetAction} aria-label="Close role page" disabled={busy} onClick={close}><EventIcon name="x"/></button>
      </header>
      <div className={styles.sheetContent}>{children}</div>
    </div>
  </dialog>;
}

"use client";

import ClassicOrderIcon from "./ClassicOrderIcon";
import OrderTypeBadge from "./OrderTypeBadge";

export default function OrderHandoffCard({
  number, type, owner, status, statusStyle, canOpen = true, opening = false, onOpen, onCreator,
}) {
  const name = owner || "Unknown user";
  return <article className="co-card next-operations-order-card" role={canOpen ? "button" : undefined}
    tabIndex={canOpen ? 0 : undefined} aria-disabled={!canOpen || undefined} aria-busy={opening || undefined}
    aria-label={canOpen ? `Open ORD-${number}` : `ORD-${number}`}
    onClick={onOpen} onKeyDown={event=>{
      if (canOpen && event.target===event.currentTarget && (event.key==="Enter" || event.key===" ")) {
        event.preventDefault();onOpen?.();
      }
    }}>
    <div className="co-top">
      <div className="co-main">
        <OrderTypeBadge type={type}/>
        <div className="orders-workspace-order-info">
          <div className="co-title">ORD-{number}</div>
          <div className="orders-workspace-user" title={name}>{name}</div>
        </div>
      </div>
      <div className="next-operations-card-head-actions">
        <div className="next-operations-card-status"><span className="co-status-btn" style={statusStyle}>{status}</span></div>
        {onCreator ? <button type="button" className="co-creator-btn next-operations-creator-btn" aria-label={`Created by ${name}`}
          onClick={event=>{event.stopPropagation();onCreator?.(name,event.currentTarget);}}>
          <span className="next-operations-creator-icon"><ClassicOrderIcon name="user"/></span>
        </button> : null}
      </div>
    </div>
  </article>;
}

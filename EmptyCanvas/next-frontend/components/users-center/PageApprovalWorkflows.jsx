"use client";

import { useState } from "react";
import ApprovalSettingsClient from "../approvals/ApprovalSettingsClient";
import { APPROVAL_WORKFLOW_PAGES } from "../../lib/users-center-approval-workflows.mjs";
import styles from "./PageApprovalWorkflows.module.css";

export function PageApprovalWorkflowSection({ page }) {
  const [open, setOpen] = useState(false);
  return <section className={styles.section}>
    <button type="button" className={styles.heading} aria-expanded={open} onClick={()=>setOpen(value=>!value)}>
      <span><strong>Approval Workflow</strong><small>Shared rules for {page.title}, not permissions for this member.</small></span>
      <span aria-hidden="true">{open ? "−" : "+"}</span>
    </button>
    {open ? <ApprovalSettingsClient page={page}/> : null}
  </section>;
}

export default function PageApprovalWorkflows({ initiallyOpen = false }) {
  const [open, setOpen] = useState(initiallyOpen);
  const [selectedPage, setSelectedPage] = useState("");
  const page = APPROVAL_WORKFLOW_PAGES.find(item=>item.key===selectedPage);
  return <section className={styles.section} aria-label="Page Access">
    <button type="button" className={styles.heading} aria-expanded={open} onClick={()=>setOpen(value=>!value)}>
      <span><strong>Page Access</strong><small>Manage shared approval workflows by page.</small></span>
      <span aria-hidden="true">{open ? "−" : "+"}</span>
    </button>
    {open ? <div className={styles.picker}>
      <label>Page
        <select value={selectedPage} onChange={event=>setSelectedPage(event.target.value)}>
          <option value="">Select a page</option>
          {APPROVAL_WORKFLOW_PAGES.map(item=><option key={item.key} value={item.key}>{item.title}</option>)}
        </select>
      </label>
      {page ? <PageApprovalWorkflowSection key={page.key} page={page}/> : null}
    </div> : null}
  </section>;
}

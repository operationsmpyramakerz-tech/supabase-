"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import EventIcon from "./EventIcon";
import EventsAddDock from "./EventsAddDock";
import ConnectedOrderStatusTabs from "../orders/ConnectedOrderStatusTabs";
import { matchesTeamMember } from "../../lib/event-team-directory.mjs";
import { featureAllowed } from "../../lib/feature-permissions-registry";

const EventTeamMemberDialog = dynamic(() => import("./EventTeamDialogs").then((module) => module.EventTeamMemberDialog), { ssr: false });
const EventTeamDeleteDialog = dynamic(() => import("./EventTeamDialogs").then((module) => module.EventTeamDeleteDialog), { ssr: false });
const preloadEventTeamDialogs = () => import("./EventTeamDialogs");

const TABS = Object.freeze([
  { key: "instructor", label: "Instructors", icon: "user" },
  { key: "usher", label: "Ushers", icon: "award" },
  { key: "organizer", label: "Organizers", icon: "clipboard" },
]);

const ROLE_LABELS = Object.freeze({ instructor: "Instructor", usher: "Usher", organizer: "Organizer" });

const ADD_ROLES = TABS.map(({ key, icon }) => ({ key, icon, label: ROLE_LABELS[key] }));

function text(value) {
  return String(value ?? "").trim();
}

function MemberStatus({ member }) {
  const inactive = member.isActive === false;
  return <span className={`team-directory-status${inactive ? " is-inactive" : ""}`}>{inactive ? "Inactive" : "Active"}</span>;
}

function ProfileField({ label, children }) {
  return <div><dt>{label}</dt><dd>{children || "—"}</dd></div>;
}

function Toast({ toast, onClose }) {
  if (!toast) return null;
  return (
    <div className={`event-team-toast is-${toast.type || "info"}`} role="status">
      <div>
        <strong>{toast.title || "Event Team"}</strong>
        <small>{toast.message}</small>
      </div>
      <button type="button" onClick={onClose} aria-label="Close">×</button>
    </div>
  );
}

export default function EventTeamClient({ account, initialMembers = [], bootstrapError = "", canMutateTeam = false }) {
  const [tab, setTab] = useState("instructor");
  const [query, setQuery] = useState("");
  const [members, setMembers] = useState(Array.isArray(initialMembers) ? initialMembers : []);
  const [memberDialog, setMemberDialog] = useState(null);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [toast, setToast] = useState(bootstrapError ? { type: "error", title: "Event Team", message: bootstrapError } : null);
  const profile = useRef(null);
  const [profileId, setProfileId] = useState(null);
  const selected = members.find(member => member.id === profileId);
  const canEdit = canMutateTeam === true;
  const canCreateMember = canEdit && featureAllowed(account, "events.team.member_create");
  const canUpdateMember = canEdit && featureAllowed(account, "events.team.member_edit");
  const canDeleteMember = canEdit && featureAllowed(account, "events.team.member_delete");

  useEffect(() => {
    if (profileId && profile.current && !profile.current.open) profile.current.showModal();
  }, [profileId]);

  useEffect(() => {
    const input = document.querySelector(".classic-app-shell .main-header .searchbar input");
    if (!input) return undefined;
    input.value = "";
    input.placeholder = `Search ${TABS.find((item) => item.key === tab)?.label?.toLowerCase() || "team"}...`;
    const handle = (event) => setQuery(event.target.value || "");
    input.addEventListener("input", handle);
    return () => {
      input.removeEventListener("input", handle);
      input.value = "";
      input.placeholder = "Search";
    };
  }, [tab]);

  const filteredMembers = useMemo(() => members.filter(member => matchesTeamMember(member, tab, query)), [members, query, tab]);

  const counts = useMemo(() => ({
    instructor: members.filter((item) => item?.role === "instructor").length,
    usher: members.filter((item) => item?.role === "usher").length,
    organizer: members.filter((item) => item?.role === "organizer").length,
  }), [members]);

  function requireEdit() {
    if (canEdit) return true;
    setToast({ type: "info", title: "View-only access", message: "Your Events permission does not allow changes." });
    return false;
  }

  async function copyPublicLink() {
    if (!TABS.some((item) => item.key === tab)) return;
    const url = `${window.location.origin}/next/event-team/join/${tab}`;
    try {
      if (navigator?.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
      } else {
        const input = document.createElement("textarea");
        input.value = url;
        input.setAttribute("readonly", "");
        input.style.position = "fixed";
        input.style.opacity = "0";
        document.body.appendChild(input);
        input.select();
        document.execCommand("copy");
        input.remove();
      }
      setToast({ type: "success", title: "Public registration link", message: `${ROLE_LABELS[tab] || "Team"} link copied.` });
    } catch {
      setToast({ type: "error", title: "Public registration link", message: url });
    }
  }

  function openAdd(role) {
    if (!canCreateMember || !ADD_ROLES.some(item => item.key === role) || !requireEdit()) return;
    preloadEventTeamDialogs();
    setMemberDialog({ role, member: null });
  }

  function openMemberEdit(member) {
    if (!canUpdateMember || !requireEdit()) return;
    preloadEventTeamDialogs();
    setMemberDialog({ role: member?.role || tab, member });
  }

  function deleteMember(member) {
    if (!canDeleteMember || !requireEdit()) return;
    preloadEventTeamDialogs();
    setDeleteTarget(member);
  }

  function handleSaved(saved, { editing } = {}) {
    setMembers((current) => editing
      ? current.map((item) => text(item?.id) === text(saved.id) ? saved : item)
      : [saved, ...current]);
    if (!editing && ADD_ROLES.some(item => item.key === saved.role)) {
      setTab(saved.role);
      setQuery("");
      const input = document.querySelector(".classic-app-shell .main-header .searchbar input");
      if (input) input.value = "";
    }
    setToast({ type: "success", title: "Event Team", message: editing ? "Team member updated." : "Team member added." });
  }

  function handleDeleted(member) {
    setMembers((current) => current.filter((row) => text(row?.id) !== text(member?.id)));
    setToast({ type: "success", title: "Event Team", message: "Team member deleted." });
  }

  return (
    <div className="events-shell event-team-shell">
      {bootstrapError ? (
        <div className="events-stage2k-notice is-warning event-team-warning">
          <strong>Setup required:</strong> {bootstrapError}
          <button type="button" onClick={() => window.location.reload()}>Retry</button>
        </div>
      ) : null}

      <div className="team-directory-controls">
        <ConnectedOrderStatusTabs
          tabs={TABS.map(item => ({ ...item, label: `${item.label} (${counts[item.key] || 0})` }))}
          active={tab} onChange={key => { setTab(key); setQuery(""); }}
          label="Event team roles" compact panelId="event-team-directory" />
        <div className="team-directory-actions">
          <button type="button" onClick={copyPublicLink}><EventIcon name="external-link" /> Registration link</button>
          {canCreateMember ? <EventsAddDock onCreate={openAdd} memberOptions={ADD_ROLES} /> : null}
        </div>
      </div>

      <section id="event-team-directory" className="team-directory-list" role="tabpanel" aria-labelledby={`event-team-directory-tab-${tab}`}>
        {filteredMembers.map(member => (
          <button key={member.id} type="button" className="team-directory-card" aria-haspopup="dialog"
            onClick={() => setProfileId(member.id)}>
            <span className={`team-directory-avatar is-${member.role}`}><EventIcon name={TABS.find(item => item.key === member.role)?.icon || "user"} /></span>
            <span className="team-directory-main">
              <strong>{member.name || "Unnamed member"}</strong>
              <span>{ROLE_LABELS[member.role] || "Team member"}{member.governorate ? ` · ${member.governorate}` : ""}</span>
              {member.station ? <span className="team-directory-station">{member.station}</span> : null}
            </span>
            <span className="team-directory-end"><MemberStatus member={member} /><EventIcon name="chevron-right" /></span>
          </button>
        ))}
        {!filteredMembers.length && !bootstrapError ? <div className="team-directory-empty" role="status">
          <EventIcon name="user" /><strong>{query.trim() ? "No matching members" : "No members yet"}</strong>
          <span>{query.trim() ? "Try a different search." : "Registered members will appear here."}</span>
        </div> : null}
      </section>

      <dialog className="team-directory-profile" ref={profile} onClose={() => setProfileId(null)} aria-labelledby="team-directory-profile-name"
        onClick={e => { if (e.target === e.currentTarget) e.currentTarget.close(); }}>

        {selected ? <>
          <div className="team-directory-profile-head">
            <div><span>{ROLE_LABELS[selected.role] || "Team member"}</span><h2 id="team-directory-profile-name">{selected.name || "Unnamed member"}</h2></div>
            <button type="button" aria-label="Close profile" onClick={() => profile.current.close()}><EventIcon name="x" /></button>
          </div>
          <div className="team-directory-profile-body">
            <MemberStatus member={selected} />
            <dl>
              <ProfileField label="Governorate">{selected.governorate}</ProfileField>
              <ProfileField label="Station">{selected.station}</ProfileField>
              <ProfileField label="Phone">{selected.phone}</ProfileField>
              <ProfileField label="Email">{selected.email}</ProfileField>
            </dl>
            {canUpdateMember && (selected.nationalId || selected.instapay || selected.wallet) ? <details className="team-directory-private">
              <summary>Identity &amp; payment details</summary>
              <dl>
                <ProfileField label="ID number">{selected.nationalId}</ProfileField>
                <ProfileField label="InstaPay">{selected.instapay}</ProfileField>
                <ProfileField label="Wallet">{selected.wallet}</ProfileField>
              </dl>
            </details> : null}
          </div>
          {canUpdateMember || canDeleteMember ? <div className="team-directory-actions team-directory-profile-actions">
            {canUpdateMember ? <button type="button" className="team-directory-primary" onClick={() => { profile.current.close(); openMemberEdit(selected); }}>Edit profile</button> : null}
            {canDeleteMember ? <button type="button" onClick={() => { profile.current.close(); deleteMember(selected); }}>Delete member</button> : null}
          </div> : null}
        </> : null}
      </dialog>

      {memberDialog ? (
        <EventTeamMemberDialog
          member={memberDialog.member}
          role={memberDialog.role}
          canUploadPhoto={featureAllowed(account, "events.team.photo_upload")}
          onClose={() => setMemberDialog(null)}
          onSaved={handleSaved}
        />
      ) : null}

      {deleteTarget ? (
        <EventTeamDeleteDialog
          member={deleteTarget}
          onClose={() => setDeleteTarget(null)}
          onDeleted={handleDeleted}
        />
      ) : null}

      <Toast toast={toast} onClose={() => setToast(null)} />
    </div>
  );
}

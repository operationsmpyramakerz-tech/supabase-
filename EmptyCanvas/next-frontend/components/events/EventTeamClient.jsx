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

function ProfileField({ icon, label, children, empty = "Not provided" }) {
  return (
    <div className="team-profile-field">
      <dt>{icon ? <span className="team-profile-field-icon"><EventIcon name={icon} /></span> : null}{label}</dt>
      <dd className={children ? "" : "team-profile-empty-value"} dir="auto">{children || empty}</dd>
    </div>
  );
}

function WalletIcon() {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M20 8H5a2 2 0 0 1 0-4l13-2v6M3 6v13a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1V9a1 1 0 0 0-1-1Z" />
    <path d="M21 12h-5a2 2 0 0 0 0 4h5m-4-2h.01" />
  </svg>;
}

function MemberProfileAvatar({ member, onViewPhoto }) {
  const [photoUrl, setPhotoUrl] = useState("");
  const initials = text(member.name).split(/\s+/).filter(Boolean).slice(0, 2)
    .map(word => Array.from(word)[0]).join("").toUpperCase();
  const inactive = member.isActive === false;

  useEffect(() => {
    const request = new AbortController();
    fetch(`/next/api/events/team?profilePhotoFor=${encodeURIComponent(member.id)}`, {
      signal: request.signal,
      cache: "no-store",
    }).then(response => response.ok ? response.json() : null)
      .then(result => {
        if (!request.signal.aborted && typeof result?.photoUrl === "string" && /^https?:\/\//i.test(result.photoUrl)) {
          setPhotoUrl(result.photoUrl);
        }
      })
      .catch(() => {});
    return () => request.abort();
  }, [member.id]);

  const className = `team-profile-avatar${inactive ? " is-inactive" : ""}`;
  const status = inactive ? "inactive member" : "active member";
  if (photoUrl) return (
    <button type="button" className={className} aria-label={`Enlarge profile photo, ${status}`}
      onClick={() => onViewPhoto(photoUrl)}>
      <img src={photoUrl} alt="" referrerPolicy="no-referrer" onError={() => setPhotoUrl("")} />
    </button>
  );
  return (
    <div className={className} role="img" aria-label={`Profile photo, ${status}`}>
      {initials || <EventIcon name="user" />}
    </div>
  );
}

function TeamPhotoViewer({ photo, onClose }) {
  const dialog = useRef(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const element = dialog.current;
    if (!element.open) element.showModal();
  }, []);

  return (
    <dialog ref={dialog} className="team-profile-photo-viewer" aria-label={photo.label} onClose={onClose}
      onClick={event => { if (event.target === event.currentTarget) dialog.current.close(); }}>
      <button type="button" className="team-profile-photo-close" aria-label="Close photo"
        onClick={() => dialog.current.close()} autoFocus><EventIcon name="x" /></button>
      {failed ? <p role="status">Photo unavailable.</p>
        : <img src={photo.url} alt={photo.label} referrerPolicy="no-referrer" onError={() => setFailed(true)} />}
    </dialog>
  );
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
  const [viewerPhoto, setViewerPhoto] = useState(null);
  const selected = members.find(member => member.id === profileId);
  const canEdit = canMutateTeam === true;
  const canCreateMember = canEdit && featureAllowed(account, "events.team.member_create");
  const canUpdateMember = canEdit && featureAllowed(account, "events.team.member_edit");
  const canDeleteMember = canEdit && featureAllowed(account, "events.team.member_delete");
  const idPhotoUrl = canUpdateMember && /^https?:\/\//i.test(text(selected?.idPhotoUrl)) ? text(selected.idPhotoUrl) : "";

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

      <dialog className="team-directory-profile" ref={profile} onClose={() => { setViewerPhoto(null); setProfileId(null); }} aria-labelledby="team-directory-profile-name"
        onClick={e => { if (e.target === e.currentTarget) e.currentTarget.close(); }}>

        {selected ? <div className="team-profile-sheet" key={selected.id}>
          <div className="team-directory-profile-head">
            <MemberProfileAvatar member={selected}
              onViewPhoto={url => setViewerPhoto({ url, label: "Profile photo", memberId: selected.id })} />
            {canDeleteMember ? <details className="team-profile-menu">
              <summary aria-label="More member actions"><EventIcon name="more-horizontal" /></summary>
              <button type="button" onClick={() => { profile.current.close(); deleteMember(selected); }}>
                <EventIcon name="trash-2" /> Delete member
              </button>
            </details> : null}
            <h2 id="team-directory-profile-name" dir="auto">{selected.name || "Unnamed member"}</h2>
            <button type="button" aria-label="Close profile" onClick={() => profile.current.close()}><EventIcon name="x" /></button>
          </div>
          <div className="team-directory-profile-body">
            <section className="team-profile-section" aria-label="Work profile">
              <h3>Work profile</h3>
              <dl>
                <ProfileField label="Governorate" icon="map-pin">{selected.governorate}</ProfileField>
                {/* The registration field named station stores the member's experience. */}
                <ProfileField label="Experience" icon="briefcase">{selected.station}</ProfileField>
              </dl>
            </section>
            <section className="team-profile-section" aria-label="Contact details">
              <h3>Contact details</h3>
              <dl>
                <ProfileField label="Phone" icon="phone">{selected.phone}</ProfileField>
                <ProfileField label="Email" icon="mail">{selected.email}</ProfileField>
              </dl>
            </section>
            {canUpdateMember ? <section className="team-profile-section team-profile-payment" aria-label="Payment details">
              <h3><span className="team-profile-field-icon"><WalletIcon /></span>Payment details</h3>
              <dl>
                <ProfileField label="InstaPay">{selected.instapay}</ProfileField>
                <ProfileField label="Mobile wallet">{selected.wallet}</ProfileField>
              </dl>
            </section> : null}
            {canUpdateMember ? <section className="team-profile-section team-profile-identity" aria-label="Identity details">
              <h3><span className="team-profile-field-icon"><EventIcon name="lock" /></span>Identity details</h3>
              <dl>
                <ProfileField label="ID number">{selected.nationalId}</ProfileField>
                <ProfileField label="ID photo" empty="No photo uploaded">{idPhotoUrl ? (
                  <button type="button" className="team-profile-view-id" aria-label="View ID photo"
                    onClick={() => setViewerPhoto({ url: idPhotoUrl, label: "ID photo", memberId: selected.id, isIdentity: true })}>
                    <EventIcon name="image" /> View photo
                  </button>
                ) : null}</ProfileField>
              </dl>
            </section> : null}
          </div>
          {canUpdateMember ? <div className="team-directory-actions team-directory-profile-actions">
            <button type="button" className="team-directory-primary" onClick={() => { profile.current.close(); openMemberEdit(selected); }}>
              <EventIcon name="edit-3" /> Edit profile
            </button>
          </div> : null}
        </div> : null}
      </dialog>

      {viewerPhoto && selected?.id === viewerPhoto.memberId && (!viewerPhoto.isIdentity || canUpdateMember)
        ? <TeamPhotoViewer photo={viewerPhoto} onClose={() => setViewerPhoto(null)} /> : null}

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

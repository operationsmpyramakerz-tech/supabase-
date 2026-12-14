"use client";

import { useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import EventIcon from "./EventIcon";
import EventsAddDock from "./EventsAddDock";
import { featureAllowed } from "../../lib/feature-permissions-registry";

const EventTeamMemberDialog = dynamic(() => import("./EventTeamDialogs").then((module) => module.EventTeamMemberDialog), { ssr: false });
const EventTeamDeleteDialog = dynamic(() => import("./EventTeamDialogs").then((module) => module.EventTeamDeleteDialog), { ssr: false });
const preloadEventTeamDialogs = () => import("./EventTeamDialogs");

function text(value) {
  return String(value ?? "").trim();
}

function memberInitials(name) {
  return text(name).split(/\s+/).filter(Boolean).slice(0, 2)
    .map(word => Array.from(word)[0]).join("").toUpperCase();
}

function useMemberPhoto(member, enabled = true) {
  const [photo, setPhoto] = useState(null);
  useEffect(() => {
    if (!enabled || !member.id) return undefined;
    const request = new AbortController();
    fetch(`/next/api/events/team?profilePhotoFor=${encodeURIComponent(member.id)}`, {
      signal: request.signal,
      cache: "no-store",
    }).then(response => response.ok ? response.json() : null)
      .then(result => {
        if (!request.signal.aborted && typeof result?.photoUrl === "string" && /^https?:\/\//i.test(result.photoUrl)) {
          setPhoto({ member, url: result.photoUrl });
        }
      })
      .catch(() => {});
    return () => request.abort();
  }, [member, enabled]);

  return [photo?.member === member ? photo.url : "", () => setPhoto(null)];
}

function MemberDirectoryCard({ member, onOpen }) {
  const card = useRef(null);
  const [nearViewport, setNearViewport] = useState(false);
  const [photoUrl, clearPhoto] = useMemberPhoto(member, nearViewport);
  const inactive = member.isActive === false;
  const name = member.name || "Unnamed member";

  useEffect(() => {
    if (!card.current || typeof IntersectionObserver !== "function") return undefined;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting) return;
      setNearViewport(true);
      observer.disconnect();
    }, { rootMargin: "140px 0px" });
    observer.observe(card.current);
    return () => observer.disconnect();
  }, []);

  return (
    <button ref={card} type="button" className="team-directory-card" aria-haspopup="dialog"
      aria-label={`${name}, ${inactive ? "inactive" : "active"} member`}
      onClick={() => onOpen(member.id)}>
      <span className={`team-directory-avatar${inactive ? " is-inactive" : ""}`} aria-hidden="true">
        {photoUrl ? <img src={photoUrl} alt="" referrerPolicy="no-referrer" onError={clearPhoto} />
          : memberInitials(member.name) || <EventIcon name="user" />}
      </span>
      <strong className="team-directory-name" dir="auto">{name}</strong>
      {member.governorate || member.station ? (
        <span className="team-directory-meta">
          {member.governorate ? <span><EventIcon name="map-pin" /><span dir="auto">{member.governorate}</span></span> : null}
          {member.station ? <span><EventIcon name="briefcase" /><span dir="auto">{member.station}</span></span> : null}
        </span>
      ) : null}
    </button>
  );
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
  const [photoUrl, clearPhoto] = useMemberPhoto(member);
  const initials = memberInitials(member.name);
  const inactive = member.isActive === false;

  const className = `team-profile-avatar${inactive ? " is-inactive" : ""}`;
  const status = inactive ? "inactive member" : "active member";
  if (photoUrl) return (
    <button type="button" className={className} aria-label={`Enlarge profile photo, ${status}`}
      onClick={() => onViewPhoto(photoUrl)}>
      <img src={photoUrl} alt="" referrerPolicy="no-referrer" onError={clearPhoto} />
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
  const idPhotoUrl = canUpdateMember && (/^https?:\/\//i.test(text(selected?.idPhotoUrl)) ||
    selected?.idPhotoUrl === `/next/api/events/team?idPhotoFor=${encodeURIComponent(selected?.id || "")}`) ? text(selected.idPhotoUrl) : "";

  useEffect(() => {
    if (profileId && profile.current && !profile.current.open) profile.current.showModal();
  }, [profileId]);

  function requireEdit() {
    if (canEdit) return true;
    setToast({ type: "info", title: "View-only access", message: "Your Events permission does not allow changes." });
    return false;
  }

  async function copyPublicLink() {
    const url = `${window.location.origin}/next/event-team/join`;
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
      setToast({ type: "success", title: "Public registration link", message: "Registration link copied." });
    } catch {
      setToast({ type: "error", title: "Public registration link", message: url });
    }
  }

  function openAdd() {
    if (!canCreateMember || !requireEdit()) return;
    preloadEventTeamDialogs();
    setMemberDialog({ member: null });
  }

  function openMemberEdit(member) {
    if (!canUpdateMember || !requireEdit()) return;
    preloadEventTeamDialogs();
    setMemberDialog({ member });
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
        <h2 className="team-directory-heading">Members <span>{members.length}</span></h2>
        <div className="team-directory-actions">
          <button type="button" className="team-registration-button" onClick={copyPublicLink}
            aria-label="Copy registration link" title="Copy registration link">
            <EventIcon name="share" />
          </button>
          {canCreateMember ? <EventsAddDock onCreate={openAdd} singleActionLabel="Add member" /> : null}
        </div>
      </div>

      <section id="event-team-directory" className="team-directory-list" aria-label="Team members">
        {members.map(member => <MemberDirectoryCard key={member.id} member={member} onOpen={setProfileId} />)}
        {!members.length && !bootstrapError ? <div className="team-directory-empty" role="status">
          <EventIcon name="user" /><strong>No members yet</strong>
          <span>Registered members will appear here.</span>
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
                {selected.registrationPaymentMethod === "none" && !selected.instapay && !selected.wallet
                  ? <ProfileField label="Payment method">No payment method</ProfileField>
                  : <><ProfileField label="InstaPay">{selected.instapay}</ProfileField>
                    <ProfileField label="Mobile wallet">{selected.wallet}</ProfileField></>}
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

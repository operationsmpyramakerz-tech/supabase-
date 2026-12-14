"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import EventIcon from "./EventIcon";
import { PhotoPicker } from "./EventTeamPhotoPicker";
import { GOVERNORATES, PHOTO_MIMES } from "../../lib/event-team-form-fields.mjs";
import { DeleteConfirmDialog } from "../shared/SystemDeleteDialogs";

const EMPTY_MEMBER = Object.freeze({
  id: "",
  name: "",
  phone: "",
  email: "",
  governorate: "",
  instapay: "",
  wallet: "",
  station: "",
  idPhotoUrl: "",
  notes: "",
  isActive: true,
});

function text(value) {
  return String(value ?? "").trim();
}

function normalizePhone(value) {
  return text(value).replace(/\s+/g, "");
}

async function requestJson(url, options = {}) {
  const response = await fetch(url, {
    credentials: "include",
    cache: "no-store",
    ...options,
    headers: {
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.headers || {}),
    },
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload?.ok === false) {
    throw new Error(text(payload?.error || payload?.message) || `Request failed with status ${response.status}.`);
  }
  return payload;
}

function memberToForm(member) {
  return {
    ...EMPTY_MEMBER,
    id: text(member?.id),
    name: text(member?.name),
    phone: text(member?.phone),
    email: text(member?.email),
    governorate: text(member?.governorate),
    instapay: text(member?.instapay),
    wallet: text(member?.wallet),
    station: text(member?.station),
    idPhotoUrl: text(member?.idPhotoUrl),
    notes: text(member?.notes),
    isActive: member?.isActive !== false,
  };
}

function Modal({ children, onClose, label, registrationStyle = false }) {
  useEffect(() => {
    const onKey = (event) => {
      if (event.key === "Escape") onClose?.();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  if (typeof document === "undefined") return null;
  // Keep form actions above the separate dock, outside the shell stacking context.
  return createPortal(
    <div
      className={`events-modal-overlay event-team-modal-overlay${registrationStyle ? " event-team-add-overlay" : ""}`}
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose?.();
      }}
    >
      <section className={registrationStyle ? "events-modal event-team-add-modal event-team-public-card" : "events-modal event-team-modal"} role="dialog" aria-modal="true" aria-label={label}>
        {children}
      </section>
    </div>,
    document.body,
  );
}

function AddGroup({ title, icon, children }) {
  return <section className="et-group"><h2><EventIcon name={icon} />{title}</h2>{children}</section>;
}

function AddField({ label, wide, children }) {
  return <label className={`event-team-public-field${wide ? " event-team-public-field--wide" : ""}`}><span>{label}</span>{children}</label>;
}

function AddMemberForm({ values, onChange, onClose, onSubmit, busy, error, canUploadPhoto, idInputRef, uploadIdPhoto, profilePhoto }) {
  const bind = key => ({ value: values[key], onChange: event => onChange(key, event.target.value) });
  return (
    <form className="et-register-form event-team-add-form" onSubmit={onSubmit} aria-busy={busy}>
      <header className="et-hero">
        <span><EventIcon name="user" />Event Team</span>
        <h1>Add team member</h1>
        <p>Add a member to the Event Team directory.</p>
        <button type="button" className="event-team-add-close" aria-label="Close" onClick={onClose} disabled={busy} autoFocus>
          <EventIcon name="x" />
        </button>
      </header>

      {canUploadPhoto ? <PhotoPicker kind="profile" inputRef={profilePhoto.inputRef} value={profilePhoto.dataUrl}
        uploading={profilePhoto.preparing ? "profile" : ""} busy={busy} error={profilePhoto.error}
        onChange={profilePhoto.prepare} onRemove={profilePhoto.remove} /> : null}

      <AddGroup title="Personal details" icon="user">
        <div className="et-grid">
          <AddField label="Full name *" wide><input required {...bind("name")} placeholder="Enter your full name" autoComplete="name" /></AddField>
          <AddField label="Email" wide><input type="email" {...bind("email")} placeholder="name@example.com" autoComplete="email" /></AddField>
          <AddField label="Mobile number"><input type="tel" {...bind("phone")} placeholder="01XXXXXXXXX" autoComplete="tel" /></AddField>
          <AddField label="Governorate"><select {...bind("governorate")} autoComplete="address-level1">
            <option value="">Select</option>{GOVERNORATES.map(value => <option key={value}>{value}</option>)}
          </select></AddField>
        </div>
      </AddGroup>

      <AddGroup title="Experience" icon="star">
        <AddField label="Relevant experience"><textarea rows={2} {...bind("station")} placeholder="e.g. Robotics, event setup, guest registration" /></AddField>
      </AddGroup>

      <AddGroup title="Identity verification" icon="image">
        <div className="et-photo-picker">
          <input ref={idInputRef} type="file" hidden disabled={!canUploadPhoto || busy} accept="image/png,image/jpeg,image/webp"
            aria-label="Choose ID photo" onChange={event => { const file = event.target.files?.[0]; event.target.value = ""; if (file) uploadIdPhoto(file); }} />
          {canUploadPhoto ? <button type="button" className="et-photo-action et-photo-action--id" onClick={() => idInputRef.current?.click()} disabled={busy}>
            <span className="et-photo-symbol"><EventIcon name="image" /></span>
            <span className="et-photo-copy"><strong>{values.idPhotoUrl ? "Replace ID photo" : "Add ID photo"}</strong>
              <span>{values.idPhotoUrl ? "ID photo uploaded" : "Take or choose a photo of the ID card"}</span>
            </span>
            <span className="et-photo-plus"><EventIcon name={values.idPhotoUrl ? "check" : "plus-circle"} /></span>
          </button> : <p className="event-team-add-hint">ID photo upload isn’t available with your access.</p>}
          {values.idPhotoUrl ? <a className="event-team-add-id-preview" href={values.idPhotoUrl} target="_blank" rel="noreferrer">
            <img src={values.idPhotoUrl} alt="" referrerPolicy="no-referrer" /><span>View uploaded ID photo</span>
          </a> : null}
        </div>
      </AddGroup>

      <AddGroup title="Payment details" icon="credit-card">
        <div className="et-grid">
          <AddField label="InstaPay"><input inputMode="tel" {...bind("instapay")} placeholder="InstaPay number" /></AddField>
          <AddField label="Mobile wallet"><input inputMode="tel" {...bind("wallet")} placeholder="Wallet number" /></AddField>
        </div>
      </AddGroup>

      <AddGroup title="Member settings" icon="clipboard">
        <AddField label="Notes"><textarea rows={2} {...bind("notes")} placeholder="Optional notes" /></AddField>
        <label className="event-team-add-status">
          <input type="checkbox" checked={values.isActive} onChange={event => onChange("isActive", event.target.checked)} />
          <span>Active team member</span>
        </label>
      </AddGroup>

      {error ? <p role="alert" className="et-portal-notice is-error">{error}</p> : null}
      <div className="event-team-add-actions">
        <button type="submit" className="event-team-public-primary" disabled={busy}>
          {busy ? "Saving..." : <>Add member <EventIcon name="check" /></>}
        </button>
        <button type="button" className="event-team-public-secondary" onClick={onClose} disabled={busy}>Cancel</button>
      </div>
    </form>
  );
}

export function EventTeamMemberDialog({ member = null, canUploadPhoto = true, onClose, onSaved }) {
  const [memberForm, setMemberForm] = useState(() => memberToForm(member));
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState("");
  const idInputRef = useRef(null);
  const profileInputRef = useRef(null);
  const profileJob = useRef(false);
  const [profileDataUrl, setProfileDataUrl] = useState("");
  const [profilePreparing, setProfilePreparing] = useState(false);
  const [profileError, setProfileError] = useState("");

  async function prepareProfilePhoto(file) {
    if (!file || !canUploadPhoto || busy || profileJob.current) return;
    if (!PHOTO_MIMES.includes(file.type)) {
      setProfileError("Choose a PNG, JPG, or WebP image.");
      return;
    }
    profileJob.current = true;
    setProfilePreparing(true);
    setProfileError("");
    try {
      const { compressImage } = await import("./EventComponentAssetProcessing");
      const prepared = await compressImage(file, { maxSide: 480, targetBytes: 380 * 1024, maxBytes: 512 * 1024 });
      setProfileDataUrl(prepared.dataUrl);
    } catch (error) {
      setProfileError(error?.message || "Could not prepare the selected photo.");
    } finally {
      profileJob.current = false;
      setProfilePreparing(false);
    }
  }

  async function uploadIdPhoto(file) {
    if (!file || !canUploadPhoto) return;
    if (!String(file.type || "").toLowerCase().startsWith("image/")) {
      setFormError("ID must be uploaded as an image.");
      return;
    }
    setBusy(true);
    setFormError("");
    try {
      const { compressImage } = await import("./EventComponentAssetProcessing");
      const prepared = await compressImage(file);
      const payload = await requestJson("/next/api/events/team", {
        method: "POST",
        body: JSON.stringify({ action: "upload-id", dataUrl: prepared.dataUrl, fileName: prepared.fileName || file.name }),
      });
      if (!text(payload?.url)) throw new Error("The uploaded ID image did not return a URL.");
      setMemberForm((current) => ({ ...current, idPhotoUrl: text(payload.url) }));
    } catch (error) {
      setFormError(error?.message || "Could not upload the ID image.");
    } finally {
      setBusy(false);
    }
  }

  async function saveMember(event) {
    event.preventDefault();
    if (busy || profileJob.current) return;
    if (!text(memberForm.name)) {
      setFormError("Name is required.");
      return;
    }
    setBusy(true);
    setFormError("");
    try {
      const editing = !!text(memberForm.id);
      const payload = await requestJson("/next/api/events/team", {
        method: "POST",
        body: JSON.stringify({
          action: editing ? "update-member" : "create-member",
          id: memberForm.id,
          payload: {
            ...memberForm,
            ...(!editing && canUploadPhoto && profileDataUrl ? { profilePhotoDataUrl: profileDataUrl } : {}),
            phone: normalizePhone(memberForm.phone),
            instapay: normalizePhone(memberForm.instapay),
            wallet: normalizePhone(memberForm.wallet),
          },
        }),
      });
      if (!payload?.member?.id) throw new Error("The saved team member was not returned.");
      onSaved?.(payload.member, { editing });
      onClose?.();
    } catch (error) {
      setFormError(error?.message || "Could not save the team member.");
    } finally {
      setBusy(false);
    }
  }

  const editing = !!text(memberForm.id);
  const close = () => { if (!busy && !profileJob.current) onClose?.(); };

  if (!editing) return (
    <Modal label="Add team member" onClose={close} registrationStyle>
      <AddMemberForm values={memberForm} onChange={(key, value) => setMemberForm(current => ({ ...current, [key]: value }))}
        onClose={close} onSubmit={saveMember} busy={busy || profilePreparing} error={formError}
        canUploadPhoto={canUploadPhoto} idInputRef={idInputRef} uploadIdPhoto={uploadIdPhoto}
        profilePhoto={{ inputRef: profileInputRef, dataUrl: profileDataUrl, preparing: profilePreparing,
          error: profileError, prepare: prepareProfilePhoto,
          remove: () => { setProfileDataUrl(""); setProfileError(""); } }} />
    </Modal>
  );

  return (
    <Modal
      label="Edit team member"
      onClose={close}
    >
      <form onSubmit={saveMember}>
        <div className="event-team-modal__head">
          <div>
            <span>Edit team member</span>
            <h3>Event Team</h3>
          </div>
          <button type="button" className="event-team-modal__close" onClick={onClose} disabled={busy} aria-label="Close">×</button>
        </div>

        <div className="event-team-form-grid">
          <label><span>Name *</span><input value={memberForm.name} onChange={(event) => setMemberForm((current) => ({ ...current, name: event.target.value }))} placeholder="Full name" autoFocus /></label>
          <label><span>Phone</span><input inputMode="tel" value={memberForm.phone} onChange={(event) => setMemberForm((current) => ({ ...current, phone: event.target.value }))} placeholder="01xxxxxxxxx" /></label>
          <label><span>Email</span><input type="email" value={memberForm.email} onChange={(event) => setMemberForm((current) => ({ ...current, email: event.target.value }))} placeholder="name@example.com" /></label>
          <label><span>Governorate</span><input value={memberForm.governorate} onChange={(event) => setMemberForm((current) => ({ ...current, governorate: event.target.value }))} placeholder="Cairo" /></label>
          <label><span>Experience</span><input value={memberForm.station} onChange={(event) => setMemberForm((current) => ({ ...current, station: event.target.value }))} placeholder="e.g. Robotics or event registration" /></label>
          <label><span>InstaPay</span><input inputMode="tel" value={memberForm.instapay} onChange={(event) => setMemberForm((current) => ({ ...current, instapay: event.target.value }))} placeholder="InstaPay number" /></label>
          <label><span>Wallet</span><input inputMode="tel" value={memberForm.wallet} onChange={(event) => setMemberForm((current) => ({ ...current, wallet: event.target.value }))} placeholder="Wallet number" /></label>
          <label className="event-team-field--wide"><span>ID image</span><div className="event-team-id-upload"><input ref={idInputRef} type="file" disabled={!canUploadPhoto} accept="image/png,image/jpeg,image/webp" onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; if (file) uploadIdPhoto(file); }} />{canUploadPhoto ? <button type="button" onClick={() => idInputRef.current?.click()} disabled={busy}><EventIcon name="image" /> {memberForm.idPhotoUrl ? "Replace ID" : "Upload ID"}</button> : null}{memberForm.idPhotoUrl ? <a href={memberForm.idPhotoUrl} target="_blank" rel="noreferrer"><img src={memberForm.idPhotoUrl} alt="ID preview" /></a> : <span>No ID uploaded</span>}</div></label>
          <label className="event-team-field--wide"><span>Notes</span><textarea rows="3" value={memberForm.notes} onChange={(event) => setMemberForm((current) => ({ ...current, notes: event.target.value }))} placeholder="Optional notes" /></label>
          <label className="event-team-toggle event-team-field--wide"><input type="checkbox" checked={memberForm.isActive} onChange={(event) => setMemberForm((current) => ({ ...current, isActive: event.target.checked }))} /><span>Active team member</span></label>
        </div>

        {formError ? <div className="event-team-form-error">{formError}</div> : null}
        <div className="event-team-modal__actions"><button type="button" className="events-secondary-btn" onClick={onClose} disabled={busy}>Cancel</button><button type="submit" className="events-primary-btn" disabled={busy}>{busy ? "Saving..." : "Save"}</button></div>
      </form>
    </Modal>
  );
}

export function EventTeamDeleteDialog({ member, onClose, onDeleted }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function confirmDelete() {
    if (!member?.id || busy) return;
    setBusy(true);
    setError("");
    try {
      await requestJson("/next/api/events/team", {
        method: "POST",
        body: JSON.stringify({ action: "delete-member", id: member.id }),
      });
      onDeleted?.(member);
      onClose?.();
    } catch (requestError) {
      setError(requestError?.message || "Could not delete the team member.");
    } finally {
      setBusy(false);
    }
  }

  return <DeleteConfirmDialog
    title="Delete team member?"
    message={`${text(member?.name) || "This person"} will be permanently removed from the event team.`}
    busy={busy}
    error={error}
    onCancel={onClose}
    onConfirm={confirmDelete}
  />;
}

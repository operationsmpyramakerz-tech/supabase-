"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import EventIcon from "./EventIcon";
import { PasswordField } from "./EventTeamPasswordField";
import { EVENT_TEAM_PAYMENT_METHODS, normalizeRegistrationId, addMemberRequiredErrors } from "../../lib/event-team-registration-policy.mjs";
import { FormIcon, PhotoPicker } from "./EventTeamPhotoPicker";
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
  return <section className="et-group"><h2><FormIcon name={icon} />{title}</h2>{children}</section>;
}

function AddField({ label, wide, children }) {
  return <label className={`event-team-public-field${wide ? " event-team-public-field--wide" : ""}`}><span>{label}</span>{children}</label>;
}

function AddMemberForm({ values, onChange, onClose, onSubmit, busy, error, canUploadPhoto, registration, onRegistration, idPhoto, profilePhoto }) {
  const [attempted, setAttempted] = useState(false);
  const errors = attempted ? validateRequired() : {};
  function validateRequired() {
    return addMemberRequiredErrors({ ...values, ...registration,
      profilePhotoDataUrl: profilePhoto.dataUrl, idPhotoDataUrl: idPhoto.dataUrl });
  }
  const mark = key => ({
    "data-add-field": key,
    "aria-invalid": Boolean(errors[key]) || undefined,
    "aria-describedby": errors[key] && `et-add-error-${key}` || undefined,
  });
  const hint = key => errors[key] ? <small id={`et-add-error-${key}`} className="event-team-public-field-error">{errors[key]}</small> : null;
  function submitAdd(event) {
    event.preventDefault();
    if (busy) return;
    const invalid = validateRequired();
    if (!Object.keys(invalid).length && canUploadPhoto) return onSubmit(event);
    const form = event.currentTarget;
    setAttempted(true);
    try {
      if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") navigator.vibrate([65, 35, 90]);
    } catch {}
    window.requestAnimationFrame(() => {
      const first = form.querySelector('[data-add-field][aria-invalid="true"]');
      if (!first) return;
      const prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      // The avatar already sits in the fixed header and must not move the page.
      if (first.dataset.addField !== "profilePhoto") {
        (first.closest(".et-payment-choice") || first).scrollIntoView({ behavior: prefersReducedMotion ? "auto" : "smooth", block: "center" });
      }
      first.focus({ preventScroll: true });
    });
  }
  const bind = key => ({ value: values[key], onChange: event => onChange(key, event.target.value) });
  return (
    <form className="et-register-form event-team-add-form" noValidate onSubmit={submitAdd} aria-busy={busy}>
      <header className={`event-team-add-header${canUploadPhoto ? " has-profile-picker" : ""}`}>
        <button type="button" className="event-team-add-close" aria-label="Close" onClick={onClose} disabled={busy} autoFocus>
          <EventIcon name="x" />
        </button>
        <h1>Add team member</h1>
        {canUploadPhoto ? <PhotoPicker kind="profile" placement="header" required validation={mark("profilePhoto")} validationMessage={errors.profilePhoto} inputRef={profilePhoto.inputRef} value={profilePhoto.dataUrl}
          uploading={profilePhoto.preparing ? "profile" : ""} busy={busy} error={profilePhoto.error}
          onChange={profilePhoto.prepare} onRemove={profilePhoto.remove} /> : <p className="et-photo-error">Photo upload permission is required to add a team member.</p>}
      </header>

      <div className="event-team-add-body">
        <AddGroup title="Personal details" icon="user">
          <div className="et-grid">
            <AddField label="Full name *" wide><input required maxLength={180} {...bind("name")} {...mark("name")} placeholder="Enter your full name" autoComplete="name" />{hint("name")}</AddField>
            <AddField label="Email *" wide><input required maxLength={220} type="email" {...bind("email")} {...mark("email")} placeholder="name@example.com" autoComplete="email" />{hint("email")}</AddField>
            <AddField label="Mobile number *"><input required maxLength={60} type="tel" {...bind("phone")} {...mark("phone")} placeholder="01XXXXXXXXX" autoComplete="tel" />{hint("phone")}</AddField>
            <AddField label="Governorate *"><select required {...bind("governorate")} {...mark("governorate")} autoComplete="address-level1">
              <option value="">Select</option>{GOVERNORATES.map(value => <option key={value}>{value}</option>)}
            </select>{hint("governorate")}</AddField>
          </div>
        </AddGroup>

        <AddGroup title="Experience" icon="star">
          <AddField label="Relevant experience (optional)"><textarea rows={2} {...bind("station")} placeholder="e.g. Robotics, event setup, guest registration" /></AddField>
        </AddGroup>

        <AddGroup title="Identity verification" icon="id">
          <div className="et-id-field">
            <AddField label="National ID number *">
              <input required inputMode="numeric" autoComplete="off" pattern="[0-9]{14}" {...mark("nationalId")}
                aria-describedby={errors.nationalId ? "et-add-id-guide et-add-error-nationalId" : "et-add-id-guide"}
                value={registration.nationalId} onChange={event => onRegistration({ nationalId: normalizeRegistrationId(event.target.value).slice(0, 14) })} placeholder="Enter 14 digits" />
              <small id="et-add-id-guide">Use the number on the national ID card.</small>
              {hint("nationalId")}
            </AddField>
            <img className="et-id-example" src="/next/images/event-team-id-example.svg?v=1" width="123" height="59" alt="Sample national ID card with the number highlighted" />
          </div>
          {canUploadPhoto ? <PhotoPicker kind="id" required validation={mark("idPhoto")} validationMessage={errors.idPhoto} inputRef={idPhoto.inputRef} value={idPhoto.dataUrl}
            uploading={idPhoto.preparing ? "id" : ""} busy={busy} error={idPhoto.error}
            onChange={idPhoto.prepare} onRemove={idPhoto.remove} /> : <p className="event-team-add-hint">ID photo upload isn’t available with your access.</p>}
        </AddGroup>

        <AddGroup title="Account security" icon="lock">
          <div className="et-grid et-password-grid">
            <PasswordField id="et-add-password" label="Password" value={registration.password}
              onChange={event => onRegistration({ password: event.target.value })} placeholder="At least 6 characters" validation={mark("password")} validationMessage={errors.password} />
            <PasswordField id="et-add-password-repeat" label="Confirm password" value={registration.confirmPassword}
              onChange={event => onRegistration({ confirmPassword: event.target.value })} placeholder="Repeat password"
              validation={mark("confirmPassword")} validationMessage={errors.confirmPassword} />
          </div>
        </AddGroup>

        <fieldset className="et-group et-payment">
          <legend className="et-sr">Payment details (required)</legend>
          <div className="et-payment-heading"><span><FormIcon name="wallet" /></span><div><h2>Payment details <b>Required</b></h2><p>Choose one payment method.</p></div></div>
          <div className="et-payment-choices">
            {EVENT_TEAM_PAYMENT_METHODS.map(method => <label key={method.key} className={`et-payment-choice${method.key === "none" ? " et-payment-choice--wide" : ""}`}>
              <input type="radio" name="addMemberPaymentMethod" value={method.key} checked={registration.paymentMethod === method.key} required {...mark("paymentMethod")}
                onChange={() => onRegistration({ paymentMethod: method.key, instapay: "", wallet: "" })} />
              <span className="et-payment-marker"><EventIcon name="check" /></span><span>{method.label}</span>
            </label>)}
          </div>
          {hint("paymentMethod")}
          {registration.paymentMethod === "none" ? <p className="et-payment-note">You can still add this member.</p> : EVENT_TEAM_PAYMENT_METHODS.filter(method => method.field && method.key === registration.paymentMethod).map(method =>
            <AddField key={method.key} label={`${method.field} *`}><input required maxLength={120} {...mark(method.key)} inputMode={method.key === "wallet" ? "tel" : "text"} autoComplete="off" value={registration[method.key]}
              onChange={event => onRegistration({ [method.key]: event.target.value })} placeholder={`Enter the ${method.field}`} />{hint(method.key)}</AddField>
          )}
        </fieldset>

        <AddGroup title="Additional" icon="clipboard">
          <AddField label="Notes (optional)"><textarea rows={2} {...bind("notes")} placeholder="Optional notes" /></AddField>
        </AddGroup>

        {Object.keys(errors).length ? <p role="alert" className="et-portal-notice is-error">Complete the highlighted fields before adding the member.</p> : null}
        {error ? <p role="alert" className="et-portal-notice is-error">{error}</p> : null}
        <div className="event-team-add-actions">
          <button type="submit" className="event-team-public-primary" disabled={busy}>
            {busy ? "Saving..." : "Add member"}
          </button>
          <button type="button" className="event-team-public-secondary" onClick={onClose} disabled={busy}>Cancel</button>
        </div>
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

  const [registration, setRegistration] = useState({ nationalId: "", password: "", confirmPassword: "", paymentMethod: "", instapay: "", wallet: "" });
  const [idPhotoDataUrl, setIdPhotoDataUrl] = useState("");
  const [idPreparing, setIdPreparing] = useState(false);
  const [idError, setIdError] = useState("");
  const editing = Boolean(text(memberForm.id));
  const protectedIdPhoto = editing && memberForm.idPhotoUrl === `/next/api/events/team?idPhotoFor=${encodeURIComponent(memberForm.id)}`;

  async function prepareIdPhoto(file) {
    if (!file || !canUploadPhoto || busy || profileJob.current) return;
    if (!PHOTO_MIMES.includes(file.type)) {
      setIdError("Choose a PNG, JPG, or WebP image.");
      return;
    }
    profileJob.current = true;
    setIdPreparing(true);
    setIdError("");
    try {
      const { compressImage } = await import("./EventComponentAssetProcessing");
      const prepared = await compressImage(file, { targetBytes: 2.15 * 1024 * 1024, maxBytes: 2.4 * 1024 * 1024 });
      setIdPhotoDataUrl(prepared.dataUrl);
    } catch (error) {
      setIdError(error?.message || "Could not prepare the selected photo.");
    } finally {
      profileJob.current = false;
      setIdPreparing(false);
    }
  }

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
      const payload = await requestJson("/next/api/events/team", {
        method: "POST",
        body: JSON.stringify({
          action: editing ? "update-member" : "create-member-account",
          id: memberForm.id,
          payload: editing ? {
            ...memberForm,
            ...(protectedIdPhoto && canUploadPhoto && idPhotoDataUrl ? { idPhotoDataUrl } : {}),
            phone: normalizePhone(memberForm.phone),
            instapay: normalizePhone(memberForm.instapay),
            wallet: normalizePhone(memberForm.wallet),
          } : {
            name: memberForm.name,
            email: memberForm.email,
            phone: normalizePhone(memberForm.phone),
            governorate: memberForm.governorate,
            station: memberForm.station,
            notes: memberForm.notes,
            ...registration,
            ...(canUploadPhoto && profileDataUrl ? { profilePhotoDataUrl: profileDataUrl } : {}),
            ...(canUploadPhoto && idPhotoDataUrl ? { idPhotoDataUrl } : {}),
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

  const close = () => { if (!busy && !profileJob.current) onClose?.(); };

  if (!editing) return (
    <Modal label="Add team member" onClose={close} registrationStyle>
      <AddMemberForm values={memberForm} onChange={(key, value) => setMemberForm(current => ({ ...current, [key]: value }))}
        onClose={close} onSubmit={saveMember} busy={busy || profilePreparing || idPreparing} error={formError}
        registration={registration} onRegistration={patch => setRegistration(current => ({ ...current, ...patch }))}
        canUploadPhoto={canUploadPhoto}
        idPhoto={{ inputRef: idInputRef, dataUrl: idPhotoDataUrl, preparing: idPreparing, error: idError,
          prepare: prepareIdPhoto, remove: () => { setIdPhotoDataUrl(""); setIdError(""); } }}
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
          <button type="button" className="event-team-modal__close" onClick={close} disabled={busy || idPreparing} aria-label="Close">×</button>
        </div>

        <div className="event-team-form-grid">
          <label><span>Name *</span><input value={memberForm.name} onChange={(event) => setMemberForm((current) => ({ ...current, name: event.target.value }))} placeholder="Full name" autoFocus /></label>
          <label><span>Phone</span><input inputMode="tel" value={memberForm.phone} onChange={(event) => setMemberForm((current) => ({ ...current, phone: event.target.value }))} placeholder="01xxxxxxxxx" /></label>
          <label><span>Email</span><input type="email" value={memberForm.email} onChange={(event) => setMemberForm((current) => ({ ...current, email: event.target.value }))} placeholder="name@example.com" /></label>
          <label><span>Governorate</span><input value={memberForm.governorate} onChange={(event) => setMemberForm((current) => ({ ...current, governorate: event.target.value }))} placeholder="Cairo" /></label>
          <label><span>Experience</span><input value={memberForm.station} onChange={(event) => setMemberForm((current) => ({ ...current, station: event.target.value }))} placeholder="e.g. Robotics or event registration" /></label>
          <label><span>InstaPay</span><input inputMode="tel" value={memberForm.instapay} onChange={(event) => setMemberForm((current) => ({ ...current, instapay: event.target.value }))} placeholder="InstaPay number" /></label>
          <label><span>Wallet</span><input inputMode="tel" value={memberForm.wallet} onChange={(event) => setMemberForm((current) => ({ ...current, wallet: event.target.value }))} placeholder="Wallet number" /></label>
          <label className="event-team-field--wide"><span>ID image</span><div className="event-team-id-upload"><input ref={idInputRef} type="file" disabled={!canUploadPhoto} accept="image/png,image/jpeg,image/webp" onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; if (file) (protectedIdPhoto ? prepareIdPhoto(file) : uploadIdPhoto(file)); }} />{canUploadPhoto ? <button type="button" onClick={() => idInputRef.current?.click()} disabled={busy}><EventIcon name="image" /> {memberForm.idPhotoUrl ? "Replace ID" : "Upload ID"}</button> : null}{idPhotoDataUrl ? <img src={idPhotoDataUrl} alt="New ID preview" /> : memberForm.idPhotoUrl ? <a href={memberForm.idPhotoUrl} target="_blank" rel="noreferrer"><img src={memberForm.idPhotoUrl} alt="ID preview" /></a> : <span>No ID uploaded</span>}</div></label>
          <label className="event-team-field--wide"><span>Notes</span><textarea rows="3" value={memberForm.notes} onChange={(event) => setMemberForm((current) => ({ ...current, notes: event.target.value }))} placeholder="Optional notes" /></label>
          <label className="event-team-toggle event-team-field--wide"><input type="checkbox" checked={memberForm.isActive} onChange={(event) => setMemberForm((current) => ({ ...current, isActive: event.target.checked }))} /><span>Active team member</span></label>
        </div>

        {formError || idError ? <div className="event-team-form-error">{formError || idError}</div> : null}
        <div className="event-team-modal__actions"><button type="button" className="events-secondary-btn" onClick={close} disabled={busy || idPreparing}>Cancel</button><button type="submit" className="events-primary-btn" disabled={busy || idPreparing}>{busy ? "Saving..." : "Save"}</button></div>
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

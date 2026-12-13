"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import EventIcon from "./EventIcon";
import EventTeamMemberCalendar from "./EventTeamMemberCalendar";
import { EVENT_TEAM_PAYMENT_METHODS, normalizeRegistrationId, publicRegistrationPayment } from "../../lib/event-team-registration-policy.mjs";

const GOVERNORATES = ["Alexandria", "Aswan", "Asyut", "Beheira", "Beni Suef", "Cairo", "Dakahlia", "Damietta", "Faiyum", "Gharbia", "Giza", "Ismailia", "Kafr El Sheikh", "Luxor", "Matrouh", "Minya", "Monufia", "New Valley", "North Sinai", "Port Said", "Qalyubia", "Qena", "Red Sea", "Sharqia", "Sohag", "South Sinai", "Suez"];
const PHOTO_MIMES = ["image/jpeg", "image/png", "image/webp"];

function FormIcon({ name }) {
  const marks = {
    camera: <><path d="M3 6h4l2-3h6l2 3h4v14H3z"/><circle cx="12" cy="13" r="3.6"/></>,
    id: <><rect x="2.5" y="5" width="19" height="14" rx="2"/><circle cx="8.5" cy="10" r="1.5"/><path d="M6 15c0-2 5-2 5 0m3-5h4m-4 4h4"/></>,
    lock: <><rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 118 0v3m-4 4v3"/></>,
    wallet: <path d="M20 8V6a2 2 0 00-2-2H6a3 3 0 000 6h13a2 2 0 012 2v6a2 2 0 01-2 2H6a3 3 0 01-3-3V7m18 6h-5a2 2 0 000 4h5"/>,
    eye: <><path d="M2.5 12s3.2-6 9.5-6 9.5 6 9.5 6-3.2 6-9.5 6-9.5-6-9.5-6z"/><circle cx="12" cy="12" r="2.5"/></>,
    plus: <path d="M12 5v14M5 12h14"/>,
    arrow: <path d="M4 12h15m-6-6 6 6-6 6"/>,
  };
  return marks[name] ? <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{marks[name]}</svg> : <EventIcon name={name} />;
}

function Group({ title, icon, children }) {
  return <section className="et-group"><h2><FormIcon name={icon} />{title}</h2>{children}</section>;
}

function Field({ label, children, wide = false }) {
  return <label className={wide ? "event-team-public-field event-team-public-field--wide" : "event-team-public-field"}><span>{label}</span>{children}</label>;
}

function PasswordField({ id, label, placeholder, value, onChange, error, minLength = 6 }) {
  const [show, setShow] = useState(false);
  return <div className="event-team-public-field">
    <label htmlFor={id}>{label} *</label>
    <div className="et-password">
      <input id={id} required minLength={minLength} maxLength={128} type={show ? "text" : "password"} placeholder={placeholder} value={value} onChange={onChange} autoComplete="new-password" />
      <button type="button" aria-label={`${show ? "Hide" : "Show"} ${label.toLowerCase()}`} aria-pressed={show} onClick={() => setShow(!show)}><FormIcon name="eye" /></button>
    </div>
    {error ? <small className="event-team-public-field-error">Passwords do not match.</small> : null}
  </div>;
}

function PhotoPicker({ kind, inputRef, value, uploading, busy, error, onChange, onRemove }) {
  const profile = kind === "profile";
  const title = uploading === kind ? "Preparing..." : value ? (profile ? "Replace photo" : "Replace ID photo") : (profile ? "Add a photo" : "Add ID photo");
  return <div className={profile ? "et-photo-picker et-group et-profile-photo" : "et-photo-picker"}>
    <input ref={inputRef} type="file" hidden accept={PHOTO_MIMES.join(",")} aria-label={profile ? "Choose profile photo" : "Choose ID photo"}
      onChange={event => { const file = event.target.files?.[0]; event.target.value = ""; if (file) onChange(file); }} />
    <button type="button" className={profile ? "et-photo-action et-photo-action--profile" : "et-photo-action et-photo-action--id"}
      disabled={Boolean(uploading) || busy} onClick={() => inputRef.current?.click()}>
      <span className="et-photo-symbol">{profile ? <>
        {value ? <img src={value} alt="" /> : <EventIcon name="user" />}
        <span><FormIcon name="camera" /></span>
      </> : <FormIcon name="id" />}</span>
      <span className="et-photo-copy">
        {profile ? <small>Profile photo · Optional</small> : null}<strong>{title}</strong>
        <span>{profile ? "Take a photo or choose one" : value ? "Photo ready to upload" : "Take or choose a photo of your ID card"}</span>
      </span>
      <span className="et-photo-plus"><FormIcon name={value ? "check" : "plus"} /></span>
    </button>
    {value ? <button type="button" className="et-photo-remove" disabled={Boolean(uploading) || busy} onClick={onRemove}>{profile ? "Remove photo" : "Remove ID photo"}</button> : null}
    {error ? <p role="alert" className="et-photo-error">{error}</p> : null}
  </div>;
}

const ROLE_CONFIG = Object.freeze({
  instructor: { label: "Instructor", plural: "Instructors", icon: "user" },
  usher: { label: "Usher", plural: "Ushers", icon: "award" },
  organizer: { label: "Organizer", plural: "Organizers", icon: "clipboard" },
});

const EMPTY_SIGNUP = Object.freeze({
  name: "",
  nationalId: "",
  phone: "",
  email: "",
  governorate: "",
  paymentMethod: "",
  instapay: "",
  wallet: "",
  station: "",
  profilePhotoDataUrl: "",
  idPhotoDataUrl: "",
  idPhotoFileName: "",
  password: "",
  confirmPassword: "",
});

function text(value) {
  return String(value ?? "").trim();
}

function normalizeId(value) {
  return normalizeRegistrationId(value).slice(0, 30);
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
    const error = new Error(text(payload?.error || payload?.message) || `Request failed with status ${response.status}.`);
    error.code = text(payload?.code);
    error.status = response.status;
    throw error;
  }
  return payload;
}

function ProfileRow({ label, value }) {
  return (
    <div className="event-team-public-profile__row">
      <span>{label}</span>
      <strong>{text(value) || "—"}</strong>
    </div>
  );
}

function ProfileEditor({ profile, onSave, onCancel }) {
  const [draft, setDraft] = useState({ name:profile.name, phone:profile.phone, governorate:profile.governorate, station:profile.station,
    paymentMethod:profile.paymentMethod || "none", instapay:profile.instapay, wallet:profile.wallet, currentPassword:"", profilePhotoDataUrl:"", removePhoto:false });
  const [email, setEmail] = useState(profile.email || "");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const photoInput = useRef(null);
  const change = (field,value) => setDraft(prev=>({...prev,[field]:value}));
  const payment=publicRegistrationPayment(draft);
  const paymentChanged=payment.ok && (payment.instapay!==profile.instapay || payment.wallet!==profile.wallet);
  const post=(action,payload)=>requestJson("/next/api/events/team/public",{method:"POST",body:JSON.stringify({action,payload})});
  async function prepare(file) {
    setBusy("photo");setError("");
    try {
      const { compressImage } = await import("./EventComponentAssetProcessing");
      const photo = await compressImage(file,{maxSide:720,targetBytes:400*1024,maxBytes:512*1024});
      setDraft(prev=>({...prev,profilePhotoDataUrl:photo.dataUrl,removePhoto:false}));
    } catch (err) {setError(err.message||"Could not prepare the photo.");}
    finally {setBusy("");}
  }
  async function save(e) {
    e.preventDefault(); if (busy || !payment.ok) return;
    setBusy("profile");setError("");setNotice("");
    try { const result=await post("update-profile",draft); onSave(result.profile); }
    catch(err){setError(err.message);} finally{setBusy("");}
  }
  async function changeEmail(e) {
    e.preventDefault(); if (busy) return;
    setBusy("email");setError("");setNotice("");
    try {
      await post("change-email",{email,currentPassword:password});
      setPassword("");setNotice("Check the new address for a confirmation link. Your email stays the same until you confirm.");
    } catch(err){setError(err.message);} finally{setBusy("");}
  }
  return <div className="et-member-body">
    {error ? <div className="et-portal-notice is-error" role="alert">{error}</div> : null}
    {notice ? <div className="et-portal-notice" role="status">{notice}</div> : null}
    <form className="et-member-edit" onSubmit={save}>
      <PhotoPicker kind="profile" inputRef={photoInput} value={draft.removePhoto ? "" : draft.profilePhotoDataUrl || profile.profilePhotoUrl}
        uploading={busy==="photo" ? "profile" : ""} busy={Boolean(busy)} onChange={prepare}
        onRemove={()=>setDraft(prev=>({...prev,profilePhotoDataUrl:"",removePhoto:true}))} />
      <Group title="Personal details" icon="user">
        <div className="et-grid">
          <Field label="Full name" wide><input required maxLength={180} autoComplete="name" value={draft.name} onChange={e=>change("name",e.target.value)} /></Field>
          <Field label="Mobile number"><input type="tel" maxLength={60} autoComplete="tel" value={draft.phone} onChange={e=>change("phone",e.target.value)} /></Field>
          <Field label="Governorate"><select aria-label="Governorate" value={draft.governorate} onChange={e=>change("governorate",e.target.value)}>
            <option value="">Select</option>{[...new Set([...GOVERNORATES,...(draft.governorate ? [draft.governorate] : [])])].map(value=><option key={value}>{value}</option>)}
          </select></Field>
          {profile.role==="instructor" ? <Field label="Stations / robotics experience" wide><textarea rows={2} maxLength={180} value={draft.station} onChange={e=>change("station",e.target.value)} /></Field> : null}
        </div>
      </Group>
      <Group title="Payment details" icon="wallet">
        <Field label="Payment method"><select value={draft.paymentMethod} onChange={e=>setDraft(prev=>({...prev,paymentMethod:e.target.value,instapay:"",wallet:""}))}>
          {EVENT_TEAM_PAYMENT_METHODS.map(m=><option value={m.key} key={m.key}>{m.label}</option>)}
        </select></Field>
        {EVENT_TEAM_PAYMENT_METHODS.filter(m=>m.field&&m.key===draft.paymentMethod).map(m=><Field key={m.key} label={m.field}>
          <input maxLength={120} required value={draft[m.key]} onChange={e=>change(m.key,e.target.value)} />
        </Field>)}
        {paymentChanged ? <Field label="Current password for payment changes"><input type="password" required maxLength={128} autoComplete="current-password" value={draft.currentPassword} onChange={e=>change("currentPassword",e.target.value)} /></Field> : null}
      </Group>
      <div className="et-edit-actions">
        <button type="button" className="event-team-public-secondary" disabled={Boolean(busy)} onClick={onCancel}>Cancel</button>
        <button type="submit" className="event-team-public-primary" disabled={Boolean(busy)||!payment.ok}>Save profile</button>
      </div>
    </form>
    <form className="et-group et-member-edit" onSubmit={changeEmail}>
      <h2>Email for sign-in recovery</h2>
      <p>{profile.recoveryEmail ? "Confirm any new address before it can receive password reset links." : "Add and confirm a private email address to enable password recovery."}</p>
      <Field label="Email address"><input type="email" required maxLength={220} autoComplete="email" value={email} onChange={e=>setEmail(e.target.value)} /></Field>
      <Field label="Current password for email changes"><input type="password" required maxLength={128} autoComplete="current-password" value={password} onChange={e=>setPassword(e.target.value)} /></Field>
      <button type="submit" className="event-team-public-secondary" disabled={Boolean(busy)||!email||!password||email.trim().toLowerCase()===profile.recoveryEmail}>Send confirmation link</button>
    </form>
  </div>;
}

export default function EventTeamPublicPortal({ role }) {
  const roleConfig = ROLE_CONFIG[role] || ROLE_CONFIG.instructor;
  const [mode, setMode] = useState("login");
  const [status, setStatus] = useState("checking");
  const [signup, setSignup] = useState({ ...EMPTY_SIGNUP });
  const [login, setLogin] = useState({ nationalId: "", password: "" });
  const [profile, setProfile] = useState(null);
  const [message, setMessage] = useState(null);
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState("");
  const [photoError, setPhotoError] = useState({});
  const [memberTab, setMemberTab] = useState("events");
  const [editing, setEditing] = useState(false);
  const [recovery, setRecovery] = useState(null);
  const [savedNote, setSavedNote] = useState("");
  const [emailForReset, setEmailForReset] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [repeatPassword, setRepeatPassword] = useState("");
  const openedAccountLink = useRef(false);
  const authHeadingRef = useRef(null);
  const focusHeadingOnModeChange = useRef(false);
  const profilePhotoRef = useRef(null);
  const photoJob = useRef(false);
  const idPhotoRef = useRef(null);

  const signupReady = useMemo(() => (
    text(signup.name)
    && signup.nationalId.length === 14
    && publicRegistrationPayment(signup).ok
    && signup.password.length >= 6
    && signup.password === signup.confirmPassword
    && !uploading
  ), [signup, uploading]);

  useEffect(() => {
    let cancelled = false;
    const readAccountLink = () => {
      const match = /^#(reset|email)=([A-Za-z0-9_-]{43})$/.exec(window.location.hash);
      if (!match) return;
      openedAccountLink.current = true;
      setMessage(null);
      setNewPassword("");
      setRepeatPassword("");
      setRecovery({ kind:match[1],token:match[2] });
      setStatus("auth");
      window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
    };
    window.addEventListener("hashchange", readAccountLink);
    readAccountLink();
    if (!openedAccountLink.current) requestJson("/next/api/events/team/public")
      .then((payload) => {
        if (cancelled || openedAccountLink.current) return;
        if (payload?.profile) {
          setProfile(payload.profile);
          setMemberTab("events");
          setStatus("profile");
        } else {
          setStatus("auth");
        }
      })
      .catch(() => {
        if (!cancelled && !openedAccountLink.current) setStatus("auth");
      });
    return () => {
      cancelled = true;
      window.removeEventListener("hashchange", readAccountLink);
    };
  }, []);

  useEffect(() => {
    if (!focusHeadingOnModeChange.current) return;
    focusHeadingOnModeChange.current = false;
    window.scrollTo({ top: 0, behavior: "instant" });
    authHeadingRef.current?.focus({ preventScroll: true });
  }, [mode]);

  function switchMode(nextMode) {
    if (busy || nextMode === mode) return;
    focusHeadingOnModeChange.current = true;
    setMode(nextMode);
    setMessage(null);
    if (nextMode === "login" && signup.nationalId && !login.nationalId) {
      setLogin((current) => ({ ...current, nationalId: normalizeId(signup.nationalId) }));
    }
  }

  function fieldChange(field) {
    return event => setSignup(current => ({ ...current, [field]: event.target.value }));
  }

  async function preparePhoto(kind, file, applyPhoto) {
    if (photoJob.current || !file) return;
    if (!PHOTO_MIMES.includes(file.type)) {
      setPhotoError(current => ({ ...current, [kind]: "Choose a PNG, JPG, or WebP image." }));
      return;
    }
    photoJob.current = true;
    setUploading(kind);
    setPhotoError(current => ({ ...current, [kind]: "" }));
    try {
      const { compressImage } = await import("./EventComponentAssetProcessing");
      const prepared = await compressImage(file, kind === "profile"
        ? { maxSide: 480, targetBytes: 380 * 1024, maxBytes: 512 * 1024 }
        : { targetBytes: 2.15 * 1024 * 1024, maxBytes: 2.4 * 1024 * 1024 });
      applyPhoto(prepared);
    } catch (error) {
      setPhotoError(current => ({ ...current, [kind]: error?.message || "Could not prepare the selected photo." }));
    } finally {
      photoJob.current = false;
      setUploading("");
    }
  }

  async function uploadIdPhoto(file) {
    await preparePhoto("id", file, prepared => setSignup(current => ({
      ...current, idPhotoDataUrl: prepared.dataUrl, idPhotoFileName: prepared.fileName || file.name,
    })));
  }

  async function uploadProfilePhoto(file) {
    await preparePhoto("profile", file, prepared => setSignup(current => ({
      ...current, profilePhotoDataUrl: prepared.dataUrl,
    })));
  }

  async function submitSignup(event) {
    event.preventDefault();
    if (busy || !signupReady || photoJob.current) return;
    const payment = publicRegistrationPayment(signup);
    setBusy(true);
    setMessage(null);
    try {
      const payload = await requestJson("/next/api/events/team/public", {
        method: "POST",
        body: JSON.stringify({
          action: "signup",
          payload: {
            role,
            ...signup,
            nationalId: normalizeId(signup.nationalId),
            phone: text(signup.phone).replace(/\s+/g, ""),
            instapay: payment.instapay,
            wallet: payment.wallet,
          },
        }),
      });
      setProfile(payload?.profile || null);
      // Drop the locally held ID image and signup password after registration.
      setSignup({ ...EMPTY_SIGNUP });
      setMemberTab("events");
      setStatus("profile");
    } catch (error) {
      if (error?.code === "ALREADY_REGISTERED" || error?.status === 409) {
        const nationalId = normalizeId(signup.nationalId);
        setLogin((current) => ({ ...current, nationalId }));
        setMode("login");
        setMessage({ type: "info", text: "This ID number is already registered. Sign in to open your data." });
      } else {
        setMessage({ type: "error", text: error?.message || "Could not complete registration." });
      }
    } finally {
      setBusy(false);
    }
  }

  async function submitLogin(event) {
    event.preventDefault();
    if (busy) return;
    const nationalId = normalizeId(login.nationalId);
    if (!nationalId || !login.password) {
      setMessage({ type: "error", text: "Enter your ID number and password." });
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      const payload = await requestJson("/next/api/events/team/public", {
        method: "POST",
        body: JSON.stringify({ action: "login", payload: { nationalId, password: login.password } }),
      });
      setProfile(payload?.profile || null);
      setMemberTab("events");
      setStatus("profile");
    } catch (error) {
      setMessage({ type: "error", text: error?.message || "Could not sign in." });
    } finally {
      setBusy(false);
    }
  }

  async function logout() {
    if (busy) return;
    setBusy(true);
    try {
      await requestJson("/next/api/events/team/public", {
        method: "POST",
        body: JSON.stringify({ action: "logout" }),
      });
    } catch {}
    setProfile(null);
    setEditing(false);
    setSavedNote("");
    setLogin({ nationalId: "", password: "" });
    setMode("login");
    setStatus("auth");
    setMessage(null);
    setBusy(false);
  }

  async function submitRecovery(e) {
    e.preventDefault();
    if (!recovery || busy || (recovery.kind==="reset" && (newPassword.length<8 || newPassword!==repeatPassword))) return;
    setBusy(true);setMessage(null);
    try {
      const action = recovery.kind==="reset" ? "reset-password" : recovery.kind==="email" ? "confirm-email" : "forgot";
      await requestJson("/next/api/events/team/public",{method:"POST",body:JSON.stringify({
        action,payload:{ token:recovery.token,email:emailForReset,password:recovery.kind==="reset" ? newPassword : undefined },
      })});
      setNewPassword("");setRepeatPassword("");setEmailForReset("");setLogin({nationalId:"",password:""});
      setRecovery(null);setMode("login");setStatus("auth");setProfile(null);setEditing(false);
      setMessage({type:"info",text:action==="forgot" ? "If the address is registered, you’ll receive a reset link. Check your inbox and spam folder." :
        action==="confirm-email" ? "Email confirmed. Sign in again to continue." : "Password updated. Sign in with your new password."});
    } catch(err){setMessage({type:"error",text:err.message});} finally{setBusy(false);}
  }

  return (
    <main className="event-team-public-page">
      <link rel="stylesheet" href="/next/css/event-team-public.css?v=team-member-portal-v1" precedence="erp-detail" />
      <section className="event-team-public-shell">
        {recovery ? <section className="event-team-public-card">
          <header className="et-hero"><span><FormIcon name="lock" /> Event Team</span>
            <h1>{recovery.kind==="email" ? "Confirm your email" : "Reset your password"}</h1>
            <p>{recovery.kind==="forgot" ? "Enter the email saved on your Event Team account." : "This link is private and can only be used once."}</p>
          </header>
          <form className="event-team-public-form et-recovery-form" onSubmit={submitRecovery}>
            {message ? <p role="alert" className="et-portal-notice is-error">{message.text}</p> : null}
            {recovery.kind==="forgot" ? <Field label="Email address"><input required type="email" autoComplete="email" maxLength={220} value={emailForReset} onChange={e=>setEmailForReset(e.target.value)} /></Field> : null}
            {recovery.kind==="reset" ? <>
              <PasswordField id="et-reset-password" label="New password" minLength={8} value={newPassword} onChange={e=>setNewPassword(e.target.value)} placeholder="At least 8 characters" />
              <PasswordField id="et-reset-repeat" label="Confirm new password" minLength={8} value={repeatPassword} onChange={e=>setRepeatPassword(e.target.value)} error={repeatPassword&&newPassword!==repeatPassword} />
            </> : null}
            <button type="submit" className="event-team-public-primary" disabled={busy||(recovery.kind==="reset" && (newPassword.length<8||newPassword!==repeatPassword))}>{busy ? "Please wait…" : recovery.kind==="reset" ? "Set new password" : recovery.kind==="email" ? "Confirm email" : "Email me a reset link"}</button>
            <button type="button" className="et-text-button" disabled={busy} onClick={()=>{setRecovery(null);setMessage(null);setNewPassword("");setRepeatPassword("");}}>Back to sign in</button>
          </form>
        </section> : status === "checking" ? (
          <section className="event-team-public-card event-team-public-loading" aria-live="polite">
            <span className="event-team-public-spinner" />
            <strong>Opening your registration portal...</strong>
          </section>
        ) : status === "profile" && profile ? (
          <section className="event-team-public-card event-team-public-profile">
            <div className="event-team-public-card__head">
              <div>
                <small>Event Team Portal</small>
                <h1>{profile.name || "Registration details"}</h1>
              </div>
              {profile.profilePhotoUrl ? <img className="et-profile-avatar" src={profile.profilePhotoUrl} alt="Your profile photo" referrerPolicy="no-referrer" />
                : <span className="event-team-public-success"><EventIcon name="check-circle" /></span>}
            </div>

            <div className="event-team-public-profile__badge">
              <EventIcon name={ROLE_CONFIG[profile.role]?.icon || roleConfig.icon} />
              <span>{ROLE_CONFIG[profile.role]?.label || roleConfig.label}</span>
              <b>{profile.isActive === false ? "Inactive" : "Registered"}</b>
            </div>

            <div className="event-team-public-switch" role="group" aria-label="Member portal">
              <button type="button" className={memberTab==="events" ? "is-active" : ""} aria-pressed={memberTab==="events"} disabled={editing} onClick={()=>setMemberTab("events")}>Events</button>
              <button type="button" className={memberTab==="profile" ? "is-active" : ""} aria-pressed={memberTab==="profile"} onClick={()=>setMemberTab("profile")}>My profile</button>
            </div>
            {memberTab==="events" ? <EventTeamMemberCalendar requestJson={requestJson} /> : editing ? <ProfileEditor profile={profile}
              onSave={next=>{setProfile(next);setEditing(false);setSavedNote("Your profile was updated.");}}
              onCancel={()=>setEditing(false)} /> : <>
            {savedNote ? <p className="et-portal-notice" role="status">{savedNote}</p> : null}
            <div className="event-team-public-profile__grid">
              <ProfileRow label="ID number" value={profile.nationalId ? "•••• " + profile.nationalId.slice(-4) : ""} />
              <ProfileRow label="Phone" value={profile.phone} />
              <ProfileRow label="Email" value={profile.email} />
              <ProfileRow label="Governorate" value={profile.governorate} />
              {profile.paymentMethod === "none" ? <ProfileRow label="Payment details" value="No payment method" /> : <>
                <ProfileRow label="InstaPay" value={profile.instapay} />
                <ProfileRow label="Wallet" value={profile.wallet} />
              </>}
              {profile.role === "instructor" ? <ProfileRow label="Station" value={profile.station} /> : null}
            </div>

            {profile.idPhotoUrl ? (
              <a className="event-team-public-id-preview" href={profile.idPhotoUrl} target="_blank" rel="noreferrer">
                <img src={profile.idPhotoUrl} alt="Uploaded ID" />
                <span>View uploaded ID</span>
                <EventIcon name="external-link" />
              </a>
            ) : null}

            <button type="button" className="event-team-public-primary event-team-public-logout" onClick={()=>{setSavedNote("");setEditing(true);}}>Edit profile</button>
            </>}
            <button type="button" className="event-team-public-secondary event-team-public-logout" onClick={logout} disabled={busy||editing}>
              {busy ? "Signing out..." : "Sign out"}
            </button>
          </section>
        ) : (
          <section className="event-team-public-card">
            <header className="et-hero">
              <span><EventIcon name={roleConfig.icon} />{roleConfig.label}</span>
              <h1 ref={authHeadingRef} tabIndex={-1}>{mode === "signup" ? "Join the Event Team" : "Sign in to your profile"}</h1>
              <p>{mode === "signup" ? `Create your ${roleConfig.label.toLowerCase()} profile for upcoming events.` : "Welcome back to the Event Team."}</p>
            </header>

            <div className="event-team-public-switch" role="group" aria-label="Registration mode">
              <button type="button" className={mode === "login" ? "is-active" : ""} disabled={busy} aria-pressed={mode === "login"} onClick={() => switchMode("login")}>Sign in</button>
              <button type="button" className={mode === "signup" ? "is-active" : ""} disabled={busy} aria-pressed={mode === "signup"} onClick={() => switchMode("signup")}>Sign up</button>
            </div>

            {message ? <div role={message.type === "error" ? "alert" : "status"} className={`et-portal-notice is-${message.type || "info"}`}>{message.text}</div> : null}

            {mode === "signup" ? (
              <form className="et-register-form" onSubmit={submitSignup} aria-busy={busy}>
                <PhotoPicker kind="profile" inputRef={profilePhotoRef} value={signup.profilePhotoDataUrl} uploading={uploading} busy={busy} error={photoError.profile}
                  onChange={uploadProfilePhoto} onRemove={() => setSignup(current => ({ ...current, profilePhotoDataUrl: "" }))} />
                <Group title="Personal details" icon="user">
                  <div className="et-grid">
                    <Field label="Full name *" wide><input required value={signup.name} onChange={fieldChange("name")} maxLength={180} autoComplete="name" placeholder="Enter your full name" /></Field>
                    <Field label="Email" wide><input type="email" value={signup.email} onChange={fieldChange("email")} maxLength={220} autoComplete="email" placeholder="name@example.com" /></Field>
                    <Field label="Mobile number"><input type="tel" value={signup.phone} onChange={fieldChange("phone")} maxLength={60} autoComplete="tel" placeholder="01XXXXXXXXX" /></Field>
                    <Field label="Governorate"><select aria-label="Governorate" value={signup.governorate} onChange={fieldChange("governorate")} autoComplete="address-level1"><option value="">Select</option>{GOVERNORATES.map(value => <option key={value}>{value}</option>)}</select></Field>
                  </div>
                </Group>
                {role === "instructor" ? <Group title="Experience" icon="star">
                  <Field label="Stations / robotics experience"><textarea rows={2} value={signup.station} onChange={fieldChange("station")} maxLength={180} placeholder="e.g. Arduino, Robotics, 3D Printing" /></Field>
                </Group> : null}
                <Group title="Identity verification" icon="id">
                  <div className="et-id-field">
                    <Field label="National ID number *">
                      <input required inputMode="numeric" autoComplete="off" pattern="[0-9]{14}" aria-describedby="et-id-guide"
                        value={signup.nationalId} onChange={event => setSignup(current => ({ ...current, nationalId: normalizeRegistrationId(event.target.value).slice(0, 14) }))} placeholder="Enter 14 digits" />
                      <small id="et-id-guide">Use the number on your national ID card.</small>
                    </Field>
                    <img className="et-id-example" src="/next/images/event-team-id-example.svg?v=1" width="123" height="59" alt="Sample national ID card with the number highlighted" />
                  </div>
                  <PhotoPicker kind="id" inputRef={idPhotoRef} value={signup.idPhotoDataUrl} uploading={uploading} busy={busy} error={photoError.id}
                    onChange={uploadIdPhoto} onRemove={() => setSignup(current => ({ ...current, idPhotoDataUrl: "", idPhotoFileName: "" }))} />
                </Group>
                <Group title="Account security" icon="lock">
                  <div className="et-grid et-password-grid">
                    <PasswordField id="et-password" label="Password" value={signup.password} onChange={fieldChange("password")} placeholder="At least 6 characters" />
                    <PasswordField id="et-password-repeat" label="Confirm password" value={signup.confirmPassword} onChange={fieldChange("confirmPassword")} placeholder="Repeat password" error={signup.confirmPassword && signup.password !== signup.confirmPassword} />
                  </div>
                </Group>
                <fieldset className="et-group et-payment">
                  <legend className="et-sr">Payment details (required)</legend>
                  <div className="et-payment-heading"><span><FormIcon name="wallet" /></span><div><h2>Payment details <b>Required</b></h2><p>Choose one payment method.</p></div></div>
                  <div className="et-payment-choices">
                    {EVENT_TEAM_PAYMENT_METHODS.map(method => <label key={method.key} className={`et-payment-choice${method.key === "none" ? " et-payment-choice--wide" : ""}`}>
                      <input type="radio" name="paymentMethod" value={method.key} checked={signup.paymentMethod === method.key} required
                        onChange={() => setSignup(current => ({ ...current, paymentMethod: method.key, instapay: "", wallet: "" }))} />
                      <span className="et-payment-marker"><EventIcon name="check" /></span><span>{method.label}</span>
                    </label>)}
                  </div>
                  {signup.paymentMethod === "none" ? <p className="et-payment-note">You can still create a profile.</p> : EVENT_TEAM_PAYMENT_METHODS.filter(method => method.field && method.key === signup.paymentMethod).map(method =>
                    <Field key={method.key} label={`${method.field} *`}><input required maxLength={120} inputMode={method.key === "wallet" ? "tel" : "text"} autoComplete="off" value={signup[method.key]} onChange={fieldChange(method.key)} placeholder={`Enter your ${method.field}`} /></Field>
                  )}
                </fieldset>
                <button type="submit" className="event-team-public-primary" disabled={!signupReady || busy}>
                  {busy ? "Creating your profile..." : <>Create profile <FormIcon name="arrow" /></>}
                </button>
                <p className="event-team-public-footnote">Already registered? <button type="button" onClick={() => switchMode("login")}>Sign in</button></p>
              </form>
            ) : (
              <form className="event-team-public-form event-team-public-form--login" onSubmit={submitLogin}>
                <label className="event-team-public-field event-team-public-field--wide">
                  <span>ID number</span>
                  <input inputMode="numeric" value={login.nationalId} onChange={(event) => setLogin((current) => ({ ...current, nationalId: normalizeId(event.target.value) }))} autoComplete="username" placeholder="Enter your ID number" />
                </label>
                <label className="event-team-public-field event-team-public-field--wide">
                  <span>Password</span>
                  <input type="password" value={login.password} onChange={(event) => setLogin((current) => ({ ...current, password: event.target.value }))} autoComplete="current-password" placeholder="Your password" />
                </label>
                <button type="submit" className="event-team-public-primary event-team-public-field--wide" disabled={busy || !normalizeId(login.nationalId) || !login.password}>
                  {busy ? "Signing in..." : "Sign in"}
                </button>
                <button type="button" className="et-text-button" disabled={busy} onClick={()=>{setMessage(null);setRecovery({kind:"forgot"});}}>Forgot password?</button>
                <p className="event-team-public-footnote event-team-public-field--wide">Don’t have an account? <button type="button" onClick={() => switchMode("signup")} disabled={busy}>Sign up</button></p>
              </form>
            )}
          </section>
        )}

        <footer className="event-team-public-footer">Pyramakerz · Event Team</footer>
      </section>
    </main>
  );
}

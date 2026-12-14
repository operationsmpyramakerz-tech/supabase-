import EventIcon from "./EventIcon";
import { PHOTO_MIMES } from "../../lib/event-team-form-fields.mjs";

export function FormIcon({ name }) {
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

export function PhotoPicker({ kind, placement, inputRef, value, uploading, busy, error, required = false, validation, validationMessage, onChange, onRemove }) {
  const profile = kind === "profile";
  const title = uploading === kind ? "Preparing..." : value ? (profile ? "Replace photo" : "Replace ID photo") : (profile ? "Add a photo" : "Add ID photo");
  const fileInput = <input ref={inputRef} type="file" hidden accept={PHOTO_MIMES.join(",")} aria-label={profile ? "Choose profile photo" : "Choose ID photo"}
    onChange={event => { const file = event.target.files?.[0]; event.target.value = ""; if (file) onChange(file); }} />;
  if (profile && placement === "header") {
    const disabled = Boolean(uploading) || busy;
    return <>
      {fileInput}
      <button type="button" className="event-team-add-avatar" disabled={disabled}
        aria-label={value ? "Replace profile image" : "Upload profile image"} {...validation} onClick={() => inputRef.current?.click()}>
        {value ? <><img src={value} alt="" /><span><FormIcon name="camera" /></span></> : <FormIcon name="camera" />}
      </button>
      <p className="event-team-add-photo-caption" aria-live="polite">
        {uploading ? "Preparing photo…" : value ? "Profile image selected" : (required ? "Upload profile image · Required" : "Upload profile image · Optional")}
      </p>
      {value ? <button type="button" className="event-team-add-photo-remove" disabled={disabled} onClick={onRemove}>Remove photo</button> : null}
      {validationMessage ? <p id={validation?.["aria-describedby"]} className="et-photo-error">{validationMessage}</p> : null}
      {error ? <p role="alert" className="et-photo-error">{error}</p> : null}
    </>;
  }
  return <div className={profile ? "et-photo-picker et-group et-profile-photo" : "et-photo-picker"}>
    {fileInput}
    <button type="button" className={profile ? "et-photo-action et-photo-action--profile" : "et-photo-action et-photo-action--id"}
      disabled={Boolean(uploading) || busy} {...validation} onClick={() => inputRef.current?.click()}>
      <span className="et-photo-symbol">{profile ? <>
        {value ? <img src={value} alt="" /> : <EventIcon name="user" />}
        <span><FormIcon name="camera" /></span>
      </> : <FormIcon name="id" />}</span>
      <span className="et-photo-copy">
        {profile ? <small>Profile photo · Optional</small> : null}<strong>{title}{required && !value ? " *" : ""}</strong>
        <span>{profile ? "Take a photo or choose one" : value ? "Photo ready to upload" : "Take or choose a photo of your ID card"}</span>
      </span>
      <span className="et-photo-plus"><FormIcon name={value ? "check" : "plus"} /></span>
    </button>
    {value ? <button type="button" className="et-photo-remove" disabled={Boolean(uploading) || busy} onClick={onRemove}>{profile ? "Remove photo" : "Remove ID photo"}</button> : null}
    {validationMessage ? <p id={validation?.["aria-describedby"]} className="et-photo-error">{validationMessage}</p> : null}
    {error ? <p role="alert" className="et-photo-error">{error}</p> : null}
  </div>;
}

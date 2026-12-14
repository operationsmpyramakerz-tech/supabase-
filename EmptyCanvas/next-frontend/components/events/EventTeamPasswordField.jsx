"use client";

import { useState } from "react";
import { FormIcon } from "./EventTeamPhotoPicker";

export function PasswordField({ id, label, placeholder, value, onChange, error, validation, validationMessage, minLength = 6 }) {
  const [show, setShow] = useState(false);
  return <div className="event-team-public-field">
    <label htmlFor={id}>{label} *</label>
    <div className="et-password">
      <input id={id} required minLength={minLength} maxLength={128} type={show ? "text" : "password"} placeholder={placeholder} value={value} onChange={onChange} autoComplete="new-password" {...validation} />
      <button type="button" aria-label={`${show ? "Hide" : "Show"} ${label.toLowerCase()}`} aria-pressed={show} onClick={() => setShow(!show)}><FormIcon name="eye" /></button>
    </div>
    {validationMessage || error ? <small id={validation?.["aria-describedby"]} className="event-team-public-field-error">{validationMessage || "Passwords do not match."}</small> : null}
  </div>;
}

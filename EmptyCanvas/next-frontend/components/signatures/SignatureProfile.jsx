"use client";

import { useEffect, useRef, useState, useId } from "react";
import styles from "./SignatureProfile.module.css";

const WIDTH = 480;
const HEIGHT = 180;
const ENDPOINT = "/next/api/account/signature";

async function signatureRequest(options = {}, preview = false) {
  const response = await fetch(ENDPOINT + (preview ? "?preview=1" : ""), {
    credentials: "same-origin", cache: "no-store", ...options,
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || !payload.ok) throw Object.assign(new Error(payload.error || "Signature service is unavailable."), { status: response.status });
  return payload.signature;
}

function SignatureIcon({ size = 22 }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m3 17 3.5-1 12-12a2.1 2.1 0 0 1 3 3L9.5 19 6 20Z"/><path d="m16 6 3 3M3 22h18"/></svg>;
}

// Keep ink decoration separate from the canvas: only the user's strokes are saved.
function SignatureMark({ size = 22 }) {
  return <svg width={size} height={size} viewBox="0 0 40 28" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 17c9-5 17-1 24-3 6-2 11-7 9-10-3-4-13 7-16 13-2 4-3 7-1 7 3 0 6-8 9-11"/></svg>;
}

function DialogIcon({ name, size = 18 }) {
  const paths = {
    shield: <><path d="M12 22s8-4 8-11V5l-8-3-8 3v6c0 7 8 11 8 11Z"/><path d="m9 12 2 2 4-4"/></>,
    check: <path d="m5 12 4 4L19 6"/>,
    upload: <><path d="M12 16V3m-5 5 5-5 5 5"/><path d="M4 14v5a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5"/></>,
    erase: <><path d="m4 14 9-10a2 2 0 0 1 3 0l4 4a2 2 0 0 1 0 3l-9 10H8l-4-4a2 2 0 0 1 0-3Z"/><path d="m9 9 7 7M11 21h10"/></>,
    lock: <><rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></>,
    eye: <><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></>,
    eyeOff: <><path d="m3 3 18 18M10 5.2a11 11 0 0 1 2-.2c6.4 0 10 7 10 7a19 19 0 0 1-3 3.7M6.2 6.2C3.5 8.1 2 12 2 12s3.6 7 10 7a10 10 0 0 0 4.1-.9"/><path d="M10 10a3 3 0 0 0 4 4"/></>,
  };
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]}</svg>;
}

function position(event, canvas) {
  const bounds = canvas.getBoundingClientRect();
  return { x: (event.clientX - bounds.left) * WIDTH / bounds.width, y: (event.clientY - bounds.top) * HEIGHT / bounds.height };
}

function canvasAlpha(canvas) {
  const pixels = canvas.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, WIDTH, HEIGHT).data;
  let alpha = "";
  for (let i = 3; i < pixels.length; i += 4) alpha += String.fromCharCode(pixels[i]);
  return btoa(alpha);
}

async function importSignature(file, canvas) {
  if (!file || !["image/png", "image/jpeg", "image/webp"].includes(file.type)) throw new Error("Choose a PNG, JPG or WEBP image.");
  if (file.size > 8 * 1024 * 1024) throw new Error("Choose an image smaller than 8 MB.");
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    if (!image.naturalWidth || !image.naturalHeight || image.naturalWidth * image.naturalHeight > 20000000) throw new Error("Image dimensions are too large.");
    const sample = document.createElement("canvas");
    const scale = Math.min(1, 1200 / Math.max(image.naturalWidth, image.naturalHeight));
    sample.width = Math.max(1, Math.round(image.naturalWidth * scale));
    sample.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = sample.getContext("2d", { willReadFrequently: true });
    context.drawImage(image, 0, 0, sample.width, sample.height);
    const frame = context.getImageData(0, 0, sample.width, sample.height);
    const data = frame.data;
    let left = sample.width, right = -1, top = sample.height, bottom = -1;
    for (let i = 0; i < data.length; i += 4) {
      const darkness = (255 - (data[i] * .2126 + data[i + 1] * .7152 + data[i + 2] * .0722)) * data[i + 3] / 255;
      const alpha = darkness < 32 ? 0 : Math.round(Math.min(255, (darkness - 24) * 1.35));
      data[i] = data[i + 1] = data[i + 2] = 0;
      data[i + 3] = alpha;
      if (alpha > 60) {
        const x = (i / 4) % sample.width, y = Math.floor((i / 4) / sample.width);
        left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y);
      }
    }
    if (right <= left || bottom <= top) throw new Error("No clear signature found. Use dark ink on white or transparent paper.");
    context.putImageData(frame, 0, 0);
    const w = right - left + 1, h = bottom - top + 1;
    const pad = 15, ratio = Math.min((WIDTH - 2 * pad) / w, (HEIGHT - 2 * pad) / h);
    const out = canvas.getContext("2d", { willReadFrequently: true });
    out.clearRect(0, 0, WIDTH, HEIGHT);
    out.drawImage(sample, left, top, w, h, (WIDTH - w * ratio) / 2, (HEIGHT - h * ratio) / 2, w * ratio, h * ratio);
  } finally { URL.revokeObjectURL(url); }
}

function SignatureDialog({ signature, onClose, onSaved }) {
  const dialog = useRef(null);
  const canvas = useRef(null);
  const drawing = useRef(null);
  const [mode, setMode] = useState("draw");
  const [hasInk, setHasInk] = useState(false);
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState("");
  const titleId = useId();
  const passwordId = useId();
  const replacing = Boolean(signature?.version);
  useEffect(() => {
    const node = dialog.current;
    if (node && !node.open) node.showModal();
    return () => { if (node?.open) node.close(); };
  }, []);

  function clearCanvas() {
    const target = canvas.current;
    if (target) target.getContext("2d", { willReadFrequently: true }).clearRect(0, 0, WIDTH, HEIGHT);
    drawing.current = null; setHasInk(false); setError("");
  }

  function selectMode(value) {
    if (busy || importing || mode === value) return;
    clearCanvas(); setMode(value);
  }

  function pointerDown(event) {
    if (mode !== "draw" || busy || drawing.current || (event.pointerType === "mouse" && event.button !== 0)) return;
    event.preventDefault();
    const target = event.currentTarget;
    target.setPointerCapture(event.pointerId);
    const point = position(event, target);
    const context = target.getContext("2d", { willReadFrequently: true });
    context.fillStyle = "#000";
    context.beginPath(); context.arc(point.x, point.y, 1.75, 0, Math.PI * 2); context.fill();
    drawing.current = { id: event.pointerId, ...point };
    setHasInk(true); setError("");
  }

  function pointerMove(event) {
    if (drawing.current?.id !== event.pointerId) return;
    event.preventDefault();
    const target = event.currentTarget;
    const point = position(event, target);
    const context = target.getContext("2d", { willReadFrequently: true });
    context.strokeStyle = "#000"; context.lineWidth = 3.5; context.lineCap = "round"; context.lineJoin = "round";
    context.beginPath(); context.moveTo(drawing.current.x, drawing.current.y); context.lineTo(point.x, point.y); context.stroke();
    drawing.current = { id: event.pointerId, ...point };
  }

  function stopDrawing(event) {
    if (drawing.current?.id === event.pointerId) drawing.current = null;
  }

  async function chooseImage(event) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || busy || importing) return;
    setImporting(true); clearCanvas();
    try {
      await importSignature(file, canvas.current);
      setHasInk(true);
    } catch (e) { setError(e.message || "Image could not be opened."); }
    finally { setImporting(false); }
  }

  async function save(event) {
    event.preventDefault();
    if (!hasInk || busy || importing || (replacing && !password.trim())) return;
    setBusy(true); setError("");
    try {
      const next = await signatureRequest({
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ alpha: canvasAlpha(canvas.current), expectedVersion: signature.version ?? null, method: mode, ...(replacing ? { currentPassword: password } : {}) }),
      });
      setPassword("");
      onSaved(next);
    } catch (e) { setError(e.message || "Could not save signature."); }
    finally { setBusy(false); }
  }

  return <dialog ref={dialog} className={styles.dialog} aria-labelledby={titleId} onCancel={(event) => { event.preventDefault(); if (!busy && !importing) onClose(); }}>
    <div className={styles.topIcon}><SignatureMark size={40}/></div>
    <form className={styles.sheet} onSubmit={save}>
      <div className={styles.sheetBody}>
        <header className={styles.header}>
          <h2 id={titleId}>{replacing ? "Update Signature" : "Create Signature"}</h2>
        </header>
        <div className={styles.notice}><DialogIcon name="shield" size={18}/><span>{replacing ? "Previous signature will be preserved." : "Register the signature you will use for approvals."}</span></div>
        {signature?.image ? <div className={styles.current}>
          <div className={styles.currentHead}><strong>Current signature</strong><span className={styles.savedBadge}><DialogIcon name="check" size={14}/>Saved</span></div>
          <img src={signature.image} alt="Your saved signature" />
        </div> : null}
        <div className={styles.newSignature}>
          <h3>New signature</h3>
          <div className={styles.tabs} role="group" aria-label="Signature method">
            <button type="button" className={mode === "draw" ? styles.active : ""} aria-pressed={mode === "draw"} onClick={() => selectMode("draw")} disabled={busy || importing}><SignatureMark size={24}/>Draw</button>
            <button type="button" className={mode === "upload" ? styles.active : ""} aria-pressed={mode === "upload"} onClick={() => selectMode("upload")} disabled={busy || importing}><DialogIcon name="upload"/>Upload image</button>
          </div>
        </div>
        <div className={styles.preview} data-mode={mode}>
          <canvas ref={canvas} width={WIDTH} height={HEIGHT} className={mode === "draw" ? styles.drawing : ""} onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={stopDrawing} onPointerCancel={stopDrawing} onLostPointerCapture={stopDrawing} aria-label={mode === "draw" ? "Draw your signature here" : "Signature image preview"}/>
          {mode === "draw" && <div className={styles.baseline} aria-hidden="true"/>}
          {mode === "draw" && !hasInk && <div className={styles.hint}><SignatureMark size={37}/><span>Sign here</span></div>}
          {mode === "upload" && <label className={styles.uploadTarget} data-disabled={busy || importing} title={hasInk ? "Choose another image" : undefined}>
            <input type="file" accept="image/png,image/jpeg,image/webp" aria-label={hasInk ? "Choose another image" : "Choose image"} onChange={chooseImage} disabled={busy || importing}/>
            {!hasInk && <span className={styles.uploadCue} aria-hidden="true">
              <span className={styles.uploadIcon}><DialogIcon name="upload" size={28}/></span>
              <strong>{importing ? "Preparing image…" : "Choose image"}</strong>
              <small>PNG, JPG or WEBP</small>
            </span>}
          </label>}
          <button type="button" className={styles.clear} onClick={clearCanvas} disabled={busy || importing || !hasInk}><DialogIcon name="erase" size={16}/>Clear</button>
        </div>
        {mode === "draw" && <div className={styles.tools}><small>Use your finger, mouse or pen.</small></div>}
        {replacing && <div className={styles.password}>
          <label htmlFor={passwordId}>Current password</label>
          <div className={styles.passwordField}>
            <span aria-hidden="true" className={styles.lock}><DialogIcon name="lock" size={19}/></span>
            <input id={passwordId} type={showPassword ? "text" : "password"} autoComplete="current-password" placeholder="Enter your current password" value={password} onChange={(event) => setPassword(event.target.value)} required maxLength={128} disabled={busy}/>
            <button type="button" className={styles.eye} aria-label={showPassword ? "Hide password" : "Show password"} aria-pressed={showPassword} onClick={() => setShowPassword(value => !value)} disabled={busy}><DialogIcon name={showPassword ? "eyeOff" : "eye"} size={20}/></button>
          </div>
        </div>}
        {error && <p className={styles.error} role="alert">{error}</p>}
      </div>
      <div className={styles.actions}>
        <button type="button" disabled={busy || importing} onClick={onClose}>Cancel</button>
        <button type="submit" disabled={busy || importing || !hasInk || (replacing && !password.trim())}>{busy ? "Saving…" : "Save Signature"}</button>
      </div>
    </form>
  </dialog>;
}

export default function SignatureProfile() {
  const [signature, setSignature] = useState(null);
  const [error, setError] = useState("");
  const [opening, setOpening] = useState(false);
  const [editor, setEditor] = useState(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    let live = true;
    signatureRequest().then(result => { if (live) setSignature(result); }).catch(e => { if (live) setError(e.message); });
    return () => { live = false; };
  }, []);

  async function open() {
    if (opening) return;
    setOpening(true); setError(""); setSaved(false);
    try {
      const value = await signatureRequest({}, true);
      const { image, ...metadata } = value;
      setSignature(metadata);
      setEditor(value);
    } catch (e) { setError(e.message); }
    finally { setOpening(false); }
  }

  return <>
    <button className="profile-settings-row" type="button" onClick={open} disabled={opening} aria-label="Manage personal signature">
      <span className="profile-settings-row-icon" aria-hidden="true"><SignatureIcon size={19}/></span>
      <span className="profile-settings-row-copy"><strong>Signature</strong><small>{opening ? "Loading…" : error ? "Unavailable · Tap to retry" : signature ? signature.version ? "Registered" : "Not registered" : "Checking…"}</small></span>
      <span className="profile-settings-chevron" aria-hidden="true"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m9 18 6-6-6-6"/></svg></span>
    </button>
    {error && <p className={styles.inlineError} role="alert">{error}</p>}
    {saved && <p className={styles.success} role="status">Signature saved successfully.</p>}
    {editor && <SignatureDialog signature={editor} onClose={() => setEditor(null)} onSaved={(next) => { setEditor(null); setSignature(next); setSaved(true); }}/>}
  </>;
}

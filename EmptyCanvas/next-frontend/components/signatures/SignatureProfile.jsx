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
  const [busy, setBusy] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState("");
  const titleId = useId();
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
    <div className={styles.topIcon}><SignatureIcon size={29}/></div>
    <form className={styles.sheet} onSubmit={save}>
      <header className={styles.header}>
        <h2 id={titleId}>{replacing ? "Update Signature" : "Create Signature"}</h2>
        <p>{replacing ? "Your previous signature will be preserved." : "Register the signature you will use for approvals."}</p>
      </header>
      {signature?.image ? <div className={styles.current}><small>Current signature</small><img src={signature.image} alt="Your saved signature" /></div> : null}
      <div className={styles.tabs} role="group" aria-label="Signature method">
        <button type="button" className={mode === "draw" ? styles.active : ""} aria-pressed={mode === "draw"} onClick={() => selectMode("draw")} disabled={busy || importing}>Draw</button>
        <button type="button" className={mode === "upload" ? styles.active : ""} aria-pressed={mode === "upload"} onClick={() => selectMode("upload")} disabled={busy || importing}>Upload image</button>
      </div>
      <div className={styles.preview}>
        <canvas ref={canvas} width={WIDTH} height={HEIGHT} className={mode === "draw" ? styles.drawing : ""} onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={stopDrawing} onPointerCancel={stopDrawing} onLostPointerCapture={stopDrawing} aria-label={mode === "draw" ? "Draw your signature here" : "Signature image preview"}/>
        {!hasInk && <div className={styles.hint}>{importing ? "Preparing image…" : mode === "draw" ? "Sign here" : "Upload a clear signature"}</div>}
      </div>
      <div className={styles.tools}>
        {mode === "upload" ? <label className={styles.upload}>Choose image<input type="file" accept="image/png,image/jpeg,image/webp" onChange={chooseImage} disabled={busy || importing}/></label> : <small>Use your finger, mouse or pen.</small>}
        <button type="button" className={styles.clear} onClick={clearCanvas} disabled={busy || importing || !hasInk}>Clear</button>
      </div>
      {replacing && <label className={styles.password}>Current password<input type="password" autoComplete="current-password" placeholder="Enter your current password" value={password} onChange={(event) => setPassword(event.target.value)} required maxLength={128} disabled={busy}/></label>}
      {error && <p className={styles.error} role="alert">{error}</p>}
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

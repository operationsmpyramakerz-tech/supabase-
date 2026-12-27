"use client";

import { useId, useEffect, useRef, useState } from "react";
import EventIcon from "./EventIcon";
import { DeleteConfirmDialog } from "../shared/SystemDeleteDialogs";

function text(value) {
  return String(value ?? "").trim();
}

function number(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function money(value) {
  return new Intl.NumberFormat("en-EG", {
    style: "currency",
    currency: "EGP",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Math.max(0, number(value)));
}

function safeUrl(value) {
  const raw = text(value);
  if (!raw) return "";
  try {
    const url = new URL(raw);
    return ["http:", "https:"].includes(url.protocol) ? url.href : "";
  } catch {
    return "";
  }
}

function fileExtension(name) {
  const match = text(name).toLowerCase().match(/\.([a-z0-9]{1,8})$/);
  return match ? match[1] : "";
}

function attachmentLabel(file = {}) {
  const ext = fileExtension(file?.name);
  if (ext) return ext.toUpperCase();
  const mime = text(file?.mime || file?.type);
  return mime ? mime.split("/").pop().toUpperCase() : "FILE";
}

function normalizeAttachment(value) {
  const url = safeUrl(value?.url || value?.fileUrl || value?.file_url);
  if (!url) return null;
  return {
    url,
    name: text(value?.name || value?.fileName || value?.file_name) || "Attachment",
    mime: text(value?.mime || value?.type),
    size: Math.max(0, number(value?.size)),
  };
}

function ModernDropdown({ value, options = [], onChange, disabled = false, ariaLabel = "Choose option" }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef(null);
  const normalized = Array.isArray(options) ? options : [];
  const selected = normalized.find((option) => String(option?.value) === String(value));

  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (event) => {
      if (rootRef.current && !rootRef.current.contains(event.target)) setOpen(false);
    };
    const onKeyDown = (event) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <div className={`next-event-modern-select${open ? " is-open" : ""}`} ref={rootRef}>
      <button
        type="button"
        className="next-event-modern-select__trigger"
        onClick={() => !disabled && setOpen((current) => !current)}
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-label={ariaLabel}
        disabled={disabled}
      >
        <span>{selected?.label || "Select"}</span>
        <span className="next-event-modern-select__chevron" aria-hidden="true" />
      </button>
      {open ? (
        <div className="next-event-modern-select__menu" role="listbox" aria-label={ariaLabel}>
          {normalized.map((option) => {
            const optionValue = String(option?.value ?? "");
            const active = optionValue === String(value);
            return (
              <button
                type="button"
                role="option"
                aria-selected={active}
                className={`next-event-modern-select__option${active ? " is-selected" : ""}${option?.special ? " is-special" : ""}`}
                key={optionValue}
                onClick={() => { onChange(optionValue); setOpen(false); }}
              >
                <span>{option?.label || optionValue}</span>
                {active ? <EventIcon name="check" /> : null}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

function ComponentFormSection({ title, icon, count, initiallyOpen = false, children }) {
  const [open, setOpen] = useState(initiallyOpen);
  return (
    <details open={open} onToggle={event => setOpen(event.currentTarget.open)} className={`component-add-disclosure${count !== undefined ? " has-count" : ""}`}>
      <summary>
        <span className="component-add-disclosure-icon"><EventIcon name={icon} /></span>
        <span>{title}</span>
        {count !== undefined ? <span className="component-add-disclosure-count">{count}</span> : null}
        <EventIcon name="chevron-down" className="component-add-disclosure-chevron" />
      </summary>
      <div className="component-add-disclosure-content">{children}</div>
    </details>
  );
}

// Use the same upload control for both asset types; file input accepts many items.
function ComponentAssetUploader({ photo = false, busy, uploadingName, uploadPercent = 0, uploadPosition = "", onAssets }) {
  const inputRef = useRef(null);
  const loading = Boolean(uploadingName);
  const label = photo ? "Upload photos" : "Upload files";
  const content = <>
    <span className="event-component-form-attachments__upload-icon" aria-hidden="true"><EventIcon name={photo ? "image" : "file-text"}/></span>
    <span className="event-component-form-attachments__upload-copy">
      <strong>{loading ? (uploadPercent >= 100 ? "Verifying…" : "Uploading…") : photo ? "Add photos" : "Add attachments"}</strong>
      <small>{uploadingName || (photo ? "JPG, PNG, WEBP & GIF" : "PDF, Office files & more")}</small>
      {loading ? <small>{uploadPosition ? `File ${uploadPosition}` : "Please wait"}</small> : <small>{photo ? "Max 8 MB · GIF 2.6 MB" : "Max 10 MB per file"}</small>}
    </span>
    {loading
      ? <span className="event-component-upload-percent">{uploadPercent}%</span>
      : <span className="event-component-form-attachments__upload-action" aria-hidden="true"><EventIcon name="plus-circle"/></span>}
    {loading ? <progress className="event-component-upload-progress" aria-label={`${uploadingName} upload progress`} max={100} value={uploadPercent}/> : null}
  </>;
  return <>
    {loading
      ? <div className="event-component-form-attachments__upload is-uploading" aria-busy="true">{content}</div>
      : <button type="button" className="event-component-form-attachments__upload" aria-label={label} disabled={busy} onClick={() => inputRef.current?.click()}>{content}</button>}
    {photo
      ? <input ref={inputRef} type="file" aria-label="Choose photos" accept="image/png,image/jpeg,image/webp,image/gif" multiple disabled={busy} onChange={onAssets} hidden/>
      : <input ref={inputRef} type="file" aria-label="Choose attachment files" accept=".pdf,.zip,.rar,.7z,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv" multiple disabled={busy} onChange={onAssets} hidden/>}
  </>;
}

export function ComponentFormModal({ mode, form, categories, busy, uploadingName = "", uploadingKind = "", uploadPercent = 0, uploadPosition = "", error, onChange, onAssets, canUpload = true, onRemovePhoto, onRemoveAttachment, onClose, onSubmit }) {
  const titleId = useId();
  const closeRef = useRef(null);
  const attachmentsRef = useRef(null);
  const creating = mode === "create";
  useEffect(() => {
    if (!mode) return;
    const lastFocused = document.activeElement;
    closeRef.current?.focus({ preventScroll: true });
    return () => {
      if (lastFocused instanceof HTMLElement && lastFocused.isConnected) lastFocused.focus({ preventScroll: true });
    };
  }, [mode]);
  useEffect(() => {
    if (mode !== "edit" || !form.focusAttachments) return;
    const frame = requestAnimationFrame(() => {
      attachmentsRef.current?.scrollIntoView({ block: "center", behavior: "auto" });
      attachmentsRef.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [mode, form.focusAttachments]);
  if (!mode) return null;
  const external = form.ownershipType === "external_rental";
  const unitCost = Math.max(0, number(form.operatingCost)) + (external ? Math.max(0, number(form.rentalCost)) : 0);
  const isNewCategory = form.category === "__new__";
  const existingPhotos = Array.isArray(form.existingPhotoUrls) ? form.existingPhotoUrls.filter(Boolean) : [];
  const photos = existingPhotos.map((src, index) => ({ src, kind: "existing", index }));
  const attachments = (Array.isArray(form.existingAttachments) ? form.existingAttachments : []).map(normalizeAttachment).filter(Boolean);

  return (
    <div className="events-modal-overlay next-modal-layer event-component-form-overlay" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) onClose(); }}>
      <form className="events-modal events-modal--form next-modal next-event-component-form is-sheet" role="dialog" aria-modal="true" aria-labelledby={titleId} onSubmit={onSubmit}
        onInvalidCapture={(event) => {
          const section = event.target.closest("details");
          if (section) section.open = true;
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape" && !busy) {
            event.preventDefault();
            onClose();
          }
          if (event.key === "Tab") {
            const buttons = [...event.currentTarget.querySelectorAll("button:not([disabled]), input:not([type=hidden]):not([disabled]), textarea:not([disabled]), summary, a[href]")]
              .filter((element) => element.getClientRects().length > 0);
            const first = buttons.at(0);
            const last = buttons.at(-1);
            if (event.shiftKey && event.target === first && last) {
              event.preventDefault();
              last.focus();
            } else if (!event.shiftKey && event.target === last && first) {
              event.preventDefault();
              first.focus();
            }
          }
        }}>
        <header className="events-modal__header next-events-modal-head next-event-component-form-head">
          <div className="next-event-component-form-title">
            <span className="next-event-component-form-icon"><EventIcon name="box" /></span>
            <h2 id={titleId}>{creating ? "Add Event Component" : "Edit Event Component"}</h2>
          </div>
          <button type="button" className="events-modal__close next-modal-close" ref={closeRef} onClick={onClose} disabled={busy} aria-label="Close"><EventIcon name="x" /></button>
        </header>

        <div className="next-event-component-form-grid">
          <div className="component-add-section">
          <label className="next-field wide">
            <span>Component name *</span>
            <input value={form.name} maxLength={180} onChange={(event) => onChange("name", event.target.value)} placeholder={creating ? "e.g. Branded backdrop" : "Example: 3m × 1m branded backdrop"} required />
          </label>

          <label className="events-field next-field">
            <span>Default quantity</span>
            <input type="number" min="0" step="0.01" value={form.defaultQuantity} onChange={(event) => onChange("defaultQuantity", event.target.value)} />
          </label>

          </div>

          <ComponentFormSection title="Description & reference" icon="file-text">
          <label className="next-field wide">
            <span>Supplier or reference link</span>
            <input type="url" value={form.linkUrl} maxLength={1000} onChange={(event) => onChange("linkUrl", event.target.value)} placeholder="https://..." />
          </label>

          <label className="next-field wide">
            <span>Description</span>
            <textarea rows="4" maxLength={2000} value={form.description} onChange={(event) => onChange("description", event.target.value)} placeholder="Brief description or preparation notes" />
          </label>

          </ComponentFormSection>
          <ComponentFormSection title="Photos" icon="image" count={photos.length}>
            <div className="event-component-form-photos wide">
              {canUpload ? <ComponentAssetUploader photo busy={busy} uploadingName={uploadingKind === "photo" ? uploadingName : ""} uploadPercent={uploadPercent} uploadPosition={uploadPosition} onAssets={onAssets}/> : null}
              {photos.length ? <div className="next-event-component-photo-grid">
                {photos.map((photo, photoIndex) => (
                  <figure className="next-event-component-photo-thumb" key={`${photo.kind}-${photo.index}-${photo.src.slice(0, 24)}`}>
                    <img src={photo.src} alt={`Component photo ${photoIndex + 1}`} loading="lazy" decoding="async" />
                    {photoIndex === 0 ? <span className="next-event-component-photo-primary">Card photo</span> : null}
                    <button type="button" disabled={busy} onClick={() => onRemovePhoto(photo.kind, photo.index)} aria-label={`Remove photo ${photoIndex + 1}`} className="event-component-form-photo-remove"><EventIcon name="x"/></button>
                  </figure>
                ))}
              </div> : null}
            </div>
          </ComponentFormSection>
          <section ref={attachmentsRef} tabIndex={-1} className="event-component-form-attachments wide" aria-label="Attachments">
            <div className="event-component-form-attachments__head">
              <h3><EventIcon name="paperclip"/>Attachments</h3>
              <span>{attachments.length}</span>
            </div>
            {canUpload ? <ComponentAssetUploader busy={busy} uploadingName={uploadingKind === "file" ? uploadingName : ""} uploadPercent={uploadPercent} uploadPosition={uploadPosition} onAssets={onAssets}/> : null}
            {attachments.length ? <ul className="event-component-sheet__attachment-list">
              {attachments.map((file, fileIndex) => <li className="event-component-form-attachments__item" key={file.url + fileIndex}>
                <a href={file.url} target="_blank" rel="noopener noreferrer" className="event-component-sheet__attachment-row">
                  <span className="event-component-sheet__attachment-icon"><EventIcon name="file-text"/></span>
                  <span className="event-component-sheet__attachment-copy"><strong dir="auto">{file.name}</strong><small>{attachmentLabel(file)}</small></span>
                  <EventIcon name="external-link"/>
                </a>
                {canUpload ? <button type="button" className="event-component-form-attachments__remove" disabled={busy} onClick={() => onRemoveAttachment(fileIndex)} aria-label={`Remove ${file.name}`}><EventIcon name="x"/></button> : null}
              </li>)}
            </ul> : null}
          </section>
          <ComponentFormSection title="Component settings" icon="tool" initiallyOpen={creating && isNewCategory}>
          <div className="events-field next-field">
            <span>Category *</span>
            <ModernDropdown
              value={form.category}
              onChange={(value) => onChange("category", value)}
              ariaLabel="Event component category"
              options={[...categories.map((item) => ({ value: item.code, label: item.label })), ...(!categories.some(({ code }) => code === "other") ? [{ value: "other", label: "Other" }] : []), { value: "__new__", label: "+ Add a new category", special: true }]}
            />
          </div>

          {isNewCategory ? (
            <label className="next-field wide next-event-component-new-category">
              <span>New category name *</span>
              <input value={form.customCategory} maxLength={80} onChange={(event) => onChange("customCategory", event.target.value)} placeholder="Example: Safety Equipment" required />
            </label>
          ) : null}

          <div className="events-field next-field">
            <span>Source type *</span>
            <ModernDropdown
              value={form.ownershipType}
              onChange={(value) => onChange("ownershipType", value)}
              ariaLabel="Event component source type"
              options={[
                { value: "company_owned", label: "Company Owned" },
                { value: "external_rental", label: "External Rental" },
              ]}
            />
          </div>

          <label className="events-field next-field">
            <span>Operating cost (EGP)</span>
            <input type="number" min="0" step="0.01" value={form.operatingCost} onChange={(event) => onChange("operatingCost", event.target.value)} />
          </label>

          {external ? (
            <label className="events-field next-field">
              <span>Rental cost (EGP)</span>
              <input type="number" min="0" step="0.01" value={form.rentalCost} onChange={(event) => onChange("rentalCost", event.target.value)} />
            </label>
          ) : null}

          <div className="next-event-component-cost-preview">
            <small>Estimated cost / unit</small>
            <strong>{money(unitCost)}</strong>
            <span>{external ? `${money(form.rentalCost)} rental + ${money(form.operatingCost)} operating` : `${money(form.operatingCost)} operating`}</span>
          </div>
          </ComponentFormSection>


        </div>

        {error ? <div className="events-form-error next-events-form-error" role="alert">{error}</div> : null}

        <footer className="events-modal__actions next-events-modal-actions">
          <span />
          <div>
            <button type="button" className="events-secondary-btn secondary-button" onClick={onClose} disabled={busy}>Cancel</button>
            <button type="submit" className="events-primary-btn primary-button" disabled={busy}>{busy ? "Working..." : mode === "create" ? "Save Component" : "Save Changes"}</button>
          </div>
        </footer>
      </form>
    </div>
  );
}

export function AuthorizationModal({ authorization, busy, error, password, onPassword, onClose, onSubmit }) {
  if (!authorization) return null;
  return (
    <div className="events-modal-overlay next-modal-layer" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) onClose(); }}>
      <form className="events-modal events-modal--authorization next-modal next-events-auth-modal" onSubmit={onSubmit}>
        <header className="events-modal__header next-events-modal-head">
          <div>
            <span className="next-events-kicker">Admin authorization</span>
            <h2>Authorization required</h2>
            <p>Enter the shared Admin password to {authorization.intent === "create" ? "add a component" : "edit this component"}.</p>
          </div>
          <button type="button" className="events-modal__close next-modal-close" onClick={onClose} disabled={busy}>×</button>
        </header>
        <label className="events-field next-field">
          <span>Admin password *</span>
          <input type="password" value={password} onChange={(event) => onPassword(event.target.value)} autoComplete="current-password" required autoFocus />
        </label>
        {error ? <div className="events-form-error next-events-form-error">{error}</div> : null}
        <footer className="events-modal__actions next-events-modal-actions">
          <span />
          <div>
            <button type="button" className="events-secondary-btn secondary-button" onClick={onClose} disabled={busy}>Cancel</button>
            <button type="submit" className="events-primary-btn primary-button" disabled={busy}>{busy ? "Authorizing..." : "Authorize & Continue"}</button>
          </div>
        </footer>
      </form>
    </div>
  );
}

export function DeleteModal({ component, busy, error, onClose, onConfirm }) {
  if (!component) return null;
  return <DeleteConfirmDialog
    title={`Delete “${component.name || "this component"}”?`}
    message="Existing event requests keep their saved snapshot, but this catalogue record will be permanently deleted and cannot be restored."
    busy={busy}
    error={error}
    onCancel={onClose}
    onConfirm={onConfirm}
  />;
}

export function PhotoGalleryModal({ component, onClose }) {
  if (!component) return null;
  const photos = (Array.isArray(component?.photoUrls) ? component.photoUrls : [component?.photoUrl])
    .map(safeUrl)
    .filter(Boolean);
  const attachments = (Array.isArray(component?.attachments) ? component.attachments : []).map(normalizeAttachment).filter(Boolean);
  if (!photos.length && !attachments.length) return null;
  return (
    <div className="events-modal-overlay next-modal-layer" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="events-modal next-modal next-event-component-gallery" role="dialog" aria-modal="true" aria-label={`${component?.name || "Event component"} ${photos.length ? "photos" : "files"}`}>
        <header className="events-modal__header next-events-modal-head next-event-component-gallery__head">
          <div>
            <h2>{component?.name || "Event Component"}</h2>
            <span>{photos.length} photo{photos.length === 1 ? "" : "s"} · {attachments.length} file{attachments.length === 1 ? "" : "s"}</span>
          </div>
          <button type="button" className="events-modal__close next-modal-close" onClick={onClose} aria-label="Close">×</button>
        </header>
        <div className="next-event-component-gallery__grid">
          {photos.map((src, index) => (
            <a href={src} target="_blank" rel="noreferrer" className="next-event-component-gallery__item" key={`${src}-${index}`}>
              <img src={src} alt={`${component?.name || "Event component"} photo ${index + 1}`} />
            </a>
          ))}
          {attachments.map((file, index) => (
            <a href={file.url} target="_blank" rel="noreferrer" className="next-event-component-gallery__file" key={`${file.url}-${index}`}>
              <span className="next-event-component-gallery__file-icon"><EventIcon name="file-text" /></span>
              <span className="next-event-component-gallery__file-copy">
                <strong>{file.name}</strong>
                <small>{attachmentLabel(file)}</small>
              </span>
              <EventIcon name="download" />
            </a>
          ))}
        </div>
      </section>
    </div>
  );
}

"use client";

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { createPortal } from "react-dom";
import EventIcon from "./EventIcon";
import EventsAddDock from "./EventsAddDock";
import ConnectedOrderStatusTabs from "../orders/ConnectedOrderStatusTabs";
import OrdersEmptyState from "../orders/OrdersEmptyState";
import { EVENT_ATTACHMENT_EXTENSIONS, EVENT_ATTACHMENT_MAX_BYTES } from "../../lib/event-component-attachment-policy.mjs";
import { featureAllowed } from "../../lib/feature-permissions-registry";

const ComponentFormModal = dynamic(() => import("./EventComponentsDialogs").then((module) => module.ComponentFormModal), { ssr: false });
const AuthorizationModal = dynamic(() => import("./EventComponentsDialogs").then((module) => module.AuthorizationModal), { ssr: false });
const DeleteModal = dynamic(() => import("./EventComponentsDialogs").then((module) => module.DeleteModal), { ssr: false });

const STANDARD_CATEGORIES = [
  { code: "project", label: "Project Resource" },
  { code: "marketing_material", label: "Marketing Material" },
  { code: "venue_equipment", label: "Venue Equipment" },
];


const FILTER_CATEGORIES = Object.freeze([
  { key: "all", label: "All", icon: "layers" },
  { key: "project", label: "Project Resource", icon: "cpu" },
  { key: "marketing_material", label: "Marketing Material", icon: "image" },
  { key: "venue_equipment", label: "Venue Equipment", icon: "tool" },
  { key: "other", label: "Other", icon: "more-horizontal" },
]);

const OWNERSHIP_LABELS = {
  company_owned: "Company Owned",
  external_rental: "External Rental",
};

const EMPTY_FORM = {
  id: "",
  name: "",
  category: "project",
  customCategory: "",
  defaultQuantity: "1",
  ownershipType: "company_owned",
  operatingCost: "0",
  rentalCost: "0",
  linkUrl: "",
  description: "",
  isActive: true,
  existingPhotoUrls: [],
  existingAttachments: [],
};

function text(value) {
  return String(value ?? "").trim();
}

function lower(value) {
  return text(value).toLowerCase();
}

function token(value) {
  return lower(value).replace(/[^a-z0-9/]+/g, "");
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

function normalizeCategories(value) {
  const source = Array.isArray(value) ? value : [];
  const merged = [...STANDARD_CATEGORIES];
  const seen = new Set(merged.map((item) => item.code));
  for (const item of source) {
    const code = text(item?.code);
    const label = text(item?.label);
    if (!code || !label || seen.has(code)) continue;
    seen.add(code);
    merged.push({ code, label, isCustom: !!item?.isCustom || /^custom_/i.test(code) });
  }
  return merged;
}

function pageAccessLevel(account) {
  const builtInAdmin = token(account?.name) === "admin" || token(account?.position).includes("admin");
  if (builtInAdmin) return "admin";

  const wanted = new Set(["eventcomponents", "/events/components", "event-components"]);
  const rank = { view: 1, edit: 2, admin: 3 };
  let best = "";
  for (const entry of Array.isArray(account?.pageAccess?.pages) ? account.pageAccess.pages : []) {
    const candidates = [entry?.pageName, entry?.pageKey, entry?.routePath, ...(Array.isArray(entry?.aliases) ? entry.aliases : [])]
      .map(token)
      .filter(Boolean);
    if (!candidates.some((candidate) => wanted.has(candidate))) continue;
    const level = lower(entry?.accessLevel || entry?.access_level);
    if (rank[level] > (rank[best] || 0)) best = level;
  }
  if (best) return best;

  const allowed = (Array.isArray(account?.allowedPages) ? account.allowedPages : []).map(token);
  return allowed.some((value) => wanted.has(value)) ? "edit" : "view";
}

function apiError(body, fallback) {
  return text(body?.error || body?.message) || fallback;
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

  if (response.status === 401) {
    window.location.href = `/login?next=${encodeURIComponent(window.location.pathname)}`;
    throw new Error("Your session has expired.");
  }

  const body = await response.json().catch(() => ({}));
  if (!response.ok || body?.ok === false) throw new Error(apiError(body, "The request failed."));
  return body;
}

function fileExtension(name) {
  const match = text(name).toLowerCase().match(/\.([a-z0-9]{1,8})$/);
  return match ? match[1] : "";
}

function isSupportedAttachment(file) {
  if (String(file?.type || "").toLowerCase().startsWith("image/")) return true;
  return EVENT_ATTACHMENT_EXTENSIONS.has(fileExtension(file?.name));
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

function Toast({ toast, onClose }) {
  if (!toast) return null;
  return (
    <div className={`next-toast next-toast--${toast.type || "info"}`} role="status">
      <span>{toast.type === "success" ? "✓" : toast.type === "error" ? "!" : "i"}</span>
      <div><strong>{toast.title || "Event Components"}</strong><small>{toast.message}</small></div>
      <button type="button" onClick={onClose} aria-label="Close">×</button>
    </div>
  );
}

function componentPhotos(component) {
  return (Array.isArray(component?.photoUrls) ? component.photoUrls : [component?.photoUrl]).map(safeUrl).filter(Boolean);
}

function ComponentPhoto({ src, className = "" }) {
  const [failedSrc, setFailedSrc] = useState("");
  return (
    <span className={className} aria-hidden="true">
      {src && failedSrc !== src
        ? <img src={src} alt="" loading="lazy" onError={() => setFailedSrc(src)} />
        : <EventIcon name="box" />}
    </span>
  );
}

function componentCosts(component) {
  const external = component?.ownershipType === "external_rental";
  const operating = Math.max(0, number(component?.operatingCost));
  const rental = external ? Math.max(0, number(component?.rentalCost)) : 0;
  const unit = Math.max(0, number(component?.unitCost ?? operating + rental));
  return { external, operating, rental, unit };
}

function ComponentCard({ component, categoryLabel, onOpen }) {
  const nameId = useId();
  const summaryId = useId();
  const statusId = useId();
  const description = text(component?.description);
  const active = component?.isActive !== false;
  const { external, unit } = componentCosts(component);

  return (
    <button type="button" className="event-component-tile" aria-haspopup="dialog"
      aria-labelledby={nameId} aria-describedby={`${statusId} ${summaryId}`} onClick={onOpen}>
      <ComponentPhoto src={componentPhotos(component)[0]} className="event-component-tile__photo" />
      <span className="event-component-tile__info">
        <span className="event-component-tile__head">
          <strong id={nameId} dir="auto">{component?.name || "Untitled component"}</strong>
          <span className={`event-component-tile__status ${active ? "is-active" : "is-inactive"}`} id={statusId}>{active ? "Active" : "Inactive"}</span>
        </span>
        <span className="event-component-tile__summary" id={summaryId}>
          <span className="event-component-tile__types" dir="auto">{categoryLabel} · {OWNERSHIP_LABELS[external ? "external_rental" : "company_owned"]}</span>
          {description ? <span className="event-component-tile__description" dir="auto">{description}</span> : null}
          <span className="event-component-tile__footer">
            <span>Default Qty {component?.defaultQuantity ?? 1}</span>
            <bdi className="event-component-tile__price">{money(unit)}</bdi>
            <EventIcon name="chevron-right" />
          </span>
        </span>
      </span>
    </button>
  );
}

function ComponentPhotoViewer({ photos, name, onClose }) {
  const viewer = useRef(null);
  const [index, setIndex] = useState(0);
  const current = index % photos.length;
  const changePhoto = (step) => setIndex((previous) => (previous + step + photos.length) % photos.length);

  useLayoutEffect(() => {
    const node = viewer.current;
    node.showModal();
    return () => { if (node.open) node.close(); };
  }, []);

  return (
    <dialog ref={viewer} className="event-component-photo-viewer" aria-label={`${name} photos`}
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onKeyDown={(event) => {
        if (photos.length <= 1) return;
        if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
          event.preventDefault();
          changePhoto(event.key === "ArrowLeft" ? -1 : 1);
        }
      }}>
      <header>
        <span aria-live="polite">{photos.length > 1 ? `${current + 1} / ${photos.length}` : name}</span>
        <button type="button" aria-label="Close photo" onClick={onClose} autoFocus><EventIcon name="x" /></button>
      </header>
      <img src={photos[current]} alt={`${name} photo ${current + 1}`} />
      {photos.length > 1 ? (
        <footer>
          <button type="button" aria-label="Previous photo" onClick={() => changePhoto(-1)}><EventIcon name="chevron-left" /></button>
          <button type="button" aria-label="Next photo" onClick={() => changePhoto(1)}><EventIcon name="chevron-right" /></button>
        </footer>
      ) : null}
    </dialog>
  );
}

function ComponentDetails({ component, categoryLabel, canEdit, canDelete, onClose, onEdit, onDelete, canUpload, onAddFiles, onToggleStatus, statusBusy, statusError }) {
  const dialog = useRef(null);
  const titleId = useId();
  const actionsId = useId();
  const statusId = useId();
  const moreRef = useRef(null);
  const [actionsOpen, setActionsOpen] = useState(false);
  const [photoOpen, setPhotoOpen] = useState(false);
  const photoTrigger = useRef(null);
  const photos = componentPhotos(component);
  const attachments = (Array.isArray(component?.attachments) ? component.attachments : []).map(normalizeAttachment).filter(Boolean);
  const link = safeUrl(component?.linkUrl);
  const { external, operating, rental, unit } = componentCosts(component);
  const active = component?.isActive !== false;

  useLayoutEffect(() => {
    const node = dialog.current;
    if (!node) return;
    node.showModal();
    return () => { if (node.open) node.close(); };
  }, []);

  const closePhoto = () => {
    setPhotoOpen(false);
    requestAnimationFrame(() => photoTrigger.current?.focus({ preventScroll: true }));
  };

  return (
    <>
      <dialog ref={dialog} className="event-component-sheet" aria-labelledby={titleId} aria-describedby={statusId}
        onCancel={(event) => {
          event.preventDefault();
          if (actionsOpen) {
            setActionsOpen(false);
            moreRef.current?.focus();
          } else onClose();
        }}
        onClick={(event) => {
          if (event.target === event.currentTarget) onClose();
          else if (actionsOpen && !event.target.closest(".event-component-sheet__more")) setActionsOpen(false);
        }}>
        <section className="event-component-sheet__surface">
          <header className="event-component-sheet__head">
            {canDelete ? (
              <div className="event-component-sheet__more">
                <button ref={moreRef} className="event-component-sheet__button" type="button" aria-label="More component actions"
                  aria-expanded={actionsOpen} aria-controls={actionsId} onClick={() => setActionsOpen((open) => !open)}><EventIcon name="more-horizontal" /></button>
                <div id={actionsId} hidden={!actionsOpen} className="event-component-sheet__more-panel">
                  <button type="button" onClick={onDelete} disabled={statusBusy}><EventIcon name="trash-2" />Delete</button>
                </div>
              </div>
            ) : <span />}
            <h2 id={titleId}>Component Details</h2>
            <button className="event-component-sheet__button" type="button" aria-label="Close component details" onClick={onClose} autoFocus><EventIcon name="x" /></button>
          </header>

          <div className="event-component-sheet__body">
            <div className={`event-component-sheet__identity ${active ? "is-active" : "is-inactive"}`}>
              {photos.length ? (
                <button ref={photoTrigger} type="button" className="event-component-sheet__gallery" aria-label="Enlarge component photo" onClick={() => setPhotoOpen(true)}>
                  <ComponentPhoto src={photos[0]} className="event-component-sheet__photo" />
                  <span className="event-component-sheet__expand">
                    <EventIcon name="maximize-2" />
                    {photos.length > 1 ? <span>{photos.length}</span> : null}
                  </span>
                </button>
              ) : <ComponentPhoto className="event-component-sheet__photo" />}
              <div className="event-component-sheet__identity-text">
                <h3 dir="auto">{component?.name || "Untitled component"}</h3>
                <p dir="auto">{categoryLabel}</p>
                <span id={statusId} className="event-component-sheet__sr" aria-live="polite">{active ? "Active" : "Inactive"}</span>
              </div>
            </div>
            <dl className="event-component-sheet__meta">
              <div><dt>Source Type</dt><dd>{OWNERSHIP_LABELS[external ? "external_rental" : "company_owned"]}</dd></div>
              <div><dt>Default Qty</dt><dd>{component?.defaultQuantity ?? 1}</dd></div>
              <div className="event-component-sheet__cost"><dt>Unit Cost</dt><dd>{money(unit)}<span>{external ? `Rental ${money(rental)} · ` : ""}Operating {money(operating)}</span></dd></div>
            </dl>
            <section className="event-component-sheet__description-card">
              <h3 className="event-component-sheet__section-title">Description</h3>
              <p className="event-component-sheet__description" dir="auto">{text(component?.description) || "No description added yet."}</p>
            </section>
            <section className="event-component-sheet__attachments" aria-label="Attachments">
              <div className="event-component-sheet__attachments-head">
                <h3 className="event-component-sheet__section-title"><EventIcon name="paperclip"/>Attachments <span>{attachments.length}</span></h3>
                {canUpload ? <button type="button" className="event-component-sheet__add-file" onClick={onAddFiles} disabled={statusBusy}><EventIcon name="plus-circle"/>Add files</button> : null}
              </div>
              {attachments.length ? <ul className="event-component-sheet__attachment-list">
                {attachments.map((file, index) => <li key={file.url + index}>
                  <a href={file.url} target="_blank" rel="noopener noreferrer" className="event-component-sheet__attachment-row">
                    <span className="event-component-sheet__attachment-icon"><EventIcon name="file-text"/></span>
                    <span className="event-component-sheet__attachment-copy">
                      <strong dir="auto">{file.name}</strong>
                      <small>{fileExtension(file.name).toUpperCase() || "FILE"}{file.size ? ` · ${file.size >= 1048576 ? (file.size / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(file.size / 1024)) + " KB"}` : ""}</small>
                    </span>
                    <EventIcon name="external-link"/>
                  </a>
                </li>)}
              </ul> : <p className="event-component-sheet__attachments-empty">No attachments</p>}
            </section>
            {link ? <a className="event-component-sheet__link" href={link} target="_blank" rel="noreferrer"><EventIcon name="external-link" />Open Link</a> : null}
          </div>

          {canEdit ? (
            <footer className="event-component-sheet__footer">
              {statusError ? <p className="event-component-sheet__error" role="alert">{statusError}</p> : null}
              <div className="event-component-sheet__actions">
                <button className="event-component-sheet__edit" type="button" onClick={onEdit} disabled={statusBusy}><EventIcon name="edit-3" />Edit</button>
                <button className={`event-component-sheet__status ${active ? "is-inactive" : "is-active"}`} type="button"
                  onClick={onToggleStatus} disabled={statusBusy} aria-busy={statusBusy}>
                  <EventIcon name={active ? "pause-circle" : "check-circle"} />
                  {statusBusy ? "Saving…" : active ? "Set Inactive" : "Set Active"}
                </button>
              </div>
            </footer>
          ) : null}
        </section>
      </dialog>
      {photoOpen && photos.length ? <ComponentPhotoViewer photos={photos} name={component?.name || "Event component"} onClose={closePhoto} /> : null}
    </>
  );
}

export default function EventComponentsClient({ account, initialComponents, initialCategories, initialCreate = false, bootstrapWarnings = [] }) {
  const [components, setComponents] = useState(Array.isArray(initialComponents) ? initialComponents : []);
  const [categories, setCategories] = useState(normalizeCategories(initialCategories));
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("all");
  const categoryTabsRef = useRef(null);
  const lastCategory = useRef(category);
  const [status, setStatus] = useState("all");
  const [statusFilterOpen, setStatusFilterOpen] = useState(false);
  const statusFilterRef = useRef(null);
  const categoryPanelId = useId();
  const detailTrigger = useRef(null);
  const [detailId, setDetailId] = useState(null);
  const statusSaveLock = useRef(false);
  const [statusBusy, setStatusBusy] = useState(false);
  const [statusError, setStatusError] = useState(null);
  const [formMode, setFormMode] = useState("");
  const [form, setForm] = useState(EMPTY_FORM);
  const [formBusy, setFormBusy] = useState(false);
  const [uploadingName, setUploadingName] = useState("");
  const [formError, setFormError] = useState("");
  const [authorization, setAuthorization] = useState(null);
  const [adminPassword, setAdminPassword] = useState("");
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState("");
  const [authorizationToken, setAuthorizationToken] = useState("");
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [toast, setToast] = useState(null);
  const initialCreateHandled = useRef(false);

  useEffect(() => {
    const onPointerDown = (event) => {
      const root = statusFilterRef.current;
      if (root && !root.contains(event.target)) setStatusFilterOpen(false);
    };
    const onKeyDown = (event) => { if (event.key === "Escape") setStatusFilterOpen(false); };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  useEffect(() => {
    const input = document.querySelector(".classic-app-shell .main-header .searchbar input");
    if (!input) return undefined;
    input.value = "";
    input.placeholder = "Search event components...";
    const handle = (event) => setQuery(event.target.value || "");
    input.addEventListener("input", handle);
    return () => {
      input.removeEventListener("input", handle);
      input.value = "";
      input.placeholder = "Search";
    };
  }, []);

  useLayoutEffect(() => {
    const previous = lastCategory.current;
    lastCategory.current = category;
    if (previous === category || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const tab = categoryTabsRef.current?.querySelector('[aria-selected="true"]');
    const direction = FILTER_CATEGORIES.findIndex((tab) => tab.key === category) > FILTER_CATEGORIES.findIndex((tab) => tab.key === previous) ? 1 : -1;
    const animation = tab?.animate?.([
      { opacity: .62, transform: `translateX(${direction * -12}px) scale(.96)` },
      { opacity: 1, transform: "translateX(0) scale(1)" },
    ], { duration: 230, easing: "cubic-bezier(.22,1,.36,1)" });
    return () => animation?.cancel();
  }, [category]);

  const accessLevel = useMemo(() => pageAccessLevel(account), [account]);
  const canEdit = ["edit", "admin"].includes(accessLevel);
  const canDelete = accessLevel === "admin" && featureAllowed(account, "events.components.delete");
  const canCreate = canEdit && featureAllowed(account, "events.components.create");
  const canUpdate = canEdit && featureAllowed(account, "events.components.edit");
  const canUpload = canEdit && featureAllowed(account, "events.components.upload");

  const detail = detailId === null ? null : components.find((component) => component.id === detailId);
  const closeDetails = () => {
    setDetailId(null);
    setStatusError(null);
    const trigger = detailTrigger.current;
    requestAnimationFrame(() => { if (trigger?.isConnected) trigger.focus({ preventScroll: true }); });
  };

  const componentAddOptions = useMemo(() => [
    ...categories.map(({ code, label }) => ({
      key: code,
      label,
      icon: FILTER_CATEGORIES.find((item) => item.key === code)?.icon || "box",
    })),
    ...(!categories.some(({ code }) => code === "other") ? [{ key: "other", label: "Other", icon: "more-horizontal" }] : []),
    { key: "__new__", label: "New category", icon: "plus-circle" },
  ], [categories]);
  const categoryMap = useMemo(() => new Map(categories.map((item) => [item.code, item.label])), [categories]);

  const filtered = useMemo(() => {
    const q = lower(query);
    return components.filter((component) => {
      const active = component?.isActive !== false;
      if (status === "active" && !active) return false;
      if (status === "inactive" && active) return false;

      const componentCategory = text(component?.category) || "other";
      if (category === "other") {
        if (!(componentCategory === "other" || /^custom_/i.test(componentCategory))) return false;
      } else if (category !== "all" && componentCategory !== category) {
        return false;
      }

      if (!q) return true;
      return [component?.name, component?.description, component?.linkUrl, categoryMap.get(componentCategory), OWNERSHIP_LABELS[component?.ownershipType]]
        .map(lower)
        .join(" ")
        .includes(q);
    });
  }, [components, query, category, status, categoryMap]);

  const orderStyleEmpty = !filtered.length && (category === "venue_equipment" || category === "other");
  const emptyMessage = text(query) || status !== "all"
    ? "No event components match this view."
    : category === "venue_equipment" ? "No venue equipment to show." : "No components in this category.";

  const statusOptions = useMemo(() => [
    { key: "all", label: "All statuses", icon: "layers", count: components.length },
    { key: "active", label: "Active", icon: "check-circle", count: components.filter((item) => item?.isActive !== false).length },
    { key: "inactive", label: "Inactive", icon: "x-circle", count: components.filter((item) => item?.isActive === false).length },
  ], [components]);

  function patchForm(key, value) {
    setForm((current) => ({ ...current, [key]: value }));
    setFormError("");
  }

  function componentToForm(component) {
    return {
      ...EMPTY_FORM,
      id: text(component?.id),
      name: text(component?.name),
      category: text(component?.category) || "project",
      defaultQuantity: String(component?.defaultQuantity ?? 1),
      ownershipType: component?.ownershipType === "external_rental" ? "external_rental" : "company_owned",
      operatingCost: String(number(component?.operatingCost)),
      rentalCost: String(number(component?.rentalCost)),
      linkUrl: text(component?.linkUrl),
      description: text(component?.description),
      isActive: component?.isActive !== false,
      existingPhotoUrls: (Array.isArray(component?.photoUrls) ? component.photoUrls : [component?.photoUrl]).map(safeUrl).filter(Boolean),
      existingAttachments: (Array.isArray(component?.attachments) ? component.attachments : []).map(normalizeAttachment).filter(Boolean),
    };
  }

  function openAuthorizedForm(intent, component = null, tokenValue = "", createCategory = "project", focusAttachments = false) {
    setForm({ ...(component ? componentToForm(component) : { ...EMPTY_FORM, category: createCategory }), focusAttachments });
    setAuthorizationToken(text(tokenValue));
    setFormMode(intent);
    setFormError("");
  }

  function requestForm(intent, component = null, createCategory = "project", focusAttachments = false) {
    void import("./EventComponentsDialogs");
    if (!canEdit || (focusAttachments && !canUpload) || (intent === "create" ? !canCreate : !canUpdate)) {
      setToast({ type: "info", title: "View-only access", message: "Your Event Components permission does not allow catalogue changes." });
      return;
    }
    if (accessLevel === "admin") {
      openAuthorizedForm(intent, component, "", createCategory, focusAttachments);
      return;
    }
    setAuthorization({ intent, component, createCategory, focusAttachments });
    setAdminPassword("");
    setAuthError("");
  }

  async function saveComponentStatus(component, desiredActive, tokenValue = "") {
    if (!canUpdate || !component?.id || statusSaveLock.current) return;
    statusSaveLock.current = true;
    setStatusBusy(true);
    setStatusError(null);
    try {
      const result = await requestJson("/next/api/events/mutations-direct", {
        method: "POST",
        body: JSON.stringify({
          action: "set-component-status",
          componentId: component.id,
          authorizationToken: tokenValue,
          payload: { isActive: desiredActive },
        }),
      });
      const saved = result?.component;
      if (saved?.id !== component.id || saved.isActive !== desiredActive) {
        throw new Error("Could not confirm the component status.");
      }
      setComponents((current) => current.map((item) => item.id === saved.id ? saved : item));
    } catch (error) {
      setStatusError({ id: component.id, message: error?.message || "Could not update the component status." });
    } finally {
      statusSaveLock.current = false;
      setStatusBusy(false);
    }
  }

  function requestComponentStatus(component) {
    if (!canUpdate || !component?.id || statusSaveLock.current) return;
    const desiredActive = component.isActive === false;
    if (accessLevel === "admin") {
      void saveComponentStatus(component, desiredActive);
      return;
    }
    void import("./EventComponentsDialogs");
    setStatusError(null);
    setAuthorization({ intent: "edit", component, desiredActive });
    setAdminPassword("");
    setAuthError("");
  }

  async function submitAuthorization(event) {
    event.preventDefault();
    if (!authorization || authBusy) return;
    const password = text(adminPassword);
    if (!password) {
      setAuthError("Enter the Admin password.");
      return;
    }
    setAuthBusy(true);
    setAuthError("");
    try {
      const verified = await requestJson("/next/api/events/admin/verify", {
        method: "POST",
        body: JSON.stringify({
          password,
          intent: authorization.intent,
          componentId: authorization.intent === "edit" ? authorization.component?.id : "",
        }),
      });
      const next = authorization;
      if (typeof next.desiredActive === "boolean" && !verified?.authorizationToken) {
        throw new Error("Could not authorize the status change.");
      }
      setAuthorization(null);
      setAdminPassword("");
      if (typeof next.desiredActive === "boolean") {
        await saveComponentStatus(next.component, next.desiredActive, verified.authorizationToken);
      } else {
        openAuthorizedForm(next.intent, next.component, verified?.authorizationToken || "", next.createCategory, next.focusAttachments);
      }
    } catch (error) {
      setAuthError(error?.message || "Invalid Admin password.");
    } finally {
      setAuthBusy(false);
    }
  }

  async function handleAssets(event) {
    if (!canUpload || formBusy) return;
    const files = Array.from(event.target.files || []);
    event.target.value = "";
    if (!files.length) return;

    const unsupported = files.find((file) => !isSupportedAttachment(file));
    if (unsupported) {
      setFormError(`Unsupported file type: ${unsupported.name}. Use images, PDF, ZIP/RAR/7Z, Office files, TXT, or CSV.`);
      return;
    }

    const oversized = files.find(file => !String(file.type || "").toLowerCase().startsWith("image/") && (file.size > EVENT_ATTACHMENT_MAX_BYTES || !file.size));
    if (oversized) {
      setFormError(`${oversized.name} must be non-empty and 10 MB or less.`);
      return;
    }
    const currentPhotos = Array.isArray(form.existingPhotoUrls) ? form.existingPhotoUrls.length : 0;
    const currentFiles = Array.isArray(form.existingAttachments) ? form.existingAttachments.length : 0;
    const incomingPhotos = files.filter((file) => String(file?.type || "").toLowerCase().startsWith("image/")).length;
    const incomingFiles = files.length - incomingPhotos;
    if (currentPhotos + incomingPhotos > 8) {
      setFormError("You can attach up to 8 photos to one component.");
      return;
    }
    if (currentFiles + incomingFiles > 8) {
      setFormError("You can attach up to 8 files to one component.");
      return;
    }

    setFormBusy(true);
    setFormError("");
    try {
      const { compressImage, readBlobAsDataUrl } = await import("./EventComponentAssetProcessing");
      const { uploadEventComponentDocument } = await import("./EventComponentDocumentUpload.mjs");
      for (const file of files) {
        setUploadingName(file.name || "Attachment");
        const isImage = String(file?.type || "").toLowerCase().startsWith("image/");
        if (isImage) {
          const prepared = await compressImage(file);
          const payload = await requestJson("/next/api/events/mutations-direct", {
            method: "POST",
            body: JSON.stringify({
              action: "upload-photo",
              componentId: form.id || "",
              authorizationToken,
              dataUrl: prepared.dataUrl,
              fileName: prepared.fileName,
            }),
          });
          const url = safeUrl(payload?.url || payload?.photoUrl);
          if (!url) throw new Error("The uploaded image did not return a valid URL.");
          setForm((current) => ({
            ...current,
            existingPhotoUrls: [...(Array.isArray(current.existingPhotoUrls) ? current.existingPhotoUrls : []), url],
          }));
          continue;
        }

        const payload = await uploadEventComponentDocument(file, {
          post: input => requestJson("/next/api/events/mutations-direct", {
            method:"POST",
            body:JSON.stringify({...input,componentId:form.id || "",authorizationToken}),
          }),
          readDataUrl:readBlobAsDataUrl,
        });
        const uploaded = normalizeAttachment(payload?.file || {
          url: payload?.url,
          name: file.name,
          mime: file.type,
          size: file.size,
        });
        if (!uploaded) throw new Error("The uploaded file did not return a valid URL.");
        setForm((current) => ({
          ...current,
          existingAttachments: [...(Array.isArray(current.existingAttachments) ? current.existingAttachments : []), uploaded],
        }));
      }
    } catch (error) {
      setFormError(error?.message || "Could not upload the selected files.");
    } finally {
      setUploadingName("");
      setFormBusy(false);
    }
  }

  function removeFormPhoto(kind, index) {
    setForm((current) => ({
      ...current,
      existingPhotoUrls: (current.existingPhotoUrls || []).filter((_, itemIndex) => itemIndex !== index),
    }));
    setFormError("");
  }

  function removeFormAttachment(index) {
    setForm((current) => ({
      ...current,
      existingAttachments: (current.existingAttachments || []).filter((_, itemIndex) => itemIndex !== index),
    }));
    setFormError("");
  }

  async function refreshCategories() {
    const payload = await requestJson(`/next/api/events/component-categories?_ts=${Date.now()}`);
    const next = normalizeCategories(payload?.categories);
    setCategories(next);
    return next;
  }


  async function submitForm(event) {
    event.preventDefault();
    if (!formMode || formBusy) return;
    const name = text(form.name);
    if (!name) {
      setFormError("Component name is required.");
      return;
    }
    const newCategory = form.category === "__new__";
    const customCategory = text(form.customCategory);
    if (newCategory && !customCategory) {
      setFormError("Enter the new category name.");
      return;
    }
    const link = text(form.linkUrl);
    if (link && !safeUrl(link)) {
      setFormError("Link must start with http:// or https://.");
      return;
    }

    setFormBusy(true);
    setFormError("");
    try {
      const body = {
        name,
        category: newCategory ? "other" : form.category,
        categoryCustom: newCategory ? customCategory : "",
        defaultQuantity: Math.max(0, number(form.defaultQuantity)),
        ownershipType: form.ownershipType === "external_rental" ? "external_rental" : "company_owned",
        ...(formMode === "edit" ? {
          operatingCost: Math.max(0, number(form.operatingCost)),
          rentalCost: form.ownershipType === "external_rental" ? Math.max(0, number(form.rentalCost)) : 0,
        } : {}),
        existingPhotoUrls: Array.isArray(form.existingPhotoUrls) ? form.existingPhotoUrls : [],
        existingAttachments: (Array.isArray(form.existingAttachments) ? form.existingAttachments : []).map(normalizeAttachment).filter(Boolean),
        linkUrl: link,
        description: text(form.description),
        isActive: !!form.isActive,
      };

      const editing = formMode === "edit" && form.id;
      const payload = await requestJson("/next/api/events/mutations-direct", {
        method: "POST",
        body: JSON.stringify({
          action: editing ? "update-component" : "create-component",
          componentId: editing ? form.id : "",
          authorizationToken,
          payload: body,
        }),
      });
      const saved = payload?.component;
      if (!saved?.id) throw new Error("The component was not saved. Please retry.");
      if (saved?.id) {
        setComponents((current) => editing
          ? current.map((item) => text(item?.id) === text(saved.id) ? saved : item)
          : [saved, ...current]);
      }
      if (newCategory) await refreshCategories().catch(() => null);
      setFormMode("");
      setAuthorizationToken("");
      setForm({ ...EMPTY_FORM });
      setToast({ type: "success", title: "Event Components", message: editing ? "Component updated." : "Component added." });
    } catch (error) {
      setFormError(error?.message || "Could not save the event component.");
    } finally {
      setFormBusy(false);
    }
  }

  useEffect(() => {
    if (!initialCreate || initialCreateHandled.current) return;
    initialCreateHandled.current = true;
    requestForm("create");
  }, [initialCreate]);

  async function deleteComponent() {
    if (!deleteTarget || deleteBusy || !canDelete) return;
    setDeleteBusy(true);
    setDeleteError("");
    try {
      await requestJson("/next/api/events/mutations-direct", {
        method: "POST",
        body: JSON.stringify({ action: "delete-component", componentId: deleteTarget.id }),
      });
      setComponents((current) => current.filter((item) => text(item?.id) !== text(deleteTarget.id)));
      setToast({ type: "success", title: "Event Components", message: "Component deleted." });
      setDeleteTarget(null);
      closeDetails();
    } catch (error) {
      setDeleteError(error?.message || "Could not delete the component.");
    } finally {
      setDeleteBusy(false);
    }
  }

  return (
    <section className="events-shell">
      <Toast toast={toast} onClose={() => setToast(null)} />

      {canCreate ? <EventsAddDock componentOptions={componentAddOptions} onCreate={(key) => requestForm("create", null, key)} /> : null}
      <section className="events-panel events-components-workspace">
        <div className="events-orders-toolbar events-component-filters-toolbar" aria-label="Event component filters">
          <div className="event-component-category-tabs" ref={categoryTabsRef}>
            <ConnectedOrderStatusTabs tabs={FILTER_CATEGORIES} active={category} onChange={setCategory}
              label="Event component categories" panelId={categoryPanelId} />
          </div>

          <div
            ref={statusFilterRef}
            className={`orders-type-filter events-type-filter events-component-status-filter${statusFilterOpen ? " is-open" : ""}${status !== "all" ? " is-filtered" : ""}`}
          >
            <button
              type="button"
              className="orders-type-filter__button"
              aria-haspopup="menu"
              aria-expanded={statusFilterOpen}
              aria-label="Filter event components by status"
              onClick={() => setStatusFilterOpen((open) => !open)}
            >
              <span className="orders-type-filter__button-icon"><EventIcon name="filter" /></span>
              <span className="orders-type-filter__button-label">Filter by status</span>
              <span className="orders-type-filter__button-dot" hidden={status === "all"} />
            </button>

            {!statusFilterOpen ? null : (
              <div className="orders-type-filter__panel" role="menu" aria-label="Filter event components by status">
                <div className="orders-type-filter__panel-head">
                  <div className="orders-type-filter__panel-title">Filter by status</div>
                  <div className="orders-type-filter__panel-sub">{components.length} component{components.length === 1 ? "" : "s"}</div>
                </div>
                <div className="orders-type-filter__options">
                  {statusOptions.map((option) => (
                    <button
                      type="button"
                      className={`orders-type-filter__option${option.key === status ? " is-active" : ""}`}
                      role="menuitemradio"
                      aria-checked={option.key === status}
                      key={option.key}
                      onClick={() => { setStatus(option.key); setStatusFilterOpen(false); }}
                    >
                      <span className="orders-type-filter__option-icon"><EventIcon name={option.icon} /></span>
                      <span className="orders-type-filter__option-body">
                        <span className="orders-type-filter__option-title">{option.label}</span>
                        <span className="orders-type-filter__option-sub">{option.count} component{option.count === 1 ? "" : "s"}</span>
                      </span>
                      <span className="orders-type-filter__option-check"><EventIcon name="check" /></span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="events-component-cards" id={categoryPanelId} role="tabpanel"
          aria-labelledby={`${categoryPanelId}-tab-${category}`} aria-live={orderStyleEmpty ? undefined : "polite"}>
          {filtered.map((component) => (
            <ComponentCard
              component={component}
              categoryLabel={categoryMap.get(text(component?.category)) || "Other"}
              onOpen={(event) => {
                detailTrigger.current = event.currentTarget;
                setDetailId(component.id);
              }}
              key={component?.id || component?.name}
            />
          ))}
          {orderStyleEmpty ? <OrdersEmptyState message={emptyMessage} /> : !filtered.length ? (
            <div className="events-empty events-component-cards__empty"><EventIcon name="layers" /><span>No event components match this view.</span></div>
          ) : null}
        </div>
      </section>

      {detail && !formMode && !authorization && !deleteTarget ? (
        <ComponentDetails
          component={detail}
          categoryLabel={categoryMap.get(text(detail.category)) || "Other"}
          canEdit={canUpdate}
          canDelete={canUpdate && canDelete}
          onClose={closeDetails}
          onToggleStatus={() => requestComponentStatus(detail)}
          statusBusy={statusBusy}
          statusError={statusError?.id === detail.id ? statusError.message : ""}
          onEdit={() => requestForm("edit", detail)}
          onDelete={() => { void import("./EventComponentsDialogs"); setDeleteTarget(detail); }}
          canUpload={canUpdate && canUpload}
          onAddFiles={() => requestForm("edit", detail, "project", true)}
        />
      ) : null}

      {formMode || authorization ? createPortal(
        <div className="event-component-dialog-layer">
          <ComponentFormModal
            mode={formMode}
            form={form}
            categories={categories}
            busy={formBusy}
            uploadingName={uploadingName}
            error={formError}
            onChange={patchForm}
            onAssets={canUpload ? handleAssets : null}
            canUpload={canUpload}
            onRemovePhoto={removeFormPhoto}
            onRemoveAttachment={removeFormAttachment}
            onClose={() => { if (!formBusy) { setFormMode(""); setAuthorizationToken(""); setFormError(""); } }}
            onSubmit={submitForm}
          />


          <AuthorizationModal
            authorization={authorization}
            busy={authBusy}
            error={authError}
            password={adminPassword}
            onPassword={(value) => { setAdminPassword(value); setAuthError(""); }}
            onClose={() => { if (!authBusy) { setAuthorization(null); setAuthError(""); } }}
            onSubmit={submitAuthorization}
          />
        </div>,
        document.body,
      ) : null}

      <DeleteModal
        component={deleteTarget}
        busy={deleteBusy}
        error={deleteError}
        onClose={() => { if (!deleteBusy) { setDeleteTarget(null); setDeleteError(""); } }}
        onConfirm={deleteComponent}
      />
    </section>
  );
}

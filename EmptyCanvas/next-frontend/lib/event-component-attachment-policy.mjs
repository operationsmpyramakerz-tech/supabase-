export const EVENT_ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;
// Existing Base64 proxy must stay below the Vercel function body limit.
export const EVENT_ATTACHMENT_PROXY_MAX_BYTES = Math.floor(2.6 * 1024 * 1024);
export const EVENT_ATTACHMENT_EXTENSIONS = new Set(["pdf","zip","rar","7z","doc","docx","xls","xlsx","ppt","pptx","txt","csv"]);
const MIME_BY_EXTENSION = {
  pdf:"application/pdf", zip:"application/zip", rar:"application/vnd.rar",
  "7z":"application/x-7z-compressed", doc:"application/msword",
  docx:"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls:"application/vnd.ms-excel", xlsx:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt:"application/vnd.ms-powerpoint", pptx:"application/vnd.openxmlformats-officedocument.presentationml.presentation",
  txt:"text/plain", csv:"text/csv",
};

export function eventAttachmentExtension(value = "") {
  const match = String(value || "").trim().toLowerCase().match(/\.([a-z0-9]{1,8})$/);
  return match ? match[1] : "";
}
export function eventAttachmentMime(value = "", supplied = "") {
  const extension = eventAttachmentExtension(value);
  const mime = String(supplied || "").trim().toLowerCase().split(";")[0];
  if (!mime || mime === "application/octet-stream") return MIME_BY_EXTENSION[extension] || "application/octet-stream";
  return mime;
}
export function eventAttachmentAllowed(fileName = "", mime = "") {
  const extension = eventAttachmentExtension(fileName);
  if (!EVENT_ATTACHMENT_EXTENSIONS.has(extension)) return false;
  const normalizedMime = String(mime || "").trim().toLowerCase().split(";")[0];
  if (!normalizedMime || normalizedMime === "application/octet-stream") return true;
  if (extension === "pdf") return normalizedMime === "application/pdf";
  if (["zip","rar","7z"].includes(extension)) return /^(application\/)[a-z0-9.+-]*(zip|rar|7z|compressed)[a-z0-9.+-]*$/i.test(normalizedMime);
  if (["txt","csv"].includes(extension)) return ["text/plain","text/csv","text/tab-separated-values","application/csv","application/vnd.ms-excel"].includes(normalizedMime);
  return /^(application\/)[a-z0-9.+-]*(word|officedocument|excel|spreadsheet|powerpoint|presentation|msword|ms-excel|ms-powerpoint)[a-z0-9.+-]*$/i.test(normalizedMime);
}

function failure(message, status = 400) { const error = new Error(message); error.status = status; return error; }
export function validateEventAttachment({fileName, mime, size} = {}) {
  const name = String(fileName || "").replace(/[\r\n\0]/g,"").trim();
  if (!name || name.length > 180 || !eventAttachmentAllowed(name,mime)) {
    throw failure("Supported attachments: PDF, ZIP, RAR, 7Z, Word, Excel, PowerPoint, TXT and CSV (filename up to 180 characters).");
  }
  const bytes = Number(size);
  if (!Number.isSafeInteger(bytes) || bytes <= 0) throw failure("The selected attachment is empty or invalid.");
  if (bytes > EVENT_ATTACHMENT_MAX_BYTES) throw failure("Each attachment must be 10 MB or less.",413);
  return { name, type:eventAttachmentMime(name,mime), size:bytes };
}

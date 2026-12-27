import { EVENT_ATTACHMENT_PROXY_MAX_BYTES, validateEventAttachment } from "../../lib/event-component-attachment-policy.mjs";

// XMLHttpRequest exposes real uploaded byte counts (fetch does not).
// 100% means the request body reached the network, not that storage verified it.
export function xhrUpload(url, {method = "POST", headers = {}, body, credentials = "omit", onProgress, createRequest = () => new XMLHttpRequest()} = {}) {
  return new Promise((resolve, reject) => {
    const xhr = createRequest();
    xhr.open(method, url, true);
    xhr.withCredentials = credentials === "include";
    Object.entries(headers || {}).forEach(([name, value]) => xhr.setRequestHeader(name, value));
    const totalBytes = typeof body === "string" ? new TextEncoder().encode(body).length : Number(body?.size || 0);
    xhr.upload.onprogress = event => {
      const total = event.lengthComputable ? event.total : totalBytes;
      if (total > 0) onProgress?.(Math.min(100, Math.floor(100 * event.loaded / total)));
    };
    xhr.upload.onload = () => onProgress?.(100);
    xhr.onload = () => resolve({
      ok: xhr.status >= 200 && xhr.status < 300,
      status: xhr.status,
      json: async () => JSON.parse(xhr.responseText),
    });
    const fail = () => reject(new Error("Upload connection interrupted. Please try again."));
    xhr.onerror = fail;
    xhr.onabort = fail;
    xhr.ontimeout = fail;
    xhr.send(body);
  });
}

// Retain the existing small-file path. Large files go directly to Storage
// with a short-lived, object-specific ticket, not through the Vercel body.
export async function uploadEventComponentDocument(file, {post,fetchStorage,readDataUrl,onProgress}) {
  const meta = validateEventAttachment({fileName:file.name,mime:file.type,size:file.size});
  if (meta.size <= EVENT_ATTACHMENT_PROXY_MAX_BYTES) {
    return post({action:"upload-file",fileName:meta.name,size:meta.size,dataUrl:await readDataUrl(file)},onProgress);
  }
  const issued = await post({action:"prepare-file-upload",fileName:meta.name,mime:meta.type,size:meta.size});
  if (!issued?.uploadRef || !issued.upload?.signedUrl || issued.upload.method !== "PUT") {
    throw new Error("Could not prepare the direct attachment upload.");
  }
  let response;
  try {
    const send = fetchStorage || (onProgress ? xhrUpload : fetch);
    response = await send(issued.upload.signedUrl,{method:"PUT",headers:issued.upload.headers,body:file,credentials:"omit",redirect:"error",...(onProgress ? {onProgress} : {})});
  } catch {
    throw new Error("Could not reach file storage. Check your connection and try again.");
  }
  if (!response.ok) {
    if (response.status === 413) throw new Error("Storage rejected the file size. Ask an administrator to verify the Storage limit.");
    throw new Error("The attachment upload failed. Please try again.");
  }
  const complete = await post({action:"complete-file-upload",uploadRef:issued.uploadRef});
  if (!complete?.file?.url || complete.file.size !== meta.size) throw new Error("The upload could not be verified. Please try again.");
  return complete;
}

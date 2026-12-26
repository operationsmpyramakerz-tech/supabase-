import { EVENT_ATTACHMENT_PROXY_MAX_BYTES, validateEventAttachment } from "../../lib/event-component-attachment-policy.mjs";

// Retain the existing small-file path. Large files go directly to Storage
// with a short-lived, object-specific ticket, not through the Vercel body.
export async function uploadEventComponentDocument(file, {post,fetchStorage=fetch,readDataUrl}) {
  const meta = validateEventAttachment({fileName:file.name,mime:file.type,size:file.size});
  if (meta.size <= EVENT_ATTACHMENT_PROXY_MAX_BYTES) {
    return post({action:"upload-file",fileName:meta.name,size:meta.size,dataUrl:await readDataUrl(file)});
  }
  const issued = await post({action:"prepare-file-upload",fileName:meta.name,mime:meta.type,size:meta.size});
  if (!issued?.uploadRef || !issued.upload?.signedUrl || issued.upload.method !== "PUT") {
    throw new Error("Could not prepare the direct attachment upload.");
  }
  let response;
  try {
    response = await fetchStorage(issued.upload.signedUrl,{method:"PUT",headers:issued.upload.headers,body:file,credentials:"omit",redirect:"error"});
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

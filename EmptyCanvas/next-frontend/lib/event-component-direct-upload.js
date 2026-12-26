import "server-only";
import { randomUUID } from "node:crypto";
import { createSignedUploadUrl, getSupabaseConfig, storagePublicUrl } from "./supabase-rest";
import { createUploadReference, verifyUploadReference, verifyCompletedUpload, storageOwner } from "./storage-direct";
import { EVENT_ATTACHMENT_MAX_BYTES, validateEventAttachment, eventAttachmentAllowed } from "./event-component-attachment-policy.mjs";

function failure(message, status = 400) { const error = new Error(message); error.status = status; return error; }
function scopeFor(componentId) { return `event-component-attachment:${componentId || "new"}`; }
const prefix = "events/components/files/";

export async function prepareEventComponentFileUpload(account, componentId, input) {
  const {name,type,size} = validateEventAttachment(input);
  const owner = storageOwner(account);
  if (!owner) throw failure("Login is required before uploading files.",401);
  const bucket = getSupabaseConfig().storageBucket;
  const safeName = name.replace(/[^a-z0-9._-]/gi,"_").replace(/^_+|_+$/g,"").slice(-120) || "attachment";
  const path = `${prefix}${randomUUID()}-${safeName}`;
  const ticket = await createSignedUploadUrl(path,{bucketName:bucket});
  const uploadRef = createUploadReference({bucket,path,name,type,size,maxSize:EVENT_ATTACHMENT_MAX_BYTES,
    scope:scopeFor(componentId),owner});
  return {upload:{signedUrl:ticket.signedUrl,method:"PUT",headers:{"Content-Type":type,"x-upsert":"false"}},uploadRef};
}

export async function completeEventComponentFileUpload(account, componentId, reference) {
  const payload = verifyUploadReference(reference);
  const owner = storageOwner(account);
  if (!owner || payload.owner !== owner || payload.scope !== scopeFor(componentId)
      || payload.bucket !== getSupabaseConfig().storageBucket
      || !/^events\/components\/files\/[a-f0-9-]{36}-[a-zA-Z0-9._-]+$/.test(payload.path || "")
      || payload.maxSize !== EVENT_ATTACHMENT_MAX_BYTES) {
    throw failure("This attachment upload does not belong to this component or account.",403);
  }
  const expected = validateEventAttachment({fileName:payload.name,mime:payload.type,size:payload.size});
  const verified = await verifyCompletedUpload(payload);
  if (verified.size !== expected.size || !eventAttachmentAllowed(expected.name,verified.type)) {
    throw failure("The stored attachment did not match the selected file.",409);
  }
  const url = storagePublicUrl(payload.path,payload.bucket);
  if (!url) throw failure("Could not resolve the stored attachment.",502);
  return {url,file:{url,name:expected.name,mime:expected.type,size:verified.size}};
}

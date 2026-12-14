import "server-only";

import { randomUUID } from "node:crypto";
import { assertPrivateStorageBucket, createSignedDownloadUrl, deleteStorageObjects, uploadStorageObject } from "./supabase-rest";
import { parseEventTeamIdImage, parseEventTeamProfileImage } from "./event-team-public-image-policy.mjs";

const BUCKET = "event-team-profile-photos";

function validPath(value) {
  return /^profiles\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(?:jpg|png|webp)$/i.test(String(value || ""));
}

export async function storeEventTeamProfilePhoto(dataUrl) {
  const { mime, buffer } = parseEventTeamProfileImage(dataUrl);
  const extension = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" }[mime];
  const path = `profiles/${randomUUID()}.${extension}`;
  await assertPrivateStorageBucket(BUCKET);
  try {
    await uploadStorageObject(path, buffer, { bucketName: BUCKET, contentType: mime, upsert: false });
  } catch (error) {
    await removeEventTeamProfilePhoto(path).catch(() => null);
    throw error;
  }
  return path;
}

export async function eventTeamProfilePhotoUrl(path) {
  if (!validPath(path)) return "";
  await assertPrivateStorageBucket(BUCKET);
  const result = await createSignedDownloadUrl(path, { bucketName: BUCKET, expiresIn: 180 });
  return result.signedUrl;
}

export async function removeEventTeamProfilePhoto(path) {
  if (!validPath(path)) return;
  await deleteStorageObjects([path], { bucketName: BUCKET });
}


// Same private bucket, separate namespace. Identity photos must never be
// served by the directory's profile-photo endpoint.
export function isPrivateEventTeamIdPhoto(value) {
  return /^identity\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(?:jpg|png|webp)$/i.test(String(value || ""));
}

export async function storePrivateEventTeamIdPhoto(dataUrl) {
  const { mime, buffer } = parseEventTeamIdImage(dataUrl);
  const extension = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" }[mime];
  const path = `identity/${randomUUID()}.${extension}`;
  await assertPrivateStorageBucket(BUCKET);
  try {
    await uploadStorageObject(path, buffer, { bucketName: BUCKET, contentType: mime, upsert: false });
  } catch (error) {
    await removePrivateEventTeamIdPhoto(path).catch(() => null);
    throw error;
  }
  return path;
}

export async function privateEventTeamIdPhotoUrl(path) {
  if (!isPrivateEventTeamIdPhoto(path)) return "";
  await assertPrivateStorageBucket(BUCKET);
  const result = await createSignedDownloadUrl(path, { bucketName: BUCKET, expiresIn: 180 });
  return result.signedUrl;
}

export async function removePrivateEventTeamIdPhoto(path) {
  if (!isPrivateEventTeamIdPhoto(path)) return;
  await deleteStorageObjects([path], { bucketName: BUCKET });
}

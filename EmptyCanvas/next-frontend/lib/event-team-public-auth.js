import "server-only";

import {
  createHash,
  createHmac,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from "node:crypto";

import { deleteStorageObjects, insert, rpc, select, selectById, updateById } from "./supabase-rest";
import { createEventTeamMember, deleteEventTeamMember, uploadEventTeamIdPhoto } from "./event-team-data";
import { parseEventTeamProfileImage, publicTeamUploadIsWithinLimit } from "./event-team-public-image-policy.mjs";
import { addMemberRequiredErrors, normalizeRegistrationId, publicRegistrationPayment } from "./event-team-registration-policy.mjs";
import {
  eventTeamProfilePhotoUrl, isPrivateEventTeamIdPhoto, privateEventTeamIdPhotoUrl, removeEventTeamProfilePhoto,
  removePrivateEventTeamIdPhoto, storeEventTeamProfilePhoto, storePrivateEventTeamIdPhoto,
} from "./event-team-profile-photo";

import { eventTeamLinkEmail, normalizePortalEmail } from "./event-team-portal-links.mjs";
import { validInviteId, validInviteToken } from "./event-staffing-invite.mjs";
import { sendStaffingInviteMessage } from "./users-center-email";
import { validStaffingDay } from "./event-staffing.mjs";

const PUBLIC_ROLES = new Set(["instructor", "usher", "organizer"]);
const SESSION_COOKIE = "event_team_public_session_v1";
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30;
const ACCOUNT_TABLE = "event_team_public_accounts";

function text(value, maxLength = 500) {
  return String(value ?? "")
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLength);
}

function normalizeRole(value) {
  const raw = text(value, 40).toLowerCase().replace(/[\s-]+/g, "_");
  return PUBLIC_ROLES.has(raw) ? raw : "";
}

export function normalizePublicNationalId(value) {
  return normalizeRegistrationId(value).slice(0, 30);
}

function publicAccountTable() {
  return text(process.env.SUPABASE_EVENT_TEAM_PUBLIC_ACCOUNTS_TABLE, 120) || ACCOUNT_TABLE;
}

function teamTable() {
  return text(process.env.SUPABASE_EVENT_TEAM_TABLE, 120) || "event_team_members";
}

function sessionSecret() {
  const raw = String(
    process.env.EVENT_TEAM_PUBLIC_SESSION_SECRET ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.SUPABASE_SECRET_KEY ||
    process.env.SUPABASE_SERVICE_KEY ||
    process.env.SESSION_SECRET ||
    "",
  ).trim();
  if (!raw) {
    const error = new Error("Public Event Team session secret is not configured.");
    error.status = 500;
    throw error;
  }
  return createHash("sha256").update(raw).digest();
}

function encodeJson(value) {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function decodeJson(value) {
  try {
    return JSON.parse(Buffer.from(String(value || ""), "base64url").toString("utf8"));
  } catch {
    return null;
  }
}

function signatureFor(payloadPart) {
  return createHmac("sha256", sessionSecret()).update(payloadPart).digest("base64url");
}

export function createPublicEventTeamSession(account = {}) {
  const payload = encodeJson({
    aid: text(account?.id, 120),
    mid: text(account?.member_id || account?.memberId, 120),
    ver: account?.session_version || 0,
    exp: Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS,
  });
  return `${payload}.${signatureFor(payload)}`;
}

export function verifyPublicEventTeamSession(token) {
  const raw = text(token, 6000);
  const [payloadPart, signaturePart, extra] = raw.split(".");
  if (!payloadPart || !signaturePart || extra) return null;

  const expected = Buffer.from(signatureFor(payloadPart));
  const received = Buffer.from(signaturePart);
  if (expected.length !== received.length || !timingSafeEqual(expected, received)) return null;

  const payload = decodeJson(payloadPart);
  const accountId = text(payload?.aid, 120);
  const memberId = text(payload?.mid, 120);
  const exp = Number(payload?.exp || 0);
  if (!accountId || !memberId || !Number.isFinite(exp) || exp <= Math.floor(Date.now() / 1000)) return null;
  return { accountId, memberId, exp, version: Number(payload?.ver ?? 0) };
}

export const publicEventTeamSessionCookie = Object.freeze({
  name: SESSION_COOKIE,
  maxAge: SESSION_TTL_SECONDS,
});

function passwordHash(password) {
  const raw = String(password ?? "");
  if (raw.length < 6 || raw.length > 128) {
    throw publicError("Password must be between 6 and 128 characters.", 400, "PASSWORD_LENGTH");
  }
  const salt = randomBytes(16);
  const digest = scryptSync(raw, salt, 64);
  return `scrypt$${salt.toString("base64url")}$${digest.toString("base64url")}`;
}

function passwordMatches(password, encoded) {
  const [scheme, saltPart, hashPart, extra] = String(encoded || "").split("$");
  if (scheme !== "scrypt" || !saltPart || !hashPart || extra) return false;
  try {
    const expected = Buffer.from(hashPart, "base64url");
    const actual = scryptSync(String(password ?? ""), Buffer.from(saltPart, "base64url"), expected.length);
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

async function accountByNationalId(nationalId) {
  const rows = await select(publicAccountTable(), {
    select: "*",
    national_id: `eq.${nationalId}`,
    limit: "1",
  }, { profileName: "events.team-public-account-by-id" });
  return Array.isArray(rows) ? rows[0] || null : null;
}

async function accountById(id) {
  return await selectById(publicAccountTable(), id, { profileName: "events.team-public-account" });
}

function profileFrom(member = {}, account = {}) {
  return {
    id: text(member?.id, 120),
    name: text(member?.name, 180),
    nationalId: normalizePublicNationalId(account?.national_id || member?.national_id),
    phone: text(member?.phone, 60),
    email: text(account?.recovery_email || member?.email, 220),
    recoveryEmail: text(account?.recovery_email, 220),
    governorate: text(member?.governorate, 120),
    instapay: text(member?.instapay, 120),
    wallet: text(member?.wallet, 120),
    station: text(member?.station, 180),
    idPhotoUrl: text(member?.id_photo_url || member?.idPhotoUrl, 2000),
    paymentMethod: member?.instapay ? "instapay" : member?.wallet ? "wallet" : member?.registration_payment_method === "none" ? "none" : "",
    isActive: member?.is_active !== false && member?.isActive !== false,
    createdAt: member?.created_at || member?.createdAt || null,
  };
}

async function publicProfile(member, account, path = member?.profile_photo_path) {
  const profile = profileFrom(member, account);
  if (isPrivateEventTeamIdPhoto(member?.id_photo_url)) {
    profile.idPhotoUrl = await privateEventTeamIdPhotoUrl(member.id_photo_url).catch(() => "");
  }
  profile.profilePhotoUrl = await eventTeamProfilePhotoUrl(path).catch(() => "");
  return profile;
}

function duplicateError(message = "") {
  return /duplicate key|23505|unique constraint/i.test(String(message || ""));
}

function publicError(message, status = 400, code = "") {
  const error = new Error(message);
  error.status = status;
  if (code) error.code = code;
  return error;
}

export async function registerPublicEventTeamMember(body = {}) {
  return registerEventTeamAccount(body);
}

export async function createEventTeamMemberWithAccount(body, actor) {
  const [firstError] = Object.values(addMemberRequiredErrors(body));
  if (firstError) throw publicError(firstError, 400, "ADD_MEMBER_INVALID");
  const { member } = await registerEventTeamAccount(body, actor);
  return member;
}

async function registerEventTeamAccount(body, actor = null) {
  const nationalId = normalizeRegistrationId(body?.nationalId || body?.national_id);
  if (nationalId.length !== 14) throw publicError("Enter all 14 digits of your national ID number.", 400, "INVALID_ID");

  const name = text(body?.name, 180);
  if (!name) throw publicError("Full name is required.", 400, "NAME_REQUIRED");
  const recoveryEmail = normalizePortalEmail(body.email);
  if (text(body.email) && !recoveryEmail) throw publicError("Enter a valid email address.", 400, "INVALID_EMAIL");
  const payment = publicRegistrationPayment(body);
  if (!payment.ok) throw publicError(payment.error, 400, "INVALID_PAYMENT");

  // Validate credentials and reject user-provided image URLs before any
  // storage write. A public signup must not attach arbitrary external URLs.
  if (text(body?.idPhotoUrl || body?.id_photo_url, 2000)) {
    throw publicError("Please refresh the registration form and choose your ID photo again.", 400, "PHOTO_URL_NOT_ALLOWED");
  }
  if (text(body?.profilePhotoUrl || body?.profile_photo_url || body?.profilePhotoPath || body?.profile_photo_path, 2000)) {
    throw publicError("Choose the profile photo from your device.", 400, "PHOTO_URL_NOT_ALLOWED");
  }
  if (actor && (typeof body?.password !== "string" || body.password !== body.confirmPassword)) {
    throw publicError("Passwords do not match.", 400, "PASSWORD_MISMATCH");
  }
  const encodedPassword = passwordHash(body?.password);
  const imageData = String(body?.idPhotoDataUrl || "");
  if (imageData && !publicTeamUploadIsWithinLimit(imageData)) {
    throw publicError("The ID photo is too large. Please choose a smaller image.", 413, "PHOTO_TOO_LARGE");
  }
  const profileImage = String(body?.profilePhotoDataUrl || "");
  if (profileImage) parseEventTeamProfileImage(profileImage);
  const existing = await accountByNationalId(nationalId);
  if (existing) throw publicError("This ID number is already registered. Sign in to view your data.", 409, "ALREADY_REGISTERED");

  let member = null;
  let uploaded = null;
  let profilePhotoPath = "";
  let privateIdPhotoPath = "";
  try {
    if (profileImage) profilePhotoPath = await storeEventTeamProfilePhoto(profileImage);
    if (imageData && actor) {
      privateIdPhotoPath = await storePrivateEventTeamIdPhoto(imageData);
    } else if (imageData) {
      uploaded = await uploadEventTeamIdPhoto({ dataUrl: imageData, fileName: body?.idPhotoFileName || "id-photo.webp" });
    }
    member = await createEventTeamMember({
      name,
      nationalId,
      phone: body?.phone,
      email: recoveryEmail,
      governorate: body?.governorate,
      instapay: payment.instapay,
      wallet: payment.wallet,
      station: body?.station,
      idPhotoUrl: uploaded?.url || "",
      notes: actor ? body?.notes : "",
      isActive: true,
    }, actor || {}, { profilePhotoPath, paymentMethod: payment.method, privateIdPhotoPath });

    const account = await insert(publicAccountTable(), {
      member_id: member.id,
      national_id: nationalId,
      password_hash: encodedPassword,
      ...(recoveryEmail ? { recovery_email: recoveryEmail } : {}),
      ...(!actor ? { last_login_at: new Date().toISOString() } : {}),
    });

    if (actor) return { member };
    return {
      account,
      member,
      profile: await publicProfile({ ...member, registration_payment_method: payment.method }, account, profilePhotoPath),
    };
  } catch (error) {
    if (member?.id) {
      await deleteEventTeamMember(member.id).catch(() => null);
    } else {
      if (profilePhotoPath) await removeEventTeamProfilePhoto(profilePhotoPath).catch(() => null);
      if (privateIdPhotoPath) await removePrivateEventTeamIdPhoto(privateIdPhotoPath).catch(() => null);
    }
    // Do not leave an orphan public document if account creation fails.
    if (uploaded?.objectPath) {
      await deleteStorageObjects([uploaded.objectPath]).catch(() => null);
    }
    if (JSON.stringify(error?.details || {}).includes("erp_event_team_recovery_email") || String(error?.message).includes("erp_event_team_recovery_email")) {
      throw publicError("Use a different email address or leave the email blank and add one from your profile.", 400, "EMAIL_UNAVAILABLE");
    }
    if (duplicateError(error?.message)) {
      throw publicError("This ID number is already registered. Sign in to view your data.", 409, "ALREADY_REGISTERED");
    }
    throw error;
  }
}

export async function loginPublicEventTeamMember(body = {}) {
  const nationalId = normalizePublicNationalId(body?.nationalId || body?.national_id);
  const password = String(body?.password ?? "");
  if (!nationalId || !password) throw publicError("ID number and password are required.");

  const account = await accountByNationalId(nationalId);
  if (!account || !passwordMatches(password, account?.password_hash)) {
    throw publicError("The ID number or password is incorrect.", 401, "INVALID_LOGIN");
  }

  const member = await selectById(teamTable(), account.member_id, { profileName: "events.team-public-member-login" });
  if (!member) throw publicError("Your Event Team record could not be found. Contact the event organizer.", 404, "MEMBER_NOT_FOUND");
  if (member?.is_active === false) throw publicError("This Event Team registration is inactive. Contact the event organizer.", 403, "INACTIVE_MEMBER");

  await updateById(publicAccountTable(), account.id, { last_login_at: new Date().toISOString() }).catch(() => null);
  return { account, member, profile: await publicProfile(member, account) };
}

export async function requirePublicEventTeamIdentity(token) {
  const session = verifyPublicEventTeamSession(token);
  if (!session) return null;

  const account = await accountById(session.accountId);
  if (!account || text(account?.member_id) !== session.memberId || (account.session_version || 0) !== session.version) return null;
  const member = await selectById(teamTable(), session.memberId, { profileName: "events.team-public-member-profile" });
  if (!member || member.is_active === false) return null;
  return { account, member };
}

export async function profileFromPublicEventTeamSession(token) {
  const identity = await requirePublicEventTeamIdentity(token);
  return identity && { ...identity, profile: await publicProfile(identity.member, identity.account) };
}

export async function getPublicTeamOpportunities(identity, month) {
  const from = String(month || "");
  if (!/^\d{4}-\d{2}-01$/.test(from) || !validStaffingDay(from)) throw publicError("Choose a valid calendar month.");
  // Keep prior shift applications visible in history without offering shift selection.
  const [result,legacy]=await Promise.all([
    rpc("erp_event_role_portal_read_v1", {p_member:identity.member.id,p_from:from},{attempts:1}),
    rpc("erp_event_team_portal_read_v1", {p_member:identity.member.id,p_from:from},{attempts:1})
  ]);
  return {...result,legacyApplications:legacy?.applications || []};
}

export async function requestPublicTeamShift(identity, payload) {
  const decline=payload?.decision==="declined";
  const role=payload?.role;
  const validRole=typeof role==="string" && (/^(instructor|usher|organizer)$/.test(role) || /^daily:[0-9a-f-]{36}$/.test(role));
  const cost=payload?.unitCost;
  if (!validInviteId(payload?.eventId) || !validStaffingDay(payload?.day) ||
    (!decline && (!validRole || typeof cost!=="number" || !Number.isFinite(cost) || cost<0 || cost>1000000)))
    throw publicError("Choose a valid published role.");
  await rpc("erp_event_role_portal_reply_v1",{
    p_event:payload.eventId,p_day:payload.day,p_member:identity.member.id,
    p_role:decline?null:role,p_cost:decline?null:cost,p_reply:decline?"declined":"accepted",
  },{attempts:1});
}

export async function updatePublicTeamProfile(identity, body = {}) {
  const { member, account } = identity;
  const name = text(body.name, 180);
  const payment = publicRegistrationPayment(body);
  if (!name || !payment.ok) throw publicError(!name ? "Full name is required." : payment.error);
  if (payment.instapay !== text(member.instapay) || payment.wallet !== text(member.wallet)) {
    if (!passwordMatches(body.currentPassword, account.password_hash)) throw publicError("Enter your current password to change payment details.", 403);
  }
  const photo = String(body.profilePhotoDataUrl || "");
  if (photo) parseEventTeamProfileImage(photo);
  const oldPath = text(member.profile_photo_path);
  const newPath = photo ? await storeEventTeamProfilePhoto(photo) : "";
  const replacePhoto = Boolean(newPath || body.removePhoto === true);
  const changes = {
    name, phone: text(body.phone,60) || null, governorate: text(body.governorate,120) || null,
    instapay: payment.instapay || null, wallet: payment.wallet || null, registration_payment_method: payment.method,
    ...(Object.hasOwn(body, "station") ? { station: text(body.station,180) || null } : {}),
    ...(replacePhoto ? { profile_photo_path: newPath || null } : {}),
  };
  let saved;
  try {
    saved = await updateById(teamTable(), member.id, changes);
    if (!saved) throw publicError("Your profile could not be saved.", 409);
  } catch (error) {
    if (newPath) await removeEventTeamProfilePhoto(newPath).catch(() => {});
    throw error;
  }
  if (replacePhoto && oldPath && oldPath !== newPath) await removeEventTeamProfilePhoto(oldPath).catch(() => {});
  return await publicProfile(saved, account);
}

const digestToken = value => createHash("sha256").update(value).digest("hex");

async function sendPublicTeamAccountLink(account, recipient, kind) {
  const token = randomBytes(32).toString("base64url");
  const origin = process.env.ERP_PUBLIC_APP_URL || process.env.NEXT_PUBLIC_APP_URL || process.env.NEXT_PUBLIC_SITE_URL || "https://operation.propyramakerz.com";
  const email = eventTeamLinkEmail({ recipient, kind, origin, token });
  const issued = await rpc("erp_event_team_issue_link_v1", {
    p_account: account.id, p_kind: kind, p_destination: recipient, p_digest: digestToken(token), p_version: account.session_version || 0,
  }, { attempts: 1 });
  if (issued !== true) return false;
  await sendStaffingInviteMessage(email);
  return true;
}

export async function requestPublicTeamRecovery(value) {
  const email = normalizePortalEmail(value);
  if (!email) return;
  // Quoting prevents email characters from being interpreted as PostgREST filter syntax.
  const filter = JSON.stringify(email);
  const rows = await select(publicAccountTable(), { select: "id,session_version,recovery_email", recovery_email: `eq.${filter}`, limit: 1 });
  if (rows?.[0]?.recovery_email === email) await sendPublicTeamAccountLink(rows[0], email, "reset");
}

export async function requestPublicTeamEmailChange(identity, payload) {
  const email = normalizePortalEmail(payload?.email);
  if (!email || email === identity.account.recovery_email) throw publicError("Enter a different, valid email address.");
  if (!passwordMatches(payload?.currentPassword, identity.account.password_hash)) throw publicError("Enter your current password to change your email.", 403);
  let sent;
  try { sent = await sendPublicTeamAccountLink(identity.account, email, "email"); }
  catch { throw publicError("Could not send the confirmation email. Try again shortly.", 503); }
  if (!sent) throw publicError("Email change is unavailable for this address right now. Try again later or choose another address.", 409);
}

export async function completePublicTeamLink(kind, body) {
  if (!validInviteToken(body?.token)) throw publicError("This link is invalid or expired. Request a new one.");
  const digest = digestToken(body.token);
  if (kind === "reset" && (typeof body.password !== "string" || body.password.length < 8 || body.password.length > 128)) {
    throw publicError("Use a password between 8 and 128 characters.");
  }
  const valid = await rpc("erp_event_team_link_valid_v1", { p_kind: kind, p_digest: digest }, { attempts: 1 });
  if (valid !== true) throw publicError("This link is invalid or expired. Request a new one.");
  const completed = await rpc("erp_event_team_use_link_v1", {
    p_kind: kind, p_digest: digest, p_password_hash: kind === "reset" ? passwordHash(body.password) : null,
  }, { attempts: 1 });
  if (completed !== true) throw publicError("This link is invalid or expired. Request a new one.");
}

export function eventTeamPublicAuthError(error) {
  const raw = String(error?.message || "");
  if (/event_team_public_accounts|national_id|schema cache|PGRST204|PGRST205|42P01|42703/i.test(raw)) {
    return "Public Event Team registration is not installed yet. Run supabase_event_team_public_portal.sql in Supabase.";
  }
  return raw || "Public Event Team request failed.";
}

export const __eventTeamPublicAuthTest = {
  normalizeRole,
  passwordMatches,
  profileFrom,
};

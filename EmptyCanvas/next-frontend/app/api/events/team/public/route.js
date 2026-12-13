import { after, NextResponse } from "next/server";
import { PUBLIC_TEAM_MAX_BODY_BYTES } from "../../../../../lib/event-team-public-image-policy.mjs";

import {
  completePublicTeamLink,
  getPublicTeamOpportunities,
  requestPublicTeamEmailChange,
  requestPublicTeamRecovery,
  requestPublicTeamShift,
  requirePublicEventTeamIdentity,
  updatePublicTeamProfile,
  createPublicEventTeamSession,
  eventTeamPublicAuthError,
  loginPublicEventTeamMember,
  profileFromPublicEventTeamSession,
  publicEventTeamSessionCookie,
  registerPublicEventTeamMember,
} from "../../../../../lib/event-team-public-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const maxDuration = 60;

function json(payload, init = {}) {
  return NextResponse.json(payload, {
    ...init,
    headers: { "Cache-Control": "private, no-store", ...(init.headers || {}) },
  });
}

function sessionToken(request) {
  return String(request?.cookies?.get?.(publicEventTeamSessionCookie.name)?.value || "").trim();
}

function setSession(response, account) {
  response.cookies.set(publicEventTeamSessionCookie.name, createPublicEventTeamSession(account), {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: publicEventTeamSessionCookie.maxAge,
  });
  return response;
}

function clearSession(response) {
  response.cookies.set(publicEventTeamSessionCookie.name, "", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });
  return response;
}

export async function GET(request) {
  try {
    const month = new URL(request.url).searchParams.get("month");
    if (month !== null) {
      const identity = await requirePublicEventTeamIdentity(sessionToken(request));
      if (!identity) return json({ ok: false, error: "Sign in to view available events." }, { status: 401 });
      const opportunities = await getPublicTeamOpportunities(identity, month);
      return json({ ok: true, ...opportunities });
    }
    const result = await profileFromPublicEventTeamSession(sessionToken(request));
    if (!result?.profile) return json({ ok: false, authenticated: false }, { status: 401 });
    return json({ ok: true, authenticated: true, profile: result.profile });
  } catch (error) {
    const status = Number(error?.status) || 500;
    if (status !== 400) console.error("[events-team-public] Profile or opportunities could not be loaded.");
    return json({ ok: false, authenticated: false, error: status === 400 ? "Choose a valid calendar month." : "Could not load the Event Team portal. Try again." }, { status });
  }
}

async function readBoundedJson(request) {
  if (Number(request.headers.get("content-length") || 0) > PUBLIC_TEAM_MAX_BODY_BYTES) {
    const error = new Error("The request is too large.");
    error.status = 413;
    throw error;
  }
  if (!request.body) return {};
  const reader = request.body.getReader();
  const chunks = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > PUBLIC_TEAM_MAX_BODY_BYTES) {
        await reader.cancel().catch(() => {});
        const error = new Error("The request is too large.");
        error.status = 413;
        throw error;
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { return {}; }
}

export async function POST(request) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") || "") ||
      request.headers.get("sec-fetch-site") === "cross-site") return json({ ok: false, error: "Invalid request." }, { status: 400 });
  let body;
  try { body = await readBoundedJson(request); }
  catch (error) { return json({ ok: false, error: error?.message || "Invalid request." }, { status: error?.status || 400 }); }
  const action = typeof body?.action === "string" ? body.action.trim().toLowerCase() : "";

  try {
    const payload = body?.payload || body;
    if (action === "forgot") {
      const email = payload?.email;
      after(async () => {
        try { await requestPublicTeamRecovery(email); }
        catch { console.warn("[events-team-public] Email recovery could not be processed."); }
      });
      return json({ ok: true }, { status: 202 });
    }
    if (action === "reset-password" || action === "confirm-email") {
      await completePublicTeamLink(action === "reset-password" ? "reset" : "email", payload);
      return clearSession(json({ ok: true }));
    }
    if (["apply", "update-profile", "change-email"].includes(action)) {
      const identity = await requirePublicEventTeamIdentity(sessionToken(request));
      if (!identity) return json({ ok: false, error: "Sign in again to continue." }, { status: 401 });
      if (action === "apply") await requestPublicTeamShift(identity, payload);
      if (action === "change-email") await requestPublicTeamEmailChange(identity, payload);
      const profile = action === "update-profile" ? await updatePublicTeamProfile(identity, payload) : undefined;
      return json({ ok: true, profile });
    }

    if (action === "signup") {
      const result = await registerPublicEventTeamMember(body?.payload || body);
      const response = json({ ok: true, authenticated: true, profile: result.profile }, { status: 201 });
      return setSession(response, result.account);
    }

    if (action === "login") {
      const result = await loginPublicEventTeamMember(body?.payload || body);
      const response = json({ ok: true, authenticated: true, profile: result.profile });
      return setSession(response, result.account);
    }

    if (action === "logout") {
      return clearSession(json({ ok: true, authenticated: false }));
    }


    return json({ ok: false, error: "Unsupported public Event Team action." }, { status: 400 });
  } catch (error) {
    const code = error?.details?.code || error?.code;
    const known = { "23514": 409, "23P01": 409, "22P02": 400, "22023": 400, P0002: 404 };
    if (["apply","update-profile","change-email","reset-password","confirm-email"].includes(action)) {
      const businessStatus = Object.hasOwn(known, code) ? known[code] : 0;
      const status = businessStatus || Number(error?.status) || 502;
      return json({ ok: false, error: (businessStatus || [400,403,409,413,503].includes(status)) ? eventTeamPublicAuthError(error) : "Could not complete the request. Try again." }, { status });
    }
    console.error("[events-team-public] Authentication action failed.", Number(error?.status) || 500);
    return json({
      ok: false,
      error: eventTeamPublicAuthError(error),
      code: String(error?.code || ""),
    }, { status: Number(error?.status) || 500 });
  }
}

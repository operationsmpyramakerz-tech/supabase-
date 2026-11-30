import { NextResponse } from "next/server";
import { getDirectAccountGate } from "../../../../lib/products-auth";
import { loadOwnSignature, saveOwnSignature } from "../../../../lib/signature-account";
import { readSignatureRequest } from "../../../../lib/signature-image-policy.mjs";

export const dynamic = "force-dynamic";
export const revalidate = 0;
export const runtime = "nodejs";

function response(body, status = 200) {
  return NextResponse.json(body, {
    status,
    headers: {
      "Cache-Control": "private, no-store, max-age=0",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

async function authenticatedAccount() {
  const gate = await getDirectAccountGate([]);
  if (!gate.ok || !gate.account) {
    throw Object.assign(new Error("Authentication required."), { status: gate.status || 503, publicSignatureError: true });
  }
  // The signature is a personal credential available to the authenticated
  // owner, even if they cannot edit profile fields or change passwords.
  return gate.account;
}

function failed(error) {
  const status = Number(error?.status);
  if (error?.publicSignatureError && [400, 401, 403, 409, 413, 415, 429].includes(status)) return response({ ok: false, error: error.message }, status);
  // Never log or return image bytes, password, database error body or digest.
  return response({ ok: false, error: "Signature service is unavailable. Please try again." }, 503);
}

export async function GET(request) {
  try {
    const account = await authenticatedAccount();
    const includeImage = new URL(request.url).searchParams.get("preview") === "1";
    return response({ ok: true, signature: await loadOwnSignature(account, includeImage) });
  } catch (error) { return failed(error); }
}

export async function POST(request) {
  try {
    const account = await authenticatedAccount();
    const body = await readSignatureRequest(request);
    return response({ ok: true, signature: await saveOwnSignature(account, body) });
  } catch (error) { return failed(error); }
}

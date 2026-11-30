import { encodeSignaturePng, signatureMemberId, signatureVersion } from "./signature-image-policy.mjs";

const problem = (message, status) => Object.assign(new Error(message), { status, publicSignatureError: true });

function unwrapSignature(result) {
  const row = Array.isArray(result) ? result[0] : result;
  if (!row || typeof row !== "object") throw problem("Signature storage is unavailable.", 503);
  return row;
}

export function createSignatureAccountService({ rpc, verifyAccountPassword }) {
async function loadOwnSignature(account, includeImage = false) {
  const result = unwrapSignature(await rpc("erp_signature_current_v1", {
    p_member_id: signatureMemberId(account),
    p_include_image: includeImage === true,
  }));
  return {
    version: result.version || null,
    createdAt: result.created_at || null,
    method: result.method || null,
    ...(includeImage && result.png ? { image: `data:image/png;base64,${result.png}` } : {}),
  };
}

async function saveOwnSignature(account, body) {
  const memberId = signatureMemberId(account);
  const expectedVersion = signatureVersion(body.expectedVersion);
  const current = await loadOwnSignature(account);
  if (current.version !== expectedVersion) throw problem("Your signature changed. Reopen and try again.", 409);
  const { png, digest } = encodeSignaturePng(body.alpha);
  if (current.version !== null) {
    // A verification result is not reusable. Verify the current password in
    // the same authenticated request; no client-supplied member ID is used.
    if (!body.currentPassword?.trim()) throw problem("Enter your current password to replace your signature.", 400);
    const allowed = await rpc("erp_signature_attempt_v1", { p_member_id: memberId });
    if (allowed !== true) throw problem("Too many attempts. Try again in 15 minutes.", 429);
    try {
      const verified = await verifyAccountPassword(account, body.currentPassword);
      if (String(verified?.id) !== memberId) throw problem("Account identity mismatch.", 403);
    } catch (error) {
      if ([400, 401, 403].includes(Number(error?.status))) throw problem("Current password could not be verified.", 403);
      throw problem("Password verification is unavailable.", 503);
    }
  }
  const saved = unwrapSignature(await rpc("erp_signature_save_v1", {
    p_member_id: memberId,
    p_expected_version: expectedVersion,
    p_png: png,
    p_digest: digest,
    p_method: body.method,
  }));
  if (saved.conflict) throw problem("Your signature changed. Reopen and try again.", 409);
  if (!saved.version) throw problem("Signature was not saved. Reopen and retry.", 503);
  return { version: saved.version, createdAt: saved.created_at, method: saved.method };
}

return { loadOwnSignature, saveOwnSignature };
}

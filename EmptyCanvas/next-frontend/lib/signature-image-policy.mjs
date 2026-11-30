// Signature images are derived from bounded alpha-only input, never from an
// arbitrary user-supplied PNG/SVG or URL. The server builds the canonical PNG.
import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";

export const SIGNATURE_WIDTH = 480;
export const SIGNATURE_HEIGHT = 180;
export const SIGNATURE_PIXELS = SIGNATURE_WIDTH * SIGNATURE_HEIGHT;
export const SIGNATURE_ALPHA_LENGTH = Math.ceil(SIGNATURE_PIXELS / 3) * 4;
export const SIGNATURE_REQUEST_LIMIT = SIGNATURE_ALPHA_LENGTH + 4096;

function failure(message, status = 400) {
  return Object.assign(new Error(message), { status, publicSignatureError: true });
}

export function signatureMemberId(account) {
  // These are the verified direct-session fields, not user-controlled body data.
  const id = String(account?.teamMemberId ?? account?.userSupabaseId ?? "").trim();
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) throw failure("Account identity is unavailable.", 403);
  return id;
}

export function signatureVersion(value) {
  if (value === null) return null;
  if (typeof value !== "string" || !/^[1-9]\d{0,18}$/.test(value) || BigInt(value) > 9223372036854775807n) {
    throw failure("Reload the signature before saving.");
  }
  return value;
}

export function validateSignatureAlpha(value) {
  if (typeof value !== "string" || value.length !== SIGNATURE_ALPHA_LENGTH || !/^[A-Za-z0-9+/]+$/.test(value)) {
    throw failure("Invalid signature image. Please draw or upload it again.");
  }
  const alpha = Buffer.from(value, "base64");
  if (alpha.length !== SIGNATURE_PIXELS || alpha.toString("base64") !== value) throw failure("Invalid signature image.");
  let minX = SIGNATURE_WIDTH, minY = SIGNATURE_HEIGHT, maxX = -1, maxY = -1, ink = 0;
  for (let i = 0; i < alpha.length; i++) {
    if (alpha[i] < 24) { alpha[i] = 0; continue; }
    if (alpha[i] >= 72) {
      ink++;
      const x = i % SIGNATURE_WIDTH, y = Math.floor(i / SIGNATURE_WIDTH);
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    }
  }
  if (ink < 32 || maxX - minX < 12 || maxY - minY < 4) throw failure("Please enter a visible signature.");
  if (ink > SIGNATURE_PIXELS * 0.55) throw failure("The signature has too much background. Use a clear signature on white or transparent paper.");
  return alpha;
}

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let j = 0; j < 8; j++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const name = Buffer.from(type, "ascii");
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4); checksum.writeUInt32BE(crc32(Buffer.concat([name, data])));
  return Buffer.concat([len, name, data, checksum]);
}

export function encodeSignaturePng(alphaBase64) {
  const alpha = validateSignatureAlpha(alphaBase64);
  const header = Buffer.alloc(13);
  header.writeUInt32BE(SIGNATURE_WIDTH, 0);
  header.writeUInt32BE(SIGNATURE_HEIGHT, 4);
  header[8] = 8; // bit depth
  header[9] = 4; // grayscale + alpha, black ink
  const stride = 1 + SIGNATURE_WIDTH * 2;
  const rows = Buffer.alloc(stride * SIGNATURE_HEIGHT);
  for (let y = 0; y < SIGNATURE_HEIGHT; y++) {
    for (let x = 0; x < SIGNATURE_WIDTH; x++) rows[y * stride + 2 + x * 2] = alpha[y * SIGNATURE_WIDTH + x];
  }
  const bytes = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", header), pngChunk("IDAT", deflateSync(rows)), pngChunk("IEND", Buffer.alloc(0)),
  ]);
  return { png: bytes.toString("base64"), digest: createHash("sha256").update(bytes).digest("hex") };
}

// The endpoint accepts only exact same-origin JSON; the stream is bounded even
// if the client omits Content-Length or supplies a false length.
export async function readSignatureRequest(request) {
  const contentType = request.headers.get("content-type") || "";
  if (!/^application\/json(?:\s*;|$)/i.test(contentType)) throw failure("JSON request required.", 415);
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") throw failure("Cross-origin request denied.", 403);
  const origin = request.headers.get("origin");
  if (origin) {
    let host;
    try { host = new URL(origin).host; } catch { throw failure("Invalid request origin.", 403); }
    const acceptedHosts = [new URL(request.url).host, request.headers.get("host"), request.headers.get("x-forwarded-host")].filter(Boolean);
    if (!acceptedHosts.includes(host)) throw failure("Cross-origin request denied.", 403);
  }
  const declared = Number(request.headers.get("content-length"));
  if (declared > SIGNATURE_REQUEST_LIMIT) throw failure("Signature request is too large.", 413);
  if (!request.body) throw failure("Signature request is missing.");
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > SIGNATURE_REQUEST_LIMIT) {
        await reader.cancel().catch(() => {});
        throw failure("Signature request is too large.", 413);
      }
      chunks.push(Buffer.from(value));
    }
  } finally { reader.releaseLock(); }
  let body;
  try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { throw failure("Invalid signature request."); }
  if (!body || typeof body !== "object" || Array.isArray(body)) throw failure("Invalid signature request.");
  if (Object.keys(body).some((key) => !["alpha", "expectedVersion", "method", "currentPassword"].includes(key))) {
    throw failure("Unexpected signature fields.");
  }
  signatureVersion(body.expectedVersion);
  if (!["draw", "upload"].includes(body.method)) throw failure("Choose a signature registration method.");
  if (body.currentPassword !== undefined && (typeof body.currentPassword !== "string" || body.currentPassword.length > 128)) {
    throw failure("Invalid current password.");
  }
  return body;
}

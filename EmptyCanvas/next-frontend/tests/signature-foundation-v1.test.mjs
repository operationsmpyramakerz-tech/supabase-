import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";
import { createHash } from "node:crypto";
import {
  SIGNATURE_WIDTH, SIGNATURE_HEIGHT, SIGNATURE_PIXELS, SIGNATURE_REQUEST_LIMIT,
  signatureMemberId, signatureVersion, encodeSignaturePng, readSignatureRequest,
} from "../lib/signature-image-policy.mjs";
import { createSignatureAccountService } from "../lib/signature-account-policy.mjs";

function ink(offset = 0) {
  const bytes = Buffer.alloc(SIGNATURE_PIXELS);
  for (let x = 40; x < 400; x++) {
    const y = 75 + Math.floor(Math.sin(x / 15 + offset) * 25);
    for (let i = 0; i < 4; i++) bytes[(y + i) * SIGNATURE_WIDTH + x] = 255;
  }
  return bytes.toString("base64");
}
const member = { teamMemberId: "abc123" };

function request(body, headers = {}) {
  return new Request("https://erp.example/next/api/account/signature", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://erp.example", "sec-fetch-site": "same-origin", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

test("canonical PNG has only IHDR, IDAT and IEND; transparent background and hash match", () => {
  const { png, digest } = encodeSignaturePng(ink());
  const bytes = Buffer.from(png, "base64");
  assert.deepEqual([...bytes.slice(0, 8)], [137,80,78,71,13,10,26,10]);
  assert.equal(digest, createHash("sha256").update(bytes).digest("hex"));
  let i = 8; const names = [];
  while (i < bytes.length) {
    const len = bytes.readUInt32BE(i);
    const name = bytes.toString("ascii", i + 4, i + 8);
    const data = bytes.subarray(i + 8, i + 8 + len);
    names.push(name);
    if (name === "IHDR") {
      assert.equal(data.readUInt32BE(0), SIGNATURE_WIDTH);
      assert.equal(data.readUInt32BE(4), SIGNATURE_HEIGHT);
      assert.equal(data[9], 4);
    }
    if (name === "IDAT") {
      const rows = inflateSync(data);
      assert.equal(rows.length, SIGNATURE_HEIGHT * (1 + SIGNATURE_WIDTH * 2));
      assert.equal(rows[2], 0);
      assert.ok(rows.includes(255));
    }
    i += 12 + len;
  }
  assert.deepEqual(names, ["IHDR","IDAT","IEND"]);
});
test("blank, solid background, malicious string and invalid encodings are rejected", () => {
  for (const bad of [Buffer.alloc(SIGNATURE_PIXELS).toString("base64"), Buffer.alloc(SIGNATURE_PIXELS, 255).toString("base64"), "<svg onload=alert(1)>", ink() + "=", {}]) {
    assert.throws(() => encodeSignaturePng(bad), { status: 400 });
  }
});
test("member comes only from verified identity and version is bounded bigint", () => {
  assert.equal(signatureMemberId(member), "abc123");
  assert.throws(() => signatureMemberId({ id: "unverified" }), { status: 403 });
  assert.throws(() => signatureMemberId({ teamMemberId: "abc,or()" }), { status: 403 });
  assert.equal(signatureVersion(null), null);
  assert.equal(signatureVersion("1"), "1");
  for (const bad of [undefined, 1, "0", "1e2", "9223372036854775808"]) assert.throws(() => signatureVersion(bad), { status: 400 });
});
test("same-origin bounded JSON, no client-selected member or signature id", async () => {
  const payload = { alpha: ink(), expectedVersion: null, method: "draw" };
  assert.deepEqual(await readSignatureRequest(request(payload)), payload);
  await assert.rejects(readSignatureRequest(request({...payload, memberId: "victim"})), { status: 400 });
  await assert.rejects(readSignatureRequest(request(payload, { origin: "https://evil.example" })), { status: 403 });
  await assert.rejects(readSignatureRequest(request(payload, { "sec-fetch-site": "same-site" })), { status: 403 });
  await assert.rejects(readSignatureRequest(request(payload, { "content-type": "text/plain" })), { status: 415 });
  await assert.rejects(readSignatureRequest(request("x".repeat(SIGNATURE_REQUEST_LIMIT + 1))), { status: 413 });
});

function fakeService() {
  const versions = []; const calls = [];
  let rateAllowed = true;
  const service = createSignatureAccountService({
    verifyAccountPassword: async (account, password) => {
      calls.push("verify");
      if (password !== "correct") throw Object.assign(new Error("wrong"), { status: 401 });
      return { id: account.teamMemberId };
    },
    rpc: async (name, args) => {
      calls.push(name);
      const current = versions.filter(v => v.owner === args.p_member_id).at(-1);
      if (name === "erp_signature_current_v1") return current ? { version: current.version, png: args.p_include_image ? current.png : null, method: current.method } : { version: null };
      if (name === "erp_signature_attempt_v1") return rateAllowed;
      if (name === "erp_signature_save_v1") {
        if ((current?.version ?? null) !== args.p_expected_version) return { conflict: true };
        const record = { version: String(versions.length + 1), png: args.p_png, digest: args.p_digest, owner: args.p_member_id, method: args.p_method };
        versions.push(record); return record;
      }
      throw new Error("unknown RPC");
    },
  });
  return { ...service, calls, versions, deny() { rateAllowed = false; } };
}
test("enrol without password; replacement requires verification and creates immutable version", async () => {
  const svc = fakeService();
  const first = await svc.saveOwnSignature(member, { alpha: ink(), expectedVersion: null, method: "draw" });
  assert.equal(first.version,"1");
  assert.ok(!svc.calls.includes("verify"));
  assert.equal((await svc.loadOwnSignature(member)).image, undefined);
  assert.match((await svc.loadOwnSignature(member,true)).image, /^data:image\/png;base64,/);
  assert.equal((await svc.loadOwnSignature({teamMemberId:"other"},true)).version,null);
  await assert.rejects(svc.saveOwnSignature(member,{alpha:ink(1),expectedVersion:"1",method:"upload"}), {status:400});
  await assert.rejects(svc.saveOwnSignature(member,{alpha:ink(1),expectedVersion:"1",method:"upload",currentPassword:"wrong"}), {status:403});
  assert.equal(svc.versions.length,1);
  const firstDigest=svc.versions[0].digest;
  const second=await svc.saveOwnSignature(member,{alpha:ink(1),expectedVersion:"1",method:"upload",currentPassword:"correct"});
  assert.equal(second.version,"2");
  assert.equal(svc.versions[0].digest,firstDigest);
  assert.notEqual(svc.versions[1].digest,firstDigest);
  await assert.rejects(svc.saveOwnSignature(member,{alpha:ink(),expectedVersion:"1",method:"draw",currentPassword:"correct"}),{status:409});
  svc.deny();
  await assert.rejects(svc.saveOwnSignature(member,{alpha:ink(),expectedVersion:"2",method:"draw",currentPassword:"correct"}),{status:429});
  assert.equal(svc.versions.length,2);
});
test("concurrent enrollment only permits one write", async () => {
  const svc=fakeService();
  const results=await Promise.allSettled([svc.saveOwnSignature(member,{alpha:ink(),expectedVersion:null,method:"draw"}),svc.saveOwnSignature(member,{alpha:ink(1),expectedVersion:null,method:"draw"})]);
  assert.equal(results.filter(x=>x.status==="fulfilled").length,1);
  assert.equal(results.filter(x=>x.status==="rejected" && x.reason.status===409).length,1);
  assert.equal(svc.versions.length,1);
});
test("migration restricts functions to service_role, version lock and insert-only storage", () => {
  const sql=readFileSync(new URL("../sql/2026-11-30-signature-foundation-v1.sql", import.meta.url),"utf8");
  assert.match(sql,/REVOKE ALL ON SCHEMA erp_signatures_private FROM PUBLIC, anon, authenticated, service_role/);
  for (const name of ["current","attempt","save"]) {
    assert.match(sql,new RegExp("REVOKE ALL ON FUNCTION public\\.erp_signature_"+name+"_v1[^\n]+FROM PUBLIC, anon, authenticated"));
    assert.match(sql,new RegExp("GRANT EXECUTE ON FUNCTION public\\.erp_signature_"+name+"_v1[^\n]+TO service_role"));
  }
  assert.match(sql,/pg_advisory_xact_lock/);
  assert.match(sql,/v_current::text IS DISTINCT FROM p_expected_version/);
  assert.doesNotMatch(sql,/UPDATE erp_signatures_private\.versions|DELETE FROM erp_signatures_private\.versions/i);
});

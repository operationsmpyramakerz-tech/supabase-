# Approval Engine V1 — internal foundation
Install the Signature Foundation V1 migration first, then run
`sql/2026-11-30-approval-engine-v1.sql` in the ERP Supabase SQL editor. The
migration is additive and transactional, and may be rerun. No existing order
or business table, route, UI, or approval behavior is modified. No module is
activated in V1. Do not add a generic public signing endpoint.

## Transaction contract
The private schema is inaccessible to ordinary Supabase roles, including
direct reads by service_role. Public RPCs are executable only by the trusted
server service_role; as with the signature foundation, the server is trusted
to supply the authenticated actor and evidence. Do not let the browser
supply these fields. Future module-specific RPCs must verify the ERP
permissions and record scope, lock the source record and material child rows
(or serialize edits with the same lock), derive a bounded canonical material
JSON object, use the engine in the same database transaction, and update the
business status in that transaction only when all required approvals finish.
A failed engine result must not change the business status. On material edits,
reconcile using the same locks, and reset the business approval as appropriate.
Never implement a read-current / remote RPC / write-status sequence.
The server helpers build arguments from verified session identity and trusted
source values. Read helpers are internal; recheck module access for each row
of the queue and before returning details, historical records or signature PNGs.

- actionKey identifies the configured operation; subjectKey identifies the
  specific record in that module. Scope both when reading or deciding.
- Submit with null expectedRequestId. Use the returned string ID for optimistic
  concurrency; IDs and signature versions are strings, not JS numbers.
- Workflow mode single: any one of the assigned eligible members; sequential:
  all in the saved order; parallel: all in any order. Resolve the approver list
  server-side and snapshot it per cycle (1–30 unique members). No automatic
  permissions or self-approval are granted by the engine; policy and source
  permission checks must be performed in the module transaction.
- The Sign & Approve confirmation must identify the document revision and
  signature version previewed. No password required at signing; missing ink
  returns signature_required and a replaced signature returns signature_changed.
  Only the signer's own saved version can be used. Return/reject also require
  explicit confirmation and a nonblank reason, but no signature.
- Decisions preserve the exact signature version, digest, actor ID/name,
  timestamp and document revision. Historical approval remains readable but
  never proves current approval after supersession or a material edit.
  Details only mark verifiedCurrentApproval when the trusted current document
  matches. History ink is read from the specific saved version, not current ink.
- Same material snapshot does not create a new cycle. When a tracked pending
  or approved record materially changes, reconcile creates a new pending cycle
  and preserves the superseded cycle. Return waits for explicit owner
  resubmission. Rejected is terminal. No retroactive approvals for legacy data.
- V1 exposes queue metadata, scoped to owner or assigned member. Queue prompts
  are hints; they do not grant access or prove eligibility. The center, settings,
  admin oversight, reminders, PDF stamps and initial Orders Review activation
  will be added separately; do not surface historical signatures as fresh approval.

## Local verification
`node --test tests/approval-engine-v1.test.mjs tests/signature-foundation-v1.test.mjs`
For real PostgreSQL regression in a disposable database, install
`@electric-sql/pglite` in an isolated test directory and set PGLITE_TEST_MODULE
to its absolute JS entry path before running
`node --test tests/approval-engine-postgres-v1.mjs`.
No production credentials are needed.

# Signature & Approval Settings V1
Install the SQL migration after Signature Foundation V1 and Approval Engine V1,
and before uploading the patch. It is additive, transactional and rerunnable.
No approval action is connected to the business flow by this release.

## Access
In Users Center, open the relevant active user's Advanced Permissions for
User Profile / Personal Account and explicitly allow **Manage Signature Settings**
(all scope). The user must have an enforced Advanced profile; legacy/admin
role strings do not grant this permission. An explicit denial of View own
profile blocks it, too. Sign out and back in if the profile UI is stale.
Open User Profile → Signature & Approval Settings.

Both the Next page/API and the settings SQL RPC independently verify the
permission. The SQL check locks the feature profile so grant replacement and
configuration writes serialize. Only service_role can invoke the public
settings RPCs; neither service_role nor a client role may directly access
private settings tables. No signature images, private contact information,
passwords or document payloads are returned. Only minimal directory fields
are returned to an authorized settings manager.

## Configuration
The action catalog contains the three Orders Review types (first integration
target), Operations Orders approval, Maintenance completion, Expenses
settlement, Tasks delivery, Preparing stage closing and Events confirmation.
Every operation begins with Require Signature off. Enable the rule, choose
Single / Sequential / Parallel and pick one or more unique active members
(up to 30), then save. Sequential approvers can be reordered.
Selecting an approver does not grant existing ERP permissions, nor does it
provide authorization to any business record. Do not infer self-approval
rights from a settings entry. No configured policy is live yet.

Each changed configuration creates a new immutable revision with verified
editor identity and timestamp. The previous revision remains in history.
No-op saves do not create new versions. Stale clients must refresh rather
than overwrite another manager's rule. The UI shows ten recent revisions;
the database retains the complete revision history. No rules or approvals
are retroactively applied to earlier orders. Reminder settings and notifications
belong to a later phase.

## Future module integration
Call the private settings_current_v1(action_key) helper inside the trusted
module-specific SQL transaction. It acquires the policy advisory lock,
returns requireSignature, mode, the saved ordered approvers and revision.
Check the module's actual action authorization, active member status,
supervision/record scope, and validate eligible approvers before constructing
an engine workflow. If requireSignature is enabled, unavailable or ineligible
approvers must never silently bypass the requirement. Do not grant access via
configuration selection; do not permit self-approval without the separately
approved module policy. Snapshot the returned settings revision in the engine
workflow's policyRevision. Existing approval requests preserve the workflow
they were started with. Changes to settings apply prospectively, not by
rewriting previous decisions. Use the source-record locks and atomic status
update contract from approval-engine-v1.md.

## Testing
`node --test tests/approval-settings-v1.test.mjs tests/approval-engine-v1.test.mjs tests/signature-foundation-v1.test.mjs`
For database regression with a disposable PostgreSQL WASM instance, set
PGLITE_TEST_MODULE to the absolute JS entry of @electric-sql/pglite installed
in an isolated QA folder and run
`node --test tests/approval-settings-postgres-v1.mjs tests/approval-engine-postgres-v1.mjs`.
No production data or secrets are required.

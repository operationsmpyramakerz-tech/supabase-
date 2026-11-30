# Approvals Center V1 — Phase 4

Requires Signature Foundation, Approval Engine and Signature & Approval
Settings migrations already installed. **No additional SQL**. This release
adds the personal, read-only hybrid center under the profile menu and repairs
the shared shell of the settings page. It does not enable or change the
approval behavior of existing ERP modules. No legacy approvals are imported.

- All / To Approve (assigned) / My Requests (owned).
- All, Pending, Approved, Returned, Rejected and Superseded filters.
- Current-page search, paginated queue, progress, approval cycle, workflow
  sequence and decision history/reason; links to the original request.
- Profile view permission needed for the center; managing settings still
  requires the explicit all-scope Manage Signature Settings permission.
- Existing engine independently scopes requests to the authenticated owner
  or assigned member. A source adapter then checks current module
  permissions and record identity; unsupported sources fail closed.
  Source read errors produce an unavailable state. The browser cannot
  specify actors/owners, request document material, load signature images,
  or approve, return, reject or resubmit from this release. A history status
  is never presented as a fresh verified document approval.
- The Orders Review pilot source contract for the next phase is
  `subjectKey = order:<positive decimal order_number>`, with the exact
  order type action key from the settings catalog. Verify current source
  group/type/owner and fresh reviewer ID-based supervision; for own records,
  verify the original owner and My Orders view/detail permission. The source
  must support verified current ownership for every component; ambiguous,
  proposal-generated, overly large and unsupported records are hidden.
  Module-specific transactions must resolve authorization, source locks
  and material reapproval separately before any decision is enabled.
- Other source adapters will be added when those modules are integrated.
  No queues are expected from live business operations until activation.
- The center's original-order links use the existing exact-order search.
  Direct signing, notifications, reminders, PDF stamps and administration
  are not part of this read-only foundation.

Local checks:
`node --test tests/approval-center-v1.test.mjs tests/approval-settings-v1.test.mjs tests/approval-engine-v1.test.mjs tests/signature-foundation-v1.test.mjs`

import { featureModuleForPage } from "./users-center-page-feature-map.mjs";

// Rules live in the existing approval engine and belong to the action, not
// to the member whose Page Access is currently being edited.
const pages = [
  // Normal order decisions use member permissions directly. Keep the separate
  // post-receipt amendment configuration available; it still requires Accounts.
  ["orders.review", "Order Amendments", ["orders.review.request_products"]],
  ["orders.operations", "Operations Orders", ["orders.operations.approve", "orders.operations.purchase_requisition"]],
  ["orders.maintenance", "Maintenance Orders", ["orders.maintenance.close"]],
  ["expenses", "Expenses", ["expenses.settlement"]],
  ["tasks", "Task Management", ["tasks.delivery"]],
  ["preparing", "Projects Preparing", ["preparing.stage_close"]],
  ["events.requests", "Event Requests", ["events.confirmation"]],
];

export const APPROVAL_WORKFLOW_PAGES = Object.freeze(pages.map(
  ([key, title, actions]) => Object.freeze({ key, title, actions: Object.freeze(actions) }),
));

export function approvalWorkflowPageFor(row) {
  const module = featureModuleForPage(row);
  return APPROVAL_WORKFLOW_PAGES.find(page => page.key === module) || null;
}

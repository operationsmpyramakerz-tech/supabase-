import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CLASSIC_MAIN_LINKS, MODULE_LINKS, PROCUREMENT_NAV, canSeeNavigationLink, procurementNavigationAliases } from "../lib/navigation-config.js";

const grant = { pageKey: "procurement-orders", routePath: "/next/procurement-orders", accessLevel: "view", isEnabled: true };
const base = ["Home", "Accounts Orders", "Warehouse Orders"];
test("the same authorized Procurement link works with full and compact dock permissions", () => {
  const allowed = procurementNavigationAliases([...base, "Procurement Orders"], [grant]);
  assert.deepEqual(allowed, [...base, ...PROCUREMENT_NAV.permissions]);
  for (const links of [CLASSIC_MAIN_LINKS, MODULE_LINKS]) {
    const link = links.find(x => x.href === PROCUREMENT_NAV.href);
    assert.equal(canSeeNavigationLink(link, allowed), true);
    assert.equal(canSeeNavigationLink(link, ["procurement-orders"]), true);
    assert.equal(canSeeNavigationLink(link, ["/next/procurement-orders"]), true);
  }
});
test("inactive, revoked, implicit admin and unrelated pages cannot contribute Procurement aliases", () => {
  const staleAliases = [...base, ...PROCUREMENT_NAV.permissions, "  PROCUREment Orders  "];
  for (const rows of [[], [{...grant,isEnabled:false}], [{...grant,accessLevel:"none"}],
    [{...grant,routePath:"/next/other-orders"}], [{...grant,pageKey:"warehouse-orders"}]]) {
    assert.deepEqual(procurementNavigationAliases(staleAliases, rows), base);
    assert.equal(canSeeNavigationLink(PROCUREMENT_NAV, procurementNavigationAliases(staleAliases, rows)), false);
  }
});
test("Procurement uses only the shared chrome gate; page data still needs both server gates", () => {
  const read = path => readFileSync(new URL("../"+path, import.meta.url), "utf8");
  const shell = read("components/AppShell.jsx");
  const auth = read("lib/direct-session-account.js");
  const route = read("app/api/orders/procurement/route.js");
  const server = read("lib/procurement-orders-server.js");
  assert.match(shell, /canSeeNavigationLink\(link, allowedPages\)/);
  assert.doesNotMatch(shell, /link\.href === "\/next\/procurement-orders"/);
  assert.match(auth, /procurementNavigationAliases\(allowedPages\.filter\(visiblePilotPage\), visiblePageAccess\)/);
  assert.match(auth, /key === "procurement-orders" && \(page\.is_active !== true \|\| page\.is_assignable !== true/);
  assert.match(route, /await procurementWorkspaceGate\(warehouse\)/);
  assert.match(server, /getDirectAccountGate\(\[PROCUREMENT_TITLE\]\)/);
  assert.match(server, /rpc\("erp_procurement_orders_v2"/);
});

"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from "react";
import { usePathname } from "next/navigation";
import AppShell from "./AppShell";
import { finishAuthRouteTransition } from "../lib/auth-route-transition";
import { PersistentShellProvider } from "./PersistentShellContext";
import { operationsPageForPath } from "../lib/operations-order-pages.mjs";
import { reviewPageForPath } from "../lib/review-order-pages.mjs";
import { warehousePageForPath } from "../lib/warehouse-order-pages.mjs";
import { myOrderPageForPath } from "../lib/my-order-pages.mjs";
import { syncBrowserThemeColor } from "../lib/browser-theme-color.mjs";

function localPathname(value) {
  let pathname = String(value || "/").trim() || "/";
  if (!pathname.startsWith("/")) pathname = `/${pathname}`;
  pathname = pathname.replace(/\/+$/, "") || "/";
  if (pathname === "/next") return "/";
  if (pathname.startsWith("/next/")) return pathname.slice(5) || "/";
  return pathname;
}

function publicPathname(localPath) {
  return localPath === "/" ? "/next" : `/next${localPath}`;
}

function routePerformanceStyles(localPath) {
  // Keep large late-stage parity rules off the global shell. These bundles are
  // exact extractions from the tail of classic-parity.css, so the route keeps
  // the same cascade while unrelated pages avoid parsing those selectors.
  if (["/orders", "/orders-review", "/operations-orders", "/accounts-orders", "/warehouse-orders"].includes(localPath) || localPath === "/procurement-orders" || warehousePageForPath(localPath) || operationsPageForPath(localPath) || reviewPageForPath(localPath) || myOrderPageForPath(localPath)) {
    return [
      "/next/css/orders-performance.css?v=current-orders-pure-white-v6",
      "/next/css/order-mobile-performance.css?v=floating-order-type-desktop-v4",
      "/next/css/orders-workspace.css?v=orders-workspace-v382-filter-panel",
      "/next/css/maintenance-orders.css?v=maintenance-review-parity-v368",
    ];
  }
  if (localPath === "/maintenance-orders") {
    return [
      "/next/css/maintenance-orders.css?v=maintenance-review-parity-v368",
      "/next/css/order-mobile-performance.css?v=floating-order-type-desktop-v4",
      "/next/css/orders-workspace.css?v=orders-workspace-v382-filter-panel",
    ];
  }
  if (localPath === "/orders/new" || localPath.startsWith("/orders/new/")) {
    return ["/next/css/shopping-cart.css?v=v450-edit-row-identity"];
  }
  if (localPath === "/products") {
    return ["/next/css/products-stocktaking-performance.css?v=css-phase2"];
  }
  if (localPath === "/stocktaking") {
    return [
      "/next/css/products-stocktaking-performance.css?v=css-phase2",
      "/next/css/stocktaking-performance.css?v=stocktaking-folder-delete-v358",
      "/next/css/stocktaking-proposals-performance.css?v=css-phase2",
      "/next/css/stocktaking-after-shared-performance.css?v=stocktaking-folders-polish-v3",
      "/next/css/stocktaking-industrial-v354.css?v=stocktaking-actions-v356",
    ];
  }
  if (localPath === "/kits") {
    return ["/next/css/proposals-kits-performance.css?v=css-phase2"];
  }
  if (localPath === "/proposals") {
    return [
      "/next/css/proposals-kits-performance.css?v=css-phase2",
      "/next/css/stocktaking-proposals-performance.css?v=css-phase2",
      "/next/css/proposals-after-stock-performance.css?v=css-phase2",
    ];
  }
  if (localPath === "/expenses" || localPath === "/expenses/users") {
    return ["/next/css/expenses-performance.css?v=css-phase2"];
  }
  if (localPath === "/b2c" || localPath.startsWith("/b2c/")) {
    return [
      "/next/css/b2c-performance.css?v=css-phase2",
      ...(localPath.startsWith("/b2c/database/")
        ? ["/next/css/b2c.css?v=b2c-formula-calculator-v2"] : []),
    ];
  }
  if (localPath.startsWith("/backup/")) {
    return ["/next/css/backup.css?v=database-page-folders-v1"];
  }
  if (localPath === "/task-management" || localPath.startsWith("/task-management/")) {
    return [
      "/next/css/task-management-performance.css?v=css-phase3",
      ...(localPath.startsWith("/task-management/") ? [
        "/next/css/task-management.css?v=task-management-stable-status-frame-v24",
        "/next/css/task-management-next-parity.css?v=classic-parity-v3-workflow",
      ] : []),
    ];
  }
  if (localPath === "/events" || localPath.startsWith("/events/")
    || localPath === "/events-calendar" || localPath.startsWith("/events-calendar/")
    || localPath === "/event-components" || localPath.startsWith("/event-components/")
    || localPath === "/event-team" || localPath.startsWith("/event-team/")) {
    return ["/next/css/events-performance.css?v=css-phase3"];
  }
  if (localPath === "/kpis" || localPath.startsWith("/kpis/")) {
    return ["/next/css/kpis-performance.css?v=css-phase3"];
  }
  if (localPath === "/users-center" || localPath.startsWith("/users-center/")) {
    return ["/next/css/users-center-performance.css?v=css-phase3"];
  }
  return [];
}

function routeDefaults(localPath) {
  const exact = {
    "/home": { title: "Home", activePath: "/next/home" },
    "/orders": { title: "My Orders", activePath: "/next/orders", bodyClass: "current-orders-page order-modal-fit-screen" },
    "/orders-review": { title: "Orders Review", activePath: "/next/orders-review" },
    "/operations-orders": { title: "Operations Orders", activePath: "/next/operations-orders" },
    "/accounts-orders": { title: "Accounts Orders", activePath: "/next/accounts-orders", bodyClass: "order-modal-fit-screen operations-orders-page order-handoff-page" },
    "/procurement-orders": { title: "Procurement Orders", activePath: "/next/procurement-orders", bodyClass: "order-modal-fit-screen operations-orders-page order-handoff-page" },
    "/warehouse-orders": { title: "Warehouse Orders", activePath: "/next/warehouse-orders", bodyClass: "order-modal-fit-screen operations-orders-page order-handoff-page" },
    "/maintenance-orders": { title: "Maintenance Orders", activePath: "/next/maintenance-orders" },
    "/stocktaking": { title: "Stocktaking", activePath: "/next/stocktaking", bodyClass: "stocktaking-page" },
    "/products": { title: "Products", activePath: "/next/products" },
    "/kits": { title: "Kits", activePath: "/next/kits" },
    "/proposals": { title: "Proposals", activePath: "/next/proposals" },
    "/projects-preparing": { title: "Projects Preparing", activePath: "/next/projects-preparing" },
    "/expenses": { title: "Expenses", activePath: "/next/expenses" },
    "/expenses/users": { title: "Expenses by User", activePath: "/next/expenses/users" },
    "/kpis": { title: "KPIs", activePath: "/next/kpis" },
    "/users-center": { title: "Users Center", activePath: "/next/users-center" },
    "/history": { title: "History", activePath: "/next/history" },
    "/backup": { title: "Database", activePath: "/next/backup" },
    "/notifications": { title: "Notifications", activePath: "/next/notifications" },
    "/how-it-works": { title: "How it works", activePath: "/next/how-it-works" },
    "/account": { title: "User Profile", activePath: "/next/account" },
    "/approvals": { title: "Approvals Center", activePath: "/next/account", bodyClass: "page-approvals-center" },
    "/app-install": { title: "Install Operations Hub", activePath: "/next/app-install" },
    "/events": { title: "Events", activePath: "/next/events" },
    "/events-calendar": { title: "Events", activePath: "/next/events-calendar" },
    "/event-components": { title: "Events", activePath: "/next/event-components" },
    "/event-team": { title: "Events", activePath: "/next/event-team" },
    "/events/new": { title: "New Event Request", activePath: "/next/events/new" },
    "/orders/new": { title: "Shopping Cart", activePath: "/next/orders/new" },
    "/b2c": { title: "B2C", activePath: "/next/b2c" },
    "/b2c/database": { title: "Database", activePath: "/next/b2c/database" },
    "/b2c/forms": { title: "Forms", activePath: "/next/b2c/forms" },
    "/task-management": { title: "Task Management", activePath: "/next/task-management" },
    "/migration-status": { title: "Home", activePath: "/next/migration-status" },
  };

  if (exact[localPath]) return exact[localPath];

  const myWorkspace = myOrderPageForPath(localPath);
  if (myWorkspace) return { title: myWorkspace.label, activePath: myWorkspace.route, bodyClass: "order-modal-fit-screen current-orders-page" };
  const warehouseWorkspace = warehousePageForPath(localPath);
  if (warehouseWorkspace) return { title: warehouseWorkspace.label, activePath: warehouseWorkspace.route, bodyClass: "order-modal-fit-screen operations-orders-page order-handoff-page" };
  const operationsWorkspace = operationsPageForPath(localPath);
  if (operationsWorkspace) return { title: operationsWorkspace.label, activePath: operationsWorkspace.route, bodyClass: "order-modal-fit-screen operations-orders-page" };
  const reviewWorkspace = reviewPageForPath(localPath);
  if (reviewWorkspace) return { title: reviewWorkspace.label, activePath: reviewWorkspace.route, bodyClass: "order-modal-fit-screen orders-review-page" };

  if (localPath.startsWith("/orders/new/request-products")) {
    return { title: "Request Products", activePath: "/next/orders/new/request-products" };
  }
  if (localPath.startsWith("/orders/new/withdraw-products")) {
    return { title: "Withdraw Products", activePath: "/next/orders/new/withdraw-products" };
  }
  if (localPath.startsWith("/orders/new/request-maintenance")) {
    return { title: "Request Maintenance", activePath: "/next/orders/new/request-maintenance" };
  }
  if (localPath.startsWith("/orders/tracking")) {
    return { title: "Order Tracking", activePath: "/next/orders" };
  }
  if (localPath.startsWith("/orders/receipt-viewer")) {
    return { title: "Order Receipts", activePath: "/next/expenses" };
  }
  if (localPath.startsWith("/task-management/")) {
    const view = localPath.split("/").filter(Boolean).at(-1) || "";
    const titles = {
      "all-tasks": "All Tasks",
      "my-tasks": "My Tasks",
      "delegated-tasks": "Delegated Tasks",
    };
    return { title: titles[view] || "Task Management", activePath: publicPathname(localPath) };
  }
  if (localPath.startsWith("/backup/")) {
    return { title: "Database Table", activePath: "/next/backup" };
  }
  if (localPath.startsWith("/b2c/database/")) {
    return { title: "B2C Table", activePath: publicPathname(localPath) };
  }

  return null;
}

export default function PersistentAppShell({ initialAccount = null, children }) {
  const rawPathname = usePathname();
  const localPath = localPathname(rawPathname);
  const defaults = useMemo(() => routeDefaults(localPath), [localPath]);
  const performanceStyles = useMemo(() => routePerformanceStyles(localPath), [localPath]);
  const [registered, setRegistered] = useState(null);
  const [cachedAccount, setCachedAccount] = useState(null);

  useLayoutEffect(() => {
    const root = document.documentElement;
    const sync = () => syncBrowserThemeColor(localPath, root);
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(root, { attributes: true, attributeFilter: ["data-theme"] });
    window.addEventListener("pageshow", sync);
    return () => {
      observer.disconnect();
      window.removeEventListener("pageshow", sync);
    };
  }, [localPath]);

  useEffect(() => {
    try {
      const cached = JSON.parse(localStorage.getItem("ops.ui.chrome.v1") || "null");
      if (cached && typeof cached === "object") {
        setCachedAccount((current) => ({ ...(current || {}), ...cached }));
      }
    } catch {}
  }, []);

  useLayoutEffect(() => {
    if (defaults) return;
    // BodyClassSync intentionally keeps the shared shell class alive between
    // authenticated routes. When navigation leaves the authenticated shell
    // entirely (login/PWA/public routes), explicitly clear those persistent
    // body markers so standalone pages retain their original geometry.
    document.body.classList.remove("persistent-app-shell", "next-classic-shell-active", "ops-has-system-cover");
    setRegistered(null);
  }, [defaults]);

  const registerPage = useCallback((config) => {
    const currentLocalPath = localPathname(window.location.pathname || "/");
    const nextValue = {
      path: currentLocalPath,
      account: config?.account || null,
      title: String(config?.title || "").trim(),
      activePath: String(config?.activePath || "").trim(),
    };
    // A child AppShell registers only after its real page has committed; the
    // loading.jsx skeleton never registers. Release the login cover here so
    // users do not see the intermediate Home loading placeholders.
    finishAuthRouteTransition();
    // Only the real page (never loading.jsx) registers here. Keep the PWA
    // cold-start cover until its initial styles and committed layout are ready.
    window.__opsFinishColdStart?.();
    setRegistered((previous) => {
      if (previous?.path === nextValue.path
        && previous?.account === nextValue.account
        && previous?.title === nextValue.title
        && previous?.activePath === nextValue.activePath) {
        return previous;
      }
      return nextValue;
    });
  }, []);

  // Routes without AppShell (login, PWA bootstrap/offline pages, redirect-only
  // indexes, and the public root) keep their original standalone rendering.
  if (!defaults) return children;

  const liveRegistration = registered?.path === localPath ? registered : null;
  // Only the title is route-specific. Keep the last verified navigation
  // snapshot while the next authenticated page is still loading.
  const account = liveRegistration?.account || registered?.account || cachedAccount || initialAccount || null;
  const title = liveRegistration?.title || defaults.title;
  const activePath = liveRegistration?.activePath || defaults.activePath || publicPathname(localPath);
  const persistentBodyClass = ["persistent-app-shell", defaults.bodyClass || ""].filter(Boolean).join(" ");

  return (
    <AppShell
      account={account}
      title={title}
      activePath={activePath}
      bodyClass={persistentBodyClass}
      pageStyles={performanceStyles}
    >
      <PersistentShellProvider registerPage={registerPage}>
        {children}
      </PersistentShellProvider>
    </AppShell>
  );
}

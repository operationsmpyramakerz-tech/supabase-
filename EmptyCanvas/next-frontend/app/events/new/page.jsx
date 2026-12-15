import { redirect } from "next/navigation";
import AppShell from "../../../components/AppShell";
import EventRequestFormClient from "../../../components/events/EventRequestFormClient";
import { loadDirectEventsPageData } from "../../../lib/events-data";
import { featureAllowed } from "../../../lib/feature-permissions-registry";
import { eventRequestScopeFor } from "../../../lib/event-request-scope.mjs";

export const dynamic = "force-dynamic";

export default async function NewEventRequestPage({ searchParams }) {
  const resolvedSearch = await Promise.resolve(searchParams);
  const editId = String(resolvedSearch?.edit || "").trim();
  const startDate = String(resolvedSearch?.startDate || "").trim();
  const creationStatus = !editId && resolvedSearch?.creationStatus === "confirmed" ? "confirmed" : "pending";
  const query = new URLSearchParams();
  if (editId) {
    query.set("edit", editId);
    if (resolvedSearch?.step === "logistics") query.set("step", "logistics");
  }
  else {
    if (startDate) query.set("startDate", startDate);
    if (resolvedSearch?.creationStatus) query.set("creationStatus", creationStatus);
  }
  const currentPath = `/next/events/new${query.size ? `?${query.toString()}` : ""}`;

  const pageData = await loadDirectEventsPageData({ mode: "new", editId }).catch(() => null);

  if (pageData?.status === 401) redirect(`/login?next=${encodeURIComponent(currentPath)}`);
  const confirmedAllowed = creationStatus !== "confirmed" || (featureAllowed(pageData?.account, "events.requests.workflow") && !["own", "team", "none"].includes(eventRequestScopeFor(pageData?.account, "events.requests.workflow")));
  if (pageData?.status === 403 || (pageData?.ok && (!confirmedAllowed || !featureAllowed(pageData.account, "events.requests.view") || !featureAllowed(pageData.account, editId ? "events.requests.edit" : "events.requests.create")))) {
    return (
      <main className="standalone-state">
        <section className="state-card">
          <span className="status-dot warning" />
          <h1>Event Requests are not available</h1>
          <p>Your account does not have access to create or edit event requests.</p>
          <div className="actions">
            <a className="primary-button" href="/next/home">Return to Home</a>
            <a className="secondary-button" href="/next/events/new">Try again</a>
          </div>
        </section>
      </main>
    );
  }

  if (!pageData?.ok) {
    return (
      <main className="standalone-state">
        <section className="state-card">
          <span className="status-dot warning" />
          <h1>The Event Request form could not load</h1>
          <p>{pageData?.error || "The Events data service is temporarily unavailable."}</p>
          <div className="actions">
            <a className="primary-button" href={currentPath}>Try again</a>
            <a className="secondary-button" href="/next/events-calendar">Return to Events</a>
          </div>
        </section>
      </main>
    );
  }

  if (editId && !pageData.event) {
    return (
      <AppShell
        account={pageData.account}
        title="Edit Event"
        eyebrow="Event planning and execution brief"
        activePath="/next/events/new"
        bodyClass="events-page events-new-page"
        pageStyles={["/next/css/events.css?v=nav-20261016", "/next/css/event-request-wizard.css?v=390"]}
      >
        <main className="standalone-state">
          <section className="state-card">
            <span className="status-dot warning" />
            <h1>Event request not found</h1>
            <p>The selected request could not be loaded or is no longer available.</p>
            <div className="actions"><a className="primary-button" href="/next/events-calendar">Return to Events</a></div>
          </section>
        </main>
      </AppShell>
    );
  }

  return (
    <AppShell
      account={pageData.account}
      title={editId ? "Edit Event" : creationStatus === "confirmed" ? "Confirmed Event" : "Add New Event"}
      eyebrow="Event planning and execution brief"
      activePath="/next/events/new"
      bodyClass="events-page events-new-page"
      pageStyles={["/next/css/events.css?v=nav-20261016", "/next/css/event-request-wizard.css?v=390"]}
    >
      <EventRequestFormClient
        account={pageData.account}
        initialTypes={Array.isArray(pageData.types) ? pageData.types : []}
        initialComponents={Array.isArray(pageData.components) ? pageData.components : []}
        initialEvents={Array.isArray(pageData.events) ? pageData.events : []}
        initialRates={Array.isArray(pageData.rates) ? pageData.rates : []}
        initialCanEditRates={!!pageData.canEditRates && featureAllowed(pageData.account, "events.requests.governorate_rates")}
        initialEvent={pageData.event || null}
        initialStartDate={startDate}
        initialStep={editId && resolvedSearch?.step === "logistics" ? 2 : 0}
        creationStatus={creationStatus}
        bootstrapWarnings={pageData.warnings || []}
      />
    </AppShell>
  );
}

import { redirect } from "next/navigation";
import AppShell from "../../components/AppShell";
import EventTeamClient from "../../components/events/EventTeamClient";
import { loadEventTeamPageData, eventTeamDataError } from "../../lib/event-team-data";
import { getDirectAccountGate } from "../../lib/products-auth";
import { directPageMutationAccess } from "../../lib/order-action-auth";
import { featureAllowed } from "../../lib/feature-permissions-registry";

export const dynamic = "force-dynamic";

const EVENT_ACCESS_PAGES = ["Event Requests", "Event Calendar", "Event Components"];

export default async function EventTeamPage() {
  const gate = await getDirectAccountGate(EVENT_ACCESS_PAGES).catch(() => null);

  if (gate?.status === 401) redirect("/login?next=/next/event-team");
  if (gate?.status === 403 || (gate?.ok && !featureAllowed(gate.account, "events.team.view"))) {
    return (
      <main className="standalone-state">
        <section className="state-card">
          <span className="status-dot warning" />
          <h1>Event Team is not available</h1>
          <p>Your account does not have access to the Events module.</p>
          <a className="primary-button" href="/next/home">Return to Home</a>
        </section>
      </main>
    );
  }

  if (!gate?.ok) {
    return (
      <main className="standalone-state">
        <section className="state-card">
          <span className="status-dot warning" />
          <h1>The Event Team page could not load</h1>
          <p>{gate?.error || "The Events data service is temporarily unavailable."}</p>
          <a className="primary-button" href="/next/home">Return to Home</a>
        </section>
      </main>
    );
  }

  const canMutateTeam = directPageMutationAccess(gate.account || {}, EVENT_ACCESS_PAGES) === true;
  const canManagePrivate = canMutateTeam && featureAllowed(gate.account, "events.team.member_edit");
  let pageData = null;
  let loadError = "";
  try {
    pageData = await loadEventTeamPageData(gate.account || null, { canManagePrivate });
  } catch (error) {
    loadError = eventTeamDataError(error);
  }

  return (
    <AppShell
      account={gate.account}
      title="Event Team"
      eyebrow="Event workforce"
      activePath="/next/event-team"
      bodyClass="events-page event-team-page"
      pageStyles={["/next/css/events.css?v=nav-20261016", "/next/css/event-team.css?v=event-team-public-portal-v3", "/next/css/events-add-dock-v1.css?v=3", "/next/css/event-team-directory-v1.css?v=10", "/next/css/event-team-public.css?v=team-member-portal-v1", "/next/css/event-team-add-v1.css?v=2"]}
    >
      <EventTeamClient
        account={gate.account}
        canMutateTeam={canMutateTeam}
        initialMembers={Array.isArray(pageData?.members) ? pageData.members : []}
        bootstrapError={loadError}
      />
    </AppShell>
  );
}

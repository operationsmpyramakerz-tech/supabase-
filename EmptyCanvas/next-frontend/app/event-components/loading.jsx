import ShellStyleLinks from "../../components/ShellStyleLinks";
import { BodyClassSync } from "../../components/ClassicShellControls";
import { ClassicStableLoadingHeader, ClassicStableLoadingSidebar } from "../../components/ClassicStableLoadingChrome";
import { EventComponentsLoadingIndicator } from "../../components/events/EventComponentsStyleGate";
import { EVENT_COMPONENT_STYLES } from "../../lib/event-components-style-ready.mjs";

export default function EventComponentsLoading() {
  return <>
    <ShellStyleLinks />
    {EVENT_COMPONENT_STYLES.map(href => <link key={href} rel="stylesheet" href={href} precedence="erp-detail"/>)}
    <BodyClassSync className="events-page events-components-page next-classic-shell-active"/>
    <div className="app-container classic-app-shell next-classic-events-loading" aria-label="Loading Event Components">
      <ClassicStableLoadingSidebar activeIndex={5}/>
      <div className="main-content">
        <ClassicStableLoadingHeader title="Events"/>
        <main className="container-full-width next-classic-page-content"><EventComponentsLoadingIndicator/></main>
      </div>
    </div>
  </>;
}

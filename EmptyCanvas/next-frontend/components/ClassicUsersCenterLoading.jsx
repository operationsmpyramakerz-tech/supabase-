import ShellStyleLinks from "./ShellStyleLinks";
import { BodyClassSync } from "./ClassicShellControls";
import { ClassicStableLoadingHeader, ClassicStableLoadingSidebar } from "./ClassicStableLoadingChrome";

import { UsersCenterLoadingIndicator } from "./users-center/UsersCenterStyleGate";

export default function ClassicUsersCenterLoading() {
  return (
    <>
      <ShellStyleLinks />
      <BodyClassSync className="user-access-page next-classic-shell-active" />
      <div className="app-container classic-app-shell next-classic-users-loading" aria-label="Loading Users Center">
        <ClassicStableLoadingSidebar activeIndex={16} />
        <div className="main-content">
          <ClassicStableLoadingHeader title={"Users Center"} />
          <main className="container-full-width next-classic-page-content">
            <UsersCenterLoadingIndicator />
          </main>
        </div>
      </div>
    </>
  );
}

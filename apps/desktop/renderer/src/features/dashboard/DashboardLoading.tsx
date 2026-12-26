/*
 * Purpose: Presents dashboard behavior and translates user interaction through the renderer's typed service boundary.
 * Used by:
 *   - apps/desktop/renderer/src/components/page-reveal.test.tsx
 *   - apps/desktop/renderer/src/features/dashboard/DashboardController.tsx
 *   - tests/appearance/ui-integrate-01-fixture.tsx
 *   - tests/appearance/ui-recovery-01-fixture.tsx
 */
import { Button, MainWindowShell } from "../../components";
import "./dashboard.css";

function SkeletonCard() {
  return (
    <div className="dn-dashboard-card dn-dashboard-skeleton">
      <div className="dn-dashboard-skeleton__header">
        <div className="dn-dashboard-skeleton__title">
          <span className="dn-dashboard-skeleton__dot" />
          <span className="dn-dashboard-skeleton__line" />
        </div>
        <span className="dn-dashboard-skeleton__badge" />
      </div>
      <div className="dn-dashboard-card__content">
        <div className="dn-dashboard-skeleton__information">
          <span className="dn-dashboard-skeleton__line" />
          <span className="dn-dashboard-skeleton__line dn-dashboard-skeleton__line--short" />
        </div>
      </div>
      <div className="dn-dashboard-card__footer">
        <span className="dn-dashboard-skeleton__line dn-dashboard-skeleton__path" />
        <div className="dn-dashboard-skeleton__actions">
          <span className="dn-dashboard-skeleton__button" />
          <span className="dn-dashboard-skeleton__button" />
        </div>
      </div>
    </div>
  );
}

export function DashboardLoading({ error, retry }: { error: boolean; retry: () => void }) {
  return (
    <MainWindowShell className="dn-dashboard-shell" surface="Dashboard">
      <main className="dn-dashboard-content">
        {error ? (
          <div className="dn-dashboard-load-error" role="alert">
            <p>Dashboard could not be loaded. Try again.</p>
            <Button onClick={retry}>Try Again</Button>
          </div>
        ) : <>
          <p className="dn-dashboard-loading-label" role="status" aria-atomic="true">Loading projects…</p>
          <div role="region" aria-label="Projects" aria-busy="true">
            <div className="dn-dashboard-projects" aria-hidden="true">
              <SkeletonCard />
              <SkeletonCard />
            </div>
          </div>
        </>}
      </main>
    </MainWindowShell>
  );
}

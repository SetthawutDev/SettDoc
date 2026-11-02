import { Button, MainWindowShell } from "../../components";
import "./settings.css";

function SkeletonGroup() {
  return <div className="dn-settings-group dn-settings-skeleton">
    <div className="dn-settings-skeleton__heading"><span /><span /></div>
    <span className="dn-settings-skeleton__line" />
    <span className="dn-settings-skeleton__field" />
    <span className="dn-settings-skeleton__line dn-settings-skeleton__line--short" />
  </div>;
}

export function SettingsLoading({ error, retry, onBack }: {
  error: boolean;
  retry: () => void;
  onBack: () => void;
}) {
  return (
    <MainWindowShell className="dn-settings-shell" surface="Settings" navigation={
      <Button size="compact" variant="utility" onClick={onBack}>← Back</Button>
    }>
      <main className="dn-settings-content" aria-busy={!error} aria-label={!error ? "Settings data is loading" : undefined}>
          {error ? (
            <div className="dn-settings-load-error" role="alert">
              <p>Settings could not be loaded. Try again.</p>
              <Button onClick={retry}>Try Again</Button>
            </div>
          ) : <>
            <p role="status" aria-atomic="true" className="dn-settings-loading-label">Loading settings…</p>
            <div className="dn-settings-groups" aria-hidden="true">
              <SkeletonGroup /><SkeletonGroup /><SkeletonGroup /><SkeletonGroup />
            </div>
          </>}
      </main>
    </MainWindowShell>
  );
}

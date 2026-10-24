import { useEffect, useState } from "react";
import { ProgressBlock } from "../../components";

export type ValidationProgressDetails = DocNestDesktopValidationProgress;

const stages: Record<ValidationProgressDetails["stage"], string> = {
  root: "Checking the Notion root page",
  hierarchy: "Scanning project pages",
  overlap: "Checking for overlapping projects",
  destination: "Checking the destination folder",
};

function duration(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  return minutes > 0 ? `${minutes}m ${seconds % 60}s` : `${seconds}s`;
}

export function ValidationProgress({ details }: { details?: ValidationProgressDetails }) {
  const [openedAt] = useState(Date.now);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const waitingSeconds = details?.waitingUntil
    ? Math.max(0, Math.ceil((details.waitingUntil - now) / 1000)) : 0;
  const elapsed = Math.max(0, Math.floor((now - (details?.startedAt ?? openedAt)) / 1000));
  const stage = details ? stages[details.stage] : "Preparing validation";

  return (
    <section className="dn-add-project__progress" aria-label="Validation details">
      <ProgressBlock label="Project validation progress" progress={{ kind: "indeterminate" }}
        stage={waitingSeconds > 0 ? "Waiting for Notion before continuing" : stage} />
      <p className="dn-add-project__progress-status" role="status">
        {waitingSeconds > 0
          ? "Notion requested a pause. Validation will resume automatically."
          : stage}
      </p>
      {details?.currentPageTitle ? (
        <p className="dn-add-project__current-page" title={details.currentPageTitle}>
          <span>Current page</span><strong>{details.currentPageTitle}</strong>
        </p>
      ) : null}
      <dl className="dn-add-project__progress-counts">
        <div><dt>Pages checked</dt><dd>{details?.pagesChecked ?? 0}</dd></div>
        <div><dt>Blocks inspected</dt><dd>{details?.blocksChecked ?? 0}</dd></div>
        <div><dt>Elapsed</dt><dd>{duration(elapsed)}</dd></div>
        {details && details.totalProjects > 0 ? (
          <div><dt>Existing projects checked</dt><dd>{details.projectsChecked} / {details.totalProjects}</dd></div>
        ) : null}
        {waitingSeconds > 0 ? (
          <div><dt>Resuming in</dt><dd>{duration(waitingSeconds)}</dd></div>
        ) : null}
      </dl>
      <p className="dn-add-project__progress-note">Large projects can take a few minutes. The page total is discovered as validation runs.</p>
    </section>
  );
}

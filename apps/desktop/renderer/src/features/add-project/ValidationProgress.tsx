/*
 * Purpose: Presents add project behavior and translates user interaction through the renderer's typed service boundary.
 * Used by:
 *   - apps/desktop/renderer/src/features/add-project/AddProject.tsx
 *   - apps/desktop/renderer/src/features/add-project/ValidationProgress.test.tsx
 */
import { useEffect, useState } from "react";
import { ProgressBlock } from "../../components";

export type ValidationProgressDetails = DocNestDesktopValidationProgress;

const stages: Record<ValidationProgressDetails["stage"], string> = {
  root: "Checking the Notion root page",
  registry: "Checking configured projects",
  destination: "Checking the destination folder",
};

// Service subscriptions and asynchronous updates belong to this component lifecycle, including
// navigation away from the current surface.
export function ValidationProgress({ details }: { details?: ValidationProgressDetails }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const waitingSeconds = details?.waitingUntil
    ? Math.max(0, Math.ceil((details.waitingUntil - now) / 1000)) : 0;
  const stage = (details && Object.hasOwn(stages, details.stage) && stages[details.stage]) || "Preparing validation";

  return (
    <section className="dn-add-project__progress" aria-label="Validation details">
      <ProgressBlock label="Project validation progress" progress={{ kind: "indeterminate" }}
        stage={waitingSeconds > 0 ? "Waiting for Notion before continuing" : stage} />
      <p className="dn-add-project__progress-status" role="status">
        {waitingSeconds > 0
          ? "Notion requested a pause. Validation will resume automatically."
          : stage}
      </p>
      {waitingSeconds > 0 ? <p>Resuming in {waitingSeconds}s</p> : null}
    </section>
  );
}

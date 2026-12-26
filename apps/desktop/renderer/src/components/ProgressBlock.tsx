/*
 * Purpose: Presents Progress Block behavior and translates user interaction through the renderer's typed service boundary.
 * Used by:
 *   - apps/desktop/renderer/src/components/index.ts
 */
import { useId } from "react";

export type ProgressValue =
  | { kind: "determinate"; completed: number; total: number }
  | { kind: "indeterminate" };

export interface ProgressBlockProps {
  label: string;
  progress: ProgressValue;
  stage?: string;
}

export function ProgressBlock({ label, progress, stage }: ProgressBlockProps) {
  const labelId = useId();
  const isDeterminate = progress.kind === "determinate";
  const completed = isDeterminate ? Math.max(0, progress.completed) : undefined;
  const total = isDeterminate ? Math.max(0, progress.total) : undefined;
  const boundedCompleted =
    completed !== undefined && total !== undefined ? Math.min(completed, total) : undefined;

  return (
    <div className="dn-progress-block">
      <div className="dn-progress-block__header">
        <span id={labelId}>{label}</span>
        {isDeterminate ? (
          <span className="dn-progress-block__count dn-type-data-compact">
            {boundedCompleted} / {total}
          </span>
        ) : null}
      </div>
      <progress
        aria-labelledby={labelId}
        max={total === 0 ? 1 : total}
        value={boundedCompleted}
      />
      <span className="dn-progress-block__stage dn-type-body-small">
        {stage ?? (isDeterminate ? null : "Discovering pages…")}
      </span>
    </div>
  );
}

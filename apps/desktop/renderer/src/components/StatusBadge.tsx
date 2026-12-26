/*
 * Purpose: Presents Status Badge behavior and translates user interaction through the renderer's typed service boundary.
 * Used by:
 *   - apps/desktop/renderer/src/components/index.ts
 *   - apps/desktop/renderer/src/features/projects/ProjectSyncStatus.tsx
 */
import type { HTMLAttributes } from "react";

export type StatusTone = "neutral" | "active" | "success" | "attention" | "error";

export interface StatusBadgeProps extends HTMLAttributes<HTMLSpanElement> {
  tone: StatusTone;
}

export function StatusBadge({ className, tone, ...props }: StatusBadgeProps) {
  const classes = ["dn-status-badge", className].filter(Boolean).join(" ");

  return <span {...props} className={classes} data-tone={tone} />;
}

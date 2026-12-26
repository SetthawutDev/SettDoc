/*
 * Purpose: Presents Callout behavior and translates user interaction through the renderer's typed service boundary.
 * Used by:
 *   - apps/desktop/renderer/src/components/SyncIssues.tsx
 *   - apps/desktop/renderer/src/components/index.ts
 */
import { useId, type HTMLAttributes, type ReactNode } from "react";

export type CalloutTone = "neutral" | "attention" | "error";

export interface CalloutProps extends Omit<HTMLAttributes<HTMLElement>, "title"> {
  title: ReactNode;
  tone?: CalloutTone;
  action?: ReactNode;
}

export function Callout({
  action,
  children,
  className,
  title,
  tone = "attention",
  ...props
}: CalloutProps) {
  const titleId = useId();
  const classes = ["dn-callout", className].filter(Boolean).join(" ");

  return (
    <aside role={tone === "error" ? "alert" : undefined} {...props} aria-labelledby={titleId} className={classes} data-tone={tone}>
      <div className="dn-callout__content">
        <div>
          <strong id={titleId}>{title}</strong>
          {children ? <div className="dn-callout__message">{children}</div> : null}
        </div>
        {action}
      </div>
    </aside>
  );
}

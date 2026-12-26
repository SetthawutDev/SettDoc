/*
 * Purpose: Presents Panel behavior and translates user interaction through the renderer's typed service boundary.
 * Used by:
 *   - apps/desktop/renderer/src/components/index.ts
 */
import { useId, type HTMLAttributes, type ReactNode } from "react";

export interface PanelProps extends Omit<HTMLAttributes<HTMLElement>, "title"> {
  title?: ReactNode;
  actions?: ReactNode;
}

export function Panel({ actions, children, className, title, ...props }: PanelProps) {
  const titleId = useId();
  const classes = ["dn-panel", className].filter(Boolean).join(" ");

  return (
    <section {...props} aria-labelledby={title ? titleId : props["aria-labelledby"]} className={classes}>
      {title ? (
        <header className="dn-panel__header">
          <h2 className="dn-type-title-small" id={titleId}>
            {title}
          </h2>
          {actions}
        </header>
      ) : null}
      {children}
    </section>
  );
}

/*
 * Purpose: Presents Main Window Shell behavior and translates user interaction through the renderer's typed service boundary.
 * Used by:
 *   - apps/desktop/renderer/src/components/LoadingSurface.tsx
 *   - apps/desktop/renderer/src/components/index.ts
 */
import type { ReactNode } from "react";

export interface MainWindowShellProps {
  surface: ReactNode;
  navigation?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}

export function MainWindowShell({
  actions,
  children,
  className,
  navigation,
  surface,
}: MainWindowShellProps) {
  const classes = ["dn-main-window-shell", className].filter(Boolean).join(" ");

  return (
    <div className={classes}>
      <header className="dn-main-window-toolbar">
        <div className="dn-main-window-toolbar__leading">
          {navigation ? <div className="dn-main-window-toolbar__navigation">{navigation}</div> : null}
          <div className="dn-main-window-toolbar__identity">
            <span className="dn-type-title-small">SettDoc</span>
            <span aria-hidden="true" className="dn-main-window-toolbar__separator">
              /
            </span>
            <span className="dn-main-window-toolbar__surface">{surface}</span>
          </div>
        </div>
        {actions ? <div className="dn-main-window-toolbar__actions">{actions}</div> : null}
      </header>
      {children}
    </div>
  );
}

/*
 * Purpose: Presents Dialog Shell behavior and translates user interaction through the renderer's typed service boundary.
 * Used by:
 *   - apps/desktop/renderer/src/components/LoadingSurface.tsx
 *   - apps/desktop/renderer/src/components/index.ts
 */
import { useEffect, useId, useRef, type ReactNode } from "react";

export interface DialogShellProps {
  open: boolean;
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  actions?: ReactNode;
  className?: string;
  revealContent?: boolean;
  onDismiss?: () => void;
}

// Service subscriptions and asynchronous updates belong to this component lifecycle, including
// navigation away from the current surface.
export function DialogShell({
  actions,
  children,
  className,
  revealContent = true,
  description,
  onDismiss,
  open,
  title,
}: DialogShellProps) {
  const dialogRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    dialogRef.current?.focus();
    const containFocus = (event: FocusEvent) => {
      const dialogs = document.querySelectorAll('[role="dialog"][aria-modal="true"]');
      if (dialogs.item(dialogs.length - 1) !== dialogRef.current) return;
      if (event.target instanceof Node && !dialogRef.current?.contains(event.target)) dialogRef.current?.focus();
    };
    document.addEventListener("focusin", containFocus);
    return () => { document.removeEventListener("focusin", containFocus); if (previous?.isConnected) previous.focus(); };
  }, [open]);
  const titleId = useId();
  const descriptionId = useId();

  if (!open) {
    return null;
  }

  return (
    <div className="dn-dialog-shell__backdrop">
      <section
        ref={dialogRef}
        aria-describedby={description ? descriptionId : undefined}
        aria-labelledby={titleId}
        aria-modal="true"
        className={["dn-dialog-shell", className].filter(Boolean).join(" ")}
        role="dialog"
        tabIndex={-1}
        onKeyDown={(event) => {
          if (event.key === "Tab") {
            const controls = Array.from(dialogRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex="0"]') ?? []);
            const first = controls[0];
            const last = controls.at(-1);
            if (!first) { event.preventDefault(); return; }
            if (event.shiftKey && (document.activeElement === first || document.activeElement === dialogRef.current)) { event.preventDefault(); last?.focus(); }
            else if (!event.shiftKey && (document.activeElement === last || document.activeElement === dialogRef.current)) { event.preventDefault(); first.focus(); }
          }
          if (event.key === "Escape" && onDismiss) {
            event.preventDefault();
            onDismiss();
          }
        }}
      >
        <h2 className="dn-type-title-medium" id={titleId}>
          {title}
        </h2>
        {description ? (
          <p className="dn-dialog-shell__description" id={descriptionId}>
            {description}
          </p>
        ) : null}
        <div className={`dn-dialog-shell__body${revealContent ? " dn-page-reveal" : ""}`}>{children}</div>
        {actions ? <footer className="dn-dialog-shell__actions">{actions}</footer> : null}
      </section>
    </div>
  );
}

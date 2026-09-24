import { useId, type ReactNode } from "react";

export interface DialogShellProps {
  open: boolean;
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  actions?: ReactNode;
  onDismiss?: () => void;
}

export function DialogShell({
  actions,
  children,
  description,
  onDismiss,
  open,
  title,
}: DialogShellProps) {
  const titleId = useId();
  const descriptionId = useId();

  if (!open) {
    return null;
  }

  return (
    <div className="dn-dialog-shell__backdrop">
      <section
        aria-describedby={description ? descriptionId : undefined}
        aria-labelledby={titleId}
        aria-modal="true"
        className="dn-dialog-shell"
        role="dialog"
        tabIndex={-1}
        onKeyDown={(event) => {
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
        <div className="dn-dialog-shell__body">{children}</div>
        {actions ? <footer className="dn-dialog-shell__actions">{actions}</footer> : null}
      </section>
    </div>
  );
}

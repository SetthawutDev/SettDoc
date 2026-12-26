/*
 * Purpose: Presents Loading Surface behavior and translates user interaction through the renderer's typed service boundary.
 * Used by:
 *   - apps/desktop/renderer/src/components/LoadingSurface.test.tsx
 *   - apps/desktop/renderer/src/components/index.ts
 *   - tests/appearance/ui-integrate-01-fixture.tsx
 *   - tests/appearance/ui-recovery-01-fixture.tsx
 */
import { Button } from "./Button";
import { DialogShell } from "./DialogShell";
import { MainWindowShell } from "./MainWindowShell";
import { ActionFeedback, type ActionFeedbackState } from "./ActionFeedback";
import "./loading-surface.css";

export function LoadingContent({ title, error = false, retry }: {
  title: string;
  error?: boolean;
  retry: () => void;
}) {
  if (error) return <div className="dn-loading-error" role="alert">
    <p>{title} could not be loaded. Try again.</p>
    <Button onClick={retry}>Try Again</Button>
  </div>;
  return <div className="dn-loading-content">
    <p role="status" aria-atomic="true">Loading {title.toLocaleLowerCase()}…</p>
    <div role="region" aria-label={`${title} content`} aria-busy="true">
      <div className="dn-loading-placeholders" aria-hidden="true">
        <div className="dn-loading-placeholder">
          <span className="dn-loading-placeholder__title" />
          <span className="dn-loading-placeholder__line" />
          <span className="dn-loading-placeholder__line dn-loading-placeholder__line--short" />
        </div>
        <div className="dn-loading-placeholder">
          <span className="dn-loading-placeholder__title" />
          <span className="dn-loading-placeholder__field" />
          <span className="dn-loading-placeholder__line dn-loading-placeholder__line--short" />
        </div>
      </div>
    </div>
  </div>;
}

export function LoadingSurface({ title, error, retry, onBack, onDismiss, dialog = false, pending = false, feedback }: {
  title: string;
  error: boolean;
  retry: () => void;
  onBack?: () => void;
  onDismiss?: () => void;
  dialog?: boolean;
  pending?: boolean;
  feedback?: ActionFeedbackState | null;
}) {
  const content = <>{feedback ? <ActionFeedback feedback={feedback} /> : null}<LoadingContent title={title} error={error} retry={retry} /></>;
  if (dialog) return <DialogShell open title={title} revealContent={false} onDismiss={pending ? undefined : onDismiss}
    actions={onDismiss ? <Button disabled={pending} aria-busy={pending} onClick={onDismiss}>Cancel</Button> : undefined}>
    {content}
  </DialogShell>;
  return <MainWindowShell surface={title} navigation={onBack ? <Button size="compact" variant="utility" onClick={onBack}>← Back</Button> : undefined}>
    <main className="dn-loading-page">{content}</main>
  </MainWindowShell>;
}

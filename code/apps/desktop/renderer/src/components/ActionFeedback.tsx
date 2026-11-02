import { Button } from "./Button";

export interface ActionFeedbackState {
  message: string;
  error?: boolean;
  announcementOnly?: boolean;
}

export function ActionFeedback({ feedback }: {
  feedback: ActionFeedbackState | null;
}) {
  return <div className="dn-action-feedback" data-announcement-only={(!feedback?.error && feedback?.announcementOnly) || undefined} role={feedback?.error ? "alert" : "status"} aria-atomic="true">
    {feedback?.message}
  </div>;
}

export function LoadFeedback({ error, retry, label }: { error: boolean; retry: () => void; label: string }) {
  return <div role={error ? "alert" : "status"}>
    {error ? `${label} could not be loaded. Try again.` : `Loading ${label}…`}
    {error ? <Button onClick={retry}>Try Again</Button> : null}
  </div>;
}

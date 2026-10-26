import { useId } from "react";
import { Button } from "./Button";

export interface SyncActionProps {
  pending?: boolean;
  unavailableReason?: string;
  label: "Sync" | "Sync All";
  disabled?: boolean;
  onSync: () => void;
}

export function SyncAction({ disabled = false, pending = false, unavailableReason, label, onSync }: SyncActionProps) {
  const reasonId = useId();
  return <div className="dn-sync-action">
    <Button aria-describedby={disabled && unavailableReason ? reasonId : undefined}
      disabled={disabled} variant="primary" onClick={() => onSync()}>
      {pending ? "Starting…" : label}
    </Button>
    {disabled && unavailableReason ? <span className="dn-sync-action__reason" id={reasonId}>{unavailableReason}</span> : null}
  </div>;
}

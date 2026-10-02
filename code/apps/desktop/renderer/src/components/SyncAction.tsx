import { useEffect, useId, useRef, useState } from "react";
import { Button } from "./Button";
import { IconButton } from "./IconButton";

export const syncModes = ["incremental", "refreshHierarchy", "full"] as const;
export type SyncMode = (typeof syncModes)[number];

const modeLabels: Record<SyncMode, string> = {
  incremental: "Incremental",
  refreshHierarchy: "Refresh Hierarchy",
  full: "Full",
};

export interface SyncActionProps {
  label: "Sync" | "Sync All";
  disabled?: boolean;
  onSync: (mode: SyncMode) => void;
}

export function SyncAction({ disabled = false, label, onSync }: SyncActionProps) {
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (disabled) {
      setOpen(false);
    }
  }, [disabled]);

  useEffect(() => {
    if (!open) {
      return undefined;
    }

    const closeOnOutsidePointer = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };

    document.addEventListener("pointerdown", closeOnOutsidePointer);
    return () => document.removeEventListener("pointerdown", closeOnOutsidePointer);
  }, [open]);

  return (
    <div className="dn-sync-action" ref={rootRef}>
      <Button disabled={disabled} variant="primary" onClick={() => onSync("incremental")}>
        {label}
      </Button>
      <IconButton
        aria-controls={open && !disabled ? menuId : undefined}
        aria-expanded={open && !disabled}
        disabled={disabled}
        label={`Choose ${label.toLowerCase()} mode`}
        variant="primary"
        onClick={() => setOpen((current) => !current)}
      >
        <span aria-hidden="true">⌄</span>
      </IconButton>
      {open && !disabled ? (
        <div className="dn-sync-action__menu" id={menuId} role="menu">
          {syncModes.map((mode) => (
            <Button
              key={mode}
              role="menuitem"
              size="compact"
              variant="utility"
              onClick={() => {
                onSync(mode);
                setOpen(false);
              }}
            >
              {modeLabels[mode]}
              {mode === "incremental" ? (
                <span className="dn-sync-action__default">Default</span>
              ) : null}
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

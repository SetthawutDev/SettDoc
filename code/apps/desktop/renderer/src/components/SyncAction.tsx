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
  pending?: boolean;
  unavailableReason?: string;
  label: "Sync" | "Sync All";
  disabled?: boolean;
  onSync: (mode: SyncMode) => void;
}

export function SyncAction({ disabled = false, pending = false, unavailableReason, label, onSync }: SyncActionProps) {
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const toggleRef = useRef<HTMLButtonElement>(null);
  const reasonId = useId();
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

    rootRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();

    const closeOnOutsidePointer = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };

    document.addEventListener("pointerdown", closeOnOutsidePointer);
    return () => document.removeEventListener("pointerdown", closeOnOutsidePointer);
  }, [open]);

  return (
    <div className="dn-sync-action" ref={rootRef} onKeyDown={(event) => {
      if (event.key === "Escape" && open) { event.preventDefault(); event.stopPropagation(); setOpen(false); toggleRef.current?.focus(); }
      if (open && ["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
        event.preventDefault();
        const items = Array.from(rootRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []);
        const index = items.indexOf(document.activeElement as HTMLButtonElement);
        const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : (index + (event.key === "ArrowUp" ? -1 : 1) + items.length) % items.length;
        items[next]?.focus();
      }
    }}>
      <Button aria-describedby={disabled && unavailableReason ? reasonId : undefined} disabled={disabled} variant="primary" onClick={() => onSync("incremental")}>
        {pending ? "Starting…" : label}
      </Button>
      <IconButton
        ref={toggleRef}
        aria-haspopup="menu"
        aria-describedby={disabled && unavailableReason ? reasonId : undefined}
        aria-controls={open && !disabled ? menuId : undefined}
        aria-expanded={open && !disabled}
        disabled={disabled}
        label={`Choose ${label.toLowerCase()} mode`}
        variant="primary"
        onClick={() => setOpen((current) => !current)}
        onKeyDown={(event) => { if (event.key === "ArrowDown") { event.preventDefault(); setOpen(true); } }}
      >
        <span aria-hidden="true">⌄</span>
      </IconButton>
      {disabled && unavailableReason ? <span className="dn-sync-action__reason" id={reasonId}>{unavailableReason}</span> : null}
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
                toggleRef.current?.focus();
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

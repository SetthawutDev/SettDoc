/*
 * Purpose: Presents Sync Action behavior and translates user interaction through the renderer's typed service boundary.
 * Used by:
 *   - apps/desktop/renderer/src/components/SyncAction.test.tsx
 *   - apps/desktop/renderer/src/components/index.ts
 */
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Button, type ButtonSize } from "./Button";
import type { SyncMode } from "../features/projects/sync-mode";
import "./sync-action.css";

export interface SyncActionProps {
  pending?: boolean;
  unavailableReason?: string;
  label: "Sync" | "Sync All";
  disabled?: boolean;
  size?: ButtonSize;
  onSync: (mode?: SyncMode) => void;
}

const modes = [
  { label: "Auto (Recommended)", mode: undefined },
  { label: "Incremental", mode: "incremental" },
  { label: "Refresh Hierarchy", mode: "refresh_hierarchy" },
  { label: "Full Sync", mode: "full" },
] as const;

// Service subscriptions and asynchronous updates belong to this component lifecycle, including
// navigation away from the current surface.
export function SyncAction({ disabled = false, pending = false, unavailableReason, label, size = "standard", onSync }: SyncActionProps) {
  const [selected, setSelected] = useState<number | null>(null);
  const [above, setAbove] = useState(false);
  const menu = useRef<HTMLSpanElement>(null);
  const root = useRef<HTMLSpanElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const items = useRef<(HTMLButtonElement | null)[]>([]);
  const menuId = useId();
  const unavailable = disabled || pending;
  const open = selected !== null && !unavailable;
  useLayoutEffect(() => {
    if (!open || !root.current || !menu.current) return;
    const anchor = root.current.getBoundingClientRect();
    let top = 0;
    let bottom = window.innerHeight;
    // Keep the menu inside the viewport and any scrolling content region.
    for (let parent = root.current.parentElement; parent; parent = parent.parentElement) {
      if (/auto|scroll|hidden|clip/.test(getComputedStyle(parent).overflowY)) {
        const bounds = parent.getBoundingClientRect();
        top = Math.max(top, bounds.top);
        bottom = Math.min(bottom, bounds.bottom);
      }
    }
    const below = bottom - anchor.bottom;
    setAbove(below < menu.current.getBoundingClientRect().height + 4 && anchor.top - top > below);
  }, [open]);
  useEffect(() => { if (unavailable) setSelected(null); }, [unavailable]);
  useEffect(() => { if (open) items.current[selected!]?.focus(); }, [open, selected]);
  useEffect(() => {
    if (!open) return;
    const dismiss = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setSelected(null);
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [open]);

  function close() { setSelected(null); trigger.current?.focus(); }

  return <span className="dn-sync-action" ref={root} onBlur={(event) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setSelected(null);
  }}>
    <Button aria-description={unavailable ? unavailableReason : label === "Sync" ? "Start a sync using Auto mode." : undefined}
      aria-busy={pending} disabled={unavailable} size={size} variant="primary" onClick={() => { setSelected(null); onSync(); }}>
      {pending ? "Starting…" : label}
    </Button>
    {label === "Sync" ? <>
      <Button className="dn-sync-action__chevron" ref={trigger} size={size} variant="primary"
        disabled={unavailable} aria-description={unavailable ? unavailableReason : undefined}
        aria-label="Choose sync mode" aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined}
        onClick={() => setSelected(open ? null : 0)}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault(); setSelected(event.key === "ArrowUp" ? modes.length - 1 : 0);
          }
        }}>
        <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor"><path d="m3 4.5 3 3 3-3" /></svg>
      </Button>
      {open ? <span className="dn-sync-action__menu" ref={menu} data-placement={above ? "above" : "below"} id={menuId} role="menu" aria-label="Sync mode"
        onKeyDown={(event) => {
          if (event.key === "Tab" && event.shiftKey) { event.preventDefault(); close(); }
          else if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); }
          else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
            event.preventDefault();
            setSelected(event.key === "Home" ? 0 : event.key === "End" ? modes.length - 1 :
              (selected! + (event.key === "ArrowDown" ? 1 : -1) + modes.length) % modes.length);
          }
        }}>
        {modes.map((option, index) => <button key={option.label} type="button" role="menuitem" tabIndex={-1}
          ref={(element) => { items.current[index] = element; }}
          onClick={() => { close(); onSync(option.mode); }}>{option.label}</button>)}
      </span> : null}
    </> : null}
  </span>;
}

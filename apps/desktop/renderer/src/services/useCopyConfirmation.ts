/*
 * Purpose: Manages copy confirmation across React renders, including the owning component's lifecycle.
 * Used by:
 *   - apps/desktop/renderer/src/components/PathRow.tsx
 *   - apps/desktop/renderer/src/features/dashboard/ProjectCard.tsx
 */
import { useEffect, useRef, useState } from "react";

/** A local confirmation requires an acknowledged copy, never an optimistic click. */
export function useCopyConfirmation(identity: string, onCopy?: () => void | Promise<boolean | void>) {
  const [confirmation, setConfirmation] = useState(0);
  const sequence = useRef(0);
  const active = useRef(false);
  const generation = useRef(0);
  useEffect(() => {
    setConfirmation(0);
    return () => { generation.current++; active.current = false; };
  }, [identity]);
  useEffect(() => {
    if (!confirmation) return;
    const timer = setTimeout(() => setConfirmation(0), 1500);
    return () => clearTimeout(timer);
  }, [confirmation]);
  async function copy() {
    if (!onCopy || active.current) return;
    active.current = true;
    const attempt = generation.current;
    setConfirmation(0);
    try {
      if (await onCopy() === true && generation.current === attempt) setConfirmation(++sequence.current);
    } finally {
      if (generation.current === attempt) active.current = false;
    }
  }
  return { copied: confirmation > 0, copy };
}

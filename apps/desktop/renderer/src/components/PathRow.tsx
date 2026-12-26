/*
 * Purpose: Presents Path Row behavior and translates user interaction through the renderer's typed service boundary.
 * Used by:
 *   - apps/desktop/renderer/src/components/index.ts
 */
import { useId } from "react";
import { Button } from "./Button";
import { useCopyConfirmation } from "../services/useCopyConfirmation";

export interface PathRowProps {
  copyPending?: boolean;
  openDisabled?: boolean;
  openPending?: boolean;
  openUnavailableReason?: string;
  path: string;
  label?: string;
  onCopy?: () => void | Promise<boolean | void>;
  onOpen?: () => void | Promise<boolean | void>;
  copyLabel?: string;
  openLabel?: string;
}

export function PathRow({
  copyPending = false,
  openDisabled = false,
  openPending = false,
  openUnavailableReason,
  path,
  label = "Local path",
  onCopy,
  onOpen,
  copyLabel = "Copy Path",
  openLabel = "Open Folder",
}: PathRowProps) {
  const reasonId = useId();
  const { copied, copy } = useCopyConfirmation(path, onCopy);
  return (
    <div className="dn-path-row" aria-label={label}>
      <code className="dn-path-row__value dn-type-data" title={path}>
        {path}
      </code>
      {openUnavailableReason ? <span id={reasonId}>{openUnavailableReason}</span> : null}
      {onCopy || onOpen ? (
        <div className="dn-path-row__actions">
          {onCopy ? (
            <Button aria-label={copyLabel} aria-busy={copyPending} title={copied ? "Path copied" : copyLabel} disabled={copyPending} size="compact" variant="utility" onClick={() => void copy()}>
              {copyPending ? "Copying…" : copied ? "✓ Copied" : copyLabel}
            </Button>
          ) : null}
          {onOpen ? (
            <Button aria-label={openLabel} aria-busy={openPending} aria-describedby={openUnavailableReason ? reasonId : undefined} disabled={openDisabled || openPending} size="compact" variant="utility" onClick={onOpen}>
              {openPending ? "Opening…" : openLabel}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

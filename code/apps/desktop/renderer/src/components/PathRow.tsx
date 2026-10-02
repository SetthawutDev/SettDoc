import { useId } from "react";
import { Button } from "./Button";

export interface PathRowProps {
  copyPending?: boolean;
  openDisabled?: boolean;
  path: string;
  label?: string;
  onCopy?: () => void;
  onOpen?: () => void;
  copyLabel?: string;
  openLabel?: string;
}

export function PathRow({
  copyPending = false,
  openDisabled = false,
  path,
  label = "Local path",
  onCopy,
  onOpen,
  copyLabel = "Copy Path",
  openLabel = "Open Folder",
}: PathRowProps) {
  const reasonId = useId();
  return (
    <div className="dn-path-row" aria-label={label}>
      <code className="dn-path-row__value dn-type-data" title={path}>
        {path}
      </code>
      {openDisabled ? <span id={reasonId}>Folder unavailable or request pending.</span> : null}
      {onCopy || onOpen ? (
        <div className="dn-path-row__actions">
          {onCopy ? (
            <Button disabled={copyPending} size="compact" variant="utility" onClick={onCopy}>
              {copyPending ? "Copying…" : copyLabel}
            </Button>
          ) : null}
          {onOpen ? (
            <Button aria-describedby={openDisabled ? reasonId : undefined} disabled={openDisabled} size="compact" variant="utility" onClick={onOpen}>
              {openLabel}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

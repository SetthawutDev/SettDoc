import { Button } from "./Button";

export interface PathRowProps {
  path: string;
  label?: string;
  onCopy?: () => void;
  onOpen?: () => void;
  copyLabel?: string;
  openLabel?: string;
}

export function PathRow({
  path,
  label = "Local path",
  onCopy,
  onOpen,
  copyLabel = "Copy Path",
  openLabel = "Open Folder",
}: PathRowProps) {
  return (
    <div className="dn-path-row" aria-label={label}>
      <code className="dn-path-row__value dn-type-data" title={path}>
        {path}
      </code>
      {onCopy || onOpen ? (
        <div className="dn-path-row__actions">
          {onCopy ? (
            <Button size="compact" variant="utility" onClick={onCopy}>
              {copyLabel}
            </Button>
          ) : null}
          {onOpen ? (
            <Button size="compact" variant="utility" onClick={onOpen}>
              {openLabel}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

import type { MenuBarIntent, MenuBarSnapshot } from "./menu-bar.types";
import { getMenuBarPresentation } from "./menu-bar.presentation";
import "./menu-bar.css";

export interface MenuBarPreviewProps {
  snapshot: MenuBarSnapshot;
  onIntent: (intent: MenuBarIntent) => void;
}

export function MenuBarPreview({ snapshot, onIntent }: MenuBarPreviewProps) {
  const presentation = getMenuBarPresentation(snapshot);

  return (
    <div className="dn-menu-bar-preview" data-theme="dark">
      <div className="dn-menu-bar" role="menu" aria-label="DocNest menu">
        <div className="dn-menu-bar__status" data-tone={presentation.status.tone}>
          <span aria-hidden="true" />
          <strong>{presentation.status.label}</strong>
        </div>
        <div className="dn-menu-bar__separator" role="separator" />
        <button
          disabled={!presentation.syncAllEnabled}
          role="menuitem"
          type="button"
          onClick={() => onIntent({ type: "syncAll", mode: "incremental" })}
        >
          Sync All
        </button>
        <button role="menuitem" type="button" onClick={() => onIntent({ type: "openApp" })}>
          Open App
        </button>
        <div className="dn-menu-bar__separator" role="separator" />
        <button role="menuitem" type="button" onClick={() => onIntent({ type: "quit" })}>
          Quit
        </button>
      </div>
    </div>
  );
}

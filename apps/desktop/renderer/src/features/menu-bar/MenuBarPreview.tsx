/*
 * Purpose: Presents menu bar behavior and translates user interaction through the renderer's typed service boundary.
 * Used by:
 *   - apps/desktop/renderer/src/components/page-reveal.test.tsx
 *   - apps/desktop/renderer/src/features/menu-bar/MenuBarController.tsx
 *   - apps/desktop/renderer/src/features/menu-bar/index.ts
 *   - apps/desktop/renderer/src/features/menu-bar/menu-bar.test.tsx
 */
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
      <header className="dn-menu-bar-preview__system-bar" aria-hidden="true">
        <span>SettDoc</span>
        <span className="dn-menu-bar-preview__trigger">▣ SettDoc</span>
      </header>
      <div className="dn-menu-bar-preview__anchor">
        <div className="dn-menu-bar" role="menu" aria-label="SettDoc menu">
          <div className="dn-menu-bar__status dn-page-reveal" data-tone={presentation.status.tone}>
            <div className="dn-menu-bar__brand">
              <span className="dn-menu-bar__icon" aria-hidden="true">▤</span>
              <strong>SettDoc</strong>
              <span className="dn-menu-bar__badge">
                <i aria-hidden="true" /> {presentation.status.label}
              </span>
            </div>
            <p>{presentation.status.detail}</p>
          </div>
          <button
            className="dn-menu-bar__sync"
            disabled={!presentation.syncAllEnabled}
            role="menuitem"
            type="button"
            onClick={() => onIntent({ type: "syncAll", mode: "incremental" })}
          >
            Sync All
          </button>
          <div className="dn-menu-bar__separator" role="separator" />
          <button className="dn-menu-bar__open" role="menuitem" type="button" onClick={() => onIntent({ type: "openApp" })}>
            Open App
          </button>
          <div className="dn-menu-bar__separator" role="separator" />
          <button className="dn-menu-bar__quit" role="menuitem" type="button" onClick={() => onIntent({ type: "quit" })}>
            Quit
          </button>
        </div>
      </div>
    </div>
  );
}

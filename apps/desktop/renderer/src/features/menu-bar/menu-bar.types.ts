/*
 * Purpose: Defines compile-time menu bar shapes so adapters and presentation share an explicit contract.
 * Used by:
 *   - apps/desktop/renderer/src/features/menu-bar/MenuBarController.tsx
 *   - apps/desktop/renderer/src/features/menu-bar/MenuBarPreview.tsx
 *   - apps/desktop/renderer/src/features/menu-bar/index.ts
 *   - apps/desktop/renderer/src/features/menu-bar/menu-bar.mock.ts
 *   - apps/desktop/renderer/src/features/menu-bar/menu-bar.presentation.ts
 *   - apps/desktop/renderer/src/features/menu-bar/menu-bar.test.tsx
 */
import type { FrontendService, SnapshotChangedEvent } from "../../services";

export type MenuBarOperatingStatus =
  | "connected"
  | "syncing"
  | "paused"
  | "offline"
  | "storageUnavailable"
  | "disconnected"
  | "unableToStart";

export interface MenuBarSnapshot {
  status: MenuBarOperatingStatus;
}

export type MenuBarIntent =
  | { type: "syncAll"; mode: "incremental" }
  | { type: "openApp" }
  | { type: "quit" };

export type MenuBarEvent = SnapshotChangedEvent<MenuBarSnapshot>;

export type MenuBarService = FrontendService<MenuBarSnapshot, MenuBarIntent, MenuBarEvent>;

export interface MenuBarStatusPresentation {
  label: string;
  detail: string;
  tone: "normal" | "active" | "attention" | "error";
}

export interface MenuBarPresentation {
  status: MenuBarStatusPresentation;
  syncAllEnabled: boolean;
}

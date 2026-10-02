import type { SyncMode } from "../../components";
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
  | { type: "syncAll"; mode: Extract<SyncMode, "incremental"> }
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

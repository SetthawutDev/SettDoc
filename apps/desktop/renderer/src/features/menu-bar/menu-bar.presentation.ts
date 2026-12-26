/*
 * Purpose: Presents menu bar behavior and translates user interaction through the renderer's typed service boundary.
 * Used by:
 *   - apps/desktop/renderer/src/features/menu-bar/MenuBarPreview.tsx
 *   - apps/desktop/renderer/src/features/menu-bar/index.ts
 *   - apps/desktop/renderer/src/features/menu-bar/menu-bar.test.tsx
 */
import type {
  MenuBarOperatingStatus,
  MenuBarPresentation,
  MenuBarSnapshot,
} from "./menu-bar.types";

const statusPresentation: Record<
  MenuBarOperatingStatus,
  MenuBarPresentation["status"]
> = {
  connected: { label: "Idle · Connected", detail: "Ready to synchronize", tone: "normal" },
  syncing: { label: "Syncing", detail: "Synchronizing active work", tone: "active" },
  paused: { label: "Paused", detail: "Automatic synchronization is paused", tone: "normal" },
  offline: { label: "Offline", detail: "Waiting for a connection", tone: "attention" },
  storageUnavailable: { label: "Storage Unavailable", detail: "Local storage needs attention", tone: "error" },
  disconnected: { label: "Disconnected", detail: "Connection needs attention", tone: "error" },
  unableToStart: { label: "Unable to Start", detail: "SettDoc could not start", tone: "error" },
};

export function getMenuBarPresentation(snapshot: MenuBarSnapshot): MenuBarPresentation {
  return {
    status: statusPresentation[snapshot.status],
    syncAllEnabled: snapshot.status === "connected",
  };
}

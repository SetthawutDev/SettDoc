import type {
  MenuBarOperatingStatus,
  MenuBarPresentation,
  MenuBarSnapshot,
} from "./menu-bar.types";

const statusPresentation: Record<
  MenuBarOperatingStatus,
  MenuBarPresentation["status"]
> = {
  connected: { label: "Idle · Connected", tone: "normal" },
  syncing: { label: "Syncing", tone: "active" },
  paused: { label: "Paused", tone: "attention" },
  offline: { label: "Offline", tone: "attention" },
  storageUnavailable: { label: "Storage Unavailable", tone: "error" },
  disconnected: { label: "Disconnected", tone: "error" },
  unableToStart: { label: "Unable to Start", tone: "error" },
};

export function getMenuBarPresentation(snapshot: MenuBarSnapshot): MenuBarPresentation {
  return {
    status: statusPresentation[snapshot.status],
    syncAllEnabled: snapshot.status === "connected",
  };
}

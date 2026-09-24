import { createMockFrontendService } from "../../mocks";
import type { MenuBarEvent, MenuBarService, MenuBarSnapshot } from "./menu-bar.types";

export const menuBarMockSnapshot: MenuBarSnapshot = { status: "connected" };

export function createMenuBarMockService(
  initialSnapshot: MenuBarSnapshot = menuBarMockSnapshot,
): MenuBarService {
  let current = initialSnapshot;

  return createMockFrontendService({
    initialSnapshot,
    onPerform(intent, control) {
      if (intent.type === "syncAll") {
        current = { status: "syncing" };
        control.setSnapshot(current);
        control.emit({ type: "snapshotChanged", snapshot: current } satisfies MenuBarEvent);
      }
    },
  });
}

export const menuBarMockService = createMenuBarMockService();

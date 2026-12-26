/*
 * Purpose: Provides synthetic menu bar state for previews and tests without accessing credentials or private documents.
 * Used by:
 *   - apps/desktop/renderer/src/components/page-reveal.test.tsx
 *   - apps/desktop/renderer/src/features/menu-bar/index.ts
 */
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

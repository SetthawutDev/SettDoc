/*
 * Purpose: Owns menu bar interaction state and connects service updates to presentation.
 * Used by:
 *   - apps/desktop/renderer/src/features/menu-bar/index.ts
 */
import { useFrontendSnapshot } from "../../services";
import { MenuBarPreview } from "./MenuBarPreview";
import type { MenuBarService } from "./menu-bar.types";

export function MenuBarController({ service }: { service: MenuBarService }) {
  const snapshot = useFrontendSnapshot(service);

  if (!snapshot) return null;

  return (
    <MenuBarPreview
      snapshot={snapshot}
      onIntent={(intent) => void service.perform(intent)}
    />
  );
}

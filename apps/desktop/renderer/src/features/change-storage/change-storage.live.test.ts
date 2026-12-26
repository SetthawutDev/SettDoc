/*
 * Purpose: Checks change storage.live behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by Vitest using apps/desktop/renderer/vitest.config.ts.
 */
import { expect, it, vi } from "vitest";
import { createChangeStorageLiveService } from "./change-storage.live";
import type { ChangeStorageSnapshot } from "./change-storage.types";
it("live service blocks duplicate submissions, publishes active state and clears completed pending state", async () => {
  const state: ChangeStorageSnapshot = { currentPath: "/old", newPath: "/new", phase: "choice" };
  let finish!: (value: ChangeStorageSnapshot) => void;
  const operation = new Promise<ChangeStorageSnapshot>((resolve) => { finish = resolve; });
  const api = { getSnapshot: vi.fn(async () => state), perform: vi.fn(async (command: { type: string }) => command.type === "cancel" ? null : operation) };
  const completed = vi.fn(); const listener = vi.fn();
  const service = createChangeStorageLiveService(api, completed);
  service.subscribe(listener); await service.getSnapshot();
  const first = service.perform({ type: "moveExistingMirrors" });
  await service.perform({ type: "createFreshMirrors" });
  expect(api.perform).toHaveBeenCalledTimes(1);
  expect(listener).toHaveBeenCalledWith({ type: "snapshotChanged", snapshot: { ...state, phase: "moving" } });
  finish({ ...state, phase: "moved" }); await first;
  expect(api.perform).toHaveBeenLastCalledWith({ type: "cancel" }); expect(completed).toHaveBeenCalledTimes(1);
});
it("transport failure queries authoritative committed state without claiming old storage is active", async () => {
  let state: ChangeStorageSnapshot = { currentPath: "/old", newPath: "/new", phase: "choice" };
  const api = { getSnapshot: vi.fn(async () => state), perform: vi.fn(async () => { state = { ...state, phase: "createdFresh" }; throw new Error("Transport unavailable"); }) };
  const listener = vi.fn(); const service = createChangeStorageLiveService(api, vi.fn());
  service.subscribe(listener); await service.getSnapshot(); await service.perform({ type: "createFreshMirrors" });
  expect(listener).toHaveBeenLastCalledWith({ type: "snapshotChanged", snapshot: state });
});

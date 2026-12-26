/*
 * Purpose: Checks remove project.live behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by Vitest using apps/desktop/renderer/vitest.config.ts.
 */
import { expect, it, vi } from "vitest";
import { createRemoveProjectLiveService } from "./remove-project.live";
import type { RemoveProjectSnapshot } from "./remove-project.types";

function fixture() {
  const details: DocNestDesktopProjectDetailsSnapshot = { tree: [], projectKey: "root", title: "Real Project", notionRootUrl: "https://www.notion.so/root", localPath: "/mirror/Project", paused: false, connection: "connected", background: "running", storage: "available" };
  const perform = vi.fn(async () => ({ status: "removed" as const, localFiles: "kept" as const }));
  const api = { getSnapshot: vi.fn(async () => details), perform } as unknown as NonNullable<Window["docnest"]>["projectDetails"];
  const service = createRemoveProjectLiveService("root", api);
  const events: RemoveProjectSnapshot[] = [];
  service.subscribe((event) => { events.push(event.snapshot); });
  return { service, perform, api, events };
}

it("enables managed deletion, loads real display data, and keeps two-step confirmation", async () => {
  const { service, perform } = fixture();
  expect(await service.getSnapshot()).toMatchObject({ projectName: "Real Project", localPath: "/mirror/Project", phase: "confirm", managedDeletionAvailable: true });
  await service.perform({ type: "removeProject", localFiles: "deleteManaged" });
  expect(perform).not.toHaveBeenCalled();
  await service.perform({ type: "continue" });
  expect((await service.getSnapshot()).phase).toBe("chooseFiles");
});

it.each(["keep", "deleteManaged"] as const)("%s uses the right command, blocks duplicates while pending, and completes", async (localFiles) => {
  const { service, perform, events } = fixture();
  let release!: (result: { status: "removed"; localFiles: "kept" }) => void;
  perform.mockReturnValue(new Promise((resolve) => { release = resolve; }));
  await service.getSnapshot();
  await service.perform({ type: "continue" });
  const removing = service.perform({ type: "removeProject", localFiles });
  await Promise.resolve();
  expect(events.at(-1)).toMatchObject({ phase: localFiles === "keep" ? "chooseFiles" : "deleting", pending: true });
  await service.perform({ type: "removeProject", localFiles });
  expect(perform).toHaveBeenCalledExactlyOnceWith("root", { type: localFiles === "keep" ? "removeProjectKeepLocal" : "removeProjectDeleteManaged" });
  release({ status: "removed", localFiles: "kept" });
  await removing;
  expect((await service.getSnapshot()).phase).toBe(localFiles === "keep" ? "keptFiles" : "deletedManagedFiles");
  await service.perform({ type: "removeProject", localFiles });
  expect(perform).toHaveBeenCalledOnce();
});

it.each(["response", "throw"])("safe failure (%s) enters failure and clears pending", async (failure) => {
  const { service, perform, events } = fixture();
  if (failure === "throw") perform.mockRejectedValue(new Error("private backend error"));
  else perform.mockResolvedValue({ status: "failed" } as never);
  await service.perform({ type: "continue" });
  await service.perform({ type: "removeProject", localFiles: "deleteManaged" });
  expect(events.map((snapshot) => snapshot.phase)).toEqual(["chooseFiles", "deleting", "failure"]);
  expect(await service.getSnapshot()).toMatchObject({ phase: "failure", pending: false });
});

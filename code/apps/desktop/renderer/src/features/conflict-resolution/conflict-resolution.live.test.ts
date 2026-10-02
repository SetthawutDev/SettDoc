import { expect, it, vi } from "vitest";
import { createConflictResolutionLiveService } from "./conflict-resolution.live";

const conflict: DocNestDesktopConflict = {
  descriptor: "opaque-evidence", projectName: "Real Project", fileName: "index.md", localPath: "/mirror/Project/index.md",
};
function setup() {
  const api: DocNestDesktopConflictsApi = {
    getSnapshot: vi.fn(async () => ({ status: "ready" as const, conflict })),
    perform: vi.fn(async () => ({ status: "completed" as const })),
  };
  const close = vi.fn();
  const service = createConflictResolutionLiveService("root", api, close);
  const listener = vi.fn();
  service.subscribe(listener);
  return { api, service, listener, close };
}

it("projects real display data without decision evidence", async () => {
  const { service } = setup();
  expect(await service.getSnapshot()).toEqual({ projectName: conflict.projectName, fileName: conflict.fileName, localPath: conflict.localPath, phase: "unresolved" });
});

it.each([
  ["keepLocal", "keep_local", "keepingLocal"],
  ["replaceWithLatest", "replace_latest", "replacing"],
] as const)("%s publishes pending state and guards duplicate actions", async (type, action, phase) => {
  const { service, api, listener, close } = setup();
  let release!: (value: { status: "completed" }) => void;
  vi.mocked(api.perform).mockReturnValue(new Promise((resolve) => { release = resolve; }));
  await service.getSnapshot();
  const pending = service.perform({ type });
  expect(listener).toHaveBeenLastCalledWith({ type: "snapshotChanged", snapshot: expect.objectContaining({ phase }) });
  await service.perform({ type });
  await service.perform({ type: "later" });
  expect(api.perform).toHaveBeenCalledOnce();
  expect(api.perform).toHaveBeenCalledWith({ projectKey: "root", descriptor: conflict.descriptor, action });
  release({ status: "completed" as const });
  await pending;
  expect(close).toHaveBeenCalledOnce();
  await service.perform({ type });
  expect(api.perform).toHaveBeenCalledOnce();
});

it("replacement failure stays open and Retry uses the same evidence safely", async () => {
  const { service, api, close, listener } = setup();
  vi.mocked(api.perform).mockResolvedValueOnce({ status: "unavailable" });
  await service.getSnapshot();
  await service.perform({ type: "replaceWithLatest" });
  expect(listener).toHaveBeenLastCalledWith({ type: "snapshotChanged", snapshot: expect.objectContaining({ phase: "replacementUnavailable" }) });
  expect(close).not.toHaveBeenCalled();
  await service.perform({ type: "retryReplacement" });
  expect(api.perform).toHaveBeenCalledTimes(2);
  expect(api.perform).toHaveBeenLastCalledWith({ projectKey: "root", descriptor: conflict.descriptor, action: "replace_latest" });
  expect(close).toHaveBeenCalledOnce();
});

it("stale decisions refresh the displayed conflict and require a new user action", async () => {
  const { service, api, listener, close } = setup();
  await service.getSnapshot();
  vi.mocked(api.perform).mockResolvedValueOnce({ status: "stale" });
  vi.mocked(api.getSnapshot).mockResolvedValueOnce({ status: "ready", conflict: { ...conflict, descriptor: "new-evidence", fileName: "New.md" } });
  await service.perform({ type: "replaceWithLatest" });
  expect(api.perform).toHaveBeenCalledOnce();
  expect(close).not.toHaveBeenCalled();
  expect(listener).toHaveBeenLastCalledWith({ type: "snapshotChanged", snapshot: expect.objectContaining({ fileName: "New.md", phase: "unresolved" }) });
  await service.perform({ type: "keepLocal" });
  expect(api.perform).toHaveBeenLastCalledWith({ projectKey: "root", descriptor: "new-evidence", action: "keep_local" });
});

it("Later invokes only deferral and closes", async () => {
  const { service, api, close } = setup();
  await service.getSnapshot();
  await service.perform({ type: "later" });
  expect(api.perform).toHaveBeenCalledExactlyOnceWith({ projectKey: "root", descriptor: conflict.descriptor, action: "later" });
  expect(close).toHaveBeenCalledOnce();
});

it("missing conflict closes without issuing a resolution", async () => {
  const { service, api, close } = setup();
  vi.mocked(api.getSnapshot).mockResolvedValue({ status: "ready", conflict: null });
  expect(await service.getSnapshot()).toBeNull();
  expect(close).toHaveBeenCalledOnce();
  expect(api.perform).not.toHaveBeenCalled();
});

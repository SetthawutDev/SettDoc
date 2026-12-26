/*
 * Purpose: Checks detailed progress.live behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by Vitest using apps/desktop/renderer/vitest.config.ts.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDetailedProgressLiveService, mapDetailedProgressSnapshot } from "./detailed-progress.live";

const project: DocNestDesktopProjectDetailsSnapshot = {
  projectKey: "root", title: "Real Project", notionRootUrl: "https://www.notion.so/root",
  tree: [], localPath: "/fake/root", paused: false, connection: "connected",
  background: "running", storage: "available",
};
const active: DocNestDesktopSyncSnapshot = {
  projectKey: "root", activity: "syncing", activeMode: "full",
  startedAt: "2026-10-01T00:00:00Z", latestRun: null,
  progress: { completed: 17, total: 42, stage: "Synchronizing pages…" },
};

function harness(initial = active) {
  let sync = initial;
  const api = { getSnapshot: vi.fn(async () => project), perform: vi.fn(async () => project) };
  const syncApi = { getSnapshot: vi.fn(async () => sync), perform: vi.fn(async (_command: DocNestDesktopSyncCommand) => sync) };
  return { service: createDetailedProgressLiveService("root", api, syncApi), syncApi, setSync(value: DocNestDesktopSyncSnapshot) { sync = value; } };
}

afterEach(() => vi.useRealTimers());

describe("Detailed Progress live service", () => {
  it("maps real active progress, mode, project identity and elapsed time", () => {
    expect(mapDetailedProgressSnapshot(project, active, Date.parse("2026-10-01T00:00:31Z"))).toMatchObject({
      projectName: "Real Project", activity: "syncing", elapsedTime: "00:31",
      cancelable: true, progress: { kind: "determinate", completed: 17, total: 42, stage: "Synchronizing pages…" },
    });
    expect(mapDetailedProgressSnapshot(project, { ...active, activeMode: "refresh_hierarchy" }, Date.parse("2026-10-01T01:03:27Z")))
      .toMatchObject({ elapsedTime: "01:03:27" });
  });

  it("maps completed failure, retry metadata and frozen elapsed time", () => {
    const sync: DocNestDesktopSyncSnapshot = {
      ...active, activity: "idle", activeMode: null, progress: null, startedAt: null,
      latestRun: { mode: "refresh_hierarchy", startedAt: active.startedAt!, completedAt: "2026-10-01T00:02:14Z",
        outcome: "failed", counts: { successful: 17, skipped: 0, failed: 1 }, retryAvailable: true },
    };
    expect(mapDetailedProgressSnapshot(project, sync, Date.parse("2026-10-02T00:00:00Z"))).toMatchObject({
      activity: "idle", elapsedTime: "02:14", cancelable: false,
      progress: undefined, latestRun: { outcome: "failed", retryAvailable: true },
    });
  });

  it.each(["cancelRun", "retryRun"] as const)("routes %s through existing sync IPC and suppresses duplicates", async (type) => {
    const h = harness();
    await h.service.getSnapshot();
    let resolve!: (value: DocNestDesktopSyncSnapshot) => void;
    h.syncApi.perform.mockImplementation(() => new Promise((done) => { resolve = done; }));
    const listener = vi.fn();
    const unsubscribe = h.service.subscribe(listener);
    const pending = h.service.perform({ type });
    await h.service.perform({ type });
    expect(h.syncApi.perform).toHaveBeenCalledOnce();
    expect(h.syncApi.perform).toHaveBeenCalledWith({ type: type === "cancelRun" ? "cancelProject" : "retryProject", projectKey: "root" });
    expect(listener.mock.calls[0][0].snapshot).toMatchObject({
      activity: type === "cancelRun" ? "canceling" : "syncing", cancelable: type !== "cancelRun",
    });
    h.setSync({ ...active, activity: "idle", activeMode: null, progress: null });
    resolve(active);
    await pending;
    expect(listener.mock.calls.at(-1)![0].snapshot.activity).toBe("idle");
    unsubscribe();
  });

  it("refreshes real counts and elapsed time while active and keeps watching for the next run", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-01T00:00:31Z"));
    const h = harness();
    const listener = vi.fn();
    const unsubscribe = h.service.subscribe(listener);
    await h.service.getSnapshot();
    h.setSync({ ...active, progress: { completed: 18, total: 42, stage: "Synchronizing pages…" } });
    await vi.advanceTimersByTimeAsync(1000);
    expect(listener.mock.calls.at(-1)![0].snapshot).toMatchObject({
      elapsedTime: "00:32", progress: { completed: 18, total: 42 },
    });
    h.setSync({ ...active, activity: "idle", activeMode: null, progress: null });
    await vi.advanceTimersByTimeAsync(1000);
    expect(vi.getTimerCount()).toBe(1);
    unsubscribe();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("unsubscription clears the active refresh timer without canceling", async () => {
    vi.useFakeTimers();
    const h = harness();
    const unsubscribe = h.service.subscribe(vi.fn());
    await h.service.getSnapshot();
    expect(vi.getTimerCount()).toBe(1);
    unsubscribe();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(5000);
    expect(h.syncApi.getSnapshot).toHaveBeenCalledOnce();
    expect(h.syncApi.perform).not.toHaveBeenCalled();
  });
});

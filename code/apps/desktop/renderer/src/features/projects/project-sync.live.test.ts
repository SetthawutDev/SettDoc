import { describe, expect, it } from "vitest";
import {
  mapDesktopProjectSyncSnapshot,
  resolveLiveProjectCondition,
} from "./project-sync.live";

const idleSnapshot: DocNestDesktopSyncSnapshot = {
  projectKey: "project-1",
  activity: "idle",
  latestRun: null,
};

describe("project sync live mapping", () => {
  it("maps idle and syncing activity", () => {
    expect(mapDesktopProjectSyncSnapshot(idleSnapshot)).toEqual({
      activity: "idle",
      latestRun: undefined,
      hasConflict: false,
      progress: undefined,
    });
    expect(mapDesktopProjectSyncSnapshot({
      ...idleSnapshot,
      activity: "syncing",
    })).toEqual({
      activity: "syncing",
      latestRun: undefined,
      hasConflict: false,
      progress: {
        kind: "indeterminate",
        stage: "Synchronizing…",
      },
    });
  });

  it("maps latest run data without retry metadata", () => {
    const mapped = mapDesktopProjectSyncSnapshot({
      ...idleSnapshot,
      latestRun: {
        outcome: "partialSuccess",
        completedAt: "2026-10-02T12:00:00.000Z",
        counts: { successful: 3, skipped: 2, failed: 1 },
        hasConflict: false,
        retryAvailable: true,
      },
    });

    expect(mapped.latestRun).toEqual({
      outcome: "partialSuccess",
      when: "2026-10-02T12:00:00.000Z",
      counts: { successful: 3, skipped: 2, failed: 1 },
    });
    expect(mapped.latestRun).not.toHaveProperty("retryAvailable");
  });

  it("maps conflict state from the latest run", () => {
    expect(mapDesktopProjectSyncSnapshot({
      ...idleSnapshot,
      latestRun: {
        outcome: "failed",
        completedAt: "2026-10-02T12:00:00.000Z",
        counts: { successful: 0, skipped: 0, failed: 1 },
        hasConflict: true,
        retryAvailable: true,
      },
    }).hasConflict).toBe(true);
  });

  it.each([
    [
      { storage: "unavailable", connection: "disconnected", background: "paused", paused: true, hasConflict: true },
      "storageUnavailable",
    ],
    [
      { storage: "available", connection: "disconnected", background: "paused", paused: true, hasConflict: true },
      "offline",
    ],
    [
      { storage: "available", connection: "connected", background: "paused", paused: true, hasConflict: true },
      "conflict",
    ],
    [
      { storage: "available", connection: "connected", background: "paused", paused: true, hasConflict: false },
      "pausedGlobally",
    ],
    [
      { storage: "available", connection: "connected", background: "running", paused: true, hasConflict: false },
      "pausedProject",
    ],
    [
      { storage: "available", connection: "connected", background: "running", paused: false, hasConflict: false },
      "normal",
    ],
  ] as const)("resolves condition precedence for %o", (input, expected) => {
    expect(resolveLiveProjectCondition(input)).toBe(expected);
  });
});

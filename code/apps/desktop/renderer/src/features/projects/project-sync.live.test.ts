import { describe, expect, it } from "vitest";
import {
  mapDesktopProjectSyncSnapshot,
  resolveLiveProjectCondition,
} from "./project-sync.live";

const idleSnapshot: DocNestDesktopSyncSnapshot = {
  projectKey: "project-1",
  activity: "idle",
  activeMode: null,
  latestRun: null,
};

describe("project sync live mapping", () => {
  it("maps real page progress directly, including terminal failures in completed work", () => {
    expect(mapDesktopProjectSyncSnapshot({
      ...idleSnapshot, activity: "syncing", activeMode: "full",
      progress: { completed: 17, total: 42, stage: "Synchronizing pages…" },
    }).progress).toEqual({ kind: "determinate", completed: 17, total: 42, stage: "Synchronizing pages…" });
    expect(mapDesktopProjectSyncSnapshot({
      ...idleSnapshot, activity: "canceling", activeMode: "full",
      progress: { completed: 17, total: 42, stage: "Canceling…" },
    }).progress).toEqual({ kind: "determinate", completed: 17, total: 42, stage: "Canceling…" });
  });
  it("maps idle and syncing activity", () => {
    expect(mapDesktopProjectSyncSnapshot(idleSnapshot)).toEqual({
      activity: "idle",
      activeMode: null,
      cancelable: false,
      latestRun: undefined,
      hasConflict: false,
      progress: undefined,
    });
    expect(mapDesktopProjectSyncSnapshot({
      ...idleSnapshot,
      activity: "syncing",
      activeMode: "incremental",
    })).toEqual({
      activity: "syncing",
      activeMode: "incremental",
      cancelable: true,
      latestRun: undefined,
      hasConflict: false,
      progress: {
        kind: "indeterminate",
        stage: "Discovering pages…",
      },
    });
  });

  it("preserves latest run retry metadata", () => {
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
      retryAvailable: true,
    });
    expect(mapped.latestRun?.retryAvailable).toBe(true);
  });

  it("keeps historical conflict counts separate from current conflict state", () => {
    expect(mapDesktopProjectSyncSnapshot({
      ...idleSnapshot,
      latestRun: {
        outcome: "failed",
        completedAt: "2026-10-02T12:00:00.000Z",
        counts: { successful: 0, skipped: 0, failed: 1 },
        hasConflict: true,
        retryAvailable: true,
      },
    }).hasConflict).toBe(false);
    expect(mapDesktopProjectSyncSnapshot(idleSnapshot, true).hasConflict).toBe(true);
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

 it("maps canceling with its active mode and disables Cancel", () => {
   expect(mapDesktopProjectSyncSnapshot({
     ...idleSnapshot,
     activity: "canceling",
     activeMode: "refresh_hierarchy",
   })).toEqual({
     activity: "canceling",
     activeMode: "refresh_hierarchy",
     cancelable: false,
     latestRun: undefined,
     hasConflict: false,
     progress: { kind: "indeterminate", stage: "Canceling…" },
   });
 });

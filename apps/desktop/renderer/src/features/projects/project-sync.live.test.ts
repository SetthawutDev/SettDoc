/*
 * Purpose: Checks project sync.live behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by Vitest using apps/desktop/renderer/vitest.config.ts.
 */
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


  it.each([
    [
      { storage: "unavailable", connection: "disconnected", background: "paused", paused: true },
      "storageUnavailable",
    ],
    [
      { storage: "available", connection: "disconnected", background: "paused", paused: true },
      "offline",
    ],
    [
      { storage: "available", connection: "connected", background: "paused", paused: true },
      "pausedGlobally",
    ],
    [
      { storage: "available", connection: "connected", background: "paused", paused: true },
      "pausedGlobally",
    ],
    [
      { storage: "available", connection: "connected", background: "running", paused: true },
      "pausedProject",
    ],
    [
      { storage: "available", connection: "connected", background: "running", paused: false },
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

     progress: { kind: "indeterminate", stage: "Canceling…" },
   });
 });

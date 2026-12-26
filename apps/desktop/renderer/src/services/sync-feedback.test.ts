/*
 * Purpose: Checks sync feedback behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by Vitest using apps/desktop/renderer/vitest.config.ts.
 */
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { hasRecoveredSync, observeSyncCompletion, syncFeedbackAttempt, type SyncFeedbackProject } from "./sync-feedback";

const time = Date.parse("2026-10-30T00:00:00Z");
const iso = (offset: number) => new Date(time + offset).toISOString();
function project(key = "a"): SyncFeedbackProject {
  return { projectKey: key, activity: "idle", condition: "normal", latestRun: { outcome: "failed", startedAt: iso(-2000), when: iso(-1000),
    mode: "full", counts: { successful: 0, skipped: 0, failed: 1 } } };
}
function success(key = "a"): SyncFeedbackProject {
  return { ...project(key), latestRun: { outcome: "success", startedAt: iso(100), when: iso(200), mode: "full", counts: { successful: 2, skipped: 0, failed: 0 } } };
}
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(time); });
afterEach(() => vi.useRealTimers());

it("requires new, valid timing for the same project and successful completion without unresolved issues", () => {
  const attempt = syncFeedbackAttempt([project()])!;
  vi.setSystemTime(time + 300);
  expect(hasRecoveredSync(attempt, [success()])).toBe(true);
  expect(hasRecoveredSync(attempt, [success("b")])).toBe(false);
  expect(hasRecoveredSync(attempt, [project()])).toBe(false);
  expect(hasRecoveredSync(attempt, [])).toBe(false);
});

it.each([
  { startedAt: undefined }, { startedAt: "invalid" }, { when: "invalid" },
  { startedAt: iso(-100), when: iso(200) }, { startedAt: iso(0), when: iso(0) },
  { startedAt: iso(200), when: iso(100) }, { startedAt: iso(500), when: iso(600) },
])("ambiguous or invalid run timing %o cannot dismiss an error", timestamps => {
  const attempt = syncFeedbackAttempt([project()])!; vi.setSystemTime(time + 300);
  const current = success(); current.latestRun = { ...current.latestRun!, ...timestamps };
  expect(hasRecoveredSync(attempt, [current])).toBe(false);
});

it.each(["failed", "partialSuccess", "canceled"] as const)("%s is not successful recovery", outcome => {
  const attempt = syncFeedbackAttempt([project()])!; vi.setSystemTime(time + 300);
  const current = success(); current.latestRun!.outcome = outcome;
  expect(hasRecoveredSync(attempt, [current])).toBe(false);
});

it("retains errors for pending maintenance, current unavailability, active work, or inconsistent success diagnostics", () => {
  const attempt = syncFeedbackAttempt([project()])!; vi.setSystemTime(time + 300);
  for (const current of [
    { ...success(), activity: "syncing" as const }, { ...success(), condition: "offline" as const },
    { ...success(), condition: "storageUnavailable" as const },
    { ...success(), maintenance: { status: "pending" as const, pendingCount: 1, issues: [] } },
    { ...success(), latestRun: { ...success().latestRun!, issueCount: 1 } },
    { ...success(), latestRun: { ...success().latestRun!, issues: [{ kind: "cleanup" as const }] } },
    { ...success(), latestRun: { ...success().latestRun!, counts: { successful: 2, skipped: 0, failed: 1 } } },
  ]) expect(hasRecoveredSync(attempt, [current])).toBe(false);
});

it("scheduling pause is not itself a failure but cannot count as run success", () => {
  const attempt = syncFeedbackAttempt([project()])!; vi.setSystemTime(time + 300);
  expect(hasRecoveredSync(attempt, [{ ...project(), condition: "pausedGlobally" }])).toBe(false);
  expect(hasRecoveredSync(attempt, [{ ...success(), condition: "pausedGlobally" }])).toBe(true);
});

it("a weaker run cannot prove recovery of an explicitly requested Full Sync", () => {
  const attempt = syncFeedbackAttempt([project()], "full")!; vi.setSystemTime(time + 300);
  const current = success(); current.latestRun!.mode = "incremental";
  expect(hasRecoveredSync(attempt, [current])).toBe(false);
  current.latestRun!.mode = "full";
  expect(hasRecoveredSync(attempt, [current])).toBe(true);
});

it("Sync All needs sufficient recovery evidence for every originally targeted project", () => {
  const attempt = syncFeedbackAttempt([project("a"), project("b")])!; vi.setSystemTime(time + 300);
  expect(hasRecoveredSync(attempt, [project("a"), success("b")])).toBe(false);
  expect(hasRecoveredSync(attempt, [success("a"), project("b")])).toBe(false);
  expect(hasRecoveredSync(attempt, [success("a"), success("b")])).toBe(true);
});

it("a run completed before a request failed needs the actual command acknowledgement, not a snapshot alone", () => {
  const attempt = { ...syncFeedbackAttempt([project()])!, failedAt: time + 300 };
  vi.setSystemTime(time + 500);
  expect(hasRecoveredSync(attempt, [success()])).toBe(false);
  attempt.acceptedRuns!.push({ projectKey: "a", startedAt: iso(100), completedAt: iso(200) });
  expect(hasRecoveredSync(attempt, [success()])).toBe(true);
});

it("operational rejection is not cleared by an automatic run without the matching manual acknowledgement", () => {
  const attempt = { ...syncFeedbackAttempt([project()])!, allowAutomatic: false };
  vi.setSystemTime(time + 300);
  expect(hasRecoveredSync(attempt, [success()])).toBe(false);
  attempt.acceptedRuns!.push({ projectKey: "a", startedAt: iso(100), completedAt: iso(200) });
  expect(hasRecoveredSync(attempt, [success()])).toBe(true);
});

it("equal millisecond timing is insufficient for an unacknowledged failure", () => {
  const attempt = { ...syncFeedbackAttempt([project()])!, failedAt: time + 100 };
  vi.setSystemTime(time + 300);
  expect(hasRecoveredSync(attempt, [success()])).toBe(false);
});

it("reply observation emits only clean authoritative run identities and cannot disrupt execution", () => {
  const observer = vi.fn();
  const reply: DocNestDesktopSyncSnapshot = { projectKey: "a", activity: "idle", activeMode: null, latestRun: {
    outcome: "success", startedAt: iso(100), completedAt: iso(200), counts: { successful: 2, skipped: 0, failed: 0 }, retryAvailable: false } };
  observeSyncCompletion({ rejection: { kind: "unknown", code: "STORAGE_BUSY" } }, observer);
  observeSyncCompletion({ ...reply, maintenance: { status: "pending", pendingCount: 1, issues: [] } }, observer);
  observeSyncCompletion({ ...reply, latestRun: { ...reply.latestRun!, outcome: "failed" } }, observer);
  expect(observer).not.toHaveBeenCalled();
  observeSyncCompletion(reply, observer);
  expect(observer).toHaveBeenCalledExactlyOnceWith({ projectKey: "a", startedAt: iso(100), completedAt: iso(200) });
  expect(() => observeSyncCompletion(reply, () => { throw new Error("observer failure"); })).not.toThrow();
});

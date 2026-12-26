/*
 * Purpose: Checks rel04 feedback behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by Vitest using apps/desktop/renderer/vitest.config.ts.
 */
import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { renderWithFoundation } from "../test/render";
import { DashboardController } from "../features/dashboard/DashboardController";
import { createDashboardLiveService } from "../features/dashboard/dashboard.live";
import { ProjectDetailsController } from "../features/project-details/ProjectDetailsController";
import { createProjectDetailsLiveService } from "../features/project-details/project-details.live";
import { DetailedProgressController } from "../features/detailed-progress/DetailedProgressController";
import { createDetailedProgressLiveService } from "../features/detailed-progress/detailed-progress.live";
import { DocNestApp } from "./DocNestApp";

type Surface = "dashboard" | "details" | "progress";
const surfaces: Surface[] = ["dashboard", "details", "progress"];
const iso = (offset = 0) => new Date(Date.now() + offset).toISOString();
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function terminal(key: string, outcome: "failed" | "success", start = iso(-2000), end = iso(-1000)): DocNestDesktopSyncSnapshot {
  return { projectKey: key, activity: "idle", activeMode: null, latestRun: { outcome, startedAt: start, completedAt: end, mode: "full",
    counts: { successful: outcome === "success" ? 2 : 0, skipped: 0, failed: outcome === "success" ? 0 : 1 },
    issues: outcome === "success" ? [] : [{ kind: "unknown", code: "network_failure" }], issueCount: outcome === "success" ? 0 : 1,
    retryAvailable: outcome !== "success" } };
}
function harness(surface: Surface) {
  const controls = { readsToFail: 0 };
  const sync = new Map(["a", "b"].map(key => [key, terminal(key, "failed")]));
  const project = (key: string): DocNestDesktopProjectDetailsSnapshot => ({ projectKey: key, title: key.toUpperCase(), notionRootUrl: `https://notion.so/${key}`,
    localPath: `/synthetic/${key}`, paused: false, background: "running", storage: "available", connection: "connected", tree: [] });
  const read = () => { if (controls.readsToFail > 0) { controls.readsToFail--; throw new Error("PRIVATE snapshot failure"); } };
  const api = { getSnapshot: vi.fn(async (key: string) => { read(); return project(key); }), perform: vi.fn(async () => project("a")) };
  const dashboard = { getSnapshot: vi.fn(async (): Promise<DocNestDesktopDashboardSnapshot> => { read(); return {
    connection: "connected", storage: "available", background: "running", projects: ["a", "b"].map(key => ({ ...project(key) })) }; }),
    perform: vi.fn(async (_command: DocNestDesktopDashboardCommand): Promise<DocNestDesktopDashboardSnapshot> => ({
      connection: "connected", storage: "available", background: "running", projects: ["a", "b"].map(key => ({ ...project(key) })) })) };
  const gate = deferred<DocNestDesktopSyncCommandResult>();
  const syncApi = { getSnapshot: vi.fn(async (key: string) => sync.get(key)!), perform: vi.fn((_command: DocNestDesktopSyncCommand) => gate.promise) };
  const service = surface === "dashboard" ? createDashboardLiveService(dashboard, syncApi)
    : surface === "details" ? createProjectDetailsLiveService("a", api, syncApi) : createDetailedProgressLiveService("a", api, syncApi);
  const view = () => surface === "dashboard" ? <DashboardController service={service as ReturnType<typeof createDashboardLiveService>} />
    : surface === "details" ? <ProjectDetailsController service={service as ReturnType<typeof createProjectDetailsLiveService>} onBack={vi.fn()} />
    : <DetailedProgressController service={service as ReturnType<typeof createDetailedProgressLiveService>} onClose={vi.fn()} />;
  return { controls, sync, api, dashboard, syncApi, service, gate, view };
}
async function flush() { await act(async () => {}); }
async function advance(ms = 1000) { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); }
function feedback() { return document.querySelector(".dn-action-feedback")!; }
function retry(surface: Surface) {
  const scope = surface === "dashboard" ? within(screen.getByRole("button", { name: "A" }).closest(".dn-dashboard-card") as HTMLElement) : screen;
  return scope.getByRole("button", { name: "Retry" });
}
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date("2026-10-30T00:00:00Z")); });
afterEach(() => { vi.useRealTimers(); delete window.docnest; });

it.each(surfaces)("A: %s reconciles a failed post-command read with the same project's newer successful run", async surface => {
  const h = harness(surface); renderWithFoundation(h.view()); await advance(450); await flush();
  const historical = structuredClone(h.sync.get("a"));
  fireEvent.click(retry(surface));
  expect(feedback()).toHaveAttribute("data-announcement-only", "true");
  const start = iso(); await advance(100);
  const success = terminal("a", "success", start, iso()); h.sync.set("a", success); h.controls.readsToFail = 1;
  await act(async () => { h.gate.resolve(success); });
  await advance();
  expect(screen.getAllByLabelText("Synchronization status: Synced")).toHaveLength(1);
  expect(feedback()).toBeEmptyDOMElement();
  expect(historical?.latestRun?.outcome).toBe("failed");
  expect(historical?.latestRun?.issues?.[0].code).toBe("network_failure");
});

it.each(surfaces)("B: %s clears an action failure only after a later successful automatic run", async surface => {
  const h = harness(surface); renderWithFoundation(h.view()); await advance(450); await flush();
  fireEvent.click(retry(surface));
  await act(async () => { h.gate.reject(new Error("PRIVATE IPC failure")); });
  expect(feedback()).toHaveAttribute("role", "alert");
  expect(feedback()).not.toHaveTextContent("PRIVATE");
  await advance();
  const start = iso(); await advance(100);
  h.sync.set("a", terminal("a", "success", start, iso()));
  await advance();
  expect(feedback()).toBeEmptyDOMElement();
});

it("C: another project's successful run cannot clear an unresolved A error", async () => {
  const h = harness("dashboard"); renderWithFoundation(h.view()); await advance(450); await flush();
  fireEvent.click(retry("dashboard"));
  await act(async () => { h.gate.reject(new Error("PRIVATE")); });
  const error = feedback().textContent;
  const start = iso(); await advance(100); h.sync.set("b", terminal("b", "success", start, iso())); await advance();
  expect(feedback().textContent).toBe(error);
  expect(screen.getByRole("button", { name: "A" }).closest(".dn-dashboard-card")).toHaveTextContent("Restore your internet connection");
});

it("D: an older sync failure cannot replace a newer Copy Path error", async () => {
  const h = harness("dashboard"); h.dashboard.perform.mockRejectedValueOnce(new Error("PRIVATE copy"));
  renderWithFoundation(h.view()); await advance(450); await flush();
  fireEvent.click(retry("dashboard"));
  const card = within(screen.getByRole("button", { name: "A" }).closest(".dn-dashboard-card") as HTMLElement);
  fireEvent.click(card.getByRole("button", { name: "Copy Path" })); await flush();
  expect(feedback()).toHaveTextContent("Copy path could not be completed");
  await act(async () => { h.gate.reject(new Error("PRIVATE old sync")); });
  expect(feedback()).toHaveTextContent("Copy path could not be completed");
});

it("D: successful sync evidence does not resolve an unrelated Copy Path error", async () => {
  const h = harness("dashboard"); h.dashboard.perform.mockRejectedValueOnce(new Error("PRIVATE copy"));
  renderWithFoundation(h.view()); await advance(450); await flush(); fireEvent.click(retry("dashboard"));
  const card = within(screen.getByRole("button", { name: "A" }).closest(".dn-dashboard-card") as HTMLElement);
  fireEvent.click(card.getByRole("button", { name: "Copy Path" })); await flush();
  const start = iso(); await advance(100); const success = terminal("a", "success", start, iso()); h.sync.set("a", success);
  await act(async () => { h.gate.resolve(success); }); await advance();
  expect(feedback()).toHaveTextContent("Copy path could not be completed");
});

it("an older successful historical run is not proof that a new command recovered", async () => {
  const h = harness("dashboard"); h.sync.set("a", terminal("a", "success")); renderWithFoundation(h.view()); await advance(450); await flush();
  const card = within(screen.getByRole("button", { name: "A" }).closest(".dn-dashboard-card") as HTMLElement);
  fireEvent.click(card.getByRole("button", { name: "Sync" }));
  await act(async () => { h.gate.reject(new Error("PRIVATE")); });
  const error = feedback().textContent; await advance(5000);
  expect(feedback().textContent).toBe(error);
  expect(feedback()).toHaveAttribute("role", "alert");
});

it("successful page work with current maintenance attention does not prove full recovery", async () => {
  const h = harness("dashboard"); renderWithFoundation(h.view()); await advance(450); await flush(); fireEvent.click(retry("dashboard"));
  await act(async () => { h.gate.reject(new Error("PRIVATE")); });
  const start = iso(); await advance(100);
  h.sync.set("a", { ...terminal("a", "success", start, iso()), maintenance: { status: "pending", pendingCount: 1,
    issues: [{ kind: "cleanup", scope: "maintenance" }] } }); await advance();
  expect(feedback()).toHaveAttribute("role", "alert");
  expect(screen.getByText("Maintenance pending")).toBeVisible();
});

it.each(surfaces)("%s reconciles a failed request followed by a successful manual retry", async surface => {
  const h = harness(surface); renderWithFoundation(h.view()); await advance(450); await flush(); fireEvent.click(retry(surface));
  await act(async () => { h.gate.reject(new Error("PRIVATE")); });
  expect(feedback()).toHaveAttribute("role", "alert");
  const second = deferred<DocNestDesktopSyncCommandResult>(); h.syncApi.perform.mockImplementationOnce(() => second.promise);
  fireEvent.click(retry(surface));
  expect(feedback()).toHaveAttribute("data-announcement-only", "true");
  const start = iso(); await advance(100); const success = terminal("a", "success", start, iso()); h.sync.set("a", success);
  await act(async () => { second.resolve(success); }); await advance();
  expect(feedback()).toBeEmptyDOMElement();
});

it("a resolved retry promise without a new successful run does not dismiss its earlier unresolved error", async () => {
  const h = harness("dashboard"); renderWithFoundation(h.view()); await advance(450); await flush(); fireEvent.click(retry("dashboard"));
  await act(async () => { h.gate.reject(new Error("PRIVATE")); });
  const error = feedback().textContent;
  h.syncApi.perform.mockResolvedValueOnce(h.sync.get("a")!);
  fireEvent.click(retry("dashboard")); await flush(); await advance();
  expect(feedback().textContent).toBe(error);
});

it("navigation and remount retain an unresolved error until a newer authoritative run proves recovery", async () => {
  const h = harness("dashboard");
  window.docnest = { dashboard: h.dashboard, sync: h.syncApi, projectDetails: h.api } as unknown as NonNullable<Window["docnest"]>;
  renderWithFoundation(<DocNestApp />); await advance(450); await flush(); fireEvent.click(retry("dashboard"));
  await act(async () => { h.gate.reject(new Error("PRIVATE")); });
  const error = feedback().textContent;
  fireEvent.click(screen.getByRole("button", { name: "Settings" })); await flush();
  fireEvent.click(screen.getByRole("button", { name: "← Back" })); await advance(450); await flush();
  expect(feedback().textContent).toBe(error);
  fireEvent.click(screen.getByRole("button", { name: "Settings" })); await flush();
  await advance(1);
  const start = iso(); await advance(100); h.sync.set("a", terminal("a", "success", start, iso()));
  fireEvent.click(screen.getByRole("button", { name: "← Back" })); await advance(450); await flush();
  expect(feedback()).toBeEmptyDOMElement();
});

it("Project Details retains A's error across navigation without attributing it to B", async () => {
  const h = harness("dashboard");
  window.docnest = { dashboard: h.dashboard, sync: h.syncApi, projectDetails: h.api } as unknown as NonNullable<Window["docnest"]>;
  renderWithFoundation(<DocNestApp />); await advance(450); await flush();
  const details = async (key: string) => {
    const card = within(screen.getByRole("button", { name: key.toUpperCase() }).closest(".dn-dashboard-card") as HTMLElement);
    fireEvent.click(card.getByRole("button", { name: "View Details" })); await flush(); await flush();
  };
  await details("a"); fireEvent.click(retry("details"));
  await act(async () => { h.gate.reject(new Error("PRIVATE")); });
  const error = feedback().textContent;
  fireEvent.click(screen.getByRole("button", { name: "← Back" })); await advance(450); await flush();
  const start = iso(); await advance(100); h.sync.set("b", terminal("b", "success", start, iso()));
  await details("b"); expect(feedback()).toBeEmptyDOMElement();
  fireEvent.click(screen.getByRole("button", { name: "← Back" })); await advance(450); await flush();
  await details("a"); expect(feedback().textContent).toBe(error);
});

it("normal logical sync failure remains in SyncIssues and a newer successful run replaces only the latest presentation", async () => {
  const h = harness("dashboard"); const previous = structuredClone(h.sync.get("a"));
  renderWithFoundation(h.view()); await advance(450); await flush(); fireEvent.click(retry("dashboard"));
  await act(async () => { h.gate.resolve(h.sync.get("a")!); });
  expect(feedback()).toBeEmptyDOMElement();
  expect(screen.getByRole("button", { name: "A" }).closest(".dn-dashboard-card")).toHaveTextContent("Restore your internet connection");
  const start = iso(); await advance(100); h.sync.set("a", terminal("a", "success", start, iso())); await advance();
  expect(screen.getByRole("button", { name: "A" }).closest(".dn-dashboard-card")).not.toHaveTextContent("Restore your internet connection");
  expect(previous?.latestRun?.outcome).toBe("failed");
});

it("recovery retains REL-03 restriction guidance until a successful manual retry is proven", async () => {
  const h = harness("dashboard"); h.syncApi.perform.mockResolvedValueOnce({ rejection: { kind: "unknown", code: "STORAGE_BUSY" } });
  renderWithFoundation(h.view()); await advance(450); await flush(); fireEvent.click(retry("dashboard")); await flush();
  expect(feedback()).toHaveTextContent("Wait for that operation to finish");
  await advance(); expect(feedback()).toHaveTextContent("Wait for that operation to finish");
  const start = iso(); await advance(100); h.sync.set("a", terminal("a", "success", start, iso())); await advance();
  expect(feedback()).toHaveTextContent("Wait for that operation to finish");
  const next = deferred<DocNestDesktopSyncCommandResult>(); h.syncApi.perform.mockImplementationOnce(() => next.promise);
  const card = within(screen.getByRole("button", { name: "A" }).closest(".dn-dashboard-card") as HTMLElement);
  fireEvent.click(card.getByRole("button", { name: "Sync" }));
  const retryStart = iso(); await advance(100); const success = terminal("a", "success", retryStart, iso()); h.sync.set("a", success);
  await act(async () => { next.resolve(success); }); await advance();
  expect(feedback()).toBeEmptyDOMElement();
});

it("an unrelated success before an unacknowledged request fails is not recovery evidence for that failure", async () => {
  const h = harness("dashboard"); renderWithFoundation(h.view()); await advance(450); await flush(); fireEvent.click(retry("dashboard"));
  const start = iso(); await advance(100); h.sync.set("a", terminal("a", "success", start, iso())); await advance();
  await act(async () => { h.gate.reject(new Error("PRIVATE unacknowledged request")); });
  await advance();
  expect(feedback()).toHaveAttribute("role", "alert");
  expect(feedback()).toHaveTextContent("Retry sync could not be completed");
});

it("a command that joins an existing writer can use its actual successful reply to reconcile a failed follow-up read", async () => {
  const h = harness("dashboard"); renderWithFoundation(h.view()); await advance(450); await flush(); fireEvent.click(retry("dashboard"));
  await advance(100);
  const success = terminal("a", "success", iso(-200), iso()); h.sync.set("a", success); h.controls.readsToFail = 1;
  await act(async () => { h.gate.resolve(success); }); await advance();
  expect(feedback()).toBeEmptyDOMElement();
});

import { act, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithFoundation } from "../../test/render";
import { DocNestApp } from "../../app/DocNestApp";
import { DashboardController } from "./DashboardController";
import { dashboardMockSnapshot } from "./dashboard.mock";
import type { DashboardService, DashboardSnapshot } from "./dashboard.types";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function service(getSnapshot: DashboardService["getSnapshot"]): DashboardService {
  return { getSnapshot, perform: vi.fn(), subscribe: vi.fn(() => vi.fn()) };
}

function expectLoading() {
  const header = screen.getByText("Dashboard").closest("header")!;
  expect(within(header).getByText("DocNest")).toBeVisible();
  expect(within(header).getByText("Dashboard")).toBeVisible();
  expect(screen.getByRole("status")).toHaveTextContent("Loading projects…");
  expect(screen.getByRole("region", { name: "Projects" })).toHaveAttribute("aria-busy", "true");
  expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
  expect(screen.queryByText("Loading Dashboard…")).not.toBeInTheDocument();
}

afterEach(() => { delete window.docnest; vi.useRealTimers(); vi.restoreAllMocks(); });

describe("Dashboard loading shell", () => {
  it("retains the header with exactly two decorative three-section cards during initial loading", () => {
    const pending = deferred<DashboardSnapshot>();
    const { container } = renderWithFoundation(<DashboardController service={service(() => pending.promise)} />);
    expectLoading();
    const skeletons = container.querySelectorAll(".dn-dashboard-skeleton");
    expect(skeletons).toHaveLength(2);
    for (const skeleton of skeletons) {
      expect(skeleton.closest('[aria-hidden="true"]')).not.toBeNull();
      expect(skeleton.querySelector(".dn-dashboard-skeleton__header")).not.toBeNull();
      expect(skeleton.querySelector(".dn-dashboard-card__content")).not.toBeNull();
      expect(skeleton.querySelector(".dn-dashboard-card__footer")).not.toBeNull();
      expect(skeleton.querySelector("button")).toBeNull();
    }
    expect(within(screen.getByText("Dashboard").closest("header")!).queryByRole("button")).not.toBeInTheDocument();
    expect(screen.queryByText("Synced")).not.toBeInTheDocument();
    expect(screen.queryByText("Connected")).not.toBeInTheDocument();
  });

  it("keeps a fast load visible for 450 ms, then shows the latest real snapshot", async () => {
    vi.useFakeTimers();
    const pending = deferred<DashboardSnapshot>();
    const getSnapshot = vi.fn(() => pending.promise);
    const { container } = renderWithFoundation(<DashboardController service={service(getSnapshot)} />);
    expectLoading();
    await act(async () => pending.resolve(dashboardMockSnapshot));
    await act(async () => vi.advanceTimersByTime(449));
    expectLoading();
    await act(async () => vi.advanceTimersByTime(1));
    expect(screen.getByRole("heading", { name: "Core Engineering Handbook" })).toBeVisible();
    expect(screen.queryByText("Loading projects…")).not.toBeInTheDocument();
    expect(container.querySelector(".dn-dashboard-skeleton")).toBeNull();
    expect(screen.getByRole("main")).toHaveClass("dn-page-reveal");
    expect(screen.getByText("Dashboard").closest("header")!).not.toHaveClass("dn-page-reveal");
    expect(screen.getByRole("region", { name: "Projects" })).not.toHaveAttribute("aria-busy", "true");
    expect(getSnapshot).toHaveBeenCalledTimes(1);
  });


  it("adds no delay when the real load already takes longer than 450 ms", async () => {
    vi.useFakeTimers();
    const pending = deferred<DashboardSnapshot>();
    renderWithFoundation(<DashboardController service={service(() => pending.promise)} />);
    await act(async () => vi.advanceTimersByTime(700));
    expectLoading();
    await act(async () => pending.resolve(dashboardMockSnapshot));
    expect(screen.getByRole("heading", { name: "Core Engineering Handbook" })).toBeVisible();
    expect(screen.queryByText("Loading projects…")).not.toBeInTheDocument();
  });

  it("cancels the minimum-display timer when leaving Dashboard", () => {
    vi.useFakeTimers();
    const pending = deferred<DashboardSnapshot>();
    const { unmount } = renderWithFoundation(<DashboardController service={service(() => pending.promise)} />);
    expect(vi.getTimerCount()).toBe(1);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps the header on failure and retries the real service without exposing private errors", async () => {
    const first = deferred<DashboardSnapshot>();
    const second = deferred<DashboardSnapshot>();
    const getSnapshot = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const { container } = renderWithFoundation(<DashboardController service={service(getSnapshot)} />);
    await act(async () => first.reject(new Error("private filesystem path and stack")));
    expect(screen.getByRole("alert")).toHaveTextContent("Dashboard could not be loaded. Try again.");
    expect(within(screen.getByText("Dashboard").closest("header")!).getByText("Dashboard")).toBeVisible();
    expect(container).not.toHaveTextContent("private filesystem");
    expect(container.querySelector(".dn-dashboard-skeleton")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Try Again" }));
    expectLoading();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await act(async () => second.resolve({ ...dashboardMockSnapshot, projects: [] }));
    expect(await screen.findByRole("heading", { name: "No projects yet" })).toBeVisible();
    expect(getSnapshot).toHaveBeenCalledTimes(2);
  });

  it("shows the same loading shell on returning from Project Details, then displays fresh projects", async () => {
    const project: DocNestDesktopProjectDetailsSnapshot = {
      projectKey: "root", title: "Real Project", notionRootUrl: "https://www.notion.so/root", tree: [],
      localPath: "/synthetic/root", paused: false, connection: "connected", background: "running", storage: "available",
    };
    const snapshot: DocNestDesktopDashboardSnapshot = {
      connection: "connected", background: "running", storage: "available", projects: [project],
    };
    const returning = deferred<DocNestDesktopDashboardSnapshot>();
    const getSnapshot = vi.fn().mockResolvedValueOnce(snapshot).mockImplementation(() => returning.promise);
    window.docnest = {
      dashboard: { getSnapshot, perform: vi.fn() },
      projectDetails: { getSnapshot: vi.fn(async () => project), perform: vi.fn() },
      sync: { getSnapshot: vi.fn(async () => ({ projectKey: "root", activity: "idle", activeMode: null, latestRun: null })), perform: vi.fn() },
    } as unknown as NonNullable<Window["docnest"]>;
    const user = userEvent.setup();
    const { container } = renderWithFoundation(<DocNestApp />);
    await user.click(await screen.findByRole("button", { name: "View Details" }));
    await user.click(await screen.findByRole("button", { name: /Back/ }));
    expectLoading();
    expect(container.querySelectorAll(".dn-dashboard-skeleton")).toHaveLength(2);
    await act(async () => returning.resolve({ ...snapshot, projects: [{ ...project, title: "Updated Project" }] }));
    expect(await screen.findByRole("heading", { name: "Updated Project" })).toBeVisible();
    expect(screen.queryByText("Loading projects…")).not.toBeInTheDocument();
    const firstEntry = screen.getByRole("main");
    expect(firstEntry).toHaveClass("dn-page-reveal");
    await user.click(screen.getByRole("button", { name: "View Details" }));
    await user.click(await screen.findByRole("button", { name: /Back/ }));
    expectLoading();
    expect(await screen.findByRole("heading", { name: "Updated Project" })).toBeVisible();
    expect(screen.getByRole("main")).toHaveClass("dn-page-reveal");
    expect(screen.getByRole("main")).not.toBe(firstEntry);
  });

  it("preserves the loaded content surface across refreshes, progress, status changes, and actions", async () => {
    vi.useFakeTimers();
    let listener: Parameters<DashboardService["subscribe"]>[0] | undefined;
    const live: DashboardService = {
      getSnapshot: async () => dashboardMockSnapshot,
      perform: vi.fn(async () => {}),
      subscribe: callback => { listener = callback; return () => { listener = undefined; }; },
    };
    renderWithFoundation(<DashboardController service={live} />);
    await act(async () => vi.advanceTimersByTime(450));
    const content = screen.getByRole("main");
    const header = screen.getByText("Dashboard").closest("header")!;
    for (const activity of ["syncing", "idle"] as const) {
      await act(async () => listener?.({ type: "snapshotChanged", snapshot: {
        ...dashboardMockSnapshot,
        projects: dashboardMockSnapshot.projects.map(project => ({ ...project, activity })),
      } }));
      expect(screen.getByRole("main")).toBe(content);
      expect(screen.getByText("Dashboard").closest("header")!).toBe(header);
    }
    const button = within(screen.getByRole("region", { name: "Design Operations" })).getByRole("button", { name: "Copy Path" });
    await act(async () => button.click());
    expect(live.perform).toHaveBeenCalledWith({ type: "copyPath", projectKey: "design-operations" }, expect.any(Function));
    expect(screen.getByRole("main")).toBe(content);
    expect(content).toHaveClass("dn-page-reveal");
  });
});

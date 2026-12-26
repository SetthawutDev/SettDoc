/*
 * Purpose: Checks frontend service behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by Vitest using apps/desktop/renderer/vitest.config.ts.
 */
import { describe, expect, it, vi } from "vitest";
import { createMockFrontendService } from "../mocks";

describe("mock frontend service", () => {
  it("records presentation intents and exposes test-controlled state and events", async () => {
    const listener = vi.fn();
    const service = createMockFrontendService<
      { ready: boolean },
      { type: "refresh" },
      { type: "changed" }
    >({
      initialSnapshot: { ready: false },
      onPerform(_intent, control) {
        control.setSnapshot({ ready: true });
        control.emit({ type: "changed" });
      },
    });
    const unsubscribe = service.subscribe(listener);

    await service.perform({ type: "refresh" });

    expect(service.performedIntents).toEqual([{ type: "refresh" }]);
    expect(await service.getSnapshot()).toEqual({ ready: true });
    expect(listener).toHaveBeenCalledWith({ type: "changed" });

    unsubscribe();
    service.emit({ type: "changed" });
    expect(listener).toHaveBeenCalledOnce();
  });
});

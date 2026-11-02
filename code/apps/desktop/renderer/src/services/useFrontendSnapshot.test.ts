import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useFrontendState } from "./useFrontendSnapshot";
import type { SnapshotChangedEvent } from "./useFrontendSnapshot";
import type { FrontendService } from "./FrontendService";

type Snapshot = { value: number };
type Service = FrontendService<Snapshot, never, SnapshotChangedEvent<Snapshot>>;
function deferred() {
  let resolve!: (value: Snapshot) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<Snapshot>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function fixture() {
  const request = deferred();
  let listener: Parameters<Service["subscribe"]>[0] | undefined;
  const unsubscribe = vi.fn();
  const service: Service = {
    getSnapshot: vi.fn(() => request.promise), perform: vi.fn(),
    subscribe: callback => { listener = callback; return unsubscribe; },
  };
  return { request, service, unsubscribe, publish: (value: number) => listener?.({ type: "snapshotChanged", snapshot: { value } }) };
}
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it("fetches immediately and holds a fast screen load for exactly 450 ms", async () => {
  const h = fixture();
  const { result } = renderHook(() => useFrontendState(h.service));
  expect(h.service.getSnapshot).toHaveBeenCalledOnce();
  await act(async () => h.request.resolve({ value: 1 }));
  expect(result.current.snapshot).toEqual({ value: 1 });
  expect(result.current.loading).toBe(true);
  await act(async () => vi.advanceTimersByTime(449));
  expect(result.current.loading).toBe(true);
  await act(async () => vi.advanceTimersByTime(1));
  expect(result.current.loading).toBe(false);
});

it("does not add a delay when a request already exceeds 450 ms", async () => {
  const h = fixture();
  const { result } = renderHook(() => useFrontendState(h.service));
  await act(async () => vi.advanceTimersByTime(800));
  expect(result.current.loading).toBe(true);
  await act(async () => h.request.resolve({ value: 2 }));
  expect(result.current.loading).toBe(false);
  expect(result.current.snapshot).toEqual({ value: 2 });
});

it("reports errors immediately and restarts the minimum only on Retry", async () => {
  const h = fixture();
  const retryRequest = deferred();
  vi.mocked(h.service.getSnapshot).mockReturnValueOnce(h.request.promise).mockReturnValueOnce(retryRequest.promise);
  const { result } = renderHook(() => useFrontendState(h.service));
  await act(async () => h.request.reject(new Error("failed")));
  expect(result.current.error).toBe(true);
  act(() => result.current.retry());
  expect(result.current.error).toBe(false);
  expect(h.service.getSnapshot).toHaveBeenCalledTimes(2);
  await act(async () => retryRequest.resolve({ value: 3 }));
  await act(async () => vi.advanceTimersByTime(449));
  expect(result.current.loading).toBe(true);
  await act(async () => vi.advanceTimersByTime(1));
  expect(result.current.loading).toBe(false);
});

it("uses the latest subscribed snapshot and does not restart loading on live updates", async () => {
  const h = fixture();
  const { result } = renderHook(() => useFrontendState(h.service));
  act(() => h.publish(4));
  await act(async () => h.request.resolve({ value: 1 }));
  expect(result.current.snapshot).toEqual({ value: 4 });
  await act(async () => vi.advanceTimersByTime(450));
  act(() => h.publish(5));
  expect(result.current.snapshot).toEqual({ value: 5 });
  expect(result.current.loading).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
});

it("cleans up timers and subscriptions on leaving a screen", () => {
  const h = fixture();
  const { unmount } = renderHook(() => useFrontendState(h.service));
  expect(vi.getTimerCount()).toBe(1);
  unmount();
  expect(vi.getTimerCount()).toBe(0);
  expect(h.unsubscribe).toHaveBeenCalledOnce();
});

it("hides old service data immediately and ignores its late result after navigation", async () => {
  const first = fixture(), second = fixture();
  const { result, rerender } = renderHook(({ service }) => useFrontendState(service), { initialProps: { service: first.service } });
  act(() => first.publish(7));
  await act(async () => vi.advanceTimersByTime(450));
  expect(result.current.snapshot).toEqual({ value: 7 });
  rerender({ service: second.service });
  expect(result.current.snapshot).toBeNull();
  expect(result.current.loading).toBe(true);
  await act(async () => first.request.resolve({ value: 8 }));
  expect(result.current.snapshot).toBeNull();
  await act(async () => second.request.resolve({ value: 9 }));
  await act(async () => vi.advanceTimersByTime(450));
  expect(result.current.loading).toBe(false);
  expect(result.current.snapshot).toEqual({ value: 9 });
});

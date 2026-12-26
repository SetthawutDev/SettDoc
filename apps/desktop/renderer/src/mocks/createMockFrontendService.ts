/*
 * Purpose: Provides synthetic frontend state for previews and tests without accessing credentials or private documents.
 * Used by:
 *   - apps/desktop/renderer/src/mocks/index.ts
 */
import type { FrontendService, Unsubscribe } from "../services";

export interface MockFrontendServiceControl<TSnapshot, TEvent> {
  setSnapshot(snapshot: TSnapshot): void;
  emit(event: TEvent): void;
}

export interface MockFrontendServiceOptions<TSnapshot, TIntent, TEvent> {
  initialSnapshot: TSnapshot;
  onPerform?: (
    intent: TIntent,
    control: MockFrontendServiceControl<TSnapshot, TEvent>,
  ) => Promise<void> | void;
}

export interface MockFrontendService<TSnapshot, TIntent, TEvent>
  extends FrontendService<TSnapshot, TIntent, TEvent>,
    MockFrontendServiceControl<TSnapshot, TEvent> {
  readonly performedIntents: readonly TIntent[];
}

export function createMockFrontendService<TSnapshot, TIntent, TEvent>({
  initialSnapshot,
  onPerform,
}: MockFrontendServiceOptions<TSnapshot, TIntent, TEvent>): MockFrontendService<
  TSnapshot,
  TIntent,
  TEvent
> {
  let snapshot = initialSnapshot;
  const listeners = new Set<(event: TEvent) => void>();
  const intents: TIntent[] = [];

  const control: MockFrontendServiceControl<TSnapshot, TEvent> = {
    setSnapshot(nextSnapshot) {
      snapshot = nextSnapshot;
    },
    emit(event) {
      listeners.forEach((listener) => listener(event));
    },
  };

  return {
    get performedIntents() {
      return intents;
    },
    async getSnapshot() {
      return snapshot;
    },
    async perform(intent) {
      intents.push(intent);
      await onPerform?.(intent, control);
    },
    subscribe(listener): Unsubscribe {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    ...control,
  };
}

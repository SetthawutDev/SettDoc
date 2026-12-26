/*
 * Purpose: Presents Frontend Service behavior and translates user interaction through the renderer's typed service boundary.
 * Used by:
 *   - apps/desktop/renderer/src/services/index.ts
 *   - apps/desktop/renderer/src/services/useFrontendSnapshot.test.ts
 *   - apps/desktop/renderer/src/services/useFrontendSnapshot.ts
 */
import type { SyncCompletionObserver } from "./sync-feedback";

export type Unsubscribe = () => void;

/**
 * Renderer-owned boundary between feature controllers and an adapter.
 *
 * TIntent and TEvent are presentation concepts. A future live adapter must map
 * them to the Integration-approved desktop API without making this interface a
 * shared IPC contract.
 */
export interface FrontendService<TSnapshot, TIntent, TEvent> {
  getSnapshot(): Promise<TSnapshot>;
  /** Optional presentation evidence from an existing sync command reply; no extra reads. */
  perform(intent: TIntent, onSyncCompleted?: SyncCompletionObserver): Promise<void>;
  subscribe(listener: (event: TEvent) => void): Unsubscribe;
}

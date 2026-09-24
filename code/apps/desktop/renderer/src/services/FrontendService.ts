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
  perform(intent: TIntent): Promise<void>;
  subscribe(listener: (event: TEvent) => void): Unsubscribe;
}

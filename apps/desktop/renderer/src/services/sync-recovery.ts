/*
 * Purpose: Presents sync recovery behavior and translates user interaction through the renderer's typed service boundary.
 * Used by:
 *   - apps/desktop/renderer/src/components/SyncIssues.tsx
 *   - apps/desktop/renderer/src/features/dashboard/dashboard.live.ts
 *   - apps/desktop/renderer/src/features/detailed-progress/detailed-progress.live.ts
 *   - apps/desktop/renderer/src/features/project-details/project-details.live.ts
 *   - apps/desktop/renderer/src/services/useInteraction.ts
 */
type Recovery = { description: string; action?: "settings" | "folder" };
const authentication: Recovery = { description: "Notion couldn't authenticate your connection. Open Settings to reconnect Notion.", action: "settings" };
const attachment: Recovery = { description: "A required attachment couldn't be downloaded. Check the attachment in Notion, then retry Sync." };
const causes: Record<string, Recovery> = {
  authentication_required: authentication, CREDENTIAL_NOT_FOUND: authentication,
  NOTION_DISCONNECTED: { description: "Notion is disconnected. Open Settings to reconnect Notion.", action: "settings" },
  KEYCHAIN_UNAVAILABLE: { description: "SettDoc couldn't read the saved connection. Unlock your macOS Keychain, then retry Sync." },
  KEYCHAIN_OPERATION_FAILED: { description: "SettDoc couldn't read the saved connection. Open Settings to reconnect Notion.", action: "settings" },
  network_failure: { description: "SettDoc couldn't reach Notion. Restore your internet connection, then retry Sync." },
  malformed_response: { description: "Notion returned unexpected data. Try Sync again later." },
  rate_limited: { description: "Notion is limiting requests. Wait before trying again. Automatic sync will retry when enabled." },
  upstream_failure: { description: "The Notion request couldn't be completed. Try Sync again later." },
  STORAGE_UNAVAILABLE: { description: "The configured storage is unavailable. Reconnect the storage location, then retry Sync.", action: "settings" },
  STORAGE_PERMISSION_DENIED: { description: "SettDoc can't access the project folder. Restore read and write permission for that folder, then retry Sync.", action: "folder" },
  STORAGE_WRITE_FAILED: { description: "SettDoc couldn't write to the project folder. Make the storage location writable, then retry Sync.", action: "folder" },
  STORAGE_FULL: { description: "The storage location is full. Free up space there, then retry Sync.", action: "folder" },
  asset_unavailable: attachment, retrieval_failed: attachment, invalid_source: attachment, invalid_response: attachment,
  NO_RETRY_AVAILABLE: { description: "No previous synchronization is available to retry. Start a new Sync from the project." },
  STORAGE_BUSY: { description: "The storage location is being changed. Wait for that operation to finish, then retry." },
  PROJECT_NOT_FOUND: { description: "This project is no longer available. Return to the Dashboard and check the project." },
  PROJECT_REMOVING: { description: "This project is being removed. Wait for removal to finish." },
  APP_STOPPING: { description: "SettDoc is closing. Reopen SettDoc before trying again." },
  INVALID_SYNC_REQUEST: { description: "The synchronization request wasn't valid. Refresh the project before trying again." },
};
const kinds: Record<DocNestSyncIssue["kind"], Recovery> = {
  ownership: { description: "SettDoc couldn't confirm this is the original managed file, so it left the file unchanged.", action: "folder" },
  inaccessible: { description: "SettDoc couldn't access a page in Notion. Check that the page is shared with your Notion connection and hasn't been deleted, then retry." },
  cleanup: { description: "Some local cleanup or recovery is still pending. Existing files have been retained. Open the project folder to inspect it, then retry Sync.", action: "folder" },
  unknown: { description: "Details are unavailable. Check your connection and project folder, then retry Sync." },
};
export function syncIssueRecovery(issue: DocNestSyncIssue): Recovery {
  return (issue.code && Object.hasOwn(causes, issue.code) ? causes[issue.code] : undefined) ?? kinds[issue.kind] ?? kinds.unknown;
}

export class SyncCommandRejection extends Error {
  constructor(issue: DocNestSyncIssue) { super(syncIssueRecovery(issue).description); this.name = "SyncCommandRejection"; }
}
export function assertSyncCommandAccepted(result: DocNestDesktopSyncCommandResult | undefined) {
  if (result && "rejection" in result) throw new SyncCommandRejection(result.rejection);
}

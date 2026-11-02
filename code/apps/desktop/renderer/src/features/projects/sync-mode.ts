export type SyncMode = NonNullable<DocNestDesktopSyncSnapshot["activeMode"]>;

export function syncModeLabel(mode: SyncMode | null | undefined): string | undefined {
  switch (mode) {
    case "incremental": return "Incremental";
    case "refresh_hierarchy": return "Refresh Hierarchy";
    case "full": return "Full Sync";
    default: return undefined;
  }
}

export function activeSyncLabel(mode: SyncMode | null | undefined): string {
  const label = syncModeLabel(mode);
  return label ? `Syncing · ${label}` : "Determining mode…";
}

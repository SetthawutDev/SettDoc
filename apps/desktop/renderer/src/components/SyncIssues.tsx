/*
 * Purpose: Presents Sync Issues behavior and translates user interaction through the renderer's typed service boundary.
 * Used by:
 *   - apps/desktop/renderer/src/components/SyncIssues.test.tsx
 *   - apps/desktop/renderer/src/components/rel02-classification.test.tsx
 *   - apps/desktop/renderer/src/components/rel03-recovery.test.tsx
 *   - apps/desktop/renderer/src/features/dashboard/ProjectCard.tsx
 *   - apps/desktop/renderer/src/features/detailed-progress/DetailedProgress.tsx
 *   - apps/desktop/renderer/src/features/project-details/ProjectDetails.tsx
 */
import type { LatestRun } from "../features/projects";
import { Callout } from "./Callout";
import { Button } from "./Button";
import { syncIssueRecovery } from "../services/sync-recovery";

type RecoveryActions = { onOpenSettings?: () => void; onOpenFolder?: () => void };
function RecoveryAction({ issue, onOpenSettings, onOpenFolder }: RecoveryActions & { issue: DocNestSyncIssue }) {
  const recovery = syncIssueRecovery(issue);
  if (recovery.action === "settings" && onOpenSettings) return <Button size="compact" onClick={onOpenSettings}>Open Settings</Button>;
  if (recovery.action === "folder" && onOpenFolder) return <Button size="compact" onClick={onOpenFolder}>Open Folder</Button>;
  return null;
}

export function MaintenanceAttention({ maintenance, ...actions }: RecoveryActions & { maintenance?: DocNestSyncMaintenance }) {
  if (!maintenance) return null;
  const issue = maintenance.issues[0] ?? { kind: "cleanup" as const };
  return <Callout title={maintenance.status === "pending" ? "Maintenance pending" : "Maintenance status unavailable"} tone="attention"
    action={<RecoveryAction issue={issue} {...actions} />}>
    <p>{issue.code && issue.code !== "operation_failed" ? syncIssueRecovery(issue).description
      : maintenance.status === "pending" ? syncIssueRecovery(issue).description
      : "SettDoc couldn't check local cleanup or recovery. Check the project folder, then retry Sync."}</p>
  </Callout>;
}

export function SyncIssues({ run, compact = false, historical = false, collapseHistory = false, maintenance, coveredCodes = [], ...actions }: RecoveryActions & { run?: LatestRun; compact?: boolean; historical?: boolean; collapseHistory?: boolean; maintenance?: DocNestSyncMaintenance; coveredCodes?: readonly string[] }) {
  if (!run || run.outcome === "success" || run.outcome === "canceled") return null;
  const original = run.issues?.length ? run.issues : [{ kind: "unknown" as const }];
  // Current maintenance has its own recovery surface; retain the stored evidence unchanged.
  const issues = original.filter(issue => !coveredCodes.includes(issue.code ?? "") && (!maintenance || (issue.kind !== "cleanup" && issue.scope !== "maintenance"
    && !(issue.scope === "run" && issue.code && issue.code !== "operation_failed" && maintenance.issues.some(current => current.code === issue.code)))));
  if (!issues.length) return null;
  const count = Math.max(1, run.counts.failed, (run.issueCount ?? original.length) - (original.length - issues.length));
  const summary = run.outcome === "failed" ? `Sync failed with ${count} issue${count === 1 ? "" : "s"}`
    : `Sync completed with ${count} issue${count === 1 ? "" : "s"}`;
  const content = <Callout title={historical ? `Latest completed synchronization: ${summary}` : summary} tone={run.outcome === "failed" ? "error" : "attention"}
    action={<RecoveryAction issue={issues[0]} {...actions} />}>
    <p>{syncIssueRecovery(issues[0]).description}</p>
    {compact ? null : <details>
      <summary>Show issue details</summary>
      {issues.map((issue, index) => <div key={index}>
        {index > 0 ? <p>{syncIssueRecovery(issue).description}</p> : null}
        {issue.scope === "run" ? <p>Project-level synchronization issue.</p>
          : issue.scope === "maintenance" ? <p>Local maintenance issue.</p> : null}
        {issue.relativePath ? <p>Affected file: <code>{issue.relativePath}</code></p>
          : issue.pageId ? <p>Affected Notion page: <code>https://www.notion.so/{issue.pageId.replaceAll("-", "")}</code></p>
          : !issue.scope ? <p>The affected page or file is unavailable.</p> : null}
        {issue.kind === "ownership" ? <p>Use Open Folder to inspect the file before retrying.</p> : null}
      </div>)}
      {count > issues.length ? <p>Showing {issues.length} of {count} issues.</p> : null}
    </details>}
  </Callout>;
  return collapseHistory ? <details><summary>Latest completed synchronization issues</summary>{content}</details> : content;
}

export function SyncRecovery({ condition, run, maintenance, compact, historical, collapseHistory, ...actions }: RecoveryActions & {
  condition: string; run?: LatestRun; maintenance?: DocNestSyncMaintenance; compact?: boolean; historical?: boolean; collapseHistory?: boolean;
}) {
  if (condition === "offline" || condition === "storageUnavailable") {
    const specificStorage = [...maintenance?.issues ?? [], ...run?.issues ?? []]
      .find(issue => ["STORAGE_PERMISSION_DENIED", "STORAGE_WRITE_FAILED", "STORAGE_FULL"].includes(issue.code ?? ""));
    const issue: DocNestSyncIssue = condition === "offline" ? { kind: "unknown", code: "NOTION_DISCONNECTED" }
      : specificStorage ?? { kind: "unknown", code: "STORAGE_UNAVAILABLE" };
    const coveredCodes = condition === "offline" ? ["NOTION_DISCONNECTED", "authentication_required", "CREDENTIAL_NOT_FOUND"]
      : ["STORAGE_UNAVAILABLE", issue.code ?? "STORAGE_UNAVAILABLE"];
    return <><Callout title={condition === "offline" ? "Offline" : "Storage Unavailable"}
      action={<RecoveryAction issue={issue} {...actions} />}><p>{syncIssueRecovery(issue).description}</p></Callout>
      <SyncIssues historical={historical} collapseHistory={collapseHistory} run={run} compact={compact} maintenance={maintenance} coveredCodes={coveredCodes} {...actions} /></>;
  }
  return <><SyncIssues historical={historical} collapseHistory={collapseHistory} run={run} maintenance={maintenance} compact={compact} {...actions} />
    <MaintenanceAttention maintenance={maintenance} {...actions} /></>;
}

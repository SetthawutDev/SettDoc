import type { LatestRun } from "../features/projects";
import { Callout } from "./Callout";

const descriptions = {
  ownership: "DocNest couldn't confirm this is the original managed file, so it left the file unchanged.",
  inaccessible: "DocNest couldn't access a page in Notion. Check that the page is shared with your Notion connection, then retry.",
  cleanup: "Some local cleanup or recovery is still pending. Existing files have been retained. Open the project folder to inspect it, then retry Sync.",
  unknown: "Details are unavailable. Check your connection and project folder, then retry Sync.",
};

export function SyncIssues({ run, compact = false }: { run?: LatestRun; compact?: boolean }) {
  if (!run || run.outcome === "success" || run.outcome === "canceled") return null;
  const issues = run.issues?.length ? run.issues : [{ kind: "unknown" as const }];
  const count = run.issueCount ?? Math.max(1, run.counts.failed);
  const summary = run.outcome === "failed" ? `Sync failed with ${count} issue${count === 1 ? "" : "s"}`
    : `Sync completed with ${count} issue${count === 1 ? "" : "s"}`;
  return <Callout title={summary} tone={run.outcome === "failed" ? "error" : "attention"}>
    {compact ? <p>{descriptions[issues[0].kind]}</p> : <details>
      <summary>Show issue details</summary>
      {issues.map((issue, index) => <div key={index}>
        <p>{descriptions[issue.kind]}</p>
        {issue.relativePath ? <p>Affected file: <code>{issue.relativePath}</code></p>
          : issue.pageId ? <p>Affected Notion page: <code>https://www.notion.so/{issue.pageId.replaceAll("-", "")}</code></p>
          : <p>The affected page or file is unavailable.</p>}
        {issue.kind === "ownership" ? <p>Use Open Folder to inspect the file before retrying.</p> : null}
      </div>)}
      {count > issues.length ? <p>Showing {issues.length} of {count} issues.</p> : null}
    </details>}
  </Callout>;
}

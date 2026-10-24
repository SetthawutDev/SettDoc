# DocNest Small Widget

Implementation scope: one macOS 14+ `WidgetFamily.systemSmall` widget named
**DocNest**. No intents, configuration, synchronization controls, networking,
additional sizes, custom assets, or new synchronization engine.

## Source of truth and precedence

Electron aggregates the registered project settings, the coordinator's live
activity and restored latest terminal results, and existing committed Storage
metadata. The read-only metadata reader uses `validateManifest` and Storage's
existing transaction-record/transition validation. It never invokes recovery,
prepares a mirror, obtains credentials, reads Markdown/quarantine contents, or
modifies project metadata. Completed retained transaction records are normal;
unfinished/invalid records, locks and intents cannot establish success.

The deterministic primary-status precedence is:

1. No registered projects: **Not Configured**.
2. A running application has active/canceling work: **Syncing**.
3. A closed application still reports active work: **Unavailable**.
4. Global automatic pause: **Paused** (manual active work takes precedence).
5. A current failed result, disconnected configuration, unavailable storage, or
   stopped scheduler/storage coordination problem: **Error**.
6. An unresolved conflict, partial result or conflicted count: **Attention**.
7. Incomplete/invalid evidence, timestamps or unknown conflict state: **Unavailable**.
8. Any individually paused registered project: **Paused**.
9. Any project without a proven successful content run: **Not Synced**.
10. Otherwise: **Synced**.

Every registered project participates, including individually paused projects.
An individual pause does not hide known errors/conflicts. Global pause deliberately
describes the user's global operating mode ahead of historical issues; it never
implies success. Connection and an idle coordinator alone never imply Synced.
Missing/corrupt settings cannot determine a count and produce Unavailable.

Synced requires a latest successful **Full or Incremental** terminal result for
every project, valid committed success metadata, known conflict state and no
failed/inaccessible/conflicted summary counts. A hierarchy-only successful run
cannot prove that content synchronized or clear uncertainty about an older
content failure. This deliberately conservative case displays Not Synced.

`lastSuccessfulSyncAt` is the latest proven successful content synchronization
among currently registered projects, not an assertion that every project synced
at that instant. Removed projects no longer contribute. Failed, canceled, partial
and hierarchy-only runs never advance it. An older committed timestamp may be
retained only if it precedes the newer run's start. A timestamp advanced inside
a run whose final outcome failed/canceled/was partial is excluded. If the original
older timestamp has been overwritten, the widget shows no successful timestamp
rather than reconstructing history. No new authoritative history store is added.

## Versioned projection

`code/packages/shared-contracts/src/widget-status.cjs` owns the allowlist:

```json
{
  "schemaVersion": 1,
  "status": "synced",
  "projectCount": 3,
  "lastSuccessfulSyncAt": "2026-10-24T10:42:00.000Z",
  "generatedAt": "2026-10-24T10:45:00.000Z",
  "validUntil": "2026-10-24T10:50:00.000Z",
  "applicationState": "running"
}
```

The count may be null only for Unavailable. Last success may be null. Both nullable
keys must be present. Timestamps are canonical UTC ISO strings with milliseconds;
the freshness lease is exactly five minutes. Unknown keys/statuses/versions and
invalid counts/timestamps are rejected by JavaScript and Swift. The native reader
accepts at most 4096 bytes. No project IDs/names, tokens, documentation, error
details, source maps, paths, Markdown or file contents cross this boundary.

## Event-driven bridge

An in-process invalidation bus carries **no data**. Settings commits, coordinator
start/finish, storage/removal transitions, initialization and conflict decisions
trigger collection. A revision check prevents publishing a projection collected
across a known state transition. Publication is serialized and equivalent states
are deduplicated. Another existing event can renew an expired freshness lease.
There is no polling service, file-watching daemon, widget heartbeat or Notion API
request. Widget errors do not fail a settings mutation, synchronization or startup.

The bridge is disabled for development and for packaged apps without approved
resource configuration and a bundled regular executable. It does not accept an
environment variable or a user-provided shared-container path. Electron passes
validated JSON over stdin to `Resources/native/docnest-widget-bridge` using a direct
bounded `execFile` call. The signed native helper checks its actual App Group
entitlement with Security.framework **before** requesting the system container URL.
It does not manually construct or create a Group Containers path.

The helper atomically publishes `widget-status-v1.json` inside the OS container:
private exclusive 0600 temporary file, complete write, file fsync, same-directory
rename, directory fsync, and cleanup. Directory-descriptor-relative operations
reject symlink/non-regular/hardlinked destinations. The extension opens the same
file without following symlinks and verifies size, regular-file type, owner,
link count and private permissions. It contains no writer implementation.

The extension and helper join the owner-approved App Group, with sandbox
entitlements. The containing Electron app's existing entitlement policy must be
reviewed/merged, not replaced with the widget sandbox policy. App Groups are a
supported bridge between sandboxed and nonsandboxed macOS processes; an unsigned
development build is not evidence that entitlement/container access works.
See [Apple App Groups entitlement documentation](https://developer.apple.com/documentation/bundleresources/entitlements/com.apple.security.application-groups)
and [container URL behavior](https://developer.apple.com/documentation/foundation/filemanager/containerurl(forsecurityapplicationgroupidentifier:)).

## Timeline, lifecycle and interaction

The provider reads the projection once per requested timeline. It supplies the
current entry, a five-minute lease-expiry entry and a 24-hour history-expiry entry,
and requests a timeline reload after 15 minutes. The helper requests
`WidgetCenter.shared.reloadTimelines` after successful publication. These are
requests subject to WidgetKit's budgets and scheduling, not a real-time guarantee.
See [Apple's refresh guidance](https://developer.apple.com/documentation/widgetkit/keeping-a-widget-up-to-date).

Expired Syncing becomes Unavailable. Other known statuses can remain as historical
information with an **As of** label after the lease expires or after confirmed
shutdown. All statuses become Unavailable after 24 hours; the count and last
successful time remain historical information with an As of label. Future-dated
snapshots beyond a one-minute clock-skew allowance are unavailable. Missing,
incompatible, corrupt or inaccessible snapshots use an unknown-count fallback.
Long jobs with no new state events may conservatively become Unavailable even
while the app remains open. This avoids pretending to have an independent live
process monitor. WidgetKit may apply requested timeline entries late.

Startup publication cannot delay the main window. Confirmed normal quit drains
existing sync operations, then attempts a final closed projection before exit.
Crashes/forced termination rely on the timeline lease rather than a shutdown hook.

The single `widgetURL` uses the owner-approved URL scheme and the fixed `://open`
route. The Electron lifecycle handles cold and warm open-url events by showing
the existing app window. No query, project selection or sync command is accepted.
There are no interactive controls. Native SwiftUI typography, SF Symbols,
semantic colors and `containerBackground(..., for: .widget)` support system
appearance. Non-full-color rendering uses the primary foreground style.

## Boundaries still requiring validation

The native sources compile using Command Line Tools, but actual widget registration,
App Group access under final signed identities, WidgetCenter reload attribution
from the embedded helper, rendering inside WidgetKit, and OS widget-click routing
require a signed containing app and an owner-approved installation validation stage.
They are **NEEDS_REVIEW**, not claimed functional. If macOS does not attribute the
helper's reload request to its containing app, the final integrator must use an
approved native host bridge for that request; do not add a daemon or private API.

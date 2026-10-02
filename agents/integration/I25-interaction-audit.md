# I25 production interaction audit

Scope: the production `DocNestApp` routes, exported controllers, shared controls,
and live renderer services. Review-only surfaces are excluded except where they
reuse the shared controls. No desktop API contracts or backend code changed.

| Surface | Controls and resulting behavior |
| --- | --- |
| Dashboard | Add, Settings, project title/details, progress and conflict navigation retain their existing routes. Sync/mode, retry, cancel, pause/resume, copy and Finder actions use guarded commands with visible pending/error feedback. Sync availability explains missing projects, storage, connection and pending work. Copy and pause/resume announce completion. |
| Project Details | Back, sync/mode, pause/resume, copy/open, tree expansion/reveal, retry/cancel, progress, conflict and removal retain their handlers. Finder requests guard the selected file while other tree controls remain usable. Empty tree and missing sync history explain next actions. |
| Add Project | URL validation and registration share the form's primary action and support Enter. Invalid input has field guidance; recoverable failure retains input and returns focus to the field. Registration disables incompatible controls and dismissal. Successful registration retains the Dashboard route. |
| Detailed Progress | Cancel/retry are guarded; Close and Escape return to the original surface without canceling sync. The displayed shortcut without a handler was removed. Missing history has an explicit empty state. |
| Conflict Resolution | Keep Local remains the default. Decisions, Retry and Later are guarded. Escape invokes Later only when safe. Failed decisions preserve the file and explain retry/deferral; unavailable initial data offers a retry surface. Existing origin navigation remains covered. |
| Remove Project | Continue, local-file choices, removal, Cancel and Done retain the existing two-step flow and safe keep-files default. Both removal policies expose pending state and prevent dismissal while executing. Failure retains the recovery surface; Done returns to Dashboard. |
| Settings | Token form retains failed input and clears it only after confirmed acceptance. Folder selection, copy, startup and pause/resume have independent pending guards, with safe unrelated controls usable. Missing paths have no copy action. Live update data does not expose the unsupported review action. |
| Change Storage | Strategies and confirmation preserve existing rules. Migration prevents dismissal; cancellation errors stay on the dialog. Lost responses query authoritative state, preserve committed results, and keep uncertain work protected with a read-only state-check action. Normal completion/cancellation retains the Settings route. |

Shared accessibility changes: dialog initial focus, focus containment/restoration,
keyboard mode-menu navigation and Escape, associated field guidance, error alerts,
and one reusable text status component using existing design tokens.

Validation:

- Renderer suite: 28 files, 229 tests passed (22 added cases).
- Renderer build and TypeScript `tsc --noEmit`: passed.
- `git diff --check`: passed.

Renderer tests exercise production controllers/live adapters with controlled
responses; existing app tests cover Add, progress/conflict origins, removal and
storage navigation. No real Notion, credential, or filesystem mutation is needed
for these checks.

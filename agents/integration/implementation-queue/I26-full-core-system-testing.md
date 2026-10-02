# I26 — Full Core System Testing

## Preflight

Before testing:

```bash
git status
git branch --show-current
git pull --ff-only origin main
```

Confirm:

- `I23` is complete.
- `I24` is complete.
- `I25` is complete.
- branch is `main`.
- working tree is clean.

Read:

```text
AGENTS.md
agents/integration/AGENTS.md
```

I26 is a **validation and defect-repair task**.

Do not add new product requirements.

If a failure requires a product or architecture decision not already defined by I18–I25:

```text
NEEDS_REVIEW
```

---

# Goal

Run the formal DocNest core-system quality gate.

The system must demonstrate that a user can:

```text
add a project
→ sync reliably
→ understand sync state
→ cancel/retry failures
→ resolve conflicts safely
→ change storage safely
→ remove a project safely
```

without losing protected local data or weakening filesystem safety.

---

# 1. Establish a trustworthy test baseline

Run the complete relevant test suites first.

Earlier iterations reported:

```text
35 reconciliation failures
16 conflict-engine failures
```

These were previously treated as baseline/test-infrastructure failures.

For I26, they may no longer be ignored solely because they are old.

Classify every failure as one of:

```text
production defect
test-infrastructure defect
unsupported platform condition
intentional documented skip
requirement ambiguity
```

Then:

- fix production defects whose expected behavior is already defined;
- fix broken test infrastructure required to exercise core behavior;
- preserve or add regression tests for fixes;
- do not weaken assertions merely to make tests pass;
- do not bypass SafeFilesystem protections;
- do not convert unexplained failures into skips.

Requirement ambiguity must stop the queue with `NEEDS_REVIEW`.

---

# 2. Add Project validation

Verify:

- valid accessible root;
- malformed/inaccessible root;
- duplicate root;
- ancestor overlap;
- descendant overlap;
- safe mirror-folder naming;
- registered-folder collision;
- unmanaged filesystem collision;
- Sync Now starts one Full sync;
- Sync Later starts no immediate sync;
- duplicate submission protection;
- failed registration remains recoverable.

---

# 3. Synchronization validation

Verify all supported modes:

```text
Full
Incremental
Refresh Hierarchy
Automatic
Manual
```

Cover:

- initial synchronization;
- progress reporting;
- successful completion;
- partial success;
- Cancel;
- Retry;
- automatic scheduling;
- manual/automatic coordination;
- transient Notion failures;
- rate limiting;
- unavailable storage;
- individual page failure;
- asset synchronization;
- hierarchy changes;
- path relocation;
- safe reconciliation;
- confirmed managed removals.

Do not invent additional sync modes or scheduling behavior.

---

# 4. Local-data safety

Verify local changes remain protected.

Cover:

- modified managed Markdown;
- modified managed assets;
- unmanaged files beside managed files;
- unmanaged nested content;
- conflict creation;
- conflict persistence;
- Keep Local;
- Replace with Latest;
- Later;
- stale conflict decisions;
- multiple conflicts;
- unrelated pages continuing to synchronize.

No test fix may weaken these protections.

---

# 5. Storage-change validation

Verify both production strategies:

```text
Move Existing Mirrors
Create Fresh Mirrors
```

### Move Existing Mirrors

Verify:

- active operations are quiesced;
- existing mirror content moves intact;
- locally modified files survive;
- unmanaged files survive;
- target collisions fail safely;
- failed pre-commit migration keeps old storage authoritative;
- successful migration updates `mainFolder`.

### Create Fresh Mirrors

Verify:

- old mirrors remain untouched;
- target collisions are rejected;
- new storage becomes authoritative safely;
- one Full sync starts per configured project;
- later sync failure does not roll back storage selection.

---

# 6. Project-removal validation

Verify:

```text
Keep Local Files
Delete Managed Files
```

Cover:

- removal during active sync;
- active operation cancellation/drain;
- Keep Local changes no mirror files;
- managed deletion removes only verified managed content;
- modified content survives;
- conflicted content survives;
- unmanaged content survives;
- operational cleanup failure remains retryable;
- successful removal unregisters the project.

---

# 7. Operation coordination

Verify destructive or filesystem-moving operations cannot race normal project work.

Cover:

```text
sync
retry
automatic scheduling
conflict resolution
project removal
storage migration
```

Confirm barriers prevent incompatible simultaneous writes.

Do not redesign the coordinator during I26 unless an actual tested defect requires a small compatible fix.

---

# 8. Persistence boundaries

Reconstruct repositories/runtime where practical and verify persisted core state survives restart.

Verify persistence of behavior already promised by the product, including:

- settings;
- project registry;
- main storage location;
- pause configuration;
- mirror/manifest ownership state;
- conflict protection required for safe subsequent operation.

Do **not** add latest-run persistence.

That remains outside core scope unless already implemented independently.

---

# 9. Desktop security and contracts

Verify production renderer → preload → main/runtime boundaries.

At minimum:

- invalid command shapes are rejected;
- renderer cannot request arbitrary filesystem mutation paths;
- renderer cannot choose arbitrary storage/project roots for destructive operations;
- credentials never reach renderer state;
- raw storage internals are not exposed;
- unresolved conflict state is distinct from historical sync results;
- destructive/migration operations use backend-derived project paths.

---

# 10. Production UI validation

Run the full production renderer suite.

Verify:

- no dead production controls;
- duplicate submissions are blocked;
- pending states are visible;
- success/failure feedback works;
- empty states work;
- forms preserve recoverable input;
- safe keyboard/dialog behavior works.

Verify navigation:

```text
Dashboard → Project Details → Dashboard

Dashboard → Add Project → Dashboard

Dashboard / Project Details
→ Detailed Progress
→ origin

Dashboard / Project Details
→ Conflict Resolution
→ origin

Project Details
→ Remove Project
→ Dashboard

Settings
→ Change Storage
→ Settings
```

Closing Detailed Progress must not cancel sync.

`Later` must not resolve the conflict.

---

# 11. Test environment safety

Prefer deterministic fixtures, mocks, and existing integration harnesses.

Do not require:

- the owner's private Notion workspace;
- real private project content;
- production credentials;
- user-specific local directories.

Do not commit secrets, tokens, private page content, or machine-specific paths.

Use live external services only if the repository already defines an explicit safe integration-test mechanism.

---

# 12. Build and static validation

Run all applicable repository-supported checks:

- engine tests;
- storage/safety tests;
- desktop integration tests;
- renderer tests;
- TypeScript checks;
- CommonJS syntax checks;
- renderer production build;
- macOS native SafeFilesystem compilation/tests.

Do not perform release packaging in I26.

---

# 13. Defect-fix policy

A defect may be fixed during I26 only when expected behavior is already defined by completed core requirements.

For every production fix:

```text
reproduce
→ fix
→ add/retain regression coverage
→ rerun affected suite
```

Keep fixes narrowly scoped.

Do not perform unrelated refactors.

Stop with:

```text
NEEDS_REVIEW
```

if a correct fix requires:

- new product behavior;
- changed safety policy;
- changed filesystem ownership semantics;
- major architectural redesign;
- scope beyond completed I18–I25 requirements.

---

# 14. Pass criteria

I26 is `PASS` only when:

- all required runnable core tests pass;
- reconciliation failures are resolved or explicitly justified;
- conflict-engine failures are resolved or explicitly justified;
- no unexplained core failures remain;
- renderer tests pass;
- build/type checks pass;
- native safety checks pass on the supported macOS development environment;
- no intentional skip hides a core product failure.

An environment-dependent test may be skipped only when:

```text
the limitation is concrete
the reason is documented
the skipped behavior is not silently assumed to work
```

---

# 15. System test report

Create:

```text
agents/integration/implementation-queue/I26-system-test-report.md
```

Keep it concise.

Include:

```text
HEAD tested
platform/environment
commands executed
suite pass/fail counts

defects found
defects fixed
regression tests added

intentional skips
remaining limitations

final status:
PASS
or
NEEDS_REVIEW
```

Do not include:

- credentials;
- private Notion content;
- personal filesystem paths;
- sensitive debug output.

---

# Out of scope

Do not implement:

- Menu Bar
- background/explicit-quit lifecycle
- system Light/Dark mode
- latest-run persistence
- update checking
- update installation
- DMG packaging
- Homebrew distribution
- release automation
- new product features

Do not start post-core work.

---

# Git workflow

After the core gate passes:

```bash
git status
git diff --stat
```

Commit only I26 tests, defect fixes, test infrastructure fixes, report, and queue-state changes.

Recommended commit:

```bash
git commit -m "test(system): complete core system validation"
```

Push:

```bash
git push
```

Do not force-push, rebase shared history, or merge unrelated branches.

Update:

```text
queue.yaml
I26 → done
```

Then stop.

Do not automatically start post-core lifecycle or release work.

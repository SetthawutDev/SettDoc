# DocNest Implementation Queue

This directory is the handoff between the project owner/ChatGPT architecture workflow and Codex implementation.

## Ownership

- GitHub `main`: source of truth for production code.
- ChatGPT/project owner: requirements analysis, architecture decisions, task boundaries, prompt preparation, and review.
- Codex: implement and validate exactly one eligible task per session, update queue state, then exit.
- Queue runner: when automated mode is used, start fresh Codex sessions and perform host-side pull/commit/push between sessions.

Always read `AGENTS.md` and `agents/integration/AGENTS.md` first when working on `main`.

## Session policy

**One Codex session = one implementation task.**

A Codex session must never continue directly into the next queued task.

Required lifecycle:

```text
fresh Codex session
→ current main
→ select one eligible task
→ implement
→ test
→ mark done
→ exit

external runner
→ commit
→ push
→ start a new Codex process
```

The next task must start in a **new Codex session** so its context comes from current GitHub state and its own prompt, not from the previous task conversation.

Codex must not attempt to simulate a fresh top-level session with subagents or by continuing the same conversation.

## Queue state

`queue.yaml` is the canonical queue state.

Statuses:

- `external_in_progress`: task is already running outside this queue.
- `queued`: eligible once every dependency is `done`.
- `in_progress`: current task in the active Codex session.
- `done`: implementation and required validation completed successfully.
- `needs_review`: stop automation and return control to the owner/ChatGPT.

## Manual Codex session

When a fresh Codex session is started manually:

1. Require a clean working tree.
2. Confirm branch is `main`.
3. Run `git pull --ff-only origin main`.
4. Read `AGENTS.md`, `agents/integration/AGENTS.md`, this file, and `queue.yaml`.
5. Select the first `queued` task whose dependencies are all `done`.
6. If no task is eligible, report that and exit.
7. Read only that task prompt plus repository code needed to implement it.
8. Perform the task preflight before editing.
9. If a dependency is incomplete, the prompt materially conflicts with current architecture, or an undefined product decision is required: set/report `NEEDS_REVIEW` and stop. Do not guess.
10. Mark only the selected task `in_progress`.
11. Implement only that task.
12. Run the task's required focused tests and repository checks.
13. Fix implementation-caused failures when behavior is already defined.
14. If validation cannot pass without changing product requirements or safety policy, mark/report `NEEDS_REVIEW` and stop.
15. On success, mark the selected task `done` in `queue.yaml`.
16. Commit production changes, tests, and queue-state changes together.
17. Push `main` normally.
18. Verify the push succeeded.
19. **Exit the session. Do not inspect or implement the next task.**

## Automated local runner

Use:

```bash
bash scripts/run-implementation-queue.sh
```

The runner:

1. requires branch `main` and a clean working tree;
2. pulls `origin/main`;
3. finds the next queued task;
4. launches a fresh non-interactive Codex process for exactly that task;
5. waits for the session to exit;
6. verifies the task reached `done`;
7. commits the task changes using its `expected_commit` message;
8. pushes `main`;
9. starts another fresh Codex process for the next queued task.

### Automation-mode Git override

When launched by `scripts/run-implementation-queue.sh`:

- the **host runner owns Git transport**;
- Codex must not commit, push, rebase, merge, switch branches, or force-push;
- the host runner performs `git pull --ff-only`, the final task commit, and `git push origin main`;
- task-level Git instructions are superseded only for those Git operations;
- all implementation, safety, scope, and validation requirements in the task prompt still apply.

The runner starts Codex with:

- a fresh non-interactive session;
- ephemeral session storage;
- workspace-write sandboxing;
- unattended approvals;
- network enabled for the workspace sandbox.

If Codex exits non-zero, a task reaches `needs_review`, a task does not reach `done`, or repository state is inconsistent, the runner stops immediately instead of starting the next task.

### Native Electron validation environment

The Codex workspace/sandbox may be unable to launch Electron even when the same
working tree launches normally from the owner's macOS host session.

A native Electron launch failure is classified as
`VALIDATION_ENVIRONMENT_UNAVAILABLE` rather than an implementation failure only
when all of the following are true:

- the task otherwise passes its deterministic tests/build/static validation;
- a control probe shows Electron itself cannot execute in the Codex environment
  before DocNest application behavior is meaningfully exercised (for example,
  the Electron executable aborts even for `--version`);
- there is no test, build, source-level, safety, or product-contract evidence of
  an implementation defect;
- the limitation and the unverified native checks are recorded in the task's
  validation report when the task requires a report.

When those conditions are met, the unavailable native Electron check alone must
not set the task to `needs_review`. Continue the remaining deterministic
validation and the task may reach `done`.

This exception is deliberately narrow. Do **not** use it for:

- an Electron process that launches successfully and then exposes a DocNest
  failure;
- a failing packaged/helper/resource check that can execute in the environment;
- test/build/typecheck/static-validation failures;
- filesystem-safety ambiguity;
- unresolved product or architecture decisions;
- missing required implementation.

Those conditions still require correction or `needs_review` according to the
task prompt.

Runner logs are stored outside the repository under the system temporary directory by default.

## Safety rules

- Never force-push, rewrite shared history, or silently discard changes.
- Never execute more than one implementation task in a Codex session.
- Never execute tasks out of dependency order.
- Never broaden a task into later roadmap work.
- Never use future task prompts as authority for changing the current task.
- Preserve safety invariants around local files, conflict protection, project ownership, filesystem boundaries, and credentials.
- A prompt's `prepared_against` SHA is context, not a requirement that HEAD remain identical.
- Current code after completed dependencies is authoritative.
- Minor implementation adaptation is allowed when it preserves the defined behavior.
- Material architecture or requirement conflicts require `NEEDS_REVIEW`.

## Starting a manual session

For a manually started session, use:

```text
Read AGENTS.md, agents/integration/AGENTS.md,
agents/integration/implementation-queue/README.md,
and agents/integration/implementation-queue/queue.yaml.

Execute exactly one dependency-safe queued task according to the queue rules.
After that task is validated, committed, pushed, and marked done, exit.
Do not start the next task in this session.
```

For full automation, use the local runner instead.

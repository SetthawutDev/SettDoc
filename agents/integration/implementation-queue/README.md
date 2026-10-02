# DocNest Implementation Queue

This directory is the execution handoff between the project owner/ChatGPT architecture workflow and Codex implementation.

## Ownership

- GitHub `main`: source of truth for production code.
- ChatGPT/project owner: requirements analysis, architecture decisions, task boundaries, prompt preparation, and review.
- Codex: implement the next eligible task, test it, commit it, push it, and continue only when the next task is dependency-safe.

Always read the repository root `AGENTS.md` and `agents/integration/AGENTS.md` first when working on `main`.

## Queue state

`queue.yaml` is the canonical queue state.

Statuses:
- `external_in_progress`: task is already running outside this queue.
- `queued`: eligible once every dependency is `done`.
- `in_progress`: current local task. This state may exist only in the working tree until completion.
- `done`: implemented, validated, committed, and pushed.
- `needs_review`: stop automation and return control to the owner/ChatGPT.

## Codex runner

When instructed to execute this queue:

1. Require a clean working tree.
2. Confirm branch is `main`.
3. Run `git pull --ff-only origin main`.
4. Read `AGENTS.md`, `agents/integration/AGENTS.md`, this file, and `queue.yaml`.
5. Select the first `queued` task whose dependencies are all `done`.
6. Read only that task file plus repository code needed to implement it.
7. Perform the task preflight before editing.
8. If the prompt is materially incompatible with current architecture, a dependency is incomplete, or an undefined product decision is required: stop and report `NEEDS_REVIEW`. Do not guess.
9. Mark the task `in_progress` in the local `queue.yaml`.
10. Implement only that task.
11. Run the task's required focused tests and repository checks.
12. If implementation-caused validation fails, fix it. If it cannot be fixed without changing product requirements, stop without pushing.
13. On success, mark the task `done` in `queue.yaml`, record its commit message, then commit production changes, tests, and queue state together.
14. Push `main` normally. Never force-push.
15. Run `git pull --ff-only origin main` again.
16. Continue with the next dependency-safe `queued` task.
17. Stop after the final queued task or on any `NEEDS_REVIEW` condition.

## Safety rules

- Never force-push, rewrite shared history, or silently discard changes.
- Never execute tasks out of dependency order.
- Never broaden a task into later roadmap work.
- Never use future task prompts as authority for changing the current task.
- Preserve existing safety invariants around local files, conflict protection, project ownership, and credentials.
- A prompt's `prepared_against` SHA is context, not a requirement that HEAD remain identical. Current code is authoritative after dependencies complete.
- Minor implementation adaptation to current code is allowed. Material architecture or requirement conflicts require `NEEDS_REVIEW`.
- Commit and push after each task before starting the next one.

## Starting the runner

After this queue has been activated on `main`, the owner can give Codex:

```text
Read agents/integration/implementation-queue/README.md and queue.yaml.
Execute the implementation queue exactly as defined there.
Start with the first dependency-safe queued task.
```


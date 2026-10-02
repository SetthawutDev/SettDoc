# DocNest Implementation Queue

This directory is the handoff between the project owner/ChatGPT architecture workflow and Codex implementation.

## Ownership

- GitHub `main`: source of truth for production code.
- ChatGPT/project owner: requirements analysis, architecture decisions, task boundaries, prompt preparation, and review.
- Codex: implement exactly one eligible task per session, validate it, commit it, push it, update queue state, then exit.

Always read `AGENTS.md` and `agents/integration/AGENTS.md` first when working on `main`.

## Session policy

**One Codex session = one implementation task.**

A Codex session must never continue directly into the next queued task.

Required lifecycle:

```text
fresh Codex session
→ pull latest main
→ select one eligible task
→ implement
→ test
→ mark done
→ commit
→ push
→ exit
```

The next task must start in a **new Codex session** so its context comes from current GitHub state and its own prompt, not from the previous task conversation.

Session creation is controlled outside the current Codex session by the owner or an external runner. Codex must not attempt to simulate a fresh top-level session with subagents or by continuing the same conversation.

## Queue state

`queue.yaml` is the canonical queue state.

Statuses:

- `external_in_progress`: task is already running outside this queue.
- `queued`: eligible once every dependency is `done`.
- `in_progress`: current task in the active Codex session.
- `done`: implemented, validated, committed, and pushed.
- `needs_review`: stop and return control to the owner/ChatGPT.

## Codex session runner

When a fresh Codex session is instructed to execute the queue:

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
14. If validation cannot pass without changing product requirements or safety policy, stop with `NEEDS_REVIEW` and do not push an incomplete implementation.
15. On success, mark the selected task `done` in `queue.yaml`.
16. Commit production changes, tests, and queue-state changes together.
17. Push `main` normally.
18. Verify the push succeeded.
19. **Exit the session. Do not inspect or implement the next task.**

The next queued task is intentionally handled by a new Codex session.

## Safety rules

- Never force-push, rewrite shared history, or silently discard changes.
- Never execute more than one implementation task in a session.
- Never execute tasks out of dependency order.
- Never broaden a task into later roadmap work.
- Never use future task prompts as authority for changing the current task.
- Preserve safety invariants around local files, conflict protection, project ownership, filesystem boundaries, and credentials.
- A prompt's `prepared_against` SHA is context, not a requirement that HEAD remain identical.
- Current code after completed dependencies is authoritative.
- Minor implementation adaptation is allowed when it preserves the defined behavior.
- Material architecture or requirement conflicts require `NEEDS_REVIEW`.

## Starting each session

For every eligible task, start a new Codex session with the same bootstrap instruction:

```text
Read AGENTS.md, agents/integration/AGENTS.md,
agents/integration/implementation-queue/README.md,
and agents/integration/implementation-queue/queue.yaml.

Execute exactly one dependency-safe queued task according to the queue rules.
After that task is validated, committed, pushed, and marked done, exit.
Do not start the next task in this session.
```

The owner/external runner then starts another fresh Codex session for the next eligible task.

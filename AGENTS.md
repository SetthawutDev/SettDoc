# DocNest — Shared Agent Instructions

DocNest is a macOS desktop application that mirrors Notion
projects into local Markdown directories.

## Repository rules

- One repository, three isolated Git worktrees.
- Each agent must work only in its assigned directories.
- Agents must not communicate or merge branches directly.
- The project owner controls integration and main.
- Keep production code, design, views and documentation separate.
- Do not invent or change shared API contracts without approval.
- Never commit credentials or private user data.

## Agent selection

Before starting work, identify the current Git branch.

- dev/backend: Read agents/backend/AGENTS.md
- dev/frontend: Read agents/frontend/AGENTS.md
- main: Read agents/integration/AGENTS.md

If the branch is unrecognized, stop and ask the owner.

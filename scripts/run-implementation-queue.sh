#!/usr/bin/env bash
set -euo pipefail

ROOT="$(git rev-parse --show-toplevel 2>/dev/null || true)"
if [[ -z "$ROOT" ]]; then
  echo "ERROR: run this from inside the DocNest Git repository." >&2
  exit 2
fi

cd "$ROOT"

QUEUE="agents/integration/implementation-queue/queue.yaml"
LOG_DIR="${CODEX_QUEUE_LOG_DIR:-${TMPDIR:-/tmp}/docnest-codex-queue}"
mkdir -p "$LOG_DIR"

if [[ ! -f "$QUEUE" ]]; then
  echo "ERROR: queue file not found: $QUEUE" >&2
  exit 2
fi

if ! command -v codex >/dev/null 2>&1; then
  echo "ERROR: Codex CLI is not installed or not on PATH." >&2
  exit 2
fi

if [[ "$(git branch --show-current)" != "main" ]]; then
  echo "ERROR: queue automation must run on branch main." >&2
  exit 2
fi

if [[ -n "$(git status --porcelain)" ]]; then
  echo "ERROR: working tree must be clean before queue automation starts." >&2
  git status --short
  exit 2
fi

next_queued_task() {
  awk '
    /^  - id: / {
      id=$3
      status=""
    }
    /^    status: / {
      status=$2
    }
    /^    expected_commit: / && status=="queued" {
      message=$0
      sub(/^[[:space:]]*expected_commit:[[:space:]]*/, "", message)
      gsub(/^"|"$/, "", message)
      print id "|" message
      exit
    }
  ' "$QUEUE"
}

task_status() {
  local wanted="$1"
  awk -v wanted="$wanted" '
    /^  - id: / {
      id=$3
    }
    id==wanted && /^    status: / {
      print $2
      exit
    }
  ' "$QUEUE"
}

has_needs_review() {
  grep -Eq '^[[:space:]]+status:[[:space:]]+needs_review[[:space:]]*$' "$QUEUE"
}

echo "DocNest implementation queue automation"
echo "Repository: $ROOT"
echo "Logs: $LOG_DIR"
echo

while true; do
  if [[ -n "$(git status --porcelain)" ]]; then
    echo "STOP: working tree became dirty outside a completed queue task." >&2
    git status --short
    exit 1
  fi

  git pull --ff-only origin main

  if has_needs_review; then
    echo "STOP: queue contains NEEDS_REVIEW."
    exit 3
  fi

  record="$(next_queued_task)"
  if [[ -z "$record" ]]; then
    echo "Queue complete: no queued tasks remain."
    exit 0
  fi

  task_id="${record%%|*}"
  commit_message="${record#*|}"
  before_head="$(git rev-parse HEAD)"
  stamp="$(date +%Y%m%d-%H%M%S)"
  transcript="$LOG_DIR/${task_id}-${stamp}.log"
  final_message="$LOG_DIR/${task_id}-${stamp}.final.txt"

  echo "Starting fresh Codex session for $task_id"
  echo "Transcript: $transcript"

  prompt="AUTOMATED QUEUE MODE.

Read AGENTS.md, agents/integration/AGENTS.md,
agents/integration/implementation-queue/README.md,
and agents/integration/implementation-queue/queue.yaml.

Execute exactly one dependency-safe queued task according to the queue rules.
The selected task for this run should be $task_id.

Automation-mode Git rule:
- The host runner already pulled origin/main.
- Do not commit, push, rebase, merge, or switch branches.
- Implement and validate exactly one task.
- Mark that task done in queue.yaml only after its required validation passes.
- Follow the Native Electron validation environment policy in the queue README. If Electron itself cannot execute in this Codex environment before DocNest behavior is exercised (for example electron --version aborts), classify only that native launch check as VALIDATION_ENVIRONMENT_UNAVAILABLE; record the limitation, continue deterministic validation, and do not set needs_review solely for that environment failure.
- If requirements are ambiguous, a real test/build/source/safety/product failure remains, or validation cannot otherwise be completed safely, set the task to needs_review and stop.
- After the task is done or needs_review, exit. Do not inspect or start the next task."

  set +e
  codex -a never exec     --ephemeral     --sandbox workspace-write     -c 'sandbox_workspace_write.network_access=true'     -C "$ROOT"     --output-last-message "$final_message"     "$prompt"     </dev/null 2>&1 | tee "$transcript"
  codex_status=${PIPESTATUS[0]}
  set -e

  if [[ "$codex_status" -ne 0 ]]; then
    echo "STOP: Codex exited with status $codex_status during $task_id." >&2
    echo "See: $transcript" >&2
    exit "$codex_status"
  fi

  status="$(task_status "$task_id")"

  if [[ "$status" == "needs_review" ]] || has_needs_review; then
    echo "STOP: $task_id requires review."
    echo "No commit or push was performed by the runner."
    exit 3
  fi

  if [[ "$status" != "done" ]]; then
    echo "STOP: $task_id exited without reaching done (status: ${status:-missing})." >&2
    echo "No commit or push was performed by the runner." >&2
    exit 4
  fi

  if [[ -z "$(git status --porcelain)" ]]; then
    if [[ "$(git rev-parse HEAD)" == "$before_head" ]]; then
      echo "STOP: $task_id reported done but produced no repository changes." >&2
      exit 5
    fi
  else
    git add -A
    if git diff --cached --quiet; then
      echo "STOP: $task_id reported done but there is nothing to commit." >&2
      exit 5
    fi
    git commit -m "$commit_message"
  fi

  git push origin main

  if [[ -n "$(git status --porcelain)" ]]; then
    echo "STOP: working tree is not clean after completing $task_id." >&2
    git status --short
    exit 6
  fi

  echo "Completed and pushed $task_id."
  echo "A new Codex process will be used for the next task."
  echo
done

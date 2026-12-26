/*
 * Purpose: Defines the validated sync schedule commands and snapshots shared across privileged IPC boundaries.
 * Used by:
 *   - apps/desktop/main/src/dashboard-ipc.cjs
 */
"use strict";

// Read-only: no project identifiers, paths, commands, or writer capability.
const SYNC_SCHEDULE_IPC_CHANNEL = "docnest:sync-schedule:get";

module.exports = { SYNC_SCHEDULE_IPC_CHANNEL };

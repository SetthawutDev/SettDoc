/*
 * Purpose: Adapts engine requests to checked publication, ownership inspection, recovery, and cleanup.
 * Used by:
 *   - apps/desktop/main/src/sync-runtime.cjs
 *   - packages/sync-core/src/conflict-resolver.cjs
 *   - packages/sync-core/src/internal/sync-run/shared.cjs
 *   - tests/engine/migration-foundation.test.cjs
 *   - tests/engine/project-cleanup.test.cjs
 *   - tests/engine/runtime-storage-integration.test.cjs
 *   - tests/engine/safe-remaining-storage-mutations.test.cjs
 *   - tests/engine/scheduling-metadata.test.cjs
 *   - tests/helpers/automatic-sync-qa.cjs
 *   - tests/helpers/native-storage.cjs
 *   - tests/integration/desktop-conflicts.test.cjs
 *   - tests/integration/desktop-project-removal.test.cjs
 *   - tests/integration/desktop-shared-sync-queue.test.cjs
 */
const { SafePageCommitter } = require("./safe-page-commit.cjs");

function copy(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function comparePageIds(left, right) {
  if (left.pageId === right.pageId) return 0;
  return left.pageId < right.pageId ? -1 : 1;
}

function normalizeProjectState(input) {
  const hierarchy = [...(input.authoritativeHierarchy || [])]
    .map((page) => ({
      pageId: page.pageId,
      parentPageId: page.parentPageId,
      title: page.title,
    }))
    .sort(comparePageIds);
  const content = [...(input.content || [])]
    .map((page) => ({
      pageId: page.pageId,
      revision: page.revision ?? null,
      pageReferenceIds: [...(page.pageReferenceIds || [])].sort(),
    }))
    .sort(comparePageIds);
  return {
    projectId: input.projectId,
    rootPageId: input.rootPageId,
    authoritativeHierarchy: hierarchy,
    content,
    lastSuccessfulSyncAt: input.lastSuccessfulSyncAt ?? null,
    lastHierarchyDiscovery: input.lastHierarchyDiscovery ?? null,
    lastFullReconciliationAt: input.lastFullReconciliationAt ?? null,
    fullReconciliationGeneration: input.fullReconciliationGeneration ?? 0,
  };
}

class SyncProjectStorage {
  constructor(options = {}) {
    this.safeFilesystemFactory = options.safeFilesystemFactory;
    this.committer = options.committer || new SafePageCommitter(options);
    this.notionAuthoritative = options.notionAuthoritative === true;
    if (this.notionAuthoritative) {
      const { RuntimeStorageState } = require("./runtime-storage-state.cjs");
      this.runtimeState = new RuntimeStorageState(this.committer, { checkpoint: options.policyCheckpoint });
    }
  }

  cleanupProject(input) {
    return this.committer.cleanupProject(input);
  }

  runExclusive(storageRoot, operation) {
    return this.committer.withSyncRunLock(storageRoot, operation);
  }

  async readSchedulingState({ storageRoot, projectId, rootPageId }) {
    const { project: state } = await this.readCommittedMetadata({ storageRoot, projectId, rootPageId });
    return { projectId, rootPageId, lastSuccessfulSyncAt: state.lastSuccessfulSyncAt,
      lastHierarchyDiscovery: state.lastHierarchyDiscovery,
      lastFullReconciliationAt: state.lastFullReconciliationAt };
  }

  // A read-only manifest snapshot for selection/status, never write authority.
  // The engine still uses load(), including recovery and full ownership checks.
  async readCommittedMetadata({ storageRoot, projectId, rootPageId }) {
    const { createReadOnlyFiles } = require("../../platform-macos/src/read-only-files.cjs");
    const { validateManifest } = require("./safe-page-commit.cjs");
    const reader = await createReadOnlyFiles({ rootPath: storageRoot,
      safeFilesystemFactory: this.safeFilesystemFactory });
    let observation;
    try { observation = await reader.readFile(".docnest/manifest.json", { maxBytes: 64 * 1024 * 1024 }); }
    catch (error) {
      // A registered project may not have completed its first synchronization.
      // Match load(): no committed manifest means no successful coverage.
      if (error.code === "FILE_NOT_FOUND") return { status: "ready", pages: [],
        project: normalizeProjectState({ projectId, rootPageId }) };
      throw error;
    }
    const manifest = JSON.parse(observation.bytes.toString("utf8"));
    if (manifest.version !== 1 || !Array.isArray(manifest.pages) || (manifest.projects !== undefined && !Array.isArray(manifest.projects))) {
      throw new Error("Committed scheduling metadata is unavailable.");
    }
    // Validate committed metadata consistency without inspecting page files.
    const projects = (manifest.projects ?? []).filter((item) => item.projectId === projectId);
    validateManifest({ version: 1, pages: manifest.pages, projects });
    if (projects.length > 1 || (projects[0] && projects[0].rootPageId !== rootPageId)) {
      throw new Error("Committed scheduling identity is unavailable.");
    }
    const state = projects[0] ?? normalizeProjectState({ projectId, rootPageId });
    return { status: "ready", project: state, pages: manifest.pages
      .filter((entry) => entry.projectId === projectId).map((entry) => ({ entry })) };
  }

  async load({ storageRoot, projectId, rootPageId }) {
    const root = await this.committer.requireStorageRoot(storageRoot);
    return this.committer.withProjectLock(root, async () => {
      const recovery = await this.committer.recoverLocked(root);
      if (recovery.status === "conflict") {
        return { status: "conflict", reason: recovery.reason, pages: [], project: null };
      }
      const manifest = await this.committer.loadManifest(root);
      if (this.notionAuthoritative && (manifest.pages.some((p) => p.projectId !== projectId)
        || (manifest.projects || []).some((p) => p.projectId !== projectId))) {
        return { status: "conflict", reason: "project_crossing", pages: [], project: null };
      }
      if (this.notionAuthoritative && manifest.pages.some((p) => p.conflict)) {
        return { status: "conflict", reason: "migration_required", pages: [], project: null };
      }
      const safe = this.runtimeState ? await this.runtimeState.metadata.safeFilesystem(root) : null;
      const records = this.runtimeState ? await this.runtimeState.histories(root, safe) : null;
      const pages = [];
      for (const entry of manifest.pages
        .filter((page) => page.projectId === projectId)
        .sort(comparePageIds)) {
        const item = { entry: copy(entry), valid: await this.committer.entryIsActive(root, entry) };
        if (this.runtimeState) {
          try { item.ownershipEvidence = await this.runtimeState.ownership(root, entry, records, safe); }
          catch { item.ownershipError = true; item.valid = false; }
        }
        pages.push(item);
      }
      const stored = (manifest.projects || []).find((project) => project.projectId === projectId);
      const project = stored
        ? copy(stored)
        : normalizeProjectState({ projectId, rootPageId });
      if (project.rootPageId !== rootPageId) {
        return { status: "conflict", reason: "project_root_mismatch", pages, project };
      }
      const pendingCleanup = this.runtimeState ? await this.runtimeState.pending(root, projectId, safe) : [];
      return { status: "ready", pages, project,
        ...(this.runtimeState ? { pendingCleanup, confirmedAbsentPageIds: pendingCleanup
          .filter((candidate) => this.committer.removalAuthorityMatches(manifest, candidate))
          .map((candidate) => candidate.pageId) } : {}) };
    });
  }

  commitBundle(input) {
    return this.committer.commitBundle(input);
  }

  recordConflict(input) {
    if (this.notionAuthoritative) return { status: "unavailable" };
    return this.committer.recordConflict(input);
  }

  deferConflict(input) {
    if (this.notionAuthoritative) return { status: "unavailable" };
    return this.committer.deferConflict(input);
  }

  keepLocal(input) {
    if (this.notionAuthoritative) return { status: "unavailable" };
    return this.committer.keepLocal(input);
  }

  replaceConflictBundle(input) {
    if (this.notionAuthoritative) return { status: "unavailable" };
    return this.committer.replaceConflictBundle(input);
  }

  relocatePage(input) {
    return this.committer.relocatePage(input);
  }

  async applyRemovalCandidate(input) {
    if (this.runtimeState) {
      const { root, safe } = await this.runtimeState.context(input.storageRoot);
      const manifest = await this.runtimeState.metadata.observeManifest(root, safe);
      const entry = manifest?.manifest.pages.find((p) => p.projectId === input.candidate.projectId && p.pageId === input.candidate.pageId);
      if (!entry) return { status: "stale_evidence" };
      const records = await this.runtimeState.histories(root, safe);
      const ownershipEvidence = await this.runtimeState.ownership(root, entry, records, safe);
      return this.committer.removeManagedPage({ ...input, ownershipEvidence });
    }
    return this.committer.removeManagedPage(input);
  }

  async cleanupState({ storageRoot, projectId }) {
    if (!this.runtimeState) return { candidates: [], pendingCount: 0 };
    const { root, safe } = await this.runtimeState.context(storageRoot);
    if (!(await safe.inspectEntry(".docnest")).exists) return { candidates: [], pendingCount: 0 };
    return this.committer.withProjectLock(root, async () => {
      const candidates = await this.runtimeState.pending(root, projectId, safe);
      // After a crash between archive and the replacement page's publication,
      // absence from the managed manifest must not look like a fully synced mirror.
      const current = await this.runtimeState.metadata.observeManifest(root, safe);
      const project = current?.manifest.projects.find((entry) => entry.projectId === projectId);
      const materialized = new Set(current?.manifest.pages
        .filter((entry) => entry.projectId === projectId).map((entry) => entry.pageId) || []);
      const missingPageCount = (project?.authoritativeHierarchy || [])
        .filter((page) => !materialized.has(page.pageId)).length;
      return { candidates, pendingCount: candidates.length, missingPageCount };
    });
  }

  async saveProjectState({ storageRoot, project, removalCandidates }) {
    const normalized = normalizeProjectState(project);
    const root = await this.committer.requireStorageRoot(storageRoot);
    return this.committer.withProjectLock(root, async () => {
      const recovery = await this.committer.recoverLocked(root);
      if (recovery.status === "conflict") return recovery;
      const manifest = await this.committer.loadManifest(root);
      const next = {
        ...manifest,
        projects: [
          ...(manifest.projects || []).filter((item) => item.projectId !== normalized.projectId),
          normalized,
        ].sort((left, right) => left.projectId.localeCompare(right.projectId)),
      };
      if (this.runtimeState) {
        const safe = await this.runtimeState.metadata.safeFilesystem(root);
        if (removalCandidates !== undefined) {
          for (const candidate of removalCandidates) {
            const entry = next.pages.find((p) => p.projectId === candidate.projectId && p.pageId === candidate.pageId);
            if (!this.committer.removalAuthorityMatches(next, candidate) || !this.committer.removalEntryMatches(entry, candidate)) {
              return { status: "conflict", reason: "stale_evidence" };
            }
          }
          await this.runtimeState.persistCleanup(root, normalized, removalCandidates, safe);
        }
        const result = await this.runtimeState.metadata.publishManifest({ storageRoot: root, projectId: project.projectId, manifest: next });
        if (result.status !== "applied" || result.durability === "failed") return { status: "conflict", reason: "recovery_required" };
      } else await this.committer.saveManifest(root, next);
      return { status: "committed" };
    });
  }
}

module.exports = { SyncProjectStorage };

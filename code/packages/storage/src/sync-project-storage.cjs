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
    this.committer = options.committer || new SafePageCommitter(options);
  }

  cleanupProject(input) {
    return this.committer.cleanupProject(input);
  }

  runExclusive(storageRoot, operation) {
    return this.committer.withSyncRunLock(storageRoot, operation);
  }

  async load({ storageRoot, projectId, rootPageId }) {
    const root = await this.committer.requireStorageRoot(storageRoot);
    return this.committer.withProjectLock(root, async () => {
      const recovery = await this.committer.recoverLocked(root);
      if (recovery.status === "conflict") {
        return { status: "conflict", reason: recovery.reason, pages: [], project: null };
      }
      const manifest = await this.committer.loadManifest(root);
      const pages = [];
      for (const entry of manifest.pages
        .filter((page) => page.projectId === projectId)
        .sort(comparePageIds)) {
        pages.push({ entry: copy(entry), valid: await this.committer.entryIsActive(root, entry) });
      }
      const stored = (manifest.projects || []).find((project) => project.projectId === projectId);
      const project = stored
        ? copy(stored)
        : normalizeProjectState({ projectId, rootPageId });
      if (project.rootPageId !== rootPageId) {
        return { status: "conflict", reason: "project_root_mismatch", pages, project };
      }
      return { status: "ready", pages, project };
    });
  }

  commitBundle(input) {
    return this.committer.commitBundle(input);
  }

  recordConflict(input) {
    return this.committer.recordConflict(input);
  }

  deferConflict(input) {
    return this.committer.deferConflict(input);
  }

  keepLocal(input) {
    return this.committer.keepLocal(input);
  }

  replaceConflictBundle(input) {
    return this.committer.replaceConflictBundle(input);
  }

  relocatePage(input) {
    return this.committer.relocatePage(input);
  }

  applyRemovalCandidate(input) {
    return this.committer.removeManagedPage(input);
  }

  async saveProjectState({ storageRoot, project }) {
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
      await this.committer.saveManifest(root, next);
      return { status: "committed" };
    });
  }
}

module.exports = { SyncProjectStorage };

const { withJournalReadCache } = require("./journal-read-cache.cjs");
const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const {
  validatePersistedSourceMap,
  validateSourceMapForMarkdown,
} = require("../../sync-core/src/source-map.cjs");
const { validateAssetPlan } = require("../../sync-core/src/asset-planner.cjs");
const { createAssetCandidate } = require("../../sync-core/src/asset-candidate.cjs");
const { createProjectHierarchy } = require("../../sync-core/src/hierarchy-path-planner.cjs");

const STATE_DIRECTORY = ".docnest";
const MANIFEST_FILE = "manifest.json";
const INTENT_FILE = "page-commit-intent.json";
const LOCK_FILE = "page-commit.lock";
const RUN_LOCK_FILE = "sync-run.lock";
const HASH_PATTERN = /^[a-f0-9]{64}$/;
const CONFLICT_STATES = new Set(["unresolved", "keep_local"]);
const MANIFEST_ASSET_KEYS = new Set([
  "referenceId",
  "sourceBlockId",
  "targetRelativePath",
  "contentHash",
  "required",
]);
const CONFLICT_ASSET_KEYS = new Set([
  "referenceId",
  "targetRelativePath",
  "observedLocalHash",
]);
const LEGACY_UNSAFE_STORAGE_MUTATION_TEST_TOKEN = Symbol("legacy unsafe storage mutation test token");

class SafePageCommitError extends Error {
  constructor(code, message, options = {}) {
    super(message, options);
    this.name = "SafePageCommitError";
    this.code = code;
  }
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function isMissing(error) {
  return error?.code === "ENOENT";
}

function normalizeRelativePath(relativePath, options = {}) {
  if (typeof relativePath !== "string" || relativePath.length === 0) {
    throw new SafePageCommitError("INVALID_CANDIDATE", "The target path is required.");
  }
  if (relativePath.includes("\0") || path.isAbsolute(relativePath)) {
    throw new SafePageCommitError("UNSAFE_PATH", "The target path must be relative and contained.");
  }

  const normalized = path.normalize(relativePath);
  if (normalized === "." || normalized === ".." || normalized.startsWith(`..${path.sep}`)) {
    throw new SafePageCommitError("UNSAFE_PATH", "The target path must be relative and contained.");
  }
  if (!options.allowStateDirectory && normalized.split(path.sep)[0] === STATE_DIRECTORY) {
    throw new SafePageCommitError("UNSAFE_PATH", "The target path uses a reserved storage location.");
  }
  return normalized;
}

function snapshotCandidate(candidate) {
  if (!candidate || typeof candidate !== "object") {
    throw new SafePageCommitError("INVALID_CANDIDATE", "A page candidate is required.");
  }
  for (const field of ["projectId", "pageId", "generatedHash"]) {
    if (typeof candidate[field] !== "string" || candidate[field].length === 0) {
      throw new SafePageCommitError("INVALID_CANDIDATE", `The candidate ${field} is required.`);
    }
  }
  if (typeof candidate.markdown !== "string") {
    throw new SafePageCommitError("INVALID_CANDIDATE", "The candidate markdown must be a string.");
  }
  if (!HASH_PATTERN.test(candidate.generatedHash)) {
    throw new SafePageCommitError("INVALID_CANDIDATE", "The candidate hash is invalid.");
  }
  if (sha256(candidate.markdown) !== candidate.generatedHash) {
    throw new SafePageCommitError("INVALID_CANDIDATE", "The candidate hash does not match its content.");
  }

  let sourceMap;
  try {
    sourceMap = validateSourceMapForMarkdown(candidate.sourceMap, {
      notionPageId: candidate.pageId,
      markdown: candidate.markdown,
      markdownHash: candidate.generatedHash,
    });
  } catch (error) {
    throw new SafePageCommitError("INVALID_CANDIDATE", "The candidate source map is invalid.", { cause: error });
  }

  return Object.freeze({
    projectId: candidate.projectId,
    pageId: candidate.pageId,
    targetRelativePath: normalizeRelativePath(candidate.targetRelativePath),
    markdown: candidate.markdown,
    generatedHash: candidate.generatedHash,
    sourceMap,
  });
}

function emptyManifest() {
  return { version: 1, pages: [], projects: [] };
}

function validateOptionalTimestamp(value, name) {
  if (value !== null && (typeof value !== "string" || value.length === 0)) {
    throw new SafePageCommitError("INVALID_MANIFEST", `${name} is invalid.`);
  }
}

function validateProjectState(project) {
  const allowedKeys = new Set([
    "projectId",
    "rootPageId",
    "authoritativeHierarchy",
    "content",
    "lastSuccessfulSyncAt",
    "lastHierarchyDiscovery",
    "lastFullReconciliationAt",
    "fullReconciliationGeneration",
  ]);
  if (!project || typeof project !== "object" || Array.isArray(project)
    || Object.keys(project).some((key) => !allowedKeys.has(key))
    || typeof project.projectId !== "string" || !project.projectId
    || typeof project.rootPageId !== "string" || !project.rootPageId
    || !Array.isArray(project.authoritativeHierarchy)
    || !Array.isArray(project.content)
    || !Number.isInteger(project.fullReconciliationGeneration ?? 0)
    || (project.fullReconciliationGeneration ?? 0) < 0) {
    throw new SafePageCommitError("INVALID_MANIFEST", "A project reconciliation entry is invalid.");
  }
  validateOptionalTimestamp(project.lastSuccessfulSyncAt ?? null, "lastSuccessfulSyncAt");
  validateOptionalTimestamp(project.lastFullReconciliationAt ?? null, "lastFullReconciliationAt");
  if (project.lastHierarchyDiscovery !== null && project.lastHierarchyDiscovery !== undefined) {
    const evidence = project.lastHierarchyDiscovery;
    if (!evidence || typeof evidence !== "object" || Array.isArray(evidence)
      || Object.keys(evidence).some((key) => key !== "completedAt" && key !== "complete" && key !== "successfulCompletedAt")
      || typeof evidence.completedAt !== "string" || !evidence.completedAt
      || typeof evidence.complete !== "boolean") {
      throw new SafePageCommitError("INVALID_MANIFEST", "Hierarchy discovery evidence is invalid.");
    }
    validateOptionalTimestamp(evidence.successfulCompletedAt ?? null, "successfulCompletedAt");
  }

  const hierarchyIds = new Set();
  for (const page of project.authoritativeHierarchy) {
    if (!page || typeof page !== "object" || Array.isArray(page)
      || Object.keys(page).some((key) => !["pageId", "parentPageId", "title"].includes(key))
      || typeof page.pageId !== "string" || !page.pageId
      || (page.parentPageId !== null
        && (typeof page.parentPageId !== "string" || !page.parentPageId))
      || typeof page.title !== "string"
      || hierarchyIds.has(page.pageId)) {
      throw new SafePageCommitError("INVALID_MANIFEST", "Project hierarchy state is invalid.");
    }
    hierarchyIds.add(page.pageId);
  }
  if (project.authoritativeHierarchy.length > 0) {
    try {
      const hierarchy = createProjectHierarchy({ pages: project.authoritativeHierarchy });
      if (hierarchy.rootPageId !== project.rootPageId) throw new Error("root mismatch");
    } catch (error) {
      throw new SafePageCommitError(
        "INVALID_MANIFEST",
        "Project hierarchy state is invalid.",
        { cause: error },
      );
    }
  }

  const contentIds = new Set();
  for (const page of project.content) {
    if (!page || typeof page !== "object" || Array.isArray(page)
      || Object.keys(page).some((key) => !["pageId", "revision", "pageReferenceIds"].includes(key))
      || typeof page.pageId !== "string" || !page.pageId
      || (page.revision !== null && (typeof page.revision !== "string" || !page.revision))
      || !Array.isArray(page.pageReferenceIds)
      || page.pageReferenceIds.some((value) => typeof value !== "string" || !value)
      || new Set(page.pageReferenceIds).size !== page.pageReferenceIds.length
      || contentIds.has(page.pageId)) {
      throw new SafePageCommitError("INVALID_MANIFEST", "Project content state is invalid.");
    }
    contentIds.add(page.pageId);
  }
}

function validateManifest(value) {
  if (!value || value.version !== 1 || !Array.isArray(value.pages)) {
    throw new SafePageCommitError("INVALID_MANIFEST", "The committed manifest is invalid.");
  }
  if (Object.keys(value).some((key) => !["version", "pages", "projects"].includes(key))) {
    throw new SafePageCommitError("INVALID_MANIFEST", "The committed manifest has unsupported metadata.");
  }

  const identities = new Set();
  const managedPaths = new Set();
  const allowedEntryKeys = new Set([
    "projectId",
    "pageId",
    "ownershipId",
    "targetRelativePath",
    "generatedHash",
    "sourceMap",
    "assets",
    "conflict",
  ]);
  for (const entry of value.pages) {
    if (!entry || typeof entry !== "object"
      || typeof entry.projectId !== "string" || !entry.projectId
      || typeof entry.pageId !== "string" || !entry.pageId
      || (entry.ownershipId !== undefined
        && (typeof entry.ownershipId !== "string" || !entry.ownershipId))
      || typeof entry.targetRelativePath !== "string" || !entry.targetRelativePath
      || !HASH_PATTERN.test(entry.generatedHash || "")) {
      throw new SafePageCommitError("INVALID_MANIFEST", "The committed manifest contains an invalid page entry.");
    }
    if (Object.keys(entry).some((key) => !allowedEntryKeys.has(key))) {
      throw new SafePageCommitError("INVALID_MANIFEST", "A committed page entry contains unsupported metadata.");
    }
    normalizeRelativePath(entry.targetRelativePath);
    const pagePathKey = assetPathKey(entry.targetRelativePath);
    if (managedPaths.has(pagePathKey)) {
      throw new SafePageCommitError("INVALID_MANIFEST", "Committed managed paths must be unique.");
    }
    managedPaths.add(pagePathKey);
    if (entry.sourceMap !== undefined) {
      try {
        validatePersistedSourceMap(entry.sourceMap);
      } catch (error) {
        throw new SafePageCommitError("INVALID_MANIFEST", "A committed source map is invalid.", { cause: error });
      }
      if (entry.sourceMap.notionPageId !== entry.pageId
        || entry.sourceMap.markdownHash !== entry.generatedHash) {
        throw new SafePageCommitError("INVALID_MANIFEST", "A committed source map does not match its page entry.");
      }
    }
    if (entry.assets !== undefined) {
      if (!Array.isArray(entry.assets)) {
        throw new SafePageCommitError("INVALID_MANIFEST", "A committed asset list is invalid.");
      }
      const assetPaths = new Set();
      const requiredReferences = new Set();
      for (const asset of entry.assets) {
        if (!asset || typeof asset !== "object"
          || Object.keys(asset).some((key) => !MANIFEST_ASSET_KEYS.has(key))
          || Object.keys(asset).length !== MANIFEST_ASSET_KEYS.size
          || typeof asset.referenceId !== "string" || !asset.referenceId
          || typeof asset.sourceBlockId !== "string" || !asset.sourceBlockId
          || typeof asset.targetRelativePath !== "string" || !asset.targetRelativePath
          || !HASH_PATTERN.test(asset.contentHash || "")
          || typeof asset.required !== "boolean") {
          throw new SafePageCommitError("INVALID_MANIFEST", "A committed asset entry is invalid.");
        }
        const assetPath = normalizeRelativePath(asset.targetRelativePath);
        const pathKey = assetPath.normalize("NFC").toLocaleLowerCase("en-US");
        if (assetPaths.has(pathKey)) {
          throw new SafePageCommitError("INVALID_MANIFEST", "Committed asset paths must be unique.");
        }
        if (managedPaths.has(pathKey)) {
          throw new SafePageCommitError("INVALID_MANIFEST", "Committed managed paths must be unique.");
        }
        if (asset.required && requiredReferences.has(asset.referenceId)) {
          throw new SafePageCommitError("INVALID_MANIFEST", "Required asset identities must be unique.");
        }
        assetPaths.add(pathKey);
        managedPaths.add(pathKey);
        if (asset.required) requiredReferences.add(asset.referenceId);
      }
    }
    if (entry.conflict !== undefined) validateConflictState(entry.conflict, entry);
    const identity = JSON.stringify([entry.projectId, entry.pageId]);
    if (identities.has(identity)) {
      throw new SafePageCommitError("INVALID_MANIFEST", "The committed manifest contains a duplicate page entry.");
    }
    identities.add(identity);
  }
  if (value.projects !== undefined) {
    if (!Array.isArray(value.projects)) {
      throw new SafePageCommitError("INVALID_MANIFEST", "Project reconciliation state is invalid.");
    }
    const projectIds = new Set();
    for (const project of value.projects) {
      validateProjectState(project);
      if (projectIds.has(project.projectId)) {
        throw new SafePageCommitError("INVALID_MANIFEST", "Project reconciliation identities must be unique.");
      }
      projectIds.add(project.projectId);
      const committedIds = new Set(value.pages
        .filter((page) => page.projectId === project.projectId)
        .map((page) => page.pageId));
      if (project.content.some((page) => !committedIds.has(page.pageId))) {
        throw new SafePageCommitError(
          "INVALID_MANIFEST",
          "Project content state must describe committed page output.",
        );
      }
    }
  }
  return value;
}

function validateObservedHash(value, name) {
  if (value !== null && !HASH_PATTERN.test(value || "")) {
    throw new SafePageCommitError("INVALID_MANIFEST", `${name} is invalid.`);
  }
}

function validateConflictState(conflict, entry) {
  const allowedKeys = new Set([
    "state",
    "ownershipId",
    "generatedHash",
    "observedLocalHash",
    "observedAssets",
  ]);
  if (!conflict || typeof conflict !== "object" || Array.isArray(conflict)
    || Object.keys(conflict).some((key) => !allowedKeys.has(key))
    || Object.keys(conflict).length !== allowedKeys.size
    || !CONFLICT_STATES.has(conflict.state)
    || typeof conflict.ownershipId !== "string" || !conflict.ownershipId
    || !HASH_PATTERN.test(conflict.generatedHash || "")
    || !Array.isArray(conflict.observedAssets)
    || conflict.ownershipId !== entry.ownershipId
    || conflict.generatedHash !== entry.generatedHash) {
    throw new SafePageCommitError("INVALID_MANIFEST", "A committed conflict state is invalid.");
  }
  validateObservedHash(conflict.observedLocalHash, "conflict.observedLocalHash");
  const expectedAssets = new Map(manifestAssets(entry).map((asset) => [
    JSON.stringify([asset.referenceId, normalizeRelativePath(asset.targetRelativePath)]),
    asset,
  ]));
  const observed = new Set();
  for (const asset of conflict.observedAssets) {
    if (!asset || typeof asset !== "object" || Array.isArray(asset)
      || Object.keys(asset).some((key) => !CONFLICT_ASSET_KEYS.has(key))
      || Object.keys(asset).length !== CONFLICT_ASSET_KEYS.size
      || typeof asset.referenceId !== "string" || !asset.referenceId
      || typeof asset.targetRelativePath !== "string" || !asset.targetRelativePath) {
      throw new SafePageCommitError("INVALID_MANIFEST", "A committed conflict asset state is invalid.");
    }
    validateObservedHash(asset.observedLocalHash, "conflict asset observedLocalHash");
    const key = JSON.stringify([
      asset.referenceId,
      normalizeRelativePath(asset.targetRelativePath),
    ]);
    if (!expectedAssets.has(key) || observed.has(key)) {
      throw new SafePageCommitError("INVALID_MANIFEST", "A committed conflict asset state is invalid.");
    }
    observed.add(key);
  }
  if (observed.size !== expectedAssets.size) {
    throw new SafePageCommitError("INVALID_MANIFEST", "A committed conflict asset snapshot is incomplete.");
  }
}

function manifestAssets(entry) {
  return Array.isArray(entry?.assets) ? entry.assets : [];
}

function findEntry(manifest, projectId, pageId) {
  return manifest.pages.find((entry) => entry.projectId === projectId && entry.pageId === pageId) || null;
}

function conflictIdentityMatches(actual, expected) {
  return actual !== undefined && JSON.stringify(actual) === JSON.stringify(expected);
}

function withEntry(manifest, nextEntry) {
  return {
    ...manifest,
    version: 1,
    pages: [
      ...manifest.pages.filter((entry) =>
        entry.projectId !== nextEntry.projectId || entry.pageId !== nextEntry.pageId),
      nextEntry,
    ],
  };
}

function withoutEntryAndContent(manifest, projectId, pageId) {
  return {
    ...manifest,
    pages: manifest.pages.filter((entry) =>
      entry.projectId !== projectId || entry.pageId !== pageId),
    projects: (manifest.projects || []).map((project) => project.projectId === projectId
      ? { ...project, content: project.content.filter((page) => page.pageId !== pageId) }
      : project),
  };
}

function requireRemovalIdentity(value, name) {
  if (typeof value !== "string" || !value || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new SafePageCommitError("INVALID_REMOVAL_CANDIDATE", `${name} is invalid.`);
  }
  return value;
}

function normalizeRemovalAssets(input) {
  if (!Array.isArray(input)) {
    throw new SafePageCommitError("INVALID_REMOVAL_CANDIDATE", "Removal asset ownership is required.");
  }
  const assets = input.map((asset) => {
    if (!asset || typeof asset !== "object" || Array.isArray(asset)
      || Object.keys(asset).some((key) => !MANIFEST_ASSET_KEYS.has(key))
      || Object.keys(asset).length !== MANIFEST_ASSET_KEYS.size
      || !HASH_PATTERN.test(asset.contentHash || "")
      || typeof asset.required !== "boolean") {
      throw new SafePageCommitError("INVALID_REMOVAL_CANDIDATE", "Removal asset ownership is invalid.");
    }
    return {
      referenceId: requireRemovalIdentity(asset.referenceId, "asset.referenceId"),
      sourceBlockId: requireRemovalIdentity(asset.sourceBlockId, "asset.sourceBlockId"),
      targetRelativePath: normalizeRelativePath(asset.targetRelativePath),
      contentHash: asset.contentHash,
      required: asset.required,
    };
  });
  return assets.sort((left, right) => {
    const leftKey = `${left.targetRelativePath}\u0000${left.referenceId}`;
    const rightKey = `${right.targetRelativePath}\u0000${right.referenceId}`;
    return leftKey === rightKey ? 0 : leftKey < rightKey ? -1 : 1;
  });
}

function snapshotRemovalCandidate(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)
    || Object.keys(input).some((key) => ![
      "projectId", "pageId", "priorManagedPath", "priorCommitted", "evidence",
    ].includes(key))) {
    throw new SafePageCommitError("INVALID_REMOVAL_CANDIDATE", "Removal evidence is invalid.");
  }
  const projectId = requireRemovalIdentity(input.projectId, "projectId");
  const pageId = requireRemovalIdentity(input.pageId, "pageId");
  const priorManagedPath = normalizeRelativePath(input.priorManagedPath);
  const prior = input.priorCommitted;
  if (!prior || typeof prior !== "object" || Array.isArray(prior)
    || Object.keys(prior).some((key) => ![
      "generatedHash", "ownershipId", "validAtRunStart", "assets",
    ].includes(key))
    || !HASH_PATTERN.test(prior.generatedHash || "")
    || typeof prior.validAtRunStart !== "boolean") {
    throw new SafePageCommitError("INVALID_REMOVAL_CANDIDATE", "Prior committed ownership is invalid.");
  }
  const ownershipId = requireRemovalIdentity(prior.ownershipId, "priorCommitted.ownershipId");
  const assets = normalizeRemovalAssets(prior.assets);
  try {
    validateManifest({
      version: 1,
      pages: [{
        projectId,
        pageId,
        ownershipId,
        targetRelativePath: priorManagedPath,
        generatedHash: prior.generatedHash,
        ...(assets.length > 0 ? { assets } : {}),
      }],
    });
  } catch (error) {
    throw new SafePageCommitError(
      "INVALID_REMOVAL_CANDIDATE",
      "Prior committed ownership is invalid.",
      { cause: error },
    );
  }
  const evidence = input.evidence;
  if (!evidence || typeof evidence !== "object" || Array.isArray(evidence)
    || Object.keys(evidence).some((key) => ![
      "mode", "rootPageId", "completedAt", "hierarchyComplete", "generation",
    ].includes(key))
    || evidence.mode !== "full"
    || evidence.hierarchyComplete !== true
    || typeof evidence.completedAt !== "string" || !evidence.completedAt
    || !Number.isInteger(evidence.generation) || evidence.generation <= 0) {
    throw new SafePageCommitError("INVALID_REMOVAL_CANDIDATE", "Full reconciliation evidence is invalid.");
  }
  const rootPageId = requireRemovalIdentity(evidence.rootPageId, "evidence.rootPageId");
  return Object.freeze({
    projectId,
    pageId,
    priorManagedPath,
    priorCommitted: Object.freeze({
      generatedHash: prior.generatedHash,
      ownershipId,
      validAtRunStart: prior.validAtRunStart,
      assets: Object.freeze(assets.map((asset) => Object.freeze(asset))),
    }),
    evidence: Object.freeze({
      mode: "full",
      rootPageId,
      completedAt: evidence.completedAt,
      hierarchyComplete: true,
      generation: evidence.generation,
    }),
  });
}

function snapshotBundle(candidate, assetPlan, assetCandidates) {
  const page = snapshotCandidate(candidate);
  let plan;
  try {
    plan = validateAssetPlan(assetPlan);
  } catch (error) {
    throw new SafePageCommitError("INVALID_ASSET_PLAN", "The asset plan is invalid.", { cause: error });
  }
  if (plan.pageId !== page.pageId
    || normalizeRelativePath(plan.pageRelativeMarkdownPath) !== page.targetRelativePath) {
    throw new SafePageCommitError("INVALID_ASSET_PLAN", "The asset plan does not match the page candidate.");
  }
  if (!Array.isArray(assetCandidates)) {
    throw new SafePageCommitError("INVALID_ASSET_CANDIDATE", "Asset candidates must be an array.");
  }
  const plannedByReference = new Map(plan.assets.map((asset) => [asset.referenceId, asset]));
  const candidatesByReference = new Map();
  for (const input of assetCandidates) {
    let asset;
    try {
      asset = createAssetCandidate(input);
    } catch (error) {
      throw new SafePageCommitError(
        "INVALID_ASSET_CANDIDATE",
        "An asset candidate is invalid.",
        { cause: error },
      );
    }
    const planned = plannedByReference.get(asset.referenceId);
    if (!planned
      || planned.sourceBlockId !== asset.sourceBlockId
      || normalizeRelativePath(planned.targetRelativePath) !== normalizeRelativePath(asset.targetRelativePath)) {
      throw new SafePageCommitError(
        "INVALID_ASSET_CANDIDATE",
        "An asset candidate does not match the asset plan.",
      );
    }
    if (candidatesByReference.has(asset.referenceId)) {
      throw new SafePageCommitError("INVALID_ASSET_CANDIDATE", "Asset candidates contain a duplicate identity.");
    }
    candidatesByReference.set(asset.referenceId, asset);
  }
  return Object.freeze({ page, plan, candidatesByReference });
}

function snapshotConflictDecision(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)
    || Object.keys(input).some((key) => !["projectId", "pageId", "conflict"].includes(key))
    || typeof input.projectId !== "string" || !input.projectId
    || typeof input.pageId !== "string" || !input.pageId
    || !input.conflict || typeof input.conflict !== "object" || Array.isArray(input.conflict)) {
    throw new SafePageCommitError("INVALID_CONFLICT_DECISION", "Conflict identity is invalid.");
  }
  const conflict = input.conflict;
  const allowedKeys = new Set([
    "state",
    "ownershipId",
    "generatedHash",
    "observedLocalHash",
    "observedAssets",
  ]);
  if (Object.keys(conflict).some((key) => !allowedKeys.has(key))
    || Object.keys(conflict).length !== allowedKeys.size
    || !CONFLICT_STATES.has(conflict.state)
    || typeof conflict.ownershipId !== "string" || !conflict.ownershipId
    || !HASH_PATTERN.test(conflict.generatedHash || "")
    || !Array.isArray(conflict.observedAssets)) {
    throw new SafePageCommitError("INVALID_CONFLICT_DECISION", "Conflict identity is invalid.");
  }
  validateObservedHash(conflict.observedLocalHash, "conflict.observedLocalHash");
  const observedAssets = conflict.observedAssets.map((asset) => {
    if (!asset || typeof asset !== "object" || Array.isArray(asset)
      || Object.keys(asset).some((key) => !CONFLICT_ASSET_KEYS.has(key))
      || Object.keys(asset).length !== CONFLICT_ASSET_KEYS.size
      || typeof asset.referenceId !== "string" || !asset.referenceId
      || typeof asset.targetRelativePath !== "string" || !asset.targetRelativePath) {
      throw new SafePageCommitError("INVALID_CONFLICT_DECISION", "Conflict asset identity is invalid.");
    }
    validateObservedHash(asset.observedLocalHash, "conflict asset observedLocalHash");
    return Object.freeze({
      referenceId: asset.referenceId,
      targetRelativePath: normalizeRelativePath(asset.targetRelativePath),
      observedLocalHash: asset.observedLocalHash,
    });
  });
  return Object.freeze({
    projectId: input.projectId,
    pageId: input.pageId,
    conflict: Object.freeze({
      state: conflict.state,
      ownershipId: conflict.ownershipId,
      generatedHash: conflict.generatedHash,
      observedLocalHash: conflict.observedLocalHash,
      observedAssets: Object.freeze(observedAssets),
    }),
  });
}

function assetPathKey(relativePath) {
  return normalizeRelativePath(relativePath).normalize("NFC").toLocaleLowerCase("en-US");
}

function buildNextAssets(previous, plan, requiredHashes) {
  const requiredPaths = new Set(plan.assets.map((asset) => assetPathKey(asset.targetRelativePath)));
  const retained = manifestAssets(previous)
    .filter((asset) => !requiredPaths.has(assetPathKey(asset.targetRelativePath)))
    .map((asset) => ({ ...asset, required: false }));
  const required = plan.assets.map((asset) => ({
    referenceId: asset.referenceId,
    sourceBlockId: asset.sourceBlockId,
    targetRelativePath: normalizeRelativePath(asset.targetRelativePath),
    contentHash: requiredHashes.get(asset.referenceId),
    required: true,
  }));
  return [...retained, ...required].sort((left, right) => {
    const leftKey = `${left.targetRelativePath}\u0000${left.referenceId}`;
    const rightKey = `${right.targetRelativePath}\u0000${right.referenceId}`;
    return leftKey === rightKey ? 0 : leftKey < rightKey ? -1 : 1;
  });
}

class SafePageCommitter {
  constructor(options = {}) {
    this.fs = options.fileSystem || fs;
    this.randomId = options.randomId || randomUUID;
    this.allowLegacyUnsafeMutationForTests =
      options[LEGACY_UNSAFE_STORAGE_MUTATION_TEST_TOKEN]
        === LEGACY_UNSAFE_STORAGE_MUTATION_TEST_TOKEN;
    this.safeSinglePageCommitter = null;
    this.safeManagedMutationCommitter = null;
    if (typeof options.safeFilesystemFactory === "function") {
      const { SafeSinglePageCommitter } = require("./safe-single-page-commit.cjs");
      const { SafeManagedMutationCommitter } = require("./safe-managed-mutation.cjs");
      this.safeSinglePageCommitter = new SafeSinglePageCommitter({
        fileSystem: this.fs,
        randomId: this.randomId,
        safeFilesystemFactory: options.safeFilesystemFactory,
        ...(options.transactionMetadataStore
          ? { transactionMetadataStore: options.transactionMetadataStore }
          : {}),
        ...(options.safeCommitCheckpoint
          ? { checkpoint: options.safeCommitCheckpoint }
          : {}),
        ...(options.manifestCheckpoint
          ? { manifestCheckpoint: options.manifestCheckpoint }
          : {}),
      });
      this.safeManagedMutationCommitter = new SafeManagedMutationCommitter({
        fileSystem: this.fs,
        randomId: this.randomId,
        safeFilesystemFactory: options.safeFilesystemFactory,
        ...(options.transactionMetadataStore
          ? { transactionMetadataStore: options.transactionMetadataStore }
          : {}),
        ...(options.safeCommitCheckpoint
          ? { checkpoint: options.safeCommitCheckpoint }
          : {}),
        ...(options.manifestCheckpoint
          ? { manifestCheckpoint: options.manifestCheckpoint }
          : {}),
      });
    }
  }

  async commit(input) {
    if (Object.hasOwn(input, "assetPlan") || Object.hasOwn(input, "assetCandidates")) {
      return this.commitBundle(input);
    }
    if (!this.safeSinglePageCommitter && !this.allowLegacyUnsafeMutationForTests) {
      throw new SafePageCommitError(
        "SAFE_FILESYSTEM_REQUIRED",
        "Single-page create/replace requires the 12A1 SafeFilesystem dependency.",
      );
    }
    const { storageRoot, candidate } = input;
    const root = await this.requireStorageRoot(storageRoot);
    if (this.safeSinglePageCommitter) {
      const { requireCanonicalPagePath } = require("./safe-single-page-commit.cjs");
      requireCanonicalPagePath(candidate?.targetRelativePath);
    }
    const proposed = snapshotCandidate(candidate);

    return this.withProjectLock(root, async () => {
      const recovery = await this.recoverLocked(root);
      if (recovery.status === "conflict") return recovery;
      if (this.safeSinglePageCommitter) {
        return this.safeSinglePageCommitter.commit({ storageRoot: root, candidate: proposed });
      }
      return this.commitLocked(root, proposed);
    });
  }

  async commitBundle({ storageRoot, candidate, assetPlan, assetCandidates, ownershipEvidence = null }) {
    if (!this.safeSinglePageCommitter && !this.allowLegacyUnsafeMutationForTests) {
      throw new SafePageCommitError(
        "SAFE_FILESYSTEM_REQUIRED",
        "Page-and-asset bundle mutation requires the 12A1 SafeFilesystem dependency.",
      );
    }
    if (this.safeSinglePageCommitter) {
      const { requireCanonicalPagePath } = require("./safe-single-page-commit.cjs");
      requireCanonicalPagePath(candidate?.targetRelativePath);
      requireCanonicalPagePath(assetPlan?.pageRelativeMarkdownPath);
      for (const asset of assetPlan?.assets || []) {
        requireCanonicalPagePath(asset.targetRelativePath);
      }
      for (const asset of assetCandidates || []) {
        requireCanonicalPagePath(asset.targetRelativePath);
      }
    }
    const root = await this.requireStorageRoot(storageRoot);
    const proposed = snapshotBundle(candidate, assetPlan, assetCandidates);

    return this.withProjectLock(root, async () => {
      const recovery = await this.recoverLocked(root);
      if (recovery.status === "conflict") return recovery;
      if (this.safeSinglePageCommitter) {
        return this.safeSinglePageCommitter.commitBundleAfterRecovery({ storageRoot: root, bundle: proposed, ownershipEvidence });
      }
      return this.commitBundleLocked(root, proposed);
    });
  }

  async recordConflict({ storageRoot, projectId, pageId }) {
    const root = await this.requireStorageRoot(storageRoot);
    if (typeof projectId !== "string" || !projectId
      || typeof pageId !== "string" || !pageId) {
      throw new SafePageCommitError("INVALID_CONFLICT_DECISION", "Stable conflict identities are required.");
    }
    return this.withProjectLock(root, async () => {
      const recovery = await this.recoverLocked(root);
      if (recovery.status === "conflict") return recovery;
      const manifest = await this.loadManifest(root);
      const entry = findEntry(manifest, projectId, pageId);
      if (!entry) return { status: "stale_conflict", projectId, pageId };
      if (entry.conflict) {
        return {
          status: "conflict_recorded",
          projectId,
          pageId,
          conflict: entry.conflict,
        };
      }
      const conflict = await this.captureConflictState(root, entry, "unresolved");
      await this.saveManifest(root, withEntry(manifest, { ...entry, conflict }));
      return { status: "conflict_recorded", projectId, pageId, conflict };
    });
  }

  async deferConflict({ storageRoot, decision }) {
    const proposed = snapshotConflictDecision(decision);
    const root = await this.requireStorageRoot(storageRoot);
    const manifest = await this.loadManifest(root);
    const entry = findEntry(manifest, proposed.projectId, proposed.pageId);
    if (!entry || !conflictIdentityMatches(entry.conflict, proposed.conflict)) {
      return { status: "stale_conflict", projectId: proposed.projectId, pageId: proposed.pageId };
    }
    return { status: "deferred", projectId: proposed.projectId, pageId: proposed.pageId };
  }

  async keepLocal({ storageRoot, decision }) {
    const proposed = snapshotConflictDecision(decision);
    return this.withSyncRunLock(storageRoot, (root) => this.withProjectLock(root, async () => {
      const recovery = await this.recoverLocked(root);
      if (recovery.status === "conflict") return recovery;
      const manifest = await this.loadManifest(root);
      const entry = findEntry(manifest, proposed.projectId, proposed.pageId);
      if (!entry || !conflictIdentityMatches(entry.conflict, proposed.conflict)) {
        return { status: "stale_conflict", projectId: proposed.projectId, pageId: proposed.pageId };
      }
      if (entry.conflict.state === "keep_local") {
        return { status: "kept_local", projectId: proposed.projectId, pageId: proposed.pageId };
      }
      const nextEntry = {
        ...entry,
        conflict: { ...entry.conflict, state: "keep_local" },
      };
      await this.saveManifest(root, withEntry(manifest, nextEntry));
      return { status: "kept_local", projectId: proposed.projectId, pageId: proposed.pageId };
    }));
  }

  async replaceConflictBundle({
    storageRoot,
    decision,
    candidate,
    assetPlan,
    assetCandidates,
  }) {
    const proposedDecision = snapshotConflictDecision(decision);
    const bundle = snapshotBundle(candidate, assetPlan, assetCandidates);
    if (bundle.page.projectId !== proposedDecision.projectId
      || bundle.page.pageId !== proposedDecision.pageId) {
      throw new SafePageCommitError(
        "INVALID_CONFLICT_DECISION",
        "The replacement candidate does not match the conflict identity.",
      );
    }
    if (!this.safeSinglePageCommitter && !this.allowLegacyUnsafeMutationForTests) {
      throw new SafePageCommitError(
        "SAFE_FILESYSTEM_REQUIRED",
        "Conflict replacement requires the SafeFilesystem dependency.",
      );
    }
    return this.withSyncRunLock(storageRoot, (root) => this.withProjectLock(root, async () => {
      const recovery = await this.recoverLocked(root);
      if (recovery.status === "conflict") return recovery;
      if (this.safeSinglePageCommitter) {
        return this.safeSinglePageCommitter.commitBundle({
          storageRoot: root,
          bundle,
          conflictDecision: proposedDecision,
        });
      }
      return this.commitBundleLocked(root, bundle, { conflictDecision: proposedDecision });
    }));
  }

  async relocatePage({ storageRoot, projectId, pageId, targetRelativePath, ownershipEvidence = null }) {
    if (!this.safeManagedMutationCommitter && !this.allowLegacyUnsafeMutationForTests) {
      throw new SafePageCommitError(
        "SAFE_FILESYSTEM_REQUIRED",
        "Page relocation requires the SafeFilesystem dependency.",
      );
    }
    const root = await this.requireStorageRoot(storageRoot);
    if (typeof projectId !== "string" || !projectId
      || typeof pageId !== "string" || !pageId) {
      throw new SafePageCommitError("INVALID_CANDIDATE", "Stable project and page identities are required.");
    }
    const target = normalizeRelativePath(targetRelativePath);
    return this.withProjectLock(root, async () => {
      const recovery = await this.recoverLocked(root);
      if (recovery.status === "conflict") return recovery;
      return this.relocatePageLocked(root, { projectId, pageId, targetRelativePath: target, ownershipEvidence });
    });
  }

  async removeManagedPage({ storageRoot, candidate, ownershipEvidence = null }) {
    if (!this.safeManagedMutationCommitter && !this.allowLegacyUnsafeMutationForTests) {
      throw new SafePageCommitError(
        "SAFE_FILESYSTEM_REQUIRED",
        "Managed removal requires the SafeFilesystem dependency.",
      );
    }
    const proposed = snapshotRemovalCandidate(candidate);
    return this.withSyncRunLock(storageRoot, (root) => this.withProjectLock(root, async () => {
      const recovery = await this.recoverLocked(root);
      if (recovery.status === "conflict") return recovery;
      if (recovery.operation === "managed_removal"
        && recovery.projectId === proposed.projectId
        && recovery.pageId === proposed.pageId
        && recovery.status === "recovered") {
        return recovery;
      }
      return this.removeManagedPageLocked(root, proposed, ownershipEvidence);
    }));
  }

  async cleanupProject({ storageRoot, projectId, rootPageId }) {
    if (!this.safeManagedMutationCommitter) {
      throw new SafePageCommitError("SAFE_FILESYSTEM_REQUIRED", "Project cleanup requires SafeFilesystem.");
    }
    return this.withSyncRunLock(storageRoot, (root) => this.withProjectLock(root, async () => {
      const recovery = await this.recoverLocked(root);
      if (recovery.status === "conflict") throw new SafePageCommitError("RECOVERY_REQUIRED", "Project cleanup requires recovery.");
      return this.safeManagedMutationCommitter.cleanupProject({ storageRoot: root, projectId, rootPageId });
    }));
  }

  async recover(storageRoot) {
    const root = await this.requireStorageRoot(storageRoot);
    return this.withProjectLock(root, () => this.recoverLocked(root));
  }

  async withSyncRunLock(storageRoot, operation) {
    if (typeof operation !== "function") throw new TypeError("A sync run operation is required.");
    const root = await this.requireStorageRoot(storageRoot);
    await this.ensureStateDirectory(root);
    const lockPath = this.statePath(root, RUN_LOCK_FILE);
    await this.acquireLock(lockPath);
    try {
      return await withJournalReadCache(root, () => operation(root));
    } finally {
      await this.fs.rm(lockPath, { force: true });
    }
  }

  async requireStorageRoot(storageRoot) {
    if (typeof storageRoot !== "string" || storageRoot.length === 0) {
      throw new SafePageCommitError("STORAGE_UNAVAILABLE", "The configured storage root is unavailable.");
    }
    try {
      const resolved = await this.fs.realpath(storageRoot);
      const status = await this.fs.stat(resolved);
      if (!status.isDirectory()) throw new Error("not a directory");
      return resolved;
    } catch (error) {
      throw new SafePageCommitError(
        "STORAGE_UNAVAILABLE",
        "The configured storage root is unavailable.",
        { cause: error },
      );
    }
  }

  statePath(root, name) {
    return path.join(root, STATE_DIRECTORY, name);
  }

  resolveTarget(root, relativePath) {
    const normalized = normalizeRelativePath(relativePath);
    const resolved = path.resolve(root, normalized);
    if (resolved === root || !resolved.startsWith(`${root}${path.sep}`)) {
      throw new SafePageCommitError("UNSAFE_PATH", "The target path escapes the configured storage root.");
    }
    return resolved;
  }

  async assertSafeExistingPath(root, relativePath) {
    const normalized = normalizeRelativePath(relativePath);
    const segments = normalized.split(path.sep);
    let current = root;
    for (const segment of segments.slice(0, -1)) {
      current = path.join(current, segment);
      try {
        const status = await this.fs.lstat(current);
        if (status.isSymbolicLink() || !status.isDirectory()) {
          throw new SafePageCommitError("UNSAFE_PATH", "A storage path component is not a real directory.");
        }
      } catch (error) {
        if (isMissing(error)) return;
        throw error;
      }
    }
    const target = this.resolveTarget(root, normalized);
    try {
      const status = await this.fs.lstat(target);
      if (status.isSymbolicLink() || !status.isFile()) {
        throw new SafePageCommitError("UNSAFE_PATH", "The managed target is not a regular file.");
      }
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
  }

  async ensureDirectory(root, relativeDirectory, options = {}) {
    const normalized = relativeDirectory === "."
      ? ""
      : normalizeRelativePath(relativeDirectory, options);
    let current = root;
    for (const segment of normalized ? normalized.split(path.sep) : []) {
      current = path.join(current, segment);
      try {
        const status = await this.fs.lstat(current);
        if (status.isSymbolicLink() || !status.isDirectory()) {
          throw new SafePageCommitError("UNSAFE_PATH", "A storage path component is not a real directory.");
        }
      } catch (error) {
        if (!isMissing(error)) throw error;
        try {
          await this.fs.mkdir(current, { mode: 0o700 });
        } catch (mkdirError) {
          if (mkdirError?.code !== "EEXIST") throw mkdirError;
        }
        const status = await this.fs.lstat(current);
        if (status.isSymbolicLink() || !status.isDirectory()) {
          throw new SafePageCommitError("UNSAFE_PATH", "A storage path component is not a real directory.");
        }
      }
    }
  }

  async ensureStateDirectory(root) {
    await this.ensureDirectory(root, STATE_DIRECTORY, { allowStateDirectory: true });
  }

  async withProjectLock(root, operation) {
    await this.ensureStateDirectory(root);
    const lockPath = this.statePath(root, LOCK_FILE);
    await this.acquireLock(lockPath);
    try {
      return await operation();
    } finally {
      await this.fs.rm(lockPath, { force: true });
    }
  }

  async acquireLock(lockPath) {
    const acquire = async (mayRecoverStale) => {
      try {
        const handle = await this.fs.open(lockPath, "wx", 0o600);
        try {
          await handle.writeFile(JSON.stringify({ pid: process.pid }), "utf8");
        } finally {
          await handle.close();
        }
      } catch (error) {
        if (error?.code !== "EEXIST") throw error;
        if (mayRecoverStale && await this.removeStaleLock(lockPath)) return acquire(false);
        throw new SafePageCommitError("ACTIVE_WRITER", "Another writer may be active for this storage root.");
      }
    };
    await acquire(true);
  }

  async removeStaleLock(lockPath) {
    let lock;
    try {
      lock = JSON.parse(await this.fs.readFile(lockPath, "utf8"));
    } catch {
      return false;
    }
    if (!Number.isInteger(lock.pid) || lock.pid <= 0) return false;
    try {
      process.kill(lock.pid, 0);
      return false;
    } catch (error) {
      if (error?.code !== "ESRCH") return false;
    }
    await this.fs.rm(lockPath, { force: true });
    return true;
  }

  async readJson(filePath, fallback) {
    try {
      return JSON.parse(await this.fs.readFile(filePath, "utf8"));
    } catch (error) {
      if (isMissing(error)) return fallback;
      if (error instanceof SyntaxError) {
        throw new SafePageCommitError("INVALID_RECOVERY_STATE", "Stored recovery metadata is invalid.");
      }
      throw error;
    }
  }

  async loadManifest(root) {
    const value = await this.readJson(this.statePath(root, MANIFEST_FILE), emptyManifest());
    return validateManifest(value);
  }

  async atomicJsonWrite(filePath, value) {
    const temporaryPath = `${filePath}.tmp-${this.randomId()}`;
    const serialized = `${JSON.stringify(value, null, 2)}\n`;
    let temporaryOwned = false;
    try {
      await this.writeExclusiveFile(temporaryPath, serialized);
      temporaryOwned = true;
      const verified = JSON.parse(await this.fs.readFile(temporaryPath, "utf8"));
      if (JSON.stringify(verified) !== JSON.stringify(value)) {
        throw new SafePageCommitError("STAGED_WRITE_INVALID", "Staged metadata validation failed.");
      }
      await this.fs.rename(temporaryPath, filePath);
      temporaryOwned = false;
    } finally {
      if (temporaryOwned) await this.fs.rm(temporaryPath, { force: true }).catch(() => {});
    }
  }

  async writeExclusiveFile(filePath, content) {
    let handle;
    try {
      handle = await this.fs.open(filePath, "wx", 0o600);
      await handle.writeFile(content, "utf8");
      await handle.sync();
      await handle.close();
      handle = null;
    } catch (error) {
      if (handle) {
        await handle.close().catch(() => {});
        await this.fs.rm(filePath, { force: true }).catch(() => {});
      }
      throw error;
    }
  }

  async saveManifest(root, manifest) {
    validateManifest(manifest);
    await this.atomicJsonWrite(this.statePath(root, MANIFEST_FILE), manifest);
  }

  async hashManagedFile(filePath) {
    try {
      const status = await this.fs.lstat(filePath);
      if (status.isSymbolicLink() || !status.isFile()) {
        throw new SafePageCommitError("UNSAFE_PATH", "The managed target is not a regular file.");
      }
      return sha256(await this.fs.readFile(filePath));
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
  }

  async captureConflictState(root, entry, state) {
    if (!entry?.ownershipId) {
      throw new SafePageCommitError(
        "INVALID_MANIFEST",
        "A conflicted page must have a stable ownership identity.",
      );
    }
    await this.assertSafeExistingPath(root, entry.targetRelativePath);
    const observedAssets = [];
    for (const asset of manifestAssets(entry)) {
      await this.assertSafeExistingPath(root, asset.targetRelativePath);
      observedAssets.push({
        referenceId: asset.referenceId,
        targetRelativePath: asset.targetRelativePath,
        observedLocalHash: await this.hashManagedFile(
          this.resolveTarget(root, asset.targetRelativePath),
        ),
      });
    }
    return {
      state,
      ownershipId: entry.ownershipId,
      generatedHash: entry.generatedHash,
      observedLocalHash: await this.hashManagedFile(
        this.resolveTarget(root, entry.targetRelativePath),
      ),
      observedAssets,
    };
  }

  async conflictFilesStillMatch(root, entry, conflict) {
    await this.assertSafeExistingPath(root, entry.targetRelativePath);
    if (await this.hashManagedFile(this.resolveTarget(root, entry.targetRelativePath))
      !== conflict.observedLocalHash) return false;
    for (const asset of conflict.observedAssets) {
      await this.assertSafeExistingPath(root, asset.targetRelativePath);
      if (await this.hashManagedFile(this.resolveTarget(root, asset.targetRelativePath))
        !== asset.observedLocalHash) return false;
    }
    return true;
  }

  validateIntent(intent) {
    if (!intent || intent.version !== 1
      || typeof intent.projectId !== "string" || !intent.projectId
      || typeof intent.pageId !== "string" || !intent.pageId
      || typeof intent.targetRelativePath !== "string"
      || typeof intent.stagedRelativePath !== "string"
      || (intent.previousGeneratedHash !== null && !HASH_PATTERN.test(intent.previousGeneratedHash || ""))
      || !HASH_PATTERN.test(intent.candidateGeneratedHash || "")
      || !intent.nextEntry || typeof intent.nextEntry !== "object") {
      throw new SafePageCommitError("INVALID_RECOVERY_STATE", "Stored recovery metadata is invalid.");
    }

    const target = normalizeRelativePath(intent.targetRelativePath);
    const staged = normalizeRelativePath(intent.stagedRelativePath);
    const expectedStagePrefix = `.${path.basename(target)}.docnest-stage-`;
    if (path.dirname(staged) !== path.dirname(target)
      || !path.basename(staged).startsWith(expectedStagePrefix)) {
      throw new SafePageCommitError("INVALID_RECOVERY_STATE", "Stored recovery metadata is invalid.");
    }
    validateManifest({ version: 1, pages: [intent.nextEntry] });
    if (intent.nextEntry.projectId !== intent.projectId
      || intent.nextEntry.pageId !== intent.pageId
      || intent.nextEntry.targetRelativePath !== target
      || intent.nextEntry.generatedHash !== intent.candidateGeneratedHash) {
      throw new SafePageCommitError("INVALID_RECOVERY_STATE", "Stored recovery metadata is invalid.");
    }
    return { ...intent, targetRelativePath: target, stagedRelativePath: staged };
  }

  validateBundleIntent(intent) {
    if (!intent || intent.version !== 2 || intent.kind !== "page_asset_bundle"
      || typeof intent.projectId !== "string" || !intent.projectId
      || typeof intent.pageId !== "string" || !intent.pageId
      || !intent.nextEntry || typeof intent.nextEntry !== "object"
      || (intent.previousEntry !== null && typeof intent.previousEntry !== "object")
      || !Array.isArray(intent.files) || !Array.isArray(intent.completed)) {
      throw new SafePageCommitError("INVALID_RECOVERY_STATE", "Stored bundle recovery metadata is invalid.");
    }
    validateManifest({ version: 1, pages: [intent.nextEntry] });
    if (intent.previousEntry !== null) validateManifest({ version: 1, pages: [intent.previousEntry] });
    if (intent.nextEntry.projectId !== intent.projectId
      || intent.nextEntry.pageId !== intent.pageId
      || (intent.previousEntry !== null
        && (intent.previousEntry.projectId !== intent.projectId
          || intent.previousEntry.pageId !== intent.pageId))) {
      throw new SafePageCommitError("INVALID_RECOVERY_STATE", "Stored bundle recovery metadata is invalid.");
    }

    const targets = new Set();
    const files = intent.files.map((input) => {
      if (!input || typeof input !== "object" || Array.isArray(input)) {
        throw new SafePageCommitError("INVALID_RECOVERY_STATE", "Stored bundle file metadata is invalid.");
      }
      const allowed = input.kind === "page"
        ? new Set([
          "kind", "targetRelativePath", "stagedRelativePath", "backupRelativePath",
          "previousHash", "candidateHash",
        ])
        : new Set([
          "kind", "referenceId", "sourceBlockId", "targetRelativePath", "stagedRelativePath",
          "backupRelativePath", "previousHash", "candidateHash",
        ]);
      if ((input.kind !== "page" && input.kind !== "asset")
        || Object.keys(input).some((key) => !allowed.has(key))
        || Object.keys(input).length !== allowed.size
        || (input.kind === "asset"
          && (typeof input.referenceId !== "string" || !input.referenceId
            || typeof input.sourceBlockId !== "string" || !input.sourceBlockId))
        || (input.previousHash !== null && !HASH_PATTERN.test(input.previousHash || ""))
        || !HASH_PATTERN.test(input.candidateHash || "")) {
        throw new SafePageCommitError("INVALID_RECOVERY_STATE", "Stored bundle file metadata is invalid.");
      }
      const targetRelativePath = normalizeRelativePath(input.targetRelativePath);
      const stagedRelativePath = normalizeRelativePath(input.stagedRelativePath);
      const backupRelativePath = input.backupRelativePath === null
        ? null
        : normalizeRelativePath(input.backupRelativePath);
      const directory = path.dirname(targetRelativePath);
      if (path.dirname(stagedRelativePath) !== directory
        || !path.basename(stagedRelativePath).startsWith(
          `.${path.basename(targetRelativePath)}.docnest-stage-`,
        )
        || (backupRelativePath !== null
          && (path.dirname(backupRelativePath) !== directory
            || !path.basename(backupRelativePath).startsWith(
              `.${path.basename(targetRelativePath)}.docnest-backup-`,
            )))) {
        throw new SafePageCommitError("INVALID_RECOVERY_STATE", "Stored bundle paths are invalid.");
      }
      const targetKey = assetPathKey(targetRelativePath);
      if (targets.has(targetKey)) {
        throw new SafePageCommitError("INVALID_RECOVERY_STATE", "Stored bundle targets are duplicated.");
      }
      targets.add(targetKey);
      return {
        ...input,
        targetRelativePath,
        stagedRelativePath,
        backupRelativePath,
      };
    });
    const pageFiles = files.filter((file) => file.kind === "page");
    if (pageFiles.length > 1) {
      throw new SafePageCommitError("INVALID_RECOVERY_STATE", "Stored bundle page metadata is invalid.");
    }
    const completed = new Set(intent.completed);
    if (completed.size !== intent.completed.length
      || [...completed].some((target) => !targets.has(assetPathKey(target)))) {
      throw new SafePageCommitError("INVALID_RECOVERY_STATE", "Stored bundle progress is invalid.");
    }
    return {
      ...intent,
      files,
      completed: [...intent.completed],
    };
  }

  entriesEqual(left, right) {
    if (left === null || right === null) return left === right;
    return JSON.stringify(left) === JSON.stringify(right);
  }

  async entryIsActive(root, entry) {
    if (!entry) return false;
    await this.assertSafeExistingPath(root, entry.targetRelativePath);
    if (await this.hashManagedFile(this.resolveTarget(root, entry.targetRelativePath))
      !== entry.generatedHash) return false;
    for (const asset of manifestAssets(entry).filter((item) => item.required)) {
      await this.assertSafeExistingPath(root, asset.targetRelativePath);
      if (await this.hashManagedFile(this.resolveTarget(root, asset.targetRelativePath))
        !== asset.contentHash) return false;
    }
    return true;
  }

  async cleanupBundleFiles(root, intent) {
    for (const file of intent.files) {
      const stagedPath = this.resolveTarget(root, file.stagedRelativePath);
      const stagedHash = await this.hashManagedFile(stagedPath);
      if (stagedHash !== null && stagedHash !== file.candidateHash) {
        throw new SafePageCommitError("RECOVERY_REQUIRED", "Staged bundle output is ambiguous.");
      }
      if (file.backupRelativePath !== null) {
        const backupPath = this.resolveTarget(root, file.backupRelativePath);
        const backupHash = await this.hashManagedFile(backupPath);
        if (backupHash !== null && backupHash !== file.previousHash) {
          throw new SafePageCommitError("RECOVERY_REQUIRED", "Bundle backup output is ambiguous.");
        }
        await this.fs.rm(backupPath, { force: true });
      }
      await this.fs.rm(stagedPath, { force: true });
    }
  }

  async recoverBundleLocked(root, rawIntent) {
    const intentPath = this.statePath(root, INTENT_FILE);
    const intent = this.validateBundleIntent(rawIntent);
    const manifest = await this.loadManifest(root);
    const committed = findEntry(manifest, intent.projectId, intent.pageId);
    const manifestIsPrevious = this.entriesEqual(committed, intent.previousEntry);
    const manifestIsNext = this.entriesEqual(committed, intent.nextEntry);
    if (!manifestIsPrevious && !manifestIsNext) {
      return { status: "conflict", reason: "ambiguous_recovery_state" };
    }

    if (await this.entryIsActive(root, intent.nextEntry)) {
      if (manifestIsPrevious) {
        await this.saveManifest(root, withEntry(manifest, intent.nextEntry));
      }
      await this.cleanupBundleFiles(root, intent);
      await this.fs.rm(intentPath, { force: true });
      return { status: "recovered", generatedHash: intent.nextEntry.generatedHash };
    }
    if (manifestIsNext) {
      return { status: "conflict", reason: "ambiguous_recovery_state" };
    }

    const participantTargets = new Set(intent.files.map((file) => assetPathKey(file.targetRelativePath)));
    if (intent.previousEntry) {
      const conflictAssetHashes = new Map(
        (intent.previousEntry.conflict?.observedAssets || []).map((asset) => [
          assetPathKey(asset.targetRelativePath),
          asset.observedLocalHash,
        ]),
      );
      const untouched = [
        {
          targetRelativePath: intent.previousEntry.targetRelativePath,
          hash: intent.previousEntry.conflict
            ? intent.previousEntry.conflict.observedLocalHash
            : intent.previousEntry.generatedHash,
        },
        ...manifestAssets(intent.previousEntry)
          .filter((asset) => asset.required)
          .map((asset) => ({
            targetRelativePath: asset.targetRelativePath,
            hash: conflictAssetHashes.has(assetPathKey(asset.targetRelativePath))
              ? conflictAssetHashes.get(assetPathKey(asset.targetRelativePath))
              : asset.contentHash,
          })),
      ].filter((file) => !participantTargets.has(assetPathKey(file.targetRelativePath)));
      for (const file of untouched) {
        await this.assertSafeExistingPath(root, file.targetRelativePath);
        if (await this.hashManagedFile(this.resolveTarget(root, file.targetRelativePath)) !== file.hash) {
          return { status: "conflict", reason: "ambiguous_recovery_state" };
        }
      }
    }

    const states = [];
    for (const file of intent.files) {
      for (const relativePath of [
        file.targetRelativePath,
        file.stagedRelativePath,
        file.backupRelativePath,
      ].filter(Boolean)) {
        await this.assertSafeExistingPath(root, relativePath);
      }
      const activeHash = await this.hashManagedFile(this.resolveTarget(root, file.targetRelativePath));
      const stagedHash = await this.hashManagedFile(this.resolveTarget(root, file.stagedRelativePath));
      const backupHash = file.backupRelativePath === null
        ? null
        : await this.hashManagedFile(this.resolveTarget(root, file.backupRelativePath));
      const activeAllowed = activeHash === null
        || activeHash === file.previousHash
        || activeHash === file.candidateHash;
      const stagedAllowed = stagedHash === null || stagedHash === file.candidateHash;
      const backupAllowed = file.previousHash === null
        ? backupHash === null
        : backupHash === null || backupHash === file.previousHash;
      const restorable = file.previousHash === null
        ? activeHash === null || activeHash === file.candidateHash
        : activeHash === file.previousHash
          || ((activeHash === null || activeHash === file.candidateHash)
            && backupHash === file.previousHash);
      if (!activeAllowed || !stagedAllowed || !backupAllowed || !restorable) {
        return { status: "conflict", reason: "ambiguous_recovery_state" };
      }
      states.push({ file, activeHash, stagedHash, backupHash });
    }

    for (const state of [...states].reverse()) {
      const { file } = state;
      const targetPath = this.resolveTarget(root, file.targetRelativePath);
      const stagedPath = this.resolveTarget(root, file.stagedRelativePath);
      if (file.previousHash === null) {
        if (state.activeHash === file.candidateHash) await this.fs.rm(targetPath, { force: true });
      } else if (state.activeHash !== file.previousHash) {
        if (state.activeHash === file.candidateHash) await this.fs.rm(targetPath, { force: true });
        await this.fs.rename(this.resolveTarget(root, file.backupRelativePath), targetPath);
      }
      await this.fs.rm(stagedPath, { force: true });
      if (file.backupRelativePath !== null) {
        await this.fs.rm(this.resolveTarget(root, file.backupRelativePath), { force: true });
      }
    }
    if (intent.previousEntry) {
      const previousIsActive = intent.previousEntry.conflict
        ? await this.conflictFilesStillMatch(root, intent.previousEntry, intent.previousEntry.conflict)
        : await this.entryIsActive(root, intent.previousEntry);
      if (!previousIsActive) {
        return { status: "conflict", reason: "ambiguous_recovery_state" };
      }
    }
    await this.fs.rm(intentPath, { force: true });
    return { status: "rolled_back" };
  }

  validateRelocationIntent(intent) {
    if (!intent || intent.version !== 3 || intent.kind !== "page_bundle_relocation"
      || typeof intent.projectId !== "string" || !intent.projectId
      || typeof intent.pageId !== "string" || !intent.pageId
      || !intent.previousEntry || typeof intent.previousEntry !== "object"
      || !intent.nextEntry || typeof intent.nextEntry !== "object"
      || !Array.isArray(intent.files) || !Array.isArray(intent.completed)) {
      throw new SafePageCommitError("INVALID_RECOVERY_STATE", "Stored relocation metadata is invalid.");
    }
    validateManifest({ version: 1, pages: [intent.previousEntry] });
    validateManifest({ version: 1, pages: [intent.nextEntry] });
    if (intent.previousEntry.projectId !== intent.projectId
      || intent.previousEntry.pageId !== intent.pageId
      || intent.nextEntry.projectId !== intent.projectId
      || intent.nextEntry.pageId !== intent.pageId) {
      throw new SafePageCommitError("INVALID_RECOVERY_STATE", "Stored relocation identity is invalid.");
    }

    const targets = new Set();
    const sources = new Set();
    const files = intent.files.map((file) => {
      if (!file || typeof file !== "object" || Array.isArray(file)
        || Object.keys(file).some((key) => ![
          "kind", "sourceRelativePath", "targetRelativePath", "stagedRelativePath", "contentHash",
        ].includes(key))
        || (file.kind !== "page" && file.kind !== "asset")
        || !HASH_PATTERN.test(file.contentHash || "")) {
        throw new SafePageCommitError("INVALID_RECOVERY_STATE", "Stored relocation file metadata is invalid.");
      }
      const sourceRelativePath = normalizeRelativePath(file.sourceRelativePath);
      const targetRelativePath = normalizeRelativePath(file.targetRelativePath);
      const stagedRelativePath = normalizeRelativePath(file.stagedRelativePath);
      if (path.dirname(stagedRelativePath) !== path.dirname(targetRelativePath)
        || !path.basename(stagedRelativePath).startsWith(
          `.${path.basename(targetRelativePath)}.docnest-relocate-`,
        )) {
        throw new SafePageCommitError("INVALID_RECOVERY_STATE", "Stored relocation paths are invalid.");
      }
      const sourceKey = assetPathKey(sourceRelativePath);
      const targetKey = assetPathKey(targetRelativePath);
      if (sources.has(sourceKey) || targets.has(targetKey)) {
        throw new SafePageCommitError("INVALID_RECOVERY_STATE", "Stored relocation paths are duplicated.");
      }
      sources.add(sourceKey);
      targets.add(targetKey);
      return { ...file, sourceRelativePath, targetRelativePath, stagedRelativePath };
    });
    const completed = new Set(intent.completed.map((item) => assetPathKey(item)));
    if (completed.size !== intent.completed.length
      || [...completed].some((item) => !targets.has(item))) {
      throw new SafePageCommitError("INVALID_RECOVERY_STATE", "Stored relocation progress is invalid.");
    }
    return { ...intent, files, completed: [...intent.completed] };
  }

  async removeRelocationCopy(root, relativePath, expectedHash) {
    await this.assertSafeExistingPath(root, relativePath);
    const filePath = this.resolveTarget(root, relativePath);
    const activeHash = await this.hashManagedFile(filePath);
    if (activeHash !== null && activeHash !== expectedHash) {
      throw new SafePageCommitError("RECOVERY_REQUIRED", "Relocation output was modified unexpectedly.");
    }
    if (activeHash !== null) await this.fs.rm(filePath, { force: true });
  }

  async recoverRelocationLocked(root, rawIntent) {
    const intent = this.validateRelocationIntent(rawIntent);
    const intentPath = this.statePath(root, INTENT_FILE);
    const manifest = await this.loadManifest(root);
    const committed = findEntry(manifest, intent.projectId, intent.pageId);
    const manifestIsPrevious = this.entriesEqual(committed, intent.previousEntry);
    const manifestIsNext = this.entriesEqual(committed, intent.nextEntry);
    if (!manifestIsPrevious && !manifestIsNext) {
      return { status: "conflict", reason: "ambiguous_recovery_state" };
    }

    if (manifestIsPrevious) {
      if (!await this.entryIsActive(root, intent.previousEntry)) {
        return { status: "conflict", reason: "ambiguous_recovery_state" };
      }
      try {
        for (const file of intent.files) {
          await this.removeRelocationCopy(root, file.targetRelativePath, file.contentHash);
          await this.removeRelocationCopy(root, file.stagedRelativePath, file.contentHash);
        }
      } catch {
        return { status: "conflict", reason: "ambiguous_recovery_state" };
      }
      await this.fs.rm(intentPath, { force: true });
      return { status: "rolled_back" };
    }

    if (!await this.entryIsActive(root, intent.nextEntry)) {
      return { status: "conflict", reason: "ambiguous_recovery_state" };
    }
    try {
      for (const file of intent.files) {
        await this.removeRelocationCopy(root, file.sourceRelativePath, file.contentHash);
        await this.removeRelocationCopy(root, file.stagedRelativePath, file.contentHash);
      }
    } catch {
      return { status: "conflict", reason: "ambiguous_recovery_state" };
    }
    await this.fs.rm(intentPath, { force: true });
    return { status: "recovered", generatedHash: intent.nextEntry.generatedHash };
  }

  validateRemovalIntent(intent) {
    if (!intent || intent.version !== 4 || intent.kind !== "managed_page_removal"
      || typeof intent.projectId !== "string" || !intent.projectId
      || typeof intent.pageId !== "string" || !intent.pageId
      || !intent.previousEntry || typeof intent.previousEntry !== "object"
      || !intent.authority || typeof intent.authority !== "object"
      || !Array.isArray(intent.files) || !Array.isArray(intent.completed)) {
      throw new SafePageCommitError("INVALID_RECOVERY_STATE", "Stored removal metadata is invalid.");
    }
    validateManifest({ version: 1, pages: [intent.previousEntry] });
    if (intent.previousEntry.projectId !== intent.projectId
      || intent.previousEntry.pageId !== intent.pageId
      || typeof intent.previousEntry.ownershipId !== "string"
      || !intent.previousEntry.ownershipId) {
      throw new SafePageCommitError("INVALID_RECOVERY_STATE", "Stored removal identity is invalid.");
    }
    if (Object.keys(intent.authority).some((key) => ![
      "rootPageId", "completedAt", "generation",
    ].includes(key))
      || typeof intent.authority.rootPageId !== "string" || !intent.authority.rootPageId
      || typeof intent.authority.completedAt !== "string" || !intent.authority.completedAt
      || !Number.isInteger(intent.authority.generation) || intent.authority.generation <= 0) {
      throw new SafePageCommitError("INVALID_RECOVERY_STATE", "Stored removal authority is invalid.");
    }

    const sourcePaths = new Set();
    const recoveryPaths = new Set();
    const files = intent.files.map((file) => {
      const allowed = file?.kind === "page"
        ? new Set(["kind", "sourceRelativePath", "recoveryRelativePath", "contentHash"])
        : new Set([
          "kind", "assetReferenceId", "sourceRelativePath", "recoveryRelativePath", "contentHash",
        ]);
      if (!file || typeof file !== "object" || Array.isArray(file)
        || (file.kind !== "page" && file.kind !== "asset")
        || Object.keys(file).some((key) => !allowed.has(key))
        || Object.keys(file).length !== allowed.size
        || (file.kind === "asset"
          && (typeof file.assetReferenceId !== "string" || !file.assetReferenceId))
        || !HASH_PATTERN.test(file.contentHash || "")) {
        throw new SafePageCommitError("INVALID_RECOVERY_STATE", "Stored removal file metadata is invalid.");
      }
      const sourceRelativePath = normalizeRelativePath(file.sourceRelativePath);
      const recoveryRelativePath = normalizeRelativePath(file.recoveryRelativePath);
      if (path.dirname(sourceRelativePath) !== path.dirname(recoveryRelativePath)
        || !path.basename(recoveryRelativePath).startsWith(
          `.${path.basename(sourceRelativePath)}.docnest-remove-`,
        )) {
        throw new SafePageCommitError("INVALID_RECOVERY_STATE", "Stored removal paths are invalid.");
      }
      const sourceKey = assetPathKey(sourceRelativePath);
      const recoveryKey = assetPathKey(recoveryRelativePath);
      if (sourcePaths.has(sourceKey) || recoveryPaths.has(recoveryKey)) {
        throw new SafePageCommitError("INVALID_RECOVERY_STATE", "Stored removal paths are duplicated.");
      }
      sourcePaths.add(sourceKey);
      recoveryPaths.add(recoveryKey);
      return { ...file, sourceRelativePath, recoveryRelativePath };
    });
    if (files.filter((file) => file.kind === "page").length !== 1) {
      throw new SafePageCommitError("INVALID_RECOVERY_STATE", "Stored removal page metadata is invalid.");
    }
    const pageFile = files.find((file) => file.kind === "page");
    if (pageFile.sourceRelativePath !== intent.previousEntry.targetRelativePath
      || pageFile.contentHash !== intent.previousEntry.generatedHash) {
      throw new SafePageCommitError("INVALID_RECOVERY_STATE", "Stored removal page ownership is invalid.");
    }
    const expectedAssets = manifestAssets(intent.previousEntry)
      .map((asset) => `${asset.referenceId}\u0000${asset.targetRelativePath}\u0000${asset.contentHash}`)
      .sort();
    const intentAssets = files.filter((file) => file.kind === "asset")
      .map((file) => `${file.assetReferenceId}\u0000${file.sourceRelativePath}\u0000${file.contentHash}`)
      .sort();
    if (JSON.stringify(expectedAssets) !== JSON.stringify(intentAssets)) {
      throw new SafePageCommitError("INVALID_RECOVERY_STATE", "Stored removal asset ownership is invalid.");
    }
    const completed = new Set(intent.completed.map((item) => assetPathKey(item)));
    if (completed.size !== intent.completed.length
      || [...completed].some((item) => !sourcePaths.has(item))) {
      throw new SafePageCommitError("INVALID_RECOVERY_STATE", "Stored removal progress is invalid.");
    }
    return { ...intent, files, completed: [...intent.completed] };
  }

  removalAuthorityMatches(manifest, candidate) {
    const project = (manifest.projects || []).find((item) =>
      item.projectId === candidate.projectId) || null;
    if (!project
      || project.rootPageId !== candidate.evidence.rootPageId
      || project.lastFullReconciliationAt !== candidate.evidence.completedAt
      || project.fullReconciliationGeneration !== candidate.evidence.generation
      || project.lastHierarchyDiscovery?.complete !== true
      || project.lastHierarchyDiscovery.completedAt !== candidate.evidence.completedAt
      || project.authoritativeHierarchy.some((page) => page.pageId === candidate.pageId)
      || candidate.pageId === project.rootPageId) {
      return null;
    }
    return project;
  }

  removalEntryMatches(entry, candidate) {
    if (!entry
      || entry.projectId !== candidate.projectId
      || entry.pageId !== candidate.pageId
      || entry.ownershipId !== candidate.priorCommitted.ownershipId
      || entry.targetRelativePath !== candidate.priorManagedPath
      || entry.generatedHash !== candidate.priorCommitted.generatedHash) {
      return false;
    }
    const currentAssets = normalizeRemovalAssets(manifestAssets(entry));
    return JSON.stringify(currentAssets) === JSON.stringify(candidate.priorCommitted.assets);
  }

  async cleanupRemovalDirectories(root, intent) {
    const directories = new Set();
    for (const file of intent.files) {
      let directory = path.dirname(file.sourceRelativePath);
      while (directory !== "." && directory !== "") {
        directories.add(directory);
        const parent = path.dirname(directory);
        if (parent === directory) break;
        directory = parent;
      }
    }
    const deepestFirst = [...directories].sort((left, right) => {
      const depth = (value) => value.split(path.sep).length;
      return depth(right) - depth(left) || right.localeCompare(left);
    });
    for (const relativeDirectory of deepestFirst) {
      const directoryPath = this.resolveTarget(root, path.join(relativeDirectory, ".keep"));
      const resolvedDirectory = path.dirname(directoryPath);
      try {
        const status = await this.fs.lstat(resolvedDirectory);
        if (status.isSymbolicLink() || !status.isDirectory()) {
          throw new SafePageCommitError("UNSAFE_PATH", "A removal directory is not a real directory.");
        }
        await this.fs.rmdir(resolvedDirectory);
      } catch (error) {
        if (isMissing(error) || error?.code === "ENOTEMPTY" || error?.code === "EEXIST") continue;
        throw error;
      }
    }
  }

  async recoverRemovalLocked(root, rawIntent) {
    const intent = this.validateRemovalIntent(rawIntent);
    const intentPath = this.statePath(root, INTENT_FILE);
    const manifest = await this.loadManifest(root);
    const committed = findEntry(manifest, intent.projectId, intent.pageId);
    const manifestIsPrevious = this.entriesEqual(committed, intent.previousEntry);
    const project = (manifest.projects || []).find((item) => item.projectId === intent.projectId);
    const authorityMatches = project
      && project.rootPageId === intent.authority.rootPageId
      && project.lastFullReconciliationAt === intent.authority.completedAt
      && project.fullReconciliationGeneration === intent.authority.generation
      && project.lastHierarchyDiscovery?.complete === true
      && project.lastHierarchyDiscovery.completedAt === intent.authority.completedAt
      && !project.authoritativeHierarchy.some((page) => page.pageId === intent.pageId);
    const manifestIsRemoved = committed === null
      && authorityMatches
      && !project.content.some((page) => page.pageId === intent.pageId);
    if (!manifestIsPrevious && !manifestIsRemoved) {
      return { status: "conflict", reason: "ambiguous_recovery_state" };
    }

    if (manifestIsPrevious) {
      for (const file of intent.files) {
        await this.assertSafeExistingPath(root, file.sourceRelativePath);
        await this.assertSafeExistingPath(root, file.recoveryRelativePath);
        const activeHash = await this.hashManagedFile(this.resolveTarget(root, file.sourceRelativePath));
        const recoveryHash = await this.hashManagedFile(this.resolveTarget(root, file.recoveryRelativePath));
        if (activeHash === file.contentHash && recoveryHash === null) continue;
        if (activeHash === null && recoveryHash === file.contentHash) {
          await this.ensureDirectory(root, path.dirname(file.sourceRelativePath));
          await this.fs.rename(
            this.resolveTarget(root, file.recoveryRelativePath),
            this.resolveTarget(root, file.sourceRelativePath),
          );
          continue;
        }
        return { status: "conflict", reason: "ambiguous_recovery_state" };
      }
      if (!await this.entryIsActive(root, intent.previousEntry)) {
        return { status: "conflict", reason: "ambiguous_recovery_state" };
      }
      await this.fs.rm(intentPath, { force: true });
      return {
        status: "rolled_back",
        operation: "managed_removal",
        projectId: intent.projectId,
        pageId: intent.pageId,
      };
    }

    for (const file of intent.files) {
      await this.assertSafeExistingPath(root, file.sourceRelativePath);
      await this.assertSafeExistingPath(root, file.recoveryRelativePath);
      const activeHash = await this.hashManagedFile(this.resolveTarget(root, file.sourceRelativePath));
      const recoveryPath = this.resolveTarget(root, file.recoveryRelativePath);
      const recoveryHash = await this.hashManagedFile(recoveryPath);
      if (activeHash !== null || (recoveryHash !== null && recoveryHash !== file.contentHash)) {
        return { status: "conflict", reason: "ambiguous_recovery_state" };
      }
      if (recoveryHash === file.contentHash) await this.fs.rm(recoveryPath, { force: true });
    }
    await this.cleanupRemovalDirectories(root, intent);
    await this.fs.rm(intentPath, { force: true });
    return {
      status: "recovered",
      operation: "managed_removal",
      projectId: intent.projectId,
      pageId: intent.pageId,
      filesRemoved: intent.files.length,
    };
  }

  async recoverLocked(root) {
    const intentPath = this.statePath(root, INTENT_FILE);
    const rawIntent = await this.readJson(intentPath, null);
    if (!rawIntent) {
      if (!this.safeSinglePageCommitter && !this.safeManagedMutationCommitter) {
        return { status: "none" };
      }
      const pageResults = this.safeSinglePageCommitter
        ? await this.safeSinglePageCommitter.recover({ storageRoot: root })
        : [];
      const mutationResults = this.safeManagedMutationCommitter
        ? await this.safeManagedMutationCommitter.recover({ storageRoot: root })
        : [];
      const results = [...pageResults, ...mutationResults];
      const blocked = results.find((result) =>
        result.status === "unresolved"
        || result.status === "not_applied"
        || result.status === "conflict");
      if (blocked) {
        return {
          status: "conflict",
          reason: "unresolved_safe_transaction",
          transactionId: blocked.transactionId,
        };
      }
      const recovered = results.find((result) => result.status === "committed");
      const removed = results.find((result) => result.status === "removed");
      if (removed) return { ...removed, status: "recovered" };
      return recovered
        ? { status: "recovered", transactionId: recovered.transactionId }
        : { status: "none" };
    }
    if (rawIntent.version === 4) return this.recoverRemovalLocked(root, rawIntent);
    if (rawIntent.version === 3) return this.recoverRelocationLocked(root, rawIntent);
    if (rawIntent.version === 2) return this.recoverBundleLocked(root, rawIntent);
    const intent = this.validateIntent(rawIntent);
    const manifest = await this.loadManifest(root);
    const committed = findEntry(manifest, intent.projectId, intent.pageId);
    const committedHash = committed?.generatedHash || null;
    const targetPath = this.resolveTarget(root, intent.targetRelativePath);
    const stagedPath = this.resolveTarget(root, intent.stagedRelativePath);
    const activeHash = await this.hashManagedFile(targetPath);
    const stagedHash = await this.hashManagedFile(stagedPath);

    if (stagedHash !== null && stagedHash !== intent.candidateGeneratedHash) {
      return { status: "conflict", reason: "ambiguous_recovery_state" };
    }

    if (activeHash === intent.candidateGeneratedHash) {
      if (committedHash !== intent.candidateGeneratedHash) {
        if (committedHash !== intent.previousGeneratedHash) {
          return { status: "conflict", reason: "ambiguous_recovery_state" };
        }
        await this.saveManifest(root, withEntry(manifest, intent.nextEntry));
      }
      await this.fs.rm(stagedPath, { force: true });
      await this.fs.rm(intentPath, { force: true });
      return { status: "recovered", generatedHash: intent.candidateGeneratedHash };
    }

    if (activeHash === intent.previousGeneratedHash && committedHash === intent.previousGeneratedHash) {
      await this.fs.rm(stagedPath, { force: true });
      await this.fs.rm(intentPath, { force: true });
      return { status: "not_activated" };
    }

    return { status: "conflict", reason: "ambiguous_recovery_state" };
  }

  async removeManagedPageLocked(root, candidate, ownershipEvidence = null) {
    const manifest = await this.loadManifest(root);
    if (!this.removalAuthorityMatches(manifest, candidate)) {
      return { status: "stale_evidence", projectId: candidate.projectId, pageId: candidate.pageId };
    }
    const previous = findEntry(manifest, candidate.projectId, candidate.pageId);
    if (!this.removalEntryMatches(previous, candidate)) {
      return { status: "stale_evidence", projectId: candidate.projectId, pageId: candidate.pageId };
    }
    if (ownershipEvidence && JSON.stringify(previous) !== JSON.stringify(ownershipEvidence.entry)) {
      return { status: "stale_evidence" };
    }
    if (previous.conflict) {
      return {
        status: "conflict",
        reason: "protected_conflict",
        projectId: candidate.projectId,
        pageId: candidate.pageId,
      };
    }

    const files = [
      {
        kind: "page",
        sourceRelativePath: previous.targetRelativePath,
        contentHash: previous.generatedHash,
      },
      ...manifestAssets(previous).map((asset) => ({
        kind: "asset",
        assetReferenceId: asset.referenceId,
        sourceRelativePath: asset.targetRelativePath,
        contentHash: asset.contentHash,
      })),
    ];
    for (const file of files) {
      await this.assertSafeExistingPath(root, file.sourceRelativePath);
      if (ownershipEvidence) {
        const metadata = this.safeManagedMutationCommitter.metadata;
        const safe = await metadata.safeFilesystem(root);
        const actual = await metadata.observeFile(root, file.sourceRelativePath, safe);
        const known = ownershipEvidence.files[file.sourceRelativePath];
        if (!actual || !known || actual.identity.device !== known.device || actual.identity.inode !== known.inode) {
          return { status: "conflict", reason: "ownership_changed" };
        }
        file.contentHash = actual.sha256;
      }
      const currentHash = await this.hashManagedFile(this.resolveTarget(root, file.sourceRelativePath));
      if (currentHash !== file.contentHash) {
        return {
          status: "conflict",
          reason: "unexpected_local_edit",
          projectId: candidate.projectId,
          pageId: candidate.pageId,
          fileKind: file.kind,
          ...(file.kind === "asset" ? { assetReferenceId: file.assetReferenceId } : {}),
        };
      }
    }

    const nextManifest = withoutEntryAndContent(manifest, candidate.projectId, candidate.pageId);
    validateManifest(nextManifest);
    if (this.safeManagedMutationCommitter) {
      return this.safeManagedMutationCommitter.commit({
        storageRoot: root,
        operation: ownershipEvidence ? "authoritative_removal" : "managed_removal",
        projectId: candidate.projectId,
        pageId: candidate.pageId,
        expectedManifest: manifest,
        nextManifest,
        previousEntry: previous,
        nextEntry: null,
        authority: {
          rootPageId: candidate.evidence.rootPageId,
          completedAt: candidate.evidence.completedAt,
          generation: candidate.evidence.generation,
        },
        files: files.map((file) => ({
          ...file,
          referenceId: file.assetReferenceId ?? null,
        })),
      });
    }

    const intentFiles = files.map((file) => {
      const directory = path.dirname(file.sourceRelativePath);
      const basename = path.basename(file.sourceRelativePath);
      return {
        ...file,
        recoveryRelativePath: path.join(
          directory,
          `.${basename}.docnest-remove-${this.randomId()}`,
        ),
      };
    });
    for (const file of intentFiles) {
      await this.assertSafeExistingPath(root, file.recoveryRelativePath);
      if (await this.hashManagedFile(this.resolveTarget(root, file.recoveryRelativePath)) !== null) {
        return {
          status: "conflict",
          reason: "unmanaged_target_collision",
          projectId: candidate.projectId,
          pageId: candidate.pageId,
          fileKind: file.kind,
        };
      }
    }

    const intent = {
      version: 4,
      kind: "managed_page_removal",
      projectId: candidate.projectId,
      pageId: candidate.pageId,
      previousEntry: previous,
      authority: {
        rootPageId: candidate.evidence.rootPageId,
        completedAt: candidate.evidence.completedAt,
        generation: candidate.evidence.generation,
      },
      files: intentFiles,
      completed: [],
    };
    const intentPath = this.statePath(root, INTENT_FILE);
    await this.atomicJsonWrite(intentPath, intent);

    try {
      for (const file of intentFiles) {
        const sourcePath = this.resolveTarget(root, file.sourceRelativePath);
        const recoveryPath = this.resolveTarget(root, file.recoveryRelativePath);
        if (await this.hashManagedFile(sourcePath) !== file.contentHash
          || await this.hashManagedFile(recoveryPath) !== null) {
          throw new SafePageCommitError("LOCAL_CONFLICT", "Managed removal input changed.");
        }
        await this.fs.rename(sourcePath, recoveryPath);
        if (await this.hashManagedFile(sourcePath) !== null
          || await this.hashManagedFile(recoveryPath) !== file.contentHash) {
          throw new SafePageCommitError("RECOVERY_REQUIRED", "Managed removal activation is incomplete.");
        }
        intent.completed.push(file.sourceRelativePath);
        await this.atomicJsonWrite(intentPath, intent);
      }
      for (const file of intentFiles) {
        if (await this.hashManagedFile(this.resolveTarget(root, file.sourceRelativePath)) !== null
          || await this.hashManagedFile(this.resolveTarget(root, file.recoveryRelativePath))
            !== file.contentHash) {
          throw new SafePageCommitError("RECOVERY_REQUIRED", "Managed removal activation is incomplete.");
        }
      }
      await this.saveManifest(root, nextManifest);
    } catch (error) {
      const recovery = await this.recoverRemovalLocked(root, intent);
      if (recovery.status === "conflict") return recovery;
      if (error?.code === "LOCAL_CONFLICT") {
        return {
          status: "conflict",
          reason: "unexpected_local_edit",
          projectId: candidate.projectId,
          pageId: candidate.pageId,
        };
      }
      throw new SafePageCommitError(
        "REMOVAL_FAILED",
        "Managed page removal could not reach a committed state.",
        { cause: error },
      );
    }

    let recoveryPending = false;
    try {
      const recovery = await this.recoverRemovalLocked(root, intent);
      recoveryPending = recovery.status === "conflict";
    } catch {
      recoveryPending = true;
    }
    return {
      status: "removed",
      projectId: candidate.projectId,
      pageId: candidate.pageId,
      filesRemoved: intentFiles.length,
      ...(recoveryPending ? { recoveryPending: true } : {}),
    };
  }

  async relocatePageLocked(root, request) {
    const manifest = await this.loadManifest(root);
    const previous = findEntry(manifest, request.projectId, request.pageId);
    if (!previous) {
      throw new SafePageCommitError("PAGE_NOT_COMMITTED", "The page has no committed output to relocate.");
    }
    if (previous.targetRelativePath === request.targetRelativePath) {
      return { status: "unchanged", generatedHash: previous.generatedHash };
    }
    if (request.ownershipEvidence && JSON.stringify(previous) !== JSON.stringify(request.ownershipEvidence.entry)) {
      return { status: "conflict", reason: "stale_evidence" };
    }
    if (!request.ownershipEvidence && !await this.entryIsActive(root, previous)) {
      return { status: "conflict", reason: "unexpected_local_edit" };
    }

    const nextPageDirectory = path.dirname(request.targetRelativePath);
    const requiredAssets = manifestAssets(previous).filter((asset) => asset.required);
    const movedAssets = requiredAssets.map((asset) => ({
      ...asset,
      targetRelativePath: path.join(
        nextPageDirectory,
        "assets",
        path.basename(asset.targetRelativePath),
      ),
    }));
    const nextEntry = {
      ...previous,
      targetRelativePath: request.targetRelativePath,
      assets: [
        ...manifestAssets(previous).filter((asset) => !asset.required),
        ...movedAssets,
      ].sort((left, right) => {
        const leftKey = `${left.targetRelativePath}\u0000${left.referenceId}`;
        const rightKey = `${right.targetRelativePath}\u0000${right.referenceId}`;
        return leftKey === rightKey ? 0 : leftKey < rightKey ? -1 : 1;
      }),
    };
    if (nextEntry.assets.length === 0) delete nextEntry.assets;

    const nextManifest = withEntry(manifest, nextEntry);
    validateManifest(nextManifest);
    const oldOwnedKeys = new Set([
      assetPathKey(previous.targetRelativePath),
      ...manifestAssets(previous).map((asset) => assetPathKey(asset.targetRelativePath)),
    ]);
    const otherOwnedKeys = new Set();
    for (const entry of manifest.pages) {
      if (entry.projectId === request.projectId && entry.pageId === request.pageId) continue;
      otherOwnedKeys.add(assetPathKey(entry.targetRelativePath));
      for (const asset of manifestAssets(entry)) otherOwnedKeys.add(assetPathKey(asset.targetRelativePath));
    }

    const files = [
      {
        kind: "page",
        sourceRelativePath: previous.targetRelativePath,
        targetRelativePath: request.targetRelativePath,
        contentHash: previous.generatedHash,
      },
      ...requiredAssets.map((asset) => ({
        kind: "asset",
        sourceRelativePath: asset.targetRelativePath,
        targetRelativePath: movedAssets.find((item) => item.referenceId === asset.referenceId)
          .targetRelativePath,
        contentHash: asset.contentHash,
      })),
    ].filter((file) => assetPathKey(file.sourceRelativePath) !== assetPathKey(file.targetRelativePath));

    if (request.ownershipEvidence) {
      const metadata = this.safeManagedMutationCommitter.metadata;
      const safe = await metadata.safeFilesystem(root);
      for (const file of files) {
        const actual = await metadata.observeFile(root, file.sourceRelativePath, safe);
        const known = request.ownershipEvidence.files[file.sourceRelativePath];
        if (!actual || !known || actual.identity.device !== known.device || actual.identity.inode !== known.inode) {
          return { status: "conflict", reason: "ownership_changed" };
        }
        file.contentHash = actual.sha256;
      }
    }

    for (const file of files) {
      const targetKey = assetPathKey(file.targetRelativePath);
      if (otherOwnedKeys.has(targetKey)) {
        return { status: "conflict", reason: "managed_target_collision" };
      }
      await this.assertSafeExistingPath(root, file.targetRelativePath);
      const currentHash = await this.hashManagedFile(this.resolveTarget(root, file.targetRelativePath));
      if (currentHash !== null && !oldOwnedKeys.has(targetKey)) {
        return { status: "conflict", reason: "unmanaged_target_collision" };
      }
    }

    if (this.safeManagedMutationCommitter) {
      return this.safeManagedMutationCommitter.commit({
        storageRoot: root,
        operation: "relocation",
        projectId: request.projectId,
        pageId: request.pageId,
        expectedManifest: manifest,
        nextManifest,
        previousEntry: previous,
        nextEntry,
        authority: null,
        files: files.map((file) => ({
          kind: file.kind,
          referenceId: file.kind === "asset"
            ? requiredAssets.find((asset) => asset.targetRelativePath === file.sourceRelativePath)
              ?.referenceId || null
            : null,
          sourceRelativePath: file.sourceRelativePath,
          destinationRelativePath: file.targetRelativePath,
          contentHash: file.contentHash,
        })),
      });
    }

    const intentFiles = files.map((file) => {
      const targetDirectory = path.dirname(file.targetRelativePath);
      const basename = path.basename(file.targetRelativePath);
      return {
        ...file,
        stagedRelativePath: path.join(
          targetDirectory,
          `.${basename}.docnest-relocate-${this.randomId()}`,
        ),
      };
    });
    const intent = {
      version: 3,
      kind: "page_bundle_relocation",
      projectId: request.projectId,
      pageId: request.pageId,
      previousEntry: previous,
      nextEntry,
      files: intentFiles,
      completed: [],
    };
    const intentPath = this.statePath(root, INTENT_FILE);
    await this.atomicJsonWrite(intentPath, intent);
    try {
      for (const file of intentFiles) {
        await this.ensureDirectory(root, path.dirname(file.targetRelativePath));
        const sourcePath = this.resolveTarget(root, file.sourceRelativePath);
        if (await this.hashManagedFile(sourcePath) !== file.contentHash) {
          throw new SafePageCommitError("LOCAL_CONFLICT", "Managed relocation source changed.");
        }
        const stagedPath = this.resolveTarget(root, file.stagedRelativePath);
        await this.writeExclusiveFile(stagedPath, await this.fs.readFile(sourcePath));
        if (await this.hashManagedFile(stagedPath) !== file.contentHash) {
          throw new SafePageCommitError("STAGED_WRITE_INVALID", "Staged relocation validation failed.");
        }
      }
      for (const file of intentFiles) {
        if (await this.hashManagedFile(this.resolveTarget(root, file.sourceRelativePath))
          !== file.contentHash) {
          throw new SafePageCommitError("LOCAL_CONFLICT", "Managed relocation source changed.");
        }
        await this.fs.rename(
          this.resolveTarget(root, file.stagedRelativePath),
          this.resolveTarget(root, file.targetRelativePath),
        );
        intent.completed.push(file.targetRelativePath);
        await this.atomicJsonWrite(intentPath, intent);
      }
      if (!await this.entryIsActive(root, nextEntry)) {
        throw new SafePageCommitError("RECOVERY_REQUIRED", "Relocated page bundle is incomplete.");
      }
      await this.saveManifest(root, nextManifest);
    } catch (error) {
      const recovery = await this.recoverRelocationLocked(root, intent);
      if (recovery.status === "conflict") return recovery;
      throw new SafePageCommitError(
        "RELOCATION_FAILED",
        "The page bundle could not be relocated safely.",
        { cause: error },
      );
    }

    let recoveryPending = false;
    try {
      const recovery = await this.recoverRelocationLocked(root, intent);
      recoveryPending = recovery.status === "conflict";
    } catch {
      recoveryPending = true;
    }
    return {
      status: "committed",
      generatedHash: nextEntry.generatedHash,
      relocated: true,
      fromRelativePath: previous.targetRelativePath,
      toRelativePath: nextEntry.targetRelativePath,
      ...(recoveryPending ? { recoveryPending: true } : {}),
    };
  }

  async commitBundleLocked(root, bundle, options = {}) {
    const { page, plan, candidatesByReference } = bundle;
    const manifest = await this.loadManifest(root);
    const previous = findEntry(manifest, page.projectId, page.pageId);
    if (previous && previous.targetRelativePath !== page.targetRelativePath) {
      throw new SafePageCommitError("PATH_CHANGE_UNSUPPORTED", "Page relocation is outside this capability.");
    }
    const conflictDecision = options.conflictDecision || null;
    let observedAssetsByPath = null;
    if (conflictDecision) {
      if (!previous
        || previous.ownershipId !== conflictDecision.conflict.ownershipId
        || previous.generatedHash !== conflictDecision.conflict.generatedHash
        || !conflictIdentityMatches(previous.conflict, conflictDecision.conflict)) {
        return { status: "stale_conflict", projectId: page.projectId, pageId: page.pageId };
      }
      if (!await this.conflictFilesStillMatch(root, previous, previous.conflict)) {
        return { status: "conflict_changed", projectId: page.projectId, pageId: page.pageId };
      }
      observedAssetsByPath = new Map(previous.conflict.observedAssets.map((asset) => [
        assetPathKey(asset.targetRelativePath),
        asset.observedLocalHash,
      ]));
    }

    const targetKeys = new Set([assetPathKey(page.targetRelativePath)]);
    for (const asset of plan.assets) {
      const key = assetPathKey(asset.targetRelativePath);
      if (targetKeys.has(key)) {
        throw new SafePageCommitError("INVALID_ASSET_PLAN", "The bundle contains colliding managed paths.");
      }
      targetKeys.add(key);
    }
    const otherManagedPaths = new Set();
    for (const entry of manifest.pages) {
      if (entry.projectId === page.projectId && entry.pageId === page.pageId) continue;
      otherManagedPaths.add(assetPathKey(entry.targetRelativePath));
      for (const asset of manifestAssets(entry)) {
        otherManagedPaths.add(assetPathKey(asset.targetRelativePath));
      }
    }
    if ([...targetKeys].some((key) => otherManagedPaths.has(key))) {
      throw new SafePageCommitError(
        "MANAGED_TARGET_COLLISION",
        "The page bundle collides with output owned by another page.",
      );
    }

    await this.assertSafeExistingPath(root, page.targetRelativePath);
    const pageTargetPath = this.resolveTarget(root, page.targetRelativePath);
    const currentPageHash = await this.hashManagedFile(pageTargetPath);
    const previousPageHash = conflictDecision
      ? previous.conflict.observedLocalHash
      : previous?.generatedHash || null;
    if (currentPageHash !== previousPageHash) {
      return {
        status: conflictDecision ? "conflict_changed" : "conflict",
        reason: "unexpected_local_edit",
        fileKind: "page",
        expectedGeneratedHash: previousPageHash,
        currentHash: currentPageHash,
      };
    }

    const previousAssets = manifestAssets(previous);
    const requiredHashes = new Map();
    const expectedActiveHashes = new Map([[assetPathKey(page.targetRelativePath), currentPageHash]]);
    const expectedActivePaths = new Map([[assetPathKey(page.targetRelativePath), page.targetRelativePath]]);
    if (conflictDecision) {
      for (const asset of previousAssets) {
        expectedActiveHashes.set(
          assetPathKey(asset.targetRelativePath),
          observedAssetsByPath.get(assetPathKey(asset.targetRelativePath)),
        );
        expectedActivePaths.set(assetPathKey(asset.targetRelativePath), asset.targetRelativePath);
      }
    }
    const plannedStates = [];
    for (const planned of plan.assets) {
      await this.assertSafeExistingPath(root, planned.targetRelativePath);
      const targetPath = this.resolveTarget(root, planned.targetRelativePath);
      const currentHash = await this.hashManagedFile(targetPath);
      const prior = previousAssets.find((asset) =>
        assetPathKey(asset.targetRelativePath) === assetPathKey(planned.targetRelativePath)) || null;
      const expectedCurrentHash = conflictDecision && prior
        ? observedAssetsByPath.get(assetPathKey(planned.targetRelativePath))
        : prior?.contentHash || null;
      if (currentHash !== expectedCurrentHash) {
        return {
          status: conflictDecision ? "conflict_changed" : "conflict",
          reason: prior ? "unexpected_local_edit" : "unmanaged_target_collision",
          fileKind: "asset",
          assetReferenceId: planned.referenceId,
          expectedContentHash: prior?.contentHash || null,
          currentHash,
        };
      }

      const candidate = candidatesByReference.get(planned.referenceId) || null;
      if (!candidate) {
        const reusable = prior
          && prior.referenceId === planned.referenceId
          && prior.sourceBlockId === planned.sourceBlockId
          && normalizeRelativePath(prior.targetRelativePath)
            === normalizeRelativePath(planned.targetRelativePath)
          && currentHash === prior.contentHash;
        if (!reusable) {
          throw new SafePageCommitError(
            "MISSING_ASSET_CANDIDATE",
            "A required asset has no candidate or valid committed output.",
          );
        }
        requiredHashes.set(planned.referenceId, prior.contentHash);
      } else {
        requiredHashes.set(planned.referenceId, candidate.contentHash);
      }
      expectedActiveHashes.set(assetPathKey(planned.targetRelativePath), currentHash);
      expectedActivePaths.set(assetPathKey(planned.targetRelativePath), planned.targetRelativePath);
      plannedStates.push({ planned, candidate, currentHash });
    }

    const nextEntry = {
      projectId: page.projectId,
      pageId: page.pageId,
      ownershipId: previous?.ownershipId || this.randomId(),
      targetRelativePath: page.targetRelativePath,
      generatedHash: page.generatedHash,
      sourceMap: page.sourceMap,
      assets: buildNextAssets(previous, plan, requiredHashes),
    };
    validateManifest({ version: 1, pages: [nextEntry] });

    const changedAssets = plannedStates.filter((state) =>
      state.candidate && state.currentHash !== state.candidate.contentHash);
    const pageChanged = currentPageHash !== page.generatedHash;
    if (changedAssets.length === 0 && !pageChanged) {
      if (!await this.entryIsActive(root, nextEntry)) {
        return { status: "conflict", reason: "unexpected_local_edit" };
      }
      if (this.entriesEqual(previous, nextEntry)) {
        return { status: "unchanged", generatedHash: page.generatedHash };
      }
      await this.saveManifest(root, withEntry(manifest, nextEntry));
      return { status: "committed", generatedHash: page.generatedHash, metadataOnly: true };
    }

    const files = [];
    for (const state of changedAssets) {
      const targetDirectory = path.dirname(state.planned.targetRelativePath);
      await this.ensureDirectory(root, targetDirectory);
      const basename = path.basename(state.planned.targetRelativePath);
      files.push({
        kind: "asset",
        referenceId: state.planned.referenceId,
        sourceBlockId: state.planned.sourceBlockId,
        targetRelativePath: normalizeRelativePath(state.planned.targetRelativePath),
        stagedRelativePath: path.join(
          targetDirectory,
          `.${basename}.docnest-stage-${this.randomId()}`,
        ),
        backupRelativePath: state.currentHash === null
          ? null
          : path.join(targetDirectory, `.${basename}.docnest-backup-${this.randomId()}`),
        previousHash: state.currentHash,
        candidateHash: state.candidate.contentHash,
        content: state.candidate.bytes,
      });
    }
    if (pageChanged) {
      const targetDirectory = path.dirname(page.targetRelativePath);
      await this.ensureDirectory(root, targetDirectory);
      const basename = path.basename(page.targetRelativePath);
      files.push({
        kind: "page",
        targetRelativePath: page.targetRelativePath,
        stagedRelativePath: path.join(
          targetDirectory,
          `.${basename}.docnest-stage-${this.randomId()}`,
        ),
        backupRelativePath: currentPageHash === null
          ? null
          : path.join(targetDirectory, `.${basename}.docnest-backup-${this.randomId()}`),
        previousHash: currentPageHash,
        candidateHash: page.generatedHash,
        content: page.markdown,
      });
    }

    const intentFiles = files.map(({ content, ...file }) => file);
    const intent = {
      version: 2,
      kind: "page_asset_bundle",
      projectId: page.projectId,
      pageId: page.pageId,
      previousEntry: previous,
      nextEntry,
      files: intentFiles,
      completed: [],
    };
    const intentPath = this.statePath(root, INTENT_FILE);
    const stagedPaths = [];
    let intentWritten = false;
    try {
      for (const file of files) {
        if (file.backupRelativePath !== null) {
          await this.assertSafeExistingPath(root, file.backupRelativePath);
          if (await this.hashManagedFile(this.resolveTarget(root, file.backupRelativePath)) !== null) {
            throw new SafePageCommitError(
              "UNMANAGED_TARGET_COLLISION",
              "A managed backup target already exists.",
            );
          }
        }
        const stagedPath = this.resolveTarget(root, file.stagedRelativePath);
        await this.writeExclusiveFile(stagedPath, file.content);
        stagedPaths.push(stagedPath);
        if (await this.hashManagedFile(stagedPath) !== file.candidateHash) {
          throw new SafePageCommitError("STAGED_WRITE_INVALID", "Staged bundle validation failed.");
        }
      }
      await this.atomicJsonWrite(intentPath, intent);
      intentWritten = true;

      for (const [targetKey, expectedHash] of expectedActiveHashes) {
        const relativePath = expectedActivePaths.get(targetKey);
        await this.assertSafeExistingPath(root, relativePath);
        const activeHash = await this.hashManagedFile(this.resolveTarget(root, relativePath));
        if (activeHash !== expectedHash) {
          await this.cleanupBundleFiles(root, this.validateBundleIntent(intent));
          await this.fs.rm(intentPath, { force: true });
          intentWritten = false;
          return {
            status: conflictDecision ? "conflict_changed" : "conflict",
            reason: "unexpected_local_edit",
            currentHash: activeHash,
          };
        }
      }

      try {
        for (const file of files) {
          const targetPath = this.resolveTarget(root, file.targetRelativePath);
          await this.assertSafeExistingPath(root, file.targetRelativePath);
          if (file.previousHash !== null) {
            const backupPath = this.resolveTarget(root, file.backupRelativePath);
            if (await this.hashManagedFile(backupPath) !== null) {
              throw new SafePageCommitError(
                "UNMANAGED_TARGET_COLLISION",
                "A managed backup target appeared during activation.",
              );
            }
            await this.fs.rename(targetPath, backupPath);
          }
          await this.fs.rename(this.resolveTarget(root, file.stagedRelativePath), targetPath);
          if (await this.hashManagedFile(targetPath) !== file.candidateHash) {
            throw new SafePageCommitError("RECOVERY_REQUIRED", "Activated bundle output is invalid.");
          }
          intent.completed.push(file.targetRelativePath);
          await this.atomicJsonWrite(intentPath, intent);
        }
      } catch (error) {
        const recovery = await this.recoverBundleLocked(root, intent);
        if (recovery.status === "recovered") {
          return { status: "committed", generatedHash: page.generatedHash, recovered: true };
        }
        if (recovery.status === "conflict") return recovery;
        throw new SafePageCommitError(
          "ACTIVATION_FAILED",
          "The staged page bundle could not be activated and was rolled back.",
          { cause: error },
        );
      }

      if (!await this.entryIsActive(root, nextEntry)) {
        throw new SafePageCommitError("RECOVERY_REQUIRED", "The active page bundle is incomplete.");
      }
      try {
        await this.saveManifest(root, withEntry(manifest, nextEntry));
      } catch (error) {
        throw new SafePageCommitError(
          "COMMIT_INTERRUPTED",
          "The page bundle is active but manifest advancement requires recovery.",
          { cause: error },
        );
      }

      let recoveryPending = false;
      try {
        await this.cleanupBundleFiles(root, this.validateBundleIntent(intent));
        await this.fs.rm(intentPath, { force: true });
      } catch {
        recoveryPending = true;
      }
      return {
        status: "committed",
        generatedHash: page.generatedHash,
        ...(recoveryPending ? { recoveryPending: true } : {}),
      };
    } catch (error) {
      if (!intentWritten) {
        for (const stagedPath of stagedPaths) {
          await this.fs.rm(stagedPath, { force: true }).catch(() => {});
        }
      }
      throw error;
    }
  }

  async commitLocked(root, candidate) {
    const manifest = await this.loadManifest(root);
    const previous = findEntry(manifest, candidate.projectId, candidate.pageId);
    if (previous && previous.targetRelativePath !== candidate.targetRelativePath) {
      throw new SafePageCommitError("PATH_CHANGE_UNSUPPORTED", "Page relocation is outside this capability.");
    }
    if (manifestAssets(previous).length > 0) {
      throw new SafePageCommitError(
        "ASSET_PLAN_REQUIRED",
        "An asset plan is required for a page that owns managed assets.",
      );
    }

    const targetPath = this.resolveTarget(root, candidate.targetRelativePath);
    const currentHash = await this.hashManagedFile(targetPath);
    const expectedHash = previous?.generatedHash || null;
    if (currentHash !== expectedHash) {
      return {
        status: "conflict",
        reason: "unexpected_local_edit",
        expectedGeneratedHash: expectedHash,
        currentHash,
      };
    }
    const nextEntry = Object.freeze({
      projectId: candidate.projectId,
      pageId: candidate.pageId,
      ownershipId: previous?.ownershipId || this.randomId(),
      targetRelativePath: candidate.targetRelativePath,
      generatedHash: candidate.generatedHash,
      sourceMap: candidate.sourceMap,
    });
    if (currentHash === candidate.generatedHash && previous) {
      if (JSON.stringify(previous.sourceMap) === JSON.stringify(candidate.sourceMap)) {
        return { status: "unchanged", generatedHash: candidate.generatedHash };
      }
      await this.saveManifest(root, withEntry(manifest, nextEntry));
      return {
        status: "committed",
        generatedHash: candidate.generatedHash,
        metadataOnly: true,
      };
    }

    const targetDirectory = path.dirname(candidate.targetRelativePath);
    await this.ensureDirectory(root, targetDirectory);
    const stageName = `.${path.basename(candidate.targetRelativePath)}.docnest-stage-${this.randomId()}`;
    const stagedRelativePath = path.join(targetDirectory, stageName);
    const stagedPath = this.resolveTarget(root, stagedRelativePath);
    const intentPath = this.statePath(root, INTENT_FILE);
    let intentWritten = false;
    let stageOwned = false;

    try {
      await this.writeExclusiveFile(stagedPath, candidate.markdown);
      stageOwned = true;
      if (await this.hashManagedFile(stagedPath) !== candidate.generatedHash) {
        throw new SafePageCommitError("STAGED_WRITE_INVALID", "Staged page validation failed.");
      }

      const intent = {
        version: 1,
        projectId: candidate.projectId,
        pageId: candidate.pageId,
        targetRelativePath: candidate.targetRelativePath,
        stagedRelativePath,
        previousGeneratedHash: expectedHash,
        candidateGeneratedHash: candidate.generatedHash,
        nextEntry,
      };
      await this.atomicJsonWrite(intentPath, intent);
      intentWritten = true;

      const activationHash = await this.hashManagedFile(targetPath);
      if (activationHash !== expectedHash) {
        await this.fs.rm(stagedPath, { force: true });
        stageOwned = false;
        await this.fs.rm(intentPath, { force: true });
        intentWritten = false;
        return {
          status: "conflict",
          reason: "unexpected_local_edit",
          expectedGeneratedHash: expectedHash,
          currentHash: activationHash,
        };
      }

      try {
        await this.fs.rename(stagedPath, targetPath);
        stageOwned = false;
      } catch (error) {
        const recovery = await this.recoverLocked(root);
        if (recovery.status === "recovered") {
          return { status: "committed", generatedHash: candidate.generatedHash, recovered: true };
        }
        if (recovery.status === "conflict") return recovery;
        throw new SafePageCommitError("ACTIVATION_FAILED", "The staged page could not be activated.", { cause: error });
      }

      if (await this.hashManagedFile(targetPath) !== candidate.generatedHash) {
        throw new SafePageCommitError("RECOVERY_REQUIRED", "Activated output could not be validated.");
      }

      try {
        await this.saveManifest(root, withEntry(manifest, nextEntry));
      } catch (error) {
        throw new SafePageCommitError(
          "COMMIT_INTERRUPTED",
          "The page was activated but manifest advancement requires recovery.",
          { cause: error },
        );
      }

      let recoveryPending = false;
      try {
        await this.fs.rm(intentPath, { force: true });
      } catch {
        recoveryPending = true;
      }
      return {
        status: "committed",
        generatedHash: candidate.generatedHash,
        ...(recoveryPending ? { recoveryPending: true } : {}),
      };
    } catch (error) {
      if (!intentWritten && stageOwned) await this.fs.rm(stagedPath, { force: true }).catch(() => {});
      throw error;
    }
  }
}

function createLegacyUnsafeSinglePageCommitterForTests(options = {}) {
  return new SafePageCommitter({
    ...options,
    [LEGACY_UNSAFE_STORAGE_MUTATION_TEST_TOKEN]: LEGACY_UNSAFE_STORAGE_MUTATION_TEST_TOKEN,
  });
}

function createLegacyUnsafePageAssetBundleCommitterForTests(options = {}) {
  return new SafePageCommitter({
    ...options,
    [LEGACY_UNSAFE_STORAGE_MUTATION_TEST_TOKEN]: LEGACY_UNSAFE_STORAGE_MUTATION_TEST_TOKEN,
  });
}

module.exports = {
  SafePageCommitError,
  SafePageCommitter,
  createLegacyUnsafePageAssetBundleCommitterForTests,
  createLegacyUnsafeSinglePageCommitterForTests,
  validateManifest,
  snapshotRemovalCandidate,
};

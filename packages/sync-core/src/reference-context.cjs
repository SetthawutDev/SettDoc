/*
 * Purpose: Resolves page and attachment references against an explicit candidate path context.
 * Used by:
 *   - packages/sync-core/src/asset-candidate.cjs
 *   - packages/sync-core/src/asset-planner.cjs
 *   - packages/sync-core/src/asset-retriever.cjs
 *   - packages/sync-core/src/conflict-resolver.cjs
 *   - packages/sync-core/src/hierarchy-path-planner.cjs
 *   - packages/sync-core/src/internal/sync-run/shared.cjs
 *   - packages/sync-core/src/markdown-converter.cjs
 *   - tests/engine/asset-planning-retrieval.test.cjs
 *   - tests/engine/hierarchy-path-planner.test.cjs
 *   - tests/engine/reference-resolution.test.cjs
 */
const path = require("node:path");

const CONTEXT_KEYS = new Set(["pageTargets", "assetTargets"]);

function requireObject(value, name) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${name} must be an object.`);
  }
  return value;
}

// Reject incomplete or inconsistent input at this boundary, before later operations can mistake it
// for trusted evidence.
function validateMirrorRelativePath(value, name = "target") {
  if (typeof value !== "string" || value.length === 0) {
    throw new TypeError(`${name} must be a non-empty relative mirror path.`);
  }
  if (/[\u0000-\u001f\u007f]/.test(value)
    || value.includes("\\")
    || path.posix.isAbsolute(value)
    || path.win32.isAbsolute(value)
    || /^[a-z][a-z0-9+.-]*:/i.test(value)) {
    throw new TypeError(`${name} must be a safe relative mirror path.`);
  }
  const segments = value.split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")
    || path.posix.normalize(value) !== value) {
    throw new TypeError(`${name} must not contain traversal or malformed segments.`);
  }
  return value;
}

function normalizeTargets(value, name) {
  if (value === undefined) return Object.freeze({});
  const targets = requireObject(value, name);
  const prototype = Object.getPrototypeOf(targets);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new TypeError(`${name} must be a plain identity-to-path mapping.`);
  }
  const normalized = Object.create(null);
  for (const [sourceId, target] of Object.entries(targets)) {
    if (sourceId.length === 0 || /[\u0000-\u001f\u007f]/.test(sourceId)) {
      throw new TypeError(`${name} keys must be stable non-empty identities.`);
    }
    normalized[sourceId] = validateMirrorRelativePath(target, `${name}.${sourceId}`);
  }
  return Object.freeze(normalized);
}

function createReferenceResolutionContext(input = {}) {
  const context = requireObject(input, "referenceContext");
  for (const key of Object.keys(context)) {
    if (!CONTEXT_KEYS.has(key)) throw new TypeError("referenceContext contains unsupported fields.");
  }
  return Object.freeze({
    pageTargets: normalizeTargets(context.pageTargets, "pageTargets"),
    assetTargets: normalizeTargets(context.assetTargets, "assetTargets"),
  });
}

function relativeTarget(fromPagePath, targetPath) {
  const from = validateMirrorRelativePath(fromPagePath, "targetRelativePath");
  const target = validateMirrorRelativePath(targetPath, "reference target");
  const relative = path.posix.relative(path.posix.dirname(from), target);
  return relative || path.posix.basename(target);
}

function resolveTargets(targets, fromPagePath) {
  const resolved = Object.create(null);
  for (const [sourceId, targetPath] of Object.entries(targets)) {
    resolved[sourceId] = relativeTarget(fromPagePath, targetPath);
  }
  return Object.freeze(resolved);
}

function resolveReferenceTargets(context, fromPagePath) {
  const normalized = createReferenceResolutionContext(context);
  validateMirrorRelativePath(fromPagePath, "targetRelativePath");
  return Object.freeze({
    pageTargets: resolveTargets(normalized.pageTargets, fromPagePath),
    assetTargets: resolveTargets(normalized.assetTargets, fromPagePath),
  });
}

module.exports = {
  createReferenceResolutionContext,
  resolveReferenceTargets,
  validateMirrorRelativePath,
};

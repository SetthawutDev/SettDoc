/*
 * Purpose: Validates candidate attachment bytes and identity before storage can consider publication.
 * Used by:
 *   - packages/storage/src/internal/page-commit/primitives.cjs
 *   - packages/sync-core/src/asset-retriever.cjs
 *   - tests/engine/conflict-resolution.test.cjs
 *   - tests/engine/project-cleanup.test.cjs
 *   - tests/engine/runtime-storage-integration.test.cjs
 *   - tests/engine/safe-managed-removal.test.cjs
 *   - tests/engine/safe-page-asset-bundle-migration.test.cjs
 *   - tests/engine/safe-remaining-storage-mutations.test.cjs
 *   - tests/helpers/safe-page-asset-commit-fixture.cjs
 *   - tests/helpers/sync-reconciliation-engine-fixture.cjs
 *   - tests/integration/desktop-conflicts.test.cjs
 */
const { createHash } = require("node:crypto");
const { validateMirrorRelativePath } = require("./reference-context.cjs");

const CANDIDATE_KEYS = new Set([
  "referenceId",
  "sourceBlockId",
  "targetRelativePath",
  "bytes",
  "contentHash",
]);

function requireIdentity(value, name) {
  if (typeof value !== "string" || value.length === 0
    || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new TypeError(`${name} must be a stable non-empty identity.`);
  }
  return value;
}

function copyBytes(value) {
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) return Buffer.from(value);
  if (value instanceof ArrayBuffer) return Buffer.from(new Uint8Array(value));
  throw new TypeError("assetCandidate.bytes must contain binary data.");
}

function createAssetCandidate(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("assetCandidate must be an object.");
  }
  for (const key of Object.keys(input)) {
    if (!CANDIDATE_KEYS.has(key)) throw new TypeError("assetCandidate contains unsupported fields.");
  }
  const referenceId = requireIdentity(input.referenceId, "assetCandidate.referenceId");
  const sourceBlockId = requireIdentity(input.sourceBlockId, "assetCandidate.sourceBlockId");
  const targetRelativePath = validateMirrorRelativePath(
    input.targetRelativePath,
    "assetCandidate.targetRelativePath",
  );
  const privateBytes = copyBytes(input.bytes);
  if (privateBytes.length === 0) throw new TypeError("assetCandidate.bytes must not be empty.");
  const expectedHash = createHash("sha256").update(privateBytes).digest("hex");
  if (input.contentHash !== undefined && input.contentHash !== expectedHash) {
    throw new TypeError("assetCandidate.contentHash does not match its bytes.");
  }

  const candidate = {
    referenceId,
    sourceBlockId,
    targetRelativePath,
    contentHash: expectedHash,
  };
  Object.defineProperty(candidate, "bytes", {
    enumerable: true,
    get() {
      return Buffer.from(privateBytes);
    },
  });
  return Object.freeze(candidate);
}

module.exports = { createAssetCandidate };

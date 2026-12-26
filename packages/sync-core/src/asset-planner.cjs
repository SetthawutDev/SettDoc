/*
 * Purpose: Plans deterministic page-local attachment paths before downloads and publication.
 * Used by:
 *   - packages/storage/src/internal/page-commit/primitives.cjs
 *   - packages/sync-core/src/conflict-resolver.cjs
 *   - packages/sync-core/src/internal/sync-run/shared.cjs
 *   - tests/engine/asset-planning-retrieval.test.cjs
 *   - tests/engine/conflict-resolution.test.cjs
 *   - tests/engine/project-cleanup.test.cjs
 *   - tests/engine/safe-managed-removal.test.cjs
 *   - tests/engine/safe-page-asset-bundle-migration.test.cjs
 *   - tests/engine/safe-remaining-storage-mutations.test.cjs
 *   - tests/helpers/safe-page-asset-commit-fixture.cjs
 *   - tests/helpers/sync-reconciliation-engine-fixture.cjs
 *   - tests/integration/desktop-conflicts.test.cjs
 *   - tests/integration/desktop-project-removal.test.cjs
 */
const { createHash } = require("node:crypto");
const path = require("node:path");
const { createNormalizedPage } = require("./normalized-page.cjs");
const { validateMirrorRelativePath } = require("./reference-context.cjs");

const MAX_FILENAME_BYTES = 180;
const ASSET_TYPES = new Set(["image", "file"]);
const PLAN_KEYS = new Set([
  "pageId",
  "pageRelativeMarkdownPath",
  "assetDirectory",
  "assets",
  "assetTargets",
]);
const ASSET_KEYS = new Set(["referenceId", "sourceBlockId", "type", "targetRelativePath"]);

function requireObject(value, name) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${name} must be an object.`);
  }
  return value;
}

function requireExactKeys(value, allowed, name) {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) throw new TypeError(`${name} contains unsupported fields.`);
  }
}

function requireIdentity(value, name) {
  if (typeof value !== "string" || value.length === 0
    || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new TypeError(`${name} must be a stable non-empty identity.`);
  }
  return value;
}

function collisionKey(value) {
  return value.normalize("NFC").toLocaleLowerCase("en-US");
}

function stableSuffix(identity) {
  const compact = identity.normalize("NFC").replace(/[^a-z0-9]/gi, "").toLowerCase();
  return compact.slice(-8) || createHash("sha256").update(identity, "utf8").digest("hex").slice(0, 8);
}

function truncateUtf8(value, maximumBytes) {
  let output = "";
  let used = 0;
  for (const character of value) {
    const size = Buffer.byteLength(character, "utf8");
    if (used + size > maximumBytes) break;
    output += character;
    used += size;
  }
  return output;
}

function splitExtension(filename) {
  const index = filename.lastIndexOf(".");
  if (index <= 0 || index === filename.length - 1) return { stem: filename, extension: "" };
  const extension = filename.slice(index);
  if (!/^\.[a-z0-9]{1,16}$/i.test(extension)) return { stem: filename, extension: "" };
  return { stem: filename.slice(0, index), extension };
}

function fitFilename(stem, extension, suffix = "") {
  const reserved = Buffer.byteLength(`${suffix}${extension}`, "utf8");
  const available = Math.max(1, MAX_FILENAME_BYTES - reserved);
  const fittedStem = truncateUtf8(stem, available).replace(/^[. ]+|[. ]+$/g, "") || "Asset";
  return `${fittedStem}${suffix}${extension}`;
}

function sanitizeFilename(name, type, identity) {
  const fallback = type === "image" ? "Image" : "File";
  let normalized = typeof name === "string" ? name.normalize("NFC") : "";
  normalized = normalized
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*\u2044\u2215\u29f8\uff0f\uff3c]+/gu, "-")
    .replace(/\s+/gu, " ")
    .replace(/^[. ]+|[. ]+$/g, "");
  if (!normalized) return fitFilename(fallback, "", `--${stableSuffix(identity)}`);
  const { stem, extension } = splitExtension(normalized);
  return fitFilename(stem, extension);
}

function addIdentitySuffix(filename, identity, attempt = 0) {
  const { stem, extension } = splitExtension(filename);
  const hashExtra = attempt === 0
    ? ""
    : `-${createHash("sha256").update(identity, "utf8").digest("hex").slice(0, 4 + attempt * 2)}`;
  return fitFilename(stem, extension, `--${stableSuffix(identity)}${hashExtra}`);
}

function collectAssets(blocks, output) {
  for (const block of blocks) {
    if (ASSET_TYPES.has(block.type)) {
      output.push({
        referenceId: block.assetReference.referenceId,
        sourceBlockId: block.id,
        type: block.type,
        name: block.assetReference.name,
      });
    }
    collectAssets(block.children, output);
  }
}

function compareReferenceIds(left, right) {
  if (left.referenceId === right.referenceId) return 0;
  return left.referenceId < right.referenceId ? -1 : 1;
}

// Reject incomplete or inconsistent input at this boundary, before later operations can mistake it
// for trusted evidence.
function validateAssetPlan(input) {
  const plan = requireObject(input, "assetPlan");
  requireExactKeys(plan, PLAN_KEYS, "assetPlan");
  const pageId = requireIdentity(plan.pageId, "assetPlan.pageId");
  const pageRelativeMarkdownPath = validateMirrorRelativePath(
    plan.pageRelativeMarkdownPath,
    "assetPlan.pageRelativeMarkdownPath",
  );
  if (path.posix.basename(pageRelativeMarkdownPath) !== "index.md") {
    throw new TypeError("assetPlan.pageRelativeMarkdownPath must be a Capability 06 index.md path.");
  }
  const pageDirectory = path.posix.dirname(pageRelativeMarkdownPath);
  const expectedDirectory = pageDirectory === "." ? "assets" : `${pageDirectory}/assets`;
  if (plan.assetDirectory !== expectedDirectory) {
    throw new TypeError("assetPlan.assetDirectory does not match its page path.");
  }
  validateMirrorRelativePath(plan.assetDirectory, "assetPlan.assetDirectory");
  if (!Array.isArray(plan.assets)) throw new TypeError("assetPlan.assets must be an array.");
  const seenReferences = new Set();
  const seenBlocks = new Set();
  const seenPaths = new Set();
  const assets = plan.assets.map((inputAsset, index) => {
    const asset = requireObject(inputAsset, `assetPlan.assets[${index}]`);
    requireExactKeys(asset, ASSET_KEYS, `assetPlan.assets[${index}]`);
    const referenceId = requireIdentity(asset.referenceId, `assetPlan.assets[${index}].referenceId`);
    const sourceBlockId = requireIdentity(
      asset.sourceBlockId,
      `assetPlan.assets[${index}].sourceBlockId`,
    );
    if (!ASSET_TYPES.has(asset.type)) {
      throw new TypeError(`assetPlan.assets[${index}].type must be image or file.`);
    }
    const targetRelativePath = validateMirrorRelativePath(
      asset.targetRelativePath,
      `assetPlan.assets[${index}].targetRelativePath`,
    );
    if (path.posix.dirname(targetRelativePath) !== expectedDirectory) {
      throw new TypeError("Every planned asset must be inside its page assets directory.");
    }
    const pathKey = collisionKey(targetRelativePath);
    if (seenReferences.has(referenceId) || seenBlocks.has(sourceBlockId) || seenPaths.has(pathKey)) {
      throw new TypeError("assetPlan contains duplicate asset identity or path metadata.");
    }
    seenReferences.add(referenceId);
    seenBlocks.add(sourceBlockId);
    seenPaths.add(pathKey);
    return Object.freeze({ referenceId, sourceBlockId, type: asset.type, targetRelativePath });
  });
  const sortedAssets = [...assets].sort(compareReferenceIds);
  if (assets.some((asset, index) => asset.referenceId !== sortedAssets[index].referenceId)) {
    throw new TypeError("assetPlan.assets must use deterministic stable-identity ordering.");
  }

  const targets = requireObject(plan.assetTargets, "assetPlan.assetTargets");
  const prototype = Object.getPrototypeOf(targets);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new TypeError("assetPlan.assetTargets must be a plain mapping.");
  }
  if (Object.keys(targets).length !== assets.length) {
    throw new TypeError("assetPlan.assetTargets must match the planned assets.");
  }
  const assetTargets = Object.create(null);
  for (const asset of assets) {
    if (!Object.hasOwn(targets, asset.referenceId)
      || targets[asset.referenceId] !== asset.targetRelativePath) {
      throw new TypeError("assetPlan.assetTargets must match the planned assets.");
    }
    assetTargets[asset.referenceId] = asset.targetRelativePath;
  }
  return Object.freeze({
    pageId,
    pageRelativeMarkdownPath,
    assetDirectory: expectedDirectory,
    assets: Object.freeze(assets),
    assetTargets: Object.freeze(assetTargets),
  });
}

function planPageAssets({ page, pageRelativeMarkdownPath }) {
  const normalizedPage = createNormalizedPage(page);
  const pagePath = validateMirrorRelativePath(
    pageRelativeMarkdownPath,
    "pageRelativeMarkdownPath",
  );
  if (path.posix.basename(pagePath) !== "index.md") {
    throw new TypeError("pageRelativeMarkdownPath must be a Capability 06 index.md path.");
  }
  const pageDirectory = path.posix.dirname(pagePath);
  const assetDirectory = pageDirectory === "." ? "assets" : `${pageDirectory}/assets`;
  validateMirrorRelativePath(assetDirectory, "asset directory");

  const discovered = [];
  collectAssets(normalizedPage.blocks, discovered);
  discovered.sort(compareReferenceIds);

  const seenReferences = new Set();
  const seenBlocks = new Set();
  const usedFilenames = new Set();
  const assets = discovered.map((asset) => {
    if (seenReferences.has(asset.referenceId)) {
      throw new TypeError("The page contains a duplicate stable asset reference ID.");
    }
    if (seenBlocks.has(asset.sourceBlockId)) {
      throw new TypeError("The page contains a duplicate asset source block ID.");
    }
    seenReferences.add(asset.referenceId);
    seenBlocks.add(asset.sourceBlockId);

    const baseFilename = sanitizeFilename(asset.name, asset.type, asset.referenceId);
    let filename = baseFilename;
    let attempt = 0;
    while (usedFilenames.has(collisionKey(filename))) {
      filename = addIdentitySuffix(baseFilename, asset.referenceId, attempt);
      attempt += 1;
    }
    usedFilenames.add(collisionKey(filename));
    const targetRelativePath = `${assetDirectory}/${filename}`;
    validateMirrorRelativePath(targetRelativePath, "asset target path");
    return Object.freeze({
      referenceId: asset.referenceId,
      sourceBlockId: asset.sourceBlockId,
      type: asset.type,
      targetRelativePath,
    });
  });

  const assetTargets = Object.create(null);
  for (const asset of assets) assetTargets[asset.referenceId] = asset.targetRelativePath;
  return validateAssetPlan({
    pageId: normalizedPage.pageId,
    pageRelativeMarkdownPath: pagePath,
    assetDirectory,
    assets: Object.freeze(assets),
    assetTargets: Object.freeze(assetTargets),
  });
}

module.exports = { planPageAssets, validateAssetPlan };

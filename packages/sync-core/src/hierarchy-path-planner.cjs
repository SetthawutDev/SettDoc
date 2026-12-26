/*
 * Purpose: Plans contained, deterministic page paths from validated project hierarchy.
 * Used by:
 *   - packages/storage/src/internal/page-commit/primitives.cjs
 *   - packages/sync-core/src/conflict-resolver.cjs
 *   - packages/sync-core/src/internal/sync-run/shared.cjs
 *   - packages/sync-core/src/notion-hierarchy-discovery.cjs
 *   - tests/engine/hierarchy-path-planner.test.cjs
 *   - tests/engine/incremental-membership.test.cjs
 *   - tests/engine/notion-hierarchy-discovery.test.cjs
 *   - tests/engine/runtime-storage-integration.test.cjs
 *   - tests/engine/sync-progress.test.cjs
 *   - tests/helpers/sync-reconciliation-engine-fixture.cjs
 */
const { createHash } = require("node:crypto");
const { validateMirrorRelativePath } = require("./reference-context.cjs");

const MAX_SEGMENT_BYTES = 180;
const RESERVED_SEGMENT_KEYS = new Set([".docnest", "assets", "index.md"]);
const HIERARCHY_KEYS = new Set(["pages"]);
const MATERIALIZED_HIERARCHY_KEYS = new Set(["rootPageId", "pages"]);
const DISCOVERY_RESULT_KEYS = new Set(["rootPageId", "nodes", "complete", "failures"]);
const PAGE_KEYS = new Set(["pageId", "parentPageId", "title"]);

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

// Reject incomplete or inconsistent input at this boundary, before later operations can mistake it
// for trusted evidence.
function requireIdentity(value, name) {
  if (typeof value !== "string" || value.length === 0) {
    throw new TypeError(`${name} must be a non-empty string.`);
  }
  if (/[\u0000-\u001f\u007f]/.test(value)) {
    throw new TypeError(`${name} must not contain control characters.`);
  }
  return value;
}

function comparePageIds(left, right) {
  if (left.pageId === right.pageId) return 0;
  return left.pageId < right.pageId ? -1 : 1;
}

function collisionKey(value) {
  return value.normalize("NFC").toLocaleLowerCase("en-US");
}

function stableIdSuffix(pageId) {
  const compact = pageId.normalize("NFC").replace(/[^a-z0-9]/gi, "").toLowerCase();
  return compact.slice(-8) || createHash("sha256").update(pageId, "utf8").digest("hex").slice(0, 8);
}

function truncateUtf8(value, maximumBytes) {
  let result = "";
  let used = 0;
  for (const character of value) {
    const size = Buffer.byteLength(character, "utf8");
    if (used + size > maximumBytes) break;
    result += character;
    used += size;
  }
  return result;
}

function trimUnsafeEdges(value) {
  return value.replace(/^[. ]+|[. ]+$/g, "");
}

function fitSegment(value) {
  return trimUnsafeEdges(truncateUtf8(value, MAX_SEGMENT_BYTES));
}

function addStableSuffix(base, pageId, attempt = 0) {
  const shortId = stableIdSuffix(pageId);
  const extra = attempt === 0
    ? ""
    : `-${createHash("sha256").update(pageId, "utf8").digest("hex").slice(0, 4 + attempt * 2)}`;
  const suffix = `--${shortId}${extra}`;
  const availableBytes = Math.max(1, MAX_SEGMENT_BYTES - Buffer.byteLength(suffix, "utf8"));
  const fittedBase = trimUnsafeEdges(truncateUtf8(base, availableBytes)) || "Page";
  return `${fittedBase}${suffix}`;
}

function sanitizeTitle(title, pageId) {
  if (typeof title !== "string") throw new TypeError("page.title must be a string.");
  let segment = title
    .normalize("NFC")
    .replace(/[\u0000-\u001f\u007f/\\:\u2044\u2215\u29f8\uff0f\uff3c]+/gu, "-")
    .replace(/\s+/gu, " ")
    .trim();
  segment = fitSegment(segment);
  if (!segment) return addStableSuffix("Untitled", pageId);
  if (RESERVED_SEGMENT_KEYS.has(collisionKey(segment))) return addStableSuffix(segment, pageId);
  return segment;
}

function createProjectHierarchy(input) {
  const hierarchy = requireObject(input, "hierarchy");
  requireExactKeys(hierarchy, HIERARCHY_KEYS, "hierarchy");
  if (!Array.isArray(hierarchy.pages) || hierarchy.pages.length === 0) {
    throw new TypeError("hierarchy.pages must be a non-empty array.");
  }

  const pages = hierarchy.pages.map((inputPage, index) => {
    const page = requireObject(inputPage, `hierarchy.pages[${index}]`);
    requireExactKeys(page, PAGE_KEYS, `hierarchy.pages[${index}]`);
    const pageId = requireIdentity(page.pageId, `hierarchy.pages[${index}].pageId`);
    if (page.parentPageId !== null) {
      requireIdentity(page.parentPageId, `hierarchy.pages[${index}].parentPageId`);
    }
    if (typeof page.title !== "string") {
      throw new TypeError(`hierarchy.pages[${index}].title must be a string.`);
    }
    return Object.freeze({ pageId, parentPageId: page.parentPageId, title: page.title });
  });

  const pagesById = new Map();
  for (const page of pages) {
    if (pagesById.has(page.pageId)) throw new TypeError("Hierarchy contains a duplicate page ID.");
    pagesById.set(page.pageId, page);
  }
  for (const page of pages) {
    if (page.parentPageId === page.pageId) throw new TypeError("A page cannot be parented to itself.");
    if (page.parentPageId !== null && !pagesById.has(page.parentPageId)) {
      throw new TypeError("Hierarchy contains a page whose required parent is missing.");
    }
  }

  const settled = new Set();
  for (const page of pages) {
    const currentChain = new Set();
    const traversed = [];
    let current = page;
    while (current.parentPageId !== null && !settled.has(current.pageId)) {
      if (currentChain.has(current.pageId)) throw new TypeError("Hierarchy contains a cycle.");
      currentChain.add(current.pageId);
      traversed.push(current.pageId);
      current = pagesById.get(current.parentPageId);
    }
    for (const pageId of traversed) settled.add(pageId);
  }

  const roots = pages.filter((page) => page.parentPageId === null);
  if (roots.length !== 1) throw new TypeError("Hierarchy must contain exactly one root page.");

  return Object.freeze({
    rootPageId: roots[0].pageId,
    pages: Object.freeze([...pages].sort(comparePageIds)),
  });
}

function normalizeHierarchyInput(input) {
  const hierarchy = requireObject(input, "hierarchy");
  if (Object.hasOwn(hierarchy, "nodes")) {
    requireExactKeys(hierarchy, DISCOVERY_RESULT_KEYS, "hierarchy discovery result");
    if (hierarchy.complete !== true
      || !Array.isArray(hierarchy.failures)
      || hierarchy.failures.length !== 0) {
      throw new TypeError("An incomplete hierarchy discovery result cannot be path planned.");
    }
    const normalized = createProjectHierarchy({ pages: hierarchy.nodes });
    if (hierarchy.rootPageId !== normalized.rootPageId) {
      throw new TypeError("hierarchy.rootPageId does not identify the unique root page.");
    }
    return normalized;
  }
  if (!Object.hasOwn(hierarchy, "rootPageId")) return createProjectHierarchy(hierarchy);
  requireExactKeys(hierarchy, MATERIALIZED_HIERARCHY_KEYS, "hierarchy");
  const normalized = createProjectHierarchy({ pages: hierarchy.pages });
  if (hierarchy.rootPageId !== normalized.rootPageId) {
    throw new TypeError("hierarchy.rootPageId does not identify the unique root page.");
  }
  return normalized;
}

function allocateSiblingSegments(pages) {
  const usedKeys = new Set();
  const segments = new Map();
  for (const page of [...pages].sort(comparePageIds)) {
    const base = sanitizeTitle(page.title, page.pageId);
    let candidate = base;
    let attempt = 0;
    while (usedKeys.has(collisionKey(candidate))) {
      candidate = addStableSuffix(base, page.pageId, attempt);
      attempt += 1;
    }
    usedKeys.add(collisionKey(candidate));
    segments.set(page.pageId, candidate);
  }
  return segments;
}

function planHierarchyPaths(input) {
  const hierarchy = normalizeHierarchyInput(input);
  const pagesById = new Map(hierarchy.pages.map((page) => [page.pageId, page]));
  const childrenByParent = new Map();
  for (const page of hierarchy.pages) {
    const parentKey = page.parentPageId;
    if (!childrenByParent.has(parentKey)) childrenByParent.set(parentKey, []);
    childrenByParent.get(parentKey).push(page);
  }

  const segmentByPageId = new Map();
  for (const siblings of childrenByParent.values()) {
    for (const [pageId, segment] of allocateSiblingSegments(siblings)) {
      segmentByPageId.set(pageId, segment);
    }
  }

  const directoryByPageId = new Map([[hierarchy.rootPageId, ""]]);
  function directoryFor(pageId) {
    if (directoryByPageId.has(pageId)) return directoryByPageId.get(pageId);
    const page = pagesById.get(pageId);
    const parentDirectory = directoryFor(page.parentPageId);
    const directory = parentDirectory
      ? `${parentDirectory}/${segmentByPageId.get(pageId)}`
      : segmentByPageId.get(pageId);
    directoryByPageId.set(pageId, directory);
    return directory;
  }

  const plannedPages = hierarchy.pages.map((page) => {
    const directory = directoryFor(page.pageId);
    const relativeMarkdownPath = directory ? `${directory}/index.md` : "index.md";
    validateMirrorRelativePath(relativeMarkdownPath, "planned page path");
    return Object.freeze({
      pageId: page.pageId,
      parentPageId: page.parentPageId,
      title: page.title,
      safeDirectorySegment: segmentByPageId.get(page.pageId),
      relativeMarkdownPath,
    });
  });

  const pageTargets = Object.create(null);
  for (const page of plannedPages) pageTargets[page.pageId] = page.relativeMarkdownPath;

  return Object.freeze({
    rootPageId: hierarchy.rootPageId,
    pages: Object.freeze(plannedPages),
    pageTargets: Object.freeze(pageTargets),
  });
}

module.exports = {
  createProjectHierarchy,
  planHierarchyPaths,
};

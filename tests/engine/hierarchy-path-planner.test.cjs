/*
 * Purpose: Checks hierarchy path planner behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const nodeFs = require("node:fs");

const {
  createProjectHierarchy,
  planHierarchyPaths,
} = require("../../packages/sync-core/src/hierarchy-path-planner.cjs");
const {
  createReferenceResolutionContext,
} = require("../../packages/sync-core/src/reference-context.cjs");

function page(pageId, parentPageId, title) {
  return { pageId, parentPageId, title };
}

function plan(pages) {
  return planHierarchyPaths({ pages });
}

function plannedPage(pathPlan, pageId) {
  const entry = pathPlan.pages.find((pageEntry) => pageEntry.pageId === pageId);
  assert.ok(entry, `missing planned page ${pageId}`);
  return entry;
}

test("maps the project root to index.md", () => {
  const pathPlan = plan([page("root-page", null, "Project")]);

  assert.equal(pathPlan.rootPageId, "root-page");
  assert.equal(plannedPage(pathPlan, "root-page").relativeMarkdownPath, "index.md");
  assert.equal(pathPlan.pageTargets["root-page"], "index.md");
});

test("maps one child to its title directory", () => {
  const pathPlan = plan([
    page("root", null, "Project"),
    page("architecture", "root", "Architecture"),
  ]);

  assert.equal(plannedPage(pathPlan, "architecture").safeDirectorySegment, "Architecture");
  assert.equal(pathPlan.pageTargets.architecture, "Architecture/index.md");
});

test("maps deeply nested pages through every ancestor directory", () => {
  const pathPlan = plan([
    page("root", null, "Project"),
    page("architecture", "root", "Architecture"),
    page("backend", "architecture", "Backend"),
    page("storage", "backend", "Storage"),
  ]);

  assert.equal(
    pathPlan.pageTargets.storage,
    "Architecture/Backend/Storage/index.md",
  );
});

test("duplicate sibling titles receive deterministic page-ID suffixes", () => {
  const pages = [
    page("root", null, "Project"),
    page("design-00000001", "root", "Design"),
    page("design-00000002", "root", "Design"),
  ];
  const first = plan(pages);
  const second = plan([...pages].reverse());
  const unsuffixed = plannedPage(first, "design-00000001");
  const suffixed = plannedPage(first, "design-00000002");

  assert.equal(unsuffixed.safeDirectorySegment, "Design");
  assert.equal(suffixed.safeDirectorySegment, "Design--00000002");
  assert.deepEqual(first, second);
});

test("case-only sibling collisions are distinct on typical macOS filesystems", () => {
  const pathPlan = plan([
    page("root", null, "Project"),
    page("api-00000001", "root", "API"),
    page("api-00000002", "root", "api"),
  ]);
  const first = plannedPage(pathPlan, "api-00000001").safeDirectorySegment;
  const second = plannedPage(pathPlan, "api-00000002").safeDirectorySegment;

  assert.equal(first, "API");
  assert.equal(second, "api--00000002");
  assert.notEqual(first.toLowerCase(), second.toLowerCase());
});

test("identical titles under different parents do not unnecessarily collide", () => {
  const pathPlan = plan([
    page("root", null, "Project"),
    page("area-a", "root", "Area A"),
    page("area-b", "root", "Area B"),
    page("design-a", "area-a", "Design"),
    page("design-b", "area-b", "Design"),
  ]);

  assert.equal(plannedPage(pathPlan, "design-a").safeDirectorySegment, "Design");
  assert.equal(plannedPage(pathPlan, "design-b").safeDirectorySegment, "Design");
  assert.equal(pathPlan.pageTargets["design-a"], "Area A/Design/index.md");
  assert.equal(pathPlan.pageTargets["design-b"], "Area B/Design/index.md");
});

test("sanitizes unsafe and separator-like title characters", () => {
  const pathPlan = plan([
    page("root", null, "Project"),
    page("unsafe", "root", "Architecture/Backend\\Storage:Notes"),
    page("unicode-slash", "root", "API∕Reference"),
    page("control", "root", "Bad\u0000Name"),
  ]);

  assert.equal(plannedPage(pathPlan, "unsafe").safeDirectorySegment, "Architecture-Backend-Storage-Notes");
  assert.equal(plannedPage(pathPlan, "unicode-slash").safeDirectorySegment, "API-Reference");
  assert.equal(plannedPage(pathPlan, "control").safeDirectorySegment, "Bad-Name");
  for (const entry of pathPlan.pages) {
    assert.doesNotMatch(entry.safeDirectorySegment, /[\u0000-\u001f\u007f/\\:∕]/);
  }
});

test("empty, whitespace, and dot-only titles receive stable fallbacks", () => {
  const pathPlan = plan([
    page("root", null, "Project"),
    page("empty-00000001", "root", "   "),
    page("dot-00000002", "root", ".."),
  ]);

  assert.equal(
    plannedPage(pathPlan, "empty-00000001").safeDirectorySegment,
    "Untitled--00000001",
  );
  assert.equal(
    plannedPage(pathPlan, "dot-00000002").safeDirectorySegment,
    "Untitled--00000002",
  );
});

test("reserved managed names cannot collide with assets or index ownership", () => {
  const pathPlan = plan([
    page("root", null, "Project"),
    page("assets-00000001", "root", "assets"),
    page("index-00000002", "root", "INDEX.MD"),
  ]);
  const assets = plannedPage(pathPlan, "assets-00000001");
  const index = plannedPage(pathPlan, "index-00000002");

  assert.equal(assets.safeDirectorySegment, "assets--00000001");
  assert.equal(index.safeDirectorySegment, "INDEX.MD--00000002");
  assert.notEqual(assets.safeDirectorySegment.toLowerCase(), "assets");
  assert.notEqual(index.safeDirectorySegment.toLowerCase(), "index.md");
});

test("rejects duplicate page IDs", () => {
  assert.throws(
    () => plan([page("root", null, "One"), page("root", "root", "Two")]),
    /duplicate page ID/,
  );
});

test("rejects a missing required parent", () => {
  assert.throws(
    () => plan([page("root", null, "Project"), page("orphan", "missing", "Orphan")]),
    /required parent is missing/,
  );
});

test("rejects a page parented to itself", () => {
  assert.throws(
    () => plan([page("root", null, "Project"), page("self", "self", "Self")]),
    /parented to itself/,
  );
});

test("rejects cycles even when another valid root exists", () => {
  assert.throws(
    () => plan([
      page("root", null, "Project"),
      page("cycle-a", "cycle-b", "A"),
      page("cycle-b", "cycle-a", "B"),
    ]),
    /contains a cycle/,
  );
});

test("rejects multiple project roots", () => {
  assert.throws(
    () => plan([page("root-a", null, "A"), page("root-b", null, "B")]),
    /exactly one root page/,
  );
});

test("a title change changes the path without changing page identity", () => {
  const first = plan([
    page("root", null, "Project"),
    page("stable-page", "root", "Architecture"),
  ]);
  const second = plan([
    page("root", null, "Project"),
    page("stable-page", "root", "System Design"),
  ]);

  assert.equal(plannedPage(first, "stable-page").pageId, "stable-page");
  assert.equal(plannedPage(second, "stable-page").pageId, "stable-page");
  assert.equal(first.pageTargets["stable-page"], "Architecture/index.md");
  assert.equal(second.pageTargets["stable-page"], "System Design/index.md");
});

test("a parent move recalculates the moved page and descendant paths", () => {
  const first = plan([
    page("root", null, "Project"),
    page("area-a", "root", "Area A"),
    page("area-b", "root", "Area B"),
    page("child", "area-a", "Child"),
    page("grandchild", "child", "Grandchild"),
  ]);
  const second = plan([
    page("root", null, "Project"),
    page("area-a", "root", "Area A"),
    page("area-b", "root", "Area B"),
    page("child", "area-b", "Child"),
    page("grandchild", "child", "Grandchild"),
  ]);

  assert.equal(first.pageTargets.child, "Area A/Child/index.md");
  assert.equal(second.pageTargets.child, "Area B/Child/index.md");
  assert.equal(first.pageTargets.grandchild, "Area A/Child/Grandchild/index.md");
  assert.equal(second.pageTargets.grandchild, "Area B/Child/Grandchild/index.md");
});

test("output is deterministic regardless of input-node ordering", () => {
  const pages = [
    page("root", null, "Project"),
    page("z-page", "root", "Same"),
    page("a-page", "root", "Same"),
    page("nested", "z-page", "Nested"),
  ];

  assert.deepEqual(plan(pages), plan([pages[2], pages[3], pages[0], pages[1]]));
});

test("hierarchy and path-plan outputs are deeply immutable", () => {
  const input = {
    pages: [page("root", null, "Project"), page("child", "root", "Child")],
  };
  const hierarchy = createProjectHierarchy(input);
  const pathPlan = planHierarchyPaths(hierarchy);
  input.pages[1].title = "Changed externally";
  pathPlan.pages[1].title = "Mutated";
  pathPlan.pageTargets.child = "wrong.md";

  assert.equal(Object.isFrozen(hierarchy), true);
  assert.equal(Object.isFrozen(hierarchy.pages), true);
  assert.equal(Object.isFrozen(hierarchy.pages[0]), true);
  assert.equal(Object.isFrozen(pathPlan), true);
  assert.equal(Object.isFrozen(pathPlan.pages), true);
  assert.equal(Object.isFrozen(pathPlan.pages[0]), true);
  assert.equal(Object.isFrozen(pathPlan.pageTargets), true);
  assert.equal(plannedPage(pathPlan, "child").title, "Child");
  assert.equal(pathPlan.pageTargets.child, "Child/index.md");
});

test("pageTargets directly construct a valid Capability 05 reference context", () => {
  const pathPlan = plan([
    page("root", null, "Project"),
    page("architecture", "root", "Architecture"),
    page("backend", "architecture", "Backend"),
  ]);
  const context = createReferenceResolutionContext({ pageTargets: pathPlan.pageTargets });

  assert.equal(context.pageTargets.root, "index.md");
  assert.equal(context.pageTargets.architecture, "Architecture/index.md");
  assert.equal(context.pageTargets.backend, "Architecture/Backend/index.md");
});

test("path planning performs no filesystem, network, clock, or random work", () => {
  const originalFetch = globalThis.fetch;
  const originalRead = nodeFs.readFileSync;
  const originalWrite = nodeFs.writeFileSync;
  const originalNow = Date.now;
  const originalRandom = Math.random;
  let boundaryTouched = false;
  const fail = () => {
    boundaryTouched = true;
    throw new Error("external boundary touched");
  };

  globalThis.fetch = fail;
  nodeFs.readFileSync = fail;
  nodeFs.writeFileSync = fail;
  Date.now = fail;
  Math.random = fail;
  try {
    const pathPlan = plan([
      page("root", null, "Project"),
      page("child", "root", "Child"),
    ]);
    assert.equal(pathPlan.pageTargets.child, "Child/index.md");
  } finally {
    globalThis.fetch = originalFetch;
    nodeFs.readFileSync = originalRead;
    nodeFs.writeFileSync = originalWrite;
    Date.now = originalNow;
    Math.random = originalRandom;
  }
  assert.equal(boundaryTouched, false);
});

/*
 * Purpose: Discovers root-bound membership and distinguishes complete hierarchy evidence from partial retrieval.
 * Used by:
 *   - apps/desktop/main/src/sync-runtime.cjs
 *   - tests/engine/incremental-child-pages.test.cjs
 *   - tests/engine/notion-hierarchy-discovery.test.cjs
 *   - tests/engine/performance-optimization.test.cjs
 *   - tests/engine/sync-diagnostics.test.cjs
 *   - tests/integration/desktop-add-project.test.cjs
 */
const {
  NotionReader,
  NotionReaderError,
} = require("./notion-reader.cjs");
const { createProjectHierarchy } = require("./hierarchy-path-planner.cjs");
const { apiFailureEvidence } = require("./api-failure-evidence.cjs");

function malformed(message, stage) {
  return new NotionReaderError("malformed_response", message, { stage });
}

function requireObject(value, name, stage) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw malformed(`${name} must be an object.`, stage);
  }
  return value;
}

function requireIdentity(value, name, stage) {
  if (typeof value !== "string" || value.length === 0
    || /[\u0000-\u001f\u007f]/.test(value)) {
    throw malformed(`${name} must be a stable non-empty identity.`, stage);
  }
  return value;
}

function titleFromPage(page) {
  const properties = requireObject(page.properties, "page.properties", "page_metadata");
  const titleProperty = Object.values(properties).find((property) => property?.type === "title");
  if (!titleProperty || !Array.isArray(titleProperty.title)) {
    throw malformed("The page title property is missing or malformed.", "page_metadata");
  }
  return titleProperty.title.map((input, index) => {
    const item = requireObject(input, `page title item ${index}`, "page_metadata");
    if (typeof item.plain_text === "string") return item.plain_text;
    if (item.type === "text" && typeof item.text?.content === "string") return item.text.content;
    throw malformed("A page title item does not contain text.", "page_metadata");
  }).join("");
}

function pageMetadata(rawPage, expectedPageId) {
  const page = requireObject(rawPage, "page response", "page_metadata");
  const pageId = requireIdentity(page.id, "page.id", "page_metadata");
  if (pageId !== expectedPageId) {
    throw malformed("The retrieved page identity does not match the requested page.", "page_metadata");
  }
  return Object.freeze({ pageId, title: titleFromPage(page) });
}

function compareByStableFields(left, right) {
  const leftKey = `${left.pageId}\u0000${left.parentPageId || ""}\u0000${left.stage || ""}\u0000${left.code || ""}`;
  const rightKey = `${right.pageId}\u0000${right.parentPageId || ""}\u0000${right.stage || ""}\u0000${right.code || ""}`;
  if (leftKey === rightKey) return 0;
  return leftKey < rightKey ? -1 : 1;
}

function failureFrom(error, context) {
  const readerError = error instanceof NotionReaderError
    ? error
    : malformed("Hierarchy discovery encountered malformed data.", context.stage);
  return Object.freeze({
    code: readerError.code,
    ...apiFailureEvidence(readerError),
    pageId: context.pageId,
    parentPageId: context.parentPageId,
    stage: context.stage,
    retryable: readerError.retryable === true,
  });
}

function hierarchyFailure(code, pageId, parentPageId, stage) {
  return Object.freeze({
    code,
    pageId,
    parentPageId,
    stage,
    retryable: false,
  });
}

class NotionHierarchyDiscovery {
  constructor(options = {}) {
    if (options.reader !== undefined) {
      if (typeof options.reader?.retrievePage !== "function"
        || typeof options.reader?.iterateBlockChildren !== "function") {
        throw new TypeError("reader must expose the read-only Notion operations.");
      }
      this.reader = options.reader;
    } else {
      this.reader = new NotionReader(options);
    }
  }

  registerChild(childPageId, parentPageId, state) {
    if (childPageId === parentPageId) {
      state.failures.push(hierarchyFailure(
        "invalid_hierarchy",
        childPageId,
        parentPageId,
        "relationship",
      ));
      return;
    }

    let ancestorId = parentPageId;
    while (ancestorId !== null && ancestorId !== undefined) {
      if (ancestorId === childPageId) {
        state.failures.push(hierarchyFailure(
          "invalid_hierarchy",
          childPageId,
          parentPageId,
          "relationship",
        ));
        return;
      }
      ancestorId = state.parents.get(ancestorId);
    }

    if (state.parents.has(childPageId)) {
      state.failures.push(hierarchyFailure(
        state.parents.get(childPageId) === parentPageId
          ? "duplicate_relationship"
          : "impossible_parent_relationship",
        childPageId,
        parentPageId,
        "relationship",
      ));
      return;
    }

    state.parents.set(childPageId, parentPageId);
    state.queue.push({ pageId: childPageId, parentPageId });
  }

  inspectBlock(rawBlock, ownerPageId, state) {
    let block;
    try {
      block = requireObject(rawBlock, "block", "block_traversal");
      requireIdentity(block.id, "block.id", "block_traversal");
      requireIdentity(block.type, "block.type", "block_traversal");
      if (typeof block.has_children !== "boolean") {
        throw malformed("block.has_children must be a boolean.", "block_traversal");
      }
    } catch (error) {
      state.failures.push(failureFrom(error, {
        pageId: ownerPageId,
        parentPageId: state.parents.get(ownerPageId) ?? null,
        stage: "block_traversal",
      }));
      return null;
    }

    if (block.type === "child_page") {
      if (!block.child_page || typeof block.child_page !== "object"
        || typeof block.child_page.title !== "string") {
        state.failures.push(failureFrom(
          malformed("child_page metadata is malformed.", "relationship"),
          {
            pageId: ownerPageId,
            parentPageId: state.parents.get(ownerPageId) ?? null,
            stage: "relationship",
          },
        ));
      }
      this.registerChild(block.id, ownerPageId, state);
      return null;
    }

    if (block.type === "child_database" || block.type === "link_to_page") return null;
    return block.has_children ? block.id : null;
  }

  async scanContainer(containerId, ownerPageId, state, signal) {
    try {
      for await (const rawBlock of this.reader.iterateBlockChildren(containerId, signal)) {
        const childContainerId = this.inspectBlock(rawBlock, ownerPageId, state);
        if (childContainerId) {
          await this.scanContainer(childContainerId, ownerPageId, state, signal);
        }
      }
    } catch (error) {
      if (error instanceof NotionReaderError && error.code === "canceled") throw error;
      state.failures.push(failureFrom(error, {
        pageId: ownerPageId,
        parentPageId: state.parents.get(ownerPageId) ?? null,
        stage: "block_traversal",
      }));
    }
  }

  // Cancellation is observed around asynchronous boundaries so a later result cannot silently
  // continue work after the caller stopped waiting.
  async discover(rootPageId, options = {}) {
    if (typeof rootPageId !== "string" || rootPageId.length === 0
      || /[\u0000-\u001f\u007f]/.test(rootPageId)) {
      throw new TypeError("rootPageId must be a stable non-empty identity.");
    }
    const signal = options.signal;
    const state = {
      queue: [{ pageId: rootPageId, parentPageId: null }],
      parents: new Map([[rootPageId, null]]),
      nodes: new Map(),
      failures: [],
    };

    while (state.queue.length > 0) {
      const next = state.queue.shift();
      if (signal?.aborted) {
        state.failures.push(hierarchyFailure(
          "canceled",
          next.pageId,
          next.parentPageId,
          "page_queue",
        ));
        break;
      }

      let metadata;
      let rawMetadata;
      try {
        metadata = pageMetadata(
          rawMetadata = await this.reader.retrievePage(next.pageId, signal),
          next.pageId,
        );
      } catch (error) {
        state.failures.push(failureFrom(error, {
          pageId: next.pageId,
          parentPageId: next.parentPageId,
          stage: "page_metadata",
        }));
        if (error instanceof NotionReaderError && error.code === "canceled") break;
        continue;
      }

      state.nodes.set(metadata.pageId, Object.freeze({
        pageId: metadata.pageId,
        parentPageId: next.parentPageId,
        title: metadata.title,
      }));

      try {
        const scan = async () => {
          const failures = state.failures.length;
          await this.scanContainer(metadata.pageId, metadata.pageId, state, signal);
          return failures === state.failures.length;
        };
        if (typeof this.reader.captureDiscoveryPage === "function") {
          await this.reader.captureDiscoveryPage(metadata.pageId, rawMetadata, scan);
        } else await scan();
      } catch (error) {
        state.failures.push(failureFrom(error, {
          pageId: metadata.pageId,
          parentPageId: next.parentPageId,
          stage: "block_traversal",
        }));
        if (error instanceof NotionReaderError && error.code === "canceled") break;
      }
    }

    if (state.failures.length === 0) {
      try {
        const hierarchy = createProjectHierarchy({ pages: [...state.nodes.values()] });
        if (hierarchy.rootPageId !== rootPageId) {
          throw new TypeError("The discovered root does not match the configured root.");
        }
      } catch {
        state.failures.push(hierarchyFailure(
          "invalid_hierarchy",
          rootPageId,
          null,
          "validation",
        ));
      }
    }

    const nodes = [...state.nodes.values()].sort(compareByStableFields);
    const failures = [...state.failures].sort(compareByStableFields);
    return Object.freeze({
      rootPageId,
      nodes: Object.freeze(nodes),
      complete: failures.length === 0,
      failures: Object.freeze(failures),
    });
  }
}

module.exports = { NotionHierarchyDiscovery };

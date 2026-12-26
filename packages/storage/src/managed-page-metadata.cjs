/*
 * Purpose: Validates managed-page identity, hashes, and source mapping before ownership-dependent operations.
 * Used by:
 *   - packages/storage/src/keyword-search.cjs
 *   - packages/storage/src/page-retrieval.cjs
 */
"use strict";

// Pure projections shared by retrieval and search; no filesystem authority.
const path = require("node:path");
const UUID = /^(?:[a-f0-9]{32}|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/i;

function key(value) { return UUID.test(value) ? value.replace(/-/g, "").toLowerCase() : value; }
function titleFor(content, snapshot, entry) {
  const firstLine = content.replace(/^\uFEFF/, "").split(/\r\n|\r|\n/, 1)[0];
  const heading = /^# (.*)$/.exec(firstLine)?.[1].trim();
  if (heading) return { title: heading.replace(/\\([\\`*_[\]<>])/g, "$1"), titleSource: "markdown" };
  const hierarchy = snapshot.manifest.projectState?.authoritativeHierarchy
    .find((page) => key(page.pageId) === key(entry.pageId));
  if (hierarchy?.title?.trim()) return { title: hierarchy.title, titleSource: "hierarchy" };
  if (key(entry.pageId) === key(snapshot.project.rootPageId)) {
    return { title: snapshot.project.displayTitle, titleSource: "project" };
  }
  return { title: path.posix.basename(entry.targetRelativePath, ".md"), titleSource: "filename" };
}

function isManagedRead(read, entry) {
  return Boolean(read && read.pageId === entry.pageId && typeof read.content === "string"
    && typeof read.path === "string" && path.isAbsolute(read.path) && read.path === entry.path
    && read.relativePath === entry.targetRelativePath && read.contentHash === entry.generatedHash
    && Number.isSafeInteger(read.byteLength) && read.byteLength === Buffer.byteLength(read.content, "utf8"));
}
function pageMetadata(read, snapshot, entry) {
  return { projectId: snapshot.project.rootPageId, projectName: snapshot.project.displayTitle, pageId: key(entry.pageId),
    ...titleFor(read.content, snapshot, entry), path: read.path, relativePath: read.relativePath,
    contentHash: read.contentHash, byteLength: read.byteLength, contentState: "verified" };
}

module.exports = { key, isManagedRead, pageMetadata };

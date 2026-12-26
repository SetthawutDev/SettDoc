/*
 * Purpose: Searches committed local Markdown with bounded results and explicit incomplete-read evidence.
 * Used by:
 *   - apps/cli/src/main.cjs
 *   - tests/engine/keyword-search.test.cjs
 *   - tests/integration/agent-query-cli.test.cjs
 */
"use strict";

const path = require("node:path");
const { performance } = require("node:perf_hooks");
const { createProjectCatalog } = require("./project-catalog.cjs");
const { ReadOnlyProjectStorageError, MARKDOWN_LIMIT } = require("./read-only-project-storage.cjs");
const { ReadOnlyStorageError } = require("../../platform-macos/src/read-only-files.cjs");
const { key, isManagedRead, pageMetadata } = require("./managed-page-metadata.cjs");

const BODY_BUDGET = 512 * 1024 * 1024;
const TEXT_BUDGET = 8 * 1024 * 1024;
const ATTEMPT_LIMIT = 10000;
const WORK_MS = 60000;
const STORAGE_CODES = new Set(["INVALID_PATH", "ROOT_UNAVAILABLE", "FILE_NOT_FOUND", "UNSAFE_PATH",
  "READ_FAILED", "INSPECTION_UNAVAILABLE", "SNAPSHOT_CHANGED", "RESOURCE_LIMIT"]);
const PROJECT_CODES = new Set(["INVALID_SETTINGS", "SETTINGS_NOT_FOUND", "INVALID_MANIFEST",
  "MANIFEST_NOT_FOUND", "INVALID_IDENTITY", "PROJECT_NOT_FOUND", "STORAGE_NOT_CONFIGURED",
  "INVALID_MIGRATION", "MIGRATION_PENDING", "PAGE_NOT_FOUND", "MANAGED_FILE_MISSING",
  "CONTENT_MISMATCH", "INVALID_MARKDOWN"]);
const PROJECT_LOCAL = new Set(["INVALID_MANIFEST", "MANIFEST_NOT_FOUND", "INVALID_IDENTITY",
  "INVALID_PATH", "UNSAFE_PATH", "ROOT_UNAVAILABLE", "READ_FAILED", "INSPECTION_UNAVAILABLE", "RESOURCE_LIMIT"]);
const PAGE_LOCAL = new Set(["MANAGED_FILE_MISSING", "CONTENT_MISMATCH", "INVALID_MARKDOWN",
  "FILE_NOT_FOUND", "INVALID_PATH", "UNSAFE_PATH", "ROOT_UNAVAILABLE", "READ_FAILED",
  "INSPECTION_UNAVAILABLE", "RESOURCE_LIMIT"]);
const MESSAGES = Object.freeze({
  INVALID_QUERY: "A nonempty literal phrase of at most 512 code points without controls is required.",
  INVALID_LIMIT: "A result limit from 1 through 100 is required.",
  SEARCH_RESOURCE_LIMIT: "The search exceeds its resource budget. Select a smaller project scope.",
  KEYWORD_SEARCH_FAILED: "The keyword search could not be completed safely.",
});

class KeywordSearchError extends Error {
  constructor(code) {
    super(MESSAGES[code] || MESSAGES.KEYWORD_SEARCH_FAILED);
    this.name = "KeywordSearchError";
    this.code = Object.hasOwn(MESSAGES, code) ? code : "KEYWORD_SEARCH_FAILED";
    this.retryable = false;
  }
}
function safeError(error) {
  if (error instanceof ReadOnlyStorageError && STORAGE_CODES.has(error.code)) {
    return new ReadOnlyStorageError(error.code, error.retryable === true);
  }
  if (error instanceof ReadOnlyProjectStorageError && PROJECT_CODES.has(error.code)) {
    return new ReadOnlyProjectStorageError(error.code, error.retryable === true);
  }
  if (error instanceof KeywordSearchError) return new KeywordSearchError(error.code);
  return new KeywordSearchError("KEYWORD_SEARCH_FAILED");
}
function requireResult(condition) { if (!condition) throw new KeywordSearchError("KEYWORD_SEARCH_FAILED"); }
function changed() { throw new ReadOnlyStorageError("SNAPSHOT_CHANGED", true); }
function resourceLimit() { throw new KeywordSearchError("SEARCH_RESOURCE_LIMIT"); }
function freeze(value) {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}
function ordinal(a, b) { return Buffer.compare(Buffer.from(a), Buffer.from(b)); }
function compareHits(a, b) {
  return a.rank - b.rank || ordinal(a.record.projectId, b.record.projectId) || ordinal(a.record.pageId, b.record.pageId);
}
function compareOmissions(a, b) {
  return ordinal(a.projectId, b.projectId) || ordinal(a.pageId || "", b.pageId || "") || ordinal(a.code, b.code);
}
function validateSnapshot(snapshot) {
  requireResult(snapshot && typeof snapshot.stateDirectory === "string" && path.isAbsolute(snapshot.stateDirectory)
    && typeof snapshot.assertCurrent === "function" && typeof snapshot.readManagedMarkdown === "function"
    && typeof snapshot.scanManagedMarkdown === "function"
    && snapshot.settings?.schemaVersion === 1 && Array.isArray(snapshot.settings.projects)
    && typeof snapshot.project?.rootPageId === "string" && typeof snapshot.project.displayTitle === "string"
    && snapshot.manifest?.version === 1 && Array.isArray(snapshot.manifest.pages));
  const seen = new Set();
  for (const entry of snapshot.manifest.pages) {
    requireResult(entry && typeof entry.pageId === "string" && typeof entry.targetRelativePath === "string"
      && typeof entry.generatedHash === "string" && key(entry.projectId) === key(snapshot.project.rootPageId)
      && !seen.has(key(entry.pageId)));
    seen.add(key(entry.pageId));
  }
}
function effectiveQuery(query) {
  if (typeof query !== "string" || /[\u0000-\u001f\u007f-\u009f\u2028\u2029\p{Cs}]/u.test(query)) {
    throw new KeywordSearchError("INVALID_QUERY");
  }
  let points = 0;
  for (let at = 0; at < query.length;) {
    at += query.codePointAt(at) > 0xffff ? 2 : 1;
    if (++points > 512) throw new KeywordSearchError("INVALID_QUERY");
  }
  const phrase = query.trim();
  if (!phrase) throw new KeywordSearchError("INVALID_QUERY");
  return phrase;
}
function firstMatch(matcher, text) {
  const match = matcher.exec(text);
  // Retain only coordinates, never RegExp's full-document input reference.
  return match ? { index: match.index, length: match[0].length } : null;
}
function advance(text, index, end, points) {
  while (index < end && points-- > 0) index += text.codePointAt(index) > 0xffff ? 2 : 1;
  return index;
}
function retreat(text, index, start, points) {
  while (index > start && points-- > 0) {
    index--;
    if (index > start && text.charCodeAt(index) >= 0xdc00 && text.charCodeAt(index) <= 0xdfff
      && text.charCodeAt(index - 1) >= 0xd800 && text.charCodeAt(index - 1) <= 0xdbff) index--;
  }
  return index;
}
function copyText(text) { return Buffer.from(text, "utf8").toString("utf8"); }
function excerpt(text, start, end, hit, length) {
  if (advance(text, start, end, 240) === end) return copyText(text.slice(start, end));
  let matchPoints = 0;
  for (let at = hit; at < hit + length && matchPoints <= 238; matchPoints++) {
    at += text.codePointAt(at) > 0xffff ? 2 : 1;
  }
  let left = retreat(text, hit, start, Math.max(0, Math.floor((238 - matchPoints) / 2)));
  const right = advance(text, left, end, 238);
  if (right === end) left = retreat(text, right, start, 238);
  return copyText((left > start ? "…" : "") + text.slice(left, right) + (right < end ? "…" : ""));
}
function matchLocation(content, bodyMatch, metadata) {
  if (!bodyMatch) return { line: metadata.titleSource === "markdown" ? 1 : null,
    snippet: excerpt(metadata.title, 0, metadata.title.length, 0, 0) };
  let line = 1, start = 0;
  for (let at = 0; at < bodyMatch.index; at++) {
    if (content[at] === "\r") {
      if (content[at + 1] === "\n") at++;
      line++; start = at + 1;
    } else if (content[at] === "\n") { line++; start = at + 1; }
  }
  let end = bodyMatch.index;
  while (end < content.length && content[end] !== "\r" && content[end] !== "\n") end++;
  return { line, snippet: excerpt(content, start, end, bodyMatch.index, bodyMatch.length) };
}
function textBytes(record) {
  let bytes = 0;
  for (const value of Object.values(record)) if (typeof value === "string") bytes += Buffer.byteLength(value);
  for (const value of record.matchedIn) bytes += Buffer.byteLength(value);
  return bytes + Buffer.byteLength(record.match.snippet);
}

// Trusted CLI-01A reader only: no profile discovery, filesystem opens, retry,
// index, writes or remote access. Metadata guards intentionally remain intact.
function createKeywordSearch({ storage, now = () => performance.now() } = {}) {
  if (typeof storage?.readSettings !== "function" || typeof storage?.readManifest !== "function") {
    throw new TypeError("A read-only project storage dependency is required.");
  }
  if (typeof now !== "function") throw new TypeError("A monotonic clock dependency is required.");
  const catalog = createProjectCatalog({ storage });

  async function search({ query, projectId, limit = 20 } = {}) {
    const phrase = effectiveQuery(query);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new KeywordSearchError("INVALID_LIMIT");
    const matcher = new RegExp(phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "iu");
    const snapshots = [], omissions = [], hits = [];
    let registry, stateDirectory, resolvedProject = null, omissionsTotal = 0, allRetryable = true;
    let matchedPages = 0, attempts = 0, bodyBytes = 0, retainedBytes = 0, started, previous;
    function checkWork() {
      const value = now();
      requireResult(Number.isFinite(value) && (previous === undefined || value >= previous));
      started ??= value;
      previous = value;
      if (value - started >= WORK_MS) resourceLimit();
    }
    function omit(scope, snapshot, entry, error) {
      const item = { scope, projectId: snapshot.project.rootPageId,
        ...(entry ? { pageId: key(entry.pageId) } : {}), code: error.code, retryable: error.retryable };
      omissionsTotal++;
      allRetryable &&= error.retryable;
      omissions.push(item);
      omissions.sort(compareOmissions);
      if (omissions.length > 100) omissions.pop();
    }
    // This original guard has no request deadline: callers can revalidate later.
    async function assertCurrent() {
      try {
        if (registry) await registry.assertCurrent();
        for (const snapshot of snapshots) await snapshot.assertCurrent();
        if (registry) await registry.assertCurrent();
      } catch (error) { throw safeError(error); }
    }
    async function guard() { await assertCurrent(); checkWork(); }

    try {
      checkWork();
      if (projectId !== undefined) {
        const snapshot = await storage.readManifest(projectId);
        snapshots.push(snapshot);
        validateSnapshot(snapshot);
        requireResult(key(snapshot.project.rootPageId) === key(projectId));
        stateDirectory = snapshot.stateDirectory;
        resolvedProject = snapshot.project.rootPageId;
        checkWork();
      } else {
        registry = await catalog.listProjects();
        stateDirectory = registry.stateDirectory;
        checkWork();
        const membership = registry.data.projects.map((row) => ({ projectId: row.projectId, name: row.name }));
        let settingsKey;
        for (const row of registry.data.projects) {
          checkWork();
          let snapshot;
          try { snapshot = await storage.readManifest(row.projectId); }
          catch (error) {
            const safe = safeError(error);
            await guard();
            if (safe.code === "PROJECT_NOT_FOUND") changed();
            if (!PROJECT_LOCAL.has(safe.code)) throw safe;
            omit("project", { project: { rootPageId: row.projectId } }, null, safe);
            continue;
          }
          snapshots.push(snapshot);
          validateSnapshot(snapshot);
          requireResult(snapshot.stateDirectory === registry.stateDirectory);
          const currentSettings = JSON.stringify(snapshot.settings);
          if (settingsKey !== undefined && currentSettings !== settingsKey) changed();
          settingsKey = currentSettings;
          const projects = snapshot.settings.projects.map((project) => ({ projectId: project.rootPageId, name: project.displayTitle }))
            .sort((a, b) => ordinal(a.projectId, b.projectId));
          if (JSON.stringify(projects) !== JSON.stringify(membership)
            || snapshot.project.rootPageId !== row.projectId || snapshot.project.displayTitle !== row.name) changed();
          checkWork();
        }
      }
      await guard();
      for (const snapshot of snapshots) {
        await snapshot.scanManagedMarkdown({ beforeRead(entry) {
          checkWork();
          if (++attempts > ATTEMPT_LIMIT) resourceLimit();
          // A guarded known oversize page needs no body allocation/reservation.
          if (entry.fileIdentity && BigInt(entry.fileIdentity.size) > BigInt(MARKDOWN_LIMIT)) {
            omit("page", snapshot, entry, new ReadOnlyStorageError("RESOURCE_LIMIT"));
            return false;
          }
          if (bodyBytes + MARKDOWN_LIMIT > BODY_BUDGET) resourceLimit();
          bodyBytes += MARKDOWN_LIMIT;
        }, onError(entry, error) {
          const safe = safeError(error);
          if (safe.code === "PAGE_NOT_FOUND") throw new KeywordSearchError("KEYWORD_SEARCH_FAILED");
          if (!PAGE_LOCAL.has(safe.code)) throw safe;
          omit("page", snapshot, entry, safe);
          checkWork();
        }, onRead(entry, read) {
          requireResult(isManagedRead(read, entry) && read.byteLength <= MARKDOWN_LIMIT);
          bodyBytes -= MARKDOWN_LIMIT - read.byteLength;
          checkWork();
          const metadata = pageMetadata(read, snapshot, entry);
          const titleMatch = firstMatch(matcher, metadata.title), bodyMatch = firstMatch(matcher, read.content);
          if (!titleMatch && !bodyMatch) return;
          matchedPages++;
          const candidate = { rank: titleMatch ? (titleMatch.index === 0 && titleMatch.length === metadata.title.length ? 0 : 1) : 2,
            record: metadata };
          if (hits.length === limit && compareHits(candidate, hits[hits.length - 1]) >= 0) return;
          const record = { ...metadata, matchedIn: [...(titleMatch ? ["title"] : []), ...(bodyMatch ? ["body"] : [])],
            match: matchLocation(read.content, bodyMatch, metadata) };
          const bytes = textBytes(record), evicted = hits.length === limit ? hits[hits.length - 1].bytes : 0;
          if (retainedBytes - evicted + bytes > TEXT_BUDGET) resourceLimit();
          // Force independent retained text, so a short title cannot pin a large body.
          record.title = copyText(record.title);
          hits.push({ rank: candidate.rank, record, bytes });
          hits.sort(compareHits);
          if (hits.length > limit) hits.pop();
          retainedBytes += bytes - evicted;
        } });
        checkWork();
      }
      await guard();
      const complete = omissionsTotal === 0;
      return freeze({ stateDirectory, complete,
        data: { query: phrase, projectId: resolvedProject, limit, returned: hits.length, matchedPages,
          matchedPagesRelation: complete ? "exact" : "at_least", truncated: matchedPages > limit,
          results: hits.map((hit) => hit.record) },
        error: complete ? null : { code: "INCOMPLETE_QUERY", retryable: allRetryable, omissions,
          omissionsTotal, omissionsTruncated: omissionsTotal > omissions.length }, assertCurrent });
    } catch (error) {
      // Budget/local failures never bypass required original guards; a changed
      // scope or failed guard supersedes collected matches and local diagnostics.
      await assertCurrent();
      throw safeError(error);
    }
  }
  return Object.freeze({ search });
}

module.exports = { createKeywordSearch, KeywordSearchError };

/*
 * Purpose: Retrieves attachment bytes and reports safe failure causes without granting filesystem write authority.
 * Used by:
 *   - apps/desktop/main/src/sync-runtime.cjs
 *   - tests/engine/asset-planning-retrieval.test.cjs
 *   - tests/helpers/sync-reconciliation-engine-fixture.cjs
 *   - tests/integration/desktop-notion-rate-limit.test.cjs
 *   - tests/integration/rel03-recovery.test.cjs
 */
const { createAssetCandidate } = require("./asset-candidate.cjs");
const { validateMirrorRelativePath } = require("./reference-context.cjs");

const PLAN_KEYS = new Set(["referenceId", "sourceBlockId", "type", "targetRelativePath"]);
const RETRYABLE_CODES = new Set([
  "rate_limited",
  "service_unavailable",
  "ECONNRESET",
  "ETIMEDOUT",
  "EAI_AGAIN",
  "UND_ERR_CONNECT_TIMEOUT",
]);
const NETWORK_CODES = new Set(["ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "EAI_AGAIN", "ENOTFOUND",
  "ENETUNREACH", "EHOSTUNREACH", "ENETDOWN", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_SOCKET"]);

class AssetRetrievalError extends Error {
  constructor(code, operation, plan, options = {}) {
    super(`Asset ${operation} failed.`);
    this.name = "AssetRetrievalError";
    this.code = code;
    this.operation = operation;
    this.referenceId = plan.referenceId;
    this.sourceBlockId = plan.sourceBlockId;
    this.retryable = options.retryable === true;
  }
}

function requireIdentity(value, name) {
  if (typeof value !== "string" || value.length === 0
    || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new TypeError(`${name} must be a stable non-empty identity.`);
  }
  return value;
}

function normalizePlanEntry(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("asset plan entry must be an object.");
  }
  for (const key of Object.keys(input)) {
    if (!PLAN_KEYS.has(key)) throw new TypeError("asset plan entry contains unsupported fields.");
  }
  const referenceId = requireIdentity(input.referenceId, "asset.referenceId");
  const sourceBlockId = requireIdentity(input.sourceBlockId, "asset.sourceBlockId");
  if (input.type !== "image" && input.type !== "file") {
    throw new TypeError("asset.type must be image or file.");
  }
  return Object.freeze({
    referenceId,
    sourceBlockId,
    type: input.type,
    targetRelativePath: validateMirrorRelativePath(
      input.targetRelativePath,
      "asset.targetRelativePath",
    ),
  });
}

function canceled(plan, operation) {
  return new AssetRetrievalError("canceled", operation, plan);
}

function assertNotCanceled(signal, plan, operation) {
  if (signal?.aborted) throw canceled(plan, operation);
}

function safeHttpUrl(value, plan) {
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error();
    return parsed.href;
  } catch {
    throw new AssetRetrievalError("invalid_source", "source_resolution", plan);
  }
}

function freshUrl(rawBlock, plan) {
  if (!rawBlock || typeof rawBlock !== "object" || Array.isArray(rawBlock)
    || rawBlock.id !== plan.sourceBlockId || rawBlock.type !== plan.type) {
    throw new AssetRetrievalError("invalid_source", "source_resolution", plan);
  }
  const data = rawBlock[plan.type];
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new AssetRetrievalError("invalid_source", "source_resolution", plan);
  }
  const source = data.type === "file" ? data.file : data.type === "external" ? data.external : null;
  if (!source || typeof source !== "object") {
    throw new AssetRetrievalError("invalid_source", "source_resolution", plan);
  }
  return safeHttpUrl(source.url, plan);
}

function classify(error, operation, plan) {
  if (error instanceof AssetRetrievalError) return error;
  const status = Number.isInteger(error?.status) ? error.status : null;
  const code = typeof error?.code === "string" ? error.code : null;
  if (status === 401 && operation === "source_resolution") {
    return new AssetRetrievalError("authentication_required", operation, plan);
  }
  if (status === 401 || status === 403 || status === 404) {
    return new AssetRetrievalError(operation === "source_resolution" ? "inaccessible" : "asset_unavailable", operation, plan);
  }
  const retryable = error?.retryHandled !== true && (status === 429
    || (status !== null && status >= 500)
    || RETRYABLE_CODES.has(code)
    || error?.retryable === true);
  return new AssetRetrievalError(
    status === 429 || status === 529 ? "rate_limited"
      : NETWORK_CODES.has(code) || NETWORK_CODES.has(error?.cause?.code) ? "network_failure"
      : retryable ? "temporary_failure" : "retrieval_failed",
    operation,
    plan,
    { retryable },
  );
}

function retryAfterMs(error) {
  const raw = error?.headers?.get?.("retry-after")
    ?? error?.headers?.["retry-after"]
    ?? error?.retryAfterSeconds;
  const seconds = Number(raw);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : null;
}

function defaultSleep(milliseconds, signal, plan) {
  assertNotCanceled(signal, plan, "retry_wait");
  if (milliseconds <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener?.("abort", onAbort);
      resolve();
    }, milliseconds);
    function onAbort() {
      clearTimeout(timer);
      reject(canceled(plan, "retry_wait"));
    }
    signal?.addEventListener?.("abort", onAbort, { once: true });
  });
}

function responseBytes(response, plan) {
  if (!response || typeof response !== "object" || Array.isArray(response)) {
    throw new AssetRetrievalError("invalid_response", "download", plan);
  }
  const bytes = response.bytes;
  if (!(Buffer.isBuffer(bytes) || bytes instanceof Uint8Array || bytes instanceof ArrayBuffer)) {
    throw new AssetRetrievalError("invalid_response", "download", plan);
  }
  const copied = Buffer.isBuffer(bytes)
    ? Buffer.from(bytes)
    : bytes instanceof ArrayBuffer
      ? Buffer.from(new Uint8Array(bytes))
      : Buffer.from(bytes);
  if (copied.length === 0) {
    throw new AssetRetrievalError("invalid_response", "download", plan);
  }
  return copied;
}

class AssetRetriever {
  constructor(options = {}) {
    if (typeof options.notionApi?.retrieveBlock !== "function") {
      throw new TypeError("A read-only Notion block retrieval adapter is required.");
    }
    if (typeof options.download?.download !== "function") {
      throw new TypeError("A download adapter is required.");
    }
    if (!Number.isInteger(options.maxRetries ?? 2) || (options.maxRetries ?? 2) < 0) {
      throw new TypeError("maxRetries must be a non-negative integer.");
    }
    for (const [name, value] of [
      ["retryBaseMs", options.retryBaseMs ?? 250],
      ["maxRetryDelayMs", options.maxRetryDelayMs ?? 30_000],
    ]) {
      if (!Number.isFinite(value) || value < 0) throw new TypeError(`${name} must be non-negative.`);
    }
    this.notionApi = options.notionApi;
    this.download = options.download;
    this.maxRetries = options.maxRetries ?? 2;
    this.retryBaseMs = options.retryBaseMs ?? 250;
    this.maxRetryDelayMs = options.maxRetryDelayMs ?? 30_000;
    this.sleep = options.sleep || defaultSleep;
  }

  // Cancellation is observed around asynchronous boundaries so a later result cannot silently
  // continue work after the caller stopped waiting.
  async retrieve(input, options = {}) {
    const plan = normalizePlanEntry(input);
    const signal = options.signal;
    for (let attempt = 0; ; attempt += 1) {
      let operation = "source_resolution";
      try {
        assertNotCanceled(signal, plan, "source_resolution");
        const block = await this.notionApi.retrieveBlock({
          blockId: plan.sourceBlockId,
          signal,
        });
        assertNotCanceled(signal, plan, "source_resolution");
        const url = freshUrl(block, plan);
        operation = "download";
        assertNotCanceled(signal, plan, "download");
        const response = await this.download.download({ url, signal });
        assertNotCanceled(signal, plan, "download");
        const bytes = responseBytes(response, plan);
        return createAssetCandidate({
          referenceId: plan.referenceId,
          sourceBlockId: plan.sourceBlockId,
          targetRelativePath: plan.targetRelativePath,
          bytes,
        });
      } catch (error) {
        if (signal?.aborted) throw canceled(plan, "retrieval");
        const classified = classify(error, error?.operation || operation, plan);
        if (!classified.retryable || attempt >= this.maxRetries) throw classified;
        assertNotCanceled(signal, plan, "retry_wait");
        const fallback = Math.min(this.maxRetryDelayMs, this.retryBaseMs * (2 ** attempt));
        await this.sleep(retryAfterMs(error) ?? fallback, signal, plan);
      }
    }
  }
}

module.exports = { AssetRetriever, AssetRetrievalError };

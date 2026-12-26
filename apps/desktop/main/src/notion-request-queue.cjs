/*
 * Purpose: Shares Notion request pacing and cooldown evidence across concurrent application operations.
 * Used by:
 *   - apps/desktop/main/src/sync-runtime.cjs
 *   - tests/integration/desktop-notion-rate-limit.test.cjs
 *   - tests/integration/rel03-recovery.test.cjs
 */
"use strict";

const { setTimeout: sleep } = require("node:timers/promises");

// One queue for the desktop process: validation, sync and connection checks all
// consume the same conservative budget, without retaining credentials as keys.
function createNotionRequestQueue({
  intervalMs = 400,
  maxRetries = 4,
  now = () => performance.now(),
  wait = (ms, signal) => sleep(ms, undefined, { signal }),
  random = Math.random,
} = {}) {
  let tail = Promise.resolve();
  let nextRequestAt = 0;
  let cooldownUntil = 0;
  const cooldownListeners = new Set();

  function notify(listener, milliseconds) {
    // Progress reporting must never interfere with a request or its retries.
    try { listener(milliseconds); } catch { /* Ignore UI observer failures. */ }
  }

  function checkCanceled(signal) {
    signal?.throwIfAborted();
  }

  // Cancellation is observed around asynchronous boundaries so a later result cannot silently
  // continue work after the caller stopped waiting.
  async function execute(operation, signal) {
    for (let attempt = 0; ; attempt += 1) {
      checkCanceled(signal);
      let delay;
      while ((delay = Math.max(nextRequestAt, cooldownUntil) - now()) > 0) {
        // Long workspace cooldowns must not overflow Node's timer range.
        await wait(Math.min(delay, 60_000), signal);
        checkCanceled(signal);
      }
      nextRequestAt = now() + intervalMs;
      try {
        return await operation();
      } catch (error) {
        if (signal?.aborted) throw signal.reason;
        if (![429, 529].includes(error?.status)) throw error;
        // The transport owns these retries; readers must not multiply them.
        error.retryHandled = true;
        if (error.rateLimitReason === "public_api_request_blocked") throw error;
        const raw = error.headers?.["retry-after"];
        const seconds = typeof raw === "string" && raw.trim() !== "" ? Number(raw) : NaN;
        const serverDelay = Number.isFinite(seconds) && seconds >= 0
          && Number.isFinite(seconds * 1000) ? seconds * 1000 : 0;
        const backoff = Math.min(30_000, 1000 * (2 ** attempt));
        cooldownUntil = Math.max(cooldownUntil,
          now() + Math.max(serverDelay, backoff) + Math.floor(random() * 250));
        for (const listener of cooldownListeners) notify(listener, cooldownUntil - now());
        if (attempt >= maxRetries) throw error;
      }
    }
  }

  return Object.freeze({
    run(operation, signal, onCooldown) {
      const listener = typeof onCooldown === "function" ? ms => onCooldown(ms) : null;
      if (listener) {
        cooldownListeners.add(listener);
        notify(listener, Math.max(0, cooldownUntil - now()));
      }
      const result = tail.then(() => execute(operation, signal));
      tail = result.catch(() => {});
      const cleanup = () => {
        if (listener && cooldownListeners.delete(listener)) {
          notify(listener, 0);
        }
      };
      result.then(cleanup, cleanup);
      if (!signal) return result;
      // A canceled queued job rejects immediately and never calls operation.
      return new Promise((resolve, reject) => {
        const abort = () => { cleanup(); reject(signal.reason); };
        if (signal.aborted) abort();
        else signal.addEventListener("abort", abort, { once: true });
        result.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
      });
    },
  });
}

const notionRequestQueue = createNotionRequestQueue();
module.exports = { createNotionRequestQueue, notionRequestQueue };

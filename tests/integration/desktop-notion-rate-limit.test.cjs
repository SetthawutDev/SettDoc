/*
 * Purpose: Checks desktop notion rate limit behavior with isolated fixtures and controlled external boundaries.
 * Used by:
 *   Discovered by the Node.js test runner through tests/engine/*.test.cjs or tests/integration/*.test.cjs.
 */
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createNotionRequestQueue } = require("../../apps/desktop/main/src/notion-request-queue.cjs");
const { createNotionApi, createNotionRequest } = require("../../apps/desktop/main/src/sync-runtime.cjs");
const { NotionReader } = require("../../packages/sync-core/src/notion-reader.cjs");
const { AssetRetriever } = require("../../packages/sync-core/src/asset-retriever.cjs");
const { createAddProjectService } = require("../../apps/desktop/main/src/add-project-ipc.cjs");

function clockQueue(options = {}) {
  let time = 0;
  const waits = [];
  const queue = createNotionRequestQueue({ now: () => time, random: () => 0,
    wait: async (ms, signal) => { signal?.throwIfAborted(); waits.push(ms); time += ms; }, ...options });
  return { queue, waits, now: () => time };
}

function response(status = 200, body = {}, retryAfter = null) {
  return { ok: status === 200, status, headers: { get: () => retryAfter }, json: async () => body };
}

test("validation, sync and connection checks share paced request starts", async () => {
  const clock = clockQueue();
  const starts = [];
  const fetch = async () => { starts.push(clock.now()); return response(); };
  const validation = createNotionApi(fetch, "fixture-token", clock.queue);
  const sync = createNotionApi(fetch, "fixture-token", clock.queue);
  const connection = createNotionRequest(fetch, "fixture-token", clock.queue);
  await Promise.all([
    validation.retrievePage({ pageId: "root" }),
    sync.listBlockChildren({ blockId: "root", pageSize: 100 }),
    sync.retrieveBlock({ blockId: "asset" }),
    connection("https://api.notion.com/v1/users/me"),
  ]);
  assert.deepEqual(starts, [0, 400, 800, 1200]);
});

for (const status of [429, 529]) test(`${status} pauses every queued caller for the full Retry-After`, async () => {
  const clock = clockQueue();
  const starts = [];
  const api = createNotionApi(async () => {
    starts.push(clock.now());
    return starts.length === 1 ? response(status, { code: status === 429 ? "rate_limited" : "service_overload" }, "65") : response();
  }, "fixture-token", clock.queue);
  await Promise.all([api.retrievePage({ pageId: "one" }), api.retrievePage({ pageId: "two" })]);
  assert.deepEqual(starts, [0, 65_000, 65_400]);
  assert.deepEqual(clock.waits, [60_000, 5000, 400]);
});

test("body Retry-After fallback is retained without exposing response contents", async () => {
  const clock = clockQueue({ maxRetries: 0 });
  const token = "fixture-private-token";
  let attempts = 0;
  const api = createNotionApi(async () => {
    attempts++;
    return attempts === 1 ? response(429, { code: "rate_limited", message: token,
      additional_data: { retry_after: "12", private: token } }) : response();
  }, token, clock.queue);
  await assert.rejects(api.retrievePage({ pageId: "one" }), error => {
    assert.equal(error.headers["retry-after"], "12");
    assert.equal(JSON.stringify(error).includes(token), false);
    assert.equal(error.message.includes(token), false);
    return true;
  });
  await api.retrievePage({ pageId: "two" });
  assert.equal(clock.now(), 12_000);
});

for (const raw of [null, "", "nonsense", "-1", "Infinity"]) test(`invalid Retry-After ${JSON.stringify(raw)} uses increasing backoff`, async () => {
  const clock = clockQueue({ maxRetries: 2 });
  let attempts = 0;
  const reader = new NotionReader({ api: createNotionApi(async () => {
    attempts++;
    return response(429, { code: "rate_limited" }, raw);
  }, "fixture-token", clock.queue), sleep: async () => assert.fail("reader must not repeat transport retries") });
  await assert.rejects(reader.retrievePage("root"), error => error.code === "rate_limited" && !error.retryable);
  assert.equal(attempts, 3);
  assert.deepEqual(clock.waits, [1000, 2000]);
  // Exhaustion preserves the cooldown for the next caller too.
  await clock.queue.run(async () => {});
  assert.equal(clock.now(), 7000);
});

test("repeated rate limits increase backoff and add jitter above the server minimum", async () => {
  const clock = clockQueue({ random: () => 0.5 });
  const starts = [];
  const api = createNotionApi(async () => {
    starts.push(clock.now());
    return starts.length < 3 ? response(429, { code: "rate_limited" }, "1") : response();
  }, "fixture-token", clock.queue);
  await api.retrievePage({ pageId: "root" });
  assert.deepEqual(starts, [0, 1125, 3250]);
});

test("restricted API access is not retried by the transport or reader", async () => {
  const clock = clockQueue();
  let attempts = 0;
  const reader = new NotionReader({ api: createNotionApi(async () => {
    attempts++;
    return response(429, { code: "rate_limited", additional_data: { rate_limit_reason: "public_api_request_blocked" } }, "60");
  }, "fixture-token", clock.queue), sleep: async () => assert.fail("blocked connection must not retry") });
  await assert.rejects(reader.retrievePage("root"), error => !error.retryable);
  assert.equal(attempts, 1);
  assert.deepEqual(clock.waits, []);
});

for (const status of [429, 529]) test(`asset source ${status} does not multiply exhausted transport retries`, async () => {
  const clock = clockQueue({ maxRetries: 1 });
  let attempts = 0;
  const retriever = new AssetRetriever({ notionApi: createNotionApi(async () => {
    attempts++;
    return response(status, { code: status === 429 ? "rate_limited" : "service_overload" }, "1");
  }, "fixture-token", clock.queue), download: { download: async () => assert.fail("no asset URL resolved") },
    sleep: async () => assert.fail("asset retriever must not repeat transport retries") });
  await assert.rejects(retriever.retrieve({ referenceId: "asset", sourceBlockId: "block", type: "image",
    targetRelativePath: "assets/image.png" }), error => !error.retryable);
  assert.equal(attempts, 2);
});

for (const status of [400, 401, 403, 404]) test(`${status} is not retried`, async () => {
  const clock = clockQueue();
  let attempts = 0;
  const api = createNotionApi(async () => { attempts++; return response(status); }, "fixture-token", clock.queue);
  await assert.rejects(api.retrievePage({ pageId: "root" }));
  assert.equal(attempts, 1);
});

test("canceling during cooldown stops retries and leaves the queue usable", async () => {
  const controller = new AbortController();
  let time = 0;
  let attempts = 0;
  const queue = createNotionRequestQueue({ now: () => time, random: () => 0,
    wait: async (ms, signal) => {
      if (signal) { controller.abort(); signal.throwIfAborted(); }
      time += ms;
    } });
  const api = createNotionApi(async () => { attempts++; return response(429, {}, "10"); }, "fixture-token", queue);
  await assert.rejects(api.retrievePage({ pageId: "root", signal: controller.signal }), { name: "AbortError" });
  assert.equal(attempts, 1);
  await queue.run(async () => {});
  assert.equal(time, 10_000);
});

test("queued cancellation rejects promptly without dispatching a request", async () => {
  const clock = clockQueue();
  let release;
  const first = clock.queue.run(() => new Promise(resolve => { release = resolve; }));
  await Promise.resolve();
  const controller = new AbortController();
  const queued = clock.queue.run(() => assert.fail("canceled job dispatched"), controller.signal);
  controller.abort();
  await assert.rejects(queued, { name: "AbortError" });
  release();
  await first;
  await clock.queue.run(async () => {});
});

test("a shared cooldown reports waiting to validation even when another caller is rate limited", async () => {
  const clock = clockQueue();
  let attempts = 0;
  const waits = [];
  const fetch = async () => ++attempts === 1 ? response(429, { code: "rate_limited" }, "9") : response();
  const sync = createNotionApi(fetch, "fixture-token", clock.queue);
  const validation = createNotionApi(fetch, "fixture-token", clock.queue, { onCooldown: ms => waits.push(ms) });
  await Promise.all([sync.retrievePage({ pageId: "sync" }), validation.retrievePage({ pageId: "validation" })]);
  assert.ok(waits.includes(9000));
  assert.equal(waits.at(-1), 0);
});

test("cooldown observer errors never interrupt successful recovery", async () => {
  const clock = clockQueue();
  let attempts = 0;
  const api = createNotionApi(async () => ++attempts === 1 ? response(429, {}, "1") : response(),
    "fixture-token", clock.queue, { onCooldown: () => { throw Error("observer unavailable"); } });
  await api.retrievePage({ pageId: "root" });
  assert.equal(attempts, 2);
});

test("metadata validation recovers from 429 without listing blocks or registering a project", async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "docnest-rate-limit-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const ids = ["a".repeat(32), "b".repeat(32)];
  const settings = { mainFolder: directory, connection: { status: "connected" },
    projects: [{ rootPageId: ids[1], displayTitle: "Existing", relativeMirrorFolder: "existing" }] };
  const clock = clockQueue();
  let attempts = 0;
  const api = createNotionApi(async url => {
    if (++attempts === 1) return response(429, { code: "rate_limited" }, "8");
    const pathname = new URL(url).pathname;
    assert.ok(pathname.includes("/pages/"), "validation only retrieves root metadata");
    return response(200, pathname.includes("/pages/")
      ? { object: "page", id: pathname.split("/").pop(), properties: { title: { type: "title", title: [{ plain_text: "Test Project" }] } } }
      : { results: [], has_more: false });
  }, "fixture-token", clock.queue);
  const service = createAddProjectService({
    repository: { load: async () => settings, listProjects: async () => settings.projects,
      addProject: async () => assert.fail("validation must not register") },
    credentialStore: { readToken: async () => "fixture-token" },
    createReader: () => new NotionReader({ api }), syncCoordinator: {},
  });
  const result = await service.perform({ type: "validateRoot", notionRootUrl: `https://app.notion.com/p/Test-${ids[0]}` });
  assert.equal(result.phase, "validated");
  assert.equal(result.failure, null);
  assert.equal(result.resolved.pageTitle, "Test Project");
  assert.equal(settings.projects.length, 1);
  assert.ok(clock.waits.includes(8000));
  assert.equal(attempts, 2, "one root request plus one transport retry, no duplicate reader retry");
});

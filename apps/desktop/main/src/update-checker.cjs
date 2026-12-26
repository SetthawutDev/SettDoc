/*
 * Purpose: Checks public release metadata and projects update availability without changing installed files.
 * Used by:
 *   - apps/desktop/main/src/main.cjs
 *   - tests/integration/desktop-shared-sync-queue.test.cjs
 *   - tests/integration/desktop-update-checker.test.cjs
 */
"use strict";

const RELEASE_ROOT = "https://github.com/SetthawutDev/SettDoc-Releases/releases";
const API_URL = "https://api.github.com/repos/SetthawutDev/SettDoc-Releases/releases/latest";
const PERIOD = 6 * 60 * 60 * 1000;
const COOLDOWN = 60 * 1000;

// SemVer 2.0: numeric components have no leading zeros; build metadata
// never affects precedence. BigInt avoids precision loss in version numbers.
function parseVersion(input) {
  if (typeof input !== "string" || input.length > 256) throw new Error("Invalid version");
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([\da-zA-Z-]+(?:\.[\da-zA-Z-]+)*))?(?:\+([\da-zA-Z-]+(?:\.[\da-zA-Z-]+)*))?$/.exec(input);
  if (!match || match[0] !== input) throw new Error("Invalid version");
  const pre = match[4]?.split(".") ?? [];
  if (pre.some(part => /^\d+$/.test(part) && part.length > 1 && part[0] === "0")) throw new Error("Invalid prerelease");
  return { core: match.slice(1, 4).map(BigInt), pre };
}
function compareVersions(left, right) {
  const a = parseVersion(left), b = parseVersion(right);
  for (let i = 0; i < 3; i++) if (a.core[i] !== b.core[i]) return a.core[i] > b.core[i] ? 1 : -1;
  if (!a.pre.length || !b.pre.length) return a.pre.length === b.pre.length ? 0 : a.pre.length ? -1 : 1;
  for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i++) {
    const x = a.pre[i], y = b.pre[i];
    if (x === y) continue;
    if (x === undefined || y === undefined) return x === undefined ? -1 : 1;
    const xn = /^\d+$/.test(x), yn = /^\d+$/.test(y);
    if (xn !== yn) return xn ? -1 : 1;
    return (xn ? BigInt(x) > BigInt(y) : x > y) ? 1 : -1;
  }
  return 0;
}
function releaseUrl(tag) {
  if (typeof tag !== "string") throw new Error("Invalid tag");
  parseVersion(tag.replace(/^v/, ""));
  return `${RELEASE_ROOT}/tag/${encodeURIComponent(tag)}`;
}
function validateReleaseUrl(url, tag) {
  if (url !== releaseUrl(tag)) throw new Error("Unapproved release URL");
  return url;
}
function compatibleAsset(asset, tag, version) {
  return asset && asset.state === "uploaded" && Number.isSafeInteger(asset.size) && asset.size > 0
    && typeof asset.name === "string"
    && new RegExp(`^SettDoc-${version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}-arm64(?:-local)?\\.dmg$`).test(asset.name)
    && asset.browser_download_url === `${RELEASE_ROOT}/download/${encodeURIComponent(tag)}/${encodeURIComponent(asset.name)}`;
}

function createUpdateChecker({ currentVersion, platform = process.platform, arch = process.arch,
  fetch = globalThis.fetch, openExternal, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout,
  timeoutMs = 10000 } = {}) {
  let snapshot = { status: "notChecked", currentVersion, downloadAvailable: false };
  let releaseTag, inFlight, nextAllowed = 0, startupTimer, periodicTimer, started = false, stopped = false;
  const listeners = new Set();
  const publish = next => {
    snapshot = next;
    for (const listener of listeners) { try { listener({ ...snapshot }); } catch { /* UI cannot break checks. */ } }
  };
  function check() {
    if (inFlight) return inFlight;
    if (stopped || now() < nextAllowed) return Promise.resolve({ ...snapshot });
    nextAllowed = now() + COOLDOWN;
    publish({ ...snapshot, status: "checking", downloadAvailable: false });
    inFlight = (async () => {
      const controller = new AbortController();
      let timeout;
      try {
        const request = (async () => {
          const response = await fetch(API_URL, { signal: controller.signal, redirect: "error", headers: {
            Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "SettDoc-update-check",
          } });
          if (response.status === 403 || response.status === 429) {
            const retry = Number(response.headers.get("retry-after"));
            const reset = Number(response.headers.get("x-ratelimit-reset")) * 1000;
            nextAllowed = Math.max(nextAllowed, now() + PERIOD, now() + (Number.isFinite(retry) ? retry * 1000 : 0), Number.isFinite(reset) ? reset : 0);
          }
          if (!response.ok) throw new Error("Release API unavailable");
          return response.json();
        })();
        const release = await Promise.race([request, new Promise((_, reject) => {
          timeout = setTimer(() => { controller.abort(); reject(new Error("Update timeout")); }, timeoutMs);
        })]);
        if (!release || release.draft !== false || release.prerelease !== false
          || typeof release.published_at !== "string" || !Number.isFinite(Date.parse(release.published_at))
          || !Array.isArray(release.assets)) throw new Error("Invalid stable release");
        const version = release.tag_name?.replace(/^v/, "");
        if (parseVersion(version).pre.length) throw new Error("Not a stable version");
        const url = validateReleaseUrl(release.html_url, release.tag_name);
        const newer = compareVersions(version, currentVersion) > 0;
        releaseTag = release.tag_name;
        publish({ status: newer ? "available" : "upToDate", currentVersion, availableVersion: version,
          releaseUrl: url, downloadAvailable: newer && platform === "darwin" && arch === "arm64"
            && release.assets.some(asset => compatibleAsset(asset, releaseTag, version)) });
      } catch {
        publish({ ...snapshot, status: "failed", downloadAvailable: false });
      } finally { clearTimer(timeout); }
      return { ...snapshot };
    })().finally(() => { inFlight = undefined; });
    return inFlight;
  }
  function schedule() {
    periodicTimer = setTimer(() => { void check(); if (!stopped) schedule(); }, PERIOD);
    periodicTimer?.unref?.();
  }
  return {
    getSnapshot: () => ({ ...snapshot }), check,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    start() {
      if (started || stopped) return;
      started = true;
      startupTimer = setTimer(() => { void check(); }, 15000);
      startupTimer?.unref?.();
      schedule();
    },
    stop() { stopped = true; clearTimer(startupTimer); clearTimer(periodicTimer); },
    async openRelease({ download = false } = {}) {
      if (!snapshot.releaseUrl || (download && (snapshot.status !== "available" || !snapshot.downloadAvailable))) throw new Error("Update unavailable");
      await openExternal(validateReleaseUrl(snapshot.releaseUrl, releaseTag));
    },
  };
}
module.exports = { createUpdateChecker, compareVersions, validateReleaseUrl, API_URL, PERIOD, COOLDOWN };

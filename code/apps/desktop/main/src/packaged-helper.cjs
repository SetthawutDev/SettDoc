"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const { constants } = require("node:fs");

async function resolveNativeHelper({ packaged, resourcesPath, developHelper }) {
  if (!packaged) {
    if (typeof developHelper !== "function") throw new TypeError("A development helper factory is required.");
    return developHelper();
  }
  if (!path.isAbsolute(resourcesPath || "")) {
    throw Object.assign(new Error("Packaged resources directory is unavailable."), { code: "PACKAGED_HELPER_MISSING" });
  }
  const filename = path.join(resourcesPath, "native", "docnest-safe-filesystem");
  try {
    const stat = await fs.lstat(filename);
    if (!stat.isFile() || (stat.mode & 0o111) === 0) throw new Error("Not executable");
    await fs.access(filename, constants.X_OK);
  } catch {
    throw Object.assign(new Error("The packaged SafeFilesystem helper is unavailable."), { code: "PACKAGED_HELPER_MISSING" });
  }
  return filename;
}

module.exports = { resolveNativeHelper };
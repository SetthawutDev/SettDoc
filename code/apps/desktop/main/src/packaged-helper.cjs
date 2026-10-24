"use strict";
const fs = require("node:fs/promises");
const { constants } = require("node:fs");
const path = require("node:path");

async function resolvePackagedHelper(resourcesPath) {
  if (typeof resourcesPath !== "string" || !path.isAbsolute(resourcesPath)) {
    throw new Error("Packaged application resources are unavailable.");
  }
  const executable = path.join(resourcesPath, "native", "docnest-safe-filesystem");
  // No compiler or JavaScript mutation fallback is allowed in installed apps.
  const entry = await fs.lstat(executable);
  if (!entry.isFile() || entry.isSymbolicLink()) throw new Error("Invalid packaged SafeFilesystem helper.");
  await fs.access(executable, constants.X_OK);
  return executable;
}
module.exports = { resolvePackagedHelper };

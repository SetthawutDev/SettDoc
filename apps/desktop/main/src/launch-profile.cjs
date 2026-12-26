/*
 * Purpose: Selects the ordinary profile or an isolated QA profile before privileged services initialize.
 * Used by:
 *   - apps/desktop/main/src/main.cjs
 *   - tests/integration/desktop-qa-launch.test.cjs
 */
"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

// Runs synchronously at the entry point, before service modules or the instance lock.
// QA always gets a new empty profile; it never reuses or copies application state.
function configureLaunchProfile({ app, argv = process.argv, temporaryDirectory = os.tmpdir() }) {
  if (!argv.includes("--qa")) {
    // Product branding must not move existing installed profiles. Explicit
    // --user-data-dir / inspector-selected profiles and source launches stay intact.
    if (app.isPackaged && app.getPath("userData") === path.join(app.getPath("appData"), "SettDoc")) {
      const legacyProfile = path.join(app.getPath("appData"), "DocNest");
      if (app.getPath("sessionData") === path.join(app.getPath("appData"), "SettDoc")) app.setPath("sessionData", legacyProfile);
      app.setPath("userData", legacyProfile);
    }
    return Object.freeze({ qa: false });
  }
  if (app.isReady()) throw new Error("QA profile must be selected before Electron is ready.");
  const root = fs.realpathSync(fs.mkdtempSync(path.join(temporaryDirectory, "docnest-qa-")));
  fs.chmodSync(root, 0o700);
  const paths = { userData: path.join(root, "user-data"), sessionData: path.join(root, "session-data"),
    crashDumps: path.join(root, "crash-dumps"), logs: path.join(root, "logs") };
  for (const directory of Object.values(paths)) fs.mkdirSync(directory, { mode: 0o700 });
  for (const name of ["userData", "sessionData", "crashDumps"]) app.setPath(name, paths[name]);
  app.setAppLogsPath(paths.logs);
  for (const [name, directory] of Object.entries(paths)) {
    if (fs.realpathSync(app.getPath(name)) !== directory || fs.readdirSync(directory).length !== 0) {
      throw new Error("QA profile isolation could not be verified. Application services were not started.");
    }
  }
  const mirrorRoot = path.join(root, "mirrors");
  fs.mkdirSync(mirrorRoot, { mode: 0o700 });
  const profile = Object.freeze({ qa: true, root, ...paths, mirrorRoot, keychainService: `DocNest QA ${path.basename(root)}` });
  fs.writeFileSync(path.join(root, "launch-profile.json"), JSON.stringify(profile, null, 2), { mode: 0o600 });
  return profile;
}
module.exports = { configureLaunchProfile };

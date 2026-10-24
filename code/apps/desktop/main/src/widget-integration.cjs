"use strict";
const fs = require("node:fs/promises");
const path = require("node:path");
const { createWidgetController } = require("./widget-controller.cjs");
const { createWidgetPublisher } = require("./widget-publisher.cjs");

async function createConfiguredWidgetBridge({ app, repository, coordinator, resourcesPath = process.resourcesPath }) {
  // Disabled on today's unsigned development/packaging builds. No environment
  // variable can redirect publication into a manually constructed group folder.
  if (process.platform !== "darwin" || !app.isPackaged) return null;
  try {
    const configPath = path.join(resourcesPath, "widget-bridge.json");
    const configStats = await fs.lstat(configPath);
    if (!configStats.isFile() || configStats.size > 4096) return null;
    const config = JSON.parse(await fs.readFile(configPath, "utf8"));
    if (config.schemaVersion !== 1 || config.approval !== "OWNER_APPROVED"
      || !/^[a-z][a-z0-9+.-]*:\/\/open$/.test(config.openURL)
      || ["http", "https", "file", "javascript", "data"].includes(config.openURL.split(":")[0])) return null;
    const executable = path.join(resourcesPath, "native/docnest-widget-bridge");
    const stats = await fs.lstat(executable);
    if (!stats.isFile() || stats.isSymbolicLink() || !(stats.mode & 0o111)
      || await fs.realpath(executable) !== path.join(await fs.realpath(resourcesPath), "native/docnest-widget-bridge")) return null;
    const controller = createWidgetController({ repository, coordinator, publisher: createWidgetPublisher({ executable }) });
    return { ...controller, openURL: config.openURL };
  } catch { return null; }
}
module.exports = { createConfiguredWidgetBridge };

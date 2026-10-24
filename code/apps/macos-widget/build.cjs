"use strict";
const fs = require("node:fs/promises");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const run = promisify(execFile);
const root = __dirname;
const desktopMetadata = require("../desktop/package.json");
function validateConfiguration(value) {
  const keys = ["approval", "teamIdentifier", "hostBundleIdentifier", "widgetBundleIdentifier", "bridgeBundleIdentifier", "appGroupIdentifier", "urlScheme"];
  if (!value || Object.keys(value).length !== keys.length || keys.some(key => !Object.hasOwn(value, key))
    || value.approval !== "OWNER_APPROVED" || !/^[A-Z0-9]{10}$/.test(value.teamIdentifier)
    || ![value.hostBundleIdentifier, value.widgetBundleIdentifier, value.bridgeBundleIdentifier].every(id => typeof id === "string" && /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(id))
    || !value.widgetBundleIdentifier.startsWith(`${value.hostBundleIdentifier}.`)
    || !value.bridgeBundleIdentifier.startsWith(`${value.hostBundleIdentifier}.`)
    || value.widgetBundleIdentifier === value.bridgeBundleIdentifier
    || typeof value.appGroupIdentifier !== "string" || !new RegExp(`^(group|${value.teamIdentifier})\\.[A-Za-z0-9.-]+$`).test(value.appGroupIdentifier)
    || !/^[a-z][a-z0-9+.-]*$/.test(value.urlScheme) || ["http", "https", "file", "data", "javascript"].includes(value.urlScheme)) {
    throw new Error("NEEDS_REVIEW: owner-approved identifiers, team and App Group configuration are required.");
  }
  return value;
}
function xml(value) { return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;"); }
function plist(value) {
  const encode = v => Array.isArray(v) ? `<array>${v.map(encode).join("")}</array>`
    : typeof v === "object" ? `<dict>${Object.entries(v).map(([k, x]) => `<key>${xml(k)}</key>${encode(x)}`).join("")}</dict>`
      : typeof v === "boolean" ? `<${v ? "true" : "false"}/>` : `<string>${xml(String(v))}</string>`;
  return `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0">${encode(value)}</plist>\n`;
}
function metadata(config) {
  validateConfiguration(config);
  const common = { CFBundleVersion: desktopMetadata.version, CFBundleShortVersionString: desktopMetadata.version,
    CFBundleInfoDictionaryVersion: "6.0", CFBundleSupportedPlatforms: ["MacOSX"], LSMinimumSystemVersion: "14.0",
    DocNestAppGroupIdentifier: config.appGroupIdentifier, DocNestOpenURL: `${config.urlScheme}://open` };
  return {
    widget: { ...common, CFBundleIdentifier: config.widgetBundleIdentifier, CFBundleExecutable: "DocNestWidget",
      CFBundleName: "DocNest", CFBundleDisplayName: "DocNest", CFBundlePackageType: "XPC!",
      NSExtension: { NSExtensionPointIdentifier: "com.apple.widgetkit-extension" } },
    bridge: { ...common, CFBundleIdentifier: config.bridgeBundleIdentifier, CFBundleName: "DocNest Widget Bridge" },
    groupEntitlements: { "com.apple.security.application-groups": [config.appGroupIdentifier] },
    sandboxEntitlements: { "com.apple.security.app-sandbox": true, "com.apple.security.application-groups": [config.appGroupIdentifier] },
  };
}
async function compileSources({ arch = process.arch, out, configuration } = {}) {
  if (!["arm64", "x64"].includes(arch) || !path.isAbsolute(out || "")) throw new Error("Explicit absolute build output and arm64/x64 architecture required.");
  await fs.mkdir(out, { recursive: true });
  const target = `${arch === "x64" ? "x86_64" : arch}-apple-macosx14.0`;
  const sdk = (await run("/usr/bin/xcrun", ["--show-sdk-path"])).stdout.trim();
  const common = ["swiftc", "-parse-as-library", "-warnings-as-errors", "-target", target, "-sdk", sdk, "-module-cache-path", path.join(out, "module-cache")];
  const sources = names => names.map(name => path.join(root, "Sources", name + ".swift"));
  const shared = sources(["WidgetSnapshot", "SharedContainer"]);
  const widget = path.join(out, "DocNestWidget"), bridge = path.join(out, "docnest-widget-bridge");
  let info = [];
  if (configuration) {
    const meta = metadata(configuration);
    await fs.writeFile(path.join(out, "Bridge-Info.plist"), plist(meta.bridge));
    info = ["-Xlinker", "-sectcreate", "-Xlinker", "__TEXT", "-Xlinker", "__info_plist", "-Xlinker", path.join(out, "Bridge-Info.plist")];
    for (const [name, data] of [["Widget-Info.plist", meta.widget], ["widget.entitlements.plist", meta.sandboxEntitlements],
      ["bridge.entitlements.plist", meta.sandboxEntitlements], ["host-widget.entitlements.plist", meta.groupEntitlements]]) {
      await fs.writeFile(path.join(out, name), plist(data));
    }
    await fs.writeFile(path.join(out, "widget-bridge.json"), JSON.stringify({ schemaVersion: 1, approval: "OWNER_APPROVED", openURL: `${configuration.urlScheme}://open` }));
  }
  await run("/usr/bin/xcrun", [...common, "-application-extension", ...shared, ...sources(["DocNestWidget"]), "-o", widget]);
  await run("/usr/bin/xcrun", [...common, ...shared, ...sources(["AtomicSnapshotWriter", "WidgetBridge"]), ...info, "-o", bridge]);
  for (const executable of [widget, bridge]) await run("/usr/bin/lipo", [executable, "-verify_arch", arch === "x64" ? "x86_64" : arch]);
  return { widget, bridge };
}
// This builds a native extension only; it never embeds, signs, registers, installs
// or packages DocNest. Final host integration is deliberately a separate step.
async function prepareExtension({ configuration, arch, out }) {
  validateConfiguration(configuration);
  const compiled = await compileSources({ configuration, arch, out });
  const contents = path.join(out, "DocNestWidget.appex/Contents");
  await fs.mkdir(path.join(contents, "MacOS"), { recursive: true });
  await fs.copyFile(compiled.widget, path.join(contents, "MacOS/DocNestWidget"));
  await fs.copyFile(path.join(out, "Widget-Info.plist"), path.join(contents, "Info.plist"));
  return path.dirname(contents);
}
module.exports = { validateConfiguration, metadata, plist, compileSources, prepareExtension };
if (require.main === module) (async () => {
  const args = process.argv.slice(2);
  const get = flag => args[args.indexOf(flag) + 1];
  if (!args.includes("--out")) throw new Error("Use --out /absolute/temporary/output [--arch arm64|x64] --compile-only or --config approved.json");
  const options = { out: path.resolve(get("--out")), arch: args.includes("--arch") ? get("--arch") : process.arch };
  if (args.includes("--compile-only")) await compileSources(options);
  else if (args.includes("--config")) await prepareExtension({ ...options, configuration: JSON.parse(await fs.readFile(get("--config"), "utf8")) });
  else throw new Error("NEEDS_REVIEW: select compile-only or provide approved configuration.");
  console.log("Native compilation complete. No signing, installation or host packaging performed.");
})().catch(error => { console.error(error.message); process.exitCode = 1; });

"use strict";
const path = require("node:path");
const { validateConfiguration } = require("./build.cjs");
function widgetPackagingPlan(configuration, nativeOutput) {
  validateConfiguration(configuration);
  if (!path.isAbsolute(nativeOutput || "")) throw new Error("An absolute native build output is required.");
  return {
    builderFragment: {
      extraFiles: [{ from: path.join(nativeOutput, "DocNestWidget.appex"), to: "PlugIns/DocNestWidget.appex" }],
      extraResources: [
        { from: path.join(nativeOutput, "docnest-widget-bridge"), to: "native/docnest-widget-bridge" },
        { from: path.join(nativeOutput, "widget-bridge.json"), to: "widget-bridge.json" },
      ],
      mac: { extendInfo: { CFBundleURLTypes: [{ CFBundleURLName: configuration.hostBundleIdentifier, CFBundleURLSchemes: [configuration.urlScheme] }] } },
    },
    signingOrder: ["bridge (bridge.entitlements.plist)", "appex (widget.entitlements.plist)", "DocNest.app (merge host-widget.entitlements.plist with Electron entitlements)"],
    status: "NEEDS_REVIEW",
  };
}
module.exports = { widgetPackagingPlan };

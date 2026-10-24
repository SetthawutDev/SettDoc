"use strict";
const { execFile } = require("node:child_process");
const { validateWidgetSnapshot } = require("../../../../packages/shared-contracts/src/widget-status.cjs");

function createWidgetPublisher({ executable, execute = execFile }) {
  let tail = Promise.resolve();
  return {
    publish(snapshot) {
      const input = JSON.stringify(validateWidgetSnapshot(snapshot));
      const pending = tail.catch(() => {}).then(() => new Promise((resolve, reject) => {
        const child = execute(executable, [], { timeout: 10_000, maxBuffer: 4096, shell: false }, error => {
          if (error) reject(new Error("Widget publication unavailable.")); else resolve();
        });
        child.stdin.on("error", () => {});
        child.stdin.end(input);
      }));
      tail = pending;
      return pending;
    },
  };
}
module.exports = { createWidgetPublisher };

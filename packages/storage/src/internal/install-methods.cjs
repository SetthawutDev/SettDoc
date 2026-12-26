/*
 * Purpose: Attaches extracted method groups to their facade prototype with the original non-enumerable descriptors.
 * Used by:
 *   - packages/storage/src/safe-managed-mutation.cjs
 *   - packages/storage/src/safe-page-commit.cjs
 *   - packages/storage/src/safe-single-page-commit.cjs
 *   - packages/storage/src/safe-transaction-metadata.cjs
 */
"use strict";
// Keep extracted method bodies on the original prototype without making them enumerable.
// Every method receives the facade instance as its receiver; no shared instance state is introduced.
function installMethods(prototype, groups) {
  for (const group of groups) for (const [name, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(group))) {
    Object.defineProperty(prototype, name, { ...descriptor, enumerable: false });
  }
}
module.exports = { installMethods };

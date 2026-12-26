/*
 * Purpose: Defines the public exports of the change storage module without owning a separate lifecycle.
 * Used by:
 *   - apps/desktop/renderer/src/app/DocNestApp.tsx
 *   - apps/desktop/renderer/src/review/FrontendReviewApp.tsx
 */
export * from "./ChangeStorage";
export * from "./ChangeStorageController";
export * from "./change-storage.mock";
export * from "./change-storage.types";

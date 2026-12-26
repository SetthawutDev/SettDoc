/*
 * Purpose: Defines the public exports of the remove project module without owning a separate lifecycle.
 * Used by:
 *   - apps/desktop/renderer/src/app/DocNestApp.tsx
 *   - apps/desktop/renderer/src/app/interaction-hardening.test.tsx
 *   - apps/desktop/renderer/src/review/FrontendReviewApp.tsx
 */
export * from "./RemoveProject";
export * from "./remove-project.live";
export * from "./remove-project.mock";
export * from "./remove-project.types";

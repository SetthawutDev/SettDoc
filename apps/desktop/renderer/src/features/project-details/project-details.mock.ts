/*
 * Purpose: Provides synthetic project details state for previews and tests without accessing credentials or private documents.
 * Used by:
 *   - apps/desktop/renderer/src/app/navigation-loading.test.tsx
 *   - apps/desktop/renderer/src/components/page-reveal.test.tsx
 *   - apps/desktop/renderer/src/features/dashboard/manual-sync.test.tsx
 *   - apps/desktop/renderer/src/features/project-details/index.ts
 *   - apps/desktop/renderer/src/features/project-details/project-details.test.tsx
 *   - tests/appearance/fixtures.tsx
 *   - tests/appearance/ui-recovery-01-fixture.tsx
 */
import { createMockFrontendService } from "../../mocks";
import type {
  ProjectDetailsService,
  ProjectDetailsSnapshot,
  ProjectTreeNode,
} from "./project-details.types";

const projectTree: readonly ProjectTreeNode[] = [
  {
    key: "start-here",
    name: "00 · Start Here",
    kind: "folder",
    children: [
      { key: "overview", name: "Overview.md", kind: "markdown" },
      { key: "working-agreements", name: "Working Agreements.md", kind: "markdown" },
    ],
  },
  {
    key: "product",
    name: "01 · Product",
    kind: "folder",
    children: [
      { key: "roadmap", name: "Roadmap.md", kind: "markdown" },
      { key: "release-process", name: "Release Process.md", kind: "markdown" },
    ],
  },
  {
    key: "engineering",
    name: "02 · Engineering",
    kind: "folder",
    children: [
      { key: "architecture", name: "Architecture.md", kind: "markdown" },
      { key: "quality", name: "Quality Guide.md", kind: "markdown" },
    ],
  },
];

export const projectDetailsMockSnapshot: ProjectDetailsSnapshot = {
  projectKey: "core-engineering-handbook",
  title: "Core Engineering Handbook",
  notionRootUrl: "https://www.notion.so/acme/Core-Engineering-Handbook",
  localPath: "~/Documents/DocNest/core-engineering-handbook",
  activity: "syncing",
  condition: "normal",
  progress: {
    kind: "determinate",
    completed: 142,
    total: 210,
    stage: "Updating local documents",
  },
  latestRun: {
    outcome: "success",
    when: "Yesterday at 4:15 PM",
    counts: { successful: 208, skipped: 2, failed: 0 },
  },
  cancelable: true,
  tree: projectTree,
};

const projectVariants: Record<
  string,
  Pick<ProjectDetailsSnapshot, "projectKey" | "title" | "notionRootUrl" | "localPath"> &
    Partial<
      Pick<
        ProjectDetailsSnapshot,
        "activity" | "condition" | "progress" | "latestRun" | "cancelable"
      >
    >
> = {
  "core-engineering-handbook": {
    projectKey: "core-engineering-handbook",
    title: "Core Engineering Handbook",
    notionRootUrl: "https://www.notion.so/acme/Core-Engineering-Handbook",
    localPath: "~/Documents/DocNest/core-engineering-handbook",
  },
  "design-operations": {
    projectKey: "design-operations",
    title: "Design Operations",
    notionRootUrl: "https://www.notion.so/acme/Design-Operations",
    localPath: "~/Documents/DocNest/design-operations",
    activity: "idle",
    progress: undefined,
    cancelable: false,
    latestRun: {
      outcome: "success",
      when: "Today at 9:42 AM",
      counts: { successful: 96, skipped: 4, failed: 0 },
    },
  },
  "marketing-knowledge-base": {
    projectKey: "marketing-knowledge-base",
    title: "Marketing Knowledge Base",
    notionRootUrl: "https://www.notion.so/acme/Marketing-Knowledge-Base",
    localPath: "~/Documents/DocNest/marketing-knowledge-base",
    activity: "idle",
    progress: undefined,
    cancelable: false,
    latestRun: {
      outcome: "failed",
      when: "Monday at 2:30 PM",
      counts: { successful: 372, skipped: 6, failed: 12 },
      explanation: "Some pages could not be updated. Existing local files were retained.",
      retryAvailable: true,
    },
  },
};

export function createProjectDetailsMockService(projectKey: string): ProjectDetailsService {
  const variant = projectVariants[projectKey] ?? projectVariants["core-engineering-handbook"];

  return createMockFrontendService({
    initialSnapshot: {
      ...projectDetailsMockSnapshot,
      ...variant,
    },
  });
}

export const projectDetailsMockService = createProjectDetailsMockService(
  projectDetailsMockSnapshot.projectKey,
);

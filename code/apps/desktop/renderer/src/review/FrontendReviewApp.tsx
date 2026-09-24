import { useCallback, useMemo, useState } from "react";
import {
  ChangeStorageController,
  changeStorageMockSnapshot,
  createChangeStorageMockService,
  type ChangeStorageSnapshot,
} from "../features/change-storage";
import {
  ConflictResolutionController,
  conflictResolutionMockSnapshot,
  createConflictResolutionMockService,
  type ConflictResolutionSnapshot,
} from "../features/conflict-resolution";
import {
  createDetailedProgressMockService,
  detailedProgressMockSnapshot,
  DetailedProgressController,
  type DetailedProgressSnapshot,
} from "../features/detailed-progress";
import {
  createMenuBarMockService,
  MenuBarController,
  type MenuBarOperatingStatus,
} from "../features/menu-bar";
import {
  createQuitConfirmationMockService,
  quitConfirmationMockSnapshot,
  QuitConfirmationController,
  type QuitConfirmationSnapshot,
} from "../features/quit-confirmation";
import {
  createRemoveProjectMockService,
  removeProjectMockSnapshot,
  RemoveProjectController,
  type RemoveProjectSnapshot,
} from "../features/remove-project";
import {
  createUpdateApprovalMockService,
  updateApprovalMockSnapshot,
  UpdateApprovalController,
  type UpdateApprovalSnapshot,
} from "../features/update-approval";
import type { FrontendService } from "../services";
import "./frontend-review.css";

const surfaces = ["UI-05", "UI-06", "UI-07", "UI-08", "UI-09", "UI-10", "UI-11"] as const;
type ReviewSurfaceId = (typeof surfaces)[number];

const surfaceNames: Record<ReviewSurfaceId, string> = {
  "UI-05": "Detailed Progress",
  "UI-06": "Conflict Resolution",
  "UI-07": "Remove Project",
  "UI-08": "Change Storage",
  "UI-09": "Update Approval",
  "UI-10": "Explicit Quit Confirmation",
  "UI-11": "Menu Bar",
};

const stateOptions: Record<ReviewSurfaceId, readonly string[]> = {
  "UI-05": ["active", "queued", "discovery", "canceling", "success", "partial", "failed", "offline", "storageUnavailable"],
  "UI-06": ["unresolved", "keepingLocal", "replacing", "deferred", "replacementUnavailable"],
  "UI-07": ["confirm", "chooseFiles", "deleting", "keptFiles", "deletedManagedFiles", "failure"],
  "UI-08": ["choice", "moving", "creatingFresh", "moved", "createdFresh", "invalidDestination", "originalUnavailable", "failure"],
  "UI-09": ["awaitingDecision", "verifying", "waitingForSafePoint", "handedOff", "failure", "deferred"],
  "UI-10": ["awaitingChoice", "stopping", "continuing", "continued", "unableToStart"],
  "UI-11": ["connected", "syncing", "paused", "offline", "storageUnavailable", "disconnected", "unableToStart"],
};

function isReviewSurface(value: string): value is ReviewSurfaceId {
  return surfaces.includes(value as ReviewSurfaceId);
}

function stateFromUrl(surface: ReviewSurfaceId) {
  const requested = new URLSearchParams(window.location.search).get("state");
  return requested && stateOptions[surface].includes(requested)
    ? requested
    : stateOptions[surface][0];
}

function updateReviewUrl(surface: ReviewSurfaceId, state: string) {
  const url = new URL(window.location.href);
  url.searchParams.set("review", surface);
  url.searchParams.set("state", state);
  window.history.replaceState(null, "", url);
}

function observeService<TSnapshot, TIntent, TEvent>(
  service: FrontendService<TSnapshot, TIntent, TEvent>,
  onIntent: (intent: TIntent) => void,
): FrontendService<TSnapshot, TIntent, TEvent> {
  return {
    getSnapshot: () => service.getSnapshot(),
    subscribe: (listener) => service.subscribe(listener),
    async perform(intent) {
      onIntent(intent);
      await service.perform(intent);
    },
  };
}

function detailedProgressSnapshot(state: string): DetailedProgressSnapshot {
  if (state === "queued") return { ...detailedProgressMockSnapshot, activity: "queued", progress: undefined };
  if (state === "discovery") return { ...detailedProgressMockSnapshot, progress: { kind: "indeterminate" } };
  if (state === "canceling") return { ...detailedProgressMockSnapshot, activity: "canceling", cancelable: false };
  if (state === "offline" || state === "storageUnavailable") {
    return { ...detailedProgressMockSnapshot, condition: state, progress: { kind: "indeterminate" } };
  }
  if (state === "success" || state === "partial" || state === "failed") {
    return {
      ...detailedProgressMockSnapshot,
      activity: "idle",
      progress: undefined,
      cancelable: false,
      latestRun: {
        outcome: state === "partial" ? "partialSuccess" : state,
        when: "Today at 10:15 AM",
        counts: { successful: 208, skipped: 2, failed: state === "success" ? 0 : 1 },
        explanation: state === "success" ? undefined : "Existing local files were retained.",
        retryAvailable: state === "failed",
      },
    };
  }
  return detailedProgressMockSnapshot;
}

function conflictSnapshot(state: string): ConflictResolutionSnapshot {
  return { ...conflictResolutionMockSnapshot, phase: state as ConflictResolutionSnapshot["phase"] };
}

function removeSnapshot(state: string): RemoveProjectSnapshot {
  return { ...removeProjectMockSnapshot, phase: state as RemoveProjectSnapshot["phase"] };
}

function storageSnapshot(state: string): ChangeStorageSnapshot {
  return {
    ...changeStorageMockSnapshot,
    phase: state as ChangeStorageSnapshot["phase"],
    progress: state === "moving" ? { kind: "determinate", completed: 2, total: 5 } : undefined,
  };
}

function updateSnapshot(state: string): UpdateApprovalSnapshot {
  return { ...updateApprovalMockSnapshot, phase: state as UpdateApprovalSnapshot["phase"] };
}

function quitSnapshot(state: string): QuitConfirmationSnapshot {
  return { ...quitConfirmationMockSnapshot, phase: state as QuitConfirmationSnapshot["phase"] };
}

export function FrontendReviewApp({ initialSurface }: { initialSurface: string }) {
  const firstSurface = isReviewSurface(initialSurface) ? initialSurface : "UI-05";
  const [surface, setSurface] = useState<ReviewSurfaceId>(firstSurface);
  const [state, setState] = useState(() => stateFromUrl(firstSurface));
  const [lastAction, setLastAction] = useState("No action yet");

  const recordIntent = useCallback((intent: unknown) => {
    setLastAction(JSON.stringify(intent));
  }, []);
  const recordLocalAction = useCallback((action: string) => {
    setLastAction(action);
  }, []);

  const reviewSurface = useMemo(() => {
    if (surface === "UI-05") {
      const service = observeService(
        createDetailedProgressMockService(detailedProgressSnapshot(state)),
        recordIntent,
      );
      return <DetailedProgressController service={service} onClose={() => recordLocalAction("close")} />;
    }
    if (surface === "UI-06") {
      const service = observeService(
        createConflictResolutionMockService(conflictSnapshot(state)),
        recordIntent,
      );
      return <ConflictResolutionController service={service} />;
    }
    if (surface === "UI-07") {
      const service = observeService(createRemoveProjectMockService(removeSnapshot(state)), recordIntent);
      return <RemoveProjectController service={service} onCancel={() => recordLocalAction("cancel")} />;
    }
    if (surface === "UI-08") {
      const service = observeService(createChangeStorageMockService(storageSnapshot(state)), recordIntent);
      return <ChangeStorageController service={service} onCancel={() => recordLocalAction("cancel")} />;
    }
    if (surface === "UI-09") {
      const service = observeService(createUpdateApprovalMockService(updateSnapshot(state)), recordIntent);
      return <UpdateApprovalController service={service} />;
    }
    if (surface === "UI-10") {
      const service = observeService(createQuitConfirmationMockService(quitSnapshot(state)), recordIntent);
      return <QuitConfirmationController service={service} onCancel={() => recordLocalAction("cancel")} />;
    }
    const service = observeService(
      createMenuBarMockService({ status: state as MenuBarOperatingStatus }),
      recordIntent,
    );
    return <MenuBarController service={service} />;
  }, [recordIntent, recordLocalAction, state, surface]);

  const chooseSurface = (nextSurface: ReviewSurfaceId) => {
    const nextState = stateOptions[nextSurface][0];
    setSurface(nextSurface);
    setState(nextState);
    setLastAction("No action yet");
    updateReviewUrl(nextSurface, nextState);
  };

  const chooseState = (nextState: string) => {
    setState(nextState);
    setLastAction("No action yet");
    updateReviewUrl(surface, nextState);
  };

  return (
    <div className="dn-review-root" data-theme="dark">
      <aside className="dn-review-controls" aria-label="Development review controls">
        <strong>Development review</strong>
        <label>
          Surface
          <select value={surface} onChange={(event) => chooseSurface(event.target.value as ReviewSurfaceId)}>
            {surfaces.map((id) => <option key={id} value={id}>{id} · {surfaceNames[id]}</option>)}
          </select>
        </label>
        <label>
          State
          <select value={state} onChange={(event) => chooseState(event.target.value)}>
            {stateOptions[surface].map((option) => <option key={option}>{option}</option>)}
          </select>
        </label>
        <span className="dn-review-controls__action" aria-live="polite">Last action: {lastAction}</span>
      </aside>
      <div key={`${surface}:${state}`} className="dn-review-surface">{reviewSurface}</div>
    </div>
  );
}

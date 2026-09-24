import { useEffect, useState } from "react";
import { ProjectDetails } from "./ProjectDetails";
import type {
  ProjectDetailsService,
  ProjectDetailsSnapshot,
} from "./project-details.types";

export function ProjectDetailsController({
  onBack,
  service,
}: {
  onBack: () => void;
  service: ProjectDetailsService;
}) {
  const [snapshot, setSnapshot] = useState<ProjectDetailsSnapshot | null>(null);

  useEffect(() => {
    let mounted = true;
    const unsubscribe = service.subscribe((event) => {
      if (mounted && event.type === "snapshotChanged") {
        setSnapshot(event.snapshot);
      }
    });

    void service.getSnapshot().then((initialSnapshot) => {
      if (mounted) {
        setSnapshot(initialSnapshot);
      }
    });

    return () => {
      mounted = false;
      unsubscribe();
    };
  }, [service]);

  if (!snapshot) {
    return (
      <div className="dn-project-details-loading" data-theme="dark" role="status">
        Loading project…
      </div>
    );
  }

  return (
    <ProjectDetails
      snapshot={snapshot}
      onBack={onBack}
      onIntent={(intent) => void service.perform(intent)}
    />
  );
}

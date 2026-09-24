import { useEffect, useState } from "react";
import { Dashboard } from "./Dashboard";
import type { DashboardService, DashboardSnapshot } from "./dashboard.types";

export function DashboardController({
  onOpenProject,
  service,
}: {
  service: DashboardService;
  onOpenProject?: (projectKey: string) => void;
}) {
  const [snapshot, setSnapshot] = useState<DashboardSnapshot | null>(null);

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
      <div className="dn-dashboard-loading" data-theme="dark" role="status">
        Loading Dashboard…
      </div>
    );
  }

  const handleIntent = async (intent: Parameters<typeof service.perform>[0]) => {
    await service.perform(intent);
    if (intent.type === "openProject") {
      onOpenProject?.(intent.projectKey);
    }
  };

  return <Dashboard snapshot={snapshot} onIntent={(intent) => void handleIntent(intent)} />;
}

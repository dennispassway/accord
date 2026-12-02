import { useCallback, useState } from "react";
import {
  loadPriorityFirst,
  loadProjectPriorities,
  savePriorityFirst,
  saveProjectPriorities,
} from "./cockpitPrefs";
import { cyclePriority, type ProjectPriorities } from "./projectPriority";

export function useProjectPriorities() {
  const [priorities, setPriorities] = useState<ProjectPriorities>(
    loadProjectPriorities,
  );
  const [priorityFirst, setPriorityFirst] =
    useState<boolean>(loadPriorityFirst);

  const cycle = useCallback((repoId: string) => {
    setPriorities((prev) => {
      const next = cyclePriority(prev, repoId);
      saveProjectPriorities(next);
      return next;
    });
  }, []);

  const togglePriorityFirst = useCallback(() => {
    setPriorityFirst((on) => {
      savePriorityFirst(!on);
      return !on;
    });
  }, []);

  return {
    priorities,
    cyclePriority: cycle,
    priorityFirst,
    togglePriorityFirst,
  };
}

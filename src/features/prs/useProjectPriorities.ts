import { useCallback, useEffect, useState } from "react";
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

  useEffect(() => {
    try {
      saveProjectPriorities(priorities);
    } catch {
      // Bij volle storage blijft de keuze voor deze sessie bruikbaar.
    }
  }, [priorities]);

  useEffect(() => {
    try {
      savePriorityFirst(priorityFirst);
    } catch {
      // Een opslagfout mag de cockpit niet laten crashen.
    }
  }, [priorityFirst]);

  const cycle = useCallback((repoId: string) => {
    setPriorities((prev) => cyclePriority(prev, repoId));
  }, []);

  const togglePriorityFirst = useCallback(() => {
    setPriorityFirst((on) => !on);
  }, []);

  return {
    priorities,
    cyclePriority: cycle,
    priorityFirst,
    togglePriorityFirst,
  };
}

import { useCallback, useState } from "react";
import {
  loadPriorityFirst,
  loadProjectPriorities,
  savePriorityFirst,
  saveProjectPriorities,
} from "./cockpitPrefs";
import {
  nextPriority,
  type ProjectPriorities,
  priorityOf,
} from "./projectPriority";

/** Projectniveaus plus de toggle "Prioriteit gaat voor". Hoort bij de Cockpit,
 * want zowel de sidebar als de sortering lezen ze. */
export function useProjectPriorities() {
  const [priorities, setPriorities] = useState<ProjectPriorities>(
    loadProjectPriorities,
  );
  const [priorityFirst, setPriorityFirstState] =
    useState<boolean>(loadPriorityFirst);

  const cyclePriority = useCallback((repoId: string) => {
    setPriorities((prev) => {
      const next = { ...prev };
      const level = nextPriority(priorityOf(prev, repoId));
      // Normaal wordt niet opgeslagen: de sleutel verdwijnt.
      if (level === "normaal") delete next[repoId];
      else next[repoId] = level;
      saveProjectPriorities(next);
      return next;
    });
  }, []);

  const setPriorityFirst = useCallback((on: boolean) => {
    setPriorityFirstState(on);
    savePriorityFirst(on);
  }, []);

  return { priorities, cyclePriority, priorityFirst, setPriorityFirst };
}

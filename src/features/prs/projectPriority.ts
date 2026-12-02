export type ProjectPriority = "hoog" | "normaal" | "laag";

/** De sleutelvolgorde is de rangorde, hoog eerst (zoals TRIAGE_TITEL in
 * sort.ts); het record dwingt af dat een nieuw niveau een label krijgt. */
export const PRIORITY: Record<ProjectPriority, { label: string }> = {
  hoog: { label: "Hoog" },
  normaal: { label: "Normaal" },
  laag: { label: "Laag" },
};

export const PRIORITY_LEVELS = Object.keys(PRIORITY) as ProjectPriority[];

/** 0 voor hoog, oplopend. */
export function priorityRank(level: ProjectPriority): number {
  return PRIORITY_LEVELS.indexOf(level);
}

/** Opgeslagen afwijkingen van Normaal, per repoId. Normaal staat er nooit in:
 * terugzetten verwijdert de sleutel. */
export type ProjectPriorities = Partial<
  Record<string, Exclude<ProjectPriority, "normaal">>
>;

export function isProjectPriority(value: unknown): value is ProjectPriority {
  return typeof value === "string" && Object.keys(PRIORITY).includes(value);
}

function nextPriority(level: ProjectPriority): ProjectPriority {
  const next =
    PRIORITY_LEVELS[(priorityRank(level) + 1) % PRIORITY_LEVELS.length];
  return next ?? level;
}

export function priorityOf(
  map: ProjectPriorities,
  repoId: string,
): ProjectPriority {
  return map[repoId] ?? "normaal";
}

/** Zet repoId een niveau verder; Normaal haalt de sleutel weg. */
export function cyclePriority(
  map: ProjectPriorities,
  repoId: string,
): ProjectPriorities {
  const next = { ...map };
  const level = nextPriority(priorityOf(map, repoId));
  if (level === "normaal") delete next[repoId];
  else next[repoId] = level;
  return next;
}

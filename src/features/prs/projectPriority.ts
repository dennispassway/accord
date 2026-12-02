export type ProjectPriority = "hoog" | "normaal" | "laag";

/** Eén bron voor de niveaus: de lijst, de sorteervolgorde, de sidebarkoppen
 * en de labels komen hieruit. `filled` is het aantal gevulde balkjes. */
export const PRIORITY: Record<
  ProjectPriority,
  { order: 0 | 1 | 2; label: string; filled: 1 | 2 | 3 }
> = {
  hoog: { order: 0, label: "Hoog", filled: 3 },
  normaal: { order: 1, label: "Normaal", filled: 2 },
  laag: { order: 2, label: "Laag", filled: 1 },
};

/** Op volgorde van `order`, hoog eerst. */
export const PRIORITY_LEVELS = (
  Object.keys(PRIORITY) as ProjectPriority[]
).sort((a, b) => PRIORITY[a].order - PRIORITY[b].order);

/** Opgeslagen afwijkingen van Normaal, per repoId. Normaal staat er nooit in:
 * terugzetten verwijdert de sleutel. */
export type ProjectPriorities = Partial<
  Record<string, Exclude<ProjectPriority, "normaal">>
>;

export function isProjectPriority(value: unknown): value is ProjectPriority {
  return typeof value === "string" && Object.keys(PRIORITY).includes(value);
}

/** Hoog -> Normaal -> Laag -> Hoog, zoals de knop in de sidebar. */
export function nextPriority(level: ProjectPriority): ProjectPriority {
  const i = PRIORITY_LEVELS.indexOf(level);
  return PRIORITY_LEVELS[(i + 1) % PRIORITY_LEVELS.length] as ProjectPriority;
}

export function priorityOf(
  map: ProjectPriorities,
  repoId: string,
): ProjectPriority {
  return map[repoId] ?? "normaal";
}

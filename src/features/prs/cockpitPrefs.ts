import type { ColumnKey, ColumnWidths } from "./columnLayout";
import { clampColumn, DEFAULT_COLUMNS } from "./columnLayout";
import type { PanelWidths } from "./panelLayout";
import { DEFAULT_PANELS, PANEL_BOUNDS } from "./panelLayout";
import { isProjectPriority, type ProjectPriorities } from "./projectPriority";
import type { SortMode } from "./sort";

const SORT_MODE_KEY = "pr-cockpit.sortMode";
const DIFF_VIEW_KEY = "pr-cockpit.diffView";
const REPO_FILTER_KEY = "pr-cockpit.repoFilter";
const LEGACY_FAVORITES_KEY = "pr-cockpit.favorites";
const PRIORITY_KEY = "pr-cockpit.projectPriority";
const PRIORITY_FIRST_KEY = "pr-cockpit.priorityFirst";
const PANELS_KEY = "pr-cockpit.panels";
const COLUMNS_KEY = "pr-cockpit.columns";

/** Afgeleid van de defaults, niet los opgeschreven: een kolom die er later
 * bijkomt wordt anders stil overgeslagen bij het inlezen. */
const COLUMN_KEYS = Object.keys(DEFAULT_COLUMNS) as ColumnKey[];

const SORT_MODES: SortMode[] = [
  "triage",
  "bijgewerkt",
  "oudste",
  "omvang",
  "project",
];

/** Onthouden sorteermodus; ongeldige of ontbrekende waarde valt terug op
 * "triage" (patroon uit MergeSection.tsx's loadMethod). */
export function loadSortMode(): SortMode {
  const stored = localStorage.getItem(SORT_MODE_KEY);
  return (SORT_MODES as string[]).includes(stored ?? "")
    ? (stored as SortMode)
    : "triage";
}

export function saveSortMode(mode: SortMode): void {
  localStorage.setItem(SORT_MODE_KEY, mode);
}

export type DiffViewMode = "unified" | "split";

/** Het record dwingt volledigheid af; de lijst wordt eruit afgeleid. */
export const DIFF_VIEW_MODES: Record<DiffViewMode, true> = {
  unified: true,
  split: true,
};

/** Onthouden diff-weergave; ongeldig, leeg of ontbrekend valt terug op "unified". */
export function loadDiffView(): DiffViewMode {
  const stored = localStorage.getItem(DIFF_VIEW_KEY) ?? "";
  return Object.keys(DIFF_VIEW_MODES).includes(stored)
    ? (stored as DiffViewMode)
    : "unified";
}

export function saveDiffView(mode: DiffViewMode): void {
  localStorage.setItem(DIFF_VIEW_KEY, mode);
}

/** Onthouden repo-filter uit de sidebar; ontbrekende waarde valt terug op
 * "all" (het geldigheid-tegen-de-huidige-groepen-check gebeurt in Cockpit). */
export function loadRepoFilter(): string {
  return localStorage.getItem(REPO_FILTER_KEY) ?? "all";
}

export function saveRepoFilter(repoId: string): void {
  localStorage.setItem(REPO_FILTER_KEY, repoId);
}

function parseJson(stored: string): unknown {
  try {
    return JSON.parse(stored);
  } catch {
    return null;
  }
}

/** Per repo een afwijking van Normaal. Een onbekende waarde (ook "normaal" of
 * "toString") valt per repo weg; wat geen object is geeft {}. */
function parsePriorities(stored: string): ProjectPriorities {
  const parsed = parseJson(stored);
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {};
  }
  const out: ProjectPriorities = {};
  for (const [repoId, level] of Object.entries(parsed)) {
    if (isProjectPriority(level) && level !== "normaal") out[repoId] = level;
  }
  return out;
}

/** Oude favorieten worden Hoog. Eerst schrijven, dan pas de oude sleutel
 * weghalen, zodat een fout halverwege geen favorieten kost. Dit draait in de
 * render van Cockpit: een volle storage mag daar niet gooien, dus dan geldt
 * de migratie alleen voor deze sessie en blijft de oude sleutel staan. */
export function loadProjectPriorities(): ProjectPriorities {
  const stored = localStorage.getItem(PRIORITY_KEY);
  if (stored !== null) return parsePriorities(stored);
  const legacy = localStorage.getItem(LEGACY_FAVORITES_KEY);
  if (legacy === null) return {};
  const favorites = parseJson(legacy);
  const migrated: ProjectPriorities = {};
  if (Array.isArray(favorites)) {
    for (const id of favorites) {
      if (typeof id === "string") migrated[id] = "hoog";
    }
  }
  try {
    saveProjectPriorities(migrated);
    localStorage.removeItem(LEGACY_FAVORITES_KEY);
  } catch {
    // Volgende start probeert het opnieuw.
  }
  return migrated;
}

export function saveProjectPriorities(priorities: ProjectPriorities): void {
  localStorage.setItem(PRIORITY_KEY, JSON.stringify(priorities));
}

/** "Prioriteit gaat voor" staat standaard aan; alleen "false" zet hem uit. */
export function loadPriorityFirst(): boolean {
  return localStorage.getItem(PRIORITY_FIRST_KEY) !== "false";
}

export function savePriorityFirst(on: boolean): void {
  localStorage.setItem(PRIORITY_FIRST_KEY, String(on));
}

/** Versleepte breedtes van de twee zijpanelen. Alles wat geen paar getallen
 * is valt terug op de defaults; een waarde buiten de grenzen wordt
 * teruggetrokken, zodat een oude of met de hand aangepaste opslag de lijst
 * nooit wegdrukt. De vensterbreedte telt hier niet mee: die kent alleen de
 * Cockpit, die er clampPanels overheen haalt. */
export function loadPanels(): PanelWidths {
  const stored = localStorage.getItem(PANELS_KEY);
  if (stored === null) return DEFAULT_PANELS;
  try {
    const parsed: unknown = JSON.parse(stored);
    if (parsed === null || typeof parsed !== "object") return DEFAULT_PANELS;
    const { sidebar, detail } = parsed as Record<string, unknown>;
    if (!Number.isFinite(sidebar) || !Number.isFinite(detail)) {
      return DEFAULT_PANELS;
    }
    return {
      sidebar: withinBounds("sidebar", sidebar as number),
      detail: withinBounds("detail", detail as number),
    };
  } catch {
    return DEFAULT_PANELS;
  }
}

export function savePanels(panels: PanelWidths): void {
  localStorage.setItem(PANELS_KEY, JSON.stringify(panels));
}

function withinBounds(panel: keyof PanelWidths, value: number): number {
  const bounds = PANEL_BOUNDS[panel];
  return Math.max(bounds.min, Math.min(value, bounds.max));
}

/** Versleepte kolombreedtes van de lijst. Elke kolom valt los terug op zijn
 * default, zodat één rare waarde niet de hele indeling weggooit; het passend
 * maken op de echte lijstbreedte gebeurt in effectiveColumns. */
export function loadColumns(): ColumnWidths {
  const stored = localStorage.getItem(COLUMNS_KEY);
  if (stored === null) return DEFAULT_COLUMNS;
  try {
    const parsed: unknown = JSON.parse(stored);
    if (parsed === null || typeof parsed !== "object") return DEFAULT_COLUMNS;
    const values = parsed as Record<string, unknown>;
    const columns = { ...DEFAULT_COLUMNS };
    for (const key of COLUMN_KEYS) {
      const value = values[key];
      if (typeof value === "number") columns[key] = clampColumn(key, value);
    }
    return columns;
  } catch {
    return DEFAULT_COLUMNS;
  }
}

export function saveColumns(columns: ColumnWidths): void {
  localStorage.setItem(COLUMNS_KEY, JSON.stringify(columns));
}

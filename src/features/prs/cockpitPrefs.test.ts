import { beforeEach, describe, expect, it } from "vitest";
import {
  DIFF_VIEW_MODES,
  type DiffViewMode,
  loadColumns,
  loadDiffView,
  loadPanels,
  loadPriorityFirst,
  loadProjectPriorities,
  loadRepoFilter,
  loadSortMode,
  saveColumns,
  saveDiffView,
  savePanels,
  savePriorityFirst,
  saveProjectPriorities,
  saveRepoFilter,
  saveSortMode,
} from "./cockpitPrefs";
import { COLUMN_BOUNDS, DEFAULT_COLUMNS } from "./columnLayout";
import { DEFAULT_PANELS, PANEL_BOUNDS } from "./panelLayout";
import {
  PRIORITY,
  type ProjectPriorities,
  type ProjectPriority,
  priorityOf,
} from "./projectPriority";

/** vitest draait in een node-omgeving zonder DOM: cockpitPrefs.ts gebruikt
 * localStorage direct, dus hier een minimale in-memory mock (patroon uit
 * src/lib/settings.test.ts). */
class MemoryStorage implements Storage {
  private store = new Map<string, string>();
  get length() {
    return this.store.size;
  }
  clear() {
    this.store.clear();
  }
  getItem(key: string) {
    return this.store.get(key) ?? null;
  }
  key(index: number) {
    return [...this.store.keys()][index] ?? null;
  }
  removeItem(key: string) {
    this.store.delete(key);
  }
  setItem(key: string, value: string) {
    this.store.set(key, value);
  }
}

beforeEach(() => {
  Object.defineProperty(globalThis, "localStorage", {
    value: new MemoryStorage(),
    configurable: true,
  });
});

describe("loadSortMode", () => {
  it("geeft een geldige opgeslagen sortmode terug", () => {
    localStorage.setItem("pr-cockpit.sortMode", "omvang");
    expect(loadSortMode()).toBe("omvang");
  });

  it("valt terug op triage bij een onbekende waarde", () => {
    localStorage.setItem("pr-cockpit.sortMode", "onzin");
    expect(loadSortMode()).toBe("triage");
  });

  it("valt terug op triage bij lege storage", () => {
    expect(loadSortMode()).toBe("triage");
  });
});

describe("loadDiffView", () => {
  it("leest elk lid van het record terug", () => {
    for (const mode of Object.keys(DIFF_VIEW_MODES) as DiffViewMode[]) {
      saveDiffView(mode);
      expect(loadDiffView()).toBe(mode);
    }
  });

  it("valt terug op unified bij een onbekende waarde", () => {
    localStorage.setItem("pr-cockpit.diffView", "onzin");
    expect(loadDiffView()).toBe("unified");
  });

  it("valt terug op unified bij een lege string", () => {
    localStorage.setItem("pr-cockpit.diffView", "");
    expect(loadDiffView()).toBe("unified");
  });

  it("valt terug op unified bij lege storage", () => {
    expect(loadDiffView()).toBe("unified");
  });
});

describe("loadRepoFilter", () => {
  it("geeft de opgeslagen repo-filter terug", () => {
    localStorage.setItem("pr-cockpit.repoFilter", "acme/website");
    expect(loadRepoFilter()).toBe("acme/website");
  });

  it("geeft 'all' terug bij lege storage", () => {
    expect(loadRepoFilter()).toBe("all");
  });
});

describe("loadProjectPriorities", () => {
  it("leest elk niveau uit het record terug, Normaal als afwezige sleutel", () => {
    const levels = Object.keys(PRIORITY) as ProjectPriority[];
    const stored: ProjectPriorities = {};
    for (const level of levels) {
      if (level !== "normaal") stored[`acme/${level}`] = level;
    }
    saveProjectPriorities(stored);
    const loaded = loadProjectPriorities();
    for (const level of levels) {
      expect(priorityOf(loaded, `acme/${level}`)).toBe(level);
    }
    expect(Object.values(loaded)).not.toContain("normaal");
  });

  it("geeft een leeg record bij lege storage", () => {
    expect(loadProjectPriorities()).toEqual({});
  });

  it("geeft een leeg record bij corrupte JSON", () => {
    localStorage.setItem("pr-cockpit.projectPriority", "{niet json");
    expect(loadProjectPriorities()).toEqual({});
  });

  it("geeft een leeg record bij een array", () => {
    localStorage.setItem("pr-cockpit.projectPriority", '["hoog"]');
    expect(loadProjectPriorities()).toEqual({});
  });

  it("laat per repo een onbekende waarde vallen en houdt de rest", () => {
    localStorage.setItem(
      "pr-cockpit.projectPriority",
      JSON.stringify({
        "acme/api": "hoog",
        "acme/onzin": "dringend",
        "acme/proto": "toString",
        "acme/normaal": "normaal",
        "acme/getal": 1,
        "acme/web": "laag",
      }),
    );
    expect(loadProjectPriorities()).toEqual({
      "acme/api": "hoog",
      "acme/web": "laag",
    });
  });

  it("zet oude favorieten op Hoog en ruimt de oude sleutel op", () => {
    localStorage.setItem(
      "pr-cockpit.favorites",
      JSON.stringify(["acme/api", "acme/website"]),
    );
    const expected = { "acme/api": "hoog", "acme/website": "hoog" };
    expect(loadProjectPriorities()).toEqual(expected);
    expect(localStorage.getItem("pr-cockpit.favorites")).toBeNull();
    expect(
      JSON.parse(localStorage.getItem("pr-cockpit.projectPriority") ?? ""),
    ).toEqual(expected);
  });

  it("een bestaande nieuwe sleutel gaat voor op oude favorieten", () => {
    localStorage.setItem(
      "pr-cockpit.projectPriority",
      JSON.stringify({ "acme/api": "laag" }),
    );
    localStorage.setItem("pr-cockpit.favorites", JSON.stringify(["acme/api"]));
    expect(loadProjectPriorities()).toEqual({ "acme/api": "laag" });
  });

  it("een volle storage bij de migratie gooit niet en houdt de oude sleutel", () => {
    localStorage.setItem("pr-cockpit.favorites", JSON.stringify(["acme/api"]));
    localStorage.setItem = () => {
      throw new DOMException("vol", "QuotaExceededError");
    };
    expect(loadProjectPriorities()).toEqual({ "acme/api": "hoog" });
    expect(localStorage.getItem("pr-cockpit.favorites")).not.toBeNull();
  });

  it("kapotte oude favorieten tellen als geen favorieten en verdwijnen", () => {
    localStorage.setItem("pr-cockpit.favorites", "{niet json");
    expect(loadProjectPriorities()).toEqual({});
    expect(localStorage.getItem("pr-cockpit.favorites")).toBeNull();
  });
});

describe("loadPriorityFirst", () => {
  it("staat standaard aan", () => {
    expect(loadPriorityFirst()).toBe(true);
  });

  it("onthoudt uit en weer aan", () => {
    savePriorityFirst(false);
    expect(loadPriorityFirst()).toBe(false);
    savePriorityFirst(true);
    expect(loadPriorityFirst()).toBe(true);
  });

  it("alleen de waarde false zet hem uit", () => {
    localStorage.setItem("pr-cockpit.priorityFirst", "onzin");
    expect(loadPriorityFirst()).toBe(true);
  });
});

describe("loadPanels", () => {
  it("geeft de opgeslagen breedtes terug", () => {
    localStorage.setItem(
      "pr-cockpit.panels",
      JSON.stringify({ sidebar: 240, detail: 400 }),
    );
    expect(loadPanels()).toEqual({ sidebar: 240, detail: 400 });
  });

  it("geeft de defaults bij lege storage", () => {
    expect(loadPanels()).toEqual(DEFAULT_PANELS);
  });

  it("geeft de defaults bij corrupte JSON", () => {
    localStorage.setItem("pr-cockpit.panels", "{niet json");
    expect(loadPanels()).toEqual(DEFAULT_PANELS);
  });

  it("geeft de defaults als een veld ontbreekt of geen getal is", () => {
    localStorage.setItem(
      "pr-cockpit.panels",
      JSON.stringify({ sidebar: "240" }),
    );
    expect(loadPanels()).toEqual(DEFAULT_PANELS);
  });

  it("trekt een opgeslagen waarde buiten de grenzen terug", () => {
    localStorage.setItem(
      "pr-cockpit.panels",
      JSON.stringify({ sidebar: 4000, detail: 10 }),
    );
    expect(loadPanels()).toEqual({
      sidebar: PANEL_BOUNDS.sidebar.max,
      detail: PANEL_BOUNDS.detail.min,
    });
  });
});

describe("loadColumns", () => {
  it("geeft de opgeslagen breedtes terug", () => {
    localStorage.setItem(
      "pr-cockpit.columns",
      JSON.stringify({ ...DEFAULT_COLUMNS, project: 150 }),
    );
    expect(loadColumns().project).toBe(150);
  });

  it("geeft de defaults bij lege storage", () => {
    expect(loadColumns()).toEqual(DEFAULT_COLUMNS);
  });

  it("geeft de defaults bij corrupte JSON", () => {
    localStorage.setItem("pr-cockpit.columns", "{niet json");
    expect(loadColumns()).toEqual(DEFAULT_COLUMNS);
  });

  it("vult een ontbrekende kolom aan met zijn default", () => {
    localStorage.setItem("pr-cockpit.columns", JSON.stringify({ nr: 60 }));
    expect(loadColumns()).toEqual({ ...DEFAULT_COLUMNS, nr: 60 });
  });

  it("trekt een kolom buiten zijn grenzen terug", () => {
    localStorage.setItem(
      "pr-cockpit.columns",
      JSON.stringify({ status: 4000 }),
    );
    expect(loadColumns().status).toBe(COLUMN_BOUNDS.status.max);
  });

  it("negeert een veld dat geen getal is", () => {
    localStorage.setItem("pr-cockpit.columns", JSON.stringify({ wie: "44" }));
    expect(loadColumns().wie).toBe(DEFAULT_COLUMNS.wie);
  });

  it("leest elke kolom uit DEFAULT_COLUMNS terug, ook een nieuwe", () => {
    // Vangt de kolom die wel in ColumnWidths staat maar niet in de lijst die
    // loadColumns afloopt: die valt stil terug op zijn default en de
    // versleepte breedte is na een herstart weg.
    const versleept = Object.fromEntries(
      Object.entries(DEFAULT_COLUMNS).map(([key, breedte]) => [
        key,
        breedte + 2,
      ]),
    );
    localStorage.setItem("pr-cockpit.columns", JSON.stringify(versleept));
    expect(loadColumns()).toEqual(versleept);
  });
});

describe("saveSortMode/saveRepoFilter", () => {
  it("schrijft de sortmode weg zodat loadSortMode 'm teruggeeft", () => {
    saveSortMode("project");
    expect(loadSortMode()).toBe("project");
  });

  it("schrijft de repo-filter weg zodat loadRepoFilter 'm teruggeeft", () => {
    saveRepoFilter("acme/api");
    expect(loadRepoFilter()).toBe("acme/api");
  });

  it("schrijft paneelbreedtes weg zodat loadPanels ze teruggeeft", () => {
    savePanels({ sidebar: 260, detail: 300 });
    expect(loadPanels()).toEqual({ sidebar: 260, detail: 300 });
  });

  it("schrijft kolombreedtes weg zodat loadColumns ze teruggeeft", () => {
    const columns = { ...DEFAULT_COLUMNS, tijd: 70 };
    saveColumns(columns);
    expect(loadColumns()).toEqual(columns);
  });
});

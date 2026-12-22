import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PullRequest } from "../../lib/github/domain";
import type { PrStackInfo } from "../../lib/github/stacks";
import { computeStackInfo } from "../../lib/github/stacks";
import { keyOfPr } from "./PrList";

/** Matcht op titel, repo-naam en nummer (case-insensitive, ook "#123"). */
export function matchesSearch(pr: PullRequest, query: string): boolean {
  const q = query.trim().toLowerCase().replace(/^#/, "");
  if (q === "") return true;
  return (
    pr.title.toLowerCase().includes(q) ||
    pr.repoId.toLowerCase().includes(q) ||
    String(pr.number).includes(q)
  );
}

export interface SelectionState {
  keys: Set<string>;
  anchorKey: string | null;
  focusKey: string | null;
}

/**
 * Finder-semantiek voor multi-select: gewone klik vervangt de selectie,
 * cmd toggelt een enkele rij, shift selecteert het bereik vanaf de anchor
 * (en vervangt daarmee de huidige set). meta+shift telt als shift.
 */
export function applySelection(
  orderedKeys: string[],
  state: SelectionState,
  targetKey: string,
  mods: { meta: boolean; shift: boolean },
): SelectionState {
  if (mods.shift) {
    const anchorIndex =
      state.anchorKey != null ? orderedKeys.indexOf(state.anchorKey) : -1;
    const targetIndex = orderedKeys.indexOf(targetKey);
    if (anchorIndex < 0 || targetIndex < 0) {
      return {
        keys: new Set([targetKey]),
        anchorKey: targetKey,
        focusKey: targetKey,
      };
    }
    const [start, end] =
      anchorIndex <= targetIndex
        ? [anchorIndex, targetIndex]
        : [targetIndex, anchorIndex];
    const range = orderedKeys.slice(start, end + 1);
    return {
      keys: new Set(range),
      anchorKey: state.anchorKey,
      focusKey: targetKey,
    };
  }

  if (mods.meta) {
    const keys = new Set(state.keys);
    if (keys.has(targetKey)) {
      keys.delete(targetKey);
      const remaining = orderedKeys.filter((key) => keys.has(key));
      const focusKey =
        remaining.length > 0
          ? (remaining[remaining.length - 1] as string)
          : null;
      return { keys, anchorKey: state.anchorKey, focusKey };
    }
    keys.add(targetKey);
    return { keys, anchorKey: targetKey, focusKey: targetKey };
  }

  return {
    keys: new Set([targetKey]),
    anchorKey: targetKey,
    focusKey: targetKey,
  };
}

/** Eerste nog zichtbare key vanaf `fromKey` in de richting `delta`. */
export function stepKey(
  order: readonly string[],
  fromKey: string,
  delta: 1 | -1,
  visible: ReadonlySet<string>,
): string | null {
  const from = order.indexOf(fromKey);
  if (from < 0) return null;
  for (let i = from + delta; i >= 0 && i < order.length; i += delta) {
    const key = order[i];
    if (key != null && visible.has(key)) return key;
  }
  return null;
}

/** Wie de selectie overneemt als `goneKey` verdwijnt (gemerged, gesnoozed):
 * de volgende rij, en aan het eind de vorige. */
export function neighbourKey(
  order: readonly string[],
  goneKey: string,
  visible: ReadonlySet<string>,
): string | null {
  return (
    stepKey(order, goneKey, 1, visible) ?? stepKey(order, goneKey, -1, visible)
  );
}

/**
 * De hele stapel waar `pr` in zit, root-first en per tak diep-eerst (dus de
 * mergevolgorde). Bevat ook de PR's ná `pr`, zodat het detailpaneel de stapel
 * toont bij elke PR erin, ook bij de eerste.
 */
export function buildStackChain(
  pr: PullRequest,
  stackInfo: PrStackInfo | undefined,
  prs: PullRequest[],
): PullRequest[] {
  const sameRepo = prs.filter((other) => other.repoId === pr.repoId);
  const ancestors = (stackInfo?.blockedByPrNumbers ?? [])
    .map((number) => sameRepo.find((other) => other.number === number))
    .filter((other): other is PullRequest => other != null);
  const root = ancestors[0] ?? pr;

  const chain: PullRequest[] = [];
  const seen = new Set<string>();
  const walk = (current: PullRequest) => {
    if (seen.has(current.headRef)) return;
    seen.add(current.headRef);
    chain.push(current);
    for (const child of sameRepo) {
      if (child.baseRef === current.headRef) walk(child);
    }
  };
  walk(root);
  return chain;
}

/**
 * Filtert de zichtbare PR's op de zoekopdracht, houdt een geldige (multi-)
 * selectie bij en berekent de stack-chain voor het detailpaneel. Verdwijnt de
 * geselecteerde PR, dan schuift de selectie door naar zijn buur; na een ander
 * filter (`scope`) begint ze bovenaan.
 */
export function usePrSelection(
  prs: PullRequest[],
  visiblePrs: PullRequest[],
  search: string,
  /** Alles wat bepaalt wélke PR's in de lijst mogen staan (zoekterm, repo,
   * persoon): een buur uit een andere scope zegt niets. */
  scope: string,
  /** De selectie verschoof vanzelf omdat haar PR uit de lijst verdween. */
  onAutoSelect: (key: string) => void,
) {
  const [selection, setSelection] = useState<SelectionState>({
    keys: new Set(),
    anchorKey: null,
    focusKey: null,
  });

  const filteredPrs = useMemo(
    () => visiblePrs.filter((pr) => matchesSearch(pr, search)),
    [visiblePrs, search],
  );
  const orderedKeys = useMemo(() => filteredPrs.map(keyOfPr), [filteredPrs]);
  const stackInfoByKey = useMemo(() => {
    const infos = computeStackInfo(prs);
    return new Map(
      infos.map((info) => [`${info.repoId}#${info.number}`, info]),
    );
  }, [prs]);

  const selectedIndex = filteredPrs.findIndex(
    (pr) => keyOfPr(pr) === selection.focusKey,
  );
  const selectedPr =
    selectedIndex >= 0 ? filteredPrs[selectedIndex] : undefined;

  /** De volgorde waarin de selectie voor het laatst geldig was. */
  const lastOrderRef = useRef<{ scope: string; keys: string[] } | null>(null);
  /** De volgorde van vlak vóór een eigen actie op `key`, zie holdPlace. */
  const heldRef = useRef<{ key: string; keys: string[] } | null>(null);
  const orderedKeysRef = useRef(orderedKeys);
  orderedKeysRef.current = orderedKeys;

  useEffect(() => {
    if (selectedIndex >= 0) {
      lastOrderRef.current = { scope, keys: orderedKeys };
      return;
    }
    const gone = selection.focusKey;
    const last = lastOrderRef.current;
    const held = heldRef.current;
    const visible = new Set(orderedKeys);
    let key: string | null = null;
    if (gone != null && last?.scope === scope) {
      // Eerst de onthouden plek: na A en dan M ga je verder waar je was.
      if (held?.key === gone) key = neighbourKey(held.keys, gone, visible);
      key ??= neighbourKey(last.keys, gone, visible);
    }
    key ??= orderedKeys[0] ?? null;
    if (key == null) return;
    setSelection({ keys: new Set([key]), anchorKey: key, focusKey: key });
    // Niet bij de eerste selectie, wel als een cmd-klik de laatste rij uitzette.
    if (last != null) onAutoSelect(key);
  }, [selectedIndex, orderedKeys, scope, selection.focusKey, onAutoSelect]);

  // Snoei keys uit de multi-selectie die niet meer zichtbaar zijn.
  useEffect(() => {
    setSelection((current) => {
      const validKeys = new Set(orderedKeys);
      const pruned = new Set(
        [...current.keys].filter((key) => validKeys.has(key)),
      );
      if (pruned.size === current.keys.size) return current;
      return { ...current, keys: pruned };
    });
  }, [orderedKeys]);

  const stackInfo = selectedPr
    ? stackInfoByKey.get(keyOfPr(selectedPr))
    : undefined;
  const stackChain = useMemo(
    () => (selectedPr ? buildStackChain(selectedPr, stackInfo, prs) : []),
    [selectedPr, stackInfo, prs],
  );

  function setSelectedKey(key: string) {
    heldRef.current = null;
    setSelection({ keys: new Set([key]), anchorKey: key, focusKey: key });
  }

  function select(key: string, mods: { meta: boolean; shift: boolean }) {
    heldRef.current = null;
    setSelection((current) => applySelection(orderedKeys, current, key, mods));
  }

  function clearMultiSelection() {
    setSelection((current) => {
      const focus = current.focusKey;
      if (focus == null)
        return { keys: new Set(), anchorKey: null, focusKey: null };
      return { keys: new Set([focus]), anchorKey: focus, focusKey: focus };
    });
  }

  /** Onthoudt de plek van `key` vlak voor een eigen actie die hem naar een
   * andere sectie verhuist (goedkeuren, een review starten). De selectie blijft
   * op de PR, zodat M na A dezelfde PR merget, maar de volgende stap gaat
   * verder in de rij waar je mee bezig was. */
  const holdPlace = useCallback((key: string) => {
    if (heldRef.current?.key === key) return;
    heldRef.current = { key, keys: orderedKeysRef.current };
  }, []);

  function adjacentKey(delta: 1 | -1): string | null {
    const focus = selection.focusKey;
    if (focus == null) return orderedKeys[0] ?? null;
    const visible = new Set(orderedKeys);
    const held = heldRef.current;
    return (
      (held?.key === focus
        ? stepKey(held.keys, focus, delta, visible)
        : null) ?? stepKey(orderedKeys, focus, delta, visible)
    );
  }

  /** Pijltjes: verplaats de focus; met shift breidt het bereik vanaf de anchor uit. */
  function moveSelection(delta: 1 | -1, extend = false) {
    const focus = selection.focusKey;
    // Een bereik loopt over de rijen zoals ze nu staan, niet via holdPlace.
    const next =
      (extend && focus != null
        ? stepKey(orderedKeys, focus, delta, new Set(orderedKeys))
        : adjacentKey(delta)) ?? focus;
    if (next != null) select(next, { meta: false, shift: extend });
  }

  /** cmd+A: selecteer alle zichtbare PR's; focus en anchor blijven staan. */
  function selectAll() {
    if (orderedKeys.length === 0) return;
    setSelection((current) => ({
      keys: new Set(orderedKeys),
      anchorKey: current.anchorKey ?? (orderedKeys[0] as string),
      focusKey: current.focusKey ?? (orderedKeys[0] as string),
    }));
  }

  return {
    filteredPrs,
    selectedKey: selection.focusKey,
    selectedKeys: selection.keys,
    setSelectedKey,
    select,
    clearMultiSelection,
    selectAll,
    selectedPr,
    stackInfo,
    stackInfoByKey,
    stackChain,
    moveSelection,
    adjacentKey,
    holdPlace,
  };
}

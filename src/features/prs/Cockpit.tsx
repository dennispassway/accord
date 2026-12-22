import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import type { CSSProperties } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  branchesToResolve,
  planStackRebase,
  rebaseStackBranch,
  resolveBranchShas,
} from "../../lib/github/autoRebase";
import type { PullRequest, RepoId } from "../../lib/github/domain";
import type { MergeMethod } from "../../lib/github/merge";
import { assertCanMerge, mergeReasons } from "../../lib/github/merge";
import { groupByRepo } from "../../lib/github/organize";
import type { ReviewEvent } from "../../lib/github/review";
import { computeStackInfo } from "../../lib/github/stacks";
import { decideNotification } from "../../lib/notifications";
import {
  listenForNotificationClicks,
  logSuppressedNotification,
  sendAppNotification,
} from "../../lib/notify";
import { mod, modKey } from "../../lib/platform";
import { useSettings } from "../../lib/settings";
import { useWindowFocused } from "../../lib/windowFocus";
import { AgentLogPanel } from "../agents/AgentLogPanel";
import type { AgentMode, ReviewAgent } from "../agents/crossReview";
import {
  availableFixer,
  preferredReviewer,
  shouldDistillAfterMerge,
} from "../agents/crossReview";
import { detachedRuns } from "../agents/detachedRuns";
import { prKeyOf, useAgentRuns } from "../agents/useAgentRuns";
import { SettingsSheet } from "../settings/SettingsSheet";
import { UpdateBanner } from "../update/UpdateBanner";
import { errorMessage, manualCheckMessage } from "../update/updateState";
import { useUpdate } from "../update/useUpdate";
import "./contextmenu.css";
import { MODE_LABEL } from "./agentModes";
import {
  loadRepoFilter,
  loadSortMode,
  saveRepoFilter,
  saveSortMode,
} from "./cockpitPrefs";
import { DetailPanel } from "./DetailPanel";
import { formatRelative, formatSnoozeUntil } from "./format";
import { AlertIcon, CloseIcon } from "./icons";
import { isTypingTarget, listKeyToMove } from "./listKeyToMove";
import { loadMethod } from "./MergeSection";
import { isAnyMenuOverlayOpen } from "./menuOverlay";
import { PrContextMenu } from "./PrContextMenu";
import { type InspectorSection, PrInspector } from "./PrInspector";
import { keyOfPr, PrList } from "./PrList";
import { PANEL_BOUNDS } from "./panelLayout";
import { priorityOf } from "./projectPriority";
import { ResizeHandle } from "./ResizeHandle";
import { prStatus } from "./rank";
import { refreshIntervalMs } from "./refreshPolicy";
import { RiskProvider, useRiskApi } from "./riskContext";
import { ShortcutHelp } from "./ShortcutHelp";
import { Sidebar } from "./Sidebar";
import type { StackRebaseStatus } from "./StackRail";
import {
  isSnoozed,
  loadSnoozes,
  pruneSnoozes,
  revertSnooze,
  type SnoozeStore,
  saveSnoozes,
  tomorrowAt9,
} from "./snooze";
import type { SortCtx, SortMode } from "./sort";
import { buildSections } from "./sort";
import { Toast, useToast } from "./Toast";
import { Toolbar } from "./Toolbar";
import { hasUnsentText } from "./unsentText";
import { usePanelWidths } from "./usePanelWidths";
import { usePersonFilter } from "./usePersonFilter";
import { useProjectPriorities } from "./useProjectPriorities";
import { matchesSearch, usePrSelection } from "./usePrSelection";
import {
  applyReviewOutcome,
  shouldRefreshOnVisible,
  usePrs,
  withReviewed,
} from "./usePrs";
import { useTraySync } from "./useTraySync";
import { visibleSectionsFor } from "./visibleSections";

const MERGE_METHOD_LABEL: Record<MergeMethod, string> = {
  SQUASH: "squash",
  MERGE: "merge commit",
};

type ToolbarMenu = "sort" | "person" | null;

const SORT_MODES_BY_DIGIT: Record<string, SortMode> = {
  "1": "triage",
  "2": "bijgewerkt",
  "3": "oudste",
  "4": "omvang",
  "5": "project",
};

const SORT_LABELS: Record<SortMode, string> = {
  triage: "Triage",
  bijgewerkt: "Bijgewerkt",
  oudste: "Aangemaakt",
  omvang: "Omvang",
  project: "Project",
};

/** Zolang na een automatische selectiewissel negeren M, A en de mergeknop een
 * tweede druk: die was nog voor de vorige PR bedoeld. */
const SETTLE_MS = 1000;

const REVIEW_TOAST: Record<ReviewEvent, (n: PullRequest["number"]) => string> =
  {
    APPROVE: (n) => `#${n} goedgekeurd`,
    REQUEST_CHANGES: (n) => `Changes gevraagd op #${n}`,
    COMMENT: (n) => `Reactie geplaatst op #${n}`,
  };

/**
 * B5: met welk menu dan ook open (settings-sheet, sortmenu, contextmenu, of
 * het merge-methode-/agent-modusmenu via de DOM-overlay-check) mogen
 * M/R/pijltjes/Enter niets doen.
 */
export function computeShortcutsEnabled(state: {
  settingsOpen: boolean;
  toolbarMenuOpen: boolean;
  contextMenuOpen: boolean;
  menuOverlayOpen: boolean;
  inspectorOpen: boolean;
}): boolean {
  return (
    !state.settingsOpen &&
    !state.toolbarMenuOpen &&
    !state.contextMenuOpen &&
    !state.menuOverlayOpen &&
    !state.inspectorOpen
  );
}

/** Reden-teksten voor de R-shortcut, gelijk aan de `disabledReason`-teksten
 * in DetailPanel.tsx (dat bestand valt buiten deze slice om aan te passen). */
function agentStartBlockedReason(
  agent: string,
  hasCli: boolean,
  repoPath: string | undefined,
): string | null {
  if (!hasCli) return `de ${agent}-CLI is niet gevonden op deze machine`;
  if (repoPath == null || repoPath === "")
    return "koppel eerst de lokale map van dit project";
  return null;
}

interface CockpitProps {
  login: string;
  onAuthError: () => void;
  onLogout: () => void;
}

export function Cockpit({ login, onAuthError, onLogout }: CockpitProps) {
  const { toasts, showToast, dismissToast } = useToast();
  const { settings, update: updateSettings } = useSettings();
  const risk = useRiskApi(settings.riskPatterns);
  const windowFocused = useWindowFocused();
  // SHOULD-fix: de decideNotification-check bij een merge draait pas ná de
  // merge-call, dus ruim na de render waarop de knop geklikt
  // werd; een direct gesloten `{ enabled: settings.notifications,
  // windowFocused }` blijft dan vastzitten op de waarden van dat
  // klik-moment. Eén ref die elke render bijwerkt en die alle drie de
  // triggers (run, CI, merge) uitlezen, geeft altijd de actuele waarden.
  const notifyContextRef = useRef({
    enabled: settings.notifications,
    windowFocused,
  });
  notifyContextRef.current = {
    enabled: settings.notifications,
    windowFocused,
  };
  const {
    state,
    refresh,
    mergePr,
    submitReview,
    submitThread,
    clearRefreshError,
    refreshing,
  } = usePrs(onAuthError, (flippedPrs) => {
    // U: CI-omslag naar rood op een eigen PR, gedetecteerd bij deze refresh
    // (usePrs' snapshotvergelijking); alleen zichtbaar als het venster niet
    // gefocust is (zie decideNotification), anders ziet de gebruiker het al
    // in de lijst zelf.
    for (const pr of flippedPrs) {
      const payload = decideNotification(
        {
          type: "ciFlippedRed",
          prKey: keyOfPr(pr),
          prNumber: pr.number,
          repoName: pr.repoId,
        },
        notifyContextRef.current,
      );
      if (payload != null) void sendAppNotification(payload);
      else logSuppressedNotification(notifyContextRef.current);
    }
  });
  const update = useUpdate(settings.review.refreshMinutes);
  const { checkNow } = update;
  const checkForUpdates = useCallback(async () => {
    const outcome = await checkNow();
    const message = outcome == null ? null : manualCheckMessage(outcome);
    if (message == null) return;
    showToast(message, outcome?.kind === "error" ? "fout" : "ok");
  }, [checkNow, showToast]);
  // Ref zodat de listener één keer opgezet wordt en toch de laatste handler ziet.
  const checkForUpdatesRef = useRef(checkForUpdates);
  checkForUpdatesRef.current = checkForUpdates;
  useEffect(() => {
    // "Zoek naar updates…" in het Accord-menu (lib.rs).
    const unlisten = listen("menu-check-updates", () => {
      void checkForUpdatesRef.current();
    });
    return () => {
      void unlisten.then((fn) => fn());
    };
  }, []);
  const {
    clis,
    repoPaths,
    refreshRepoPaths,
    startRun,
    cancelRun,
    dismissRun,
    runForPr,
    runningPrKeys,
    hasDistillRun,
    runs,
  } = useAgentRuns(settings, (prKey, status, agent, mode) => {
    // U10: een afgeronde agent-run is verder onzichtbaar zolang je niet zelf
    // op die PR zit te kijken; één toast plus één refresh maakt 'm zichtbaar
    // zonder een aparte polling-loop toe te voegen. Cancelled runs melden
    // zich hier bewust niet (die stopte je zelf al bewust).
    const [repoId, number] = prKey.split("#");
    const label = `${repoId?.split("/")[1]} #${number}`;
    // U3: de toast noemt de modus die echt draaide in plaats van altijd
    // "Review", zodat een fix-, checks- of conflict-run herkenbaar is.
    showToast(
      status === "done"
        ? `${MODE_LABEL[mode]} klaar: ${label}`
        : `${MODE_LABEL[mode]} mislukt: ${label}`,
      status === "done" ? "ok" : "fout",
      // Een gemergede PR staat niet meer in de lijst: dan valt er niets te tonen.
      prs.some((pr) => keyOfPr(pr) === prKey)
        ? {
            label: "Bekijk",
            onSelect: () => selectFromNotificationRef.current(prKey),
          }
        : undefined,
    );
    // Comment-/fix-commit-aantallen komen pas via GitHub binnen (agentReviews
    // op de PR, ná de refresh hieronder) en zijn hier nog niet bekend: de
    // tekst laat ze daarom weg (zie decideNotification/runFinishedBody).
    const notifyPayload = decideNotification(
      {
        type: "runFinished",
        agent,
        prKey,
        prNumber: Number(number),
        status,
      },
      notifyContextRef.current,
    );
    if (notifyPayload != null) void sendAppNotification(notifyPayload);
    else logSuppressedNotification(notifyContextRef.current);
    void refresh();
  });
  const [selectedRepoId, setSelectedRepoIdState] = useState<RepoId | "all">(
    () => loadRepoFilter() as RepoId | "all",
  );
  const [search, setSearch] = useState("");
  const [sortMode, setSortModeState] = useState<SortMode>(loadSortMode);
  const { priorities, cyclePriority, priorityFirst, togglePriorityFirst } =
    useProjectPriorities();
  const setSelectedRepoId = useCallback(
    (
      next: (RepoId | "all") | ((current: RepoId | "all") => RepoId | "all"),
    ) => {
      setSelectedRepoIdState((current) => {
        const repoId = typeof next === "function" ? next(current) : next;
        saveRepoFilter(repoId);
        return repoId;
      });
    },
    [],
  );
  const setSortMode = useCallback((mode: SortMode) => {
    setSortModeState(mode);
    saveSortMode(mode);
  }, []);
  // Eén state: de twee toolbarmenu's sluiten elkaar uit.
  const [toolbarMenu, setToolbarMenu] = useState<ToolbarMenu>(null);
  const toggleToolbarMenu = (menu: Exclude<ToolbarMenu, null>) =>
    setToolbarMenu((open) => (open === menu ? null : menu));
  const [laterCollapsed, setLaterCollapsed] = useState(true);
  const [snoozeStoreState, setSnoozeStoreState] =
    useState<SnoozeStore>(loadSnoozes);
  const setSnoozeStore = useCallback(
    (updater: (current: SnoozeStore) => SnoozeStore) => {
      setSnoozeStoreState((current) => {
        const next = updater(current);
        saveSnoozes(next);
        return next;
      });
    },
    [],
  );
  // Minuten-tick: een snooze mag ook tot leven komen zonder dat de gebruiker
  // intussen iets anders doet dat een re-render triggert.
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(timer);
  }, []);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [inspector, setInspector] = useState<null | {
    tab: InspectorSection;
    key: string;
  }>(null);
  const [contextMenu, setContextMenu] = useState<{
    position: { x: number; y: number };
    prKeys: string[];
  } | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const cockpitRef = useRef<HTMLDivElement>(null);
  const [stackRebaseStatus, setStackRebaseStatus] =
    useState<StackRebaseStatus | null>(null);
  const { panels, resize, commit, reset } = usePanelWidths();

  /** De PR waar de gebruiker net een review op gaf, zolang hij geselecteerd is. */
  const [reviewed, setReviewed] = useState<PullRequest | null>(null);
  const prs = useMemo(
    () => (state.status === "ready" ? withReviewed(state.prs, reviewed) : []),
    [state, reviewed],
  );
  const groups = useMemo(() => groupByRepo(prs), [prs]);
  // Zonder geladen lijst lijkt elke run losgekoppeld; wacht dus op "ready".
  const runsWithoutPr = useMemo(
    () =>
      state.status === "ready"
        ? detachedRuns(runs.values(), new Set(prs.map(keyOfPr)))
        : [],
    [state.status, runs, prs],
  );
  // U2a: de app-start hoeft niet meer op een aparte /user-call te wachten
  // (useAuth kent de login-naam dan nog niet); zodra de PR-fetch of de
  // bewaarde snapshot een viewerLogin heeft, wint die van de lege prop.
  const meLogin =
    (state.status === "ready" ? state.viewerLogin : null) ?? login;

  // B7: verdwijnt de gefilterde repo uit groups (bv. na een refresh zonder
  // PR's meer in dat project), val dan terug op "Alles" in plaats van een
  // onophefbaar leeg filter. Alleen resetten zodra er echt PR's geladen zijn
  // (state "ready" met groups) - anders wist een nog ladende of lege lijst
  // de opgeslagen repo-filter (U: persistente sorteermodus/repo-filter).
  useEffect(() => {
    if (selectedRepoId === "all") return;
    if (state.status !== "ready" || groups.length === 0) return;
    if (groups.some((group) => group.repoId === selectedRepoId)) return;
    setSelectedRepoId("all");
  }, [groups, selectedRepoId, state.status, setSelectedRepoId]);

  // B3: focus de cockpit bij mount en na het sluiten van de settings-sheet
  // of het sortmenu, zodat pijltjes direct werken zonder eerste muisklik.
  useEffect(() => {
    cockpitRef.current?.focus();
  }, []);
  useEffect(() => {
    if (!settingsOpen) cockpitRef.current?.focus();
  }, [settingsOpen]);
  useEffect(() => {
    if (toolbarMenu == null) cockpitRef.current?.focus();
  }, [toolbarMenu]);
  // U6: focus keert na het sluiten van het contextmenu terug naar de
  // cockpit-container, die de lijst-shortcuts al vangt.
  useEffect(() => {
    if (contextMenu == null) cockpitRef.current?.focus();
  }, [contextMenu]);
  // U8/B3-regressie: de sneltoetsen-hulp sluit via backdrop-klik zonder dat
  // activeElement teruggaat naar de cockpit, waardoor de pijltjes dood
  // blijven tot een toevallige rerender; dit herstelt 'm net als hierboven.
  useEffect(() => {
    if (!helpOpen) cockpitRef.current?.focus();
  }, [helpOpen]);

  const scopedPrs = useMemo(
    () =>
      selectedRepoId === "all"
        ? prs
        : prs.filter((pr) => pr.repoId === selectedRepoId),
    [prs, selectedRepoId],
  );
  const {
    filter: personFilter,
    setFilter: setPersonFilter,
    filteredPrs: personScopedPrs,
    people,
    reveal: revealPerson,
  } = usePersonFilter(scopedPrs, meLogin);
  const sortCtx = useMemo<SortCtx>(() => {
    const stackInfoByKeyForSort = new Map(
      computeStackInfo(prs).map((info) => [
        `${info.repoId}#${info.number}`,
        info,
      ]),
    );
    return {
      isAgentBezig: (pr) => runningPrKeys.has(keyOfPr(pr)),
      isStackBlocked: (pr) =>
        (stackInfoByKeyForSort.get(keyOfPr(pr))?.blockedByPrNumbers.length ??
          0) > 0,
      riskOf: risk.gateOf,
      priorityOf: priorityFirst
        ? (repoId) => priorityOf(priorities, repoId)
        : undefined,
    };
  }, [prs, runningPrKeys, risk.gateOf, priorityFirst, priorities]);
  const sectionKeyOf = useCallback(
    (pr: PullRequest) =>
      prStatus(pr, {
        agentBezig: sortCtx.isAgentBezig(pr),
        stackBlocked: sortCtx.isStackBlocked(pr),
        risk: risk.gateOf(pr),
      }).key,
    [sortCtx, risk.gateOf],
  );
  const snoozeUntilOf = useCallback(
    (pr: PullRequest): string | undefined => {
      const entry = snoozeStoreState[keyOfPr(pr)];
      if (entry == null) return undefined;
      return isSnoozed(entry, pr, sectionKeyOf(pr), now)
        ? entry.until
        : undefined;
    },
    [snoozeStoreState, sectionKeyOf, now],
  );
  // Alleen aanroepen met de volledige, ongefilterde lijst (organize.ts'
  // groepering, niet scopedPrs): pruneSnoozes moet ook een PR zien die de
  // repo-/zoekfilter net verbergt, anders verwijdert een filter per ongeluk
  // een nog geldige snooze.
  // F4: niet prunen op de koude-start snapshot (kan een intussen gemergede
  // of gesloten PR nog bevatten) of op een afgekapte fetch (dan ontbreekt
  // een deel van de echte lijst, en zou pruneSnoozes een geldige snooze
  // aanzien voor "PR niet meer gevonden").
  const canPruneSnoozes =
    state.status === "ready" && !state.fromSnapshot && !state.truncated;
  useEffect(() => {
    if (!canPruneSnoozes) return;
    setSnoozeStore((current) => pruneSnoozes(current, prs, sectionKeyOf, now));
  }, [prs, sectionKeyOf, now, canPruneSnoozes, setSnoozeStore]);
  /** Beoordeeld, en niet van of aan de gebruiker: GitHub geeft hem niet meer
   * terug, dus hij staat er alleen nog zolang hij geselecteerd is. */
  const releasedKey =
    reviewed != null && !reviewed.authoredByMe && !reviewed.assignedToMe
      ? keyOfPr(reviewed)
      : null;
  const undoSnoozeRef = useRef<(() => void) | null>(null);
  // De selectie-hook staat verderop en geeft elke render een nieuwe functie.
  const setSelectedKeyRef = useRef((_prKey: string) => {});
  const inspectorOpenRef = useRef(false);
  /** Staat deze PR binnen het huidige filter en de zoekterm? */
  const inViewRef = useRef<(prKey: string) => boolean>(() => false);
  const handleSnooze = useCallback(
    (requested: PullRequest[], until: Date) => {
      const untilIso = until.toISOString();
      const prsToSnooze = requested.filter((pr) => keyOfPr(pr) !== releasedKey);
      const released = requested.find((pr) => keyOfPr(pr) === releasedKey);
      if (released != null && prsToSnooze.length === 0) {
        // Een snooze zou samen met de PR verdwijnen: zeg dat, en ga verder.
        showToast(
          `#${released.number} wacht niet meer op jou en verdwijnt uit de lijst`,
        );
        stepRef.current(1);
        return;
      }
      const written: SnoozeStore = {};
      for (const pr of prsToSnooze) {
        written[keyOfPr(pr)] = {
          until: untilIso,
          updatedAt: pr.updatedAt,
          sectionKey: sectionKeyOf(pr),
        };
      }
      setSnoozeStore((current) => ({ ...current, ...written }));
      const first = prsToSnooze[0];
      if (first == null) return;
      const undo = () => {
        if (undoSnoozeRef.current === undo) undoSnoozeRef.current = null;
        dismissToast(toastId);
        setSnoozeStore((current) =>
          revertSnooze(current, written, snoozeStoreState),
        );
        // Een open inspector blijft op zijn eigen PR, met de tekst die er staat.
        if (inspectorOpenRef.current) return;
        const key = keyOfPr(first);
        if (inViewRef.current(key)) setSelectedKeyRef.current(key);
        cockpitRef.current?.focus();
      };
      undoSnoozeRef.current = undo;
      const what =
        prsToSnooze.length === 1
          ? `#${first.number} staat`
          : `${prsToSnooze.length} PR's staan`;
      // Verse klok: de minuten-tick `now` kan net voor middernacht staan.
      const toastId = showToast(
        `${what} op Later tot ${formatSnoozeUntil(untilIso, new Date())}`,
        "ok",
        { label: `Ongedaan maken ${mod("Z")}`, onSelect: undo },
      );
    },
    [
      setSnoozeStore,
      snoozeStoreState,
      sectionKeyOf,
      showToast,
      dismissToast,
      releasedKey,
    ],
  );
  const handleUnsnooze = useCallback(
    (prsToUnsnooze: PullRequest[]) => {
      undoSnoozeRef.current = null;
      setSnoozeStore((current) => {
        const next = { ...current };
        for (const pr of prsToUnsnooze) delete next[keyOfPr(pr)];
        return next;
      });
      const first = prsToUnsnooze[0];
      if (prsToUnsnooze.length === 1 && first != null) {
        showToast(`#${first.number} is terug`, "ok");
      } else if (prsToUnsnooze.length > 1) {
        showToast(`${prsToUnsnooze.length} PR's zijn terug`, "ok");
      }
    },
    [setSnoozeStore, showToast],
  );
  /** L en de knop in het detailpaneel: naar Later, of terug als alles daar al staat. */
  const toggleLater = useCallback(
    (prsToToggle: PullRequest[]) => {
      if (prsToToggle.every((pr) => snoozeUntilOf(pr) != null)) {
        handleUnsnooze(prsToToggle);
      } else {
        handleSnooze(prsToToggle, tomorrowAt9(new Date()));
      }
    },
    [snoozeUntilOf, handleSnooze, handleUnsnooze],
  );
  const sections = useMemo(
    () => buildSections(personScopedPrs, sortMode, sortCtx, snoozeUntilOf),
    [personScopedPrs, sortMode, sortCtx, snoozeUntilOf],
  );
  // Kop tonen: in triage-modus altijd, in project-modus alleen als alle
  // repo's zichtbaar zijn (bij één geselecteerd project vervalt de kop).
  // "Later" is geen projectkop maar een inklapknop: die houdt zijn label.
  const sectionsForDisplay = useMemo(
    () =>
      sortMode === "project" && selectedRepoId !== "all"
        ? sections.map((section) =>
            section.key === "later" ? section : { ...section, titel: "" },
          )
        : sections,
    [sections, sortMode, selectedRepoId],
  );
  // De ingeklapte "Later"-sectie telt niet mee voor toetsenbordnavigatie en
  // selectie: die rijen zijn niet zichtbaar.
  const visiblePrs = useMemo(
    () =>
      sections
        .filter((section) => !(section.key === "later" && laterCollapsed))
        .flatMap((section) => section.prs),
    [sections, laterCollapsed],
  );
  /** De PR waar de selectie net vanzelf op belandde, zie SETTLE_MS. */
  const [autoSelectedKey, setAutoSelectedKey] = useState<string | null>(null);
  useEffect(() => {
    if (autoSelectedKey == null) return;
    const timer = setTimeout(() => setAutoSelectedKey(null), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [autoSelectedKey]);
  const {
    filteredPrs,
    selectedKey,
    selectedKeys,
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
  } = usePrSelection(
    prs,
    visiblePrs,
    search,
    [selectedRepoId, personFilter.role, personFilter.login, search].join("\n"),
    setAutoSelectedKey,
  );
  setSelectedKeyRef.current = setSelectedKey;
  const selectionRef = useRef({ selected: selectedKey, auto: autoSelectedKey });
  selectionRef.current = { selected: selectedKey, auto: autoSelectedKey };
  useEffect(() => {
    setReviewed((current) =>
      current != null && keyOfPr(current) !== selectedKey ? null : current,
    );
  }, [selectedKey]);
  inViewRef.current = (prKey) =>
    personScopedPrs.some(
      (pr) => keyOfPr(pr) === prKey && matchesSearch(pr, search),
    );
  // Klik op een systeemnotificatie: venster naar voren (notify.ts) en de PR
  // selecteren, zichtbaar ongeacht het huidige repo-filter of zoekterm.
  // Eenmalige registratie via een ref, want setSelectedKey/setSearch/
  // setSelectedRepoId zijn geen memoized functies en zouden anders elke
  // render opnieuw registreren.
  // F5: een PR die van buitenaf (notificatie, tray) geselecteerd wordt moet
  // in de lijst staan, anders valt usePrSelection stilzwijgend terug op een
  // andere PR. Een ingeklapte "Later" en het persoonfilter kunnen hem allebei
  // verbergen.
  const revealPr = (pr: PullRequest) => {
    if (snoozeUntilOf(pr) != null) setLaterCollapsed(false);
    revealPerson(pr);
  };
  /** Voor een selectie buiten de lijst om: notificatie, stapelketen, merge. */
  const selectAndReveal = (prKey: string) => {
    const target = prs.find((pr) => keyOfPr(pr) === prKey);
    if (target != null) revealPr(target);
    setSelectedKey(prKey);
  };
  const selectFromNotificationRef = useRef((_prKey: string) => {});
  selectFromNotificationRef.current = (prKey: string) => {
    if (keepsUnsentText()) return;
    setSelectedRepoId("all");
    setSearch("");
    selectAndReveal(prKey);
  };
  useEffect(() => {
    return listenForNotificationClicks((prKey) =>
      selectFromNotificationRef.current(prKey),
    );
  }, []);
  // Eén afgeleide waarheid voor "de inspector is echt open": valt de
  // selectie weg terwijl `inspector` nog een tab-object heeft, dan mogen
  // sneltoetsen en de Escape-hiërarchie 'm niet als open behandelen (de
  // render-guard hierboven checkt dit al op beide velden).
  const inspectorOpen = inspector != null && selectedPr != null;
  inspectorOpenRef.current = inspectorOpen;
  /** True, met een melding, als een wissel getypte tekst zou weggooien. */
  function keepsUnsentText(): boolean {
    if (!inspectorOpen || !hasUnsentText(document)) return false;
    showToast("Verstuur of wis eerst je openstaande tekst", "fout");
    return true;
  }
  /** Eén PR verder of terug; een open inspector gaat mee naar die PR. */
  const step = (delta: 1 | -1) => {
    const key = adjacentKey(delta);
    if (key == null || keepsUnsentText()) return;
    if (inspectorOpen) setInspector({ tab: "diff", key });
    setSelectedKey(key);
  };
  const stepRef = useRef(step);
  stepRef.current = step;
  // De inspector toont altijd de PR die geselecteerd was op het moment van
  // openen; verandert de selectie (pijltjes, klik, tray) terwijl hij al open
  // stond voor een andere key, dan zou hij anders een stale PR blijven
  // tonen. Een dubbelklik zet selectie én inspector in dezelfde tick op
  // dezelfde key, dus die opent hier niet zichzelf meteen weer dicht.
  useEffect(() => {
    setInspector((current) =>
      current != null && current.key !== selectedKey ? null : current,
    );
  }, [selectedKey]);
  // F1: filtert elke sectie (óók "Later") rechtstreeks op de zoekopdracht,
  // los van laterCollapsed; filteredKeys (via visiblePrs) sloot ingeklapte
  // Later-rijen uit, waardoor de hele sectie hier leeg en dus onzichtbaar
  // werd zodra hij dicht stond, en een gesnoozede PR nergens meer te
  // bereiken was.
  const visibleSections = useMemo(
    () => visibleSectionsFor(sectionsForDisplay, search),
    [sectionsForDisplay, search],
  );

  // "Alles"-volgorde: alle PR's ongeacht de huidige sidebar-filter, want de
  // tray toont altijd het totaalbeeld.
  const allPrsSorted = useMemo(
    () => groups.flatMap((group) => group.prs),
    [groups],
  );
  // Zelfde secties als de lijst in "Alles"/triage, zodat het menubalkgetal
  // gelijk is aan de kop van "Jouw review nodig" (een lopende agent-run of
  // een concept telt daar niet mee).
  const trayReviewCount = useMemo(
    () =>
      buildSections(prs, "triage", sortCtx, snoozeUntilOf).find(
        (section) => section.key === "review",
      )?.prs.length ?? 0,
    [prs, sortCtx, snoozeUntilOf],
  );
  useTraySync(
    trayReviewCount,
    allPrsSorted,
    refresh,
    setSelectedRepoId,
    setSelectedKey,
    revealPr,
  );

  // B5: sheet, sortmenu, contextmenu of de sneltoetsen-hulp open: dan mogen
  // M/R/⌘⏎ niet triggeren. Het merge-methode-/agent-modusmenu telt hier
  // bewust niet mee: die lokale menu-state leeft in MergeSection/
  // AgentActionButton zelf, dus een hier op rendertijd gelezen DOM-check zou na
  // het sluiten van dat menu stil blijven hangen tot een toevallige rerender.
  // De live DOM-check op het moment van de toetsaanslag zit al in de
  // handlers (hieronder en in MergeSection).
  const shortcutsEnabled =
    computeShortcutsEnabled({
      settingsOpen,
      toolbarMenuOpen: toolbarMenu != null,
      contextMenuOpen: contextMenu != null,
      menuOverlayOpen: false,
      inspectorOpen,
    }) && !helpOpen;

  // Window-brede shortcuts: cmd+F focust het zoekveld, cmd+R ververst, R
  // start een agent-review, ? toont de sneltoetsen-hulp, Escape leegt het
  // zoekveld. Los van de pijltjes/Enter-afhandeling hieronder, die alleen
  // binnen de lijst gelden.
  useEffect(() => {
    function handleWindowKeyDown(event: KeyboardEvent) {
      if (modKey(event) && event.key.toLowerCase() === "f") {
        event.preventDefault();
        searchInputRef.current?.focus();
      } else if (modKey(event) && event.key.toLowerCase() === "r") {
        event.preventDefault();
        void refresh();
      } else if (modKey(event) && event.key === ",") {
        event.preventDefault();
        setSettingsOpen((open) => !open);
      } else if (event.key === "Escape") {
        // U8: de sneltoetsen-hulp sluit vóór al het andere.
        if (helpOpen) {
          setHelpOpen(false);
          return;
        }
        if (inspectorOpen) {
          setInspector(null);
          return;
        }
        if (contextMenu != null) {
          setContextMenu(null);
          return;
        }
        if (settingsOpen) {
          setSettingsOpen(false);
          return;
        }
        if (toolbarMenu != null) {
          setToolbarMenu(null);
          return;
        }
        if (selectedKeys.size > 1) {
          clearMultiSelection();
          return;
        }
        setSearch("");
        searchInputRef.current?.blur();
      } else if (
        // In de inspector scrollen de pijltjes de diff; J en K wisselen van PR.
        inspectorOpen &&
        (event.key === "j" || event.key === "k") &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.repeat &&
        !(event.target instanceof HTMLElement && isTypingTarget(event.target))
      ) {
        event.preventDefault();
        stepRef.current(event.key === "j" ? 1 : -1);
      } else if (
        modKey(event) &&
        !event.shiftKey &&
        event.key.toLowerCase() === "z" &&
        shortcutsEnabled &&
        undoSnoozeRef.current != null &&
        !(event.target instanceof HTMLElement && isTypingTarget(event.target))
      ) {
        event.preventDefault();
        undoSnoozeRef.current();
      } else if (
        event.key === "?" &&
        computeShortcutsEnabled({
          settingsOpen,
          toolbarMenuOpen: toolbarMenu != null,
          contextMenuOpen: contextMenu != null,
          menuOverlayOpen: isAnyMenuOverlayOpen(document),
          inspectorOpen,
        }) &&
        !(
          event.target instanceof HTMLElement &&
          ["INPUT", "TEXTAREA"].includes(event.target.tagName)
        )
      ) {
        event.preventDefault();
        setHelpOpen((open) => !open);
      } else if (modKey(event) && event.key.toLowerCase() === "a") {
        // cmd+A selecteert alle zichtbare PR's, behalve als je in een
        // invoerveld typt (dan hoort select-all bij de tekst).
        if (
          event.target instanceof HTMLElement &&
          ["INPUT", "TEXTAREA"].includes(event.target.tagName)
        ) {
          return;
        }
        event.preventDefault();
        selectAll();
      } else if (modKey(event) && event.key in SORT_MODES_BY_DIGIT) {
        event.preventDefault();
        setSortMode(SORT_MODES_BY_DIGIT[event.key] as SortMode);
        setToolbarMenu(null);
      } else if (
        !event.metaKey &&
        !event.ctrlKey &&
        event.key.toLowerCase() === "r" &&
        shortcutsEnabled &&
        !isAnyMenuOverlayOpen(document) &&
        !(
          event.target instanceof HTMLElement &&
          ["INPUT", "TEXTAREA"].includes(event.target.tagName)
        ) &&
        selectedPr != null &&
        runningPrKeys.has(keyOfPr(selectedPr))
      ) {
        event.preventDefault();
        showToast(`Er loopt al een run op #${selectedPr.number}`, "fout");
      } else if (
        !event.metaKey &&
        !event.ctrlKey &&
        event.key.toLowerCase() === "r" &&
        shortcutsEnabled &&
        !isAnyMenuOverlayOpen(document) &&
        !(
          event.target instanceof HTMLElement &&
          ["INPUT", "TEXTAREA"].includes(event.target.tagName)
        ) &&
        selectedPr != null &&
        !runningPrKeys.has(keyOfPr(selectedPr))
      ) {
        const agent = preferredReviewer(selectedPr.author);
        // U9: R deed hier eerder stilzwijgend niets; toon dezelfde reden als
        // het detailpaneel (DetailPanel.tsx, `disabledReason`).
        const reason = agentStartBlockedReason(
          agent,
          Boolean(clis[agent]),
          repoPaths[selectedPr.repoId],
        );
        if (reason != null) {
          showToast(reason, "fout");
          return;
        }
        event.preventDefault();
        holdPlace(keyOfPr(selectedPr));
        void startRun(selectedPr, agent, settings.review.primaryMode).catch(
          (error: unknown) => {
            showToast(String(error), "fout");
          },
        );
      } else if (
        !event.metaKey &&
        !event.ctrlKey &&
        event.key.toLowerCase() === "d" &&
        shortcutsEnabled &&
        !isAnyMenuOverlayOpen(document) &&
        !(
          event.target instanceof HTMLElement &&
          ["INPUT", "TEXTAREA"].includes(event.target.tagName)
        ) &&
        selectedPr != null
      ) {
        event.preventDefault();
        setInspector({ tab: "diff", key: keyOfPr(selectedPr) });
      } else if (
        !event.metaKey &&
        !event.ctrlKey &&
        // Ingedrukt houden zou na elke snooze de volgende PR pakken: de
        // selectie schuift door zodra de rij verdwijnt.
        !event.repeat &&
        event.key.toLowerCase() === "l" &&
        shortcutsEnabled &&
        !isAnyMenuOverlayOpen(document) &&
        !(
          event.target instanceof HTMLElement &&
          ["INPUT", "TEXTAREA"].includes(event.target.tagName)
        ) &&
        selectedPr != null
      ) {
        event.preventDefault();
        const selectedPrs =
          selectedKeys.size > 1
            ? filteredPrs.filter((pr) => selectedKeys.has(keyOfPr(pr)))
            : [selectedPr];
        toggleLater(selectedPrs);
      }
    }
    window.addEventListener("keydown", handleWindowKeyDown);
    return () => window.removeEventListener("keydown", handleWindowKeyDown);
  }, [
    refresh,
    settingsOpen,
    toolbarMenu,
    helpOpen,
    inspectorOpen,
    contextMenu,
    selectedKeys,
    clearMultiSelection,
    selectAll,
    shortcutsEnabled,
    selectedPr,
    runningPrKeys,
    clis,
    repoPaths,
    startRun,
    settings.review.primaryMode,
    showToast,
    setSortMode,
    filteredPrs,
    toggleLater,
    holdPlace,
  ]);

  // Ververst op het ingestelde interval (0 = handmatig: nooit automatisch).
  // Blijft ook doorlopen als het venster verborgen is (menubalkmodus), met
  // een ruimer interval: anders verouderen de tellerbadge en de "CI is
  // rood"-notificatie precies wanneer de app op de achtergrond leeft.
  const [hidden, setHidden] = useState(() => document.hidden);
  useEffect(() => {
    function handleHiddenChange() {
      setHidden(document.hidden);
    }
    document.addEventListener("visibilitychange", handleHiddenChange);
    return () =>
      document.removeEventListener("visibilitychange", handleHiddenChange);
  }, []);

  useEffect(() => {
    const intervalMs = refreshIntervalMs({
      refreshMinutes: settings.review.refreshMinutes,
      hidden,
    });
    if (intervalMs === null) return;
    const timer = setInterval(() => void refresh(), intervalMs);
    return () => clearInterval(timer);
  }, [settings.review.refreshMinutes, hidden, refresh]);

  // Ververst als het venster weer zichtbaar wordt (venster sluiten = tab
  // verbergen, geen unmount), met een guard tegen te frequente refreshes.
  const lastVisibilityRefreshRef = useRef(0);
  useEffect(() => {
    function handleVisibilityChange() {
      if (document.hidden) return;
      if (
        !shouldRefreshOnVisible(lastVisibilityRefreshRef.current, Date.now(), {
          online: navigator.onLine,
        })
      )
        return;
      lastVisibilityRefreshRef.current = Date.now();
      void refresh();
    }
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () =>
      document.removeEventListener("visibilitychange", handleVisibilityChange);
  }, [refresh]);

  if (state.status === "loading") {
    return <div className="empty-state">Laden...</div>;
  }

  if (state.status === "error") {
    return (
      <div className="empty-state">
        <p>Fout: {state.message}</p>
        <button type="button" onClick={() => void refresh()}>
          Opnieuw proberen
        </button>
      </div>
    );
  }

  /** Gedeelde bulk-reviewlogica: filtert PR's zonder gekoppelde map of met
   * een lopende run, meldt hoeveel er gestart zijn én hoeveel overgeslagen
   * (U12: eerder meldde dit alleen de overgeslagen PR's). */
  /** Zonder `agent` kiest de kruisreview de reviewer per PR. */
  function startBulkRuns(
    bulkPrs: PullRequest[],
    mode: AgentMode,
    agent?: ReviewAgent,
    forceRound?: boolean,
  ) {
    let started = 0;
    let skipped = 0;
    for (const bulkPr of bulkPrs) {
      const repoPath = repoPaths[bulkPr.repoId];
      if (
        repoPath == null ||
        repoPath === "" ||
        runningPrKeys.has(keyOfPr(bulkPr))
      ) {
        skipped += 1;
        continue;
      }
      started += 1;
      void startRun(
        bulkPr,
        agent ?? preferredReviewer(bulkPr.author),
        mode,
        forceRound,
      ).catch((error: unknown) => {
        showToast(String(error), "fout");
      });
    }
    if (started > 0 && skipped > 0) {
      showToast(
        `${started} gestart, ${skipped} overgeslagen (geen map of al bezig)`,
        "ok",
      );
    } else if (started > 0) {
      showToast(
        started === 1 ? "1 review gestart" : `${started} reviews gestart`,
        "ok",
      );
    } else if (skipped > 0) {
      showToast(`${skipped} overgeslagen (geen map of al bezig)`, "fout");
    }
  }

  // ponytail: relatieve tijd wordt alleen op re-render berekend (bv. na een
  // refresh of interactie), geen aparte tick-timer; drift is verwaarloosbaar
  // voor een label als "2 min geleden".
  const lastUpdatedLabel =
    Date.now() - state.lastUpdated.getTime() < 60_000
      ? "zojuist"
      : `${formatRelative(state.lastUpdated.toISOString())} geleden`;

  // Na een geslaagde merge rebaset dit de stapel erboven: eerst de sha's van
  // alle betrokken branches ophalen (vóór de merge, zodat "oude base" nog
  // klopt), dan mergen, dan per stap rebasen. Mislukt het ophalen van de
  // sha's, dan gaat de merge gewoon door zonder auto-rebase.
  async function mergeWithAutoRebase(pr: PullRequest, method: MergeMethod) {
    assertCanMerge(pr, stackInfoByKey.get(keyOfPr(pr)), risk.gateOf(pr));
    // Een geslaagde nieuwe run begint schoon; een conflictmelding van een
    // vorige run blijft anders staan (bewust, tot deze volgende poging).
    setStackRebaseStatus(null);
    const repoPathValue = repoPaths[pr.repoId];
    const repoPath =
      repoPathValue != null && repoPathValue !== "" ? repoPathValue : null;
    const steps =
      settings.autoRebaseStacks && repoPath != null
        ? planStackRebase(pr, prs)
        : [];
    let shas: Record<string, string> | null = null;
    if (steps.length > 0 && repoPath != null) {
      try {
        shas = await resolveBranchShas(repoPath, branchesToResolve(steps));
      } catch {
        shas = null;
      }
    }

    await mergePr(pr, method);
    setReviewed((current) =>
      current != null && keyOfPr(current) === keyOfPr(pr) ? null : current,
    );
    showToast(
      `${pr.repoId.split("/")[1]} #${pr.number} gemerged (${MERGE_METHOD_LABEL[method]})`,
      "ok",
    );
    const notifyPayload = decideNotification(
      {
        type: "mergeCompleted",
        prKey: keyOfPr(pr),
        prNumber: pr.number,
        repoName: pr.repoId,
      },
      notifyContextRef.current,
    );
    if (notifyPayload != null) void sendAppNotification(notifyPayload);
    else logSuppressedNotification(notifyContextRef.current);

    // De gemergde PR verdwijnt meteen uit de lijst; stond die geselecteerd,
    // dan valt de selectie anders terug op de eerste zichtbare PR (mogelijk
    // buiten deze stapel) en verdwijnt de rebase-status uit beeld. Verhuis
    // de selectie naar de eerste stap, zodat de stapel-sectie in beeld blijft.
    // Koos de gebruiker tijdens de merge zelf een andere PR, dan blijft die
    // staan: lees dus de selectie van nu en niet die van deze render.
    const firstStep = steps[0];
    const { selected, auto } = selectionRef.current;
    if (firstStep != null && (selected === keyOfPr(pr) || selected === auto)) {
      const stepKey = `${pr.repoId}#${firstStep.prNumber}`;
      selectAndReveal(stepKey);
      setAutoSelectedKey(stepKey);
    }

    // Lessen pas na de merge, en alleen als er iets te leren valt. `pr` is hier
    // een snapshot (de PR verdwijnt zo uit de lijst); een mislukte start breekt
    // de merge-flow niet. Pas ná de rebase-lus, anders strijden beide om de
    // lock op dezelfde repo.
    function distillAfterMerge() {
      if (
        !shouldDistillAfterMerge(
          pr,
          settings.review.autoDistillLearnings,
          hasDistillRun(keyOfPr(pr)),
        )
      ) {
        return;
      }
      const fixer = availableFixer(pr, clis, repoPath ?? undefined);
      if (fixer == null) return;
      void startRun(pr, fixer, "distillLearnings").catch((error: unknown) => {
        showToast(String(error), "fout");
      });
    }

    try {
      if (shas == null || steps.length === 0 || repoPath == null) return;
      const resolvedShas = shas;
      const resolvedRepoPath = repoPath;
      for (let i = 0; i < steps.length; i++) {
        const step = steps[i];
        if (step == null) continue;
        setStackRebaseStatus({
          repoId: pr.repoId,
          prNumber: step.prNumber,
          label: `Stapel rebasen, stap ${i + 1} van ${steps.length}`,
          isError: false,
        });
        try {
          const result = await rebaseStackBranch(
            resolvedRepoPath,
            step.branch,
            resolvedShas[step.parentBranch] ?? "",
            resolvedShas[step.branch] ?? "",
            step.newBase,
          );
          if (result === "conflict") {
            setStackRebaseStatus({
              repoId: pr.repoId,
              prNumber: step.prNumber,
              label: `Rebase-conflict in #${step.prNumber}, los dit handmatig op`,
              isError: true,
            });
            showToast(
              `Rebase-conflict in #${step.prNumber}, los dit handmatig op`,
              "fout",
            );
            return;
          }
        } catch (error) {
          setStackRebaseStatus({
            repoId: pr.repoId,
            prNumber: step.prNumber,
            label: `Rebase van #${step.prNumber} mislukt: ${String(error)}`,
            isError: true,
          });
          showToast(`Rebase van #${step.prNumber} mislukt`, "fout");
          return;
        }
      }
      setStackRebaseStatus(null);
      void refresh();
    } finally {
      distillAfterMerge();
    }
  }

  // U11: een merge-fout heeft met de merge-knop al een zichtbare plek
  // (MergeSection toont 'm inline); die mag hier dus geen toast of banner
  // meer krijgen. De re-throw blijft staan: MergeSection's eigen .catch
  // vangt 'm daarmee op om de inline melding te zetten.
  function handleMergePr(pr: PullRequest, method: MergeMethod) {
    return mergeWithAutoRebase(pr, method);
  }

  async function handleSubmitReview(
    pr: PullRequest,
    event: ReviewEvent,
    body: string,
  ) {
    const key = keyOfPr(pr);
    holdPlace(key);
    await submitReview(pr, event, body);
    keepReviewed(
      event === "COMMENT"
        ? pr
        : applyReviewOutcome(
            pr,
            event === "APPROVE" ? "approved" : "changesRequested",
            meLogin,
          ),
    );
    showToast(REVIEW_TOAST[event](pr.number), "ok", {
      label: "Volgende PR",
      onSelect: () => {
        if (selectionRef.current.selected === key) stepRef.current(1);
      },
    });
  }

  /** Alleen als hij nog geselecteerd is: anders is de gebruiker al verder. */
  function keepReviewed(pr: PullRequest) {
    if (selectionRef.current.selected !== keyOfPr(pr)) return;
    // GitHub trekt het reviewverzoek na elke review in, ook na een reactie.
    setReviewed({ ...pr, reviewRequestedFromMe: false });
  }

  function handleStartRun(
    pr: PullRequest,
    agent: ReviewAgent,
    mode: AgentMode,
    forceRound?: boolean,
  ) {
    holdPlace(keyOfPr(pr));
    void startRun(pr, agent, mode, forceRound).catch((error: unknown) => {
      showToast(String(error), "fout");
    });
  }

  function handleCancelRun(runId: string) {
    void cancelRun(runId).catch((error: unknown) => {
      showToast(String(error), "fout");
    });
  }

  const hasActiveFilter = search.trim() !== "" || personFilter.login != null;
  const hitsElsewhere =
    search.trim() === ""
      ? 0
      : prs.filter((pr) => matchesSearch(pr, search)).length;
  const emptyAction = !hasActiveFilter
    ? undefined
    : {
        label:
          hitsElsewhere > 0
            ? `Toon ${hitsElsewhere} ${hitsElsewhere === 1 ? "treffer" : "treffers"} buiten dit filter`
            : "Filters wissen",
        onSelect: () => {
          setPersonFilter({ ...personFilter, login: null });
          if (hitsElsewhere > 0) setSelectedRepoId("all");
          else setSearch("");
        },
      };

  const inspectorFixer =
    selectedPr != null
      ? availableFixer(selectedPr, clis, repoPaths[selectedPr.repoId])
      : null;

  const view = (
    // biome-ignore lint/a11y/noStaticElementInteractions: keyboard nav for the PR list
    <div
      ref={cockpitRef}
      className="cockpit"
      // biome-ignore lint/a11y/noNoninteractiveTabindex: keyboard nav for the PR list
      tabIndex={0}
      onKeyDown={(event) => {
        // Sheet/menu open: laat toetsen daar landen, niet in de PR-lijst.
        // (B5: sortmenu, contextmenu, het merge-methode-/agent-modusmenu en
        // de sneltoetsen-hulp tellen ook mee, de eerste twee via een live
        // DOM-check.)
        if (
          settingsOpen ||
          toolbarMenu != null ||
          contextMenu != null ||
          helpOpen ||
          inspectorOpen
        )
          return;
        if (isAnyMenuOverlayOpen(document)) return;
        if (
          event.target instanceof HTMLElement &&
          event.target.closest(".settings-sheet") != null
        ) {
          return;
        }
        // F2: typen in het zoekveld óf in een textarea (bv. het
        // reactieveld van ReviewActions) mag de selectie niet verplaatsen;
        // "kijk" typen bevatte anders J/K en remountte het formulier.
        if (event.target instanceof HTMLElement && isTypingTarget(event.target))
          return;
        const move = listKeyToMove(event.key);
        if (move != null && !event.metaKey && !event.ctrlKey && !event.altKey) {
          event.preventDefault();
          moveSelection(move, event.shiftKey);
          // Focus/selectie-desync: DOM-focus moet de selectie volgen, anders
          // herselecteert een latere Enter de rij die nog muis-focus had.
          cockpitRef.current?.focus();
        } else if (event.key === "Enter" && selectedPr) {
          // Alleen afvangen als de cockpit-container zelf of een rij de
          // focus heeft; anders (bv. tab naar een knop elders in de app) mag
          // Enter het native knop-gedrag gewoon uitvoeren.
          if (
            event.target !== cockpitRef.current &&
            !(event.target as HTMLElement).closest?.(".pl-row")
          ) {
            return;
          }
          // Voorkomt dat de browser het native "Enter activeert de gefocuste
          // knop"-gedrag ook nog uitvoert (dat opende dan de oude, nog
          // gefocuste rij naast de hier geopende nieuwe selectie).
          event.preventDefault();
          void openUrl(selectedPr.url);
        }
      }}
    >
      <div
        className="cockpit-columns"
        style={
          {
            "--sidebar-width": `${panels.sidebar}px`,
            "--detail-width": `${panels.detail}px`,
          } as CSSProperties
        }
      >
        <Sidebar
          groups={groups}
          totalCount={prs.length}
          selectedRepoId={selectedRepoId}
          onSelect={setSelectedRepoId}
          login={meLogin}
          clis={clis}
          priorities={priorities}
          onCyclePriority={cyclePriority}
          onOpenHelp={() => setHelpOpen(true)}
        />
        <ResizeHandle
          label="Breedte van de zijbalk"
          direction={1}
          width={panels.sidebar}
          min={PANEL_BOUNDS.sidebar.min}
          max={PANEL_BOUNDS.sidebar.max}
          onResize={(next) => resize("sidebar", next)}
          onCommit={(next) => commit("sidebar", next)}
          onReset={() => reset("sidebar")}
        />
        <div className="cockpit-main">
          <Toolbar
            search={search}
            onSearchChange={setSearch}
            searchInputRef={searchInputRef}
            onRefresh={() => void refresh()}
            refreshing={refreshing}
            lastUpdatedLabel={lastUpdatedLabel}
            resultCount={
              search.trim() !== ""
                ? { hits: filteredPrs.length, total: visiblePrs.length }
                : undefined
            }
            sortLabel={SORT_LABELS[sortMode]}
            onSortClick={() => toggleToolbarMenu("sort")}
            sortMode={sortMode}
            sortOpen={toolbarMenu === "sort"}
            onSelectSort={setSortMode}
            priorityFirst={priorityFirst}
            onTogglePriorityFirst={togglePriorityFirst}
            onCloseSort={() => setToolbarMenu(null)}
            personFilter={personFilter}
            people={people}
            me={meLogin}
            personOpen={toolbarMenu === "person"}
            onPersonClick={() => toggleToolbarMenu("person")}
            onChangePerson={setPersonFilter}
            onClosePerson={() => setToolbarMenu(null)}
            onOpenSettings={() => setSettingsOpen(true)}
          />
          <div className="cockpit-panes">
            <div className="cockpit-list-column">
              {state.refreshError != null && (
                <div className="cockpit-banner">
                  <AlertIcon size={13} className="cockpit-banner-icon" />
                  <div className="cockpit-banner-text">
                    Verversen mislukt: {state.refreshError}
                  </div>
                  <button
                    type="button"
                    className="cockpit-banner-dismiss"
                    onClick={clearRefreshError}
                  >
                    <CloseIcon />
                  </button>
                </div>
              )}
              {state.truncated && (
                <div className="cockpit-banner">
                  <AlertIcon size={13} className="cockpit-banner-icon" />
                  <div className="cockpit-banner-text">
                    Lijst afgekapt op 100 per categorie: niet alles is
                    zichtbaar.
                  </div>
                </div>
              )}
              {selectedKeys.size > 1 && (
                <div className="pl-selection-chip mono">
                  {selectedKeys.size} geselecteerd
                  <button
                    type="button"
                    className="pl-selection-chip-close"
                    onClick={clearMultiSelection}
                    aria-label="Selectie opheffen"
                  >
                    <CloseIcon />
                  </button>
                </div>
              )}
              {runsWithoutPr.map((run) => (
                <div key={run.runId} className="cockpit-detached-run">
                  <div className="cockpit-detached-run-head">
                    <span className="cockpit-banner-text">
                      {MODE_LABEL[run.mode]} · {run.prKey}, niet meer in de
                      lijst
                    </span>
                    {run.status !== "running" && (
                      <button
                        type="button"
                        className="cockpit-banner-dismiss"
                        aria-label="Sluiten"
                        onClick={() => dismissRun(run.runId)}
                      >
                        <CloseIcon />
                      </button>
                    )}
                  </div>
                  <AgentLogPanel run={run} onCancel={handleCancelRun} />
                </div>
              ))}
              <PrList
                sections={visibleSections}
                stackInfoByKey={stackInfoByKey}
                selectedKey={selectedKey}
                selectedKeys={selectedKeys}
                onSelect={select}
                onRowDoubleClick={(key) => {
                  setInspector({ tab: "diff", key });
                }}
                onContextMenu={(key, event) => {
                  if (selectedKeys.has(key)) {
                    setContextMenu({
                      position: { x: event.clientX, y: event.clientY },
                      prKeys: [...selectedKeys],
                    });
                  } else {
                    select(key, { meta: false, shift: false });
                    setContextMenu({
                      position: { x: event.clientX, y: event.clientY },
                      prKeys: [key],
                    });
                  }
                }}
                showRepoMeta={selectedRepoId === "all"}
                runningPrKeys={runningPrKeys}
                hasActiveFilter={hasActiveFilter}
                emptyAction={emptyAction}
                snoozeUntilOf={snoozeUntilOf}
                laterCollapsed={laterCollapsed}
                onToggleLater={() =>
                  setLaterCollapsed((collapsed) => !collapsed)
                }
                priorities={priorities}
              />
            </div>
            <ResizeHandle
              label="Breedte van het detailpaneel"
              direction={-1}
              width={panels.detail}
              min={PANEL_BOUNDS.detail.min}
              max={PANEL_BOUNDS.detail.max}
              onResize={(next) => resize("detail", next)}
              onCommit={(next) => commit("detail", next)}
              onReset={() => reset("detail")}
            />
            <DetailPanel
              pr={selectedPr}
              stackInfo={stackInfo}
              stackChain={stackChain}
              meLogin={meLogin}
              onSelectPr={selectAndReveal}
              onOpenInspector={(tab) => {
                if (selectedPr == null) return;
                setInspector({ tab, key: keyOfPr(selectedPr) });
              }}
              onMergePr={handleMergePr}
              onSubmitReview={handleSubmitReview}
              clis={clis}
              repoPath={selectedPr ? repoPaths[selectedPr.repoId] : undefined}
              run={selectedPr ? runForPr(prKeyOf(selectedPr)) : undefined}
              onStartRun={handleStartRun}
              onCancelRun={handleCancelRun}
              onRepoLinked={refreshRepoPaths}
              settings={settings}
              // B4: filteredPrs (na zoekfilter), niet visiblePrs, anders telt
              // de bulkknop PR's die de zoekfilter verbergt.
              allPrs={filteredPrs}
              runningPrKeys={runningPrKeys}
              shortcutsEnabled={shortcutsEnabled}
              settling={
                autoSelectedKey != null && autoSelectedKey === selectedKey
              }
              onToggleLater={(pr) => toggleLater([pr])}
              onOpenSettings={() => setSettingsOpen(true)}
              onBulkStart={(bulkPrs) =>
                startBulkRuns(bulkPrs, settings.review.primaryMode)
              }
              selectedCount={selectedKeys.size}
              onToggleAutoRebase={() =>
                updateSettings((s) => ({
                  ...s,
                  autoRebaseStacks: !s.autoRebaseStacks,
                }))
              }
              stackRebaseStatus={stackRebaseStatus}
              snoozeUntil={selectedPr ? snoozeUntilOf(selectedPr) : undefined}
            />
          </div>
        </div>
      </div>
      <SettingsSheet
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        settings={settings}
        onUpdate={updateSettings}
        login={meLogin}
        onLogout={onLogout}
        repoIds={groups.map((group) => group.repoId)}
        repoPaths={repoPaths}
        onRepoLinked={refreshRepoPaths}
        onCheckUpdate={checkForUpdates}
      />
      <Toast toasts={toasts} onDismiss={dismissToast} />
      <UpdateBanner
        state={update.state}
        onDismiss={update.dismiss}
        onInstall={() => {
          update.install().catch((error: unknown) => {
            showToast(`Update mislukt: ${errorMessage(error)}`, "fout");
          });
        }}
      />
      <ShortcutHelp open={helpOpen} onClose={() => setHelpOpen(false)} />
      {inspector != null && selectedPr != null && (
        <PrInspector
          pr={selectedPr}
          initialSection={inspector.tab}
          onClose={() => setInspector(null)}
          onAuthError={onAuthError}
          onSubmitReview={async (event, body) => {
            try {
              await handleSubmitReview(selectedPr, event, body);
            } catch (error) {
              // De inspector kan intussen dicht zijn: de fout mag niet stil blijven.
              showToast(errorMessage(error), "fout");
              throw error;
            }
          }}
          onSubmitThread={async (thread, commitOid) => {
            holdPlace(keyOfPr(selectedPr));
            await submitThread(selectedPr, thread, commitOid);
            keepReviewed(selectedPr);
            showToast(`Opmerking geplaatst op #${selectedPr.number}`, "ok");
          }}
          onFixComments={
            inspectorFixer == null || runningPrKeys.has(keyOfPr(selectedPr))
              ? undefined
              : () => handleStartRun(selectedPr, inspectorFixer, "fixComments")
          }
          onPrevious={adjacentKey(-1) == null ? undefined : () => step(-1)}
          onNext={adjacentKey(1) == null ? undefined : () => step(1)}
        />
      )}
      {contextMenu != null && (
        <PrContextMenu
          prs={contextMenu.prKeys
            .map((key) => filteredPrs.find((pr) => keyOfPr(pr) === key))
            .filter((pr): pr is PullRequest => pr != null)}
          position={contextMenu.position}
          onClose={() => setContextMenu(null)}
          onOpenOnGitHub={(prsToOpen) => {
            for (const pr of prsToOpen) void openUrl(pr.url);
          }}
          onStartReview={(prsToReview, mode, agent, forceRound) =>
            startBulkRuns(prsToReview, mode, agent, forceRound)
          }
          mergeReasonsFor={(pr) =>
            mergeReasons(pr, stackInfoByKey.get(keyOfPr(pr)), risk.gateOf(pr))
          }
          onMergeSingle={(pr) =>
            handleMergePr(pr, loadMethod()).catch((error: unknown) => {
              showToast((error as Error).message, "fout");
            })
          }
          runningPrKeys={runningPrKeys}
          onStopReview={(pr) => {
            const run = runForPr(prKeyOf(pr));
            if (run == null || run.status !== "running") return;
            void cancelRun(run.runId).catch((error: unknown) => {
              showToast(String(error), "fout");
            });
          }}
          onSnooze={handleSnooze}
          onUnsnooze={handleUnsnooze}
          isSnoozed={(pr) => snoozeUntilOf(pr) != null}
        />
      )}
    </div>
  );
  return <RiskProvider value={risk}>{view}</RiskProvider>;
}

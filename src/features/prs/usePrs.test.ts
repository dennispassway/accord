import { describe, expect, it, vi } from "vitest";
import type { PullRequest } from "../../lib/github/domain";
import { toPrNumber, toRepoId } from "../../lib/github/domain";
import { NetworkError } from "../../lib/github/networkError";
import { AuthError, GithubApiError } from "../../lib/github/queries";
import { withRetry } from "../../lib/retry";
import { createDraftStore } from "./reviewDrafts";
import type { PrsState } from "./usePrs";
import {
  applyReviewOutcome,
  createRecentlyMergedTracker,
  detectCiFlippedToRed,
  nextStateOnLoadError,
  shouldRefreshOnVisible,
  shouldRetryRefresh,
  submitSingleThread,
  submitWithDrafts,
  withReviewed,
} from "./usePrs";

function pr(overrides: Partial<PullRequest> = {}): PullRequest {
  return {
    id: "PR_kwABC",
    repoId: toRepoId("acme/widgets"),
    number: toPrNumber(42),
    title: "Add feature",
    url: "https://github.com/acme/widgets/pull/42",
    headRef: "feature/x",
    baseRef: "main",
    author: { kind: "human", login: "dennis" },
    ciStatus: { state: "success" },
    reviewState: { state: "none" },
    isDraft: false,
    mergeable: "MERGEABLE",
    mergeStateStatus: "CLEAN",
    createdAt: "2026-07-01T09:00:00Z",
    updatedAt: "2026-07-01T09:00:00Z",
    additions: 3,
    deletions: 1,
    comments: 0,
    openThreads: 0,
    reviewers: [],
    agentReviewRounds: 0,
    agentReviews: [],
    agentCommitCount: 0,
    assignees: [],
    reviewRequestedFromMe: false,
    assignedToMe: false,
    authoredByMe: true,
    headOid: "",
    changedPaths: [],
    changedFileCount: 0,
    humanApprovedHead: false,
    ...overrides,
  };
}

describe("applyReviewOutcome", () => {
  it("zet reviewState op approved en werkt de eigen reviewer bij na APPROVE", () => {
    const pull = pr({
      reviewState: { state: "reviewRequested" },
      reviewRequestedFromMe: true,
      reviewers: [{ login: "dennis", state: "pending" }],
    });

    const result = applyReviewOutcome(pull, "approved", "dennis");

    expect(result.reviewState).toEqual({ state: "approved" });
    expect(result.reviewRequestedFromMe).toBe(false);
    expect(result.reviewers).toEqual([{ login: "dennis", state: "approved" }]);
  });

  it("zet reviewState op changesRequested na REQUEST_CHANGES", () => {
    const pull = pr({
      reviewState: { state: "reviewRequested" },
      reviewRequestedFromMe: true,
      reviewers: [{ login: "dennis", state: "pending" }],
    });

    const result = applyReviewOutcome(pull, "changesRequested", "dennis");

    expect(result.reviewState).toEqual({ state: "changesRequested" });
    expect(result.reviewers).toEqual([
      { login: "dennis", state: "changesRequested" },
    ]);
  });

  it("laat reviewers van anderen ongemoeid", () => {
    const pull = pr({
      reviewers: [
        { login: "dennis", state: "pending" },
        { login: "sam", state: "pending" },
      ],
    });

    const result = applyReviewOutcome(pull, "approved", "dennis");

    expect(result.reviewers).toEqual([
      { login: "dennis", state: "approved" },
      { login: "sam", state: "pending" },
    ]);
  });
});

describe("nextStateOnLoadError", () => {
  it("bij een ready-state met data blijft de lijst staan en wordt refreshError gezet", () => {
    const ready: PrsState = {
      status: "ready",
      prs: [],
      lastUpdated: new Date("2026-08-02T10:00:00Z"),
      refreshError: null,
      viewerLogin: "dennis",
      truncated: false,
      fromSnapshot: false,
    };
    const next = nextStateOnLoadError(ready, "Netwerkfout");
    expect(next).toEqual({ ...ready, refreshError: "Netwerkfout" });
  });

  it("bij de allereerste load (geen data) wordt het volledige foutscherm getoond", () => {
    const loading: PrsState = { status: "loading" };
    expect(nextStateOnLoadError(loading, "Netwerkfout")).toEqual({
      status: "error",
      message: "Netwerkfout",
    });
  });
});

describe("shouldRefreshOnVisible", () => {
  it("staat een refresh toe als de laatste minstens 30s geleden was", () => {
    expect(shouldRefreshOnVisible(0, 30_000)).toBe(true);
    expect(shouldRefreshOnVisible(0, 31_000)).toBe(true);
  });

  it("blokkeert een refresh binnen 30s na de vorige", () => {
    expect(shouldRefreshOnVisible(0, 29_999)).toBe(false);
    expect(shouldRefreshOnVisible(1000, 1000)).toBe(false);
  });

  it("blokkeert een refresh zonder verbinding, hoe lang de vorige ook geleden is", () => {
    // Het venster wordt zichtbaar na wake uit sleep: het netwerk staat dan
    // vaak nog niet, en een poging levert alleen een foutbanner op.
    expect(shouldRefreshOnVisible(0, 60_000, { online: false })).toBe(false);
  });

  it("staat een refresh toe zodra er weer verbinding is", () => {
    expect(shouldRefreshOnVisible(0, 60_000, { online: true })).toBe(true);
  });
});

describe("shouldRetryRefresh", () => {
  it("herhaalt een transiënte transportfout", () => {
    expect(shouldRetryRefresh(new NetworkError("connectionLost"))).toBe(true);
    expect(shouldRetryRefresh(new NetworkError("timeout"))).toBe(true);
    expect(shouldRetryRefresh(new NetworkError("offline"))).toBe(true);
  });

  it("herhaalt een TLS-fout en een onbekende netwerkfout niet", () => {
    expect(shouldRetryRefresh(new NetworkError("tls"))).toBe(false);
    expect(shouldRetryRefresh(new NetworkError("unknown"))).toBe(false);
  });

  it("herhaalt een antwoord van GitHub zelf niet", () => {
    expect(shouldRetryRefresh(new AuthError())).toBe(false);
    expect(shouldRetryRefresh(new GithubApiError("rate limit"))).toBe(false);
  });
});

describe("refresh met retry-beleid", () => {
  const options = {
    attempts: 3,
    delaysMs: [1, 1],
    shouldRetry: shouldRetryRefresh,
    sleep: () => Promise.resolve(),
  };

  it("laat twee blips niet doorkomen als fout", async () => {
    const fetchPrs = vi
      .fn()
      .mockRejectedValueOnce(new NetworkError("connectionLost"))
      .mockRejectedValueOnce(new NetworkError("connectionLost"))
      .mockResolvedValue({ prs: [], viewerLogin: "octocat", truncated: false });

    await expect(withRetry(fetchPrs, options)).resolves.toMatchObject({
      viewerLogin: "octocat",
    });
    expect(fetchPrs).toHaveBeenCalledTimes(3);
  });

  it("laat een afgewezen token direct door zonder tweede poging", async () => {
    const fetchPrs = vi.fn().mockRejectedValue(new AuthError());

    await expect(withRetry(fetchPrs, options)).rejects.toBeInstanceOf(
      AuthError,
    );
    expect(fetchPrs).toHaveBeenCalledTimes(1);
  });

  it("toont na drie mislukte pogingen de Nederlandse melding, niet de engine-tekst", async () => {
    const fetchPrs = vi
      .fn()
      .mockRejectedValue(
        new NetworkError("connectionLost", new TypeError("Load failed")),
      );

    const error = await withRetry(fetchPrs, options).catch((e: unknown) => e);
    const next = nextStateOnLoadError(
      { status: "loading" },
      (error as Error).message,
    );

    expect(fetchPrs).toHaveBeenCalledTimes(3);
    expect(next).toEqual({
      status: "error",
      message: "Geen verbinding met GitHub.",
    });
  });
});

describe("createRecentlyMergedTracker (B2)", () => {
  it("filtert een net gemergede PR uit een fetch-uitkomst", () => {
    const tracker = createRecentlyMergedTracker();
    const merged = pr({ id: "PR_merged" });
    const other = pr({ id: "PR_other" });

    tracker.mark(merged.id, 0);

    expect(tracker.filter([merged, other], 1_000)).toEqual([other]);
  });

  it("laat de PR weer door zodra de TTL verlopen is", () => {
    const tracker = createRecentlyMergedTracker(10 * 60 * 1000);
    const merged = pr({ id: "PR_merged" });

    tracker.mark(merged.id, 0);

    expect(tracker.filter([merged], 10 * 60 * 1000 + 1)).toEqual([merged]);
  });

  it("laat lijsten zonder recent gemergede PR's ongemoeid", () => {
    const tracker = createRecentlyMergedTracker();
    const other = pr({ id: "PR_other" });

    expect(tracker.filter([other], 0)).toEqual([other]);
  });
});

describe("detectCiFlippedToRed", () => {
  it("geeft een eigen PR terug die van pending naar failure omslaat", () => {
    const before = pr({ id: "PR_1", ciStatus: { state: "pending" } });
    const after = pr({
      id: "PR_1",
      ciStatus: { state: "failure", failedChecks: ["build"] },
    });

    expect(detectCiFlippedToRed([before], [after])).toEqual([after]);
  });

  it("geeft een eigen PR terug die van success naar failure omslaat", () => {
    const before = pr({ id: "PR_1", ciStatus: { state: "success" } });
    const after = pr({
      id: "PR_1",
      ciStatus: { state: "failure", failedChecks: ["build"] },
    });

    expect(detectCiFlippedToRed([before], [after])).toEqual([after]);
  });

  it("negeert een PR die niet van de gebruiker zelf is", () => {
    const before = pr({
      id: "PR_1",
      authoredByMe: false,
      ciStatus: { state: "success" },
    });
    const after = pr({
      id: "PR_1",
      authoredByMe: false,
      ciStatus: { state: "failure", failedChecks: ["build"] },
    });

    expect(detectCiFlippedToRed([before], [after])).toEqual([]);
  });

  it("negeert een PR die al rood was (geen omslag)", () => {
    const before = pr({
      id: "PR_1",
      ciStatus: { state: "failure", failedChecks: ["build"] },
    });
    const after = pr({
      id: "PR_1",
      ciStatus: { state: "failure", failedChecks: ["build", "lint"] },
    });

    expect(detectCiFlippedToRed([before], [after])).toEqual([]);
  });

  it("negeert een nieuwe PR zonder vorige snapshot", () => {
    const after = pr({
      id: "PR_new",
      ciStatus: { state: "failure", failedChecks: ["build"] },
    });

    expect(detectCiFlippedToRed([], [after])).toEqual([]);
  });
});

describe("submitWithDrafts", () => {
  const input = { path: "a.ts", line: 3, side: "RIGHT" as const, body: "Kijk" };
  function setup() {
    let n = 0;
    const store = createDraftStore(
      { load: () => [], save: () => {} },
      () => `id${++n}`,
      () => new Date("2026-10-13T09:00:00.000Z"),
    );
    return { store, send: vi.fn(async () => {}) };
  }

  it("stuurt de concepten van deze PR als threads mee en wist ze na succes", async () => {
    const { store, send } = setup();
    store.add("a/x#1", input, "c1");
    store.add("b/x#1", { ...input, body: "andere repo" }, "c1");
    await submitWithDrafts("a/x#1", "APPROVE", "", false, store, send);
    expect(send).toHaveBeenCalledWith(
      "APPROVE",
      "",
      [{ path: "a.ts", line: 3, side: "RIGHT", body: "Kijk" }],
      "c1",
    );
    expect(store.get("a/x#1")).toEqual([]);
    expect(store.get("b/x#1")).toHaveLength(1);
  });

  it("verankert de concepten op de commit waarop ze geschreven zijn", async () => {
    const { store, send } = setup();
    store.add("a/x#1", input, "oud");
    await submitWithDrafts("a/x#1", "COMMENT", "", false, store, send);
    expect(send).toHaveBeenCalledWith("COMMENT", "", [input], "oud");
  });

  it("weigert concepten van verschillende commits en laat ze staan", async () => {
    const { store, send } = setup();
    store.add("a/x#1", input, "oud");
    store.add("a/x#1", { ...input, line: 9 }, "nieuw");
    await expect(
      submitWithDrafts("a/x#1", "COMMENT", "", false, store, send),
    ).rejects.toThrow("verschillende versies");
    expect(send).not.toHaveBeenCalled();
    expect(store.get("a/x#1")).toHaveLength(2);
  });

  it("laat de concepten staan als versturen faalt", async () => {
    const { store } = setup();
    store.add("a/x#1", input, "c1");
    const send = vi.fn(async () => {
      throw new Error("GitHub zegt nee");
    });
    await expect(
      submitWithDrafts("a/x#1", "COMMENT", "", false, store, send),
    ).rejects.toThrow("GitHub zegt nee");
    expect(store.get("a/x#1")).toHaveLength(1);
  });

  it("wist een concept dat tijdens het versturen is bijgekomen niet", async () => {
    const { store } = setup();
    store.add("a/x#1", input, "c1");
    const send = vi.fn(async () => {
      store.add("a/x#1", { ...input, line: 9, body: "later" }, "c1");
    });
    await submitWithDrafts("a/x#1", "COMMENT", "", false, store, send);
    expect(store.get("a/x#1").map((d) => d.body)).toEqual(["later"]);
  });

  it("wist een concept dat tijdens het versturen is bewerkt niet", async () => {
    const { store } = setup();
    store.add("a/x#1", input, "c1");
    const send = vi.fn(async () => {
      store.edit("a/x#1", "id1", "bewerkt na verzenden");
    });
    await submitWithDrafts("a/x#1", "COMMENT", "", false, store, send);
    expect(store.get("a/x#1").map((d) => d.body)).toEqual([
      "bewerkt na verzenden",
    ]);
  });

  it("weigert reageren zonder tekst en zonder concepten, zonder te versturen", async () => {
    const { store, send } = setup();
    await expect(
      submitWithDrafts("a/x#1", "COMMENT", "  ", false, store, send),
    ).rejects.toThrow(
      "Een reactie is verplicht bij reageren zonder opmerkingen op regels",
    );
    expect(send).not.toHaveBeenCalled();
  });

  it("laat reageren zonder tekst toe met concepten", async () => {
    const { store, send } = setup();
    store.add("a/x#1", input, "c1");
    await submitWithDrafts("a/x#1", "COMMENT", "", false, store, send);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("weigert changes vragen zonder tekst ook met concepten", async () => {
    const { store, send } = setup();
    store.add("a/x#1", input, "c1");
    await expect(
      submitWithDrafts("a/x#1", "REQUEST_CHANGES", "", false, store, send),
    ).rejects.toThrow("Een reactie is verplicht bij changes vragen");
    expect(send).not.toHaveBeenCalled();
    expect(store.get("a/x#1")).toHaveLength(1);
  });

  it("weigert goedkeuren van een eigen PR en laat de concepten staan", async () => {
    const { store, send } = setup();
    store.add("a/x#1", input, "c1");
    await expect(
      submitWithDrafts("a/x#1", "APPROVE", "", true, store, send),
    ).rejects.toThrow("Je kunt je eigen PR niet goedkeuren");
    expect(send).not.toHaveBeenCalled();
    expect(store.get("a/x#1")).toHaveLength(1);
  });

  it("weigert een tweede review op dezelfde PR terwijl de eerste loopt", async () => {
    const { store } = setup();
    store.add("a/x#1", input, "c1");
    let release: () => void = () => {};
    const slow = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const first = submitWithDrafts("a/x#1", "APPROVE", "", false, store, slow);
    await expect(
      submitWithDrafts("a/x#1", "COMMENT", "", false, store, slow),
    ).rejects.toThrow("Er wordt al een review verstuurd");
    expect(slow).toHaveBeenCalledTimes(1);
    release();
    await first;
    expect(store.get("a/x#1")).toEqual([]);
  });

  it("geeft het slot vrij na een fout, zodat een nieuwe poging kan", async () => {
    const { store, send } = setup();
    const failing = vi.fn(async () => {
      throw new Error("nee");
    });
    await expect(
      submitWithDrafts("a/x#1", "APPROVE", "", false, store, failing),
    ).rejects.toThrow("nee");
    await submitWithDrafts("a/x#1", "APPROVE", "", false, store, send);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("laat een andere PR met hetzelfde nummer ongemoeid tijdens een lopende review", async () => {
    const { store, send } = setup();
    let release: () => void = () => {};
    const slow = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const first = submitWithDrafts("a/x#1", "APPROVE", "", false, store, slow);
    await submitWithDrafts("b/x#1", "APPROVE", "", false, store, send);
    expect(send).toHaveBeenCalledTimes(1);
    release();
    await first;
  });
});

describe("submitSingleThread", () => {
  const thread = { path: "a.ts", line: 3, side: "RIGHT" as const, body: "Los" };

  it("stuurt één COMMENT-review met alleen deze thread", async () => {
    const send = vi.fn(async () => {});
    await submitSingleThread("a/x#2", thread, "c9", send);
    expect(send).toHaveBeenCalledWith("COMMENT", "", [thread], "c9");
  });

  it("deelt het slot met de andere reviewroutes van dezelfde PR", async () => {
    const store = createDraftStore(
      { load: () => [], save: () => {} },
      () => "id",
      () => new Date(),
    );
    let release: () => void = () => {};
    const slow = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const loose = submitSingleThread("a/x#3", thread, "c1", slow);
    await expect(
      submitWithDrafts("a/x#3", "APPROVE", "", false, store, async () => {}),
    ).rejects.toThrow("Er wordt al een review verstuurd");
    release();
    await loose;
    await expect(
      submitSingleThread("a/x#3", thread, "c1", async () => {}),
    ).resolves.toBeUndefined();
  });
});

describe("withReviewed", () => {
  const other = pr({ id: "a", number: toPrNumber(1) });
  const reviewed = pr({ id: "b", number: toPrNumber(2) });

  it("houdt een net beoordeelde PR vast die GitHub niet meer teruggeeft", () => {
    expect(withReviewed([other], reviewed)).toEqual([other, reviewed]);
  });

  it("laat de versie van GitHub winnen zolang die er is", () => {
    const fresh = { ...reviewed, title: "vers" };
    expect(withReviewed([other, fresh], reviewed)).toEqual([other, fresh]);
  });

  it("verwart hetzelfde nummer in een andere repo niet", () => {
    const elsewhere = { ...reviewed, repoId: toRepoId("acme/elders") };
    expect(withReviewed([elsewhere], reviewed)).toEqual([elsewhere, reviewed]);
  });
});

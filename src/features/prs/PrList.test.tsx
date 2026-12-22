import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PullRequest } from "../../lib/github/domain";
import { toPrNumber, toRepoId } from "../../lib/github/domain";
import { PrList } from "./PrList";
import { PRIORITY, type ProjectPriority } from "./projectPriority";
import type { PrSection } from "./sort";

/** De lijstbreedte komt in de app uit een ResizeObserver; hier zetten we hem
 * vast, zodat de test de inklapstand kiest. */
let listWidth = 720;
vi.mock("./useContainerWidth", () => ({
  useContainerWidth: () => [() => {}, listWidth],
}));

beforeEach(() => {
  listWidth = 720;
  vi.stubGlobal("localStorage", {
    getItem: () => null,
    setItem: () => {},
    removeItem: () => {},
  });
});

function makePr(repo: string): PullRequest {
  return {
    id: repo,
    repoId: toRepoId(repo),
    number: toPrNumber(1),
    title: "Een PR",
    url: `https://github.com/${repo}/pull/1`,
    headRef: "feature",
    baseRef: "main",
    author: { kind: "human", login: "dennis" },
    ciStatus: { state: "success" },
    reviewState: { state: "none" },
    isDraft: false,
    mergeable: "MERGEABLE",
    mergeStateStatus: "CLEAN",
    createdAt: "2026-07-01T09:00:00Z",
    updatedAt: "2026-07-01T09:00:00Z",
    additions: 1,
    deletions: 1,
    comments: 0,
    openThreads: 0,
    reviewers: [],
    agentReviews: [],
    agentReviewRounds: 0,
    agentCommitCount: 0,
    assignees: [],
    reviewRequestedFromMe: false,
    assignedToMe: false,
    authoredByMe: false,
    headOid: "",
    changedPaths: [],
    changedFileCount: 0,
    humanApprovedHead: false,
  };
}

const LEVELS = Object.keys(PRIORITY) as ProjectPriority[];

function render(sections: PrSection[]): string {
  return renderToStaticMarkup(
    <PrList
      sections={sections}
      stackInfoByKey={new Map()}
      selectedKey={null}
      selectedKeys={new Set()}
      onSelect={() => {}}
      onRowDoubleClick={() => {}}
      onContextMenu={() => {}}
      showRepoMeta
      runningPrKeys={new Set()}
      hasActiveFilter={false}
      laterCollapsed={false}
      onToggleLater={() => {}}
      priorities={{ "acme/hoog": "hoog", "acme/laag": "laag" }}
    />,
  );
}

const flat: PrSection[] = [
  {
    key: "",
    titel: "",
    statusKey: null,
    prs: LEVELS.map((level) => makePr(`acme/${level}`)),
  },
];

describe("PrList projectprioriteit", () => {
  it("toont per rij het niveau als balkjes met een label uit het record", () => {
    const html = render(flat);
    for (const level of LEVELS) {
      // De indicator staat in de projectcel van de rij van díe repo.
      expect(html).toMatch(
        new RegExp(
          `title="acme/${level}"><span[^>]*aria-label="Prioriteit ${PRIORITY[level].label.toLowerCase()}"`,
        ),
      );
    }
  });

  it("laat de balkjes weg als de projectcel tot een stip is ingeklapt", () => {
    listWidth = 384;
    const html = render(flat);
    expect(html).toContain("pl-repo-dot");
    expect(html).not.toContain("priority-indicator");
  });

  it("zet in een projectsectie een niveauchip in de kop", () => {
    const html = render([
      {
        key: "acme/hoog",
        titel: "acme/hoog",
        statusKey: "klaar",
        repoId: toRepoId("acme/hoog"),
        prs: [makePr("acme/hoog")],
      },
    ]);
    expect(html).toMatch(/priority-chip priority-hoog[^>]*>.*Hoog<\/span>/);
  });

  it("een triagesectie krijgt geen chip", () => {
    const html = render([
      {
        key: "klaar",
        titel: "Klaar",
        statusKey: "klaar",
        prs: [makePr("acme/hoog")],
      },
    ]);
    expect(html).toContain("pl-group-header");
    expect(html).not.toContain("priority-chip");
  });
});

describe("PrList lege staat", () => {
  const empty = (props: Partial<ComponentProps<typeof PrList>>) =>
    renderToStaticMarkup(
      <PrList
        sections={[]}
        stackInfoByKey={new Map()}
        selectedKey={null}
        selectedKeys={new Set()}
        onSelect={() => {}}
        onRowDoubleClick={() => {}}
        onContextMenu={() => {}}
        showRepoMeta
        runningPrKeys={new Set()}
        hasActiveFilter={false}
        laterCollapsed={false}
        onToggleLater={() => {}}
        priorities={{}}
        {...props}
      />,
    );

  it("biedt bij een actief filter een knop die eruit helpt", () => {
    const html = empty({
      hasActiveFilter: true,
      emptyAction: { label: "Filters wissen", onSelect: () => {} },
    });
    expect(html).toMatch(/<button[^>]*>Filters wissen<\/button>/);
  });

  it("toont zonder filter geen knop", () => {
    expect(empty({})).not.toContain("<button");
  });
});

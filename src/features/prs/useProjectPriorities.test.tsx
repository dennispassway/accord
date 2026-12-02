import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useProjectPriorities } from "./useProjectPriorities";

const harness = vi.hoisted(() => ({
  states: [] as unknown[],
  cursor: 0,
  effects: [] as (() => void)[],
}));

// Match the hook harness in useAgentRuns.test.tsx without a webview.
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useEffect: (effect: () => void) => harness.effects.push(effect),
  useState: (initial: unknown) => {
    const index = harness.cursor++;
    if (!(index in harness.states)) {
      harness.states[index] =
        typeof initial === "function" ? initial() : initial;
    }
    return [
      harness.states[index],
      (update: (previous: unknown) => unknown) => {
        harness.states[index] = update(harness.states[index]);
      },
    ];
  },
}));

function Harness({
  onRender,
}: {
  onRender: (result: ReturnType<typeof useProjectPriorities>) => void;
}) {
  onRender(useProjectPriorities());
  return null;
}

function renderHook() {
  harness.cursor = 0;
  harness.effects = [];
  let result!: ReturnType<typeof useProjectPriorities>;
  renderToStaticMarkup(
    <Harness
      onRender={(value) => {
        result = value;
      }}
    />,
  );
  for (const effect of harness.effects) effect();
  return result;
}

beforeEach(() => {
  harness.states = [];
  const stored = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
    removeItem: (key: string) => stored.delete(key),
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("useProjectPriorities", () => {
  it("keeps both controls usable when storage is full", () => {
    localStorage.setItem("pr-cockpit.favorites", '["acme/api"]');
    vi.spyOn(localStorage, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    const initial = renderHook();
    expect(initial.priorities).toEqual({ "acme/api": "hoog" });
    expect(() => initial.cyclePriority("acme/api")).not.toThrow();
    expect(() => initial.togglePriorityFirst()).not.toThrow();
    const updated = renderHook();
    expect(updated.priorities).toEqual({});
    expect(updated.priorityFirst).toBe(false);
    expect(localStorage.getItem("pr-cockpit.favorites")).not.toBeNull();
  });

  it("persists changes to both controls", () => {
    const initial = renderHook();
    initial.cyclePriority("acme/api");
    initial.togglePriorityFirst();
    renderHook();
    expect(localStorage.getItem("pr-cockpit.projectPriority")).toBe(
      '{"acme/api":"laag"}',
    );
    expect(localStorage.getItem("pr-cockpit.priorityFirst")).toBe("false");
  });
});

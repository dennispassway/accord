import { describe, expect, it } from "vitest";
import {
  cyclePriority,
  PRIORITY_LEVELS,
  type ProjectPriorities,
  priorityOf,
} from "./projectPriority";

describe("cyclePriority", () => {
  it("loopt elk niveau af en komt na een rondje terug bij het begin", () => {
    let map: ProjectPriorities = { "acme/x": "laag" };
    const seen = [priorityOf(map, "acme/api")];
    for (let i = 0; i < PRIORITY_LEVELS.length; i++) {
      map = cyclePriority(map, "acme/api");
      seen.push(priorityOf(map, "acme/api"));
    }
    expect(seen).toEqual(["normaal", "laag", "hoog", "normaal"]);
    expect(new Set(seen.slice(0, -1))).toEqual(new Set(PRIORITY_LEVELS));
    // Een andere repo blijft staan.
    expect(map["acme/x"]).toBe("laag");
  });

  it("slaat Normaal niet op: terug naar Normaal haalt de sleutel weg", () => {
    const map = cyclePriority({ "acme/api": "hoog" }, "acme/api");
    expect(map).toEqual({});
  });

  it("muteert het meegegeven record niet", () => {
    const map: ProjectPriorities = { "acme/api": "hoog" };
    cyclePriority(map, "acme/api");
    expect(map).toEqual({ "acme/api": "hoog" });
  });
});

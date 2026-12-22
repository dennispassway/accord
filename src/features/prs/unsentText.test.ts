import { describe, expect, it } from "vitest";
import { hasUnsentText } from "./unsentText";

const root = (...values: string[]) => ({
  querySelectorAll: () => values.map((value) => ({ value })),
});

describe("hasUnsentText", () => {
  it("ziet tekst in elk open veld", () => {
    expect(hasUnsentText(root("", "halve zin"))).toBe(true);
  });

  it("laat lege velden en witruimte door", () => {
    expect(hasUnsentText(root())).toBe(false);
    expect(hasUnsentText(root("", "  \n"))).toBe(false);
  });
});

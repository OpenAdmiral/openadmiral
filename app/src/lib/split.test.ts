import { describe, expect, it } from "vitest";
import { clearPane, paneRects, PANES, pin, place, previewPane, putAt, relayout, show, SINGLE, type SplitState } from "./split";

describe("split panes", () => {
  it("puts a picked agent in the active pane, or focuses the pane that has it", () => {
    const s = relayout({ ...SINGLE, panes: ["a"] }, "2v", ["a", "b", "c"]);
    expect(s.panes).toEqual(["a", "b"]);
    expect(show(s, "b").active).toBe(1);
    expect(show(s, "c")).toMatchObject({ panes: ["c", "b"], active: 0 });
  });

  it("keeps panes in order across layouts and fills new ones with the next agents", () => {
    const four = relayout({ ...SINGLE, panes: ["b"] }, "4", ["a", "b", "c"]);
    expect(four.panes).toEqual(["b", "a", "c", null]);
    const two = relayout({ ...four, active: 3 }, "2h", []);
    expect(two).toMatchObject({ panes: ["b", "a"], active: 1, last: "2h" });
    expect(relayout(two, "1", []).last).toBe("2h");
  });

  it("never shows an agent twice, up to six panes", () => {
    const six = relayout({ ...SINGLE, panes: ["a"] }, "c222", ["b", "c", "b", "a", "c"]);
    expect(six.panes).toEqual(["a", "b", "c", null, null, null]);
    expect(relayout(six, "c122", []).panes).toHaveLength(5);
  });
});

describe("place: a click never replaces a kept pane", () => {
  const base: SplitState = { layout: "3v", panes: ["a", "b", "c"], active: 0, pinned: [true, false, true] };
  it("takes the pane that is not kept", () => {
    expect(place(base, "d")).toMatchObject({ panes: ["a", "d", "c"], active: 1, pinned: [true, false, true] });
  });
  it("prefers an empty pane, the active one first", () => {
    expect(place({ ...base, panes: ["a", null, "c"] }, "d")).toMatchObject({ panes: ["a", "d", "c"], active: 1 });
    expect(place({ ...base, panes: [null, "b", null], active: 2, pinned: [false, true, false] }, "d")).toMatchObject({ panes: [null, "b", "d"], active: 2 });
  });
  it("focuses the pane that already shows it", () => expect(place(base, "c")).toMatchObject({ panes: ["a", "b", "c"], active: 2 }));
  it("gives up when every pane is kept", () => expect(place({ ...base, pinned: [true, true, true] }, "d")).toBeNull());
  it("always replaces a single pane", () => expect(place({ layout: "1", panes: ["a"], active: 0, pinned: [true] }, "d")).toMatchObject({ panes: ["d"] }));
  it("puts on purpose: kept, and out of the pane it was in", () => {
    expect(putAt(base, 1, "a")).toMatchObject({ panes: [null, "a", "c"], active: 1, pinned: [false, true, true] });
  });
  it("lets a pane go and keeps it again", () => {
    expect(pin(base, 1).pinned).toEqual([true, true, true]);
    expect(clearPane(base, 0)).toMatchObject({ panes: [null, "b", "c"], pinned: [false, false, true] });
  });
});

describe("previewPane", () => {
  it("marks only the pane a click would replace", () => {
    const s: SplitState = { layout: "3v", panes: ["a", "b", "c"], active: 0, pinned: [true, false, false] };
    expect(previewPane(s)).toBe(1);
    expect(previewPane({ ...s, active: 2 })).toBe(2);
    expect(previewPane({ ...s, panes: ["a", null, "c"] })).toBe(-1);
    expect(previewPane({ ...s, pinned: [true, true, true] })).toBe(-1);
  });
});

describe("paneRects", () => {
  it("has one rectangle per pane, covering the whole", () => {
    for (const layout of Object.keys(PANES) as (keyof typeof PANES)[]) {
      const rects = paneRects(layout);
      expect(rects.length).toBe(PANES[layout]);
      expect(rects.reduce((a, [, , w, h]) => a + w * h, 0)).toBeCloseTo(1);
    }
  });
});

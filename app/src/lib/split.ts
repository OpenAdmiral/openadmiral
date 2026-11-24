// The chat area split into panes (up to six), each showing one agent. The sidebar and the
// inspector follow the active pane: picking an agent shows it there, or, when another pane
// already shows it, makes that pane the active one.

export type SplitLayout = "1" | "2v" | "2h" | "3v" | "3h" | "3l" | "3t" | "4" | "c112" | "c122" | "c222";

/** Three columns, each one pane or two stacked. */
export const COLUMNS: Partial<Record<SplitLayout, [number, number, number]>> = { c112: [1, 1, 2], c122: [1, 2, 2], c222: [2, 2, 2] };

export type SplitState = {
  layout: SplitLayout;
  /** Agent ids by pane, null for an empty one; as many as the layout has panes. */
  panes: (string | null)[];
  active: number;
  /** Where the dividers sit: the first split, the second, then each column's own (three-column layouts). */
  ratios?: number[];
  /** The multi-pane layout ⌘\ comes back to. */
  last?: SplitLayout;
  /**
   * Panes kept (typed in, pinned, or an agent put there on purpose). A click on an agent
   * never replaces a kept pane: it takes an empty one, or one that is not kept (the preview).
   */
  pinned?: boolean[];
};

export const PANES: Record<SplitLayout, number> = { "1": 1, "2v": 2, "2h": 2, "3v": 3, "3h": 3, "3l": 3, "3t": 3, "4": 4, c112: 4, c122: 5, c222: 6 };

export const LAYOUTS: { id: SplitLayout; label: string }[] = [
  { id: "1", label: "One agent" },
  { id: "2v", label: "Two, side by side" },
  { id: "2h", label: "Two, one above the other" },
  { id: "3v", label: "Three columns" },
  { id: "3h", label: "Three rows" },
  { id: "3l", label: "Three: one tall, two stacked" },
  { id: "3t", label: "Three: one wide, two side by side" },
  { id: "4", label: "Four in a grid" },
  { id: "c112", label: "Three columns, the last one split" },
  { id: "c122", label: "Three columns, the last two split" },
  { id: "c222", label: "Three columns, all split" },
];

export const SINGLE: SplitState = { layout: "1", panes: [null], active: 0 };

export const clampScale = (x: number) => Math.round(Math.min(1.6, Math.max(0.8, x)) * 10) / 10;

/** Whether pane `i` is kept. */
export const isPinned = (s: SplitState, i: number) => !!s.pinned?.[i];

const withPin = (s: SplitState, i: number, pin: boolean) => {
  const pinned = Array.from({ length: s.panes.length }, (_, j) => (j === i ? pin : !!s.pinned?.[j]));
  return pinned;
};

/**
 * Where an agent picked by a click (sidebar, ⌘K, a jump) goes: the pane that shows it
 * already becomes the active one; else an empty pane, else one that is not kept (the active
 * one first). One pane alone is always replaced. Null when every pane is kept: it is not
 * put anywhere (the caller shows it beside the grid instead).
 */
export function place(s: SplitState, id: string): SplitState | null {
  const at = s.panes.indexOf(id);
  if (at !== -1) return at === s.active ? s : { ...s, active: at };
  if (s.panes.length === 1) return { ...s, panes: [id], pinned: [false] };
  const free = (ok: (i: number) => boolean) => (ok(s.active) ? s.active : s.panes.findIndex((_, i) => ok(i)));
  let i = free((j) => s.panes[j] === null);
  if (i === -1) i = free((j) => !isPinned(s, j));
  if (i === -1) return null;
  const panes = [...s.panes];
  panes[i] = id;
  return { ...s, panes, active: i, pinned: withPin(s, i, false) };
}

/** The pane the next click on an agent would replace (no empty pane left), or -1. */
export function previewPane(s: SplitState): number {
  if (s.panes.length === 1 || s.panes.includes(null)) return -1;
  if (!isPinned(s, s.active)) return s.active;
  return s.panes.findIndex((_, i) => !isPinned(s, i));
}

/** The agent picked goes where `place` puts it, or the active pane when every pane is kept. */
export function show(s: SplitState, id: string): SplitState {
  return place(s, id) ?? putAt(s, s.active, id);
}

/** An agent put in pane `i` on purpose (picked for it, dropped on it): kept. It leaves any other pane it was in. */
export function putAt(s: SplitState, i: number, id: string, pin = true): SplitState {
  const panes = s.panes.map((p, j) => (j === i ? id : p === id ? null : p));
  const pinned = withPin(s, i, pin).map((x, j) => (panes[j] === null ? false : x));
  return { ...s, panes, active: i, pinned };
}

/** Keeps pane `i` (or lets it go back to being the preview). */
export const pin = (s: SplitState, i: number, value = true): SplitState => (isPinned(s, i) === value ? s : { ...s, pinned: withPin(s, i, value) });

/** Pane `i` emptied. */
export const clearPane = (s: SplitState, i: number): SplitState => ({ ...s, panes: s.panes.map((p, j) => (j === i ? null : p)), pinned: withPin(s, i, false) });

/**
 * Another layout: panes kept in order, new ones filled with the agents that come next
 * (`candidates`, in sidebar order, the ones already shown skipped), or left empty.
 */
export function relayout(s: SplitState, layout: SplitLayout, candidates: string[]): SplitState {
  const n = PANES[layout];
  const kept = s.panes.slice(0, n);
  const spare = [...new Set(candidates)].filter((c) => !kept.includes(c));
  while (kept.length < n) kept.push(spare.shift() ?? null);
  // Each layout starts evenly divided.
  const pinned = kept.map((_, i) => i < s.panes.length && !!s.pinned?.[i]);
  return { ...s, layout, panes: kept, pinned, active: Math.min(s.active, n - 1), ratios: layout === s.layout ? s.ratios : undefined, last: layout === "1" ? s.last : layout };
}

/** Panes whose agent is gone show the empty picker. */
export const prune = (s: SplitState, alive: Set<string>): SplitState =>
  s.panes.some((p) => p && !alive.has(p)) ? { ...s, panes: s.panes.map((p) => (p && alive.has(p) ? p : null)), pinned: s.panes.map((p, i) => !!(p && alive.has(p) && s.pinned?.[i])) } : s;

/** A saved grid, made whole: as many panes as its layout has. */
export function gridState(saved: unknown): SplitState {
  const s = (saved && typeof saved === "object" ? saved : {}) as Partial<SplitState>;
  const layout = (s.layout && s.layout in PANES ? s.layout : "2v") as SplitLayout;
  const n = PANES[layout];
  const panes = Array.from({ length: n }, (_, i) => (typeof s.panes?.[i] === "string" ? (s.panes[i] as string) : null));
  const pinned = panes.map((_, i) => !!(Array.isArray(s.pinned) && s.pinned[i]));
  return { layout, panes, pinned, active: Math.min(Math.max(0, s.active ?? 0), n - 1), ratios: Array.isArray(s.ratios) ? s.ratios : undefined };
}

/** Where each pane sits, as fractions of the whole (x, y, width, height), even splits: for small drawings of a grid. */
export function paneRects(layout: SplitLayout): [number, number, number, number][] {
  const cols = COLUMNS[layout];
  if (cols) return cols.flatMap((count, c) => Array.from({ length: count }, (_, i) => [c / 3, i / count, 1 / 3, 1 / count] as [number, number, number, number]));
  switch (layout) {
    case "2v": return [[0, 0, 0.5, 1], [0.5, 0, 0.5, 1]];
    case "2h": return [[0, 0, 1, 0.5], [0, 0.5, 1, 0.5]];
    case "3v": return [0, 1, 2].map((i) => [i / 3, 0, 1 / 3, 1]);
    case "3h": return [0, 1, 2].map((i) => [0, i / 3, 1, 1 / 3]);
    case "3l": return [[0, 0, 0.5, 1], [0.5, 0, 0.5, 0.5], [0.5, 0.5, 0.5, 0.5]];
    case "3t": return [[0, 0, 1, 0.5], [0, 0.5, 0.5, 0.5], [0.5, 0.5, 0.5, 0.5]];
    case "4": return [[0, 0, 0.5, 0.5], [0.5, 0, 0.5, 0.5], [0, 0.5, 0.5, 0.5], [0.5, 0.5, 0.5, 0.5]];
    default: return [[0, 0, 1, 1]];
  }
}

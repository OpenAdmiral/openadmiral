import { invoke } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useRef, useState } from "react";
import { clampScale, type SplitState } from "./split";

/** Layout choices kept across restarts (the app data dir's ui-state.json). */
export type UiState = {
  leftCollapsed: boolean;
  rightCollapsed: boolean;
  /** Set while focus mode hides both panels: how they were before. */
  focusRestore?: { leftCollapsed: boolean; rightCollapsed: boolean };
  /** The inspector's blocks: their order (unknown ids go last) and which are folded. Global, not per agent. */
  blockOrder?: string[];
  blockCollapsed?: Record<string, boolean>;
  /** The chat area split into panes, each showing an agent (see lib/split.ts). */
  split?: SplitState;
  /** Text size of the terminal, conversation and artifacts: 1 is the default. */
  textScale?: number;
  /** Split panes in compact mode: one header line each, tabs as icons. */
  densePanes?: boolean;
  /** The welcome tour was finished or skipped (or never needed). */
  onboarded?: boolean;
};

const DEFAULTS: UiState = { leftCollapsed: false, rightCollapsed: false };

/**
 * `readOnly`: a floating window reads the saved choices; only the main window writes them.
 * `scope`: a project window's own choices (its grid, panels), kept in grids.json under `ui:<scope>`.
 */
export function useUiState({ readOnly = false, scope }: { readOnly?: boolean; scope?: string } = {}) {
  const [state, setState] = useState<UiState>(DEFAULTS);
  // A change made before the saved state arrives wins over it.
  const touched = useRef(false);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    (scope ? invoke<Partial<UiState> | null>("grid_state_load", { id: `ui:${scope}` }) : invoke<Partial<UiState> | null>("ui_state_load"))
      .then((s) => !touched.current && setState({ ...DEFAULTS, ...(s ?? {}) }))
      .catch(() => {})
      .finally(() => setLoaded(true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!readOnly) return;
    const off = listen<Pick<UiState, "densePanes" | "textScale">>("openadmiral://view-choices", (e) => setState((s) => ({ ...s, ...e.payload })));
    return () => void off.then((f) => f());
  }, [readOnly]);

  const update = useCallback((patch: (s: UiState) => Partial<UiState>) => {
    touched.current = true;
    setState((s) => {
      const next = { ...s, ...patch(s) };
      if (scope) invoke("grid_state_save", { id: `ui:${scope}`, state: next }).catch(() => {});
      else if (!readOnly) {
        invoke("ui_state_save", { state: next }).catch(() => {});
        // Floating windows follow the view choices made here.
        emit("openadmiral://view-choices", { densePanes: next.densePanes, textScale: next.textScale }).catch(() => {});
      }
      return next;
    });
  }, [readOnly, scope]);

  return {
    ...state,
    loaded,
    focused: !!state.focusRestore,
    setOnboarded: () => update(() => ({ onboarded: true })),
    toggleLeft: () => update((s) => ({ leftCollapsed: !s.leftCollapsed, focusRestore: undefined })),
    toggleRight: () => update((s) => ({ rightCollapsed: !s.rightCollapsed, focusRestore: undefined })),
    setBlockCollapsed: (id: string, collapsed: boolean) => update((s) => ({ blockCollapsed: { ...s.blockCollapsed, [id]: collapsed } })),
    setBlockOrder: (blockOrder: string[]) => update(() => ({ blockOrder })),
    resetLayout: () => update(() => ({ blockOrder: undefined, blockCollapsed: undefined })),
    toggleDensePanes: () => update((s) => ({ densePanes: !s.densePanes })),
    setSplit: (f: (s: SplitState | undefined) => SplitState) => update((s) => ({ split: f(s.split) })),
    /** A step bigger (1), smaller (-1), or back to the default (0). */
    stepText: (dir: 1 | -1 | 0) => update((s) => ({ textScale: dir === 0 ? 1 : clampScale((s.textScale ?? 1) + dir * 0.1) })),
    // Focus mode hides both; leaving it puts each panel back as it was.
    toggleFocus: () =>
      update((s) =>
        s.focusRestore
          ? { ...s.focusRestore, focusRestore: undefined }
          : { leftCollapsed: true, rightCollapsed: true, focusRestore: { leftCollapsed: s.leftCollapsed, rightCollapsed: s.rightCollapsed } },
      ),
  };
}

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { createContext, useContext, useEffect, useMemo, useState } from "react";

/**
 * Where an agent is on screen when it is not in this window: in the main window's panes, or in
 * another window (its own, or a grid's). The sidebars mark it, and a click goes there.
 */
export type Elsewhere = "main" | "window";
export const WhereContext = createContext<Record<string, Elsewhere>>({});
export const useElsewhere = (id: string) => useContext(WhereContext)[id];

/** Session id → window label, for every agent in a floating window (float.rs agent_windows). */
export function useAgentWindows() {
  const [map, setMap] = useState<Record<string, string>>({});
  useEffect(() => {
    invoke<Record<string, string>>("agent_windows").then(setMap, () => {});
    const off = listen<Record<string, string>>("openadmiral://agent-windows", (e) => setMap(e.payload));
    return () => void off.then((f) => f());
  }, []);
  return map;
}

/** The marks for this window (`here`: its label), given the main window's panes. */
export function useWhere(here: string, mainPanes: (string | null)[] | undefined) {
  const windows = useAgentWindows();
  const key = (mainPanes ?? []).join(",");
  return useMemo(() => {
    const out: Record<string, Elsewhere> = {};
    if (here !== "main") for (const p of mainPanes ?? []) if (p) out[p] = "main";
    for (const [id, label] of Object.entries(windows)) {
      if (label === here) delete out[id];
      else out[id] = "window";
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [here, key, windows]);
}

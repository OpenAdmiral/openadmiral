import { invoke } from "@tauri-apps/api/core";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { AgentActions } from "@/lib/lifecycle";
import { useSidebarOrder } from "@/lib/order";
import { recentOrder, useSortMode } from "@/lib/recent";
import { matchShortcut } from "@/lib/shortcuts";
import type { AdmiralRequest } from "@/lib/admiral";
import type { QueueEntry } from "@/lib/queue";
import type { Agent } from "@/lib/types";
import { useUiState } from "@/lib/ui";
import { WhereContext, useWhere } from "@/lib/where";
import { Rail } from "./Rail";
import { Sidebar, type OpenHow } from "./Sidebar";

const OPEN = "openadmiral.float-sidebar-open";

/** Whether floating windows show the sidebar open (shared by all of them): folded at first. */
function useOpen(): [boolean, () => void] {
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem(OPEN) === "1";
    } catch {
      return false;
    }
  });
  const toggle = () =>
    setOpen((o) => {
      try {
        localStorage.setItem(OPEN, o ? "0" : "1");
      } catch {
        // Only a convenience.
      }
      return !o;
    });
  return [open, toggle];
}

/**
 * The main window's sidebar in a floating window: the same agents and the same rows, without
 * the views above them or the footer; folded to the rail unless you open it (⌘0). A click
 * opens the agent here (`onOpen`); one shown in another window brings that window forward.
 */
export function FloatSidebar({
  here,
  agents,
  cliReady,
  queues,
  requests,
  unseen,
  actions,
  activeId,
  onOpen,
  children,
}: {
  here: string;
  agents: Agent[];
  cliReady: boolean;
  queues: Record<string, QueueEntry>;
  requests: Record<string, AdmiralRequest>;
  unseen: Record<string, number>;
  actions: AgentActions;
  /** The agent of this window's active pane. */
  activeId?: string;
  onOpen: (id: string, how?: OpenHow) => void;
  /** The window's own content, beside the sidebar; told whether the sidebar is folded. */
  children: (folded: boolean) => ReactNode;
}) {
  const [open, toggle] = useOpen();
  const ui = useUiState({ readOnly: true });
  const where = useWhere(here, ui.split?.layout === "1" ? undefined : ui.split?.panes);
  const order = useSidebarOrder(agents, cliReady, { readOnly: true });
  const [sortMode, setSortMode] = useSortMode();
  const shown = useMemo(() => (sortMode === "recent" ? recentOrder(order.flat) : order.flat), [sortMode, order.flat]);
  const view = activeId ? ({ kind: "agent", id: activeId } as const) : null;
  const now = Date.now();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (matchShortcut(e) !== "toggle-sidebar") return;
      e.preventDefault();
      toggle();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const select = (id: string, how?: OpenHow) => {
    const elsewhere = where[id];
    const name = agents.find((a) => a.id === id)?.name ?? "";
    // On screen in another window: go there, it does not move.
    if (elsewhere === "window" || how === "window") void invoke("float_open", { sessionId: id, title: name });
    else if (elsewhere === "main") void invoke("palette_pick", { target: { kind: "agent", id } });
    else onOpen(id, how);
  };
  const onSelect = (v: { kind: string; id?: string }, how?: OpenHow) => v.kind === "agent" && v.id && select(v.id, how);
  // The views and the new-agent sheet live in the main window.
  const toMain = (target: unknown) => void invoke("palette_pick", { target });

  return (
    <WhereContext.Provider value={where}>
      <div className="flex h-full bg-panel">
        <div className="float-sidebar h-full shrink-0 overflow-hidden transition-[width] duration-200 ease-out motion-reduce:transition-none" style={{ width: open ? 272 : 44 }}>
          {open ? (
            <Sidebar
              lite
              onCollapse={toggle}
              onShortcuts={() => {}}
              groups={order.groups}
              sort={{ mode: sortMode, set: setSortMode, recent: sortMode === "recent" ? shown : [], now }}
              queues={queues}
              unseen={unseen}
              requests={requests}
              artifactCount={0}
              rateLimits={[]}
              view={view}
              onFloatView={() => {}}
              onMoveTop={order.moveTop}
              spaces={order.spaces}
              onMoveAgent={order.moveAgent}
              onResetOrder={order.reset}
              actions={actions}
              onClearEnded={() => {}}
              onSelect={onSelect}
              onNew={(cwd) => toMain({ kind: "new-agent", cwd })}
            />
          ) : (
            <Rail
              lite
              onShortcuts={() => {}}
              groups={sortMode === "recent" ? [{ key: "recent", label: "Recent", agents: shown }] : order.groups}
              tree={sortMode === "recent" ? undefined : order.spaces.tree}
              onFloatView={() => {}}
              view={view}
              onSelect={onSelect}
              onExpand={toggle}
              actions={actions}
              onClearEnded={() => {}}
              onResetOrder={order.reset}
            />
          )}
        </div>
        <div className="min-w-0 flex-1 border-l border-line bg-panel">{children(!open)}</div>
      </div>
    </WhereContext.Provider>
  );
}

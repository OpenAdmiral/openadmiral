import {
  closestCenter,
  DndContext,
  pointerWithin,
  useDroppable,
  DragOverlay,
  KeyboardCode,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { restrictToFirstScrollableAncestor, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { AddFolderLinearIcon, AddLinearIcon, MaximizeSquare3LinearIcon, AltArrowDownLinearIcon, StarsMinimalisticLinearIcon, BugMinimalisticLinearIcon, ChatLineLinearIcon, DollarLinearIcon, KeyboardLinearIcon, SidebarMinimalisticLinearIcon, GalleryLinearIcon, StructureLinearIcon, PlaylistMinimalisticLinearIcon, StarLinearIcon, WindowFrameLinearIcon, ListLinearIcon, ListCollapseMinimalisticLinearIcon, WidgetLinearIcon } from "@solar-icons/react";
import { useElsewhere, type Elsewhere } from "@/lib/where";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { AnimatePresence, motion } from "framer-motion";
import { createContext, useContext, useEffect, useRef, useState, type HTMLAttributes } from "react";
import { money } from "@/lib/costs";
import { agentKeyOf, prefixName, slotOf, SPACE_COLORS, spaceKey, type Group, type Node as TreeNode, type Space, type Spaces } from "@/lib/order";
import { popupMenu, type MenuEntry } from "@/lib/menu";
import type { FloatableView } from "./FloatingView";
import { NameEditor } from "./NameEditor";
import { listMenus, openAgentMenu, type AgentActions } from "@/lib/lifecycle";
import { pending, type QueueEntry } from "@/lib/queue";
import type { AdmiralRequest } from "@/lib/admiral";
import type { Agent, AdmiralSession } from "@/lib/types";
import { ago, branchTone, cn, contextUsed, fillText, projectColor, projectLabel, sharedPrefix, until } from "@/lib/utils";
import { isReset, PlanMeters } from "./PlanMeters";
import { starNow, useStarred } from "@/lib/star";
import { Tip, TipLabel } from "./Tooltip";
import { Info } from "./Info";
import { KIND, Kbd, Meter } from "./primitives";
import { StatusIcon } from "./StatusIcon";
import { ProgressLine } from "./Progress";
import { runsElsewhere, whereLabel } from "@/lib/host";
import { lastActivity, type SortMode } from "@/lib/recent";

export type View = { kind: "agent"; id: string } | { kind: "projects" } | { kind: "agents" } | { kind: "costs" } | { kind: "artifacts" } | { kind: "queue" };

type Props = {
  groups: Group[];
  rateLimits: NonNullable<AdmiralSession["rateLimits"]>;
  view: View | null;
  todayCost?: number;
  /** `how`: ⇧-click opens the agent in a window of its own, ⌥-click asks which pane it goes to. */
  onSelect: (v: View, how?: OpenHow) => void;
  /** A new agent; with a folder, the sheet opens on it. */
  onNew: (cwd?: string) => void;
  /** A folder on its own or a project (`space:<id>`), moved onto another's place at the top level. */
  onMoveTop: (from: string, to: string) => void;
  /** Opens a view (Costs, Artifacts…) in a floating window. */
  onFloatView: (view: FloatableView) => void;
  /** The projects the person made, holding folders. */
  spaces: Spaces;
  onMoveAgent: (slot: string, from: number, to: number) => void;
  onResetOrder: () => void;
  actions: AgentActions;
  onClearEnded: () => void;
  queues: Record<string, QueueEntry>;
  unseen: Record<string, number>;
  artifactCount: number;
  requests: Record<string, AdmiralRequest>;
  onCollapse: () => void;
  onShortcuts: () => void;
  /** Up next items not run yet across agents (the nav badge). */
  scheduledCount?: number;
  /** A newer version of OpenAdmiral, offered by the updater. */
  update?: { version: string; installing: boolean; install: () => void };
  /** Running sessions on an older OpenAdmiral plugin than the installed one. */
  pluginBehind?: { count: number; reload: () => void };
  /** Sessions found running without the plugin, and whether it is installed at all. */
  unplugged?: { installed: boolean; count: number; open: () => void };
  /** My order (projects, as arranged) or Recent (flat, by last activity, App sorts it). */
  sort?: { mode: SortMode; set: (m: SortMode) => void; recent: Agent[]; now: number };
  /** The agent whose name is being edited in its row, and what to do with the result. */
  renaming?: { id: string; save: (a: Agent, name: string) => void; cancel: () => void };
  /** A floating window's: the agents only, without the views above them or the footer. */
  lite?: boolean;
  /** A project window: this goes where the views' links were (they live in the launcher). */
  header?: React.ReactNode;
  /** The agents this window shows (a grid's panes); else the one selected. */
  selectedIds?: string[];
};

// Sortable ids: folders, projects and agents share one DndContext, told apart by prefix.
// `s:` is a project's card (sorted at the top level), `h:` its header (a folder dropped there moves in or out).
const pid = (slot: string) => `p:${slot}`;
const sid = (id: string) => `s:${id}`;
const hid = (id: string) => `h:${id}`;
const aid = (slot: string, agentId: string) => `a:${slot}\u0000${agentId}`;
const parseAid = (id: string) => {
  const [slot, agentId] = id.slice(2).split("\u0000");
  return { slot, agentId };
};

/**
 * Agents and groups: a project's card or header under the pointer takes them in (their own
 * project's header takes them out); else they meet their siblings (an agent the agents of
 * its group, a group the groups beside it). A project meets the top level.
 */
const collisionFor =
  (containerOf: (slot: string) => string, top: Set<string>): CollisionDetection =>
  (args) => {
    const id = String(args.active.id);
    const only = (keep: (cid: string) => boolean) => args.droppableContainers.filter((c) => keep(String(c.id)));
    if (id.startsWith("s:")) return closestCenter({ ...args, droppableContainers: only((c) => c.startsWith("s:") || (c.startsWith("p:") && top.has(c.slice(2)))) });
    const slot = id.startsWith("a:") ? parseAid(id).slot : id.slice(2);
    const mine = containerOf(slot);
    const into = pointerWithin({ ...args, droppableContainers: only((c) => c.startsWith("h:") || (c.startsWith("s:") && c.slice(2) !== mine)) });
    if (into.length) return [...into].sort((a, b) => Number(String(b.id).startsWith("h:")) - Number(String(a.id).startsWith("h:")));
    if (id.startsWith("a:")) return closestCenter({ ...args, droppableContainers: only((c) => c.startsWith("a:") && parseAid(c).slot === slot) });
    return closestCenter({ ...args, droppableContainers: only((c) => c.startsWith("p:") && containerOf(c.slice(2)) === mine) });
  };

export function Sidebar({ groups, rateLimits, view, todayCost, onSelect, onNew, onFloatView, onMoveTop, spaces, onMoveAgent, onResetOrder, actions, onClearEnded, queues, unseen, artifactCount, requests, onCollapse, onShortcuts, renaming, scheduledCount = 0, update, lite, selectedIds, header,
  pluginBehind,
  unplugged,
  sort }: Props) {
  const [compactRows, toggleCompact] = useCompactRows();
  const newArtifacts = Object.values(unseen).reduce((n, x) => n + x, 0);
  // Stale ones (agents gone, quiet for a day) do not count: nobody is waiting on them.
  const [active, setActive] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);
  const [folded, toggleFolded] = useFolded();
  // The project whose name is being typed, and the one whose color picker is open.
  const [editingSpace, setEditingSpace] = useState<string | null>(null);
  const [coloring, setColoring] = useState<string | null>(null);
  const tree = spaces.tree;
  const bySlot = new Map(groups.map((g) => [slotOf(g), g]));
  const containerOf = (slot: string) => bySlot.get(slot)?.space ?? "";
  const spaceList = tree.flatMap((n) => (n.kind === "space" ? [n.space] : []));
  const nameOf = (id: string) => spaceList.find((s) => s.id === id)?.name ?? "";
  const topKeys = tree.map((n) => (n.kind === "group" ? n.group.key : spaceKey(n.space.id)));
  const topIds = tree.map((n) => (n.kind === "group" ? pid(slotOf(n.group)) : sid(n.space.id)));
  const collision = collisionFor(containerOf, new Set(tree.flatMap((n) => (n.kind === "group" ? [slotOf(n.group)] : []))));
  const newSpace = () => setEditingSpace(spaces.create("New project"));
  // Preview screenshots open the first project's color and logo with OPENADMIRAL_TIP=appearance.
  const firstSpace = tree.find((n) => n.kind === "space");
  const firstSpaceId = firstSpace?.kind === "space" ? firstSpace.space.id : undefined;
  useEffect(() => {
    const onTip = (e: Event) => (e as CustomEvent).detail === "appearance" && firstSpaceId && setColoring(firstSpaceId);
    window.addEventListener("openadmiral:tip", onTip);
    return () => window.removeEventListener("openadmiral:tip", onTip);
  }, [firstSpaceId]);
  // Just below a project: where a group taken out of it lands.
  const below = (space: string) => topKeys[topKeys.indexOf(spaceKey(space)) + 1];
  // Over a project to drop into it, the lists hold still, so the card stays under the pointer.
  const still = !!overId && (overId.startsWith("s:") || overId.startsWith("h:")) && !active?.startsWith("s:");

  /** Moves a group: the whole folder when it is where the folder belongs, else just these agents. */
  const moveGroup = (g: Group, target: string) => {
    const here = g.space ?? "";
    if (target === here) return;
    const keys = g.agents.map(agentKeyOf);
    if (here === spaces.homeOf(g.key)) spaces.place(g.key, target || null, target ? undefined : here ? below(here) : undefined, keys);
    else spaces.placeAgents(g.key, keys, target);
  };

  const sensors = useSensors(
    // A few pixels of travel before a drag starts, so a click still selects.
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    // Space picks up and drops, arrows move, Esc cancels; Enter stays a click.
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
      keyboardCodes: { start: [KeyboardCode.Space], cancel: [KeyboardCode.Esc], end: [KeyboardCode.Space] },
    }),
  );

  const onDragStart = (e: DragStartEvent) => setActive(String(e.active.id));
  const onDragOver = (e: DragOverEvent) => setOverId(e.over ? String(e.over.id) : null);
  const onDragEnd = (e: DragEndEvent) => {
    setActive(null);
    setOverId(null);
    const from = String(e.active.id);
    const to = e.over ? String(e.over.id) : null;
    if (!to || from === to) return;
    // Where a drop on a project's card or header sends it: in, or out of its own.
    const intoOf = (here: string) => (to.startsWith("h:") ? (to.slice(2) === here ? "" : to.slice(2)) : to.startsWith("s:") ? to.slice(2) : null);
    if (from.startsWith("s:")) {
      const over = to.startsWith("a:") ? pid(parseAid(to).slot) : to;
      const topOf = (cid: string) => (cid.startsWith("s:") ? spaceKey(cid.slice(2)) : containerOf(cid.slice(2)) ? spaceKey(containerOf(cid.slice(2))) : (bySlot.get(cid.slice(2))?.key ?? ""));
      if (over.startsWith("s:") || over.startsWith("p:")) onMoveTop(spaceKey(from.slice(2)), topOf(over));
      return;
    }
    if (from.startsWith("p:")) {
      const g = bySlot.get(from.slice(2));
      if (!g) return;
      const here = g.space ?? "";
      const into = intoOf(here);
      if (into !== null) return moveGroup(g, into);
      const other = to.startsWith("p:") ? bySlot.get(to.slice(2)) : undefined;
      if (!other || (other.space ?? "") !== here) return;
      if (!here) return onMoveTop(g.key, other.key);
      // Within a project: like a list move, it lands where the other was.
      const node = tree.find((n) => n.kind === "space" && n.space.id === here);
      const visible = node?.kind === "space" ? node.groups.map((x) => x.key) : [];
      const a = visible.indexOf(g.key), b = visible.indexOf(other.key);
      if (a === -1 || b === -1) return;
      visible.splice(a, 1);
      visible.splice(b, 0, g.key);
      spaces.arrange(here, visible);
      return;
    }
    const src = parseAid(from);
    const g = bySlot.get(src.slot);
    const agent = g?.agents.find((x) => x.id === src.agentId);
    if (!g || !agent) return;
    const into = intoOf(g.space ?? "");
    if (into !== null) return spaces.placeAgents(g.key, [agentKeyOf(agent)], into);
    if (!to.startsWith("a:")) return;
    const dst = parseAid(to);
    if (dst.slot !== src.slot) return;
    const a = g.agents.findIndex((x) => x.id === src.agentId), b = g.agents.findIndex((x) => x.id === dst.agentId);
    if (a !== -1 && b !== -1) onMoveAgent(src.slot, a, b);
  };

  const menus = listMenus(actions, { onClearEnded, onResetOrder, onNewSpace: newSpace });
  /** Move to each other project, to a new one, or out of its own. */
  const moveEntries = (here: string, move: (target: string) => void, newName: string) => [
    ...spaceList.filter((s) => s.id !== here).map((s) => ({ text: `Move to ${s.name}`, action: () => move(s.id) })),
    {
      text: "Move to New Project…",
      action: () => {
        const id = spaces.create(newName, [], here ? spaceKey(here) : undefined);
        move(id);
        setEditingSpace(id);
      },
    },
    ...(here ? [{ text: `Remove from ${nameOf(here)}`, action: () => move("") }] : []),
  ];
  const groupMenu = (e: React.MouseEvent, g: Group) => {
    e.preventDefault();
    e.stopPropagation();
    const prefix = g.label.match(/^([a-z0-9]+)[-_]/i)?.[1];
    const entries: MenuEntry[] = [
      { id: `group:new:${g.key}`, text: `New Agent in ${g.label}`, action: () => onNew(g.key) },
      { separator: true },
      ...moveEntries(g.space ?? "", (t) => moveGroup(g, t), prefix ? prefixName(prefix) : g.label).map((x, i) => ({ id: `group:move:${i}`, ...x })),
    ];
    void popupMenu(entries);
  };
  const agentMenu = (e: React.MouseEvent, a: Agent, g: Group) => {
    e.preventDefault();
    e.stopPropagation();
    openAgentMenu(a, actions, [...moveEntries(g.space ?? "", (t) => spaces.placeAgents(g.key, [agentKeyOf(a)], t), "New project"), { text: "Reset Order", action: onResetOrder }]);
  };
  // A folder shown as its one agent: the agent's menu, and the folder's "New Agent in …".
  const soloMenu = (e: React.MouseEvent, a: Agent, g: Group) => {
    e.preventDefault();
    e.stopPropagation();
    openAgentMenu(a, actions, [
      { text: `New Agent in ${g.label}`, action: () => onNew(g.key) },
      ...moveEntries(g.space ?? "", (t) => moveGroup(g, t), g.label),
      { text: "Reset Order", action: onResetOrder },
    ]);
  };
  const spaceMenu = (e: React.MouseEvent, s: Space) => {
    e.preventDefault();
    e.stopPropagation();
    void popupMenu([
      { id: "space:rename", text: "Rename…", action: () => setEditingSpace(s.id) },
      { id: "space:color", text: "Color and Logo…", action: () => setColoring(s.id) },
      { separator: true },
      { id: "space:delete", text: `Delete “${s.name}”`, action: () => spaces.remove(s.id) },
    ]);
  };
  const suggestion = spaces.suggestions[0];

  const renderGroup = (g: Group, inside?: Space, prefix?: string) =>
    // One agent in the folder: its row alone, in the folder's color; it drags as the folder did.
    g.agents.length === 1 ? (
      <SoloGroup
        key={slotOf(g)}
        group={g}
        nested={!!inside}
        still={still}
        n={numbers.get(g.agents[0].id)!}
        queued={pending(queues[g.agents[0].id]).length}
        request={g.agents[0].cli ? requests[g.agents[0].id] : undefined}
        selected={selectedIds ? selectedIds.includes(g.agents[0].id) : view?.kind === "agent" && view.id === g.agents[0].id}
        onSelect={(e) => onSelect({ kind: "agent", id: g.agents[0].id }, openHow(e))}
        onMenu={(e) => soloMenu(e, g.agents[0], g)}
        editor={renaming?.id === g.agents[0].id ? <NameEditor value={g.agents[0].name} onSave={(name) => renaming.save(g.agents[0], name)} onCancel={renaming.cancel} className="text-sm" /> : undefined}
      />
    ) : (
    <SortableGroup
      key={slotOf(g)}
      group={g}
      label={prefix && g.label.startsWith(prefix) ? g.label.slice(prefix.length) : undefined}
      nested={!!inside}
      still={still}
      folded={folded.has(slotOf(g))}
      onFold={() => toggleFolded(slotOf(g))}
      onNew={() => onNew(g.key)}
      onMenu={(e) => groupMenu(e, g)}
    >
      <SortableContext items={g.agents.map((a) => aid(slotOf(g), a.id))} strategy={verticalListSortingStrategy}>
        {g.agents.map((a) => (
          <SortableAgent
            key={a.id}
            id={aid(slotOf(g), a.id)}
            agent={a}
            n={numbers.get(a.id)!}
            queued={pending(queues[a.id]).length}
            request={a.cli ? requests[a.id] : undefined}
            selected={selectedIds ? selectedIds.includes(a.id) : view?.kind === "agent" && view.id === a.id}
            still={still}
            onSelect={(e) => onSelect({ kind: "agent", id: a.id }, openHow(e))}
            onMenu={(e) => agentMenu(e, a, g)}
            editor={renaming?.id === a.id ? <NameEditor value={a.name} onSave={(name) => renaming.save(a, name)} onCancel={renaming.cancel} className="text-sm" /> : undefined}
          />
        ))}
      </SortableContext>
    </SortableGroup>
    );

  // ⌘1–9 count agents in the order drawn.
  const recent = sort?.mode === "recent";
  const numbers = new Map<string, number>();
  (recent ? sort!.recent : groups.flatMap((g) => g.agents)).forEach((a, i) => numbers.set(a.id, i + 1));
  const activeGroup = active?.startsWith("p:") ? bySlot.get(active.slice(2)) : undefined;
  const activeSpace = active?.startsWith("s:") ? tree.find((n): n is Extract<TreeNode, { kind: "space" }> => n.kind === "space" && sid(n.space.id) === active) : undefined;
  // The project the dragged group or agent is in: its header takes it out, the others in.
  const draggedFrom = active?.startsWith("p:") ? containerOf(active.slice(2)) : active?.startsWith("a:") ? containerOf(parseAid(active).slot) : null;
  const activeAgent = active?.startsWith("a:") ? groups.flatMap((g) => g.agents).find((a) => a.id === parseAid(active).agentId) : undefined;

  return (
    <aside className="flex h-full w-[272px] shrink-0 flex-col">
      {/* Title bar: the traffic lights sit at the left of this strip. */}
      <div data-tauri-drag-region className="flex h-[52px] shrink-0 items-center justify-end gap-1 pr-3 pl-20">
        <Tip side="bottom" content={<TipLabel label="Hide the sidebar" kbd="⌘0" />}>
          <button
            onClick={onCollapse}
            aria-label="Hide the sidebar"
            className="inline-flex size-7 items-center justify-center rounded-lg text-ink-2 transition-all duration-200 hover:bg-line-strong hover:text-ink focus:outline-none focus:ring-2 focus:ring-brand-500"
          >
            <SidebarMinimalisticLinearIcon size={17} className="-scale-x-100" />
          </button>
        </Tip>
        {!lite && (
        <Tip side="bottom" content={<TipLabel label="New agent" kbd="⌘N" />}>
          <button
            onClick={() => onNew()}
            aria-label="New agent"
            className="inline-flex size-7 items-center justify-center rounded-lg text-ink-2 transition-all duration-200 hover:bg-line-strong hover:text-ink focus:outline-none focus:ring-2 focus:ring-brand-500"
          >
            <AddLinearIcon size={18} />
          </button>
        </Tip>
        )}
      </div>

      {header && <div className="px-3">{header}</div>}
      {!lite && !header && (
      <nav className="px-3">
        {view?.kind !== "agent" && (
          <NavItem active={view?.kind === "projects"} onClick={() => onSelect({ kind: "projects" })} onFloat={() => onSelect({ kind: "projects" })} icon={WidgetLinearIcon} label="Projects" kbd="⇧⌘P" />
        )}
        <NavItem active={view?.kind === "agents"} onClick={() => onSelect({ kind: "agents" })} onFloat={() => onFloatView("agents")} icon={StructureLinearIcon} label="Agents" kbd="⌘E" />
        <NavItem active={view?.kind === "queue"} onClick={() => onSelect({ kind: "queue" })} onFloat={() => onFloatView("queue")} icon={PlaylistMinimalisticLinearIcon} label="Up next" kbd="⌘J">
          {scheduledCount > 0 && (
            <span title={`${scheduledCount} pending`} className="rounded-full bg-brand-500/15 px-1.5 text-[10px] font-semibold leading-4 text-brand-700 tabular dark:text-brand-300">
              {scheduledCount}
            </span>
          )}
        </NavItem>
        <NavItem active={view?.kind === "costs"} onClick={() => onSelect({ kind: "costs" })} onFloat={() => onFloatView("costs")} icon={DollarLinearIcon} label="Costs" kbd="⌘U" />
        <NavItem active={view?.kind === "artifacts"} onClick={() => onSelect({ kind: "artifacts" })} onFloat={() => onFloatView("artifacts")} icon={GalleryLinearIcon} label="Artifacts" kbd="⌘G">
          {newArtifacts > 0 ? (
            <span title={`${newArtifacts} new artifact${newArtifacts > 1 ? "s" : ""}`} className="rounded-full bg-brand-500/15 px-1.5 text-[10px] font-semibold leading-4 whitespace-nowrap text-brand-700 tabular dark:text-brand-300">
              {newArtifacts} new
            </span>
          ) : (
            artifactCount > 0 && <span className="text-[11px] text-ink-3 tabular">{artifactCount}</span>
          )}
        </NavItem>
      </nav>
      )}

      <CompactRows.Provider value={compactRows}>
      <div className="mt-4 min-h-0 flex-1 overflow-y-auto px-3 pb-4" onContextMenu={menus.empty}>
        {groups.length > 0 && sort && (
          <div className="mb-2 flex items-center justify-between px-1.5">
            <span className="text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-3">Agents</span>
            {!recent && !header && (
              <Tip side="bottom" content={<TipLabel label="New project" />}>
                <button
                  onClick={newSpace}
                  aria-label="New project"
                  className="mr-auto ml-1.5 inline-flex size-6 items-center justify-center rounded-md text-ink-3 transition-colors hover:bg-line-strong hover:text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
                >
                  <AddFolderLinearIcon size={14} />
                </button>
              </Tip>
            )}
            <Tip side="bottom" content={<TipLabel label={compactRows ? "Show agents in full" : "One line per agent"} />}>
              <button
                onClick={toggleCompact}
                aria-label={compactRows ? "Show agents in full" : "One line per agent"}
                aria-pressed={compactRows}
                className={cn("mr-1 inline-flex size-6 items-center justify-center rounded-md transition-colors hover:bg-line-strong hover:text-ink", compactRows ? "text-ink" : "text-ink-3")}
              >
                {compactRows ? <ListLinearIcon size={14} /> : <ListCollapseMinimalisticLinearIcon size={14} />}
              </button>
            </Tip>
            <div className="flex rounded-md bg-line p-0.5 text-[11px]" role="radiogroup" aria-label="Order the agents">
              {(["order", "recent"] as const).map((m) => (
                <button
                  key={m}
                  role="radio"
                  aria-checked={sort.mode === m}
                  onClick={() => sort.set(m)}
                  title={m === "order" ? "By project, in the order you arranged" : "By last activity, the ones that need you first"}
                  className={cn("rounded px-2 py-0.5 font-medium transition-colors", sort.mode === m ? "bg-canvas text-ink shadow-sm dark:bg-white/10" : "text-ink-3 hover:text-ink-2")}
                >
                  {m === "order" ? "My order" : "Recent"}
                </button>
              ))}
            </div>
          </div>
        )}
        {recent && (
          <div>
            {sort!.recent.map((a) => (
              <div key={a.id} className="mb-0.5" onContextMenu={(e) => menus.agent(e, a)}>
                {renaming?.id === a.id ? (
                  <div className="flex items-center gap-2.5 rounded-lg bg-canvas px-2.5 py-2 ring-1 ring-line-strong dark:bg-white/[0.07]">
                    <StatusIcon status={a.status} />
                    <NameEditor value={a.name} onSave={(name) => renaming.save(a, name)} onCancel={renaming.cancel} className="text-sm" />
                  </div>
                ) : (
                  <AgentRow
                    agent={a}
                    n={numbers.get(a.id)!}
                    queued={pending(queues[a.id]).length}
                    request={a.cli ? requests[a.id] : undefined}
                    selected={selectedIds ? selectedIds.includes(a.id) : view?.kind === "agent" && view.id === a.id}
                    onSelect={(e) => onSelect({ kind: "agent", id: a.id }, openHow(e))}
                    recent={{ at: lastActivity(a), now: sort!.now }}
                  />
                )}
              </div>
            ))}
            <p className="mt-2 px-2 text-[11px] text-ink-3">Switch to My order to arrange them by hand.</p>
          </div>
        )}
        {groups.length === 0 && (
          <div className="mx-1 mt-6 rounded-xl border border-dashed border-line-strong p-4 text-center text-xs leading-relaxed text-ink-3">
            No agents yet. Start one with <span className="font-semibold text-ink-2">+</span>, or open Claude Code with the OpenAdmiral plugin.
          </div>
        )}
        {!recent && (
        <DndContext
          sensors={sensors}
          collisionDetection={collision}
          modifiers={[restrictToVerticalAxis, restrictToFirstScrollableAncestor]}
          onDragStart={onDragStart}
          onDragOver={onDragOver}
          onDragEnd={onDragEnd}
          onDragCancel={() => {
            setActive(null);
            setOverId(null);
          }}
          autoScroll={{ threshold: { x: 0, y: 0.15 }, acceleration: 8 }}
        >
          {suggestion && !header && (
            <SpaceSuggestion
              name={suggestion.name}
              labels={suggestion.labels}
              onCreate={() => spaces.create(suggestion.name, suggestion.keys, suggestion.keys[0])}
              onDismiss={() => spaces.dismiss(suggestion.name)}
            />
          )}
          <SortableContext items={topIds} strategy={verticalListSortingStrategy}>
            {tree.map((n) => {
              if (n.kind === "group") return renderGroup(n.group);
              const prefix = sharedPrefix(n.groups.map((g) => g.label));
              const sp = n.space;
              return (
                <SortableSpace
                  key={sp.id}
                  node={n}
                  folded={folded.has(spaceKey(sp.id))}
                  onFold={() => toggleFolded(spaceKey(sp.id))}
                  onMenu={(e) => spaceMenu(e, sp)}
                  editing={editingSpace === sp.id}
                  onRename={(name) => {
                    setEditingSpace(null);
                    if (name.trim()) spaces.update(sp.id, { name: name.trim() });
                  }}
                  onCancelRename={() => setEditingSpace(null)}
                  coloring={coloring === sp.id}
                  onColoring={(on) => setColoring(on ? sp.id : null)}
                  onStyle={(patch) => spaces.update(sp.id, patch)}
                  still={still}
                  drop={draggedFrom === null ? undefined : draggedFrom === sp.id ? (overId === hid(sp.id) ? "out" : undefined) : overId === hid(sp.id) || overId === sid(sp.id) ? "in" : undefined}
                >
                  <SortableContext items={n.groups.map((g) => pid(slotOf(g)))} strategy={verticalListSortingStrategy}>
                    {n.groups.map((g) => renderGroup(g, sp, prefix))}
                  </SortableContext>
                </SortableSpace>
              );
            })}
          </SortableContext>
          <DragOverlay dropAnimation={{ duration: 180, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" }}>
            {activeSpace ? (
              <div className="rounded-xl bg-canvas/95 p-1 shadow-xl ring-1 ring-line-strong backdrop-blur dark:bg-[#1d2026]/95">
                <SpaceHeader node={activeSpace} lifted />
              </div>
            ) : activeGroup ? (
              <div className="rounded-xl bg-canvas/95 px-1 py-1 shadow-xl ring-1 ring-line-strong backdrop-blur dark:bg-[#1d2026]/95">
                {activeGroup.agents.length > 1 && <GroupHeader group={activeGroup} lifted />}
                {activeGroup.agents.map((a) => (
                  <AgentRow key={a.id} agent={a} n={numbers.get(a.id)!} />
                ))}
              </div>
            ) : activeAgent ? (
              <div className="rounded-lg bg-canvas shadow-xl ring-1 ring-line-strong dark:bg-[#1d2026]">
                <AgentRow agent={activeAgent} n={numbers.get(activeAgent.id)!} lifted />
              </div>
            ) : null}
          </DragOverlay>
        </DndContext>
        )}
      </div>
      </CompactRows.Provider>

      {!lite && (
      <footer className="shrink-0 border-t border-line px-5 pt-3.5 pb-2.5">
        {unplugged && unplugged.count > 0 && (
          <div className="mb-3 rounded-lg bg-brand-500/10 px-3 py-2 text-xs ring-1 ring-brand-500/25">
            <div className="font-semibold text-ink">
              {unplugged.count === 1 ? "1 session isn't" : `${unplugged.count} sessions aren't`} connected to OpenAdmiral
            </div>
            <div className="mt-0.5 text-ink-3">{unplugged.count === 1 ? "It needs" : "They need"} {unplugged.installed ? "/reload-plugins." : "the OpenAdmiral plugin."}</div>
            <button onClick={unplugged.open} className="mt-1 font-semibold text-brand-700 hover:underline dark:text-brand-300">
              How to connect
            </button>
          </div>
        )}
        {pluginBehind && pluginBehind.count > 0 && (
          <div className="mb-3 rounded-lg bg-amber-500/10 px-3 py-2 text-xs ring-1 ring-amber-500/25">
            <div className="font-semibold text-ink">
              {pluginBehind.count === 1 ? "1 session runs" : `${pluginBehind.count} sessions run`} an older OpenAdmiral plugin
            </div>
            <button onClick={pluginBehind.reload} className="mt-1 font-semibold text-amber-700 hover:underline dark:text-amber-300">
              Reload {pluginBehind.count === 1 ? "it" : "all"}
            </button>
          </div>
        )}
        {update && (
          <div className="mb-3 rounded-lg bg-brand-500/12 px-3 py-2 text-xs ring-1 ring-brand-500/25">
            <div className="font-semibold text-ink">OpenAdmiral {update.version} is available</div>
            <div className="mt-1 flex items-center gap-3">
              <button onClick={update.install} disabled={update.installing} className="font-semibold text-brand-700 hover:underline disabled:opacity-70 dark:text-brand-300">
                {update.installing ? "Installing…" : "Install & restart"}
              </button>
              <button onClick={() => void openUrl("https://openadmiral.com/releases")} className="text-ink-3 hover:text-ink hover:underline">
                What's new
              </button>
            </div>
          </div>
        )}
        <FooterStats todayCost={todayCost} rateLimits={rateLimits} onCosts={() => onSelect({ kind: "costs" })} onShortcuts={onShortcuts} />
      </footer>
      )}
    </aside>
  );
}

const LIMIT_SHORT: Record<string, string> = { five_hour: "5h", seven_day: "week", seven_day_opus: "opus" };

/**
 * Today's cost, the plan and the links, folded into one line that unfolds upwards,
 * over the agent list, while the pointer or the keyboard focus is on it. A plan
 * past 80% turns the line amber with the time to its reset, so it never hides.
 */
function FooterStats({ todayCost, rateLimits, onCosts, onShortcuts }: { todayCost?: number; rateLimits: Props["rateLimits"]; onCosts: () => void; onShortcuts: () => void }) {
  const [open, setOpen] = useState(false);
  const leave = useRef<ReturnType<typeof setTimeout>>(undefined);
  const show = () => {
    clearTimeout(leave.current);
    setOpen(true);
  };
  // A short delay on the way out, so crossing the edge does not flicker it.
  const hide = () => {
    clearTimeout(leave.current);
    leave.current = setTimeout(() => setOpen(false), 250);
  };
  useEffect(() => () => clearTimeout(leave.current), []);
  // Preview screenshots open it with OPENADMIRAL_TIP=footer.
  useEffect(() => {
    const onTip = (e: Event) => (e as CustomEvent).detail === "footer" && setOpen(true);
    window.addEventListener("openadmiral:tip", onTip);
    return () => window.removeEventListener("openadmiral:tip", onTip);
  }, []);
  const starred = useStarred();
  const live = rateLimits.filter((r) => !isReset(r.resetsAt));
  const hot = (r: (typeof live)[number]) => r.percentUsed >= 80;
  const links = (
    <>
      <button onClick={onShortcuts} className="flex items-center gap-1.5 rounded-md transition-colors hover:text-ink">
        <Kbd>⌘/</Kbd> Shortcuts
      </button>
      <span className="flex-1" />
      {!starred.done && (
        <button onClick={() => void starNow()} title="Star OpenAdmiral on GitHub" className="flex items-center gap-1 transition-colors hover:text-ink">
          <StarLinearIcon size={12} /> Star
        </button>
      )}
      {/* A new GitHub issue from the repo's form, type preset, versions filled in. */}
      <button onClick={() => void invoke("open_issue", { kind: "feedback" })} title="Share an idea or feedback (opens GitHub)" className="transition-colors hover:text-ink">
        Feedback
      </button>
      <button onClick={() => void invoke("open_issue", { kind: "bug" })} title="Report a bug (opens GitHub)" className="transition-colors hover:text-ink">
        Report a bug
      </button>
    </>
  );
  return (
    <div
      className="relative"
      onMouseEnter={show}
      onMouseLeave={hide}
      onFocus={show}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) hide();
      }}
    >
      <div className="flex items-center gap-2.5 text-[11.5px] text-ink-3">
        <button onClick={onCosts} title="Today's cost and your plan: open Costs" className="flex min-w-0 items-center gap-2 overflow-hidden tabular transition-colors hover:text-ink">
          {todayCost !== undefined && <span className="whitespace-nowrap font-semibold text-ink">{money(todayCost)}</span>}
          {live
            .filter((r) => LIMIT_SHORT[r.kind])
            .slice(0, 2)
            .map((r) => (
              <span key={r.kind} className={cn("whitespace-nowrap", hot(r) && "font-semibold text-amber-600 dark:text-amber-400")}>
                {LIMIT_SHORT[r.kind]} {Math.round(r.percentUsed)}%{hot(r) && r.resetsAt ? ` · ${until(r.resetsAt)}` : ""}
              </span>
            ))}
        </button>
        <span className="flex-1" />
        <button onClick={onShortcuts} aria-label="Keyboard shortcuts" title="Keyboard shortcuts (⌘/)" className="transition-colors hover:text-ink">
          <KeyboardLinearIcon size={14} />
        </button>
        {!starred.done && (
          <button onClick={() => void starNow()} aria-label="Star on GitHub" title="Star OpenAdmiral on GitHub" className="transition-colors hover:text-ink">
            <StarLinearIcon size={14} />
          </button>
        )}
        <button onClick={() => void invoke("open_issue", { kind: "feedback" })} aria-label="Send feedback" title="Share an idea or feedback (opens GitHub)" className="transition-colors hover:text-ink">
          <ChatLineLinearIcon size={14} />
        </button>
        <button onClick={() => void invoke("open_issue", { kind: "bug" })} aria-label="Report a bug" title="Report a bug (opens GitHub)" className="transition-colors hover:text-ink">
          <BugMinimalisticLinearIcon size={14} />
        </button>
      </div>
      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 6 }}
            transition={{ duration: 0.15 }}
            className="absolute -inset-x-5 -bottom-2.5 z-30 border-t border-line bg-panel px-5 pt-3.5 pb-2.5 shadow-[0_-12px_24px_rgb(0_0_0/0.18)] dark:bg-[#1d2026]"
          >
            {todayCost !== undefined && (
              <button onClick={onCosts} title="API-equivalent cost today" className="mb-3 flex w-full items-baseline justify-between text-left">
                <span className="text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-3">Today</span>
                <span className="text-sm font-semibold text-ink tabular">
                  {money(todayCost)} <span className="text-[10px] font-normal text-ink-3">API eq.</span>
                  <Info tip="What this usage would cost at Anthropic API prices; on the Max plan you don't pay it." align="right" className="ml-1" />
                </span>
              </button>
            )}
            {rateLimits.length > 0 && (
              <>
                <div className="mb-2.5 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-3">
                  Plan usage <Info id="plan-usage" tip="How much of your Max plan's 5-hour and weekly limits you have used; each resets at the time shown." align="left" />
                </div>
                <PlanMeters limits={rateLimits} />
              </>
            )}
            <div className={cn("flex items-center gap-3 text-[11px] text-ink-3", rateLimits.length > 0 && "mt-3")}>{links}</div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function NavItem({ active, onClick, onFloat, icon: Icon, label, kbd, children }: { active: boolean; onClick: () => void; onFloat: () => void; icon: typeof StructureLinearIcon; label: string; kbd: string; children?: React.ReactNode }) {
  return (
    <div className="group relative">
      <button
        onClick={onClick}
        className={cn("flex h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-sm text-ink-2 transition-all duration-200 hover:bg-line", active && "bg-line-strong text-ink")}
      >
        <Icon size={16} className={cn(active ? "text-brand-600 dark:text-brand-400" : "text-ink-3")} />
        <span className="flex-1 text-left">{label}</span>
        {children}
        <span className="transition-opacity group-focus-within:opacity-0 group-hover:opacity-0">
          <Kbd>{kbd}</Kbd>
        </span>
      </button>
      {/* Takes the shortcut's place on hover: a view in a window of its own. */}
      <Tip side="right" content={<TipLabel label={`Open ${label} in its own window`} />}>
        <button
          onClick={onFloat}
          aria-label={`Open ${label} in its own window`}
          className="absolute top-1 right-1.5 inline-flex size-6 items-center justify-center rounded-md text-ink-3 opacity-0 transition-opacity hover:bg-line-strong hover:text-ink focus:opacity-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 group-hover:opacity-100"
        >
          <MaximizeSquare3LinearIcon size={14} />
        </button>
      </Tip>
    </div>
  );
}

/** Where the dragged item will land: a dashed slot in brand color. */
const DROP_SLOT = "rounded-lg outline-2 outline-dashed -outline-offset-2 outline-brand-500/60 bg-brand-500/[0.06] [&>*]:opacity-0";

/** Folded projects, remembered across launches (this webview's storage). */
const FOLDED = "openadmiral.sidebar.folded";
export function useFolded(): [Set<string>, (key: string) => void] {
  const [folded, setFolded] = useState<Set<string>>(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem(FOLDED) ?? "[]") as string[]);
    } catch {
      return new Set();
    }
  });
  const toggle = (key: string) =>
    setFolded((prev) => {
      const next = new Set(prev);
      if (!next.delete(key)) next.add(key);
      try {
        localStorage.setItem(FOLDED, JSON.stringify([...next]));
      } catch {
        // Not remembered; the fold still applies now.
      }
      return next;
    });
  return [folded, toggle];
}

/** A folder: its header, then its agents indented behind a rail in the folder's color. */
function SortableGroup({ group, label, nested, still, folded, onFold, onNew, onMenu, children }: { group: Group; label?: string; nested?: boolean; still?: boolean; folded: boolean; onFold: () => void; onNew: () => void; onMenu: (e: React.MouseEvent) => void; children: React.ReactNode }) {
  const { setNodeRef, setActivatorNodeRef, attributes, listeners, transform, transition, isDragging } = useSortable({ id: pid(slotOf(group)) });
  return (
    <section
      ref={setNodeRef}
      onContextMenu={onMenu}
      style={{ transform: still ? undefined : CSS.Translate.toString(transform), transition }}
      className={cn(
        nested
          ? "mt-1 first:mt-0"
          : "mt-2 border-t border-line pt-2 first:mt-0 first:border-t-0 first:pt-0 [[data-space]+&]:mt-3 [[data-space]+&]:border-t-0 [[data-space]+&]:pt-0",
        isDragging && DROP_SLOT,
      )}
    >
      <GroupHeader group={group} label={label} folded={folded} onFold={onFold} onNew={onNew} handle={{ ref: setActivatorNodeRef, ...attributes, ...listeners }} />
      {!folded && (
        <div className={cn("border-l-2", nested ? "ml-[9px] pl-0.5" : "ml-[13px] pl-1.5")} style={{ borderColor: `color-mix(in srgb, ${projectColor(group.label)} 45%, transparent)` }}>
          {children}
        </div>
      )}
    </section>
  );
}

/** A folder with one agent: the agent's row, the folder's color on its left edge, its name beside the agent's when they differ. */
function SoloGroup({ group, nested, still, n, queued, request, selected, onSelect, onMenu, editor }: { group: Group; nested?: boolean; still?: boolean; n: number; queued: number; request?: AdmiralRequest; selected: boolean; onSelect: (e?: React.MouseEvent) => void; onMenu: (e: React.MouseEvent) => void; editor?: React.ReactNode }) {
  const { setNodeRef, attributes, listeners, transform, transition, isDragging } = useSortable({ id: pid(slotOf(group)) });
  const agent = group.agents[0];
  const row = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (selected) row.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [selected]);
  const folder = projectLabel(group.label);
  return (
    <section
      ref={(el) => {
        setNodeRef(el);
        row.current = el;
      }}
      onContextMenu={onMenu}
      style={{ transform: still ? undefined : CSS.Translate.toString(transform), transition }}
      className={cn(nested ? "mt-0.5 first:mt-0" : "mt-1 first:mt-0", isDragging && DROP_SLOT)}
    >
      <div className="border-l-2 pl-1" style={{ borderColor: `color-mix(in srgb, ${projectColor(group.label)} 70%, transparent)` }}>
        {editor ? (
          <div className="flex items-center gap-2.5 rounded-lg bg-canvas px-2.5 py-2 ring-1 ring-line-strong dark:bg-white/[0.07]">
            <StatusIcon status={agent.status} />
            {editor}
          </div>
        ) : (
          <AgentRow agent={agent} n={n} queued={queued} request={request} selected={selected} onSelect={onSelect} handle={{ ...attributes, ...listeners }} folder={folder !== agent.name ? folder : undefined} />
        )}
      </div>
    </section>
  );
}

function GroupHeader({ group, label: shown, folded, onFold, onNew, handle, lifted }: { group: Group; label?: string; folded?: boolean; onFold?: () => void; onNew?: () => void; handle?: HTMLAttributes<HTMLDivElement> & { ref?: (el: HTMLElement | null) => void }; lifted?: boolean }) {
  const { ref, ...rest } = handle ?? {};
  // Folded away, an agent waiting on you still shows on its project.
  const waiting = folded && group.agents.some((a) => a.status === "waiting");
  return (
    <div
      ref={ref}
      {...rest}
      aria-label={`${group.label} project. Press space to reorder.`}
      className={cn(
        "group/project mb-1 flex items-center gap-2 rounded-md px-1.5 py-1 outline-none focus-visible:ring-2 focus-visible:ring-brand-500",
        handle && "cursor-grab active:cursor-grabbing",
        lifted && "cursor-grabbing",
      )}
    >
      {onFold ? (
        <button
          type="button"
          onClick={onFold}
          onPointerDown={(e) => e.stopPropagation()}
          aria-label={folded ? `Show ${group.label}'s agents` : `Hide ${group.label}'s agents`}
          aria-expanded={!folded}
          className="-m-1 rounded p-1 text-ink-3 transition-colors hover:text-ink"
        >
          <AltArrowDownLinearIcon size={12} className={cn("transition-transform duration-150", folded && "-rotate-90")} />
        </button>
      ) : (
        <span className="w-2.5" />
      )}
      <span className="size-2 shrink-0 rounded-full" style={{ background: projectColor(group.label) }} />
      <h3 className="truncate text-[13px] font-semibold text-ink" title={group.label}>
        {shown ?? projectLabel(group.label)}
      </h3>
      {waiting && <span title="An agent here needs you" className="size-1.5 shrink-0 rounded-full bg-amber-500" />}
      <span className="ml-auto" />
      {onNew && (
        <Tip side="bottom" content={<TipLabel label={`New agent in ${projectLabel(group.label)}`} />}>
          <button
            type="button"
            onClick={onNew}
            onPointerDown={(e) => e.stopPropagation()}
            aria-label={`New agent in ${group.label}`}
            className="-my-1 inline-flex size-5 items-center justify-center rounded text-ink-3 opacity-0 transition-all duration-150 hover:bg-line-strong hover:text-ink focus:opacity-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 group-hover/project:opacity-100"
          >
            <AddLinearIcon size={13} />
          </button>
        </Tip>
      )}
      <span className="rounded-full bg-line px-1.5 text-[10px] leading-4 text-ink-3 tabular">{group.agents.length}</span>
    </div>
  );
}

type SpaceNode = Extract<TreeNode, { kind: "space" }>;

/** A tint of a project's color, for its card, rail and borders. */
const tint = (color: string, pct: number) => `color-mix(in srgb, ${color} ${pct}%, transparent)`;

/**
 * A project the person made: a card in its color holding its folders. Its header drags the
 * whole card; a folder dropped on the header moves in (or, from inside, out).
 */
function SortableSpace({
  node,
  folded,
  onFold,
  onMenu,
  editing,
  onRename,
  onCancelRename,
  coloring,
  onColoring,
  onStyle,
  drop,
  still,
  children,
}: {
  node: SpaceNode;
  folded: boolean;
  onFold: () => void;
  onMenu: (e: React.MouseEvent) => void;
  editing: boolean;
  onRename: (name: string) => void;
  onCancelRename: () => void;
  coloring: boolean;
  onColoring: (on: boolean) => void;
  onStyle: (patch: { color?: string; icon?: string | null }) => void;
  drop?: "in" | "out";
  still?: boolean;
  children: React.ReactNode;
}) {
  const { space } = node;
  const { setNodeRef, setActivatorNodeRef, attributes, listeners, transform, transition, isDragging } = useSortable({ id: sid(space.id) });
  return (
    <section
      ref={setNodeRef}
      onContextMenu={onMenu}
      style={{
        transform: still ? undefined : CSS.Translate.toString(transform),
        transition: `${transition ?? "transform 200ms ease"}, box-shadow 150ms, background 150ms`,
        background: `linear-gradient(180deg, ${tint(space.color, drop === "in" ? 18 : 9)}, ${tint(space.color, drop === "in" ? 8 : 3)})`,
        boxShadow: drop === "in" ? `inset 0 0 0 2px ${tint(space.color, 75)}, 0 0 0 4px ${tint(space.color, 15)}` : `inset 0 0 0 1px ${tint(space.color, 22)}`,
      }}
      data-space=""
      className={cn("mt-3 rounded-xl p-[3px] first:mt-0", isDragging && DROP_SLOT)}
    >
      <SpaceHeader
        node={node}
        folded={folded}
        onFold={onFold}
        editing={editing}
        onRename={onRename}
        onCancelRename={onCancelRename}
        coloring={coloring}
        onColoring={onColoring}
        onStyle={onStyle}
        drop={drop}
        handle={{ ref: setActivatorNodeRef, ...attributes, ...listeners }}
      />
      <AnimatePresence initial={false}>
        {!folded && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.18, ease: [0.2, 0.8, 0.2, 1] }}
            className="overflow-hidden"
          >
            <div className="px-0.5 pt-0.5 pb-0.5">
              {node.groups.length ? (
                children
              ) : (
                <div className="mx-1 mb-1 rounded-lg border border-dashed px-3 py-2.5 text-center text-[11px] leading-relaxed text-ink-3" style={{ borderColor: tint(space.color, 35) }}>
                  Drag agents or groups here, or right-click one and choose <span className="font-semibold text-ink-2">Move to {space.name}</span>.
                </div>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </section>
  );
}

function SpaceHeader({
  node,
  folded,
  onFold,
  editing,
  onRename,
  onCancelRename,
  coloring,
  onColoring,
  onStyle,
  drop,
  handle,
  lifted,
}: {
  node: SpaceNode;
  folded?: boolean;
  onFold?: () => void;
  editing?: boolean;
  onRename?: (name: string) => void;
  onCancelRename?: () => void;
  coloring?: boolean;
  onColoring?: (on: boolean) => void;
  onStyle?: (patch: { color?: string; icon?: string | null }) => void;
  drop?: "in" | "out";
  handle?: HTMLAttributes<HTMLDivElement> & { ref?: (el: HTMLElement | null) => void };
  lifted?: boolean;
}) {
  const { space, groups } = node;
  const { setNodeRef } = useDroppable({ id: hid(space.id), disabled: lifted });
  const { ref, ...rest } = handle ?? {};
  const agents = groups.flatMap((g) => g.agents);
  const working = agents.filter((a) => a.status === "working").length;
  const waiting = agents.filter((a) => a.status === "waiting").length;
  const target = drop;
  return (
    <div
      ref={(el) => {
        setNodeRef(el);
        ref?.(el);
      }}
      {...(editing ? {} : rest)}
      aria-label={`${space.name} project. Press space to reorder.`}
      className={cn(
        "group/space relative flex items-center gap-2 rounded-lg px-1.5 py-1.5 outline-none transition-[background,box-shadow] duration-150 focus-visible:ring-2 focus-visible:ring-brand-500",
        handle && !editing && "cursor-grab active:cursor-grabbing",
        lifted && "cursor-grabbing",
      )}
      style={target === "out" ? { background: tint(space.color, 16), boxShadow: `inset 0 0 0 1.5px ${tint(space.color, 70)}` } : undefined}
    >
      {onFold ? (
        <button
          type="button"
          onClick={onFold}
          onPointerDown={(e) => e.stopPropagation()}
          aria-label={folded ? `Show ${space.name}` : `Hide ${space.name}`}
          aria-expanded={!folded}
          className="-m-1 rounded p-1 text-ink-3 transition-colors hover:text-ink"
        >
          <AltArrowDownLinearIcon size={12} className={cn("transition-transform duration-150", folded && "-rotate-90")} />
        </button>
      ) : (
        <span className="w-2.5" />
      )}
      <button
        type="button"
        onClick={() => onColoring?.(!coloring)}
        onPointerDown={(e) => e.stopPropagation()}
        data-appearance-toggle=""
        aria-label={`${space.name}'s color and logo`}
        title="Color and logo"
        className="shrink-0 rounded-[7px] transition-transform duration-150 hover:scale-105"
      >
        <SpaceTile space={space} />
      </button>
      {editing && onRename && onCancelRename ? (
        <NameEditor value={space.name} onSave={onRename} onCancel={onCancelRename} className="text-[13px]" />
      ) : (
        <h3 className="min-w-0 truncate text-[13.5px] font-semibold tracking-[-0.01em] text-ink">{space.name}</h3>
      )}
      {!editing && (
        <>
          <span className="ml-auto" />
          {target ? (
            <span className="shrink-0 text-[10.5px] font-semibold" style={{ color: space.color }}>
              {drop === "in" ? "Move here" : "Move out"}
            </span>
          ) : (
            <>
              {working > 0 && (
                <span title={`${working} working`} className="flex shrink-0 items-center gap-1 text-[10.5px] font-medium text-ink-3 tabular">
                  <span className="relative flex size-1.5">
                    <span className="absolute inset-0 animate-ping rounded-full bg-brand-500/60" />
                    <span className="relative size-1.5 rounded-full bg-brand-500" />
                  </span>
                  {working}
                </span>
              )}
              {waiting > 0 && (
                <span title={`${waiting} need${waiting === 1 ? "s" : ""} you`} className="rounded-full bg-amber-500/15 px-1.5 text-[10px] font-semibold leading-4 text-amber-700 tabular dark:text-amber-300">
                  {waiting}
                </span>
              )}
              <span className="rounded-full px-1.5 text-[10px] leading-4 text-ink-3 tabular" style={{ background: tint(space.color, 14) }}>
                {agents.length}
              </span>
            </>
          )}
        </>
      )}
      <AnimatePresence>{coloring && onStyle && <SpaceAppearance space={space} onStyle={onStyle} onClose={() => onColoring?.(false)} />}</AnimatePresence>
    </div>
  );
}

/** A project's mark: its logo on white, else its initial on its color. */
export function SpaceTile({ space }: { space: Space }) {
  if (space.icon)
    return (
      <span className="grid size-[22px] place-items-center overflow-hidden rounded-[7px] bg-white p-[3px] shadow-[0_1px_2px_rgb(0_0_0/0.2)]" style={{ boxShadow: `0 0 0 1px ${tint(space.color, 45)}, 0 1px 2px rgb(0 0 0 / 0.2)` }}>
        <img src={space.icon} alt="" draggable={false} className="size-full object-contain" />
      </span>
    );
  return (
    <span
      className="grid size-[22px] place-items-center rounded-[7px] text-[11px] font-bold text-white shadow-[0_1px_2px_rgb(0_0_0/0.2),inset_0_1px_0_rgb(255_255_255/0.25)]"
      style={{ background: `linear-gradient(135deg, color-mix(in srgb, ${space.color} 80%, white), ${space.color} 55%, color-mix(in srgb, ${space.color} 75%, black))` }}
    >
      {(space.name.trim()[0] ?? "·").toUpperCase()}
    </span>
  );
}

/** Color and logo: a palette, any color, and a logo taken from a website's icon. Closes on a click outside or Esc. */
function SpaceAppearance({ space, onStyle, onClose }: { space: Space; onStyle: (patch: { color?: string; icon?: string | null }) => void; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    // Its own tile toggles it with its click.
    const down = (e: PointerEvent) => {
      const t = e.target as HTMLElement;
      if (!ref.current?.contains(t) && !t.closest?.("[data-appearance-toggle]")) close.current();
    };
    const key = (e: KeyboardEvent) => e.key === "Escape" && close.current();
    // After the click that opened it.
    const t = setTimeout(() => {
      window.addEventListener("pointerdown", down, true);
      window.addEventListener("keydown", key);
    });
    return () => {
      clearTimeout(t);
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("keydown", key);
    };
  }, []);
  const fetchIcon = async () => {
    if (!url.trim() || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      onStyle({ icon: await invoke<string>("fetch_favicon", { url }) });
      setUrl("");
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <motion.div
      ref={ref}
      initial={{ opacity: 0, y: -4, scale: 0.97 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: -4, scale: 0.97 }}
      transition={{ duration: 0.12 }}
      className="absolute top-full left-1 z-30 mt-1.5 w-[236px] cursor-default rounded-xl bg-canvas p-3 shadow-2xl ring-1 ring-line-strong dark:bg-[#1d2026]"
      onPointerDown={(e) => e.stopPropagation()}
      // Keys stay here: not the drag handle (Space), not the app's shortcuts.
      onKeyDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="mb-2 text-[10px] font-semibold uppercase tracking-[0.08em] text-ink-3">Color</div>
      <div className="grid grid-cols-9 gap-1.5">
        {SPACE_COLORS.map((c) => (
          <button
            key={c}
            type="button"
            aria-label={`Color ${c}`}
            onClick={() => onStyle({ color: c })}
            className={cn("size-[18px] rounded-full transition-transform hover:scale-115", c === space.color && "ring-2 ring-ink/70 ring-offset-2 ring-offset-canvas dark:ring-offset-[#1d2026]")}
            style={{ background: c }}
          />
        ))}
        <label
          title="Any color"
          className={cn(
            "relative size-[18px] cursor-pointer overflow-hidden rounded-full transition-transform hover:scale-115",
            !SPACE_COLORS.includes(space.color) && "ring-2 ring-ink/70 ring-offset-2 ring-offset-canvas dark:ring-offset-[#1d2026]",
          )}
          style={{ background: "conic-gradient(#f43f5e, #f59e0b, #84cc16, #14b8a6, #3b82f6, #a855f7, #f43f5e)" }}
        >
          <input type="color" value={space.color} onChange={(e) => onStyle({ color: e.target.value })} className="absolute inset-0 cursor-pointer opacity-0" />
        </label>
      </div>
      <div className="mt-3.5 mb-2 flex items-center text-[10px] font-semibold uppercase tracking-[0.08em] text-ink-3">
        Logo
        {space.icon && (
          <button type="button" onClick={() => onStyle({ icon: null })} className="ml-auto text-[10.5px] font-medium normal-case tracking-normal text-ink-3 hover:text-ink">
            Remove
          </button>
        )}
      </div>
      <form
        className="flex gap-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          void fetchIcon();
        }}
      >
        <input
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="example.com"
          spellCheck={false}
          autoCapitalize="off"
          className="min-w-0 flex-1 rounded-md border border-line-strong bg-transparent px-2 py-1 text-xs text-ink placeholder:text-ink-3 focus:border-brand-500 focus:outline-none"
        />
        <button type="submit" disabled={!url.trim() || busy} className="rounded-md bg-brand-600 px-2.5 text-xs font-semibold text-white transition-opacity disabled:opacity-40">
          {busy ? "…" : "Use"}
        </button>
      </form>
      <p className={cn("mt-1.5 text-[10.5px] leading-snug", error ? "text-red-600 dark:text-red-400" : "text-ink-3")}>{error ?? "Its website's icon becomes the project's logo."}</p>
    </motion.div>
  );
}

/** Folders that share a prefix, offered as one project: one tap groups them. */
function SpaceSuggestion({ name, labels, onCreate, onDismiss }: { name: string; labels: string[]; onCreate: () => void; onDismiss: () => void }) {
  const list = labels.length > 3 ? `${labels.slice(0, 2).join(", ")} and ${labels.length - 2} more` : labels.join(labels.length === 2 ? " and " : ", ");
  return (
    <motion.div
      initial={{ opacity: 0, y: -4 }}
      animate={{ opacity: 1, y: 0 }}
      className="mb-3 rounded-xl bg-gradient-to-br from-brand-500/12 via-brand-500/5 to-transparent p-3 ring-1 ring-brand-500/20"
    >
      <div className="flex items-center gap-1.5 text-xs font-semibold text-ink">
        <StarsMinimalisticLinearIcon size={14} className="text-brand-600 dark:text-brand-400" />
        Group them as “{name}”?
      </div>
      <p className="mt-1 text-[11px] leading-relaxed text-ink-3">{list} share a name. A project keeps them together.</p>
      <div className="mt-2 flex items-center gap-3 text-xs">
        <button onClick={onCreate} className="font-semibold text-brand-700 hover:underline dark:text-brand-300">
          Create project
        </button>
        <button onClick={onDismiss} className="text-ink-3 hover:text-ink">
          Not now
        </button>
      </div>
    </motion.div>
  );
}

function SortableAgent({ id, agent, n, queued, request, selected, still, onSelect, onMenu, editor }: { id: string; agent: Agent; n: number; queued: number; request?: AdmiralRequest; selected: boolean; still?: boolean; onSelect: (e?: React.MouseEvent) => void; onMenu: (e: React.MouseEvent) => void; editor?: React.ReactNode }) {
  const { setNodeRef, attributes, listeners, transform, transition, isDragging } = useSortable({ id });
  // Selected from the keyboard (⌥↑/⌥↓, ⌘1–9): bring the row into view.
  const row = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (selected) row.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [selected]);
  return (
    <div
      ref={(el) => {
        setNodeRef(el);
        row.current = el;
      }}
      onContextMenu={onMenu} style={{ transform: still ? undefined : CSS.Translate.toString(transform), transition }} className={cn("mb-0.5", isDragging && DROP_SLOT)}>
      {editor ? (
        // Not the row's button: its drag handle and Enter/Space would take the keys.
        <div className="flex items-center gap-2.5 rounded-lg bg-canvas px-2.5 py-2 ring-1 ring-line-strong dark:bg-white/[0.07]">
          <StatusIcon status={agent.status} />
          {editor}
        </div>
      ) : (
        <AgentRow agent={agent} n={n} queued={queued} request={request} selected={selected} onSelect={onSelect} handle={{ ...attributes, ...listeners }} />
      )}
    </div>
  );
}

function AgentRow({
  agent: a,
  n,
  queued = 0,
  request,
  selected,
  onSelect,
  handle,
  lifted,
  recent,
  folder,
}: {
  agent: Agent;
  n: number;
  queued?: number;
  request?: AdmiralRequest;
  /** Its folder's name, when the folder is shown as this row alone and is called otherwise. */
  folder?: string;
  selected?: boolean;
  onSelect?: (e?: React.MouseEvent) => void;
  handle?: HTMLAttributes<HTMLButtonElement>;
  lifted?: boolean;
  /** In the Recent list: show how long ago it was active, and its project. */
  recent?: { at: number; now: number };
}) {
  const ctx = contextUsed(a.session?.context);
  const elsewhere = useElsewhere(a.id);
  const compact = useContext(CompactRows);
  const wait = a.status === "waiting" ? waitingLabel(a) : null;
  if (compact) return <CompactRow agent={a} n={n} queued={queued} selected={selected} onSelect={onSelect} handle={handle} lifted={lifted} elsewhere={elsewhere} wait={wait} recent={recent} folder={folder} />;
  return (
    <button
      {...handle}
      onClick={onSelect}
      title={
        a.unplugged
          ? `${a.name} · in ${a.unplugged.via}, not connected: it needs the OpenAdmiral plugin`
          : runsElsewhere(a)
            ? `${a.name} · running in ${whereLabel(a) ?? "a terminal window"}`
            : a.cli
              ? `${a.name} · ${KIND.openadmiral.label}: ${KIND.openadmiral.hint}`
              : `${a.name} · not running`
      }
      className={cn(
        "relative flex w-full flex-col gap-1 rounded-lg px-2.5 py-2 text-left outline-none transition-colors duration-200 hover:bg-line focus-visible:ring-2 focus-visible:ring-brand-500",
        a.status === "ended" && !lifted && "opacity-70 dark:opacity-55",
        lifted && "cursor-grabbing hover:bg-transparent",
      )}
    >
      {selected && (
        <motion.span
          layoutId="sidebar-selection"
          className="absolute inset-0 rounded-lg bg-canvas shadow-[0_1px_2px_rgb(0_0_0/0.06),0_4px_12px_rgb(0_0_0/0.06)] ring-1 ring-line-strong dark:bg-white/[0.07] dark:shadow-sm dark:ring-line"
          transition={{ type: "spring", stiffness: 500, damping: 40 }}
        />
      )}
      <span className="relative flex items-center gap-2.5">
        <StatusIcon status={a.status} />
        <span className="flex-1 truncate text-sm font-semibold text-ink">
          {a.name}
          {a.twin && <span className="ml-1.5 font-mono text-[11px] font-normal text-ink-3">{a.twin}</span>}
          {folder && <span className="ml-1.5 text-[11px] font-normal text-ink-3">{folder}</span>}
        </span>
        {elsewhere && <ElsewhereMark where={elsewhere} />}
        {queued > 0 && (
          <span title={`${queued} queued prompt${queued > 1 ? "s" : ""}`} className="rounded-full bg-brand-500/15 px-1.5 text-[10px] font-semibold leading-4 text-brand-700 tabular dark:text-brand-300">
            +{queued}
          </span>
        )}
        {a.status === "waiting" ? (
          <span className="rounded-full bg-amber-500/15 px-1.5 text-[10px] font-semibold leading-4 text-amber-700 dark:text-amber-300">needs you</span>
        ) : recent ? (
          <span title={n <= 9 ? `⌘${n}` : undefined} className="ml-1 text-[11px] text-ink-3 tabular">
            {recent.at && recent.now - recent.at < 60_000 ? "now" : ago(recent.at, recent.now)}
          </span>
        ) : n <= 9 ? (
          <span className="cmd-hint ml-1 text-[10px] text-ink-3/70 tabular">⌘{n}</span>
        ) : null}
      </span>
      {wait && (
        <span title={wait.full} className="relative truncate pl-[18px] text-[11px] text-amber-700 dark:text-amber-300">
          {wait.full}
        </span>
      )}
      {request && !request.servedAt && (
        <span className="relative truncate pl-[18px] text-[10.5px] text-amber-700 dark:text-amber-300">
          {request.action === "handoff" ? "Moving into OpenAdmiral" : "Closing"}
          {request.waiting ? ` · waiting: ${request.waiting}` : "…"}
        </span>
      )}
      <span className="relative flex items-center gap-2 pl-[18px] text-xs text-ink-3">
        <span className={cn("truncate font-mono text-[11px]", branchTone(a.session?.branch))}>{a.codex ? (a.codex.running ? "Codex" : "Codex · stopped") : (a.session?.branch ?? (a.unplugged || runsElsewhere(a) ? `in ${whereLabel(a) ?? "Terminal"}` : a.cli ? KIND.openadmiral.label : "ended"))}</span>
        {!!a.session?.dirty && <span className="text-amber-600 dark:text-amber-400 tabular">±{a.session.dirty}</span>}
        <span className="flex-1" />
        {recent ? (
          <span className="flex max-w-[45%] items-center gap-1.5 text-[11px] text-ink-3">
            <span className="size-1.5 shrink-0 rounded-full" style={{ background: projectColor(a.project) }} />
            <span className="truncate">{projectLabel(a.project)}</span>
          </span>
        ) : ctx !== undefined && (
          <span className="flex w-14 items-center gap-1.5">
            <Meter value={ctx} className="flex-1" />
            <span className={cn("w-6 text-right text-[10px] tabular", fillText(ctx))}>{Math.round(ctx)}%</span>
          </span>
        )}
      </span>
      <ProgressLine session={a.session} />
    </button>
  );
}

/** How a click opens an agent: ⇧ in a window of its own, ⌥ in a pane you pick; plain is the usual. */
export type OpenHow = "window" | "place";
export const openHow = (e?: { shiftKey: boolean; altKey: boolean }): OpenHow | undefined => (e?.shiftKey ? "window" : e?.altKey ? "place" : undefined);

/** An agent on screen in another window: the main window's panes, or a window of its own or a grid. */
export function ElsewhereMark({ where, className }: { where: Elsewhere; className?: string }) {
  return (
    <span
      title={where === "main" ? "In the main window: a click goes there" : "In another window: a click brings it forward"}
      className={cn("inline-flex h-4 shrink-0 items-center rounded border border-line-strong px-1 text-[9.5px] font-medium text-ink-3", className)}
    >
      {where === "main" ? "main" : <WindowFrameLinearIcon size={10} />}
    </span>
  );
}

/** The sidebar's one-line rows (the toggle next to My order / Recent), shared by every window. */
const COMPACT = "openadmiral.sidebar-compact";
export const CompactRows = createContext(false);
export function useCompactRows(): [boolean, () => void] {
  const [on, setOn] = useState(() => {
    try {
      return localStorage.getItem(COMPACT) === "1";
    } catch {
      return false;
    }
  });
  // The other windows follow (same origin: a storage event).
  useEffect(() => {
    const onStorage = (e: StorageEvent) => e.key === COMPACT && setOn(e.newValue === "1");
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);
  const toggle = () =>
    setOn((x) => {
      try {
        localStorage.setItem(COMPACT, x ? "0" : "1");
      } catch {
        // Only a convenience.
      }
      return !x;
    });
  return [on, toggle];
}

/** What a waiting agent waits for: a short word for tight places, and the whole line. */
export function waitingLabel(a: Agent): { short: string; full: string } {
  const w = a.session?.waiting;
  const short = w?.reason === "permission" ? "permission" : w?.reason === "question" ? "question" : "needs you";
  return { short, full: w?.detail ? `${short} · ${w.detail}` : short === "needs you" ? "Waiting for you" : short };
}

/** An agent on one line: status, name, then what it needs (or its queue, or its ⌘ number). */
function CompactRow({
  agent: a,
  n,
  queued = 0,
  selected,
  onSelect,
  handle,
  lifted,
  elsewhere,
  wait,
  recent,
  folder,
}: {
  agent: Agent;
  n: number;
  queued?: number;
  folder?: string;
  selected?: boolean;
  onSelect?: (e?: React.MouseEvent) => void;
  handle?: HTMLAttributes<HTMLButtonElement>;
  lifted?: boolean;
  elsewhere?: Elsewhere;
  wait: { short: string; full: string } | null;
  recent?: { at: number; now: number };
}) {
  const branch = a.session?.branch;
  return (
    <button
      {...handle}
      onClick={onSelect}
      title={[a.name, branch && `on ${branch}`, wait?.full].filter(Boolean).join(" · ")}
      className={cn(
        "relative flex h-7 w-full items-center gap-2 rounded-md px-2 text-left outline-none transition-colors duration-200 hover:bg-line focus-visible:ring-2 focus-visible:ring-brand-500",
        a.status === "ended" && !lifted && "opacity-70 dark:opacity-55",
        lifted && "cursor-grabbing hover:bg-transparent",
      )}
    >
      {selected && (
        <motion.span
          layoutId="sidebar-selection"
          className="absolute inset-0 rounded-md bg-canvas shadow-[0_1px_2px_rgb(0_0_0/0.06)] ring-1 ring-line-strong dark:bg-white/[0.07] dark:shadow-sm dark:ring-line"
          transition={{ type: "spring", stiffness: 500, damping: 40 }}
        />
      )}
      <span className="relative flex shrink-0">
        <StatusIcon status={a.status} size={14} tip={false} />
      </span>
      <span className="relative min-w-0 flex-1 truncate text-[13px] font-medium text-ink">
        {a.name}
        {(recent || folder) && <span className="ml-1.5 text-[11px] font-normal text-ink-3">{folder ?? projectLabel(a.project)}</span>}
      </span>
      {elsewhere && <ElsewhereMark where={elsewhere} className="relative" />}
      {wait ? (
        <span className="relative shrink-0 rounded-full bg-amber-500/15 px-1.5 text-[10px] font-semibold leading-4 text-amber-700 dark:text-amber-300">{wait.short}</span>
      ) : queued > 0 ? (
        <span className="relative shrink-0 rounded-full bg-brand-500/15 px-1.5 text-[10px] font-semibold leading-4 text-brand-700 tabular dark:text-brand-300">+{queued}</span>
      ) : recent ? (
        <span className="relative shrink-0 text-[11px] text-ink-3 tabular">{recent.at && recent.now - recent.at < 60_000 ? "now" : ago(recent.at, recent.now)}</span>
      ) : n <= 9 ? (
        <span className="cmd-hint relative shrink-0 text-[10px] text-ink-3/70 tabular">⌘{n}</span>
      ) : null}
    </button>
  );
}

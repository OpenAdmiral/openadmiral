import { getCurrentWindow } from "@tauri-apps/api/window";
import { LinkGate } from "@/components/LinkGate";
import { AnimatePresence, MotionGlobalConfig, motion } from "framer-motion";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { Agent } from "@/lib/types";
import { AgentDetail } from "@/components/AgentDetail";
import { NewAgentSheet } from "@/components/NewAgentSheet";
import { CommandPalette } from "@/components/CommandPalette";
import { collect, type Target } from "@/lib/search";
import { Sidebar, type View } from "@/components/Sidebar";
import { agentKeyOf, projectKeyOf, useSidebarOrder } from "@/lib/order";
import { projectIdOfWindow, projectsOf } from "@/lib/projects";
import { ProjectSwitcher } from "@/components/ProjectSwitcher";
import { cn, setProjectOrder } from "@/lib/utils";
import { SidebarMinimalisticLinearIcon } from "@solar-icons/react";
import { takeAttention } from "@/lib/attention";
import { useUiState } from "@/lib/ui";
import { parseFocus } from "@/lib/focus";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { Rail } from "@/components/Rail";
import { Tip, TipLabel, TooltipProvider } from "@/components/Tooltip";
import { useHandoffs } from "@/lib/handoffs";
import { useRename } from "@/lib/rename";
import { keyOf, latest, useSeen } from "@/lib/artifacts";
import { invoke } from "@tauri-apps/api/core";
import { useRef } from "react";
import { devEnv } from "@/lib/dev";
import { agentMenuEntries, useLifecycle } from "@/lib/lifecycle";
import { enableTrace, fireMenuItem, registerMenu, setMenuErrorHandler, trace } from "@/lib/menu";
import { ConfirmDialog, Notices } from "@/components/Overlays";
import { RestartTrustDialog } from "@/components/TrustPanel";
import { useAdmiral } from "@/lib/admiral";
import { matchShortcut, type ShortcutId } from "@/lib/shortcuts";
import { ShortcutsSheet } from "@/components/ShortcutsSheet";
import { pending, useQueueJanitor } from "@/lib/queue";
import { UnderwayContext, useUnderway } from "@/lib/underway";
import { pluginBehind, reloadPlugin, usePluginChangedAt } from "@/lib/plugin";
import { recentOrder, useSortMode } from "@/lib/recent";
import { UnderwayPill } from "@/components/UnderwayPill";
import { PluginSetup } from "@/components/PluginSetup";
import type { FloatableView } from "@/components/FloatingView";
import { PanePicker, PaneSlot, PeekPanel, PlaceBanner, SplitPanes, usePlaceKeys, ViewMenu } from "@/components/Split";
import type { OpenHow } from "@/components/Sidebar";
import { useAgentWindows, useWhere, WhereContext } from "@/lib/where";
import { MentionAgents } from "@/lib/mention";
import { setTerminalAway, setTerminalScale } from "@/components/Terminal";
import { clearPane, isPinned, pin, place, previewPane, prune, putAt, relayout, SINGLE, type SplitLayout } from "@/lib/split";

/** What the launcher sends a project window when it opens it: the agent to show first. */
const init = (window as { __OPENADMIRAL_INIT__?: { select?: string | null; focus?: unknown } | null }).__OPENADMIRAL_INIT__ ?? null;

/**
 * A project's window: its agents in the sidebar, its grid, the inspector. `windowId` is
 * `p-<project id>` (or `p-<project id>--<n>` for a second window of it); the launcher
 * (Launcher.tsx, the main window) lists the projects and opens these.
 */
export default function App({ windowId }: { windowId: string }) {
  const projectId = projectIdOfWindow(windowId);
  const myLabel = useMemo(() => getCurrentWebviewWindow().label, []);
  const { agents: rawAgents, rateLimits, now, cliReady, queues, artifacts, requests, loaded, superseded, pluginInstalled } = useAdmiral({ quiet: true });
  const [view, setView] = useState<View | null>(init?.select ? { kind: "agent", id: init.select } : null);
  // A new agent from the + sheet: open it as soon as the CLI lists it (give up after a minute).
  const [openWhenListed, setOpenWhenListed] = useState<{ shortId: string; at: number } | null>(null);
  // After /clear the agent on screen carries a new session id: follow it.
  useEffect(() => {
    if (view?.kind !== "agent") return;
    const next = superseded.get(view.id);
    if (next) setView({ kind: "agent", id: next });
  }, [superseded, view]);
  // The new-agent sheet: closed, or open (on a folder when a project's + opened it).
  const [sheet, setSheet] = useState<false | { cwd?: string }>(false);
  const [shortcuts, setShortcuts] = useState(false);
  const life = useLifecycle(rawAgents);
  const underway = useUnderway();
  // Sessions still on an older plugin than the installed one: offer /reload-plugins.
  const pluginChangedAt = usePluginChangedAt();
  const reloadPlugins = useCallback(
    (ids: string[]) =>
      reloadPlugin(ids).then(
        (n) => life.notify(n === 1 ? "Reloading the plugin: the session does it as soon as it is idle." : `Reloading the plugin in ${n} sessions, each as soon as it is idle.`),
        (e) => life.notify(String(e), "error"),
      ),
    [life.notify],
  );
  // Auto-resume (src-tauri/src/resume.rs): say which agents a dropped connection had stopped.
  useEffect(() => {
    const off = listen<{ sessionId: string; name: string }>("openadmiral://resumed", (e) => life.notify(`Back online: ${e.payload.name || "an agent"} carries on where the connection dropped`));
    return () => void off.then((f) => f());
  }, [life.notify]);
  // Rename shows the new name at once (and moves the sidebar-order entry, keyed by name).
  const renameKey = useRef<(a: Agent, from: string, to: string) => void>(() => {});
  const renameFailed = useCallback((text: string) => life.notify(text, "error"), [life.notify]);
  const rename = useRename(rawAgents, now, (a, from, to) => renameKey.current(a, from, to), renameFailed);
  const agents = rename.agents;
  const behindIds = agents.filter((a) => pluginBehind(a, pluginChangedAt)).map((a) => a.id);
  const order = useSidebarOrder(agents, cliReady, { maintain: false });
  // This window's project: its folders, its agents. The others are a switch away.
  const projects = useMemo(() => projectsOf(order.spaces.tree), [order.spaces.tree]);
  const project = projects.find((p) => p.id === projectId);
  const projectFlat = useMemo(() => (project ? project.groups.flatMap((g) => g.agents) : []), [project]);
  const mine = useMemo(() => new Set(projectFlat.map((a) => a.id)), [projectFlat]);
  const mineRef = useRef(mine);
  mineRef.current = mine;
  // The sidebar draws only this project, its folders at the top level.
  const scopedSpaces = useMemo(() => ({ ...order.spaces, tree: (project?.groups ?? []).map((g) => ({ kind: "group" as const, group: g })), suggestions: [] }), [order.spaces, project]);
  useEffect(() => {
    if (project) void getCurrentWindow().setTitle(project.name).catch(() => {});
  }, [project?.name]);
  // My order (projects, as arranged) or Recent (flat, by last activity): the
  // sidebar, the rail and ⌘1–9 / ⌥↑↓ all follow the one shown.
  const [sortMode, setSortMode] = useSortMode();
  const shown = useMemo(() => (sortMode === "recent" ? recentOrder(projectFlat) : projectFlat), [sortMode, projectFlat]);
  useEffect(() => {
    if (!openWhenListed) return;
    if (Date.now() - openWhenListed.at > 60_000) return setOpenWhenListed(null);
    const a = agents.find((x) => x.cli?.id === openWhenListed.shortId || x.id.startsWith(openWhenListed.shortId));
    if (!a) return;
    setOpenWhenListed(null);
    // Started from this window: it belongs to this project, wherever its folder is.
    if (!mine.has(a.id) && project?.spaceId) order.spaces.placeAgents(projectKeyOf(a), [agentKeyOf(a)], project.spaceId);
    setView({ kind: "agent", id: a.id });
  }, [agents, openWhenListed]);
  renameKey.current = order.renameKey;
  // Project colors follow the sidebar order, everywhere in the app.
  setProjectOrder(order.groups.map((g) => g.label));
  // Select the resumed session so its terminal opens (its id, or the copy's when claude made one).
  const handoffs = useHandoffs(({ from, to }) => mineRef.current.has(from) && setView({ kind: "agent", id: to }));
  const ui = useUiState({ scope: windowId });
  const seen = useSeen(artifacts, loaded);
  // An artifact to show in the agent's Artifacts tab (from a toast or the gallery).
  const [artifactFocus, setArtifactFocus] = useState<{ sessionId: string; key: string; at: number; version?: number } | null>(null);
  // "Open in OpenAdmiral" from a session's transcript (focus.json; the backend already raised the window).
  const lastFocus = useRef(0);
  useEffect(() => {
    // This window's own: a plain listen also hears what is sent to a floating window.
    const off = getCurrentWebviewWindow().listen<unknown>("openadmiral://focus", (e) => {
      const f = parseFocus(e.payload, Date.now(), lastFocus.current);
      if (!f) return;
      lastFocus.current = f.at;
      setView({ kind: "agent", id: f.sessionId });
      setArtifactFocus({ sessionId: f.sessionId, key: `${f.sessionId}/${f.artifactId}`, at: f.at, version: f.version });
    });
    // The launcher, the menu bar or another window asks for one of this project's agents.
    const offSelect = getCurrentWebviewWindow().listen<{ select?: string; focus?: unknown }>("openadmiral://select", (e) => {
      if (e.payload.select) setView({ kind: "agent", id: e.payload.select });
      const f = parseFocus(e.payload.focus, Date.now(), lastFocus.current);
      if (f) {
        lastFocus.current = f.at;
        setArtifactFocus({ sessionId: f.sessionId, key: `${f.sessionId}/${f.artifactId}`, at: f.at, version: f.version });
      }
    });
    const first = parseFocus(init?.focus, Date.now());
    if (first) setArtifactFocus({ sessionId: first.sessionId, key: `${first.sessionId}/${first.artifactId}`, at: first.at, version: first.version });
    return () => {
      off.then((u) => u());
      offSelect.then((u) => u());
    };
  }, []);
  // ⌘K: everything searchable, gathered only while it is open.
  // ⌘K's search: closed, or open on a query ("" from the keyboard).
  const [palette, setPalette] = useState<false | string>(false);
  const paletteHits = useMemo(
    () => (palette !== false ? collect(agents, artifacts, queues, [...new Map(order.groups.map((g) => [g.key, { key: g.key, label: g.label }])).values()]) : []),
    [palette, agents, artifacts, queues, order.groups],
  );
  /** An artifact in its agent's Artifacts tab, in the window that agent is in. */
  const showArtifact = (sessionId: string, artifactId: string) => {
    if (floats.includes(sessionId) || !mine.has(sessionId)) {
      void invoke("float_focus", { sessionId, focus: { kind: "artifact", sessionId, artifactId, at: Date.now() } });
      return;
    }
    setView({ kind: "agent", id: sessionId });
    setArtifactFocus({ sessionId, key: `${sessionId}/${artifactId}`, at: Date.now() });
  };
  /**
   * Picking an agent that lives in a floating window brings that window forward instead.
   * `how`: "window" opens it in a window of its own, "place" asks which pane it goes to.
   */
  const selectView = (v: View | null, how?: OpenHow) => {
    // Fleet-wide views live in the launcher.
    if (v && v.kind !== "agent") {
      void invoke("launcher_show", { view: v.kind });
      return;
    }
    // Another project's agent, or one on screen in another window: there.
    if (v?.kind === "agent" && (floats.includes(v.id) || !mine.has(v.id))) {
      void invoke("float_open", { sessionId: v.id, title: agents.find((a) => a.id === v.id)?.name ?? "" });
      return;
    }
    if (v?.kind === "agent" && how === "place" && (ui.split ?? SINGLE).layout !== "1" && !(ui.split ?? SINGLE).panes.includes(v.id)) {
      setPlacing(v.id);
      return;
    }
    setView(v);
  };
  const openTarget = (t: Target) => {
    if (t.kind === "agent") selectView({ kind: "agent", id: t.id });
    else if (t.kind === "view") void invoke("launcher_show", { view: t.view });
    else if (t.kind === "new-agent") setSheet({ cwd: t.cwd ?? project?.folders[0] });
    else if (t.kind === "shortcuts") setShortcuts(true);
    else if (t.kind === "window") void invoke("window_focus", { label: t.label });
    else if (t.kind === "new-window") void invoke("launcher_show", { view: "new-project" });
    else showArtifact(t.sessionId, t.artifactId);
  };
  // Clicking a "needs you" notification brings OpenAdmiral forward: open that agent (its terminal shows the prompt).
  const agentsRef = useRef(agents);
  agentsRef.current = agents;
  useEffect(() => {
    const off = getCurrentWindow().onFocusChanged(({ payload: focused }) => {
      if (!focused) return;
      const id = takeAttention((x) => mineRef.current.has(x) && agentsRef.current.some((a) => a.id === x && a.status === "waiting"));
      if (id) setView({ kind: "agent", id });
    });
    return () => {
      off.then((u) => u());
    };
  }, []);
  // Help → Keyboard Shortcuts (its ⌘/ accelerator lands here too, before the webview sees the key): the window in front shows it.
  useEffect(() => {
    const off = listen("openadmiral://shortcuts", () => document.hasFocus() && setShortcuts(true));
    return () => {
      off.then((u) => u());
    };
  }, []);
  // A turn to show in the Conversation tab (the preview's OPENADMIRAL_TAB=conversation:<turn>).
  const [turnFocus, setTurnFocus] = useState<{ sessionId: string; index: number; at: number } | null>(null);

  // New artifacts or versions: a toast for the agent on screen; the sidebar badge covers the rest.
  const versionsSeen = useRef<Map<string, number> | null>(null);
  useEffect(() => {
    if (!loaded) return;
    const current = new Map(artifacts.map((a) => [keyOf(a), latest(a).n]));
    const before = versionsSeen.current;
    versionsSeen.current = current;
    if (!before) return;
    for (const a of artifacts) {
      const n = latest(a).n;
      if ((before.get(keyOf(a)) ?? 0) >= n) continue;
      if (view?.kind === "agent" && view.id === a.sessionId) {
        life.notify(n > 1 ? `New version of “${a.title}” (v${n})` : `New artifact: “${a.title}”`, "info", {
          label: "Open",
          run: () => (floats.includes(a.sessionId) ? showArtifact(a.sessionId, a.id) : setArtifactFocus({ sessionId: a.sessionId, key: keyOf(a), at: Date.now() })),
        });
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [artifacts, loaded]);
  // Up next: sent one-shots leave their files; queues follow a session's new id.
  useQueueJanitor(queues, superseded);
  // Up next's count, the same everywhere: every item that has not run yet (timed or not).
  const scheduledCount = Object.values(queues).reduce((n, e) => n + pending(e).length, 0);
  // A file saved from the webview (an image's Download Image): say where it went.
  useEffect(() => {
    const off = listen<{ success: boolean; path?: string | null }>("openadmiral://download", (e) => {
      const { success, path } = e.payload;
      if (!success) return life.notify("The download failed.", "error");
      const name = path?.split("/").pop();
      life.notify(`Saved ${name ?? "the file"} to Downloads.`, "info", path ? { label: "Show in Finder", run: () => void invoke("reveal_path", { path }) } : undefined);
    });
    return () => {
      off.then((u) => u());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [preview, setPreview] = useState(false);
  const [previewChecks, setPreviewChecks] = useState({ attach: false, probe: false });
  useEffect(() => {
    devEnv.then((d) => {
      setPreview(d.preview);
      setPreviewChecks({ attach: !!d.attach, probe: !!d.probe });
      if (d.select) setView({ kind: "agent", id: d.select });
      // OPENADMIRAL_VIEW=search:<query> (preview): ⌘K open on that query, for a screenshot.
      if (d.view?.startsWith("search")) setTimeout(() => setPalette(d.view!.slice(7)), 1500);
      // OPENADMIRAL_VIEW=split:<layout>[:dense] (preview): the chat split, for a screenshot.
      // OPENADMIRAL_VIEW=restart:<id> (preview): restarts that session for real; a throwaway's only.
      if (d.view?.startsWith("restart:")) void invoke("agent_restart", { sessionId: d.view.slice(8) });
      // OPENADMIRAL_VIEW=split:<layout>[:dense][:peek] (preview): with "peek", every pane kept and the next agent opened beside them.
      if (d.view?.startsWith("split:")) {
        const [, layout, dense, peekDemo] = d.view.split(":");
        setDemoLayout(layout as SplitLayout);
        if (dense) ui.toggleDensePanes();
        if (peekDemo) setDemoPeek(true);
      }
      if (d.sort === "recent" || d.sort === "order") setSortMode(d.sort);
      if (d.rail) ui.toggleLeft();
      if (d.inspectorHidden) ui.toggleRight();
      // A webview snapshot leaves out the window's vibrancy: paint it (index.css).
      // Animations off too: a snapshot must not land mid-transition.
      if (d.shot) {
        document.documentElement.dataset.shot = "";
        MotionGlobalConfig.skipAnimations = true;
      }
      // OPENADMIRAL_TIP=<id>: open that tooltip once things have rendered (preview screenshots).
      if (d.tip) setTimeout(() => window.dispatchEvent(new CustomEvent("openadmiral:tip", { detail: d.tip })), 3500);
      // OPENADMIRAL_TAB=artifacts[:<artifactId>] opens the Artifacts tab, on that artifact if named.
      // OPENADMIRAL_TAB=menu (preview): the session actions popover open at start, for a screenshot.
      if (d.select && d.tab === "menu") setTurnFocus({ sessionId: d.select, index: -2, at: Date.now() });
      if (d.select && d.tab?.startsWith("conversation")) {
        setTurnFocus({ sessionId: d.select, index: Number(d.tab.split(":")[1] ?? -1), at: Date.now() });
      }
      if (d.select && d.tab?.startsWith("artifacts")) {
        const id = d.tab.split(":")[1];
        setArtifactFocus({ sessionId: d.select, key: id ? `${d.select}/${id}` : "", at: Date.now() });
      }
    });
  }, []);

  // Preview check: fire agent menu items by id through the backend's menu handler, as a click would.
  const fired = useRef(false);
  useEffect(() => {
    if (fired.current || !loaded || !cliReady) return;
    devEnv.then(async (d) => {
      if (!d.debugMenu || fired.current) return;
      fired.current = true;
      enableTrace();
      setMenuErrorHandler((m) => trace(`menu error: ${m}`));
      trace(`debug menu: ${agents.length} agents, firing ${d.debugMenu}`);
      for (const id of d.debugMenu.split(",")) {
        // App-menu items (Help → …) need no agent.
        if (id.startsWith("help:")) {
          await fireMenuItem(id).catch((err) => trace(`menu error: ${String(err)}`));
          continue;
        }
        const sessionId = id.split(":").at(-1)!;
        const a = agents.find((x) => x.id === sessionId);
        if (!a) {
          trace(`debug menu: no agent ${sessionId}`);
          continue;
        }
        registerMenu(agentMenuEntries(a, life.actions));
        await fireMenuItem(id).then(() => trace(`fired ${id}`), (e) => trace(`fire failed ${id}: ${e}`));
        await new Promise((r) => setTimeout(r, 1500));
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded, cliReady, agents.length]);

  // Land on the project's first agent, and again when the one shown is gone (closed, ended).
  useEffect(() => {
    if (!order.ready || !cliReady || projectFlat.length === 0) return;
    if (view?.kind === "agent" && agents.some((a) => a.id === view.id)) return;
    const next = projectFlat.find((a) => a.status !== "ended") ?? projectFlat[0];
    if (view?.kind === "agent" && view.id === next.id) return;
    setView({ kind: "agent", id: next.id });
  }, [projectFlat, order.ready, cliReady, view, agents]);

  // The agent before/after the selected one, in sidebar order (no wrapping).
  const nextInOrder = (dir: 1 | -1) => {
    const list = shown;
    const i = view?.kind === "agent" ? list.findIndex((a) => a.id === view.id) : -1;
    if (i === -1) return dir === 1 ? list[0] : list.at(-1);
    return list[i + dir];
  };
  // Like Slack's unread jump: agents waiting on you first, then those with unseen artifacts.
  const nextNeedingYou = (dir: 1 | -1) => {
    const flagged = (a: (typeof shown)[number]) => (seen.unseen[a.id] ?? 0) > 0;
    const list = [...shown.filter((a) => a.status === "waiting"), ...shown.filter((a) => a.status !== "waiting" && flagged(a))];
    if (!list.length) return undefined;
    const i = view?.kind === "agent" ? list.findIndex((a) => a.id === view.id) : -1;
    if (i === -1) return dir === 1 ? list[0] : list.at(-1);
    return list[i + dir];
  };

  // The chat area split into panes: the agent picked goes to the active pane (or focuses the
  // pane that has it), so the sidebar and the inspector always follow the active pane.
  const split = ui.split ?? SINGLE;
  const viewAgent = view?.kind === "agent" ? view.id : null;
  // An agent opened while every pane is kept: beside the grid, not in it (Split.tsx PeekPanel).
  const [peek, setPeek] = useState<string | null>(null);
  // An agent waiting for the pane it goes to (⌥-click, "Put in grid…").
  const [placing, setPlacing] = useState<string | null>(null);
  useEffect(() => {
    // Not before this window's saved grid is in: a change made earlier would win over it.
    if (!viewAgent || !ui.loaded) return;
    const next = place(split, viewAgent);
    if (next) {
      if (next !== split) ui.setSplit(() => next);
      if (peek === viewAgent) setPeek(null);
      return;
    }
    // Every pane is kept: it opens beside them, and the active pane stays what the rest follows.
    setPeek(viewAgent);
    const back = split.panes[split.active];
    if (back) setView({ kind: "agent", id: back });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewAgent, ui.loaded]);
  // One pane again, or the agent is gone: nothing to peek at.
  useEffect(() => {
    if (peek && (split.layout === "1" || !agents.some((a) => a.id === peek) || split.panes.includes(peek))) setPeek(null);
  }, [peek, split, agents]);
  const placeAt = useCallback(
    (i: number) => {
      const id = placing;
      if (!id) return;
      setPlacing(null);
      if (peek === id) setPeek(null);
      ui.setSplit((s) => putAt(s ?? SINGLE, i, id));
      setView({ kind: "agent", id });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [placing, peek],
  );
  const cancelPlacing = useCallback(() => setPlacing(null), []);
  usePlaceKeys(!!placing && split.layout !== "1", split.panes.length, placeAt, cancelPlacing);
  useEffect(() => {
    if (!cliReady || agents.length === 0 || !ui.loaded) return;
    const alive = new Set(agents.map((a) => a.id));
    if (prune(split, alive) !== split) ui.setSplit((s) => prune(s ?? SINGLE, alive));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agents, cliReady, split]);
  const textScale = ui.textScale ?? 1;
  useEffect(() => setTerminalScale(textScale), [textScale]);
  const setLayout = (layout: SplitLayout) => {
    // New panes take the agents that come next in the sidebar, the ones that need you first.
    const candidates = [...shown.filter((a) => a.status === "waiting" || a.status === "working"), ...shown.filter((a) => a.status !== "ended")].map((a) => a.id);
    ui.setSplit((s) => relayout({ ...(s ?? SINGLE), panes: (s ?? SINGLE).panes.map((p, i) => (i === (s ?? SINGLE).active && viewAgent ? viewAgent : p)) }, layout, candidates));
  };
  const [demoLayout, setDemoLayout] = useState<SplitLayout | null>(null);
  const [demoPeek, setDemoPeek] = useState(false);
  useEffect(() => {
    if (!demoPeek || demoLayout || split.layout === "1") return;
    setDemoPeek(false);
    ui.setSplit((s) => ({ ...(s ?? SINGLE), pinned: (s ?? SINGLE).panes.map((p) => !!p) }));
    const next = shown.find((a) => !split.panes.includes(a.id));
    if (next) setTimeout(() => setView({ kind: "agent", id: next.id }), 100);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [demoPeek, demoLayout, split.layout]);
  useEffect(() => {
    if (!demoLayout || !viewAgent || shown.length < 4) return;
    setDemoLayout(null);
    setLayout(demoLayout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [demoLayout, viewAgent, shown.length]);
  // Agents on screen in another window (a second window of this project): this window's
  // terminal steps aside for each.
  const agentWindows = useAgentWindows();
  const floatsKey = Object.entries(agentWindows).filter(([, label]) => label !== myLabel).map(([id]) => id).sort().join(",");
  const floats = useMemo(() => (floatsKey ? floatsKey.split(",") : []), [floatsKey]);
  const floatsBefore = useRef<string[]>([]);
  // This window's panes, so the others know where each agent is (float.rs grid_track).
  const panesKey = split.panes.filter(Boolean).join(",");
  useEffect(() => {
    void invoke("grid_track", { sessions: panesKey ? panesKey.split(",") : [] }).catch(() => {});
  }, [panesKey]);
  // Another window took one of them (it is shown in one window at a time).
  useEffect(() => {
    const off = getCurrentWebviewWindow().listen<string>("openadmiral://grid-release", (e) => ui.setSplit((s) => ({ ...(s ?? SINGLE), panes: (s ?? SINGLE).panes.map((p) => (p === e.payload ? null : p)) })));
    return () => void off.then((f) => f());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    for (const id of floats) setTerminalAway(id, true);
    for (const id of floatsBefore.current) if (!floats.includes(id)) setTerminalAway(id, false);
    // Into its own window, from wherever it was asked: a split's pane frees up, and the next
    // agent on screen is the active one.
    const left = floats.filter((id) => !floatsBefore.current.includes(id) && split.panes.includes(id));
    if (left.length && split.layout !== "1") {
      const panes = split.panes.map((p) => (p && left.includes(p) ? null : p));
      ui.setSplit((s) => ({ ...(s ?? SINGLE), panes: (s ?? SINGLE).panes.map((p) => (p && left.includes(p) ? null : p)) }));
      const next = panes.find(Boolean);
      if (next) setView({ kind: "agent", id: next });
    }
    floatsBefore.current = floats;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [floats]);
  const floatView = (kind: FloatableView) => void invoke("launcher_show", { view: kind });
  const toggleSplit = () => setLayout(split.layout === "1" ? (split.last ?? "2v") : "1");

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Keys come from the shortcuts table (lib/shortcuts.ts), which also draws the ⌘/ sheet.
      const id = matchShortcut(e);
      if (!id) return;
      // ⌘⌥↑/⌘⌥↓: previous/next agent in sidebar order; with ⇧, only those that need you.
      // ⌘ chords never reach the terminal, so these work everywhere, the terminal included.
      // Plain ⌥↑/⌥↓ also move between agents (Slack's keys), except in the terminal, where
      // Claude Code uses them, and in text fields, where they move by paragraph.
      if (id === "agent-prev" || id === "agent-next" || id === "needs-prev" || id === "needs-next") {
        if (!e.metaKey) {
          const target = e.target as HTMLElement | null;
          if (target?.closest?.(".xterm, input, textarea, [contenteditable=true]")) return;
        }
        const dir = id.endsWith("next") ? 1 : -1;
        const next = id.startsWith("needs") ? nextNeedingYou(dir) : nextInOrder(dir);
        e.preventDefault();
        e.stopPropagation();
        if (next) setView({ kind: "agent", id: next.id });
        else if (id.startsWith("needs")) life.notify("Nobody needs you right now.");
        return;
      }
      // Panels, Xcode-style: ⌘0 (or ⌘⌃S) the sidebar, ⌘⌥0 the inspector, ⌘⇧F focus mode.
      const run: Partial<Record<ShortcutId, () => void>> = {
        "toggle-inspector": ui.toggleRight,
        "toggle-sidebar": ui.toggleLeft,
        "focus-mode": ui.toggleFocus,
        shortcuts: () => setShortcuts(true),
        search: () => setPalette((p) => (p === false ? "" : false)),
        "new-agent": () => setSheet({ cwd: project?.folders[0] }),
        "view-agents": () => floatView("agents"),
        "view-artifacts": () => floatView("artifacts"),
        "view-costs": () => floatView("costs"),
        "view-queue": () => floatView("queue"),
        "split-toggle": toggleSplit,
        "text-bigger": () => ui.stepText(1),
        "text-smaller": () => ui.stepText(-1),
        // ⌘W closes this project's window, as in any Mac app; its agents keep running
        // (an agent is closed from its own menu).
        "close-agent": () => void invoke("float_close"),
      };
      if (id === "project-n") {
        e.preventDefault();
        void invoke("project_open_nth", { n: Number(e.code.slice(5)) }).catch(() => {});
        return;
      }
      if (id === "agent-n") {
        const a = shown[Number(e.key) - 1];
        if (a) {
          e.preventDefault();
          setView({ kind: "agent", id: a.id });
        }
        return;
      }
      const action = run[id];
      if (!action) return;
      e.preventDefault();
      action();
    };
    // Capture: xterm swallows keys once it has focus.
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [shown, view, agents, life.actions, ui, seen.unseen, split]);

  const selected = view?.kind === "agent" ? agents.find((a) => a.id === view.id) : undefined;
  const peekAgent = peek ? agents.find((a) => a.id === peek) : undefined;
  // Agents on screen in other windows: the sidebar marks them.
  const where = useWhere(myLabel, undefined);
  const viewMenu = (
    <ViewMenu
      layout={split.layout}
      onLayout={setLayout}
      scale={textScale}
      onScale={ui.stepText}
      dense={!!ui.densePanes}
      onDense={ui.toggleDensePanes}
    />
  );
  /** An agent's view: on its own, as one pane of the split, or just its inspector beside them. */
  const detail = (a: Agent, extra: { key?: string; part?: "all" | "main" | "inspector"; pane?: { active: boolean; onClose?: () => void; pin?: { pinned: boolean; preview?: boolean; toggle: () => void } }; dense?: boolean }) => (
    <AgentDetail
                agent={a}
                now={now}
                handoff={handoffs.find((h) => h.sessionId === a.id)}
                request={requests[a.id]}
                inspectorHidden={ui.rightCollapsed}
                onToggleInspector={ui.toggleRight}
                layout={ui}
                actions={life.actions}
                closing={life.closing.has(a.id)}
                preview={preview}
                previewAttach={previewChecks.attach}
                probe={previewChecks.probe}
                agents={agents}
                queue={queues[a.id]}
                onError={(m) => life.notify(m, "error")}
                onNotice={(m) => life.notify(m)}
                onConfirm={life.setConfirm}
                artifacts={artifacts.filter((x) => x.sessionId === a.id)}
                artifactFocus={artifactFocus?.sessionId === a.id ? artifactFocus : undefined}
                turnFocus={turnFocus?.sessionId === a.id ? turnFocus : undefined}
                seen={seen}
                renaming={ui.leftCollapsed && rename.editing === a.id ? { save: rename.commit, cancel: rename.cancel } : undefined}
                pluginBehind={behindIds.includes(a.id) ? { reload: () => void reloadPlugins([a.id]) } : undefined}
                pluginInstalled={pluginInstalled}
                    viewMenu={viewMenu}
      textScale={textScale}
      restarting={life.restarting.includes(a.id)}
      floating={
        floats.includes(a.id)
          ? {
              show: () => void invoke("float_open", { sessionId: a.id, title: a.name }),
              bringBack: () => void invoke("float_recall", { sessionId: a.id }),
            }
          : undefined
      }
      {...extra}
    />
  );
  // With the sidebar collapsed to a rail, the name is edited in the header: show that agent.
  useEffect(() => {
    if (rename.editing && ui.leftCollapsed) setView({ kind: "agent", id: rename.editing });
  }, [rename.editing, ui.leftCollapsed]);

  return (
    <UnderwayContext.Provider value={underway}>
    <WhereContext.Provider value={where}>
    <MentionAgents.Provider value={agents}>
    <TooltipProvider>
    <div className="flex h-full">
      {/* The sidebar's width animates between full and rail; the views refit once it settles. */}
      <div
        className="h-full shrink-0 overflow-hidden bg-sidebar transition-[width] duration-200 ease-out motion-reduce:transition-none"
        style={{ width: ui.leftCollapsed ? 44 : 272 }}
      >
        {ui.leftCollapsed ? (
          <Rail
            onShortcuts={() => setShortcuts(true)}
            groups={sortMode === "recent" ? [{ key: "recent", label: "Recent", agents: shown }] : (project?.groups ?? [])}
            tree={sortMode === "recent" ? undefined : scopedSpaces.tree}
            onFloatView={floatView}
            view={view}
            onSelect={selectView}
            onExpand={ui.toggleLeft}
            scheduledCount={scheduledCount}
            actions={life.actions}
            onClearEnded={() => life.clearEnded(agents)}
            onResetOrder={order.reset}
          />
        ) : (
      <Sidebar
        onCollapse={ui.toggleLeft}
        onShortcuts={() => setShortcuts(true)}
        scheduledCount={scheduledCount}
        header={<ProjectSwitcher projects={projects} current={projectId} />}
        pluginBehind={{ count: behindIds.length, reload: () => void reloadPlugins(behindIds) }}
        unplugged={(() => {
          const list = agents.filter((a) => a.unplugged);
          return { installed: pluginInstalled, count: list.length, open: () => list[0] && setView({ kind: "agent", id: list[0].id }) };
        })()}
        groups={project?.groups ?? []}
        sort={{ mode: sortMode, set: setSortMode, recent: sortMode === "recent" ? shown : [], now }}
        queues={queues}
        unseen={seen.unseen}
        requests={requests}
        artifactCount={artifacts.length}
        rateLimits={rateLimits}
        view={view}
        onFloatView={floatView}
        onMoveTop={(from, to) => {
          // This project's folders, reordered: within the project the person made.
          if (!project?.spaceId) return;
          const keys = (project.groups ?? []).map((g) => g.key);
          const a = keys.indexOf(from), b = keys.indexOf(to);
          if (a === -1 || b === -1) return;
          keys.splice(a, 1);
          keys.splice(b, 0, from);
          order.spaces.arrange(project.spaceId, keys);
        }}
        spaces={scopedSpaces}
        onMoveAgent={order.moveAgent}
        onResetOrder={order.reset}
        actions={life.actions}
        onClearEnded={() => life.clearEnded(agents)}
        onSelect={selectView}
        onNew={(cwd) => setSheet({ cwd: cwd ?? project?.folders[0] })}
        renaming={rename.editing ? { id: rename.editing, save: rename.commit, cancel: rename.cancel } : undefined}
      />
        )}
      </div>
      <main
        data-rail={ui.leftCollapsed ? "" : undefined}
        className="relative min-w-0 flex-1 border-l border-line bg-panel shadow-[-1px_0_0_0_var(--color-line)]"
      >
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={view?.kind === "agent" ? (split.layout !== "1" ? "split" : view.id) : (view?.kind ?? "empty")}
            className="h-full"
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.14 }}
          >
            {selected && split.layout !== "1" ? (
              <div className="flex h-full flex-col">
                {/* What the panes share: the same controls wherever the focus is. */}
                <div data-tauri-drag-region className="flex h-11 shrink-0 items-center justify-end gap-2 px-3">
                  <UnderwayPill />
                  {viewMenu}
                  <Tip side="bottom" content={<TipLabel label={ui.rightCollapsed ? "Show the inspector" : "Hide the inspector"} kbd="⌘⌥0" />}>
                    <button
                      onClick={ui.toggleRight}
                      aria-label={ui.rightCollapsed ? "Show the inspector" : "Hide the inspector"}
                      className={cn("inline-flex size-8 shrink-0 items-center justify-center rounded-lg transition-colors hover:bg-line hover:text-ink", ui.rightCollapsed ? "text-ink-2" : "text-ink")}
                    >
                      <SidebarMinimalisticLinearIcon size={18} />
                    </button>
                  </Tip>
                </div>
                <div className="flex min-h-0 flex-1">
                <div className="relative min-w-0 flex-1 px-1.5 pb-1.5">
                  {placing && <PlaceBanner name={agents.find((a) => a.id === placing)?.name ?? "it"} onCancel={cancelPlacing} />}
                  <SplitPanes
                    layout={split.layout}
                    ratios={split.ratios}
                    onRatios={(ratios) => ui.setSplit((s) => ({ ...(s ?? SINGLE), ratios }))}
                    render={(i) => {
                      const a = agents.find((x) => x.id === split.panes[i]);
                      const isActive = i === split.active;
                      if (!a)
                        return (
                          <PaneSlot index={i} placing={!!placing} onPlace={() => placeAt(i)}>
                          <PanePicker
                            agents={shown.filter((x) => !split.panes.includes(x.id))}
                            active={isActive}
                            onFocus={() => ui.setSplit((s) => ({ ...(s ?? SINGLE), active: i }))}
                            onPick={(id) => {
                              ui.setSplit((s) => putAt(s ?? SINGLE, i, id));
                              setView({ kind: "agent", id });
                            }}
                          />
                          </PaneSlot>
                        );
                      return (
                        // A click anywhere in a pane makes it the active one.
                        <PaneSlot index={i} placing={!!placing} onPlace={() => placeAt(i)} onKeep={() => !isPinned(split, i) && ui.setSplit((s) => pin(s ?? SINGLE, i))}>
                        <div className="h-full" onPointerDownCapture={() => !isActive && setView({ kind: "agent", id: a.id })}>
                          {detail(a, {
                            key: a.id,
                            part: "main",
                            dense: !!ui.densePanes,
                            pane: {
                              active: isActive,
                              onClose: () => ui.setSplit((s) => clearPane(s ?? SINGLE, i)),
                              pin: { pinned: isPinned(split, i), preview: previewPane(split) === i, toggle: () => ui.setSplit((s) => pin(s ?? SINGLE, i, !isPinned(s ?? SINGLE, i))) },
                            },
                          })}
                        </div>
                        </PaneSlot>
                      );
                    }}
                  />
                  <AnimatePresence>
                    {peekAgent && !placing && (
                      <PeekPanel
                        key={peekAgent.id}
                        agent={peekAgent}
                        onPlace={() => setPlacing(peekAgent.id)}
                        onClose={() => setPeek(null)}
                      >
                        {detail(peekAgent, { key: `peek:${peekAgent.id}`, part: "main", pane: { active: true } })}
                      </PeekPanel>
                    )}
                  </AnimatePresence>
                </div>
                {detail(selected, { key: `inspector:${selected.id}`, part: "inspector", pane: { active: false } })}
                </div>
              </div>
            ) : selected ? (
              detail(selected, {})
            ) : (
              order.ready && !project ? (
                <Gone />
              ) : (
                <Empty name={project?.name} onNew={() => setSheet({ cwd: project?.folders[0] })} pluginInstalled={pluginInstalled} />
              )
            )}
          </motion.div>
        </AnimatePresence>
      </main>
      <ConfirmDialog confirm={life.confirm} onClose={() => life.setConfirm(null)} />
      <RestartTrustDialog ask={life.trustAsk} onRetry={life.trustRetry} onCancel={life.trustCancel} />
      <Notices notices={life.notices} />
      <LinkGate />
      <ShortcutsSheet open={shortcuts} onClose={() => setShortcuts(false)} />
      <CommandPalette open={palette !== false} initialQuery={palette || ""} hits={paletteHits} agents={agents} here={myLabel} onClose={() => setPalette(false)} onPick={openTarget} />
      <NewAgentSheet open={!!sheet} initialCwd={sheet ? sheet.cwd : undefined} onClose={() => setSheet(false)} agents={agents} onCreated={(shortId) => shortId && setOpenWhenListed({ shortId, at: Date.now() })} />
    </div>
    </TooltipProvider>
    </MentionAgents.Provider>
    </WhereContext.Provider>
    </UnderwayContext.Provider>
  );
}

/** The project was removed (or merged into another) while its window was open. */
function Gone() {
  return (
    <div data-tauri-drag-region className="flex h-full flex-col items-center justify-center text-center">
      <h1 className="text-xl font-semibold text-ink">This project is gone</h1>
      <p className="mt-1 max-w-sm text-sm text-ink-3">It was removed or renamed. Its agents are still in OpenAdmiral, under their projects.</p>
      <div className="mt-5 flex gap-2">
        <button onClick={() => void invoke("launcher_show", { view: "projects" })} className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-700">
          Open Projects
        </button>
        <button onClick={() => void invoke("float_close")} className="rounded-lg px-4 py-2 text-sm font-semibold text-ink-2 ring-1 ring-line-strong hover:bg-line">
          Close this window
        </button>
      </div>
    </div>
  );
}

function Empty({ name, onNew, pluginInstalled }: { name?: string; onNew: () => void; pluginInstalled: boolean }) {
  return (
    <div data-tauri-drag-region className="relative flex h-full flex-col items-center justify-center text-center">
      <div className="absolute top-3.5 right-5">
        <UnderwayPill />
      </div>
      <img src="/icon.png" alt="" className="mb-4 size-16 opacity-90" />
      <h1 className="text-xl font-semibold text-ink">{!pluginInstalled ? "Connect your Claude Code sessions" : name ? `No agents in ${name} yet` : "Your fleet is quiet"}</h1>
      <p className="mt-1 max-w-sm text-sm text-ink-3">
        {pluginInstalled
          ? "Agents of this project appear here as soon as a Claude Code session with the OpenAdmiral plugin starts in one of its folders, or when you start one."
          : "OpenAdmiral shows every Claude Code session that runs its plugin. Install it once and your sessions appear here."}
      </p>
      <PluginSetup installed={pluginInstalled} className="mt-5 w-full max-w-md" />
      <button
        onClick={onNew}
        className="mt-5 rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white shadow-sm transition-all duration-200 hover:bg-brand-700 focus:outline-none focus:ring-2 focus:ring-brand-500 focus:ring-offset-2"
      >
        Start an agent
      </button>
    </div>
  );
}

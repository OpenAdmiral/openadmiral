import { getCurrentWindow } from "@tauri-apps/api/window";
import { LinkGate } from "@/components/LinkGate";
import { AnimatePresence, MotionGlobalConfig, motion } from "framer-motion";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { Agent } from "@/lib/types";
import { AboutSheet } from "@/components/AboutSheet";
import { AgentDetail } from "@/components/AgentDetail";
import { CostsView } from "@/components/CostsView";
import { useCostReport, useCosts, type RangeDays } from "@/lib/costs";
import { AgentsMap } from "@/components/AgentsMap";
import { NewAgentSheet } from "@/components/NewAgentSheet";
import { CommandPalette } from "@/components/CommandPalette";
import { collect, type Target } from "@/lib/search";
import { Sidebar, type View } from "@/components/Sidebar";
import { useSidebarOrder } from "@/lib/order";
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
import { ArtifactsGallery } from "@/components/ArtifactsPane";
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
import { QueueView } from "@/components/QueueView";
import { pending, useQueueJanitor, type SchedulerEvent } from "@/lib/queue";
import { UnderwayContext, useUnderway } from "@/lib/underway";
import { useStarPrompt } from "@/lib/star";
import { welcomeDecision } from "@/lib/onboarding";
import { Onboarding } from "@/components/Onboarding";
import { pluginBehind, reloadPlugin, usePluginChangedAt } from "@/lib/plugin";
import { recentOrder, useSortMode } from "@/lib/recent";
import { UnderwayPill } from "@/components/UnderwayPill";
import { PluginSetup } from "@/components/PluginSetup";
import { isFloatableView, VIEW_TITLE, viewFloatId, type FloatableView } from "@/components/FloatingView";
import { PanePicker, PaneSlot, PeekPanel, PlaceBanner, SplitPanes, usePlaceKeys, ViewMenu } from "@/components/Split";
import type { OpenHow } from "@/components/Sidebar";
import { useWhere, WhereContext } from "@/lib/where";
import { MentionAgents } from "@/lib/mention";
import { setTerminalAway, setTerminalScale } from "@/components/Terminal";
import { clearPane, isPinned, pin, place, previewPane, prune, putAt, relayout, SINGLE, type SplitLayout } from "@/lib/split";

export default function App() {
  const { agents: rawAgents, rateLimits, now, cliReady, queues, artifacts, requests, loaded, superseded, pluginInstalled } = useAdmiral();
  const [view, setView] = useState<View | null>(null);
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
  const [about, setAbout] = useState(false);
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
  const order = useSidebarOrder(agents, cliReady);
  // My order (projects, as arranged) or Recent (flat, by last activity): the
  // sidebar, the rail and ⌘1–9 / ⌥↑↓ all follow the one shown.
  const [sortMode, setSortMode] = useSortMode();
  const shown = useMemo(() => (sortMode === "recent" ? recentOrder(order.flat) : order.flat), [sortMode, order.flat]);
  useEffect(() => {
    if (!openWhenListed) return;
    if (Date.now() - openWhenListed.at > 60_000) return setOpenWhenListed(null);
    const a = agents.find((x) => x.cli?.id === openWhenListed.shortId || x.id.startsWith(openWhenListed.shortId));
    if (!a) return;
    setOpenWhenListed(null);
    setView({ kind: "agent", id: a.id });
  }, [agents, openWhenListed]);
  renameKey.current = order.renameKey;
  // Project colors follow the sidebar order, everywhere in the app.
  setProjectOrder(order.groups.map((g) => g.label));
  // Select the resumed session so its terminal opens (its id, or the copy's when claude made one).
  const handoffs = useHandoffs(({ to }) => setView({ kind: "agent", id: to }));
  const ui = useUiState();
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
    return () => {
      off.then((u) => u());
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
    if (floats.includes(sessionId)) {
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
    if (v?.kind === "agent" && (floats.includes(v.id) || how === "window")) {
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
    else if (t.kind === "view") setView({ kind: t.view });
    else if (t.kind === "new-agent") setSheet({ cwd: t.cwd });
    else if (t.kind === "shortcuts") setShortcuts(true);
    else if (t.kind === "window") void invoke("window_focus", { label: t.label });
    else if (t.kind === "new-window") void invoke("grid_new", { sessions: [] });
    else showArtifact(t.sessionId, t.artifactId);
  };
  // ⌘K in a floating window picked something this window shows (float.rs palette_pick).
  const openTargetRef = useRef(openTarget);
  openTargetRef.current = openTarget;
  useEffect(() => {
    const off = listen<Target>("openadmiral://palette-pick", (e) => openTargetRef.current(e.payload));
    return () => void off.then((f) => f());
  }, []);
  // Clicking a "needs you" notification brings OpenAdmiral forward: open that agent (its terminal shows the prompt).
  const agentsRef = useRef(agents);
  agentsRef.current = agents;
  useEffect(() => {
    const off = getCurrentWindow().onFocusChanged(({ payload: focused }) => {
      if (!focused) return;
      const id = takeAttention((x) => agentsRef.current.some((a) => a.id === x && a.status === "waiting"));
      if (id) setView({ kind: "agent", id });
    });
    return () => {
      off.then((u) => u());
    };
  }, []);
  // Help → Keyboard Shortcuts (its ⌘/ accelerator lands here too, before the webview sees the key).
  useEffect(() => {
    const off = listen("openadmiral://shortcuts", () => setShortcuts(true));
    return () => {
      off.then((u) => u());
    };
  }, []);
  useEffect(() => {
    const off = listen("openadmiral://about", () => setAbout(true));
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
  // A newer version (the updater checks at launch, every 6 h and from Help → Check for Updates…).
  const [update, setUpdate] = useState<{ version: string; installing: boolean } | null>(null);
  useEffect(() => {
    const offs = [
      listen<{ version: string }>("openadmiral://update", (e) => setUpdate({ version: e.payload.version, installing: false })),
      listen<string>("openadmiral://update-none", (e) => life.notify(`You're up to date: OpenAdmiral ${e.payload} is the latest version.`)),
      listen<string>("openadmiral://update-error", (e) => life.notify(`Could not check for updates: ${e.payload}`, "error")),
    ];
    return () => offs.forEach((off) => off.then((u) => u()));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const installUpdate = () => {
    setUpdate((u) => (u ? { ...u, installing: true } : u));
    invoke("update_install").catch((err) => {
      setUpdate((u) => (u ? { ...u, installing: false } : u));
      life.notify(`The update failed: ${String(err)}`, "error");
    });
  };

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

  // A workspace's setup or archive script (src-tauri scripts.rs): say how it went.
  useEffect(() => {
    const off = listen<{ kind: string; workspace: string; state: string; log: string }>("openadmiral://script", (e) => {
      const { kind, workspace, state, log } = e.payload;
      const name = workspace.split(/[\\/]/).pop();
      const show = { label: "Show log", run: () => void invoke("reveal_path", { path: log }) };
      if (state === "running") life.notify(`Running the ${kind} script in ${name}…`);
      else if (state === "done") life.notify(`The ${kind} script finished in ${name}.`, "info", show);
      else life.notify(`The ${kind} script failed in ${name}.`, "error", show);
    });
    return () => void off.then((u) => u());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // The scheduler (Rust) resumed a closed agent for a due item, or could not.
  useEffect(() => {
    const off = listen<SchedulerEvent>("openadmiral://scheduler", (e) => {
      const ev = e.payload;
      const who = ev.name || ev.sessionId.slice(0, 8);
      if (ev.state === "resumed") life.notify(`Resumed ${who} to run its scheduled Up next item.`);
      else if (ev.state === "error") life.notify(`Could not resume ${who} for its scheduled item: ${ev.error ?? "unknown error"}. OpenAdmiral retries in 10 minutes.`, "error");
    });
    return () => {
      off.then((u) => u());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const costReport = useCostReport();
  const [costRange, setCostRange] = useState<RangeDays>(30);
  const costs = useCosts(costReport.report, agents, costRange);
  // The menu bar's fleet report shows today's cost (src-tauri/src/tray.rs).
  useEffect(() => {
    invoke("tray_today", { usd: costs?.today ?? null }).catch(() => {});
  }, [costs?.today]);
  // Clicks in the menu bar menu: an agent, a view, a new agent, the Underway panel.
  useEffect(() => {
    const offs = [
      listen<{ kind: string; id?: string }>("openadmiral://navigate", (e) => {
        const { kind, id } = e.payload;
        if (kind === "agent" && id) setView({ kind: "agent", id });
        else if (kind === "agents" || kind === "costs" || kind === "queue" || kind === "artifacts") setView({ kind });
      }),
      listen("openadmiral://new-agent", () => setSheet({})),
      listen("openadmiral://underway-panel", () => window.dispatchEvent(new CustomEvent("openadmiral:tip", { detail: "underway" }))),
    ];
    return () => offs.forEach((p) => void p.then((off) => off()));
  }, []);

  const [preview, setPreview] = useState(false);
  // The welcome tour: once, on a first run; again from Help → Welcome Tour.
  const [welcome, setWelcome] = useState<number | null>(null);
  const decision = welcomeDecision({ uiLoaded: ui.loaded, agentsLoaded: loaded && cliReady, onboarded: ui.onboarded, agents });
  useEffect(() => {
    if (preview) return;
    if (decision === "show") setWelcome((w) => w ?? 0);
    else if (decision === "done") ui.setOnboarded();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [decision, preview]);
  useEffect(() => {
    const off = listen("openadmiral://welcome", () => setWelcome(0));
    // Preview: OPENADMIRAL_TIP=welcome[:1-4|:done] opens it on that step.
    const onTip = (e: Event) => {
      const d = String((e as CustomEvent).detail ?? "");
      if (!d.startsWith("welcome") || d === "welcome:done-ready") return;
      const arg = d.split(":")[1];
      setWelcome(arg === "done" ? 3 : Math.max(0, Number(arg || 1) - 1));
      if (arg === "done") setTimeout(() => window.dispatchEvent(new CustomEvent("openadmiral:tip", { detail: "welcome:done" })), 400);
    };
    window.addEventListener("openadmiral:tip", onTip);
    return () => {
      off.then((u) => u());
      window.removeEventListener("openadmiral:tip", onTip);
    };
  }, []);
  const star = useStarPrompt(agents, underway.state, preview || welcome !== null);
  const [previewChecks, setPreviewChecks] = useState({ attach: false, probe: false });
  useEffect(() => {
    devEnv.then((d) => {
      setPreview(d.preview);
      setPreviewChecks({ attach: !!d.attach, probe: !!d.probe });
      if (d.select) setView({ kind: "agent", id: d.select });
      if (d.view === "agents" || d.view === "costs" || d.view === "artifacts" || d.view === "queue") setView({ kind: d.view });
      if (d.view === "about") setAbout(true);
      // OPENADMIRAL_VIEW=search:<query> (preview): ⌘K open on that query, for a screenshot.
      if (d.view?.startsWith("search")) setTimeout(() => setPalette(d.view!.slice(7)), 1500);
      // OPENADMIRAL_VIEW=split:<layout>[:dense] (preview): the chat split, for a screenshot.
      // OPENADMIRAL_VIEW=floatwin:<id> (preview): opens that agent's real floating window.
      if (d.view?.startsWith("floatwin:")) void invoke("float_open", { sessionId: d.view.slice(9), title: "Preview" }).catch((e) => invoke("frontend_log", { level: "float", message: String(e) }));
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

  // Land on whoever needs attention first, else the first live agent.
  useEffect(() => {
    if (view || !order.ready || !cliReady || order.flat.length === 0) return;
    setView({ kind: "agent", id: order.flat[0].id });
  }, [order.flat, order.ready, cliReady, view]);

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
    if (!viewAgent) return;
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
  }, [viewAgent]);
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
    if (!cliReady || agents.length === 0) return;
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
  // Agents in floating windows: the main window's terminal steps aside for each.
  const [floats, setFloats] = useState<string[]>([]);
  const floatsBefore = useRef<string[]>([]);
  useEffect(() => {
    // The event can come before this window listens (windows restored at start, a floating
    // window's grid reporting its panes): ask again on focus and every few seconds.
    const ask = () => invoke<string[]>("floats").then((f) => setFloats((old) => (old.length === f.length && old.every((x, i) => x === f[i]) ? old : f)), () => {});
    void ask();
    const off = listen<string[]>("openadmiral://floats", (e) => setFloats(e.payload));
    const t = setInterval(() => !document.hidden && void ask(), 4000);
    window.addEventListener("focus", ask);
    return () => {
      void off.then((f) => f());
      clearInterval(t);
      window.removeEventListener("focus", ask);
    };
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
  // Back from its window: it takes an empty pane if there is one, else the active one.
  const dockRef = useRef<(id: string) => void>(() => {});
  dockRef.current = (id) => {
    if (id.startsWith("view-")) {
      const kind = id.slice(5);
      if (isFloatableView(kind)) setView({ kind });
      return;
    }
    const empty = split.panes.indexOf(null);
    if (empty !== -1 && !split.panes.includes(id)) ui.setSplit((s) => ({ ...(s ?? SINGLE), active: empty }));
    setView({ kind: "agent", id });
  };
  useEffect(() => {
    const off = getCurrentWebviewWindow().listen<string>("openadmiral://float-docked", (e) => dockRef.current(e.payload));
    return () => void off.then((f) => f());
  }, []);
  const floatView = (kind: FloatableView) => invoke("float_open", { sessionId: viewFloatId(kind), title: VIEW_TITLE[kind] }).catch((e) => life.notify(String(e), "error"));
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
        "new-agent": () => setSheet({}),
        "view-agents": () => setView({ kind: "agents" }),
        "view-artifacts": () => setView({ kind: "artifacts" }),
        "view-costs": () => setView({ kind: "costs" }),
        "view-queue": () => setView({ kind: "queue" }),
        "split-toggle": toggleSplit,
        "text-bigger": () => ui.stepText(1),
        "text-smaller": () => ui.stepText(-1),
        // Close the selected agent (the app menu has no Close Window, so ⌘W is ours).
        "close-agent": () => {
          const a = view?.kind === "agent" ? agents.find((x) => x.id === view.id) : undefined;
          if (a?.cli) life.actions.close(a);
        },
      };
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
  const where = useWhere("main", undefined);
  const viewMenu = (
    <ViewMenu
      layout={split.layout}
      onLayout={setLayout}
      scale={textScale}
      onScale={ui.stepText}
      dense={!!ui.densePanes}
      onDense={ui.toggleDensePanes}
      onToWindow={
        split.panes.filter(Boolean).length
          ? () => void invoke("grid_new", { sessions: split.panes.filter(Boolean) }).catch((e) => life.notify(`Could not open the window: ${String(e)}`, "error"))
          : undefined
      }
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
      floatAction={floats.includes(a.id) ? undefined : { kind: "float", run: () => life.actions.float(a) }}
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
            groups={sortMode === "recent" ? [{ key: "recent", label: "Recent", agents: shown }] : order.groups}
            tree={sortMode === "recent" ? undefined : order.spaces.tree}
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
        update={update ? { ...update, install: installUpdate } : undefined}
        pluginBehind={{ count: behindIds.length, reload: () => void reloadPlugins(behindIds) }}
        unplugged={(() => {
          const list = agents.filter((a) => a.unplugged);
          return { installed: pluginInstalled, count: list.length, open: () => list[0] && setView({ kind: "agent", id: list[0].id }) };
        })()}
        groups={order.groups}
        sort={{ mode: sortMode, set: setSortMode, recent: sortMode === "recent" ? shown : [], now }}
        queues={queues}
        unseen={seen.unseen}
        requests={requests}
        artifactCount={artifacts.length}
        rateLimits={rateLimits}
        view={view}
        onFloatView={floatView}
        onMoveTop={order.moveTop}
        spaces={order.spaces}
        onMoveAgent={order.moveAgent}
        onResetOrder={order.reset}
        actions={life.actions}
        onClearEnded={() => life.clearEnded(agents)}
        // Today not read yet while sessions spend: no "$0.00" beside them.
        todayCost={costs && !(costs.today === 0 && agents.some((a) => a.status !== "ended" && (a.session?.costUsd ?? 0) > 0)) ? costs.today : undefined}
        onSelect={selectView}
        onNew={(cwd) => setSheet({ cwd })}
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
            {view?.kind === "artifacts" ? (
              <ArtifactsGallery artifacts={artifacts} agents={agents} now={now} isUnseen={seen.isUnseen} markSeen={seen.markSeen} markAllSeen={seen.markAllSeen} onError={(m) => life.notify(m, "error")} />
            ) : view?.kind === "costs" ? (
              <CostsView
                costs={costs}
                range={costRange}
                onRange={setCostRange}
                fetchedAt={costReport.report?.fetchedAt}
                loading={costReport.loading}
                error={costReport.error}
                onRefresh={costReport.refresh}
                agents={agents}
                rateLimits={rateLimits}
                now={now}
                onJump={(id) => setView({ kind: "agent", id })}
              />
            ) : view?.kind === "agents" ? (
              <AgentsMap tree={order.spaces.tree} agents={agents} queues={queues} onJump={(id) => setView({ kind: "agent", id })} />
            ) : view?.kind === "queue" ? (
              <QueueView queues={queues} agents={agents} now={now} onJump={(id) => setView({ kind: "agent", id })} onError={(m) => life.notify(m, "error")} />
            ) : selected && split.layout !== "1" ? (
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
                        onWindow={() => {
                          setPeek(null);
                          void invoke("float_open", { sessionId: peekAgent.id, title: peekAgent.name });
                        }}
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
              <Empty onNew={() => setSheet({})} pluginInstalled={pluginInstalled} />
            )}
          </motion.div>
        </AnimatePresence>
      </main>
      <ConfirmDialog confirm={life.confirm} onClose={() => life.setConfirm(null)} />
      <RestartTrustDialog ask={life.trustAsk} onRetry={life.trustRetry} onCancel={life.trustCancel} />
      <AnimatePresence>
        {welcome !== null && (
          <Onboarding
            step={welcome}
            agents={agents}
            pluginInstalled={pluginInstalled}
            onNewAgent={() => setSheet({})}
            onClose={({ agentId, underway: openUnderway }) => {
              ui.setOnboarded();
              setWelcome(null);
              if (agentId) setView({ kind: "agent", id: agentId });
              if (openUnderway) setTimeout(() => window.dispatchEvent(new CustomEvent("openadmiral:tip", { detail: "underway" })), 400);
            }}
          />
        )}
      </AnimatePresence>
      <Notices notices={life.notices} star={star} />
      <LinkGate />
      <ShortcutsSheet open={shortcuts} onClose={() => setShortcuts(false)} />
      <CommandPalette open={palette !== false} initialQuery={palette || ""} hits={paletteHits} agents={agents} here="main" onClose={() => setPalette(false)} onPick={openTarget} />
      <AboutSheet open={about} onClose={() => setAbout(false)} />
      <NewAgentSheet open={!!sheet} initialCwd={sheet ? sheet.cwd : undefined} onClose={() => setSheet(false)} agents={agents} onCreated={(shortId) => shortId && setOpenWhenListed({ shortId, at: Date.now() })} />
    </div>
    </TooltipProvider>
    </MentionAgents.Provider>
    </WhereContext.Provider>
    </UnderwayContext.Provider>
  );
}

function Empty({ onNew, pluginInstalled }: { onNew: () => void; pluginInstalled: boolean }) {
  return (
    <div data-tauri-drag-region className="relative flex h-full flex-col items-center justify-center text-center">
      <div className="absolute top-3.5 right-5">
        <UnderwayPill />
      </div>
      <img src="/icon.png" alt="" className="mb-4 size-16 opacity-90" />
      <h1 className="text-xl font-semibold text-ink">{pluginInstalled ? "Your fleet is quiet" : "Connect your Claude Code sessions"}</h1>
      <p className="mt-1 max-w-sm text-sm text-ink-3">
        {pluginInstalled
          ? "Agents appear here as soon as a Claude Code session with the OpenAdmiral plugin starts, or when you start one."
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

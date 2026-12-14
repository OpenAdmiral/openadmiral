import { getCurrentWindow } from "@tauri-apps/api/window";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { AnimatePresence, MotionGlobalConfig, motion } from "framer-motion";
import { AddFolderLinearIcon, AddLinearIcon, MenuDotsLinearIcon, WindowFrameLinearIcon } from "@solar-icons/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Agent } from "@/lib/types";
import { AboutSheet } from "./AboutSheet";
import { AgentsMap } from "./AgentsMap";
import { ArtifactsGallery } from "./ArtifactsPane";
import { CommandPalette } from "./CommandPalette";
import { CostsView } from "./CostsView";
import { LinkGate } from "./LinkGate";
import { NewAgentSheet } from "./NewAgentSheet";
import { NewProjectSheet } from "./NewProjectSheet";
import { Onboarding } from "./Onboarding";
import { ConfirmDialog, Notices } from "./Overlays";
import { colorOf, ProjectCounts, ProjectTile } from "./ProjectSwitcher";
import { QueueView } from "./QueueView";
import { Rail } from "./Rail";
import { ShortcutsSheet } from "./ShortcutsSheet";
import { Sidebar, type OpenHow, type View } from "./Sidebar";
import { StatusIcon } from "./StatusIcon";
import { Tip, TipLabel, TooltipProvider } from "./Tooltip";
import { RestartTrustDialog } from "./TrustPanel";
import { UnderwayPill } from "./UnderwayPill";
import { PluginSetup } from "./PluginSetup";
import { VIEW_TITLE, viewFloatId, type FloatableView } from "./FloatingView";
import { useAdmiral } from "@/lib/admiral";
import { useSeen } from "@/lib/artifacts";
import { takeAttention } from "@/lib/attention";
import { useCostReport, useCosts, type RangeDays } from "@/lib/costs";
import { devEnv } from "@/lib/dev";
import { useDockIcons } from "@/lib/dockIcon";
import { useLifecycle } from "@/lib/lifecycle";
import { MentionAgents } from "@/lib/mention";
import { welcomeDecision } from "@/lib/onboarding";
import { useSidebarOrder } from "@/lib/order";
import { pluginBehind, reloadPlugin, usePluginChangedAt } from "@/lib/plugin";
import { lastUsedAt, projectOfAgent, projectsOf, syncOf, type Project } from "@/lib/projects";
import { pending, useQueueJanitor, type SchedulerEvent } from "@/lib/queue";
import { recentOrder, useSortMode } from "@/lib/recent";
import { useRename } from "@/lib/rename";
import { collect, type Target } from "@/lib/search";
import { matchShortcut, type ShortcutId } from "@/lib/shortcuts";
import { useStarPrompt } from "@/lib/star";
import { useUiState } from "@/lib/ui";
import { UnderwayContext, useUnderway } from "@/lib/underway";
import { ago, cn, setProjectOrder } from "@/lib/utils";
import { useWhere, WhereContext } from "@/lib/where";
import { popupMenu } from "@/lib/menu";

/** The project windows open now (their projects' ids), asked again on focus and every few seconds. */
function useOpenProjects() {
  const [ids, setIds] = useState<string[]>([]);
  useEffect(() => {
    const ask = () =>
      invoke<{ id?: string | null }[]>("window_list")
        .then((list) => {
          const next = [...new Set(list.map((w) => w.id ?? "").filter((id) => id.startsWith("p-")).map((id) => id.slice(2).replace(/--\d+$/, "")))].sort();
          setIds((old) => (old.join() === next.join() ? old : next));
        })
        .catch(() => {});
    void ask();
    const t = setInterval(() => !document.hidden && void ask(), 2500);
    const off = listen("openadmiral://floats", () => void ask());
    window.addEventListener("focus", ask);
    return () => {
      clearInterval(t);
      void off.then((f) => f());
      window.removeEventListener("focus", ask);
    };
  }, []);
  return ids;
}

const openProject = (id: string, select?: string, another = false) => void invoke("project_open", { id, select: select ?? null, another });
/** An agent: in its project's window (float.rs routes it). */
const openAgent = (id: string) => void invoke("float_open", { sessionId: id, title: "" });

/**
 * The main window: every project, with its agents, a click away from its own window; the
 * fleet-wide views (Agents map, Up next, Costs, Artifacts); and where projects are made and
 * arranged (the full sidebar, as before). It shows no terminal: agents live in their projects'
 * windows (App.tsx).
 */
export function Launcher() {
  const { agents: rawAgents, rateLimits, now, cliReady, queues, artifacts, requests, loaded, superseded, pluginInstalled } = useAdmiral();
  const [view, setView] = useState<View>({ kind: "projects" });
  const [sheet, setSheet] = useState<false | { cwd?: string }>(false);
  const [newProject, setNewProject] = useState<false | { folder?: string; edit?: string }>(false);
  const [shortcuts, setShortcuts] = useState(false);
  const [about, setAbout] = useState(false);
  const [palette, setPalette] = useState<false | string>(false);
  const life = useLifecycle(rawAgents);
  const underway = useUnderway();
  const pluginChangedAt = usePluginChangedAt();
  const reloadPlugins = useCallback(
    (ids: string[]) =>
      reloadPlugin(ids).then(
        (n) => life.notify(n === 1 ? "Reloading the plugin: the session does it as soon as it is idle." : `Reloading the plugin in ${n} sessions, each as soon as it is idle.`),
        (e) => life.notify(String(e), "error"),
      ),
    [life.notify],
  );
  const renameKey = useRef<(a: Agent, from: string, to: string) => void>(() => {});
  const rename = useRename(rawAgents, now, (a, from, to) => renameKey.current(a, from, to), (t) => life.notify(t, "error"));
  const agents = rename.agents;
  const behindIds = agents.filter((a) => pluginBehind(a, pluginChangedAt)).map((a) => a.id);
  const order = useSidebarOrder(agents, cliReady);
  renameKey.current = order.renameKey;
  setProjectOrder(order.groups.map((g) => g.label));
  const [sortMode, setSortMode] = useSortMode();
  const shown = useMemo(() => (sortMode === "recent" ? recentOrder(order.flat) : order.flat), [sortMode, order.flat]);
  const ui = useUiState();
  const seen = useSeen(artifacts, loaded);
  const projects = useMemo(() => projectsOf(order.spaces.tree), [order.spaces.tree]);
  const openIds = useOpenProjects();

  // The backend routes agents to their projects' windows and draws the menu bar and the Dock from these.
  const sync = useMemo(() => syncOf(projects), [projects]);
  const syncKey = JSON.stringify(sync);
  useEffect(() => {
    if (!order.ready) return;
    void invoke("projects_sync", { projects: sync }).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [syncKey, order.ready]);
  useDockIcons(order.ready ? projects : []);

  useQueueJanitor(queues, superseded);
  const scheduledCount = Object.values(queues).reduce((n, e) => n + pending(e).length, 0);

  // A new agent from the + sheet: its project's window opens on it once the CLI lists it.
  const [openWhenListed, setOpenWhenListed] = useState<{ shortId: string; at: number } | null>(null);
  useEffect(() => {
    if (!openWhenListed) return;
    if (Date.now() - openWhenListed.at > 60_000) return setOpenWhenListed(null);
    const a = agents.find((x) => x.cli?.id === openWhenListed.shortId || x.id.startsWith(openWhenListed.shortId));
    const p = a && projectOfAgent(projects, a.id);
    if (!a || !p) return;
    setOpenWhenListed(null);
    openProject(p.id, a.id);
  }, [agents, projects, openWhenListed]);

  // An agent asked for before its project was known (the backend had nobody to route it to).
  const waitingFor = useRef<{ id: string; at: number } | null>(null);
  const showAgent = useCallback(
    (id: string) => {
      const p = projectOfAgent(projects, id);
      if (p) return openProject(p.id, id);
      waitingFor.current = { id, at: Date.now() };
    },
    [projects],
  );
  useEffect(() => {
    const w = waitingFor.current;
    if (!w) return;
    if (Date.now() - w.at > 30_000) return void (waitingFor.current = null);
    const p = projectOfAgent(projects, w.id);
    if (p) {
      waitingFor.current = null;
      openProject(p.id, w.id);
    }
  }, [projects]);

  const selectView = (v: View | null, how?: OpenHow) => {
    if (!v) return;
    if (v.kind === "agent") {
      const p = projectOfAgent(projects, v.id);
      if (p && how === "window") return openProject(p.id, v.id, true);
      return showAgent(v.id);
    }
    setView(v);
  };

  // Clicks in the menu bar menu and the app menu, sent to this window.
  useEffect(() => {
    const me = getCurrentWebviewWindow();
    const offs = [
      me.listen<{ kind: string; id?: string }>("openadmiral://navigate", (e) => {
        const { kind, id } = e.payload;
        if (kind === "agent" && id) showAgent(id);
        else if (kind === "new-project") setNewProject({});
        else if (kind === "new-agent") setSheet({});
        else if (kind === "projects" || kind === "agents" || kind === "costs" || kind === "queue" || kind === "artifacts") setView({ kind });
      }),
      me.listen("openadmiral://new-agent", () => setSheet({})),
      me.listen("openadmiral://underway-panel", () => window.dispatchEvent(new CustomEvent("openadmiral:tip", { detail: "underway" }))),
      // "Open in OpenAdmiral" for an agent no project window holds yet.
      me.listen<{ sessionId?: string }>("openadmiral://focus", (e) => e.payload?.sessionId && showAgent(e.payload.sessionId)),
      listen("openadmiral://about", () => setAbout(true)),
      listen("openadmiral://shortcuts", () => document.hasFocus() && setShortcuts(true)),
    ];
    return () => offs.forEach((p) => void p.then((off) => off()));
  }, [showAgent]);

  // Clicking a "needs you" notification brings OpenAdmiral forward: that agent, in its project's window.
  const agentsRef = useRef(agents);
  agentsRef.current = agents;
  useEffect(() => {
    const off = getCurrentWindow().onFocusChanged(({ payload: focused }) => {
      if (!focused) return;
      const id = takeAttention((x) => agentsRef.current.some((a) => a.id === x && a.status === "waiting"));
      if (id) openAgent(id);
    });
    return () => void off.then((u) => u());
  }, []);

  // Updates, scripts and the scheduler: said here, once.
  const [update, setUpdate] = useState<{ version: string; installing: boolean } | null>(null);
  useEffect(() => {
    const offs = [
      listen<{ version: string }>("openadmiral://update", (e) => setUpdate({ version: e.payload.version, installing: false })),
      listen<string>("openadmiral://update-none", (e) => life.notify(`You're up to date: OpenAdmiral ${e.payload} is the latest version.`)),
      listen<string>("openadmiral://update-error", (e) => life.notify(`Could not check for updates: ${e.payload}`, "error")),
      listen<{ kind: string; workspace: string; state: string; log: string }>("openadmiral://script", (e) => {
        const { kind, workspace, state, log } = e.payload;
        const name = workspace.split(/[\\/]/).pop();
        const show = { label: "Show log", run: () => void invoke("reveal_path", { path: log }) };
        if (state === "running") life.notify(`Running the ${kind} script in ${name}…`);
        else if (state === "done") life.notify(`The ${kind} script finished in ${name}.`, "info", show);
        else life.notify(`The ${kind} script failed in ${name}.`, "error", show);
      }),
      listen<SchedulerEvent>("openadmiral://scheduler", (e) => {
        const ev = e.payload;
        const who = ev.name || ev.sessionId.slice(0, 8);
        if (ev.state === "resumed") life.notify(`Resumed ${who} to run its scheduled Up next item.`);
        else if (ev.state === "error") life.notify(`Could not resume ${who} for its scheduled item: ${ev.error ?? "unknown error"}. OpenAdmiral retries in 10 minutes.`, "error");
      }),
      listen<{ sessionId: string; name: string }>("openadmiral://resumed", (e) => life.notify(`Back online: ${e.payload.name || "an agent"} carries on where the connection dropped`)),
    ];
    return () => offs.forEach((off) => void off.then((u) => u()));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const installUpdate = () => {
    setUpdate((u) => (u ? { ...u, installing: true } : u));
    invoke("update_install").catch((err) => {
      setUpdate((u) => (u ? { ...u, installing: false } : u));
      life.notify(`The update failed: ${String(err)}`, "error");
    });
  };

  const costReport = useCostReport();
  const [costRange, setCostRange] = useState<RangeDays>(30);
  const costs = useCosts(costReport.report, agents, costRange);
  useEffect(() => {
    invoke("tray_today", { usd: costs?.today ?? null }).catch(() => {});
  }, [costs?.today]);
  const todayCost = costs && !(costs.today === 0 && agents.some((a) => a.status !== "ended" && (a.session?.costUsd ?? 0) > 0)) ? costs.today : undefined;

  // The welcome tour: once, on a first run; again from Help → Welcome Tour.
  const [preview, setPreview] = useState(false);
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
    return () => void off.then((u) => u());
  }, []);
  const star = useStarPrompt(agents, underway.state, preview || welcome !== null);

  // Preview: OPENADMIRAL_VIEW=projects|agents|costs|queue|artifacts|new-project|search:<q>|project:<id>.
  useEffect(() => {
    devEnv.then((d) => {
      setPreview(d.preview);
      if (d.view === "agents" || d.view === "costs" || d.view === "artifacts" || d.view === "queue" || d.view === "projects") setView({ kind: d.view });
      if (d.view === "about") setAbout(true);
      if (d.view === "new-project") setTimeout(() => setNewProject({}), 1200);
      if (d.view?.startsWith("search")) setTimeout(() => setPalette(d.view!.slice(7)), 1500);
      if (d.sort === "recent" || d.sort === "order") setSortMode(d.sort);
      if (d.rail) ui.toggleLeft();
      if (d.shot) {
        document.documentElement.dataset.shot = "";
        MotionGlobalConfig.skipAnimations = true;
      }
      if (d.tip) setTimeout(() => window.dispatchEvent(new CustomEvent("openadmiral:tip", { detail: d.tip })), 3500);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // OPENADMIRAL_VIEW=project:<n>|<id> (preview): opens that project's real window once the projects are known.
  const previewOpened = useRef(false);
  useEffect(() => {
    if (previewOpened.current || !order.ready || !projects.length) return;
    devEnv.then((d) => {
      if (previewOpened.current || !d.view?.startsWith("project:")) return;
      previewOpened.current = true;
      const arg = d.view.slice(8);
      const p = projects.find((x) => x.id === arg) ?? projects[Number(arg) - 1];
      if (p) setTimeout(() => openProject(p.id, d.select), 800);
    });
  }, [order.ready, projects]);

  const floatView = (kind: FloatableView) => invoke("float_open", { sessionId: viewFloatId(kind), title: VIEW_TITLE[kind] }).catch((e) => life.notify(String(e), "error"));

  const paletteHits = useMemo(
    () => (palette !== false ? collect(agents, artifacts, queues, [...new Map(order.groups.map((g) => [g.key, { key: g.key, label: g.label }])).values()]) : []),
    [palette, agents, artifacts, queues, order.groups],
  );
  const openTarget = (t: Target) => {
    if (t.kind === "agent") showAgent(t.id);
    else if (t.kind === "view") setView({ kind: t.view });
    else if (t.kind === "new-agent") setSheet({ cwd: t.cwd });
    else if (t.kind === "shortcuts") setShortcuts(true);
    else if (t.kind === "window") void invoke("window_focus", { label: t.label });
    else if (t.kind === "new-window") setNewProject({});
    else void invoke("float_focus", { sessionId: t.sessionId, focus: { kind: "artifact", sessionId: t.sessionId, artifactId: t.artifactId, at: Date.now() } });
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const id = matchShortcut(e);
      if (!id) return;
      if (id === "agent-n" || id === "project-n") {
        // ⌘1–9 (and ⌘⌥1–9, as in project windows): the projects, as numbered here.
        const p = projects[Number(e.code.slice(5)) - 1];
        if (p) {
          e.preventDefault();
          openProject(p.id);
        }
        return;
      }
      const run: Partial<Record<ShortcutId, () => void>> = {
        "toggle-sidebar": ui.toggleLeft,
        shortcuts: () => setShortcuts(true),
        search: () => setPalette((p) => (p === false ? "" : false)),
        "new-agent": () => setSheet({}),
        "view-agents": () => setView({ kind: "agents" }),
        "view-artifacts": () => setView({ kind: "artifacts" }),
        "view-costs": () => setView({ kind: "costs" }),
        "view-queue": () => setView({ kind: "queue" }),
      };
      const action = run[id];
      if (!action) return;
      e.preventDefault();
      action();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [projects, ui]);

  const where = useWhere("main", undefined);

  return (
    <UnderwayContext.Provider value={underway}>
      <WhereContext.Provider value={where}>
        <MentionAgents.Provider value={agents}>
          <TooltipProvider>
            <div className="flex h-full">
              <div className="h-full shrink-0 overflow-hidden bg-sidebar transition-[width] duration-200 ease-out motion-reduce:transition-none" style={{ width: ui.leftCollapsed ? 44 : 272 }}>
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
                      return { installed: pluginInstalled, count: list.length, open: () => list[0] && showAgent(list[0].id) };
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
                    todayCost={todayCost}
                    onSelect={selectView}
                    onNew={(cwd) => setSheet({ cwd })}
                    renaming={rename.editing ? { id: rename.editing, save: rename.commit, cancel: rename.cancel } : undefined}
                  />
                )}
              </div>
              <main data-rail={ui.leftCollapsed ? "" : undefined} className="relative min-w-0 flex-1 border-l border-line bg-panel shadow-[-1px_0_0_0_var(--color-line)]">
                <AnimatePresence mode="wait" initial={false}>
                  <motion.div key={view.kind} className="h-full" initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.14 }}>
                    {view.kind === "artifacts" ? (
                      <ArtifactsGallery artifacts={artifacts} agents={agents} now={now} isUnseen={seen.isUnseen} markSeen={seen.markSeen} markAllSeen={seen.markAllSeen} onError={(m) => life.notify(m, "error")} />
                    ) : view.kind === "costs" ? (
                      <CostsView costs={costs} range={costRange} onRange={setCostRange} fetchedAt={costReport.report?.fetchedAt} loading={costReport.loading} error={costReport.error} onRefresh={costReport.refresh} agents={agents} rateLimits={rateLimits} now={now} onJump={openAgent} />
                    ) : view.kind === "agents" ? (
                      <AgentsMap tree={order.spaces.tree} agents={agents} queues={queues} onJump={openAgent} />
                    ) : view.kind === "queue" ? (
                      <QueueView queues={queues} agents={agents} now={now} onJump={openAgent} onError={(m) => life.notify(m, "error")} />
                    ) : (
                      <ProjectsHome
                        projects={projects}
                        openIds={openIds}
                        agents={agents}
                        todayCost={todayCost}
                        pluginInstalled={pluginInstalled}
                        ready={order.ready && cliReady}
                        onNewProject={(folder) => setNewProject({ folder })}
                        onEdit={(p) => setNewProject({ edit: p.id })}
                        onNewAgent={(cwd) => setSheet({ cwd })}
                        onView={(kind) => setView({ kind })}
                        scheduledCount={scheduledCount}
                        onRemove={(p) =>
                          life.setConfirm({
                            title: `Remove the project ${p.name}?`,
                            body: "Its folders and agents stay in OpenAdmiral, each on its own. Nothing on disk changes.",
                            action: "Remove",
                            run: async () => {
                              if (p.spaceId) order.spaces.remove(p.spaceId);
                            },
                          })
                        }
                        onRename={(p, name) => p.spaceId && order.spaces.update(p.spaceId, { name })}
                      />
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
                      if (agentId) showAgent(agentId);
                      // A first project, right after the tour, when there is none yet.
                      else if (!projects.some((p) => p.kind === "space")) setNewProject({});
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
              <NewProjectSheet
                open={!!newProject}
                initialFolder={newProject ? newProject.folder : undefined}
                editing={newProject && newProject.edit ? projects.find((p) => p.id === newProject.edit) : undefined}
                onClose={() => setNewProject(false)}
                agents={agents}
                projects={projects}
                spaces={order.spaces}
                onCreated={({ projectId, folder, newAgent, select }) => {
                  setNewProject(false);
                  // The order is saved first: the new window reads it when it loads.
                  setTimeout(() => openProject(projectId, select), 400);
                  if (newAgent) setTimeout(() => setSheet({ cwd: folder }), 500);
                }}
              />
            </div>
          </TooltipProvider>
        </MentionAgents.Provider>
      </WhereContext.Provider>
    </UnderwayContext.Provider>
  );
}

function ProjectsHome({
  projects,
  openIds,
  agents,
  todayCost,
  pluginInstalled,
  ready,
  scheduledCount,
  onNewProject,
  onEdit,
  onNewAgent,
  onView,
  onRemove,
  onRename,
}: {
  projects: Project[];
  openIds: string[];
  agents: Agent[];
  todayCost?: number;
  pluginInstalled: boolean;
  ready: boolean;
  scheduledCount: number;
  onNewProject: (folder?: string) => void;
  onEdit: (p: Project) => void;
  onNewAgent: (cwd?: string) => void;
  onView: (kind: "queue" | "costs") => void;
  onRemove: (p: Project) => void;
  onRename: (p: Project, name: string) => void;
}) {
  const waiting = agents.filter((a) => a.status === "waiting");
  const working = agents.filter((a) => a.status === "working").length;
  const made = projects.filter((p) => p.kind === "space");
  const loose = projects.filter((p) => p.kind === "folder");
  const [renaming, setRenaming] = useState<string | null>(null);
  const card = (p: Project, i: number) => (
    <ProjectCard
      key={p.id}
      project={p}
      n={projects.indexOf(p) + 1}
      index={i}
      open={openIds.includes(p.id)}
      renaming={renaming === p.id}
      onRenamed={(name) => {
        setRenaming(null);
        if (name.trim() && name.trim() !== p.name) onRename(p, name.trim());
      }}
      onMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        void popupMenu([
          { id: `project:open:${p.id}`, text: openIds.includes(p.id) ? "Bring Its Window Forward" : "Open", action: () => openProject(p.id) },
          { id: `project:another:${p.id}`, text: "Open Another Window", action: () => openProject(p.id, undefined, true) },
          { separator: true },
          { id: `project:new-agent:${p.id}`, text: "New Agent in It…", action: () => onNewAgent(p.folders[0]) },
          ...(p.kind === "space"
            ? [{ id: `project:edit:${p.id}`, text: "Edit Name, Folders and Logo…", action: () => onEdit(p) }, { id: `project:rename:${p.id}`, text: "Rename…", action: () => setRenaming(p.id) }, { separator: true } as const, { id: `project:remove:${p.id}`, text: "Remove Project…", action: () => onRemove(p) }]
            : [{ separator: true } as const, { id: `project:make:${p.id}`, text: "Make It a Project…", action: () => onNewProject(p.key) }]),
        ]);
      }}
    />
  );
  return (
    <div className="h-full overflow-y-auto">
      <div data-tauri-drag-region className="sticky top-0 z-10 flex h-[52px] items-center justify-end gap-2 bg-panel/90 px-5 backdrop-blur">
        <UnderwayPill />
      </div>
      <div className="mx-auto max-w-[1100px] px-8 pb-12">
        <div className="mb-5 flex items-end justify-between gap-4">
          <div>
            <h1 className="text-[26px] font-semibold tracking-[-0.02em] text-ink">Projects</h1>
            <p className="mt-0.5 text-sm text-ink-3">Each project opens in a window of its own, with its agents and its grid. ⌘1–9 opens the first nine.</p>
          </div>
          <div className="flex shrink-0 gap-2">
            <button onClick={() => onNewAgent()} className="inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-semibold text-ink-2 ring-1 ring-line-strong transition-colors hover:bg-line hover:text-ink">
              <AddLinearIcon size={16} /> New agent
            </button>
            <button onClick={() => onNewProject()} className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3 py-2 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-brand-700">
              <AddFolderLinearIcon size={16} /> New project
            </button>
          </div>
        </div>

        {/* The fleet at a glance: who needs you first. */}
        <div className="mb-7 grid grid-cols-[2fr_1fr_1fr_1fr] gap-3 max-[900px]:grid-cols-2">
          <div className={cn("rounded-xl px-4 py-3 ring-1", waiting.length ? "bg-amber-500/8 ring-amber-500/30" : "bg-canvas ring-line dark:bg-white/[0.03]")}>
            <div className={cn("text-[15px] font-semibold", waiting.length ? "text-amber-700 dark:text-amber-300" : "text-ink")}>{waiting.length ? `${waiting.length} need${waiting.length === 1 ? "s" : ""} you` : "Nobody needs you"}</div>
            <div className="mt-1 flex flex-wrap gap-1.5">
              {waiting.slice(0, 6).map((a) => (
                <button key={a.id} onClick={() => openAgent(a.id)} className="inline-flex max-w-full items-center gap-1.5 rounded-md bg-amber-500/12 px-2 py-0.5 text-xs text-amber-800 hover:bg-amber-500/20 dark:text-amber-200">
                  <span className="truncate font-medium">{a.name}</span>
                  <span className="shrink-0 opacity-70">{a.session?.waiting?.reason === "permission" ? "permission" : "question"}</span>
                </button>
              ))}
              {!waiting.length && <span className="text-xs text-ink-3">Agents asking for a permission or an answer show here.</span>}
            </div>
          </div>
          <Stat value={`${working}`} label={`working, of ${agents.filter((a) => a.status !== "ended").length} agents`} />
          <Stat value={todayCost !== undefined ? `$${todayCost.toFixed(2)}` : "—"} label="spent today" onClick={() => onView("costs")} />
          <Stat value={`${scheduledCount}`} label="pending in Up next" onClick={() => onView("queue")} />
        </div>

        {!pluginInstalled && <PluginSetup installed={pluginInstalled} className="mb-6" />}

        {ready && made.length === 0 && (
          <div className="mb-6 flex items-center gap-4 rounded-2xl border border-dashed border-line-strong px-5 py-4">
            <img src="/icon.png" alt="" className="size-12" />
            <div className="min-w-0 flex-1">
              <div className="font-semibold text-ink">Make your first project</div>
              <div className="text-sm text-ink-3">Name it, pick its folders, and bring its agents along. It gets its own window and its own icon in the Dock.</div>
            </div>
            <button onClick={() => onNewProject()} className="shrink-0 rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-700">
              Create a project
            </button>
          </div>
        )}

        <div className="grid grid-cols-[repeat(auto-fill,minmax(250px,1fr))] gap-3.5">
          {made.map(card)}
          <button
            onClick={() => onNewProject()}
            className="flex min-h-[150px] flex-col items-center justify-center gap-1.5 rounded-2xl border border-dashed border-line-strong text-sm font-medium text-ink-3 transition-colors hover:border-brand-500/60 hover:bg-brand-500/5 hover:text-ink"
          >
            <AddFolderLinearIcon size={22} />
            New project
          </button>
        </div>

        {loose.length > 0 && (
          <>
            <h2 className="mt-9 mb-1 text-[13px] font-semibold tracking-[0.06em] text-ink-3 uppercase">Folders without a project</h2>
            <p className="mb-3 text-sm text-ink-3">They open in a window of their own too. Make one a project to give it a name, a logo and more folders.</p>
            <div className="grid grid-cols-[repeat(auto-fill,minmax(250px,1fr))] gap-3.5">{loose.map(card)}</div>
          </>
        )}
        <DockIconsToggle />
      </div>
    </div>
  );
}

/** Each open project's own icon in the Dock (dock.rs), on unless turned off here. */
function DockIconsToggle() {
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => {
    invoke<boolean>("dock_icons_enabled").then(setOn, () => setOn(null));
  }, []);
  if (on === null) return null;
  return (
    <label className="mt-10 flex cursor-pointer items-start gap-2.5 border-t border-line pt-4 text-sm text-ink-2">
      <input
        type="checkbox"
        checked={on}
        onChange={(e) => {
          setOn(e.target.checked);
          void invoke("dock_icons_set", { on: e.target.checked });
        }}
        className="mt-0.5 accent-brand-600"
      />
      <span>
        <span className="font-medium text-ink">An icon in the Dock for each open project</span>
        <span className="block text-xs text-ink-3">OpenAdmiral's icon cut in two, with the project's logo or initials in one half; a click brings its window forward, and its badge counts who needs you. Keep one in the Dock to open the project from there.</span>
      </span>
    </label>
  );
}

function Stat({ value, label, onClick }: { value: string; label: string; onClick?: () => void }) {
  return (
    <button disabled={!onClick} onClick={onClick} className="rounded-xl bg-canvas px-4 py-3 text-left ring-1 ring-line transition-colors enabled:hover:bg-line/60 dark:bg-white/[0.03]">
      <div className="text-[20px] font-semibold text-ink tabular">{value}</div>
      <div className="text-xs text-ink-3">{label}</div>
    </button>
  );
}

const AGENTS_SHOWN = 5;

/** What a row's state means, on hover: when it was last used, and why one is stopped. */
function rowTip(a: Agent) {
  const at = lastUsedAt(a);
  const when = at ? `Last used ${new Date(at).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}` : "";
  if (a.status === "ended")
    return `${when ? `${when}. ` : ""}Stopped: its Claude Code process is gone (the Mac restarted, or it was closed), and Claude Code did not start it again. Opening it resumes the same conversation.`;
  if (a.status === "idle") return `${when ? `${when}. ` : ""}Idle: its process is running, waiting for a prompt.`;
  return when;
}

function ProjectCard({ project: p, n, index, open, renaming, onRenamed, onMenu }: { project: Project; n: number; index: number; open: boolean; renaming: boolean; onRenamed: (name: string) => void; onMenu: (e: React.MouseEvent) => void }) {
  // Who needs you first, then who works, then the rest; ended ones last. Within each, the
  // most recently used first.
  const rank = (a: Agent) => (a.status === "waiting" ? 0 : a.status === "working" ? 1 : a.status === "ended" ? 3 : 2);
  const list = [...p.agents].sort((a, b) => rank(a) - rank(b) || (lastUsedAt(b) ?? 0) - (lastUsedAt(a) ?? 0));
  const color = colorOf(p);
  return (
    <motion.div
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.18, delay: Math.min(index, 12) * 0.02 }}
      onContextMenu={onMenu}
      className={cn("group relative flex flex-col rounded-2xl bg-canvas p-3.5 ring-1 transition-shadow hover:shadow-md dark:bg-white/[0.035]", open ? "ring-2" : "ring-line")}
      style={open ? { ["--tw-ring-color" as string]: `color-mix(in srgb, ${color} 55%, transparent)` } : undefined}
    >
      <div className="flex items-center gap-2.5">
        <ProjectTile project={p} size={30} />
        <div className="min-w-0 flex-1">
          {renaming ? (
            <input
              autoFocus
              defaultValue={p.name}
              onBlur={(e) => onRenamed(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") onRenamed((e.target as HTMLInputElement).value);
                if (e.key === "Escape") onRenamed(p.name);
              }}
              className="w-full rounded-md border border-line-strong bg-canvas px-1.5 py-0.5 text-[15px] font-semibold text-ink focus:border-brand-500 focus:outline-none"
            />
          ) : (
            <div className="truncate text-[15px] font-semibold tracking-[-0.01em] text-ink">{p.name}</div>
          )}
          <div className="truncate text-[11.5px] text-ink-3">
            {p.agents.length} agent{p.agents.length === 1 ? "" : "s"}
            {p.groups.length > 1 ? ` · ${p.groups.length} folders` : p.kind === "folder" ? " · folder" : ""}
            {open ? " · open" : ""}
          </div>
        </div>
        <ProjectCounts project={p} />
        <button onClick={onMenu} aria-label={`${p.name}: more`} className="rounded-md p-1 text-ink-3 opacity-0 transition-opacity group-hover:opacity-100 hover:bg-line hover:text-ink">
          <MenuDotsLinearIcon size={16} />
        </button>
      </div>
      <div className="mt-2.5 mb-3 space-y-0.5">
        {list.slice(0, AGENTS_SHOWN).map((a) => (
          <button
            key={a.id}
            onClick={() => openProject(p.id, a.id)}
            title={rowTip(a)}
            className="flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left text-[13px] text-ink-2 transition-colors hover:bg-line hover:text-ink"
          >
            <StatusIcon status={a.status} />
            <span className={cn("min-w-0 flex-1 truncate", a.status === "ended" && "text-ink-3")}>
              {a.name}
              {a.twin && <span className="ml-1.5 font-mono text-[10.5px] text-ink-3">{a.twin}</span>}
            </span>
            {a.status === "waiting" ? (
              <span className="shrink-0 text-[10.5px] font-semibold text-amber-700 dark:text-amber-300">needs you</span>
            ) : a.status === "working" ? (
              <span className="shrink-0 text-[10.5px] font-semibold text-brand-600 dark:text-brand-400">working</span>
            ) : (
              lastUsedAt(a) && <span className="shrink-0 text-[11px] text-ink-3 tabular">{ago(lastUsedAt(a))}</span>
            )}
          </button>
        ))}
        {list.length > AGENTS_SHOWN && <div className="px-1.5 pt-0.5 text-[11.5px] text-ink-3">and {list.length - AGENTS_SHOWN} more</div>}
        {list.length === 0 && <div className="px-1.5 py-1 text-[12.5px] text-ink-3">No agents yet.</div>}
      </div>
      <div className="mt-auto flex items-center gap-2">
        <button
          onClick={(e) => openProject(p.id, undefined, e.shiftKey)}
          className={cn("inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[13px] font-semibold transition-colors", open ? "bg-line text-ink hover:bg-line-strong" : "bg-brand-600 text-white hover:bg-brand-700")}
        >
          <WindowFrameLinearIcon size={15} />
          {open ? "Bring to front" : "Open"}
        </button>
        {n <= 9 && (
          <Tip side="bottom" content={<TipLabel label="Open from anywhere" kbd={`⌘⌥${n}`} />}>
            <span className="text-[11px] text-ink-3 tabular">⌘{n}</span>
          </Tip>
        )}
      </div>
    </motion.div>
  );
}

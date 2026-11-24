import { invoke } from "@tauri-apps/api/core";
import { LinkGate } from "@/components/LinkGate";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { AnimatePresence } from "framer-motion";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAdmiral } from "@/lib/admiral";
import { useSeen } from "@/lib/artifacts";
import { devEnv } from "@/lib/dev";
import { parseFocus } from "@/lib/focus";
import { useHandoffs } from "@/lib/handoffs";
import { useLifecycle } from "@/lib/lifecycle";
import { matchShortcut } from "@/lib/shortcuts";
import { clearPane, gridState, isPinned, pin, place, previewPane, putAt, relayout, type SplitState } from "@/lib/split";
import { useUiState } from "@/lib/ui";
import { MentionAgents } from "@/lib/mention";
import { AgentDetail } from "./AgentDetail";
import { WindowPalette } from "./CommandPalette";
import { FloatSidebar } from "./FloatSidebar";
import { ConfirmDialog, Notices } from "./Overlays";
import { PanePicker, PaneSlot, PeekPanel, PlaceBanner, SplitPanes, usePlaceKeys, ViewMenu } from "./Split";
import { setTerminalScale } from "./Terminal";
import { Tip, TipLabel, TooltipProvider } from "./Tooltip";
import { SidebarMinimalisticLinearIcon } from "@solar-icons/react";
import { cn } from "@/lib/utils";
import { RestartTrustDialog } from "./TrustPanel";

const EMPTY: SplitState = { layout: "2v", panes: [null, null], active: 0 };


/**
 * A window with a grid of its own (float.rs grid_new): any layout, the agents you put in
 * it, kept across restarts. An agent lives in one window at a time: putting it here takes
 * it out of the window that had it, and that window lets it go here too.
 */
export function FloatingGrid({ id }: { id: string }) {
  const { agents, now, queues, artifacts, requests, loaded, cliReady, superseded, pluginInstalled } = useAdmiral({ quiet: true });
  const [grid, setGrid] = useState<SplitState | null>(null);
  const [preview, setPreview] = useState(false);
  const life = useLifecycle(agents);
  const ui = useUiState({ readOnly: true });
  const seen = useSeen(artifacts, loaded);
  const handoffs = useHandoffs(() => {});
  const textScale = ui.textScale ?? 1;
  const [dense, setDense] = useState(false);
  // The inspector of the active pane's agent, as in the main window (⌘⌥0); hidden at first.
  const [inspectorHidden, setInspectorHidden] = useState(() => {
    try {
      return localStorage.getItem("openadmiral.grid-inspector") !== "1";
    } catch {
      return true;
    }
  });
  const toggleInspector = () =>
    setInspectorHidden((h) => {
      try {
        localStorage.setItem("openadmiral.grid-inspector", h ? "1" : "0");
      } catch {
        // Only a convenience.
      }
      return !h;
    });

  useEffect(() => void devEnv.then((d) => setPreview(d.preview)), []);
  useEffect(() => setTerminalScale(textScale), [textScale]);
  useEffect(() => {
    invoke<unknown>("grid_state_load", { id }).then((s) => setGrid(s ? gridState(s) : EMPTY), () => setGrid(EMPTY));
  }, [id]);

  const update = (f: (g: SplitState) => SplitState) =>
    setGrid((g) => {
      if (!g) return g;
      const next = f(g);
      void invoke("grid_state_save", { id, state: next }).catch(() => {});
      return next;
    });

  // Which agents this window shows, for the others (they let them go) and the main window.
  const shown = grid?.panes.filter((p): p is string => !!p) ?? [];
  const key = shown.join(",");
  useEffect(() => {
    if (grid) void invoke("grid_track", { sessions: shown }).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, grid !== null]);

  // Another window took one of these agents: its pane empties here.
  useEffect(() => {
    const off = getCurrentWebviewWindow().listen<string>("openadmiral://grid-release", (e) => update((g) => ({ ...g, panes: g.panes.map((p) => (p === e.payload ? null : p)) })));
    return () => void off.then((u) => u());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // After /clear an agent carries a new session id: its pane follows it.
  useEffect(() => {
    if (!grid || !grid.panes.some((p) => p && superseded.get(p))) return;
    update((g) => ({ ...g, panes: g.panes.map((p) => (p && superseded.get(p)) || p) }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [superseded, key]);

  // The window's title (Mission Control, the Window menu): the agents it shows.
  const names = shown.map((s) => agents.find((a) => a.id === s)?.name).filter(Boolean);
  useEffect(() => {
    void getCurrentWebviewWindow()
      .setTitle(names.length ? names.join(" · ") : "OpenAdmiral")
      .catch(() => {});
  }, [names.join(" · ")]);

  // An artifact to open, from the main window.
  const [artifactFocus, setArtifactFocus] = useState<{ key: string; at: number; version?: number; sessionId: string } | undefined>();
  const lastFocus = useRef(0);
  useEffect(() => {
    const off = getCurrentWebviewWindow().listen<unknown>("openadmiral://focus", (e) => {
      const f = parseFocus(e.payload, Date.now(), lastFocus.current);
      if (!f) return;
      lastFocus.current = f.at;
      setArtifactFocus({ key: `${f.sessionId}/${f.artifactId}`, at: f.at, version: f.version, sessionId: f.sessionId });
      update((g) => ({ ...g, active: Math.max(0, g.panes.indexOf(f.sessionId)) }));
    });
    return () => void off.then((u) => u());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const k = matchShortcut(e);
      const run = k === "close-agent" ? () => invoke("float_close") : k === "toggle-inspector" ? toggleInspector : k === "text-bigger" ? () => ui.stepText(1) : k === "text-smaller" ? () => ui.stepText(-1) : undefined;
      if (!run) return;
      e.preventDefault();
      run();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [ui]);

  // ⌘K here: the agent goes where a click would put it; with every pane kept, beside them.
  const [peek, setPeek] = useState<string | null>(null);
  const [placing, setPlacing] = useState<string | null>(null);
  const openHere = (id: string) => {
    if (!grid) return;
    const next = place(grid, id);
    if (next) {
      update(() => next);
      setPeek(null);
    } else setPeek(id);
  };
  const placeAt = useCallback(
    (i: number) => {
      const id = placing;
      if (!id) return;
      setPlacing(null);
      setPeek(null);
      update((g) => putAt(g, i, id));
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [placing],
  );
  const cancelPlacing = useCallback(() => setPlacing(null), []);
  usePlaceKeys(!!placing, grid?.panes.length ?? 0, placeAt, cancelPlacing);
  const peekAgent = peek ? agents.find((a) => a.id === peek) : undefined;
  const activeAgent = grid ? agents.find((a) => a.id === grid.panes[grid.active]) : undefined;
  useEffect(() => {
    if (peek && (!peekAgent || grid?.panes.includes(peek))) setPeek(null);
  }, [peek, peekAgent, grid]);

  const others = useMemo(() => agents.filter((a) => !grid?.panes.includes(a.id) && !a.unplugged), [agents, grid]);

  return (
    <TooltipProvider>
    <MentionAgents.Provider value={agents}>
      <FloatSidebar
        here={getCurrentWebviewWindow().label}
        agents={agents}
        cliReady={cliReady}
        queues={queues}
        requests={requests}
        unseen={seen.unseen}
        actions={life.actions}
        activeId={grid?.panes[grid.active] ?? undefined}
        onOpen={(sid, how) => (how === "place" ? setPlacing(sid) : openHere(sid))}
      >
      {() => (
      <div className="flex h-full flex-col bg-panel">
        {/* The title bar: traffic lights at its left, the layout at its right. */}
        <div data-tauri-drag-region className="flex h-[38px] shrink-0 items-center justify-end gap-1 px-2">
          {grid && (
            <ViewMenu
              layout={grid.layout}
              onLayout={(l) => update((g) => relayout(g, l, []))}
              scale={textScale}
              onScale={(d) => ui.stepText(d)}
              dense={dense}
              onDense={() => setDense((x) => !x)}
            />
          )}
          <Tip side="bottom" content={<TipLabel label={inspectorHidden ? "Show the inspector" : "Hide the inspector"} kbd="⌘⌥0" />}>
            <button
              onClick={toggleInspector}
              aria-label={inspectorHidden ? "Show the inspector" : "Hide the inspector"}
              className={cn("inline-flex size-8 shrink-0 items-center justify-center rounded-lg transition-colors hover:bg-line hover:text-ink", inspectorHidden ? "text-ink-2" : "text-ink")}
            >
              <SidebarMinimalisticLinearIcon size={18} />
            </button>
          </Tip>
        </div>
        <div className="flex min-h-0 flex-1">
        <div className="relative min-w-0 flex-1 px-1.5 pb-1.5">
          {placing && <PlaceBanner name={agents.find((a) => a.id === placing)?.name ?? "it"} onCancel={cancelPlacing} />}
          {grid && (
            <SplitPanes
              layout={grid.layout}
              ratios={grid.ratios}
              onRatios={(ratios) => update((g) => ({ ...g, ratios }))}
              render={(i) => {
                const a = agents.find((x) => x.id === grid.panes[i]);
                const active = i === grid.active;
                if (!a)
                  return (
                    <PaneSlot index={i} placing={!!placing} onPlace={() => placeAt(i)}>
                      <PanePicker
                        sidebar={false}
                        agents={others}
                        active={active}
                        onFocus={() => update((g) => ({ ...g, active: i }))}
                        onPick={(pick) => update((g) => putAt(g, i, pick))}
                      />
                    </PaneSlot>
                  );
                return (
                  <PaneSlot index={i} placing={!!placing} onPlace={() => placeAt(i)} onKeep={() => !isPinned(grid, i) && update((g) => pin(g, i))}>
                  <div className="h-full" onPointerDownCapture={() => !active && update((g) => ({ ...g, active: i }))}>
                    <AgentDetail
                      key={a.id}
                      agent={a}
                      now={now}
                      handoff={handoffs.find((h) => h.sessionId === a.id)}
                      request={requests[a.id]}
                      inspectorHidden
                      onToggleInspector={() => {}}
                      layout={ui}
                      actions={life.actions}
                      closing={life.closing.has(a.id)}
                      preview={preview}
                      agents={agents}
                      queue={queues[a.id]}
                      onError={(m) => life.notify(m, "error")}
                      onNotice={(m) => life.notify(m)}
                      onConfirm={life.setConfirm}
                      artifacts={artifacts.filter((x) => x.sessionId === a.id)}
                      artifactFocus={artifactFocus?.sessionId === a.id ? artifactFocus : undefined}
                      seen={seen}
                      pluginInstalled={pluginInstalled}
                      pane={{ active, onClose: () => update((g) => clearPane(g, i)), pin: { pinned: isPinned(grid, i), preview: previewPane(grid) === i, toggle: () => update((g) => pin(g, i, !isPinned(g, i))) } }}
                      part="main"
                      dense={dense}
                      textScale={textScale}
                      restarting={life.restarting.includes(a.id)}
                    />
                  </div>
                  </PaneSlot>
                );
              }}
            />
          )}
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
                <AgentDetail
                  key={`peek:${peekAgent.id}`}
                  agent={peekAgent}
                  now={now}
                  handoff={handoffs.find((h) => h.sessionId === peekAgent.id)}
                  request={requests[peekAgent.id]}
                  inspectorHidden
                  onToggleInspector={() => {}}
                  layout={ui}
                  actions={life.actions}
                  closing={life.closing.has(peekAgent.id)}
                  preview={preview}
                  agents={agents}
                  queue={queues[peekAgent.id]}
                  onError={(m) => life.notify(m, "error")}
                  onNotice={(m) => life.notify(m)}
                  onConfirm={life.setConfirm}
                  artifacts={artifacts.filter((x) => x.sessionId === peekAgent.id)}
                  seen={seen}
                  pluginInstalled={pluginInstalled}
                  pane={{ active: true }}
                  part="main"
                  dense={dense}
                  textScale={textScale}
                  restarting={life.restarting.includes(peekAgent.id)}
                />
              </PeekPanel>
            )}
          </AnimatePresence>
        </div>
        {!inspectorHidden && activeAgent && (
          <AgentDetail
            key={`inspector:${activeAgent.id}`}
            agent={activeAgent}
            now={now}
            handoff={handoffs.find((h) => h.sessionId === activeAgent.id)}
            request={requests[activeAgent.id]}
            inspectorHidden={false}
            onToggleInspector={toggleInspector}
            layout={ui}
            actions={life.actions}
            closing={life.closing.has(activeAgent.id)}
            preview={preview}
            agents={agents}
            queue={queues[activeAgent.id]}
            onError={(m) => life.notify(m, "error")}
            onNotice={(m) => life.notify(m)}
            onConfirm={life.setConfirm}
            artifacts={artifacts.filter((x) => x.sessionId === activeAgent.id)}
            seen={seen}
            pluginInstalled={pluginInstalled}
            pane={{ active: false }}
            part="inspector"
          />
        )}
        </div>
      </div>
      )}
      </FloatSidebar>
      <ConfirmDialog confirm={life.confirm} onClose={() => life.setConfirm(null)} />
      <RestartTrustDialog ask={life.trustAsk} onRetry={life.trustRetry} onCancel={life.trustCancel} />
      <Notices notices={life.notices} />
      <WindowPalette agents={agents} artifacts={artifacts} queues={queues} onAgent={openHere} />
      <LinkGate />
    </MentionAgents.Provider>
    </TooltipProvider>
  );
}

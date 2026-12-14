import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { CheckCircleBoldIcon, CloseCircleLinearIcon, FolderOpenLinearIcon, Rocket2LinearIcon } from "@solar-icons/react";
import { AnimatePresence, motion } from "framer-motion";
import { useEffect, useMemo, useState } from "react";
import type { Agent } from "@/lib/types";
import { agentKeyOf, projectKeyOf, type Spaces } from "@/lib/order";
import type { Project } from "@/lib/projects";
import { basename, cn } from "@/lib/utils";
import { StatusIcon } from "./StatusIcon";

const input =
  "w-full rounded-lg border border-line-strong bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-3 transition-all duration-200 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/30";

type Props = {
  open: boolean;
  onClose: () => void;
  agents: Agent[];
  projects: Project[];
  spaces: Spaces;
  /** A folder to start from ("Make a project" on a folder). */
  initialFolder?: string;
  /** A project to edit instead: its name, folders and logo, in one step. */
  editing?: Project;
  /** Done: the new project's id (`space-<id>`), and whether to start a new agent in it. */
  onCreated: (o: { projectId: string; folder?: string; newAgent: boolean; select?: string }) => void;
};

/**
 * A new project in two steps: 1) its name and folders (and a logo from its website), then
 * 2) its agents: the ones that run in those folders come checked, any other can join, and a
 * new one can start. Its window opens at the end.
 */
export function NewProjectSheet({ open: isOpen, onClose, agents, projects, spaces, initialFolder, editing, onCreated }: Props) {
  const [step, setStep] = useState<1 | 2>(1);
  const [name, setName] = useState("");
  const [folders, setFolders] = useState<string[]>([]);
  const [site, setSite] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Every folder the fleet knows, with the project it is in now.
  const known = useMemo(() => {
    const out = new Map<string, { key: string; label: string; in?: string; agents: number }>();
    for (const p of projects)
      for (const g of p.groups) {
        const prev = out.get(g.key);
        out.set(g.key, { key: g.key, label: g.label, in: p.kind === "space" ? p.name : prev?.in, agents: (prev?.agents ?? 0) + g.agents.length });
      }
    return [...out.values()];
  }, [projects]);

  useEffect(() => {
    if (!isOpen) return;
    setStep(1);
    setError(null);
    setBusy(false);
    setSite("");
    if (editing) {
      setFolders(editing.groups.map((g) => g.key));
      setName(editing.name);
      return;
    }
    const f = initialFolder ? [initialFolder] : [];
    setFolders(f);
    setName(initialFolder ? (known.find((k) => k.key === initialFolder)?.label ?? basename(initialFolder)) : "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, initialFolder, editing?.id]);

  // Editing: the name, the logo (a new website only), and folders in or out.
  const save = async () => {
    if (!editing?.spaceId || busy) return;
    if (!name.trim()) return setError("Give the project a name.");
    setBusy(true);
    try {
      const id = editing.spaceId;
      const icon = site.trim() ? await invoke<string>("fetch_favicon", { url: site.trim() }).catch(() => undefined) : undefined;
      if (site.trim() && !icon) {
        setBusy(false);
        return setError("No logo found on that website.");
      }
      spaces.update(id, { name: name.trim(), ...(icon ? { icon } : {}) });
      const before = editing.groups.map((g) => g.key);
      for (const f of folders) if (!before.includes(f)) spaces.place(f, id);
      for (const f of before) if (!folders.includes(f)) spaces.place(f, null);
      onClose();
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  };

  // Step 2 starts with the agents of the chosen folders checked.
  const live = agents.filter((a) => !a.unplugged);
  const goTo2 = () => {
    if (!name.trim()) return setError("Give the project a name.");
    if (!folders.length) return setError("Choose at least one folder: its agents join the project.");
    setError(null);
    setPicked(new Set(live.filter((a) => folders.includes(projectKeyOf(a))).map((a) => a.id)));
    setStep(2);
  };

  const pickFolder = async () => {
    const dir = await open({ directory: true });
    if (typeof dir === "string" && !folders.includes(dir)) {
      setFolders((f) => [...f, dir]);
      if (!name.trim()) setName(basename(dir));
    }
  };

  const create = async (newAgent: boolean) => {
    if (busy) return;
    setBusy(true);
    try {
      let icon: string | undefined;
      if (site.trim()) icon = await invoke<string>("fetch_favicon", { url: site.trim() }).catch(() => undefined);
      // Only folders the fleet knows are top-level entries to move; a new folder joins as a member all the same.
      const id = spaces.create(name.trim(), folders, folders.find((f) => known.some((k) => k.key === f)));
      if (icon) spaces.update(id, { icon });
      // Agents from other folders join one by one; unchecked ones of these folders stay out.
      const byFolder = new Map<string, { in: string[]; out: string[] }>();
      for (const a of live) {
        const folder = projectKeyOf(a);
        const want = picked.has(a.id);
        const inFolders = folders.includes(folder);
        if (want === inFolders) continue;
        const e = byFolder.get(folder) ?? { in: [], out: [] };
        (want ? e.in : e.out).push(agentKeyOf(a));
        byFolder.set(folder, e);
      }
      for (const [folder, e] of byFolder) {
        if (e.in.length) spaces.placeAgents(folder, e.in, id);
        if (e.out.length) spaces.placeAgents(folder, e.out, "");
      }
      const first = live.find((a) => picked.has(a.id) && a.status !== "ended");
      onCreated({ projectId: `space-${id}`, folder: folders[0], newAgent, select: first?.id });
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  };

  return (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          className="fixed inset-0 z-50 flex items-start justify-center bg-black/25 pt-[10vh] backdrop-blur-[2px]"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onMouseDown={(e) => e.target === e.currentTarget && onClose()}
        >
          <motion.div
            initial={{ opacity: 0, y: -12, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -8, scale: 0.98 }}
            transition={{ type: "spring", stiffness: 420, damping: 32 }}
            className="w-[560px] rounded-2xl border border-line-strong bg-canvas p-5 shadow-xl"
            onKeyDown={(e) => {
              if (e.key === "Escape") onClose();
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void (editing ? save() : step === 1 ? goTo2() : create(false));
            }}
          >
            <div className="mb-1 flex items-center justify-between">
              <div>
                {!editing && <div className="text-[11px] font-semibold tracking-[0.08em] text-ink-3 uppercase">Step {step} of 2</div>}
                <h2 className="text-lg font-semibold text-ink">{editing ? `Edit ${editing.name}` : step === 1 ? "Create a project" : "Add its agents"}</h2>
              </div>
              <button onClick={onClose} aria-label="Close" className="rounded-lg p-1 text-ink-3 hover:bg-line hover:text-ink">
                <CloseCircleLinearIcon size={20} />
              </button>
            </div>
            <p className="mb-4 text-sm text-ink-3">
              {editing
                ? "Its folders: the agents working in them belong to the project. A folder taken out goes back to the list on its own."
                : step === 1
                ? "A project gets a window of its own, with its agents and its grid, and its own icon in the Dock."
                : "Agents working in its folders join it, and so does every new one started there. Pick others to bring along."}
            </p>

            {step === 1 ? (
              <div className="space-y-4">
                <label className="block">
                  <span className="mb-1 block text-xs font-semibold text-ink-2">Name</span>
                  <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Acme" className={input} />
                </label>
                <div>
                  <span className="mb-1 block text-xs font-semibold text-ink-2">Folders</span>
                  <div className="max-h-56 space-y-1 overflow-y-auto rounded-lg border border-line p-1.5">
                    {[...known, ...folders.filter((f) => !known.some((k) => k.key === f)).map((f) => ({ key: f, label: basename(f), in: undefined, agents: 0 }))].map((k) => {
                      const on = folders.includes(k.key);
                      return (
                        <button
                          key={k.key}
                          onClick={() => setFolders((f) => (on ? f.filter((x) => x !== k.key) : [...f, k.key]))}
                          className={cn("flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-sm transition-colors hover:bg-line", on && "bg-brand-500/10")}
                        >
                          <span className={cn("grid size-4 shrink-0 place-items-center rounded border", on ? "border-brand-600 bg-brand-600 text-white" : "border-line-strong")}>{on && <CheckCircleBoldIcon size={10} />}</span>
                          <span className="min-w-0 flex-1 truncate text-ink">{k.label}</span>
                          <span className="shrink-0 truncate text-[11px] text-ink-3">{[k.in ? `in ${k.in}` : "", k.agents ? `${k.agents} agent${k.agents === 1 ? "" : "s"}` : ""].filter(Boolean).join(" · ")}</span>
                        </button>
                      );
                    })}
                  </div>
                  <button onClick={() => void pickFolder()} className="mt-1.5 inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-semibold text-brand-700 hover:bg-brand-500/10 dark:text-brand-300">
                    <FolderOpenLinearIcon size={14} /> Choose another folder…
                  </button>
                </div>
                <label className="block">
                  <span className="mb-1 block text-xs font-semibold text-ink-2">
                    Website <span className="font-normal text-ink-3">{editing ? "(to take a new logo from)" : "(optional, for its logo)"}</span>
                  </span>
                  <input value={site} onChange={(e) => setSite(e.target.value)} placeholder="acme.com" className={input} />
                </label>
              </div>
            ) : (
              <div className="max-h-[46vh] space-y-0.5 overflow-y-auto rounded-lg border border-line p-1.5">
                {live.length === 0 && <div className="p-4 text-center text-sm text-ink-3">No agents yet. Start one in the project below.</div>}
                {[...live].sort((a, b) => Number(picked.has(b.id)) - Number(picked.has(a.id)) || Number(folders.includes(projectKeyOf(b))) - Number(folders.includes(projectKeyOf(a)))).map((a) => {
                  const on = picked.has(a.id);
                  return (
                    <button
                      key={a.id}
                      onClick={() => setPicked((s) => { const n = new Set(s); if (on) n.delete(a.id); else n.add(a.id); return n; })}
                      className={cn("flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-sm transition-colors hover:bg-line", on && "bg-brand-500/10")}
                    >
                      <span className={cn("grid size-4 shrink-0 place-items-center rounded border", on ? "border-brand-600 bg-brand-600 text-white" : "border-line-strong")}>{on && <CheckCircleBoldIcon size={10} />}</span>
                      <StatusIcon status={a.status} />
                      <span className="min-w-0 flex-1 truncate text-ink">{a.name}</span>
                      <span className="shrink-0 truncate text-[11px] text-ink-3">{a.project}</span>
                    </button>
                  );
                })}
              </div>
            )}

            {error && <div className="mt-3 rounded-lg bg-red-500/10 px-3 py-2 text-xs text-red-700 ring-1 ring-red-500/25 dark:text-red-300">{error}</div>}

            <div className="mt-5 flex items-center justify-between">
              {step === 2 ? (
                <button onClick={() => setStep(1)} className="rounded-lg px-3 py-2 text-sm font-semibold text-ink-2 hover:bg-line">
                  Back
                </button>
              ) : (
                <span />
              )}
              <div className="flex gap-2">
                {editing ? (
                  <button disabled={busy} onClick={() => void save()} className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-brand-700 disabled:opacity-60">
                    {busy ? "Saving…" : "Save"}
                  </button>
                ) : step === 1 ? (
                  <button onClick={goTo2} className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-brand-700">
                    Next
                  </button>
                ) : (
                  <>
                    <button disabled={busy} onClick={() => void create(true)} className="inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-semibold text-ink-2 ring-1 ring-line-strong hover:bg-line disabled:opacity-60">
                      <Rocket2LinearIcon size={16} /> Create and start an agent
                    </button>
                    <button disabled={busy} onClick={() => void create(false)} className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-brand-700 disabled:opacity-60">
                      {busy ? "Creating…" : "Create and open"}
                    </button>
                  </>
                )}
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

import { AddLinearIcon, AltArrowDownLinearIcon, WidgetLinearIcon } from "@solar-icons/react";
import { invoke } from "@tauri-apps/api/core";
import { AnimatePresence, motion } from "framer-motion";
import { useEffect, useRef, useState } from "react";
import type { Project } from "@/lib/projects";
import { cn, projectColor } from "@/lib/utils";

/** A project's color: the one the person gave it, else its folder's sidebar color. */
export const colorOf = (p: Pick<Project, "color" | "name">) => p.color ?? projectColor(p.name);

/** A project's logo, or its initial on its color. */
export function ProjectTile({ project, size = 22 }: { project: Pick<Project, "color" | "name" | "icon">; size?: number }) {
  const color = colorOf(project);
  const radius = Math.round(size * 0.32);
  if (project.icon)
    return (
      <span className="grid shrink-0 place-items-center overflow-hidden bg-white shadow-[0_1px_2px_rgb(0_0_0/0.2)]" style={{ width: size, height: size, borderRadius: radius, padding: Math.max(2, size * 0.14), boxShadow: `0 0 0 1px color-mix(in srgb, ${color} 45%, transparent), 0 1px 2px rgb(0 0 0 / 0.2)` }}>
        <img src={project.icon} alt="" draggable={false} className="size-full object-contain" />
      </span>
    );
  return (
    <span
      className="grid shrink-0 place-items-center font-bold text-white shadow-[0_1px_2px_rgb(0_0_0/0.2),inset_0_1px_0_rgb(255_255_255/0.25)]"
      style={{ width: size, height: size, borderRadius: radius, fontSize: Math.round(size * 0.5), background: `linear-gradient(135deg, color-mix(in srgb, ${color} 80%, white), ${color} 55%, color-mix(in srgb, ${color} 75%, black))` }}
    >
      {(project.name.trim()[0] ?? "·").toUpperCase()}
    </span>
  );
}

/** Working and waiting counts, as small marks. */
export function ProjectCounts({ project }: { project: Project }) {
  const working = project.agents.filter((a) => a.status === "working").length;
  const waiting = project.agents.filter((a) => a.status === "waiting").length;
  return (
    <span className="flex shrink-0 items-center gap-1.5">
      {working > 0 && (
        <span title={`${working} working`} className="flex items-center gap-1 text-[10.5px] font-medium text-ink-3 tabular">
          <span className="size-1.5 rounded-full bg-brand-500" />
          {working}
        </span>
      )}
      {waiting > 0 && (
        <span title={`${waiting} need${waiting === 1 ? "s" : ""} you`} className="rounded-full bg-amber-500/15 px-1.5 text-[10px] font-semibold leading-4 text-amber-700 tabular dark:text-amber-300">
          {waiting}
        </span>
      )}
    </span>
  );
}

/**
 * The top of a project window's sidebar: which project this is, and a menu to go to another
 * (its window comes forward, or opens), to every project (the launcher), or to make one.
 */
export function ProjectSwitcher({ projects, current }: { projects: Project[]; current: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const project = projects.find((p) => p.id === current);
  const [openIds, setOpenIds] = useState<string[]>([]);
  useEffect(() => {
    if (!open) return;
    invoke<{ id?: string | null }[]>("window_list")
      .then((list) => setOpenIds(list.map((w) => w.id ?? "").filter((id) => id.startsWith("p-")).map((id) => id.slice(2).replace(/--\d+$/, ""))))
      .catch(() => {});
    const onDown = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [open]);
  const go = (id: string, another: boolean) => {
    setOpen(false);
    if (id === current && !another) return;
    void invoke("project_open", { id, another });
  };
  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        className={cn("flex w-full items-center gap-2.5 rounded-xl px-2 py-1.5 text-left transition-colors hover:bg-line-strong", open && "bg-line-strong")}
      >
        {project ? <ProjectTile project={project} size={26} /> : <span className="size-[26px] rounded-lg bg-line" />}
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[14px] font-semibold tracking-[-0.01em] text-ink">{project?.name ?? "Project"}</span>
          <span className="block truncate text-[11px] text-ink-3">
            {project ? `${project.agents.length} agent${project.agents.length === 1 ? "" : "s"}${project.kind === "folder" ? " · folder" : ""}` : "Loading…"}
          </span>
        </span>
        <AltArrowDownLinearIcon size={13} className={cn("shrink-0 text-ink-3 transition-transform", open && "rotate-180")} />
      </button>
      <AnimatePresence>
        {open && (
          <motion.div
            role="menu"
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: 0.12 }}
            className="absolute top-full right-0 left-0 z-50 mt-1 overflow-hidden rounded-xl bg-canvas p-1 shadow-xl ring-1 ring-line-strong dark:bg-[#1d2026]"
          >
            <div className="max-h-[60vh] overflow-y-auto">
              {projects.map((p, i) => (
                <button
                  key={p.id}
                  role="menuitem"
                  onClick={(e) => go(p.id, e.shiftKey)}
                  title={p.id === current ? "This window" : "Open its window (⇧ for another one)"}
                  className={cn("flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[13px] transition-colors hover:bg-line", p.id === current && "bg-line/60")}
                >
                  <ProjectTile project={p} size={18} />
                  <span className="min-w-0 flex-1 truncate text-ink">{p.name}</span>
                  <ProjectCounts project={p} />
                  {openIds.includes(p.id) && p.id !== current && <span title="Its window is open" className="size-1.5 shrink-0 rounded-full bg-ink-3" />}
                  {i < 9 && <span className="shrink-0 text-[10px] text-ink-3 tabular">⌘⌥{i + 1}</span>}
                </button>
              ))}
            </div>
            <div className="mt-1 border-t border-line pt-1">
              <button role="menuitem" onClick={() => { setOpen(false); void invoke("launcher_show", { view: "projects" }); }} className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[13px] text-ink-2 hover:bg-line hover:text-ink">
                <WidgetLinearIcon size={16} />
                All projects
                <span className="ml-auto text-[10px] text-ink-3">⇧⌘P</span>
              </button>
              <button role="menuitem" onClick={() => { setOpen(false); void invoke("launcher_show", { view: "new-project" }); }} className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[13px] text-ink-2 hover:bg-line hover:text-ink">
                <AddLinearIcon size={16} />
                New project…
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

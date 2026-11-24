import type { Agent } from "@/lib/types";
import { cn } from "@/lib/utils";
import { StatusIcon } from "./StatusIcon";

/** The agents an "@" can name: ↑↓ to move, ↵ or Tab to put one in, Esc to leave it. */
export function MentionList({ agents, pick, onHover, onPick, className }: { agents: Agent[]; pick: number; onHover: (i: number) => void; onPick: (a: Agent) => void; className?: string }) {
  return (
    <ul role="listbox" aria-label="Agents" className={cn("mt-1 max-h-56 overflow-y-auto rounded-lg border border-line-strong bg-canvas py-1 shadow-xl", className)}>
      <li className="px-2.5 pt-0.5 pb-1 text-[10px] font-semibold uppercase tracking-[0.08em] text-ink-3">Agents</li>
      {agents.map((a, i) => (
        <li key={a.id} role="option" aria-selected={i === pick}>
          <button
            type="button"
            // Not a focus change: the box (or the terminal) keeps the keys.
            onMouseDown={(e) => {
              e.preventDefault();
              onPick(a);
            }}
            onMouseEnter={() => onHover(i)}
            className={cn("flex w-full min-w-0 items-center gap-2 px-2.5 py-1 text-left", i === pick && "bg-brand-500/10")}
          >
            <StatusIcon status={a.status} size={12} tip={false} />
            <span className="min-w-0 truncate text-xs font-semibold text-ink">{a.name}</span>
            {a.project !== a.name && <span className="ml-auto min-w-0 shrink truncate text-[11px] text-ink-3">{a.project}</span>}
          </button>
        </li>
      ))}
    </ul>
  );
}

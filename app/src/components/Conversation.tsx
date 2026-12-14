import { AltArrowDownLinearIcon } from "@solar-icons/react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Transcript, Turn } from "@/lib/transcript";
import { ago, cn } from "@/lib/utils";


function duration(t: Turn) {
  if (!t.at || !t.endAt) return "";
  const s = Math.round((Date.parse(t.endAt) - Date.parse(t.at)) / 1000);
  if (s < 1) return "";
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

/** Wraps matches of `q` in <mark>, case-insensitive. */
function Highlight({ text, q }: { text: string; q: string }) {
  if (!q) return <>{text}</>;
  const parts = text.split(new RegExp(`(${q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`, "ig"));
  return <>{parts.map((p, i) => (i % 2 ? <mark key={i} className="rounded-sm bg-amber-300/60 px-0.5 text-ink dark:bg-amber-400/40">{p}</mark> : p))}</>;
}

type Entry = { key: string; turn?: number; at: number; kind: "prompt" | "command" | "reply" | "sent" | "received" | "permission"; text: string; meta?: string; source?: string };

const DOT: Record<Entry["kind"], string> = {
  prompt: "bg-brand-500",
  command: "bg-gray-400",
  reply: "bg-emerald-500",
  sent: "bg-violet-500",
  received: "bg-sky-500",
  permission: "bg-amber-500",
};

/**
 * The inspector's Activity: the whole session as a timeline, newest first. Each prompt and
 * the reply it got (from the transcript), plus what only the plugin sees (messages sent to
 * and from other agents, permissions asked). A search goes through every prompt and reply;
 * a click opens that turn in the Conversation tab, and the turn being read there is marked.
 */
export function ActivityFeed({ transcript, activity, running, now, active, onJump }: { transcript: Transcript; activity: { at: number; kind: string; text: string }[]; running: boolean; now: number; active: number | null; onJump: (index: number) => void }) {
  const [q, setQ] = useState("");
  const scroller = useRef<HTMLDivElement>(null);
  const { turns, loading, found } = transcript;
  const last = turns.at(-1)?.index;
  // The turn picked here stays marked until the reading in Conversation moves on: a jump to
  // one of the last turns cannot bring it to the top, so what is read there is still the one
  // before.
  const [picked, setPicked] = useState<{ turn: number; at: number } | null>(null);
  useEffect(() => {
    // A change of what is read once the jump has settled: the person scrolled there.
    setPicked((p) => (p && Date.now() - p.at > 1200 ? null : p));
  }, [active]);
  const marked = picked ? picked.turn : active;

  const entries = useMemo(() => {
    const out: Entry[] = [];
    const starts: { at: number; index: number }[] = [];
    for (const t of turns) {
      const at = t.at ? Date.parse(t.at) : NaN;
      if (!Number.isNaN(at)) starts.push({ at, index: t.index });
      const meta = [t.tools.length ? `${t.tools.length} tool${t.tools.length > 1 ? "s" : ""}` : "", duration(t)].filter(Boolean).join(" · ");
      out.push({ key: `p${t.index}`, turn: t.index, at: Number.isNaN(at) ? 0 : at, kind: t.kind === "prompt" ? "prompt" : "command", text: t.prompt, meta, source: t.source });
      const reply = t.reply.trim();
      if (reply) out.push({ key: `r${t.index}`, turn: t.index, at: t.endAt ? Date.parse(t.endAt) : Number.isNaN(at) ? 0 : at + 1, kind: "reply", text: reply.replace(/\s+/g, " ") });
    }
    // Only what the transcript does not have: agent-to-agent messages, permissions.
    const turnOf = (at: number) => starts.filter((s) => s.at <= at + 1000).at(-1)?.index;
    for (const a of activity) {
      if (a.kind !== "sent" && a.kind !== "received" && a.kind !== "permission") continue;
      out.push({ key: `a${a.at}${a.text}`, turn: turnOf(a.at), at: a.at, kind: a.kind, text: a.text });
    }
    return out.sort((a, b) => b.at - a.at);
  }, [turns, activity]);

  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return needle ? entries.filter((e) => e.text.toLowerCase().includes(needle)) : entries;
  }, [entries, q]);

  // The turn being read in the Conversation tab stays in view.
  useEffect(() => {
    if (marked === null) return;
    scroller.current?.querySelector(`[data-turn="${marked}"]`)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [marked]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="border-b border-line px-3 pb-2">
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search prompts and replies…"
          className="h-7 w-full rounded-md border border-line-strong bg-canvas px-2 text-xs text-ink placeholder:text-ink-3 transition-all duration-200 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/25"
        />
      </div>
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto px-3 py-2.5">
        {loading && entries.length === 0 ? (
          <p className="px-1 text-xs text-ink-3">Reading the transcript…</p>
        ) : !found && entries.length === 0 ? (
          <p className="px-1 text-xs text-ink-3">No transcript for this session yet.</p>
        ) : shown.length === 0 ? (
          <p className="px-1 text-xs text-ink-3">{q ? "Nothing matches." : "Nothing yet."}</p>
        ) : (
          <ol className="relative ml-[5px] border-l border-line">
            {shown.map((e) => {
              const isActive = e.turn !== undefined && e.turn === marked;
              const live = running && e.turn === last && (e.kind === "prompt" || e.kind === "command");
              return (
                <li
                  key={e.key}
                  data-turn={e.kind === "prompt" || e.kind === "command" ? e.turn : undefined}
                  onClick={() => {
                    if (e.turn === undefined) return;
                    setPicked({ turn: e.turn, at: Date.now() });
                    onJump(e.turn);
                  }}
                  className={cn("relative rounded-r-md py-1 pr-1 pl-3.5 text-xs leading-5", e.turn !== undefined && "cursor-pointer hover:bg-line/70", isActive && "bg-brand-500/[0.07]")}
                >
                  <span className={cn("absolute top-[11px] -left-[3.5px] size-[6px] rounded-full ring-2 ring-canvas", DOT[e.kind], live && "animate-breathe")} />
                  <div className="flex gap-2">
                    <span className={cn("line-clamp-2 flex-1", e.kind === "prompt" ? "text-ink" : "text-ink-2", e.kind === "command" && "font-mono text-[11px]")}>
                      <Highlight text={e.text} q={q.trim()} />
                    </span>
                    {e.at > 0 && <span className="shrink-0 text-[11px] text-ink-3 tabular" title={new Date(e.at).toLocaleString()}>{ago(e.at, now)}</span>}
                  </div>
                  {(e.meta || e.source || live) && (
                    <div className="flex items-center gap-2 text-[10px] text-ink-3 tabular">
                      {e.source && <span className="rounded bg-brand-500/12 px-1 font-semibold text-brand-700 dark:text-brand-300">{e.source === "queue" ? "queued" : e.source}</span>}
                      {e.meta && <span>{e.meta}</span>}
                      {live && <span className="font-semibold text-brand-600 dark:text-brand-400">running</span>}
                    </div>
                  )}
                </li>
              );
            })}
          </ol>
        )}
      </div>
    </div>
  );
}

/** A section whose open/closed state the viewer keeps between runs. */
export function Collapsible({ id, title, aside, children, defaultOpen = false }: { id: string; title: string; aside?: ReactNode; children: ReactNode; defaultOpen?: boolean }) {
  const key = `openadmiral.collapsed.${id}`;
  const [open, setOpen] = useState(() => {
    try {
      const v = localStorage.getItem(key);
      return v === null ? defaultOpen : v === "open";
    } catch {
      return defaultOpen;
    }
  });
  const toggle = () => {
    setOpen(!open);
    try {
      localStorage.setItem(key, open ? "closed" : "open");
    } catch {
      // A convenience only.
    }
  };
  return (
    <section className="shrink-0 rounded-xl border border-line bg-canvas/70 shadow-sm backdrop-blur">
      <button onClick={toggle} className="flex w-full items-center gap-2 px-3 py-2.5 text-left">
        <h3 className="text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-3">{title}</h3>
        {aside && <span className="text-[11px] text-ink-3 tabular">{aside}</span>}
        <AltArrowDownLinearIcon size={14} className={cn("ml-auto text-ink-3 transition-transform duration-200", open && "rotate-180")} />
      </button>
      {open && <div className="max-h-64 overflow-y-auto px-3 pb-3">{children}</div>}
    </section>
  );
}

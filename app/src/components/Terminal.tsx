import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { FitAddon } from "@xterm/addon-fit";
import { WebglAddon } from "@xterm/addon-webgl";
import { Terminal as XTerm, type ITheme } from "@xterm/xterm";
import { findLinks } from "@/lib/links";
import { hostOf, requestOpen } from "@/lib/linkGate";
import { useContext, useEffect, useRef, useState } from "react";
import { matchAgents, MentionAgents, MENTION_CHAR } from "@/lib/mention";
import { MentionList } from "./MentionList";
import { RefreshLinearIcon } from "@solar-icons/react";
import { cn } from "@/lib/utils";
import { optionComposedChar } from "@/lib/keys";
import { agentViewDetector } from "@/lib/attach";
import { pasteAction, pathsText, type ClipboardKind } from "@/lib/paste";
import { getCurrentWebview } from "@tauri-apps/api/webview";

/**
 * One dark theme in both appearances: Claude Code paints with its own (usually dark)
 * theme, which a white terminal turns into black bands and unreadable dim text. The
 * terminal card is dark in light mode too (--color-term).
 */
const THEME: ITheme = {
  background: "#00000000",
  foreground: "#e5e7eb",
  cursor: "#5c8bff",
  cursorAccent: "#15171c",
  selectionBackground: "#0241e366",
  black: "#1f2937", red: "#ef4444", green: "#22c55e", yellow: "#f59e0b",
  blue: "#5c8bff", magenta: "#c084fc", cyan: "#22d3ee", white: "#e5e7eb",
  brightBlack: "#6b7280", brightRed: "#f87171", brightGreen: "#4ade80", brightYellow: "#fbbf24",
  brightBlue: "#94b8ff", brightMagenta: "#d8b4fe", brightCyan: "#67e8f9", brightWhite: "#ffffff",
};

/** One xterm per agent, kept across agent switches; its element moves between hosts. */
type Live = {
  term: XTerm;
  fit: FitAddon;
  el: HTMLDivElement;
  spawned: boolean;
  exited: boolean;
  /** The attach client dropped into Claude's agent view (/exit typed in the session). */
  left: boolean;
  detect: (chunk: string) => boolean;
  /** While a redraw nudge has the pty one column narrower: that frame is not shown. */
  muted?: boolean;
  /** Which run of the session the attach was opened against (see AgentTerminal's `instance`). */
  instance?: string | number;
  onExit?: () => void;
  onLeft?: () => void;
  /** Its agent is in a floating window: that window's terminal answers the pty, this one must not. */
  away?: boolean;
  /** Drawn by the GPU (see drawOnGpu). */
  gpu?: boolean;
  /** An "@name" being typed (lib/mention.ts): what follows the "@", and where the "@" sits. */
  mention?: { query: string; col: number; row: number } | null;
  onMention?: (m: { query: string; col: number; row: number } | null) => void;
  /** The agents list is showing: ↑↓ ↵ Tab Esc go to it, not to Claude Code. */
  mentionOpen?: boolean;
  onMentionKey?: (key: string) => void;
};

/** Follows what is typed for an "@name" (keystrokes only; a paste or any other key ends it). */
function trackMention(t: Live, data: string) {
  const before = t.mention;
  if (data === "@") {
    const b = t.term.buffer.active;
    t.mention = { query: "", col: b.cursorX, row: b.cursorY };
  } else if (t.mention) {
    if (data === "\x7f") t.mention = t.mention.query ? { ...t.mention, query: t.mention.query.slice(0, -1) } : null;
    else if (MENTION_CHAR.test(data)) t.mention = { ...t.mention, query: t.mention.query + data };
    else t.mention = null;
  }
  if (before !== t.mention) t.onMention?.(t.mention ?? null);
}

/** Puts the agent's name in place of what was typed after the "@", and a space. */
export function pickMention(key: string, name: string) {
  const t = live.get(key);
  if (!t?.mention) return;
  const data = "\x7f".repeat(t.mention.query.length) + name + " ";
  t.mention = null;
  t.onMention?.(null);
  invoke("pty_write", { key, data }).catch(() => {});
  t.term.focus();
}

/** Drops the "@name" being followed (Esc on the list): Claude Code's own list stays. */
export function dropMention(key: string) {
  const t = live.get(key);
  if (!t) return;
  t.mention = null;
  t.onMention?.(null);
}

/**
 * Text on the GPU: as HTML, every change in a working agent's screen has the browser shape and
 * paint text again, and that was most of what the windows spent. Once the terminal is on
 * screen, since the addon measures its cells. Without WebGL, or if the context is lost (a
 * window has a limited number), xterm goes back to HTML by itself once the addon is gone.
 */
function drawOnGpu(t: Live) {
  if (t.gpu) return;
  t.gpu = true;
  try {
    const gpu = new WebglAddon();
    gpu.onContextLoss(() => {
      gpu.dispose();
      // The others in this window share its atlas: draw them again too.
      for (const o of live.values()) if (o !== t && visible(o)) redrawGlyphs(o);
    });
    t.term.loadAddon(gpu);
  } catch {
    /* HTML it stays */
  }
}

/**
 * Draws every row again with fresh glyphs. On the GPU, terminals with the same font share one
 * texture atlas, and it can go bad (a context lost in another terminal, the Mac waking up):
 * most letters then draw as blanks while a few, added later, still show. Clearing it has
 * them drawn again on the next frame; without WebGL it is only a repaint.
 */
function redrawGlyphs(t: Live) {
  try {
    if (t.gpu) t.term.clearTextureAtlas();
  } catch {
    /* the addon is gone: HTML again */
  }
  t.term.refresh(0, t.term.rows - 1);
}

const live = new Map<string, Live>();

// One listener for every terminal: output keeps flowing into hidden ones too.
let wired = false;
function wire() {
  if (wired) return;
  wired = true;
  listen<{ key: string; data: string }>("pty://data", (e) => {
    const t = live.get(e.payload.key);
    if (!t || t.away) return;
    // /exit in an attached session leaves the session running and puts the client in
    // Claude's agent view, a new unregistered process: end that client, not the session.
    if (!t.left && !e.payload.key.startsWith("trust:") && t.detect(e.payload.data)) {
      t.left = true;
      t.exited = true;
      invoke("pty_kill", { key: e.payload.key }).catch(() => {});
      t.onLeft?.();
      return;
    }
    if (!t.left && !t.muted) t.term.write(e.payload.data);
  });
  listen<{ key: string }>("pty://exit", (e) => {
    const t = live.get(e.payload.key);
    if (!t) return;
    t.exited = true;
    invoke("pty_kill", { key: e.payload.key }).catch(() => {});
    t.onExit?.();
  });
  // The window shown again (from the tray, another app): repaint what is on screen.
  window.addEventListener("focus", () => {
    for (const [key, t] of live) if (visible(t)) repaintTerminal(key);
  });
  // A bad atlas can also come mid-session, with nothing to tell it by: fresh glyphs every
  // minute for what is on screen, so it never stays for long.
  setInterval(() => {
    if (!document.hidden) for (const t of live.values()) if (visible(t)) redrawGlyphs(t);
  }, 60_000);
  // Back from sleep or from another Space: the glyphs may be gone even without a focus change.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") for (const t of live.values()) if (visible(t)) redrawGlyphs(t);
  });
}

/** The terminals' font size, from the text size setting (⌘+ / ⌘−). */
const BASE_FONT = 12.5;
let fontSize = BASE_FONT;

/** Resizes every terminal's text (and the ones opened later). */
export function setTerminalScale(scale: number) {
  const next = Math.round(BASE_FONT * scale * 2) / 2;
  if (next === fontSize) return;
  fontSize = next;
  for (const [key, t] of live) {
    t.term.options.fontSize = fontSize;
    repaintTerminal(key, 60);
  }
}

/**
 * Links in the terminal, including the long ones Claude Code wraps over several rows
 * (lib/links.ts). Each shows in the link colour, underlined on every row, and the
 * hovered one shows its site with an external-link mark above it: drawn in a layer over
 * the terminal (xterm keeps the text's own colours, and its spacing is Claude Code's). A click opens it, asking first for a site not trusted yet
 * (lib/linkGate.ts); OSC 8 hyperlinks too.
 */
function addLinks(term: XTerm, host: HTMLElement) {
  term.options.linkHandler = { activate: (_e, url) => requestOpen(url), allowNonHttpProtocols: false };
  const visible = () => {
    const buf = term.buffer.active;
    const from = Math.max(0, buf.viewportY - 6);
    const to = Math.min(buf.length - 1, buf.viewportY + term.rows + 6);
    const rows: string[] = [];
    for (let r = from; r <= to; r++) rows.push(buf.getLine(r)?.translateToString(true) ?? "");
    return { from, links: findLinks(rows) };
  };
  // Hover and click: the whole link, across its rows, is one target.
  term.registerLinkProvider({
    provideLinks(y, callback) {
      const { from, links } = visible();
      const here = y - 1 - from;
      const found = links
        .filter((l) => l.pieces.some((p) => p.row === here))
        .map((l) => {
          const first = l.pieces[0];
          const last = l.pieces[l.pieces.length - 1];
          return {
            text: l.url,
            range: { start: { x: first.start + 1, y: first.row + from + 1 }, end: { x: last.end, y: last.row + from + 1 } },
            decorations: { underline: false, pointerCursor: true },
            activate: () => requestOpen(l.url),
            hover: () => {
              hovered = l.url;
              schedule();
            },
            leave: () => {
              if (hovered === l.url) hovered = null;
              schedule();
            },
          };
        });
      callback(found.length ? found : undefined);
    },
  });

  // The layer: an underline and a tint over each visible piece; the hovered link's site.
  let hovered: string | null = null;
  const layer = document.createElement("div");
  layer.className = "term-links";
  host.appendChild(layer);
  let frame = 0;
  const draw = () => {
    frame = 0;
    const screen = host.querySelector(".xterm-screen") as HTMLElement | null;
    if (!screen || !term.cols || !term.rows) return;
    const cw = screen.clientWidth / term.cols;
    const ch = screen.clientHeight / term.rows;
    // Where the cells start inside the host (the terminal has padding around them).
    const a = screen.getBoundingClientRect();
    const b = host.getBoundingClientRect();
    const left = a.left - b.left;
    const top = a.top - b.top;
    const { from, links } = visible();
    const top0 = term.buffer.active.viewportY;
    const parts: string[] = [];
    for (const l of links) {
      l.pieces.forEach((p, i) => {
        const row = p.row + from - top0;
        if (row < 0 || row >= term.rows) return;
        const x = left + p.start * cw;
        const y = top + row * ch;
        parts.push(`<span class="term-link" style="left:${x}px;top:${y}px;width:${(p.end - p.start) * cw}px;height:${ch}px"></span>`);
        // Hovered: its site above the first piece (below it on the top row), never over the text.
        if (i === 0 && hovered === l.url) {
          const above = row > 0;
          const host = hostOf(l.url).replace(/^www\./, "");
          parts.push(
            `<span class="term-link-chip" style="left:${x}px;top:${above ? y - 2 : y + ch + 2}px;transform:translateY(${above ? "-100%" : "0"})"><svg viewBox="0 0 24 24"${MARK}${escapeHtml(host)}</span>`,
          );
        }
      });
    }
    layer.innerHTML = parts.join("");
  };
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(draw);
  };
  term.onRender(schedule);
  term.onScroll(schedule);
  term.onResize(schedule);
}

const escapeHtml = (t: string) => t.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** The external-link mark (Solar's "square share line"). */
const MARK = ` fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M13 3h8v8"/><path d="M21 3l-9 9"/><path d="M19 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h5"/></svg>`;

/**
 * Each terminal's own font list: a family no Mac has, unique per terminal, just before the
 * generic one. It draws nothing, but xterm's GPU addon shares one glyph atlas between
 * terminals with equal settings, and a shared atlas went bad mid-session (one pane's text
 * turned to scattered wrong glyphs). With its own name each terminal keeps its own atlas.
 */
let atlasSeq = 0;
const fontFor = () => `"JetBrains Mono Variable", "SF Mono", Menlo, "OpenAdmiral Atlas ${++atlasSeq}", monospace`;

function create(key: string): Live {
  const el = document.createElement("div");
  el.style.height = "100%";
  const term = new XTerm({
    fontFamily: fontFor(),
    fontSize,
    lineHeight: 1.25,
    cursorBlink: true,
    cursorStyle: "bar",
    allowTransparency: true,
    macOptionIsMeta: true,
    scrollback: 8000,
    theme: THEME,
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.open(el);
  el.style.position = "relative";
  addLinks(term, el);
  term.onData((data) => {
    const t = live.get(key);
    if (t) trackMention(t, data);
    invoke("pty_write", { key, data }).catch(() => {});
  });
  // ⌥ stays Meta for word moves, but a symbol ⌥ composes (Spanish ⌥2 "@") is typed as is.
  term.attachCustomKeyEventHandler((e) => {
    const t = live.get(key);
    // The agents list for an "@" takes its keys first.
    if (t?.mentionOpen && !e.metaKey && !e.ctrlKey && ["ArrowUp", "ArrowDown", "Enter", "Tab", "Escape"].includes(e.key)) {
      e.preventDefault();
      if (e.type === "keydown") t.onMentionKey?.(e.key);
      return false;
    }
    const ch = optionComposedChar(e);
    if (ch === null) return true;
    e.preventDefault();
    if (t) trackMention(t, ch);
    invoke("pty_write", { key, data: ch }).catch(() => {});
    return false;
  });
  term.onResize(({ cols, rows }) => invoke("pty_resize", { key, cols, rows }).catch(() => {}));
  // ⌘V as Terminal.app does it: a Finder copy pastes the files' paths (the web clipboard
  // would hand over the file's icon), a raw image sends Ctrl+V for Claude Code to read the
  // image itself, text pastes as text. Capture phase: ahead of xterm's own paste handler.
  el.addEventListener(
    "paste",
    (e) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      const text = e.clipboardData?.getData("text/plain") ?? "";
      invoke<ClipboardKind>("clipboard_read")
        .catch((): ClipboardKind => ({ kind: text ? "text" : "empty" }))
        .then((clip) => {
          const act = pasteAction(clip, text);
          if (!act) return;
          if (act.type === "text") term.paste(act.data);
          else invoke("pty_write", { key, data: act.data }).catch(() => {});
        });
    },
    true,
  );
  const t: Live ={ term, fit, el, spawned: false, exited: false, left: false, detect: agentViewDetector() };
  live.set(key, t);
  return t;
}

/** A terminal laid out on screen: never fit one that is hidden (display:none) or 0×0. */
const visible = (t: Live) => t.el.isConnected && t.el.offsetParent !== null && t.el.clientWidth > 0 && t.el.clientHeight > 0;

const repaints = new Map<string, ReturnType<typeof setTimeout>>();

/**
 * Brings a terminal's screen back in full. Claude Code's fullscreen TUI repaints only
 * what changed, so after the pty was resized while hidden or mid-animation the screen
 * is left stale. Once things settle: fit to the visible size; if that size did not
 * change, nudge the pty one column narrower and back so the TUI gets SIGWINCH and
 * redraws everything; then repaint xterm's own rows. Debounced per terminal.
 * The TUI coalesces resizes: back within one frame (16 ms) it sees no change and
 * redraws nothing, from 60 ms on it redraws in full (measured on `claude attach`).
 * The narrow frame it draws meanwhile is not shown (it would flash text reflowed one
 * column narrower): the redraw at the restored width clears the screen and paints it all.
 */
export function repaintTerminal(key: string, delay = 140) {
  clearTimeout(repaints.get(key));
  repaints.set(
    key,
    setTimeout(() => {
      repaints.delete(key);
      const t = live.get(key);
      if (!t || t.exited || !t.spawned || !visible(t)) return;
      const { cols, rows } = t.term;
      try {
        t.fit.fit();
      } catch {
        return;
      }
      if (t.term.cols === cols && t.term.rows === rows) {
        const unmute = () => (t.muted = false);
        t.muted = true;
        setTimeout(unmute, 1000); // never stays silent, whatever happens below
        invoke("pty_resize", { key, cols: Math.max(2, cols - 1), rows })
          .then(() => new Promise((r) => setTimeout(r, 150)))
          .then(() => {
            unmute();
            return invoke("pty_resize", { key, cols, rows });
          })
          .catch(unmute);
      }
      redrawGlyphs(t);
    }, delay),
  );
}

/** What the terminal shows now (preview checks): non-empty rows, characters, a sample. */
export function screenOf(key: string) {
  const t = live.get(key);
  if (!t) return null;
  const buf = t.term.buffer.active;
  const lines: string[] = [];
  for (let i = 0; i < t.term.rows; i++) lines.push(buf.getLine(buf.viewportY + i)?.translateToString(true) ?? "");
  const filled = lines.filter((l) => l.trim());
  return { rows: t.term.rows, cols: t.term.cols, nonEmptyRows: filled.length, chars: filled.join("").replace(/\s/g, "").length, sample: filled.slice(0, 3).join(" | ").slice(0, 160) };
}

/** Puts the keyboard in an agent's terminal (after it is shown). */
/** Types into an agent's open terminal (no Enter: the user confirms there). False when it has none. */
export function typeIntoTerminal(key: string, text: string) {
  if (!live.has(key)) return false;
  invoke("pty_write", { key, data: text }).catch(() => {});
  focusTerminal(key);
  return true;
}

export function focusTerminal(key: string) {
  // Two frames: the tab's panel becomes visible on the first, xterm can take focus on the second.
  requestAnimationFrame(() => requestAnimationFrame(() => live.get(key)?.term.focus()));
}

/** This window's terminal for an agent steps aside while a floating window has the agent, and comes back in full. */
export function setTerminalAway(key: string, away: boolean) {
  const t = live.get(key);
  if (!t || !!t.away === away) return;
  t.away = away;
  if (!away) repaintTerminal(key);
}

/** Ends a terminal for good: its process and its xterm. */
export function disposeTerminal(key: string) {
  const t = live.get(key);
  invoke("pty_kill", { key }).catch(() => {});
  if (!t) return;
  live.delete(key);
  t.term.dispose();
  t.el.remove();
  // Its GPU atlas may have been the one the others drew from.
  for (const o of live.values()) if (visible(o)) redrawGlyphs(o);
}

async function spawn(key: string, t: Live, argv: string[], cwd: string, instance?: string | number, env?: [string, string][]) {
  t.spawned = true;
  t.instance = instance;
  t.exited = false;
  t.left = false;
  t.detect = agentViewDetector();
  await invoke("pty_open", { key, argv, cwd, cols: t.term.cols, rows: t.term.rows, env: env ?? null });
  // Attaching to a session mid-turn, Claude Code only sends what changes next, so the
  // screen can stay empty until something new arrives. Ask for a full redraw once the
  // attach has settled, and again a little later for a slow one.
  repaintTerminal(key, 1200);
  setTimeout(() => repaintTerminal(key), 4000);
}

/**
 * `instance` names the session's current process (its start time): when the daemon
 * restarts, every attach ends with "Session … has exited" while the daemon brings the
 * job back as a new process. A detached terminal whose session came back reattaches itself.
 */
export function AgentTerminal({
  agentKey,
  argv,
  cwd,
  className,
  onCloseSession,
  instance,
  env,
}: {
  agentKey: string;
  argv: string[];
  cwd: string;
  className?: string;
  onCloseSession?: () => void;
  instance?: string | number;
  /** Extra variables for the process (a Run tab's workspace variables). */
  env?: [string, string][];
}) {
  const host = useRef<HTMLDivElement>(null);
  const [exited, setExited] = useState(false);
  // "@name": the agents beside Claude Code's own (files only) list.
  const [mention, setMention] = useState<{ query: string; col: number; row: number } | null>(null);
  const mentionAgents = useContext(MentionAgents);
  const people = mention ? matchAgents(mentionAgents, mention.query, agentKey) : [];
  const [mpick, setMpick] = useState(0);
  useEffect(() => setMpick(0), [mention?.query]);
  useEffect(() => {
    const t = live.get(agentKey);
    if (!t) return;
    t.onMention = setMention;
    t.mentionOpen = people.length > 0;
    t.onMentionKey = (k) => {
      if (k === "ArrowDown" || k === "ArrowUp") setMpick((p) => (p + (k === "ArrowDown" ? 1 : people.length - 1)) % people.length);
      else if (k === "Escape") dropMention(agentKey);
      else pickMention(agentKey, (people[mpick] ?? people[0]).name);
    };
  });
  const [left, setLeft] = useState(false);

  useEffect(() => {
    wire();
    const t = live.get(agentKey) ?? create(agentKey);
    t.onExit = () => setExited(true);
    t.onLeft = () => setLeft(true);
    setExited(t.exited);
    setLeft(t.left);
    host.current?.appendChild(t.el);
    // Fit after layout so the PTY starts at the size it is shown at.
    const frame = requestAnimationFrame(() => {
      try { t.fit.fit(); } catch { /* host not laid out yet */ }
      if (visible(t)) drawOnGpu(t);
      if (!t.spawned) spawn(agentKey, t, argv, cwd, instance, env).catch((err) => t.term.writeln(`\r\n\x1b[31m${err}\x1b[0m`));
      t.term.focus();
    });
    // Refit and repaint once the size settles (a panel's animation ends, the tab shows
    // again), not on every frame: each fit resizes the pty and makes the TUI redraw.
    const ro = new ResizeObserver(() => repaintTerminal(agentKey));
    if (host.current) ro.observe(host.current);
    return () => {
      cancelAnimationFrame(frame);
      ro.disconnect();
      t.onExit = undefined;
      t.onLeft = undefined;
      t.el.remove();
    };
    // argv and cwd are fixed for a key: a new agent is a new key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentKey]);

  // Files dropped on the terminal type their paths, as in Terminal.app; it lights up while dragged over.
  const [dropping, setDropping] = useState(false);
  useEffect(() => {
    const inside = (p: { x: number; y: number }) => {
      const el = host.current;
      if (!el || el.offsetParent === null) return false;
      const r = el.getBoundingClientRect();
      // On macOS wry reports the view's points, already CSS pixels, though typed as physical.
      return p.x >= r.left && p.x <= r.right && p.y >= r.top && p.y <= r.bottom;
    };
    const off = getCurrentWebview().onDragDropEvent((e) => {
      const p = e.payload;
      if (p.type === "enter" || p.type === "over") setDropping(inside(p.position));
      else if (p.type === "leave") setDropping(false);
      else if (p.type === "drop") {
        setDropping(false);
        const t = live.get(agentKey);
        if (t && !t.exited && inside(p.position) && p.paths.length) {
          t.term.paste(pathsText(p.paths));
          t.term.focus();
        }
      }
    });
    return () => {
      off.then((f) => f());
    };
  }, [agentKey]);

  const reattach = () => {
    const t = live.get(agentKey);
    if (!t) return;
    t.term.writeln("\r\n\x1b[2m— reattaching —\x1b[0m");
    setExited(false);
    setLeft(false);
    // spawn asks for the full redraws itself.
    spawn(agentKey, t, argv, cwd, instance, env).catch((err) => t.term.writeln(`\r\n\x1b[31m${err}\x1b[0m`));
    t.term.focus();
  };

  useEffect(() => {
    const t = live.get(agentKey);
    if (exited && !left && t?.spawned && instance !== undefined && t.instance !== instance) reattach();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [exited, left, instance, agentKey]);

  return (
    <div className={cn("relative min-h-0", className)}>
      <div ref={host} className="absolute inset-0" />
      {mention && people.length > 0 && (() => {
        const t = live.get(agentKey);
        const screen = t?.el.querySelector(".xterm-screen") as HTMLElement | null;
        if (!t || !screen) return null;
        const cw = screen.clientWidth / t.term.cols;
        const ch = screen.clientHeight / t.term.rows;
        const below = mention.row < t.term.rows / 2;
        return (
          <div
            className="absolute z-20 w-72"
            style={{
              left: Math.min(screen.offsetLeft + mention.col * cw, Math.max(0, screen.clientWidth - 288)),
              ...(below ? { top: screen.offsetTop + (mention.row + 1) * ch + 4 } : { bottom: screen.clientHeight - mention.row * ch + 4 }),
            }}
          >
            <MentionList agents={people} pick={mpick} onHover={setMpick} onPick={(a) => pickMention(agentKey, a.name)} className="mt-0" />
          </div>
        );
      })()}
      {dropping && (
        <div className="pointer-events-none absolute inset-2 z-10 flex items-end justify-center rounded-xl border-2 border-dashed border-brand-500/70 bg-brand-500/10 pb-6">
          <span className="rounded-full bg-brand-600 px-3 py-1 text-xs font-semibold text-white shadow-lg">Drop to paste the path</span>
        </div>
      )}
      {left && (
        <div className="absolute inset-0 z-10 flex items-center justify-center bg-canvas/85 backdrop-blur-sm">
          <div className="w-[380px] rounded-2xl border border-line-strong bg-canvas p-5 text-center shadow-xl">
            <p className="text-sm font-semibold text-ink">You left this session</p>
            <p className="mt-1 text-xs leading-relaxed text-ink-2">It is still running in the background. Typing /exit in an attached session only closes the view, not the session.</p>
            <div className="mt-4 flex justify-center gap-2">
              {onCloseSession && (
                <button onClick={onCloseSession} className="rounded-lg border border-line-strong px-3.5 py-1.5 text-xs font-semibold text-ink-2 transition-all hover:bg-line">
                  Close session
                </button>
              )}
              <button onClick={reattach} className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-sm transition-all hover:bg-brand-700">
                <RefreshLinearIcon size={14} />
                Reattach
              </button>
            </div>
          </div>
        </div>
      )}
      {exited && !left && (
        <div className="absolute inset-x-0 bottom-0 flex items-center justify-between gap-3 border-t border-line bg-panel/95 px-4 py-2.5 backdrop-blur">
          <span className="text-xs text-ink-2">Detached from the session. It keeps running in OpenAdmiral.</span>
          <button
            onClick={reattach}
            className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3 py-1.5 text-xs font-semibold text-white transition-all duration-200 hover:bg-brand-700 focus:outline-none focus:ring-2 focus:ring-brand-500 focus:ring-offset-2"
          >
            <RefreshLinearIcon size={14} />
            Reattach
          </button>
        </div>
      )}
    </div>
  );
}

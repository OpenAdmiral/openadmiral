import type { Agent } from "./types";
import { spaceKey, type Group, type Node } from "./order";

/**
 * A project: what one window shows. Each top-level entry of the sidebar is one: a project the
 * person made (a "space": a name, a color, maybe a logo, and the folders it holds), or a folder
 * on its own. Every agent belongs to exactly one, the one it is drawn under.
 */
export type Project = {
  /** For windows and files: letters, digits and dashes only (a window label is made from it). */
  id: string;
  /** The order key of the top-level entry: `space:<id>` or the folder's path. */
  key: string;
  kind: "space" | "folder";
  name: string;
  /** A space's color; a folder takes its sidebar color. */
  color?: string;
  /** A space's logo, as a data URL. */
  icon?: string;
  /** The space's id, for a space. */
  spaceId?: string;
  groups: Group[];
  agents: Agent[];
  /** Its folders' paths, where a new agent of the project starts. */
  folders: string[];
};

/** FNV-1a, 32 bits, as 8 hex digits: a short stable id for a folder's path. */
export function shortHash(s: string) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

const safe = (s: string) => s.replace(/[^A-Za-z0-9-]/g, "");

/** The projects in the order drawn, from the sidebar's tree. */
export function projectsOf(tree: Node[]): Project[] {
  return tree.map((n) => {
    if (n.kind === "space") {
      const agents = n.groups.flatMap((g) => g.agents);
      return {
        id: `space-${safe(n.space.id)}`,
        key: spaceKey(n.space.id),
        kind: "space",
        name: n.space.name,
        color: n.space.color,
        icon: n.space.icon,
        spaceId: n.space.id,
        groups: n.groups,
        agents,
        folders: [...new Set([...n.space.members, ...n.groups.map((g) => g.key)])],
      };
    }
    return { id: `folder-${shortHash(n.group.key)}`, key: n.group.key, kind: "folder", name: n.group.label, groups: [n.group], agents: n.group.agents, folders: [n.group.key] };
  });
}

/**
 * A project window's id carries the project's, and `--<n>` for a second window of it
 * (opened with ⇧): both show the same project, each with its own grid.
 */
export const projectIdOfWindow = (windowId: string) => windowId.replace(/^p-/, "").replace(/--\d+$/, "");
export const windowIdOf = (projectId: string, n = 1) => `p-${projectId}${n > 1 ? `--${n}` : ""}`;

/** The project an agent belongs to. */
export const projectOfAgent = (projects: Project[], id: string) => projects.find((p) => p.agents.some((a) => a.id === id));

/** What the backend needs to route an agent to its project's window, and to draw the menu bar and Dock. */
export type ProjectSync = {
  id: string;
  name: string;
  color?: string;
  icon?: string;
  sessions: string[];
  working: number;
  waiting: number;
};

export const syncOf = (projects: Project[]): ProjectSync[] =>
  projects.map((p) => ({
    id: p.id,
    name: p.name,
    color: p.color,
    icon: p.icon,
    sessions: p.agents.map((a) => a.id),
    working: p.agents.filter((a) => a.status === "working").length,
    waiting: p.agents.filter((a) => a.status === "waiting").length,
  }));

/**
 * When the person last used an agent: its last prompt or reply (the plugin's activity, the
 * last finished turn), not when its file was last written (a restart rewrites every one).
 */
export function lastUsedAt(a: Agent): number | undefined {
  const s = a.session;
  if (!s) return undefined;
  if (a.status === "working" || a.status === "waiting") return Date.now();
  const times = (s.activity ?? []).filter((x) => x.kind === "prompt" || x.kind === "reply").map((x) => x.at);
  if (s.lastTurn) times.push(s.lastTurn.endedAt);
  return times.length ? Math.max(...times) : s.startedAt;
}

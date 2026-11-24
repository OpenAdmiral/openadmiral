import { createContext } from "react";
import { fold } from "./search";
import type { Agent } from "./types";

/**
 * "@" + an agent's name, in a prompt: Claude Code's own "@" list only offers files, so
 * OpenAdmiral offers the agents beside it (the terminal and Up next's box).
 */

/** Characters an agent's name is typed with after "@" (anything else ends the mention). */
export const MENTION_CHAR = /^[\p{L}\p{N}._-]$/u;

/** The "@name" being typed just before the caret: where its "@" is and what follows it. */
export function mentionAt(text: string, caret: number): { start: number; query: string } | null {
  const m = /(^|\s)@([\p{L}\p{N}._-]*)$/u.exec(text.slice(0, caret));
  return m ? { start: caret - m[2].length - 1, query: m[2] } : null;
}

/** The agents for a query: names that start with it first, then the ones that contain it; running ones only. */
export function matchAgents(agents: Agent[], query: string, self?: string, limit = 8): Agent[] {
  const q = fold(query);
  const live = agents.filter((a) => a.id !== self && a.status !== "ended" && !a.unplugged);
  const starts = live.filter((a) => fold(a.name).startsWith(q));
  const contains = live.filter((a) => !fold(a.name).startsWith(q) && fold(`${a.name} ${a.project}`).includes(q));
  return [...starts, ...contains].slice(0, limit);
}

/** The text with the mention at `start` (its "@" and `length` typed characters) replaced by the agent's name and a space. */
export function insertMention(text: string, start: number, length: number, name: string) {
  const value = `${text.slice(0, start)}@${name} ${text.slice(start + 1 + length)}`;
  return { value, caret: start + name.length + 2 };
}

/** The agents an "@" in a terminal can name: each window provides its list. */
export const MentionAgents = createContext<Agent[]>([]);

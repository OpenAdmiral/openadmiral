import { describe, expect, it } from "vitest";
import { insertMention, matchAgents, mentionAt } from "./mention";
import type { Agent } from "./types";

const agent = (id: string, name: string, status: Agent["status"] = "idle", project = "p") => ({ id, name, status, project }) as Agent;

describe("mentions", () => {
  it("finds the @name being typed before the caret", () => {
    expect(mentionAt("coordina con @appl", 18)).toEqual({ start: 13, query: "appl" });
    expect(mentionAt("@", 1)).toEqual({ start: 0, query: "" });
    expect(mentionAt("mail me@host", 12)).toBeNull();
    expect(mentionAt("@done and more", 14)).toBeNull();
  });
  it("offers running agents, the ones that start with it first", () => {
    const list = [agent("1", "mdm-applivery"), agent("2", "applivery-backend"), agent("3", "applivery", "ended"), agent("4", "me")];
    expect(matchAgents(list, "appl", "4").map((a) => a.name)).toEqual(["applivery-backend", "mdm-applivery"]);
  });
  it("puts the name in, with a space after", () => {
    expect(insertMention("con @appl y más", 4, 4, "applivery-backend")).toEqual({ value: "con @applivery-backend  y más", caret: 23 });
  });
});

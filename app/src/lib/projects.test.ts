import { describe, expect, it } from "vitest";
import { layout, type Group, type SidebarOrder } from "./order";
import { projectIdOfWindow, projectOfAgent, projectsOf, shortHash, syncOf, windowIdOf } from "./projects";
import type { Agent } from "./types";

const agent = (id: string, cwd: string, status: Agent["status"] = "idle") => ({ id, cwd, name: id, project: cwd.split("/").pop()!, status }) as unknown as Agent;
const group = (key: string, agents: Agent[]): Group => ({ key, label: key.split("/").pop()!, agents });

describe("projects", () => {
  const api = group("/dev/acme-api", [agent("a1", "/dev/acme-api", "working"), agent("a2", "/dev/acme-api", "waiting")]);
  const web = group("/dev/acme-web", [agent("w1", "/dev/acme-web")]);
  const blog = group("/dev/blog", [agent("b1", "/dev/blog")]);
  const order: SidebarOrder = { projects: ["space:acme", "/dev/blog"], agents: {}, spaces: [{ id: "acme", name: "Acme", color: "#f00", members: ["/dev/acme-api", "/dev/acme-web"] }] };

  it("makes one project per top-level entry: the person's projects and folders on their own", () => {
    const ps = projectsOf(layout([api, web, blog], order));
    expect(ps.map((p) => [p.id, p.name, p.kind, p.agents.map((a) => a.id)])).toEqual([
      ["space-acme", "Acme", "space", ["a1", "a2", "w1"]],
      [`folder-${shortHash("/dev/blog")}`, "blog", "folder", ["b1"]],
    ]);
    expect(ps[0].folders).toEqual(["/dev/acme-api", "/dev/acme-web"]);
    expect(projectOfAgent(ps, "w1")?.id).toBe("space-acme");
    expect(syncOf(ps)[0]).toMatchObject({ id: "space-acme", working: 1, waiting: 1, sessions: ["a1", "a2", "w1"] });
  });

  it("keeps window ids to letters, digits and dashes, and finds the project in them", () => {
    expect(shortHash("/dev/blog")).toMatch(/^[0-9a-f]{8}$/);
    expect(shortHash("/dev/blog")).toBe(shortHash("/dev/blog"));
    expect(windowIdOf("space-acme")).toBe("p-space-acme");
    expect(windowIdOf("space-acme", 2)).toBe("p-space-acme--2");
    expect(projectIdOfWindow("p-space-acme--2")).toBe("space-acme");
    expect(projectIdOfWindow("p-folder-0a1b2c3d")).toBe("folder-0a1b2c3d");
  });
});

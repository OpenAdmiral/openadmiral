import { describe, expect, it } from "vitest";
import { fixPrompt, mergeBlock, reviewCommentsPrompt, type PullRequest } from "@/lib/pr";

const pr = (over: Partial<PullRequest> = {}): PullRequest => ({
  number: 7,
  title: "Checkout",
  url: "https://github.com/o/r/pull/7",
  state: "OPEN",
  draft: false,
  mergeable: "MERGEABLE",
  review: "APPROVED",
  base: "main",
  head: "feat/checkout",
  checks: [{ name: "CI / test", state: "pass", url: null, runId: null }],
  comments: [],
  ...over,
});

describe("mergeBlock", () => {
  it("lets a green, approved pull request merge", () => expect(mergeBlock(pr())).toBeNull());
  it("says why not", () => {
    expect(mergeBlock(pr({ draft: true }))).toBe("It is a draft.");
    expect(mergeBlock(pr({ mergeable: "CONFLICTING" }))).toBe("It conflicts with main.");
    expect(mergeBlock(pr({ checks: [{ name: "x", state: "fail", url: null, runId: null }] }))).toBe("A check failed.");
    expect(mergeBlock(pr({ state: "MERGED" }))).toBe("Already merged.");
  });
});

describe("prompts", () => {
  it("hands a failed check with its log", () => {
    const p = fixPrompt(pr(), { name: "CI / test", state: "fail", url: "https://x/run", runId: "1" }, "Error: boom\n");
    expect(p).toContain('The check "CI / test" failed on pull request #7 (https://x/run).');
    expect(p).toContain("```\nError: boom\n```");
  });
  it("lists review threads with their replies", () => {
    const p = reviewCommentsPrompt(
      pr({
        comments: [
          { id: 1, path: "a.ts", line: 3, side: "RIGHT", author: "ana", body: "Rename this", url: "", replyTo: null },
          { id: 2, path: "a.ts", line: 3, side: "RIGHT", author: "bob", body: "+1", url: "", replyTo: 1 },
          { id: 3, path: "b.ts", line: null, side: "RIGHT", author: "ana", body: "Old note", url: "", replyTo: null },
        ],
      }),
    );
    expect(p).toContain("- a.ts:3 — @ana: Rename this\n  - @bob: +1");
    expect(p).toContain("- b.ts (outdated) — @ana: Old note");
  });
});

import { invoke } from "@tauri-apps/api/core";

/** A branch's pull request on GitHub (src-tauri/src/pr.rs). */
export type Check = { name: string; state: "pass" | "fail" | "pending" | "skipped"; url: string | null; runId: string | null };
export type ReviewComment = { id: number; path: string; line: number | null; side: "RIGHT" | "LEFT"; author: string; body: string; url: string; replyTo: number | null };
export type PullRequest = {
  number: number;
  title: string;
  url: string;
  state: "OPEN" | "MERGED" | "CLOSED";
  draft: boolean;
  mergeable: "MERGEABLE" | "CONFLICTING" | "UNKNOWN";
  review: "APPROVED" | "CHANGES_REQUESTED" | "REVIEW_REQUIRED" | "";
  base: string;
  head: string;
  checks: Check[];
  comments: ReviewComment[];
};

export const prStatus = (cwd: string) => invoke<PullRequest | null>("pr_status", { cwd });
export const prFailedLog = (cwd: string, runId: string) => invoke<string>("pr_failed_log", { cwd, runId });
export const prMerge = (cwd: string, number: number, method: "squash" | "merge" | "rebase") => invoke<string>("pr_merge", { cwd, number, method });

/** Whether it can be merged now, and if not, why. */
export function mergeBlock(pr: PullRequest): string | null {
  if (pr.state !== "OPEN") return pr.state === "MERGED" ? "Already merged." : "The pull request is closed.";
  if (pr.draft) return "It is a draft.";
  if (pr.mergeable === "CONFLICTING") return `It conflicts with ${pr.base}.`;
  if (pr.checks.some((c) => c.state === "fail")) return "A check failed.";
  if (pr.checks.some((c) => c.state === "pending")) return "Checks are still running.";
  if (pr.review === "CHANGES_REQUESTED") return "A reviewer asked for changes.";
  return null;
}

/** The prompt that hands a failed check to the agent. */
export function fixPrompt(pr: PullRequest, check: Check, log: string | null) {
  return [
    `The check "${check.name}" failed on pull request #${pr.number}${check.url ? ` (${check.url})` : ""}.`,
    log ? `The end of its failed log:\n\n\`\`\`\n${log.trim()}\n\`\`\`` : `Read its log with gh (gh pr checks ${pr.number}, gh run view --log-failed).`,
    "Find the cause, fix it, run the relevant tests here, then commit and push.",
  ].join("\n\n");
}

/** The prompt that hands the open review comments to the agent. */
export function reviewCommentsPrompt(pr: PullRequest) {
  const threads = pr.comments.filter((c) => !c.replyTo);
  const replies = (id: number) => pr.comments.filter((c) => c.replyTo === id);
  const parts = threads.map((c) =>
    [`- ${c.path}${c.line ? `:${c.line}` : " (outdated)"} — @${c.author}: ${c.body.trim()}`, ...replies(c.id).map((r) => `  - @${r.author}: ${r.body.trim()}`)].join("\n"),
  );
  return `Review comments on pull request #${pr.number} (${pr.url}). Address each one, push the changes, and reply on GitHub where a comment needs an answer:\n\n${parts.join("\n")}`;
}

/** The prompt that brings the branch up to date with its base. */
export const updatePrompt = (pr: PullRequest) =>
  `Bring this branch up to date with ${pr.base}: fetch, merge origin/${pr.base} into ${pr.head}, resolve any conflicts keeping both sides' intent, run the tests, then commit and push.`;

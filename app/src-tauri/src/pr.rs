//! The pull request of an agent's branch, for the Changes tab: its state, its checks and
//! the review comments people left on GitHub, and merging it. All through `gh` (signed in
//! by the person), run in the agent's checkout.

use serde::Serialize;
use serde_json::Value;
use std::path::Path;
use std::process::Command;

fn gh(dir: &Path, args: &[&str]) -> Result<String, String> {
    let out = Command::new("gh")
        .env("PATH", crate::login_path())
        .env("GH_PROMPT_DISABLED", "1")
        .env("NO_COLOR", "1")
        .current_dir(dir)
        .args(args)
        .output()
        .map_err(|e| format!("gh: {e}"))?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).into_owned())
    } else {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        Err(if err.is_empty() { format!("gh {} failed", args.join(" ")) } else { err })
    }
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Check {
    pub name: String,
    /// "pass", "fail", "pending", "skipped".
    pub state: &'static str,
    pub url: Option<String>,
    /// A GitHub Actions run, whose failed log can be read.
    pub run_id: Option<String>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ReviewComment {
    pub id: u64,
    pub path: String,
    /// The line it is on now; none once the code it was on has changed.
    pub line: Option<u64>,
    /// "RIGHT" (the new code) or "LEFT" (the old).
    pub side: String,
    pub author: String,
    pub body: String,
    pub url: String,
    pub reply_to: Option<u64>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PullRequest {
    pub number: u64,
    pub title: String,
    pub url: String,
    /// OPEN, MERGED, CLOSED.
    pub state: String,
    pub draft: bool,
    /// MERGEABLE, CONFLICTING, UNKNOWN.
    pub mergeable: String,
    /// APPROVED, CHANGES_REQUESTED, REVIEW_REQUIRED, or "".
    pub review: String,
    pub base: String,
    pub head: String,
    pub checks: Vec<Check>,
    pub comments: Vec<ReviewComment>,
}

/// A check from GitHub's status rollup: a check run (Actions and apps) or a commit status.
pub fn check_of(v: &Value) -> Check {
    let up = |k: &str| v[k].as_str().unwrap_or("").to_uppercase();
    let (name, state, url) = if v["__typename"] == "StatusContext" {
        let state = match up("state").as_str() {
            "SUCCESS" => "pass",
            "FAILURE" | "ERROR" => "fail",
            _ => "pending",
        };
        (v["context"].as_str().unwrap_or("status").to_string(), state, v["targetUrl"].as_str().map(str::to_string))
    } else {
        let state = if up("status") != "COMPLETED" {
            "pending"
        } else {
            match up("conclusion").as_str() {
                "SUCCESS" | "NEUTRAL" => "pass",
                "SKIPPED" => "skipped",
                _ => "fail",
            }
        };
        let name = match (v["workflowName"].as_str().filter(|w| !w.is_empty()), v["name"].as_str()) {
            (Some(w), Some(n)) if w != n => format!("{w} / {n}"),
            (_, Some(n)) => n.to_string(),
            (Some(w), None) => w.to_string(),
            _ => "check".into(),
        };
        (name, state, v["detailsUrl"].as_str().map(str::to_string))
    };
    let run_id = url.as_deref().and_then(|u| u.split("/actions/runs/").nth(1)).map(|r| r.split('/').next().unwrap_or("").to_string()).filter(|r| !r.is_empty());
    Check { name, state, url, run_id }
}

/// The pull request of the branch the agent's checkout is on, if it has one.
#[tauri::command]
pub async fn pr_status(cwd: String) -> Result<Option<PullRequest>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let dir = Path::new(&cwd);
        let raw = match gh(dir, &["pr", "view", "--json", "number,title,url,state,isDraft,mergeable,reviewDecision,baseRefName,headRefName,statusCheckRollup"]) {
            Ok(r) => r,
            // No pull request for this branch (or not a GitHub repo): nothing to show.
            Err(e) if e.contains("no pull requests found") || e.contains("not a git repository") || e.contains("none of the git remotes") => return Ok(None),
            Err(e) => return Err(e),
        };
        let v: Value = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
        let number = v["number"].as_u64().ok_or("No pull request number.")?;
        let mut checks: Vec<Check> = v["statusCheckRollup"].as_array().map(|a| a.iter().map(check_of).collect()).unwrap_or_default();
        checks.sort_by_key(|c| match c.state {
            "fail" => 0,
            "pending" => 1,
            "pass" => 2,
            _ => 3,
        });
        // Review comments on lines of the diff (not the conversation's general ones).
        let comments = gh(dir, &["api", "--paginate", &format!("repos/{{owner}}/{{repo}}/pulls/{number}/comments")])
            .ok()
            .and_then(|t| serde_json::from_str::<Value>(&t).ok())
            .and_then(|c| c.as_array().cloned())
            .unwrap_or_default()
            .iter()
            .map(|c| ReviewComment {
                id: c["id"].as_u64().unwrap_or(0),
                path: c["path"].as_str().unwrap_or("").to_string(),
                line: c["line"].as_u64(),
                side: c["side"].as_str().unwrap_or("RIGHT").to_string(),
                author: c["user"]["login"].as_str().unwrap_or("").to_string(),
                body: c["body"].as_str().unwrap_or("").to_string(),
                url: c["html_url"].as_str().unwrap_or("").to_string(),
                reply_to: c["in_reply_to_id"].as_u64(),
            })
            .collect();
        let s = |k: &str| v[k].as_str().unwrap_or("").to_string();
        Ok(Some(PullRequest {
            number,
            title: s("title"),
            url: s("url"),
            state: s("state"),
            draft: v["isDraft"].as_bool().unwrap_or(false),
            mergeable: s("mergeable"),
            review: s("reviewDecision"),
            base: s("baseRefName"),
            head: s("headRefName"),
            checks,
            comments,
        }))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The failed steps' log of a GitHub Actions run, its last lines (for the agent to fix).
#[tauri::command]
pub async fn pr_failed_log(cwd: String, run_id: String) -> Result<String, String> {
    if !run_id.chars().all(|c| c.is_ascii_digit()) {
        return Err("Not a run id.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let log = gh(Path::new(&cwd), &["run", "view", &run_id, "--log-failed"])?;
        let lines: Vec<&str> = log.lines().collect();
        Ok(lines[lines.len().saturating_sub(150)..].join("\n"))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Merges the pull request: "squash", "merge" or "rebase".
#[tauri::command]
pub async fn pr_merge(cwd: String, number: u64, method: String) -> Result<String, String> {
    let flag = match method.as_str() {
        "merge" => "--merge",
        "rebase" => "--rebase",
        _ => "--squash",
    };
    tauri::async_runtime::spawn_blocking(move || {
        gh(Path::new(&cwd), &["pr", "merge", &number.to_string(), flag])?;
        Ok(format!("Pull request #{number} merged."))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reads_check_runs_and_statuses() {
        let failed = check_of(&json!({ "__typename": "CheckRun", "name": "test", "workflowName": "CI", "status": "COMPLETED", "conclusion": "FAILURE", "detailsUrl": "https://github.com/o/r/actions/runs/123/job/456" }));
        assert_eq!(failed, Check { name: "CI / test".into(), state: "fail", url: Some("https://github.com/o/r/actions/runs/123/job/456".into()), run_id: Some("123".into()) });
        assert_eq!(check_of(&json!({ "__typename": "CheckRun", "name": "build", "status": "IN_PROGRESS" })).state, "pending");
        assert_eq!(check_of(&json!({ "__typename": "CheckRun", "name": "lint", "status": "COMPLETED", "conclusion": "SKIPPED" })).state, "skipped");
        let status = check_of(&json!({ "__typename": "StatusContext", "context": "vercel", "state": "SUCCESS", "targetUrl": "https://vercel.com/x" }));
        assert_eq!((status.name.as_str(), status.state, status.run_id), ("vercel", "pass", None));
    }
}

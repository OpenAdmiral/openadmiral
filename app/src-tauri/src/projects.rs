//! Projects, one window each. The launcher (the main window) works out the projects from the
//! sidebar's arrangement and sends them here (`projects_sync`): which agents each holds, its
//! name, color and logo. With that an agent picked anywhere (the menu bar, a notification,
//! ⌘K, "Open in OpenAdmiral") opens in its project's window, and the menu bar and the Dock
//! can list the projects.
//!
//! A project window is a floating window (float.rs) whose id is `p-<project id>`, or
//! `p-<project id>--<n>` for a second one (⇧ when opening). It reports the agents in its panes
//! like a grid window does, so the other windows know where each agent is.

use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub color: Option<String>,
    /// A logo, as a data URL.
    #[serde(default)]
    pub icon: Option<String>,
    #[serde(default)]
    pub sessions: Vec<String>,
    #[serde(default)]
    pub working: u32,
    #[serde(default)]
    pub waiting: u32,
}

static PROJECTS: Mutex<Vec<Project>> = Mutex::new(Vec::new());

pub fn list() -> Vec<Project> {
    PROJECTS.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

/// The project an agent belongs to.
pub fn of_session(session_id: &str) -> Option<Project> {
    list().into_iter().find(|p| p.sessions.iter().any(|s| s == session_id))
}

/// Letters, digits and dashes: a window label is made from it.
pub fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 80 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

/// The window id of a project's window: `p-<id>`, `p-<id>--2` for its second one.
pub fn window_id(id: &str, n: u32) -> String {
    if n > 1 {
        format!("p-{id}--{n}")
    } else {
        format!("p-{id}")
    }
}

/// The project of a window id (`p-<id>` or `p-<id>--<n>`).
pub fn project_of_window(window_id: &str) -> Option<&str> {
    let rest = window_id.strip_prefix("p-")?;
    Some(match rest.rfind("--") {
        Some(i) if rest[i + 2..].chars().all(|c| c.is_ascii_digit()) && i + 2 < rest.len() => &rest[..i],
        _ => rest,
    })
}

fn label(window_id: &str) -> String {
    format!("{}{window_id}", crate::float::PREFIX)
}

/// From the launcher: the projects as the sidebar arranges them.
#[tauri::command]
pub fn projects_sync(app: AppHandle, projects: Vec<Project>) {
    {
        let mut all = PROJECTS.lock().unwrap_or_else(|e| e.into_inner());
        if *all == projects {
            return;
        }
        *all = projects.clone();
    }
    // Open windows take their project's new name (Mission Control, the Window menu, ⌘`).
    for (lbl, id) in crate::float::open_windows() {
        if let Some(p) = project_of_window(&id).and_then(|pid| projects.iter().find(|p| p.id == pid)) {
            if let Some(w) = app.get_webview_window(&lbl) {
                if w.title().ok().as_deref() != Some(p.name.as_str()) {
                    let _ = w.set_title(&p.name);
                }
            }
        }
    }
    crate::tray::projects_changed(&app);
    crate::dock::sync(&app);
}

/// The projects with a window open (their first window's id).
pub fn open_projects() -> Vec<String> {
    let mut out: Vec<String> = crate::float::open_windows().into_iter().filter_map(|(_, id)| project_of_window(&id).map(str::to_string)).collect();
    out.sort();
    out.dedup();
    out
}

/// Opens the project's window, or brings it forward; `select`: an agent to show in it, and
/// `focus` what to open in that agent (an artifact). `another`: a second window of it.
pub fn open(app: &AppHandle, id: &str, select: Option<&str>, focus: Option<&serde_json::Value>, another: bool) -> Result<(), String> {
    if !valid_id(id) {
        return Err("not a project id".into());
    }
    let name = list().into_iter().find(|p| p.id == id).map(|p| p.name).unwrap_or_else(|| "OpenAdmiral".into());
    let mut n = 1;
    if another {
        n = 2;
        while app.get_webview_window(&label(&window_id(id, n))).is_some() {
            n += 1;
        }
    } else if let Some(w) = select.and_then(|s| crate::float::holder_of(s)).and_then(|l| app.get_webview_window(&l)) {
        // The agent is on screen in one of its project's windows: that one.
        return bring(app, &w, select, focus);
    }
    let wid = window_id(id, n);
    if let Some(w) = app.get_webview_window(&label(&wid)) {
        return bring(app, &w, select, focus);
    }
    let init = serde_json::json!({ "select": select, "focus": focus }).to_string();
    crate::float::open_with(app, &wid, &name, crate::windows::remembered(&wid).as_ref(), Some(&init))?;
    crate::dock::opened(app, id);
    Ok(())
}

fn bring(app: &AppHandle, w: &tauri::WebviewWindow, select: Option<&str>, focus: Option<&serde_json::Value>) -> Result<(), String> {
    let _ = w.show();
    let _ = w.unminimize();
    let _ = w.set_focus();
    if let Some(s) = select {
        let _ = app.emit_to(w.label(), "openadmiral://select", serde_json::json!({ "select": s, "focus": focus }));
    }
    Ok(())
}

/// An agent to show: in its project's window. False when no project holds it (yet).
pub fn route(app: &AppHandle, session_id: &str, focus: Option<&serde_json::Value>) -> bool {
    match of_session(session_id) {
        Some(p) => open(app, &p.id, Some(session_id), focus, false).is_ok(),
        None => false,
    }
}

#[tauri::command]
pub fn project_open(app: AppHandle, id: String, select: Option<String>, another: Option<bool>) -> Result<(), String> {
    open(&app, &id, select.as_deref(), None, another.unwrap_or(false))
}

/// "Open in Another Window" on an agent: a new window of its project, showing it there.
#[tauri::command]
pub fn agent_another_window(app: AppHandle, session_id: String) -> Result<(), String> {
    let p = of_session(&session_id).ok_or("This agent is not in a project yet.")?;
    open(&app, &p.id, Some(&session_id), None, true)
}

/// The launcher, on one of its views (`projects`, `agents`, `queue`, `costs`, `artifacts`,
/// `new-project`, `new-agent`).
#[tauri::command]
pub fn launcher_show(app: AppHandle, view: Option<String>) {
    crate::show_main(&app);
    if let Some(v) = view {
        let _ = app.emit_to("main", "openadmiral://navigate", serde_json::json!({ "kind": v }));
    }
}

/// ⌘⌥1…9: the project with that number, as the launcher lists them.
#[tauri::command]
pub fn project_open_nth(app: AppHandle, n: usize) -> Result<(), String> {
    let p = list().into_iter().nth(n.saturating_sub(1)).ok_or("No project with that number.")?;
    open(&app, &p.id, None, None, false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn window_ids_carry_the_project() {
        assert_eq!(window_id("space-abc", 1), "p-space-abc");
        assert_eq!(window_id("space-abc", 2), "p-space-abc--2");
        assert_eq!(project_of_window("p-space-abc"), Some("space-abc"));
        assert_eq!(project_of_window("p-space-abc--2"), Some("space-abc"));
        assert_eq!(project_of_window("p-folder-0a1b2c3d"), Some("folder-0a1b2c3d"));
        assert_eq!(project_of_window("grid-1"), None);
        assert!(valid_id("folder-0a1b2c3d"));
        assert!(!valid_id("a'; alert(1)"));
    }
}

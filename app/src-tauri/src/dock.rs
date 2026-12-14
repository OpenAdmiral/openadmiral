//! Each open project in the Dock, with its own icon. macOS gives an app one Dock icon, so each
//! project gets a small app of its own (in the app data dir, `Dock/<project id>.app`): its
//! name, its icon (the project's logo or initials, with OpenAdmiral's mark in a corner; the
//! launcher draws it) and a copy of `openadmiral-dock` (src/bin). OpenAdmiral runs it while the
//! project's window is open; clicking it brings that window forward, and its badge counts the
//! agents of the project that need you. Kept in the Dock, it opens the project later on.

#[cfg(target_os = "macos")]
mod mac {
    use crate::projects::{self, Project};
    use std::collections::HashMap;
    use std::io::{BufRead, Write};
    use std::path::{Path, PathBuf};
    use std::process::{Child, ChildStdin, Command, Stdio};
    use std::sync::Mutex;
    use tauri::AppHandle;

    struct Shim {
        child: Child,
        stdin: ChildStdin,
        badge: String,
        name: String,
        /// The bundle it runs from, to tell a rename (a new bundle) from the same one.
        bundle: PathBuf,
    }

    static SHIMS: Mutex<Option<HashMap<String, Shim>>> = Mutex::new(None);
    /// One sync at a time, so two cannot start the same project's icon.
    static SYNCING: Mutex<()> = Mutex::new(());

    fn with<T>(f: impl FnOnce(&mut HashMap<String, Shim>) -> T) -> T {
        let mut g = SHIMS.lock().unwrap_or_else(|e| e.into_inner());
        f(g.get_or_insert_with(HashMap::new))
    }

    fn dir(app: &AppHandle) -> Option<PathBuf> {
        crate::app_data_dir(app).map(|d| d.join("Dock"))
    }

    /// The shim program next to ours (Contents/MacOS in the app, target/<profile> in development).
    fn shim_binary() -> Option<PathBuf> {
        let p = std::env::current_exe().ok()?.parent()?.join("openadmiral-dock");
        p.exists().then_some(p)
    }

    fn xml(s: &str) -> String {
        s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
    }

    fn plist(p: &Project) -> String {
        format!(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key><string>openadmiral-dock</string>
  <key>CFBundleIdentifier</key><string>com.openadmiral.desktop.project.{id}</string>
  <key>CFBundleName</key><string>{name}</string>
  <key>CFBundleDisplayName</key><string>{name}</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>CFBundleIconFile</key><string>icon.icns</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSPrincipalClass</key><string>NSApplication</string>
</dict>
</plist>
"#,
            id = p.id,
            name = xml(&p.name)
        )
    }

    fn write_if_changed(path: &Path, body: &[u8]) -> bool {
        if std::fs::read(path).ok().as_deref() == Some(body) {
            return false;
        }
        let _ = std::fs::write(path, body);
        true
    }

    /// The project's app, made or brought up to date (name, program, icon).
    fn bundle(app: &AppHandle, p: &Project) -> Option<PathBuf> {
        // The Dock and Finder name an app by its bundle's file name, not its Info.plist:
        // `Dock/<id>/<project name>.app`, renamed along with the project.
        let home = dir(app)?.join(&p.id);
        let root = home.join(format!("{}.app", file_name(&p.name, &p.id)));
        std::fs::create_dir_all(&home).ok()?;
        let _ = std::fs::remove_dir_all(dir(app)?.join(format!("{}.app", p.id))); // before 0.1.15
        if !root.exists() {
            let old = std::fs::read_dir(&home).ok().and_then(|r| r.flatten().map(|e| e.path()).find(|x| x.extension().is_some_and(|e| e == "app")));
            if let Some(old) = old {
                let _ = std::fs::rename(old, &root);
            }
        }
        let contents = root.join("Contents");
        std::fs::create_dir_all(contents.join("MacOS")).ok()?;
        std::fs::create_dir_all(contents.join("Resources")).ok()?;
        let mut changed = write_if_changed(&contents.join("Info.plist"), plist(p).as_bytes());
        write_if_changed(&contents.join("Resources/project"), p.id.as_bytes());
        let exe = contents.join("MacOS/openadmiral-dock");
        let src = shim_binary()?;
        let differs = std::fs::read(&exe).ok() != std::fs::read(&src).ok();
        if differs {
            let _ = std::fs::remove_file(&exe);
            std::fs::copy(&src, &exe).ok()?;
            changed = true;
        }
        let png = dir(app)?.join(format!("{}.png", p.id));
        if png.exists() {
            let to = contents.join("Resources/icon.png");
            if std::fs::read(&png).ok() != std::fs::read(&to).ok() {
                let _ = std::fs::copy(&png, &to);
                // Finder and a Dock icon kept while it is closed read the .icns.
                let _ = Command::new("/usr/bin/sips").args(["-s", "format", "icns"]).arg(&to).arg("--out").arg(contents.join("Resources/icon.icns")).stdout(Stdio::null()).stderr(Stdio::null()).status();
                changed = true;
            }
        }
        if changed {
            // Launch Services caches names and icons by bundle: tell it this one changed.
            let _ = Command::new("/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister")
                .args(["-f"])
                .arg(&root)
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
            let _ = Command::new("/usr/bin/touch").arg(&root).status();
        }
        Some(root)
    }

    /// A project's name as a file name: no slashes or colons, never empty.
    fn file_name(name: &str, id: &str) -> String {
        let n: String = name.chars().map(|c| if c == '/' || c == ':' || c.is_control() { '-' } else { c }).collect();
        let n = n.trim().trim_start_matches('.').chars().take(60).collect::<String>();
        if n.is_empty() { id.to_string() } else { n }
    }

    fn start(app: &AppHandle, p: &Project) -> Option<Shim> {
        let root = bundle(app, p)?;
        let mut child = Command::new(root.join("Contents/MacOS/openadmiral-dock"))
            .env("OPENADMIRAL_DOCK", "1")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .ok()?;
        let stdin = child.stdin.take()?;
        let stdout = child.stdout.take()?;
        let (app2, id) = (app.clone(), p.id.clone());
        std::thread::spawn(move || {
            for line in std::io::BufReader::new(stdout).lines() {
                let Ok(line) = line else { break };
                if line.trim() == "activate" {
                    let (app3, id3) = (app2.clone(), id.clone());
                    let _ = app2.run_on_main_thread(move || {
                        let _ = projects::open(&app3, &id3, None, None, false);
                    });
                }
            }
        });
        Some(Shim { child, stdin, badge: String::new(), name: p.name.clone(), bundle: root })
    }

    fn stop(mut s: Shim) {
        let _ = writeln!(s.stdin, "quit");
        let _ = s.stdin.flush();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(800));
            let _ = s.child.kill();
            let _ = s.child.wait();
        });
    }

    /// The Dock as it should be: an icon for each project with a window open, its badge.
    pub fn sync(app: &AppHandle) {
        if crate::preview() || !super::enabled(app) {
            with(|m| m.drain().for_each(|(_, s)| stop(s)));
            return;
        }
        let open = projects::open_projects();
        let all = projects::list();
        let wanted: Vec<&Project> = all.iter().filter(|p| open.contains(&p.id)).collect();
        let app = app.clone();
        let wanted: Vec<Project> = wanted.into_iter().cloned().collect();
        // Off the main thread: making a bundle copies files and runs sips.
        std::thread::spawn(move || {
            let _one = SYNCING.lock().unwrap_or_else(|e| e.into_inner());
            let gone: Vec<String> = with(|m| m.keys().filter(|id| !wanted.iter().any(|p| &p.id == *id)).cloned().collect());
            for id in gone {
                if let Some(s) = with(|m| m.remove(&id)) {
                    stop(s);
                }
            }
            for p in &wanted {
                let running = with(|m| {
                    if let Some(s) = m.get_mut(&p.id) {
                        if matches!(s.child.try_wait(), Ok(Some(_))) {
                            m.remove(&p.id);
                            return false;
                        }
                        return true;
                    }
                    false
                });
                if !running {
                    if let Some(s) = start(&app, p) {
                        with(|m| m.insert(p.id.clone(), s));
                    }
                } else if with(|m| m.get(&p.id).is_some_and(|s| s.name != p.name)) {
                    // Renamed: the Dock reads the name when the app starts, so start it again.
                    if let Some(s) = with(|m| m.remove(&p.id)) {
                        stop(s);
                    }
                    std::thread::sleep(std::time::Duration::from_millis(900));
                    if let Some(s) = start(&app, p) {
                        with(|m| m.insert(p.id.clone(), s));
                    }
                }
                let badge = if p.waiting > 0 { p.waiting.to_string() } else { String::new() };
                with(|m| {
                    if let Some(s) = m.get_mut(&p.id) {
                        if s.badge != badge {
                            s.badge = badge.clone();
                            let _ = writeln!(s.stdin, "badge {badge}");
                            let _ = s.stdin.flush();
                        }
                    }
                });
            }
        });
    }

    /// The launcher drew a project's icon (PNG bytes).
    pub fn icon(app: &AppHandle, id: &str, png: &[u8]) {
        let Some(d) = dir(app) else { return };
        let _ = std::fs::create_dir_all(&d);
        if !write_if_changed(&d.join(format!("{id}.png")), png) {
            return;
        }
        let p = projects::list().into_iter().find(|p| p.id == id);
        if let Some(p) = p {
            let _ = bundle(app, &p);
        }
        with(|m| {
            if let Some(s) = m.get_mut(id) {
                let _ = writeln!(s.stdin, "icon");
                let _ = s.stdin.flush();
            }
        });
    }

    pub fn shutdown() {
        with(|m| m.drain().for_each(|(_, mut s)| {
            let _ = writeln!(s.stdin, "quit");
            let _ = s.child.kill();
        }));
    }

    /// A project icon kept in the Dock, clicked while OpenAdmiral was closed: it left the
    /// project's id in a file before starting OpenAdmiral.
    pub fn watch_requests(app: &AppHandle) {
        let Some(file) = crate::app_data_dir(app).map(|d| d.join("dock-request")) else { return };
        let app = app.clone();
        std::thread::spawn(move || loop {
            if let Ok(id) = std::fs::read_to_string(&file) {
                let _ = std::fs::remove_file(&file);
                let id = id.trim().to_string();
                // The launcher has to have told us the projects first.
                for _ in 0..40 {
                    if projects::list().iter().any(|p| p.id == id) {
                        break;
                    }
                    std::thread::sleep(std::time::Duration::from_millis(250));
                }
                let app2 = app.clone();
                let _ = app.run_on_main_thread(move || {
                    let _ = projects::open(&app2, &id, None, None, false);
                });
            }
            std::thread::sleep(std::time::Duration::from_millis(1500));
        });
    }

    #[allow(dead_code)]
    pub fn bundle_of(id: &str) -> Option<PathBuf> {
        with(|m| m.get(id).map(|s| s.bundle.clone()))
    }
}

use tauri::AppHandle;

/// Whether projects get their own Dock icons (on unless turned off in the launcher).
pub fn enabled(app: &AppHandle) -> bool {
    crate::app_data_dir(app).map(|d| !d.join("dock-icons-off").exists()).unwrap_or(true)
}

pub fn sync(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    mac::sync(app);
    #[cfg(not(target_os = "macos"))]
    let _ = app;
}

/// A project window opened.
pub fn opened(app: &AppHandle, _id: &str) {
    sync(app);
}

pub fn shutdown() {
    #[cfg(target_os = "macos")]
    mac::shutdown();
}

pub fn watch_requests(app: &AppHandle) {
    if crate::preview() {
        return;
    }
    #[cfg(target_os = "macos")]
    mac::watch_requests(app);
    #[cfg(not(target_os = "macos"))]
    let _ = app;
}

/// The launcher drew a project's Dock icon.
#[tauri::command]
pub fn dock_icon(app: AppHandle, id: String, png: Vec<u8>) {
    if crate::preview() || !crate::projects::valid_id(&id) || png.len() > 4_000_000 {
        return;
    }
    #[cfg(target_os = "macos")]
    mac::icon(&app, &id, &png);
    #[cfg(not(target_os = "macos"))]
    let _ = (app, png);
}

#[tauri::command]
pub fn dock_icons_enabled(app: AppHandle) -> bool {
    enabled(&app)
}

#[tauri::command]
pub fn dock_icons_set(app: AppHandle, on: bool) {
    if crate::preview() {
        return;
    }
    if let Some(d) = crate::app_data_dir(&app) {
        let f = d.join("dock-icons-off");
        if on {
            let _ = std::fs::remove_file(f);
        } else {
            let _ = std::fs::create_dir_all(&d);
            let _ = std::fs::write(f, "");
        }
    }
    sync(&app);
}

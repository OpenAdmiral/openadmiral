//! A project's icon in the Dock. OpenAdmiral copies this program into a small app of the
//! project's own (dock.rs: its name, its icon with OpenAdmiral's mark) and runs it while the
//! project's window is open. It shows no window: clicking its icon, or picking it with ⌘Tab,
//! brings OpenAdmiral forward on that project's window.
//!
//! It talks to OpenAdmiral through its standard streams: it writes `activate` when it is
//! picked, and reads `badge <text>` (the Dock badge: who needs you), `icon` (reload the icon)
//! and `quit`. When OpenAdmiral goes away its stdin closes, and it quits too.
//!
//! Started from the Dock on its own (kept in the Dock, OpenAdmiral not running), it asks
//! OpenAdmiral to open the project (a request file it reads) and quits.

#[cfg(not(target_os = "macos"))]
fn main() {}

#[cfg(target_os = "macos")]
fn main() {
    mac::run();
}

#[cfg(target_os = "macos")]
mod mac {
    use objc2::rc::Retained;
    use objc2::{AllocAnyThread, MainThreadMarker};
    use objc2_app_kit::{NSApplication, NSApplicationActivationOptions, NSApplicationActivationPolicy, NSEventMask, NSImage, NSRunningApplication};
    use objc2_foundation::{NSDate, NSDefaultRunLoopMode, NSString};
    use std::io::{BufRead, Write};
    use std::path::PathBuf;
    use std::sync::mpsc;

    fn contents() -> Option<PathBuf> {
        Some(std::env::current_exe().ok()?.parent()?.parent()?.to_path_buf())
    }

    fn load_icon(app: &NSApplication) {
        let Some(path) = contents().map(|c| c.join("Resources/icon.png")) else { return };
        if !path.exists() {
            return;
        }
        let img: Option<Retained<NSImage>> = NSImage::initWithContentsOfFile(NSImage::alloc(), &NSString::from_str(&path.to_string_lossy()));
        if let Some(img) = img {
            unsafe { app.setApplicationIconImage(Some(&img)) };
        }
    }

    /// Kept in the Dock and clicked with OpenAdmiral closed: ask it for the project, start it.
    fn launch_openadmiral() {
        let project = contents().and_then(|c| std::fs::read_to_string(c.join("Resources/project")).ok()).unwrap_or_default();
        if let Some(dir) = dirs_support() {
            let _ = std::fs::create_dir_all(&dir);
            let _ = std::fs::write(dir.join("dock-request"), project.trim());
        }
        let _ = std::process::Command::new("/usr/bin/open").args(["-b", "com.openadmiral.desktop"]).status();
    }

    fn dirs_support() -> Option<PathBuf> {
        let home = std::env::var_os("HOME")?;
        Some(PathBuf::from(home).join("Library/Application Support/com.openadmiral.desktop"))
    }

    pub fn run() {
        if std::env::var_os("OPENADMIRAL_DOCK").is_none() {
            launch_openadmiral();
            return;
        }
        let Some(mtm) = MainThreadMarker::new() else { return };
        let app = NSApplication::sharedApplication(mtm);
        app.setActivationPolicy(NSApplicationActivationPolicy::Regular);
        load_icon(&app);
        app.finishLaunching();

        // Lines from OpenAdmiral; None when it went away.
        let (tx, rx) = mpsc::channel::<Option<String>>();
        std::thread::spawn(move || {
            let stdin = std::io::stdin();
            for line in stdin.lock().lines() {
                match line {
                    Ok(l) => {
                        if tx.send(Some(l)).is_err() {
                            return;
                        }
                    }
                    Err(_) => break,
                }
            }
            let _ = tx.send(None);
        });

        let parent = unsafe { libc::getppid() };
        let mut was_active = false;
        loop {
            let until = NSDate::dateWithTimeIntervalSinceNow(0.2);
            if let Some(ev) = app.nextEventMatchingMask_untilDate_inMode_dequeue(NSEventMask::Any, Some(&until), unsafe { NSDefaultRunLoopMode }, true) {
                app.sendEvent(&ev);
            }
            let active = app.isActive();
            if active && !was_active {
                // Hand the front to OpenAdmiral, and tell it which window to show.
                if let Some(oa) = NSRunningApplication::runningApplicationWithProcessIdentifier(parent) {
                    #[allow(deprecated)]
                    oa.activateWithOptions(NSApplicationActivationOptions::ActivateIgnoringOtherApps);
                }
                let mut out = std::io::stdout();
                if writeln!(out, "activate").and_then(|_| out.flush()).is_err() {
                    return;
                }
            }
            was_active = active;
            while let Ok(msg) = rx.try_recv() {
                let Some(line) = msg else { return };
                let line = line.trim();
                if line == "quit" {
                    return;
                } else if line == "icon" {
                    load_icon(&app);
                } else if let Some(text) = line.strip_prefix("badge") {
                    let text = text.trim();
                    let label = (!text.is_empty()).then(|| NSString::from_str(text));
                    app.dockTile().setBadgeLabel(label.as_deref());
                }
            }
            if unsafe { libc::getppid() } != parent {
                return;
            }
        }
    }
}

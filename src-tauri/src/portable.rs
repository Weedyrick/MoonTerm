//! User-directed local portable-client discovery. Never execute a session or registry export.
use super::{check, local_entry, read_file, Batch, LIMIT, MAX};
use crate::{files, s};
use anyhow::{ensure, Context, Result};
use serde_json::{json, Value};
use std::{
    fs,
    os::windows::fs::MetadataExt,
    path::Path,
    sync::atomic::AtomicBool,
    time::{Duration, Instant},
};
use tauri::Emitter;
use windows_sys::Win32::Storage::FileSystem::{
    FILE_ATTRIBUTE_OFFLINE, FILE_ATTRIBUTE_REPARSE_POINT,
};

pub(super) fn drives() -> Value {
    #[cfg(any(feature = "fixture", test))]
    {
        json!([])
    }
    #[cfg(not(any(feature = "fixture", test)))]
    {
        use windows_sys::Win32::Storage::FileSystem::{GetDriveTypeW, GetLogicalDrives};
        let mut roots = vec![];
        let mask = unsafe { GetLogicalDrives() };
        for letter in b'A'..=b'Z' {
            if mask & (1 << (letter - b'A')) == 0 {
                continue;
            }
            let root = [letter as u16, 58, 92, 0];
            // Fixed disks and removable media, excluding mapped network drives.
            if matches!(unsafe { GetDriveTypeW(root.as_ptr()) }, 2 | 3) {
                roots.push(format!("{}:\\", letter as char))
            }
        }
        json!(roots)
    }
}
fn ignore(name: &str) -> bool {
    matches!(
        name,
        "$recycle.bin"
            | "system volume information"
            | "windows"
            | "windowsapps"
            | "winsxs"
            | "node_modules"
            | ".git"
            | ".svn"
            | ".ssh"
            | ".gnupg"
            | ".aws"
            | "quarantine"
            | "target"
            | "skynet-desktop"
            | "starnet"
            | "ai.skynet.harness"
    ) || name.starts_with("starnet-blocking-")
        || name.starts_with("starnet-leftover-")
}
fn kitty_dir(path: &Path) -> bool {
    let mut parent = Some(path);
    for _ in 0..6 {
        let Some(p) = parent else { break };
        if p.file_name()
            .is_some_and(|v| v.eq_ignore_ascii_case("sessions"))
        {
            let Some(base) = p.parent() else { return false };
            return base.components().rev().take(4).any(|c| {
                c.as_os_str()
                    .to_string_lossy()
                    .to_ascii_lowercase()
                    .contains("kitty")
            }) || base.join("kitty.ini").is_file();
        }
        parent = p.parent()
    }
    false
}
fn candidate(name: &str, client: &str, kitty: bool, dir: &Path) -> bool {
    let requested = |id: &str| client == "all" || client == id;
    if requested("moba")
        && (name.ends_with(".mxtsessions")
            || name.ends_with(".moba")
            || name == "mobaxterm.ini"
            || name.starts_with("mobaxterm_") && name.ends_with(".ini"))
    {
        return true;
    }
    if name.ends_with(".reg") {
        let group = if name == "sessions.reg" {
            dir.to_string_lossy().to_ascii_lowercase()
        } else {
            String::new()
        };
        return (requested("putty") && (name.contains("putty") || group.contains("putty")))
            || (requested("kitty") && (name.contains("kitty") || group.contains("kitty")));
    }
    if !kitty || !requested("kitty") {
        return false;
    }
    // KiTTY's session names often contain dots. Never treat executable, key or database files as sessions.
    !name.starts_with('.')
        && ![
            ".exe", ".dll", ".bat", ".cmd", ".com", ".ps1", ".lnk", ".dat", ".ini", ".sqlite",
            ".sqlite3", ".db", ".log", ".json", ".bak", ".zip", ".7z", ".txt", ".rdp", ".pem",
            ".ppk", ".key", ".pfx", ".p12", ".pub", ".kdbx", ".crt", ".cer",
        ]
        .iter()
        .any(|ext| name.ends_with(ext))
}
pub(super) fn scan(
    app: &tauri::AppHandle,
    m: &Value,
    flag: &AtomicBool,
    batch: &mut Batch,
) -> Result<Value> {
    let path = files::local(s(m, "path"))?;
    #[cfg(any(feature = "fixture", test))]
    ensure!(
        path.canonicalize()?
            .starts_with(fs::canonicalize(std::env::var("MOON_TEST")?)?),
        "Choose a fixture directory."
    );
    let job = s(m, "job");
    let report = |folders: usize, files: usize, profiles: usize| {
        let _ = app.emit(
            "moon",
            json!({
                "kind":"migrationProgress", "job":job, "folders":folders,
                "files":files, "profiles":profiles
            }),
        );
    };
    search(&path, s(m, "client"), flag, batch, report)
}
fn search(
    root: &Path,
    client: &str,
    flag: &AtomicBool,
    batch: &mut Batch,
    report: impl Fn(usize, usize, usize),
) -> Result<Value> {
    ensure!(
        matches!(client, "all" | "putty" | "kitty" | "moba"),
        "Choose a portable client."
    );
    check(flag)?;
    ensure!(
        local_entry(root, true),
        "Choose an available local folder or drive. Links and network drives are skipped."
    );
    ensure!(
        !root
            .components()
            .any(|part| ignore(&part.as_os_str().to_string_lossy().to_ascii_lowercase())),
        "Choose a folder outside protected or excluded directories."
    );
    let mut todo = vec![(root.to_owned(), 0usize)];
    let (mut folders, mut files, mut entries, mut unreadable) = (0usize, 0usize, 0usize, 0usize);
    let mut remaining = 64 * 1024 * 1024u64;
    let mut last = Instant::now();
    let mut limited = false;
    report(0, 0, 0);
    #[cfg(feature = "fixture")]
    if root.ends_with("cancel-probe") {
        for _ in 0..100 {
            check(flag)?;
            std::thread::sleep(Duration::from_millis(15))
        }
    }
    'walk: while let Some((dir, depth)) = todo.pop() {
        check(flag)?;
        if depth > 64 {
            limited = true;
            continue;
        }
        if folders >= 150000 {
            limited = true;
            break;
        }
        let listing = match fs::read_dir(&dir) {
            Ok(v) => v,
            Err(e) if folders == 0 => return Err(e).context("This folder cannot be read."),
            Err(_) => {
                unreadable += 1;
                continue;
            }
        };
        folders += 1;
        let kitty = client != "moba" && client != "putty" && kitty_dir(&dir);
        for item in listing {
            check(flag)?;
            entries += 1;
            if entries > 2_000_000 || todo.len() > 100000 {
                limited = true;
                break 'walk;
            }
            if last.elapsed() > Duration::from_millis(180) {
                report(folders, files, batch.rows.len());
                last = Instant::now();
            }
            let Ok(entry) = item else {
                unreadable += 1;
                continue;
            };
            let Ok(meta) = entry.metadata() else {
                unreadable += 1;
                continue;
            };
            if meta.file_attributes() & (FILE_ATTRIBUTE_REPARSE_POINT | FILE_ATTRIBUTE_OFFLINE) != 0
            {
                continue;
            }
            let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
            if meta.is_dir() {
                if !ignore(&name) {
                    todo.push((entry.path(), depth + 1))
                }
                continue;
            }
            if !meta.is_file() || !candidate(&name, client, kitty, &dir) {
                continue;
            }
            if meta.len() > LIMIT {
                batch.skip("File larger than 8 MiB");
                continue;
            }
            if files >= 2000 || batch.rows.len() >= MAX || meta.len() > remaining {
                limited = true;
                break 'walk;
            }
            let path = entry.path();
            if !local_entry(&path, false) {
                continue;
            }
            files += 1;
            remaining -= meta.len();
            let mut part = Batch::default();
            if read_file(&mut part, &path).is_err() {
                batch.skip("Unreadable or unsupported export");
                continue;
            }
            for mut row in part.rows {
                let id = match s(&row, "source") {
                    "MobaXterm" => "moba",
                    "PuTTY" => "putty",
                    "KiTTY" => "kitty",
                    _ => continue,
                };
                if client != "all" && client != id {
                    continue;
                }
                if batch.rows.len() >= MAX {
                    limited = true;
                    break 'walk;
                }
                row["origin"] = json!(path);
                batch.rows.push(row)
            }
            for (why, n) in part.skipped {
                *batch.skipped.entry(why).or_default() += n;
            }
            for warning in part.warnings {
                batch.warn(warning)
            }
        }
    }
    check(flag)?;
    if limited {
        batch.warn("Search limit reached. Pick a smaller folder to continue.")
    }
    Ok(json!({"folders":folders,"files":files,"unreadable":unreadable,"limited":limited}))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn portable_filters_and_cancel() {
        let temp = std::env::temp_dir().join(format!("MoonTerm portable {}", uuid::Uuid::new_v4()));
        let kitty = temp.join(r"tools\KiTTY\Sessions");
        fs::create_dir_all(&kitty).unwrap();
        let server = "HostName\\test.example\\\nUserName\\one\\\nPassword\\DO_NOT_IMPORT\\\n";
        fs::write(kitty.join("Test%20lab"), server).unwrap();
        fs::write(kitty.join("ignored.ppk"), server).unwrap();
        fs::write(
            temp.join("MobaXterm.ini"),
            "[Bookmarks]\nExample=#109#0%demo.example%22%\n",
        )
        .unwrap();
        fs::write(
            temp.join("unrelated.ini"),
            "[Bookmarks]\nWrong=#109#0%example.invalid%22%\n",
        )
        .unwrap();
        fs::write(temp.join("putty.reg"),"[HKEY_CURRENT_USER\\Software\\SimonTatham\\PuTTY\\Sessions\\Router]\n\"HostName\"=\"test.example\"\n").unwrap();
        for (id, n) in [("all", 3), ("kitty", 1), ("putty", 1), ("moba", 1)] {
            let mut batch = Batch::default();
            let stats =
                search(&temp, id, &AtomicBool::new(false), &mut batch, |_, _, _| {}).unwrap();
            assert_eq!(batch.rows.len(), n);
            assert!(!batch.finish().to_string().contains("DO_NOT_IMPORT"));
            assert_eq!(stats["files"], n);
        }
        let mut batch = Batch::default();
        let stop = AtomicBool::new(false);
        assert!(search(&temp, "all", &stop, &mut batch, |_, _, _| stop
            .store(true, std::sync::atomic::Ordering::Release))
        .is_err());
        assert!(batch.rows.is_empty());
        fs::remove_dir_all(temp).unwrap();
    }
}

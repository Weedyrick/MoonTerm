//! Optional ClamAV integration. Only fixed executables and arguments can be run.
use crate::{files, s, ssh::Link, store};
use anyhow::{bail, ensure, Context, Result};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    path::{Path, PathBuf},
    process::Stdio,
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant, UNIX_EPOCH},
};
use tauri::{AppHandle, Emitter};
use tokio::{
    fs,
    io::{AsyncRead, AsyncReadExt, AsyncWriteExt},
    process::Command,
    sync::Semaphore,
};
use uuid::Uuid;
static ENGINE: Semaphore = Semaphore::const_new(1);
const MAX: u64 = 256 * 1024 * 1024;
const NO_WINDOW: u32 = 0x08000000;
const DOWNLOADS: &str = "https://www.clamav.net/downloads";
const INSTALL: [&str; 11] = [
    "install",
    "--id",
    "Cisco.ClamAV",
    "--exact",
    "--source",
    "winget",
    "--interactive",
    "--no-upgrade",
    "--disable-interactivity",
    "--architecture",
    "x64",
];

#[cfg(feature = "fixture")]
pub static SIMULATED: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

pub fn downloads() -> Result<Value> {
    open_site(DOWNLOADS)
}
pub fn open_site(link: &'static str) -> Result<Value> {
    #[cfg(not(feature = "fixture"))]
    {
        #[link(name = "shell32")]
        extern "system" {
            fn ShellExecuteW(
                hwnd: isize,
                op: *const u16,
                file: *const u16,
                params: *const u16,
                dir: *const u16,
                show: i32,
            ) -> isize;
        }
        use std::ptr::null;
        let url: Vec<_> = link.encode_utf16().chain([0]).collect();
        let action: Vec<_> = "open".encode_utf16().chain([0]).collect();
        // Only open our fixed HTTPS address. No URL or arguments come from the webview.
        let result = unsafe { ShellExecuteW(0, action.as_ptr(), url.as_ptr(), null(), null(), 1) };
        ensure!(
            result > 32,
            "Cannot open your browser. Open the listed address manually."
        );
    }
    Ok(json!(link))
}

fn installed() -> Result<PathBuf> {
    Ok(
        PathBuf::from(std::env::var_os("ProgramFiles").context("Cannot locate Program Files.")?)
            .join("ClamAV"),
    )
}
fn winget() -> Result<PathBuf> {
    Ok(
        PathBuf::from(std::env::var_os("LOCALAPPDATA").context("Cannot locate LocalAppData.")?)
            .join(r"Microsoft\WindowsApps\winget.exe"),
    )
}
fn definition(dir: &Path, stem: &str) -> Option<PathBuf> {
    ["cld", "cvd"]
        .into_iter()
        .map(|ext| dir.join(format!("{stem}.{ext}")))
        .find(|p| p.is_file())
}
fn db() -> Result<(PathBuf, bool)> {
    let system = installed()?.join("database");
    if definition(&system, "main").is_some() || definition(&system, "daily").is_some() {
        return Ok((system, true));
    }
    Ok((store::root()?.join("clamav").join("database"), false))
}
fn ready(dir: &Path) -> bool {
    definition(dir, "main").is_some() && definition(dir, "daily").is_some()
}
fn executable(path: &Path) -> bool {
    // The WinGet app execution alias may be a reparse point.
    path.is_file()
        || (winget().ok().as_deref() == Some(path) && std::fs::symlink_metadata(path).is_ok())
}
fn program(path: &Path) -> Result<Command> {
    ensure!(executable(path), "{} is unavailable.", path.display());
    let mut cmd = Command::new(path);
    cmd.current_dir(path.parent().context("Invalid program path.")?)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .creation_flags(NO_WINDOW)
        .kill_on_drop(true);
    Ok(cmd)
}
// ClamAV's Windows binaries may default to C:\ClamAV even in the MSI install.
// Keep the CVD verifier rooted in the package's own certificate directory.
fn certs(dir: &Path) -> Option<PathBuf> {
    let path = dir.join("certs");
    path.join("clamav.crt").is_file().then_some(path)
}
fn clam_program(path: &Path) -> Result<Command> {
    let mut cmd = program(path)?;
    if let Some(path) = path.parent().and_then(certs) {
        cmd.arg(format!("--cvdcertsdir={}", path.display()));
    }
    Ok(cmd)
}
pub async fn status() -> Result<Value> {
    #[cfg(feature = "fixture")]
    {
        let phase = SIMULATED.load(Ordering::Acquire);
        if phase > 0 {
            return Ok(
                json!({"installed":phase>=2,"fresh":phase>=2,"ready":phase>=3,"winget":true,"database":"MoonTerm test database","system":false,"version":if phase>=2{"ClamAV · simulated setup"}else{""},"url":DOWNLOADS,"path":"ClamAV test installation"}),
            );
        }
    }
    let dir = installed()?;
    let engine = dir.join("clamscan.exe");
    let (folder, system) = db()?;
    let date = definition(&folder, "daily").and_then(|p| {
        p.metadata()
            .ok()?
            .modified()
            .ok()?
            .duration_since(UNIX_EPOCH)
            .ok()
            .map(|d| d.as_millis() as u64)
    });
    let mut version = String::new();
    if engine.is_file() {
        let mut cmd = clam_program(&engine)?;
        cmd.arg("--version");
        if ready(&folder) {
            cmd.arg(format!("--database={}", folder.display()));
        }
        if let Ok(Ok(r)) = tokio::time::timeout(Duration::from_secs(8), cmd.output()).await {
            if r.status.success() {
                version = String::from_utf8_lossy(&r.stdout)
                    .lines()
                    .next()
                    .unwrap_or("")
                    .trim()
                    .chars()
                    .take(180)
                    .collect()
            }
        }
    }
    Ok(
        json!({"installed":engine.is_file(),"path":engine,"version":version,"certs":certs(&dir),"fresh":dir.join("freshclam.exe").is_file(),"winget":executable(&winget()?),"database":folder,"system":system,"ready":ready(&folder),"modified":date,"url":DOWNLOADS}),
    )
}
struct RemoveTemp(PathBuf);
impl Drop for RemoveTemp {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}
fn check(stop: &AtomicBool) -> Result<()> {
    ensure!(!stop.load(Ordering::Acquire), "Canceled.");
    Ok(())
}
async fn output(mut pipe: impl AsyncRead + Unpin) -> std::io::Result<String> {
    // Keep initial findings and the summary while draining output to avoid stalling the child.
    let mut bytes = Vec::new();
    let mut buf = [0; 8192];
    let mut cut = false;
    loop {
        let n = pipe.read(&mut buf).await?;
        if n == 0 {
            break;
        }
        bytes.extend_from_slice(&buf[..n]);
        if bytes.len() > 65536 {
            cut = true;
            let last = bytes.len() - 16384;
            bytes.drain(32768..last);
        }
    }
    if cut {
        bytes.splice(32768..32768, b"\n[Report abbreviated]\n".iter().copied());
    }
    Ok(String::from_utf8_lossy(&bytes).trim().to_string())
}
async fn run(mut cmd: Command, stop: &AtomicBool, minutes: u64) -> Result<(i32, String)> {
    check(stop)?;
    let mut child = cmd
        .spawn()
        .context("Cannot start the selected Windows tool")?;
    let out = tokio::spawn(output(child.stdout.take().unwrap()));
    let err = tokio::spawn(output(child.stderr.take().unwrap()));
    let start = Instant::now();
    let status = loop {
        if let Some(status) = child.try_wait()? {
            break status;
        }
        if stop.load(Ordering::Acquire) || start.elapsed() > Duration::from_secs(minutes * 60) {
            let _ = child.kill().await;
            check(stop)?;
            bail!("Timed out after {minutes} minutes. No complete result is available.")
        }
        tokio::time::sleep(Duration::from_millis(170)).await
    };
    let text = format!("{}\n{}", out.await??, err.await??);
    Ok((status.code().unwrap_or(-1), text.trim().to_string()))
}
async fn reserve(stop: &AtomicBool) -> Result<tokio::sync::SemaphorePermit<'static>> {
    loop {
        check(stop)?;
        if let Ok(p) = tokio::time::timeout(Duration::from_millis(230), ENGINE.acquire()).await {
            return Ok(p?);
        }
    }
}
pub async fn setup(task: &str, confirmed: bool) -> Result<Value> {
    ensure!(confirmed, "Review the setup request first.");
    #[cfg(feature = "fixture")]
    {
        if SIMULATED.load(Ordering::Acquire) > 0 {
            SIMULATED.store(if task == "install" { 2 } else { 3 }, Ordering::Release);
        }
        return Ok(json!({"task":task,"args":INSTALL,"simulated":true}));
    }
    #[cfg(not(feature = "fixture"))]
    {
        let _permit = ENGINE
            .try_acquire()
            .context("Wait for the current scan or update to finish.")?;
        let stop = AtomicBool::new(false);
        if task == "install" {
            ensure!(
                !installed()?.join("clamscan.exe").is_file(),
                "ClamAV is already installed."
            );
            let mut cmd = program(&winget()?)
                .context("WinGet is unavailable. Use the official Windows installer.")?;
            cmd.args(INSTALL);
            let (code, log) = run(cmd, &stop, 45).await?;
            ensure!(code==0&&installed()?.join("clamscan.exe").is_file(),"Setup did not complete in Program Files. Check the Windows installer or use the official download.\n{log}");
            return Ok(json!({"detail":log}));
        }
        ensure!(task == "update", "Unknown ClamAV action.");
        let (folder, _) = db()?;
        update_signatures(&folder, &store::folder("Temp")?, &stop).await
    }
}
#[cfg(not(feature = "fixture"))]
async fn update_signatures(folder: &Path, workspace: &Path, stop: &AtomicBool) -> Result<Value> {
    fs::create_dir_all(folder)
        .await
        .context("Cannot create the signature folder. Check the ClamAV installation.")?;
    let conf = workspace.join(format!("freshclam-{}.conf", Uuid::new_v4()));
    let mut file = fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(&conf)
        .await?;
    let _cleanup = RemoveTemp(conf.clone());
    file.write_all(b"DatabaseMirror database.clamav.net\nTestDatabases yes\n")
        .await?;
    file.flush().await?;
    drop(file);
    let mut cmd = clam_program(&installed()?.join("freshclam.exe"))?;
    cmd.arg(format!("--config-file={}", conf.display()))
        .arg(format!("--datadir={}", folder.display()))
        .arg("--stdout");
    let (code, log) = run(cmd, stop, 30).await?;
    if code != 0 || !ready(folder) {
        let reason = log.to_ascii_lowercase();
        let suggestion = if reason.contains("invalid certs directory")
            || reason.contains("code-signature verifier")
        {
            "ClamAV could not load its signing certificates. Repair the ClamAV installation and check the certs folder next to freshclam.exe."
        } else if reason.contains("access is denied")
            || reason.contains("permission denied")
            || reason.contains("not writable")
            || reason.contains("can't create")
        {
            "FreshClam cannot write to this database. Use your administrator-managed ClamAV updater."
        } else if reason.contains("cool-down")
            || reason.contains("429")
            || reason.contains("rate limit")
        {
            "The ClamAV mirror is limiting downloads. Wait until the time in the report before trying again."
        } else {
            "FreshClam could not finish. Check the report below."
        };
        bail!("{suggestion}\n{log}")
    }
    Ok(json!({"detail":log}))
}
fn classify(code: i32, text: &str) -> &'static str {
    let count = |name: &str| {
        text.lines()
            .rev()
            .find_map(|line| line.strip_prefix(name)?.trim().parse::<u64>().ok())
    };
    let lower = text.to_ascii_lowercase();
    if code == 1 || count("Infected files:").is_some_and(|v| v > 0) {
        if lower.contains("heuristics.limits.exceeded") || lower.contains("heuristics.encrypted") {
            return "incomplete";
        }
        return "detected";
    }
    if code != 0
        || count("Scanned files:").unwrap_or(0) == 0
        || count("Infected files:") != Some(0)
        || count("Total errors:").unwrap_or(0) > 0
        || lower.contains("error:")
        || lower.contains("warning:")
        || lower.contains("skipped")
        || lower.contains("access denied")
    {
        return "incomplete";
    }
    "clear"
}
fn stage(app: &AppHandle, id: &str, message: &str) {
    let _ = app.emit("moon", json!({"kind":"avStage","job":id,"message":message}));
}
async fn scan(app: &AppHandle, id: &str, path: &Path, stop: &AtomicBool) -> Result<Value> {
    let (dir, _) = db()?;
    ensure!(
        ready(&dir),
        "No complete signature database. Open ClamAV and get signatures first."
    );
    let meta = fs::symlink_metadata(path).await?;
    ensure!(
        meta.is_file() || meta.is_dir(),
        "Select a regular file or directory."
    );
    ensure!(
        !meta.is_file() || meta.len() <= MAX,
        "Single-file scans are limited to 256 MiB. This file was not scanned."
    );
    stage(app, id, "Waiting for ClamAV");
    let _permit = reserve(stop).await?;
    check(stop)?;
    stage(app, id, "Scanning with ClamAV");
    let mut cmd = clam_program(&installed()?.join("clamscan.exe"))
        .context("Open ClamAV to install the Windows scanner first.")?;
    cmd.args([
        "--stdout",
        "--infected",
        "--alert-encrypted=yes",
        "--alert-exceeds-max=yes",
        "--follow-dir-symlinks=0",
        "--follow-file-symlinks=0",
        "--max-filesize=256M",
        "--max-scansize=512M",
        "--fail-if-cvd-older-than=7",
    ]);
    cmd.arg(format!("--database={}", dir.display()));
    if meta.is_dir() {
        cmd.arg("--recursive=yes");
    }
    cmd.arg(path);
    let start = Instant::now();
    let (code, text) = run(cmd, stop, if meta.is_dir() { 120 } else { 10 }).await?;
    check(stop)?;
    Ok(
        json!({"state":classify(code,&text),"code":code,"detail":text,"seconds":start.elapsed().as_secs()}),
    )
}

fn local_file(path: &Path) -> Result<fs::File> {
    use std::os::windows::fs::OpenOptionsExt;
    // Keep the same bytes available to the scanner and uploader. Refuse concurrent edits.
    let file = std::fs::OpenOptions::new()
        .read(true)
        .share_mode(1)
        .open(path)?;
    ensure!(file.metadata()?.is_file(), "Choose a regular file.");
    Ok(fs::File::from_std(file))
}
pub fn locked(path: &Path) -> Result<fs::File> {
    local_file(path)
}
async fn digest(
    reader: &mut (impl AsyncRead + Unpin),
    total: u64,
    stop: &AtomicBool,
    mut copy: Option<&mut fs::File>,
) -> Result<String> {
    let mut buf = vec![0; 128 * 1024];
    let mut sum = Sha256::new();
    let mut bytes = 0;
    loop {
        check(stop)?;
        let n = reader.read(&mut buf).await?;
        if n == 0 {
            break;
        }
        bytes += n as u64;
        ensure!(bytes <= total, "Source size changed. Try again.");
        sum.update(&buf[..n]);
        if let Some(out) = copy.as_mut() {
            out.write_all(&buf[..n]).await?;
        }
    }
    ensure!(bytes == total, "Source size changed. Try again.");
    Ok(format!("{:x}", sum.finalize()))
}
pub async fn inspect(
    app: &AppHandle,
    m: &Value,
    link: Option<&Link>,
    stop: &AtomicBool,
) -> Result<Value> {
    let id = s(m, "job");
    let hash_only = s(m, "op") == "checksum";
    let path = s(m, "path");
    stage(
        app,
        id,
        if hash_only {
            "Calculating SHA-256"
        } else {
            "Preparing file"
        },
    );
    if let Some(link) = link {
        ensure!(
            path.starts_with('/') && !path.contains('\0'),
            "Select an SFTP file."
        );
        let client = link.files.get().context("SFTP disconnected.")?;
        let info = client.symlink_metadata(path).await?;
        ensure!(
            info.is_regular(),
            "Select a regular file. Remote links and devices are excluded."
        );
        let size = info.size.context("The server did not report a size.")?;
        ensure!(
            hash_only || size <= MAX,
            "Remote scans are limited to 256 MiB."
        );
        let mut input = client.open(path).await?;
        if hash_only {
            let sha = digest(&mut input, size, stop, None).await?;
            input.close().await?;
            return Ok(json!({"state":"hash","sha256":sha,"size":size}));
        }
        stage(app, id, "Reading over SFTP");
        let tmp = store::folder("Temp")?.join(format!("scan-{}.part", Uuid::new_v4()));
        let mut out = fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&tmp)
            .await?;
        let cleanup = RemoveTemp(tmp.clone());
        let sha = digest(&mut input, size, stop, Some(&mut out)).await?;
        input.close().await?;
        out.flush().await?;
        drop(out);
        let file = local_file(&tmp)?;
        let mut report = scan(app, id, &tmp, stop).await?;
        drop(file);
        report["sha256"] = json!(sha);
        report["size"] = json!(size);
        report["detail"] =
            json!(s(&report, "detail").replace(&tmp.to_string_lossy().to_string(), path));
        drop(cleanup);
        Ok(report)
    } else {
        ensure!(
            !path.contains(['*', '?', '\0']),
            "Enter a file or folder path without wildcards."
        );
        let name = files::local(path)?;
        let attr = fs::symlink_metadata(&name).await?;
        use std::os::windows::fs::MetadataExt;
        ensure!(
            attr.file_attributes() & 0x400 == 0,
            "Choose the original item. Reparse points are excluded."
        );
        if attr.is_dir() {
            ensure!(!hash_only, "Choose one file for a checksum.");
            ensure!(m["folder"] == true, "Confirm a folder scan first.");
            return scan(app, id, &name, stop).await;
        }
        let mut file = local_file(&name)?;
        let size = file.metadata().await?.len();
        ensure!(
            hash_only || size <= MAX,
            "Single-file scans are limited to 256 MiB."
        );
        let hash = digest(&mut file, size, stop, None).await?;
        let mut report = if hash_only {
            json!({"state":"hash"})
        } else {
            scan(app, id, &name, stop).await?
        };
        report["sha256"] = json!(hash);
        report["size"] = json!(size);
        Ok(report)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn incomplete_reports_cannot_pass() {
        let ok = "Scanned files: 1\nInfected files: 0\n";
        assert_eq!(classify(0, ok), "clear");
        for text in [
            "",
            "Scanned files: 0\nInfected files: 0\n",
            "Scanned files: 1\nInfected files: 0\nTotal errors: 1\n",
            "WARNING: skipped\nScanned files: 1\nInfected files: 0\n",
        ] {
            assert_eq!(classify(0, text), "incomplete");
        }
        assert_eq!(classify(1, "example signature FOUND"), "detected");
        assert_eq!(classify(1, "Heuristics.Encrypted.Zip FOUND"), "incomplete");
        assert_eq!(classify(2, ok), "incomplete");
    }
    #[cfg(not(feature = "fixture"))]
    #[tokio::test]
    #[ignore = "real FreshClam against a disposable copy of official definitions"]
    async fn update_in_isolation() {
        let install = installed().unwrap();
        let certs = certs(&install).expect("installed ClamAV certificate");
        let cmd = clam_program(&install.join("freshclam.exe")).unwrap();
        let flag = format!("--cvdcertsdir={}", certs.display());
        assert!(cmd
            .as_std()
            .get_args()
            .any(|arg| arg == std::ffi::OsStr::new(&flag)));
        let source = install.join("database");
        assert!(ready(&source));
        let temp = std::env::temp_dir().join(format!("MoonTerm ClamAV test {}", Uuid::new_v4()));
        std::fs::create_dir(&temp).unwrap();
        let db = temp.join("database");
        std::fs::create_dir(&db).unwrap();
        for file in std::fs::read_dir(source).unwrap().flatten() {
            let name = file.file_name().to_string_lossy().into_owned();
            if name == "freshclam.dat"
                || ["main", "daily", "bytecode"].iter().any(|stem| {
                    name == format!("{stem}.cvd")
                        || name == format!("{stem}.cld")
                        || (name.starts_with(&format!("{stem}-")) && name.ends_with(".cvd.sign"))
                })
            {
                std::fs::copy(file.path(), db.join(name)).unwrap();
            }
        }
        let result = update_signatures(&db, &temp, &AtomicBool::new(false)).await;
        let complete = ready(&db);
        std::fs::remove_dir_all(&temp).unwrap();
        let response = result.unwrap();
        assert!(complete);
        println!("{}", response["detail"].as_str().unwrap_or(""));
    }
    #[test]
    fn fixed_package_only() {
        assert!(INSTALL.windows(2).any(|p| p == ["--id", "Cisco.ClamAV"]));
        for arg in ["--exact", "--interactive", "--no-upgrade"] {
            assert!(INSTALL.contains(&arg))
        }
    }
}

pub async fn guard(app: &AppHandle, job: &str, path: &Path, stop: &AtomicBool) -> Result<()> {
    let report = scan(app, job, path, stop).await?;
    let _ = app.emit("moon", json!({"kind":"avReport","job":job,"report":report}));
    match s(&report, "state") {
        "clear" => Ok(()),
        "detected" => {
            bail!("ClamAV reported a detection. Transfer stopped. The source was left in place.")
        }
        _ => bail!(
            "ClamAV did not complete a clear scan. Transfer stopped. See ClamAV for the report."
        ),
    }
}

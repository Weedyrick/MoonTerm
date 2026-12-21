use crate::{s, ssh::Link};
use anyhow::{bail, ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use russh_sftp::{
    client::SftpSession as Sftp,
    protocol::{FileAttributes as Attr, OpenFlags as Flags},
};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    path::PathBuf,
    sync::atomic::{AtomicBool, Ordering},
    time::{Instant, UNIX_EPOCH},
};
use tauri::{AppHandle, Emitter};
use tokio::{
    fs,
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt},
};
use uuid::Uuid;

const MAX: u64 = 4 * 1024 * 1024;
fn hash(b: &[u8]) -> String {
    format!("{:x}", Sha256::digest(b))
}
fn mode(a: &Attr) -> String {
    format!("{:04o}", a.permissions.unwrap_or(0) & 0o7777)
}
fn attrs(bits: u32) -> Attr {
    let mut a = Attr::empty();
    a.permissions = Some(bits);
    a
}
fn join(dir: &str, name: &str) -> Result<String> {
    ensure!(
        !name.is_empty()
            && name != "."
            && name != ".."
            && !name.contains('/')
            && !name.chars().any(char::is_control),
        "Invalid file name."
    );
    Ok(format!("{}/{}", dir.trim_end_matches('/'), name))
}
pub fn local(path: &str) -> Result<PathBuf> {
    let p = PathBuf::from(path);
    ensure!(
        p.is_absolute() && path.as_bytes().get(1) == Some(&b':') && !path[2..].contains(':'),
        "Choose an absolute local drive path."
    );
    Ok(p)
}
pub async fn list_local(m: &Value) -> Result<Value> {
    let mut path = s(m, "path").to_string();
    if path.is_empty() {
        #[cfg(feature = "fixture")]
        {
            path = std::env::var("MOON_TEST")?;
        }
        #[cfg(not(feature = "fixture"))]
        {
            path = crate::store::folder("Downloads")?.to_string_lossy().into_owned();
        }
    }
    let folder = local(&path)?;
    let mut read = fs::read_dir(&folder).await?;
    let mut entries = vec![];
    while let Some(f) = read.next_entry().await? {
        let Ok(a) = f.metadata().await else { continue };
        if !a.is_dir() && !a.is_file() {
            continue;
        }
        let Ok(name) = f.file_name().into_string() else {
            continue;
        };
        let modified = a
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|v| v.as_millis() as u64);
        entries.push(json!({"name":name,"type":if a.is_dir(){"dir"}else{"file"},"size":a.len(),"modified":modified,"path":f.path()}));
        ensure!(entries.len() <= 50000, "Folder exceeds 50,000 entries.");
    }
    Ok(json!({"path":folder,"parent":folder.parent(),"entries":entries}))
}
async fn inspect(c: &Sftp, p: &str, dir: bool) -> Result<Attr> {
    let a = c.symlink_metadata(p).await?;
    ensure!(
        a.is_regular() || dir && a.is_dir(),
        "Select a regular file or directory. Links and devices are read-only."
    );
    Ok(a)
}
async fn read(c: &Sftp, path: &str, limit: u64) -> Result<Vec<u8>> {
    let a = inspect(c, path, false).await?;
    ensure!(
        a.size.unwrap_or(0) <= limit,
        "File too large. Download it to view locally."
    );
    let mut file = c.open(path).await?;
    let mut data = Vec::new();
    (&mut file).take(limit + 1).read_to_end(&mut data).await?;
    file.close().await?;
    ensure!(
        data.len() as u64 <= limit,
        "File exceeds the preview limit."
    );
    Ok(data)
}
async fn preview(c: &Sftp, path: &str) -> Result<Value> {
    let a = inspect(c, path, false).await?;
    let b = read(c, path, 3 * MAX).await?;
    let size = b.len();
    let mime = if b.starts_with(b"\x89PNG\r\n\x1a\n") {
        "png"
    } else if b.starts_with(b"\xff\xd8\xff") {
        "jpeg"
    } else if b.starts_with(b"GIF8") {
        "gif"
    } else if b.starts_with(b"RIFF") && b.get(8..12) == Some(b"WEBP") {
        "webp"
    } else {
        ""
    };
    if !mime.is_empty() {
        return Ok(
            json!({"type":"image","content":format!("data:image/{mime};base64,{}",STANDARD.encode(b)),"size":size}),
        );
    }
    if !b.contains(&0) {
        if let Ok(mut text) = std::str::from_utf8(&b) {
            ensure!(
                size <= MAX as usize,
                "Text files over 4 MiB require a download."
            );
            let bom = text.starts_with('\u{feff}');
            if bom {
                text = &text[3..]
            }
            let clean = text.replace("\r\n", "");
            let eol = if clean.contains('\r') || clean.contains('\n') && text.contains("\r\n") {
                "mixed"
            } else if text.contains("\r\n") {
                "CRLF"
            } else {
                "LF"
            };
            return Ok(
                json!({"type":"text","content":text,"size":size,"mode":mode(&a),"rev":hash(&b),"bom":bom,"eol":eol}),
            );
        }
    }
    let mut hex = String::new();
    for (i, line) in b.chunks(16).take(256).enumerate() {
        let bytes = line
            .iter()
            .map(|x| format!("{x:02X}"))
            .collect::<Vec<_>>()
            .join(" ");
        let text = line
            .iter()
            .map(|x| {
                if (32..=126).contains(x) {
                    *x as char
                } else {
                    '.'
                }
            })
            .collect::<String>();
        hex += &format!("{:08X}  {bytes:48}  {text}\n", i * 16);
    }
    Ok(json!({"type":"binary","content":hex,"size":size}))
}
async fn create(c: &Sftp, path: &str) -> Result<russh_sftp::client::fs::File> {
    let f = c
        .open_with_flags_and_attributes(
            path,
            Flags::CREATE | Flags::WRITE | Flags::EXCLUDE,
            attrs(0o600),
        )
        .await?;
    if let Err(e) = set_mode(c, path, 0o600).await {
        drop(f);
        let _ = c.remove_file(path).await;
        return Err(e.context("Server cannot create private files."));
    }
    Ok(f)
}
async fn set_mode(c: &Sftp, path: &str, bits: u32) -> Result<()> {
    c.set_metadata(path, attrs(bits)).await?;
    ensure!(
        c.symlink_metadata(path).await?.permissions.unwrap_or(0) & 0o7777 == bits,
        "Server did not apply these permissions."
    );
    Ok(())
}
async fn save(c: &Sftp, p: &str, m: &Value) -> Result<Value> {
    let mut b = Vec::new();
    if m["bom"] == true {
        b.extend(b"\xef\xbb\xbf")
    }
    b.extend(s(m, "content").as_bytes());
    ensure!(b.len() <= MAX as usize, "Text exceeds 4 MiB.");
    let orig = inspect(c, p, false).await?;
    let bits = orig.permissions.context("Unknown mode")? & 0o7777;
    ensure!(bits <= 0o777, "Files with special mode bits are read-only.");
    let tmp = join(
        p.rsplit_once('/').unwrap().0,
        &format!(".moonterm-{}.tmp", Uuid::new_v4()),
    )?;
    let mut f = create(c, &tmp).await?;
    let result = async {
        f.write_all(&b).await?;
        f.flush().await?;
        f.close().await?;
        let new = inspect(c, &tmp, false).await?;
        ensure!(
            new.uid == orig.uid && new.gid == orig.gid,
            "Replacement would change owner or group."
        );
        ensure!(
            read(c, &tmp, MAX).await? == b,
            "Staged file verification failed."
        );
        set_mode(c, &tmp, bits).await?;
        let current = inspect(c, p, false).await?;
        ensure!(
            orig.uid == current.uid
                && orig.gid == current.gid
                && orig.permissions == current.permissions
                && hash(&read(c, p, MAX).await?) == s(m, "rev"),
            "File changed on server. Copy your edits and reopen it before saving."
        );
        ensure!(
            c.posix_rename(tmp.as_str(), p).await?,
            "This server does not support atomic POSIX rename. Original unchanged."
        );
        Ok(json!(hash(&b)))
    }
    .await;
    if result.is_err() {
        let _ = c.remove_file(tmp).await;
    }
    result
}
pub async fn action(link: &Link, op: &str, m: &Value) -> Result<Value> {
    let c = &link.files.get().context("SFTP isn't connected.")?;
    let p = s(m, "path");
    ensure!(
        p.starts_with('/') && !p.chars().any(char::is_control),
        "Use an absolute SFTP path."
    );
    if op == "list" {
        let path = c.canonicalize(p).await?.to_str()?.to_string();
        let mut entries = vec![];
        for f in c.read_dir(path.as_str()).await? {
            let name = f.file_name();
            let Ok(name) = name.to_str() else { continue };
            if name.contains('/') || name.chars().any(char::is_control) {
                continue;
            }
            let a = f.metadata();
            let kind = if a.is_symlink() {
                "link"
            } else if a.is_dir() {
                "dir"
            } else if a.is_regular() {
                "file"
            } else {
                "special"
            };
            entries.push(json!({"name":name,"type":kind,"size":a.size.unwrap_or(0),"mode":mode(&a),"uid":a.uid,"gid":a.gid,"modified":a.mtime.unwrap_or(0) as u64*1000}));
            ensure!(entries.len() <= 50000, "Folder exceeds 50,000 entries.");
        }
        return Ok(json!({"path":path,"entries":entries}));
    }
    if op == "mkdir" || op == "create" {
        let path = join(p, s(m, "name"))?;
        if op == "mkdir" {
            c.create_dir(path.as_str()).await?
        } else {
            create(c, &path).await?.close().await?
        }
        return Ok(json!(path));
    }
    ensure!(
        !p.ends_with('/') && !p.split('/').any(|part| part == "." || part == ".."),
        "Select an item first."
    );
    match op {
        "read" => return preview(c, p).await,
        "write" => return save(c, p, m).await,
        "delete" => {
            if inspect(c, p, true).await?.is_dir() {
                c.remove_dir(p).await?
            } else {
                c.remove_file(p).await?
            }
        }
        "rename" => {
            inspect(c, p, true).await?;
            let next = join(p.rsplit_once('/').unwrap().0, s(m, "name"))?;
            ensure!(!c.try_exists(next.as_str()).await?, "Name already exists.");
            c.rename(p, next).await?
        }
        "chmod" => {
            let current = inspect(c, p, true).await?;
            let old = mode(&current);
            ensure!(
                current.permissions.is_some()
                    && s(m, "type") == if current.is_dir() { "dir" } else { "file" }
                    && m["uid"] == json!(current.uid)
                    && m["gid"] == json!(current.gid),
                "Item changed or permissions unavailable. Refresh the folder first."
            );
            let next = s(m, "mode");
            ensure!(
                s(m, "previous") == old
                    && next.len() == 4
                    && next.as_bytes()[0] == old.as_bytes()[0],
                "Refresh the folder before changing permissions."
            );
            set_mode(c, p, u32::from_str_radix(next, 8)?).await?
        }
        _ => bail!("Unknown request: {op}"),
    }
    Ok(Value::Null)
}

struct Progress<'a> {
    app: &'a AppHandle,
    job: &'a str,
    name: &'a str,
    total: u64,
    stop: &'a AtomicBool,
    link: &'a Link,
}
impl Progress<'_> {
    fn check(&self) -> Result<()> {
        ensure!(
            !self.stop.load(Ordering::Relaxed) && !self.link.closed.load(Ordering::SeqCst),
            "Canceled."
        );
        Ok(())
    }
    fn notify(&self, done: u64) {
        let _=self.app.emit("moon",json!({"kind":"progress","job":self.job,"name":self.name,"done":done,"total":self.total}));
    }
    async fn copy(
        &self,
        mut from: impl AsyncRead + Unpin,
        mut to: impl AsyncWrite + Unpin,
    ) -> Result<()> {
        let mut buf = vec![0; 128 * 1024];
        let mut done = 0;
        self.notify(0);
        let mut last = Instant::now();
        loop {
            self.check()?;
            let n = from.read(&mut buf).await?;
            if n == 0 {
                break;
            }
            done += n as u64;
            ensure!(done <= self.total, "Source grew during transfer.");
            to.write_all(&buf[..n]).await?;
            if last.elapsed().as_millis() > 150 {
                self.notify(done);
                last = Instant::now();
            }
        }
        ensure!(done == self.total, "Source changed during transfer.");
        to.flush().await?;
        self.notify(done);
        self.check()
    }
}
// MoveFileW fails if the destination appeared while we were downloading.
fn commit_download(from: &PathBuf, to: &PathBuf) -> Result<()> {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "kernel32")]
    extern "system" {
        fn MoveFileW(src: *const u16, dst: *const u16) -> i32;
    }
    let src: Vec<u16> = from.as_os_str().encode_wide().chain([0]).collect();
    let dst: Vec<u16> = to.as_os_str().encode_wide().chain([0]).collect();
    if unsafe { MoveFileW(src.as_ptr(), dst.as_ptr()) } == 0 {
        return Err(std::io::Error::last_os_error().into());
    }
    Ok(())
}
pub async fn transfer(
    link: &Link,
    m: &Value,
    up: bool,
    app: &AppHandle,
    stop: &AtomicBool,
) -> Result<Value> {
    let c = &link.files.get().context("SFTP disconnected.")?;
    let remote = s(m, "path");
    ensure!(remote.starts_with('/'), "Select a remote folder.");
    let file = local(s(m, "local"))?;
    let name = file
        .file_name()
        .and_then(|x| x.to_str())
        .context("Select a file.")?;
    let job = s(m, "job");
    if up {
        let target = join(remote, name)?;
        ensure!(
            !c.try_exists(target.as_str()).await?,
            "A remote file with this name already exists. Rename it first."
        );
        let input = if m["scan"] == true {
            let handle = crate::av::locked(&file)?;
            crate::av::guard(app, job, &file, stop).await?;
            ensure!(!link.closed.load(Ordering::SeqCst), "Disconnected.");
            handle
        } else {
            fs::File::open(&file).await?
        };
        let total = input.metadata().await?.len();
        let progress = Progress {
            app,
            job,
            name,
            total,
            stop,
            link,
        };
        let tmp = join(remote, &format!(".moonterm-{}.tmp", Uuid::new_v4()))?;
        let mut out = create(c, &tmp).await?;
        let result: Result<()> = async {
            progress.copy(input, &mut out).await?;
            out.close().await?;
            ensure!(
                c.metadata(tmp.as_str()).await?.size == Some(total),
                "Upload size mismatch."
            );
            progress.check()?;
            c.rename(tmp.as_str(), target).await?;
            Ok(())
        }
        .await;
        if result.is_err() {
            let _ = c.remove_file(tmp).await;
        }
        result?;
    } else {
        let actual = remote.rsplit('/').next().unwrap_or_default();
        let reserved = matches!(
            name.split('.')
                .next()
                .unwrap_or("")
                .trim_end_matches(' ')
                .to_ascii_uppercase()
                .as_str(),
            "CON"
                | "PRN"
                | "AUX"
                | "NUL"
                | "COM1"
                | "COM2"
                | "COM3"
                | "COM4"
                | "COM5"
                | "COM6"
                | "COM7"
                | "COM8"
                | "COM9"
                | "LPT1"
                | "LPT2"
                | "LPT3"
                | "LPT4"
                | "LPT5"
                | "LPT6"
                | "LPT7"
                | "LPT8"
                | "LPT9"
        );
        ensure!(
            actual == name
                && !name.contains(['\\', ':', '<', '>', '"', '|', '?', '*'])
                && !name.ends_with(['.', ' '])
                && !reserved,
            "Unsafe Windows filename. Rename it before downloading."
        );
        ensure!(
            !file.try_exists()?,
            "File exists locally. Choose another folder or rename it first."
        );
        let total = inspect(c, remote, false)
            .await?
            .size
            .context("Remote size unavailable")?;
        let progress = Progress {
            app,
            job,
            name,
            total,
            stop,
            link,
        };
        let input = c.open(remote).await?;
        let tmp = crate::store::folder("Temp")?.join(format!("download-{}.part", Uuid::new_v4()));
        let mut out = fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&tmp)
            .await?;
        let result: Result<()> = async {
            progress.copy(input, &mut out).await?;
            out.sync_all().await?;
            drop(out);
            progress.check()?;
            if m["scan"] == true {
                let lock = crate::av::locked(&tmp)?;
                crate::av::guard(app, job, &tmp, stop).await?;
                progress.check()?;
                drop(lock);
            }
            commit_download(&tmp, &file)?;
            Ok(())
        }
        .await;
        let _ = fs::remove_file(tmp).await;
        result?;
    }
    Ok(json!(true))
}

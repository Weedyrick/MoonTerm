//! Opt-in session migration. Only allowlisted connection metadata leaves this module.
//! Never open a referenced key, load a password store, run a config directive or connect.
use crate::{files, options::Options, s, ssh::Profile};
use anyhow::{bail, ensure, Context, Result};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};
use std::io::Read;
use std::sync::atomic::{AtomicBool, Ordering};
#[path = "portable.rs"]
mod portable;
fn check(flag: &AtomicBool) -> Result<()> {
    ensure!(!flag.load(Ordering::Acquire), "Scan stopped.");
    Ok(())
}
use std::path::{Path, PathBuf};
use uuid::Uuid;
const LIMIT: u64 = 8 * 1024 * 1024;
const MAX: usize = 1000;
type Fields = HashMap<String, String>;
const NAMES: &[&str] = &[
    "HostName",
    "UserName",
    "UserNameFromEnvironment",
    "PortNumber",
    "Protocol",
    "PublicKeyFile",
    "Compression",
    "PingInterval",
    "PingIntervalSecs",
    "TerminalType",
    "AddressFamily",
    "SerialLine",
    "SerialSpeed",
    "SerialDataBits",
    "SerialStopHalfbits",
    "SerialParity",
    "SerialFlowControl",
    "Folder",
    "ProxyMethod",
    "FSProtocol",
    "RemoteDirectory",
    "Tunnel",
];
const PUTTY: &str = r"Software\SimonTatham\PuTTY\Sessions";
const KITTY: &str = r"Software\9bis.com\KiTTY\Sessions";
const WINSCP: &str = r"Software\Martin Prikryl\WinSCP 2\Sessions";
#[derive(Default)]
struct Batch {
    rows: Vec<Value>,
    skipped: BTreeMap<&'static str, usize>,
    warnings: Vec<&'static str>,
}
fn text(v: &str, limit: usize) -> String {
    v.trim()
        .chars()
        .filter(|c| !c.is_control())
        .take(limit)
        .collect()
}
fn percent(s: &str) -> String {
    let input = s.as_bytes();
    let mut buf = Vec::new();
    let mut i = 0;
    while i < input.len() {
        if input[i] == b'%' && i + 2 < input.len() {
            if let Some(n) = std::str::from_utf8(&input[i + 1..i + 3])
                .ok()
                .and_then(|n| u8::from_str_radix(n, 16).ok())
            {
                buf.push(n);
                i += 3;
                continue;
            }
        }
        buf.push(input[i]);
        i += 1;
    }
    String::from_utf8(buf).unwrap_or_else(|_| s.to_owned())
}
pub fn valid_link(v: &str) -> bool {
    v.len() < 1024
        && v.as_bytes().first().is_some_and(u8::is_ascii_alphabetic)
        && files::local(v).is_ok()
        && !v.contains(['%', '*', '?', '<', '>', '"', '|'])
        && !v.chars().any(char::is_control)
        && !v.split(['\\', '/']).any(|s| s == "..")
        && !v.ends_with(['\\', '/'])
        && !v.contains("PRIVATE KEY")
}
fn normalize_link(v: &str) -> Option<String> {
    let path = v.trim().trim_matches('"').replace('/', "\\");
    let mut path = path.as_str();
    let mut resolved = String::new();
    for prefix in ["~\\", "%USERPROFILE%\\"] {
        if path
            .get(..prefix.len())
            .is_some_and(|s| s.eq_ignore_ascii_case(prefix))
        {
            #[cfg(not(feature = "fixture"))]
            let home = std::env::var("USERPROFILE").ok()?;
            #[cfg(feature = "fixture")]
            let home = std::env::var("MOON_TEST").ok()?;
            resolved.push_str(&home);
            resolved.push('\\');
            resolved.push_str(&path[prefix.len()..]);
            path = &resolved;
            break;
        }
    }
    valid_link(path).then(|| path.to_owned())
}
fn value<'a>(m: &'a Fields, k: &str) -> &'a str {
    m.get(k).map(|v| v.trim()).unwrap_or_default()
}
fn on(v: &str) -> bool {
    matches!(
        v.to_ascii_lowercase().as_str(),
        "-1" | "1" | "yes" | "true" | "on"
    )
}
fn take_field(m: &mut Fields, k: &str, v: &str) {
    if let Some(name) = NAMES
        .iter()
        .find(|name| name.eq_ignore_ascii_case(k.trim()))
    {
        if v.len() <= 2048 {
            m.insert(name.to_string(), v.trim().to_string());
        }
    }
}
impl Batch {
    fn skip(&mut self, why: &'static str) {
        *self.skipped.entry(why).or_default() += 1
    }
    fn warn(&mut self, why: &'static str) {
        if !self.warnings.contains(&why) {
            self.warnings.push(why)
        }
    }
    fn push(
        &mut self,
        source: &str,
        name: &str,
        group: &str,
        kind: &str,
        f: &Fields,
        mut opt: Options,
    ) {
        if self.rows.len() >= MAX {
            return self.warn("Preview limited to the first 1,000 sessions.");
        }
        let get = |k| value(f, k);
        let secure = matches!(kind, "ssh" | "sftp" | "terminal");
        let mut host = get(if kind == "serial" {
            "SerialLine"
        } else {
            "HostName"
        });
        let mut user = if secure { get("UserName") } else { "" };
        if matches!(
            user.to_ascii_lowercase().as_str(),
            "<default>" | "<none>" | "<username>"
        ) {
            user = "";
        }
        if secure {
            if let Some((u, h)) = host.rsplit_once('@') {
                if u.contains([':', '@', '/']) || u.is_empty() {
                    return self.skip("Invalid login address");
                }
                if user.is_empty() {
                    user = u
                }
                host = h
            }
        }
        let host = host.trim_start_matches('[').trim_end_matches(']');
        if host.is_empty() || name.eq_ignore_ascii_case("Default Settings") {
            return self.skip("Templates or missing hosts");
        }
        if !matches!(get("ProxyMethod"), "" | "0" | "none" | "None") || on(get("Tunnel")) {
            return self.skip("Unsupported proxy or gateway");
        }
        let port = if kind == "serial" {
            1
        } else if get("PortNumber").is_empty() {
            match kind {
                "tcp" | "telnet" => 23,
                "vnc" => 5900,
                "rdp" => 3389,
                _ => 22,
            }
        } else {
            get("PortNumber").parse().unwrap_or(0)
        };
        let mut notes: Vec<&str> = vec![];
        if kind == "serial" {
            let Some(baud) = get("SerialSpeed").parse().ok() else {
                return self.skip("Missing serial speed");
            };
            opt.baud = baud;
            opt.bits = if get("SerialDataBits").is_empty() {
                8
            } else {
                get("SerialDataBits").parse().unwrap_or(0)
            };
            opt.stops = match get("SerialStopHalfbits") {
                "" | "2" => 1,
                "4" => 2,
                _ => return self.skip("Unsupported stop bits"),
            };
            opt.parity = match get("SerialParity") {
                "" | "0" => "none",
                "1" => "odd",
                "2" => "even",
                _ => return self.skip("Unsupported serial parity"),
            }
            .into();
            opt.flow = match get("SerialFlowControl") {
                "" | "0" => "none",
                "1" => "software",
                "2" => "hardware",
                _ => return self.skip("Unsupported serial flow control"),
            }
            .into();
            opt.backspace = "bs".into();
        }
        if kind == "telnet" {
            opt.line_end = "crlf".into()
        }
        if let term @ ("xterm" | "xterm-256color" | "linux" | "vt100") = get("TerminalType") {
            opt.term = term.into()
        }
        if !get("Compression").is_empty() {
            opt.compression = on(get("Compression"))
        }
        if !get("PingInterval").is_empty() || !get("PingIntervalSecs").is_empty() {
            let minutes = get("PingInterval").parse::<u32>().unwrap_or(0);
            let seconds = get("PingIntervalSecs").parse::<u32>().unwrap_or(0);
            let interval = minutes.saturating_mul(60).saturating_add(seconds);
            if interval <= 3600 {
                opt.keep_alive = interval as u16
            } else {
                notes.push("Check keepalive")
            }
        }
        let folder = get("RemoteDirectory");
        if secure
            && folder.starts_with('/')
            && !folder.chars().any(char::is_control)
            && folder.len() <= 512
        {
            opt.directory = folder.to_string()
        }
        opt.group = text(group, 40);
        if opt.group.len() > 120 {
            opt.group = text(&opt.group, 30)
        }
        let mut key = String::new();
        let mut auth = "agent";
        let mut unresolved = false;
        if secure && !matches!(get("PublicKeyFile"), "" | "none" | "<none>") {
            if let Some(path) = normalize_link(get("PublicKeyFile")) {
                key = path;
                auth = "key";
                if key.to_ascii_lowercase().ends_with(".ppk") {
                    notes.push("PPK needs an OpenSSH copy")
                }
            } else {
                notes.push("Choose a local key or agent");
                unresolved = true
            }
        }
        // Only PuTTY / KiTTY sessions that explicitly request the local account
        // inherit it. A blank username alone never implies a Windows login.
        let local_user;
        if secure
            && user.is_empty()
            && matches!(source, "PuTTY" | "KiTTY")
            && on(get("UserNameFromEnvironment"))
        {
            #[cfg(any(test, feature = "fixture"))]
            {
                local_user = String::from("fixture_windows_user");
            }
            #[cfg(not(any(test, feature = "fixture")))]
            {
                local_user = std::env::var("USERNAME").unwrap_or_default();
            }
            user = local_user.trim();
            if !user.is_empty() {
                notes.push("Uses Windows username")
            }
        }
        if user.contains([':', '\n', '\r', '\t']) {
            return self.skip("Invalid login name");
        }
        let name = text(if name.trim().is_empty() { host } else { name }, 90);
        let mut p = Profile {
            id: Uuid::new_v4().to_string(),
            name,
            host: host.into(),
            user: user.to_string(),
            port,
            key,
            auth: auth.into(),
            transport: kind.into(),
            options: opt,
        };
        if p.name.len() > 300 {
            p.name = text(&p.name, 72)
        }
        if Profile::saved(&json!(&p)).is_err() {
            return self.skip("Invalid address, port or options");
        }
        let portable = if unresolved && source == "MobaXterm" {
            get("PublicKeyFile")
                .strip_prefix("_CurrentDrive_")
                .filter(|suffix| valid_link(&format!("C{suffix}")))
        } else {
            None
        };
        self.rows.push(json!({"source":source,"profile":p,"notes":notes,"unresolved":unresolved,"portable":portable}))
    }
    fn native(&mut self, source: &str, label: &str, f: &Fields) {
        let name = percent(label);
        let get = |k| value(f, k);
        let (group, session) = name
            .rsplit_once('/')
            .unwrap_or((get("Folder"), name.as_str()));
        let kind = if source == "WinSCP" {
            match get("FSProtocol") {
                "" | "1" | "2" => "sftp",
                _ => return self.skip("Non-SFTP WinSCP sites"),
            }
        } else {
            match get("Protocol").to_ascii_lowercase().as_str() {
                "" | "ssh" => "ssh",
                "serial" => "serial",
                "raw" => "tcp",
                "telnet" => "telnet",
                _ => return self.skip("Unsupported client protocol"),
            }
        };
        let mut options = Options::default();
        if source != "WinSCP" {
            options.family = match get("AddressFamily") {
                "1" => "ipv4",
                "2" => "ipv6",
                _ => "auto",
            }
            .into()
        }
        self.push(source, session, group, kind, f, options);
    }
    fn finish(self) -> Value {
        json!({"rows":self.rows,"skipped":self.skipped,"warnings":self.warnings})
    }
}

fn source_name(id: &str) -> Result<(&'static str, &'static str)> {
    match id {
        "putty" => Ok(("PuTTY", PUTTY)),
        "kitty" => Ok(("KiTTY", KITTY)),
        "winscp" => Ok(("WinSCP", WINSCP)),
        _ => bail!("Choose a supported session source."),
    }
}
#[cfg(not(any(feature = "fixture", test)))]
fn registry(id: &str, batch: &mut Batch, flag: &AtomicBool) -> Result<()> {
    use winreg::{
        enums::{HKEY_CURRENT_USER, KEY_READ},
        RegKey,
    };
    let (client, path) = source_name(id)?;
    let root = RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey_with_flags(path, KEY_READ)
        .context("No readable session list here. Choose an exported file instead.")?;
    for (i, key) in root.enum_keys().enumerate() {
        check(flag)?;
        if i >= MAX {
            batch.warn("Limited to 1,000 registry entries.");
            break;
        }
        let Ok(label) = key else {
            batch.skip("Unreadable session");
            continue;
        };
        let Ok(session) = root.open_subkey_with_flags(&label, KEY_READ) else {
            batch.skip("Unreadable session");
            continue;
        };
        let mut f = Fields::new();
        for &name in NAMES {
            if let Ok(v) = session
                .get_value::<String, _>(name)
                .or_else(|_| session.get_value::<u32, _>(name).map(|v| v.to_string()))
            {
                take_field(&mut f, name, &v)
            }
        }
        batch.native(client, &label, &f);
    }
    Ok(())
}

fn moba(batch: &mut Batch, name: &str, group: &str, line: &str) {
    let Some(data) = line.split('#').nth(2) else {
        return batch.skip("Unrecognized MobaXterm session");
    };
    let slots: Vec<_> = data.split('%').take(26).collect();
    let get = |i: usize| slots.get(i).copied().unwrap_or("").trim();
    if get(0) == "14" && !get(1).is_empty() {
        // Never execute a command or distro argument supplied by an export.
        let mut fields = Fields::new();
        take_field(&mut fields, "HostName", "wsl");
        let options = Options { shell: "wsl".into(), ..Options::default() };
        batch.warn("WSL shortcuts open your default WSL distribution. Startup commands are omitted.");
        return batch.push("MobaXterm", name, group, "local", &fields, options);
    }
    if get(0) != "0" || slots.len() < 3 {
        return batch.skip("Unsupported MobaXterm sessions");
    }
    if !get(8).is_empty() || !matches!(get(19), "" | "0") {
        return batch.skip("Unsupported proxy or gateway");
    }
    if !get(7).is_empty() {
        batch.warn("Login commands were omitted.")
    }
    let mut f = Fields::new();
    for (i, k) in [
        (1, "HostName"),
        (2, "PortNumber"),
        (3, "UserName"),
        (6, "Compression"),
        (14, "PublicKeyFile"),
    ] {
        take_field(&mut f, k, get(i))
    }
    batch.push(
        "MobaXterm",
        name,
        group,
        if get(25) == "0" { "terminal" } else { "ssh" },
        &f,
        Options::default(),
    )
}

fn session_section(header: &str) -> Option<(&'static str, &str, bool)> {
    let (prefix, label) = header.rsplit_once('\\')?;
    if prefix.eq_ignore_ascii_case("Sessions") {
        return Some(("WinSCP", label, false));
    }
    for id in ["putty", "kitty", "winscp"] {
        let (source, root) = source_name(id).ok()?;
        if prefix.eq_ignore_ascii_case(&format!(r"HKEY_CURRENT_USER\{root}")) {
            return Some((source, label, true));
        }
    }
    None
}

fn sections(batch: &mut Batch, data: &str, standalone: bool) {
    let mut folder = "";
    let mut bookmarks = standalone;
    let mut source = None;
    let mut f = Fields::new();
    for line in data.lines().chain(["[]"]).map(str::trim) {
        if let Some(header) = line.strip_prefix('[').and_then(|s| s.strip_suffix(']')) {
            if let Some((client, label, _)) = source.take() {
                batch.native(client, label, &f)
            }
            f.clear();
            folder = "";
            bookmarks = header.eq_ignore_ascii_case("Bookmarks")
                || header.to_ascii_lowercase().starts_with("bookmarks_");
            source = session_section(header);
            continue;
        }
        let Some((k, v)) = line.split_once('=') else {
            continue;
        };
        let (k, v) = (k.trim(), v.trim());
        if bookmarks {
            if k.eq_ignore_ascii_case("SubRep") {
                folder = v
            } else if v.contains('#') {
                moba(batch, k, folder, v)
            }
        } else if let Some((_, _, reg)) = source {
            let k = k.trim_matches('"');
            if !NAMES.iter().any(|n| n.eq_ignore_ascii_case(k)) {
                continue;
            }
            if reg {
                if let Some(dword) = v
                    .strip_prefix("dword:")
                    .and_then(|n| u32::from_str_radix(n, 16).ok())
                {
                    take_field(&mut f, k, &dword.to_string());
                } else if let Some(val) = v.strip_prefix('"').and_then(|v| v.strip_suffix('"')) {
                    take_field(&mut f, k, &val.replace(r"\\", r"\").replace("\\\"", "\""));
                } else if k.eq_ignore_ascii_case("ProxyMethod") || k.eq_ignore_ascii_case("Tunnel")
                {
                    f.insert("ProxyMethod".into(), "unknown".into());
                }
            } else {
                take_field(&mut f, k, &percent(v))
            }
        }
    }
}

fn kitty_file(batch: &mut Batch, data: &str, name: &str) {
    let mut f = Fields::new();
    for line in data.lines() {
        if let Some((key, val)) = line.trim().split_once('\\') {
            if NAMES.iter().any(|n| n.eq_ignore_ascii_case(key)) {
                take_field(&mut f, key, &percent(val.strip_suffix('\\').unwrap_or(val)));
            }
        }
    }
    batch.native("KiTTY", name, &f)
}

fn ssh_config(batch: &mut Batch, data: &str) {
    // Evaluate explicit aliases and the universal defaults in file order. Never
    // run ssh -G, Match exec, Include, substitution, or forwarding directives.
    let mut aliases: Vec<&str> = Vec::new();
    let mut blocks: Vec<(Vec<&str>, Fields)> = vec![(vec!["*"], Fields::new())];
    let mut conditional = false;
    let mut ambiguous_route = false;
    for line in data.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let Some((key, v)) = line.split_once([' ', '\t', '=']) else {
            continue;
        };
        let key = key.to_ascii_lowercase();
        let v = v.trim_start_matches([' ', '\t', '=']);
        let v = if let Some(q) = v.strip_prefix('"') {
            q.split('"').next().unwrap_or("")
        } else {
            v.split('#').next().unwrap_or("").trim()
        };
        if key == "include" {
            batch.warn(
                "Include files were not opened. Review any inherited settings before connecting.",
            );
            continue;
        }
        if key == "host" || key == "match" {
            conditional = key == "match";
            let mut patterns = Vec::new();
            if !conditional {
                for alias in v.split_whitespace() {
                    if alias.contains(['*', '?', '!']) && alias != "*" {
                        conditional = true
                    }
                    patterns.push(alias);
                }
            }
            if conditional {
                patterns.clear();
                batch.warn("Match and conditional wildcard sections were skipped.");
            }
            if blocks.len() > 4096 || aliases.len() + patterns.len() > 4096 {
                batch.skip("Too many SSH configuration sections");
                return;
            }
            for &alias in &patterns {
                if alias != "*" && !aliases.iter().any(|a| a.eq_ignore_ascii_case(alias)) {
                    aliases.push(alias)
                }
            }
            blocks.push((patterns, Fields::new()));
            continue;
        }
        let name = match key.as_str() {
            "hostname" => "HostName",
            "user" => "UserName",
            "port" => "PortNumber",
            "identityfile" => "PublicKeyFile",
            "compression" => "Compression",
            "serveraliveinterval" => "PingIntervalSecs",
            "addressfamily" => "AddressFamily",
            "connecttimeout" => "Timeout",
            "serveralivecountmax" => "Missed",
            "proxyjump" | "proxycommand" if !v.eq_ignore_ascii_case("none") => {
                if conditional {
                    ambiguous_route = true
                }
                "ProxyMethod"
            }
            "localcommand" | "remotecommand" => {
                batch.warn("Startup commands were omitted.");
                continue;
            }
            _ => continue,
        };
        let f = &mut blocks.last_mut().unwrap().1;
        if name == "PublicKeyFile" && f.contains_key(name) {
            batch.warn("Only the first identity path per SSH block is used.")
        }
        let v = if name == "ProxyMethod" {
            "unsupported"
        } else if v.len() > 2048 {
            "<unsupported>"
        } else {
            v
        };
        f.entry(name.into()).or_insert_with(|| v.to_string());
    }
    if ambiguous_route {
        return batch.skip("Conditional proxy routes need manual review");
    }
    for alias in aliases {
        if batch.rows.len() >= MAX {
            batch.warn("Preview limited to the first 1,000 sessions.");
            break;
        }
        let mut f = Fields::new();
        for (patterns, block) in &blocks {
            if patterns
                .iter()
                .any(|a| *a == "*" || a.eq_ignore_ascii_case(alias))
            {
                for (k, v) in block {
                    if !f.contains_key(k) {
                        f.insert(k.clone(), v.clone());
                    }
                }
            }
        }
        f.entry("HostName".into()).or_insert_with(|| alias.into());
        let mut opt = Options::default();
        opt.family = match value(&f, "AddressFamily") {
            "inet" => "ipv4",
            "inet6" => "ipv6",
            _ => "auto",
        }
        .into();
        if let Ok(v) = value(&f, "Timeout").parse() {
            opt.timeout = v
        }
        if let Ok(v) = value(&f, "Missed").parse() {
            opt.missed = v
        }
        batch.push("OpenSSH", alias, "", "ssh", &f, opt)
    }
}

fn decode(bytes: &[u8]) -> Result<String> {
    for (bom, le) in [([0xff, 0xfe], true), ([0xfe, 0xff], false)] {
        if let Some(data) = bytes.strip_prefix(&bom) {
            ensure!(data.len() % 2 == 0, "Incomplete UTF-16 file.");
            let codes = data
                .chunks_exact(2)
                .map(|p| {
                    if le {
                        u16::from_le_bytes([p[0], p[1]])
                    } else {
                        u16::from_be_bytes([p[0], p[1]])
                    }
                })
                .collect::<Vec<_>>();
            return String::from_utf16(&codes).context("Invalid UTF-16 session file.");
        }
    }
    if let Ok(s) = std::str::from_utf8(bytes) {
        return Ok(s.trim_start_matches('\u{feff}').into());
    }
    // Windows-1252 is used by older portable session files.
    const CP1252: &str = "€�‚ƒ„…†‡ˆ‰Š‹Œ�Ž��‘’“”•–—˜™š›œ�žŸ";
    let table: Vec<char> = CP1252.chars().collect();
    Ok(bytes
        .iter()
        .map(|&b| {
            if (128..160).contains(&b) {
                table[(b - 128) as usize]
            } else {
                char::from(b)
            }
        })
        .collect())
}
fn parse(batch: &mut Batch, bytes: &[u8], name: &str) -> Result<()> {
    let data = decode(bytes)?;
    ensure!(
        !data.contains('\0')
            && !data.contains("PRIVATE KEY-----")
            && !data.contains("PuTTY-User-Key-File-"),
        "Choose a text session export, not a key or binary file."
    );
    ensure!(
        data.lines().all(|l| l.len() <= 128 * 1024),
        "One entry is too large for a session export."
    );
    if data.lines().any(|l| l.trim().starts_with('[')) {
        sections(batch, &data, false)
    } else if data
        .lines()
        .any(|l| l.starts_with("HostName\\") || l.starts_with("SerialLine\\"))
    {
        kitty_file(batch, &data, name)
    } else if data.lines().any(|l| {
        l.split_once('=')
            .is_some_and(|(_, v)| v.trim_start().starts_with('#'))
    }) {
        sections(batch, &data, true)
    } else {
        ssh_config(batch, &data)
    }
    Ok(())
}
const CLIENTS: [(&str, &str); 5] = [
    ("moba", "MobaXterm"),
    ("putty", "PuTTY"),
    ("kitty", "KiTTY"),
    ("winscp", "WinSCP"),
    ("openssh", "OpenSSH"),
];
#[derive(Default)]
struct Locations {
    home: Option<PathBuf>,
    documents: Vec<PathBuf>,
    apps: Vec<PathBuf>,
    installs: Vec<PathBuf>,
}
impl Locations {
    fn current(_app: &tauri::AppHandle) -> Result<Self> {
        #[cfg(any(test, feature = "fixture"))]
        {
            let home = PathBuf::from(std::env::var("MOON_TEST")?).join("discovery");
            Ok(Self {
                documents: vec![home.join("Documents")],
                apps: vec![home.join("Roaming")],
                installs: vec![],
                home: Some(home),
            })
        }
        #[cfg(not(any(test, feature = "fixture")))]
        {
            use tauri::Manager;
            let get = |key: &str| std::env::var_os(key).map(PathBuf::from);
            let home = get("USERPROFILE");
            let mut documents = Vec::new();
            if let Ok(dir) = _app.path().document_dir() {
                documents.push(dir)
            }
            if let Some(h) = &home {
                documents.push(h.join("Documents"))
            }
            Ok(Self {
                home,
                documents,
                apps: ["APPDATA", "LOCALAPPDATA"]
                    .into_iter()
                    .filter_map(get)
                    .collect(),
                installs: ["ProgramFiles", "ProgramFiles(x86)"]
                    .into_iter()
                    .filter_map(get)
                    .collect(),
            })
        }
    }
    // Only known local application stores. No recursive search, connection or key lookup.
    fn files(&self, id: &str, expand: bool) -> Vec<PathBuf> {
        let mut paths = vec![];
        let mut folders = vec![];
        match id {
            "moba" => {
                for docs in &self.documents {
                    paths.push(docs.join(r"MobaXterm\MobaXterm.ini"));
                    paths.push(docs.join("MobaXterm.ini"));
                    folders.push(docs.join("MobaXterm"));
                }
                for root in &self.apps {
                    paths.push(root.join(r"MobaXterm\MobaXterm.ini"));
                }
                for root in &self.installs {
                    paths.push(root.join(r"Mobatek\MobaXterm\MobaXterm.ini"));
                }
            }
            "openssh" => {
                if let Some(h) = &self.home {
                    paths.push(h.join(r".ssh\config"));
                }
            }
            "winscp" => {
                for root in &self.apps {
                    paths.push(root.join("WinSCP.ini"));
                }
                for root in &self.installs {
                    paths.push(root.join(r"WinSCP\WinSCP.ini"));
                }
            }
            "kitty" => {
                for root in &self.apps {
                    folders.push(root.join(r"KiTTY\Sessions"));
                }
            }
            _ => {}
        }
        #[cfg(any(test, feature = "fixture"))]
        if source_name(id).is_ok() {
            if let Some(h) = &self.home {
                paths.push(h.join("Registry").join(format!("{id}.reg")));
            }
        }
        let mut seen = std::collections::HashSet::new();
        paths.retain(|p| seen.insert(p.to_string_lossy().to_lowercase()) && local_entry(p, false));
        for dir in folders {
            if !seen.insert(dir.to_string_lossy().to_lowercase()) || !local_entry(&dir, true) {
                continue;
            }
            // Presence checks only look for matching filenames. Session files are opened on selection.
            let Ok(entries) = std::fs::read_dir(dir) else {
                continue;
            };
            for entry in entries.flatten().take(MAX + 1) {
                let p = entry.path();
                if id == "moba"
                    && !matches!(
                        p.extension()
                            .and_then(|s| s.to_str())
                            .unwrap_or_default()
                            .to_ascii_lowercase()
                            .as_str(),
                        "moba" | "mxtsessions"
                    )
                {
                    continue;
                }
                if matches!(
                    entry.file_name().to_string_lossy().as_ref(),
                    "desktop.ini" | "Thumbs.db"
                ) {
                    continue;
                }
                if local_entry(&p, false) && seen.insert(p.to_string_lossy().to_lowercase()) {
                    paths.push(p);
                    if !expand || paths.len() > MAX {
                        break;
                    }
                }
            }
        }
        paths
    }
}
fn local_entry(path: &Path, folder: bool) -> bool {
    use std::os::windows::fs::MetadataExt;
    use windows_sys::Win32::Storage::FileSystem::{
        GetDriveTypeW, FILE_ATTRIBUTE_OFFLINE, FILE_ATTRIBUTE_REPARSE_POINT,
    };
    let Some(raw) = path.to_str() else {
        return false;
    };
    if !raw.as_bytes().first().is_some_and(u8::is_ascii_alphabetic)
        || files::local(raw).is_err()
        || path
            .components()
            .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return false;
    }
    let drive = [raw.as_bytes()[0] as u16, 58, 92, 0];
    // The pointer is a NUL-terminated drive root. Accept only fixed or removable storage.
    if !matches!(unsafe { GetDriveTypeW(drive.as_ptr()) }, 2 | 3) {
        return false;
    }
    for component in path.ancestors().collect::<Vec<_>>().into_iter().rev() {
        let Ok(m) = component.symlink_metadata() else {
            return false;
        };
        if m.file_attributes() & (FILE_ATTRIBUTE_REPARSE_POINT | FILE_ATTRIBUTE_OFFLINE) != 0 {
            return false;
        }
        if component == path {
            return if folder { m.is_dir() } else { m.is_file() };
        }
        if !m.is_dir() {
            return false;
        }
    }
    false
}
fn registry_available(_id: &str) -> bool {
    #[cfg(any(test, feature = "fixture"))]
    {
        false
    }
    #[cfg(not(any(test, feature = "fixture")))]
    {
        use winreg::{
            enums::{HKEY_CURRENT_USER, KEY_READ},
            RegKey,
        };
        let Ok((_, root)) = source_name(_id) else {
            return false;
        };
        RegKey::predef(HKEY_CURRENT_USER)
            .open_subkey_with_flags(root, KEY_READ)
            .and_then(|k| k.query_info())
            .is_ok_and(|info| info.sub_keys > 0)
    }
}
fn discover(loc: &Locations) -> Value {
    let mut result = json!({});
    for (id, _) in CLIENTS {
        result[id] = json!(registry_available(id) || !loc.files(id, false).is_empty())
    }
    result
}
fn automatic(id: &str, loc: &Locations, batch: &mut Batch, flag: &AtomicBool) -> Result<()> {
    let (_, label) = CLIENTS
        .iter()
        .find(|(k, _)| *k == id)
        .context("Choose a supported client.")?;
    #[cfg(not(any(test, feature = "fixture")))]
    if registry_available(id) && registry(id, batch, flag).is_err() {
        batch.warn("Could not read this client's saved sessions. Try an export.")
    }
    let mut remaining = 32 * 1024 * 1024u64;
    check(flag)?;
    for (index, path) in loc.files(id, true).into_iter().enumerate() {
        check(flag)?;
        if index >= MAX || batch.rows.len() >= MAX {
            batch.warn("Reached the limit of 1,000 entries. Browse individual exports for more.");
            break;
        }
        let Ok(meta) = path.symlink_metadata() else {
            batch.skip("Unreadable settings file");
            continue;
        };
        if meta.len() > LIMIT {
            batch.skip("File larger than 8 MiB");
            continue;
        }
        if meta.len() > remaining {
            batch.warn("Scan reached 32 MiB. Choose an individual export for more.");
            break;
        }
        remaining -= meta.len();
        let start = batch.rows.len();
        if read_file(batch, &path).is_err() {
            batch.skip("Unreadable or unsupported settings file");
            continue;
        }
        // An INI or export may hold more than one application's sections.
        let mut fresh = batch.rows.split_off(start);
        fresh.retain(|r| s(r, "source") == *label);
        batch.rows.append(&mut fresh);
    }
    Ok(())
}
pub fn request(app: &tauri::AppHandle, m: &Value, flag: &AtomicBool) -> Result<Value> {
    if s(m, "op") == "migrationDrives" {
        return Ok(portable::drives());
    }
    check(flag)?;
    let mut batch = Batch::default();
    let source = s(m, "source");
    if s(m, "op") == "migrationSources" {
        return Ok(discover(&Locations::current(app)?));
    }
    if source == "portable" {
        let stats = portable::scan(app, m, flag, &mut batch)?;
        let mut result = batch.finish();
        result["stats"] = stats;
        return Ok(result);
    }
    if source == "file" {
        let path = files::local(s(m, "path"))?;
        read_file(&mut batch, &path)?;
    } else {
        automatic(source, &Locations::current(app)?, &mut batch, flag)?;
    }
    check(flag)?;
    if source == "file" && batch.rows.is_empty() && batch.skipped.is_empty() {
        batch.warn("No supported sessions found. Try a different export.")
    }
    Ok(batch.finish())
}
fn read_file(batch: &mut Batch, path: &Path) -> Result<()> {
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .context("Choose a session file.")?;
    let lower = name.to_ascii_lowercase();
    ensure!(
        ![".ppk", ".pem", ".key", ".pfx", ".p12", ".cer", ".pub", ".der", ".kdbx"]
            .iter()
            .any(|ext| lower.ends_with(ext))
            && !matches!(
                lower.as_str(),
                "id_rsa"
                    | "id_ed25519"
                    | "id_ecdsa"
                    | "id_dsa"
                    | "id_ed25519_sk"
                    | "id_ecdsa_sk"
                    | "authorized_keys"
                    | "known_hosts"
            ),
        "Choose a session export or OpenSSH config, not a key file."
    );
    #[cfg(feature = "fixture")]
    ensure!(
        path.canonicalize()?
            .starts_with(std::fs::canonicalize(std::env::var("MOON_TEST")?)?),
        "Only fixture exports are allowed in tests."
    );
    use std::os::windows::fs::MetadataExt;
    let meta = path
        .symlink_metadata()
        .context("Cannot open this session export.")?;
    ensure!(
        meta.is_file() && meta.file_attributes() & 0x400 == 0 && meta.len() <= LIMIT,
        "Choose a regular local file up to 8 MiB."
    );
    let mut data = Vec::new();
    std::fs::File::open(&path)?
        .take(LIMIT + 1)
        .read_to_end(&mut data)?;
    ensure!(data.len() as u64 <= LIMIT, "File exceeds 8 MiB.");
    parse(batch, &data, name)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn parsed(data: &str) -> Value {
        let mut b = Batch::default();
        parse(&mut b, data.as_bytes(), "Lab%20kit").unwrap();
        let result = b.finish();
        assert!(!result.to_string().contains("DO_NOT_IMPORT"));
        result
    }
    #[test]
    fn discovery_checks_only_selected_application_stores() {
        let temp = std::env::temp_dir().join(format!("MoonTerm discovery {}", Uuid::new_v4()));
        let moba = temp.join("MobaXterm");
        std::fs::create_dir_all(&moba).unwrap();
        let saved =
            "[Bookmarks]\nWorkbench=#109#0%lab.example%22%user\n[Passwords]\nwork=DO_NOT_IMPORT\n";
        let roots = Locations {
            home: Some(temp.clone()),
            documents: vec![temp.clone(), temp.clone()],
            ..Default::default()
        };
        std::fs::write(moba.join("ignore.txt"), saved).unwrap();
        assert_eq!(discover(&roots)["moba"], false);
        std::fs::write(moba.join("MobaXterm.ini"), saved).unwrap();
        std::fs::write(
            moba.join("One.mxtsessions"),
            saved.replace("Workbench", "Other"),
        )
        .unwrap();
        assert_eq!(
            discover(&roots),
            json!({"moba":true,"putty":false,"kitty":false,"winscp":false,"openssh":false})
        );
        let mut batch = Batch::default();
        automatic("putty", &roots, &mut batch, &AtomicBool::new(false)).unwrap();
        assert!(batch.rows.is_empty());
        assert!(automatic("other", &roots, &mut batch, &AtomicBool::new(false)).is_err());
        automatic("moba", &roots, &mut batch, &AtomicBool::new(false)).unwrap();
        assert_eq!(batch.rows.len(), 2);
        assert!(!batch.finish().to_string().contains("DO_NOT_IMPORT"));
        assert!(!local_entry(
            Path::new(r"\\example.invalid\share\name"),
            false
        ));
        assert!(!local_entry(Path::new(r"C:\test\..\name"), false));
        std::fs::remove_dir_all(temp).unwrap();
    }
    #[test]
    fn bookmarks_only_omit_other_sections_and_commands() {
        let v=parsed("[Bookmarks_2]\nSubRep=Cloud\\VMs\nLab=#109#0%lab.test%2222%operator%%0%-1%DO_NOT_IMPORT%%%%0%0%0%D:\\\\demo.ppk%%-1%0%0%0%%1080%%0%0%1%#font\nJump=#109#0%lab%22%x%%%%%jump.test\n[Passwords]\nDO_NOT_IMPORT=#109#0%bad%22%bad\n");
        assert_eq!(v["rows"].as_array().unwrap().len(), 1);
        let p = &v["rows"][0]["profile"];
        assert_eq!(p["user"], "operator");
        assert_eq!(p["port"], 2222);
        assert_eq!(p["options"]["group"], r"Cloud\VMs");
        assert_eq!(p["auth"], "key");
        assert_eq!(p["options"]["compression"], true);
        assert_eq!(v["skipped"]["Unsupported proxy or gateway"], 1);
        assert_eq!(
            parsed("Missing=#109#0%lab%22%<default>%%0%0%%%%%0%0%0%_CurrentDrive_:\\a")["rows"][0]
                ["unresolved"],
            true
        );
    }
    #[test]
    fn inherited_or_inline_login_only_when_requested() {
        let v = parsed(
            r#"Windows Registry Editor Version 5.00
[HKEY_CURRENT_USER\Software\SimonTatham\PuTTY\Sessions\Win]
"HostName"="vm.example"
"UserNameFromEnvironment"=dword:00000001
[HKEY_CURRENT_USER\Software\SimonTatham\PuTTY\Sessions\Own]
"HostName"="operator@vm.example"
"UserNameFromEnvironment"=dword:00000001
[HKEY_CURRENT_USER\Software\SimonTatham\PuTTY\Sessions\Ask]
"HostName"="vm.example"
"#,
        );
        assert_eq!(v["rows"][0]["profile"]["user"], "fixture_windows_user");
        assert_eq!(v["rows"][1]["profile"]["user"], "operator");
        assert_eq!(v["rows"][2]["profile"]["user"], "");
        let m = parsed("[Bookmarks]\nBox=#109#0%operator@vm.example%49222%<default>\n");
        assert_eq!(m["rows"][0]["profile"]["user"], "operator");
        assert_eq!(m["rows"][0]["profile"]["port"], 49222);
    }
    #[test]
    fn reg_utf16_accepts_named_values_only() {
        let data = r#"Windows Registry Editor Version 5.00
[HKEY_CURRENT_USER\Software\SimonTatham\PuTTY\Sessions\Test%20host]
"HostName"="vm.example"
"UserName"="test"
"PortNumber"=dword:000008ae
"PublicKeyFile"="D:\\example.ppk"
"Password"="DO_NOT_IMPORT"
"ProxyPassword"="DO_NOT_IMPORT"
"RemoteCommand"="DO_NOT_IMPORT"
[HKEY_CURRENT_USER\Software\Unrelated\Sessions\DO_NOT_IMPORT]
"HostName"="DO_NOT_IMPORT"
"#;
        let bytes = [0xff, 0xfe]
            .into_iter()
            .chain(data.encode_utf16().flat_map(|v| v.to_le_bytes()))
            .collect::<Vec<_>>();
        let v = parsed(&decode(&bytes).unwrap());
        assert_eq!(v["rows"].as_array().unwrap().len(), 1);
        let p = &v["rows"][0]["profile"];
        assert_eq!(p["key"], r"D:\example.ppk");
        assert_eq!(p["port"], 2222);
        assert_eq!(p["name"], "Test host");
    }
    #[test]
    fn kitty_serial_and_winscp_sites() {
        let v=parsed("HostName\\\\\nProtocol\\serial\\\nSerialLine\\COM4\\\nSerialSpeed\\230400\\\nSerialDataBits\\7\\\nSerialParity\\2\\\nPassword\\DO_NOT_IMPORT\\\n");
        let p = &v["rows"][0]["profile"];
        assert_eq!(p["name"], "Lab kit");
        assert_eq!(p["options"]["baud"], 230400);
        assert_eq!(p["options"]["parity"], "even");
        let v=parsed("[Sessions\\Prod/App]\nHostName=server\nUserName=me\nRemoteDirectory=/srv/www\nPassword=DO_NOT_IMPORT\n[Sessions\\Invalid]\nHostName=server\nFSProtocol=5\n");
        let p = &v["rows"][0]["profile"];
        assert_eq!(p["transport"], "sftp");
        assert_eq!(p["options"]["group"], "Prod");
        assert_eq!(p["options"]["directory"], "/srv/www");
        assert_eq!(v["rows"].as_array().unwrap().len(), 1);
    }
    #[test]
    fn ssh_directives_are_data_and_proxy_routes_are_excluded() {
        let v=parsed("Include DO_NOT_IMPORT\nHost node\nHostName db.example\nIdentityFile \"C:/Test Key/id\"\nLocalCommand DO_NOT_IMPORT\nHost jump\nProxyJump DO_NOT_IMPORT\nHost *\nUser ops\nPort=2222\nServerAliveInterval 60\n");
        assert_eq!(v["rows"].as_array().unwrap().len(), 1);
        let p = &v["rows"][0]["profile"];
        assert_eq!(p["host"], "db.example");
        assert_eq!(p["user"], "ops");
        assert_eq!(p["port"], 2222);
        assert_eq!(p["key"], r"C:\Test Key\id");
        assert_eq!(p["options"]["keepAlive"], 60);
        assert!(parsed("Host x\nHost *\nProxyCommand DO_NOT_IMPORT")["rows"]
            .as_array()
            .unwrap()
            .is_empty());
    }
    #[test]
    fn reject_key_files_network_links_and_embedded_passwords() {
        for data in [
            "-----BEGIN OPENSSH PRIVATE KEY-----",
            "PuTTY-User-Key-File-3: something",
            "bad\0file",
        ] {
            assert!(parse(&mut Batch::default(), data.as_bytes(), "config").is_err())
        }
        for link in [
            r"\\example\folder\id",
            r"C:\a\..\b",
            "relative",
            r"C:\id:stream",
        ] {
            assert!(!valid_link(link))
        }
        assert!(parsed("Host h\nHostName test:DO_NOT_IMPORT@lab")["rows"]
            .as_array()
            .unwrap()
            .is_empty());
    }
}

#[cfg(test)]
#[test]
fn wsl_bookmark_uses_only_builtin_shell() {
    let mut batch = Batch::default();
    sections(&mut batch, "[Bookmarks]\nWSL-Ubuntu=#105#14%Ubuntu%DO_NOT_RUN%", false);
    let rows = batch.finish();
    let profile = &rows["rows"][0]["profile"];
    assert_eq!(profile["transport"], "local");
    assert_eq!(profile["options"]["shell"], "wsl");
    assert!(!rows.to_string().contains("DO_NOT_RUN"));
    let db = crate::store::Db(rusqlite::Connection::open_in_memory().unwrap());
    db.0.execute_batch("CREATE TABLE vault(id INTEGER PRIMARY KEY, data BLOB NOT NULL);").unwrap();
    db.request("migrationSave", &json!({"profiles":[profile]})).unwrap();
    assert!(db.request("migrationSave", &json!({"profiles":[profile]})).is_err());
}

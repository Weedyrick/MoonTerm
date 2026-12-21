use crate::{s, store, vm_storage};
use anyhow::{ensure, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    fs,
    io::{BufRead, BufReader, Read, Seek, SeekFrom, Write},
    os::windows::{fs::OpenOptionsExt, process::CommandExt},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::Mutex,
    time::Duration,
};
use uuid::Uuid;

static OPERATIONS: Mutex<()> = Mutex::new(());
const HIDDEN: u32 = 0x08000000;
const DISK: &str = "disk.qcow2";
const CONFIG: &str = "machine.json";

#[derive(Serialize, Deserialize, Clone)]
struct Machine {
    name: String,
    os: String,
    iso: String,
    ram: u64,
    cores: u64,
    disk: u64,
    uefi: bool,
    network: bool,
    fast: bool,
    #[serde(default)]
    disposable: bool,
    #[serde(default)]
    encrypted: bool,
}
fn runtime() -> Result<PathBuf> {
    let local = PathBuf::from(std::env::var_os("LOCALAPPDATA").context("Missing LocalAppData")?)
        .join("MoonTerm/Runtime/QEMU");
    if local.join("qemu-system-x86_64.exe").is_file() {
        return Ok(local);
    }
    Ok(
        PathBuf::from(std::env::var_os("ProgramFiles").context("Missing Program Files")?)
            .join("qemu"),
    )
}
pub(crate) fn command(file: &Path) -> Command {
    let mut c = Command::new(file);
    c.creation_flags(HIDDEN)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    c
}
fn picker() -> Result<Value> {
    let exe = PathBuf::from(std::env::var_os("SystemRoot").context("Missing SystemRoot")?)
        .join("System32/WindowsPowerShell/v1.0/powershell.exe");
    let output=command(&exe).args(["-NoProfile","-NonInteractive","-STA","-Command",r#"$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Windows.Forms;$d=New-Object System.Windows.Forms.OpenFileDialog;$d.Filter='Installation images (*.iso)|*.iso';$d.Title='Select installation ISO';if($d.ShowDialog() -eq 'OK'){[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);[Console]::Write($d.FileName)}"#]).output()?;
    ensure!(
        output.status.success(),
        "Could not open the picker. Paste the ISO path instead."
    );
    Ok(json!(String::from_utf8(output.stdout)?))
}
fn iso_path(path: &str) -> Result<PathBuf> {
    let p = PathBuf::from(path);
    ensure!(
        p.is_absolute()
            && path.as_bytes().get(1) == Some(&b':')
            && !path[2..].contains(':')
            && p.extension().is_some_and(|e| e.eq_ignore_ascii_case("iso"))
            && p.is_file(),
        "Select an existing local .iso file."
    );
    #[cfg(feature = "fixture")]
    ensure!(
        p.canonicalize()?
            .starts_with(fs::canonicalize(std::env::var("MOON_TEST")?)?),
        "Test images only"
    );
    // ISO 9660 and UDF installation media start their descriptor area at sector 16.
    // This catches renamed files without reading a multi-gigabyte image into memory.
    let mut image = fs::File::open(&p).context("Cannot open this ISO")?;
    image.seek(SeekFrom::Start(16 * 2048))?;
    let mut descriptor = [0u8; 2048];
    for _ in 0..16 {
        if image.read_exact(&mut descriptor).is_err() {
            break;
        }
        if matches!(&descriptor[1..6], b"CD001" | b"BEA01" | b"NSR02" | b"NSR03") {
            return Ok(p);
        }
    }
    anyhow::bail!("This file does not look like an ISO 9660 or UDF installation image.")
}
fn validate(m: &Machine, cpus: u64, ram: u64) -> Result<()> {
    ensure!(
        !m.name.trim().is_empty()
            && m.name.len() <= 80
            && !m.name.contains([',', '\n', '\r', '\0'])
            && [
                "Ubuntu",
                "Windows 11",
                "Windows",
                "CachyOS",
                "Other Linux",
                "Other OS"
            ]
            .contains(&m.os.as_str()),
        "Check the machine name and OS."
    );
    ensure!(
        (1..=cpus).contains(&m.cores)
            && (512..=ram).contains(&m.ram)
            && (4..=2048).contains(&m.disk),
        "Check CPU, RAM and disk limits."
    );
    if m.os == "Windows 11" {
        ensure!(
            m.uefi && m.cores >= 2 && m.ram >= 4096 && m.disk >= 64,
            "Windows 11 requires UEFI, at least 2 cores, 4096 MiB RAM and a 64 GiB disk."
        );
    }
    Ok(())
}
fn busy(dir: &Path) -> bool {
    let disk = dir.join(DISK);
    disk.exists()
        && fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(disk)
            .is_err()
}
fn read(dir: &Path) -> Result<Machine> {
    let data = fs::read(dir.join(CONFIG))?;
    if let Some(sealed) = data.strip_prefix(b"MTVM1") {
        return Ok(serde_json::from_slice(&store::protect(sealed, false)?)?);
    }
    Ok(serde_json::from_slice(&data)?)
}
fn save(dir: &Path, m: &Machine) -> Result<()> {
    let temp = dir.join(format!("{}.tmp", Uuid::new_v4()));
    let sealed = store::protect(&serde_json::to_vec(m)?, true)?;
    fs::write(&temp, [b"MTVM1".as_slice(), &sealed].concat())?;
    fs::rename(temp, dir.join(CONFIG))?;
    Ok(())
}
fn escape(p: &Path) -> String {
    p.to_string_lossy().replace(',', ",,")
}

fn location() -> Result<PathBuf> {
    let root = store::root()?.join("Virtual Machines");
    fs::create_dir_all(&root)?;
    check_plain(&root)?;
    Ok(root)
}
fn check_plain(p: &Path) -> Result<()> {
    use std::os::windows::fs::MetadataExt;
    ensure!(
        fs::symlink_metadata(p)?.file_attributes() & 0x400 == 0,
        "VM storage cannot be a reparse point."
    );
    Ok(())
}
fn folder(root: &Path, id: &str) -> Result<PathBuf> {
    let dir = root.join(Uuid::parse_str(id)?.to_string());
    check_plain(&dir)?;
    ensure!(
        dir.is_dir() && dir.canonicalize()?.parent() == Some(root.canonicalize()?.as_path()),
        "Invalid VM directory"
    );
    Ok(dir)
}
fn lease(dir: &Path) -> Result<fs::File> {
    Ok(fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .share_mode(0)
        .custom_flags(0x04000000)
        .open(dir.join(".running"))
        .context("Machine already running or locked")?)
}
fn active(dir: &Path) -> bool {
    dir.join(".running").exists() && lease(dir).is_err()
}
fn erase(dir: &Path) -> Result<()> {
    // Only a direct, validated guest directory. Never follow an external ISO,
    // junction, or a path provided by the UI/config when deleting a guest.
    ensure!(
        folder(
            &location()?,
            dir.file_name().and_then(|x| x.to_str()).unwrap_or("")
        )? == dir,
        "Invalid guest path"
    );
    ensure!(!busy(dir), "Guest disk in use. Stop the guest first.");
    fn inspect(dir: &Path) -> Result<()> {
        for entry in fs::read_dir(dir)? {
            let path = entry?.path();
            check_plain(&path)?;
            if path.is_dir() {
                inspect(&path)?;
            }
        }
        Ok(())
    }
    inspect(dir)?;
    // Keep removal retryable even if a scanner briefly holds a guest file.
    fs::write(dir.join(".destroying"), b"confirmed")?;
    let key = dir.join(vm_storage::KEY);
    if key.try_exists()? {
        fs::remove_file(key).context("Cannot remove VM key")?;
    }
    for attempt in 0..6 {
        match fs::remove_dir_all(dir) {
            Ok(()) => break,
            Err(e) if attempt == 5 => {
                return Err(e).context("Local cleanup incomplete. Close any open files and retry.")
            }
            _ => std::thread::sleep(Duration::from_millis(150)),
        }
    }
    ensure!(!dir.try_exists()?, "VM directory still exists");
    Ok(())
}

fn status(dir: &Path) -> Option<(String, String)> {
    if !active(dir) {
        return None;
    }
    let text = fs::read_to_string(dir.join(".controller")).ok()?;
    let (nonce, accel) = text.split_once(' ')?;
    Some((Uuid::parse_str(nonce).ok()?.to_string(), accel.to_owned()))
}
fn send_control(dir: &Path, action: &str) -> Result<()> {
    let (nonce, _) = status(dir).context("No connected guest controller")?;
    let path = dir.join(format!(".{nonce}-{action}"));
    fs::File::create_new(&path)?;
    for _ in 0..150 {
        if !active(dir) || (action == "shutdown" && !path.exists()) {
            return Ok(());
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    anyhow::bail!("The guest has not stopped yet. Check its window and refresh.")
}

pub fn host_entry() -> bool {
    let args: Vec<_> = std::env::args().collect();
    if args.get(1).map(String::as_str) != Some("--vm-host") {
        return false;
    }
    let run = || -> Result<()> {
        ensure!(args.len() == 4, "Expected a VM identifier and boot mode");
        let id = Uuid::parse_str(&args[2])?.to_string();
        let dir = folder(&location()?, &id)?;
        let guard = lease(&dir)?;
        ensure!(
            !busy(&dir) && !dir.join(".destroying").exists() && !dir.join(".disposable").exists(),
            "VM is busy or awaiting removal"
        );
        let m = read(&dir)?;
        validate(&m, 64, 1048576)?;
        for attempt in 0..3 {
            // DrvFS sometimes reports a transient sharing violation just after
            // qemu-img closes a new sparse disk. Only retry that pre-boot failure.
            match start(&runtime()?, &dir, &m, args[3] == "install") {
                Err(e)
                    if attempt < 2
                        && e.to_string()
                            .contains("Could not open 'disk.qcow2': Permission denied")
                        && !dir.join(".disposable").exists() =>
                {
                    std::thread::sleep(Duration::from_millis(800 * (attempt + 1)));
                }
                outcome => {
                    outcome?;
                    break;
                }
            }
        }
        drop(guard);
        if m.disposable {
            let gate = fs::OpenOptions::new()
                .write(true)
                .open(location()?.join(".operations"))?;
            gate.lock()?;
            if dir.try_exists()? {
                erase(&dir)?;
            }
        }
        Ok(())
    };
    if let Err(e) = run() {
        println!("{}", json!({"error":format!("{e:#}")}));
    }
    true
}
fn launch(id: &str, action: &str) -> Result<()> {
    let mut cmd = command(&std::env::current_exe()?);
    let mut child = cmd
        .args(["--vm-host", id, action])
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;
    let mut line = String::new();
    let stdout = child.stdout.take().context("No VM startup channel")?;
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    BufReader::new(stdout).read_line(&mut line)?;
    let msg: Value =
        serde_json::from_str(&line).context("The VM controller closed before startup")?;
    ensure!(msg["ok"] == true, "{}", s(&msg, "error"));
    Ok(())
}
fn start(q: &Path, dir: &Path, m: &Machine, install: bool) -> Result<()> {
    ensure!(dir.join(DISK).is_file(), "Virtual disk is missing.");
    let secure = m.os == "Windows 11";
    let secret = if m.encrypted {
        Some(vm_storage::keys(dir, false)?)
    } else {
        None
    };
    let mut pipe = None;
    let mut c;
    if secure {
        let runtime =
            PathBuf::from(std::env::var_os("LOCALAPPDATA").context("Missing LocalAppData")?)
                .join("MoonTerm/Runtime/Win11");
        ensure!(
            runtime.join("usr/bin/swtpm").is_file(),
            "Run Setup-Windows11.ps1 first to install the Ubuntu WSL runtime."
        );
        let exe =
            PathBuf::from(std::env::var_os("SystemRoot").context("Missing Windows directory")?)
                .join("System32/wsl.exe");
        let media = if install {
            iso_path(&m.iso)?
        } else {
            PathBuf::from("-")
        };
        fs::write(
            dir.join("win11-launch.sh"),
            include_str!("windows11.sh").replace("\r\n", "\n"),
        )?;
        c = command(&exe);
        c.args(["-d", "Ubuntu", "--cd"])
            .arg(dir)
            .args(["--exec", "/bin/bash", "./win11-launch.sh"])
            .arg(runtime)
            .arg(&m.name)
            .arg(m.ram.to_string())
            .arg(m.cores.to_string())
            .arg(if m.network {
                "user,model=e1000e"
            } else {
                "none"
            })
            .arg(if m.fast { "auto" } else { "tcg" })
            .arg(media)
            .arg(if m.encrypted { "sealed" } else { "legacy" });
    } else {
        c = command(&q.join("qemu-system-x86_64.exe"));
        if m.encrypted {
            pipe = Some(vm_storage::Delivery::attach(&mut c, "-object")?);
        }
        c.current_dir(dir).arg("-L").arg(q.join("share")).args([
            "-name",
            &m.name,
            "-machine",
            "q35",
            "-global",
            "ICH9-LPC.disable_s3=1",
            "-global",
            "ICH9-LPC.disable_s4=1",
            "-accel",
            if m.fast { "whpx" } else { "tcg" },
            "-cpu",
            if m.fast { "host" } else { "max" },
            "-smp",
            &m.cores.to_string(),
            "-m",
            &m.ram.to_string(),
            "-display",
            "gtk,zoom-to-fit=on",
            "-vga",
            "std",
            "-device",
            "qemu-xhci",
            "-device",
            "usb-tablet",
            "-nic",
            if m.network {
                "user,model=e1000e"
            } else {
                "none"
            },
            "-drive",
            if m.encrypted {
                "file=disk.qcow2,format=qcow2,if=ide,index=0,encrypt.key-secret=mtkey"
            } else {
                "file=disk.qcow2,format=qcow2,if=ide,index=0"
            },
            "-boot",
            if install {
                "order=c,once=d,menu=on"
            } else {
                "order=c,menu=on"
            },
        ]);
        if install {
            let iso = iso_path(&m.iso)?;
            c.arg("-drive").arg(format!(
                "file={},format=raw,media=cdrom,readonly=on,if=ide,index=2",
                escape(&iso)
            ));
        }
        if m.uefi {
            let vars = dir.join("firmware.fd");
            if !vars.exists() {
                fs::copy(q.join("share/edk2-i386-vars.fd"), &vars)
                    .context("UEFI variables template unavailable")?;
            }
            c.arg("-drive")
                .arg(format!(
                    "if=pflash,unit=0,format=raw,readonly=on,file={}",
                    escape(&q.join("share/edk2-x86_64-code.fd"))
                ))
                .args(["-drive", "if=pflash,unit=1,format=raw,file=firmware.fd"]);
        }
        #[cfg(feature = "fixture")]
        c.args(["-device", "isa-debug-exit,iobase=0xf4,iosize=0x04"]);
        c.args(["-qmp", "stdio"]);
    }
    let log = dir.join("last-boot.log");
    c.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(fs::File::create(&log)?);
    let mut child = c.spawn().context("Could not launch QEMU")?;
    let mut input = child.stdin.take().context("Missing control channel")?;
    if let Some(secret) = secret {
        let result = if let Some(pipe) = pipe {
            pipe.deliver(child.id(), &secret.disk)
        } else {
            (|| -> Result<()> {
                writeln!(input, "{}", secret.disk.as_str())?;
                writeln!(input, "{}", secret.tpm.as_str())?;
                Ok(())
            })()
        };
        if let Err(e) = result {
            let _ = child.kill();
            let _ = child.wait();
            return Err(e.context("Could not unlock VM disk"));
        }
    }
    let output = child.stdout.take().context("Missing QEMU output")?;
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        for line in BufReader::new(output).lines().map_while(Result::ok) {
            if line.contains("\"QMP\"") || line.contains("\"return\"") {
                let _ = tx.send(line);
            }
        }
    });
    // Wait for QEMU to accept the management channel before reporting success.
    let mut ready = rx.recv_timeout(Duration::from_secs(35)).is_ok()
        && input
            .write_all(br#" {"execute":"qmp_capabilities"} "#)
            .is_ok()
        && rx.recv_timeout(Duration::from_secs(10)).is_ok();
    if ready && secure {
        ready = input.write_all(br#" {"execute":"query-tpm"} "#).is_ok()
            && rx
                .recv_timeout(Duration::from_secs(10))
                .is_ok_and(|reply| reply.contains("tpm-crb") && reply.contains("emulator"));
    }
    if !ready || child.try_wait()?.is_some() {
        let _ = child.kill();
        let _ = child.wait();
        let err = fs::read_to_string(&log).unwrap_or_default();
        anyhow::bail!(
            "VM failed to start. Try software emulation. {}",
            err.chars().take(450).collect::<String>()
        )
    }
    let accel = if secure {
        input.write_all(br#" {"execute":"query-kvm"} "#)?;
        let status = rx
            .recv_timeout(Duration::from_secs(6))
            .ok()
            .and_then(|v| serde_json::from_str::<Value>(&v).ok());
        if status
            .as_ref()
            .is_some_and(|v| v["return"]["enabled"] == true)
        {
            "KVM"
        } else {
            "Software"
        }
    } else if m.fast {
        "WHPX"
    } else {
        "Software"
    };
    let nonce = Uuid::new_v4();
    let request = |op: &str| dir.join(format!(".{nonce}-{op}"));
    let register = (|| -> Result<()> {
        fs::write(dir.join(".controller"), format!("{nonce} {accel}"))?;
        if m.disposable {
            fs::write(dir.join(".disposable"), b"started")?;
            fs::remove_file(dir.join(vm_storage::KEY))?;
        }
        Ok(())
    })();
    if let Err(err) = register {
        let _ = input.write_all(br#" {"execute":"quit"} "#);
        let _ = child.wait();
        return Err(err);
    }
    println!("{}", json!({"ok":true}));
    let _ = std::io::stdout().flush();
    let result = loop {
        if let Some(code) = child.try_wait()? {
            break code;
        }
        for (op, msg) in [
            ("kill", br#" {"execute":"quit"} "#.as_slice()),
            (
                "shutdown",
                br#" {"execute":"system_powerdown"} "#.as_slice(),
            ),
        ] {
            let path = request(op);
            if path.exists() && input.write_all(msg).is_ok() {
                let _ = fs::remove_file(path);
            }
        }
        std::thread::sleep(Duration::from_millis(120));
    };
    #[cfg(feature = "fixture")]
    fs::write(
        store::root()?.join("boot-result"),
        result.code().unwrap_or(-1).to_string(),
    )?;
    #[cfg(not(feature = "fixture"))]
    let _ = result;
    let _ = fs::remove_file(dir.join(".controller"));
    Ok(())
}

pub fn request(v: &Value) -> Result<Value> {
    let action = s(v, "action");
    if action == "pick" {
        return picker();
    }
    let _guard = OPERATIONS.lock().unwrap();
    let root = location()?;
    let gate = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(root.join(".operations"))?;
    gate.lock()?;
    let q = runtime()?;
    let ready = ["qemu-img.exe", "qemu-system-x86_64.exe"]
        .iter()
        .all(|f| q.join(f).is_file());
    let cpus = std::thread::available_parallelism()
        .map(|x| x.get() as u64)
        .unwrap_or(1)
        .saturating_sub(1)
        .clamp(1, 64);
    use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
    let mut mem: MEMORYSTATUSEX = unsafe { std::mem::zeroed() };
    mem.dwLength = std::mem::size_of_val(&mem) as u32;
    ensure!(
        unsafe { GlobalMemoryStatusEx(&mut mem) } != 0,
        "Cannot read memory limits"
    );
    let ram = (mem.ullTotalPhys / 1048576 * 3 / 4).max(512);
    if action == "list" {
        let mut items = Vec::new();
        let mut invalid = 0;
        for entry in fs::read_dir(&root)?.flatten() {
            let id = entry.file_name().to_string_lossy().to_string();
            if Uuid::parse_str(&id).is_err() {
                continue;
            }
            let Ok(d) = folder(&root, &id) else {
                invalid += 1;
                continue;
            };
            if !d.canonicalize()?.starts_with(root.canonicalize()?) {
                continue;
            }
            let Ok(m) = read(&d) else {
                invalid += 1;
                continue;
            };
            // A Windows logout may terminate the controller before it can
            // clean up. Retry only confirmed disposable guests with a spent key.
            if m.disposable
                && m.encrypted
                && d.join(".disposable").is_file()
                && !d.join(vm_storage::KEY).try_exists()?
                && !active(&d)
                && !busy(&d)
                && erase(&d).is_ok()
            {
                continue;
            }
            let session = status(&d);
            items.push(json!({"id":id,"config":m,"running":session.is_some()||active(&d)||busy(&d),"control":session.is_some(),"accel":session.map(|v|v.1),"missing":!d.join(DISK).is_file()||d.join(".destroying").exists()||d.join(".disposable").exists(),"size":d.join(DISK).metadata().map(|x|x.len()).unwrap_or(0)}));
        }
        return Ok(
            json!({"items":items,"invalid":invalid,"ready":ready,"root":root,"cpus":cpus,"ram":ram,"available":mem.ullAvailPhys/1048576}),
        );
    }
    if action == "create" {
        ensure!(ready, "Install QEMU for Windows first.");
        let mut m: Machine = serde_json::from_value(v["config"].clone())?;
        m.encrypted = true;
        validate(&m, cpus, ram)?;
        iso_path(&m.iso)?;
        let id = Uuid::new_v4().to_string();
        let dir = root.join(&id);
        fs::create_dir(&dir)?;
        let result = (|| -> Result<()> {
            vm_storage::create(&q, &dir, m.disk)?;
            save(&dir, &m)
        })();
        if result.is_err() {
            let _ = fs::remove_file(dir.join(vm_storage::KEY));
            let _ = fs::remove_file(dir.join(DISK));
            let _ = fs::remove_dir(dir);
        }
        result?;
        return Ok(json!(id));
    }
    let id = Uuid::parse_str(s(v, "id"))?.to_string();
    let dir = folder(&root, &id)?;
    if matches!(action, "shutdown" | "kill") {
        if action == "kill" {
            ensure!(s(v, "confirm") == id, "Confirm the forced stop.");
        }
        send_control(&dir, action)?;
        return Ok(Value::Null);
    }
    ensure!(!active(&dir) && !busy(&dir), "Stop this machine first.");
    let m = read(&dir)?;
    if action == "destroy" {
        ensure!(s(v, "confirm") == id, "Confirm removal first.");
        erase(&dir)?;
        return Ok(Value::Null);
    }
    ensure!(
        !dir.join(".destroying").exists() && !dir.join(".disposable").exists(),
        "Finish removing this VM."
    );
    if action == "edit" {
        let mut updated: Machine = serde_json::from_value(v["config"].clone())?;
        updated.disk = m.disk;
        updated.encrypted = m.encrypted;
        updated.disposable = m.disposable;
        ensure!(
            m.os != "Windows 11" || updated.os == m.os,
            "Keep the Windows 11 security profile to preserve TPM and firmware access."
        );
        validate(&updated, cpus, ram)?;
        if updated.iso != m.iso {
            iso_path(&updated.iso)?;
        }
        save(&dir, &updated)?;
    } else {
        ensure!(matches!(action, "start" | "install"), "Unknown VM action");
        validate(&m, cpus, ram)?;
        ensure!(
            m.ram + 512 < mem.ullAvailPhys / 1048576,
            "Not enough available memory. Reduce guest RAM or close other apps."
        );
        launch(&id, action)?;
    }
    Ok(Value::Null)
}

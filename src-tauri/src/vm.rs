use crate::{s, store};
use anyhow::{ensure, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    fs,
    io::{BufRead, BufReader, Read, Seek, SeekFrom, Write},
    os::windows::{fs::OpenOptionsExt, process::CommandExt},
    path::{Path, PathBuf},
    process::{ChildStdin, Command, Stdio},
    sync::{LazyLock, Mutex},
    time::Duration,
};
use uuid::Uuid;

static CONSOLES: LazyLock<Mutex<HashMap<String, ChildStdin>>> = LazyLock::new(Default::default);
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
fn command(file: &Path) -> Command {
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
    Ok(serde_json::from_slice(&fs::read(dir.join(CONFIG))?)?)
}
fn save(dir: &Path, m: &Machine) -> Result<()> {
    let temp = dir.join(format!("{}.tmp", Uuid::new_v4()));
    fs::write(&temp, serde_json::to_vec_pretty(m)?)?;
    fs::rename(temp, dir.join(CONFIG))?;
    Ok(())
}
fn escape(p: &Path) -> String {
    p.to_string_lossy().replace(',', ",,")
}
fn start(q: &Path, dir: &Path, id: &str, m: &Machine, install: bool) -> Result<()> {
    ensure!(dir.join(DISK).is_file(), "Virtual disk is missing.");
    let secure = m.os == "Windows 11";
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
            .arg(media);
    } else {
        c = command(&q.join("qemu-system-x86_64.exe"));
        c.current_dir(dir).arg("-L").arg(q.join("share")).args([
            "-name",
            &m.name,
            "-machine",
            "q35",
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
            "file=disk.qcow2,format=qcow2,if=ide,index=0",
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
    let key = id.to_owned();
    CONSOLES.lock().unwrap().insert(key.clone(), input);
    std::thread::spawn(move || {
        let status = child.wait();
        #[cfg(feature = "fixture")]
        if let Ok(code) = status {
            let _ = fs::write(
                store::root().unwrap().join("boot-result"),
                code.code().unwrap_or(-1).to_string(),
            );
        }
        #[cfg(not(feature = "fixture"))]
        let _ = status;
        CONSOLES.lock().unwrap().remove(&key);
    });
    Ok(())
}

pub fn request(v: &Value) -> Result<Value> {
    let action = s(v, "action");
    if action == "pick" {
        return picker();
    }
    let _guard = OPERATIONS.lock().unwrap();
    let root = store::root()?.join("Virtual Machines");
    fs::create_dir_all(&root)?;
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
            let d = entry.path();
            if !d.canonicalize()?.starts_with(root.canonicalize()?) {
                continue;
            }
            let Ok(m) = read(&d) else {
                invalid += 1;
                continue;
            };
            let control = CONSOLES.lock().unwrap().contains_key(&id);
            items.push(json!({"id":id,"config":m,"running":control||busy(&d),"control":control,"missing":!d.join(DISK).is_file(),"size":d.join(DISK).metadata().map(|x|x.len()).unwrap_or(0)}));
        }
        return Ok(
            json!({"items":items,"invalid":invalid,"ready":ready,"root":root,"cpus":cpus,"ram":ram,"available":mem.ullAvailPhys/1048576}),
        );
    }
    ensure!(
        ready,
        "Install QEMU for Windows under Program Files or MoonTerm/Runtime/QEMU."
    );
    if action == "create" {
        let m: Machine = serde_json::from_value(v["config"].clone())?;
        validate(&m, cpus, ram)?;
        iso_path(&m.iso)?;
        let id = Uuid::new_v4().to_string();
        let dir = root.join(&id);
        fs::create_dir(&dir)?;
        let result = (|| -> Result<()> {
            let out = command(&q.join("qemu-img.exe"))
                .current_dir(&dir)
                .args(["create", "-f", "qcow2", DISK, &format!("{}G", m.disk)])
                .output()?;
            ensure!(
                out.status.success(),
                "Disk creation failed: {}",
                String::from_utf8_lossy(&out.stderr)
            );
            save(&dir, &m)
        })();
        if result.is_err() {
            let _ = fs::remove_file(dir.join(DISK));
            let _ = fs::remove_dir(dir);
        }
        result?;
        return Ok(json!(id));
    }
    let id = Uuid::parse_str(s(v, "id"))?.to_string();
    let dir = root.join(&id);
    ensure!(
        dir.canonicalize()?.starts_with(root.canonicalize()?),
        "Invalid VM directory"
    );
    if action == "shutdown" {
        let mut consoles = CONSOLES.lock().unwrap();
        let input = consoles
            .get_mut(&id)
            .context("Shut down inside the guest window.")?;
        input.write_all(b" {\"execute\":\"system_powerdown\"} ")?;
        return Ok(Value::Null);
    }
    ensure!(
        !CONSOLES.lock().unwrap().contains_key(&id) && !busy(&dir),
        "The VM disk is in use."
    );
    let m = read(&dir)?;
    if action == "edit" {
        let mut updated: Machine = serde_json::from_value(v["config"].clone())?;
        updated.disk = m.disk;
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
        start(&q, &dir, &id, &m, action == "install")?;
    }
    Ok(Value::Null)
}

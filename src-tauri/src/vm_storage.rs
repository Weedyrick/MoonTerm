use crate::store;
use anyhow::{ensure, Context, Result};
use ring::rand::{SecureRandom, SystemRandom};
use std::{
    fs,
    io::Write,
    os::windows::io::{AsRawHandle, FromRawHandle, RawHandle},
    path::Path,
    process::Command,
    time::{Duration, Instant},
};
use uuid::Uuid;
use zeroize::Zeroizing;

pub const KEY: &str = "storage.dpapi";
pub struct Keys {
    pub disk: Zeroizing<String>,
    pub tpm: Zeroizing<String>,
}
pub fn keys(dir: &Path, new: bool) -> Result<Keys> {
    let path = dir.join(KEY);
    let raw = if new {
        let mut buf = Zeroizing::new(vec![0u8; 64]);
        SystemRandom::new()
            .fill(&mut buf)
            .map_err(|_| anyhow::anyhow!("Cannot generate guest keys"))?;
        let sealed = store::protect(&buf, true)?;
        let mut f = fs::File::create_new(path)?;
        f.write_all(&sealed)?;
        f.sync_all()?;
        buf
    } else {
        Zeroizing::new(store::protect(
            &fs::read(path).context("Missing VM key. Restore a complete backup.")?,
            false,
        )?)
    };
    ensure!(raw.len() == 64, "Invalid VM key");
    let hex = |bytes: &[u8]| {
        use std::fmt::Write;
        let mut s = Zeroizing::new(String::with_capacity(64));
        for byte in bytes {
            let _ = write!(s, "{byte:02x}");
        }
        s
    };
    Ok(Keys {
        disk: hex(&raw[..32]),
        tpm: hex(&raw[32..]),
    })
}

// QEMU reads its secret over a one-use local pipe, never a command-line
// argument or a plaintext temporary file. Verify the connecting process.
#[link(name = "kernel32")]
extern "system" {
    fn CreateNamedPipeW(
        name: *const u16,
        access: u32,
        mode: u32,
        instances: u32,
        out_size: u32,
        in_size: u32,
        timeout: u32,
        security: *mut std::ffi::c_void,
    ) -> RawHandle;
    fn ConnectNamedPipe(pipe: RawHandle, overlapped: *mut std::ffi::c_void) -> i32;
    fn GetNamedPipeClientProcessId(pipe: RawHandle, id: *mut u32) -> i32;
    fn FlushFileBuffers(pipe: RawHandle) -> i32;
}
pub struct Delivery(fs::File);
impl Delivery {
    pub fn attach(cmd: &mut Command, opt: &str) -> Result<Self> {
        let name = format!(r"\\.\pipe\moonterm-{}", Uuid::new_v4());
        let wide: Vec<_> = name.encode_utf16().chain([0]).collect();
        // OUTBOUND | FIRST_PIPE_INSTANCE, byte mode | NOWAIT | REJECT_REMOTE_CLIENTS.
        let handle = unsafe {
            CreateNamedPipeW(
                wide.as_ptr(),
                2 | 0x80000,
                1 | 8,
                1,
                4096,
                0,
                1000,
                std::ptr::null_mut(),
            )
        };
        if handle as isize == -1 {
            return Err(std::io::Error::last_os_error().into());
        }
        cmd.arg(opt).arg(format!("secret,id=mtkey,file={name}"));
        Ok(Self(unsafe { fs::File::from_raw_handle(handle) }))
    }
    pub fn deliver(mut self, pid: u32, key: &str) -> Result<()> {
        let start = Instant::now();
        let handle = self.0.as_raw_handle();
        loop {
            if unsafe { ConnectNamedPipe(handle, std::ptr::null_mut()) } != 0 {
                break;
            }
            let err = std::io::Error::last_os_error();
            match err.raw_os_error() {
                Some(535) => break,
                Some(536) if start.elapsed() < Duration::from_secs(15) => {
                    std::thread::sleep(Duration::from_millis(10))
                }
                _ => return Err(err.into()),
            }
        }
        let mut client = 0;
        ensure!(
            unsafe { GetNamedPipeClientProcessId(handle, &mut client) } != 0 && client == pid,
            "Unexpected VM key reader"
        );
        self.0.write_all(key.as_bytes())?;
        ensure!(
            unsafe { FlushFileBuffers(handle) } != 0,
            "Secret delivery failed"
        );
        Ok(())
    }
}

pub fn create(q: &Path, dir: &Path, gb: u64) -> Result<()> {
    let keys = keys(dir, true)?;
    let mut cmd = super::vm::command(&q.join("qemu-img.exe"));
    cmd.current_dir(dir).arg("create");
    let pipe = Delivery::attach(&mut cmd, "--object")?;
    let mut child = cmd
        .args([
            "-f",
            "qcow2",
            "-o",
            "encrypt.format=luks,encrypt.key-secret=mtkey",
            "disk.qcow2",
            &format!("{gb}G"),
        ])
        .spawn()?;
    if let Err(e) = pipe.deliver(child.id(), &keys.disk) {
        let _ = child.kill();
        let _ = child.wait();
        return Err(e.context("Disk secret delivery failed"));
    }
    let out = child.wait_with_output()?;
    ensure!(
        out.status.success(),
        "Encrypted disk creation failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    Ok(())
}

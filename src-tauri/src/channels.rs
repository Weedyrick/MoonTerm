use crate::{options::validate_baud, s, ssh::Profile, telnet::Telnet};
#[cfg(not(feature = "fixture"))]
use anyhow::Context;
use anyhow::{bail, ensure, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use portable_pty::{Child, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde_json::{json, Value};
use serialport::SerialPort;
#[cfg(not(feature = "fixture"))]
use serialport::{DataBits, FlowControl, Parity, StopBits};
use std::{
    io::{ErrorKind, Read, Write},
    net::{Shutdown, TcpStream, ToSocketAddrs},
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter};

fn system(file: &str) -> PathBuf {
    PathBuf::from(std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into()))
        .join("System32")
        .join(file)
}
pub fn ports() -> Result<Value> {
    #[cfg(feature = "fixture")]
    let names = vec!["COM4242"];
    #[cfg(not(feature = "fixture"))]
    let names = {
        let mut names: Vec<String> = serialport::available_ports()?
            .into_iter()
            .map(|p| p.port_name)
            .collect();
        names.sort_by_key(|s| {
            s.trim_start_matches("COM")
                .parse::<u32>()
                .unwrap_or(u32::MAX)
        });
        names
    };
    Ok(json!(names))
}
pub fn desktop(p: &Profile) -> Result<Value> {
    ensure!(p.transport == "rdp", "Choose RDP.");
    let host = if p.host.contains(':') {
        format!("[{}]", p.host)
    } else {
        p.host.clone()
    };
    let mut args = vec![
        format!("/v:{host}:{}", p.port),
        "/public".into(),
        "/prompt".into(),
    ];
    match p.options.desktop.as_str() {
        "full" => args.push("/f".into()),
        "multi" => args.push("/multimon".into()),
        _ => {}
    }
    #[cfg(feature = "fixture")]
    {
        return Ok(json!({"args":args}));
    }
    #[cfg(not(feature = "fixture"))]
    {
        std::process::Command::new(system("mstsc.exe"))
            .args(args)
            .spawn()
            .context("Cannot open Windows Remote Desktop")?;
        Ok(json!(true))
    }
}

enum Output {
    Network(TcpStream),
    #[cfg_attr(feature = "fixture", allow(dead_code))]
    Serial(Box<dyn SerialPort>),
    Console {
        input: Box<dyn Write + Send>,
        master: Box<dyn MasterPty + Send>,
        killer: Box<dyn ChildKiller + Send + Sync>,
    },
    #[cfg(feature = "fixture")]
    Loop(std::sync::mpsc::Sender<Vec<u8>>),
}
pub struct Channel {
    output: Mutex<Output>,
    telnet: Option<Mutex<Telnet>>,
    vnc: bool,
    closed: AtomicBool,
}
pub struct Pending {
    pub link: Arc<Channel>,
    reader: Box<dyn Read + Send>,
    child: Option<Box<dyn Child + Send + Sync>>,
    timed: bool,
}
#[cfg(feature = "fixture")]
struct LoopReader(std::sync::mpsc::Receiver<Vec<u8>>);
#[cfg(feature = "fixture")]
impl Read for LoopReader {
    fn read(&mut self, out: &mut [u8]) -> std::io::Result<usize> {
        let b = self
            .0
            .recv_timeout(Duration::from_millis(150))
            .map_err(|_| std::io::Error::from(ErrorKind::TimedOut))?;
        let n = b.len().min(out.len());
        out[..n].copy_from_slice(&b[..n]);
        Ok(n)
    }
}
impl Pending {
    fn new(
        output: Output,
        reader: Box<dyn Read + Send>,
        child: Option<Box<dyn Child + Send + Sync>>,
        telnet: Option<Telnet>,
        vnc: bool,
    ) -> Self {
        Self {
            timed: matches!(output, Output::Serial(_))
                || cfg!(feature = "fixture") && child.is_none(),
            link: Arc::new(Channel {
                output: Mutex::new(output),
                vnc,
                closed: AtomicBool::new(false),
                telnet: telnet.map(Mutex::new),
            }),
            reader,
            child,
        }
    }
    pub fn open(p: &Profile) -> Result<Self> {
        let o = &p.options;
        match p.transport.as_str() {
            "serial" => {
                #[cfg(feature = "fixture")]
                {
                    ensure!(
                        p.host == "com4242",
                        "The fixture cannot use a physical device."
                    );
                    let (tx, rx) = std::sync::mpsc::channel();
                    return Ok(Self::new(
                        Output::Loop(tx),
                        Box::new(LoopReader(rx)),
                        None,
                        None,
                        false,
                    ));
                }
                #[cfg(not(feature = "fixture"))]
                {
                    let port=serialport::new(p.host.to_ascii_uppercase(),o.baud)
                        .data_bits(match o.bits{5=>DataBits::Five,6=>DataBits::Six,7=>DataBits::Seven,_=>DataBits::Eight})
                        .parity(match o.parity.as_str(){"even"=>Parity::Even,"odd"=>Parity::Odd,_=>Parity::None})
                        .stop_bits(if o.stops==2{StopBits::Two}else{StopBits::One})
                        .flow_control(match o.flow.as_str(){"hardware"=>FlowControl::Hardware,"software"=>FlowControl::Software,_=>FlowControl::None})
                        .preserve_dtr_on_open().timeout(Duration::from_millis(100)).open().context("Could not open the COM device. Check the port and supported line settings.")?;
                    let reader = port.try_clone()?;
                    Ok(Self::new(
                        Output::Serial(port),
                        Box::new(reader),
                        None,
                        None,
                        false,
                    ))
                }
            }
            "tcp" | "telnet" | "vnc" => {
                let addresses = (p.host.as_str(), p.port).to_socket_addrs()?;
                let until = Instant::now() + Duration::from_secs(o.timeout as u64);
                let mut reason = "No address matches this IP family.".to_owned();
                for addr in addresses.filter(|a| match o.family.as_str() {
                    "ipv4" => a.is_ipv4(),
                    "ipv6" => a.is_ipv6(),
                    _ => true,
                }) {
                    #[cfg(feature = "fixture")]
                    ensure!(
                        addr.ip().is_loopback(),
                        "Only loopback is allowed in tests."
                    );
                    let remaining = until.saturating_duration_since(Instant::now());
                    if remaining.is_zero() {
                        break;
                    }
                    match TcpStream::connect_timeout(&addr, remaining) {
                        Ok(socket) => {
                            socket.set_nodelay(true)?;
                            socket.set_write_timeout(Some(Duration::from_secs(8)))?;
                            let reader = socket.try_clone()?;
                            let negotiation =
                                (p.transport == "telnet").then(|| Telnet::new(&o.term));
                            return Ok(Self::new(
                                Output::Network(socket),
                                Box::new(reader),
                                None,
                                negotiation,
                                p.transport == "vnc",
                            ));
                        }
                        Err(e) => reason = e.to_string(),
                    }
                }
                bail!("Could not connect. {reason}")
            }
            "local" => {
                let mut cmd = match o.shell.as_str() {
                    "cmd" => {
                        let mut cmd = CommandBuilder::new(system("cmd.exe"));
                        cmd.arg("/d");
                        cmd
                    }
                    "wsl" => CommandBuilder::new(system("wsl.exe")),
                    _ => {
                        let mut cmd =
                            CommandBuilder::new(system(r"WindowsPowerShell\v1.0\powershell.exe"));
                        cmd.args(["-NoLogo", "-NoProfile"]);
                        cmd
                    }
                };
                if let Some(home) = std::env::var_os("USERPROFILE") {
                    cmd.cwd(home)
                }
                cmd.env("TERM", &o.term);
                let pair = portable_pty::native_pty_system().openpty(PtySize {
                    rows: 30,
                    cols: 100,
                    pixel_height: 0,
                    pixel_width: 0,
                })?;
                let child = pair.slave.spawn_command(cmd)?;
                let read = pair.master.try_clone_reader()?;
                let input = pair.master.take_writer()?;
                let output = Output::Console {
                    input,
                    master: pair.master,
                    killer: child.clone_killer(),
                };
                Ok(Self::new(output, read, Some(child), None, false))
            }
            _ => bail!("Unknown connection mode."),
        }
    }
    pub fn activate(self, app: AppHandle, id: String) {
        let Self {
            link,
            mut reader,
            child,
            timed,
        } = self;
        let _ = app.emit(
            "moon",
            json!({"kind":"terminal","session":id,"fingerprint":""}),
        );
        if let Some(mut child) = child {
            let weak = Arc::downgrade(&link);
            let app = app.clone();
            let id = id.clone();
            thread::spawn(move || {
                let result = child.wait().ok().map(|s| s.exit_code()).unwrap_or(1);
                if let Some(link) = weak.upgrade() {
                    link.end(
                        &app,
                        &id,
                        &format!("Local shell exited with status {result}."),
                    )
                }
            });
        }
        let weak = Arc::downgrade(&link);
        let vnc = link.vnc;
        thread::spawn(move || {
            let mut b = vec![0u8; if vnc { 65536 } else { 16384 }];
            loop {
                if !weak
                    .upgrade()
                    .is_some_and(|link| !link.closed.load(Ordering::Acquire))
                {
                    break;
                }
                let result = reader.read(&mut b);
                let Some(link) = weak.upgrade() else { break };
                match result {
                    Ok(0) => {
                        if timed && matches!(&*link.output.lock().unwrap(), Output::Serial(_)) {
                            thread::sleep(Duration::from_millis(15));
                            continue;
                        }
                        link.end(&app, &id, "Connection closed.");
                        break;
                    }
                    Ok(n) => {
                        let (data, response) = if let Some(t) = &link.telnet {
                            t.lock().unwrap().receive(&b[..n])
                        } else {
                            (b[..n].to_vec(), vec![])
                        };
                        if !response.is_empty() && link.send(&response).is_err() {
                            link.end(&app, &id, "Could not complete terminal negotiation.");
                            break;
                        }
                        if !data.is_empty() {
                            let _ = app.emit(
                                "moon",
                                json!({"kind":"data","session":id,"bytes":STANDARD.encode(data)}),
                            );
                        }
                    }
                    Err(e)
                        if e.kind() == ErrorKind::Interrupted
                            || timed
                                && matches!(
                                    e.kind(),
                                    ErrorKind::WouldBlock | ErrorKind::TimedOut
                                ) =>
                    {
                        continue
                    }
                    Err(e) => {
                        link.end(&app, &id, &e.to_string());
                        break;
                    }
                }
            }
        });
    }
}
impl Channel {
    fn send(&self, bytes: &[u8]) -> Result<()> {
        ensure!(!self.closed.load(Ordering::Acquire), "Connection closed.");
        let mut output = self.output.lock().unwrap();
        match &mut *output {
            Output::Network(net) => net.write_all(bytes)?,
            Output::Serial(port) => port.write_all(bytes)?,
            Output::Console { input, .. } => {
                input.write_all(bytes)?;
                input.flush()?
            }
            #[cfg(feature = "fixture")]
            Output::Loop(tx) => tx.send(bytes.to_vec())?,
        }
        Ok(())
    }
    pub fn rpc(&self, op: &str, m: &Value) -> Result<Value> {
        match op {
            "vncInput" if self.vnc => {
                let encoded = s(m, "bytes");
                anyhow::ensure!(encoded.len() <= 1048576, "VNC message too large");
                self.send(&STANDARD.decode(encoded)?)?
            }
            "input" if !self.vnc => {
                let text = s(m, "text").as_bytes();
                if self.telnet.is_some() {
                    self.send(&Telnet::encode(text))?
                } else {
                    self.send(text)?
                }
            }
            "resize" => {
                let rows = m["rows"].as_u64().unwrap_or(30).clamp(2, 600) as u16;
                let cols = m["cols"].as_u64().unwrap_or(100).clamp(2, 1000) as u16;
                if let Some(t) = &self.telnet {
                    let msg = t.lock().unwrap().resize(cols, rows);
                    if !msg.is_empty() {
                        self.send(&msg)?
                    }
                } else if let Output::Console { master, .. } = &mut *self.output.lock().unwrap() {
                    master.resize(PtySize {
                        rows,
                        cols,
                        pixel_height: 0,
                        pixel_width: 0,
                    })?;
                }
            }
            "baud" => {
                let baud = serde_json::from_value::<u32>(m["baud"].clone())?;
                validate_baud(baud)?;
                match &mut *self.output.lock().unwrap() {
                    Output::Serial(port) => {
                        port.set_baud_rate(baud)?;
                        return Ok(json!(port.baud_rate()?));
                    }
                    #[cfg(feature = "fixture")]
                    Output::Loop(_) => return Ok(json!(baud)),
                    _ => bail!("Open a serial session first."),
                }
            }
            _ => bail!("Not supported for this connection."),
        }
        Ok(Value::Null)
    }
    fn end(&self, app: &AppHandle, id: &str, reason: &str) {
        if self.close() {
            let _ = app.emit("moon", json!({"kind":"ended","session":id,"reason":reason}));
        }
    }
    pub fn close(&self) -> bool {
        if self.closed.swap(true, Ordering::AcqRel) {
            return false;
        }
        match &mut *self.output.lock().unwrap() {
            Output::Network(net) => {
                let _ = net.shutdown(Shutdown::Both);
            }
            Output::Console { killer, .. } => {
                let _ = killer.kill();
            }
            _ => {}
        }
        true
    }
}
impl Drop for Channel {
    fn drop(&mut self) {
        self.close();
    }
}

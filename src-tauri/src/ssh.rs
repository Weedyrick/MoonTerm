use crate::{
    s,
    store::{self, Db, HOSTS},
};
use anyhow::{bail, ensure, Context, Result};
use base64::{
    engine::general_purpose::{STANDARD, STANDARD_NO_PAD},
    Engine,
};
use portable_pty::{ChildKiller, CommandBuilder, MasterPty, PtySize};
use russh_sftp::client::SftpSession;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    io::{Read, Write},
    path::{Path, PathBuf},
    process::Stdio,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    thread,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Emitter, Manager};
use tokio::{
    io::AsyncReadExt,
    process::{Child, Command},
};
use uuid::Uuid;

const NO_WINDOW: u32 = 0x08000000;
pub fn exe(name: &str) -> PathBuf {
    // A user-selected OpenSSH build (for example one with post-quantum key exchange).
    if let Some(client) = store::ssh_client() {
        if let Some(dir) = client.parent() {
            let sibling = dir.join(format!("{name}.exe"));
            if sibling.is_file() {
                return sibling;
            }
        }
        if name == "ssh" {
            return client;
        }
    }
    PathBuf::from(std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into()))
        .join("System32")
        .join("OpenSSH")
        .join(format!("{name}.exe"))
}
// OpenSSH hashed known_hosts entry for a lookup name (host or [host]:port).
fn write_hashed_pin(out: &mut impl Write, name: &str, alg: &str, key: &str) -> Result<()> {
    use ring::{
        hmac,
        rand::{SecureRandom, SystemRandom},
    };
    let mut salt = [0u8; 20];
    SystemRandom::new()
        .fill(&mut salt)
        .map_err(|_| anyhow::anyhow!("Could not create host salt."))?;
    let hash_key = hmac::Key::new(hmac::HMAC_SHA1_FOR_LEGACY_USE_ONLY, &salt);
    let digest = hmac::sign(&hash_key, name.as_bytes());
    writeln!(
        out,
        "|1|{}|{} {} {}",
        STANDARD.encode(salt),
        STANDARD.encode(digest.as_ref()),
        alg,
        key
    )?;
    Ok(())
}
fn jump_profile(p: &Profile) -> Result<Option<Profile>> {
    let Some((user, host, port)) = p.jump() else {
        return Ok(None);
    };
    // Bracketed IPv6 literals are valid in -J syntax but not as a bare hostname.
    let host = host.trim_start_matches('[').trim_end_matches(']');
    let jp = Profile::saved(&json!({
        "id": Uuid::new_v4().to_string(),
        "name": "jump host",
        "host": host,
        "user": user,
        "port": port,
        "auth": "agent",
        "key": "",
        "transport": "ssh",
        "options": {"timeout": p.options.timeout, "family": p.options.family}
    }))?;
    Ok(Some(jp))
}
#[derive(Clone, Serialize, Deserialize)]
pub struct Profile {
    pub id: String,
    pub name: String,
    pub host: String,
    pub user: String,
    pub port: u16,
    pub auth: String,
    pub key: String,
    #[serde(default = "crate::options::default_transport")]
    pub transport: String,
    #[serde(default)]
    pub options: crate::options::Options,
}
impl Profile {
    pub fn from(v: &Value) -> Result<Self> {
        let p = Self::saved(v)?;
        ensure!(
            !p.secure() || !p.user.trim().is_empty(),
            "Enter a username."
        );
        Ok(p)
    }
    // Imported profiles can defer the login name. Every network action uses from().
    pub fn saved(v: &Value) -> Result<Self> {
        let mut p: Self = serde_json::from_value(v.clone())?;
        p.host = p.host.to_ascii_lowercase();
        ensure!(
            Uuid::parse_str(&p.id).is_ok() && p.name.len() <= 300,
            "Invalid session name."
        );
        p.validate_options()?;
        if p.transport == "local" {
            p.host = p.options.shell.clone()
        }
        ensure!(
            p.port > 0
                && !p.host.is_empty()
                && !p.host.starts_with('-')
                && p.host.len() < 256
                && p.host
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b".-_:".contains(&b))
                && (!p.host.contains(':') || p.host.parse::<std::net::Ipv6Addr>().is_ok()),
            "Enter a valid single hostname or IP address."
        );
        if !p.secure() {
            p.key.clear();
            p.user.clear();
            p.auth = "agent".into();
            return Ok(p);
        }
        ensure!(
            (p.user.is_empty() || !p.user.trim().is_empty())
                && p.user.len() < 256
                && !p.user.starts_with('-')
                && !p.user.chars().any(char::is_control),
            "Enter a username."
        );
        ensure!(
            matches!(
                p.auth.as_str(),
                "password" | "key" | "agent" | "interactive"
            ),
            "Choose an authentication method."
        );
        if p.auth == "key" {
            ensure!(
                Path::new(&p.key).is_absolute()
                    && p.key.as_bytes().get(1) == Some(&b':')
                    && !p.key.contains('%'),
                "Choose an OpenSSH key on a local drive."
            );
        } else {
            p.key.clear()
        }
        Ok(p)
    }
    pub(crate) fn endpoint(&self) -> String {
        if self.port == 22 {
            self.host.clone()
        } else {
            format!("[{}]:{}", self.host, self.port)
        }
    }
}
fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
        * 1000
}
fn pin(line: &str, source: &str) -> Option<Value> {
    let mut parts = line.split_whitespace();
    let h = parts.next()?;
    let (marker, host) = if h.starts_with('@') {
        (h, parts.next()?)
    } else {
        ("", h)
    };
    let algorithm = parts.next()?;
    let key = parts.next()?;
    if host.starts_with('#')
        || !algorithm
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-@._".contains(&b))
    {
        return None;
    }
    let fingerprint = format!(
        "SHA256:{}",
        STANDARD_NO_PAD.encode(Sha256::digest(STANDARD.decode(key).ok()?))
    );
    Some(
        json!({"endpoint":host,"algorithm":algorithm,"fingerprint":fingerprint,"key":key,"source":source,"marker":marker,"added":now()}),
    )
}
fn imports() -> Vec<Value> {
    #[cfg(feature = "fixture")]
    let dir = PathBuf::from(std::env::var("MOON_TEST").unwrap());
    #[cfg(not(feature = "fixture"))]
    let dir = PathBuf::from(std::env::var_os("USERPROFILE").unwrap_or_default());
    let mut entries = Vec::new();
    for file in ["known_hosts", "known_hosts2"] {
        if let Ok(bytes) = std::fs::read(dir.join(".ssh").join(file)) {
            for line in String::from_utf8_lossy(&bytes).lines() {
                if let Some(mut item) = pin(line, file) {
                    item["added"] = Value::Null;
                    entries.push(item)
                }
            }
        }
    }
    entries
}
pub fn dashboard(db: &Db) -> Result<Value> {
    let mut all: Vec<Value> = db
        .get(HOSTS)?
        .as_object()
        .context("Bad host data")?
        .values()
        .cloned()
        .collect();
    all.extend(imports());
    Ok(json!(all))
}
// Stop the transport immediately after the library verifies the exchange signature.
// No username, agent, key file or password is available to this handler.
struct KeyCheck(String);
#[derive(Debug)]
enum CheckEnd {
    Key(Value),
    Failed(russh::Error),
}
impl From<russh::Error> for CheckEnd {
    fn from(err: russh::Error) -> Self {
        Self::Failed(err)
    }
}
impl russh::client::Handler for KeyCheck {
    type Error = CheckEnd;
    async fn check_server_key(
        &mut self,
        key: &russh::keys::PublicKeyOrCertificate,
    ) -> std::result::Result<bool, CheckEnd> {
        if let russh::keys::PublicKeyOrCertificate::PublicKey { key, .. } = key {
            if let Ok(encoded) = key.to_openssh() {
                if let Some(item) = pin(&format!("{} {}", self.0, encoded), "MoonTerm") {
                    return Err(CheckEnd::Key(item));
                }
            }
        }
        Ok(false)
    }
}
fn destination(host: &str, port: u16) -> crate::proxy::Dest<'_> {
    match host.parse() {
        Ok(ip) => crate::proxy::Dest::Ip(ip, port),
        Err(_) => crate::proxy::Dest::Domain(host, port),
    }
}

// OpenSSH connects only to this per-session loopback port. Each authorised
// child gets one stream to the same pinned destination. Proxy credentials
// never enter the child environment, command line or a temporary file.
struct Relay {
    port: u16,
    permits: Arc<Mutex<std::collections::HashMap<u32, std::time::Instant>>>,
    task: tokio::task::JoinHandle<()>,
}
impl Drop for Relay {
    fn drop(&mut self) {
        self.task.abort();
    }
}
impl Relay {
    fn open(p: &Profile) -> Result<Option<Self>> {
        let Some(spec) = crate::options::parse_proxy(&p.options.proxy)? else {
            return Ok(None);
        };
        ensure!(p.options.jump.is_empty(), "Choose a proxy or a jump host, not both.");
        let socket = std::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))?;
        socket.set_nonblocking(true)?;
        let listener = tokio::net::TcpListener::from_std(socket)?;
        let port = listener.local_addr()?.port();
        let limit = Duration::from_secs(p.options.timeout.into());
        let host = Arc::new(p.host.clone());
        let target_port = p.port;
        let spec = Arc::new(spec);
        let permits = Arc::new(Mutex::new(std::collections::HashMap::<u32, std::time::Instant>::new()));
        let children = permits.clone();
        let task = tokio::spawn(async move {
            // Dropping this set aborts outstanding dials and active streams.
            let mut streams = tokio::task::JoinSet::new();
            while let Ok((mut client, peer)) = listener.accept().await {
                while streams.try_join_next().is_some() {}
                if !peer.ip().is_loopback() || streams.len() >= 32 {
                    continue;
                }
                let children = children.clone();
                let spec = spec.clone();
                let host = host.clone();
                streams.spawn(async move {
                    // The TCP handshake can finish before spawn returns a PID.
                    let mut allowed = false;
                    for _ in 0..20 {
                        let Ok(pid) = tokio::task::spawn_blocking(move || {
                            crate::pc::relay_owner(peer.port(), port)
                        }).await else { return };
                        if let Some(pid) = pid {
                            if children.lock().unwrap().remove(&pid)
                                .is_some_and(|expires| expires > std::time::Instant::now()) {
                                allowed = true;
                                break;
                            }
                        }
                        tokio::time::sleep(Duration::from_millis(25)).await;
                    }
                    if !allowed { return; }
                    let dest = destination(&host, target_port);
                    if let Ok(Ok(mut upstream)) = tokio::time::timeout(
                        limit, crate::proxy::connect(&spec, &dest)
                    ).await {
                        let _ = client.set_nodelay(true);
                        let _ = upstream.set_nodelay(true);
                        let _ = tokio::io::copy_bidirectional(&mut client, &mut upstream).await;
                    }
                });
            }
        });
        Ok(Some(Self { port, permits, task }))
    }
    fn permit(&self, pid: Option<u32>) -> Result<()> {
        let pid = pid.context("Could not identify the OpenSSH process for proxy routing.")?;
        let now = std::time::Instant::now();
        let mut permits = self.permits.lock().unwrap();
        permits.retain(|_, expiry| *expiry > now);
        permits.insert(pid, now + Duration::from_secs(15));
        Ok(())
    }
}

fn route(p: &Profile, relay: Option<&Relay>) -> (String, u16, &'static str) {
    if let Some(relay) = relay {
        return ("127.0.0.1".into(), relay.port, "inet");
    }
    let family = match p.options.family.as_str() {
        "ipv4" => "inet",
        "ipv6" => "inet6",
        _ => "any",
    };
    (p.host.clone(), p.port, family)
}

async fn handshake(p: &Profile, known: &[Value]) -> Result<Value> {
    use russh::{client, keys::Algorithm, Error};
    use tokio::{
        net::{lookup_host, TcpStream},
        time::{timeout_at, Instant},
    };
    let endpoint = p.endpoint();
    let limit = Duration::from_secs(p.options.timeout.into());
    let end = Instant::now() + limit;
    // Only the proxy resolves the destination when a relay is configured.
    let relay = crate::options::parse_proxy(&p.options.proxy)?;
    let socket = if let Some(spec) = relay.as_ref() {
        ensure!(p.options.jump.is_empty(), "Choose a proxy or a jump host, not both.");
        timeout_at(end, crate::proxy::connect(spec, &destination(&p.host, p.port)))
            .await.context("Proxy connection timed out.")??
    } else {
        let addresses: Vec<_> = timeout_at(end, lookup_host((p.host.as_str(), p.port)))
            .await
            .with_context(|| {
                format!("DNS lookup timed out for {endpoint}. Check the hostname and DNS settings.")
            })?
            .with_context(|| {
                format!("Cannot resolve {endpoint}. Check the hostname and DNS settings.")
            })?
            .filter(|addr| match p.options.family.as_str() {
                "ipv4" => addr.is_ipv4(),
                "ipv6" => addr.is_ipv6(),
                _ => true,
            })
            .collect();
        ensure!(!addresses.is_empty(),"No address for {endpoint} matches the selected address family. Choose Auto in Connection settings.");
        timeout_at(end, TcpStream::connect(&addresses[..]))
            .await
            .with_context(|| {
                format!(
                    "Could not reach {endpoint} within {} seconds. Check the port, network and VPN.",
                    limit.as_secs()
                )
            })?
            .map_err(|e| match e.kind() {
                std::io::ErrorKind::ConnectionRefused => anyhow::anyhow!(
                    "Connection refused by {endpoint}. Check which port the SSH service uses."
                ),
                _ => {
                    anyhow::anyhow!("Could not reach {endpoint}. Check the port, network and VPN. {e}")
                }
            })?
    };
    let mut config = client::Config {
        inactivity_timeout: Some(limit),
        ..Default::default()
    };
    // Prefer post-quantum hybrid key exchange. ML-KEM-1024 with NIST P-384 comes first,
    // then ML-KEM-768 hybrids, before the classical algorithms. The library's default
    // client list omits the NIST-curve ML-KEM hybrids, so add them explicitly. Servers that
    // do not offer post-quantum key exchange still negotiate the strongest shared algorithm.
    {
        use russh::kex::{
            MLKEM1024NISTP384_SHA384, MLKEM768NISTP256_SHA256, MLKEM768X25519_SHA256,
        };
        let order = [
            MLKEM1024NISTP384_SHA384,
            MLKEM768X25519_SHA256,
            MLKEM768NISTP256_SHA256,
        ];
        let kex = config.preferred.kex.to_mut();
        for name in order {
            if !kex.contains(&name) {
                kex.push(name);
            }
        }
        kex.sort_by_key(|name| order.iter().position(|pq| pq == name).unwrap_or(order.len()));
    }
    let algorithms = config.preferred.key.to_mut();
    algorithms.retain(|a| {
        matches!(
            a,
            Algorithm::Ed25519 | Algorithm::Ecdsa { .. } | Algorithm::Rsa { hash: Some(_) }
        )
    });
    // An existing pin takes priority even when the server also offers a newer key type.
    algorithms.sort_by_key(|a| {
        let name = if matches!(a, Algorithm::Rsa { .. }) {
            "ssh-rsa"
        } else {
            a.as_str()
        };
        (
            !known.iter().any(|old| old["algorithm"] == name),
            match a {
                Algorithm::Ed25519 => 0,
                Algorithm::Rsa { .. } => 2,
                _ => 1,
            },
        )
    });
    let exchange = client::connect_stream(Arc::new(config), socket, KeyCheck(endpoint.clone()));
    let reason = match timeout_at(end,exchange).await {
        Ok(Err(CheckEnd::Key(item))) => return Ok(item),
        Ok(Err(CheckEnd::Failed(Error::NoCommonAlgo { .. }))) => "The client and server could not agree on SSH algorithms. Check the server's supported algorithms.",
        Ok(Err(CheckEnd::Failed(Error::WrongServerSig))) => "The server signature is invalid. Stop and verify the server with your administrator.",
        Ok(Err(CheckEnd::Failed(Error::Version))) => "The service did not return a valid SSH version. Check the SSH port.",
        Err(_) => "The port opened but the SSH handshake timed out. Check the port or increase the connection timeout.",
        _ => "The port opened but SSH key exchange did not finish. Check that this is a direct SSH port and whether the server limits new connections.",
    };
    bail!("{endpoint} — {reason} No credentials were sent.")
}

#[cfg(test)]
#[test]
fn distinguish_address_family_refusal_and_non_ssh_port() {
    let mut profile=Profile::from(&json!({"id":Uuid::new_v4().to_string(),"name":"Local test","host":"127.0.0.1","user":"example","port":22,"key":"","auth":"agent"})).unwrap();
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(async {
            let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
                .await
                .unwrap();
            profile.port = listener.local_addr().unwrap().port();
            profile.options.family = "ipv6".into();
            assert!(handshake(&profile, &[])
                .await
                .unwrap_err()
                .to_string()
                .contains("address family"));
            profile.options.family = "ipv4".into();
            let worker = tokio::spawn(async move {
                use tokio::io::AsyncWriteExt;
                let (mut socket, _) = listener.accept().await.unwrap();
                socket
                    .write_all(b"HTTP/1.1 400 Bad Request\r\n\r\n")
                    .await
                    .unwrap();
            });
            assert!(handshake(&profile, &[])
                .await
                .unwrap_err()
                .to_string()
                .contains("No credentials"));
            worker.await.unwrap();
            assert!(handshake(&profile, &[])
                .await
                .unwrap_err()
                .to_string()
                .contains("refused"));
        });
}

#[cfg(not(feature = "fixture"))]
async fn openssh_known(endpoint: &str) -> Result<Vec<Value>> {
    let mut known = Vec::new();
    let path = PathBuf::from(std::env::var("USERPROFILE")?)
        .join(".ssh")
        .join("known_hosts");
    if path.is_file() {
        let found = Command::new(exe("ssh-keygen"))
            .kill_on_drop(true)
            .args(["-F", endpoint, "-f"])
            .arg(path)
            .creation_flags(NO_WINDOW)
            .stdin(Stdio::null())
            .output()
            .await?;
        let matches = String::from_utf8_lossy(&found.stdout)
            .lines()
            .filter_map(|l| pin(l, "known_hosts"))
            .collect::<Vec<_>>();
        ensure!(
            !matches.iter().any(|m| m["marker"] == "@revoked"),
            "An OpenSSH revocation exists for this host. Connection stopped."
        );
        known.extend(matches.into_iter().filter(|m| m["marker"] == ""));
    }
    Ok(known)
}
fn pin_state(known: &[Value], candidate: &Value) -> &'static str {
    if known
        .iter()
        .any(|old| old["fingerprint"] == candidate["fingerprint"])
    {
        "trusted"
    } else if known.is_empty() {
        "new"
    } else {
        "changed"
    }
}
pub async fn probe(p: &Profile, saved: Value) -> Result<Value> {
    let endpoint = p.endpoint();
    let mut known: Vec<Value> = Vec::new();
    if !saved[&endpoint].is_null() {
        known.push(saved[&endpoint].clone())
    }
    #[cfg(not(feature = "fixture"))]
    {
        if known.is_empty() {
            known.extend(openssh_known(&endpoint).await?);
        }
    }
    let mut candidate = handshake(p, &known).await?;
    let state = pin_state(&known, &candidate);
    if state == "trusted" && !saved[&endpoint].is_null() {
        candidate = saved[&endpoint].clone()
    }
    // Verify the jump host key too when a jump host is configured.
    let mut jump = Value::Null;
    let mut jump_state = "";
    if let Some(jp) = jump_profile(p)? {
        let jendpoint = jp.endpoint();
        let mut jknown: Vec<Value> = Vec::new();
        if !saved[&jendpoint].is_null() {
            jknown.push(saved[&jendpoint].clone())
        }
        #[cfg(not(feature = "fixture"))]
        {
            if jknown.is_empty() {
                jknown.extend(openssh_known(&jendpoint).await?);
            }
        }
        let mut jpin = handshake(&jp, &jknown).await?;
        jump_state = pin_state(&jknown, &jpin);
        if jump_state == "trusted" && !saved[&jendpoint].is_null() {
            jpin = saved[&jendpoint].clone()
        }
        jump = json!({"endpoint": jendpoint, "pin": jpin, "old": jknown.first()});
    }
    Ok(json!({"state":state,"endpoint":endpoint,"pin":candidate,"old":known.first(),"jump":jump,"jumpState":jump_state}))
}

// Negotiated algorithms of the configured OpenSSH client for this endpoint. The handshake
// stops before authentication, so the server sees no credentials.
pub async fn crypto_info(p: &Profile, pin: &Value, jump_pin: Option<&Value>) -> Result<Value> {
    ensure!(
        pin["endpoint"] == p.endpoint() && pin["key"].is_string(),
        "Verify the host key first."
    );
    let path = store::folder("Temp")?.join(format!("{}.pub", Uuid::new_v4()));
    let _public = PinFile(path.clone());
    let alg = s(pin, "algorithm");
    let allowed = if alg == "ssh-rsa" {
        "rsa-sha2-512,rsa-sha2-256"
    } else {
        alg
    };
    {
        use std::os::windows::fs::OpenOptionsExt;
        let mut out = std::fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .attributes(0x100)
            .open(&path)?;
        write_hashed_pin(&mut out, &p.host, alg, s(pin, "key"))?;
        if let (Some(jpin), Some(lookup)) = (jump_pin, p.jump_endpoint()) {
            if jpin["key"].is_string() {
                write_hashed_pin(&mut out, &lookup, s(jpin, "algorithm"), s(jpin, "key"))?;
            }
        }
    }
    let identity = path.to_string_lossy().replace('\\', "/");
    let relay = Relay::open(p)?;
    let (host, port, family) = route(p, relay.as_ref());
    let mut args = vec![
        "-p".to_string(),
        port.to_string(),
        "-l".to_string(),
        p.user.clone(),
        "-vv".to_string(),
        "-oStrictHostKeyChecking=yes".to_string(),
        format!("-oHostKeyAlias={}", p.host),
        format!("-oUserKnownHostsFile=\"{identity}\""),
        "-oGlobalKnownHostsFile=NUL".to_string(),
        format!("-oHostKeyAlgorithms={allowed}"),
        "-oUpdateHostKeys=no".to_string(),
        "-oCheckHostIP=no".to_string(),
        format!("-oConnectTimeout={}", p.options.timeout),
        format!("-oAddressFamily={family}"),
        "-oBatchMode=yes".to_string(),
        "-oPreferredAuthentications=none".to_string(),
        "-oNumberOfPasswordPrompts=0".to_string(),
        "-oClearAllForwardings=yes".to_string(),
    ];
    if let Some(target) = p.jump_target() {
        args.push("-J".to_string());
        args.push(target);
    }
    if relay.is_some() {
        args.extend(["-F".into(), "none".into()]);
    }
    args.push(host);
    let mut child = Command::new(exe("ssh"))
        .args(&args)
        .creation_flags(NO_WINDOW)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()?;
    if let Some(r) = &relay {
        r.permit(child.id())?;
    }
    let mut stderr = child.stderr.take().unwrap();
    let limit = Duration::from_secs(p.options.timeout as u64 + 5);
    let mut text = Vec::new();
    let _ = tokio::time::timeout(limit, stderr.read_to_end(&mut text)).await;
    let _ = child.kill().await;
    let text = String::from_utf8_lossy(&text);
    let mut info = json!({"kex":"","hostKey":"","cipherRx":"","macRx":"","cipherTx":"","macTx":"","pq":false});
    for line in text.lines() {
        let pick = |key: &str| -> Option<String> {
            line.split_once(key).map(|(_, v)| v.trim().to_string())
        };
        if let Some(v) = pick("kex: algorithm:") {
            let kex = v.split_whitespace().next().unwrap_or("").to_string();
            info["pq"] = json!(kex.starts_with("mlkem") || kex.starts_with("sntrup"));
            info["kex"] = json!(kex);
        } else if let Some(v) = pick("kex: host key algorithm:") {
            info["hostKey"] = json!(v.split_whitespace().next().unwrap_or(""));
        } else if let Some(v) = pick("kex: server->client cipher:") {
            let mut parts = v.split_whitespace();
            info["cipherRx"] = json!(parts.next().unwrap_or(""));
            if let Some(mac) = v.split_once("MAC:") {
                info["macRx"] = json!(mac.1.trim());
            }
        } else if let Some(v) = pick("kex: client->server cipher:") {
            let mut parts = v.split_whitespace();
            info["cipherTx"] = json!(parts.next().unwrap_or(""));
            if let Some(mac) = v.split_once("MAC:") {
                info["macTx"] = json!(mac.1.trim());
            }
        }
    }
    ensure!(
        info["kex"].as_str().is_some_and(|k| !k.is_empty()),
        "The SSH handshake did not complete. Check the host, port and network."
    );
    Ok(info)
}

// The executable doubles as a one-shot OpenSSH askpass helper. Only an encrypted
// value is inherited, never a password argument, log line or plaintext file.
pub fn askpass() -> bool {
    let Ok(cipher) = std::env::var("MOONTERM_ONESHOT") else {
        return false;
    };
    if let Some(prompt) = std::env::args().nth(1) {
        let message = prompt.to_ascii_lowercase();
        let key = std::env::var("MOONTERM_METHOD").unwrap_or_default() == "key";
        if (key && message.contains("passphrase for key"))
            || (!key && message.trim_end().ends_with("password:"))
        {
            if let Ok(secret) = store::unseal(&cipher) {
                let mut out = std::io::stdout().lock();
                let _ = out.write_all(&secret);
                let _ = out.write_all(b"\n");
                let _ = out.flush();
            }
        }
    }
    true
}
// Each request holds its original channel until it finishes. A new session
// can replace a failed SFTP channel without changing the shell's PTY.
#[derive(Default)]
pub struct FileSlot(Mutex<Option<Arc<SftpSession>>>);
impl FileSlot {
    pub fn get(&self) -> Option<Arc<SftpSession>> {
        self.0.lock().unwrap().clone()
    }
}
pub struct Link {
    relay: Option<Relay>,
    command: Vec<String>,
    environment: Vec<(String, String)>,
    host: String,
    master: Option<Mutex<Box<dyn MasterPty + Send>>>,
    input: Option<Mutex<Box<dyn Write + Send>>>,
    killer: Mutex<Option<Box<dyn ChildKiller + Send + Sync>>>,
    process: Mutex<Option<Child>>,
    pub files: FileSlot,
    file_timeout: Duration,
    opening_files: tokio::sync::Mutex<()>,
    combined: bool,
    pub closed: AtomicBool,
    _pin: PinFile,
}
struct PinFile(PathBuf);
impl Drop for PinFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}
impl Link {
    pub async fn block(&self, m: &Value) -> Result<Value> {
        ensure!(self.master.is_some(), "Blocks require an SSH terminal.");
        let code = s(m, "command");
        let dir = s(m, "cwd");
        ensure!(
            !code.trim().is_empty() && code.len() < 16000 && !code.contains('\0'),
            "Enter a command under 16 KiB."
        );
        ensure!(
            !dir.chars().any(char::is_control),
            "Invalid working directory."
        );
        let text = if dir.is_empty() || dir == "~" {
            code.to_string()
        } else {
            ensure!(dir.starts_with('/'), "Use an absolute POSIX directory.");
            format!("cd '{}' || exit 1\n{}", dir.replace('\'', "'\"'\"'"), code)
        };
        let mut cmd = Command::new(exe("ssh"));
        cmd.args(&self.command)
            .envs(self.environment.iter().map(|(a, b)| (a, b)));
        if self.environment.is_empty() {
            cmd.arg("-oBatchMode=yes");
        }
        // The shared channel arguments exclude the terminal's port forwards.
        let start = std::time::Instant::now();
        let mut child = cmd
            .args(["-T", &self.host, &text])
            .creation_flags(NO_WINDOW)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .spawn()?;
        if let Some(r) = &self.relay {
            r.permit(child.id())?;
        }
        async fn capture(mut stream: impl tokio::io::AsyncRead + Unpin) -> Result<String> {
            let mut output = Vec::new();
            let mut buf = [0u8; 8192];
            let mut cut = false;
            loop {
                let n = stream.read(&mut buf).await?;
                if n == 0 {
                    break;
                }
                if output.len() + n <= 1024 * 1024 {
                    output.extend(&buf[..n])
                } else {
                    cut = true
                }
            }
            let mut output = String::from_utf8_lossy(&output).into_owned();
            if cut {
                output.push_str("\n[Output truncated at 1 MiB]")
            }
            Ok(output)
        }
        let out = tokio::spawn(capture(child.stdout.take().unwrap()));
        let err = tokio::spawn(capture(child.stderr.take().unwrap()));
        let status = loop {
            if self.closed.load(Ordering::SeqCst) || start.elapsed() > Duration::from_secs(300) {
                let _ = child.kill().await;
                bail!("Command channel closed. Verify the remote process before retrying.")
            }
            if let Some(status) = child.try_wait()? {
                break status;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        };
        Ok(
            json!({"code":status.code().unwrap_or(255),"output":out.await??,"error":err.await??,"duration":start.elapsed().as_millis()}),
        )
    }
    pub fn close(&self) {
        if self.closed.swap(true, Ordering::SeqCst) {
            return;
        }
        if let Some(r) = &self.relay {
            r.task.abort();
        }
        if let Some(mut child) = self.process.lock().unwrap().take() {
            let _ = child.start_kill();
        }
        self.files.0.lock().unwrap().take();
        if let Some(mut killer) = self.killer.lock().unwrap().take() {
            let _ = killer.kill();
        }
    }
    pub fn write(&self, data: &str) -> Result<()> {
        let mut w = self
            .input
            .as_ref()
            .context("No interactive shell in file-only sessions.")?
            .lock()
            .unwrap();
        w.write_all(data.as_bytes())?;
        w.flush()?;
        Ok(())
    }
    pub fn resize(&self, m: &Value) -> Result<()> {
        let Some(master) = &self.master else {
            return Ok(());
        };
        master.lock().unwrap().resize(PtySize {
            rows: m["rows"].as_u64().unwrap_or(30).clamp(2, 600) as u16,
            cols: m["cols"].as_u64().unwrap_or(100).clamp(2, 1000) as u16,
            pixel_height: 0,
            pixel_width: 0,
        })
    }
}
impl Drop for Link {
    fn drop(&mut self) {
        self.close()
    }
}
#[derive(Debug)]
pub struct SignInRejected(&'static str);
impl std::fmt::Display for SignInRejected {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.0)
    }
}
impl std::error::Error for SignInRejected {}

fn password_refusal(message: &str, root: bool, terminal: bool) -> SignInRejected {
    let methods = message.lines().rev().find_map(|line| {
        line.rsplit_once("permission denied (")?.1.trim_end().strip_suffix(").")
    });
    if let Some(methods) = methods {
        let offers = |name| methods.split(',').any(|m| m.trim() == name);
        if !offers("password") {
            if offers("keyboard-interactive") && terminal {
                return SignInRejected("SSH sign-in was refused. The server offers interactive sign-in instead of direct password login. Select OpenSSH prompt, then Connect.");
            }
            if offers("publickey") {
                return SignInRejected("SSH sign-in was refused. The server offers a key, but no direct password login for this user. Choose a private key or another account.");
            }
        } else if root {
            return SignInRejected("SSH sign-in was refused. Check the password or use your regular account. The server may restrict root login.");
        } else {
            return SignInRejected("SSH sign-in was refused. Check the username and password. MoonTerm did not retry.");
        }
    }
    SignInRejected("SSH sign-in was refused. Check the account and sign-in method. MoonTerm did not retry.")
}

#[test]
fn password_rejection_guidance() {
    let key = "sftp could not start. user@host: permission denied (publickey).";
    let interactive = "permission denied (publickey,keyboard-interactive).";
    let password = "permission denied (publickey,password).";
    assert!(password_refusal(key, true, true).0.contains("private key"));
    assert!(password_refusal(interactive, true, true).0.contains("OpenSSH prompt"));
    assert!(!password_refusal(interactive, false, false).0.contains("OpenSSH prompt"));
    assert!(password_refusal(password, true, true).0.contains("root"));
    assert!(!password_refusal(password, false, true).0.contains("root"));
    assert!(!password_refusal("permission denied", true, true).0.contains("root"));
}

pub struct Pending {
    pub link: Arc<Link>,
    password_root: Option<bool>,
    file_cmd: Option<Command>,
    shell: Option<PendingShell>,
    prompt: bool,
}
struct PendingShell {
    reader: Box<dyn Read + Send>,
    slave: Box<dyn portable_pty::SlavePty + Send>,
    command: CommandBuilder,
}
pub fn start(
    p: Profile,
    pin: &Value,
    jump_pin: Option<&Value>,
    secret: &str,
    saved_password: Option<String>,
    limit_agent: bool,
    tab_password: bool,
) -> Result<Pending> {
    ensure!(
        pin["endpoint"] == p.endpoint() && pin["key"].is_string(),
        "Verify the host key first."
    );
    let path = store::folder("Temp")?.join(format!("{}.pub", Uuid::new_v4()));
    // Keep the address out of the temporary file while showing the real host in prompts.
    let public = PinFile(path.clone());
    let alg = s(pin, "algorithm");
    let allowed = if alg == "ssh-rsa" {
        "rsa-sha2-512,rsa-sha2-256"
    } else {
        alg
    };
    use std::os::windows::fs::OpenOptionsExt;
    let mut out = std::fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .attributes(0x100)
        .open(&path)?;
    // OpenSSH's hashed known_hosts format uses a fresh 20-byte salt and HMAC-SHA1.
    write_hashed_pin(&mut out, &p.host, alg, s(pin, "key"))?;
    if let Some(target) = p.jump_target() {
        let jpin = jump_pin.context("Verify the jump host key first.")?;
        let lookup = p.jump_endpoint().context("Invalid jump host.")?;
        ensure!(
            jpin["endpoint"] == lookup && jpin["key"].is_string(),
            "Verify the jump host key first."
        );
        write_hashed_pin(&mut out, &lookup, s(jpin, "algorithm"), s(jpin, "key"))?;
        let _ = target;
    }
    drop(out);
    let identity = path.to_string_lossy().replace('\\', "/");
    let relay = Relay::open(&p)?;
    let (host, port, family) = route(&p, relay.as_ref());
    let args = vec![
        "-p".to_owned(),
        port.to_string(),
        "-l".into(),
        p.user.clone(),
        "-oStrictHostKeyChecking=yes".into(),
        format!("-oHostKeyAlias={}", p.host),
        format!("-oUserKnownHostsFile=\"{identity}\""),
        "-oGlobalKnownHostsFile=NUL".into(),
        format!("-oHostKeyAlgorithms={allowed}"),
        "-oUpdateHostKeys=no".into(),
        "-oCheckHostIP=no".into(),
        format!("-oConnectTimeout={}", p.options.timeout),
        format!("-oServerAliveInterval={}", p.options.keep_alive),
        format!("-oServerAliveCountMax={}", p.options.missed),
        format!(
            "-oCompression={}",
            if p.options.compression { "yes" } else { "no" }
        ),
        format!("-oAddressFamily={family}"),
        "-oNumberOfPasswordPrompts=1".into(),
        "-oPermitLocalCommand=no".into(),
        "-oControlMaster=no".into(),
        "-oControlPath=none".into(),
        "-oForwardAgent=no".into(),
    ];
    let mut args = args;
    let forwards = p.forward_args();
    if let Some(target) = p.jump_target() {
        args.push("-J".into());
        args.push(target);
    }
    if limit_agent && matches!(p.auth.as_str(), "agent" | "interactive") {
        // Restrict agent offers to configured identities. Leave the agent and its keys untouched.
        args.push("-oIdentitiesOnly=yes".into());
    }
    if p.auth == "agent" {
        args.push("-oPreferredAuthentications=publickey".into());
    }
    if p.auth == "key" {
        ensure!(Path::new(&p.key).is_file(), "Private key not found.");
        args.extend([
            "-oIdentitiesOnly=yes".into(),
            "-oPreferredAuthentications=publickey".into(),
            "-i".into(),
            p.key,
        ]);
    }
    if tab_password {
        ensure!(
            p.auth == "interactive" && matches!(p.transport.as_str(), "ssh" | "terminal")
                && secret.is_empty() && saved_password.is_none(),
            "Enter the password only at the SSH terminal prompt."
        );
    } else if p.auth == "password" {
        ensure!(
            !secret.is_empty() || saved_password.is_some(),
            "Enter your password or use the OpenSSH prompt."
        );
    }
    if tab_password || p.auth == "password" {
        args.extend([
            "-oPreferredAuthentications=password".into(),
            "-oPasswordAuthentication=yes".into(),
            "-oBatchMode=no".into(),
            "-oPubkeyAuthentication=no".into(),
            "-oIdentityAgent=none".into(),
        ]);
    }
    if secret.is_empty() && saved_password.is_none() && p.auth != "interactive" {
        args.push("-oBatchMode=yes".into());
    }
    let mut shell = CommandBuilder::new(exe("ssh"));
    let mut file_cmd = Command::new(exe("ssh"));
    // Keep user and system OpenSSH config from redirecting the loopback hop.
    #[cfg(not(feature = "fixture"))]
    if relay.is_some() {
        args.extend(["-F".into(), "none".into()]);
    }
    #[cfg(feature = "fixture")]
    {
        args.extend(["-F".into(), "none".into(), "-oIdentityAgent=none".into()]);
    }
    shell.args(&args);
    // Only the interactive shell owns the forwarding listeners. SFTP, retries
    // and block commands must never try to bind those ports a second time.
    if forwards.is_empty() {
        shell.arg("-oClearAllForwardings=yes");
    } else {
        shell.args(&forwards);
        shell.arg("-oExitOnForwardFailure=yes");
    }
    let mut file_args = args;
    file_args.push("-oClearAllForwardings=yes".into());
    file_cmd.args(&file_args);
    shell.env("TERM", &p.options.term);
    if tab_password {
        shell.env("SSH_ASKPASS_REQUIRE", "never");
    }
    let mut environment = vec![];
    // While the vault is unlocked, the askpass helper receives the derived key for this
    // connection only, so it can open sealed logins without reading the passphrase.
    if let Some(key) = store::unlocked_key_b64() {
        shell.env("MOONTERM_VAULT_KEY", &key);
        file_cmd.env("MOONTERM_VAULT_KEY", &key);
        environment.push(("MOONTERM_VAULT_KEY".to_owned(), key));
    }
    if !secret.is_empty() || saved_password.is_some() {
        let cipher = match saved_password {
            Some(cipher) => {
                ensure!(
                    p.auth == "password" && secret.is_empty(),
                    "Invalid saved login."
                );
                cipher
            }
            None => store::seal_oneshot(secret.as_bytes())?,
        };
        for (k, v) in [
            (
                "SSH_ASKPASS",
                std::env::current_exe()?.to_string_lossy().into_owned(),
            ),
            ("SSH_ASKPASS_REQUIRE", "force".into()),
            ("DISPLAY", "moonterm".into()),
            ("MOONTERM_METHOD", p.auth.clone()),
            ("MOONTERM_ONESHOT", cipher),
        ] {
            shell.env(k, &v);
            file_cmd.env(k, &v);
            environment.push((k.to_owned(), v));
        }
    } else if p.auth == "interactive" {
        file_cmd.arg("-oBatchMode=yes");
    }
    shell.args(["-tt", &host]);
    file_cmd
        .args(["-s", &host, "sftp"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .creation_flags(NO_WINDOW)
        .kill_on_drop(true);
    let mut interactive = None;
    let (master, input) = if p.transport != "sftp" {
        let pair = portable_pty::native_pty_system().openpty(PtySize {
            rows: 30,
            cols: 100,
            pixel_height: 0,
            pixel_width: 0,
        })?;
        let reader = pair.master.try_clone_reader()?;
        let input = pair.master.take_writer()?;
        interactive = Some(PendingShell {
            reader,
            slave: pair.slave,
            command: shell,
        });
        (Some(Mutex::new(pair.master)), Some(Mutex::new(input)))
    } else {
        (None, None)
    };
    let link = Arc::new(Link {
        command: file_args,
        environment,
        host,
        relay,
        master,
        input,
        killer: Mutex::new(None),
        process: Mutex::new(None),
        files: FileSlot::default(),
        file_timeout: Duration::from_secs(p.options.timeout as u64 + 12),
        opening_files: tokio::sync::Mutex::new(()),
        combined: p.transport == "ssh",
        closed: AtomicBool::new(false),
        _pin: public,
    });
    Ok(Pending {
        link,
        password_root: (p.auth == "password").then_some(p.user == "root"),
        shell: interactive,
        prompt: p.auth == "interactive",
        file_cmd: (p.transport == "sftp" || (p.transport == "ssh" && p.auth != "interactive"))
            .then_some(file_cmd),
    })
}
impl Pending {
    pub async fn activate(
        self,
        app: AppHandle,
        id: String,
        pin: Value,
        watch_terminal: Option<Profile>,
    ) -> Result<Value> {
        let Pending {
            link,
            password_root,
            shell,
            file_cmd,
            prompt,
        } = self;
        // An unsuccessful sign-in must not start a second authentication attempt.
        // A server which explicitly rejects the SFTP subsystem can still offer a shell.
        let files = if let Some(command) = file_cmd {
            match link
                .open_files(app.clone(), id.clone(), command, Some(pin.clone()))
                .await
            {
                Ok(v) => v,
                Err(e) => {
                    let message = e.to_string().to_ascii_lowercase();
                    if message.contains("too many authentication failures") {
                        bail!(SignInRejected("The server stopped sign-in after too many authentication attempts. Select Password or one specific key before trying again."));
                    }
                    if message.contains("permission denied")
                        || message.contains("authentication failed")
                        || message.contains("no supported authentication methods")
                    {
                        if let Some(root) = password_root {
                            bail!(password_refusal(&message, root, link.combined));
                        }
                        bail!(SignInRejected("SSH sign-in was refused. Check the username and sign-in method. MoonTerm did not retry."));
                    }
                    if link.combined
                        && (message.contains("subsystem request failed")
                            || message.contains("subsystem not found")
                            || message.contains("subsystem disabled"))
                    {
                        json!({"fileError":"The server declined the SFTP subsystem. Terminal access is still available."})
                    } else {
                        return Err(e.context("Could not open the file channel. Check sign-in and server settings, or use SSH terminal only."));
                    }
                }
            }
        } else if prompt && link.combined {
            json!({"fileError":"Interactive sign-in opens only the terminal. Retry SFTP separately if a configured key is available."})
        } else {
            json!({"terminalOnly":true})
        };
        if let Some(PendingShell {
            mut reader,
            slave,
            command,
        }) = shell
        {
            let mut child = {
                let mut killer = link.killer.lock().unwrap();
                ensure!(!link.closed.load(Ordering::SeqCst), "Connection canceled.");
                let mut process = slave.spawn_command(command)?;
                if let Some(r) = &link.relay {
                    if let Err(e) = r.permit(process.process_id()) {
                        let _ = process.kill();
                        return Err(e);
                    }
                }
                *killer = Some(process.clone_killer());
                process
            };
            drop(slave);
            let app = app.clone();
            let id = id.clone();
            let _ = app.emit(
                "moon",
                json!({"kind":"terminal","session":id,"fingerprint":pin["fingerprint"]}),
            );
            let weak = Arc::downgrade(&link);
            let stream_app = app.clone();
            let stream_id = id.clone();
            thread::spawn(move || {
                let mut buffer = [0u8; 16384];
                while let Ok(n) = reader.read(&mut buffer) {
                    if n == 0 {
                        break;
                    }
                    if stream_app.emit("moon",json!({"kind":"data","session":stream_id,"bytes":STANDARD.encode(&buffer[..n])})).is_err(){break}
                }
            });
            // ConPTY may retain its output pipe until the master is released. Wait for
            // the ssh process independently so a refused login cannot look connected.
            thread::spawn(move || {
                let started = std::time::Instant::now();
                let result = child.wait().ok().map(|s| s.exit_code()).unwrap_or(255);
                if let Some(active) = weak.upgrade() {
                    if active.closed.load(Ordering::SeqCst) {
                        return;
                    }
                    active.close();
                    // A terminal-only connection has no SFTP success signal. An early exit
                    // can also mean a transport failure, so do not blame the credentials.
                    let mut reason = format!("OpenSSH exited with status {result}.");
                    let mut review = false;
                    if let Some(profile) = watch_terminal
                        .filter(|_| result == 255 && started.elapsed() < Duration::from_secs(30))
                    {
                        match app
                            .state::<crate::State>()
                            .db(|db| Ok(json!(db.pause_login(&profile)?)))
                        {
                            Ok(Value::Bool(true)) => {
                                review = true;
                                reason.push_str(" Sign-in unconfirmed. Automatic login paused. Check the connection and account.");
                            }
                            Err(_) => {
                                review = true;
                                reason.push_str(" Sign-in unconfirmed. Could not save the pause. Check the connection and account.");
                            }
                            _ => {}
                        }
                    }
                    let _ = app.emit(
                        "moon",
                        json!({"kind":"ended","session":id,"reason":reason,"review":review}),
                    );
                }
            });
        }
        Ok(files)
    }
}
impl Link {
    pub async fn repair(self: &Arc<Self>, app: AppHandle, id: String) -> Result<Value> {
        ensure!(
            self.combined,
            "Only combined SSH sessions have a separate file channel."
        );
        let mut cmd = Command::new(exe("ssh"));
        cmd.args(&self.command)
            .envs(self.environment.iter().map(|(k, v)| (k, v)));
        if self.environment.is_empty() {
            cmd.arg("-oBatchMode=yes");
        }
        cmd.args(["-s", &self.host, "sftp"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .creation_flags(NO_WINDOW)
            .kill_on_drop(true);
        self.open_files(app, id, cmd, None).await
    }
    pub async fn measure(&self) -> Result<Value> {
        let client = self.files.get().context("File channel unavailable.")?;
        let start = std::time::Instant::now();
        tokio::time::timeout(Duration::from_secs(10), client.canonicalize("."))
            .await
            .context("No SFTP reply within 10 seconds.")??;
        Ok(json!({"ms":start.elapsed().as_micros() as f64/1000.0}))
    }
    async fn open_files(
        self: &Arc<Self>,
        app: AppHandle,
        id: String,
        mut file_cmd: Command,
        pin: Option<Value>,
    ) -> Result<Value> {
        let link = self;
        let _guard = link
            .opening_files
            .try_lock()
            .context("A file channel is already starting.")?;
        ensure!(!link.closed.load(Ordering::Acquire), "Session has ended.");
        ensure!(
            link.files.get().is_none(),
            "File channel is already connected."
        );
        let (stream, stderr) = {
            let mut process = link.process.lock().unwrap();
            ensure!(!link.closed.load(Ordering::SeqCst), "Disconnected.");
            let mut client = file_cmd.spawn()?;
            if let Some(r) = &link.relay {
                r.permit(client.id())?;
            }
            let stream = tokio::io::join(client.stdout.take().unwrap(), client.stdin.take().unwrap());
            let stderr = client.stderr.take().unwrap();
            *process = Some(client);
            (stream, stderr)
        };
        drop(file_cmd);
        let errors = tokio::spawn(async move {
            let mut b = Vec::new();
            let _ = stderr.take(32768).read_to_end(&mut b).await;
            String::from_utf8_lossy(&b).trim().to_owned()
        });
        // A connection can serve transfers and multiple virtual files at once.
        // Bound speculative reads of large procfs socket tables per open handle.
        let config = russh_sftp::client::Config {
            max_concurrent_reads: 4,
            ..Default::default()
        };
        let opened = tokio::time::timeout(link.file_timeout, async {
            let session = SftpSession::new_with_config(stream, config).await?;
            session.set_timeout(40);
            let home = session.canonicalize(".").await?.to_str()?.to_owned();
            Ok::<_, anyhow::Error>((session, home))
        })
        .await;
        let (session, home) = match opened {
            Ok(Ok(open)) => open,
            failed => {
                if let Some(mut c) = link.process.lock().unwrap().take() {
                    let _ = c.start_kill();
                }
                let message = tokio::time::timeout(Duration::from_secs(1), errors)
                    .await
                    .ok()
                    .and_then(|x| x.ok())
                    .unwrap_or_default();
                if failed.is_err() {
                    bail!(
                        "SFTP did not respond within {} seconds.",
                        link.file_timeout.as_secs()
                    )
                }
                bail!("SFTP could not start. {message}")
            }
        };
        {
            let mut files = link.files.0.lock().unwrap();
            ensure!(!link.closed.load(Ordering::Acquire), "Session has ended.");
            *files = Some(Arc::new(session));
        }
        let files_only = link.master.is_none();
        if files_only {
            let _=app.emit("moon",json!({"kind":"terminal","session":id,"fingerprint":pin.as_ref().context("Missing host key.")?["fingerprint"]}));
        }
        // Watch only our own child process. No network heartbeat or login retry.
        let weak = Arc::downgrade(link);
        tauri::async_runtime::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_millis(700)).await;
                let Some(l) = weak.upgrade() else { break };
                if l.closed.load(Ordering::Acquire) {
                    break;
                }
                let mut child = l.process.lock().unwrap();
                if let Some(status) = child.as_mut().and_then(|p| p.try_wait().ok().flatten()) {
                    child.take();
                    l.files.0.lock().unwrap().take();
                    let kind = if files_only { "ended" } else { "fileEnded" };
                    let reason =
                        format!("SFTP closed with status {}.", status.code().unwrap_or(255));
                    let _ = app.emit("moon", json!({"kind":kind,"session":id,"reason":reason}));
                    break;
                }
            }
        });
        Ok(json!({"home":home}))
    }
}

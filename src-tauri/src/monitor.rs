// Fixed read-only Linux telemetry over an already authenticated SFTP subsystem.
use crate::ssh::Link;
use anyhow::{ensure, Context, Result};
use russh_sftp::client::SftpSession;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    net::{Ipv4Addr, Ipv6Addr},
    sync::Arc,
    time::{Duration, Instant},
};
use tokio::{io::AsyncReadExt, task::JoinSet, time::timeout};

const SMALL: u64 = 128 * 1024;
const TABLE: u64 = 1024 * 1024;
const MAX_ROWS: usize = 3000;
async fn read_file(c: Arc<SftpSession>, path: &'static str, limit: u64) -> Result<(String, bool)> {
    // procfs files usually report zero length. Read until EOF with an independent cap.
    let mut f = c.open(path).await?;
    // Stop after the first short, complete procfs response for the small counters.
    // Reading to EOF immediately would fill the SFTP read-ahead queue with useless requests.
    // A socket table can return many short pages, so always continue those to EOF or cap.
    let mut bytes = vec![0u8; 4096];
    let first = f.read(&mut bytes).await;
    let result = match first {
        Err(e) => Err(e),
        Ok(n) => {
            bytes.truncate(n);
            if n > 0 && (limit == TABLE || n == 4096 || !bytes.ends_with(b"\n")) {
                (&mut f)
                    .take(limit + 1 - n as u64)
                    .read_to_end(&mut bytes)
                    .await
            } else {
                Ok(n)
            }
        }
    };
    let _ = f.close().await;
    result?;
    let truncated = bytes.len() > limit as usize;
    if truncated {
        bytes.truncate(bytes.iter().rposition(|b| *b == b'\n').unwrap_or(0));
    }
    Ok((String::from_utf8_lossy(&bytes).into_owned(), truncated))
}

fn cpu_time(row: &str) -> Option<(u64, u64)> {
    let counters = row
        .split_ascii_whitespace()
        .skip(1)
        .take(8)
        .map(|value| value.parse::<u64>().ok())
        .collect::<Option<Vec<_>>>()?;
    if counters.len() < 4 {
        return None;
    }
    let total = counters.iter().copied().fold(0u64, u64::saturating_add);
    let idle = counters[3].saturating_add(*counters.get(4).unwrap_or(&0));
    Some((total, total.saturating_sub(idle)))
}
fn cpu(data: &str) -> Value {
    let mut lines = data.lines();
    let Some(first) = lines
        .next()
        .filter(|s| s.split_ascii_whitespace().next() == Some("cpu"))
    else {
        return Value::Null;
    };
    let Some((total, busy)) = cpu_time(first) else {
        return Value::Null;
    };
    let mut processors = Vec::new();
    let mut cores = 0;
    for line in lines {
        let Some(id) = line
            .split_ascii_whitespace()
            .next()
            .and_then(|k| k.strip_prefix("cpu"))
            .and_then(|id| id.parse::<u32>().ok())
        else {
            continue;
        };
        cores += 1;
        if processors.len() < 512 {
            if let Some((total, busy)) = cpu_time(line) {
                processors.push(json!({"id":id,"total":total,"busy":busy}))
            }
        }
    }
    json!({"total":total,"busy":busy,"cores":cores,"processors":processors})
}
fn memory(data: &str) -> Value {
    let values: HashMap<&str, u64> = data
        .lines()
        .filter_map(|line| {
            let (k, v) = line.split_once(':')?;
            Some((
                k,
                v.split_whitespace()
                    .next()?
                    .parse::<u64>()
                    .ok()?
                    .saturating_mul(1024),
            ))
        })
        .collect();
    let get = |key: &str| values.get(key).copied().unwrap_or(0);
    let total = get("MemTotal");
    if total == 0 {
        return Value::Null;
    }
    let available = values.get("MemAvailable").copied().unwrap_or_else(|| {
        get("MemFree")
            .saturating_add(get("Buffers"))
            .saturating_add(get("Cached"))
    });
    json!({"total":total,"used":total.saturating_sub(available),"available":available,
       "swap":get("SwapTotal"),"swapUsed":get("SwapTotal").saturating_sub(get("SwapFree"))})
}
fn interfaces(data: &str) -> Vec<Value> {
    data.lines().filter_map(|line|{
        let (name,counters)=line.rsplit_once(':')?;
        let name=name.trim();
        if name.is_empty()||name.len()>64{return None}
        let fields=counters.split_ascii_whitespace().take(16).map(|s|s.parse::<u64>().ok()).collect::<Option<Vec<_>>>()?;
        if fields.len()!=16{return None}
        Some(json!({"name":name,"rx":fields[0],"tx":fields[8],"rxPackets":fields[1],"txPackets":fields[9],
         "rxErrors":fields[2],"txErrors":fields[10],"rxDrops":fields[3],"txDrops":fields[11]}))
    }).take(256).collect()
}
// Linux /proc/net/tcp{,6} represents addresses in native-endian 32-bit words.
fn address(raw: &str, big: bool) -> Option<(String, u16)> {
    let (ip, port) = raw.split_once(':')?;
    if !ip.is_ascii() || !matches!(ip.len(), 8 | 32) {
        return None;
    }
    let port = u16::from_str_radix(port, 16).ok()?;
    let mut data = [0u8; 16];
    for (i, chunk) in ip.as_bytes().chunks_exact(8).enumerate() {
        let n = u32::from_str_radix(std::str::from_utf8(chunk).ok()?, 16).ok()?;
        let bytes = if big {
            n.to_be_bytes()
        } else {
            n.to_le_bytes()
        };
        data[i * 4..i * 4 + 4].copy_from_slice(&bytes);
    }
    let ip = if ip.len() == 8 {
        Ipv4Addr::new(data[0], data[1], data[2], data[3]).to_string()
    } else {
        Ipv6Addr::from(data).to_string()
    };
    Some((ip, port))
}
fn socket(line: &str, proto: &str, big: bool) -> Option<Value> {
    let mut parts = line.split_ascii_whitespace();
    let slot = parts.next()?;
    if !slot.ends_with(':') {
        return None;
    }
    let (local, port) = address(parts.next()?, big)?;
    let (peer, remote) = address(parts.next()?, big)?;
    let state = match parts.next()? {
        "01" => "Established",
        "02" => "SYN sent",
        "03" => "SYN received",
        "04" => "FIN wait 1",
        "05" => "FIN wait 2",
        "06" => "Time wait",
        "07" if proto.starts_with("UDP") => "Unconnected",
        "07" => "Closed",
        "08" => "Close wait",
        "09" => "Last ACK",
        "0A" => "Listening",
        "0B" => "Closing",
        "0C" => "New SYN",
        "0D" => "Bound",
        _ => "Other",
    };
    let (tx, rx) = parts.next()?.split_once(':')?;
    let uid = parts.nth(2).and_then(|s| s.parse::<u32>().ok());
    Some(
        json!({"proto":proto,"local":local,"port":port,"peer":peer,"remote":remote,"state":state,"uid":uid,
       "txq":u64::from_str_radix(tx,16).ok(),"rxq":u64::from_str_radix(rx,16).ok()}),
    )
}
pub async fn sample(link: &Link, detailed: bool, big: bool) -> Result<Value> {
    let c = &link
        .files
        .get()
        .context("An active SFTP channel is required for Linux monitoring.")?;
    let started = Instant::now();
    let mut reads = JoinSet::new();
    let sockets = [
        ("/proc/net/tcp", "TCP"),
        ("/proc/net/tcp6", "TCP6"),
        ("/proc/net/udp", "UDP"),
        ("/proc/net/udp6", "UDP6"),
    ];
    let mut files = vec![
        "/proc/stat",
        "/proc/meminfo",
        "/proc/loadavg",
        "/proc/uptime",
        "/proc/net/dev",
        "/proc/net/sockstat",
        "/proc/sys/kernel/hostname",
        "/proc/sys/kernel/osrelease",
    ];
    if detailed {
        files.extend(sockets.iter().map(|(p, _)| *p))
    }
    for path in files {
        let client = c.clone();
        let limit = if sockets.iter().any(|(p, _)| *p == path) {
            TABLE
        } else {
            SMALL
        };
        reads.spawn(async move {
            (
                path,
                timeout(Duration::from_secs(9), read_file(client, path, limit))
                    .await
                    .ok()
                    .and_then(Result::ok),
            )
        });
    }
    let disk=timeout(Duration::from_secs(6),c.fs_info("/")).await.ok().and_then(Result::ok).flatten().map(|d|{
        let unit=if d.fragment_size>0{d.fragment_size}else{d.block_size};
        json!({"total":d.blocks.saturating_mul(unit),"used":d.blocks.saturating_sub(d.blocks_free).saturating_mul(unit),
            "available":d.blocks_avail.saturating_mul(unit),"inodes":d.inodes,"freeInodes":d.inodes_free})
    });
    let mut values = HashMap::new();
    let mut missing = vec![];
    let mut truncated = false;
    while let Some(result) = reads.join_next().await {
        let (key, value) = result?;
        if let Some((text, cut)) = value {
            values.insert(key, text);
            truncated |= cut
        } else {
            missing.push(key)
        }
    }
    let get = |key: &str| values.get(key).map(|s| s.as_str()).unwrap_or_default();
    let load = get("/proc/loadavg").split_whitespace().collect::<Vec<_>>();
    let cpu = cpu(get("/proc/stat"));
    let mem = memory(get("/proc/meminfo"));
    let net = interfaces(get("/proc/net/dev"));
    ensure!(!net.is_empty()||!cpu.is_null()||!mem.is_null(),"Linux /proc is unavailable through SFTP. This account may be restricted to a file directory.");
    let mut rows = Vec::new();
    let mut counts = HashMap::new();
    let mut protocols = vec![];
    for (path, proto) in sockets {
        if !values.contains_key(path) {
            continue;
        }
        protocols.push(proto);
        for line in get(path).lines() {
            if let Some(row) = socket(line, proto, big) {
                *counts
                    .entry(row["state"].as_str().unwrap_or("Other").to_owned())
                    .or_insert(0usize) += 1;
                if rows.len() < MAX_ROWS {
                    rows.push(row)
                } else {
                    truncated = true
                }
            }
        }
    }
    let socket_count = get("/proc/net/sockstat")
        .lines()
        .find(|s| s.starts_with("sockets:"))
        .and_then(|s| s.split_whitespace().nth(2))
        .and_then(|n| n.parse::<u64>().ok());
    Ok(json!({
        "cpu":cpu,"memory":mem,"disk":disk,"net":net,"sockets":rows,"protocols":protocols,"counts":counts,
        "missing":missing,"truncated":truncated,"socketCount":socket_count,
        "hostname":get("/proc/sys/kernel/hostname").trim().chars().take(128).collect::<String>(),
        "kernel":get("/proc/sys/kernel/osrelease").trim().chars().take(96).collect::<String>(),
        "uptime":get("/proc/uptime").split_whitespace().next().and_then(|s|s.parse::<f64>().ok()),
        "load":load.iter().take(3).filter_map(|s|s.parse::<f64>().ok()).collect::<Vec<_>>(),
        "tasks":load.get(3).copied().unwrap_or(""),"elapsed":started.elapsed().as_millis()
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn proc_counters() {
        let c = cpu("cpu  5 2 1 40 1 2 3 1 2 0\ncpu0 10");
        assert_eq!(c["busy"], 14);
        assert_eq!(c["total"], 55);
        assert_eq!(c["cores"], 1);
        assert_eq!(c["processors"], json!([]));
        let c = cpu("cpu 8 0 2 10\ncpu0 6 0 2 2\ncpu2 2 0 0 6 2\nintr 33");
        assert_eq!(
            c["processors"],
            json!([{"id":0,"total":10,"busy":8},{"id":2,"total":10,"busy":2}])
        );
        assert!(cpu("cpu a b 1 2").is_null());
        assert_eq!(
            memory("MemTotal: 500 kB\nMemAvailable: 200 kB")["used"],
            307200
        );
        let net = interfaces("  eth0: 12 1 2 4 0 0 0 0 39 4 6 7 0 0 0 0");
        assert_eq!(net[0]["tx"], 39);
        assert_eq!(net[0]["rxDrops"], 4);
    }
    #[test]
    fn endpoints() {
        assert_eq!(
            address("0100007F:0016", false).unwrap(),
            ("127.0.0.1".into(), 22)
        );
        assert_eq!(
            address("00000000000000000000000001000000:0050", false).unwrap(),
            ("::1".into(), 80)
        );
        assert_eq!(
            address("7F000001:0035", true).unwrap(),
            ("127.0.0.1".into(), 53)
        );
        let row = socket(
            "1: 00000000:0016 00000000:0000 0A 00000000:00000005 00:00000000 00000000 1000",
            "TCP",
            false,
        )
        .unwrap();
        assert_eq!(row["state"], "Listening");
        assert_eq!(row["rxq"], 5);
        assert_eq!(row["uid"], 1000);
        assert!(socket("broken", "TCP", false).is_none())
    }
}

//! On-demand read-only Windows telemetry. No probes, packet capture, credentials,
//! process command lines, shell execution, firewall changes or persistent logs.
use anyhow::{ensure, Result};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    mem::size_of,
    net::{IpAddr, Ipv4Addr, Ipv6Addr},
    ptr::{null, null_mut},
};
use windows_sys::Win32::{
    Foundation::{
        CloseHandle, ERROR_BUFFER_OVERFLOW, ERROR_INSUFFICIENT_BUFFER, ERROR_NO_DATA, FILETIME,
        INVALID_HANDLE_VALUE,
    },
    Graphics::Gdi::{EnumDisplayDevicesW, DISPLAY_DEVICEW},
    NetworkManagement::{IpHelper::*, Ndis::IfOperStatusUp},
    Networking::WinSock::{AF_INET, AF_INET6, SOCKET_ADDRESS},
    Storage::FileSystem::{GetDiskFreeSpaceExW, GetDriveTypeW, GetLogicalDrives},
    System::{
        Diagnostics::ToolHelp::*,
        SystemInformation::{GetTickCount64, GlobalMemoryStatusEx, MEMORYSTATUSEX},
        Threading::GetSystemTimes,
    },
};
use winreg::{
    enums::{HKEY_LOCAL_MACHINE, KEY_READ},
    RegKey,
};
fn wide(s: &[u16]) -> String {
    String::from_utf16_lossy(&s[..s.iter().position(|n| *n == 0).unwrap_or(s.len())])
        .trim()
        .to_owned()
}
fn registry(path: &str, key: &str) -> String {
    RegKey::predef(HKEY_LOCAL_MACHINE)
        .open_subkey_with_flags(path, KEY_READ)
        .and_then(|k| k.get_value::<String, _>(key))
        .unwrap_or_default()
        .trim()
        .to_owned()
}
fn specs() -> Value {
    let bios = r"HARDWARE\DESCRIPTION\System\BIOS";
    let version = r"SOFTWARE\Microsoft\Windows NT\CurrentVersion";
    let build = registry(version, "CurrentBuildNumber");
    let mut os = registry(version, "ProductName");
    if build.parse::<u32>().unwrap_or(0) >= 22000 {
        os = os.replace("Windows 10 ", "Windows 11 ")
    }
    let mut drives = Vec::new();
    let mut gpu = Vec::new();
    // Only query local fixed disks. Never open an individual file or mapped share.
    unsafe {
        let mask = GetLogicalDrives();
        for i in 0..26 {
            if mask & (1 << i) == 0 {
                continue;
            }
            let drive = [(b'A' + i) as u16, 58, 92, 0];
            if GetDriveTypeW(drive.as_ptr()) != 3 {
                continue;
            }
            let (mut total, mut free) = (0u64, 0u64);
            if GetDiskFreeSpaceExW(drive.as_ptr(), null_mut(), &mut total, &mut free) != 0
                && total > 0
            {
                drives.push(json!({"name":wide(&drive[..2]),"total":total,"free":free}))
            }
        }
        for i in 0..64 {
            let mut d = DISPLAY_DEVICEW {
                cb: size_of::<DISPLAY_DEVICEW>() as u32,
                ..Default::default()
            };
            if EnumDisplayDevicesW(null(), i, &mut d, 0) == 0 {
                break;
            }
            let name = wide(&d.DeviceString);
            if d.StateFlags & 1 != 0 && !name.is_empty() && !gpu.contains(&name) {
                gpu.push(name)
            }
        }
    }
    json!({"name":std::env::var("COMPUTERNAME").unwrap_or_default(),
        "brand":registry(bios,"SystemManufacturer"),"model":registry(bios,"SystemProductName"),
        "board":registry(bios,"BaseBoardProduct"),
        "cpu":registry(r"HARDWARE\DESCRIPTION\System\CentralProcessor\0","ProcessorNameString"),
        "threads":std::thread::available_parallelism().map(|n|n.get()).ok(),"arch":std::env::consts::ARCH,
        "gpu":gpu,"drives":drives,"os":os,"release":registry(version,"DisplayVersion"),"build":build})
}
fn counter(t: FILETIME) -> u64 {
    ((t.dwHighDateTime as u64) << 32) | t.dwLowDateTime as u64
}
fn link_speed(v: u64) -> Option<u64> {
    (v != 0 && v != u64::MAX).then_some(v)
}
struct NetTable(*mut MIB_IF_TABLE2);
impl Drop for NetTable {
    fn drop(&mut self) {
        unsafe { FreeMibTable(self.0.cast()) }
    }
}
fn stats() -> Result<Value> {
    let mut adapters = Vec::new();
    let mut table = null_mut();
    let (mut idle, mut kernel, mut user) = (
        FILETIME::default(),
        FILETIME::default(),
        FILETIME::default(),
    );
    let mut mem = MEMORYSTATUSEX {
        dwLength: size_of::<MEMORYSTATUSEX>() as u32,
        ..Default::default()
    };
    // GetIfTable2 returns a single Windows-owned variable-length allocation.
    // Copy only public counters, then release it using FreeMibTable.
    unsafe {
        ensure!(
            GetSystemTimes(&mut idle, &mut kernel, &mut user) != 0
                && GlobalMemoryStatusEx(&mut mem) != 0,
            "Windows resource counters are unavailable."
        );
        ensure!(
            GetIfTable2(&mut table) == 0 && !table.is_null(),
            "Windows network counters are unavailable."
        );
        let _guard = NetTable(table);
        let count = (*table).NumEntries as usize;
        ensure!(
            count <= 65535,
            "Windows returned too many network interfaces."
        );
        let rows = std::slice::from_raw_parts(
            std::ptr::addr_of!((*table).Table).cast::<MIB_IF_ROW2>(),
            count,
        );
        for r in rows {
            let physical = r.InterfaceAndOperStatusFlags._bitfield & 1 != 0;
            if r.Type == IF_TYPE_SOFTWARE_LOOPBACK || (!physical && r.OperStatus != IfOperStatusUp)
            {
                continue;
            }
            let link = match r.Type {
                IF_TYPE_ETHERNET_CSMACD if physical => "Ethernet",
                IF_TYPE_IEEE80211 => "Wi-Fi",
                131 => "Tunnel",
                243 | 244 => "Cellular",
                _ if !physical => "Virtual",
                _ => "Network",
            };
            let mac = r
                .PhysicalAddress
                .iter()
                .take(r.PhysicalAddressLength as usize)
                .map(|v| format!("{v:02X}"))
                .collect::<Vec<_>>()
                .join("-");
            adapters.push(json!({"id":r.InterfaceLuid.Value.to_string(),"index":r.InterfaceIndex,"name":wide(&r.Alias),
               "description":wide(&r.Description),"type":link,"physical":physical,"online":r.OperStatus==IfOperStatusUp,
               "mac":mac,"mtu":r.Mtu,"inSpeed":link_speed(r.ReceiveLinkSpeed),"outSpeed":link_speed(r.TransmitLinkSpeed),
               "rx":r.InOctets,"tx":r.OutOctets,"rxPackets":r.InUcastPkts.saturating_add(r.InNUcastPkts),
               "txPackets":r.OutUcastPkts.saturating_add(r.OutNUcastPkts),"rxErrors":r.InErrors,"txErrors":r.OutErrors,
               "rxDrops":r.InDiscards,"txDrops":r.OutDiscards}));
        }
        Ok(
            json!({"clock":GetTickCount64(),"cpu":counter(kernel)+counter(user),"idle":counter(idle),
          "ram":mem.ullTotalPhys,"free":mem.ullAvailPhys,"adapters":adapters}),
        )
    }
}
fn addr(a: SOCKET_ADDRESS) -> Option<String> {
    if a.lpSockaddr.is_null() || a.iSockaddrLength < 2 {
        return None;
    }
    // SOCKET_ADDRESS is embedded in the GetAdaptersAddresses output buffer.
    let bytes = unsafe {
        std::slice::from_raw_parts(a.lpSockaddr.cast::<u8>(), a.iSockaddrLength as usize)
    };
    match u16::from_ne_bytes([bytes[0], bytes[1]]) {
        AF_INET if bytes.len() >= 8 => {
            Some(Ipv4Addr::from(<[u8; 4]>::try_from(&bytes[4..8]).ok()?).to_string())
        }
        AF_INET6 if bytes.len() >= 24 => {
            Some(Ipv6Addr::from(<[u8; 16]>::try_from(&bytes[8..24]).ok()?).to_string())
        }
        _ => None,
    }
}
fn addresses() -> Result<Value> {
    let mut size = 16384u32;
    for _ in 0..4 {
        ensure!(size <= 8 * 1024 * 1024, "Adapter details are too large.");
        let mut buf = vec![0u64; (size as usize).div_ceil(8)];
        let mut ptr = buf.as_mut_ptr().cast::<IP_ADAPTER_ADDRESSES_LH>();
        let mut map = serde_json::Map::new();
        // All linked records and their address storage belong to the live aligned buffer.
        unsafe {
            let code = GetAdaptersAddresses(
                0,
                GAA_FLAG_INCLUDE_GATEWAYS | GAA_FLAG_SKIP_ANYCAST | GAA_FLAG_SKIP_MULTICAST,
                null(),
                ptr,
                &mut size,
            );
            if code == ERROR_BUFFER_OVERFLOW {
                continue;
            }
            if code == ERROR_NO_DATA {
                return Ok(json!({}));
            }
            ensure!(code == 0, "Adapter addresses are unavailable.");
            while let Some(a) = ptr.as_ref() {
                let mut ips = Vec::new();
                let mut dns = Vec::new();
                let mut gateway = Vec::new();
                let mut p = a.FirstUnicastAddress;
                while let Some(i) = p.as_ref() {
                    if let Some(ip) = addr(i.Address) {
                        ips.push(format!("{ip}/{}", i.OnLinkPrefixLength))
                    }
                    p = i.Next
                }
                let mut p = a.FirstDnsServerAddress;
                while let Some(i) = p.as_ref() {
                    if let Some(ip) = addr(i.Address) {
                        dns.push(ip)
                    }
                    p = i.Next
                }
                let mut p = a.FirstGatewayAddress;
                while let Some(i) = p.as_ref() {
                    if let Some(ip) = addr(i.Address) {
                        gateway.push(ip)
                    }
                    p = i.Next
                }
                map.insert(
                    a.Luid.Value.to_string(),
                    json!({"ips":ips,"dns":dns,"gateway":gateway,"dhcp":a.Anonymous2.Flags&4!=0}),
                );
                ptr = a.Next
            }
        }
        return Ok(Value::Object(map));
    }
    anyhow::bail!("Windows adapters changed during refresh. Try again.")
}

fn process_names() -> HashMap<u32, String> {
    let mut result = HashMap::new();
    // Only the short executable name for PID attribution, no handles to user processes.
    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snap != INVALID_HANDLE_VALUE {
            let mut p = PROCESSENTRY32W {
                dwSize: size_of::<PROCESSENTRY32W>() as u32,
                ..Default::default()
            };
            let mut ok = Process32FirstW(snap, &mut p);
            while ok != 0 {
                if p.th32ProcessID > 0 {
                    result.insert(p.th32ProcessID, wide(&p.szExeFile));
                }
                ok = Process32NextW(snap, &mut p)
            }
            CloseHandle(snap);
        }
    }
    result
}
#[derive(Clone, Debug)]
struct Endpoint {
    pid: u32,
    local: IpAddr,
    port: u16,
    peer: Option<IpAddr>,
    remote: u16,
    state: u32,
}
fn port(v: u32) -> u16 {
    u16::from_be(v as u16)
}
fn v4(v: u32) -> IpAddr {
    IpAddr::from(v.to_ne_bytes())
}
fn state(n: u32) -> &'static str {
    match n {
        0 => "Bound",
        1 => "Closed",
        2 => "Listening",
        3 => "Connecting",
        4 => "Accepting",
        5 => "Connected",
        6 | 7 | 9 | 10 | 12 => "Closing",
        8 => "Close wait",
        11 => "Time wait",
        _ => "Unknown",
    }
}
pub(crate) fn relay_owner(client: u16, listener: u16) -> Option<u32> {
    socket_table(true, false).ok()?.into_iter().find(|r| {
        r.port == client && r.remote == listener && r.local.is_loopback()
            && r.peer.is_some_and(|a| a.is_loopback()) && r.state == 5
    }).map(|r| r.pid)
}

fn socket_table(tcp: bool, ipv6: bool) -> Result<Vec<Endpoint>> {
    let family = if ipv6 { AF_INET6 } else { AF_INET } as u32;
    let mut size = 32768u32;
    for _ in 0..5 {
        ensure!(size <= 32 * 1024 * 1024, "Connection table is too large.");
        let mut buf = vec![0u64; (size as usize).div_ceil(8)];
        let out = buf.as_mut_ptr().cast();
        let code = unsafe {
            if tcp {
                GetExtendedTcpTable(out, &mut size, 0, family, TCP_TABLE_OWNER_PID_ALL, 0)
            } else {
                GetExtendedUdpTable(out, &mut size, 0, family, UDP_TABLE_OWNER_PID, 0)
            }
        };
        if code == ERROR_INSUFFICIENT_BUFFER {
            continue;
        }
        if code == ERROR_NO_DATA {
            return Ok(vec![]);
        }
        ensure!(code == 0, "A Windows connection table was unavailable.");
        // The four OWNER_PID tables have a DWORD row count and a DWORD-aligned array.
        // Validate both offset and byte count before decoding the family-specific rows.
        let count = buf[0] as u32 as usize;
        macro_rules! rows {
            ($table:ty,$row:ty) => {{
                let offset = std::mem::offset_of!($table, table);
                ensure!(
                    offset + count * size_of::<$row>() <= buf.len() * 8,
                    "Incomplete Windows connection table."
                );
                unsafe {
                    std::slice::from_raw_parts(
                        buf.as_ptr().cast::<u8>().add(offset).cast::<$row>(),
                        count,
                    )
                }
            }};
        }
        let mut result = Vec::new();
        match (tcp, ipv6) {
            (true, false) => {
                for r in rows!(MIB_TCPTABLE_OWNER_PID, MIB_TCPROW_OWNER_PID) {
                    result.push(Endpoint {
                        pid: r.dwOwningPid,
                        local: v4(r.dwLocalAddr),
                        port: port(r.dwLocalPort),
                        peer: (r.dwState != 2).then(|| v4(r.dwRemoteAddr)),
                        remote: port(r.dwRemotePort),
                        state: r.dwState,
                    })
                }
            }
            (true, true) => {
                for r in rows!(MIB_TCP6TABLE_OWNER_PID, MIB_TCP6ROW_OWNER_PID) {
                    result.push(Endpoint {
                        pid: r.dwOwningPid,
                        local: r.ucLocalAddr.into(),
                        port: port(r.dwLocalPort),
                        peer: (r.dwState != 2).then(|| r.ucRemoteAddr.into()),
                        remote: port(r.dwRemotePort),
                        state: r.dwState,
                    })
                }
            }
            (false, false) => {
                for r in rows!(MIB_UDPTABLE_OWNER_PID, MIB_UDPROW_OWNER_PID) {
                    result.push(Endpoint {
                        pid: r.dwOwningPid,
                        local: v4(r.dwLocalAddr),
                        port: port(r.dwLocalPort),
                        peer: None,
                        remote: 0,
                        state: 0,
                    })
                }
            }
            (false, true) => {
                for r in rows!(MIB_UDP6TABLE_OWNER_PID, MIB_UDP6ROW_OWNER_PID) {
                    result.push(Endpoint {
                        pid: r.dwOwningPid,
                        local: r.ucLocalAddr.into(),
                        port: port(r.dwLocalPort),
                        peer: None,
                        remote: 0,
                        state: 0,
                    })
                }
            }
        }
        return Ok(result);
    }
    anyhow::bail!("Windows connections changed during refresh.")
}
type Listeners = HashSet<(u32, u16, bool)>;
fn direction(s: &Endpoint, listeners: &Listeners) -> &'static str {
    if s.state == 0 {
        return "UDP";
    }
    if s.state == 2 {
        return "Listening";
    }
    if s.local.is_loopback() || s.peer.is_some_and(|a| a.is_loopback()) {
        return "Local";
    }
    if s.pid == 0 || !matches!(s.state, 3..=5) {
        return "Unknown";
    }
    // Owner tables do not expose initiator for established connections.
    if s.state == 4 || (s.state == 5 && listeners.contains(&(s.pid, s.port, s.local.is_ipv6()))) {
        "Likely incoming"
    } else {
        "Likely outgoing"
    }
}
fn connections() -> Value {
    let mut items = Vec::new();
    let mut missing = vec![];
    for (tcp, v6, name) in [
        (true, false, "TCP4"),
        (true, true, "TCP6"),
        (false, false, "UDP4"),
        (false, true, "UDP6"),
    ] {
        match socket_table(tcp, v6) {
            Ok(rows) => items.extend(rows),
            Err(_) => missing.push(name),
        }
    }
    let names = process_names();
    let listeners: Listeners = items
        .iter()
        .filter(|s| s.state == 2)
        .map(|s| (s.pid, s.port, s.local.is_ipv6()))
        .collect();
    items.sort_by_key(|s| match s.state {
        5 => 0,
        3 | 4 => 1,
        2 => 2,
        0 => 3,
        _ => 4,
    });
    let rows:Vec<_>=items.iter().take(8192).map(|s|{
        json!({"pid":s.pid,"app":names.get(&s.pid).map(String::as_str).unwrap_or(if s.pid==0{"No current owner"}else{"Unknown app"}),
            "local":s.local,"port":s.port,"peer":s.peer,"remote":if s.peer.is_some(){s.remote}else{0},
            "state":state(s.state),"direction":direction(s,&listeners),"protocol":match (s.state==0,s.local.is_ipv6()){
                (true,true)=>"UDP6",(true,false)=>"UDP4",(false,true)=>"TCP6",_=>"TCP4"
            }})
    }).collect();
    json!({"rows":rows,"count":items.len(),"missing":missing})
}
pub fn read(op: &str) -> Result<Value> {
    #[cfg(feature = "fixture")]
    if let Some(data) = crate::fixture::pc_sample(op) {
        return Ok(data);
    }
    match op {
        "pcStats" => stats(),
        "pcInfo" => Ok(json!({"specs":specs(),"details":addresses().ok()})),
        "pcConnections" => Ok(connections()),
        _ => anyhow::bail!("Unsupported PC view."),
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn estimates_are_marked_and_udp_is_local_only() {
        let mut s = Endpoint {
            pid: 17,
            local: v4(u32::from_le_bytes([192, 0, 2, 1])),
            port: 443,
            peer: Some(v4(1)),
            remote: 49450,
            state: 5,
        };
        assert_eq!(s.local.to_string(), "192.0.2.1");
        assert_eq!(port(0x5000), 80);
        let listeners = HashSet::from([(17, 443, false)]);
        assert_eq!(direction(&s, &listeners), "Likely incoming");
        s.port = 12000;
        assert_eq!(direction(&s, &listeners), "Likely outgoing");
        s.state = 0;
        assert_eq!(direction(&s, &listeners), "UDP");
        s.state = 5;
        s.local = "::1".parse().unwrap();
        assert_eq!(direction(&s, &listeners), "Local");
    }
    #[test]
    fn windows_counters_and_table_layout() {
        // No host, address, adapter or app data is emitted or written by this test.
        let sample = stats().unwrap();
        assert!(sample["ram"].as_u64().unwrap() > 0);
        assert!(sample["cpu"].as_u64() >= sample["idle"].as_u64());
        assert!(specs()["drives"].is_array());
        assert!(addresses().unwrap().is_object());
        let socket = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = socket.local_addr().unwrap().port();
        assert!(socket_table(true, false)
            .unwrap()
            .iter()
            .any(|s| s.pid == std::process::id()
                && s.local.is_loopback()
                && s.port == port
                && s.state == 2));
        let udp = std::net::UdpSocket::bind(("127.0.0.1", 0)).unwrap();
        let port = udp.local_addr().unwrap().port();
        assert!(socket_table(false, false)
            .unwrap()
            .iter()
            .any(|s| s.pid == std::process::id() && s.port == port && s.state == 0));
        assert!(connections()["rows"].is_array());
    }
}

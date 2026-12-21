use crate::ssh::Profile;
use anyhow::{ensure, Context, Result};
use serde::{Deserialize, Serialize};

fn ssh() -> String {
    "ssh".into()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};
    fn legacy() -> Value {
        json!({"id":"01a69a61-5015-4c4e-b289-ef209db5f92f","name":"Lab","host":"127.0.0.1","user":"test","auth":"agent","key":"","port":22})
    }
    #[test]
    fn existing_profiles_keep_both_channels() {
        let p = Profile::from(&legacy()).unwrap();
        assert_eq!(p.transport, "ssh");
        assert_eq!(p.options.keep_alive, 30);
        assert_eq!(p.options.family, "auto");
        assert_eq!(p.options.login_mode, "inherit");
    }
    #[test]
    fn serial_requires_a_com_name_and_supported_settings() {
        let mut p = legacy();
        p["transport"] = json!("serial");
        p["host"] = json!("COM10");
        p["options"] = json!({"baud":460800,"bits":7,"parity":"even","stops":2,"flow":"hardware"});
        p["key"] = json!("do not persist");
        let result = Profile::from(&p).unwrap();
        assert_eq!(result.host, "com10");
        assert!(result.user.is_empty() && result.key.is_empty());
        for invalid in ["COM0", "COM01", "COM65536", "COM3:", "LPT1", "CON"] {
            p["host"] = json!(invalid);
            assert!(Profile::from(&p).is_err());
        }
        p["host"] = json!("COM7");
        p["options"]["bits"] = json!(9);
        assert!(Profile::from(&p).is_err());
        for value in [0, 49, 4000001] {
            assert!(validate_baud(value).is_err());
        }
        for value in [50, 9600, 115200, 4000000] {
            assert!(validate_baud(value).is_ok());
        }
    }
    #[test]
    fn forwards_and_jump_are_validated_and_normalised() {
        let mut p = legacy();
        p["options"] = json!({
            "localForwards": "8080:127.0.0.1:80\n127.0.0.1:8443:example.test:443",
            "remoteForwards": "9000:localhost:9000",
            "dynamicForwards": "1080\n127.0.0.1:1081",
            "jump": "ops@bastion.example:2222",
            "startCommand": "cd /srv && ls"
        });
        let ok = Profile::from(&p).unwrap();
        let args = ok.forward_args();
        assert!(args.contains(&"8080:127.0.0.1:80".to_string()));
        assert!(args.contains(&"127.0.0.1:8443:example.test:443".to_string()));
        assert!(args.contains(&"9000:localhost:9000".to_string()));
        assert!(args.contains(&"1080".to_string()));
        assert!(args.contains(&"127.0.0.1:1081".to_string()));
        assert_eq!(ok.jump_target().as_deref(), Some("ops@bastion.example:2222"));
        assert_eq!(ok.jump_endpoint().as_deref(), Some("[bastion.example]:2222"));
        for bad in [
            json!({"localForwards": "8080:host"}),
            json!({"localForwards": "0:host:80"}),
            json!({"localForwards": "8080:bad host:80"}),
            json!({"localForwards": "8080:host:99999"}),
            json!({"dynamicForwards": "notaport"}),
            json!({"jump": "-oProxyCommand=calc"}),
            json!({"jump": "user@host:0"}),
            json!({"startCommand": "one\ntwo"}),
        ] {
            p["options"] = bad;
            assert!(Profile::from(&p).is_err(), "{:?}", p["options"]);
        }
    }
    #[test]
    fn validates_single_endpoint_and_connection_options() {
        let mut p = legacy();
        for bad in ["-x", "one two", "host:22", "one,two", "../host", ""] {
            p["host"] = json!(bad);
            assert!(Profile::from(&p).is_err());
        }
        p["host"] = json!("::1");
        assert!(Profile::from(&p).is_ok());
        for bad in [
            json!({"loginMode":"force"}),
            json!({"timeout":0}),
            json!({"family":"v7"}),
            json!({"directory":"relative"}),
            json!({"term":"other"}),
        ] {
            p["options"] = bad;
            assert!(Profile::from(&p).is_err());
        }
    }
    #[test]
    fn ipv6_jump_endpoint_uses_bare_host_for_default_port() {
        let mut p = legacy();
        p["options"] = json!({"jump": "ops@[2001:db8::1]:2222"});
        let ok = Profile::from(&p).unwrap();
        assert_eq!(ok.jump_endpoint().as_deref(), Some("[2001:db8::1]:2222"));
        assert_eq!(ok.jump_target().as_deref(), Some("ops@[2001:db8::1]:2222"));
        p["options"] = json!({"jump": "ops@[2001:db8::1]"});
        let ok = Profile::from(&p).unwrap();
        assert_eq!(ok.jump_endpoint().as_deref(), Some("2001:db8::1"));
        assert_eq!(ok.jump_target().as_deref(), Some("ops@[2001:db8::1]"));
    }
    #[test]
    fn proxies_validate_and_normalize() {
        let mut p = legacy();
        let ok_cases: &[&str] = &[
            "socks5://127.0.0.1:9050",
            "socks5://relay.int.moon:1080",
            "http://10.0.0.2:3128",
            "socks5://user@127.0.0.1",
            "socks5://user:p%40ss%2Fx@[2001:db8::1]",
            "http://bob:hunter2@proxy.corp",
            "HTTP://user:p%25ss%20%40%2F@proxy.corp:3128",
        ];
        for (i, value) in ok_cases.iter().enumerate() {
            p["options"]["proxy"] = json!(value);
            let spec = Profile::from(&p).unwrap().options.proxy;
            let spec = crate::options::parse_proxy(&spec).unwrap().unwrap();
            match i {
                0 => assert!(spec.user.is_empty() && spec.port == 9050),
                2 => assert!(spec.user.is_empty() && spec.scheme == "http" && spec.port == 3128),
                5 => assert_eq!(spec.port, 8080),
                3 => assert_eq!(spec.port, 1080),
                4 => {
                    assert_eq!(spec.user, "user");
                    assert_eq!(spec.pass, "p@ss/x");
                    assert_eq!(spec.host, "[2001:db8::1]");
                }
                _ => {}
            }
            // Canonical output spells out the default port.
            assert_eq!(parse_proxy(&spec.relay_arg()).unwrap(), Some(spec));
        }
        for bad in [
            "ftp://1.2.3.4:21",
            "socks5://",
            "socks5://user [@]bad:1",
            "http://bob:open sesame@x:1",
            "socks5://host:99999",
            "socks5://host:notaport",
            "http://[::1",
            "socks5://host:%zz",
            "socks5://user:a%00b@h:1",
            "http://a b.com",
            "http://name%3Apass@relay",
            "http://name:%+1@relay",
            "http://relay?query@host",
            "http://relay#user@host",
            "socks5://relay:0",
            "   ",
        ] {
            p["options"]["proxy"] = json!(bad);
            assert!(Profile::from(&p).is_err(), "{bad}");
        }
    }
    #[test]
    fn proxies_require_an_ssh_transport_without_a_jump() {
        let mut p = legacy();
        p["options"] = json!({"proxy":"socks5://localhost"});
        for mode in ["terminal", "sftp", "ssh"] {
            p["transport"] = json!(mode);
            assert!(Profile::from(&p).is_ok());
        }
        p["options"]["jump"] = json!("user@bastion");
        assert!(Profile::from(&p).is_err());
        p["options"]["jump"] = json!("");
        for mode in ["tcp", "local", "telnet", "vnc", "rdp"] {
            p["transport"] = json!(mode);
            assert!(Profile::from(&p).is_err());
        }
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Options {
    pub timeout: u16,
    pub keep_alive: u16,
    pub missed: u8,
    pub compression: bool,
    pub family: String,
    pub directory: String,
    pub term: String,
    pub line_end: String,
    pub local_echo: bool,
    pub backspace: String,
    pub baud: u32,
    pub bits: u8,
    pub parity: String,
    pub stops: u8,
    pub flow: String,
    pub shell: String,
    pub desktop: String,
    pub group: String,
    pub palette: String,
    pub favorite: bool,
    pub login_mode: String,
    // Port forwarding, jump host and post-login command. Empty means off.
    pub local_forwards: String,
    pub remote_forwards: String,
    pub dynamic_forwards: String,
    pub jump: String,
    // Optional outbound relay (SOCKS5 or HTTP CONNECT). Empty means a direct connection.
    pub proxy: String,
    pub proxy_auth: bool,
    pub start_command: String,
}
impl Default for Options {
    fn default() -> Self {
        Self {
            timeout: 15,
            keep_alive: 30,
            missed: 3,
            compression: false,
            family: "auto".into(),
            directory: String::new(),
            term: "xterm-256color".into(),
            line_end: "cr".into(),
            local_echo: false,
            backspace: "del".into(),
            baud: 115200,
            bits: 8,
            parity: "none".into(),
            stops: 1,
            flow: "none".into(),
            shell: "powershell".into(),
            desktop: "window".into(),
            group: String::new(),
            palette: String::new(),
            favorite: false,
            login_mode: "inherit".into(),
            local_forwards: String::new(),
            remote_forwards: String::new(),
            dynamic_forwards: String::new(),
            jump: String::new(),
            proxy: String::new(),
            proxy_auth: false,
            start_command: String::new(),
        }
    }
}
pub fn default_transport() -> String {
    ssh()
}
pub fn validate_baud(baud: u32) -> Result<()> {
    ensure!(
        (50..=4_000_000).contains(&baud),
        "Enter a baud rate between 50 and 4,000,000."
    );
    Ok(())
}

// Split on ':' while keeping bracketed IPv6 literals together.
fn colon_tokens(line: &str) -> Result<Vec<String>> {
    let mut tokens = Vec::new();
    let mut cur = String::new();
    let mut bracket = false;
    for ch in line.chars() {
        match ch {
            '[' if !bracket && cur.is_empty() => {
                bracket = true;
                cur.push(ch);
            }
            ']' if bracket => {
                bracket = false;
                cur.push(ch);
            }
            ':' if !bracket => {
                tokens.push(std::mem::take(&mut cur));
            }
            _ => cur.push(ch),
        }
    }
    ensure!(!bracket, "Close the IPv6 bracket in a forward or jump address.");
    tokens.push(cur);
    Ok(tokens)
}
fn port_token(s: &str) -> Result<u16> {
    ensure!(
        !s.is_empty() && s.len() <= 5 && s.bytes().all(|b| b.is_ascii_digit()),
        "Use a port number between 1 and 65535."
    );
    let p: u16 = s.parse().map_err(|_| anyhow::anyhow!("Use a port number between 1 and 65535."))?;
    ensure!(p > 0, "Use a port number between 1 and 65535.");
    Ok(p)
}
fn host_token(s: &str) -> Result<String> {
    if s.starts_with('[') && s.ends_with(']') {
        let inner = &s[1..s.len() - 1];
        ensure!(
            inner.parse::<std::net::Ipv6Addr>().is_ok(),
            "Enter a valid IPv6 address in brackets."
        );
        return Ok(s.to_string());
    }
    ensure!(
        !s.is_empty()
            && s.len() < 256
            && s.bytes().all(|b| b.is_ascii_alphanumeric() || b".-_".contains(&b)),
        "Enter a valid hostname or IP address."
    );
    Ok(s.to_string())
}
fn bind_token(s: &str) -> Result<String> {
    if s.is_empty() || s == "*" || s == "localhost" {
        return Ok(s.to_string());
    }
    if s.starts_with('[') && s.ends_with(']') {
        let inner = &s[1..s.len() - 1];
        ensure!(
            inner.parse::<std::net::Ipv6Addr>().is_ok(),
            "Enter a valid IPv6 address in brackets."
        );
        return Ok(s.to_string());
    }
    ensure!(
        s.parse::<std::net::Ipv4Addr>().is_ok()
            || (s.len() < 256 && s.bytes().all(|b| b.is_ascii_alphanumeric() || b".-_".contains(&b))),
        "Enter a valid bind address."
    );
    Ok(s.to_string())
}
fn forward_line(line: &str, dynamic: bool) -> Result<String> {
    let t = colon_tokens(line.trim())?;
    if dynamic {
        ensure!(t.len() == 1 || t.len() == 2, "Use port or bind:port for a dynamic forward.");
        let (bind, port) = if t.len() == 2 {
            (bind_token(&t[0])?, port_token(&t[1])?)
        } else {
            (String::new(), port_token(&t[0])?)
        };
        return Ok(if bind.is_empty() {
            port.to_string()
        } else {
            format!("{bind}:{port}")
        });
    }
    let (bind, rest) = if t.len() == 4 {
        (bind_token(&t[0])?, &t[1..])
    } else if t.len() == 3 {
        (String::new(), &t[0..])
    } else {
        anyhow::bail!("Use [bind:]port:host:hostport for a forward rule.");
    };
    let port = port_token(rest[0].as_str())?;
    let host = host_token(rest[1].as_str())?;
    let hostport = port_token(rest[2].as_str())?;
    Ok(if bind.is_empty() {
        format!("{port}:{host}:{hostport}")
    } else {
        format!("{bind}:{port}:{host}:{hostport}")
    })
}
pub fn parse_forwards(text: &str, dynamic: bool) -> Result<Vec<String>> {
    let mut out = Vec::new();
    for raw in text.lines() {
        let line = raw.trim();
        if line.is_empty() {
            continue;
        }
        ensure!(line.len() <= 200, "A forward rule is too long.");
        ensure!(out.len() < 16, "Use at most 16 forward rules of one type.");
        out.push(forward_line(line, dynamic)?);
    }
    Ok(out)
}
// Parse a jump host: [user@]host[:port], with bracketed IPv6 supported.
pub fn parse_jump(text: &str) -> Result<Option<(String, String, u16)>> {
    let s = text.trim();
    if s.is_empty() {
        return Ok(None);
    }
    ensure!(s.len() < 300 && !s.chars().any(char::is_control), "Invalid jump host.");
    let (user, hostport) = match s.rsplit_once('@') {
        Some((u, h)) => {
            ensure!(
                !u.is_empty()
                    && u.len() < 256
                    && !u.starts_with('-')
                    && !u.contains(['@', ':', '/', ' '])
                    && !u.chars().any(char::is_control),
                "Invalid jump host username."
            );
            (u.to_string(), h)
        }
        None => (String::new(), s),
    };
    let (host, port) = if hostport.starts_with('[') {
        let end = hostport.find(']').context("Close the IPv6 bracket in the jump host.")?;
        let h = host_token(&hostport[..=end])?;
        let rest = &hostport[end + 1..];
        let p = if rest.is_empty() {
            22
        } else {
            port_token(rest.strip_prefix(':').context("Invalid jump host port.")?)?
        };
        (h, p)
    } else if let Some((h, p)) = hostport.rsplit_once(':') {
        (host_token(h)?, port_token(p)?)
    } else {
        (host_token(hostport)?, 22)
    };
    Ok(Some((user, host, port)))
}
// An outbound relay: socks5://[user:pass@]host[:port] or http://[user:pass@]host[:port].
// Credentials are decoded once and passed directly to the proxy handshake.
#[derive(Clone, PartialEq)]
pub struct ProxySpec {
    pub scheme: String,
    pub user: String,
    pub pass: String,
    pub host: String,
    pub port: u16,
}
impl ProxySpec {
    pub fn destination(&self) -> String {
        format!("{}://{}:{}", self.scheme, self.host, self.port)
    }
}
impl std::fmt::Debug for ProxySpec {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}://{}:{}", self.scheme, self.host, self.port)
    }
}
#[cfg(test)]
impl ProxySpec {
    pub fn relay_arg(&self) -> String {
        let mut s = String::from(self.scheme.as_str());
        s.push_str("://");
        if !self.user.is_empty() {
            s.push_str(&encode_userinfo(&self.user));
            s.push(':');
            s.push_str(&encode_userinfo(&self.pass));
            s.push('@');
        }
        s.push_str(&self.host);
        s.push(':');
        s.push_str(&self.port.to_string());
        s
    }
}
pub fn default_proxy_port(scheme: &str) -> u16 {
    if scheme == "http" {
        8080
    } else {
        1080
    }
}
// URI delimiters in credentials must be escaped before splitting the proxy URL.
fn decode_userinfo(raw: &str, what: &str) -> Result<String> {
    let s = percent_decode(raw)
        .with_context(|| format!("Invalid proxy {what}: percent encoding."))?;
    ensure!(
        s.len() <= 255 && !s.chars().any(char::is_control),
        "Invalid proxy {what}."
    );
    Ok(s)
}
fn percent_decode(raw: &str) -> Result<String> {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = bytes
                .get(i + 1..i + 3)
                .filter(|h| h.iter().all(u8::is_ascii_hexdigit))
                .and_then(|h| std::str::from_utf8(h).ok())
                .context("Invalid proxy credentials.")?;
            let byte = u8::from_str_radix(hex, 16)
                .map_err(|_| anyhow::anyhow!("Invalid proxy credentials."))?;
            ensure!(byte != 0, "Invalid proxy credentials.");
            out.push(byte);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|_| anyhow::anyhow!("Invalid proxy credentials."))
}
#[cfg(test)]
fn encode_userinfo(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        if !b.is_ascii_alphanumeric() {
            out.push_str(&format!("%{b:02X}"));
        } else {
            out.push(b as char);
        }
    }
    out
}

// Parse the proxy field of a profile. Empty means direct connection.
pub fn parse_proxy(text: &str) -> Result<Option<ProxySpec>> {
    if text.is_empty() {
        return Ok(None);
    }
    ensure!(text.len() <= 2048 && !text.chars().any(|c| c.is_control() || c.is_whitespace()), "Invalid proxy address.");
    let (scheme, hostpart) = text
        .split_once("://")
        .context("Enter the proxy as socks5://host:port or http://host:port.")?;
    let scheme = scheme.to_ascii_lowercase();
    let scheme = scheme.as_str();
    ensure!(
        matches!(scheme, "socks5" | "http"),
        "Proxy must be socks5:// or http://."
    );
    let (userinfo, pass, hp) = match hostpart.rsplit_once('@') {
        Some((u, h)) => {
            ensure!(!u.contains(['@', '/', '?', '#', '\\']) && !u.starts_with(':') && !u.is_empty(), "Invalid proxy credentials.");
            let (raw_user, raw_pass) = match u.split_once(':') {
                Some((a, b)) => (a, b),
                None => (u, ""),
            };
            (
                decode_userinfo(raw_user, "username")?,
                decode_userinfo(raw_pass, "password")?,
                h,
            )
        }
        None => (String::new(), String::new(), hostpart),
    };
    ensure!(scheme != "http" || !userinfo.contains(':'), "HTTP proxy usernames cannot contain a colon.");
    // Port split mirrors parse_jump: bracketed IPv6 hosts keep colons intact.
    let (host, port) = if hp.starts_with('[') {
        let end = hp.find(']').context("Close the IPv6 bracket in the proxy host.")?;
        let h = host_token(&hp[..=end])?;
        let rest = &hp[end + 1..];
        let p = if rest.is_empty() {
            default_proxy_port(scheme)
        } else {
            port_token(rest.strip_prefix(':').context("Invalid proxy port.")?)?
        };
        (h, p)
    } else if let Some((h, p)) = hp.rsplit_once(':') {
        (host_token(h)?, port_token(p)?)
    } else {
        (host_token(hp)?, default_proxy_port(scheme))
    };
    Ok(Some(ProxySpec {
        scheme: scheme.to_owned(),
        user: userinfo,
        pass,
        host,
        port,
    }))
}

impl Profile {
    pub fn jump(&self) -> Option<(String, String, u16)> {
        parse_jump(&self.options.jump).ok().flatten()
    }
    pub fn jump_endpoint(&self) -> Option<String> {
        let (_, host, port) = self.jump()?;
        // Bracketed IPv6 literals are only needed around a non-default port, matching
        // Profile::endpoint() and OpenSSH's known_hosts lookup name.
        let bare = host.trim_start_matches('[').trim_end_matches(']');
        Some(if port == 22 {
            bare.to_owned()
        } else {
            format!("[{bare}]:{port}")
        })
    }
    pub fn jump_target(&self) -> Option<String> {
        let (user, host, port) = self.jump()?;
        let mut target = String::new();
        if !user.is_empty() {
            target.push_str(&user);
            target.push('@');
        }
        target.push_str(&host);
        if port != 22 {
            target.push(':');
            target.push_str(&port.to_string());
        }
        Some(target)
    }
    pub fn forward_args(&self) -> Vec<String> {
        let mut args = Vec::new();
        for (text, flag, dynamic) in [
            (self.options.local_forwards.as_str(), "-L", false),
            (self.options.remote_forwards.as_str(), "-R", false),
            (self.options.dynamic_forwards.as_str(), "-D", true),
        ] {
            if let Ok(rules) = parse_forwards(text, dynamic) {
                for rule in rules {
                    args.push(flag.to_string());
                    args.push(rule);
                }
            }
        }
        args
    }
}
impl Profile {
    pub fn secure(&self) -> bool {
        matches!(self.transport.as_str(), "ssh" | "sftp" | "terminal")
    }
    pub fn validate_options(&self) -> Result<()> {
        let o = &self.options;
        ensure!(
            matches!(
                self.transport.as_str(),
                "ssh" | "terminal" | "sftp" | "serial" | "telnet" | "tcp" | "local" | "vnc" | "rdp"
            ),
            "Unsupported connection type."
        );
        ensure!(
            matches!(o.login_mode.as_str(), "inherit" | "auto" | "ask" | "review"),
            "Invalid session opening preference."
        );
        ensure!(
            self.transport != "sftp" || self.auth != "interactive",
            "Interactive authentication requires an SSH terminal."
        );
        ensure!(
            (3..=120).contains(&o.timeout) && o.keep_alive <= 3600 && (1..=20).contains(&o.missed),
            "Check timeout and keepalive settings."
        );
        ensure!(
            matches!(o.family.as_str(), "auto" | "ipv4" | "ipv6")
                && matches!(
                    o.term.as_str(),
                    "xterm-256color" | "xterm" | "vt100" | "linux"
                ),
            "Invalid terminal or address family."
        );
        ensure!(
            o.group.len() <= 128 && !o.group.chars().any(char::is_control),
            "Invalid session group."
        );
        ensure!(
            o.directory.is_empty()
                || (o.directory.starts_with('/') && !o.directory.chars().any(char::is_control)),
            "Use an absolute SFTP start directory."
        );
        ensure!(
            matches!(o.shell.as_str(), "powershell" | "cmd" | "wsl")
                && matches!(o.desktop.as_str(), "window" | "full" | "multi"),
            "Invalid local session settings."
        );
        ensure!(
            matches!(o.line_end.as_str(), "cr" | "crlf" | "lf")
                && matches!(o.backspace.as_str(), "del" | "bs"),
            "Invalid key mapping."
        );
        ensure!(
            o.palette.len() <= 32 && o.palette.bytes().all(|b| b.is_ascii_lowercase()),
            "Invalid terminal theme."
        );
        ensure!(
            o.start_command.len() <= 1000
                && !o.start_command.chars().any(|c| c.is_control() && c != '\t'),
            "The command to run after login must be one line under 1000 characters."
        );
        if self.secure() {
            parse_forwards(&o.local_forwards, false)?;
            parse_forwards(&o.remote_forwards, false)?;
            parse_forwards(&o.dynamic_forwards, true)?;
            parse_jump(&o.jump)?;
        }
        ensure!(!o.proxy_auth || !o.proxy.is_empty(), "A proxy address is required for proxy authentication.");
        if !o.proxy.is_empty() {
            ensure!(self.secure(), "A proxy relay applies to SSH and SFTP connections only.");
            ensure!(o.jump.trim().is_empty(), "Choose either a jump host or a proxy.");
            parse_proxy(&o.proxy)?;
        }
        if self.transport == "serial" {
            validate_baud(o.baud)?;
            let n = self
                .host
                .strip_prefix("com")
                .and_then(|s| s.parse::<u16>().ok())
                .unwrap_or_default();
            ensure!(
                n > 0 && self.host == format!("com{n}"),
                "Choose a valid Windows COM port."
            );
            ensure!(
                (5..=8).contains(&o.bits)
                    && matches!(o.parity.as_str(), "none" | "even" | "odd")
                    && matches!(o.flow.as_str(), "none" | "hardware" | "software")
                    && matches!(o.stops, 1 | 2),
                "Invalid serial settings."
            );
        }
        Ok(())
    }
}

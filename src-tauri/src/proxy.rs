//! Negotiate a SOCKS5 or HTTP CONNECT tunnel for both host-key checks and live SSH.
//! Domain destinations are resolved by the proxy. Read only the handshake bytes,
//! leaving the SSH banner available to the consumer of the stream.
use crate::options::ProxySpec;
use anyhow::{bail, Context, Result};
use std::net::IpAddr;
use tokio::{
    io::{AsyncReadExt as _, AsyncWriteExt as _},
    net::TcpStream,
    time::{timeout, Duration},
};

/// Destination of the relayed connection. Domains travel unresolved; the
/// remote relay resolves them on its own network.
#[derive(Clone, Copy)]
pub enum Dest<'a> {
    Domain(&'a str, u16),
    Ip(IpAddr, u16),
}

// Bound both the TCP connection and the full handshake, even on a stalled relay.
const RELAY_TIMEOUT: Duration = Duration::from_secs(10);

pub async fn connect(spec: &ProxySpec, dest: &Dest<'_>) -> Result<TcpStream> {
    let dest = match *dest {
        Dest::Domain(h, p) => {
            anyhow::ensure!(
                !h.is_empty() && h.bytes().all(|b| b.is_ascii_alphanumeric() || b"-._:".contains(&b)),
                "Invalid proxy destination."
            );
            match h.parse::<IpAddr>() {
                Ok(ip) => Dest::Ip(ip, p),
                Err(_) if h.contains(':') => bail!("Invalid IPv6 destination."),
                Err(_) => *dest,
            }
        }
        other => other,
    };
    let host = spec.host.trim_start_matches('[').trim_end_matches(']');
    timeout(RELAY_TIMEOUT, async {
        let mut socket = TcpStream::connect((host, spec.port)).await
            .with_context(|| format!("Cannot contact the proxy at {}. Check the proxy settings.", spec.host))?;
        match spec.scheme.as_str() {
            "http" => http_connect(&mut socket, spec, &dest).await?,
            "socks5" => socks5(&mut socket, spec, &dest).await?,
            _ => bail!("Unsupported proxy protocol."),
        }
        Ok(socket)
    })
    .await
    .context("Proxy connection or negotiation timed out.")?
}

// ---------------------------------------------------------------------------
// SOCKS5, RFC 1928 plus the username/password subnegotiation of RFC 1929.
// ---------------------------------------------------------------------------

const AUTH_NONE: u8 = 0x00;
const AUTH_USERPASS: u8 = 0x02;

async fn socks5(s: &mut TcpStream, spec: &ProxySpec, dest: &Dest<'_>) -> Result<()> {
    let credited = !spec.user.is_empty();
    let greet: &[u8] = if credited {
        &[0x05, 0x01, AUTH_USERPASS]
    } else {
        &[0x05, 0x01, AUTH_NONE]
    };
    write_all(s, greet).await?;
    let echo = read_exact_small_n(s, 2).await?;
    // [ver, nmethods, methods…] — echoed back as [ver, chosen].
    anyhow::ensure!(
        echo.len() == 2 && echo[0] == 0x05,
        "{} did not speak SOCKS5.",
        spec.host
    );

    if credited && echo[1] == AUTH_USERPASS {
        let user = spec.user.as_bytes();
        let pass = spec.pass.as_bytes();
        anyhow::ensure!(
            !user.is_empty() && user.len() <= 255 && pass.len() <= 255,
            "Proxy credentials must be 1–255 bytes."
        );
        let mut offer = vec![0x01, user.len() as u8];
        offer.extend_from_slice(user);
        offer.push(pass.len() as u8);
        offer.extend_from_slice(pass);
        write_all(s, &offer).await?;
        let verdict = read_exact_small_n(s, 2).await?;
        anyhow::ensure!(verdict == [0x01, 0x00], "{} rejected the relay credentials. Check the proxy user and password.", spec.host);
    } else if credited || echo[1] != AUTH_NONE {
        bail!("The relay offered no supported authentication method.");
    }

    // CONNECT request. The family tag covers destination shapes before any
    // bytes leave the machine — a domain never rounds through the resolver.
    let mut ask = vec![0x05u8, 0x01, 0x00];
    match dest {
        Dest::Domain(host, _) => {
            let bytes = host.as_bytes();
            anyhow::ensure!(
                !bytes.is_empty() && bytes.len() <= 255,
                "The relay destination name is too long."
            );
            ask.push(0x03);
            ask.push(bytes.len() as u8);
            ask.extend_from_slice(bytes);
        }
        Dest::Ip(ip, _) => match ip {
            IpAddr::V4(v4) => {
                ask.push(0x01);
                ask.extend_from_slice(&v4.octets());
            }
            IpAddr::V6(v6) => {
                ask.push(0x04);
                ask.extend_from_slice(&v6.octets());
            }
        },
    }
    let dst_port = match dest {
        Dest::Domain(_, port) | Dest::Ip(_, port) => *port,
    };
    ask.extend_from_slice(&dst_port.to_be_bytes());
    write_all(s, &ask).await?;

    // Answer shape depends solely on the BND.ADDR tag the relay announces:
    // [ver rep rsv atyp] then family-dependent address, then 2 port bytes.
    let head = read_exact_small_n(s, 4).await?;
    anyhow::ensure!(head[0] == 0x05 && head[2] == 0, "{} sent a malformed SOCKS5 reply.", spec.host);
    // Fail fast on any negative reply: the caller drops the socket straight
    // afterwards, so server-side tail bytes are irrelevant and never read.
    anyhow::ensure!(head[1] == 0x00, "{}", socks_rep(head[1]));
    match head[3] {
        0x01 => {
            read_exact_small_n(s, 4 + 2).await?;
        }
        0x03 => {
            let len = read_exact_small_n(s, 1).await?[0] as usize;

            anyhow::ensure!(len > 0, "{} announced an empty bound address.", spec.host);
            read_exact_small_n(s, len + 2).await?;
        }
        0x04 => {
            read_exact_small_n(s, 16 + 2).await?;
        }
        _ => bail!("{} announced an unknown address family.", spec.host),
    }
    Ok(())
}

fn socks_rep(code: u8) -> &'static str {
    match code {
        0x01 => "The relay reported a general SOCKS5 failure.",
        0x02 => "The relay forbids reaching that host from your account.",
        0x03 => "The relay cannot route to the destination network.",
        0x04 => "The relay cannot reach the destination host.",
        0x05 => "The destination refused the relay's connection.",
        0x06 => "The relay saw a hop expiry on the way.",
        0x07 => "The relay does not implement CONNECT.",
        _ => "The relay rejected the destination address type.",
    }
}


// ---------------------------------------------------------------------------
// HTTP CONNECT, checked header-block style; headers capped defensively.
// ---------------------------------------------------------------------------

const MAX_HEADERS: usize = 8192;

async fn http_connect(s: &mut TcpStream, spec: &ProxySpec, dest: &Dest<'_>) -> Result<()> {
    let authority = match dest {
        Dest::Domain(h, p) => format!("{h}:{p}"),
        Dest::Ip(ip, p) => format!("{}:{p}", display_ip(ip)),
    };
    let mut req = format!(
        "CONNECT {authority} HTTP/1.1\r\nHost: {authority}\r\nUser-Agent: MoonTerm\r\n"
    );
    if !spec.user.is_empty() {
        use base64::Engine as _;
        let raw = format!("{}:{}", spec.user, spec.pass);
        req.push_str(&format!(
            "Proxy-Authorization: Basic {}\r\n",
            base64::engine::general_purpose::STANDARD.encode(raw)
        ));
    }
    req.push_str("\r\n");
    write_all(s, req.as_bytes()).await?;

    // Accumulate until the blank line closes the header block.
    let mut seen: Vec<u8> = Vec::with_capacity(256);
    loop {
        let mut chunk = [0u8; 1];
        let n = s.read(&mut chunk).await.context("Reading the relay reply failed.")?;
        if n == 0 {
            bail!("The relay closed the connection before answering CONNECT.");
        }
        anyhow::ensure!(seen.len() < MAX_HEADERS, "The proxy's CONNECT reply is too large.");
        seen.push(chunk[0]);
        if seen.ends_with(b"\r\n\r\n") {
            break;
        }
    }
    let text = String::from_utf8_lossy(&seen);
    let mut line = text.lines().next().unwrap_or("").split_ascii_whitespace();
    let protocol = line.next().unwrap_or("");
    let status = line.next().unwrap_or("");
    anyhow::ensure!(
        matches!(protocol, "HTTP/1.0" | "HTTP/1.1") && status.len() == 3 && status.bytes().all(|b| b.is_ascii_digit()),
        "Malformed HTTP proxy response."
    );
    anyhow::ensure!(
        status.starts_with('2'),
        "HTTP proxy returned {status}. Check the proxy credentials and access rules."
    );
    Ok(())
}

fn display_ip(ip: &IpAddr) -> String {
    if ip.is_ipv6() {
        format!("[{ip}]")
    } else {
        ip.to_string()
    }
}

// ---------------------------------------------------------------------------
// Shared IO frames — ownership stays with the single TcpStream everywhere.
// ---------------------------------------------------------------------------

async fn write_all(s: &mut TcpStream, bytes: &[u8]) -> Result<()> {
    s.write_all(bytes).await.context("The relay dropped the connection mid-dialogue.")?;
    s.flush().await.context("The relay dropped the connection mid-dialogue.")?;
    Ok(())
}

// Exact-size plain reads buffer inside the returned Vec; callers size them
// strictly by the framing contract, so no byte can slip past either party.
async fn read_exact_small_n(s: &mut TcpStream, want: usize) -> Result<Vec<u8>> {
    let mut buf = vec![0u8; want];
    s.read_exact(&mut buf).await.context("While reading the relay reply.")?;
    Ok(buf)
}

// ---------------------------------------------------------------------------
#[cfg(test)]
mod tests {
    use super::*;
    use crate::options::parse_proxy;
    use tokio::net::TcpListener;

    async fn fixture(scheme: &str) -> (TcpListener, ProxySpec) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("{scheme}://user:p%40ss@{}", listener.local_addr().unwrap());
        (listener, parse_proxy(&url).unwrap().unwrap())
    }

    #[test]
    fn socks5_auth_domain_and_prefetched_banner() {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let (listener, spec) = fixture("socks5").await;
            let server = tokio::spawn(async move {
                let (mut socket, _) = listener.accept().await.unwrap();
                assert_eq!(read_exact_small_n(&mut socket, 3).await.unwrap(), [5,1,2]);
                socket.write_all(&[5,2]).await.unwrap();
                assert_eq!(read_exact_small_n(&mut socket, 11).await.unwrap(), b"\x01\x04user\x04p@ss");
                socket.write_all(&[1,0]).await.unwrap();
                assert_eq!(read_exact_small_n(&mut socket, 19).await.unwrap(), b"\x05\x01\x00\x03\x0cloop.invalid\x00\x16");
                socket.write_all(b"\x05\x00\x00\x01\x00\x00\x00\x00\x00\x00SSH-").await.unwrap();
            });
            let mut stream = connect(&spec,&Dest::Domain("loop.invalid",22)).await.unwrap();
            assert_eq!(read_exact_small_n(&mut stream,4).await.unwrap(), b"SSH-");
            server.await.unwrap();
        })
    }

    #[test]
    fn socks5_refuses_auth_downgrade() {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let (listener, spec) = fixture("socks5").await;
            let server = tokio::spawn(async move {
                let (mut socket, _) = listener.accept().await.unwrap();
                read_exact_small_n(&mut socket,3).await.unwrap();
                socket.write_all(&[5,0]).await.unwrap();
                assert_eq!(socket.read(&mut [0;1]).await.unwrap(),0);
            });
            assert!(connect(&spec,&Dest::Domain("127.0.0.1",22)).await.is_err());
            server.await.unwrap();
        })
    }

    #[test]
    fn http_authority_credentials_and_status_validation() {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            for status in ["200 OK","407 Proxy Authentication Required","2bad","20"] {
                let (listener, spec) = fixture("http").await;
                let server = tokio::spawn(async move {
                    let (mut socket, _) = listener.accept().await.unwrap();
                    let mut request = Vec::new();
                    while !request.ends_with(b"\r\n\r\n") {
                        request.push(socket.read_u8().await.unwrap());
                    }
                    let request = String::from_utf8(request).unwrap();
                    assert!(request.starts_with("CONNECT [2001:db8::1]:22 HTTP/1.1\r\n"));
                    assert!(request.contains("Proxy-Authorization: Basic dXNlcjpwQHNz\r\n"));
                    socket.write_all(format!("HTTP/1.1 {status}\r\n\r\nSSH-").as_bytes()).await.unwrap();
                });
                let result = connect(&spec,&Dest::Domain("2001:db8::1",22)).await;
                if status == "200 OK" {
                    assert_eq!(read_exact_small_n(&mut result.unwrap(),4).await.unwrap(), b"SSH-");
                } else {
                    assert!(result.is_err());
                }
                server.await.unwrap();
            }
        })
    }
}

//! User-directed reading. Only HTTPS on a vetted public origin, with pinned DNS
//! answers, no cookies, no auth, no proxies, no scripts and no cross-site redirects.
use anyhow::{bail, ensure, Context, Result};
use reqwest::{redirect::Policy, Client, Url};
use scraper::{Html, Selector};
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    net::{Ipv4Addr, SocketAddr},
    time::Duration,
};
use tokio::time::{sleep, timeout};
const BOT: &str = "MoonTermReader";
fn public(ip: Ipv4Addr) -> bool {
    let [a, b, c, _] = ip.octets();
    !matches!(a, 0 | 10 | 127 | 224..=255)
        && !(a == 100 && (64..=127).contains(&b))
        && !(a == 169 && b == 254)
        && !(a == 172 && (16..=31).contains(&b))
        && !(a == 192 && (b == 168 || b == 0 || (b == 88 && c == 99)))
        && !(a == 198 && (b == 18 || b == 19 || (b == 51 && c == 100)))
        && !(a == 203 && b == 0 && c == 113)
}
pub fn address(raw: &str) -> Result<Url> {
    ensure!(raw.len() < 2000, "Use a shorter page address.");
    let mut u = Url::parse(raw.trim()).context("Enter a complete public HTTPS address.")?;
    u.set_fragment(None);
    let host = u.domain().context("Use a public website name.")?;
    ensure!(
        u.scheme() == "https"
            && u.port_or_known_default() == Some(443)
            && u.username().is_empty()
            && u.password().is_none()
            && u.query().is_none()
            && host.contains('.')
            && !host.ends_with('.')
            && ![
                ".local",
                ".internal",
                ".lan",
                ".home",
                ".localhost",
                ".onion"
            ]
            .iter()
            .any(|s| host.ends_with(s)),
        "Use a public HTTPS page without login details, custom ports or query parameters."
    );
    Ok(u)
}
async fn client(url: &Url) -> Result<Client> {
    let host = url.domain().context("Missing site name")?;
    let resolved = timeout(Duration::from_secs(6), tokio::net::lookup_host((host, 443))).await??;
    let mut vetted = vec![];
    for addr in resolved {
        if let SocketAddr::V4(ip) = addr {
            ensure!(
                public(*ip.ip()),
                "Local or reserved addresses cannot be read."
            );
            vetted.push(addr)
        }
    }
    ensure!(
        !vetted.is_empty(),
        "This reader needs a public IPv4 website."
    );
    Ok(Client::builder()
        .no_proxy()
        .https_only(true)
        .redirect(Policy::none())
        .resolve_to_addrs(host, &vetted)
        .user_agent("MoonTermReader/1.4")
        .connect_timeout(Duration::from_secs(7))
        .timeout(Duration::from_secs(18))
        .build()?)
}
fn allowed(robots: &str, url: &Url) -> bool {
    robotstxt::DefaultMatcher::default().one_agent_allowed_by_robots(robots, BOT, url.as_str())
}
async fn fetch(c: &Client, mut url: Url, robots: Option<&str>) -> Result<(Url, String)> {
    for _ in 0..4 {
        if let Some(rules) = robots {
            ensure!(
                allowed(rules, &url),
                "The site does not permit reading this page."
            )
        }
        let mut response = c
            .get(url.clone())
            .header("accept", "text/html, text/plain")
            .send()
            .await
            .map_err(|_| anyhow::anyhow!("Website unavailable or timed out."))?;
        if response.status().is_redirection() {
            let location = response
                .headers()
                .get("location")
                .context("Missing redirect target.")?
                .to_str()?;
            let target = address(url.join(location)?.as_str())?;
            ensure!(
                target.origin() == url.origin(),
                "The website redirects to a different site. Use its final address."
            );
            url = target;
            continue;
        }
        if robots.is_none() && matches!(response.status().as_u16(), 404 | 410) {
            return Ok((url, String::new()));
        }
        ensure!(
            response.status().is_success(),
            "Site returned HTTP {}.",
            response.status().as_u16()
        );
        let kind = response
            .headers()
            .get("content-type")
            .and_then(|s| s.to_str().ok())
            .unwrap_or("")
            .to_ascii_lowercase();
        let plain = kind.starts_with("text/plain");
        ensure!(
            plain
                || (robots.is_some()
                    && (kind.starts_with("text/html")
                        || kind.starts_with("application/xhtml+xml"))),
            "This site did not return a supported public text page or robots policy."
        );
        let cap = if robots.is_none() {
            512 * 1024
        } else {
            2 * 1024 * 1024
        };
        let mut bytes = vec![];
        while let Some(chunk) = response.chunk().await? {
            ensure!(
                bytes.len() + chunk.len() <= cap,
                "This page exceeds the reader size limit."
            );
            bytes.extend_from_slice(&chunk)
        }
        let data = String::from_utf8_lossy(&bytes).to_string();
        if plain && robots.is_some() {
            return Ok((
                url,
                format!(
                    "<article><p>{}</p></article>",
                    data.replace('&', "&amp;")
                        .replace('<', "&lt;")
                        .replace('>', "&gt;")
                ),
            ));
        }
        return Ok((url, data));
    }
    bail!("Too many redirects.")
}
fn extract(url: &Url, body: &str) -> Result<(Value, Vec<Url>)> {
    let doc = Html::parse_document(body);
    let select = |s| Selector::parse(s).expect("static selector");
    let root = doc
        .select(&select("main,article"))
        .next()
        .unwrap_or_else(|| doc.root_element());
    let title = doc
        .select(&select("title,h1"))
        .next()
        .map(|n| n.text().collect::<Vec<_>>().join(" "))
        .unwrap_or_else(|| url.domain().unwrap_or_default().to_owned());
    let mut text = String::new();
    for n in root.select(&select("h1,h2,h3,h4,p,pre,blockquote,li,td,dt,dd")) {
        if n.ancestors()
            .filter_map(scraper::ElementRef::wrap)
            .any(|a| {
                matches!(
                    a.value().name(),
                    "header"
                        | "nav"
                        | "footer"
                        | "aside"
                        | "form"
                        | "li"
                        | "blockquote"
                        | "script"
                        | "style"
                        | "noscript"
                )
            })
        {
            continue;
        }
        let line = n
            .text()
            .flat_map(str::split_whitespace)
            .collect::<Vec<_>>()
            .join(" ");
        if !line.is_empty() {
            text.push_str(&line);
            text.push('\n')
        }
        if text.len() >= 16000 {
            break;
        }
    }
    ensure!(
        text.trim().len() >= 30,
        "No readable article found. Use a static documentation page."
    );
    let mut links = vec![];
    let mut seen = HashSet::from([url.to_string()]);
    for a in root.select(&select("a[href]")) {
        let Some(target) = a
            .attr("href")
            .and_then(|v| url.join(v).ok())
            .and_then(|v| address(v.as_str()).ok())
        else {
            continue;
        };
        let path = target.path().to_ascii_lowercase();
        if target.origin() != url.origin()
            || !seen.insert(target.to_string())
            || [
                "login",
                "logout",
                "signout",
                "signin",
                "auth/",
                "delete",
                "remove",
                "unsubscribe",
                "download",
                "admin/",
            ]
            .iter()
            .any(|k| path.contains(k))
        {
            continue;
        }
        let leaf = path.rsplit('/').next().unwrap_or("");
        if leaf.contains('.')
            && ![".htm", ".html", ".txt"]
                .iter()
                .any(|ext| leaf.ends_with(ext))
        {
            continue;
        }
        links.push(target);
        if links.len() >= 12 {
            break;
        }
    }
    Ok((
        json!({"title":title.trim().chars().take(130).collect::<String>(),"url":url.as_str(),"body":text.chars().take(12000).collect::<String>()}),
        links,
    ))
}
pub async fn read(input: &str, follow: bool) -> Result<Value> {
    let url = address(input)?;
    let c = client(&url).await?;
    let (_, robots) = fetch(&c, url.join("/robots.txt")?, None)
        .await
        .context("Could not verify this site's reading policy.")?;
    let (main, html) = fetch(&c, url, Some(&robots)).await?;
    let (page, links) = extract(&main, &html)?;
    let mut pages = vec![page];
    let mut warnings = 0;
    if follow {
        for extra in links.into_iter().filter(|u| allowed(&robots, u)).take(2) {
            sleep(Duration::from_secs(1)).await;
            if let Ok((target, html)) = fetch(&c, extra, Some(&robots)).await {
                if !pages.iter().any(|p| p["url"] == target.as_str()) {
                    if let Ok((page, _)) = extract(&target, &html) {
                        pages.push(page);
                        continue;
                    }
                }
            }
            warnings += 1;
        }
    }
    Ok(json!({"pages":pages,"skipped":warnings}))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn public_pages_only() {
        for url in [
            "http://example.com",
            "https://127.0.0.1",
            "file:///C:/x",
            "https://user@example.com",
            "https://example.com/?key=secret",
            "https://example.com:8443",
            "https://x.local",
            "https://[::1]",
        ] {
            assert!(address(url).is_err())
        }
        for ip in [
            "127.0.0.1",
            "10.1.1.1",
            "192.168.1.136",
            "169.254.169.254",
            "100.96.0.1",
            "192.0.2.1",
            "172.31.0.1",
            "224.1.1.1",
        ] {
            assert!(!public(ip.parse().unwrap()))
        }
        let page = address("https://example.org/docs").unwrap();
        assert!(!allowed("User-agent: *\nDisallow: /docs", &page));
        let (data,links)=extract(&page,r#"<head><title>Guide</title></head><main><script>OMIT</script><p>Server monitoring made easy for everyone.</p><a href='/guide'>ok</a><a href='https://other.example/'>no</a><a href='/logout'>no</a></main>"#).unwrap();
        assert_eq!(links.len(), 1);
        assert!(!data.to_string().contains("OMIT"));
    }
    #[tokio::test]
    #[ignore = "live smoke test for the opt-in public page reader"]
    async fn public_smoke() {
        let data = read("https://rust-lang.org/learn", true).await.unwrap();
        assert!(!data["pages"].as_array().unwrap().is_empty());
        println!(
            "Public pages read: {}",
            data["pages"].as_array().unwrap().len()
        );
    }
}

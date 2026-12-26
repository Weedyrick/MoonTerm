//! Explicit ZapX Customer API routes. Never forward raw responses or credentials.
use anyhow::{bail, ensure, Result};
use serde_json::{json, Value};
use std::net::IpAddr;

fn label(value: &Value) -> String {
    value
        .as_str()
        .unwrap_or_default()
        .chars()
        .filter(|c| {
            !c.is_control() && !matches!(*c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        })
        .take(80)
        .collect()
}

fn servers(body: &[u8], collection: &str) -> Result<Value> {
    let result: Value =
        serde_json::from_slice(body).map_err(|_| anyhow::anyhow!("Invalid ZapX response."))?;
    ensure!(result["success"] == true, "ZapX could not list servers.");
    let Some(rows) = result["data"][collection].as_array() else {
        bail!("Unexpected ZapX inventory format.");
    };
    ensure!(rows.len() <= 2000, "Too many servers to display.");
    Ok(Value::Array(
        rows.iter()
            .map(|row| {
                let host = ["primaryIp", "ipv6Address"]
                    .iter()
                    .filter_map(|field| row[*field].as_str()?.parse::<IpAddr>().ok())
                    .find(|ip| !ip.is_unspecified() && !ip.is_loopback() && !ip.is_multicast());
                json!({
                    "id": row["id"].as_str().unwrap_or_default(),
                    "name": label(&row["name"]),
                    "host": host.map(|ip| ip.to_string()),
                    "game": label(&row["game"]),
                    "status": label(&row["status"]),
                    "region": label(&row["regionDisplayName"]),
                    "windows": row["isWindows"] == true
                })
            })
            .collect(),
    ))
}

fn identifier(m: &Value, field: &str) -> Result<String> {
    let id = crate::s(m, field);
    ensure!(
        (1..=128).contains(&id.len())
            && id
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-')),
        "Invalid ZapX identifier."
    );
    Ok(id.to_owned())
}

fn route(m: &Value, collection: &str, action: &str) -> Result<(reqwest::Method, String, Value)> {
    use reqwest::Method;
    let base = format!("https://zap-hosting.com/api/v1/{collection}");
    if action == "verify" {
        return Ok((
            Method::GET,
            "https://zap-hosting.com/api/v1/me".into(),
            Value::Null,
        ));
    }
    if action == "list" {
        return Ok((Method::GET, base, Value::Null));
    }
    let id = identifier(m, "server")?;
    let root = format!("{base}/{id}");
    let dedicated = collection == "dedicated-servers";
    let mut body = Value::Null;
    let mut method = Method::GET;
    if !matches!(action, "metrics" | "backups") {
        ensure!(
            m["confirmed"] == true && crate::s(m, "target") == id,
            "Confirm the selected server first."
        );
        method = Method::POST;
    }
    let path = match action {
        "metrics" => match (collection, crate::s(m, "period")) {
            ("dedicated-servers", "" | "1h") => "metrics?range=1h",
            ("dedicated-servers", "24h") => "metrics?range=24h",
            ("dedicated-servers", "7d") => "metrics?range=7d",
            ("vservers", "" | "1h") => "metrics?timeframe=hour",
            ("vservers", "24h") => "metrics?timeframe=day",
            ("vservers", "7d") => "metrics?timeframe=week",
            ("gameservers", "") => "metrics",
            _ => anyhow::bail!("Unsupported metrics period."),
        }
        .into(),
        "start" | "restart" | "stop" => {
            if dedicated && action != "start" {
                body = json!({"mode":if action=="restart" {"gracefulRestart"} else {"gracefulShutdown"}});
            }
            action.to_owned()
        }
        "backups" | "create" if !dedicated => {
            if action == "create" {
                body = json!({});
            }
            "backups".into()
        }
        "restore" | "delete" if !dedicated => {
            let backup = identifier(m, "backup")?;
            ensure!(
                crate::s(m, "confirmBackup") == backup,
                "Confirm the selected backup first."
            );
            if action == "restore" {
                body = json!({"confirm":true});
                format!("backups/{backup}/restore")
            } else {
                method = Method::DELETE;
                format!("backups/{backup}")
            }
        }
        _ => bail!("Unsupported ZapX action."),
    };
    Ok((method, format!("{root}/{path}"), body))
}

fn project(body: &[u8], action: &str, collection: &str) -> Result<Value> {
    if action == "list" {
        return servers(
            body,
            if collection == "dedicated-servers" {
                "dedicatedServers"
            } else {
                collection
            },
        );
    }
    let v: Value =
        serde_json::from_slice(body).map_err(|_| anyhow::anyhow!("Invalid ZapX response."))?;
    ensure!(v["success"] == true, "ZapX did not accept the request.");
    let d = &v["data"];
    match action {
        "verify" => Ok(json!(true)),
        "metrics" => {
            let metrics = d.get("metrics").unwrap_or(d);
            let points = metrics
                .get("points")
                .or_else(|| metrics.get("history"))
                .unwrap_or(metrics)
                .as_array()
                .map(Vec::as_slice)
                .unwrap_or_else(|| std::slice::from_ref(metrics));
            let mut out = Vec::new();
            // Spread the display budget across the full interval, including both endpoints.
            let count = points.len().min(120);
            for i in 0..count {
                let index = if count < 2 {
                    0
                } else {
                    i * (points.len() - 1) / (count - 1)
                };
                let p = &points[index];
                let memory = p["memoryUsedMb"]
                    .as_f64()
                    .or_else(|| p["memory"]["usedMb"].as_f64());
                let max = p["memoryMaxMb"]
                    .as_f64()
                    .or_else(|| p["memory"]["limitMb"].as_f64());
                out.push(json!({
                    "time":p["time"].as_i64(), "sampled":label(p.get("timestamp").unwrap_or(&p["sampledAt"])),
                    "watts":p["powerWatts"].as_f64(),
                    "cpuTemp":p["cpuTemperatureC"].as_f64(),
                    "caseTemp":p["chassisTemperatureC"].as_f64(),
                    "fan":p["fanSpeed"].as_f64(),"fanUnit":label(&metrics["series"]["fan"]["unit"]),
                    "cpu":p["cpuPercent"].as_f64(),
                    "ram":p["memory"]["percent"].as_f64().or_else(||Some(memory?*100.0/max.filter(|n| *n>0.0)?)),
                    "rx":p["netInBytes"].as_f64(),"tx":p["netOutBytes"].as_f64(),
                    "disk":p["disk"]["percent"].as_f64(),
                    "read":p["diskReadBytes"].as_f64(),"write":p["diskWriteBytes"].as_f64()
                }));
            }
            Ok(Value::Array(out))
        }
        "backups" => {
            let Some(rows) = d["backups"].as_array() else {
                bail!("Unexpected backup list.")
            };
            let rows:Vec<_>=rows.iter().map(|b|json!({
                "id":b["id"].as_str(),"status":label(&b["status"]),"name":label(&b["name"]),
                "created":label(&b["createdAt"]),"kind":label(&b["type"]),
                "mb":b["sizeMb"].as_f64().or_else(||b["sizeBytes"].as_f64().map(|n|n/1048576.0)),
                "restore":b["restorable"].as_bool().unwrap_or_else(||collection=="gameservers" && matches!(crate::s(b,"status").to_ascii_lowercase().as_str(),"completed"|"success"|"ready"|"finished"))
            })).collect();
            Ok(
                json!({"rows":rows,"remaining":d["slots"]["remaining"].as_u64(),"canCreate":d["slots"]["canCreate"].as_bool()}),
            )
        }
        _ => Ok(json!(true)),
    }
}

#[cfg(feature = "fixture")]
pub async fn inventory(m: Value) -> Result<Value> {
    ensure!(
        m["token"] == "zapx_test_only" && m["kind"] == "vps",
        "Live ZapX access is disabled in test builds."
    );
    let action = if m["op"] == "zapxInventory" {
        "list"
    } else {
        crate::s(&m, "action")
    };
    route(&m, "vservers", action)?;
    let data = match action {
        "list" => {
            json!({"vservers":[{"id":"lab1","name":"Demo server","primaryIp":"192.0.2.7","status":"running","regionDisplayName":"Test region"}]})
        }
        "metrics" => {
            json!({"metrics":{"points":(1..=45).map(|i|json!({"cpuPercent":20+i%13,"memoryUsedMb":50+i/3,"memoryMaxMb":100,"netInBytes":1024*i,"netOutBytes":1024*(i%17)})).collect::<Vec<_>>()}})
        }
        "backups" => {
            json!({"backups":[{"id":"slot1","createdAt":"2026-12-01T12:00:00Z","status":"completed","type":"manual","restorable":true,"sizeMb":512}],"slots":{"remaining":2,"canCreate":true}})
        }
        _ => json!({}),
    };
    project(
        &serde_json::to_vec(&json!({"success":true,"data":data}))?,
        action,
        "vservers",
    )
}

#[cfg(not(feature = "fixture"))]
pub async fn inventory(mut message: Value) -> Result<Value> {
    use reqwest::{redirect::Policy, Client};
    use std::time::Duration;
    use zeroize::Zeroizing;

    let Value::String(raw) = message["token"].take() else {
        bail!("Enter a ZapX API key.")
    };
    let token = Zeroizing::new(raw);
    ensure!(
        token.starts_with("zapx_")
            && (6..=512).contains(&token.len())
            && token.bytes().all(|c| c.is_ascii_graphic()),
        "Enter a valid ZapX API key."
    );
    let collection = match crate::s(&message, "kind") {
        "vps" => "vservers",
        "dedicated" => "dedicated-servers",
        "game" => "gameservers",
        _ => bail!("Choose VPS or dedicated servers."),
    };
    let action = if message["op"] == "zapxInventory" {
        "list"
    } else {
        crate::s(&message, "action")
    };
    let (method, url, payload) = route(&message, collection, action)?;
    let write = method != reqwest::Method::GET;
    let client = Client::builder()
        .https_only(true)
        .redirect(Policy::none())
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|_| anyhow::anyhow!("Unable to initialize HTTPS."))?;
    let mut request = client.request(method, url).bearer_auth(token.as_str());
    if !payload.is_null() {
        request = request
            .header("Content-Type", "application/json")
            .body(payload.to_string());
    }
    let mut response = request.send().await.map_err(|_| {
        anyhow::anyhow!(if write {
            "Result unknown. Check ZapX before retrying."
        } else {
            "Cannot reach ZapX. Check your connection."
        })
    })?;
    drop(token);
    match response.status().as_u16() {
        200..=203 => (),
        204 if write => return Ok(json!(true)),
        401 => bail!("ZapX rejected this key. Check or replace it in API Access."),
        402 | 403 => bail!("Check your ZapX Pass and permissions for this action."),
        409 => bail!("ZapX reports a conflict. Check active jobs and backup limits."),
        429 => bail!("ZapX rate limit reached. Wait before retrying."),
        _ => bail!(
            "ZapX returned HTTP {}. Check server state before retrying.",
            response.status().as_u16()
        ),
    }
    let mut body = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| anyhow::anyhow!("Incomplete ZapX response."))?
    {
        ensure!(
            body.len() + chunk.len() <= 2_097_152,
            "ZapX inventory exceeds 2 MiB."
        );
        body.extend_from_slice(&chunk);
    }
    project(&body, action, collection)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn restricted_actions() {
        let mut m = json!({"server":"srv-1","backup":"b1"});
        for action in ["start", "stop", "restart", "create", "restore", "delete"] {
            assert!(route(&m, "vservers", action).is_err());
        }
        m["target"] = json!("srv-1");
        m["confirmed"] = json!(true);
        assert!(route(&m, "vservers", "restore").is_err());
        m["confirmBackup"] = json!("b1");
        let (method, url, body) = route(&m, "vservers", "restore").unwrap();
        assert_eq!(method, reqwest::Method::POST);
        assert_eq!(
            url,
            "https://zap-hosting.com/api/v1/vservers/srv-1/backups/b1/restore"
        );
        assert_eq!(body, json!({"confirm":true}));
        assert_eq!(
            route(&m, "gameservers", "delete").unwrap().0,
            reqwest::Method::DELETE
        );
        assert_eq!(
            route(&m, "dedicated-servers", "stop").unwrap().2["mode"],
            "gracefulShutdown"
        );
        assert!(route(&m, "dedicated-servers", "backups").is_err());
        assert!(route(&m, "vservers", "wipe").is_err());
        m["server"] = json!("../other");
        assert!(route(&m, "gameservers", "metrics").is_err());
    }
    #[test]
    fn metric_periods() {
        for (period, frame) in [("1h", "hour"), ("24h", "day"), ("7d", "week")] {
            let m = json!({"server":"srv-1","period":period});
            assert!(route(&m, "vservers", "metrics")
                .unwrap()
                .1
                .ends_with(&format!("metrics?timeframe={frame}")));
            assert!(route(&m, "dedicated-servers", "metrics")
                .unwrap()
                .1
                .ends_with(&format!("metrics?range={period}")));
            assert!(route(&m, "gameservers", "metrics").is_err());
        }
        assert!(route(
            &json!({"server":"srv-1","period":"other"}),
            "vservers",
            "metrics"
        )
        .is_err());
        assert!(route(&json!({"server":"srv-1"}), "gameservers", "metrics")
            .unwrap()
            .1
            .ends_with("/metrics"));
    }
    #[test]
    fn metric_history_keeps_both_ends() {
        for n in [0, 1, 120, 121, 500] {
            let input = json!({"success":true,"data":{"metrics":{"points":(0..n).map(|time|json!({"time":time})).collect::<Vec<_>>()}}});
            let rows =
                project(&serde_json::to_vec(&input).unwrap(), "metrics", "vservers").unwrap();
            let points = rows.as_array().unwrap();
            assert_eq!(points.len(), n.min(120));
            if n > 0 {
                assert_eq!(points[0]["time"], 0);
                assert_eq!(points.last().unwrap()["time"], n - 1);
            }
        }
    }
    #[test]
    fn dashboard_projection() {
        let sensors=br#"{"success":true,"data":{"points":[{"powerWatts":205,"cpuTemperatureC":41,"timestamp":"2026-12-23T10:00:00Z"}]}}"#;
        let p = project(sensors, "metrics", "dedicated-servers").unwrap();
        assert_eq!(p[0]["watts"], 205.0);
        assert_eq!(p[0]["cpuTemp"], 41.0);
        let data=br#"{"success":true,"data":{"metrics":{"points":[{"memoryUsedMb":25,"memoryMaxMb":100,"cpuPercent":0,"private":"omit"}]}}}"#;
        let rows = project(data, "metrics", "vservers").unwrap();
        assert_eq!(rows[0]["ram"], 25.0);
        assert_eq!(rows[0]["cpu"], 0.0);
        assert!(!rows.to_string().contains("omit"));
        let data=br#"{"success":true,"data":{"backups":[{"id":"b","sizeBytes":1048576,"status":"completed"}]}}"#;
        let backups = project(data, "backups", "gameservers").unwrap();
        assert_eq!(backups["rows"][0]["mb"], 1.0);
        assert_eq!(backups["rows"][0]["restore"], true);
        assert!(project(br#"{"success":false}"#, "verify", "gameservers").is_err());
    }
    #[test]
    fn projects_only_inventory_fields() {
        let data = br#"{"success":true,"data":{"vservers":[{"name":"lab","primaryIp":"192.0.2.4","isWindows":true,"extra":"omit"}]}}"#;
        assert_eq!(
            servers(data, "vservers").unwrap(),
            json!([{
                "id":"","game":"","name":"lab","host":"192.0.2.4","windows":true,"status":"","region":""
            }])
        );
        assert!(servers(data, "dedicatedServers").is_err());
        assert!(servers(b"invalid", "vservers").is_err());
    }
    #[test]
    fn validates_addresses_and_uses_ipv6() {
        let data = br#"{"success":true,"data":{"dedicatedServers":[{"primaryIp":"bad host","ipv6Address":"2001:db8::1"},{"primaryIp":"127.0.0.1"}]}}"#;
        let rows = servers(data, "dedicatedServers").unwrap();
        assert_eq!(rows[0]["host"], "2001:db8::1");
        assert!(rows[1]["host"].is_null());
    }
}

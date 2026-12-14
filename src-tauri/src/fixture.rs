// Only compiled into the test executable. The test server uses disposable keys
// on 127.0.0.1 and never executes an operating system command.
use super::*;
use std::{fs, path::PathBuf, time::Duration};
fn dir() -> PathBuf {
    PathBuf::from(std::env::var("MOON_TEST").expect("Run via tests/run.py"))
}
pub fn launch(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(850));
        let cfg = fs::read_to_string(dir().join("test.json")).unwrap();
        let code = fs::read_to_string(dir().join("../../flow.js")).unwrap();
        let ui = app.get_webview_window("main").unwrap();
        ui.set_title(&format!("MoonTerm Test {}", std::process::id()))
            .unwrap();
        ui.eval(format!("window.fixture={cfg};\n{code}")).unwrap();
    });
}
pub fn rpc(app: &AppHandle, m: &Value) -> Result<Value> {
    match s(m, "task") {
        "windowStatus" | "resizeTool" | "restoreMain" | "closeTool" => {
            let main = app.get_window("main").unwrap();
            let tool = app.get_window("tool").context("No tool window")?;
            match s(m, "task") {
                "restoreMain" => {
                    main.unminimize()?;
                    main.set_focus()?;
                }
                "resizeTool" => tool.set_size(tauri::LogicalSize::new(625., 595.))?,
                "closeTool" => tool.close()?,
                _ => {}
            }
            return Ok(json!({"main":main.inner_size()?,"min":main.is_minimized()?,
              "visible":tool.is_visible()?,"tool":tool.inner_size()?,
              "label":app.get_webview("main").unwrap().window().label()}));
        }
        "setupPreview" => {
            crate::av::SIMULATED.store(if m["enabled"] == true { 1 } else { 0 }, Ordering::Release);
        }
        "conflict" => {
            fs::write(
                dir().join("sandbox/config.json"),
                b"{ \"otherWriter\": true }",
            )?;
        }
        "manySockets" => {
            use std::io::Write;
            let mut file = std::io::BufWriter::new(
                fs::OpenOptions::new()
                    .append(true)
                    .open(dir().join("sandbox/proc/net/tcp"))?,
            );
            for i in 0..3200 {
                writeln!(file,"{}: 0100007F:0016 0100007F:{:04X} 01 00000000:00000000 00:00000000 00000000 1000 0 7",i+3,25000+i)?;
            }
            file.flush()?;
        }
        "procVisibility" => {
            fs::write(
                dir().join("visibility"),
                if m["visible"] == true { "on" } else { "off" },
            )?;
        }
        "socket" => {
            use std::io::Write;
            let mut file = fs::OpenOptions::new()
                .append(true)
                .open(dir().join("sandbox/proc/net/tcp"))?;
            writeln!(
                file,
                "2: 0100007F:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000 1002 0 7"
            )?;
        }
        "mismatch" => {
            let db = Db::open()?;
            let mut hosts = db.get(HOSTS)?;
            for (_, pin) in hosts.as_object_mut().unwrap() {
                pin["fingerprint"] = json!("SHA256:different-fixture-key");
            }
            db.set(HOSTS, &hosts)?;
        }
        "screen" => {
            let name = s(m, "name");
            ensure!(
                name.chars().all(|c| c.is_ascii_alphanumeric()),
                "Invalid screenshot name"
            );
            fs::write(dir().join("shot"), name)?;
            for _ in 0..100 {
                if !dir().join("shot").exists() {
                    break;
                }
                std::thread::sleep(Duration::from_millis(50));
            }
        }
        "small" | "large" => {
            let size = if s(m, "task") == "small" {
                (895., 590.)
            } else {
                (1300., 825.)
            };
            app.get_webview_window("main")
                .unwrap()
                .set_size(tauri::LogicalSize::new(size.0, size.1))?;
        }
        "finish" => {
            fs::write(dir().join("result.txt"), s(m, "result"))?;
            app.state::<State>().shutdown();
            app.exit(0);
        }
        "log" => {
            fs::write(dir().join("progress.txt"), s(m, "text"))?;
        }
        _ => {}
    }
    Ok(Value::Null)
}

// Deterministic demo data keeps PC names, addresses and process names off test images.
pub fn pc_sample(op: &str) -> Option<Value> {
    static SAMPLE: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let input = match op {
        "pcStats" => {
            let i = SAMPLE.fetch_add(1, Ordering::SeqCst) + 1;
            let wave = (i % 9) as i64;
            let wave = (wave * (9 - wave)) as u64;
            json!({"clock":337813000+i*1000,"cpu":890000+i*1000,"idle":540000+i*724,
              "ram":34359738368u64,"free":22388998144u64,
              "adapters":[{"id":"lab1","name":"Ethernet","index":3,"type":"Ethernet","physical":true,"online":true,
              "description":"Gigabit Ethernet controller","mac":"02-00-00-00-00-1A","mtu":1500,"inSpeed":1000000000,"outSpeed":1000000000,
              "rx":18371031234u64+i*4900000+wave*395000,"tx":3871838291u64+i*1100000+(20-wave)*87000,
              "rxPackets":1231249+i*1781,"txPackets":907842+i*378,"rxErrors":0,"txErrors":0,"rxDrops":0,"txDrops":0},
              {"id":"lab2","name":"Wi-Fi","index":9,"type":"Wi-Fi","physical":true,"online":false,"description":"Wireless adapter","mac":"02-00-00-00-00-1B","mtu":1500,"inSpeed":null,"outSpeed":null,"rx":120,"tx":0,"rxPackets":2,"txPackets":0,"rxErrors":0,"txErrors":0,"rxDrops":0,"txDrops":0}]})
        }
        "pcInfo" => {
            json!({"specs":{"name":"Studio-PC","brand":"Example","model":"Workstation","board":"Studio 7",
        "cpu":"AMD Ryzen 7 7700 8-Core Processor","threads":16,"arch":"x86_64","gpu":["Example Graphics 16 GB"],
        "drives":[{"name":"C:","total":1024209543168u64,"free":626176638976u64},{"name":"D:","total":2016436109312u64,"free":572521234432u64}],
        "os":"Windows 11 Pro","release":"25H2","build":"26200"},
        "details":{"lab1":{"ips":["192.0.2.10/24","2001:db8::a/64"],"dns":["192.0.2.1"],"gateway":["192.0.2.1"],"dhcp":true}}})
        }
        "pcConnections" => json!({"missing":[],"count":6,"rows":[
           {"pid":981,"app":"Browser.exe","local":"192.0.2.10","port":56172,"peer":"198.51.100.28","remote":443,"protocol":"TCP4","state":"Connected","direction":"Likely outgoing"},
           {"pid":981,"app":"Browser.exe","local":"2001:db8::a","port":56173,"peer":"2001:db8::89","remote":443,"protocol":"TCP6","state":"Connected","direction":"Likely outgoing"},
           {"pid":681,"app":"FileShare.exe","local":"192.0.2.10","port":445,"peer":"192.0.2.52","remote":51029,"protocol":"TCP4","state":"Connected","direction":"Likely incoming"},
           {"pid":681,"app":"FileShare.exe","local":"0.0.0.0","port":445,"peer":null,"remote":0,"protocol":"TCP4","state":"Listening","direction":"Listening"},
           {"pid":2144,"app":"Music.exe","local":"0.0.0.0","port":55731,"peer":null,"remote":0,"protocol":"UDP4","state":"Bound","direction":"UDP"},
           {"pid":762,"app":"LocalTool.exe","local":"127.0.0.1","port":53773,"peer":"127.0.0.1","remote":12811,"protocol":"TCP4","state":"Connected","direction":"Local"}
        ]}),
        _ => return None,
    };
    Some(input)
}

#![windows_subsystem = "windows"]
mod ai;
mod av;
mod channels;
mod clipboard;
mod files;
mod migration;
mod monitor;
mod options;
mod pc;
mod proxy;
mod reader;
mod ssh;
mod store;
mod telnet;
mod windows;
mod vm;
mod vm_storage;
mod zapx;

use anyhow::{bail, ensure, Context, Result};
use serde_json::{json, Value};
use ssh::{Link, Profile};
use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
};
use store::{Db, HOSTS};
use tauri::{AppHandle, Manager};

pub fn s<'a>(m: &'a Value, k: &str) -> &'a str {
    m[k].as_str().unwrap_or_default()
}
#[derive(Default)]
struct State {
    #[cfg(feature = "fixture")]
    test_clipboard: Mutex<String>,
    #[cfg(feature = "fixture")]
    reject_copy: AtomicBool,
    desktop: windows::Desktop,
    ready: AtomicBool,
    links: Mutex<HashMap<String, Arc<Link>>>,
    channels: Mutex<HashMap<String, Option<Arc<channels::Channel>>>>,
    keys: Mutex<HashMap<String, Value>>,
    probing: Mutex<HashMap<String, tokio::task::AbortHandle>>,
    jobs: Mutex<HashMap<String, Arc<AtomicBool>>>,
    vault: Mutex<()>,
}
// Disconnect removes the probe while SSH setup is in progress. Publish the
// prepared link under the same lock so cancellation always sees one or the other.
fn publish_connection(
    keys: &Mutex<HashMap<String, Value>>,
    id: &str,
    expected: &Value,
    publish: impl FnOnce(),
) -> Result<()> {
    let mut keys = keys.lock().unwrap();
    ensure!(keys.get(id) == Some(expected), "Connection canceled.");
    keys.remove(id);
    publish();
    Ok(())
}

#[test]
fn canceled_connection_cannot_publish_or_consume_a_new_probe() {
    let keys = Mutex::new(HashMap::new());
    let old = json!({"endpoint":"old"});
    let new = json!({"endpoint":"new"});
    assert!(publish_connection(&keys, "id", &old, || panic!()).is_err());
    keys.lock().unwrap().insert("id".into(), new.clone());
    assert!(publish_connection(&keys, "id", &old, || panic!()).is_err());
    let mut opened = false;
    publish_connection(&keys, "id", &new, || opened = true).unwrap();
    assert!(opened);
    assert!(publish_connection(&keys, "id", &new, || panic!()).is_err());
}

// Bind each probe to its route without retaining credentials in the probe cache.
fn checked_route(profile: &Profile) -> Result<Value> {
    let proxy = options::parse_proxy(&profile.options.proxy)?;
    let authenticated = proxy.as_ref().is_some_and(|p| !p.user.is_empty());
    ensure!(!profile.options.proxy_auth || authenticated, "Enter the proxy credentials before connecting.");
    Ok(json!([proxy.map(|p| p.destination()), authenticated, profile.jump_target()]))
}

impl State {
    fn shutdown(&self) {
        for (_, task) in self.probing.lock().unwrap().drain() {
            task.abort()
        }
        self.keys.lock().unwrap().clear();
        for (_, job) in self.jobs.lock().unwrap().drain() {
            job.store(true, Ordering::Relaxed)
        }
        for (_, channel) in self.channels.lock().unwrap().drain() {
            if let Some(c) = channel {
                c.close();
            }
        }
        for (_, link) in self.links.lock().unwrap().drain() {
            link.close()
        }
    }
    fn db(&self, f: impl FnOnce(&Db) -> Result<Value>) -> Result<Value> {
        let _guard = self.vault.lock().unwrap();
        let db = Db::open()?;
        let tx = db.0.unchecked_transaction()?;
        let result = f(&db)?;
        tx.commit()?;
        Ok(result)
    }
}
#[tauri::command]
async fn dispatch(
    app: AppHandle,
    state: tauri::State<'_, State>,
    message: Value,
) -> std::result::Result<Value, String> {
    route(app, &state, message)
        .await
        .map_err(|e| format!("{e:#}"))
}
async fn route(app: AppHandle, state: &State, m: Value) -> Result<Value> {
    let op = s(&m, "op");
    let id = s(&m, "session").to_string();
    let job = s(&m, "job");
    match op {
        #[cfg(feature = "fixture")]
        "fixture" if s(&m, "task") == "rejectCopy" => {
            state.reject_copy.store(true, Ordering::SeqCst);
            return Ok(Value::Null);
        }
        #[cfg(feature = "fixture")]
        "fixture" => return fixture::rpc(&app, &m),
        "ready" => {
            if !state.ready.swap(true, Ordering::SeqCst) {
                #[cfg(feature = "fixture")]
                fixture::launch(&app);
            }
            return state.db(|db| db.request(op, &m));
        }
        "showTool" | "showWorkspace" | "minimizeWindow" => {
            return tauri::async_runtime::spawn_blocking(move || windows::change(&app, &m)).await?;
        }
        "zapxHelp" => return av::open_site("https://zap-hosting.com/en/api"),
        "zapxInventory" | "zapxAction" => return zapx::inventory(m).await,
        "crowAccount" => return av::open_site("https://chat.crowbot.sh/"),
        "crowDocs" => return av::open_site("https://crowbot.sh/docs/quickstart"),
        "crowKeySave" | "crowKeyForget" | "crowKeyStatus" => {
            return state.db(|db| ai::key_action(db, &m))
        }
        "aiStatus" => return ai::status(),
        "aiRelease" => return ai::release(),
        "aiNotes" | "aiRemember" | "aiForget" => return state.db(|db| ai::notes(db, &m)),
        "aiAsk" | "aiRead" | "aiSetup" | "crowBalance" | "crowModels" | "crowChat" => {
            ensure!(uuid::Uuid::parse_str(job).is_ok(), "Invalid request ID.");
            let flag = Arc::new(AtomicBool::new(false));
            {
                let mut jobs = state.jobs.lock().unwrap();
                ensure!(!jobs.contains_key(job), "Request already active.");
                jobs.insert(job.to_owned(), flag.clone());
            }
            let result = ai::run(&app, &m, flag).await;
            state.jobs.lock().unwrap().remove(job);
            return result;
        }
        "vm" => return tauri::async_runtime::spawn_blocking(move || vm::request(&m)).await?,
        "pcStats" | "pcInfo" | "pcConnections" => {
            return tauri::async_runtime::spawn_blocking(move || pc::read(s(&m, "op"))).await?
        }
        "migrationSources" | "migrationDrives" | "migrationPreview" => {
            let flag = Arc::new(AtomicBool::new(false));
            let current = job.to_owned();
            if !current.is_empty() {
                ensure!(uuid::Uuid::parse_str(&current).is_ok(), "Invalid scan ID.");
                let mut jobs = state.jobs.lock().unwrap();
                ensure!(!jobs.contains_key(&current), "Scan already active.");
                jobs.insert(current.clone(), flag.clone());
            }
            let result =
                tauri::async_runtime::spawn_blocking(move || migration::request(&app, &m, &flag))
                    .await;
            if !current.is_empty() {
                state.jobs.lock().unwrap().remove(&current);
            }
            return result?;
        }
        "settings" | "layouts" | "panels" | "snippets" | "saveProfile" | "importProfiles"
        | "migrationSave" | "deleteProfile" | "forget" | "passwordStatus" | "forgetPassword"
        | "updateLogins" | "loginProfiles" | "askLogin" | "logEvent" | "readLog" | "clearLog"
        | "vaultState" | "vaultUnlock" | "vaultLock" | "vaultSetPassphrase" | "vaultRemovePassphrase"
        | "revealPassword" | "exportBackup" | "importBackup" | "exportLog" | "paths" => {
            return state.db(|db| db.request(op, &m))
        }
        "cryptoInfo" => {
            let profile = Profile::from(&m["profile"])?;
            ensure!(profile.secure(), "SSH profile required.");
            checked_route(&profile)?;
            let pins = state.db(|db| {
                let known = db.get(HOSTS)?;
                let pin = known[profile.endpoint()].clone();
                let jump = profile
                    .jump_endpoint()
                    .map(|e| known[e.as_str()].clone())
                    .unwrap_or(Value::Null);
                Ok(json!({"pin": pin, "jump": jump}))
            })?;
            let pin = pins["pin"].clone();
            let jump = pins["jump"].clone();
            ensure!(pin["fingerprint"].is_string(), "Verify the host key first.");
            let jump_ref = if jump["fingerprint"].is_string() {
                Some(&jump)
            } else {
                None
            };
            return ssh::crypto_info(&profile, &pin, jump_ref).await;
        }
        "hosts" => return state.db(ssh::dashboard),
        "exit" => {
            if m["ok"] == true {
                state.shutdown();
                app.exit(0)
            }
            return Ok(Value::Null);
        }
        "avStatus" => return av::status().await,
        "avDownloads" => return av::downloads(),
        "install" | "update" => return av::setup(op, m["confirmed"] == true).await,
        "scan" | "checksum" => {
            ensure!(uuid::Uuid::parse_str(job).is_ok(), "Invalid job ID.");
            let link = if id.is_empty() {
                None
            } else {
                Some(
                    state
                        .links
                        .lock()
                        .unwrap()
                        .get(&id)
                        .cloned()
                        .context("This session has ended.")?,
                )
            };
            let flag = Arc::new(AtomicBool::new(false));
            {
                let mut jobs = state.jobs.lock().unwrap();
                ensure!(!jobs.contains_key(job), "Duplicate job.");
                jobs.insert(job.to_owned(), flag.clone());
            }
            let result = av::inspect(&app, &m, link.as_deref(), &flag).await;
            state.jobs.lock().unwrap().remove(job);
            return result;
        }
        "ports" => return channels::ports(),
        "local" => return files::list_local(&m).await,
        "clipboard" => {
            #[cfg(feature = "fixture")]
            {
                if state.reject_copy.swap(false, Ordering::SeqCst) {
                    clipboard::retry(|| Err(arboard::Error::ClipboardOccupied))?;
                }
                let text = s(&m, "text");
                // Opt-in interactive Windows check, limited to a single generated test marker.
                if std::env::var_os("MOON_TEST_NATIVE_COPY").is_some()
                    && text.strip_prefix("MoonTerm-check-").is_some_and(|value| {
                        value.len() == 8 && value.bytes().all(|b| b.is_ascii_hexdigit())
                    })
                {
                    let text = text.to_owned();
                    tokio::task::spawn_blocking(move || -> Result<()> {
                        clipboard::put(&text)?;
                        ensure!(
                            arboard::Clipboard::new()?.get_text()? == text,
                            "Native clipboard mismatch."
                        );
                        Ok(())
                    })
                    .await??;
                    let path =
                        std::path::PathBuf::from(std::env::var("MOON_TEST")?).join("clipboard-ok");
                    std::fs::write(path, "verified")?;
                }
                *state.test_clipboard.lock().unwrap() = text.to_owned();
            }
            #[cfg(not(feature = "fixture"))]
            {
                let text = s(&m, "text").to_owned();
                tokio::task::spawn_blocking(move || clipboard::put(&text)).await??;
            }
            return Ok(Value::Null);
        }
        #[cfg(feature = "fixture")]
        "paste" => return Ok(json!(state.test_clipboard.lock().unwrap().as_str())),
        #[cfg(not(feature = "fixture"))]
        "paste" => return Ok(json!(arboard::Clipboard::new()?.get_text()?)),
        "probe" => {
            ensure!(uuid::Uuid::parse_str(&id).is_ok(), "Invalid session ID");
            let profile = Profile::from(&m["profile"])?;
            ensure!(profile.secure(), "SSH profile required.");
            let route = checked_route(&profile)?;
            let saved = state.db(|db| db.get(HOSTS))?;
            let deadline = std::time::Duration::from_secs(profile.options.timeout as u64 + 3);
            let task = {
                let mut pending = state.probing.lock().unwrap();
                ensure!(
                    !pending.contains_key(&id),
                    "A host-key check is already running."
                );
                state.keys.lock().unwrap().remove(&id);
                let task = tokio::spawn(async move {
                    tokio::time::timeout(deadline, ssh::probe(&profile, saved))
                        .await
                        .context("Host key check timed out. Check your hostname and SSH port.")?
                });
                pending.insert(id.clone(), task.abort_handle());
                task
            };
            let task_id = task.id();
            let result = task.await;
            let mut pending = state.probing.lock().unwrap();
            // An older canceled probe must not consume a replacement for this tab.
            ensure!(pending.get(&id).is_some_and(|handle| handle.id() == task_id), "Canceled.");
            pending.remove(&id);
            let mut answer = result.context("Host key check interrupted.")??;
            answer["route"] = route;
            if answer["state"] != "changed" && answer["jumpState"] != "changed" {
                state.keys.lock().unwrap().insert(id, answer.clone());
            }
            return Ok(answer);
        }
        "connect" => {
            let profile = Profile::from(&m["profile"])?;
            let route = checked_route(&profile)?;
            ensure!(uuid::Uuid::parse_str(&id).is_ok(), "Invalid session ID.");
            if !profile.secure() {
                if profile.transport == "rdp" {
                    return channels::desktop(&profile);
                }
                {
                    let mut channels = state.channels.lock().unwrap();
                    ensure!(!channels.contains_key(&id), "Session already open.");
                    channels.insert(id.clone(), None);
                }
                let result =
                    tauri::async_runtime::spawn_blocking(move || channels::Pending::open(&profile))
                        .await?;
                let mut channels = state.channels.lock().unwrap();
                ensure!(channels.contains_key(&id), "Canceled.");
                match result {
                    Ok(pending) => {
                        channels.insert(id.clone(), Some(pending.link.clone()));
                        pending.activate(app, id);
                        return Ok(json!({"terminalOnly":true}));
                    }
                    Err(e) => {
                        channels.remove(&id);
                        return Err(e);
                    }
                }
            }
            let probe = state
                .keys
                .lock()
                .unwrap()
                .get(&id)
                .cloned()
                .context("Check the host key before connecting.")?;
            ensure!(probe["route"] == route, "The connection route changed. Check the host key again.");
            ensure!(
                probe["state"] == "trusted" || m["verified"] == true,
                "Verify the server key first."
            );
            let endpoint = s(&probe, "endpoint");
            let pin = &probe["pin"];
            ensure!(
                endpoint == profile.endpoint() && pin["endpoint"] == endpoint,
                "Check the host key for this address first."
            );
            let automatic = m["automatic"] == true;
            // Jump host key, when the profile connects through a jump host.
            let jump_pin = if profile.jump_target().is_some() {
                let jendpoint = s(&probe["jump"], "endpoint").to_string();
                let jpin = probe["jump"]["pin"].clone();
                ensure!(
                    probe["jumpState"] == "trusted" || m["verified"] == true,
                    "Verify the jump host key first."
                );
                ensure!(
                    probe["jumpState"] != "changed",
                    "Jump host key changed. Connection stopped."
                );
                ensure!(
                    Some(jendpoint.clone()) == profile.jump_endpoint()
                        && jpin["endpoint"] == jendpoint
                        && jpin["fingerprint"].is_string(),
                    "Check the jump host key for this address first."
                );
                Some((jendpoint, jpin))
            } else {
                None
            };
            let mut saved_password = None;
            state.db(|db| {
                if automatic {
                    db.require_auto_target(&profile)?;
                }
                let mut known = db.get(HOSTS)?;
                ensure!(
                    known[endpoint].is_null()
                        || known[endpoint]["fingerprint"] == pin["fingerprint"],
                    "Host key changed. Connection stopped."
                );
                known[endpoint] = pin.clone();
                if let Some((jendpoint, jpin)) = &jump_pin {
                    ensure!(
                        known[jendpoint.as_str()].is_null()
                            || known[jendpoint.as_str()]["fingerprint"] == jpin["fingerprint"],
                        "Jump host key changed. Connection stopped."
                    );
                    known[jendpoint.as_str()] = jpin.clone();
                }
                db.set(HOSTS, &known)?;
                if m["useSaved"] == true {
                    ensure!(s(&m, "secret").is_empty(), "Choose a single login method.");
                    saved_password = Some(db.saved_password(&profile, pin)?);
                }
                Ok(Value::Null)
            })?;
            let protect_retry = automatic || saved_password.is_some();
            let pending = ssh::start(
                profile.clone(),
                pin,
                jump_pin.as_ref().map(|(_, p)| p),
                s(&m, "secret"),
                saved_password,
                m["limitAgent"] != false,
                m["tabPassword"] == true,
            )?;
            publish_connection(&state.keys, &id, &probe, || {
                state.links.lock().unwrap().insert(id.clone(), pending.link.clone());
            })?;
            let watch_terminal = (profile.transport == "terminal"
                && profile.auth != "interactive"
                && (protect_retry || profile.options.login_mode == "auto"))
                .then(|| profile.clone());
            return Ok(
                match pending
                    .activate(app, id.clone(), pin.clone(), watch_terminal)
                    .await
                {
                    Err(e) => {
                        if let Some(link) = state.links.lock().unwrap().remove(&id) {
                            link.close()
                        };
                        if protect_retry && e.is::<ssh::SignInRejected>() {
                            let paused = state.db(|db| Ok(json!(db.pause_login(&profile)?)))?;
                            if paused == true {
                                return Err(anyhow::anyhow!("Automatic sign-in paused. {e}"));
                            }
                        }
                        return Err(e);
                    }
                    Ok(v) => v,
                },
            );
        }
        "disconnect" => {
            if let Some(task) = state.probing.lock().unwrap().remove(&id) {
                task.abort();
            }
            if let Some(Some(c)) = state.channels.lock().unwrap().remove(&id) {
                c.close();
            }
            state.keys.lock().unwrap().remove(&id);
            let link = state.links.lock().unwrap().remove(&id);
            if let Some(link) = link {
                link.close()
            }
            return Ok(Value::Null);
        }
        "cancelTransfer" => {
            if let Some(j) = state.jobs.lock().unwrap().get(job) {
                j.store(true, Ordering::SeqCst)
            }
            return Ok(Value::Null);
        }
        _ => {}
    }
    let channel = state.channels.lock().unwrap().get(&id).cloned().flatten();
    if let Some(c) = channel {
        return c.rpc(op, &m);
    }
    let link = state
        .links
        .lock()
        .unwrap()
        .get(&id)
        .cloned()
        .context("This session has ended.")?;
    match op {
        "retryFiles" => link.repair(app, id).await,
        "measureFiles" => link.measure().await,
        "metrics" => monitor::sample(&link, m["sockets"] == true, m["bigEndian"] == true).await,
        "block" => link.block(&m).await,
        "input" => {
            link.write(s(&m, "text"))?;
            Ok(Value::Null)
        }
        "resize" => {
            link.resize(&m)?;
            Ok(Value::Null)
        }
        "upload" | "download" => {
            let flag = Arc::new(AtomicBool::new(false));
            {
                let mut jobs = state.jobs.lock().unwrap();
                if jobs.contains_key(job) {
                    bail!("Duplicate transfer.")
                }
                jobs.insert(job.to_owned(), flag.clone());
            }
            let result = files::transfer(&link, &m, op == "upload", &app, &flag).await;
            state.jobs.lock().unwrap().remove(job);
            result
        }
        _ => files::action(&link, op, &m).await,
    }
}
#[cfg(feature = "fixture")]
mod fixture;
fn main() {
    if ssh::askpass() {
        return;
    }
    store::prepare_local_storage().expect("Could not prepare the local MoonTerm folder");
    if vm::host_entry() { return; }
    tauri::Builder::default()
        .setup(|app| {
            let config = &app.config().app.windows[0];
            tauri::WebviewWindowBuilder::from_config(app, config)?
                .data_directory(store::folder("WebView")?)
                .build()?;
            Ok(())
        })
        .manage(State::default())
        .invoke_handler(tauri::generate_handler![dispatch])
        .on_window_event(windows::event)
        .build(tauri::generate_context!())
        .expect("MoonTerm could not start. Check the WebView2 runtime.")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                app.state::<State>().shutdown()
            }
        });
}

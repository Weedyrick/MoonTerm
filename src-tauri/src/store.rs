use crate::{s, ssh::Profile};
use anyhow::{ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::{
    path::PathBuf,
    ptr::{null, null_mut},
    slice,
};
use windows_sys::Win32::{
    Foundation::LocalFree,
    Security::Cryptography::{
        CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    },
};

pub fn root() -> Result<PathBuf> {
    #[cfg(feature = "fixture")]
    let path = PathBuf::from(std::env::var("MOON_TEST")?).join("profile");
    #[cfg(not(feature = "fixture"))]
    let path = PathBuf::from(std::env::var_os("LOCALAPPDATA").context("LocalAppData unavailable")?).join("MoonTerm");
    std::fs::create_dir_all(&path)?;
    Ok(path)
}

// Keep application-owned local files together. Fixture runs use an isolated root.
pub fn folder(name: &str) -> Result<PathBuf> {
    ensure!(matches!(name, "Temp" | "WebView" | "Exports" | "Downloads"), "Unknown workspace folder");
    let path = root()?.join(name);
    std::fs::create_dir_all(&path)?;
    Ok(path)
}

pub fn prepare_local_storage() -> Result<()> {
    // Set only this process's environment before Tauri starts its worker threads.
    let temp = folder("Temp")?;
    for key in ["TMP", "TEMP", "TMPDIR"] {
        std::env::set_var(key, &temp);
    }
    std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", folder("WebView")?);
    folder("Downloads")?;
    folder("Exports")?;
    Ok(())
}

// DPAPI user scope. Only the collection number and ciphertext enter SQLite or its journal.
pub fn protect(bytes: &[u8], encrypt: bool) -> Result<Vec<u8>> {
    let input = CRYPT_INTEGER_BLOB {
        cbData: bytes.len().try_into()?,
        pbData: bytes.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: null_mut(),
    };
    unsafe {
        let ok = if encrypt {
            CryptProtectData(
                &input,
                null(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        } else {
            CryptUnprotectData(
                &input,
                null_mut(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        };
        if ok == 0 {
            return Err(std::io::Error::last_os_error())
                .context("Windows could not unlock MoonTerm data for this account");
        }
        let result = slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec();
        LocalFree(output.pbData.cast());
        Ok(result)
    }
}
pub const SESSIONS: i64 = 1;
pub const HOSTS: i64 = 2;
// Saved logins use two independent layers: AES-256-GCM with a fresh key and nonce per
// login, whose key is wrapped with a per-user RSA-3072 vault key. The vault key and the
// whole envelope are each protected with Windows DPAPI for the current account only.
const VAULT_KEY: i64 = 11;
const SEAL_MAGIC: &[u8; 4] = b"MTV2";
// DPAPI-only one-shot secrets (typed while the vault is locked) carry their own marker so
// a password that happens to begin with "MTV2" is never mistaken for a sealed envelope.
const ONESHOT_MAGIC: &[u8; 4] = b"MTD1";
type AesKey = aes_gcm::Key<aes_gcm::Aes256Gcm>;
type AesNonce = aes_gcm::Nonce<aes_gcm::aes::cipher::consts::U12>;

fn vault_key(db: &Db) -> Result<rsa::PrivateKey> {
    use rsa::{
        pkcs8::{DecodePrivateKey, EncodePrivateKey},
        Generate, PrivateKey,
    };
    let stored = db.get(VAULT_KEY)?;
    if let Some(encoded) = stored["key"].as_str() {
        let mut der = protect(&STANDARD.decode(encoded).context("Damaged vault key.")?, false)?;
        if stored["salt"].is_string() {
            let key = active_key().context("Vault is locked. Unlock it in Vault and backup.")?;
            der = dec_with(&key, &der)
                .map_err(|_| anyhow::anyhow!("Vault is locked. Unlock it in Vault and backup."))?;
        }
        return PrivateKey::from_pkcs8_der(&der)
            .map_err(|_| anyhow::anyhow!("Stored vault key is unreadable."));
    }
    let key = PrivateKey::try_generate()
        .map_err(|_| anyhow::anyhow!("Could not create the vault key."))?;
    let der = key
        .to_pkcs8_der()
        .map_err(|_| anyhow::anyhow!("Could not encode the vault key."))?;
    let sealed = STANDARD.encode(protect(der.as_bytes(), true)?);
    db.set(VAULT_KEY, &json!({"key": sealed}))?;
    Ok(key)
}

pub fn seal(db: &Db, secret: &[u8]) -> Result<String> {
    use aes_gcm::{
        aead::{Aead, KeyInit},
        Aes256Gcm,
    };
    use ring::rand::{SecureRandom, SystemRandom};
    use rsa::sha2::Sha256;
    let public = vault_key(db)?.to_public_key();
    let rng = SystemRandom::new();
    let mut raw = [0u8; 32];
    let mut nonce = [0u8; 12];
    rng.fill(&mut raw)
        .map_err(|_| anyhow::anyhow!("Could not generate a vault key."))?;
    rng.fill(&mut nonce)
        .map_err(|_| anyhow::anyhow!("Could not generate a vault nonce."))?;
    let cipher = Aes256Gcm::new(&AesKey::from(raw));
    let ct = cipher
        .encrypt(&AesNonce::from(nonce), secret)
        .map_err(|_| anyhow::anyhow!("Could not encrypt the saved login."))?;
    let wrapped = public
        .oaep_encrypt::<Sha256>(&raw)
        .map_err(|_| anyhow::anyhow!("Could not wrap the vault key."))?;
    let mut inner = Vec::with_capacity(SEAL_MAGIC.len() + 12 + 2 + wrapped.len() + ct.len());
    inner.extend_from_slice(SEAL_MAGIC);
    inner.extend_from_slice(&nonce);
    inner.extend_from_slice(&(wrapped.len() as u16).to_le_bytes());
    inner.extend_from_slice(&wrapped);
    inner.extend_from_slice(&ct);
    Ok(STANDARD.encode(protect(&inner, true)?))
}

pub fn unseal_with(db: &Db, cipher: &str) -> Result<Vec<u8>> {
    use aes_gcm::{
        aead::{Aead, KeyInit},
        Aes256Gcm,
    };
    use rsa::sha2::Sha256;
    let inner = protect(
        &STANDARD
            .decode(cipher.trim())
            .context("Damaged saved login.")?,
        false,
    )?;
    if let Some(secret) = inner.strip_prefix(ONESHOT_MAGIC) {
        return Ok(secret.to_vec());
    }
    if !inner.starts_with(SEAL_MAGIC) {
        // Earlier single-layer DPAPI saved logins stay readable.
        return Ok(inner);
    }
    let rest = &inner[SEAL_MAGIC.len()..];
    ensure!(rest.len() >= 12 + 2 + 16, "Damaged saved login.");
    let nonce = &rest[..12];
    let wrapped_len = u16::from_le_bytes([rest[12], rest[13]]) as usize;
    ensure!(rest.len() >= 14 + wrapped_len + 16, "Damaged saved login.");
    let wrapped = &rest[14..14 + wrapped_len];
    let ct = &rest[14 + wrapped_len..];
    let raw = vault_key(db)?
        .oaep_decrypt::<Sha256>(wrapped)
        .map_err(|_| anyhow::anyhow!("Saved login could not be unlocked."))?;
    ensure!(raw.len() == 32, "Damaged saved login.");
    let mut raw_key = [0u8; 32];
    raw_key.copy_from_slice(&raw);
    let mut nonce_key = [0u8; 12];
    nonce_key.copy_from_slice(nonce);
    Aes256Gcm::new(&AesKey::from(raw_key))
        .decrypt(&AesNonce::from(nonce_key), ct)
        .map_err(|_| anyhow::anyhow!("Saved login could not be decrypted."))
}

// The askpass helper runs as a separate process and opens the same per-user vault.
pub fn unseal(cipher: &str) -> Result<Vec<u8>> {
    unseal_with(&Db::open()?, cipher)
}

// A typed password that is not being saved may still connect while the vault is locked.
// It is protected with Windows DPAPI for the one askpass exchange and never stored.
pub fn seal_oneshot(secret: &[u8]) -> Result<String> {
    let db = Db::open()?;
    if vault_protected(&db) && active_key().is_none() {
        let mut inner = Vec::with_capacity(ONESHOT_MAGIC.len() + secret.len());
        inner.extend_from_slice(ONESHOT_MAGIC);
        inner.extend_from_slice(secret);
        return Ok(STANDARD.encode(protect(&inner, true)?));
    }
    seal(&db, secret)
}

// Optional passphrase lock. When set, the per-user vault key is additionally encrypted
// with a PBKDF2-HMAC-SHA256 key derived from the passphrase, so DPAPI alone is not enough.
static UNLOCK: std::sync::Mutex<Option<[u8; 32]>> = std::sync::Mutex::new(None);
const KDF_ITERATIONS: u32 = 210_000;

fn derive_key(passphrase: &str, salt: &[u8], iterations: u32) -> Result<[u8; 32]> {
    let rounds = std::num::NonZeroU32::new(iterations).context("Invalid vault settings.")?;
    let mut key = [0u8; 32];
    ring::pbkdf2::derive(
        ring::pbkdf2::PBKDF2_HMAC_SHA256,
        rounds,
        salt,
        passphrase.as_bytes(),
        &mut key,
    );
    Ok(key)
}
fn enc_with(key: &[u8; 32], data: &[u8]) -> Result<Vec<u8>> {
    use aes_gcm::{
        aead::{Aead, KeyInit},
        Aes256Gcm,
    };
    use ring::rand::{SecureRandom, SystemRandom};
    let mut nonce = [0u8; 12];
    SystemRandom::new()
        .fill(&mut nonce)
        .map_err(|_| anyhow::anyhow!("Could not generate a nonce."))?;
    let ct = Aes256Gcm::new(&AesKey::from(*key))
        .encrypt(&AesNonce::from(nonce), data)
        .map_err(|_| anyhow::anyhow!("Could not encrypt the data."))?;
    let mut out = Vec::with_capacity(12 + ct.len());
    out.extend_from_slice(&nonce);
    out.extend_from_slice(&ct);
    Ok(out)
}
fn dec_with(key: &[u8; 32], blob: &[u8]) -> Result<Vec<u8>> {
    use aes_gcm::{
        aead::{Aead, KeyInit},
        Aes256Gcm,
    };
    ensure!(blob.len() > 12 + 16, "Damaged encrypted data.");
    let mut nonce = [0u8; 12];
    nonce.copy_from_slice(&blob[..12]);
    Aes256Gcm::new(&AesKey::from(*key))
        .decrypt(&AesNonce::from(nonce), &blob[12..])
        .map_err(|_| anyhow::anyhow!("Could not decrypt the data."))
}
fn active_key() -> Option<[u8; 32]> {
    if let Ok(value) = std::env::var("MOONTERM_VAULT_KEY") {
        if let Ok(bytes) = STANDARD.decode(value.trim()) {
            if bytes.len() == 32 {
                let mut key = [0u8; 32];
                key.copy_from_slice(&bytes);
                return Some(key);
            }
        }
    }
    *UNLOCK.lock().unwrap()
}
pub fn vault_protected(db: &Db) -> bool {
    db.get(VAULT_KEY).map(|v| v["salt"].is_string()).unwrap_or(false)
}
pub fn vault_state(db: &Db) -> Value {
    let protected = vault_protected(db);
    json!({"protected": protected, "unlocked": !protected || active_key().is_some()})
}
pub fn vault_unlock(db: &Db, passphrase: &str) -> Result<()> {
    let stored = db.get(VAULT_KEY)?;
    let salt = STANDARD
        .decode(stored["salt"].as_str().context("No vault passphrase is set.")?)?;
    let iterations = stored["iter"].as_u64().unwrap_or(KDF_ITERATIONS as u64) as u32;
    ensure!(iterations >= 10_000, "Damaged vault settings.");
    let key = derive_key(passphrase, &salt, iterations)?;
    let sealed = protect(
        &STANDARD
            .decode(stored["key"].as_str().context("Damaged vault.")?)?,
        false,
    )?;
    dec_with(&key, &sealed).map_err(|_| anyhow::anyhow!("Wrong vault passphrase."))?;
    *UNLOCK.lock().unwrap() = Some(key);
    Ok(())
}
pub fn vault_lock() {
    *UNLOCK.lock().unwrap() = None;
}
pub fn vault_set_passphrase(db: &Db, passphrase: &str) -> Result<()> {
    ensure!(
        passphrase.chars().count() >= 8,
        "Use a vault passphrase of at least 8 characters."
    );
    ensure!(passphrase.len() <= 512, "The vault passphrase is too long.");
    let stored = db.get(VAULT_KEY)?;
    let der = if let Some(encoded) = stored["key"].as_str() {
        let mut der = protect(&STANDARD.decode(encoded)?, false)?;
        if stored["salt"].is_string() {
            let key = active_key().context("Unlock the vault first.")?;
            der = dec_with(&key, &der).map_err(|_| anyhow::anyhow!("Unlock the vault first."))?;
        }
        der
    } else {
        use rsa::{pkcs8::EncodePrivateKey, Generate, PrivateKey};
        let key = PrivateKey::try_generate()
            .map_err(|_| anyhow::anyhow!("Could not create the vault key."))?;
        key.to_pkcs8_der()
            .map_err(|_| anyhow::anyhow!("Could not encode the vault key."))?
            .as_bytes()
            .to_vec()
    };
    use ring::rand::{SecureRandom, SystemRandom};
    let mut salt = [0u8; 16];
    SystemRandom::new()
        .fill(&mut salt)
        .map_err(|_| anyhow::anyhow!("Could not generate a vault salt."))?;
    let key = derive_key(passphrase, &salt, KDF_ITERATIONS)?;
    let sealed = enc_with(&key, &der)?;
    db.set(
        VAULT_KEY,
        &json!({
            "key": STANDARD.encode(protect(&sealed, true)?),
            "salt": STANDARD.encode(salt),
            "iter": KDF_ITERATIONS
        }),
    )?;
    *UNLOCK.lock().unwrap() = Some(key);
    Ok(())
}
pub fn vault_remove_passphrase(db: &Db, passphrase: &str) -> Result<()> {
    let stored = db.get(VAULT_KEY)?;
    if !stored["salt"].is_string() {
        return Ok(());
    }
    let salt = STANDARD.decode(stored["salt"].as_str().context("Damaged vault.")?)?;
    let iterations = stored["iter"].as_u64().unwrap_or(KDF_ITERATIONS as u64) as u32;
    let key = derive_key(passphrase, &salt, iterations)?;
    let sealed = protect(
        &STANDARD
            .decode(stored["key"].as_str().context("Damaged vault.")?)?,
        false,
    )?;
    let der = dec_with(&key, &sealed).map_err(|_| anyhow::anyhow!("Wrong vault passphrase."))?;
    db.set(
        VAULT_KEY,
        &json!({"key": STANDARD.encode(protect(&der, true)?)}),
    )?;
    *UNLOCK.lock().unwrap() = None;
    Ok(())
}
// Passed to the askpass helper only while the vault is unlocked for a running connection.
pub fn unlocked_key_b64() -> Option<String> {
    active_key().map(|k| STANDARD.encode(k))
}
// The configured OpenSSH client, when the user selected another build with post-quantum KEX.
pub fn ssh_client() -> Option<PathBuf> {
    let db = Db::open().ok()?;
    let prefs = db.get(PREFS).ok()?;
    let raw = prefs["sshClient"].as_str()?.trim();
    if raw.is_empty() || raw.len() > 400 || raw.chars().any(char::is_control) {
        return None;
    }
    let path = PathBuf::from(raw);
    if path.is_absolute()
        && path.extension().is_some_and(|e| e.eq_ignore_ascii_case("exe"))
        && path.is_file()
    {
        Some(path)
    } else {
        None
    }
}

const PREFS: i64 = 3;
const SNIPPETS: i64 = 4;
const LAYOUTS: i64 = 5;
const PANELS: i64 = 8;
const LOGINS: i64 = 10;
// Sealed access and security log. Only this Windows account can open it.
const AUDIT: i64 = 12;
pub struct Db(pub Connection);
#[cfg(test)]
mod import_tests {
    use super::*;
    fn database() -> Db {
        let db = Db(Connection::open_in_memory().unwrap());
        db.0.execute_batch("CREATE TABLE vault(id INTEGER PRIMARY KEY, data BLOB NOT NULL);")
            .unwrap();
        db
    }
    fn row(name: &str) -> Value {
        json!({"id":uuid::Uuid::new_v4().to_string(),"name":name,"host":"127.0.0.1","port":22,"auth":"agent","user":"tester","key":"unused","secret":"unused"})
    }
    #[test]
    fn workspace_geometry_and_named_layouts_are_independent() {
        let db = database();
        let legacy = json!([{"name":"Original","profiles":[],"split":"columns"}]);
        db.request("layouts", &json!({"layouts":legacy})).unwrap();
        let before = db.request("ready", &Value::Null).unwrap();
        assert_eq!(before["layouts"], legacy);
        assert_eq!(before["panels"], json!([]));
        let frames =
            json!({"frames":{"aiHub":{"dock":"right","width":512}},"active":"fixture-workspace"});
        db.request("panels", &json!({"panels":frames})).unwrap();
        let after = db.request("ready", &Value::Null).unwrap();
        assert_eq!(after["panels"], frames);
        assert_eq!(after["layouts"], legacy);
        let bytes: Vec<u8> =
            db.0.query_row("SELECT data FROM vault WHERE id=?1", [PANELS], |r| r.get(0))
                .unwrap();
        assert!(!bytes.windows(5).any(|b| b == b"aiHub"));
    }
    #[test]
    fn provider_vault_discloses_only_presence_and_can_forget() {
        let db = database();
        let status = || crate::ai::key_action(&db, &json!({"op":"crowKeyStatus"})).unwrap();
        assert_eq!(status(), json!({"saved":false}));
        let dummy = "FIXTURE-NO-ACCOUNT";
        let saved = crate::ai::key_action(&db, &json!({"op":"crowKeySave","token":dummy})).unwrap();
        assert_eq!(saved, json!({"saved":true}));
        assert_eq!(status(), saved);
        let bytes: Vec<u8> =
            db.0.query_row("SELECT data FROM vault", [], |r| r.get(0))
                .unwrap();
        assert!(!bytes.windows(dummy.len()).any(|b| b == dummy.as_bytes()));
        assert!(crate::ai::key_action(&db, &json!({"op":"crowKeySave","token":"bad"})).is_err());
        assert_eq!(status(), saved);
        crate::ai::key_action(&db, &json!({"op":"crowKeyForget"})).unwrap();
        assert_eq!(status(), json!({"saved":false}));
    }
    #[test]
    fn forgetting_a_password_or_host_withdraws_automatic_password_saving() {
        let db = database();
        let mut entry = row("Root");
        entry["user"] = json!("root");
        entry["auth"] = json!("password");
        entry["options"] = json!({"loginMode":"auto"});
        let p = Profile::from(&entry).unwrap();
        for op in ["forgetPassword", "forget"] {
            db.request(
                "saveProfile",
                &json!({"profile":entry,"secret":"test-only","remember":true}),
            )
            .unwrap();
            db.require_auto_target(&p).unwrap();
            db.request(op, &json!({"profile":entry,"endpoint":p.endpoint()}))
                .unwrap();
            assert!(db.require_auto_target(&p).is_err());
            assert_eq!(db.get(SESSIONS).unwrap()[0]["options"]["loginMode"], "ask");
            assert_eq!(db.get(LOGINS).unwrap(), json!({}));
        }
    }
    #[test]
    fn a_rejected_automatic_login_requires_review_without_losing_its_saved_login() {
        let db = database();
        let mut entry = row("Account profile");
        entry["user"] = json!("reaper");
        entry["auth"] = json!("password");
        entry["options"] = json!({"loginMode":"auto"});
        let p = Profile::from(&entry).unwrap();
        db.request(
            "saveProfile",
            &json!({"profile":entry,"secret":"local-fixture-only","remember":true}),
        )
        .unwrap();
        db.require_auto_target(&p).unwrap();
        let logins = db.get(LOGINS).unwrap();
        let mut changed = p.clone();
        changed.user = "different".into();
        assert!(db.require_auto_target(&changed).is_err());
        assert!(!db.pause_login(&changed).unwrap());
        db.require_auto_target(&p).unwrap();
        assert!(db.pause_login(&p).unwrap());
        assert!(db.require_auto_target(&p).is_err());
        assert_eq!(
            db.get(SESSIONS).unwrap()[0]["options"]["loginMode"],
            "review"
        );
        assert_eq!(db.get(LOGINS).unwrap(), logins);
        assert!(db.request("askLogin", &json!({"profile":entry})).is_err());
        let reviewed = db.get(SESSIONS).unwrap()[0].clone();
        db.request("askLogin", &json!({"profile":reviewed}))
            .unwrap();
        assert!(!db.pause_login(&p).unwrap());
        assert_eq!(db.get(SESSIONS).unwrap()[0]["options"]["loginMode"], "ask");
        assert_eq!(db.get(LOGINS).unwrap(), logins);
        let mut imported = row("Imported");
        imported["options"] = json!({"loginMode":"auto"});
        let imported = db
            .request("migrationSave", &json!({"profiles":[imported]}))
            .unwrap();
        assert_eq!(imported[1]["options"]["loginMode"], "inherit");
    }

    #[test]
    fn import_is_atomic_and_excludes_secrets() {
        let db = database();
        let original = db
            .request("importProfiles", &json!({"profiles":[row("One")]}))
            .unwrap();
        assert_eq!(original[0]["key"], "");
        assert!(original[0].get("secret").is_none());
        let duplicate = json!({"profiles":[row("Two"),row("ONE")]});
        assert!(db.request("importProfiles", &duplicate).is_err());
        assert_eq!(db.get(SESSIONS).unwrap(), original);
        let mut invalid = row("Three");
        invalid["port"] = json!(0);
        assert!(db
            .request("importProfiles", &json!({"profiles":[row("Two"),invalid]}))
            .is_err());
        assert_eq!(db.get(SESSIONS).unwrap(), original);
    }
    #[test]
    fn migration_retains_only_key_reference_and_valid_metadata() {
        let db = database();
        let mut key = row("File");
        key["key"] = json!(r"D:\Demo\demo_ed25519");
        key["auth"] = json!("key");
        key["password"] = json!("OMIT_ME");
        let mut login = row("Ask");
        login["auth"] = json!("password");
        login["passphrase"] = json!("OMIT_ME");
        let saved = db
            .request("migrationSave", &json!({"profiles":[key,login]}))
            .unwrap();
        assert!(!saved.to_string().contains("OMIT_ME"));
        assert_eq!(saved[0]["key"], key["key"]);
        assert_eq!(saved[1]["key"], "");
        for link in [r"C:\..\demo", r"\\files\share\demo", r"C:\demo:stream"] {
            let mut next = row("New key");
            next["auth"] = json!("key");
            next["key"] = json!(link);
            assert!(db
                .request("migrationSave", &json!({"profiles":[row("Valid"),next]}))
                .is_err())
        }
        assert!(db
            .request(
                "migrationSave",
                &json!({"profiles":[row("Draft"),row("FILE")]})
            )
            .is_err());
        assert_eq!(db.get(SESSIONS).unwrap(), saved);
    }
    #[test]
    fn save_without_login_never_allows_connecting() {
        let db = database();
        let mut entry = row("Ask later");
        entry["user"] = json!("");
        let result = db
            .request("migrationSave", &json!({"profiles":[entry]}))
            .unwrap();
        assert_eq!(result[0]["user"], "");
        assert!(crate::ssh::Profile::from(&result[0]).is_err());
        let msg = json!({"profile":result[0]});
        db.request("saveProfile", &msg).unwrap();
        assert_eq!(db.request("deleteProfile", &msg).unwrap(), json!([]));
    }
    #[test]
    fn saved_password_stays_private_and_bound_to_approved_login() {
        let db = database();
        let mut p = row("First");
        p["auth"] = json!("password");
        let secret = "test-only-marker-283071";
        let save = json!({"profile":p,"remember":true,"secret":secret});
        db.request("saveProfile", &save).unwrap();
        let ready = db.request("ready", &Value::Null).unwrap();
        assert_eq!(ready["passwordIds"], json!([p["id"]]));
        assert!(!ready.to_string().contains(secret));
        let login = db.get(LOGINS).unwrap();
        assert!(!login.to_string().contains(secret));
        assert!(!ready.to_string().contains("cipher"));
        let profile = Profile::from(&p).unwrap();
        let pin = json!({"endpoint":"127.0.0.1","fingerprint":"SHA256:original"});
        assert!(db.saved_password(&profile, &pin).is_err());
        db.set(HOSTS, &json!({"127.0.0.1":pin})).unwrap();
        let cipher = db.saved_password(&profile, &pin).unwrap();
        let inner = protect(&STANDARD.decode(&cipher).unwrap(), false).unwrap();
        assert!(inner.starts_with(b"MTV2"));
        assert_ne!(inner, secret.as_bytes());
        assert_eq!(unseal_with(&db, &cipher).unwrap(), secret.as_bytes());
        // Removing the per-user vault key makes the stored login unusable even inside this account.
        db.0.execute("DELETE FROM vault WHERE id=?1", [VAULT_KEY]).unwrap();
        assert!(unseal_with(&db, &cipher).is_err());
        for (field, value) in [
            ("user", json!("different")),
            ("host", json!("localhost")),
            ("port", json!(49222)),
            ("auth", json!("agent")),
            ("id", json!(uuid::Uuid::new_v4().to_string())),
        ] {
            let mut other = p.clone();
            other[field] = value;
            assert!(db
                .saved_password(&Profile::from(&other).unwrap(), &pin)
                .is_err());
        }
        let replacement = json!({"endpoint":"127.0.0.1","fingerprint":"SHA256:other"});
        db.set(HOSTS, &json!({"127.0.0.1":replacement})).unwrap();
        assert!(db.saved_password(&profile, &replacement).is_err());
        db.request("forget", &json!({"endpoint":"127.0.0.1"}))
            .unwrap();
        assert_eq!(db.get(LOGINS).unwrap(), json!({}));
        for change in ["forgetPassword", "deleteProfile", "saveProfile"] {
            db.request("saveProfile", &save).unwrap();
            let mut edited = p.clone();
            edited["user"] = json!("changed");
            db.request(change, &json!({"profile":edited})).unwrap();
            assert_eq!(db.get(LOGINS).unwrap(), json!({}));
        }
    }
    #[test]
    fn bulk_login_edits_preserve_named_users_and_require_confirmation_to_clear_saved_logins() {
        let db = database();
        let mut a = row("Imported");
        a["user"] = json!("");
        let mut b = row("Existing");
        b["auth"] = json!("password");
        db.request("migrationSave", &json!({"profiles":[a,b]}))
            .unwrap();
        db.request(
            "saveProfile",
            &json!({"profile":b,"remember":true,"secret":"test-only"}),
        )
        .unwrap();
        let mut change = json!({"ids":[a["id"],b["id"]],"auth":"password","user":"admin"});
        let result = db.request("updateLogins", &change).unwrap();
        assert_eq!(result[0]["user"], "admin");
        assert_eq!(result[1]["user"], "tester");
        change["replaceUsers"] = json!(true);
        assert!(db.request("updateLogins", &change).is_err());
        assert_eq!(db.password_ids().unwrap(), json!([b["id"]]));
        change["confirmForget"] = json!(true);
        assert_eq!(
            db.request("updateLogins", &change).unwrap()[1]["user"],
            "admin"
        );
        assert_eq!(db.password_ids().unwrap(), json!([]));
    }
    #[test]
    fn vault_passphrase_locks_logins_and_backup_round_trips() {
        let db = database();
        let mut p = row("Locked");
        p["auth"] = json!("password");
        let secret = "test-only-marker-918273";
        db.request("saveProfile", &json!({"profile":p,"remember":true,"secret":secret})).unwrap();
        let pin = json!({"endpoint":"127.0.0.1","fingerprint":"SHA256:original"});
        db.set(HOSTS, &json!({"127.0.0.1":pin})).unwrap();
        let profile = Profile::from(&p).unwrap();
        assert_eq!(unseal_with(&db, &db.saved_password(&profile, &pin).unwrap()).unwrap(), secret.as_bytes());
        vault_set_passphrase(&db, "correct horse battery").unwrap();
        assert_eq!(vault_state(&db)["protected"], json!(true));
        assert_eq!(vault_state(&db)["unlocked"], json!(true));
        vault_lock();
        assert_eq!(vault_state(&db)["unlocked"], json!(false));
        assert_eq!(db.password_ids().unwrap(), json!([]));
        assert!(db.saved_password(&profile, &pin).is_err());
        assert!(vault_unlock(&db, "wrong passphrase").is_err());
        vault_unlock(&db, "correct horse battery").unwrap();
        assert_eq!(db.password_ids().unwrap(), json!([p["id"]]));
        assert_eq!(unseal_with(&db, &db.saved_password(&profile, &pin).unwrap()).unwrap(), secret.as_bytes());
        let file = std::env::temp_dir().join(format!("moonterm-test-backup-{}.json", uuid::Uuid::new_v4()));
        let exported = db.request("exportBackup", &json!({"passphrase":"backup passphrase","path":file.to_string_lossy()})).unwrap();
        assert_eq!(exported["logins"], json!(1));
        let raw = std::fs::read(&file).unwrap();
        assert!(!String::from_utf8_lossy(&raw).contains(secret));
        let db2 = database();
        db2.request("importBackup", &json!({"passphrase":"backup passphrase","path":file.to_string_lossy()})).unwrap();
        assert!(db2.request("importBackup", &json!({"passphrase":"wrong passphrase","path":file.to_string_lossy()})).is_err());
        let restored = Profile::from(&db2.get(SESSIONS).unwrap()[0]).unwrap();
        let cipher = db2.saved_password(&restored, &pin).unwrap();
        assert_eq!(unseal_with(&db2, &cipher).unwrap(), secret.as_bytes());
        let _ = std::fs::remove_file(&file);
        vault_remove_passphrase(&db, "correct horse battery").unwrap();
        assert_eq!(vault_state(&db)["protected"], json!(false));
        assert_eq!(unseal_with(&db, &db.saved_password(&profile, &pin).unwrap()).unwrap(), secret.as_bytes());
    }
    #[test]
    fn sealed_log_hides_access_and_security_events() {
        let db = database();
        db.request(
            "logEvent",
            &json!({"event":{"kind":"security","what":"Host key approved","host":"example.test","user":"root","port":22}}),
        )
        .unwrap();
        let entries = db.request("readLog", &Value::Null).unwrap();
        assert_eq!(entries.as_array().unwrap().len(), 1);
        assert_eq!(entries[0]["event"]["user"], "root");
        let stored = db.get(AUDIT).unwrap().to_string();
        assert!(stored.contains("sealed"));
        assert!(!stored.contains("example.test") && !stored.contains("Host key approved"));
        let file = std::env::temp_dir().join(format!("moonterm-test-log-{}.json", uuid::Uuid::new_v4()));
        let exported = db.request("exportLog", &json!({"path": file.to_string_lossy()})).unwrap();
        assert_eq!(exported["entries"], json!(1));
        let text = std::fs::read_to_string(&file).unwrap();
        assert!(text.contains("Host key approved"));
        let _ = std::fs::remove_file(&file);
        db.request("clearLog", &Value::Null).unwrap();
        assert_eq!(db.request("readLog", &Value::Null).unwrap(), json!([]));
    }
    #[test]
    fn import_limits_and_methods() {
        let db = database();
        for method in ["interactive", "password", "key"] {
            let mut p = row("One");
            p["auth"] = json!(method);
            assert!(db
                .request("importProfiles", &json!({"profiles":[p]}))
                .is_err());
        }
        let list = (0..101).map(|i| row(&i.to_string())).collect::<Vec<_>>();
        assert!(db
            .request("importProfiles", &json!({"profiles":list}))
            .is_err());
        assert_eq!(db.get(SESSIONS).unwrap(), json!([]));
    }
}
impl Db {
    pub fn open() -> Result<Self> {
        let db = Connection::open(root()?.join("workspace.sqlite3"))?;
        db.busy_timeout(std::time::Duration::from_secs(5))?;
        db.execute_batch("PRAGMA trusted_schema=OFF; CREATE TABLE IF NOT EXISTS vault(id INTEGER PRIMARY KEY, data BLOB NOT NULL);")?;
        Ok(Self(db))
    }
    pub fn get(&self, id: i64) -> Result<Value> {
        let blob: Option<Vec<u8>> = self
            .0
            .query_row("SELECT data FROM vault WHERE id=?1", [id], |r| r.get(0))
            .optional()?;
        Ok(match blob {
            Some(b) => serde_json::from_slice(&protect(&b, false)?)?,
            None if id == HOSTS || id == LOGINS => json!({}),
            None if id == PREFS => {
                json!({"fontSize":14,"scrollback":10000,"cursor":"block","blink":true,"hidden":false,"copy":false,"theme":"dark","density":"normal","ligatures":false})
            }
            None => json!([]),
        })
    }
    pub fn set(&self, id: i64, data: &Value) -> Result<()> {
        // Transient proxy credentials must never reach a saved session or layout.
        if matches!(id, SESSIONS | LAYOUTS) {
            let rows = data.as_array().context("Invalid session collection.")?;
            for row in rows {
                let profiles = if id == LAYOUTS {
                    row["profiles"].as_array().context("Invalid layout.")?.as_slice()
                } else {
                    std::slice::from_ref(row)
                };
                for profile in profiles {
                    if let Some(uri) = profile["options"]["proxy"].as_str() {
                        ensure!(!uri.contains('@'), "Remove proxy credentials before saving.");
                    }
                }
            }
        }
        let bytes = serde_json::to_vec(data)?;
        ensure!(bytes.len() < 8 * 1024 * 1024, "Collection is too large.");
        let encrypted = protect(&bytes, true)?;
        self.0.execute(
            "INSERT OR REPLACE INTO vault(id,data) VALUES(?1,?2)",
            params![id, encrypted],
        )?;
        Ok(())
    }
    // The encrypted password stays opaque until the OpenSSH askpass process needs it.
    // UI requests receive only the IDs of profiles with matching saved logins.
    // Each login record is itself sealed, so the saved username and address are not
    // readable from the database without the per-user RSA vault key.
    fn open_login(&self, entry: &Value) -> Result<Value> {
        if let Some(sealed) = entry["sealed"].as_str() {
            return Ok(serde_json::from_slice(&unseal_with(self, sealed)?)?);
        }
        Ok(entry.clone())
    }
    fn same_login(&self, p: &Profile, entry: &Value) -> bool {
        let Ok(entry) = self.open_login(entry) else {
            return false;
        };
        p.secure()
            && p.auth == "password"
            && !p.user.is_empty()
            && entry["endpoint"] == p.endpoint()
            && entry["user"] == p.user
    }
    fn audit_entries(&self) -> Result<Vec<Value>> {
        let stored = self.get(AUDIT)?;
        if let Some(sealed) = stored["sealed"].as_str() {
            let bytes = unseal_with(self, sealed)?;
            return Ok(serde_json::from_slice(&bytes).unwrap_or_default());
        }
        Ok(Vec::new())
    }
    fn save_audit(&self, entries: &[Value]) -> Result<()> {
        let sealed = seal(self, &serde_json::to_vec(entries)?)?;
        self.set(AUDIT, &json!({"sealed": sealed}))
    }
    // A failed saved sign-in must not silently repeat from another tab or after restart.
    // A delayed rejection must never affect a profile the user has since pointed elsewhere.
    pub fn pause_login(&self, attempted: &Profile) -> Result<bool> {
        self.set_login_mode(attempted, "review")
    }
    fn set_login_mode(&self, attempted: &Profile, mode: &str) -> Result<bool> {
        let mut profiles = self.get(SESSIONS)?;
        let Some(row) = profiles
            .as_array_mut()
            .context("Damaged profiles")?
            .iter_mut()
            .find(|row| row["id"] == attempted.id)
        else {
            return Ok(false);
        };
        let mut current = Profile::saved(row)?;
        if !current.secure()
            || current.endpoint() != attempted.endpoint()
            || current.user != attempted.user
            || current.auth != attempted.auth
            || current.key != attempted.key
            || current.transport != attempted.transport
            || current.options.jump != attempted.options.jump
            || current.options.proxy != crate::options::parse_proxy(&attempted.options.proxy)?
                .map(|spec| spec.destination()).unwrap_or_default()
            || current.options.login_mode != attempted.options.login_mode
        {
            return Ok(false);
        }
        current.options.login_mode = mode.into();
        *row = serde_json::to_value(current)?;
        self.set(SESSIONS, &profiles)?;
        Ok(true)
    }
    pub fn require_auto_target(&self, p: &Profile) -> Result<()> {
        let saved = self.get(SESSIONS)?;
        let row = saved
            .as_array()
            .context("Damaged profiles")?
            .iter()
            .find(|row| row["id"] == p.id)
            .context("Saved session changed. Open it again.")?;
        let actual = Profile::saved(row)?;
        ensure!(
            actual.secure()
                && actual.endpoint() == p.endpoint()
                && actual.user == p.user
                && actual.auth == p.auth
                && actual.key == p.key
                && actual.transport == p.transport
                && actual.options.proxy == p.options.proxy
                && !actual.options.proxy_auth
                && actual.options.jump == p.options.jump
                && actual.options.login_mode == p.options.login_mode
                && matches!(actual.options.login_mode.as_str(), "inherit" | "auto"),
            "Saved sign-in changed or paused. Review this session first."
        );
        Ok(())
    }
    // Forgetting a password also withdraws permission to remember its replacement.
    fn reset_password_autologin(&self, affected: impl Fn(&Profile) -> bool) -> Result<()> {
        let mut profiles = self.get(SESSIONS)?;
        let mut changed = false;
        for row in profiles.as_array_mut().context("Damaged profiles")? {
            if row["auth"] == "password"
                && row["options"]["loginMode"] == "auto"
                && Profile::saved(row).is_ok_and(|p| affected(&p))
            {
                row["options"]["loginMode"] = json!("ask");
                changed = true;
            }
        }
        if changed {
            self.set(SESSIONS, &profiles)?;
        }
        Ok(())
    }
    fn password_ids(&self) -> Result<Value> {
        if vault_protected(self) && active_key().is_none() {
            return Ok(json!([]));
        }
        let logins = self.get(LOGINS)?;
        let profiles = self.get(SESSIONS)?;
        let ids: Vec<_> = profiles
            .as_array()
            .context("Damaged profiles")?
            .iter()
            .filter_map(|row| Profile::saved(row).ok())
            .filter(|p| self.same_login(p, &logins[&p.id]))
            .map(|p| p.id)
            .collect();
        Ok(json!(ids))
    }
    fn update_login(&self, p: &Profile, message: &Value, delete: bool) -> Result<()> {
        let mut logins = self.get(LOGINS)?;
        let entries = logins.as_object_mut().context("Damaged saved logins")?;
        if !delete && message["remember"] == true {
            let secret = s(message, "secret");
            ensure!(
                p.secure()
                    && p.auth == "password"
                    && !p.user.is_empty()
                    && !secret.is_empty()
                    && secret.len() <= 4096
                    && !secret.contains(['\n', '\r', '\0']),
                "Enter a username and a single-line SSH password for this session."
            );
            let endpoint = p.endpoint();
            let fingerprint = self.get(HOSTS)?[&endpoint]["fingerprint"].clone();
            let cipher = seal(self, secret.as_bytes())?;
            let record = json!({"endpoint":endpoint,"user":p.user,"fingerprint":fingerprint,"cipher":cipher});
            entries.insert(
                p.id.clone(),
                json!({"sealed": seal(self, &serde_json::to_vec(&record)?)?}),
            );
        } else if delete || !self.same_login(p, entries.get(&p.id).unwrap_or(&Value::Null)) {
            if entries.remove(&p.id).is_none() {
                return Ok(());
            }
        } else {
            return Ok(());
        }
        self.set(LOGINS, &logins)
    }
    // Called only after the server key has been approved and checked against the saved pin,
    // in the same transaction. A password saved offline binds on first confirmed use.
    pub fn saved_password(&self, p: &Profile, pin: &Value) -> Result<String> {
        let mut logins = self.get(LOGINS)?;
        let entry = self.open_login(&logins[&p.id])?;
        ensure!(
            self.same_login(p, &logins[&p.id])
                && pin["endpoint"] == p.endpoint()
                && pin["fingerprint"].is_string()
                && self.get(HOSTS)?[p.endpoint()]["fingerprint"] == pin["fingerprint"]
                && self
                    .get(SESSIONS)?
                    .as_array()
                    .context("Damaged profiles")?
                    .iter()
                    .any(|row| row["id"] == p.id
                        && Profile::saved(row)
                            .is_ok_and(|stored| self.same_login(&stored, &logins[&p.id]))),
            "Saved login unavailable for this session. Enter the password again."
        );
        ensure!(entry["fingerprint"].is_null() || entry["fingerprint"]==pin["fingerprint"],
            "Saved login belongs to a different server key. Verify the server and enter the password again.");
        let cipher = entry["cipher"]
            .as_str()
            .context("Missing saved login.")?
            .to_owned();
        if entry["fingerprint"].is_null() {
            let mut updated = entry.clone();
            updated["fingerprint"] = pin["fingerprint"].clone();
            logins[&p.id] = json!({"sealed": seal(self, &serde_json::to_vec(&updated)?)?});
            self.set(LOGINS, &logins)?;
        }
        Ok(cipher)
    }
    pub fn request(&self, op: &str, m: &Value) -> Result<Value> {
        match op {
            "ready" => Ok(
                json!({"passwordIds":self.password_ids()?,"profiles":self.get(SESSIONS)?,"settings":self.get(PREFS)?,"snippets":self.get(SNIPPETS)?,"layouts":self.get(LAYOUTS)?,"panels":self.get(PANELS)?}),
            ),
            "settings" | "snippets" | "layouts" | "panels" => {
                let id = match op {
                    "settings" => PREFS,
                    "snippets" => SNIPPETS,
                    "panels" => PANELS,
                    _ => LAYOUTS,
                };
                self.set(id, &m[op])?;
                Ok(m[op].clone())
            }
            "importProfiles" | "migrationSave" => {
                let migrate = op == "migrationSave";
                let items = m["profiles"].as_array().context("Supply a session list.")?;
                ensure!(
                    (1..=if migrate { 1000 } else { 100 }).contains(&items.len()),
                    "Choose at least one session within the batch limit."
                );
                let mut profiles = self.get(SESSIONS)?;
                let list = profiles.as_array_mut().context("Damaged profiles")?;
                for item in items {
                    let mut p = if migrate {
                        crate::ssh::Profile::saved(item)?
                    } else {
                        crate::ssh::Profile::from(item)?
                    };
                    // An import cannot opt a session into a local auto-login override.
                    p.options.login_mode = "inherit".into();
                    ensure!(
                        (!migrate
                            && p.auth == "agent"
                            && !matches!(p.transport.as_str(), "local" | "serial")
                            || migrate
                                && (p.transport != "local" || p.options.shell == "wsl")
                                && matches!(p.auth.as_str(), "agent" | "key" | "password")
                                && (p.auth != "key" || crate::migration::valid_link(&p.key)))
                            && !p.name.trim().is_empty()
                            && !p.name.chars().any(char::is_control),
                        "Invalid address list entry."
                    );
                    ensure!(
                        !list.iter().any(|row| row["id"] == p.id
                            || crate::s(row, "name").to_lowercase() == p.name.to_lowercase()),
                        "A session with this name already exists. Change the name first."
                    );
                    list.push(serde_json::to_value(p)?);
                }
                self.set(SESSIONS, &profiles)?;
                Ok(profiles)
            }
            "passwordStatus" => self.password_ids(),
            "paths" => {
                let base = folder("Exports")?;
                Ok(json!({
                    "backup": base.join("MoonTerm-backup.moonterm").to_string_lossy(),
                    "log": base.join("MoonTerm-security-log.json").to_string_lossy()
                }))
            }
            "vaultState" => Ok(vault_state(self)),
            "vaultUnlock" => {
                vault_unlock(self, s(m, "passphrase"))?;
                Ok(vault_state(self))
            }
            "vaultLock" => {
                vault_lock();
                Ok(vault_state(self))
            }
            "vaultSetPassphrase" => {
                vault_set_passphrase(self, s(m, "passphrase"))?;
                Ok(vault_state(self))
            }
            "vaultRemovePassphrase" => {
                vault_remove_passphrase(self, s(m, "passphrase"))?;
                Ok(vault_state(self))
            }
            "revealPassword" => {
                let p = Profile::from(&m["profile"])?;
                let pin = self.get(HOSTS)?[&p.endpoint()].clone();
                ensure!(pin["fingerprint"].is_string(), "Verify the server first.");
                let cipher = self.saved_password(&p, &pin)?;
                let secret = unseal_with(self, &cipher)?;
                Ok(json!({"secret": String::from_utf8_lossy(&secret).into_owned()}))
            }
            "exportBackup" => {
                let passphrase = s(m, "passphrase");
                ensure!(
                    passphrase.chars().count() >= 8,
                    "Use a backup passphrase of at least 8 characters."
                );
                let path = s(m, "path").trim();
                ensure!(
                    path.len() > 3 && path.len() < 400 && !path.chars().any(char::is_control),
                    "Enter a file path for the backup."
                );
                let target = PathBuf::from(path);
                ensure!(target.is_absolute(), "Use an absolute file path for the backup.");
                let mut logins = Vec::new();
                if let Some(map) = self.get(LOGINS)?.as_object() {
                    for (id, entry) in map {
                        if let Ok(record) = self.open_login(entry) {
                            if let Some(cipher) = record["cipher"].as_str() {
                                if let Ok(secret) = unseal_with(self, cipher) {
                                    logins.push(json!({"id": id, "endpoint": record["endpoint"], "user": record["user"], "fingerprint": record["fingerprint"], "secret": STANDARD.encode(&secret)}));
                                }
                            }
                        }
                    }
                }
                let payload = json!({"app": "moonterm", "version": 1, "sessions": self.get(SESSIONS)?, "hosts": self.get(HOSTS)?, "logins": logins});
                use ring::rand::{SecureRandom, SystemRandom};
                let mut salt = [0u8; 16];
                SystemRandom::new()
                    .fill(&mut salt)
                    .map_err(|_| anyhow::anyhow!("Could not generate a backup salt."))?;
                let key = derive_key(passphrase, &salt, KDF_ITERATIONS)?;
                let sealed = enc_with(&key, &serde_json::to_vec(&payload)?)?;
                let file = json!({"app": "moonterm-backup", "version": 1, "iter": KDF_ITERATIONS, "salt": STANDARD.encode(salt), "data": STANDARD.encode(&sealed)});
                std::fs::write(&target, serde_json::to_vec(&file)?)?;
                Ok(json!({"path": target.to_string_lossy(), "logins": logins.len()}))
            }
            "importBackup" => {
                let passphrase = s(m, "passphrase");
                let path = s(m, "path").trim();
                ensure!(
                    path.len() > 3 && path.len() < 400 && !path.chars().any(char::is_control),
                    "Choose a backup file."
                );
                let meta = std::fs::metadata(path).context("Could not read the backup file.")?;
                ensure!(meta.is_file(), "Choose a backup file.");
                ensure!(meta.len() < 16 * 1024 * 1024, "The backup file is too large.");
                let bytes = std::fs::read(path).context("Could not read the backup file.")?;
                ensure!(bytes.len() < 16 * 1024 * 1024, "The backup file is too large.");
                let file: Value = serde_json::from_slice(&bytes).context("This is not a MoonTerm backup file.")?;
                ensure!(file["app"] == "moonterm-backup", "This is not a MoonTerm backup file.");
                let salt = STANDARD.decode(file["salt"].as_str().context("Damaged backup.")?)?;
                let iterations = file["iter"].as_u64().unwrap_or(KDF_ITERATIONS as u64) as u32;
                ensure!(iterations >= 10_000, "Damaged backup settings.");
                let key = derive_key(passphrase, &salt, iterations)?;
                let blob = STANDARD.decode(file["data"].as_str().context("Damaged backup.")?)?;
                let plain = dec_with(&key, &blob).map_err(|_| anyhow::anyhow!("Wrong backup passphrase or damaged backup."))?;
                let payload: Value = serde_json::from_slice(&plain).context("Damaged backup contents.")?;
                let sessions = payload["sessions"].as_array().context("The backup has no sessions.")?;
                ensure!(sessions.len() <= 1000, "The backup has too many sessions.");
                let mut clean = Vec::new();
                for row in sessions {
                    let p = Profile::saved(row)?;
                    clean.push(serde_json::to_value(p)?);
                }
                let mut hosts = payload["hosts"].clone();
                if !hosts.is_object() {
                    hosts = json!({});
                }
                let mut logins = serde_json::Map::new();
                if let Some(items) = payload["logins"].as_array() {
                    for item in items {
                        let id = s(item, "id");
                        let secret = STANDARD.decode(s(item, "secret")).unwrap_or_default();
                        if id.is_empty() || secret.is_empty() || secret.len() > 4096 {
                            continue;
                        }
                        let cipher = seal(self, &secret)?;
                        let record = json!({"endpoint": item["endpoint"], "user": item["user"], "fingerprint": item["fingerprint"], "cipher": cipher});
                        logins.insert(id.to_string(), json!({"sealed": seal(self, &serde_json::to_vec(&record)?)?}));
                    }
                }
                self.set(SESSIONS, &json!(clean))?;
                self.set(HOSTS, &hosts)?;
                self.set(LOGINS, &Value::Object(logins))?;
                Ok(json!({"profiles": clean.len()}))
            }
            "exportLog" => {
                let path = s(m, "path").trim();
                ensure!(
                    path.len() > 3 && path.len() < 400 && !path.chars().any(char::is_control),
                    "Enter a file path for the log export."
                );
                let target = PathBuf::from(path);
                ensure!(target.is_absolute(), "Use an absolute file path for the log export.");
                let entries = self.audit_entries()?;
                std::fs::write(&target, serde_json::to_vec_pretty(&entries)?)?;
                Ok(json!({"path": target.to_string_lossy(), "entries": entries.len()}))
            }
            "logEvent" => {
                let event = m["event"].clone();
                ensure!(event.is_object() && event.to_string().len() < 2000, "Invalid log event.");
                let mut entries = self.audit_entries()?;
                entries.push(json!({"t": std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0), "event": event}));
                if entries.len() > 500 {
                    let extra = entries.len() - 500;
                    entries.drain(..extra);
                }
                self.save_audit(&entries)?;
                Ok(Value::Null)
            }
            "readLog" => Ok(json!(self.audit_entries()?)),
            "clearLog" => {
                self.save_audit(&[])?;
                Ok(json!([]))
            }
            "loginProfiles" => self.get(SESSIONS),
            "askLogin" => {
                let attempted = Profile::from(&m["profile"])?;
                ensure!(
                    !attempted.user.is_empty() && self.set_login_mode(&attempted, "ask")?,
                    "Saved sign-in changed. Review this session first."
                );
                self.get(SESSIONS)
            }
            "forgetPassword" => {
                let p = Profile::saved(&m["profile"])?;
                self.update_login(&p, &Value::Null, true)?;
                self.reset_password_autologin(|old| old.id == p.id)?;
                self.password_ids()
            }
            "updateLogins" => {
                let ids = m["ids"].as_array().context("Choose saved SSH sessions.")?;
                ensure!(
                    (1..=1000).contains(&ids.len()),
                    "Choose up to 1,000 sessions."
                );
                let mut profiles = self.get(SESSIONS)?;
                let list = profiles.as_array_mut().context("Damaged profiles")?;
                let method = s(m, "auth");
                let user = s(m, "user").trim();
                ensure!(
                    matches!(method, "keep" | "agent" | "password" | "interactive"),
                    "Choose a login method."
                );
                let mut changes = Vec::new();
                for id in ids {
                    let row = list
                        .iter_mut()
                        .find(|row| row["id"] == *id)
                        .context("Saved session no longer exists.")?;
                    let old = Profile::saved(row)?;
                    ensure!(old.secure(), "Choose SSH sessions only.");
                    if !user.is_empty() && (old.user.is_empty() || m["replaceUsers"] == true) {
                        row["user"] = json!(user);
                    }
                    if method != "keep" {
                        row["auth"] = json!(method);
                    }
                    let mut p = Profile::saved(row)?;
                    if old.user != p.user || old.auth != p.auth || old.key != p.key {
                        p.options.login_mode = "inherit".into();
                    }
                    *row = serde_json::to_value(&p)?;
                    changes.push(p);
                }
                let mut logins = self.get(LOGINS)?;
                let entries = logins.as_object_mut().context("Damaged saved logins")?;
                for p in changes {
                    if entries
                        .get(&p.id)
                        .is_some_and(|entry| !self.same_login(&p, entry))
                    {
                        ensure!(
                            m["confirmForget"] == true,
                            "Confirm removal of affected saved passwords first."
                        );
                        entries.remove(&p.id);
                    }
                }
                self.set(LOGINS, &logins)?;
                self.set(SESSIONS, &profiles)?;
                Ok(profiles)
            }
            "saveProfile" | "deleteProfile" => {
                let p = crate::ssh::Profile::saved(&m["profile"])?;
                let mut profiles = self.get(SESSIONS)?;
                let list = profiles.as_array_mut().context("Damaged profiles")?;
                self.update_login(&p, m, op == "deleteProfile")?;
                list.retain(|item| item["id"] != p.id);
                if op == "saveProfile" {
                    list.push(serde_json::to_value(p)?)
                }
                self.set(SESSIONS, &profiles)?;
                Ok(profiles)
            }
            "forget" => {
                let mut hosts = self.get(HOSTS)?;
                hosts
                    .as_object_mut()
                    .context("Damaged hosts")?
                    .remove(crate::s(m, "endpoint"));
                let mut logins = self.get(LOGINS)?;
                logins
                    .as_object_mut()
                    .context("Damaged saved logins")?
                    .retain(|_, entry| {
                        self.open_login(entry)
                            .map(|e| e["endpoint"] != m["endpoint"])
                            .unwrap_or(false)
                    });
                self.set(LOGINS, &logins)?;
                self.reset_password_autologin(|old| old.endpoint() == s(m, "endpoint"))?;
                self.set(HOSTS, &hosts)?;
                Ok(hosts)
            }
            _ => anyhow::bail!("Unknown storage request"),
        }
    }
}

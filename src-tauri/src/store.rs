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
    let path = PathBuf::from(std::env::var("LOCALAPPDATA")?).join("MoonTerm");
    std::fs::create_dir_all(&path)?;
    Ok(path)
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
type AesKey = aes_gcm::Key<aes_gcm::Aes256Gcm>;
type AesNonce = aes_gcm::Nonce<aes_gcm::aes::cipher::consts::U12>;

fn vault_key(db: &Db) -> Result<rsa::PrivateKey> {
    use rsa::{
        pkcs8::{DecodePrivateKey, EncodePrivateKey},
        Generate, PrivateKey,
    };
    let stored = db.get(VAULT_KEY)?;
    if let Some(encoded) = stored["key"].as_str() {
        let der = protect(&STANDARD.decode(encoded).context("Damaged vault key.")?, false)?;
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

pub fn seal_secret(secret: &[u8]) -> Result<String> {
    seal(&Db::open()?, secret)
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
        let mut entry = row("Root profile");
        entry["user"] = json!("root");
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
                    attempted.user == "root" && self.set_login_mode(&attempted, "ask")?,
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

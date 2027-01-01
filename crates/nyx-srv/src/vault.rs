//! Passwords the server must send to devices, so it cannot hash them as it does account
//! passwords: they are sealed with AES-256-GCM before they reach the database, with a key
//! that never does. The key is `secret.key` in the data folder (0600), made on first start.
//! A database copy or backup without that file holds no usable password.
//!
//! Sealed: `enc:` then hex of `nonce || ciphertext || tag`. A value without the prefix was
//! saved before sealing existed and is read as it is, until [`seal_fields`] seals it.

use nyx_proto::relay::Key;
use serde_json::Value;
use std::{fs, io::Write, os::unix::fs::OpenOptionsExt, path::Path, sync::OnceLock};

const PREFIX: &str = "enc:";
/// What the browser gets for a saved secret, and sends back to keep it unchanged.
pub const MASK: &str = "********";
/// The secret fields of an SNMP access (probes, UPS cards).
pub const SNMP: &[&str] = &["community", "auth_pass", "priv_pass"];

static KEY: OnceLock<Key> = OnceLock::new();

pub fn init(dir: &Path) -> anyhow::Result<()> {
    let file = dir.join("secret.key");
    let hex = match fs::read_to_string(&file) {
        Ok(h) => h,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            fs::create_dir_all(dir)?;
            let h = crate::random_hex(32);
            fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(&file)?.write_all(h.as_bytes())?;
            h
        }
        Err(e) => return Err(e.into()),
    };
    let key = Key::parse(&hex).ok_or_else(|| anyhow::anyhow!("{} is not 64 hexadecimal characters", file.display()))?;
    let _ = KEY.set(key);
    Ok(())
}

fn key() -> &'static Key {
    KEY.get().expect("vault::init runs at start")
}

/// Whether a stored value still needs sealing.
pub fn is_plain(stored: &str) -> bool {
    !stored.is_empty() && !stored.starts_with(PREFIX)
}

pub fn seal(plain: &str) -> String {
    if plain.is_empty() || plain.starts_with(PREFIX) {
        return plain.to_string();
    }
    format!("{PREFIX}{}", nyx_proto::hex(&key().seal(b"nyx-vault", plain.as_bytes())))
}

/// The plain value. One sealed with another key, as after restoring a backup elsewhere,
/// reads as empty: the device then refuses the sign-in and the password must be typed again.
pub fn open(stored: &str) -> String {
    let Some(hex) = stored.strip_prefix(PREFIX) else { return stored.to_string() };
    (0..hex.len()).step_by(2).map(|i| hex.get(i..i + 2).and_then(|b| u8::from_str_radix(b, 16).ok())).collect::<Option<Vec<u8>>>()
        .and_then(|b| key().open(b"nyx-vault", &b))
        .and_then(|p| String::from_utf8(p).ok())
        .unwrap_or_default()
}

/// Seals `fields` of `new` before a save. [`MASK`] keeps the value `old` holds.
pub fn seal_fields(new: &mut Value, old: &Value, fields: &[&str]) {
    for f in fields {
        let Some(v) = new.get_mut(*f) else { continue };
        *v = match v.as_str() {
            Some(MASK) => old.get(*f).cloned().unwrap_or_default(),
            Some(s) => Value::String(seal(s)),
            None => continue,
        };
    }
}

/// Replaces every saved secret of `fields` with [`MASK`], for the browser.
pub fn mask_fields(v: &mut Value, fields: &[&str]) {
    for f in fields {
        if let Some(s) = v.get_mut(*f).filter(|s| s.as_str().is_some_and(|s| !s.is_empty())) {
            *s = MASK.into();
        }
    }
}

/// Opens every sealed value of a record or a setting, however deep, for a peer with another key.
pub fn open_all(v: &mut Value) {
    match v {
        Value::String(s) if s.starts_with(PREFIX) => *s = open(s),
        Value::Array(l) => l.iter_mut().for_each(open_all),
        Value::Object(o) => o.values_mut().for_each(open_all),
        _ => {}
    }
}

/// Plain values of `fields`, for a peer that has not this key (a cluster node).
pub fn open_fields(v: &mut Value, fields: &[&str]) {
    for f in fields {
        if let Some(s) = v.get_mut(*f).filter(|s| s.is_string()) {
            *s = Value::String(open(s.as_str().unwrap_or_default()));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn ready() {
        let _ = KEY.set(Key::parse(&"ab".repeat(32)).unwrap());
    }

    #[test]
    fn sealed_values_open_and_never_hold_the_plain_text() {
        ready();
        let s = seal("hunter2-secret");
        assert!(s.starts_with(PREFIX) && !s.contains("hunter2"));
        assert_ne!(s, seal("hunter2-secret"), "a fresh nonce each time");
        assert_eq!(open(&s), "hunter2-secret");
        assert_eq!(seal(&s), s, "never sealed twice");
        assert_eq!((seal(""), open("legacy")), (String::new(), "legacy".into()));
        assert_eq!(open("enc:00ff"), "", "another key or a damaged value");
        // The same value is in server/server_test.go: each server opens what the other sealed.
        assert_eq!(open("enc:000102030405060708090a0b482e682a2b655775374a3afb1ceeceef2311873b2276bcd7003a31001eec"), "hunter2-secret");
    }

    #[test]
    fn the_browser_sees_a_mask_and_sending_it_back_keeps_the_password() {
        ready();
        let mut saved = json!({"version": "v3", "user": "me", "auth_pass": "pw", "priv_pass": ""});
        seal_fields(&mut saved, &Value::Null, SNMP);
        let mut shown = saved.clone();
        mask_fields(&mut shown, SNMP);
        assert_eq!((shown["auth_pass"].as_str(), shown["priv_pass"].as_str(), shown["user"].as_str()), (Some(MASK), Some(""), Some("me")));
        let mut back = shown.clone();
        seal_fields(&mut back, &saved, SNMP);
        assert_eq!(back["auth_pass"], saved["auth_pass"]);
        let mut whole = json!({"units": [{"snmp": back.clone(), "name": "enclosure"}]});
        open_all(&mut whole);
        assert_eq!((&whole["units"][0]["snmp"]["auth_pass"], &whole["units"][0]["name"]), (&json!("pw"), &json!("enclosure")));
        open_fields(&mut back, SNMP);
        assert_eq!(back["auth_pass"], "pw");
    }
}

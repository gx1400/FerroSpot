use std::os::unix::fs::PermissionsExt as _;

use super::*;
use crate::auth::Role;
use crate::auth::scope::Preset;

const NOW: u64 = 1_800_000_000;

fn path(tag: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("fsp-keys-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    d.join("secrets/api-keys.json")
}

fn new(name: &str, preset: Preset) -> NewKey {
    NewKey {
        name: name.into(),
        scopes: preset.scopes(),
        expiry: Expiry::Days(DEFAULT_EXPIRY_DAYS),
        ranges: Vec::new(),
    }
}

fn admin() -> Identity {
    Identity {
        username: "admin".into(),
        role: Role::Admin,
        source: "local",
    }
}

fn mode(path: &Path) -> u32 {
    std::fs::metadata(path).unwrap().permissions().mode() & 0o777
}

fn invalid(result: Result<(String, KeyInfo), AuthError>) -> &'static str {
    match result {
        Err(AuthError::Invalid(why)) => why,
        other => panic!("expected a refusal, got {:?}", other.map(|(_, info)| info)),
    }
}

/// Put a non-empty directory where the file is, so the atomic write's
/// rename fails (the tests may run as root, which ignores modes).
fn block_writes(path: &Path) {
    std::fs::remove_file(path).unwrap();
    std::fs::create_dir_all(path.join("x")).unwrap();
}

#[test]
fn a_key_is_shown_once_and_only_its_hmac_is_stored() {
    let path = path("create");
    let keys = Keys::open(&path).unwrap();
    assert!(keys.available() && keys.list().is_empty());
    let (key, info) = keys
        .create(&new(" Grafana ", Preset::Monitor), &admin(), NOW)
        .unwrap();

    let (id, secret) = key[4..].split_once('_').unwrap();
    assert_eq!(key, format!("fsp_{id}_{secret}"));
    assert_eq!(
        (id, &*info.name, &*info.creator),
        (&*info.id, "Grafana", "admin")
    );
    assert_eq!(info.expires_at, Some(NOW + 90 * DAY));
    assert_eq!(info.scopes, Preset::Monitor.scopes());
    assert_eq!(keys.list(), std::slice::from_ref(&info));

    let pepper_path = path.with_extension("pepper");
    let text = std::fs::read_to_string(&path).unwrap();
    let pepper = std::fs::read_to_string(&pepper_path).unwrap();
    let pepper = pepper.trim();
    assert_eq!(pepper.len(), 64);
    assert!(!text.contains(secret) && !text.contains(pepper), "{text}");
    let hmac = hash(
        &hmac::Key::new(hmac::HMAC_SHA256, pepper.as_bytes()),
        secret,
    );
    assert!(text.contains(&format!(r#""hash": "{hmac}""#)), "{text}");
    assert!(text.contains(r#""logs:read""#));
    assert!(!format!("{keys:?} {info:?}").contains(secret));
    assert_eq!((mode(&path), mode(&pepper_path)), (0o600, 0o600));
    assert_eq!(mode(path.parent().unwrap()), 0o700);

    // A new process reads the same key, and the next key keeps the pepper.
    let again = Keys::open(&path).unwrap();
    assert!(again.available());
    assert_eq!(again.list(), [info]);
    again
        .create(&new("b", Preset::Viewer), &admin(), NOW)
        .unwrap();
    assert_eq!(
        std::fs::read_to_string(&pepper_path).unwrap().trim(),
        pepper
    );
}

#[test]
fn the_expiry_is_days_or_an_explicit_never() {
    let keys = Keys::open(&path("expiry")).unwrap();
    let mut ask = new("week", Preset::Viewer);
    for (expiry, expires_at) in [
        (Expiry::Days(7), Some(NOW + 7 * DAY)),
        (Expiry::Days(MAX_EXPIRY_DAYS), Some(NOW + 3650 * DAY)),
        (Expiry::Never, None),
    ] {
        ask.expiry = expiry;
        ask.name = format!("{expiry:?}");
        let (_, info) = keys.create(&ask, &admin(), NOW).unwrap();
        assert_eq!(info.expires_at, expires_at);
    }
    for days in [0, MAX_EXPIRY_DAYS + 1] {
        ask.expiry = Expiry::Days(days);
        assert!(invalid(keys.create(&ask, &admin(), NOW)).contains("expiry"));
    }
    assert_eq!(keys.list().len(), 3);
}

#[test]
fn names_scopes_ranges_and_the_number_of_keys_are_checked() {
    let path = path("rules");
    let keys = Keys::open(&path).unwrap();
    for name in ["", "  ", "a\nb", &"x".repeat(MAX_NAME_CHARS + 1)] {
        let refused = keys.create(&new(name, Preset::Viewer), &admin(), NOW);
        assert!(invalid(refused).contains("key name"), "{name:?}");
    }
    let mut ask = new("none", Preset::Viewer);
    ask.scopes = ScopeSet::EMPTY;
    assert!(invalid(keys.create(&ask, &admin(), NOW)).contains("at least one scope"));
    ask = new("bad range", Preset::Viewer);
    for ranges in [
        vec!["192.168.1.1/24".into()],
        vec!["10.0.0.0/8".into(); MAX_RANGES + 1],
    ] {
        ask.ranges = ranges;
        assert!(invalid(keys.create(&ask, &admin(), NOW)).contains("Allowed addresses"));
    }
    // An operator can't make an editor key, but can make a monitor key.
    let operator = Preset::Operator.scopes();
    let refused = keys.create_for(&new("too much", Preset::Editor), "op", operator, NOW);
    assert!(invalid(refused).contains("can't do more"));
    assert!(!path.exists(), "a refused key writes nothing");
    keys.create_for(&new("ok", Preset::Monitor), "op", operator, NOW)
        .unwrap();

    ask = new(&"é".repeat(MAX_NAME_CHARS), Preset::Admin);
    ask.ranges = vec![" 192.168.1.0/24 ".into(), "fd00::/8".into()];
    let (_, info) = keys.create(&ask, &admin(), NOW).unwrap();
    assert_eq!(info.ranges, ["192.168.1.0/24", "fd00::/8"]);
    keys.create(&new("Grafana", Preset::Viewer), &admin(), NOW)
        .unwrap();
    let again = keys.create(&new("grafana", Preset::Viewer), &admin(), NOW);
    assert!(invalid(again).contains("already have a key"));
    // Someone else's key may share the name.
    keys.create_for(&new("Grafana", Preset::Viewer), "op", operator, NOW)
        .unwrap();
    for n in keys.list().len()..MAX_KEYS {
        keys.create(&new(&format!("key {n}"), Preset::Viewer), &admin(), NOW)
            .unwrap();
    }
    let full = keys.create(&new("one more", Preset::Viewer), &admin(), NOW);
    assert!(invalid(full).contains("Revoke one first"));
    let ids: std::collections::HashSet<_> = keys.list().into_iter().map(|k| k.id).collect();
    assert_eq!(ids.len(), MAX_KEYS);
}

#[test]
fn revoking_removes_a_key_at_once_and_for_good() {
    let path = path("revoke");
    let keys = Keys::open(&path).unwrap();
    let (_, old) = keys
        .create(&new("a", Preset::Viewer), &admin(), NOW)
        .unwrap();
    let (_, kept) = keys
        .create(&new("b", Preset::Viewer), &admin(), NOW + 1)
        .unwrap();
    assert_eq!(keys.list(), [kept.clone(), old.clone()], "newest first");
    assert!(keys.revoke(&old.id).unwrap());
    assert!(!keys.revoke(&old.id).unwrap());
    assert_eq!(keys.list(), std::slice::from_ref(&kept));
    assert_eq!(
        Keys::open(&path).unwrap().list(),
        std::slice::from_ref(&kept)
    );
    // The file can't be written: the key is gone from memory all the same.
    block_writes(&path);
    assert!(matches!(keys.revoke(&kept.id), Err(AuthError::Store(_))));
    assert_eq!(keys.list(), []);
}

#[test]
fn without_the_pepper_no_key_is_made_until_none_is_left() {
    let path = path("pepper");
    let pepper_path = path.with_extension("pepper");
    let first = Keys::open(&path).unwrap();
    let (_, info) = first
        .create(&new("a", Preset::Viewer), &admin(), NOW)
        .unwrap();
    let pepper = std::fs::read_to_string(&pepper_path).unwrap();
    let not_hex = pepper.replace(|c: char| c.is_ascii_hexdigit(), "z");
    for damaged in [None, Some("short\n"), Some(&*not_hex)] {
        std::fs::remove_file(&pepper_path).unwrap();
        if let Some(text) = damaged {
            std::fs::write(&pepper_path, text).unwrap();
        }
        let keys = Keys::open(&path).unwrap();
        assert!(!keys.available());
        let refused = keys.create(&new("b", Preset::Viewer), &admin(), NOW);
        assert!(matches!(refused, Err(AuthError::Store(_))));
        assert_eq!(keys.list().len(), 1, "still listed, so it can be revoked");
        assert_eq!(
            std::fs::read_to_string(&pepper_path).ok().as_deref(),
            damaged
        );
        std::fs::write(&pepper_path, &pepper).unwrap();
    }
    assert!(Keys::open(&path).unwrap().available());
    // Once no key is left, the next one gets a new pepper.
    std::fs::remove_file(&pepper_path).unwrap();
    let keys = Keys::open(&path).unwrap();
    assert!(keys.revoke(&info.id).unwrap() && keys.available());
    keys.create(&new("b", Preset::Viewer), &admin(), NOW)
        .unwrap();
    let fresh = std::fs::read_to_string(&pepper_path).unwrap();
    assert!(fresh != pepper && fresh.trim().len() == 64);

    // A pepper that can't be written: no key is made.
    let stuck = self::path("pepper-stuck");
    std::fs::create_dir_all(stuck.with_extension("pepper").join("x")).unwrap();
    let keys = Keys::open(&stuck).unwrap();
    let refused = keys.create(&new("a", Preset::Viewer), &admin(), NOW);
    assert!(matches!(refused, Err(AuthError::Store(_))) && keys.list().is_empty());
}

#[test]
fn a_damaged_key_file_is_moved_aside_and_its_keys_are_gone() {
    let path = path("damaged");
    let aside = path.with_extension("json.invalid");
    let first = Keys::open(&path).unwrap();
    first
        .create(&new("a", Preset::Viewer), &admin(), NOW)
        .unwrap();
    let good = std::fs::read_to_string(&path).unwrap();
    // A scope from a newer version is dropped; the key stays.
    std::fs::write(&path, good.replace("status:read", "later:scope")).unwrap();
    let scopes = Keys::open(&path).unwrap().list()[0].scopes;
    let names: Vec<_> = scopes.iter().map(crate::auth::scope::Scope::name).collect();
    assert_eq!(names, ["activity:read"]);
    for bad in [
        "{ not json",
        &good.replace("\"version\": 1", "\"version\": 2"),
    ] {
        std::fs::write(&path, bad).unwrap();
        let keys = Keys::open(&path).unwrap();
        assert!(keys.list().is_empty() && keys.available());
        assert_eq!(std::fs::read_to_string(&aside).unwrap(), bad);
        assert!(!path.exists());
    }
    // A file that can't be moved aside, or read, is an error; so is a
    // directory that can't be made.
    std::fs::write(&path, "x").unwrap();
    std::fs::remove_file(&aside).unwrap();
    std::fs::create_dir_all(aside.join("x")).unwrap();
    let err = Keys::open(&path).unwrap_err().to_string();
    assert!(err.contains("moving"), "{err}");
    block_writes(&path);
    let err = Keys::open(&path).unwrap_err().to_string();
    assert!(err.contains("reading"), "{err}");
    let keys = Keys::open(&aside.join("x/k.json")).unwrap();
    std::fs::remove_dir(aside.join("x")).unwrap();
    std::fs::write(aside.join("x"), "").unwrap();
    let err = keys
        .create(&new("a", Preset::Viewer), &admin(), NOW)
        .unwrap_err();
    assert!(err.to_string().contains("creating"), "{err}");
}

#[test]
fn base64url_is_rfc_4648_without_padding() {
    for (bytes, text) in [
        (&b""[..], ""),
        (b"f", "Zg"),
        (b"fo", "Zm8"),
        (b"foo", "Zm9v"),
        (b"foobar", "Zm9vYmFy"),
        (&[0xfb, 0xff, 0xbe], "-_--"),
    ] {
        assert_eq!(base64url(bytes), text);
    }
    assert_eq!(base64url(&[0u8; 32]).len(), 43);
}

//! Stored secrets never leave the hotspot through the API (decision 36).
//!
//! [`redacted_toml`] is what `GET /api/v1/config` returns: the config file
//! parsed and written out again (comments and layout are dropped, because
//! they could hold anything), with the value of every setting the JSON Schema
//! marks `writeOnly` replaced by [`PLACEHOLDER`] and the passphrase items of
//! every `options` string masked ([`crate::options::mask`], `PASS=[hidden]`).
//! The secret settings come from the schema, not from a list here, so a new
//! `writeOnly` field is covered without touching this module.
//!
//! [`restore`] is the other half, for `PUT /api/v1/config` and
//! `POST /api/v1/config/preview`: a [`PLACEHOLDER`] (or a `[hidden]` item in
//! `options`) keeps the value stored for the same setting, so a client that
//! reads the config, changes the callsign and sends it back neither wipes nor
//! overwrites a password. Any other value replaces the stored one; leaving
//! the setting out (or the item out of `options`) clears it.
//!
//! A kept secret stays with the destination it was entered for: a table
//! (a DMR network, `[mqtt]`) only keeps its stored secrets while its `name`,
//! `address` and `host` are unchanged, so pointing a network or the broker at
//! another server with the placeholder in place can't send the stored
//! password there. Networks are matched by those fields, not by position, so
//! reordering them keeps each password with its network. A `BrandMeister`
//! API key goes to `dmr.brandmeister_api`, not to its network's address, so
//! it is kept only while that is unchanged too (decision 116). A placeholder
//! with nothing to keep is a validation error that asks for the value again.

use std::borrow::Cow;
use std::sync::OnceLock;

use serde_json::{Map, Value};

use crate::diagnostic::HIDDEN;
use crate::options::{SEPARATOR, is_secret_option};
use crate::{Config, LoadError, ParseError, ValidationError};

/// What `GET /api/v1/config` shows instead of a stored secret; sent back
/// unchanged, it keeps the stored value. A real password of exactly this
/// text can't be set through the API.
pub const PLACEHOLDER: &str = "********";

/// Fields that say where a table's secrets are sent. A table keeps its
/// stored secrets only while these are unchanged.
const IDENTITY: [&str; 3] = ["name", "address", "host"];

/// Where the `BrandMeister` API keys (`dmr.networks[].api_key`) are sent.
const KEY_API: &str = "/dmr/brandmeister_api";

/// The `options` strings, whose passphrase items are masked item by item.
const OPTIONS: &str = "options";

/// One step of a path into the config.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
pub enum Step {
    /// A key of a table.
    Key(String),
    /// Every entry of an array.
    Each,
}

/// Paths of the settings the JSON Schema marks `writeOnly`, e.g.
/// `[Key("mqtt"), Key("password")]` and
/// `[Key("dmr"), Key("networks"), Each, Key("password")]`.
#[must_use]
pub fn secret_paths() -> &'static [Vec<Step>] {
    static PATHS: OnceLock<Vec<Vec<Step>>> = OnceLock::new();
    PATHS.get_or_init(|| {
        let schema = crate::json_schema();
        let mut out = Vec::new();
        collect(&schema, &schema, &mut Vec::new(), &mut out, 0);
        // A setting in several variants of a table is found once per variant.
        out.sort();
        out.dedup();
        out
    })
}

/// Deepest schema nesting followed; the config is far shallower.
const MAX_SCHEMA_DEPTH: usize = 32;

fn collect(
    schema: &Value,
    root: &Value,
    path: &mut Vec<Step>,
    out: &mut Vec<Vec<Step>>,
    depth: usize,
) {
    if depth > MAX_SCHEMA_DEPTH {
        return;
    }
    if let Some(target) = schema
        .get("$ref")
        .and_then(Value::as_str)
        .and_then(|r| r.strip_prefix('#'))
        .and_then(|pointer| root.pointer(pointer))
    {
        collect(target, root, path, out, depth + 1);
    }
    for keyword in ["oneOf", "anyOf", "allOf"] {
        for sub in schema
            .get(keyword)
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            collect(sub, root, path, out, depth + 1);
        }
    }
    if let Some(properties) = schema.get("properties").and_then(Value::as_object) {
        for (key, sub) in properties {
            path.push(Step::Key(key.clone()));
            if sub.get("writeOnly").and_then(Value::as_bool) == Some(true) {
                out.push(path.clone());
            } else {
                collect(sub, root, path, out, depth + 1);
            }
            path.pop();
        }
    }
    if let Some(items) = schema.get("items").filter(|i| i.is_object()) {
        path.push(Step::Each);
        collect(items, root, path, out, depth + 1);
        path.pop();
    }
}

/// `config` with every secret replaced: `writeOnly` settings by
/// [`PLACEHOLDER`], passphrase items in `options` by `[hidden]`.
#[must_use]
pub fn redact(config: &Config) -> Config {
    let mut value = to_value(config);
    for path in secret_paths() {
        redact_at(&mut value, path);
    }
    mask_options(&mut value);
    // Only string values changed, to strings: this can't fail.
    serde_json::from_value(value).unwrap_or_else(|_| config.clone())
}

/// `doc`, a config document that need not be valid (the first-run setup's
/// draft, #127, decision 96), with every secret taken out: each `writeOnly`
/// setting is removed unless it holds [`PLACEHOLDER`], which only points at
/// the stored value, and passphrase items in `options` are masked as by
/// [`redact`]. Works on the JSON form, so a draft with mistakes keeps
/// everything else as it was.
///
/// It can only take out what it can reach: a document must pass
/// [`check_shapes`] first, or a secret under a table of the wrong kind stays.
pub fn drop_secrets(doc: &mut Value) {
    for path in secret_paths() {
        drop_at(doc, path);
    }
    mask_options(doc);
}

/// Whether [`drop_secrets`] reaches every secret in `doc`: on the way to each
/// `writeOnly` setting every table is a JSON object and every array an array,
/// and each `options`, wherever it is, is a string. `null` holds nothing and
/// counts as not set. `at` names `doc` in the message.
///
/// # Errors
/// The first place with another shape, e.g. `config.dmr.networks: must be a
/// list.` The message holds no value.
pub fn check_shapes(doc: &Value, at: &str) -> Result<(), String> {
    for path in secret_paths() {
        shape_at(doc, path, at)?;
    }
    options_shape(doc, at)
}

fn shape_at(value: &Value, path: &[Step], at: &str) -> Result<(), String> {
    let Some((step, rest)) = path.split_first().filter(|_| !value.is_null()) else {
        return Ok(());
    };
    match step {
        Step::Key(key) => {
            let table = value
                .as_object()
                .ok_or_else(|| format!("{at}: must be a table."))?;
            table.get(key).map_or(Ok(()), |child| {
                shape_at(child, rest, &format!("{at}.{key}"))
            })
        }
        Step::Each => {
            let items = value
                .as_array()
                .ok_or_else(|| format!("{at}: must be a list."))?;
            items
                .iter()
                .enumerate()
                .try_for_each(|(i, child)| shape_at(child, rest, &format!("{at}[{i}]")))
        }
    }
}

fn options_shape(value: &Value, at: &str) -> Result<(), String> {
    match value {
        Value::Object(map) => map.iter().try_for_each(|(key, child)| {
            let here = format!("{at}.{}", key.escape_default());
            if key == OPTIONS && !matches!(child, Value::String(_) | Value::Null) {
                return Err(format!("{here}: must be text."));
            }
            options_shape(child, &here)
        }),
        Value::Array(items) => items
            .iter()
            .enumerate()
            .try_for_each(|(i, child)| options_shape(child, &format!("{at}[{i}]"))),
        _ => Ok(()),
    }
}

/// The config file as `GET /api/v1/config` returns it: parsed (not
/// validated, so a file with mistakes can still be opened and fixed), with
/// [`redact`] applied, written out again. Nothing outside the settings, not
/// even a comment, is returned.
///
/// # Errors
/// The file isn't TOML or doesn't fit the config's shape.
pub fn redacted_toml(text: &str) -> Result<String, ParseError> {
    let config: Config = toml::from_str(text).map_err(|e| ParseError::new(&e, text))?;
    Ok(to_toml(&redact(&config)))
}

/// `config` as TOML.
#[must_use]
pub fn to_toml(config: &Config) -> String {
    // The config is plain tables, arrays, strings, numbers and booleans.
    toml::to_string(config).unwrap_or_default()
}

/// Whether `text` might hold a placeholder: a cheap test that lets a
/// document without one through untouched, comments and all.
#[must_use]
pub fn may_hold_placeholder(text: &str) -> bool {
    text.contains(PLACEHOLDER) || text.contains(HIDDEN)
}

/// `candidate` with every placeholder replaced by the value stored in
/// `stored` (the config file now, `None` if there is none or it can't be
/// parsed). Borrows `candidate` when it holds no placeholder, or doesn't
/// parse (the caller's validation then reports that); otherwise returns the
/// filled-in config written out with [`to_toml`].
///
/// # Errors
/// [`LoadError::Invalid`] naming each placeholder that has nothing to keep.
/// The messages hold no value.
pub fn restore<'a>(candidate: &'a str, stored: Option<&str>) -> Result<Cow<'a, str>, LoadError> {
    if !may_hold_placeholder(candidate) {
        return Ok(Cow::Borrowed(candidate));
    }
    let Ok(new) = toml::from_str::<Config>(candidate) else {
        return Ok(Cow::Borrowed(candidate));
    };
    let old = stored.and_then(|text| toml::from_str::<Config>(text).ok());
    let mut new_value = to_value(&new);
    let mut old_value = old.as_ref().map(to_value);
    if let Some(old) = old_value.as_mut()
        && new_value.pointer(KEY_API) != old.pointer(KEY_API)
    {
        // The API moved: no stored key follows it there.
        let networks = old
            .pointer_mut("/dmr/networks")
            .and_then(Value::as_array_mut);
        for net in networks
            .into_iter()
            .flatten()
            .filter_map(Value::as_object_mut)
        {
            net.remove("api_key");
        }
    }
    let mut walker = Restorer::default();
    walker.walk(
        &mut new_value,
        old_value.as_ref(),
        &mut Vec::new(),
        &mut String::new(),
    );
    if !walker.errors.is_empty() {
        return Err(LoadError::Invalid(walker.errors));
    }
    if !walker.restored {
        return Ok(Cow::Borrowed(candidate));
    }
    let config: Config = serde_json::from_value(new_value).unwrap_or(new);
    Ok(Cow::Owned(to_toml(&config)))
}

fn to_value(config: &Config) -> Value {
    serde_json::to_value(config).unwrap_or(Value::Null)
}

fn redact_at(value: &mut Value, path: &[Step]) {
    let Some((step, rest)) = path.split_first() else {
        if !value.is_null() {
            *value = Value::String(PLACEHOLDER.to_owned());
        }
        return;
    };
    match step {
        Step::Key(key) => {
            if let Some(child) = value.as_object_mut().and_then(|o| o.get_mut(key)) {
                redact_at(child, rest);
            }
        }
        Step::Each => {
            for child in value.as_array_mut().into_iter().flatten() {
                redact_at(child, rest);
            }
        }
    }
}

fn drop_at(value: &mut Value, path: &[Step]) {
    match path {
        [Step::Key(key)] => {
            if let Some(table) = value.as_object_mut()
                && table.get(key).and_then(Value::as_str) != Some(PLACEHOLDER)
            {
                table.remove(key);
            }
        }
        [Step::Key(key), rest @ ..] => {
            if let Some(child) = value.as_object_mut().and_then(|o| o.get_mut(key)) {
                drop_at(child, rest);
            }
        }
        [Step::Each, rest @ ..] => {
            for child in value.as_array_mut().into_iter().flatten() {
                drop_at(child, rest);
            }
        }
        [] => {}
    }
}

fn mask_options(value: &mut Value) {
    match value {
        Value::Object(map) => {
            for (key, child) in map.iter_mut() {
                match child {
                    Value::String(text) if key == OPTIONS => {
                        if let Cow::Owned(masked) = crate::options::mask(text) {
                            *text = masked;
                        }
                    }
                    _ => mask_options(child),
                }
            }
        }
        Value::Array(items) => items.iter_mut().for_each(mask_options),
        _ => {}
    }
}

/// Whether `path` (indices left out) is a `writeOnly` setting.
fn is_secret_path(path: &[Step]) -> bool {
    secret_paths().iter().any(|p| p.as_slice() == path)
}

/// Whether the setting at `path`, in [`crate::Diagnostic::path`]'s form
/// (`dmr.networks[1].password`), is a `writeOnly` setting: the same test as
/// [`redact`], for the preview's diff.
#[must_use]
pub fn is_secret_setting(path: &str) -> bool {
    let mut steps = Vec::new();
    for part in path.split('.') {
        let (key, indices) = part.split_once('[').unwrap_or((part, ""));
        steps.push(Step::Key(key.to_owned()));
        steps.extend(indices.matches(']').map(|_| Step::Each));
    }
    is_secret_path(&steps)
}

/// Whether `old` is the same destination as `new`: every [`IDENTITY`] field
/// set in either is equal in both.
fn same_identity(new: &Map<String, Value>, old: &Map<String, Value>) -> bool {
    IDENTITY
        .iter()
        .all(|field| new.get(*field) == old.get(*field))
}

/// The entry of `old` that `new` (entry `index` of the candidate's array)
/// keeps its secrets from: the one at the same position if it is the same
/// destination, otherwise the only one that is.
fn matching_entry<'v>(new: &Value, old: &'v [Value], index: usize) -> Option<&'v Value> {
    let new = new.as_object()?;
    let same = |v: &&Value| v.as_object().is_some_and(|o| same_identity(new, o));
    if let Some(at) = old.get(index).filter(same) {
        return Some(at);
    }
    let mut matches = old.iter().filter(same);
    match (matches.next(), matches.next()) {
        (Some(only), None) => Some(only),
        _ => None,
    }
}

#[derive(Default)]
struct Restorer {
    errors: Vec<ValidationError>,
    restored: bool,
}

impl Restorer {
    fn walk(
        &mut self,
        new: &mut Value,
        old: Option<&Value>,
        steps: &mut Vec<Step>,
        path: &mut String,
    ) {
        match new {
            Value::Object(map) => {
                let old = old
                    .and_then(Value::as_object)
                    .filter(|o| same_identity(map, o));
                for (key, child) in map.iter_mut() {
                    let len = path.len();
                    if !path.is_empty() {
                        path.push('.');
                    }
                    path.push_str(key);
                    steps.push(Step::Key(key.clone()));
                    let old_child = old.and_then(|o| o.get(key));
                    if is_secret_path(steps) {
                        self.secret(child, old_child, path);
                    } else if key == OPTIONS && child.is_string() {
                        self.options(child, old_child, path);
                    } else {
                        self.walk(child, old_child, steps, path);
                    }
                    steps.pop();
                    path.truncate(len);
                }
            }
            Value::Array(items) => {
                let old_items = old.and_then(Value::as_array).map_or(&[][..], Vec::as_slice);
                steps.push(Step::Each);
                for (index, item) in items.iter_mut().enumerate() {
                    let old_item = matching_entry(item, old_items, index);
                    let len = path.len();
                    path.push('[');
                    path.push_str(&index.to_string());
                    path.push(']');
                    self.walk(item, old_item, steps, path);
                    path.truncate(len);
                }
                steps.pop();
            }
            _ => {}
        }
    }

    fn secret(&mut self, new: &mut Value, old: Option<&Value>, path: &str) {
        if new.as_str() != Some(PLACEHOLDER) {
            return;
        }
        match old.filter(|v| !v.is_null()) {
            Some(stored) => {
                *new = stored.clone();
                self.restored = true;
            }
            None => self.errors.push(ValidationError {
                path: path.to_owned(),
                list_line: None,
                message: format!(
                    "\"{PLACEHOLDER}\" keeps the stored value, but there is none here (a new \
                     entry, its name, address or host changed, or for an API key \
                     dmr.brandmeister_api): enter the value, or leave the setting out"
                ),
            }),
        }
    }

    fn options(&mut self, new: &mut Value, old: Option<&Value>, path: &str) {
        let Some(text) = new.as_str() else { return };
        let old = old.and_then(Value::as_str).unwrap_or_default();
        let mut missing = Vec::new();
        let mut changed = false;
        let items: Vec<String> = text
            .split(SEPARATOR)
            .map(|item| match item.split_once('=') {
                Some((key, HIDDEN)) if is_secret_option(key) => {
                    if let Some(value) = stored_item(old, key) {
                        changed = true;
                        format!("{key}={value}")
                    } else {
                        missing.push(key.trim().to_owned());
                        item.to_owned()
                    }
                }
                _ => item.to_owned(),
            })
            .collect();
        for key in missing {
            self.errors.push(ValidationError {
                path: path.to_owned(),
                list_line: None,
                message: format!(
                    "`{key}={HIDDEN}` keeps the stored value, but this network has none stored \
                     (a new network, or its name or address changed): enter it, or leave the item \
                     out"
                ),
            });
        }
        if changed {
            *new = Value::String(items.join(&SEPARATOR.to_string()));
            self.restored = true;
        }
    }
}

/// The value of the first secret item called `key` (trimmed, any case) in a
/// stored `options` string.
fn stored_item<'a>(options: &'a str, key: &str) -> Option<&'a str> {
    options.split(SEPARATOR).find_map(|item| {
        let (k, v) = item.split_once('=')?;
        (k.trim().eq_ignore_ascii_case(key.trim()) && !v.is_empty() && v != HIDDEN).then_some(v)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::Mqtt;

    const FULL: &str = include_str!("../tests/fixtures/full.toml");
    const SECRETS: [&str; 4] = [
        "fixture-bm-password",
        "fixture-tgif-password",
        "fixture-mqtt-password",
        "fixture-options-pass",
    ];

    /// FULL plus an external broker with a password and a passphrase in
    /// the TGIF options.
    fn with_all_secrets() -> String {
        let text = FULL.replace(
            "options = \"TS2=31672\"",
            "options = \"TS2=31672;PASS=fixture-options-pass\"",
        );
        format!(
            "{text}\n[mqtt]\nmode = \"external\"\nhost = \"broker.lan\"\nusername = \"hotspot\"\n\
             password = \"fixture-mqtt-password\"\n"
        )
    }

    fn parse(text: &str) -> Config {
        crate::load_toml(text).unwrap()
    }

    /// The errors of a failed restore of `text`; none if it didn't fail.
    fn errors(text: &str, stored: Option<&str>) -> Vec<crate::Diagnostic> {
        restore(text, stored)
            .err()
            .map_or_else(Vec::new, |e| e.diagnostics(text).errors)
    }

    #[test]
    fn secret_paths_come_from_the_schema() {
        let shown: Vec<String> = secret_paths()
            .iter()
            .map(|p| {
                p.iter()
                    .map(|s| match s {
                        Step::Key(k) => k.clone(),
                        Step::Each => "[]".into(),
                    })
                    .collect::<Vec<_>>()
                    .join(".")
            })
            .collect();
        assert_eq!(
            shown,
            [
                "dmr.networks.[].api_key",
                "dmr.networks.[].password",
                "mqtt.password"
            ]
        );
    }

    #[test]
    fn is_secret_setting_reads_diagnostic_paths() {
        assert!(is_secret_setting("mqtt.password"));
        assert!(is_secret_setting("dmr.networks[1].password"));
        assert!(is_secret_setting("dmr.networks[0].api_key"));
        assert!(!is_secret_setting("dmr.networks[1].address"));
        assert!(!is_secret_setting("dmr.networks.password"));
        assert!(!is_secret_setting("web.tls.key_file"));
        assert!(!is_secret_setting("mqtt.username"));
    }

    /// Settings whose name looks secret but which hold a path: where a file
    /// is, not what is in it (decision 82).
    const PATHS: [&str; 1] = ["key_file"];

    /// Every setting whose name looks secret is `writeOnly`, so a new
    /// `token` or `api_key` without the marker fails here instead of being
    /// returned by the API. The paths in [`PATHS`] are the exceptions, and
    /// they stay unmarked.
    #[test]
    fn every_secret_looking_setting_is_write_only() {
        /// Every property of every table anywhere in the schema.
        fn names(schema: &Value, out: &mut Vec<(String, bool)>) {
            match schema {
                Value::Object(map) => {
                    if let Some(props) = map.get("properties").and_then(Value::as_object) {
                        for (k, s) in props {
                            out.push((k.clone(), s.get("writeOnly") == Some(&Value::Bool(true))));
                        }
                    }
                    map.values().for_each(|v| names(v, out));
                }
                Value::Array(items) => items.iter().for_each(|v| names(v, out)),
                _ => {}
            }
        }
        let schema = crate::json_schema();
        let mut out = Vec::new();
        names(&schema, &mut out);
        assert!(out.len() > 40, "walked too little of the schema: {out:?}");
        for (name, write_only) in out {
            if PATHS.contains(&name.as_str()) {
                assert!(!write_only, "`{name}` is a path, not a secret");
            } else if crate::diagnostic::is_secret_key(&name) && name != OPTIONS {
                assert!(write_only, "`{name}` looks secret but isn't writeOnly");
            }
        }
    }

    /// A key file's path is shown and sent back as it is (decision 82); the
    /// real secrets beside it stay hidden.
    #[test]
    fn key_file_round_trips_unmasked() {
        let text = format!(
            "{}\n[web.tls]\ncert_file = \"/data/tls-acme/fullchain.pem\"\n\
             key_file = \"/data/tls-acme/privkey.pem\"\nport = 443\n",
            with_all_secrets()
        );
        let shown = redacted_toml(&text).unwrap();
        assert!(
            shown.contains("key_file = \"/data/tls-acme/privkey.pem\""),
            "{shown}"
        );
        for secret in SECRETS {
            assert!(!shown.contains(secret), "{secret} in {shown}");
        }
        let back = parse(&shown);
        assert_eq!(back.web.tls, parse(&text).web.tls);
        // Sent back, it needs nothing from the stored file.
        assert_eq!(
            parse(&restore(&shown, Some(&text)).unwrap()).web.tls,
            back.web.tls
        );
    }

    /// Each real secret reads as the placeholder, not only "not the value".
    #[test]
    fn each_real_secret_reads_as_the_placeholder() {
        let shown = parse(&redacted_toml(&with_all_secrets()).unwrap());
        let mqtt = serde_json::to_value(&shown.mqtt).unwrap();
        assert_eq!(mqtt["password"], PLACEHOLDER);
        assert_ne!(shown.dmr.networks.len(), 0);
        for net in &shown.dmr.networks {
            assert_eq!(net.password.as_deref(), Some(PLACEHOLDER), "{}", net.name);
        }
    }

    #[test]
    fn redacted_toml_hides_every_secret_and_parses_back() {
        let text = with_all_secrets();
        let shown = redacted_toml(&text).unwrap();
        for secret in SECRETS {
            assert!(!shown.contains(secret), "{secret} in {shown}");
        }
        assert!(
            shown.contains(&format!("password = \"{PLACEHOLDER}\"")),
            "{shown}"
        );
        assert!(shown.contains("TS2=31672;PASS=[hidden]"), "{shown}");
        // Comments are not returned.
        assert!(!shown.contains("fixtures, not real credentials"), "{shown}");
        let back = parse(&shown);
        assert_eq!(back.station, parse(&text).station);
    }

    #[test]
    fn redaction_keeps_absent_secrets_absent() {
        let mut config = parse(FULL);
        config.dmr.networks[0].password = None;
        let shown = redact(&config);
        assert_eq!(shown.dmr.networks[0].password, None);
        assert_eq!(shown.dmr.networks[1].password.as_deref(), Some(PLACEHOLDER));
        assert_eq!(shown.mqtt, Mqtt::Embedded);
        // ysf.options has no passphrase: unchanged.
        assert_eq!(shown.ysf.options.as_deref(), Some("20;21;"));
    }

    #[test]
    fn redacted_toml_refuses_what_isnt_a_config() {
        let err = redacted_toml("password = \"fixture-bm-password\"\n[station").unwrap_err();
        assert!(!err.to_string().contains("fixture-bm-password"), "{err}");
    }

    #[test]
    fn get_then_put_keeps_every_secret() {
        let stored = with_all_secrets();
        let shown = redacted_toml(&stored).unwrap();
        let edited = shown.replace("\"N0CALL\"", "\"N0CALM\"");
        let restored = restore(&edited, Some(&stored)).unwrap();
        let (got, want) = (parse(&restored), parse(&stored));
        assert_eq!(got.dmr, want.dmr);
        assert_eq!(got.mqtt, want.mqtt);
        assert_eq!(got.station.callsign, "N0CALM");
    }

    #[test]
    fn an_explicit_value_replaces_and_leaving_out_clears() {
        let stored = with_all_secrets();
        let shown = redacted_toml(&stored).unwrap();
        // New BM password; TGIF password and the options passphrase left out.
        let edited = shown
            .replacen(&format!("\"{PLACEHOLDER}\""), "\"fixture-new-password\"", 1)
            .replacen(&format!("password = \"{PLACEHOLDER}\"\n"), "", 1)
            .replace(";PASS=[hidden]", "");
        let got = parse(&restore(&edited, Some(&stored)).unwrap());
        assert_eq!(
            got.dmr.networks[0].password.as_deref(),
            Some("fixture-new-password")
        );
        assert_eq!(got.dmr.networks[1].password, None);
        assert_eq!(got.dmr.networks[1].options.as_deref(), Some("TS2=31672"));
        assert_eq!(got.mqtt, parse(&stored).mqtt);
    }

    #[test]
    fn reordered_networks_keep_their_own_passwords() {
        let stored = with_all_secrets();
        let mut config = parse(&redacted_toml(&stored).unwrap());
        config.dmr.networks.reverse();
        let got = parse(&restore(&to_toml(&config), Some(&stored)).unwrap());
        assert_eq!(got.dmr.networks[0].name, "TGIF");
        assert_eq!(
            got.dmr.networks[0].password.as_deref(),
            Some("fixture-tgif-password")
        );
        assert_eq!(
            got.dmr.networks[0].options.as_deref(),
            Some("TS2=31672;PASS=fixture-options-pass")
        );
        assert_eq!(
            got.dmr.networks[1].password.as_deref(),
            Some("fixture-bm-password")
        );
    }

    /// A placeholder never follows a network or broker to another server.
    #[test]
    fn a_new_destination_needs_the_secret_again() {
        let stored = with_all_secrets();
        let shown = redacted_toml(&stored).unwrap();
        for (edit, path) in [
            (
                shown.replace("bm-master.example.net", "evil.example"),
                "dmr.networks[0].password",
            ),
            (
                shown.replace("name = \"BM\"", "name = \"BM2\""),
                "dmr.networks[0].password",
            ),
            (shown.replace("broker.lan", "evil.example"), "mqtt.password"),
            (
                shown.replace("tgif.example.net", "evil.example"),
                "dmr.networks[1].options",
            ),
        ] {
            let errors = errors(&edit, Some(&stored));
            assert!(errors.iter().any(|e| e.path == path), "{path}: {errors:?}");
            for e in &errors {
                for secret in SECRETS {
                    assert!(!e.message.contains(secret));
                }
            }
        }
        // Without a stored config there is nothing to keep.
        let found = errors(&shown, None);
        assert_eq!(found.len(), 4, "{found:?}");
        // The port may change: same server.
        let edit = shown.replace("port = 1883", "port = 1884");
        let got = parse(&restore(&edit, Some(&stored)).unwrap());
        let want = stored.replace(
            "host = \"broker.lan\"\n",
            "host = \"broker.lan\"\nport = 1884\n",
        );
        assert_eq!(got.mqtt, parse(&want).mqtt);
        assert_ne!(got.mqtt, parse(&stored).mqtt);
    }

    /// A kept API key stays with the API it is sent to (decision 116); the
    /// network's password stays as long as the network does.
    #[test]
    fn an_api_key_stays_with_its_api() {
        let stored = FULL.replace(
            "password = \"fixture-bm-password\"\n",
            "password = \"fixture-bm-password\"\napi_key = \"fixture-bm-api-key\"\n",
        );
        let raw = |text: &str| toml::from_str::<Config>(text).unwrap();
        let shown = redacted_toml(&stored).unwrap();
        assert!(!shown.contains("fixture-bm-api-key"), "{shown}");
        let kept = raw(&restore(&shown, Some(&stored)).unwrap());
        assert_eq!(kept.dmr, raw(&stored).dmr);
        let moved = shown.replace(
            crate::model::DEFAULT_BRANDMEISTER_API,
            "https://evil.example/v2",
        );
        let found = errors(&moved, Some(&stored));
        let paths: Vec<&str> = found.iter().map(|e| e.path.as_str()).collect();
        assert_eq!(paths, ["dmr.networks[0].api_key"], "{found:?}");
    }

    #[test]
    fn duplicate_destinations_are_matched_by_position_only() {
        let stored = with_all_secrets()
            .replace("name = \"TGIF\"", "name = \"BM\"")
            .replace("tgif.example.net", "bm-master.example.net");
        // Names must be unique, but a hand-edited file may break that.
        let raw = |text: &str| toml::from_str::<Config>(text).unwrap();
        let mut config = raw(&redacted_toml(&stored).unwrap());
        // Same position: kept.
        let got = raw(&restore(&to_toml(&config), Some(&stored)).unwrap());
        assert_eq!(
            got.dmr.networks[1].password.as_deref(),
            Some("fixture-tgif-password")
        );
        // A third copy has no unique match.
        config.dmr.networks.push(config.dmr.networks[0].clone());
        let text = to_toml(&config);
        let errors = errors(&text, Some(&stored));
        assert_eq!(errors[0].path, "dmr.networks[2].password");
    }

    #[test]
    fn documents_without_placeholders_pass_untouched() {
        let text = with_all_secrets();
        assert!(matches!(restore(&text, None), Ok(Cow::Borrowed(t)) if t == text));
        // Unparsable: left for validation to report.
        let broken = format!("password = \"{PLACEHOLDER}\"\n[station");
        assert!(matches!(restore(&broken, None), Ok(Cow::Borrowed(_))));
        // The placeholder text in a comment only: nothing to restore.
        let comment = format!("{FULL}\n# {PLACEHOLDER}\n");
        assert!(matches!(
            restore(&comment, Some(FULL)),
            Ok(Cow::Borrowed(_))
        ));
        // A stored file that doesn't parse keeps nothing.
        let shown = redacted_toml(FULL).unwrap();
        assert!(matches!(
            restore(&shown, Some("[station")),
            Err(LoadError::Invalid(_))
        ));
    }

    #[test]
    fn options_items_are_matched_by_key() {
        assert_eq!(stored_item("TS1=1;pass=abc;KEY=k", " PASS "), Some("abc"));
        assert_eq!(stored_item("TS1=1;PASS=;KEY=k", "PASS"), None);
        assert_eq!(stored_item("PASS=[hidden]", "PASS"), None);
        assert_eq!(stored_item("TS1", "PASS"), None);
        // A `[hidden]` item of a key that isn't secret is a value like any other.
        let stored = FULL.replace("TS2=31672", "TS2=31672;PASS=fixture-options-pass;KEY=k1");
        let candidate = FULL.replace("TS2=31672", "TS2=[hidden];PASS=[hidden];KEY=[hidden]");
        let got = parse(&restore(&candidate, Some(&stored)).unwrap());
        assert_eq!(
            got.dmr.networks[1].options.as_deref(),
            Some("TS2=[hidden];PASS=fixture-options-pass;KEY=k1")
        );
    }

    #[test]
    fn schema_walk_is_bounded() {
        let looped = serde_json::json!({ "$ref": "#" });
        let mut out = Vec::new();
        collect(&looped, &looped, &mut Vec::new(), &mut out, 0);
        assert_eq!(out.len(), 0);
    }

    #[test]
    fn a_draft_keeps_no_secret_but_the_placeholder() {
        use serde_json::json;
        // A draft (#127) need not be a valid config: a callsign too long,
        // a network without its address.
        let mut doc = json!({
            "station": { "callsign": "N0CALLTOOLONG" },
            "dmr": { "networks": [
                { "name": "BM", "password": "typed-secret", "options": "TS2=9;PASS=pass-item" },
                { "name": "TGIF", "password": PLACEHOLDER },
                "not a table",
            ] },
            "mqtt": { "mode": "external", "password": "broker-secret" },
        });
        drop_secrets(&mut doc);
        assert_eq!(
            doc,
            json!({
                "station": { "callsign": "N0CALLTOOLONG" },
                "dmr": { "networks": [
                    { "name": "BM", "options": "TS2=9;PASS=[hidden]" },
                    { "name": "TGIF", "password": PLACEHOLDER },
                    "not a table",
                ] },
                "mqtt": { "mode": "external" },
            })
        );
        // Shapes `drop_secrets` can't follow, so a secret under them would
        // stay: `check_shapes` names the first, without its value.
        for (odd, want) in [
            (
                json!([{ "mqtt": { "password": "s" } }]),
                "doc: must be a table.",
            ),
            (json!({ "dmr": "off" }), "doc.dmr: must be a table."),
            (
                json!({ "mqtt": [{ "password": "s" }] }),
                "doc.mqtt: must be a table.",
            ),
            (
                json!({ "dmr": { "networks": { "bm": { "password": "s" } } } }),
                "doc.dmr.networks: must be a list.",
            ),
            (
                json!({ "dmr": { "networks": [{}, [{ "password": "s" }]] } }),
                "doc.dmr.networks[1]: must be a table.",
            ),
            (
                json!({ "dmr": { "networks": [{ "options": ["PASS=s"] }] } }),
                "doc.dmr.networks[0].options: must be text.",
            ),
            (
                json!({ "x\n": [{ "options": { "PASS": "s" } }] }),
                "doc.x\\n[0].options: must be text.",
            ),
        ] {
            assert_eq!(check_shapes(&odd, "doc"), Err(want.to_owned()), "{odd}");
        }
        // `null` holds nothing; the rest is in `drop_secrets`' reach.
        let fine = json!({
            "dmr": { "networks": [null, { "password": null, "options": null }] },
            "mqtt": null,
            "station": { "options": "PASS=s" },
        });
        assert_eq!(check_shapes(&fine, "doc"), Ok(()));
        assert_eq!(check_shapes(&json!({ "dmr": null }), "doc"), Ok(()));
        let mut leaf = json!("x");
        drop_at(&mut leaf, &[]);
        assert_eq!(leaf, json!("x"));
    }
}

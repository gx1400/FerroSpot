//! Config mistakes as a ham can act on them: 1-based line and column, a
//! short excerpt of the line with secret values masked, what kind of mistake
//! it is and one sentence on how to fix it (NFR-11).
//!
//! The API and the config editor (#40) use [`LoadError::diagnostics`]. Nothing
//! here quotes a value from the source except through [`excerpt`], which
//! hides the value of any key that looks secret (`password`, `token`, ...),
//! including values that continue over several lines, and the passphrase
//! items inside a network's `options` string (`PASS=`, see
//! [`crate::options`]).

use std::fmt::{self, Write as _};
use std::ops::Range;

use serde::Serialize;
use toml::de::{DeTable, DeValue};

use crate::LoadError;
use crate::validate::ValidationError;

/// Most diagnostics [`LoadError::diagnostics`] returns; the rest are only
/// counted. Bounds the work for a file with thousands of mistakes.
pub const MAX_DIAGNOSTICS: usize = 20;
/// Longest excerpt, in characters, before it is cut with "…".
const MAX_EXCERPT_CHARS: usize = 120;
/// What a masked value is replaced with.
pub const HIDDEN: &str = "[hidden]";
/// Key names whose values are never shown (matched anywhere in the key, any
/// case). Over-matching only hides a little more of an excerpt. Common
/// misspellings and short forms are here too (`pasword`, `passwrd`, `pw`);
/// any other unknown key's value is hidden as well (see [`Source::excerpt`]).
const SECRET_WORDS: [&str; 13] = [
    "password",
    "passwd",
    "passw",
    "pasw",
    "pw",
    "passcode",
    "passphrase",
    "secret",
    "token",
    "key",
    "auth",
    "credential",
    "psk",
];

/// A position in the source, both 1-based. The column counts characters, not
/// bytes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Location {
    pub line: usize,
    pub column: usize,
}

/// What kind of mistake a diagnostic reports, for editors that want to treat
/// some differently. Serialised in `snake_case`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    /// Any other TOML syntax mistake.
    Syntax,
    /// A text value without quotes (`callsign = N0CALL`).
    UnquotedString,
    /// A key without `=` (`callsign "N0CALL"`).
    MissingEquals,
    /// A string without its closing quote.
    UnterminatedString,
    /// A table header without its closing `]`.
    UnclosedTable,
    /// The same key twice in one table.
    DuplicateKey,
    /// The same `[table]` twice.
    DuplicateTable,
    /// A key FerroSpot doesn't know.
    UnknownKey,
    /// A `[table]` FerroSpot doesn't know.
    UnknownTable,
    /// A value of the wrong type (`dmr_id = "1234567"`).
    WrongType,
    /// A number outside the allowed range.
    OutOfRange,
    /// A value that isn't one of the allowed choices.
    InvalidChoice,
    /// A required key is missing.
    MissingKey,
    /// A value that parses but breaks a rule (validation).
    InvalidValue,
    /// A value that must be unique isn't.
    DuplicateValue,
}

/// One mistake in a config document. `path` and `message` are the fields
/// [`ValidationError`] always had; the rest are optional additions.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Diagnostic {
    /// Dotted path of the setting (`station.callsign`), empty if unknown.
    pub path: String,
    /// What is wrong, without the offending value.
    pub message: String,
    pub kind: Kind,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub column: Option<usize>,
    /// The offending line, secret values masked, at most 120 characters.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub excerpt: Option<String>,
    /// One sentence on how to fix it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hint: Option<String>,
    /// A mistake in a list of your own (`hostfiles.own.<list>`, #740): the
    /// line of the list and the kind, as [`ValidationError::list_line`].
    #[serde(skip_serializing_if = "Option::is_none")]
    pub list_line: Option<crate::own_hosts::LineDetail>,
}

impl Diagnostic {
    /// The same diagnostic without the excerpt, for responses that must not
    /// quote the file at all (`GET /api/v1/config/status`).
    #[must_use]
    pub fn without_excerpt(self) -> Self {
        Self {
            excerpt: None,
            ..self
        }
    }
}

/// A TOML syntax or type error, with its location already resolved and its
/// message stripped of any value from the source. Boxed to keep `Result`s
/// small.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParseError(Box<Parsed>);

#[derive(Debug, Clone, PartialEq, Eq)]
struct Parsed {
    message: String,
    span: Option<Range<usize>>,
    location: Option<Location>,
    kind: Kind,
    hint: Option<String>,
    path: String,
}

impl ParseError {
    /// Resolve `err` against the `source` it came from.
    #[must_use]
    pub fn new(err: &toml::de::Error, source: &str) -> Self {
        let raw = err.message();
        let span = err.span();
        let src = Source::new(source);
        let location = span.as_ref().map(|s| src.location(s.start));
        let line = location.and_then(|l| src.line(l.line)).unwrap_or("");
        let token = span
            .as_ref()
            .and_then(|s| source.get(s.clone()))
            .unwrap_or("");
        let (kind, hint) = classify(raw, line, token);
        let message = if kind == Kind::UnquotedString {
            "text values must be in double quotes".to_owned()
        } else {
            plain_types(&crate::without_value(raw))
        };
        let path = span
            .as_ref()
            .and_then(|s| path_at(source, s.start))
            .unwrap_or_default();
        Self(Box::new(Parsed {
            message,
            span,
            location,
            kind,
            hint,
            path,
        }))
    }

    /// What is wrong, never quoting a value from the source.
    #[must_use]
    pub fn message(&self) -> &str {
        &self.0.message
    }

    /// Byte range of the mistake in the source.
    #[must_use]
    pub fn span(&self) -> Option<Range<usize>> {
        self.0.span.clone()
    }

    /// 1-based line and column of the mistake.
    #[must_use]
    pub fn location(&self) -> Option<Location> {
        self.0.location
    }

    #[must_use]
    pub fn kind(&self) -> Kind {
        self.0.kind
    }

    /// One sentence on how to fix it.
    #[must_use]
    pub fn hint(&self) -> Option<&str> {
        self.0.hint.as_deref()
    }

    fn diagnostic(&self, src: &Source<'_>) -> Diagnostic {
        let p = &self.0;
        Diagnostic {
            path: p.path.clone(),
            message: p.message.clone(),
            kind: p.kind,
            line: p.location.map(|l| l.line),
            column: p.location.map(|l| l.column),
            excerpt: p.location.and_then(|l| {
                let hide = if matches!(p.kind, Kind::UnknownKey | Kind::UnknownTable) {
                    Hide::Value
                } else {
                    Hide::Syntax
                };
                src.excerpt(l.line, hide)
            }),
            hint: p.hint.clone(),
            list_line: None,
        }
    }
}

/// Without the source (only the error), the location stays unknown.
impl From<toml::de::Error> for ParseError {
    fn from(err: toml::de::Error) -> Self {
        let (kind, hint) = classify(err.message(), "", "");
        Self(Box::new(Parsed {
            message: plain_types(&crate::without_value(err.message())),
            span: err.span(),
            location: None,
            kind,
            hint,
            path: String::new(),
        }))
    }
}

impl fmt::Display for ParseError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let p = &self.0;
        match (p.location, &p.span) {
            (Some(l), _) => write!(f, "line {}, column {}: {}", l.line, l.column, p.message),
            (None, Some(s)) => write!(f, "{} (at bytes {}..{})", p.message, s.start, s.end),
            (None, None) => f.write_str(&p.message),
        }
    }
}

impl std::error::Error for ParseError {}

/// The first [`MAX_DIAGNOSTICS`] mistakes, and how many more there are.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Diagnostics {
    pub errors: Vec<Diagnostic>,
    /// Mistakes left out of `errors`.
    pub more: usize,
}

impl LoadError {
    /// The mistakes in `source` (the text this error came from), located and
    /// with a hint where there is one: at most [`MAX_DIAGNOSTICS`], the rest
    /// counted in `more`. Linear in the size of `source`: the line index and
    /// the secret-value table are built once and shared.
    #[must_use]
    pub fn diagnostics(&self, source: &str) -> Diagnostics {
        let src = Source::new(source);
        match self {
            Self::Parse(err) => Diagnostics {
                errors: vec![err.diagnostic(&src)],
                more: 0,
            },
            Self::Invalid(errors) => {
                let doc = DeTable::parse(source).ok();
                let doc = doc.as_ref().map(toml::Spanned::get_ref);
                Diagnostics {
                    errors: errors
                        .iter()
                        .take(MAX_DIAGNOSTICS)
                        .map(|e| validation_diagnostic(e, &src, doc))
                        .collect(),
                    more: errors.len().saturating_sub(MAX_DIAGNOSTICS),
                }
            }
        }
    }
}

/// A source text with its line starts, and (computed on first use) which
/// lines carry on a secret value, so each diagnostic costs only its own line.
struct Source<'a> {
    text: &'a str,
    line_starts: Vec<usize>,
    secret: std::cell::OnceCell<Vec<bool>>,
}

impl<'a> Source<'a> {
    fn new(text: &'a str) -> Self {
        let line_starts = std::iter::once(0)
            .chain(text.match_indices('\n').map(|(i, _)| i + 1))
            .collect();
        Self {
            text,
            line_starts,
            secret: std::cell::OnceCell::new(),
        }
    }

    fn location(&self, offset: usize) -> Location {
        let mut offset = offset.min(self.text.len());
        while !self.text.is_char_boundary(offset) {
            offset -= 1;
        }
        // The last line start at or before `offset`; there is always line 1.
        let index = self.line_starts.partition_point(|&s| s <= offset).max(1) - 1;
        let start = self.line_starts.get(index).copied().unwrap_or(0);
        Location {
            line: index + 1,
            column: self.text[start..offset].chars().count() + 1,
        }
    }

    /// Line `line` (1-based) without its line ending.
    fn line(&self, line: usize) -> Option<&'a str> {
        let index = line.checked_sub(1)?;
        let start = *self.line_starts.get(index)?;
        let end = self
            .line_starts
            .get(index + 1)
            .map_or(self.text.len(), |next| next - 1);
        Some(self.text[start..end].trim_end_matches('\r'))
    }

    fn excerpt(&self, line: usize, hide: Hide) -> Option<String> {
        let raw = self.line(line)?;
        let continues_secret = self
            .secret
            .get_or_init(|| secret_continuation_lines(self.text))
            .get(line - 1)
            .copied()
            .unwrap_or(false);
        render_excerpt(raw, continues_secret, hide)
    }
}

fn validation_diagnostic(
    err: &ValidationError,
    src: &Source<'_>,
    doc: Option<&DeTable<'_>>,
) -> Diagnostic {
    let location = doc
        .and_then(|d| span_of_path(d, &err.path))
        .map(|offset| src.location(offset));
    let (kind, hint) = validation_hint(err);
    Diagnostic {
        path: err.path.clone(),
        message: err.message.clone(),
        kind,
        line: location.map(|l| l.line),
        column: location.map(|l| l.column),
        excerpt: location.and_then(|l| src.excerpt(l.line, Hide::Secrets)),
        hint: Some(hint),
        list_line: err.list_line.clone(),
    }
}

fn validation_hint(err: &ValidationError) -> (Kind, String) {
    let last = err.path.rsplit('.').next().unwrap_or("");
    let leaf = last.split('[').next().unwrap_or("");
    // A path ending in an index, such as `tg_rewrite[1]`, names one entry of a
    // list: say which, counting from 1 as people do.
    let entry = last
        .rsplit_once('[')
        .and_then(|(_, i)| i.strip_suffix(']')?.parse::<usize>().ok());
    let subject = match entry {
        Some(i) => format!("entry {} of `{leaf}`", i + 1),
        None => format!("`{leaf}`"),
    };
    let message = err.message.as_str();
    if let Some(hint) = https_hint(leaf, message) {
        return (Kind::InvalidValue, hint.to_owned());
    }
    // The message already says where the password comes from (#457).
    if leaf == "password" && message.ends_with(crate::validate::PASSWORD_NEEDED_END) {
        return (
            Kind::MissingKey,
            "Set `password` for this network, or turn the network off with `enabled = false`."
                .to_owned(),
        );
    }
    if err.path.is_empty() {
        let hint = if message == "enable at least one mode" {
            "Set `enabled = true` under [dmr] or [ysf].".to_owned()
        } else {
            format!("Change the config: it {message}.")
        };
        return (Kind::InvalidValue, hint);
    }
    let kind = if message.starts_with("must be between")
        || message == "must be greater than zero"
        || message == "range must be at least 1"
        || message.contains("past the largest DMR ID")
    {
        Kind::OutOfRange
    } else if message == "must be unique" {
        Kind::DuplicateValue
    } else {
        Kind::InvalidValue
    };
    // Most messages say what the setting "must be"; the rest (DMR rewrite
    // rules) name the part of the entry that is wrong.
    let hint = if message.starts_with("must ") || message.starts_with("needs ") {
        format!("Change {subject}: it {message}.")
    } else {
        format!("Change {subject}: {message}.")
    };
    (kind, hint)
}

/// Hints for the HTTPS settings whose fix isn't just "change the value".
fn https_hint(leaf: &str, message: &str) -> Option<&'static str> {
    match leaf {
        "cert_file" | "key_file" if message.contains("path inside the container") => Some(
            "Mount the folder with your certificate into the container (for example \
             `./certs:/certs:ro`) and enter the full path as the container sees it, such \
             as `/certs/fullchain.pem`.",
        ),
        _ => None,
    }
}

/// 1-based line and character column of byte `offset` (clamped to `source`).
#[must_use]
pub fn location_of(source: &str, offset: usize) -> Location {
    Source::new(source).location(offset)
}

/// The 1-based `line` of `source` for showing next to a mistake: values of
/// secret-looking keys replaced by `[hidden]` (also on the lines of a
/// multi-line value), control characters replaced, at most 120 characters.
/// `None` for an empty or missing line.
#[must_use]
pub fn excerpt(source: &str, line: usize) -> Option<String> {
    Source::new(source).excerpt(line, Hide::Secrets)
}

/// What an excerpt hides besides the values of secret-looking keys.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Hide {
    /// Nothing else (the line parsed).
    Secrets,
    /// Everything after the first `=`, whatever the key is called: for
    /// unknown keys, which are often misspelled secret names.
    Value,
    /// For a syntax error, where nothing on the line can be trusted: show
    /// the key (text up to the first `=`, or the first bare token if there
    /// is no `=`) only when every part of it is a setting or table name
    /// FerroSpot knows, and hide the rest. Anything else (`pasword "x"`,
    /// `<secret>=`) is hidden whole.
    Syntax,
}

fn render_excerpt(raw: &str, continues_secret: bool, hide: Hide) -> Option<String> {
    let indent = raw.len() - raw.trim_start().len();
    let masked = if continues_secret {
        format!("{}{HIDDEN}", &raw[..indent])
    } else if hide == Hide::Syntax {
        syntax_excerpt(raw, indent)
    } else if let Some(eq) = raw.find('=').filter(|_| hide == Hide::Value) {
        format!("{} {HIDDEN}", &raw[..=eq])
    } else {
        // Passphrases inside an `options` string (`PASS=`), then any
        // secret-looking key.
        mask_line(&crate::options::mask_toml_line(raw))
    };
    let clean: String = masked
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    let clean = clean.trim_end();
    if clean.trim().is_empty() {
        return None;
    }
    if clean.chars().count() > MAX_EXCERPT_CHARS {
        let cut: String = clean.chars().take(MAX_EXCERPT_CHARS - 1).collect();
        Some(format!("{cut}…"))
    } else {
        Some(clean.to_owned())
    }
}

/// See [`Hide::Syntax`].
fn syntax_excerpt(raw: &str, indent: usize) -> String {
    let body = &raw[indent..];
    let (key, shown_end) = if let Some(eq) = body.find('=') {
        (&body[..eq], indent + eq + 1)
    } else {
        let end = body
            .find(|c: char| {
                !(c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.' | '[' | ']'))
            })
            .unwrap_or(body.len());
        (&body[..end], indent + end)
    };
    if !is_known_key(key) {
        return format!("{}{HIDDEN}", &raw[..indent]);
    }
    if raw[shown_end..].trim().is_empty() {
        raw.to_owned()
    } else {
        format!("{} {HIDDEN}", &raw[..shown_end])
    }
}

/// Whether every dotted part of `key` (brackets of a table header and
/// quotes around a part allowed) is a setting or table name in the schema.
fn is_known_key(key: &str) -> bool {
    let key = key.trim().trim_start_matches('[').trim_end_matches(']');
    !key.is_empty()
        && key.split('.').all(|part| {
            let part = part.trim();
            let part = part
                .strip_prefix('"')
                .and_then(|p| p.strip_suffix('"'))
                .unwrap_or(part);
            known_names().contains(part)
        })
}

/// Every property name in the config's JSON Schema, computed once.
fn known_names() -> &'static std::collections::HashSet<String> {
    static NAMES: std::sync::OnceLock<std::collections::HashSet<String>> =
        std::sync::OnceLock::new();
    NAMES.get_or_init(|| {
        fn walk(v: &serde_json::Value, out: &mut std::collections::HashSet<String>) {
            match v {
                serde_json::Value::Object(map) => {
                    if let Some(serde_json::Value::Object(props)) = map.get("properties") {
                        out.extend(props.keys().cloned());
                    }
                    map.values().for_each(|v| walk(v, out));
                }
                serde_json::Value::Array(items) => items.iter().for_each(|v| walk(v, out)),
                _ => {}
            }
        }
        let mut out = std::collections::HashSet::new();
        walk(&crate::json_schema(), &mut out);
        out
    })
}

/// Whether a key's value is never shown: here, and in [`crate::diff`].
pub(crate) fn is_secret_key(key: &str) -> bool {
    let key = key.to_ascii_lowercase();
    // The `[auth]` section (decision 53) holds settings, not a secret; the
    // secrets that may go in it (an OIDC client secret) have names of their
    // own that give them away.
    if key == "auth" {
        return false;
    }
    SECRET_WORDS.iter().any(|w| key.contains(w))
}

/// Hide everything after the first secret-looking key on the line (and its
/// `=`, if any).
fn mask_line(line: &str) -> String {
    let lower = line.to_ascii_lowercase();
    let Some(start) = SECRET_WORDS.iter().filter_map(|w| lower.find(w)).min() else {
        return line.to_owned();
    };
    let is_key_char = |c: char| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.' | '"');
    let key_end = line[start..]
        .find(|c: char| !is_key_char(c))
        .map_or(line.len(), |i| start + i);
    let rest = &line[key_end..];
    let kept = match rest.trim_start().strip_prefix('=') {
        Some(after) => &line[..line.len() - after.len()],
        None => &line[..key_end],
    };
    format!("{} {HIDDEN}", kept.trim_end())
}

/// For each line, whether it carries on a secret value begun on an earlier
/// line (a multi-line string, array or inline table after `password =`).
fn secret_continuation_lines(source: &str) -> Vec<bool> {
    #[derive(Clone, Copy, PartialEq)]
    enum Str {
        None,
        Basic,
        Literal,
        MlBasic,
        MlLiteral,
    }
    let mut out = Vec::new();
    let mut state = Str::None;
    let mut depth = 0usize;
    let mut seen_eq = false;
    let mut secret = false;
    let mut key = String::new();
    for line in source.split('\n') {
        out.push(secret && (depth > 0 || matches!(state, Str::MlBasic | Str::MlLiteral)));
        let mut chars = line.char_indices().peekable();
        while let Some((i, c)) = chars.next() {
            let rest = &line[i..];
            match state {
                Str::Basic | Str::MlBasic if c == '\\' => {
                    chars.next();
                }
                Str::Basic if c == '"' => state = Str::None,
                Str::Literal if c == '\'' => state = Str::None,
                Str::MlBasic if rest.starts_with("\"\"\"") => {
                    state = Str::None;
                    chars.next();
                    chars.next();
                }
                Str::MlLiteral if rest.starts_with("'''") => {
                    state = Str::None;
                    chars.next();
                    chars.next();
                }
                Str::None => match c {
                    '#' => break,
                    '"' | '\'' if !seen_eq && depth == 0 => key.push(c),
                    '"' | '\'' => {
                        let triple = if c == '"' { "\"\"\"" } else { "'''" };
                        if rest.starts_with(triple) {
                            state = if c == '"' {
                                Str::MlBasic
                            } else {
                                Str::MlLiteral
                            };
                            chars.next();
                            chars.next();
                        } else {
                            state = if c == '"' { Str::Basic } else { Str::Literal };
                        }
                    }
                    '[' | '{' if seen_eq || depth > 0 => depth += 1,
                    ']' | '}' if depth > 0 => depth -= 1,
                    '=' if depth == 0 && !seen_eq => {
                        seen_eq = true;
                        secret = is_secret_key(&key);
                    }
                    _ if !seen_eq && depth == 0 => key.push(c),
                    _ => {}
                },
                _ => {}
            }
        }
        // A single-line string never runs past the end of its line.
        if matches!(state, Str::Basic | Str::Literal) {
            state = Str::None;
        }
        if state == Str::None && depth == 0 {
            seen_eq = false;
            secret = false;
            key.clear();
        }
    }
    out
}

/// The dotted path of the innermost key at byte `offset`, if the document
/// parses as TOML.
fn path_at(source: &str, offset: usize) -> Option<String> {
    let doc = DeTable::parse(source).ok()?;
    let mut path = String::new();
    find_in_table(doc.get_ref(), offset, &mut path).then_some(path)
}

/// Append to `path` the key in `table` (or below it) that covers `offset`.
/// A table's own span may be just its header, so look inside every table.
fn find_in_table(table: &DeTable<'_>, offset: usize, path: &mut String) -> bool {
    for (k, v) in table {
        let len = path.len();
        if !path.is_empty() {
            path.push('.');
        }
        path.push_str(k.get_ref());
        if k.span().contains(&offset) || find_in_value(v, offset, path) {
            return true;
        }
        path.truncate(len);
    }
    false
}

fn find_in_value(value: &toml::Spanned<DeValue<'_>>, offset: usize, path: &mut String) -> bool {
    match value.get_ref() {
        DeValue::Table(t) => find_in_table(t, offset, path) || value.span().contains(&offset),
        DeValue::Array(items) => {
            for (i, item) in items.iter().enumerate() {
                let len = path.len();
                let _ = write!(path, "[{i}]");
                if find_in_value(item, offset, path) {
                    return true;
                }
                path.truncate(len);
            }
            value.span().contains(&offset)
        }
        _ => value.span().contains(&offset),
    }
}

/// Byte offset of the value at a validation path (`dmr.networks[0].name`),
/// or of its nearest ancestor that is in the document.
fn span_of_path(doc: &DeTable<'_>, path: &str) -> Option<usize> {
    let mut table = doc;
    let mut found = None;
    for segment in path.split('.').filter(|s| !s.is_empty()) {
        let (name, indexes) = segment.split_once('[').unwrap_or((segment, ""));
        let Some((key, mut value)) = table.get_key_value(name) else {
            return found;
        };
        // Tables and arrays: point at the key or header, where the user looks
        // for them; anything else at its value.
        found = Some(
            if matches!(value.get_ref(), DeValue::Table(_) | DeValue::Array(_)) {
                key.span().start
            } else {
                value.span().start
            },
        );
        for index in indexes.split('[').filter(|s| !s.is_empty()) {
            let i: usize = index.trim_end_matches(']').parse().ok()?;
            let DeValue::Array(items) = value.get_ref() else {
                return found;
            };
            let Some(item) = items.get(i) else {
                return found;
            };
            value = item;
            found = Some(item.span().start);
        }
        match value.get_ref() {
            DeValue::Table(t) => table = t,
            _ => return found,
        }
    }
    found
}

/// Name the mistake and say how to fix it, from toml's or serde's message
/// (`raw`, which may quote a value: never copied into the hint), the source
/// line and the text at the error's span.
fn classify(raw: &str, line: &str, token: &str) -> (Kind, Option<String>) {
    let header = line.trim_start().starts_with('[');
    if let Some(rest) = raw.strip_prefix("unknown field `") {
        return unknown_field(rest, header);
    }
    if let Some(field) = raw.strip_prefix("missing field `") {
        return missing_field(field, token);
    }
    if raw.starts_with("duplicate key") {
        return duplicate(token, header);
    }
    if raw.starts_with("unknown variant") {
        let allowed = backticked_after(raw, "expected");
        let hint = if allowed.is_empty() {
            "Use one of the allowed values.".to_owned()
        } else {
            format!(
                "Use one of the allowed values: {}.",
                allowed
                    .iter()
                    .map(|v| format!("\"{v}\""))
                    .collect::<Vec<_>>()
                    .join(" or ")
            )
        };
        return (Kind::InvalidChoice, Some(hint));
    }
    if raw.starts_with("invalid type:") || raw.starts_with("invalid value:") {
        return classify_type(raw);
    }
    if raw.contains("expected `=`") {
        return (
            Kind::MissingEquals,
            Some("Add `=` between the key and its value, for example `dmr_id = 1234567`.".into()),
        );
    }
    if raw.starts_with("unclosed table") || raw.starts_with("unclosed array of tables") {
        return (
            Kind::UnclosedTable,
            Some("Add the closing `]` to the table name, for example `[rf]`.".into()),
        );
    }
    if raw.starts_with("invalid multi-line") {
        let close = if raw.contains("literal") {
            "'''"
        } else {
            "\"\"\""
        };
        return (
            Kind::UnterminatedString,
            Some(format!(
                "Add the closing `{close}` to end the multi-line text."
            )),
        );
    }
    if raw.starts_with("invalid basic string") || raw.starts_with("invalid literal string") {
        let quote = if raw.contains("literal") { '\'' } else { '"' };
        return (
            Kind::UnterminatedString,
            Some(format!(
                "Add the closing `{quote}` at the end of the text, on the same line."
            )),
        );
    }
    if raw.contains("must be quoted") || is_unquoted_value(line) {
        return (
            Kind::UnquotedString,
            Some("Add double quotes around the text, for example `callsign = \"N0CALL\"`.".into()),
        );
    }
    (
        Kind::Syntax,
        Some(
            "Check this line: each setting is written as `key = value`, with text in double quotes."
                .into(),
        ),
    )
}

fn unknown_field(rest: &str, header: bool) -> (Kind, Option<String>) {
    let expected = backticked_after(rest, "expected");
    let suggestion = rest
        .split('`')
        .next()
        .and_then(|typed| closest(typed, &expected));
    let (kind, what) = if header {
        (Kind::UnknownTable, "table")
    } else {
        (Kind::UnknownKey, "setting")
    };
    let hint = match suggestion {
        Some(name) if header => format!("Check the spelling: did you mean [{name}]?"),
        Some(name) => format!("Check the spelling: did you mean `{name}`?"),
        None if expected.is_empty() => format!("Remove this {what} or check its spelling."),
        None => format!(
            "Remove this {what} or check its spelling. Allowed here: {}.",
            expected.join(", ")
        ),
    };
    (kind, Some(hint))
}

fn missing_field(field: &str, token: &str) -> (Kind, Option<String>) {
    let field = field.split('`').next().unwrap_or("");
    let table = token
        .trim()
        .strip_prefix('[')
        .map(|t| t.trim_matches(['[', ']']))
        .filter(|t| is_bare_key(t));
    let hint = match table {
        Some(t) => format!("Add the `{field}` setting under [{t}]."),
        None => format!("Add the missing `{field}` setting."),
    };
    (Kind::MissingKey, Some(hint))
}

fn duplicate(token: &str, header: bool) -> (Kind, Option<String>) {
    let name = token.trim().trim_matches('"');
    let name = if is_bare_key(name) { name } else { "" };
    if header {
        let hint = if name.is_empty() {
            "Remove or merge the second copy of this table: each table may appear only once."
                .to_owned()
        } else {
            format!("Remove or merge the second [{name}] table: each table may appear only once.")
        };
        (Kind::DuplicateTable, Some(hint))
    } else {
        let hint = if name.is_empty() {
            "Remove one of the two lines that set this key: each key may appear only once in a table.".to_owned()
        } else {
            format!(
                "Remove one of the two `{name}` lines: each key may appear only once in a table."
            )
        };
        (Kind::DuplicateKey, Some(hint))
    }
}

/// Wrong-type and out-of-range errors from serde: `invalid type: string
/// "x", expected u32` or `invalid value: integer `300`, expected u8`.
fn classify_type(raw: &str) -> (Kind, Option<String>) {
    let expected = raw.rsplit_once(", expected ").map_or("", |(_, e)| e);
    let got = raw
        .split_once(':')
        .map_or("", |(_, g)| g.trim_start())
        .split_whitespace()
        .next()
        .unwrap_or("");
    let integer = int_range(expected);
    // An integer of the right kind but too big or too small.
    if let Some((min, max)) = integer
        && got == "integer"
    {
        return (
            Kind::OutOfRange,
            Some(format!("Use a whole number from {min} to {max}.")),
        );
    }
    let number = integer.is_some() || matches!(expected, "f32" | "f64");
    let hint = if number && got == "string" {
        "Remove the quotes: numbers are written without them, for example `dmr_id = 1234567`."
            .to_owned()
    } else if integer.is_some() && got == "floating" {
        "Use a whole number, without a decimal point.".to_owned()
    } else if number {
        "Use a number, without quotes.".to_owned()
    } else if expected == "a boolean" {
        "Use true or false, without quotes.".to_owned()
    } else if expected.contains("string") || expected.contains("str") {
        "Add double quotes around the text, for example `name = \"BM\"`.".to_owned()
    } else if expected.contains("sequence") || expected.contains("array") {
        "Use a list in square brackets, for example `[1, 2]`.".to_owned()
    } else if expected.is_empty() {
        "Change the value to the right type.".to_owned()
    } else {
        format!("Change the value: it must be {}.", plain_expected(expected))
    };
    (Kind::WrongType, Some(hint))
}

fn int_range(ty: &str) -> Option<(i128, u128)> {
    Some(match ty {
        "u8" => (0, u8::MAX.into()),
        "u16" => (0, u16::MAX.into()),
        "u32" => (0, u32::MAX.into()),
        "u64" => (0, u64::MAX.into()),
        "i8" => (i8::MIN.into(), 127),
        "i16" => (i16::MIN.into(), 32_767),
        "i32" => (i32::MIN.into(), 2_147_483_647),
        "i64" => (i64::MIN.into(), 9_223_372_036_854_775_807),
        _ => return None,
    })
}

/// Rust type names in a message ("expected u32") in words a ham knows.
fn plain_types(message: &str) -> String {
    match message.rsplit_once(", expected ") {
        Some((head, expected)) => format!("{head}, expected {}", plain_expected(expected)),
        None => message.to_owned(),
    }
}

fn plain_expected(expected: &str) -> String {
    if let Some((min, max)) = int_range(expected) {
        return format!("a whole number from {min} to {max}");
    }
    match expected {
        "f32" | "f64" => "a number".to_owned(),
        "a boolean" => "true or false".to_owned(),
        other => other.to_owned(),
    }
}

/// `key = value` where value starts like a bare word (not a number, boolean,
/// date, quoted string, array or inline table).
fn is_unquoted_value(line: &str) -> bool {
    let Some((key, value)) = line.split_once('=') else {
        return false;
    };
    let value = value.split('#').next().unwrap_or("").trim();
    !key.trim().is_empty()
        && value.starts_with(|c: char| c.is_alphabetic())
        && !matches!(value, "true" | "false" | "inf" | "nan")
}

fn is_bare_key(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 64
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'))
}

/// The `quoted` names after `word` in a serde message, e.g. the allowed
/// fields in "unknown field `x`, expected one of `a`, `b`".
fn backticked_after(message: &str, word: &str) -> Vec<String> {
    let Some((_, after)) = message.split_once(word) else {
        return Vec::new();
    };
    after
        .split('`')
        .skip(1)
        .step_by(2)
        .filter(|s| is_bare_key(s))
        .map(str::to_owned)
        .collect()
}

/// The candidate closest to `typed`, if it's close enough to be a typo.
fn closest(typed: &str, candidates: &[String]) -> Option<String> {
    let typed = typed.to_ascii_lowercase();
    candidates
        .iter()
        .map(|c| (edit_distance(&typed, &c.to_ascii_lowercase()), c))
        .filter(|(d, c)| *d <= (c.len() / 3).max(2))
        .min_by_key(|(d, _)| *d)
        .map(|(_, c)| c.clone())
}

fn edit_distance(a: &str, b: &str) -> usize {
    let b: Vec<char> = b.chars().collect();
    let mut prev: Vec<usize> = (0..=b.len()).collect();
    for (i, ca) in a.chars().enumerate() {
        let mut cur = vec![i + 1];
        for (j, cb) in b.iter().enumerate() {
            let cost = usize::from(ca != *cb);
            cur.push((prev[j] + cost).min(prev[j + 1] + 1).min(cur[j] + 1));
        }
        prev = cur;
    }
    prev[b.len()]
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::load_toml;

    const BASE: &str = include_str!("../../../examples/ferrospot.toml");
    const MQTT: &str = "[mqtt]\nmode = \"external\"\nhost = \"broker.lan\"\n";
    const SECRET: &str = "fixture-secret-value-99";

    /// The one diagnostic for `text`, which must fail to load.
    fn diag(text: &str) -> Diagnostic {
        let err = load_toml(text).unwrap_err();
        let mut all = err.diagnostics(text).errors;
        assert_eq!(all.len(), 1, "{all:?}");
        all.remove(0)
    }

    /// 1-based line of the first line containing `needle`.
    fn line_of(text: &str, needle: &str) -> usize {
        text.lines().position(|l| l.contains(needle)).unwrap() + 1
    }

    fn parse_error(err: &LoadError) -> &ParseError {
        std::error::Error::source(err)
            .and_then(|e| e.downcast_ref::<ParseError>())
            .unwrap()
    }

    #[track_caller]
    fn assert_kind(text: &str, kind: Kind, line_has: &str, hint_has: &str) -> Diagnostic {
        let d = diag(text);
        assert_eq!(d.kind, kind, "{d:?}");
        assert_eq!(d.line, Some(line_of(text, line_has)), "{d:?}");
        assert!(d.column.is_some_and(|c| c >= 1), "{d:?}");
        let hint = d.hint.as_deref().unwrap();
        assert!(hint.contains(hint_has), "hint {hint:?} lacks {hint_has:?}");
        // Every hint is one sentence that starts with what to do.
        assert!(hint.ends_with('.') || hint.ends_with('?'), "{hint}");
        assert!(hint.starts_with(char::is_uppercase), "{hint}");
        d
    }

    #[test]
    fn unquoted_string() {
        let text = BASE.replace("callsign = \"N0CALL\"", "callsign = N0CALL");
        let d = assert_kind(&text, Kind::UnquotedString, "callsign", "double quotes");
        assert_eq!(d.message, "text values must be in double quotes");
        assert_eq!(d.column, Some(12));
        assert_eq!(d.excerpt.as_deref(), Some("callsign = [hidden]"));
        // A bare word toml reports as a bad float or other value.
        let text = BASE.replace("callsign = \"N0CALL\"", "callsign = hello");
        assert_kind(&text, Kind::UnquotedString, "callsign", "double quotes");
    }

    #[test]
    fn missing_equals() {
        let text = BASE.replace("callsign = \"N0CALL\"", "callsign \"N0CALL\"");
        let d = assert_kind(&text, Kind::MissingEquals, "callsign", "Add `=`");
        assert_eq!(d.column, Some(10));
        // The rest of a line that isn't `key = value` is hidden, whatever the
        // name; the column still points into the original line.
        assert_eq!(d.excerpt.as_deref(), Some("callsign [hidden]"));
        for (line, want, column) in [
            ("pasword \"x\"", "[hidden]", 9),
            ("colour \"red\"", "[hidden]", 8),
            ("colour \"a=b\"", "[hidden]", 8),
            ("foo bar baz", "[hidden]", 5),
            ("lonetoken", "[hidden]", 10),
            ("  \"q k\" red", "  [hidden]", 9),
            ("duplex true", "duplex [hidden]", 8),
            ("dmr_id", "dmr_id", 7),
        ] {
            let text = BASE.replace("duplex = false", &format!("duplex = false\n{line}"));
            let d = diag(&text);
            assert_eq!(d.excerpt.as_deref(), Some(want), "{line}: {d:?}");
            assert_eq!(d.column, Some(column), "{line}: {d:?}");
        }
        // A table header keeps its name.
        let text = BASE.replace("[rf]", "[rf");
        assert_eq!(diag(&text).excerpt.as_deref(), Some("[rf"));
    }

    #[test]
    fn duplicate_key_and_table() {
        let text = BASE.replace("dmr_id = 1234567", "dmr_id = 1234567\ndmr_id = 2");
        let d = assert_kind(&text, Kind::DuplicateKey, "dmr_id = 2", "`dmr_id`");
        assert_eq!(d.column, Some(1));
        let text = format!("{BASE}\n[station]\nduplex = true\n");
        let d = diag(&text);
        assert_eq!(d.kind, Kind::DuplicateTable);
        assert_eq!(d.line, Some(text.lines().count() - 1));
        assert!(d.hint.unwrap().contains("[station]"));
    }

    #[test]
    fn unknown_key_and_table() {
        let text = BASE.replace("duplex = false", "duplex = false\ndmr_idd = 1");
        let d = assert_kind(&text, Kind::UnknownKey, "dmr_idd", "did you mean `dmr_id`?");
        assert_eq!(d.path, "station.dmr_idd");
        // Nothing close: list what is allowed.
        let text = BASE.replace("duplex = false", "duplex = false\nzzzzzzzz = 1");
        assert_kind(
            &text,
            Kind::UnknownKey,
            "zzzzzzzz",
            "Allowed here: callsign, dmr_id",
        );
        let text = format!("{BASE}\n[stationn]\nfoo = 1\n");
        let d = assert_kind(
            &text,
            Kind::UnknownTable,
            "[stationn]",
            "did you mean [station]?",
        );
        assert_eq!(d.path, "stationn");
        let text = format!("{BASE}\n[extra]\nfoo = 1\n");
        let d = assert_kind(&text, Kind::UnknownTable, "[extra]", "Remove this table");
        assert_eq!(d.excerpt.as_deref(), Some("[extra]"));
        // An unknown key's value is hidden whatever the key is called.
        let text = BASE.replace("duplex = false", "duplex = false\ncolour = \"red\"");
        let d = diag(&text);
        assert_eq!(d.excerpt.as_deref(), Some("colour = [hidden]"));
        // Also an unknown top-level key with an inline table.
        let text = format!("x = {{ a = \"red\" }}\n{BASE}");
        let d = diag(&text);
        assert_eq!(d.kind, Kind::UnknownKey);
        assert_eq!(d.excerpt.as_deref(), Some("x = [hidden]"));
    }

    #[test]
    fn wrong_type() {
        for (from, to, hint) in [
            (
                "dmr_id = 1234567",
                "dmr_id = \"1234567\"",
                "Remove the quotes",
            ),
            (
                "dmr_id = 1234567",
                "dmr_id = 1.5",
                "without a decimal point",
            ),
            ("dmr_id = 1234567", "dmr_id = true", "Use a number"),
            ("duplex = false", "duplex = \"no\"", "true or false"),
            ("callsign = \"N0CALL\"", "callsign = 12", "double quotes"),
        ] {
            let text = BASE.replace(from, to);
            let d = assert_kind(&text, Kind::WrongType, to, hint);
            assert!(!d.message.contains("u32"), "jargon in {:?}", d.message);
        }
        let text =
            format!("{BASE}\n[[dmr.networks]]\nname = \"BM\"\naddress = \"a\"\npass_all_tg = 1\n");
        let d = assert_kind(&text, Kind::WrongType, "pass_all_tg = 1", "square brackets");
        assert_eq!(d.path, "dmr.networks[0].pass_all_tg");
    }

    /// #438: a calibration offset out of range points at its line and says
    /// what to change, in words.
    #[test]
    fn modem_offset_out_of_range() {
        let text = BASE.replace("speed = 115200\n", "speed = 115200\ntx_offset_hz = 25000\n");
        let d = assert_kind(
            &text,
            Kind::OutOfRange,
            "tx_offset_hz",
            "Change `tx_offset_hz`: it must be between -10000 and 10000 Hz",
        );
        assert_eq!(d.path, "modem.tx_offset_hz");
        assert!(
            d.hint
                .as_deref()
                .expect("a hint")
                .ends_with("the frequency in [rf] is wrong.")
        );
    }

    #[test]
    fn out_of_range_number() {
        for value in ["300", "-1"] {
            let text = BASE.replace("color_code = 1", &format!("color_code = {value}"));
            let d = assert_kind(&text, Kind::OutOfRange, "color_code", "from 0 to 255");
            assert_eq!(
                d.message,
                "invalid value, expected a whole number from 0 to 255"
            );
            assert_eq!(d.path, "dmr.color_code");
        }
        let text = BASE.replace("dmr_id = 1234567", "dmr_id = 99999999999999999999999");
        assert_kind(&text, Kind::OutOfRange, "dmr_id", "from 0 to 4294967295");
        // Validation ranges too.
        let text = BASE.replace("color_code = 1", "color_code = 16");
        let d = assert_kind(
            &text,
            Kind::OutOfRange,
            "color_code",
            "must be between 0 and 15",
        );
        assert_eq!(
            d.hint.as_deref(),
            Some("Change `color_code`: it must be between 0 and 15.")
        );
        assert_eq!(d.column, Some(14));
    }

    #[test]
    fn dmr_rewrite_range_errors_are_located() {
        let net = |rules: &str| {
            format!(
                "{BASE}\n[[dmr.networks]]\nname = \"BM\"\naddress = \"a\"\npassword = \"p\"\ntg_rewrite = [\n  [2, 9, 2, 9, 1],\n  {rules},\n]\n"
            )
        };
        // A range that runs past the largest DMR ID.
        let text = net("[2, 16777210, 2, 9, 10]");
        let d = assert_kind(
            &text,
            Kind::OutOfRange,
            "16777210",
            "Change entry 2 of `tg_rewrite`: range 10 takes from TG 16777210 past the largest DMR ID",
        );
        assert_eq!(d.path, "dmr.networks[0].tg_rewrite[1]");
        assert_eq!(d.column, Some(3));
        assert_eq!(d.excerpt.as_deref(), Some("  [2, 16777210, 2, 9, 10],"));
        assert!(d.hint.unwrap().ends_with("use at most 6."));

        // A start past the largest DMR ID, and a zero range.
        let text = net("[2, 9, 2, 16777216, 1]");
        let d = assert_kind(
            &text,
            Kind::OutOfRange,
            "16777216",
            "to TG 16777216 is past",
        );
        assert_eq!(d.column, Some(3));
        let text = net("[2, 9, 2, 9, 0]");
        let d = assert_kind(&text, Kind::OutOfRange, "9, 0]", "range must be at least 1");
        assert_eq!(
            d.hint.as_deref(),
            Some("Change entry 2 of `tg_rewrite`: range must be at least 1.")
        );

        // Messages that say what the value "must" be keep "it".
        let text = net("[3, 9, 2, 9, 1]");
        let d = assert_kind(&text, Kind::InvalidValue, "[3, 9", "from and to slots");
        assert_eq!(
            d.hint.as_deref(),
            Some("Change entry 2 of `tg_rewrite`: from and to slots must be 1 or 2.")
        );
    }

    #[test]
    fn other_mistakes() {
        let text = BASE.replace("kind = \"serial\"", "kind = \"seriall\"");
        assert_kind(
            &text,
            Kind::InvalidChoice,
            "seriall",
            "\"serial\" or \"null\"",
        );
        let text = BASE.replace("callsign = \"N0CALL\"\n", "");
        let d = assert_kind(
            &text,
            Kind::MissingKey,
            "[station]",
            "Add the `callsign` setting under [station].",
        );
        assert_eq!(d.column, Some(1));
        let text = BASE.replace("callsign = \"N0CALL\"", "callsign = \"N0CALL");
        assert_kind(&text, Kind::UnterminatedString, "callsign", "closing `\"`");
        let text = BASE.replace("callsign = \"N0CALL\"", "callsign = 'N0CALL");
        assert_kind(&text, Kind::UnterminatedString, "callsign", "closing `'`");
        let text = format!("{BASE}\n[ysf]\n");
        assert_eq!(diag(&text).kind, Kind::DuplicateTable);
        let text = BASE.replace("[rf]", "[rf");
        let d = assert_kind(&text, Kind::UnclosedTable, "[rf", "closing `]`");
        assert_eq!(d.column, Some(4));
        let text = BASE.replace("[rf]", "[rf]]]");
        assert_kind(&text, Kind::Syntax, "[rf]]]", "key = value");
        let text = format!("{BASE}\nx = \"\"\"abc\n");
        let d = diag(&text);
        assert_eq!(d.kind, Kind::UnterminatedString);
        assert!(d.hint.unwrap().contains("\"\"\""));
        let text = format!("{BASE}\nx = '''abc\n");
        assert!(diag(&text).hint.unwrap().contains("'''"));
    }

    /// An enabled network without a password (#457): the message says where
    /// the password comes from, so the hint only says what to change, and the
    /// network's header is where to look.
    #[test]
    fn a_missing_network_password_points_at_the_network() {
        let text = format!(
            "{BASE}\n[[dmr.networks]]\nname = \"BM\"\naddress = \"3102.master.brandmeister.network\"\n"
        );
        let d = diag(&text);
        assert_eq!(d.path, "dmr.networks[0].password");
        assert_eq!(d.kind, Kind::MissingKey);
        assert!(d.message.contains("BrandMeister SelfCare"), "{d:?}");
        // The header is the third line from the end.
        assert_eq!(d.line, Some(text.lines().count() - 2));
        assert_eq!(d.excerpt.as_deref(), Some("[[dmr.networks]]"));
        assert_eq!(
            d.hint.as_deref(),
            Some(
                "Set `password` for this network, or turn the network off with `enabled = false`."
            )
        );
        // Spaces only: the same mistake, at the password's line.
        let text = text.replace(
            "brandmeister.network\"\n",
            "brandmeister.network\"\npassword = \"  \"\n",
        );
        let d = diag(&text);
        assert_eq!(d.kind, Kind::MissingKey);
        assert_eq!(d.line, Some(text.lines().count()));
    }

    #[test]
    fn validation_errors_are_located() {
        let text = BASE.replace("N0CALL", "nocall");
        let d = assert_kind(
            &text,
            Kind::InvalidValue,
            "callsign",
            "Change `callsign`: it must be",
        );
        assert_eq!((d.path.as_str(), d.column), ("station.callsign", Some(12)));
        assert_eq!(d.excerpt.as_deref(), Some("callsign = \"nocall\""));

        // Array-of-tables entries, and a table with no such key.
        let net = |name: &str| {
            format!("[[dmr.networks]]\nname = \"{name}\"\naddress = \"a\"\npassword = \"p\"\n")
        };
        let text = format!("{BASE}\n{}{}", net("BM"), net("BM"));
        let d = diag(&text);
        assert_eq!(d.kind, Kind::DuplicateValue);
        assert_eq!(d.path, "dmr.networks[1].name");
        assert_eq!(d.line, Some(text.lines().count() - 2));

        let text = BASE.replace("enabled = true", "enabled = false");
        let d = diag(&text);
        assert_eq!((d.path.as_str(), d.line, d.column), ("", None, None));
        assert_eq!(
            d.hint.as_deref(),
            Some("Set `enabled = true` under [dmr] or [ysf].")
        );

        // A path with an index past the end, or not into an array, stops at
        // the nearest part that exists.
        let doc = DeTable::parse(BASE).unwrap();
        let doc = doc.get_ref();
        let station = BASE.find("station").unwrap();
        assert_eq!(span_of_path(doc, "station.nope"), Some(station));
        assert_eq!(span_of_path(doc, "station[0]"), Some(station));
        assert_eq!(span_of_path(doc, "nope"), None);
        assert_eq!(
            span_of_path(doc, "station.callsign.x"),
            BASE.find("\"N0CALL\"")
        );
        let text = format!("{BASE}\n{}", net("BM"));
        let doc = DeTable::parse(&text).unwrap();
        let networks = text.rfind("dmr.networks").unwrap() + 4;
        assert_eq!(
            span_of_path(doc.get_ref(), "dmr.networks[3].name"),
            Some(networks)
        );
        assert_eq!(span_of_path(doc.get_ref(), "dmr.networks[x]"), None);
        assert_eq!(
            validation_hint(&ValidationError {
                path: String::new(),
                list_line: None,
                message: "is odd".into()
            })
            .1,
            "Change the config: it is odd."
        );
    }

    #[test]
    fn https_file_mistakes_say_where_the_file_goes() {
        let text = format!(
            "{BASE}\n[web.tls]\ncert_file = \"fullchain.pem\"\n\
             key_file = \"../key.pem\"\nport = 0\n"
        );
        let d = crate::load_toml(&text).unwrap_err().diagnostics(&text);
        let by_path = |p: &str| d.errors.iter().find(|e| e.path == p).cloned().unwrap();
        let cert = by_path("web.tls.cert_file");
        assert_eq!(
            cert.excerpt.as_deref(),
            Some("cert_file = \"fullchain.pem\"")
        );
        assert!(cert.line.is_some() && cert.column.is_some());
        assert_eq!(cert.kind, Kind::InvalidValue);
        assert!(
            cert.hint
                .as_deref()
                .unwrap()
                .starts_with("Mount the folder with your certificate")
        );
        // `key_file` looks secret: its value is hidden in the excerpt.
        let key = by_path("web.tls.key_file");
        assert_eq!(key.excerpt.as_deref(), Some("key_file = [hidden]"));
        // Other HTTPS mistakes get the usual hint.
        let port = by_path("web.tls.port");
        assert_eq!(port.kind, Kind::OutOfRange);
    }

    #[test]
    fn syntax_error_excerpts_trust_only_known_names() {
        for (line, want) in [
            ("callsign = \"N0CALL", "callsign = [hidden]"),
            ("station.callsign = x y", "station.callsign = [hidden]"),
            ("\"callsign\" = x y", "\"callsign\" = [hidden]"),
            ("callsign =", "callsign ="),
            ("[rf", "[rf"),
            ("[rf]]]", "[rf]]]"),
            ("[stationn", "[hidden]"),
            ("SECRET=", "[hidden]"),
            ("SECRET==", "[hidden]"),
            ("a-SECRET=x", "[hidden]"),
            ("x = \"abc", "[hidden]"),
            ("  = 1", "  [hidden]"),
        ] {
            assert_eq!(
                syntax_excerpt(line, line.len() - line.trim_start().len()),
                want,
                "{line}"
            );
        }
        assert!(known_names().contains("password"));
        assert!(!is_known_key(""));
    }

    #[test]
    fn locations_count_characters_from_one() {
        let text = "a = 1\n# é ü\nb = 2";
        assert_eq!(location_of(text, 0), Location { line: 1, column: 1 });
        let b = text.find('b').unwrap();
        assert_eq!(location_of(text, b), Location { line: 3, column: 1 });
        let u = text.find('ü').unwrap();
        assert_eq!(location_of(text, u), Location { line: 2, column: 5 });
        // Inside a multi-byte character, and past the end.
        assert_eq!(location_of(text, u + 1), Location { line: 2, column: 5 });
        assert_eq!(location_of(text, 999), Location { line: 3, column: 6 });
    }

    #[test]
    fn excerpts_are_short_and_clean() {
        let long = format!("name = \"{}\"", "x".repeat(200));
        let e = excerpt(&long, 1).unwrap();
        assert_eq!(e.chars().count(), MAX_EXCERPT_CHARS);
        assert!(e.ends_with('…'));
        assert_eq!(
            excerpt("a = \"\u{1b}[31m\"\r\n", 1).as_deref(),
            Some("a = \" [31m\"")
        );
        assert_eq!(excerpt("a = 1\n\n", 2), None);
        assert_eq!(excerpt("a = 1", 0), None);
        assert_eq!(excerpt("a = 1", 5), None);
    }

    #[test]
    fn secret_values_are_masked() {
        for (line, want) in [
            (format!("password = \"{SECRET}\""), "password = [hidden]"),
            (
                format!("  Password=\"{SECRET}\" # note"),
                "  Password= [hidden]",
            ),
            (format!("password \"{SECRET}\""), "password [hidden]"),
            (format!("api_token = \"{SECRET}\""), "api_token = [hidden]"),
            (format!("pasword = \"{SECRET}\""), "pasword = [hidden]"),
            (format!("passwrd = \"{SECRET}\""), "passwrd = [hidden]"),
            (format!("pw = \"{SECRET}\""), "pw = [hidden]"),
            (format!("passcode = \"{SECRET}\""), "passcode = [hidden]"),
            (
                format!("\"secret\" = \"{SECRET}\""),
                "\"secret\" = [hidden]",
            ),
            (
                format!("mqtt.password = \"{SECRET}\""),
                "mqtt.password = [hidden]",
            ),
            (
                format!("x = {{ psk = \"{SECRET}\" }}"),
                "x = { psk = [hidden]",
            ),
            ("name = \"BM\"".to_owned(), "name = \"BM\""),
        ] {
            assert_eq!(excerpt(&line, 1).as_deref(), Some(want), "{line}");
        }
        // Lines that carry on a secret value.
        for text in [
            format!("password = \"\"\"\n{SECRET}\n\"\"\""),
            format!("password = '''\n{SECRET}\n'''"),
            format!("password = [\n\"{SECRET}\",\n]"),
            format!("auth = {{\n{SECRET}\n}}"),
            format!("password = \"\"\"\\\n{SECRET}\n\"\"\""),
        ] {
            assert_eq!(excerpt(&text, 2).as_deref(), Some(HIDDEN), "{text}");
        }
        // ...but not lines after the value has ended.
        let text = format!("password = \"\"\"\n{SECRET}\"\"\"\nname = \"BM\"\n");
        assert_eq!(excerpt(&text, 3).as_deref(), Some("name = \"BM\""));
        let text = "list = [\n\"a\", # ]\n]\nb = 1\n";
        assert_eq!(excerpt(text, 2).as_deref(), Some("\"a\", # ]"));
        assert_eq!(excerpt(text, 4).as_deref(), Some("b = 1"));
        // Quotes in a non-secret value don't confuse the key tracking.
        let text = "name = 'it''s'\nkey2 = \"a\\\"b\"\nc = 1\n";
        assert_eq!(excerpt(text, 3).as_deref(), Some("c = 1"));
    }

    /// Only the passphrase inside an `options` string is hidden (#134), so
    /// the talkgroups next to it stay readable.
    #[test]
    fn options_passphrases_are_masked() {
        for (line, want) in [
            (
                format!("options = \"TS1=1;PASS={SECRET};TS2=91\""),
                "options = \"TS1=1;PASS=[hidden];TS2=91\"".to_owned(),
            ),
            (
                format!("  options = 'pass={SECRET};'"),
                "  options = 'pass=[hidden];'".to_owned(),
            ),
            // A multi-line string's later line.
            (
                format!("TS2=91;PASS={SECRET}\"\"\""),
                "TS2=91;PASS=[hidden]\"\"\"".to_owned(),
            ),
            // `KEY` is also a secret-looking TOML key: everything after it
            // is hidden, as before.
            (
                format!("options = \"TS1=1;KEY={SECRET};TS2=91\""),
                "options = \"TS1=1;KEY= [hidden]".to_owned(),
            ),
        ] {
            assert_eq!(excerpt(&line, 1), Some(want), "{line}");
        }
        assert_eq!(
            excerpt("options = \"TS1=1;TS2=91\"", 1).as_deref(),
            Some("options = \"TS1=1;TS2=91\"")
        );
        // A validation error on the options line itself: too long.
        let text = format!(
            "{BASE}\n[[dmr.networks]]\nname = \"X\"\naddress = \"x.example\"\npassword = \"p\"\noptions = \"PASS={SECRET};{}\"\n",
            "TS2=91;".repeat(50)
        );
        let err = load_toml(&text).unwrap_err();
        let all = err.diagnostics(&text).errors;
        assert_eq!(all.len(), 1, "{all:?}");
        assert_eq!(all[0].path, "dmr.networks[0].options");
        let shown = all[0].excerpt.as_deref().unwrap();
        assert!(
            shown.starts_with("options = \"PASS=[hidden];TS2=91;"),
            "{shown}"
        );
        assert!(!serde_json::to_string(&all).unwrap().contains(SECRET));
    }

    #[test]
    fn diagnostics_never_echo_a_secret() {
        let ext = format!("{BASE}\n{MQTT}");
        let net = format!("{BASE}\n[[dmr.networks]]\nname = \"X\"\naddress = \"x.example\"\n");
        let cases = [
            format!("{ext}password = \"{SECRET}\n"),
            format!("{ext}password = \"{SECRET}\" junk\n"),
            format!("{ext}password = \"{SECRET}\"\nextra = 1\n"),
            format!("{ext}password \"{SECRET}\"\n"),
            format!("{ext}password = {SECRET}\n"),
            format!("{ext}password = \"\"\"\n{SECRET}\n"),
            format!("{ext}password = \"\"\"\n{SECRET}\n\"\"\" junk\n"),
            format!("{ext}password = [\n\"{SECRET}\",\n]\n"),
            format!("{net}password = 98765432\n").replace("98765432", SECRET),
            format!("{net}password = \"{SECRET}\"\npassword = \"{SECRET}\"\n"),
            // Misspelled or short secret names: unknown keys.
            format!("{ext}pasword = \"{SECRET}\"\n"),
            format!("{ext}passwrd = \"{SECRET}\"\n"),
            format!("{ext}pw = \"{SECRET}\"\n"),
            format!("{ext}passcode = \"{SECRET}\"\n"),
            format!("{net}pasword = \"{SECRET}\"\n"),
            format!("{net}pass = {{ word = \"{SECRET}\" }}\n"),
            format!("{ext}pasword = \"\"\"\n{SECRET}\n"),
            // No `=`: the rest of the line is hidden whatever the name.
            format!("{ext}colour \"{SECRET}\"\n"),
            format!("{ext}colour {SECRET}\n"),
            format!("{ext}colour \"x={SECRET}\"\n"),
            format!("{ext}{SECRET}\n"),
            // Syntax errors on lines that look like `key = value`.
            format!("{ext}{SECRET}=\n"),
            format!("{ext}{SECRET}==\n"),
            format!("{ext}a-{SECRET}=x\n"),
            format!("{ext}x = \"{SECRET}\n"),
            format!("{ext}colour \"red\" {SECRET}\n"),
            // Validation error on the password itself.
            format!("{ext}password = \"{SECRET}\"\n"),
        ];
        for text in cases {
            let err = load_toml(&text).unwrap_err();
            let all = err.diagnostics(&text).errors;
            assert_eq!(all.len(), 1, "{all:?}");
            let shown = format!("{err} {err:?} {}", serde_json::to_string(&all).unwrap());
            assert!(!shown.contains(SECRET), "leaked: {shown}");
            assert!(!shown.contains("fixture-secret"), "leaked: {shown}");
        }
    }

    #[test]
    fn display_and_json_shape() {
        let text = BASE.replace("callsign = \"N0CALL\"", "callsign \"N0CALL\"");
        let err = load_toml(&text).unwrap_err();
        assert_eq!(
            err.to_string(),
            "config is not valid TOML: line 5, column 10: key with no value, expected `=`"
        );
        let parse = parse_error(&err);
        assert_eq!(
            parse.location(),
            Some(Location {
                line: 5,
                column: 10
            })
        );
        assert_eq!(parse.kind(), Kind::MissingEquals);
        assert!(parse.span().is_some());
        assert!(parse.hint().is_some());
        assert_eq!(parse.message(), "key with no value, expected `=`");
        let json = serde_json::to_value(err.diagnostics(&text).errors).unwrap();
        assert_eq!(json[0]["path"], "", "a syntax error has no path");
        assert_eq!(json[0]["kind"], "missing_equals");
        assert_eq!(json[0]["line"], 5);
        assert_eq!(json[0]["column"], 10);
        assert_eq!(json[0]["excerpt"], "callsign [hidden]");
        let lean = serde_json::to_value(err.diagnostics(&text).errors[0].clone().without_excerpt())
            .unwrap();
        assert!(lean.get("excerpt").is_none());
        assert_eq!(lean["line"], 5);

        // Without the source, the old byte range is all there is.
        let raw = toml::from_str::<crate::Config>("a = ").unwrap_err();
        let err = LoadError::from(raw);
        assert!(err.to_string().contains("(at bytes"), "{err}");
        let parse = parse_error(&err);
        assert_eq!(parse.location(), None);
        let spanless = ParseError(Box::new(Parsed {
            message: "m".into(),
            span: None,
            location: None,
            kind: Kind::Syntax,
            hint: None,
            path: String::new(),
        }));
        assert_eq!(spanless.to_string(), "m");
    }

    #[test]
    fn helpers() {
        assert_eq!(edit_distance("colour", "color"), 1);
        assert_eq!(closest("xyz", &["station".into()]), None);
        assert_eq!(
            backticked_after("no such word", "expected"),
            Vec::<String>::new()
        );
        assert!(!is_unquoted_value("no equals sign"));
        assert!(!is_unquoted_value("a = true"));
        assert!(!is_bare_key(""));
        assert_eq!(plain_expected("f64"), "a number");
        for (ty, want) in [
            ("u8", "from 0 to 255"),
            ("u16", "from 0 to 65535"),
            ("u32", "from 0 to 4294967295"),
            ("u64", "from 0 to 18446744073709551615"),
            ("i8", "from -128 to 127"),
            ("i16", "from -32768 to 32767"),
            ("i32", "from -2147483648 to 2147483647"),
            ("i64", "from -9223372036854775808 to 9223372036854775807"),
        ] {
            assert_eq!(plain_expected(ty), format!("a whole number {want}"));
        }
        assert_eq!(plain_types("no expectation"), "no expectation");
        let (kind, hint) = classify("unknown field `x`", "x = 1", "x");
        assert_eq!(
            (kind, hint.as_deref()),
            (
                Kind::UnknownKey,
                Some("Remove this setting or check its spelling.")
            )
        );
        let (_, hint) = classify("missing field `x`", "", "");
        assert_eq!(hint.as_deref(), Some("Add the missing `x` setting."));
        let (_, hint) = classify("duplicate key", "[a b]", "a b");
        assert!(hint.unwrap().starts_with("Remove or merge the second copy"));
        let (_, hint) = classify("duplicate key", "a b = 1", "a b");
        assert!(hint.unwrap().starts_with("Remove one of the two lines"));
        let (_, hint) = classify("unknown variant `x`", "", "");
        assert_eq!(hint.as_deref(), Some("Use one of the allowed values."));
        let (_, hint) = classify("string values must be quoted", "", "");
        assert!(hint.unwrap().contains("double quotes"));
        for (raw, want) in [
            ("invalid type: map, expected a sequence", "square brackets"),
            ("invalid type: map", "right type"),
            ("invalid type: map, expected a date", "it must be a date"),
            (
                "invalid type: string \"x\", expected f64",
                "Remove the quotes",
            ),
        ] {
            let (kind, hint) = classify(raw, "", "");
            assert_eq!(kind, Kind::WrongType);
            assert!(hint.unwrap().contains(want), "{raw}");
        }
    }

    /// A network with `n` rewrite rules that each break two rules.
    fn bad_rules(n: usize) -> String {
        let rules = vec!["[0, 9, 0, 9, 0]"; n].join(", ");
        format!(
            "[[dmr.networks]]\nname = \"N{n}\"\naddress = \"a\"\npassword = \"p\"\ntg_rewrite = [{rules}]\n"
        )
    }

    #[test]
    fn diagnostics_are_capped_and_counted() {
        // 10 rules x 2 errors = 20: all shown.
        let text = format!("{BASE}\n{}", bad_rules(10));
        let d = load_toml(&text).unwrap_err().diagnostics(&text);
        assert_eq!((d.errors.len(), d.more), (MAX_DIAGNOSTICS, 0));
        // 11 rules: 22 errors, 2 counted.
        let text = format!("{BASE}\n{}", bad_rules(11));
        let err = load_toml(&text).unwrap_err();
        let d = err.diagnostics(&text);
        assert_eq!((d.errors.len(), d.more), (MAX_DIAGNOSTICS, 2));
        let json = serde_json::to_value(&d).unwrap();
        assert_eq!(json["more"], 2);
        assert!(err.to_string().ends_with("; and 2 more problems"), "{err}");
        let one = vec![
            ValidationError {
                path: "a".into(),
                list_line: None,
                message: "b".into()
            };
            MAX_DIAGNOSTICS + 1
        ];
        let err = LoadError::Invalid(one);
        assert!(
            err.to_string().ends_with("a: b; and 1 more problem"),
            "{err}"
        );
        assert_eq!(err.diagnostics("").more, 1);
    }

    #[test]
    fn worst_case_input_is_fast() {
        // Close to the 2 MiB request limit: 16 networks of rewrite rules past
        // every cap, and padding lines, so a scan per error would be slow.
        let padding = "# padding padding padding padding padding padding padding\n".repeat(16_000);
        let nets: String = (0..20).map(|_| bad_rules(1_000)).collect();
        let text = format!("{BASE}\n{padding}{nets}");
        assert!(text.len() > 1_000_000, "{}", text.len());
        let start = std::time::Instant::now();
        let err = load_toml(&text).unwrap_err();
        assert!(matches!(err, LoadError::Invalid(_)), "{err:?}");
        let d = err.diagnostics(&text);
        // validate() stops at the caps: 16 networks x 128 rules x 2, plus a
        // count and a name error per network, not 20 x 1000 x 2.
        let total = d.errors.len() + d.more;
        assert!(total <= 16 * (128 * 2 + 2) + 1, "{total}");
        let _ = err.to_string();
        assert_eq!(d.errors.len(), MAX_DIAGNOSTICS);
        assert!(d.more > 1_000);
        let took = start.elapsed();
        assert!(took < std::time::Duration::from_secs(1), "took {took:?}");
    }
}

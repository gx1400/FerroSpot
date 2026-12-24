//! The `log` topic (#28, decision 64): the services' log lines, for a
//! signed-in client that asks for them (`?topics=log`).
//!
//! Sources, each with its own bounded history in memory (nothing goes to
//! disk, NFR-1 and decision 22):
//!
//! - the G4KLX programs' `<service>/log` MQTT topics (MMDVM-Host,
//!   DMRGateway, YSFGateway, MMDVM-Display), read by the feed;
//! - the embedded broker's own log, `$SYS/broker/log/<E|W|N>`
//!   (`log_dest topic` in the mosquitto run script);
//! - FerroSpot's own `tracing` events, info and up, through [`LogLayer`].
//!
//! Every line is cleaned before it is kept: control characters dropped, cut
//! to [`LINE_MAX`] characters, and anything that looks like a credential
//! (`PASS=…`, `password: …`, `token=…`, a URL's `user:password@`, an
//! `fsp_` API key) replaced by `<redacted>` ([`mask`]). So neither the
//! stream nor a download made from it can carry one. The setup and recovery
//! codes never get here at all ([`CONSOLE_ONLY`]).

use std::collections::VecDeque;
use std::fmt::Write as _;
use std::sync::{Arc, Mutex, OnceLock};

use serde_json::{Value, json};
use tokio::sync::broadcast;
use tracing::field::{Field, Visit};
use tracing::{Event, Level, Subscriber};
use tracing_subscriber::layer::{Context, Layer};

/// The services with a log, in the order the Logs page lists them. Each is
/// the name its lines carry (`service`) and, for the G4KLX programs, the
/// MQTT name its `<name>/log` topic starts with.
pub const SERVICES: [&str; 6] = [
    "mmdvm-host",
    "dmr-gateway",
    "ysf-gateway",
    "mmdvm-display",
    MOSQUITTO,
    FERROSPOT,
];
/// FerroSpot's own lines.
pub const FERROSPOT: &str = "ferrospot";
/// The embedded broker's lines.
pub const MOSQUITTO: &str = "mosquitto";

/// Lines kept per service.
pub const LINES_MAX: usize = 300;
/// Bytes of line data (JSON) kept per service. Long lines reach this before
/// [`LINES_MAX`], so all six services together hold at most 6 × 48 KiB =
/// 288 KiB of lines (decision 22's 128 MiB budget).
pub const BYTES_MAX: usize = 48 * 1024;
/// Longest line, in characters.
pub const LINE_MAX: usize = 512;
/// Lines a subscriber may fall behind before it skips ahead.
const CHANNEL_CAPACITY: usize = 256;

/// Log targets that never reach the `log` topic: the setup and recovery
/// codes (`auth::code`) are printed to the container log only, for whoever
/// can read it. A stream subscriber must not get them: a recovery code
/// signs in as a local admin (decision 35).
const CONSOLE_ONLY: [&str; 1] = ["ferrospot::auth::code"];

/// One service's history.
#[derive(Debug, Default)]
struct Ring {
    lines: VecDeque<(u64, Arc<str>)>,
    bytes: usize,
}

impl Ring {
    fn push(&mut self, t: u64, line: Arc<str>) {
        self.bytes += line.len();
        self.lines.push_back((t, line));
        while self.lines.len() > LINES_MAX || self.bytes > BYTES_MAX {
            // Never empty here: the bytes are the sum of what the ring holds.
            self.bytes -= self.lines.pop_front().map_or(0, |(_, old)| old.len());
        }
    }
}

#[derive(Debug)]
struct Sink {
    rings: Mutex<[Ring; SERVICES.len()]>,
    tx: broadcast::Sender<Arc<str>>,
}

fn sink() -> &'static Sink {
    static SINK: OnceLock<Sink> = OnceLock::new();
    SINK.get_or_init(|| Sink {
        rings: Mutex::new(Default::default()),
        tx: broadcast::channel(CHANNEL_CAPACITY).0,
    })
}

fn rings() -> std::sync::MutexGuard<'static, [Ring; SERVICES.len()]> {
    sink()
        .rings
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// New log lines, as JSON.
pub fn subscribe() -> broadcast::Receiver<Arc<str>> {
    sink().tx.subscribe()
}

/// Every line kept, oldest first (by time, then by arrival), as a JSON array.
pub fn recent() -> Value {
    let rings = rings();
    let mut all: Vec<&(u64, Arc<str>)> = rings.iter().flat_map(|r| r.lines.iter()).collect();
    // Stable: lines of one service keep their order.
    all.sort_by_key(|(t, _)| *t);
    Value::Array(
        all.into_iter()
            .filter_map(|(_, l)| serde_json::from_str(l).ok())
            .collect(),
    )
}

/// Bytes the histories hold, roughly, for the memory budget (decision 22).
#[cfg(test)]
pub fn approx_bytes() -> usize {
    approx_bytes_of(&*rings())
}

#[cfg(test)]
fn approx_bytes_of(rings: &[Ring]) -> usize {
    let per_line = std::mem::size_of::<(u64, Arc<str>)>() + 2 * std::mem::size_of::<usize>();
    rings
        .iter()
        .map(|r| r.bytes + r.lines.len() * per_line)
        .sum()
}

/// A log line's level, as the Logs page filters them.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Severity {
    Debug,
    Info,
    Warning,
    Error,
}

impl Severity {
    pub const fn name(self) -> &'static str {
        match self {
            Self::Debug => "debug",
            Self::Info => "info",
            Self::Warning => "warning",
            Self::Error => "error",
        }
    }
}

fn unix_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
}

/// Keep and send one line of `service` (one of [`SERVICES`]; others are
/// dropped, so a stray topic can't grow the store). The message is cleaned
/// and masked here.
pub fn publish(service: &str, level: Severity, message: &str, target: Option<&str>) {
    let Some(index) = SERVICES.iter().position(|s| *s == service) else {
        return;
    };
    let message = mask(&clean(message));
    if message.trim().is_empty() {
        return;
    }
    let t = unix_ms();
    let mut line = json!({
        "t": t,
        "service": service,
        "level": level.name(),
        "message": message,
    });
    if let Some(target) = target {
        line["target"] = Value::from(clean(target));
    }
    let line: Arc<str> = line.to_string().into();
    rings()[index].push(t, Arc::clone(&line));
    // No subscriber is not an error.
    let _ = sink().tx.send(line);
}

/// One `<service>/log` payload from a G4KLX program:
/// `W: 2026-12-19 16:40:00.123 text`. The level letter (Debug, Message,
/// Info, Warning, Error, Fatal) becomes the [`Severity`]; the prefix goes,
/// since the line gets the time it arrived (within milliseconds on the
/// local bus).
pub fn g4klx(service: &str, payload: &[u8]) {
    let text = String::from_utf8_lossy(payload);
    let level = match text.as_bytes() {
        [letter, b':', b' ', ..] => match letter {
            b'D' => Some(Severity::Debug),
            b'M' | b'I' => Some(Severity::Info),
            b'W' => Some(Severity::Warning),
            b'E' | b'F' => Some(Severity::Error),
            _ => None,
        },
        _ => None,
    };
    match level {
        Some(level) => publish(service, level, strip_timestamp(&text[3..]), None),
        None => publish(service, Severity::Info, &text, None),
    }
}

/// `2026-12-19 16:40:00.123 text` → `text`; anything else as it is.
pub(crate) fn strip_timestamp(text: &str) -> &str {
    let shape = b"0000-00-00 00:00:00.000 ";
    let bytes = text.as_bytes();
    let stamped = bytes.len() >= shape.len()
        && shape.iter().zip(bytes).all(|(want, got)| {
            if *want == b'0' {
                got.is_ascii_digit()
            } else {
                want == got
            }
        });
    if stamped { &text[shape.len()..] } else { text }
}

/// The level of `$SYS/broker/log/<X>`, the broker's own log.
fn mosquitto_level(letter: &str) -> Severity {
    match letter {
        "E" => Severity::Error,
        "W" => Severity::Warning,
        "N" | "I" => Severity::Info,
        _ => Severity::Debug,
    }
}

/// One line of the broker's log, `1766160000: New connection from …`
/// (`log_timestamp` puts the Unix time first). `letter` is the topic's last
/// level.
pub fn mosquitto(letter: &str, payload: &[u8]) {
    let text = String::from_utf8_lossy(payload);
    let rest = text
        .split_once(": ")
        .filter(|(stamp, _)| !stamp.is_empty() && stamp.bytes().all(|b| b.is_ascii_digit()))
        .map_or(&*text, |(_, rest)| rest);
    publish(MOSQUITTO, mosquitto_level(letter), rest, None);
}

/// Whether a field or key name says it holds a secret.
fn is_secret(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    [
        "pass",
        "secret",
        "token",
        "key",
        "credential",
        "cookie",
        "auth",
    ]
    .iter()
    .any(|s| name.contains(s))
}

fn clean(text: &str) -> String {
    text.chars()
        .filter(|c| !c.is_control())
        .take(LINE_MAX)
        .collect()
}

const REDACTED: &str = "<redacted>";

const fn is_word(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_' || c == '-'
}

/// Replace anything credential-like in a log line by `<redacted>`:
///
/// - a value after a secret-sounding key (see [`is_secret`]) and `=`, up to
///   the next space, `;`, `,`, `&` or quote: DMRGateway's `PASS=…;` options,
///   `password=…`, `api_key=…`;
/// - a value after such a key and `:`, up to the next `;` or `,` or the end
///   of the line: `Password: …`;
/// - the word after `Bearer`;
/// - the password in a URL's `user:password@`;
/// - the secret part of an `fsp_<keyid>_<secret>` API key.
///
/// It errs on the side of hiding too much: a log line is for finding a
/// fault, and none needs a credential for that.
pub fn mask(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    while i < chars.len() {
        if is_word(chars[i]) && (i == 0 || !is_word(chars[i - 1])) {
            let end = (i..chars.len())
                .find(|&j| !is_word(chars[j]))
                .unwrap_or(chars.len());
            let word: String = chars[i..end].iter().collect();
            i = end;
            if let Some((value_start, value_end)) = secret_value(&chars, end, &word) {
                out.push_str(&word);
                out.extend(&chars[end..value_start]);
                out.push_str(REDACTED);
                i = value_end;
            } else if word.len() > 13 && word.starts_with("fsp_") && word.as_bytes()[12] == b'_' {
                // fsp_<8-character key id>_<secret>: the public id stays.
                out.push_str(&word[..13]);
                out.push_str(REDACTED);
            } else {
                out.push_str(&word);
            }
            continue;
        }
        // `scheme://user:password@host`
        if chars[i..].starts_with(&[':', '/', '/']) {
            out.push_str("://");
            i += 3;
            let authority_end = (i..chars.len())
                .find(|&j| chars[j].is_whitespace() || chars[j] == '/')
                .unwrap_or(chars.len());
            if let Some(at) = (i..authority_end).rev().find(|&j| chars[j] == '@')
                && let Some(colon) = (i..at).find(|&j| chars[j] == ':')
            {
                out.extend(&chars[i..=colon]);
                out.push_str(REDACTED);
                i = at;
            }
            continue;
        }
        out.push(chars[i]);
        i += 1;
    }
    out
}

/// After `word`, which ends at `end`: when it names a secret and a value
/// follows, where the value starts and ends.
fn secret_value(chars: &[char], end: usize, word: &str) -> Option<(usize, usize)> {
    let bearer = word.eq_ignore_ascii_case("bearer");
    if !bearer && !is_secret(word) {
        return None;
    }
    let skip_spaces = |mut j: usize| {
        while chars.get(j) == Some(&' ') {
            j += 1;
        }
        j
    };
    let mut j = skip_spaces(end);
    let stops: &[char] = if bearer {
        if j == end {
            return None;
        }
        &[' ', ';', ',', '"', '\'']
    } else {
        let sep = *chars.get(j)?;
        if sep != '=' && sep != ':' {
            return None;
        }
        j = skip_spaces(j + 1);
        // A quoted value: the quotes stay, what is inside goes.
        if matches!(chars.get(j), Some('"' | '\'')) {
            j += 1;
        }
        if sep == ':' {
            &[';', ',']
        } else {
            &[' ', ';', ',', '&', '"', '\'']
        }
    };
    let value_end = (j..chars.len())
        .find(|&k| stops.contains(&chars[k]))
        .unwrap_or(chars.len());
    // `key: ` with nothing after it, or `PASS=;`: nothing to hide.
    (value_end > j).then_some((j, value_end))
}

#[derive(Default)]
struct Fields {
    message: String,
    rest: String,
}

impl Visit for Fields {
    fn record_debug(&mut self, field: &Field, value: &dyn std::fmt::Debug) {
        if field.name() == "message" {
            let _ = write!(self.message, "{value:?}");
        } else if is_secret(field.name()) {
            let _ = write!(self.rest, " {}={REDACTED}", field.name());
        } else {
            let _ = write!(self.rest, " {}={value:?}", field.name());
        }
    }

    fn record_str(&mut self, field: &Field, value: &str) {
        if field.name() == "message" {
            self.message.push_str(value);
        } else if is_secret(field.name()) {
            let _ = write!(self.rest, " {}={REDACTED}", field.name());
        } else {
            let _ = write!(self.rest, " {}={value}", field.name());
        }
    }
}

/// The `tracing` layer that feeds FerroSpot's own lines: info and up.
#[derive(Debug, Clone, Copy, Default)]
pub struct LogLayer;

impl<S: Subscriber> Layer<S> for LogLayer {
    fn on_event(&self, event: &Event<'_>, _ctx: Context<'_, S>) {
        let level = *event.metadata().level();
        if level > Level::INFO || CONSOLE_ONLY.contains(&event.metadata().target()) {
            return;
        }
        let mut fields = Fields::default();
        event.record(&mut fields);
        let severity = match level {
            Level::ERROR => Severity::Error,
            Level::WARN => Severity::Warning,
            _ => Severity::Info,
        };
        let message = format!("{}{}", fields.message, fields.rest);
        publish(
            FERROSPOT,
            severity,
            &message,
            Some(event.metadata().target()),
        );
    }
}

#[cfg(test)]
mod tests;

//! What `DStarGateway` logs about REF (`DPlus`) and links (#634). Its remote
//! control reports only the current links, so the rest comes from its log:
//! the `dstargateway-log` service (s6-log) copies every line to the
//! container log and keeps the newest ones in [`LOG_DIR`] (in memory, at most
//! about 768 KB), and the D-Star poller reads the new lines every few
//! seconds.
//!
//! The lines it reads, each `[YYYY-MM-DD HH:MM:SS] [INFO   ] <message>`, UTC,
//! as in the pinned gateway:
//!
//! - `Loaded N of M DPlus hosts from <file>`, once per host-file directory at
//!   start (`HostsFilesManager.cpp`), and `D-Plus: REF030<tab><address>` for
//!   each REF host the `DPlus` login server sends (`DPlusAuthenticator.cpp`).
//! - `D-Plus reply is OKRW` (`OKRO`: read-only, reflectors refuse the link),
//!   in the link exchange with a REF reflector (`ConnectData.cpp`).
//! - A link attempt: `Link command from … to R issued via …`, `Linking … to
//!   R`, `Relinking … to R`; its result: `<protocol> link to R established`,
//!   `… was refused`, `D-Plus NAK message received from R` (refused), `…
//!   has failed…` or `R is unknown, ignoring link request` (unreachable)
//!   (`RepeaterHandler.cpp`, `DPlusHandler.cpp`). An unlink or a switch to
//!   another reflector logs `… has failed to disconnect cleanly` and then
//!   `… has failed` for the old reflector when its reply is lost; neither
//!   counts (`Unlinking … from R` marks an unlink; `failure()`).
//!
//! The banner line (`… Copyright (C) …`) starts a new gateway run.

use std::collections::{BTreeMap, BTreeSet};
use std::io::{Read as _, Seek as _, SeekFrom};
use std::path::{Path, PathBuf};

use serde::Serialize;

/// s6-log's directory for the gateway's log (`dstargateway-log/run`).
pub const LOG_DIR: &str = "/run/ferrospot/dstargateway/log";

/// How long after the host files load a REF count of zero still waits for
/// the login server's list (it usually arrives within a few seconds).
const LOGIN_GRACE_MS: u64 = 60_000;

/// At most this much of the log is read per poll, so a flood can't hold
/// the poller or memory (s6-log keeps 256 KB per file).
const MAX_READ: u64 = 512 * 1024;

/// The result of a link attempt.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Outcome {
    Linking,
    Linked,
    /// The reflector said no (`NAK`, e.g. after a read-only `OKRO` login).
    Refused,
    /// No answer, or the reflector isn't in the host files.
    Unreachable,
}

/// The last link attempt.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Attempt {
    /// As D-Star radios write it, e.g. `REF030 C`.
    pub reflector: String,
    pub result: Outcome,
    /// The log line's time, milliseconds since the epoch.
    pub at_ms: u64,
}

/// What the dashboard and the config status read (`dstar_gateway`).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct GatewayStatus {
    /// REF hosts the gateway has: host-file entries plus the login server's.
    /// `None` while unknown (`DPlus` off, or still waiting for the login
    /// server, [`LOGIN_GRACE_MS`]).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ref_hosts: Option<usize>,
    /// The last `DPlus` reply (`OKRW`, `OKRO`, …), if one came.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dplus_reply: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_attempt: Option<Attempt>,
}

/// The parsed state of one gateway run.
#[derive(Debug, Default)]
pub struct Parser {
    /// `DPlus` host file → entries loaded.
    files: BTreeMap<String, usize>,
    /// When the first `DPlus` host file loaded.
    files_at_ms: Option<u64>,
    /// REF names the login server sent.
    login: BTreeSet<String>,
    dplus_reply: Option<String>,
    last_attempt: Option<Attempt>,
    /// The reflector the last `Unlinking … from R` named, until the next
    /// link attempt: its failure lines are the unlink's, not the attempt's.
    unlinked: Option<String>,
}

impl Parser {
    /// Take one log line.
    pub fn line(&mut self, line: &str) {
        let (at_ms, msg) = split(line);
        if msg.contains(" Copyright (C) ") {
            *self = Self::default();
        } else if let Some(rest) = msg.strip_prefix("Loaded ") {
            self.loaded(rest, at_ms);
        } else if let Some((name, addr)) = msg
            .strip_prefix("D-Plus: ")
            .and_then(|r| r.split_once('\t'))
        {
            if name.starts_with("REF") && !addr.trim().is_empty() {
                self.login.insert(name.trim().to_owned());
            }
        } else if let Some(reply) = msg.strip_prefix("D-Plus reply is ") {
            let reply: String = reply
                .chars()
                .take(4)
                .filter(char::is_ascii_alphanumeric)
                .collect();
            if !reply.is_empty() {
                self.dplus_reply = Some(reply);
            }
        } else if let Some(r) = unlinking(msg) {
            self.unlinked = Some(r.to_owned());
        } else if let Some((r, named)) = failure(msg)
            && let Some(at_ms) = at_ms
        {
            if self.unlinked.as_deref() != Some(r)
                && self
                    .last_attempt
                    .as_ref()
                    .map_or(named, |a| a.reflector == r)
            {
                self.attempt(r, Outcome::Unreachable, at_ms);
            }
        } else if let Some((r, result)) = attempt(msg)
            && let Some(at_ms) = at_ms
        {
            if result == Outcome::Linking {
                self.unlinked = None;
            }
            self.attempt(r, result, at_ms);
        }
    }

    fn attempt(&mut self, reflector: &str, result: Outcome, at_ms: u64) {
        self.last_attempt = Some(Attempt {
            reflector: reflector.to_owned(),
            result,
            at_ms,
        });
    }

    /// `N of M DPlus hosts from <file>`.
    fn loaded(&mut self, rest: &str, at_ms: Option<u64>) {
        let Some((n, tail)) = rest.split_once(" of ") else {
            return;
        };
        let Some((_, file)) = tail.split_once(" DPlus hosts from ") else {
            return;
        };
        if let Ok(n) = n.parse() {
            self.files.insert(file.trim().to_owned(), n);
            self.files_at_ms = self.files_at_ms.or(at_ms);
        }
    }

    /// The status at `now_ms`.
    #[must_use]
    pub fn status(&self, now_ms: u64) -> GatewayStatus {
        let count = self.files.values().sum::<usize>() + self.login.len();
        let ref_hosts = match self.files_at_ms {
            _ if count > 0 => Some(count),
            Some(at) if now_ms.saturating_sub(at) >= LOGIN_GRACE_MS => Some(0),
            _ => None,
        };
        GatewayStatus {
            ref_hosts,
            dplus_reply: self.dplus_reply.clone(),
            last_attempt: self.last_attempt.clone(),
        }
    }
}

/// A link attempt or its result, with the reflector.
fn attempt(msg: &str) -> Option<(&str, Outcome)> {
    let (r, result) = if let Some(rest) = msg.strip_prefix("Link command from ") {
        let (_, tail) = rest.split_once(" to ")?;
        let (r, _) = tail.split_once(" issued via ")?;
        (r, Outcome::Linking)
    } else if msg.starts_with("Linking ") || msg.starts_with("Relinking ") {
        (msg.rsplit_once(" to ")?.1, Outcome::Linking)
    } else if let Some(r) = msg.strip_prefix("D-Plus NAK message received from ") {
        (r, Outcome::Refused)
    } else if let Some(r) = msg.strip_suffix(" is unknown, ignoring link request") {
        (r, Outcome::Unreachable)
    } else {
        let rest = link_to(msg)?;
        if let Some(r) = rest.strip_suffix(" established") {
            (r, Outcome::Linked)
        } else {
            (rest.strip_suffix(" was refused")?, Outcome::Refused)
        }
    };
    Some((reflector(r)?, result))
}

/// `<protocol> link to R has failed…` → (R, whether the line names the
/// cause). Not `… has failed to disconnect cleanly`: that is an unlink whose
/// reply got lost. The bare `… has failed` is also what the gateway logs for
/// a reflector it was no longer linked to (`linkFailed()` after an unlink or
/// a switch), so the parser counts it only for the current attempt's
/// reflector.
fn failure(msg: &str) -> Option<(&str, bool)> {
    let (r, cause) = link_to(msg)?.split_once(" has failed")?;
    (cause != " to disconnect cleanly").then_some(())?;
    Some((reflector(r)?, !cause.is_empty()))
}

/// `Unlinking <repeater> from R` (`RepeaterHandler::link()` with no
/// reflector) → R. Not the handlers' own `Unlinking from …` lines.
fn unlinking(msg: &str) -> Option<&str> {
    let rest = msg.strip_prefix("Unlinking ")?;
    if rest.starts_with("from ") {
        return None;
    }
    reflector(rest.rsplit_once(" from ")?.1)
}

/// The text after `<protocol> link to `.
fn link_to(msg: &str) -> Option<&str> {
    ["DExtra link to ", "D-Plus link to ", "DCS link to "]
        .iter()
        .find_map(|p| msg.strip_prefix(p))
}

/// A reflector as the gateway writes it (`REF030 C`): at most 8 printable
/// ASCII characters, trimmed.
fn reflector(r: &str) -> Option<&str> {
    let r = r.trim();
    (!r.is_empty() && r.len() <= 8 && r.bytes().all(|b| b.is_ascii_graphic() || b == b' '))
        .then_some(r)
}

/// `[YYYY-MM-DD HH:MM:SS] [LEVEL  ] message` → (time, message). A line
/// without the prefix is all message, with no time.
fn split(line: &str) -> (Option<u64>, &str) {
    let line = line.trim_end();
    let Some(rest) = line.strip_prefix('[') else {
        return (None, line);
    };
    let Some((ts, rest)) = rest.split_once("] ") else {
        return (None, line);
    };
    let msg = rest
        .strip_prefix('[')
        .and_then(|r| r.split_once("] "))
        .map_or(rest, |(_, m)| m);
    (unix_ms(ts), msg)
}

/// `YYYY-MM-DD HH:MM:SS` (UTC) → milliseconds since the epoch.
fn unix_ms(ts: &str) -> Option<u64> {
    let (date, time) = ts.split_once(' ')?;
    let num = |s: &str, len: usize| {
        (s.len() == len && s.bytes().all(|c| c.is_ascii_digit()))
            .then(|| s.parse::<i64>().ok())
            .flatten()
    };
    let mut date = date.split('-');
    let year = num(date.next()?, 4)?;
    let month = num(date.next()?, 2)?;
    let day = num(date.next()?, 2)?;
    let mut time = time.split(':');
    let hour = num(time.next()?, 2)?;
    let minute = num(time.next()?, 2)?;
    let second = num(time.next()?, 2)?;
    let ok = date.next().is_none()
        && time.next().is_none()
        && (1..=12).contains(&month)
        && (1..=31).contains(&day)
        && hour < 24
        && minute < 60
        && second <= 60;
    if !ok {
        return None;
    }
    // Days from civil (Howard Hinnant's algorithm).
    let year = if month <= 2 { year - 1 } else { year };
    let era = year.div_euclid(400);
    let yoe = year - era * 400;
    let doy = (153 * ((month + 9) % 12) + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    let secs = days * 86_400 + hour * 3600 + minute * 60 + second;
    u64::try_from(secs).ok().map(|s| s * 1000)
}

/// Reads the new lines of s6-log's `current` file into a [`Parser`]. It
/// keeps the file open, so when s6-log rotates it (a new `current`), it
/// first reads the rest of the old one, then the new one from the top. A
/// file shorter than what was read starts over at the top.
#[derive(Debug)]
pub struct Tail {
    path: PathBuf,
    /// The file read so far, and its inode.
    file: Option<std::fs::File>,
    inode: Option<u64>,
    offset: u64,
    /// A line not ended yet.
    partial: Vec<u8>,
    pub parser: Parser,
}

impl Tail {
    #[must_use]
    pub fn new(dir: &Path) -> Self {
        Self {
            path: dir.join("current"),
            file: None,
            inode: None,
            offset: 0,
            partial: Vec::new(),
            parser: Parser::default(),
        }
    }

    /// Read what's new. A missing file reads as nothing new.
    pub fn poll(&mut self) {
        use std::os::unix::fs::MetadataExt as _;
        if let Ok(file) = std::fs::File::open(&self.path) {
            let inode = file.metadata().ok().map(|m| m.ino());
            if inode != self.inode {
                self.read();
                self.file = Some(file);
                self.inode = inode;
                self.offset = 0;
                self.partial.clear();
            }
        }
        self.read();
    }

    /// Read the open file from the offset.
    fn read(&mut self) {
        let Some(file) = self.file.as_mut() else {
            return;
        };
        if file.metadata().map_or(0, |m| m.len()) < self.offset {
            self.offset = 0;
            self.partial.clear();
        }
        // A read error (say, a directory in its place) reads as nothing.
        let mut buf = Vec::new();
        let read = file
            .seek(SeekFrom::Start(self.offset))
            .and_then(|_| file.by_ref().take(MAX_READ).read_to_end(&mut buf))
            .unwrap_or(0);
        self.offset += read as u64;
        self.partial.extend_from_slice(&buf);
        let Some(end) = self.partial.iter().rposition(|&b| b == b'\n') else {
            if self.partial.len() > 4096 {
                self.partial.clear();
            }
            return;
        };
        let done: Vec<u8> = self.partial.drain(..=end).collect();
        for line in String::from_utf8_lossy(&done).lines() {
            self.parser.line(line);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 2026-12-22 19:29:27 UTC.
    const T: u64 = 1_797_967_767_000;

    fn parsed(lines: &[&str]) -> Parser {
        let mut p = Parser::default();
        for l in lines {
            p.line(l);
        }
        p
    }

    #[test]
    fn log_times_are_utc() {
        assert_eq!(unix_ms("2026-12-22 19:29:27"), Some(T));
        assert_eq!(unix_ms("1970-01-01 00:00:00"), Some(0));
        assert_eq!(unix_ms("2024-02-29 00:00:00"), Some(1_709_164_800_000));
        for bad in [
            "2026-13-01 00:00:00",
            "2026-12-22T19:29:27",
            "x",
            "2026-12-22 25:00:00",
        ] {
            assert_eq!(unix_ms(bad), None, "{bad}");
        }
        assert_eq!(split("no prefix"), (None, "no prefix"));
        assert_eq!(split("[nope"), (None, "[nope"));
        assert_eq!(split("[2026-12-22 19:29:27] msg"), (Some(T), "msg"));
    }

    #[test]
    fn a_refused_link_after_a_read_only_reply() {
        // rig-zero's journal, 2026-12-22 (#634).
        let p = parsed(&[
            "[2026-12-22 19:29:27] [INFO   ] Link command from NZ0P   B to REF030 C issued via UR Call by NZ0P",
            "[2026-12-22 19:29:28] [INFO   ] D-Plus reply is OKRO",
            "[2026-12-22 19:29:28] [INFO   ] D-Plus NAK message received from REF030 C",
            "[2026-12-22 19:29:28] [INFO   ] D-Plus link to REF030 C was refused",
        ]);
        let s = p.status(T);
        assert_eq!(s.dplus_reply.as_deref(), Some("OKRO"));
        let a = s.last_attempt.unwrap();
        assert_eq!(
            (a.reflector.as_str(), a.result, a.at_ms),
            ("REF030 C", Outcome::Refused, T + 1000)
        );
        assert_eq!(s.ref_hosts, None, "DPlus host files not reported");
    }

    #[test]
    fn link_results() {
        use Outcome as O;
        let at = "[2026-12-22 19:29:27] [INFO   ] ";
        // Every line names reflector XRF757 C.
        for (msg, result) in [
            ("Linking N0CALL B to XRF757 C", O::Linking),
            ("Linking N0CALL B at startup to XRF757 C", O::Linking),
            ("Relinking N0CALL B from DCS001 A to XRF757 C", O::Linking),
            ("DExtra link to XRF757 C established", O::Linked),
            ("D-Plus link to XRF757 C established", O::Linked),
            ("DCS link to XRF757 C was refused", O::Refused),
            (
                "D-Plus link to XRF757 C has failed to connect",
                O::Unreachable,
            ),
            (
                "DExtra link to XRF757 C has failed, relinking",
                O::Unreachable,
            ),
            ("XRF757 C is unknown, ignoring link request", O::Unreachable),
        ] {
            let a = parsed(&[&format!("{at}{msg}")]).status(T).last_attempt;
            let a = a.unwrap();
            assert_eq!(
                (a.reflector.as_str(), a.result),
                ("XRF757 C", result),
                "{msg}"
            );
        }
        // Not attempts: an incoming dongle, a line without a time, others.
        for msg in [
            format!("{at}D-Plus dongle link to REF030 C has started"),
            "D-Plus link to REF030 C established".to_owned(),
            format!("{at}Link command from N0CALL B"),
            format!("{at}Unlinking N0CALL B from XRF757 C"),
            // Only for the current attempt's reflector (none known here).
            format!("{at}D-Plus link to XRF757 C has failed"),
            format!("{at}D-Plus link to XRF757 C has failed to disconnect cleanly"),
            // Not a reflector name: too long, a control character, empty.
            format!("{at}Linking N0CALL B to XRF757 CX"),
            format!("{at}DCS link to XRF\u{7}57 C established"),
            format!("{at}DCS link to  established"),
        ] {
            assert_eq!(parsed(&[&msg]).status(T).last_attempt, None, "{msg}");
        }
    }

    /// Builds `[2026-12-22 19:29:<s>] [INFO   ] <msg>` lines.
    fn at(s: u64, msg: &str) -> String {
        format!("[2026-12-22 19:29:{s:02}] [INFO   ] {msg}")
    }

    fn last(lines: &[String]) -> Option<(String, Outcome, u64)> {
        let refs: Vec<&str> = lines.iter().map(String::as_str).collect();
        parsed(&refs)
            .status(T)
            .last_attempt
            .map(|a| (a.reflector, a.result, a.at_ms))
    }

    #[test]
    fn an_unlink_whose_reply_got_lost_is_not_a_failure() {
        // RepeaterHandler::link() logs the unlink; DPlusHandler's poll timer
        // then logs "failed to disconnect cleanly" and linkFailed() a bare
        // "has failed", as the repeater is no longer linked (LS_NONE).
        let lines = [
            at(27, "Linking N0CALL B to REF030 C"),
            at(28, "D-Plus link to REF030 C established"),
            at(40, "Unlinking N0CALL B from REF030 C"),
            at(40, "Unlinking from D-Plus reflector or dongle REF030 C"),
            at(
                50,
                "D-Plus link to REF030 C has failed to disconnect cleanly",
            ),
            at(50, "D-Plus link to REF030 C has failed"),
        ];
        let linked = Some(("REF030 C".to_owned(), Outcome::Linked, T + 1000));
        assert_eq!(last(&lines), linked);
        // A new link to the same reflector counts its failures again.
        let mut relink = lines.to_vec();
        relink.push(at(55, "Linking N0CALL B to REF030 C"));
        relink.push(at(57, "D-Plus link to REF030 C has failed to connect"));
        assert_eq!(
            last(&relink),
            Some(("REF030 C".to_owned(), Outcome::Unreachable, T + 30_000))
        );
    }

    #[test]
    fn the_old_reflector_failing_after_a_switch_is_not_the_attempt() {
        // link() to another reflector unlinks the old one (UNLINKING), whose
        // lost reply then fails it in linkFailed()'s "linked to something
        // else in the meantime" branch.
        let lines = [
            at(20, "D-Plus link to REF030 C established"),
            at(
                27,
                "Link command from NZ0P   B to REF001 C issued via UR Call by NZ0P",
            ),
            at(27, "Linking NZ0P   B to REF001 C"),
            at(27, "Unlinking from D-Plus reflector or dongle REF030 C"),
            at(28, "D-Plus link to REF001 C established"),
            at(
                37,
                "D-Plus link to REF030 C has failed to disconnect cleanly",
            ),
            at(37, "D-Plus link to REF030 C has failed"),
        ];
        assert_eq!(
            last(&lines),
            Some(("REF001 C".to_owned(), Outcome::Linked, T + 1000))
        );
        // The current reflector's own failures still count.
        for cause in ["", " (poll inactivity)", ", relinking", " to connect"] {
            let mut l = lines.to_vec();
            l.push(at(
                40,
                &format!("D-Plus link to REF001 C has failed{cause}"),
            ));
            assert_eq!(
                last(&l),
                Some(("REF001 C".to_owned(), Outcome::Unreachable, T + 13_000)),
                "{cause}"
            );
        }
    }

    #[test]
    fn dplus_replies() {
        let ok = parsed(&[
            "[2026-12-22 19:29:27] [INFO   ] D-Plus reply is OKRO",
            "[2026-12-22 19:29:28] [INFO   ] D-Plus reply is OKRW\n",
        ]);
        assert_eq!(
            ok.status(T).dplus_reply.as_deref(),
            Some("OKRW"),
            "the newest wins"
        );
        let odd = parsed(&["[2026-12-22 19:29:27] [INFO   ] D-Plus reply is \u{1}"]);
        assert_eq!(odd.status(T).dplus_reply, None);
    }

    #[test]
    fn ref_hosts_count_files_and_the_login_server() {
        let mut p = parsed(&[
            "[2026-12-22 19:29:27] [INFO   ] Loaded 0 of 0 DPlus hosts from /run/ferrospot/dstargateway/hosts//DPlus_Hosts.txt",
            "[2026-12-22 19:29:27] [INFO   ] Loaded 0 of 0 DPlus hosts from /config/dstar-hosts//DPlus_Hosts.txt",
            "[2026-12-22 19:29:27] [INFO   ] Loaded 3 of 3 DExtra hosts from /config/dstar-hosts//DExtra_Hosts.txt",
            "[2026-12-22 19:29:27] [INFO   ] Loaded junk",
            "[2026-12-22 19:29:27] [INFO   ] Loaded x of 1 DPlus hosts from f",
        ]);
        assert_eq!(p.status(T).ref_hosts, None, "waits for the login server");
        assert_eq!(p.status(T + LOGIN_GRACE_MS).ref_hosts, Some(0));
        // The login server's list: only REF names with an address, once each.
        for l in [
            "D-Plus: REF030\t45.79.43.161",
            "D-Plus: REF030\t45.79.43.161",
            "D-Plus: REF080\t ",
            "D-Plus: DCS001\t192.0.2.1",
            "D-Plus: nonsense",
        ] {
            p.line(&format!("[2026-12-22 19:29:28] [INFO   ] {l}"));
        }
        assert_eq!(p.status(T).ref_hosts, Some(1));
        // A custom host file counts too; a new run starts over.
        p.line("[2026-12-22 19:30:00] [INFO   ] Loaded 2 of 2 DPlus hosts from /config/dstar-hosts//DPlus_Hosts.txt");
        assert_eq!(p.status(T).ref_hosts, Some(3));
        p.line("[2026-12-22 19:31:00] [INFO   ] DStarGateway - 0.7 Copyright (C) F4FXL");
        assert_eq!(p.status(T + LOGIN_GRACE_MS * 9), GatewayStatus::default());
    }

    #[test]
    fn the_tail_reads_new_lines_and_follows_rotation() {
        let dir = std::env::temp_dir().join(format!("fsp-dstarlog-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let cur = dir.join("current");
        let mut t = Tail::new(&dir);
        t.poll(); // no file yet
        std::fs::write(&cur, "[2026-12-22 19:29:28] [INFO   ] D-Plus reply is OKRO\n[2026-12-22 19:29:28] [INFO   ] D-Plus link to REF030 C was ").unwrap();
        t.poll();
        assert_eq!(t.parser.status(T).dplus_reply.as_deref(), Some("OKRO"));
        assert_eq!(t.parser.status(T).last_attempt, None, "half a line waits");
        let mut f = std::fs::OpenOptions::new().append(true).open(&cur).unwrap();
        std::io::Write::write_all(&mut f, b"refused\n").unwrap();
        t.poll();
        assert_eq!(
            t.parser.status(T).last_attempt.unwrap().result,
            Outcome::Refused
        );
        // Rotated: a new, shorter file.
        std::fs::write(
            &cur,
            "[2026-12-22 19:29:30] [INFO   ] D-Plus reply is OKRW\n",
        )
        .unwrap();
        t.poll();
        assert_eq!(t.parser.status(T).dplus_reply.as_deref(), Some("OKRW"));
        // Rotated into a new file that is already longer: read from its top.
        let next = dir.join("next");
        let long = format!(
            "{}[2026-12-22 19:29:31] [INFO   ] D-Plus reply is OKRO\n",
            "#\n".repeat(40)
        );
        std::fs::write(&next, long).unwrap();
        // The old file got one more line after the last poll.
        let mut f = std::fs::OpenOptions::new().append(true).open(&cur).unwrap();
        std::io::Write::write_all(
            &mut f,
            b"[2026-12-22 19:29:30] [INFO   ] Loaded 2 of 2 DPlus hosts from f\n",
        )
        .unwrap();
        std::fs::rename(&next, &cur).unwrap();
        t.poll();
        assert_eq!(t.parser.status(T).dplus_reply.as_deref(), Some("OKRO"));
        assert_eq!(t.parser.status(T).ref_hosts, Some(2), "the old file's rest");
        // A line that never ends is dropped once it is too long.
        std::fs::write(&cur, vec![b'x'; 5000]).unwrap();
        t.offset = 0;
        t.poll();
        assert_eq!(t.partial.len(), 0);
        // A directory where the file should be reads as nothing.
        std::fs::remove_file(&cur).unwrap();
        std::fs::create_dir(&cur).unwrap();
        t.poll();
        assert_eq!(t.parser.status(T).dplus_reply.as_deref(), Some("OKRO"));
        std::fs::remove_dir_all(&dir).unwrap();
    }
}

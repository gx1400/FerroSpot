//! The tolerant reader for the legacy G4KLX INI layout in backups (#493).
//!
//! It reads lines the way the G4KLX `Conf.cpp` parsers do (see [`crate::ini`]):
//! a value that starts and ends with `"` loses that one pair and is kept
//! verbatim; any other value is cut at the first `#` and loses trailing
//! spaces and tabs. On top of that it is tolerant where backups vary:
//!
//! - a UTF-8 BOM, CRLF line ends, blank lines, and comment lines starting
//!   with `#` or `;` (after any indentation);
//! - spaces around `=`, or a space instead of it (`Key Value`), as G4KLX's
//!   `strtok` split allows;
//! - keys before the first `[Section]` belong to the file's unnamed section,
//!   which is how the flat files (`ircddbgateway`, `starnetserver`,
//!   `timeserver`) are read;
//! - a header whose name was seen before continues that section, as
//!   MMDVM-Host does with a second `[General]`;
//! - `Key=` is kept with an empty value, for the report.
//!
//! **Lines that aren't `Key=Value`:** G4KLX skips a line with no value
//! (`Conf.cpp`, `strtok` finds none). A line with no key (`=x`), or with
//! neither `=` nor a value (`Bare`, `Password:x`, a bare token in a `*.key`
//! file), is skipped too. Only its line number is kept
//! ([`IniFile::skipped`]): its text may be a secret, and keys are shown.
//!
//! **Repeatable keys:** DMRGateway reads its rewrite rules by name prefix
//! (`strncmp(key, "TGRewrite", 9)`, case-sensitive), so `TGRewrite0`,
//! `TGRewrite1` … are separate entries in file order ([`FAMILIES`]). Any
//! other repeated key: the last non-empty one wins, as an empty repeat is a
//! line G4KLX skips, and [`IniFile::duplicates`] lists every repeat.
//!
//! **Refusals** name the file and line, never the line's text: a file over
//! 64 KiB, text that isn't UTF-8, a line over 500 bytes (G4KLX's read
//! buffer, which would split it into two lines), or a control character
//! other than tab outside a comment.
//!
//! **Secrets** are marked as they are read ([`Entry::is_secret`]) and
//! redacted in `Debug`, so no later step can log them by accident.

use std::fmt;

/// Largest file the reader accepts, in bytes.
pub const MAX_FILE_BYTES: usize = 64 * 1024;
/// Longest line the reader accepts, in bytes, without its line end.
pub const MAX_LINE_BYTES: usize = 500;

/// DMRGateway's repeatable keys: every key starting with one of these is an
/// entry of its own (`Conf.cpp`, `strncmp` on the prefix).
pub const FAMILIES: [&str; 8] = [
    "TGRewrite",
    "PCRewrite",
    "TypeRewrite",
    "SrcRewrite",
    "TGDynRewrite",
    "IdRewrite",
    "PassAllTG",
    "PassAllPC",
];

/// Why a file was refused. Holds the file name and line, never its text.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum ReadError {
    #[error("{file:?} is larger than 64 KiB")]
    TooLarge { file: String },
    #[error("{file:?} line {line}: not UTF-8 text")]
    NotUtf8 { file: String, line: usize },
    #[error("{file:?} line {line}: longer than {MAX_LINE_BYTES} bytes")]
    LineTooLong { file: String, line: usize },
    #[error("{file:?} line {line}: contains a control character")]
    ControlChar { file: String, line: usize },
}

/// One `Key=Value` line.
#[derive(Clone, PartialEq, Eq)]
pub struct Entry {
    key: String,
    value: String,
    line: usize,
    secret: bool,
}

impl Entry {
    #[must_use]
    pub fn key(&self) -> &str {
        &self.key
    }

    /// The value as the G4KLX programs read it. Check [`Self::is_secret`]
    /// before it goes anywhere but the config.
    #[must_use]
    pub fn value(&self) -> &str {
        &self.value
    }

    /// The line it was read from (1-based); for a repeated key, the line
    /// whose value is kept.
    #[must_use]
    pub fn line(&self) -> usize {
        self.line
    }

    /// A password, key or token: never shown, logged or returned (NFR-4).
    #[must_use]
    pub fn is_secret(&self) -> bool {
        self.secret
    }
}

impl fmt::Debug for Entry {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let value: &dyn fmt::Debug = if self.secret {
            &"<redacted>"
        } else {
            &self.value
        };
        f.debug_struct("Entry")
            .field("key", &self.key)
            .field("value", value)
            .field("line", &self.line)
            .finish()
    }
}

/// A `[Section]`, or the unnamed part before the first header (`None`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Section {
    name: Option<String>,
    entries: Vec<Entry>,
}

impl Section {
    #[must_use]
    pub fn name(&self) -> Option<&str> {
        self.name.as_deref()
    }

    /// Entries in file order.
    #[must_use]
    pub fn entries(&self) -> &[Entry] {
        &self.entries
    }

    /// The entry named exactly `key` (the first one, for a repeatable key).
    #[must_use]
    pub fn get(&self, key: &str) -> Option<&Entry> {
        self.entries.iter().find(|e| e.key == key)
    }
}

/// A repeated ordinary key, found on `line` after `earlier_line`.
///
/// Usually the value from `line` replaced `earlier_line`'s. When the repeat
/// on `line` is empty (`Key=`), `kept_earlier` is `true`: G4KLX skips that
/// line, so the value and line from `earlier_line` stay.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Duplicate {
    pub section: Option<String>,
    pub key: String,
    pub line: usize,
    pub earlier_line: usize,
    pub kept_earlier: bool,
}

/// One file of a backup, read.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IniFile {
    name: String,
    sections: Vec<Section>,
    duplicates: Vec<Duplicate>,
    skipped: Vec<usize>,
}

impl IniFile {
    /// The name the file had in the backup, e.g. `mmdvmhost`.
    #[must_use]
    pub fn name(&self) -> &str {
        &self.name
    }

    /// Sections in the order they first appear.
    #[must_use]
    pub fn sections(&self) -> &[Section] {
        &self.sections
    }

    /// The section named exactly `name`; `None` for the unnamed part.
    #[must_use]
    pub fn section(&self, name: Option<&str>) -> Option<&Section> {
        self.sections.iter().find(|s| s.name.as_deref() == name)
    }

    /// Repeated ordinary keys, in file order.
    #[must_use]
    pub fn duplicates(&self) -> &[Duplicate] {
        &self.duplicates
    }

    /// Lines skipped as not `Key=Value` (1-based, in file order). Their
    /// text is not kept.
    #[must_use]
    pub fn skipped(&self) -> &[usize] {
        &self.skipped
    }
}

/// Read one file of a backup. `name` is the file's name in the backup; a
/// name ending in `.key` (Pi-Star's API key files) makes every value secret.
pub fn read(name: &str, bytes: &[u8]) -> Result<IniFile, ReadError> {
    let file = || name.to_owned();
    if bytes.len() > MAX_FILE_BYTES {
        return Err(ReadError::TooLarge { file: file() });
    }
    let bytes = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes);
    let text = std::str::from_utf8(bytes).map_err(|e| ReadError::NotUtf8 {
        file: file(),
        line: line_at(bytes, e.valid_up_to()),
    })?;
    let key_file = std::path::Path::new(name)
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("key"));
    let mut sections: Vec<Section> = Vec::new();
    let mut duplicates = Vec::new();
    let mut skipped = Vec::new();
    let mut current: Option<&str> = None;
    for (index, raw) in text.split('\n').enumerate() {
        let line = index + 1;
        let raw = raw.strip_suffix('\r').unwrap_or(raw);
        if raw.len() > MAX_LINE_BYTES {
            return Err(ReadError::LineTooLong { file: file(), line });
        }
        let text = raw.trim_start_matches([' ', '\t']);
        if text.is_empty() || text.starts_with(['#', ';']) {
            continue;
        }
        if text.chars().any(|c| c.is_control() && c != '\t') {
            return Err(ReadError::ControlChar { file: file(), line });
        }
        if let Some(header) = text.strip_prefix('[') {
            let name = header
                .split_once(']')
                .map_or(header, |(name, _)| name)
                .trim();
            section_mut(&mut sections, Some(name));
            current = Some(name);
            continue;
        }
        let Some((key, value)) = split(text) else {
            skipped.push(line);
            continue;
        };
        let section = section_mut(&mut sections, current);
        let existing = section.entries.iter_mut().find(|e| e.key == key);
        match existing {
            Some(old) if !is_family(key) => {
                let kept_earlier = value.is_empty();
                duplicates.push(Duplicate {
                    section: current.map(str::to_owned),
                    key: key.to_owned(),
                    line,
                    earlier_line: old.line,
                    kept_earlier,
                });
                if !kept_earlier {
                    value.clone_into(&mut old.value);
                    old.line = line;
                }
            }
            _ => section.entries.push(Entry {
                key: key.to_owned(),
                value: value.to_owned(),
                line,
                secret: key_file || is_secret_key(key),
            }),
        }
    }
    Ok(IniFile {
        name: file(),
        sections,
        duplicates,
        skipped,
    })
}

/// The 1-based line holding byte `pos`.
fn line_at(bytes: &[u8], pos: usize) -> usize {
    bytes[..pos].split(|&b| b == b'\n').count()
}

fn section_mut<'a>(sections: &'a mut Vec<Section>, name: Option<&str>) -> &'a mut Section {
    if let Some(index) = sections.iter().position(|s| s.name.as_deref() == name) {
        return &mut sections[index];
    }
    sections.push(Section {
        name: name.map(str::to_owned),
        entries: Vec::new(),
    });
    let last = sections.len() - 1;
    &mut sections[last]
}

/// `Key=Value` → key and value as G4KLX reads them; `None` without a key,
/// or without both an `=` and a value.
fn split(text: &str) -> Option<(&str, &str)> {
    let end = text.find([' ', '\t', '=']).unwrap_or(text.len());
    let (key, rest) = text.split_at(end);
    if key.is_empty() {
        return None;
    }
    let rest = rest.trim_start_matches([' ', '\t']);
    let (has_eq, rest) = match rest.strip_prefix('=') {
        Some(rest) => (true, rest),
        None => (false, rest),
    };
    let raw = rest.trim_start_matches([' ', '\t']);
    let value = if raw.len() > 1 && raw.starts_with('"') && raw.ends_with('"') {
        &raw[1..raw.len() - 1]
    } else {
        let uncommented = raw.split_once('#').map_or(raw, |(value, _)| value);
        uncommented.trim_end_matches([' ', '\t'])
    };
    if !has_eq && value.is_empty() {
        return None;
    }
    Some((key, value))
}

fn is_family(key: &str) -> bool {
    FAMILIES.iter().any(|prefix| key.starts_with(prefix))
}

/// Network and APRS passwords, DMR `Options`, ircDDB and remote passwords,
/// API and DAPNET keys, Wi-Fi keys. Matched loosely: a false positive only
/// hides a value, a miss would show one.
fn is_secret_key(key: &str) -> bool {
    let key = key.to_ascii_lowercase();
    key.contains("password")
        || key.contains("passphrase")
        || matches!(key.as_str(), "options" | "psk" | "apikey" | "authkey")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn values(file: &IniFile, section: Option<&str>) -> Vec<(String, String)> {
        let section = file.section(section).expect("section");
        section
            .entries()
            .iter()
            .map(|e| (e.key().to_owned(), e.value().to_owned()))
            .collect()
    }

    fn pairs(list: &[(&str, &str)]) -> Vec<(String, String)> {
        list.iter()
            .map(|(k, v)| ((*k).to_owned(), (*v).to_owned()))
            .collect()
    }

    #[test]
    fn reads_values_the_way_g4klx_does() {
        let text = "\u{feff}# MMDVMHost\r\n[General]\r\nCallsign=N0CALL\r\n\r\n  ; note\r\n\
            Id = 1234567 # comment\r\nDuplex\t=\t0\t\r\nTimeout 180\r\n\
            Quoted=\"a # b \"\r\nOneQuote=\"\r\nEmpty=\r\nBare\r\n=orphan\r\n\
            [Info] # where\r\nLocation=\"Here\" \r\n[Open\r\n  Key=v";
        let file = read("mmdvmhost", text.as_bytes()).unwrap();
        assert_eq!(file.name(), "mmdvmhost");
        assert_eq!(
            values(&file, Some("General")),
            pairs(&[
                ("Callsign", "N0CALL"),
                ("Id", "1234567"),
                ("Duplex", "0"),
                ("Timeout", "180"),
                ("Quoted", "a # b "),
                ("OneQuote", "\""),
                ("Empty", ""),
            ])
        );
        // `Bare` (no `=`, no value) and `=orphan` (no key) are skipped.
        assert_eq!(file.skipped(), [12, 13]);
        // Trailing text after a closing quote: not quoted, so it stays.
        assert_eq!(
            values(&file, Some("Info")),
            pairs(&[("Location", "\"Here\"")])
        );
        assert_eq!(values(&file, Some("Open")), pairs(&[("Key", "v")]));
        let general = file.section(Some("General")).unwrap();
        assert_eq!(general.name(), Some("General"));
        assert_eq!(general.get("Id").map(Entry::line), Some(6));
        assert!(general.get("Nope").is_none());
        assert!(file.section(None).is_none());
        assert_eq!(file.duplicates(), []);
    }

    #[test]
    fn flat_files_have_one_unnamed_section() {
        let text = "gatewayCallsign=N0CALL\nircddbEnabled=1\nremotePassword=fake\n";
        let file = read("ircddbgateway", text.as_bytes()).unwrap();
        assert_eq!(file.sections().len(), 1);
        assert_eq!(file.sections()[0].name(), None);
        assert_eq!(
            values(&file, None),
            pairs(&[
                ("gatewayCallsign", "N0CALL"),
                ("ircddbEnabled", "1"),
                ("remotePassword", "fake"),
            ])
        );
    }

    #[test]
    fn repeatable_keys_stay_apart_and_others_last_wins() {
        let text = "[DMR Network 1]\nName=A\nTGRewrite0=2,9,2,9,1\nPassAllTG=1\n\
            TGRewrite1=2,8,2,8,1\nPassAllTG=2\nName=B\nTGRewrite1=2,7,2,7,1\n\
            [General]\nTimeout=10\n[DMR Network 1]\nName=C\n";
        let file = read("dmrgateway", text.as_bytes()).unwrap();
        assert_eq!(
            values(&file, Some("DMR Network 1")),
            pairs(&[
                ("Name", "C"),
                ("TGRewrite0", "2,9,2,9,1"),
                ("PassAllTG", "1"),
                ("TGRewrite1", "2,8,2,8,1"),
                ("PassAllTG", "2"),
                ("TGRewrite1", "2,7,2,7,1"),
            ])
        );
        let net = Some("DMR Network 1".to_owned());
        assert_eq!(
            file.duplicates(),
            [
                Duplicate {
                    section: net.clone(),
                    key: "Name".into(),
                    line: 7,
                    earlier_line: 2,
                    kept_earlier: false,
                },
                Duplicate {
                    section: net,
                    key: "Name".into(),
                    line: 12,
                    earlier_line: 7,
                    kept_earlier: false,
                },
            ]
        );
        // The prefix is case-sensitive, as `strncmp` is.
        let file = read("x", b"[A]\ntgrewrite0=1\ntgrewrite0=2\n").unwrap();
        assert_eq!(values(&file, Some("A")), pairs(&[("tgrewrite0", "2")]));
        assert_eq!(file.duplicates()[0].section.as_deref(), Some("A"));
    }

    #[test]
    fn an_empty_repeat_keeps_the_earlier_value() {
        let text = "[General]\nCallsign=N0CALL\nCallsign=\nId=\nId=1234567\n";
        let file = read("mmdvmhost", text.as_bytes()).unwrap();
        // G4KLX skips `Callsign=`, so it runs with N0CALL from line 2; a
        // value after an empty one still wins.
        let general = file.section(Some("General")).unwrap();
        let kept = general.entries().iter();
        let kept: Vec<_> = kept.map(|e| (e.key(), e.value(), e.line())).collect();
        assert_eq!(kept, [("Callsign", "N0CALL", 2), ("Id", "1234567", 5)]);
        let dup = |d: &Duplicate| (d.key.clone(), d.line, d.earlier_line, d.kept_earlier);
        let dups: Vec<_> = file.duplicates().iter().map(dup).collect();
        let want = [("Callsign", 3, 2, true), ("Id", 5, 4, false)];
        assert_eq!(dups, want.map(|(k, l, e, x)| (k.to_owned(), l, e, x)));
    }

    #[test]
    fn keyless_lines_are_skipped_and_their_text_dropped() {
        let sentinel = "SENTINEL-c41e";
        let ini = format!("[A]\nPassword:{sentinel}\nPassword:{sentinel} \n=x{sentinel}\nOk=1\n");
        let ini = read("mmdvmhost", ini.as_bytes()).unwrap();
        assert_eq!(values(&ini, Some("A")), pairs(&[("Ok", "1")]));
        assert_eq!(ini.skipped(), [2, 3, 4]);
        let key = read(
            "bmapi.key",
            format!("{sentinel}\n[key]\n\t{sentinel}\n").as_bytes(),
        )
        .unwrap();
        assert!(key.sections().iter().all(|s| s.entries().is_empty()));
        assert_eq!(key.skipped(), [1, 3]);
        for file in [&ini, &key] {
            let debug = format!("{file:?}");
            assert!(!debug.contains(sentinel), "{debug}");
        }
    }

    #[test]
    fn refusals_name_the_file_and_line_but_never_the_value() {
        let sentinel = "SENTINEL-7f3a";
        let long = format!("[A]\nPassword={sentinel}{}\n", "x".repeat(MAX_LINE_BYTES));
        let not_utf8 = [
            b"[A]\nOk=1\nPassword=".as_slice(),
            sentinel.as_bytes(),
            b"\xff\n",
        ]
        .concat();
        let cases: [(&str, Vec<u8>, ReadError); 4] = [
            (
                "big",
                format!("# {sentinel}\n{}", "#".repeat(MAX_FILE_BYTES)).into_bytes(),
                ReadError::TooLarge { file: "big".into() },
            ),
            (
                "bytes",
                not_utf8,
                ReadError::NotUtf8 {
                    file: "bytes".into(),
                    line: 3,
                },
            ),
            (
                "long",
                long.into_bytes(),
                ReadError::LineTooLong {
                    file: "long".into(),
                    line: 2,
                },
            ),
            (
                "ctl",
                format!("[A]\r\nPassword={sentinel}\r\u{1b}\r\n").into_bytes(),
                ReadError::ControlChar {
                    file: "ctl".into(),
                    line: 2,
                },
            ),
        ];
        let messages = [
            "\"big\" is larger than 64 KiB",
            "\"bytes\" line 3: not UTF-8 text",
            "\"long\" line 2: longer than 500 bytes",
            "\"ctl\" line 2: contains a control character",
        ];
        for ((name, bytes, want), message) in cases.into_iter().zip(messages) {
            let err = read(name, &bytes).unwrap_err();
            assert_eq!(err, want);
            assert_eq!(err.to_string(), message);
            assert!(!format!("{err:?}").contains(sentinel), "{err:?}");
        }
    }

    #[test]
    fn limits_are_inclusive_and_comments_may_hold_anything() {
        let line = format!("[A]\nK={}\n", "v".repeat(MAX_LINE_BYTES - 2));
        assert!(read("a", line.as_bytes()).is_ok(), "a 500-byte line");
        let mut full = "# x\n".repeat(MAX_FILE_BYTES / 4).into_bytes();
        assert_eq!(full.len(), MAX_FILE_BYTES);
        assert!(read("a", &full).is_ok(), "exactly 64 KiB");
        full.push(b'\n');
        assert!(read("a", &full).is_err());
        let file = read("a", "# bell \u{7}\n[A]\nTab=a\tb\n".as_bytes()).unwrap();
        assert_eq!(values(&file, Some("A")), pairs(&[("Tab", "a\tb")]));
    }

    #[test]
    fn secrets_are_marked_and_redacted_in_debug() {
        let text = "[DMR Network]\nAddress=bm.example\nPassword=SEKRIT1\nOptions=SEKRIT2\n\
            [APRS-IS]\nPassword=SEKRIT3\n[aprs.fi]\nPassword=SEKRIT4\nAPIKey=SEKRIT5\n\
            [DAPNET]\nAuthKey=SEKRIT6\n[Wifi]\npsk=SEKRIT7\nwpa_passphrase=SEKRIT8\n";
        let file = read("mixed", text.as_bytes()).unwrap();
        let flat = read(
            "ircddbgateway",
            b"remotePassword=SEKRIT9\nircddbPassword=SEKRIT10\nircddbUsername=N0CALL\n",
        )
        .unwrap();
        let key = read(
            "bmapi.key",
            b"[key]\napikey=SEKRIT11\n[DAPNETAPI]\nUSER=SEKRIT12\nPASS=SEKRIT13\n",
        )
        .unwrap();
        for file in [&file, &flat, &key] {
            for entry in file.sections().iter().flat_map(Section::entries) {
                let secret = entry.value().starts_with("SEKRIT");
                assert_eq!(entry.is_secret(), secret, "{}", entry.key());
            }
            let debug = format!("{file:?}");
            assert!(!debug.contains("SEKRIT"), "{debug}");
            assert!(debug.contains("<redacted>"), "{debug}");
        }
        assert!(format!("{file:?}").contains("bm.example"));
        assert!(format!("{flat:?}").contains("N0CALL"));
    }
}

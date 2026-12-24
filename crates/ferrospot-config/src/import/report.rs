//! The import report (#493, FR-12a): one row per source key and what the
//! import did with it, the secret fields it filled, and warnings.
//!
//! **It holds no values** (NFR-4): rows carry the file, section, key and
//! line, and an outcome built from FerroSpot's own field paths and fixed
//! reason texts (`&'static str`, so no value from a backup can get in).

use std::fmt;

use serde::Serialize;

use super::reader::{Entry, IniFile, Section};

/// What the import did with one source key.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "outcome", rename_all = "snake_case")]
pub enum Outcome {
    /// Carried into the draft config at `field` (e.g. `station.callsign`).
    Mapped { field: String },
    /// Deliberately left out: a reason code and the reason in plain words.
    Ignored {
        code: &'static str,
        reason: &'static str,
    },
    /// Not known to the import.
    Unknown,
}

/// One source `(file, section, key)`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Row {
    pub file: String,
    pub section: Option<String>,
    pub key: String,
    pub line: usize,
    pub secret: bool,
    #[serde(flatten)]
    pub outcome: Outcome,
    /// A non-empty secret went into the mapped field; set by `map` only,
    /// so a later `ignore` or re-map clears it.
    #[serde(skip)]
    filled: bool,
}

/// Something the user should know about the source files.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "warning", rename_all = "snake_case")]
pub enum Warning {
    /// An ordinary key set twice: the value from `line` was used, or from
    /// `earlier_line` when `kept_earlier` (the repeat was empty).
    Duplicate {
        file: String,
        section: Option<String>,
        key: String,
        line: usize,
        earlier_line: usize,
        kept_earlier: bool,
    },
    /// A line that isn't `Key=Value` was skipped; its text is not kept.
    Skipped { file: String, line: usize },
}

/// The report for a whole backup.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct Report {
    rows: Vec<Row>,
    secrets_filled: Vec<String>,
    warnings: Vec<Warning>,
}

impl Report {
    /// Every entry of `files` as an [`Outcome::Unknown`] row, in file
    /// order, plus their warnings; the mapping parts fill the rows in.
    #[must_use]
    pub fn new(files: &[IniFile]) -> Self {
        let mut report = Self::default();
        for file in files {
            for section in file.sections() {
                for entry in section.entries() {
                    report.rows.push(Row {
                        file: file.name().to_owned(),
                        section: section.name().map(str::to_owned),
                        key: entry.key().to_owned(),
                        line: entry.line(),
                        secret: entry.is_secret(),
                        outcome: Outcome::Unknown,
                        filled: false,
                    });
                }
            }
            for dup in file.duplicates() {
                report.warnings.push(Warning::Duplicate {
                    file: file.name().to_owned(),
                    section: dup.section.clone(),
                    key: dup.key.clone(),
                    line: dup.line,
                    earlier_line: dup.earlier_line,
                    kept_earlier: dup.kept_earlier,
                });
            }
            for &line in file.skipped() {
                let file = file.name().to_owned();
                report.warnings.push(Warning::Skipped { file, line });
            }
        }
        report
    }

    #[must_use]
    pub fn rows(&self) -> &[Row] {
        &self.rows
    }

    /// The config fields a secret from the backup was put into.
    #[must_use]
    pub fn secrets_filled(&self) -> &[String] {
        &self.secrets_filled
    }

    #[must_use]
    pub fn warnings(&self) -> &[Warning] {
        &self.warnings
    }

    /// `entry` of `file` went into `field`; a non-empty secret is listed
    /// in [`Self::secrets_filled`]. `false` if the entry has no row.
    pub fn map(&mut self, file: &IniFile, entry: &Entry, field: impl Into<String>) -> bool {
        let filled = entry.is_secret() && !entry.value().is_empty();
        let outcome = Outcome::Mapped {
            field: field.into(),
        };
        self.set(file, entry, outcome, filled)
    }

    /// `entry` of `file` was left out on purpose. `false` if it has no row.
    pub fn ignore(
        &mut self,
        file: &IniFile,
        entry: &Entry,
        code: &'static str,
        reason: &'static str,
    ) -> bool {
        self.set(file, entry, Outcome::Ignored { code, reason }, false)
    }

    /// Every still-unknown entry of `section` was left out on purpose.
    pub fn ignore_section(
        &mut self,
        file: &IniFile,
        section: &Section,
        code: &'static str,
        reason: &'static str,
    ) {
        for entry in section.entries() {
            if self
                .row(file, entry)
                .is_some_and(|row| row.outcome == Outcome::Unknown)
            {
                self.ignore(file, entry, code, reason);
            }
        }
    }

    fn row(&self, file: &IniFile, entry: &Entry) -> Option<&Row> {
        self.rows
            .iter()
            .find(|row| row.file == file.name() && row.line == entry.line())
    }

    fn set(&mut self, file: &IniFile, entry: &Entry, outcome: Outcome, filled: bool) -> bool {
        let row = self
            .rows
            .iter_mut()
            .find(|row| row.file == file.name() && row.line == entry.line());
        let Some(row) = row else {
            return false;
        };
        row.outcome = outcome;
        row.filled = filled;
        self.secrets_filled = self.filled_fields();
        true
    }

    /// The fields of the rows that hold a filled secret now, each once.
    fn filled_fields(&self) -> Vec<String> {
        let mut fields: Vec<String> = Vec::new();
        for row in &self.rows {
            if let Outcome::Mapped { field } = &row.outcome
                && row.filled
                && !fields.contains(field)
            {
                fields.push(field.clone());
            }
        }
        fields
    }
}

/// `"mmdvmhost" [General] Callsign` (file names are quoted: they come from
/// the archive and may hold anything).
fn place(f: &mut fmt::Formatter<'_>, file: &str, section: Option<&str>, key: &str) -> fmt::Result {
    write!(f, "{file:?} ")?;
    if let Some(section) = section {
        write!(f, "[{section}] ")?;
    }
    f.write_str(key)
}

impl fmt::Display for Report {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        for row in &self.rows {
            place(f, &row.file, row.section.as_deref(), &row.key)?;
            match &row.outcome {
                Outcome::Mapped { field } => writeln!(f, ": mapped to {field}")?,
                Outcome::Ignored { code, reason } => writeln!(f, ": ignored ({code}): {reason}")?,
                Outcome::Unknown => writeln!(f, ": unknown")?,
            }
        }
        if !self.secrets_filled.is_empty() {
            let fields = self.secrets_filled.join(", ");
            writeln!(f, "secret fields filled: {fields}")?;
        }
        for warning in &self.warnings {
            f.write_str("warning: ")?;
            match warning {
                Warning::Duplicate {
                    file,
                    section,
                    key,
                    line,
                    earlier_line,
                    kept_earlier,
                } => {
                    place(f, file, section.as_deref(), key)?;
                    let lines = format!("line {earlier_line} and again on line {line}");
                    let used = if *kept_earlier {
                        format!("line {line} is empty, so line {earlier_line} is used")
                    } else {
                        format!("line {line} is used")
                    };
                    writeln!(f, " is set on {lines}; {used}")?;
                }
                Warning::Skipped { file, line } => {
                    let what = "is not a Key=Value line and was skipped";
                    writeln!(f, "{file:?} line {line} {what}")?;
                }
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::super::reader::read;
    use super::*;

    const DMRGATEWAY: &str = "[General]\nTimeout=10\nTimeout=20\n\
        [DMR Network 1]\nName=BM\nPassword=pw\nTGRewrite0=2,9,2,9,1\nTGRewrite1=2,8,2,8,1\n\
        [Info]\nLocation=Here\nRXFrequency=430\n";

    #[test]
    fn rows_are_filled_in_and_shown() {
        let gw = read("dmrgateway", DMRGATEWAY.as_bytes()).unwrap();
        let flat = read(
            "ircddbgateway",
            b"gatewayCallsign=N0CALL\nremotePassword=\n",
        )
        .unwrap();
        let mut report = Report::new(&[gw.clone(), flat.clone()]);
        assert_eq!(report.rows().len(), 9);
        assert!(report.rows().iter().all(|r| r.outcome == Outcome::Unknown));

        let net = gw.section(Some("DMR Network 1")).unwrap();
        let info = gw.section(Some("Info")).unwrap();
        let password = net.get("Password").unwrap();
        assert!(report.map(&gw, password, "dmr.networks[0].password"));
        assert!(report.map(&gw, password, "dmr.networks[0].password"));
        assert!(report.map(&gw, net.get("Name").unwrap(), "dmr.networks[0].name"));
        assert!(report.ignore(
            &gw,
            &info.entries()[0],
            "legacy_info",
            "Set in FerroSpot's station settings."
        ));
        report.ignore_section(&gw, info, "legacy_info", "Not used by DMRGateway.");
        // An empty secret fills nothing.
        let remote = flat.section(None).unwrap().get("remotePassword").unwrap();
        assert!(report.map(&flat, remote, "dstar.remote.password"));
        // An entry from a file the report doesn't hold.
        let other = read("other", b"[General]\nTimeout=1\n").unwrap();
        let entry = &other.sections()[0].entries()[0];
        assert!(!report.map(&other, entry, "x"));
        assert!(!report.ignore(&other, entry, "c", "r"));

        assert_eq!(report.secrets_filled(), ["dmr.networks[0].password"]);
        assert_eq!(report.warnings().len(), 1);
        assert_eq!(
            report.to_string(),
            "\"dmrgateway\" [General] Timeout: unknown\n\
             \"dmrgateway\" [DMR Network 1] Name: mapped to dmr.networks[0].name\n\
             \"dmrgateway\" [DMR Network 1] Password: mapped to dmr.networks[0].password\n\
             \"dmrgateway\" [DMR Network 1] TGRewrite0: unknown\n\
             \"dmrgateway\" [DMR Network 1] TGRewrite1: unknown\n\
             \"dmrgateway\" [Info] Location: ignored (legacy_info): Set in FerroSpot's station settings.\n\
             \"dmrgateway\" [Info] RXFrequency: ignored (legacy_info): Not used by DMRGateway.\n\
             \"ircddbgateway\" gatewayCallsign: unknown\n\
             \"ircddbgateway\" remotePassword: mapped to dstar.remote.password\n\
             secret fields filled: dmr.networks[0].password\n\
             warning: \"dmrgateway\" [General] Timeout is set on line 2 and again on line 3; line 3 is used\n"
        );
        let json = serde_json::to_value(&report).unwrap();
        assert_eq!(
            json["rows"][1],
            serde_json::json!({
                "file": "dmrgateway", "section": "DMR Network 1", "key": "Name", "line": 5,
                "secret": false, "outcome": "mapped", "field": "dmr.networks[0].name"
            })
        );
        assert_eq!(json["rows"][5]["outcome"], "ignored");
        assert_eq!(json["rows"][5]["code"], "legacy_info");
        assert_eq!(json["rows"][7]["section"], serde_json::Value::Null);
        assert_eq!(json["rows"][8]["secret"], true);
        assert_eq!(json["warnings"][0]["warning"], "duplicate");
        assert_eq!(json["warnings"][0]["earlier_line"], 2);
        assert_eq!(Report::new(&[]).to_string(), "");
    }

    #[test]
    fn empty_repeats_and_skipped_lines_are_warned_about() {
        let text = b"[General]\nCallsign=N0CALL\nCallsign=\nBare\n";
        let report = Report::new(&[read("mmdvmhost", text).unwrap()]);
        assert_eq!(report.rows().len(), 1);
        assert_eq!(
            report.to_string(),
            "\"mmdvmhost\" [General] Callsign: unknown\n\
             warning: \"mmdvmhost\" [General] Callsign is set on line 2 and again on line 3; \
             line 3 is empty, so line 2 is used\n\
             warning: \"mmdvmhost\" line 4 is not a Key=Value line and was skipped\n"
        );
        let json = serde_json::to_value(&report).unwrap();
        assert_eq!(json["warnings"][0]["kept_earlier"], true);
        assert_eq!(
            json["warnings"][1],
            serde_json::json!({"warning": "skipped", "file": "mmdvmhost", "line": 4})
        );
    }

    #[test]
    fn secrets_filled_follows_the_rows() {
        let gw = read("dmrgateway", DMRGATEWAY.as_bytes()).unwrap();
        let net = gw.section(Some("DMR Network 1")).unwrap();
        let password = net.get("Password").unwrap();

        // Mapped, then ignored: nothing is filled any more.
        let mut report = Report::new(std::slice::from_ref(&gw));
        assert!(report.map(&gw, password, "a"));
        assert_eq!(report.secrets_filled(), ["a"]);
        assert!(report.ignore(&gw, password, "c", "r"));
        assert_eq!(report.secrets_filled(), [] as [&str; 0]);
        assert!(!report.to_string().contains("secret fields filled"));

        // Mapped to a, then re-mapped to b: only b is filled.
        let mut report = Report::new(std::slice::from_ref(&gw));
        assert!(report.map(&gw, password, "a"));
        assert!(report.map(&gw, password, "b"));
        assert_eq!(report.secrets_filled(), ["b"]);
        assert!(report.to_string().contains("secret fields filled: b\n"));
        let json = serde_json::to_value(&report).unwrap();
        assert_eq!(json["secrets_filled"], serde_json::json!(["b"]));
        assert!(json["rows"][2].get("filled").is_none());
    }

    /// NFR-4: with every value a sentinel, no output of the report has one.
    #[test]
    fn the_report_holds_no_values() {
        let sentinel = "VAL-SENTINEL-93";
        let text = DMRGATEWAY
            .lines()
            .map(|line| match line.split_once('=') {
                Some((key, _)) => format!("{key}={sentinel}\n"),
                None => format!("{line}\n"),
            })
            .collect::<String>();
        let gw = read("dmrgateway", text.as_bytes()).unwrap();
        let key = read(
            "bmapi.key",
            format!("{sentinel}\n[key]\napikey={sentinel}\nPassword:{sentinel}\n").as_bytes(),
        )
        .unwrap();
        let mut report = Report::new(&[gw.clone(), key.clone()]);
        for (file, field) in [(&gw, "dmr.networks[0]"), (&key, "dmr.brandmeister.api_key")] {
            for section in file.sections() {
                for entry in section.entries() {
                    report.map(file, entry, field);
                }
            }
        }
        assert_eq!(report.secrets_filled().len(), 2);
        for shown in [
            format!("{report:?}"),
            report.to_string(),
            serde_json::to_string(&report).unwrap(),
        ] {
            assert!(!shown.contains(sentinel), "{shown}");
        }
    }
}

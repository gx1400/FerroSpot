//! Import of Pi-Star and WPSD Classic backups (FR-12a).
//!
//! Both tools keep the G4KLX programs' INI files under their `/etc` names
//! (`mmdvmhost`, `dmrgateway`, `ysfgateway` …), in a layout older than the
//! programs FerroSpot pins, and neither records the version that wrote them.
//! [`reader`] reads them tolerantly, the way the G4KLX parsers do, and
//! marks the secret keys as it reads; [`report`] lists every source key
//! with what the import did with it, and never holds a value (NFR-4).
//!
//! An uploaded backup is a zip: [`archive`] checks it in memory, within
//! limits, before anything is inflated (#497; inflating and picking the
//! tool's adapter follow).
//!
//! This part maps nothing: later parts (#494–#498) fill the report in.
//! Formats come from the tools' own sources only (clean room, AGENTS.md).

pub mod archive;
pub mod reader;
pub mod report;

pub use archive::{Archive, ArchiveError};

pub use reader::{
    Duplicate, Entry, IniFile, MAX_FILE_BYTES, MAX_LINE_BYTES, ReadError, Section, read,
};
pub use report::{Outcome, Report, Row, Warning};

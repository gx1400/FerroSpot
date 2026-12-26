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
//! limits, before anything is inflated, and [`adapter`] picks the one
//! tool that recognises it and inflates the files that tool reads (#497).
//! The adapters themselves are #499 and #500.
//!
//! [`mmdvmhost`] maps the `mmdvmhost` file onto a draft config (#494);
//! [`dmrgateway`] and [`ysfgateway`] add the DMR networks and the YSF
//! settings to it (#495); later parts (#496–#498) map the other gateways
//! and apply the draft.
//! Formats come from the tools' own sources only (clean room, AGENTS.md).

pub mod adapter;
pub mod archive;
pub mod dmrgateway;
pub mod mmdvmhost;
pub mod reader;
pub mod report;
pub mod ysfgateway;

pub use adapter::{Adapter, Backup, BackupFile, unpack};
pub use archive::{Archive, ArchiveError};

pub use reader::{
    Duplicate, Entry, IniFile, MAX_FILE_BYTES, MAX_LINE_BYTES, ReadError, Section, read,
};
pub use report::{Outcome, Report, Row, Warning};

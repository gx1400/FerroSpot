//! Picking the adapter for an uploaded backup and unpacking the files it
//! reads (#497, FR-12a, SR-13).
//!
//! One [`Adapter`] per tool (Pi-Star #499, WPSD Classic #500) says how it
//! recognises a backup and which files it reads. [`unpack`] checks the
//! upload ([`Archive`]), asks every adapter, and inflates only the files
//! the chosen one reads, all in memory.
//!
//! **Recognition is by the file names inside the zip.** The upload's own
//! file name never reaches this module. Names are compared exactly as the
//! zip lists them: [`Archive`] has already refused the other spellings of
//! a name (`./x`, `a//b`, two names that differ only by case). Exactly one
//! adapter must recognise the backup: none, or more than one, is refused,
//! so a backup that only resembles a known tool's isn't imported on a
//! guess. There is no adapter for WPSD Palisade (clean room, AGENTS.md).

use std::fmt;

use super::archive::{Archive, ArchiveError, Entry};

/// How the import reads one tool's backups.
pub trait Adapter: fmt::Debug + Sync {
    /// A fixed id for the report and the API, e.g. `pi-star`.
    fn id(&self) -> &'static str;

    /// Whether these file names (every file in the zip, folders left out)
    /// are this tool's backup.
    fn recognises(&self, names: &[&str]) -> bool;

    /// Whether the backup may hold folders (WPSD's profile folders). No
    /// default: each adapter says so itself.
    fn allows_folders(&self) -> bool;

    /// Whether the adapter reads this file. Only these are inflated.
    fn reads(&self, name: &str) -> bool;
}

/// One inflated file. `Debug` leaves its bytes out: they hold secrets.
#[derive(Clone, PartialEq, Eq)]
pub struct BackupFile {
    name: String,
    bytes: Vec<u8>,
}

impl BackupFile {
    #[must_use]
    pub fn name(&self) -> &str {
        &self.name
    }

    #[must_use]
    pub fn bytes(&self) -> &[u8] {
        &self.bytes
    }
}

impl fmt::Debug for BackupFile {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("BackupFile")
            .field("name", &self.name)
            .field("bytes", &self.bytes.len())
            .finish()
    }
}

/// A recognised backup, unpacked in memory.
#[derive(Debug)]
pub struct Backup<'r> {
    adapter: &'r dyn Adapter,
    names: Vec<String>,
    files: Vec<BackupFile>,
}

impl<'r> Backup<'r> {
    /// The adapter that recognised it.
    #[must_use]
    pub fn adapter(&self) -> &'r dyn Adapter {
        self.adapter
    }

    /// Every file name in the zip, read or not, in the zip's order (the
    /// report lists the ones the import leaves alone).
    #[must_use]
    pub fn names(&self) -> &[String] {
        &self.names
    }

    /// The files the adapter reads, in the zip's order.
    #[must_use]
    pub fn files(&self) -> &[BackupFile] {
        &self.files
    }
}

/// Check `upload`, pick the one adapter that recognises it and inflate the
/// files that adapter reads. Nothing is written anywhere.
pub fn unpack<'r>(upload: &[u8], adapters: &[&'r dyn Adapter]) -> Result<Backup<'r>, ArchiveError> {
    let archive = Archive::open(upload)?;
    let files = || archive.entries().iter().filter(|entry| !entry.is_folder());
    let names: Vec<&str> = files().map(Entry::name).collect();

    let mut recognised = adapters.iter().filter(|adapter| adapter.recognises(&names));
    let (Some(&adapter), None) = (recognised.next(), recognised.next()) else {
        return Err(ArchiveError::Unrecognised);
    };
    // A folder entry, or a file inside one.
    let mut in_folders = archive.entries().iter().filter(|e| e.name().contains('/'));
    if let Some(entry) = in_folders.next()
        && !adapter.allows_folders()
    {
        return Err(ArchiveError::Folder(entry.name().to_owned()));
    }

    let mut read = Vec::new();
    for entry in files().filter(|entry| adapter.reads(entry.name())) {
        read.push(BackupFile {
            name: entry.name().to_owned(),
            bytes: archive.read(entry)?,
        });
    }
    Ok(Backup {
        adapter,
        names: names.into_iter().map(str::to_owned).collect(),
        files: read,
    })
}

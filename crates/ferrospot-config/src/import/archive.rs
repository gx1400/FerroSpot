//! Checking an uploaded backup zip, in memory and within limits (#497,
//! FR-12a, SR-13).
//!
//! An uploaded zip is outside text: it can hold path tricks, a zip bomb,
//! links or sizes that lie. [`Archive::open`] therefore checks the upload
//! and every entry **from the zip's directory, before anything is
//! inflated**. Nothing here opens a file: entry names are only ever
//! compared and reported, never used as paths. (Inflating an entry, capped
//! at the size its directory entry lists, is the next part of #497.)
//!
//! The reader is deliberately narrow. It accepts what `zip` and PHP's
//! `ZipArchive` write for a config backup (stored or deflated entries in
//! one file) and refuses the rest: Zip64, split archives, other
//! compression methods, encryption, and a directory that doesn't sit
//! exactly where the end record says. Every read of the upload goes through
//! a bounds-checked helper (SR-10, decision 102).
//!
//! Errors name an entry at most; they never hold file contents (NFR-4).

use std::collections::BTreeSet;
use std::fmt;

use super::reader::MAX_FILE_BYTES;

/// The largest upload read.
pub const MAX_UPLOAD_BYTES: usize = 1024 * 1024;
/// The most entries (files and folders) a backup may hold.
pub const MAX_ENTRIES: usize = 500;
/// The largest single file, the INI reader's own limit.
pub const MAX_ENTRY_BYTES: usize = MAX_FILE_BYTES;
/// The most all files may add up to once inflated.
pub const MAX_TOTAL_BYTES: u64 = 4 * 1024 * 1024;
/// How many times larger than the upload the inflated files may be.
/// Config text deflates about 5:1; a bomb is in the hundreds.
pub const MAX_RATIO: u64 = 100;
/// The longest entry name, in bytes.
pub const MAX_NAME_BYTES: usize = 255;

const LOCAL_SIG: &[u8] = b"PK\x03\x04";
const CENTRAL_SIG: &[u8] = b"PK\x01\x02";
const END_SIG: &[u8] = b"PK\x05\x06";
const END_LEN: usize = 22;
const CENTRAL_LEN: usize = 46;
/// General-purpose flag bits 0 (encrypted) and 6 (strong encryption).
const ENCRYPTED: u16 = 0x0041;
/// Unix file-type bits in the upper half of the external attributes.
const S_IFMT: u32 = 0o170_000;
const S_IFREG: u32 = 0o100_000;
const S_IFDIR: u32 = 0o040_000;
/// File name endings of archives and compressed files.
const NESTED: [&str; 9] = [
    ".zip", ".tar", ".gz", ".tgz", ".bz2", ".xz", ".7z", ".rar", ".zst",
];

/// Why an upload was refused. A `String` is the entry's name.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum ArchiveError {
    #[error("the upload is larger than 1 MiB")]
    UploadTooLarge,
    #[error("the upload isn't a zip file")]
    NotZip,
    #[error("the zip file is damaged, or of a kind FerroSpot doesn't read")]
    Malformed,
    #[error("the zip file holds more than {MAX_ENTRIES} entries")]
    TooManyEntries,
    /// Empty, too long, not UTF-8, absolute, or holding `..`, a backslash
    /// or a control character. Holds the entry's position, from 0; the
    /// name itself isn't repeated.
    #[error("entry {0} of the zip file has a name that isn't allowed")]
    BadName(usize),
    #[error("{0:?} is encrypted")]
    Encrypted(String),
    #[error("{0:?} is a link or a special file")]
    NotAFile(String),
    #[error("{0:?} is an archive inside the backup")]
    Nested(String),
    #[error("{0:?} is in the zip file twice")]
    Duplicate(String),
    #[error("{0:?} is larger than 64 KiB")]
    EntryTooLarge(String),
    #[error("the files in the zip add up to more than 4 MiB")]
    TotalTooLarge,
    #[error("the files in the zip expand too far for the size of the upload")]
    Ratio,
}

/// One entry of the zip's directory: a file, or a folder (name ends in `/`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Entry {
    name: String,
    size: usize,
}

impl Entry {
    /// The name as the zip lists it, `/`-separated.
    #[must_use]
    pub fn name(&self) -> &str {
        &self.name
    }

    /// The inflated size the directory lists.
    #[must_use]
    pub fn size(&self) -> usize {
        self.size
    }

    #[must_use]
    pub fn is_folder(&self) -> bool {
        self.name.ends_with('/')
    }
}

/// A checked upload. It borrows the upload and holds no inflated data.
pub struct Archive<'a> {
    upload: &'a [u8],
    entries: Vec<Entry>,
}

impl fmt::Debug for Archive<'_> {
    /// Entries only: the upload's bytes hold the owner's secrets.
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Archive")
            .field("upload_bytes", &self.upload.len())
            .field("entries", &self.entries)
            .finish()
    }
}

fn u16_at(bytes: &[u8], at: usize) -> Option<u16> {
    let field = bytes.get(at..at.checked_add(2)?)?;
    Some(u16::from_le_bytes(field.try_into().ok()?))
}

fn u32_at(bytes: &[u8], at: usize) -> Option<u32> {
    let field = bytes.get(at..at.checked_add(4)?)?;
    Some(u32::from_le_bytes(field.try_into().ok()?))
}

fn usize_at(bytes: &[u8], at: usize) -> Option<usize> {
    usize::try_from(u32_at(bytes, at)?).ok()
}

/// The end record: the last one whose comment ends exactly at the end of
/// the upload. Returns its offset.
fn find_end(upload: &[u8]) -> Option<usize> {
    let last = upload.len().checked_sub(END_LEN)?;
    let first = last.saturating_sub(usize::from(u16::MAX));
    (first..=last).rev().find(|&at| {
        let comment = u16_at(upload, at.saturating_add(END_LEN - 2)).map(usize::from);
        upload.get(at..).is_some_and(|b| b.starts_with(END_SIG))
            && comment.and_then(|len| at.checked_add(END_LEN + len)) == Some(upload.len())
    })
}

/// Read the end record at `end`: the entry count and where the directory
/// starts. `None` for a split or Zip64 archive, or a directory that
/// doesn't end exactly at the end record.
fn directory(upload: &[u8], end: usize) -> Option<(usize, usize)> {
    let record = upload.get(end..)?;
    let count = u16_at(record, 10)?;
    if u16_at(record, 4)? != 0 || u16_at(record, 6)? != 0 || u16_at(record, 8)? != count {
        return None;
    }
    let start = usize_at(record, 16)?;
    (start.checked_add(usize_at(record, 12)?)? == end).then_some((usize::from(count), start))
}

fn name_allowed(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= MAX_NAME_BYTES
        && !name.starts_with('/')
        && !name.contains(|c: char| c == '\\' || c.is_control())
        && !name.split('/').any(|part| part == "..")
}

fn is_nested(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    NESTED.iter().any(|ending| name.ends_with(ending))
}

/// Read and check the directory entry at `at`; returns it and the offset
/// of the next one. `directory` is the upload up to the end record, and
/// file data must end before `data_end`, where the directory starts.
fn central_entry(
    directory: &[u8],
    at: usize,
    index: usize,
    data_end: usize,
) -> Result<(Entry, usize), ArchiveError> {
    let fixed = at
        .checked_add(CENTRAL_LEN)
        .and_then(|stop| directory.get(at..stop))
        .filter(|fixed| fixed.starts_with(CENTRAL_SIG))
        .ok_or(ArchiveError::Malformed)?;
    let field16 = |offset| u16_at(fixed, offset).ok_or(ArchiveError::Malformed);
    let field = |offset| usize_at(fixed, offset).ok_or(ArchiveError::Malformed);

    let name_at = at.saturating_add(CENTRAL_LEN);
    let name_end = name_at.saturating_add(usize::from(field16(28)?));
    let next = name_end
        .saturating_add(usize::from(field16(30)?))
        .saturating_add(usize::from(field16(32)?));
    let raw = directory
        .get(name_at..name_end)
        .filter(|_| next <= directory.len())
        .ok_or(ArchiveError::Malformed)?;
    let name = match std::str::from_utf8(raw) {
        Ok(name) if name_allowed(name) => name.to_owned(),
        _ => return Err(ArchiveError::BadName(index)),
    };

    if field16(8)? & ENCRYPTED != 0 {
        return Err(ArchiveError::Encrypted(name));
    }
    let kind = (u32_at(fixed, 38).ok_or(ArchiveError::Malformed)? >> 16) & S_IFMT;
    let folder = name.ends_with('/');
    if !(kind == 0 || (kind == S_IFREG && !folder) || (kind == S_IFDIR && folder)) {
        return Err(ArchiveError::NotAFile(name));
    }
    if is_nested(&name) {
        return Err(ArchiveError::Nested(name));
    }
    let deflated = match field16(10)? {
        0 => false,
        8 => true,
        _ => return Err(ArchiveError::Malformed),
    };
    let (packed, size) = (field(20)?, field(24)?);
    if size > MAX_ENTRY_BYTES {
        return Err(ArchiveError::EntryTooLarge(name));
    }
    // A split archive, a folder with data, a stored size that disagrees,
    // or more packed data than fits before the directory.
    if field16(34)? != 0
        || (folder && size != 0)
        || (!deflated && packed != size)
        || field(42)?.saturating_add(packed) > data_end
    {
        return Err(ArchiveError::Malformed);
    }
    Ok((Entry { name, size }, next))
}

impl<'a> Archive<'a> {
    /// Check `upload` and list its entries. Inflates nothing.
    pub fn open(upload: &'a [u8]) -> Result<Self, ArchiveError> {
        if upload.len() > MAX_UPLOAD_BYTES {
            return Err(ArchiveError::UploadTooLarge);
        }
        if !upload.starts_with(LOCAL_SIG) && !upload.starts_with(END_SIG) {
            return Err(ArchiveError::NotZip);
        }
        let end = find_end(upload).ok_or(ArchiveError::NotZip)?;
        let (count, start) = directory(upload, end).ok_or(ArchiveError::Malformed)?;
        if count > MAX_ENTRIES {
            return Err(ArchiveError::TooManyEntries);
        }

        let directory = upload.get(..end).unwrap_or_default();
        let mut entries = Vec::with_capacity(count);
        let mut names = BTreeSet::new();
        let mut at = start;
        let mut total = 0u64;
        for index in 0..count {
            let (entry, next) = central_entry(directory, at, index, start)?;
            if !names.insert(entry.name.clone()) {
                return Err(ArchiveError::Duplicate(entry.name));
            }
            total = total.saturating_add(u64::try_from(entry.size).unwrap_or(u64::MAX));
            entries.push(entry);
            at = next;
        }
        if at != end {
            return Err(ArchiveError::Malformed);
        }
        if total > MAX_TOTAL_BYTES {
            return Err(ArchiveError::TotalTooLarge);
        }
        let upload_bytes = u64::try_from(upload.len()).unwrap_or(u64::MAX);
        if total > upload_bytes.saturating_mul(MAX_RATIO) {
            return Err(ArchiveError::Ratio);
        }
        Ok(Self { upload, entries })
    }

    /// Every entry, in the zip's order.
    #[must_use]
    pub fn entries(&self) -> &[Entry] {
        &self.entries
    }
}

//! Checking an uploaded backup zip, in memory and within limits (#497,
//! FR-12a, SR-13).
//!
//! An uploaded zip is outside text: it can hold path tricks, a zip bomb,
//! links or sizes that lie. [`Archive::open`] therefore checks the upload
//! and every entry **from the zip's directory, before anything is
//! inflated**, and [`Archive::read`] inflates one entry into memory, never
//! past the size the directory lists. Nothing here opens a file: entry
//! names are only ever compared and reported, never used as paths.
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
const LOCAL_LEN: usize = 30;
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
    /// Empty, too long, not UTF-8, absolute (`/x`, `C:x`), with a `.`,
    /// `..` or empty part, or holding a backslash, a control character or
    /// a character that doesn't show. Holds the entry's position, from 0;
    /// the name itself isn't repeated.
    #[error("entry {0} of the zip file has a name that isn't allowed")]
    BadName(usize),
    #[error("{0:?} is encrypted")]
    Encrypted(String),
    #[error("{0:?} is a link or a special file")]
    NotAFile(String),
    #[error("{0:?} is an archive inside the backup")]
    Nested(String),
    /// The same name twice, or two names that differ only by case.
    #[error("{0:?} is in the zip file twice")]
    Duplicate(String),
    #[error("{0:?} is larger than 64 KiB")]
    EntryTooLarge(String),
    #[error("the files in the zip add up to more than 4 MiB")]
    TotalTooLarge,
    #[error("the files in the zip expand too far for the size of the upload")]
    Ratio,
    #[error("{0:?} doesn't match the size or checksum the zip file lists")]
    Corrupt(String),
    #[error("{0:?} is in a folder")]
    Folder(String),
    /// No adapter recognises the backup, or more than one does. The text
    /// is what the user sees (#497).
    #[error("This isn't a Pi-Star or WPSD Classic backup FerroSpot can read.")]
    Unrecognised,
}

/// One entry of the zip's directory: a file, or a folder (name ends in `/`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Entry {
    name: String,
    size: usize,
    deflated: bool,
    crc: u32,
    /// The size of its data in the upload.
    packed: usize,
    /// Where its local header starts.
    local: usize,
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
    /// Where the directory starts: file data ends before it.
    data_end: usize,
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

/// The CRC-32 zip uses (IEEE, reflected). Bit by bit, without a table: it
/// runs over 4 MiB at most.
fn crc32(bytes: &[u8]) -> u32 {
    let mut crc = !0u32;
    for &byte in bytes {
        crc ^= u32::from(byte);
        for _ in 0..8 {
            crc = (crc >> 1) ^ (0xEDB8_8320 & (crc & 1).wrapping_neg());
        }
    }
    !crc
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

/// Characters that don't show, or that change how the text around them
/// shows (U+202E runs it right to left): with one, a name can read as
/// another name in the report.
fn is_hidden(c: char) -> bool {
    matches!(
        c,
        '\u{AD}'
            | '\u{61C}'
            | '\u{200B}'..='\u{200F}'
            | '\u{2028}'..='\u{202E}'
            | '\u{2060}'..='\u{206F}'
            | '\u{FEFF}'
            | '\u{FFF9}'..='\u{FFFB}'
            | '\u{E0000}'..='\u{E007F}'
    )
}

/// Names are matched exactly as written, so every file has one spelling:
/// no `./x`, `a//b` or `C:x` beside `x`, `a/b` and `x`.
fn name_allowed(name: &str) -> bool {
    let bytes = name.as_bytes();
    let drive = bytes.first().is_some_and(u8::is_ascii_alphabetic) && bytes.get(1) == Some(&b':');
    // A folder's name ends in one `/`; no other part may be empty.
    let path = name.strip_suffix('/').unwrap_or(name);
    name.len() <= MAX_NAME_BYTES
        && !drive
        && !name.contains(|c: char| c == '\\' || c.is_control() || is_hidden(c))
        && !path.split('/').any(|part| matches!(part, "" | "." | ".."))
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
    let local = field(42)?;
    if field16(34)? != 0
        || (folder && size != 0)
        || (!deflated && packed != size)
        || local.saturating_add(packed) > data_end
    {
        return Err(ArchiveError::Malformed);
    }
    let crc = u32_at(fixed, 16).ok_or(ArchiveError::Malformed)?;
    let entry = Entry {
        name,
        size,
        deflated,
        crc,
        packed,
        local,
    };
    Ok((entry, next))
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
            // By lower case: `MMDVMHost` beside `mmdvmhost` is refused too.
            if !names.insert(entry.name.to_lowercase()) {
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
        Ok(Self {
            upload,
            entries,
            data_end: start,
        })
    }

    /// Every entry, in the zip's order.
    #[must_use]
    pub fn entries(&self) -> &[Entry] {
        &self.entries
    }

    /// Inflate one of this archive's entries into memory. Inflating stops
    /// at the size the directory lists (64 KiB at most), whatever the
    /// data holds; an entry with more, fewer or other bytes than listed is
    /// refused, and so is one whose content is itself a zip or gzip file.
    pub fn read(&self, entry: &Entry) -> Result<Vec<u8>, ArchiveError> {
        let corrupt = || ArchiveError::Corrupt(entry.name.clone());
        let packed = self.packed(entry).ok_or_else(corrupt)?;
        let bytes = if entry.deflated {
            miniz_oxide::inflate::decompress_to_vec_with_limit(packed, entry.size)
                .map_err(|_| corrupt())?
        } else {
            packed.to_vec()
        };
        if bytes.len() != entry.size || crc32(&bytes) != entry.crc {
            return Err(corrupt());
        }
        if [LOCAL_SIG, END_SIG, &[0x1F, 0x8B]]
            .iter()
            .any(|magic| bytes.starts_with(magic))
        {
            return Err(ArchiveError::Nested(entry.name.clone()));
        }
        Ok(bytes)
    }

    /// The entry's data in the upload, if its local header agrees with
    /// the directory (name, method, not encrypted) and the data ends
    /// before the directory.
    fn packed(&self, entry: &Entry) -> Option<&'a [u8]> {
        let at = entry.local;
        let header = self.upload.get(at..at.checked_add(LOCAL_LEN)?)?;
        let method = if entry.deflated { 8 } else { 0 };
        if !header.starts_with(LOCAL_SIG)
            || u16_at(header, 6)? & ENCRYPTED != 0
            || u16_at(header, 8)? != method
        {
            return None;
        }
        let name_at = at.checked_add(LOCAL_LEN)?;
        let name_end = name_at.checked_add(usize::from(u16_at(header, 26)?))?;
        if self.upload.get(name_at..name_end)? != entry.name.as_bytes() {
            return None;
        }
        let start = name_end.checked_add(usize::from(u16_at(header, 28)?))?;
        let stop = start.checked_add(entry.packed)?;
        self.upload
            .get(start..stop)
            .filter(|_| stop <= self.data_end)
    }
}

#[cfg(test)]
mod tests {
    use super::crc32;

    #[test]
    fn crc32_matches_the_standard_check_value() {
        assert_eq!(crc32(b"123456789"), 0xCBF4_3926);
        assert_eq!(crc32(b""), 0);
    }
}

//! Checking an uploaded backup zip (#497, FR-12a, SR-13). The zips are
//! built byte by byte here, so a test controls every header field (sizes
//! that lie, flags, file types). All content is synthetic.

use ferrospot_config::import::archive::{
    MAX_ENTRIES, MAX_ENTRY_BYTES, MAX_NAME_BYTES, MAX_UPLOAD_BYTES,
};
use ferrospot_config::import::{Archive, ArchiveError as E};

const SYMLINK: u32 = 0o120_777 << 16;
const REGULAR: u32 = 0o100_644 << 16;
const FOLDER: u32 = 0o040_755 << 16;
const END_LEN: usize = 22;
const MMDVMHOST: &[u8] = b"[General]\nCallsign=N0CALL\nId=1234567\n";

/// One zip entry, every header field open to a test.
#[derive(Clone)]
struct Item {
    name: Vec<u8>,
    packed: Vec<u8>,
    method: u16,
    flags: u16,
    size: usize,
    attrs: u32,
    /// Point at the local header of this earlier item and write none.
    alias: Option<usize>,
}

fn stored(name: &str, data: &[u8]) -> Item {
    Item {
        name: name.as_bytes().to_vec(),
        packed: data.to_vec(),
        method: 0,
        flags: 0,
        size: data.len(),
        attrs: REGULAR,
        alias: None,
    }
}

/// An entry listed as deflated to 80 bytes from `size`. Nothing in this
/// part inflates, so the packed bytes are never read.
fn deflated(name: &str, size: usize) -> Item {
    Item {
        packed: vec![0; 80],
        method: 8,
        size,
        ..stored(name, b"")
    }
}

fn folder(name: &str) -> Item {
    Item {
        attrs: FOLDER,
        ..stored(name, b"")
    }
}

fn put16(out: &mut Vec<u8>, fields: &[usize]) {
    for &field in fields {
        out.extend_from_slice(&u16::try_from(field).unwrap_or(u16::MAX).to_le_bytes());
    }
}

fn put32(out: &mut Vec<u8>, fields: &[usize]) {
    for &field in fields {
        out.extend_from_slice(&u32::try_from(field).unwrap_or(u32::MAX).to_le_bytes());
    }
}

fn zip(items: &[Item]) -> Vec<u8> {
    zip_with_comment(items, b"")
}

fn zip_with_comment(items: &[Item], comment: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut offsets: Vec<usize> = Vec::new();
    for item in items {
        let (flags, method) = (usize::from(item.flags), usize::from(item.method));
        if let Some(earlier) = item.alias {
            offsets.push(offsets[earlier]);
            continue;
        }
        offsets.push(out.len());
        out.extend_from_slice(b"PK\x03\x04");
        put16(&mut out, &[20, flags, method, 0, 0]);
        put32(&mut out, &[0, item.packed.len(), item.size]);
        put16(&mut out, &[item.name.len(), 0]);
        out.extend_from_slice(&item.name);
        out.extend_from_slice(&item.packed);
    }
    let start = out.len();
    for (item, &offset) in items.iter().zip(&offsets) {
        let (flags, method) = (usize::from(item.flags), usize::from(item.method));
        out.extend_from_slice(b"PK\x01\x02");
        // Made by Unix (3), so the external attributes hold the file mode.
        put16(&mut out, &[0x0314, 20, flags, method, 0, 0]);
        put32(&mut out, &[0, item.packed.len(), item.size]);
        put16(&mut out, &[item.name.len(), 0, 0, 0, 0]);
        out.extend_from_slice(&item.attrs.to_le_bytes());
        put32(&mut out, &[offset]);
        out.extend_from_slice(&item.name);
    }
    let size = out.len() - start;
    out.extend_from_slice(b"PK\x05\x06");
    put16(&mut out, &[0, 0, items.len(), items.len()]);
    put32(&mut out, &[size, start]);
    put16(&mut out, &[comment.len()]);
    out.extend_from_slice(comment);
    out
}

fn first() -> Item {
    stored("mmdvmhost", MMDVMHOST)
}

fn refusal(upload: &[u8]) -> E {
    match Archive::open(upload) {
        Err(error) => error,
        Ok(archive) => panic!("expected a refusal, got {archive:?}"),
    }
}

/// The refusal for a zip of one good file followed by `items`.
fn refused(items: &[Item]) -> E {
    refusal(&zip(&[&[first()][..], items].concat()))
}

fn entries(upload: &[u8]) -> usize {
    Archive::open(upload).map_or(usize::MAX, |archive| archive.entries().len())
}

#[test]
fn lists_the_entries_of_a_good_zip() {
    let items = [
        first(),
        deflated("dmrgateway", 300),
        folder("profiles/"),
        stored("profiles/Home/mmdvmhost", MMDVMHOST),
        // Dots inside a name, a non-ASCII letter, "gzip" that is no ending.
        stored("a..b/ü-gzip", b""),
    ];
    let upload = zip_with_comment(&items, b"a comment");
    let archive = Archive::open(&upload).expect("opened");
    let listed = archive.entries().iter();
    let listed: Vec<_> = listed
        .map(|e| (e.name(), e.size(), e.is_folder()))
        .collect();
    let expected = [
        ("mmdvmhost", MMDVMHOST.len(), false),
        ("dmrgateway", 300, false),
        ("profiles/", 0, true),
        ("profiles/Home/mmdvmhost", MMDVMHOST.len(), false),
        ("a..b/ü-gzip", 0, false),
    ];
    assert_eq!(listed, expected);
    // NFR-4: Debug shows the entries, never the upload's bytes.
    let debug = format!("{archive:?}");
    assert!(debug.contains("dmrgateway"), "{debug}");
    assert!(!debug.contains("N0CALL"), "{debug}");

    assert_eq!(entries(&zip(&[])), 0);
}

#[test]
fn zip_slip_and_other_bad_names_are_refused() {
    let long = "a".repeat(MAX_NAME_BYTES + 1);
    let names = "../etc/cron.d/x|a/../../b|/etc/passwd|..|dir\\file|a\0b|a\nb|";
    for name in names.split('|').chain([long.as_str()]) {
        assert_eq!(refused(&[stored(name, b"x")]), E::BadName(1), "{name:?}");
    }
    let mut not_utf8 = stored("x", b"x");
    not_utf8.name = vec![0xFF, 0xFE];
    assert_eq!(refused(&[not_utf8]), E::BadName(1));
}

#[test]
fn a_zip_bomb_is_refused_from_its_directory() {
    // 60 files listed as 64 KiB each, from 80 bytes: 3.75 MiB from 12 KiB.
    let file = |i: usize| deflated(&format!("f{i}"), MAX_ENTRY_BYTES);
    let items: Vec<Item> = (0..60).map(file).collect();
    assert!(zip(&items).len() < 16 * 1024);
    assert_eq!(refused(&items), E::Ratio);

    // One 64 KiB file listed 70 times (overlapping entries): 4.4 MiB.
    let real = stored("f0", &vec![b'#'; MAX_ENTRY_BYTES]);
    let again = |i: usize| Item {
        name: format!("f{i}").into_bytes(),
        alias: Some(1),
        ..real.clone()
    };
    let items: Vec<Item> = [real.clone()]
        .into_iter()
        .chain((1..70).map(again))
        .collect();
    assert_eq!(refused(&items), E::TotalTooLarge);

    // One file over the per-file limit, and one at it.
    let big = deflated("big", MAX_ENTRY_BYTES + 1);
    assert_eq!(refused(&[big]), E::EntryTooLarge("big".into()));
    assert_eq!(entries(&zip(&[real])), 1);
}

#[test]
fn too_many_entries_and_an_oversize_upload_are_refused() {
    let empty = |i: usize| stored(&format!("f{i}"), b"");
    let files = |count: usize| zip(&(0..count).map(empty).collect::<Vec<Item>>());
    assert_eq!(refusal(&files(MAX_ENTRIES + 1)), E::TooManyEntries);
    assert_eq!(entries(&files(MAX_ENTRIES)), MAX_ENTRIES);

    let mut upload = zip(&[first()]);
    upload.resize(MAX_UPLOAD_BYTES, 0);
    assert_eq!(refusal(&upload), E::NotZip);
    upload.push(0);
    assert_eq!(refusal(&upload), E::UploadTooLarge);
}

#[test]
fn links_encrypted_entries_and_nested_archives_are_refused() {
    let kinds = [
        ("link", SYMLINK),
        ("device", 0o020_644 << 16),
        ("folder-without-slash", FOLDER),
        ("file-with-slash/", REGULAR),
    ];
    for (name, attrs) in kinds {
        let item = Item {
            attrs,
            ..stored(name, b"")
        };
        assert_eq!(refused(&[item]), E::NotAFile(name.into()));
    }
    // The encrypted bit, and the strong-encryption bit.
    for flags in [1, 0x40] {
        let item = Item {
            flags,
            ..stored("dmrgateway", b"x")
        };
        assert_eq!(refused(&[item]), E::Encrypted("dmrgateway".into()));
    }
    for name in ["old-backup.zip", "logs.TAR.GZ", "x.tgz", "x.7z"] {
        assert_eq!(refused(&[stored(name, b"x")]), E::Nested(name.into()));
    }
    let twice = [stored("dmrgateway", b"a"), stored("dmrgateway", b"b")];
    assert_eq!(refused(&twice), E::Duplicate("dmrgateway".into()));
}

#[test]
fn uploads_that_are_not_a_readable_zip_are_refused() {
    let good = zip(&[first(), deflated("dmrgateway", 300)]);
    // No zip at all, no end record, a byte after it, a cut-off upload.
    let trailing = [good.as_slice(), &[0]].concat();
    let cut = &good[..good.len() - 1];
    let not_zip: [&[u8]; 5] = [
        b"",
        MMDVMHOST,
        b"PK\x03\x04 and nothing else",
        &trailing,
        cut,
    ];
    for upload in not_zip {
        assert_eq!(refusal(upload), E::NotZip);
    }

    // End-record fields: another disk, counts that differ, a directory
    // that doesn't end at the end record.
    let end = good.len() - END_LEN;
    for (offset, flip) in [(4, 1u8), (6, 1), (8, 1), (12, 1), (16, 1), (17, 0xFF)] {
        let mut upload = good.clone();
        upload[end + offset] ^= flip;
        assert_eq!(refusal(&upload), E::Malformed, "end record +{offset}");
    }
    // Fewer entries listed than the directory holds.
    let mut fewer = good.clone();
    (fewer[end + 8], fewer[end + 10]) = (1, 1);
    assert_eq!(refusal(&fewer), E::Malformed);

    // The second directory entry: a wrong signature, another compression
    // method, another disk, a name or extra field running past the
    // directory, packed data that can't fit before it.
    let entry = end - (46 + "dmrgateway".len());
    for (offset, value) in [
        (0, b'Q'),
        (10, 12u8),
        (34, 1),
        (29, 0xFF),
        (31, 0xFF),
        (22, 0x0F),
    ] {
        let mut upload = good.clone();
        upload[entry + offset] = value;
        assert_eq!(refusal(&upload), E::Malformed, "directory +{offset}");
    }

    // A stored file whose two sizes disagree; a folder with data.
    let sizes = Item {
        size: 11,
        ..stored("dmrgateway", b"twelve bytes")
    };
    assert_eq!(refused(&[sizes]), E::Malformed);
    let with_data = Item {
        size: 1,
        ..folder("profiles/")
    };
    assert_eq!(refused(&[with_data]), E::Malformed);
}

/// SR-10 (decision 102): arbitrary bytes never panic the reader. A fixed
/// xorshift sequence damages a good zip in every part, and feeds noise.
#[test]
fn arbitrary_uploads_never_panic() {
    let mut state = 0x9E37_79B9_7F4A_7C15_u64;
    let mut next = move |below: usize| -> usize {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        usize::try_from(state % 65_521).map_or(0, |n| n % below.max(1))
    };
    let items = [
        first(),
        deflated("dmrgateway", 300),
        folder("profiles/"),
        stored("profiles/Home/mmdvmhost", MMDVMHOST),
    ];
    let good = zip_with_comment(&items, b"comment");
    let tail = good.len() - END_LEN - b"comment".len();
    let (mut accepted, mut refused) = (0, 0);
    for round in 0..20_000 {
        let mut upload = good.clone();
        match round % 4 {
            0 => {
                for _ in 0..=next(3) {
                    let at = next(upload.len());
                    upload[at] = u8::try_from(next(256)).unwrap_or(0);
                }
            }
            1 => {
                let at = next(upload.len());
                upload[at] ^= 1 << next(8);
            }
            2 => {
                let from = next(upload.len());
                upload.drain(from..(from + next(40)).min(good.len()));
            }
            _ => {
                // Noise between a zip's first bytes and a real end record.
                upload = b"PK\x03\x04".to_vec();
                upload.extend((0..next(200)).map(|_| u8::try_from(next(256)).unwrap_or(0)));
                upload.extend_from_slice(&good[tail..]);
            }
        }
        match Archive::open(&upload) {
            Ok(_) => accepted += 1,
            Err(_) => refused += 1,
        }
    }
    // Both happen: damage outside the checked fields is harmless.
    assert!(
        accepted > 100 && refused > 10_000,
        "{accepted} accepted, {refused} refused"
    );
}

//! Checking and unpacking an uploaded backup zip (#497, FR-12a, SR-13),
//! with a fake adapter. The zips are built byte by byte here, so a test
//! controls every header field (sizes that lie, flags, file types). All
//! content is synthetic.

use ferrospot_config::import::archive::{
    MAX_ENTRIES, MAX_ENTRY_BYTES, MAX_NAME_BYTES, MAX_RATIO, MAX_TOTAL_BYTES, MAX_UPLOAD_BYTES,
};
use ferrospot_config::import::{Adapter, Archive, ArchiveError as E, unpack};

const SYMLINK: u32 = 0o120_777 << 16;
const REGULAR: u32 = 0o100_644 << 16;
const FOLDER: u32 = 0o040_755 << 16;
const END_LEN: usize = 22;
const MMDVMHOST: &[u8] = b"[General]\nCallsign=N0CALL\nId=1234567\n";
const GATEWAY: &[u8] = b"[DMR Network 1]\nPassword=not-a-real-password\n";

/// CRC-32 by the textbook method, written apart from the code under test.
fn crc(bytes: &[u8]) -> usize {
    let mut crc = u32::MAX;
    for &byte in bytes {
        crc ^= u32::from(byte);
        for _ in 0..8 {
            crc = if crc & 1 == 1 {
                (crc >> 1) ^ 0xEDB8_8320
            } else {
                crc >> 1
            };
        }
    }
    usize::try_from(!crc).unwrap_or(usize::MAX)
}

/// One zip entry, every header field open to a test.
#[derive(Clone)]
struct Item {
    name: Vec<u8>,
    /// The name in the local header, when it differs.
    local_name: Option<Vec<u8>>,
    packed: Vec<u8>,
    method: u16,
    flags: u16,
    size: usize,
    crc: usize,
    attrs: u32,
    /// Point at the local header of this earlier item and write none.
    alias: Option<usize>,
}

fn stored(name: &str, data: &[u8]) -> Item {
    Item {
        name: name.as_bytes().to_vec(),
        local_name: None,
        packed: data.to_vec(),
        method: 0,
        flags: 0,
        size: data.len(),
        crc: crc(data),
        attrs: REGULAR,
        alias: None,
    }
}

/// An entry only listed as deflated, to 80 bytes from `size`, for the
/// checks made from the directory. Its data isn't a deflate stream.
fn deflated(name: &str, size: usize) -> Item {
    Item {
        packed: vec![0; 80],
        method: 8,
        size,
        ..stored(name, b"")
    }
}

/// A really deflated entry.
fn compressed(name: &str, data: &[u8]) -> Item {
    Item {
        packed: miniz_oxide::deflate::compress_to_vec(data, 6),
        method: 8,
        ..stored(name, data)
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
        let name = item.local_name.as_ref().unwrap_or(&item.name);
        out.extend_from_slice(b"PK\x03\x04");
        put16(&mut out, &[20, flags, method, 0, 0]);
        put32(&mut out, &[item.crc, item.packed.len(), item.size]);
        put16(&mut out, &[name.len(), 0]);
        out.extend_from_slice(name);
        out.extend_from_slice(&item.packed);
    }
    let start = out.len();
    for (item, &offset) in items.iter().zip(&offsets) {
        let (flags, method) = (usize::from(item.flags), usize::from(item.method));
        out.extend_from_slice(b"PK\x01\x02");
        // Made by Unix (3), so the external attributes hold the file mode.
        put16(&mut out, &[0x0314, 20, flags, method, 0, 0]);
        put32(&mut out, &[item.crc, item.packed.len(), item.size]);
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
    // Other spellings of a name an adapter knows, and characters that
    // don't show: a right-to-left override, a zero-width space, a BOM.
    let spellings = "./mmdvmhost|a//b|a/./b|a//|/|C:/mmdvmhost|c:mmdvmhost\
        |mmdvm\u{202E}tsoh|mmdvm\u{200B}host|\u{FEFF}mmdvmhost|a\u{2066}b|a\u{AD}b";
    for name in names.split('|').chain(spellings.split('|')).chain([&*long]) {
        assert_eq!(refused(&[stored(name, b"x")]), E::BadName(1), "{name:?}");
    }
    let mut not_utf8 = stored("x", b"x");
    not_utf8.name = vec![0xFF, 0xFE];
    assert_eq!(refused(&[not_utf8]), E::BadName(1));

    // The passing side: the longest name, a colon that is no drive prefix.
    let longest = "a".repeat(MAX_NAME_BYTES);
    assert_eq!(entries(&zip(&[stored(&longest, b"x")])), 1);
    assert_eq!(entries(&zip(&[folder("Home: DMR/")])), 1);
    // Two names that differ only by case are one name twice.
    for name in ["MMDVMHost", "MMDVMHOST"] {
        assert_eq!(refused(&[stored(name, b"x")]), E::Duplicate(name.into()));
    }
    let twins = [folder("profiles/É/"), folder("Profiles/é/")];
    assert_eq!(refused(&twins), E::Duplicate("Profiles/é/".into()));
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
fn the_total_and_the_ratio_pass_at_their_limits() {
    // 64 files listed as 64 KiB each are exactly 4 MiB; a comment keeps
    // the upload large enough for the ratio. One more byte is refused.
    let file = |i: usize| deflated(&format!("f{i}"), MAX_ENTRY_BYTES);
    let mut items: Vec<Item> = (0..64).map(file).collect();
    let listed: usize = items.iter().map(|item| item.size).sum();
    assert_eq!(u64::try_from(listed), Ok(MAX_TOTAL_BYTES));
    let comment = vec![b' '; 40_000];
    assert_eq!(entries(&zip_with_comment(&items, &comment)), 64);
    items.push(deflated("one-more", 1));
    assert_eq!(
        refusal(&zip_with_comment(&items, &comment)),
        E::TotalTooLarge
    );

    // One file listed as exactly 100 times the upload, then a byte more.
    let ratio = usize::try_from(MAX_RATIO).expect("small");
    let limit = zip(&[deflated("f", 0)]).len() * ratio;
    assert_eq!(entries(&zip(&[deflated("f", limit)])), 1);
    assert_eq!(refusal(&zip(&[deflated("f", limit + 1)])), E::Ratio);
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

/// Recognises a backup that holds a file named `marker`; reads every file
/// except `wpa_supplicant.conf`.
#[derive(Debug)]
struct Fake {
    id: &'static str,
    marker: &'static str,
    folders: bool,
}

impl Adapter for Fake {
    fn id(&self) -> &'static str {
        self.id
    }
    fn recognises(&self, names: &[&str]) -> bool {
        names.contains(&self.marker)
    }
    fn allows_folders(&self) -> bool {
        self.folders
    }
    fn reads(&self, name: &str) -> bool {
        name != "wpa_supplicant.conf"
    }
}

const FLAT: Fake = Fake {
    id: "fake",
    marker: "mmdvmhost",
    folders: false,
};
const FOLDERS: Fake = Fake {
    id: "fake-folders",
    marker: "profiles/Home/mmdvmhost",
    folders: true,
};

fn unpack_refusal(upload: &[u8], adapters: &[&dyn Adapter]) -> E {
    match unpack(upload, adapters) {
        Err(error) => error,
        Ok(backup) => panic!("expected a refusal, got {backup:?}"),
    }
}

/// `item` with another size and checksum in its headers.
fn listed(item: Item, size: usize, crc: usize) -> Item {
    Item { size, crc, ..item }
}

/// The refusal for unpacking one good file followed by `items`, with the
/// adapter that allows no folders.
fn unreadable(items: &[Item]) -> E {
    unpack_refusal(&zip(&[&[first()][..], items].concat()), &[&FLAT])
}

#[test]
fn unpacks_the_files_the_adapter_reads() {
    let items = [
        first(),
        compressed("dmrgateway", GATEWAY),
        stored("wpa_supplicant.conf", b"psk=not-a-real-key\n"),
        stored("empty", b""),
        compressed("empty-deflated", b""),
        compressed("full", &vec![b'#'; MAX_ENTRY_BYTES]),
    ];
    let upload = zip_with_comment(&items, b"a comment");
    let backup = unpack(&upload, &[&FOLDERS, &FLAT]).expect("unpacked");
    assert_eq!(backup.adapter().id(), "fake");
    let names = "mmdvmhost dmrgateway wpa_supplicant.conf empty empty-deflated full";
    assert_eq!(backup.names().join(" "), names);
    let files = backup.files().iter();
    let files: Vec<(&str, &[u8])> = files.map(|f| (f.name(), f.bytes())).collect();
    let full = vec![b'#'; MAX_ENTRY_BYTES];
    let expected: [(&str, &[u8]); 5] = [
        ("mmdvmhost", MMDVMHOST),
        ("dmrgateway", GATEWAY),
        ("empty", b""),
        ("empty-deflated", b""),
        ("full", &full),
    ];
    assert_eq!(files, expected);
    // NFR-4: Debug names the files, and never shows what they hold.
    let debug = format!("{backup:?}");
    assert!(debug.contains("dmrgateway"), "{debug}");
    assert!(!debug.contains("not-a-real") && !debug.contains("N0CALL"));
    // A file the adapter doesn't read isn't inflated: its damage is unseen.
    let unread = listed(compressed("wpa_supplicant.conf", b"psk=x\n"), 6, 0);
    let backup = unpack(&zip(&[first(), unread]), &[&FLAT]);
    assert_eq!(backup.map(|b| b.files().len()), Ok(1));
}

#[test]
fn sizes_that_lie_are_caught_when_the_file_is_inflated() {
    let text = vec![b'#'; 1000];
    let corrupt = E::Corrupt("dmrgateway".into());
    let real = || compressed("dmrgateway", &text);

    // The deflate stream holds more than the directory lists: inflating
    // stops at the listed size, even when those first bytes check out.
    let more = listed(real(), 10, crc(&text[..10]));
    assert_eq!(unreadable(&[more]), corrupt);
    // 64 KiB of zeros in under 100 bytes, listed as 100 bytes.
    let zeros = vec![0; MAX_ENTRY_BYTES];
    let bomb = listed(compressed("dmrgateway", &zeros), 100, crc(&zeros[..100]));
    assert!(bomb.packed.len() < 100);
    assert_eq!(unreadable(&[bomb]), corrupt);

    // It holds less; another checksum; no deflate stream at all; cut off.
    let fewer = listed(real(), 2000, crc(&text));
    let checksum = listed(real(), 1000, crc(&text) ^ 1);
    let stored_checksum = listed(stored("dmrgateway", &text), 1000, 7);
    let mut cut = real();
    cut.packed.truncate(cut.packed.len() - 4);
    let garbage = deflated("dmrgateway", 300);
    for item in [fewer, checksum, stored_checksum, cut, garbage] {
        assert_eq!(unreadable(&[item]), corrupt);
    }

    // The local header names another file (also what an entry listed
    // twice under two names comes to), is encrypted, lists another
    // method, isn't a local header, or its name runs past the upload.
    let renamed = Item {
        local_name: Some(b"ysfgateway".to_vec()),
        ..stored("dmrgateway", &text)
    };
    assert_eq!(unreadable(&[renamed]), corrupt);
    let alias = Item {
        name: b"dmrgateway".to_vec(),
        alias: Some(0),
        ..first()
    };
    assert_eq!(unreadable(&[alias]), corrupt);
    let good = zip(&[first(), stored("dmrgateway", &text)]);
    let local = 30 + "mmdvmhost".len() + MMDVMHOST.len();
    for (offset, value) in [(6, 1u8), (8, 8), (0, b'Q'), (27, 0xFF), (29, 0xFF)] {
        let mut upload = good.clone();
        upload[local + offset] = value;
        assert_eq!(
            unpack_refusal(&upload, &[&FLAT]),
            corrupt,
            "local +{offset}"
        );
    }
    // An extra field in the local header pushes the data into the directory.
    let mut pushed = good.clone();
    pushed[local + 28] = 1;
    assert_eq!(unpack_refusal(&pushed, &[&FLAT]), corrupt);
    // An empty file listed as starting where the directory does.
    let mut outside = zip(&[first(), stored("empty", b"")]);
    let entry = outside.len() - END_LEN - (46 + "empty".len());
    let start = outside.len() - END_LEN - 2 * 46 - "mmdvmhostempty".len();
    outside[entry + 42..entry + 44]
        .copy_from_slice(&u16::try_from(start).expect("small").to_le_bytes());
    assert_eq!(
        unpack_refusal(&outside, &[&FLAT]),
        E::Corrupt("empty".into())
    );

    // An archive by content, under an ordinary name.
    let inner = zip(&[first()]);
    for content in [inner.as_slice(), &[0x1F, 0x8B, 8, 0], b"PK\x05\x06"] {
        let nested = E::Nested("ysfgateway".into());
        assert_eq!(unreadable(&[compressed("ysfgateway", content)]), nested);
    }
}

#[test]
fn folders_need_an_adapter_that_allows_them() {
    let items = [
        folder("profiles/"),
        folder("profiles/Home/"),
        compressed("profiles/Home/mmdvmhost", MMDVMHOST),
        first(),
    ];
    let upload = zip(&items);
    let backup = unpack(&upload, &[&FOLDERS]).expect("unpacked");
    assert_eq!(backup.names(), ["profiles/Home/mmdvmhost", "mmdvmhost"]);
    assert_eq!(backup.files().len(), 2);

    // The same zip for an adapter without folders; a file in a folder
    // that has no entry of its own.
    let folder = E::Folder("profiles/".into());
    assert_eq!(unpack_refusal(&upload, &[&FLAT]), folder);
    let file = E::Folder("dir/file".into());
    assert_eq!(unreadable(&[stored("dir/file", b"x")]), file);
}

#[test]
fn an_unrecognised_zip_gets_the_plain_message() {
    let message = "This isn't a Pi-Star or WPSD Classic backup FerroSpot can read.";
    // No adapter knows the files, whatever the upload was called; the
    // marker only as a folder's name, or in another case; an empty zip;
    // no adapters at all.
    let both: [&dyn Adapter; 2] = [&FLAT, &FOLDERS];
    let uploads = [
        zip(&[stored("holiday-photos.txt", b"x")]),
        zip(&[folder("mmdvmhost/")]),
        zip(&[stored("MMDVMHost", MMDVMHOST)]),
        zip(&[]),
    ];
    for upload in &uploads {
        let error = unpack_refusal(upload, &both);
        assert_eq!(error, E::Unrecognised);
        assert_eq!(error.to_string(), message);
    }
    assert_eq!(unpack_refusal(&zip(&[first()]), &[]), E::Unrecognised);
    // Two adapters claim it: refused, not guessed.
    let twin = Fake { id: "twin", ..FLAT };
    let error = unpack_refusal(&zip(&[first()]), &[&FLAT, &twin]);
    assert_eq!(error, E::Unrecognised);
    // A refusal from the checks comes before any adapter is asked.
    assert_eq!(unpack_refusal(MMDVMHOST, &both), E::NotZip);
}

/// SR-13: nothing is written to disk. The test runs itself again with a
/// temp dir that can't be created or written (a path under a regular
/// file), and unpacking still works there.
#[test]
fn unpacking_needs_no_temp_dir() {
    const CHILD: &str = "FSP_TEST_IMPORT_NO_TMP";
    let exe = std::env::current_exe().expect("test binary");
    if std::env::var_os(CHILD).is_none() {
        let status = std::process::Command::new(&exe)
            .args(["--exact", "unpacking_needs_no_temp_dir"])
            .env(CHILD, "1")
            .env("TMPDIR", exe.join("no-such-dir"))
            .status()
            .expect("child test run");
        assert!(status.success(), "{status}");
        return;
    }
    let tmp = std::env::temp_dir();
    assert!(tmp.starts_with(&exe), "{}", tmp.display());
    assert!(std::fs::write(tmp.join("probe"), b"x").is_err());
    let upload = zip(&[first(), compressed("dmrgateway", GATEWAY)]);
    let files = unpack(&upload, &[&FLAT]).map(|backup| backup.files().len());
    assert_eq!(files, Ok(2));
}

/// SR-10 (decision 102): arbitrary bytes never panic the reader or the
/// unpacker. A fixed xorshift sequence damages a good zip in every part,
/// and feeds noise.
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
        compressed("dmrgateway", &GATEWAY.repeat(40)),
        folder("profiles/"),
        stored("profiles/Home/mmdvmhost", MMDVMHOST),
    ];
    let good = zip_with_comment(&items, b"comment");
    let adapters: [&dyn Adapter; 1] = [&FOLDERS];
    assert_eq!(unpack(&good, &adapters).map(|b| b.files().len()), Ok(3));
    let tail = good.len() - END_LEN - b"comment".len();
    let (mut accepted, mut refused, mut unpacked) = (0, 0, 0);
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
        // Whatever the reader accepts, the unpacker takes without a panic.
        if Archive::open(&upload).is_ok() {
            accepted += 1;
        } else {
            refused += 1;
        }
        unpacked += usize::from(unpack(&upload, &adapters).is_ok());
    }
    // Both happen: damage outside the checked fields is harmless.
    assert!(
        accepted > 100 && refused > 10_000 && unpacked > 0 && unpacked < accepted,
        "{accepted} accepted, {refused} refused, {unpacked} unpacked"
    );
}

//! The Raspberry Pi HAT ID EEPROM (#751): which add-on board is fitted.
//!
//! At boot the Pi's firmware reads a HAT's ID EEPROM and puts what it says
//! into the device tree, which Linux shows as `/proc/device-tree/hat/`: one
//! file per property (`product`, `product_id`, `product_ver`, `vendor`,
//! `uuid`), each a NUL-terminated string. The M17 Project SX1255 shield
//! (rev B, and rev A with the EEPROM retrofitted) carries one; most MMDVM
//! hats don't.
//!
//! `/proc/device-tree` links into `/sys/firmware`, which every unprivileged
//! container (rootless Podman, Docker) masks, so inside FerroSpot's container
//! it is empty unless the host binds it in read-only, at [`BIND_DIR`]
//! (docs/host-prep.md, the SX1255 drop-in). FerroSpot looks there first, then
//! at [`PROC_DIR`] (outside a container). It reads once, at start: the
//! firmware fills the directory at boot and nothing changes it later.
//!
//! None of this is ever an error. No directory (no HAT, a HAT without an
//! EEPROM, no bind) or nothing readable in it means no `hat` in the status.
//! Each file is read up to [`MAX_FILE_BYTES`]; the value is the text before
//! the first NUL, with control characters dropped and invalid UTF-8 replaced,
//! trimmed, and left out when empty. Whatever HAT it is, it is reported as it
//! is: the web UI decides from `product_id` whether it names the radio.
//! The `uuid` identifies the one board, so anonymous viewers don't get it
//! (`auth/viewer.rs`, decision 53).

use std::io::Read;
use std::path::Path;

use serde::Serialize;

#[cfg(test)]
mod tests;

/// Where the host's `/proc/device-tree` is bound into the container.
pub const BIND_DIR: &str = "/run/device-tree/hat";
/// Where Linux shows it outside a container.
pub const PROC_DIR: &str = "/proc/device-tree/hat";
/// The most read from each file. The EEPROM format allows long strings, but
/// a product or vendor name is short; this keeps a corrupt one bounded.
pub const MAX_FILE_BYTES: u64 = 256;

/// What a HAT's ID EEPROM says, each as the device tree has it (`product_id`
/// and `product_ver` are hex text such as `0x1255`).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct Hat {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub product: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub product_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub product_ver: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub vendor: Option<String>,
    /// The board's own id: signed-in users only.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub uuid: Option<String>,
}

/// Where [`find`] looks, in order: the container's bind first.
pub const SEARCH: [&str; 2] = [BIND_DIR, PROC_DIR];

/// The HAT, from the first of [`SEARCH`] that has one.
#[must_use]
pub fn find() -> Option<Hat> {
    find_in(&SEARCH.map(Path::new))
}

/// The HAT from the first of `dirs` that has one readable property.
#[must_use]
pub fn find_in(dirs: &[&Path]) -> Option<Hat> {
    dirs.iter().find_map(|dir| read(dir))
}

/// The HAT described in `dir`; `None` when nothing in it can be read.
#[must_use]
pub fn read(dir: &Path) -> Option<Hat> {
    let field = |name: &str| field(&dir.join(name));
    let hat = Hat {
        product: field("product"),
        product_id: field("product_id"),
        product_ver: field("product_ver"),
        vendor: field("vendor"),
        uuid: field("uuid"),
    };
    (hat != Hat::default()).then_some(hat)
}

/// One property's text, or `None` if the file is missing, unreadable or
/// holds nothing printable.
fn field(path: &Path) -> Option<String> {
    let mut raw = Vec::new();
    std::fs::File::open(path)
        .ok()?
        .take(MAX_FILE_BYTES)
        .read_to_end(&mut raw)
        .ok()?;
    clean(&raw)
}

/// The text before the first NUL, without control characters, trimmed.
fn clean(raw: &[u8]) -> Option<String> {
    let end = raw.iter().position(|&b| b == 0).unwrap_or(raw.len());
    let text: String = String::from_utf8_lossy(&raw[..end])
        .chars()
        .filter(|c| !c.is_control())
        .collect();
    let text = text.trim();
    (!text.is_empty()).then(|| text.to_owned())
}

//! Loopback ports for tests that need a number before anything listens on it,
//! or after nothing does. `tests/listen_policy.rs` includes this file too
//! (`#[path]`).

use std::net::TcpListener;
use std::sync::atomic::{AtomicU32, Ordering};

/// Where the OS starts looking for a port when a program asks for port 0:
/// 32768 on Linux by default, higher elsewhere.
const HANDED_OUT: u16 = 32_768;
const FIRST: u16 = 21_000;
const COUNT: u16 = 11_000;
const _: () = assert!(FIRST + COUNT <= HANDED_OUT);

/// A loopback port nothing listens on, never the same one twice in this test
/// process. It is below the range the OS picks from, so a server that another
/// test starts on `127.0.0.1:0` can't get it either: not before this test
/// binds it, and not after the test has let it go (#287, #797).
///
/// Tests use it for UDP too: only TCP is tried here, but the OS hands out no
/// UDP port below that range either. Two test processes on one machine start
/// at different ports and can still meet.
pub fn free_port() -> u16 {
    static NEXT: AtomicU32 = AtomicU32::new(0);
    // Two test runs on one machine start at different ports.
    let start = std::process::id();
    (0..COUNT)
        .map(|_| start.wrapping_add(NEXT.fetch_add(1, Ordering::Relaxed)))
        .map(|n| FIRST + u16::try_from(n % u32::from(COUNT)).unwrap())
        .find(|port| TcpListener::bind(("127.0.0.1", *port)).is_ok())
        .unwrap()
}

#[test]
fn free_ports_are_never_handed_out_twice() {
    let ports: std::collections::BTreeSet<u16> = (0..200).map(|_| free_port()).collect();
    assert_eq!(ports.len(), 200);
    assert!(ports.iter().all(|port| *port < HANDED_OUT), "{ports:?}");
}

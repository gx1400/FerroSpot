//! The live streams' slots: who may hold how many of the
//! [`MAX_SSE_SUBSCRIBERS`](crate::app::MAX_SSE_SUBSCRIBERS) (SR-11, decision
//! 146). Viewers without a session share a part of them, and one client
//! address gets a part of that, so a visitor can't keep the owner or the other
//! viewers from the live view.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use tokio::sync::OwnedSemaphorePermit;

use crate::app::State;
use crate::auth::http::Client;

/// Most streams without a session, all viewers together.
pub const MAX_VIEWER_STREAMS: usize = 24;

/// Most streams without a session for one client address.
pub const MAX_STREAMS_PER_VIEWER: usize = 4;

/// The open viewer streams by client ([`Client::key`]).
#[derive(Debug, Default)]
pub struct Viewers(Mutex<HashMap<String, usize>>);

impl Viewers {
    fn lock(&self) -> MutexGuard<'_, HashMap<String, usize>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn take(self: &Arc<Self>, client: String) -> Option<ViewerSlot> {
        let mut open = self.lock();
        let own = open.get(&client).copied().unwrap_or_default();
        if own >= MAX_STREAMS_PER_VIEWER || open.values().sum::<usize>() >= MAX_VIEWER_STREAMS {
            return None;
        }
        open.insert(client.clone(), own + 1);
        drop(open);
        Some(ViewerSlot {
            viewers: Arc::clone(self),
            client,
        })
    }
}

/// A viewer stream's part of the viewers' share.
#[derive(Debug)]
struct ViewerSlot {
    viewers: Arc<Viewers>,
    client: String,
}

impl Drop for ViewerSlot {
    fn drop(&mut self) {
        self.viewers.lock().retain(|client, own| {
            if *client == self.client {
                *own -= 1;
            }
            *own > 0
        });
    }
}

/// An open stream's slot, given back when it is dropped.
#[derive(Debug)]
pub struct Slot {
    _permit: OwnedSemaphorePermit,
    _viewer: Option<ViewerSlot>,
}

/// A slot for a new stream, or `None` (counted in the metrics) at a limit.
pub fn take(state: &State, viewer: bool, client: &Client) -> Option<Slot> {
    let slot = try_take(state, viewer, client);
    if slot.is_none() {
        crate::metrics::global().sse_rejected();
    }
    slot
}

fn try_take(state: &State, viewer: bool, client: &Client) -> Option<Slot> {
    let viewer = if viewer {
        Some(state.sse_viewers.take(client.key())?)
    } else {
        None
    };
    Some(Slot {
        _permit: Arc::clone(&state.sse_permits).try_acquire_owned().ok()?,
        _viewer: viewer,
    })
}

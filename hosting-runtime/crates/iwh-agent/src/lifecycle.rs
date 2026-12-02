//! A release's lifecycle on one host.
//!
//! ```text
//!            PUT                health passed        snapshot saved
//!   (none) ───────► booting ─────────────────► snapshotting ─────────► ready
//!                     │  ▲                          │                    │
//!               error │  │ PUT again (same spec)    │ error              │
//!                     ▼  │                          ▼                    │
//!                    failed ◄────────────────────────                    │
//!                     │                                                  │
//!                     └────────────── DELETE ──► draining ◄──────────────┘
//!                                                   │ idle, or the drain ends
//!                                                   ▼
//!                                                  gone
//! ```
//!
//! A job release (a cron service) skips the boot: once its image is on the
//! host it goes straight from booting to ready, and each run boots a machine
//! of its own (`Fleet::run`).
//!
//! ```text
//!            PUT               image fetched
//!   (none) ───────► booting ─────────────────► ready
//! ```
//!
//! The record is on disk, so a restarted agent resumes: a boot that was in
//! flight starts over (the machine died with the agent), a ready release
//! brings back its minimum instances, a drain finishes.

use iwh_proto::control::ReleaseState;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Event {
    /// `PUT` with the spec the record already has.
    Accepted,
    HealthPassed,
    SnapshotSaved,
    /// A job release's image is on the host; it has nothing to boot.
    Prepared,
    Failed(String),
    DrainRequested,
    Drained,
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{event:?} cannot happen to a release that is {from:?}")]
pub struct Invalid {
    pub from: ReleaseState,
    pub event: Event,
}

pub fn apply(from: ReleaseState, event: &Event) -> Result<ReleaseState, Invalid> {
    use ReleaseState::*;
    let to = match (from, event) {
        // A repeated PUT retries a failed or removed release and leaves
        // anything else as it is.
        (Failed | Gone, Event::Accepted) => Booting,
        (state, Event::Accepted) => state,
        (Booting, Event::HealthPassed) => Snapshotting,
        (Snapshotting, Event::SnapshotSaved) => Ready,
        (Booting, Event::Prepared) => Ready,
        (Booting | Snapshotting, Event::Failed(_)) => Failed,
        (Booting | Snapshotting | Ready | Failed | Draining, Event::DrainRequested) => Draining,
        (Gone, Event::DrainRequested) => Gone,
        (Draining, Event::Drained) => Gone,
        _ => {
            return Err(Invalid {
                from,
                event: event.clone(),
            });
        }
    };
    Ok(to)
}

/// What a restarted agent does with a persisted release.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Resume {
    /// Boot again from the image (the boot machine died with the agent).
    Reboot,
    /// Serve from the snapshot; persistent releases restore their minimum.
    Serve,
    /// Finish draining (its instances are already gone).
    FinishDrain,
    Nothing,
}

pub fn on_restart(state: ReleaseState) -> Resume {
    match state {
        ReleaseState::Booting | ReleaseState::Snapshotting => Resume::Reboot,
        ReleaseState::Ready => Resume::Serve,
        ReleaseState::Draining => Resume::FinishDrain,
        ReleaseState::Failed | ReleaseState::Gone => Resume::Nothing,
    }
}

/// Whether the proxy may send this release requests.
pub fn serves(state: ReleaseState) -> bool {
    matches!(state, ReleaseState::Ready | ReleaseState::Draining)
}

#[cfg(test)]
mod tests {
    use super::*;
    use ReleaseState::*;

    #[test]
    fn the_happy_path() {
        let s = apply(Booting, &Event::HealthPassed).unwrap();
        let s = apply(s, &Event::SnapshotSaved).unwrap();
        assert_eq!(s, Ready);
        let s = apply(s, &Event::DrainRequested).unwrap();
        assert_eq!(apply(s, &Event::Drained).unwrap(), Gone);
        assert_eq!(apply(Booting, &Event::Prepared).unwrap(), Ready);
        assert!(apply(Snapshotting, &Event::Prepared).is_err());
    }

    #[test]
    fn puts_are_idempotent_and_retry_failures() {
        for s in [Booting, Snapshotting, Ready, Draining] {
            assert_eq!(apply(s, &Event::Accepted).unwrap(), s);
        }
        assert_eq!(apply(Failed, &Event::Accepted).unwrap(), Booting);
        assert_eq!(apply(Gone, &Event::Accepted).unwrap(), Booting);
    }

    #[test]
    fn impossible_events_are_refused() {
        assert!(apply(Ready, &Event::Failed("x".into())).is_err());
        assert!(apply(Ready, &Event::HealthPassed).is_err());
        assert!(apply(Booting, &Event::SnapshotSaved).is_err());
        assert!(apply(Ready, &Event::Drained).is_err());
        assert_eq!(apply(Gone, &Event::DrainRequested).unwrap(), Gone);
    }

    #[test]
    fn restart_resumes_by_state() {
        assert_eq!(on_restart(Snapshotting), Resume::Reboot);
        assert_eq!(on_restart(Ready), Resume::Serve);
        assert_eq!(on_restart(Draining), Resume::FinishDrain);
        assert_eq!(on_restart(Failed), Resume::Nothing);
        assert!(serves(Draining) && !serves(Booting));
    }
}

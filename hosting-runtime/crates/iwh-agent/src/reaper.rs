//! Cleaning up what nothing refers to any more.
//!
//! The control plane's reaper is authoritative for releases: it reads
//! `GET /v1/services` and deletes what it no longer knows, which drains them
//! here. This one is the host's: machines do not survive an agent restart
//! (it cannot adopt a VMM it did not start), so at start it removes every
//! instance directory, namespace and cgroup; and on a timer it forgets
//! releases that have been gone a while, and removes snapshot directories
//! with no record and images no live release uses.

use std::collections::BTreeSet;

use iwh_proto::control::ReleaseState;

/// How long a gone release keeps its record, so `GET` still answers.
pub const KEEP_GONE_MS: u64 = 60 * 60 * 1000;
/// How long an unused image stays, in case the release comes back.
pub const KEEP_IMAGE_MS: u64 = 24 * 60 * 60 * 1000;

/// Records to forget: gone for longer than [`KEEP_GONE_MS`].
pub fn expired<'a>(
    records: impl IntoIterator<Item = (&'a str, ReleaseState, u64)>,
    now_ms: u64,
) -> Vec<&'a str> {
    records
        .into_iter()
        .filter(|(_, state, updated)| {
            *state == ReleaseState::Gone && now_ms.saturating_sub(*updated) > KEEP_GONE_MS
        })
        .map(|(key, _, _)| key)
        .collect()
}

/// Directories present on disk that no record names.
pub fn orphans<'a>(known: &BTreeSet<String>, present: &'a [String]) -> Vec<&'a str> {
    present
        .iter()
        .filter(|p| !known.contains(*p))
        .map(String::as_str)
        .collect()
}

/// Images (by digest) no live release refers to, unused for long enough.
pub fn unused_images<'a>(
    referenced: &BTreeSet<String>,
    present: &'a [(String, u64)],
    now_ms: u64,
) -> Vec<&'a str> {
    present
        .iter()
        .filter(|(digest, modified)| {
            !referenced.contains(digest) && now_ms.saturating_sub(*modified) > KEEP_IMAGE_MS
        })
        .map(|(digest, _)| digest.as_str())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn forgets_long_gone_releases_only() {
        let now = 10 * KEEP_GONE_MS;
        let records = [
            ("a", ReleaseState::Gone, now - KEEP_GONE_MS - 1),
            ("b", ReleaseState::Gone, now - 1),
            ("c", ReleaseState::Ready, 0),
            ("d", ReleaseState::Failed, 0),
        ];
        assert_eq!(expired(records, now), ["a"]);
    }

    #[test]
    fn orphans_and_unused_images() {
        let known: BTreeSet<String> = ["s/r1".to_owned()].into();
        let present = ["s/r1".to_owned(), "s/r2".to_owned()];
        assert_eq!(orphans(&known, &present), ["s/r2"]);

        let referenced: BTreeSet<String> = ["aa".to_owned()].into();
        let now = 3 * KEEP_IMAGE_MS;
        let images = [
            ("aa".to_owned(), 0),
            ("bb".to_owned(), 0),
            ("cc".to_owned(), now - 5),
        ];
        assert_eq!(unused_images(&referenced, &images, now), ["bb"]);
    }
}

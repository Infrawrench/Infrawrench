//! The host agent and the guest agent, over virtio-vsock.
//!
//! Both VMMs we run (Cloud Hypervisor and Firecracker) expose a guest's vsock
//! on the host as a Unix socket ("hybrid vsock"): the host connects to it and
//! writes `CONNECT <port>\n`. Two guest ports are used, and the host always
//! dials, so nothing on the host listens for a guest:
//!
//! - [`CONTROL_PORT`]: newline-delimited JSON, [`HostMessage`] one way and
//!   [`GuestMessage`] the other. The guest greets every new connection with
//!   [`GuestMessage::Hello`]. A snapshot resets every vsock connection (both
//!   VMMs send a transport reset), so after a restore the host dials again
//!   and the guest's listener, which survives, answers.
//! - [`PROXY_PORT`]: one HTTP connection per vsock connection. The guest
//!   writes [`PROXY_GREETING`] and a newline, then pipes bytes to the app's
//!   port on the guest's loopback. The greeting exists because Firecracker
//!   answers `CONNECT` with `OK <port>\n` and Cloud Hypervisor documents that
//!   answer only for SEQPACKET sockets: the host skips lines until the
//!   greeting, so it never waits for an answer that is not coming.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

pub const PROTOCOL_VERSION: u32 = 1;
pub const CONTROL_PORT: u32 = 1024;
pub const PROXY_PORT: u32 = 1025;
pub const PROXY_GREETING: &str = "IWH1";
/// No control line is longer; a guest log line is cut to [`MAX_LOG_LINE`].
pub const MAX_LINE: usize = 64 * 1024;
pub const MAX_LOG_LINE: usize = 16 * 1024;

/// What the app is and how to tell it is up.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppConfig {
    /// Run by `/bin/sh -c`; `None` runs `/app/start`.
    pub start: Option<String>,
    pub port: u16,
    pub env: BTreeMap<String, String>,
    pub health_check_path: String,
    pub health_timeout_seconds: u32,
}

/// What makes a restored clone distinct from its siblings. Sent once per
/// restore, before any request reaches the clone.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreIdentity {
    /// Increases with every restore of this snapshot on this host.
    pub generation: u64,
    /// 32 fresh random bytes, hex, mixed into the guest kernel's pool on top
    /// of the VM Generation ID's reseed.
    pub seed: String,
    /// The host's wall clock when the message was written, in nanoseconds
    /// since the Unix epoch; the guest steps its clock to it.
    pub unix_time_ns: u64,
    pub instance_id: String,
    pub hostname: String,
    /// A fresh locally administered MAC for the guest's interface.
    pub mac: String,
    /// Kill TCP connections that were open when the snapshot was taken.
    pub drop_connections: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum HostMessage {
    /// Start the app (once per boot) and report [`GuestMessage::Ready`] when
    /// its health check passes.
    Start(AppConfig),
    /// Run the app once as a job (once per boot): no health check and no
    /// proxied requests; [`GuestMessage::Exited`] says how it ended.
    Run(AppConfig),
    /// Apply a restore identity, run the restore hooks, then answer
    /// [`GuestMessage::Restored`].
    Restore(RestoreIdentity),
    /// Stop the app: SIGTERM, then SIGKILL after the grace period.
    #[serde(rename_all = "camelCase")]
    Stop {
        grace_seconds: u32,
    },
    Ping,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum GuestPhase {
    /// No app yet.
    Idle,
    /// The app is running and has not passed its health check.
    Starting,
    /// The app passed its health check.
    Ready,
    /// The app exited.
    Exited,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Stream {
    Stdout,
    Stderr,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum GuestMessage {
    #[serde(rename_all = "camelCase")]
    Hello {
        version: u32,
        phase: GuestPhase,
        /// The last restore generation applied (0 on the boot that made the
        /// snapshot).
        generation: u64,
    },
    /// The health check passed: ready for a snapshot.
    #[serde(rename_all = "camelCase")]
    Ready {
        start_ms: u64,
    },
    Restored {
        generation: u64,
    },
    #[serde(rename_all = "camelCase")]
    Log {
        stream: Stream,
        line: String,
        at_ms: u64,
    },
    Exited {
        code: Option<i32>,
        signal: Option<i32>,
    },
    Failed {
        message: String,
    },
    Pong,
}

/// One message, newline terminated.
pub fn encode<T: Serialize>(message: &T) -> Vec<u8> {
    // Serialising these types cannot fail: no maps with non-string keys, no
    // custom serialisers.
    let mut out = serde_json::to_vec(message).unwrap_or_default();
    out.push(b'\n');
    out
}

pub fn decode<'a, T: Deserialize<'a>>(line: &'a [u8]) -> Result<T, serde_json::Error> {
    let line = line.strip_suffix(b"\n").unwrap_or(line);
    let line = line.strip_suffix(b"\r").unwrap_or(line);
    serde_json::from_slice(line)
}

/// Cut a log line to [`MAX_LOG_LINE`] bytes on a character boundary.
pub fn clip_log_line(line: &str) -> &str {
    if line.len() <= MAX_LOG_LINE {
        return line;
    }
    let mut end = MAX_LOG_LINE;
    while !line.is_char_boundary(end) {
        end -= 1;
    }
    &line[..end]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn messages_round_trip_one_per_line() {
        let start = HostMessage::Start(AppConfig {
            start: Some("node server.js".into()),
            port: 3000,
            env: BTreeMap::from([("A".into(), "1".into())]),
            health_check_path: "/health".into(),
            health_timeout_seconds: 30,
        });
        let bytes = encode(&start);
        assert_eq!(bytes.iter().filter(|b| **b == b'\n').count(), 1);
        assert_eq!(decode::<HostMessage>(&bytes).unwrap(), start);

        let stop = encode(&HostMessage::Stop { grace_seconds: 5 });
        assert_eq!(
            std::str::from_utf8(&stop).unwrap(),
            "{\"type\":\"stop\",\"graceSeconds\":5}\n"
        );
    }

    #[test]
    fn clip_keeps_char_boundaries() {
        let long = "é".repeat(MAX_LOG_LINE);
        let clipped = clip_log_line(&long);
        assert!(clipped.len() <= MAX_LOG_LINE);
        assert!(clipped.chars().all(|c| c == 'é'));
        assert_eq!(clip_log_line("short"), "short");
    }
}

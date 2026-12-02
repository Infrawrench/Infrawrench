//! The fleet control API: `HOSTING_FLEET_URL`, bearer `HOSTING_FLEET_TOKEN`.
//!
//! | Method and path | Body | Answer |
//! | --- | --- | --- |
//! | `GET /v1/sites` | none | [`SitesResponse`] |
//! | `PUT /v1/services/:service/releases/:release` | [`ReleaseSpec`] | 202 [`Accepted`] |
//! | `GET /v1/services/:service/releases/:release` | none | [`ReleaseStatus`] |
//! | `POST /v1/services/:service/releases/:release/scale` | [`ScaleRequest`] | 204 |
//! | `DELETE /v1/services/:service/releases/:release` | [`DeleteRequest`] (optional) | 202 |
//! | `GET /v1/services` | none | [`ServicesResponse`] |
//! | `POST /v1/services/:service/releases/:release/runs` | [`RunRequest`] | 202 [`RunStatus`] (new, `skipped` included), 200 (seen) |
//! | `GET /v1/services/:service/releases/:release/runs/:run` | none | [`RunStatus`] |

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

/// One site of the fleet: a place with hosts and one Cloudflare Tunnel.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Site {
    pub id: String,
    pub label: String,
    /// ISO 3166-1 alpha-2.
    pub country: String,
    pub lat: f64,
    pub lon: f64,
    #[serde(default)]
    pub metro: Option<String>,
    /// Cloudflare's placement-hint name for the site, when it has one.
    #[serde(default)]
    pub workers_placement: Option<String>,
    /// The site's tunnel URL, which the router reaches the proxy at.
    pub origin: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SitesResponse {
    pub sites: Vec<Site>,
}

/// The release's root file system: a read-only disk image holding the app.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageRef {
    pub url: String,
    /// Lowercase hex.
    pub sha256: String,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ScalingPolicy {
    /// Minimum 0, scales on concurrency, snapshot when idle.
    Fluid,
    /// Always at least `minInstances`, billed on reserved size.
    Persistent,
}

/// `HostingScaling` in client-core.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Scaling {
    pub policy: ScalingPolicy,
    pub min_instances: u32,
    pub max_instances: u32,
    /// Requests one instance takes at once before another starts.
    pub target_concurrency: u32,
    /// Memory per instance in MiB.
    pub memory_mb: u32,
    /// vCPUs per instance; fractions are a CPU quota on a whole vCPU.
    pub cpus: f64,
}

/// `PUT /v1/services/:service/releases/:release`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseSpec {
    pub site: String,
    pub image: ImageRef,
    pub port: u16,
    /// The command line that starts the app (run by `/bin/sh -c`); null
    /// runs the image's `/app/start` instead.
    #[serde(default)]
    pub start: Option<String>,
    /// Empty (or null on the wire) when the service has no health check: a
    /// [`job`](Self::job) is never checked, and any other release is ready
    /// once its port listens or it has stayed up for a short grace.
    #[serde(default, deserialize_with = "null_as_empty")]
    pub health_check_path: String,
    pub health_timeout_seconds: u32,
    #[serde(default)]
    pub env: BTreeMap<String, String>,
    pub scaling: Scaling,
    pub environment_id: String,
    pub organization_id: String,
    pub service_id: String,
    /// The service's name, stamped on every log line the release writes so
    /// a service's Logs tab finds it. Absent from older servers.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub service_name: Option<String>,
    /// The release's id for usage reports, when the path's `:release` is
    /// not it. Not sent today; the path segment is used.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub release_id: Option<String>,
    /// A scheduled job (a cron service): the image is fetched and kept, no
    /// machine boots and nothing is snapshotted, the release serves no
    /// requests, and each `POST .../runs` boots one machine that runs the
    /// command to completion.
    #[serde(default, skip_serializing_if = "is_false")]
    pub job: bool,
}

fn is_false(value: &bool) -> bool {
    !*value
}

fn null_as_empty<'de, D: serde::Deserializer<'de>>(d: D) -> Result<String, D::Error> {
    Ok(Option::<String>::deserialize(d)?.unwrap_or_default())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ReleaseState {
    Booting,
    Snapshotting,
    Ready,
    Failed,
    Draining,
    Gone,
}

impl ReleaseState {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Booting => "booting",
            Self::Snapshotting => "snapshotting",
            Self::Ready => "ready",
            Self::Failed => "failed",
            Self::Draining => "draining",
            Self::Gone => "gone",
        }
    }
}

/// 202 answer of `PUT` and `DELETE`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Accepted {
    pub state: ReleaseState,
}

/// `GET /v1/services/:service/releases/:release`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseStatus {
    pub state: ReleaseState,
    pub message: Option<String>,
    pub snapshot_id: Option<String>,
    /// Instances running now (restored or starting).
    pub instances: u32,
}

/// `POST .../scale`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ScaleRequest {
    pub scaling: Scaling,
}

/// `DELETE ...` (the body is optional).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteRequest {
    #[serde(default)]
    pub drain_seconds: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReleaseSummary {
    pub service: String,
    pub release: String,
    pub site: String,
    pub state: ReleaseState,
}

/// `GET /v1/services`: everything the fleet holds, for the reaper.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ServicesResponse {
    pub releases: Vec<ReleaseSummary>,
}

/// `POST /v1/services/:service/releases/:release/runs`: run the release's
/// image once, to completion.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunRequest {
    /// The idempotency key: a run id the host has seen answers that run and
    /// starts nothing. Same rule as a release name.
    pub run_id: String,
    /// Run by `/bin/sh -c`; null runs the release's own start command.
    #[serde(default)]
    pub command: Option<String>,
    /// The run is stopped, and reported `timedOut`, after this long.
    pub timeout_seconds: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RunState {
    Running,
    /// Exited with code 0.
    Succeeded,
    /// Exited otherwise, or could not start.
    Failed,
    /// Stopped at its timeout.
    TimedOut,
    /// Not started: another run of the same service was still going.
    Skipped,
}

impl RunState {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Running => "running",
            Self::Succeeded => "succeeded",
            Self::Failed => "failed",
            Self::TimedOut => "timedOut",
            Self::Skipped => "skipped",
        }
    }

    pub fn finished(self) -> bool {
        self != Self::Running
    }
}

/// A run's state, the answer of both run routes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunStatus {
    pub run_id: String,
    pub state: RunState,
    pub exit_code: Option<i32>,
    pub message: Option<String>,
    /// RFC 3339, UTC.
    pub started_at: String,
    pub finished_at: Option<String>,
}

/// The error body of every non-2xx answer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ErrorBody {
    pub error: String,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_job_spec_may_have_no_health_check() {
        let spec: ReleaseSpec = serde_json::from_value(serde_json::json!({
            "site": "lhr-1",
            "image": { "url": "https://x/a.img", "sha256": "00", "sizeBytes": 1 },
            "port": 8080,
            "start": "node job.js",
            "healthCheckPath": null,
            "healthTimeoutSeconds": 60,
            "env": {},
            "scaling": {
                "policy": "fluid", "minInstances": 0, "maxInstances": 1,
                "targetConcurrency": 1, "memoryMb": 256, "cpus": 0.25
            },
            "environmentId": "e",
            "organizationId": "o",
            "serviceId": "s",
            "job": true
        }))
        .unwrap();
        assert!(spec.job);
        assert_eq!(spec.health_check_path, "");
        let again = serde_json::to_value(&spec).unwrap();
        assert_eq!(again["job"], true);

        // A release that is not a job says nothing about it on the wire, so
        // its spec digest is what it was before jobs existed.
        let serve = ReleaseSpec { job: false, ..spec };
        assert!(serde_json::to_value(&serve).unwrap().get("job").is_none());
    }

    #[test]
    fn run_states_are_camel_case() {
        assert_eq!(
            serde_json::to_string(&RunState::TimedOut).unwrap(),
            "\"timedOut\""
        );
        for state in [
            RunState::Running,
            RunState::Succeeded,
            RunState::Failed,
            RunState::TimedOut,
            RunState::Skipped,
        ] {
            assert_eq!(
                serde_json::to_string(&state).unwrap(),
                format!("\"{}\"", state.as_str())
            );
        }
    }
}

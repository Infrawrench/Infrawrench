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
    pub health_check_path: String,
    pub health_timeout_seconds: u32,
    #[serde(default)]
    pub env: BTreeMap<String, String>,
    pub scaling: Scaling,
    pub environment_id: String,
    pub organization_id: String,
    pub service_id: String,
    /// The release's id for usage reports, when the path's `:release` is
    /// not it. Not sent today; the path segment is used.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub release_id: Option<String>,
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

/// The error body of every non-2xx answer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ErrorBody {
    pub error: String,
}

//! What the host agent posts to `${INGEST_URL}/api/hosting-ingest` with the
//! ingest bearer: the `instances[]` and `logs[]` keys of `HostingIngestBatch`
//! (`app/packages/api-contract/src/domains/hosting.ts`). The router sends the
//! `usage[]` key; the fleet never does.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct IngestBatch {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub instances: Option<Vec<InstanceReport>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub logs: Option<Vec<IngestLog>>,
}

impl IngestBatch {
    pub fn is_empty(&self) -> bool {
        self.instances.as_ref().is_none_or(Vec::is_empty)
            && self.logs.as_ref().is_none_or(Vec::is_empty)
    }
}

/// One release on one site over one reporting period.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstanceReport {
    pub environment_id: String,
    pub release_id: String,
    pub service_id: String,
    pub site: String,
    /// Instances running at the end of the period.
    pub instances: u32,
    /// CPU time used in the period, from cgroup `cpu.stat` `usage_usec`.
    pub cpu_ms: f64,
    /// Memory held over the period: GiB times seconds.
    pub memory_gb_seconds: f64,
    /// The end of the period, RFC 3339 UTC.
    pub at: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IngestLog {
    pub environment_id: String,
    pub line: LogLine,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LogLevel {
    Debug,
    Info,
    Warn,
    Error,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LogSource {
    Request,
    App,
    Build,
    Deploy,
}

/// `HostingLogLine`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LogLine {
    pub at: String,
    pub release_id: Option<String>,
    pub service_name: Option<String>,
    pub placement_key: Option<String>,
    pub level: LogLevel,
    pub source: LogSource,
    pub message: String,
}

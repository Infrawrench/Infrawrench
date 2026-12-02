//! The agent's configuration: a JSON file for what is not secret, the
//! environment for what is.

use std::path::{Path, PathBuf};

use iwh_proto::control::Site;
use serde::Deserialize;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Config {
    /// This host's site id.
    pub site: String,
    /// Every site of the fleet, this one included: what `GET /v1/sites`
    /// answers, and where to forward a request for another site.
    pub sites: Vec<SiteConfig>,
    #[serde(default = "default_control_listen")]
    pub control_listen: String,
    #[serde(default = "default_proxy_listen")]
    pub proxy_listen: String,
    #[serde(default = "default_data_dir")]
    pub data_dir: PathBuf,
    /// `cloud-hypervisor` or `firecracker`.
    #[serde(default = "default_vmm")]
    pub vmm: String,
    #[serde(default)]
    pub cloud_hypervisor_bin: Option<PathBuf>,
    #[serde(default)]
    pub firecracker_bin: Option<PathBuf>,
    /// The guest kernel (uncompressed `vmlinux`).
    pub kernel: PathBuf,
    /// The base root file system holding `iwh-guest` (read-only erofs).
    pub base_image: PathBuf,
    /// `copy-on-write` (default) or `userfault`.
    #[serde(default = "default_memory_restore")]
    pub memory_restore: String,
    /// The control plane's origin; usage goes to `<ingestUrl>/api/hosting-ingest`.
    #[serde(default)]
    pub ingest_url: Option<String>,
    /// A fluid instance idle this long is stopped.
    #[serde(default = "default_idle_seconds")]
    pub idle_seconds: u64,
    /// The drain a `DELETE` without `drainSeconds` gets.
    #[serde(default = "default_drain_seconds")]
    pub default_drain_seconds: u32,
    /// How long a request waits for a cold start before a 503.
    #[serde(default = "default_cold_start_seconds")]
    pub cold_start_timeout_seconds: u64,
    /// On SIGTERM, how long requests in flight (WebSockets included) get
    /// before machines are stopped. The systemd unit's `TimeoutStopSec`
    /// must be longer.
    #[serde(default = "default_shutdown_drain_seconds")]
    pub shutdown_drain_seconds: u64,
    #[serde(default)]
    pub network: NetworkConfig,
    /// The cgroup v2 directory instances' cgroups go under; none disables
    /// cgroups (and so billing by measurement). When it is inside the
    /// agent's own (delegated) cgroup, the agent moves itself to a leaf
    /// beside it first (`host::prepare_cgroups`).
    #[serde(default = "default_cgroup_root")]
    pub cgroup_root: Option<PathBuf>,
    #[serde(default = "default_max_image_bytes")]
    pub max_image_bytes: u64,
    /// Only for tests and local development: accept `http://` image URLs.
    #[serde(default)]
    pub allow_http_images: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SiteConfig {
    #[serde(flatten)]
    pub site: Site,
    /// Where other sites' agents reach this site's control API; required for
    /// every site but this one.
    #[serde(default)]
    pub control_url: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NetworkConfig {
    /// Give machines a network at all (namespaces, tap, egress rules).
    #[serde(default = "yes")]
    pub enabled: bool,
    #[serde(default = "default_dns")]
    pub dns: Vec<String>,
    #[serde(default = "default_blocked_ports")]
    pub blocked_ports: Vec<u16>,
}

impl Default for NetworkConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            dns: default_dns(),
            blocked_ports: default_blocked_ports(),
        }
    }
}

fn yes() -> bool {
    true
}
fn default_control_listen() -> String {
    "127.0.0.1:8650".into()
}
fn default_proxy_listen() -> String {
    "127.0.0.1:8651".into()
}
fn default_data_dir() -> PathBuf {
    "/var/lib/iwh".into()
}
fn default_vmm() -> String {
    "cloud-hypervisor".into()
}
fn default_memory_restore() -> String {
    "copy-on-write".into()
}
fn default_idle_seconds() -> u64 {
    300
}
fn default_drain_seconds() -> u32 {
    30
}
fn default_cold_start_seconds() -> u64 {
    30
}
fn default_shutdown_drain_seconds() -> u64 {
    300
}
fn default_dns() -> Vec<String> {
    vec!["1.1.1.1".into(), "1.0.0.1".into()]
}
/// SMTP submission and relay: the usual abuse path from rented compute.
fn default_blocked_ports() -> Vec<u16> {
    vec![25]
}
/// Under the agent's own unit, which `Delegate=yes` hands to it.
fn default_cgroup_root() -> Option<PathBuf> {
    Some("/sys/fs/cgroup/system.slice/iwh-agent.service/machines".into())
}
fn default_max_image_bytes() -> u64 {
    16 * 1024 * 1024 * 1024
}

/// The secrets, from the environment (the unit's `EnvironmentFile`).
#[derive(Clone, Default)]
pub struct Secrets {
    /// `HOSTING_FLEET_TOKEN` on the control plane: the control API's bearer.
    pub fleet_token: String,
    /// `FLEET_ROUTER_TOKEN` in the router: `x-iw-router-token` on proxied
    /// requests.
    pub router_token: String,
    /// `HOSTING_INGEST_TOKEN`: the bearer of usage reports.
    pub ingest_token: String,
}

impl std::fmt::Debug for Secrets {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Secrets { .. }")
    }
}

impl Secrets {
    pub fn from_env() -> Self {
        let var = |name: &str| std::env::var(name).unwrap_or_default();
        Self {
            fleet_token: var("IWH_FLEET_TOKEN"),
            router_token: var("IWH_ROUTER_TOKEN"),
            ingest_token: var("IWH_INGEST_TOKEN"),
        }
    }
}

impl Config {
    pub fn load(path: &Path) -> Result<Self, String> {
        let text = std::fs::read_to_string(path).map_err(|e| format!("{}: {e}", path.display()))?;
        let config: Config =
            serde_json::from_str(&text).map_err(|e| format!("{}: {e}", path.display()))?;
        config.validate()?;
        Ok(config)
    }

    pub fn validate(&self) -> Result<(), String> {
        if !self.sites.iter().any(|s| s.site.id == self.site) {
            return Err(format!("site {:?} is not in `sites`", self.site));
        }
        for s in &self.sites {
            if s.site.id != self.site && s.control_url.is_none() {
                return Err(format!("site {:?} has no controlUrl", s.site.id));
            }
        }
        if iwh_vmm::Backend::parse(&self.vmm).is_none() {
            return Err(format!("unknown vmm {:?}", self.vmm));
        }
        if !matches!(self.memory_restore.as_str(), "copy-on-write" | "userfault") {
            return Err(format!("unknown memoryRestore {:?}", self.memory_restore));
        }
        Ok(())
    }

    pub fn memory_restore(&self) -> iwh_vmm::MemoryRestore {
        if self.memory_restore == "userfault" {
            iwh_vmm::MemoryRestore::Userfault
        } else {
            iwh_vmm::MemoryRestore::CopyOnWrite
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_minimal_config_takes_defaults_and_validates() {
        let config: Config = serde_json::from_str(
            r#"{
                "site": "lhr-1",
                "sites": [
                    { "id": "lhr-1", "label": "London 1", "country": "GB", "lat": 51.5, "lon": -0.1,
                      "origin": "https://lhr-1.fleet.example.net" },
                    { "id": "ams-1", "label": "Amsterdam 1", "country": "NL", "lat": 52.4, "lon": 4.9,
                      "origin": "https://ams-1.fleet.example.net",
                      "controlUrl": "https://control-ams-1.fleet.example.net" }
                ],
                "kernel": "/var/lib/iwh/vmlinux",
                "baseImage": "/var/lib/iwh/base.erofs"
            }"#,
        )
        .unwrap();
        config.validate().unwrap();
        assert_eq!(config.proxy_listen, "127.0.0.1:8651");
        assert_eq!(config.network.blocked_ports, [25]);
        assert_eq!(config.memory_restore(), iwh_vmm::MemoryRestore::CopyOnWrite);

        let mut broken = config.clone();
        broken.sites[1].control_url = None;
        assert!(broken.validate().is_err());
        let mut broken = config;
        broken.site = "nowhere".into();
        assert!(broken.validate().is_err());
    }
}

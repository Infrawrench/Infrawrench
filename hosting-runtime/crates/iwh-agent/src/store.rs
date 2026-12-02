//! Release records on disk, so a restarted agent resumes.
//!
//! `<data>/releases/<service>/<release>/record.json`, written atomically
//! (temporary file, then rename), mode 0600 in 0700 directories: a record
//! holds the release's environment, secrets included, as the snapshot beside
//! it does in the guest's memory.

use std::fs;
use std::io::Write;
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
use std::path::{Path, PathBuf};

use iwh_proto::control::{ReleaseSpec, ReleaseState, RunStatus, Scaling};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

/// `:service` and `:release` as they appear in paths. Validated before they
/// name a directory.
#[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct ReleaseKey {
    pub service: String,
    pub release: String,
}

/// 1 to 128 of `[A-Za-z0-9._-]`, not starting with a dot.
pub fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 128
        && !name.starts_with('.')
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

impl ReleaseKey {
    pub fn new(service: &str, release: &str) -> Option<Self> {
        (valid_name(service) && valid_name(release)).then(|| Self {
            service: service.to_owned(),
            release: release.to_owned(),
        })
    }
}

impl std::fmt::Display for ReleaseKey {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}/{}", self.service, self.release)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Record {
    pub service: String,
    pub release: String,
    pub spec: ReleaseSpec,
    /// SHA-256 of the spec as received; a different spec under the same key
    /// is refused (a release is immutable).
    pub spec_digest: String,
    pub state: ReleaseState,
    pub message: Option<String>,
    pub snapshot_id: Option<String>,
    /// The spec's scaling, or the last `scale` call's.
    pub scaling: Scaling,
    /// Restores of this snapshot so far (the next clone's generation).
    pub generation: u64,
    pub created_ms: u64,
    pub updated_ms: u64,
    pub drain_until_ms: Option<u64>,
    /// A job release's recent runs, oldest first: kept on disk so a run id
    /// stays answered (and is never started twice) across a restart.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub runs: Vec<RunStatus>,
}

impl Record {
    pub fn key(&self) -> ReleaseKey {
        ReleaseKey {
            service: self.service.clone(),
            release: self.release.clone(),
        }
    }

    /// The release id usage is reported under.
    pub fn release_id(&self) -> &str {
        self.spec.release_id.as_deref().unwrap_or(&self.release)
    }
}

pub fn spec_digest(spec: &ReleaseSpec) -> String {
    hex::encode(Sha256::digest(serde_json::to_vec(spec).unwrap_or_default()))
}

pub struct Store {
    root: PathBuf,
}

impl Store {
    pub fn open(data_dir: &Path) -> std::io::Result<Self> {
        let root = data_dir.join("releases");
        fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(&root)?;
        Ok(Self { root })
    }

    pub fn release_dir(&self, key: &ReleaseKey) -> PathBuf {
        self.root.join(&key.service).join(&key.release)
    }

    pub fn snapshot_dir(&self, key: &ReleaseKey) -> PathBuf {
        self.release_dir(key).join("snapshot")
    }

    pub fn save(&self, record: &Record) -> std::io::Result<()> {
        let dir = self.release_dir(&record.key());
        fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(&dir)?;
        let tmp = dir.join("record.json.tmp");
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .mode(0o600)
            .open(&tmp)?;
        file.write_all(&serde_json::to_vec_pretty(record).map_err(std::io::Error::other)?)?;
        file.sync_all()?;
        fs::rename(&tmp, dir.join("record.json"))
    }

    /// Every record that reads; one that does not is reported and skipped.
    pub fn load_all(&self) -> (Vec<Record>, Vec<String>) {
        let mut records = Vec::new();
        let mut problems = Vec::new();
        for (service, release) in self.present() {
            let path = self.root.join(&service).join(&release).join("record.json");
            match fs::read(&path) {
                Ok(bytes) => match serde_json::from_slice::<Record>(&bytes) {
                    Ok(r) if r.service == service && r.release == release => records.push(r),
                    Ok(_) => problems.push(format!("{}: names another release", path.display())),
                    Err(e) => problems.push(format!("{}: {e}", path.display())),
                },
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => problems.push(format!("{}: {e}", path.display())),
            }
        }
        (records, problems)
    }

    /// Every `<service>/<release>` directory present, valid names only.
    pub fn present(&self) -> Vec<(String, String)> {
        let mut out = Vec::new();
        let Ok(services) = fs::read_dir(&self.root) else {
            return out;
        };
        for service in services.flatten() {
            let service_name = service.file_name().to_string_lossy().into_owned();
            if !valid_name(&service_name) {
                continue;
            }
            let Ok(releases) = fs::read_dir(service.path()) else {
                continue;
            };
            for release in releases.flatten() {
                let release_name = release.file_name().to_string_lossy().into_owned();
                if valid_name(&release_name) && release.path().is_dir() {
                    out.push((service_name.clone(), release_name));
                }
            }
        }
        out.sort();
        out
    }

    /// Remove a release's record and snapshot.
    pub fn remove(&self, key: &ReleaseKey) -> std::io::Result<()> {
        let dir = self.release_dir(key);
        match fs::remove_dir_all(&dir) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e),
            _ => {}
        }
        let _ = fs::remove_dir(self.root.join(&key.service));
        Ok(())
    }

    /// Remove only the snapshot (a release that is gone keeps its record a
    /// while, so `GET` still answers).
    pub fn remove_snapshot(&self, key: &ReleaseKey) {
        let _ = fs::remove_dir_all(self.snapshot_dir(key));
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use iwh_proto::control::{ImageRef, ScalingPolicy};

    pub(crate) fn spec(site: &str) -> ReleaseSpec {
        ReleaseSpec {
            site: site.into(),
            image: ImageRef {
                url: "https://images.example.net/a.img".into(),
                sha256: "00".repeat(32),
                size_bytes: 1,
            },
            port: 3000,
            start: Some("node server.js".into()),
            health_check_path: "/".into(),
            health_timeout_seconds: 5,
            env: Default::default(),
            scaling: Scaling {
                policy: ScalingPolicy::Fluid,
                min_instances: 0,
                max_instances: 3,
                target_concurrency: 10,
                memory_mb: 256,
                cpus: 1.0,
            },
            environment_id: "env".into(),
            organization_id: "org".into(),
            service_id: "svc".into(),
            service_name: Some("web".into()),
            release_id: None,
            job: false,
        }
    }

    #[test]
    fn names_that_could_escape_a_directory_are_refused() {
        assert!(
            ReleaseKey::new("iw-shop-main-web", "5e1f0c2a-1b2c-4d3e-8f90-a1b2c3d4e5f6").is_some()
        );
        for bad in [
            "",
            ".",
            "..",
            "../x",
            "a/b",
            ".hidden",
            "a b",
            &"x".repeat(129),
        ] {
            assert!(ReleaseKey::new(bad, "r").is_none(), "{bad:?}");
        }
    }

    #[test]
    fn records_survive_a_restart() {
        let dir = iwh_vmm::fake::temp_dir("store");
        let store = Store::open(&dir).unwrap();
        let spec = spec("lhr-1");
        let record = Record {
            service: "svc-a".into(),
            release: "r1".into(),
            spec_digest: spec_digest(&spec),
            scaling: spec.scaling.clone(),
            spec,
            state: ReleaseState::Ready,
            message: None,
            snapshot_id: Some("s1".into()),
            generation: 4,
            created_ms: 1,
            updated_ms: 2,
            drain_until_ms: None,
            runs: Vec::new(),
        };
        store.save(&record).unwrap();
        let again = Store::open(&dir).unwrap();
        let (records, problems) = again.load_all();
        assert!(problems.is_empty(), "{problems:?}");
        assert_eq!(records, vec![record.clone()]);
        let mode = std::os::unix::fs::PermissionsExt::mode(
            &fs::metadata(again.release_dir(&record.key()).join("record.json"))
                .unwrap()
                .permissions(),
        );
        assert_eq!(mode & 0o777, 0o600);
        again.remove(&record.key()).unwrap();
        assert!(again.load_all().0.is_empty());
        fs::remove_dir_all(dir).unwrap();
    }
}

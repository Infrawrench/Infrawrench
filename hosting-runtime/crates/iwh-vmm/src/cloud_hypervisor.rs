//! Cloud Hypervisor, through its REST API on `--api-socket`.
//!
//! Checked on 2026-12-02 against the OpenAPI document
//! (https://github.com/cloud-hypervisor/cloud-hypervisor/blob/main/vmm/src/api/openapi/cloud-hypervisor.yaml)
//! and docs/snapshot_restore.md:
//!
//! - `PUT /api/v1/vm.create` with a `VmConfig`, then `PUT /api/v1/vm.boot`
//!   (both 204).
//! - `PUT /api/v1/vm.pause`, `PUT /api/v1/vm.resume`.
//! - `PUT /api/v1/vm.snapshot` `{ destination_url: "file:///dir" }` on a
//!   paused machine; the directory must exist and receives `config.json`,
//!   `memory-ranges` and `state.json`.
//! - `PUT /api/v1/vm.restore` `{ source_url, memory_restore_mode }` on a VMM
//!   with no machine created yet (404 otherwise). The machine comes back
//!   paused. `CopyOnWrite` maps the memory file privately (and falls back to
//!   an eager copy with `shared` memory or huge pages, which is why neither
//!   is set); `OnDemand` faults pages in through userfaultfd and fetches the
//!   rest in the background. Every restore gets a new VM Generation ID.

use std::path::Path;
use std::sync::Arc;

use serde_json::{Value, json};

use crate::http::call;
use crate::{
    Backend, GUEST_CID, Launcher, Machine, MachineSpec, MemoryRestore, Placement, Result, Snapshot,
    VSOCK_SOCKET, Vmm, VmmError, wait_for_socket,
};

const NAME: &str = "cloud-hypervisor";

pub struct CloudHypervisor {
    launcher: Arc<dyn Launcher>,
}

impl CloudHypervisor {
    pub fn new(launcher: Arc<dyn Launcher>) -> Self {
        Self { launcher }
    }
}

/// The `VmConfig` for `vm.create`.
pub fn vm_config(spec: &MachineSpec) -> Value {
    let disks: Vec<Value> = spec
        .disks
        .iter()
        .map(|d| json!({ "path": d.path, "readonly": d.read_only }))
        .collect();
    let mut config = json!({
        "cpus": { "boot_vcpus": spec.vcpus, "max_vcpus": spec.vcpus },
        // Private memory without huge pages: the two things copy-on-write
        // restore needs.
        "memory": {
            "size": u64::from(spec.memory_mib) * 1024 * 1024,
            "shared": false,
            "hugepages": false,
        },
        "payload": { "kernel": spec.kernel, "cmdline": spec.cmdline },
        "disks": disks,
        "rng": { "src": "/dev/urandom" },
        // Relative to the VMM's working directory, so every clone of a
        // snapshot gets its own socket.
        "vsock": { "cid": GUEST_CID, "socket": VSOCK_SOCKET },
        "serial": { "mode": "File", "file": "serial.log" },
        "console": { "mode": "Off" },
    });
    if let Some(tap) = &spec.tap {
        config["net"] = json!([{ "tap": tap, "mac": spec.mac }]);
    }
    config
}

/// The `RestoreConfig` for `vm.restore`.
pub fn restore_config(snapshot_dir: &Path, memory: MemoryRestore) -> Value {
    json!({
        "source_url": file_url(snapshot_dir),
        "memory_restore_mode": match memory {
            MemoryRestore::CopyOnWrite => "CopyOnWrite",
            MemoryRestore::Userfault => "OnDemand",
        },
    })
}

fn file_url(dir: &Path) -> String {
    format!("file://{}", dir.display())
}

pub(crate) fn pause(api: &Path) -> Result<()> {
    call(NAME, api, "PUT", "/api/v1/vm.pause", None).map(drop)
}

pub(crate) fn resume(api: &Path) -> Result<()> {
    call(NAME, api, "PUT", "/api/v1/vm.resume", None).map(drop)
}

pub(crate) fn snapshot(api: &Path, dir: &Path) -> Result<()> {
    let body = json!({ "destination_url": file_url(dir) });
    call(NAME, api, "PUT", "/api/v1/vm.snapshot", Some(&body)).map(drop)
}

impl Vmm for CloudHypervisor {
    fn backend(&self) -> Backend {
        Backend::CloudHypervisor
    }

    fn boot(&self, workdir: &Path, place: &Placement, spec: &MachineSpec) -> Result<Machine> {
        let mut process = self
            .launcher
            .launch(Backend::CloudHypervisor, workdir, place)?;
        let api = workdir.join(crate::API_SOCKET);
        wait_for_socket(&api, process.as_mut())?;
        let machine = Machine::new(Backend::CloudHypervisor, workdir, process, None);
        call(
            NAME,
            &api,
            "PUT",
            "/api/v1/vm.create",
            Some(&vm_config(spec)),
        )?;
        call(NAME, &api, "PUT", "/api/v1/vm.boot", None)?;
        Ok(machine)
    }

    fn restore(
        &self,
        workdir: &Path,
        place: &Placement,
        snapshot: &Snapshot,
        memory: MemoryRestore,
    ) -> Result<Machine> {
        if snapshot.backend != Backend::CloudHypervisor {
            return Err(VmmError::Unsupported(format!(
                "a {} snapshot on cloud-hypervisor",
                snapshot.backend.name()
            )));
        }
        let mut process = self
            .launcher
            .launch(Backend::CloudHypervisor, workdir, place)?;
        let api = workdir.join(crate::API_SOCKET);
        wait_for_socket(&api, process.as_mut())?;
        let machine = Machine::new(Backend::CloudHypervisor, workdir, process, None);
        call(
            NAME,
            &api,
            "PUT",
            "/api/v1/vm.restore",
            Some(&restore_config(&snapshot.dir, memory)),
        )?;
        // Restored machines come back paused.
        resume(&api)?;
        Ok(machine)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Disk;
    use crate::fake::FakeLauncher;

    fn spec() -> MachineSpec {
        MachineSpec {
            vcpus: 2,
            memory_mib: 512,
            kernel: "/var/lib/iwh/kernel/vmlinux".into(),
            cmdline: "console=ttyS0 root=/dev/vda ro".into(),
            disks: vec![
                Disk {
                    path: "/var/lib/iwh/base.erofs".into(),
                    read_only: true,
                },
                Disk {
                    path: "/var/lib/iwh/images/abc.img".into(),
                    read_only: true,
                },
            ],
            tap: Some("iwh0".into()),
            mac: "06:00:00:00:00:01".into(),
            vsock_cid: GUEST_CID,
        }
    }

    #[test]
    fn config_has_private_memory_a_relative_vsock_and_the_tap() {
        let config = vm_config(&spec());
        assert_eq!(config["memory"]["size"], 512 * 1024 * 1024);
        assert_eq!(config["memory"]["shared"], false);
        assert_eq!(config["vsock"], json!({ "cid": 3, "socket": "vsock.sock" }));
        assert_eq!(config["net"][0]["tap"], "iwh0");
        assert_eq!(config["disks"][1]["readonly"], true);
        assert_eq!(config["cpus"]["max_vcpus"], 2);
    }

    #[test]
    fn boot_snapshot_and_restore_make_the_documented_calls() {
        let dir = crate::fake::temp_dir("ch");
        let launcher = Arc::new(FakeLauncher::new());
        let vmm = CloudHypervisor::new(launcher.clone());

        let boot_dir = dir.join("boot");
        std::fs::create_dir_all(&boot_dir).unwrap();
        let machine = vmm.boot(&boot_dir, &Placement::default(), &spec()).unwrap();
        machine.pause().unwrap();
        let snap = machine.snapshot(&dir.join("snap")).unwrap();
        machine.destroy().unwrap();

        let clone_dir = dir.join("clone");
        std::fs::create_dir_all(&clone_dir).unwrap();
        let clone = vmm
            .restore(
                &clone_dir,
                &Placement::default(),
                &snap,
                MemoryRestore::CopyOnWrite,
            )
            .unwrap();
        clone.destroy().unwrap();

        let calls = launcher.calls();
        let paths: Vec<_> = calls
            .iter()
            .map(|c| format!("{} {}", c.method, c.path))
            .collect();
        assert_eq!(
            paths,
            [
                "PUT /api/v1/vm.create",
                "PUT /api/v1/vm.boot",
                "PUT /api/v1/vm.pause",
                "PUT /api/v1/vm.snapshot",
                "PUT /api/v1/vm.restore",
                "PUT /api/v1/vm.resume",
            ]
        );
        assert_eq!(
            calls[3].body.as_ref().unwrap()["destination_url"],
            format!("file://{}", dir.join("snap").display())
        );
        assert_eq!(
            calls[4].body.as_ref().unwrap()["memory_restore_mode"],
            "CopyOnWrite"
        );
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn an_api_error_carries_the_vmm_answer() {
        let dir = crate::fake::temp_dir("ch-err");
        let launcher = Arc::new(FakeLauncher::new());
        launcher.fail("/api/v1/vm.boot", 500, "{\"error\":\"KVM\"}");
        let vmm = CloudHypervisor::new(launcher);
        let err = vmm.boot(&dir, &Placement::default(), &spec()).unwrap_err();
        assert!(err.to_string().contains("vm.boot answered 500"), "{err}");
        std::fs::remove_dir_all(dir).unwrap();
    }
}

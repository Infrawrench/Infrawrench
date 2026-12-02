//! Firecracker, through its API on `--api-sock`.
//!
//! Checked on 2026-12-02 against the API document
//! (https://github.com/firecracker-microvm/firecracker/blob/main/src/firecracker/swagger/firecracker.yaml)
//! and docs/snapshotting/snapshot-support.md:
//!
//! - Boot: `PUT /machine-config` (`vcpu_count`, `mem_size_mib`),
//!   `PUT /boot-source` (`kernel_image_path`, `boot_args`),
//!   `PUT /drives/{drive_id}` (`drive_id`, `path_on_host`, `is_root_device`,
//!   `is_read_only`), `PUT /network-interfaces/{iface_id}` (`iface_id`,
//!   `host_dev_name`, `guest_mac`), `PUT /vsock` (`guest_cid`, `uds_path`),
//!   `PUT /entropy` (virtio-rng), `PUT /actions` `InstanceStart`.
//! - `PATCH /vm` `{ state: "Paused" | "Resumed" }`.
//! - `PUT /snapshot/create` (`snapshot_type: Full`, `snapshot_path`,
//!   `mem_file_path`) on a paused machine.
//! - `PUT /snapshot/load` on a fresh process: `snapshot_path`,
//!   `mem_backend { backend_type: File | Uffd | SharedMemfd, backend_path }`,
//!   `resume_vm`. `File` maps the memory file privately (copy-on-write,
//!   shared through the page cache); `Uffd` makes Firecracker connect to the
//!   page server at `backend_path` and hand it the userfaultfd ([`crate::uffd`]).
//!
//! Device support, as the plan asked to verify: Firecracker has virtio-net,
//! virtio-block, virtio-vsock, virtio-rng (`/entropy`), balloon, pmem and a
//! serial console, and no virtio-fs or virtio-serial (neither appears in the
//! API). VM Generation ID is always on (x86_64 and aarch64): every restore
//! gets a new generation and notifies the guest. A vsock is reset when the
//! snapshot is taken (`VIRTIO_VSOCK_EVENT_TRANSPORT_RESET`): connections
//! close, listening sockets survive.

use std::path::Path;
use std::sync::Arc;

use serde_json::{Value, json};

use crate::http::call;
use crate::{
    Backend, GUEST_CID, Launcher, Machine, MachineSpec, MemoryRestore, Placement, Result, Snapshot,
    VSOCK_SOCKET, Vmm, VmmError, wait_for_socket,
};

const NAME: &str = "firecracker";
/// Inside a snapshot directory.
pub const STATE_FILE: &str = "vmstate";
pub const MEMORY_FILE: &str = "memory";
/// Inside a machine's directory, for `Uffd` restores.
pub const UFFD_SOCKET: &str = "uffd.sock";

pub struct Firecracker {
    launcher: Arc<dyn Launcher>,
}

impl Firecracker {
    pub fn new(launcher: Arc<dyn Launcher>) -> Self {
        Self { launcher }
    }
}

/// Every boot call in order, as (method, path, body).
pub fn boot_calls(spec: &MachineSpec) -> Vec<(&'static str, String, Value)> {
    let mut calls = vec![
        (
            "PUT",
            "/machine-config".to_owned(),
            json!({ "vcpu_count": spec.vcpus, "mem_size_mib": spec.memory_mib, "smt": false }),
        ),
        (
            "PUT",
            "/boot-source".to_owned(),
            json!({ "kernel_image_path": spec.kernel, "boot_args": spec.cmdline }),
        ),
    ];
    for (i, disk) in spec.disks.iter().enumerate() {
        let id = if i == 0 {
            "root".to_owned()
        } else {
            format!("disk{i}")
        };
        calls.push((
            "PUT",
            format!("/drives/{id}"),
            json!({
                "drive_id": id,
                "path_on_host": disk.path,
                "is_root_device": i == 0,
                "is_read_only": disk.read_only,
            }),
        ));
    }
    if let Some(tap) = &spec.tap {
        calls.push((
            "PUT",
            "/network-interfaces/eth0".to_owned(),
            json!({ "iface_id": "eth0", "host_dev_name": tap, "guest_mac": spec.mac }),
        ));
    }
    calls.push((
        "PUT",
        "/vsock".to_owned(),
        // Relative to the working directory: every clone binds its own.
        json!({ "guest_cid": GUEST_CID, "uds_path": VSOCK_SOCKET }),
    ));
    calls.push(("PUT", "/entropy".to_owned(), json!({})));
    calls.push((
        "PUT",
        "/actions".to_owned(),
        json!({ "action_type": "InstanceStart" }),
    ));
    calls
}

/// The body of `PUT /snapshot/load`.
pub fn load_body(snapshot_dir: &Path, backend_path: &Path, memory: MemoryRestore) -> Value {
    json!({
        "snapshot_path": snapshot_dir.join(STATE_FILE),
        "mem_backend": {
            "backend_type": match memory {
                MemoryRestore::CopyOnWrite => "File",
                MemoryRestore::Userfault => "Uffd",
            },
            "backend_path": backend_path,
        },
        "resume_vm": true,
    })
}

pub(crate) fn set_state(api: &Path, state: &str) -> Result<()> {
    call(NAME, api, "PATCH", "/vm", Some(&json!({ "state": state }))).map(drop)
}

pub(crate) fn snapshot(api: &Path, dir: &Path) -> Result<()> {
    let body = json!({
        "snapshot_type": "Full",
        "snapshot_path": dir.join(STATE_FILE),
        "mem_file_path": dir.join(MEMORY_FILE),
    });
    call(NAME, api, "PUT", "/snapshot/create", Some(&body)).map(drop)
}

impl Vmm for Firecracker {
    fn backend(&self) -> Backend {
        Backend::Firecracker
    }

    fn boot(&self, workdir: &Path, place: &Placement, spec: &MachineSpec) -> Result<Machine> {
        let mut process = self.launcher.launch(Backend::Firecracker, workdir, place)?;
        let api = workdir.join(crate::API_SOCKET);
        wait_for_socket(&api, process.as_mut())?;
        let machine = Machine::new(Backend::Firecracker, workdir, process, None);
        for (method, path, body) in boot_calls(spec) {
            call(NAME, &api, method, &path, Some(&body))?;
        }
        Ok(machine)
    }

    fn restore(
        &self,
        workdir: &Path,
        place: &Placement,
        snapshot: &Snapshot,
        memory: MemoryRestore,
    ) -> Result<Machine> {
        if snapshot.backend != Backend::Firecracker {
            return Err(VmmError::Unsupported(format!(
                "a {} snapshot on firecracker",
                snapshot.backend.name()
            )));
        }
        // The page server listens before Firecracker is told where it is.
        let (backend_path, page_server) = match memory {
            MemoryRestore::CopyOnWrite => (snapshot.dir.join(MEMORY_FILE), None),
            MemoryRestore::Userfault => {
                let socket = workdir.join(UFFD_SOCKET);
                let server =
                    crate::uffd::PageServer::start(&socket, &snapshot.dir.join(MEMORY_FILE))?;
                (socket, Some(server))
            }
        };
        let mut process = self.launcher.launch(Backend::Firecracker, workdir, place)?;
        let api = workdir.join(crate::API_SOCKET);
        wait_for_socket(&api, process.as_mut())?;
        let machine = Machine::new(Backend::Firecracker, workdir, process, page_server);
        call(
            NAME,
            &api,
            "PUT",
            "/snapshot/load",
            Some(&load_body(&snapshot.dir, &backend_path, memory)),
        )?;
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
            vcpus: 1,
            memory_mib: 256,
            kernel: "/k/vmlinux".into(),
            cmdline: "console=ttyS0".into(),
            disks: vec![
                Disk {
                    path: "/base.erofs".into(),
                    read_only: true,
                },
                Disk {
                    path: "/app.img".into(),
                    read_only: true,
                },
            ],
            tap: Some("iwh0".into()),
            mac: "06:00:00:00:00:02".into(),
            vsock_cid: GUEST_CID,
        }
    }

    #[test]
    fn boot_configures_every_device_then_starts() {
        let calls = boot_calls(&spec());
        let paths: Vec<_> = calls.iter().map(|(_, p, _)| p.as_str()).collect();
        assert_eq!(
            paths,
            [
                "/machine-config",
                "/boot-source",
                "/drives/root",
                "/drives/disk1",
                "/network-interfaces/eth0",
                "/vsock",
                "/entropy",
                "/actions",
            ]
        );
        assert_eq!(calls[2].2["is_root_device"], true);
        assert_eq!(calls[3].2["is_root_device"], false);
        assert_eq!(calls[5].2["uds_path"], "vsock.sock");
    }

    #[test]
    fn copy_on_write_restore_loads_the_memory_file_and_resumes() {
        let dir = crate::fake::temp_dir("fc");
        let launcher = Arc::new(FakeLauncher::new());
        let vmm = Firecracker::new(launcher.clone());
        let boot = dir.join("boot");
        std::fs::create_dir_all(&boot).unwrap();
        let machine = vmm.boot(&boot, &Placement::default(), &spec()).unwrap();
        machine.pause().unwrap();
        let snap = machine.snapshot(&dir.join("snap")).unwrap();
        machine.destroy().unwrap();

        let clone = dir.join("clone");
        std::fs::create_dir_all(&clone).unwrap();
        vmm.restore(
            &clone,
            &Placement::default(),
            &snap,
            MemoryRestore::CopyOnWrite,
        )
        .unwrap()
        .destroy()
        .unwrap();

        let calls = launcher.calls();
        let pause = calls.iter().find(|c| c.path == "/vm").unwrap();
        assert_eq!(pause.method, "PATCH");
        assert_eq!(pause.body.as_ref().unwrap()["state"], "Paused");
        let create = calls.iter().find(|c| c.path == "/snapshot/create").unwrap();
        assert_eq!(create.body.as_ref().unwrap()["snapshot_type"], "Full");
        let load = calls.iter().find(|c| c.path == "/snapshot/load").unwrap();
        let body = load.body.as_ref().unwrap();
        assert_eq!(body["mem_backend"]["backend_type"], "File");
        assert_eq!(
            body["mem_backend"]["backend_path"],
            dir.join("snap/memory").display().to_string()
        );
        assert_eq!(body["resume_vm"], true);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn userfault_restore_names_the_page_server_socket() {
        let body = load_body(
            Path::new("/s"),
            Path::new("/m/uffd.sock"),
            MemoryRestore::Userfault,
        );
        assert_eq!(body["mem_backend"]["backend_type"], "Uffd");
        assert_eq!(body["mem_backend"]["backend_path"], "/m/uffd.sock");
        assert_eq!(body["snapshot_path"], "/s/vmstate");
    }
}

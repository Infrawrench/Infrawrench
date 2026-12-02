//! The VMM layer of the hosting runtime.
//!
//! One trait, [`Vmm`], over two backends, each driven through its REST API on
//! a Unix socket:
//!
//! - [`cloud_hypervisor`]: `vm.create`, `vm.boot`, `vm.pause`, `vm.snapshot`,
//!   `vm.restore` (with `memory_restore_mode` `CopyOnWrite` or `OnDemand`),
//!   `vm.resume`.
//! - [`firecracker`]: `/machine-config`, `/boot-source`, `/drives`,
//!   `/network-interfaces`, `/vsock`, `/entropy`, `/actions`, `PATCH /vm`,
//!   `/snapshot/create`, `/snapshot/load` (with a `File` or `Uffd` memory
//!   backend; the latter served by [`uffd`]).
//!
//! What the backends share is decided here, not per backend:
//!
//! - **The guest channel is virtio-vsock**, which both VMMs expose as a Unix
//!   socket on the host ([`vsock`]). Firecracker has no virtio-serial and no
//!   virtio-fs; Cloud Hypervisor's copy-on-write restore is off for the
//!   shared memory virtio-fs needs. So the release's files are a read-only
//!   block device and nothing else crosses into the guest.
//! - **Every machine runs in a directory of its own**, and the paths a
//!   snapshot records (the vsock socket) are relative to it, so clones of one
//!   snapshot never share a socket. Its network is a tap named `iwh0` inside
//!   a network namespace of its own ([`Placement`]), so every clone keeps the
//!   tap name the snapshot recorded.
//! - **Uniqueness after restore** ([`identity`]): both VMMs give a restored
//!   machine a new VM Generation ID, so a guest kernel with `CONFIG_VMGENID`
//!   reseeds; the guest agent then mixes in a fresh seed, steps the clock,
//!   takes a fresh MAC and hostname, drops connections that were open when
//!   the snapshot was taken and signals the app.

pub mod cloud_hypervisor;
pub mod fake;
pub mod firecracker;
pub mod http;
pub mod identity;
pub mod launcher;
pub mod uffd;
pub mod vsock;

use std::path::{Path, PathBuf};

use thiserror::Error;

pub use launcher::{Launcher, Placement, VmmProcess};

#[derive(Debug, Error)]
pub enum VmmError {
    #[error("{0}")]
    Io(#[from] std::io::Error),
    #[error("{backend} API {method} {path} answered {status}: {body}")]
    Api {
        backend: &'static str,
        method: &'static str,
        path: String,
        status: u16,
        body: String,
    },
    #[error("malformed answer from the VMM: {0}")]
    Protocol(String),
    #[error("not supported here: {0}")]
    Unsupported(String),
}

pub type Result<T> = std::result::Result<T, VmmError>;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Backend {
    CloudHypervisor,
    Firecracker,
}

impl Backend {
    pub fn name(self) -> &'static str {
        match self {
            Self::CloudHypervisor => "cloud-hypervisor",
            Self::Firecracker => "firecracker",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "cloud-hypervisor" | "ch" => Some(Self::CloudHypervisor),
            "firecracker" | "fc" => Some(Self::Firecracker),
            _ => None,
        }
    }
}

/// A block device. Paths are absolute: disks are shared by every clone.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Disk {
    pub path: PathBuf,
    pub read_only: bool,
}

/// What to boot.
#[derive(Debug, Clone, PartialEq)]
pub struct MachineSpec {
    pub vcpus: u32,
    pub memory_mib: u32,
    /// An uncompressed kernel (`vmlinux`) both VMMs load directly.
    pub kernel: PathBuf,
    pub cmdline: String,
    /// The first disk is the root (`/dev/vda`).
    pub disks: Vec<Disk>,
    /// The tap device inside the machine's network namespace, if it has a
    /// network at all.
    pub tap: Option<String>,
    /// The guest's MAC at boot. Clones take a fresh one from the restore
    /// identity.
    pub mac: String,
    /// Guest vsock CID. Every machine is alone in its own VMM, so the same
    /// CID is fine for all of them.
    pub vsock_cid: u32,
}

/// The vsock socket's name inside a machine's directory. Relative on
/// purpose: it is what the snapshot records.
pub const VSOCK_SOCKET: &str = "vsock.sock";
/// The VMM's API socket inside a machine's directory.
pub const API_SOCKET: &str = "api.sock";
/// The CID every machine's guest has.
pub const GUEST_CID: u32 = 3;
/// The tap device every machine's network namespace holds.
pub const TAP_DEVICE: &str = "iwh0";

/// How a restored machine gets its memory.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MemoryRestore {
    /// The snapshot's memory file mapped copy-on-write: nothing is read up
    /// front, untouched pages are shared through the page cache by every
    /// clone, and a write is private to the clone. Cloud Hypervisor
    /// `memory_restore_mode: CopyOnWrite`; Firecracker's `File` backend,
    /// which maps the file privately.
    CopyOnWrite,
    /// Pages served on first touch through userfaultfd: Cloud Hypervisor's
    /// own `OnDemand` mode, or our page server for Firecracker's `Uffd`
    /// backend. The point is control over where pages come from (prefetch,
    /// a memory file not yet fully on this host).
    Userfault,
}

/// A snapshot on disk: a directory whose layout belongs to the backend.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Snapshot {
    pub backend: Backend,
    pub dir: PathBuf,
}

pub trait Vmm: Send + Sync {
    fn backend(&self) -> Backend;

    /// Start a VMM in `workdir` (created by the caller, empty) and boot
    /// `spec`. Returns once the guest's vCPUs run.
    fn boot(&self, workdir: &Path, place: &Placement, spec: &MachineSpec) -> Result<Machine>;

    /// Start a VMM in `workdir` and restore `snapshot` into it, resumed.
    fn restore(
        &self,
        workdir: &Path,
        place: &Placement,
        snapshot: &Snapshot,
        memory: MemoryRestore,
    ) -> Result<Machine>;
}

/// A running VMM process and the machine in it.
pub struct Machine {
    pub backend: Backend,
    pub workdir: PathBuf,
    process: Box<dyn VmmProcess>,
    /// Firecracker `Uffd` restores: the page server serving this machine.
    page_server: Option<uffd::PageServer>,
}

impl std::fmt::Debug for Machine {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Machine")
            .field("backend", &self.backend)
            .field("workdir", &self.workdir)
            .field("pid", &self.process.pid())
            .finish()
    }
}

impl Machine {
    pub(crate) fn new(
        backend: Backend,
        workdir: &Path,
        process: Box<dyn VmmProcess>,
        page_server: Option<uffd::PageServer>,
    ) -> Self {
        Self {
            backend,
            workdir: workdir.to_path_buf(),
            process,
            page_server,
        }
    }

    pub fn api_socket(&self) -> PathBuf {
        self.workdir.join(API_SOCKET)
    }

    /// The host end of the guest's vsock.
    pub fn vsock_socket(&self) -> PathBuf {
        self.workdir.join(VSOCK_SOCKET)
    }

    pub fn pid(&self) -> Option<u32> {
        self.process.pid()
    }

    /// Whether the VMM process is still running.
    pub fn alive(&mut self) -> bool {
        self.process.alive()
    }

    pub fn pause(&self) -> Result<()> {
        match self.backend {
            Backend::CloudHypervisor => cloud_hypervisor::pause(&self.api_socket()),
            Backend::Firecracker => firecracker::set_state(&self.api_socket(), "Paused"),
        }
    }

    pub fn resume(&self) -> Result<()> {
        match self.backend {
            Backend::CloudHypervisor => cloud_hypervisor::resume(&self.api_socket()),
            Backend::Firecracker => firecracker::set_state(&self.api_socket(), "Resumed"),
        }
    }

    /// Save memory and device state into `dir` (created if missing). The
    /// machine must be paused.
    pub fn snapshot(&self, dir: &Path) -> Result<Snapshot> {
        std::fs::create_dir_all(dir)?;
        match self.backend {
            Backend::CloudHypervisor => cloud_hypervisor::snapshot(&self.api_socket(), dir)?,
            Backend::Firecracker => firecracker::snapshot(&self.api_socket(), dir)?,
        }
        Ok(Snapshot {
            backend: self.backend,
            dir: dir.to_path_buf(),
        })
    }

    /// Stop the VMM (the guest gets no warning) and remove its sockets. The
    /// caller removes the directory.
    pub fn destroy(mut self) -> Result<()> {
        self.process.kill()?;
        if let Some(server) = self.page_server.take() {
            server.stop();
        }
        let _ = std::fs::remove_file(self.api_socket());
        let _ = std::fs::remove_file(self.vsock_socket());
        Ok(())
    }
}

/// Wait for a VMM to create its API socket.
pub(crate) fn wait_for_socket(path: &Path, process: &mut dyn VmmProcess) -> Result<()> {
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
    loop {
        if std::os::unix::net::UnixStream::connect(path).is_ok() {
            return Ok(());
        }
        if !process.alive() {
            return Err(VmmError::Protocol(format!(
                "the VMM exited before opening {}",
                path.display()
            )));
        }
        if std::time::Instant::now() > deadline {
            return Err(VmmError::Protocol(format!(
                "no API socket at {} after 10 s",
                path.display()
            )));
        }
        std::thread::sleep(std::time::Duration::from_millis(5));
    }
}

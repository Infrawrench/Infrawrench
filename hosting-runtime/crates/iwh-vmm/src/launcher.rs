//! Starting a VMM process where a machine belongs: its own directory, its own
//! network namespace and its own cgroup.

use std::io;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};

use crate::Backend;

/// Where a machine's VMM runs. Both fields are Linux-only; elsewhere a set
/// field is an error.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Placement {
    /// A network namespace (`ip netns`) holding the machine's tap device.
    pub netns: Option<String>,
    /// A cgroup v2 directory the VMM is placed in before it starts, so its
    /// CPU and memory are counted (and limited) from the first instruction.
    pub cgroup: Option<PathBuf>,
}

pub trait VmmProcess: Send {
    fn pid(&self) -> Option<u32>;
    fn alive(&mut self) -> bool;
    fn kill(&mut self) -> io::Result<()>;
}

pub trait Launcher: Send + Sync {
    /// Start `backend`'s VMM with its API socket at `workdir/api.sock` and
    /// `workdir` as its working directory.
    fn launch(
        &self,
        backend: Backend,
        workdir: &Path,
        place: &Placement,
    ) -> io::Result<Box<dyn VmmProcess>>;
}

/// The real thing: the VMM binaries on this host.
#[derive(Debug, Clone)]
pub struct ProcessLauncher {
    pub cloud_hypervisor: PathBuf,
    pub firecracker: PathBuf,
    /// iproute2's `ip`, for `ip netns exec`.
    pub ip: PathBuf,
}

impl Default for ProcessLauncher {
    fn default() -> Self {
        Self {
            cloud_hypervisor: "cloud-hypervisor".into(),
            firecracker: "firecracker".into(),
            ip: "ip".into(),
        }
    }
}

/// The VMM's own arguments. The API socket is relative to the working
/// directory.
pub fn vmm_args(backend: Backend) -> Vec<String> {
    match backend {
        // https://github.com/cloud-hypervisor/cloud-hypervisor/blob/main/docs/api.md
        Backend::CloudHypervisor => {
            vec!["--api-socket".into(), format!("path={}", crate::API_SOCKET)]
        }
        // https://github.com/firecracker-microvm/firecracker/blob/main/docs/getting-started.md
        Backend::Firecracker => vec!["--api-sock".into(), crate::API_SOCKET.into()],
    }
}

impl ProcessLauncher {
    /// The full command line: the VMM, wrapped in `ip netns exec` when the
    /// machine has a namespace.
    pub fn command_line(&self, backend: Backend, place: &Placement) -> Vec<String> {
        let binary = match backend {
            Backend::CloudHypervisor => &self.cloud_hypervisor,
            Backend::Firecracker => &self.firecracker,
        };
        let mut argv = Vec::new();
        if let Some(ns) = &place.netns {
            argv.extend([
                self.ip.display().to_string(),
                "netns".into(),
                "exec".into(),
                ns.clone(),
            ]);
        }
        argv.push(binary.display().to_string());
        argv.extend(vmm_args(backend));
        argv
    }
}

impl Launcher for ProcessLauncher {
    fn launch(
        &self,
        backend: Backend,
        workdir: &Path,
        place: &Placement,
    ) -> io::Result<Box<dyn VmmProcess>> {
        let argv = self.command_line(backend, place);
        let log = std::fs::File::create(workdir.join("vmm.log"))?;
        let mut command = Command::new(&argv[0]);
        command
            .args(&argv[1..])
            .current_dir(workdir)
            .stdin(Stdio::null())
            .stdout(log.try_clone()?)
            .stderr(log);
        if let Some(cgroup) = &place.cgroup {
            enter_cgroup_on_exec(&mut command, cgroup)?;
        }
        let child = command.spawn()?;
        Ok(Box::new(ChildProcess { child: Some(child) }))
    }
}

#[cfg(target_os = "linux")]
fn enter_cgroup_on_exec(command: &mut Command, cgroup: &Path) -> io::Result<()> {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;
    use std::os::unix::process::CommandExt;

    let procs = CString::new(cgroup.join("cgroup.procs").as_os_str().as_bytes())
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "cgroup path has a NUL"))?;
    // SAFETY: between fork and exec only async-signal-safe calls are made
    // (open, write, close), on memory allocated before the fork. Writing "0"
    // to `cgroup.procs` moves the writing process, which is the child.
    unsafe {
        command.pre_exec(move || {
            let fd = libc::open(procs.as_ptr(), libc::O_WRONLY | libc::O_CLOEXEC);
            if fd < 0 {
                return Err(io::Error::last_os_error());
            }
            let written = libc::write(fd, b"0".as_ptr().cast(), 1);
            libc::close(fd);
            if written != 1 {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        });
    }
    Ok(())
}

#[cfg(not(target_os = "linux"))]
fn enter_cgroup_on_exec(_: &mut Command, _: &Path) -> io::Result<()> {
    Err(io::Error::new(
        io::ErrorKind::Unsupported,
        "cgroups are Linux only",
    ))
}

struct ChildProcess {
    child: Option<Child>,
}

impl VmmProcess for ChildProcess {
    fn pid(&self) -> Option<u32> {
        self.child.as_ref().map(Child::id)
    }

    fn alive(&mut self) -> bool {
        match self.child.as_mut() {
            Some(child) => matches!(child.try_wait(), Ok(None)),
            None => false,
        }
    }

    fn kill(&mut self) -> io::Result<()> {
        if let Some(mut child) = self.child.take() {
            match child.kill() {
                Ok(()) => {}
                // Already exited.
                Err(e) if e.kind() == io::ErrorKind::InvalidInput => {}
                Err(e) => return Err(e),
            }
            child.wait()?;
        }
        Ok(())
    }
}

impl Drop for ChildProcess {
    fn drop(&mut self) {
        let _ = self.kill();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_namespace_wraps_the_vmm_in_ip_netns_exec() {
        let launcher = ProcessLauncher::default();
        let place = Placement {
            netns: Some("iwh-abc".into()),
            cgroup: None,
        };
        assert_eq!(
            launcher.command_line(Backend::Firecracker, &place),
            [
                "ip",
                "netns",
                "exec",
                "iwh-abc",
                "firecracker",
                "--api-sock",
                "api.sock"
            ]
        );
        assert_eq!(
            launcher.command_line(Backend::CloudHypervisor, &Placement::default()),
            ["cloud-hypervisor", "--api-socket", "path=api.sock"]
        );
    }
}

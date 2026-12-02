//! The measurements. They take any [`Vmm`], so the same code runs against
//! the fake VMM in tests; the binary only lets them run on Linux with KVM.

use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use iwh_agent::guestlink::Control;
use iwh_proto::guest::{AppConfig, GuestMessage, HostMessage};
use iwh_vmm::{Disk, Machine, MachineSpec, MemoryRestore, Placement, Snapshot, Vmm};

#[derive(Debug, Clone)]
pub struct Setup {
    pub kernel: PathBuf,
    pub base_image: PathBuf,
    pub app_image: PathBuf,
    pub app: AppConfig,
    /// The request whose first byte ends a measurement.
    pub path: String,
    pub vcpus: u32,
    pub memory_mib: u32,
    pub memory_restore: MemoryRestore,
    /// Where machine directories go: keep it short (Unix socket paths).
    pub work: PathBuf,
}

const CONNECT_TIMEOUT: Duration = Duration::from_secs(60);

fn spec(setup: &Setup) -> MachineSpec {
    MachineSpec {
        vcpus: setup.vcpus,
        memory_mib: setup.memory_mib,
        kernel: setup.kernel.clone(),
        // The agent's command line without networking: Phase 0 measures
        // the VMM and the guest, reached over vsock only.
        cmdline: "console=ttyS0 reboot=k panic=1 root=/dev/vda ro init=/sbin/iwh-guest iwh.app=/dev/vdb:erofs"
            .into(),
        disks: vec![
            Disk { path: setup.base_image.clone(), read_only: true },
            Disk { path: setup.app_image.clone(), read_only: true },
        ],
        tap: None,
        mac: iwh_vmm::identity::local_mac([2, 0, 0, 0, 0, 1]),
        vsock_cid: iwh_vmm::GUEST_CID,
    }
}

fn workdir(setup: &Setup, name: &str) -> Result<PathBuf, String> {
    let dir = setup.work.join(name);
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    Ok(dir)
}

fn ignore_logs(_: &GuestMessage) {}

/// Send one request through the guest's proxy port; returns when its first
/// byte arrives, then reads the rest.
pub fn first_byte(vsock: &Path, path: &str) -> Result<(), String> {
    let mut stream = iwh_vmm::vsock::dial_proxy(vsock, Duration::from_secs(10))
        .map_err(|e| format!("proxy: {e}"))?;
    write!(
        stream,
        "GET {path} HTTP/1.1\r\nHost: bench\r\nConnection: close\r\n\r\n"
    )
    .map_err(|e| format!("request: {e}"))?;
    stream
        .set_read_timeout(Some(Duration::from_secs(30)))
        .map_err(|e| e.to_string())?;
    let mut byte = [0u8; 1];
    stream
        .read_exact(&mut byte)
        .map_err(|e| format!("first byte: {e}"))?;
    let _ = std::io::copy(&mut stream, &mut std::io::sink());
    Ok(())
}

/// Boot, start the app, wait for its health check: a machine ready to
/// serve or to be snapshotted.
fn boot_ready(vmm: &dyn Vmm, setup: &Setup, dir: &Path) -> Result<Machine, String> {
    let machine = vmm
        .boot(dir, &Placement::default(), &spec(setup))
        .map_err(|e| format!("boot: {e}"))?;
    let ready = (|| {
        let (mut control, _) =
            Control::connect(&machine.vsock_socket(), Instant::now() + CONNECT_TIMEOUT)
                .map_err(|e| format!("guest: {e}"))?;
        control
            .send(&HostMessage::Start(setup.app.clone()))
            .map_err(|e| format!("start: {e}"))?;
        let health = Duration::from_secs(u64::from(setup.app.health_timeout_seconds) + 10);
        control.until(
            Instant::now() + health,
            |m| matches!(m, GuestMessage::Ready { .. }),
            &mut ignore_logs,
        )?;
        Ok::<_, String>(())
    })();
    match ready {
        Ok(()) => Ok(machine),
        Err(e) => {
            let _ = machine.destroy();
            Err(e)
        }
    }
}

/// Restore a clone and give it a fresh identity.
fn restore_ready(
    vmm: &dyn Vmm,
    setup: &Setup,
    snapshot: &Snapshot,
    dir: &Path,
    generation: u64,
) -> Result<Machine, String> {
    let machine = vmm
        .restore(dir, &Placement::default(), snapshot, setup.memory_restore)
        .map_err(|e| format!("restore: {e}"))?;
    let ready = (|| {
        let (mut control, _) =
            Control::connect(&machine.vsock_socket(), Instant::now() + CONNECT_TIMEOUT)
                .map_err(|e| format!("guest: {e}"))?;
        let id = format!("bench{generation}");
        let identity = iwh_vmm::identity::fresh_identity(
            generation,
            &id,
            iwh_agent::time::now_ns(),
            &mut iwh_vmm::identity::fill_random,
        );
        control
            .send(&HostMessage::Restore(identity))
            .map_err(|e| format!("restore message: {e}"))?;
        control.until(
            Instant::now() + Duration::from_secs(30),
            |m| matches!(m, GuestMessage::Restored { .. }),
            &mut ignore_logs,
        )?;
        Ok::<_, String>(())
    })();
    match ready {
        Ok(()) => Ok(machine),
        Err(e) => {
            let _ = machine.destroy();
            Err(e)
        }
    }
}

/// Boot from nothing to the first byte of a response, `runs` times.
pub fn cold_boots(vmm: &dyn Vmm, setup: &Setup, runs: usize) -> Result<Vec<Duration>, String> {
    let mut out = Vec::with_capacity(runs);
    for n in 0..runs {
        let dir = workdir(setup, &format!("b{n}"))?;
        let started = Instant::now();
        let machine = boot_ready(vmm, setup, &dir)?;
        let result = first_byte(&machine.vsock_socket(), &setup.path);
        let elapsed = started.elapsed();
        let _ = machine.destroy();
        let _ = std::fs::remove_dir_all(&dir);
        result?;
        out.push(elapsed);
    }
    Ok(out)
}

/// Boot once, wait for health, pause and snapshot: what the agent does for
/// each release.
pub fn make_snapshot(vmm: &dyn Vmm, setup: &Setup) -> Result<(Snapshot, Duration), String> {
    let dir = workdir(setup, "s")?;
    let started = Instant::now();
    let machine = boot_ready(vmm, setup, &dir)?;
    let target = setup.work.join("snapshot");
    let _ = std::fs::remove_dir_all(&target);
    let snapshot = machine
        .pause()
        .and_then(|()| machine.snapshot(&target))
        .map_err(|e| format!("snapshot: {e}"));
    let elapsed = started.elapsed();
    let _ = machine.destroy();
    let _ = std::fs::remove_dir_all(&dir);
    Ok((snapshot?, elapsed))
}

/// Restore from the snapshot to the first byte of a response, `runs` times.
pub fn cold_restores(
    vmm: &dyn Vmm,
    setup: &Setup,
    snapshot: &Snapshot,
    runs: usize,
) -> Result<Vec<Duration>, String> {
    let mut out = Vec::with_capacity(runs);
    for n in 0..runs {
        let dir = workdir(setup, &format!("r{n}"))?;
        let started = Instant::now();
        let machine = restore_ready(vmm, setup, snapshot, &dir, n as u64 + 1)?;
        let result = first_byte(&machine.vsock_socket(), &setup.path);
        let elapsed = started.elapsed();
        let _ = machine.destroy();
        let _ = std::fs::remove_dir_all(&dir);
        result?;
        out.push(elapsed);
    }
    Ok(out)
}

/// Idle clones held at once, each restored and asked one request.
pub struct Clones {
    pub machines: Vec<Machine>,
    /// Why the last restore failed, if it stopped short.
    pub stopped: Option<String>,
}

pub fn clones(vmm: &dyn Vmm, setup: &Setup, snapshot: &Snapshot, count: usize) -> Clones {
    let mut machines = Vec::with_capacity(count);
    for n in 0..count {
        let dir = match workdir(setup, &format!("c{n}")) {
            Ok(d) => d,
            Err(e) => {
                return Clones {
                    machines,
                    stopped: Some(e),
                };
            }
        };
        let machine = match restore_ready(vmm, setup, snapshot, &dir, n as u64 + 1) {
            Ok(m) => m,
            Err(e) => {
                return Clones {
                    machines,
                    stopped: Some(e),
                };
            }
        };
        if let Err(e) = first_byte(&machine.vsock_socket(), &setup.path) {
            let _ = machine.destroy();
            return Clones {
                machines,
                stopped: Some(e),
            };
        }
        machines.push(machine);
    }
    Clones {
        machines,
        stopped: None,
    }
}

#[cfg(test)]
mod tests {
    use std::net::TcpListener;
    use std::sync::Arc;
    use std::sync::atomic::AtomicU32;

    use iwh_guest::platform::NullPlatform;
    use iwh_guest::server::Guest;
    use iwh_vmm::Launcher;
    use iwh_vmm::cloud_hypervisor::CloudHypervisor;
    use iwh_vmm::fake::{FakeLauncher, GuestFactory, temp_dir};

    use super::*;

    fn app() -> u16 {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { continue };
                let mut buf = [0u8; 1024];
                let _ = stream.read(&mut buf);
                let _ = stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok");
            }
        });
        port
    }

    #[test]
    fn every_measurement_runs_against_the_fake_vmm() {
        let guest = Guest::new(
            Box::new(NullPlatform),
            "/".into(),
            Arc::new(AtomicU32::new(0)),
        );
        let factory: GuestFactory = Arc::new(move |_, _| {
            let guest = guest.clone();
            Arc::new(move |stream, port| guest.handle(Box::new(stream), port))
        });
        let vmm = CloudHypervisor::new(
            Arc::new(FakeLauncher::new().with_guest(factory)) as Arc<dyn Launcher>
        );
        let work = temp_dir("bench");
        let setup = Setup {
            kernel: "vmlinux".into(),
            base_image: "base".into(),
            app_image: "app".into(),
            app: AppConfig {
                start: Some("sleep 20".into()),
                port: app(),
                env: Default::default(),
                health_check_path: "/".into(),
                health_timeout_seconds: 5,
            },
            path: "/".into(),
            vcpus: 1,
            memory_mib: 256,
            memory_restore: MemoryRestore::CopyOnWrite,
            work: work.clone(),
        };
        // The fake guest keeps its app across "boots", so one boot run.
        assert_eq!(cold_boots(&vmm, &setup, 1).unwrap().len(), 1);
        let (snapshot, _) = make_snapshot(&vmm, &setup).unwrap();
        assert_eq!(cold_restores(&vmm, &setup, &snapshot, 3).unwrap().len(), 3);
        let held = clones(&vmm, &setup, &snapshot, 4);
        assert!(held.stopped.is_none(), "{:?}", held.stopped);
        assert_eq!(held.machines.len(), 4);
        for machine in held.machines {
            let _ = machine.destroy();
        }
        let _ = std::fs::remove_dir_all(&work);
    }
}

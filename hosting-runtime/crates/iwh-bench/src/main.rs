//! Phase 0 of the hosting runtime: measure before building on it.
//!
//! ```text
//! iwh-bench cold-start --vmm cloud-hypervisor --kernel K --base B --image I --port 3000 [--runs 20]
//! iwh-bench density    --vmm cloud-hypervisor --kernel K --base B --image I --port 3000 [--clones 100]
//! ```
//!
//! `PHASE0.md` has the method, the exact commands and the results table.
//! Everything here needs Linux with KVM; anywhere else it says so and exits
//! with status 2.

use std::path::Path;
use std::process::ExitCode;
use std::sync::Arc;
use std::time::Duration;

use iwh_proto::guest::AppConfig;
use iwh_vmm::cloud_hypervisor::CloudHypervisor;
use iwh_vmm::firecracker::Firecracker;
use iwh_vmm::launcher::ProcessLauncher;
use iwh_vmm::{Backend, Vmm};

mod args;
mod run;
mod stats;

use args::{Args, Command};

const USAGE: &str = "usage: iwh-bench <cold-start|density> --vmm <cloud-hypervisor|firecracker> \
--kernel <vmlinux> --base <base.erofs> --image <app.erofs> --port <app port> \
[--start <command>] [--path /] [--health-path /] [--vcpus 1] [--memory-mb 512] \
[--memory-restore copy-on-write|userfault] [--runs 20] [--clones 100] [--work /var/tmp/iwhb] \
[--cloud-hypervisor-bin PATH] [--firecracker-bin PATH] [--json]";

fn main() -> ExitCode {
    let args = match args::parse(std::env::args().skip(1)) {
        Ok(Some(args)) => args,
        Ok(None) => {
            println!("{USAGE}");
            return ExitCode::SUCCESS;
        }
        Err(e) => {
            eprintln!("iwh-bench: {e}\n{USAGE}");
            return ExitCode::FAILURE;
        }
    };
    if let Err(why) = kvm_available() {
        eprintln!("iwh-bench: needs Linux with KVM: {why}");
        return ExitCode::from(2);
    }
    match measure(&args) {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("iwh-bench: {e}");
            ExitCode::FAILURE
        }
    }
}

fn kvm_available() -> Result<(), String> {
    if !cfg!(target_os = "linux") {
        return Err(format!("this is {}", std::env::consts::OS));
    }
    std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open("/dev/kvm")
        .map(drop)
        .map_err(|e| format!("/dev/kvm: {e}"))
}

fn vmm(args: &Args) -> Arc<dyn Vmm> {
    let launcher = Arc::new(ProcessLauncher {
        cloud_hypervisor: args.cloud_hypervisor_bin.clone(),
        firecracker: args.firecracker_bin.clone(),
        ip: "/usr/sbin/ip".into(),
    });
    match args.backend {
        Backend::CloudHypervisor => Arc::new(CloudHypervisor::new(launcher)),
        Backend::Firecracker => Arc::new(Firecracker::new(launcher)),
    }
}

fn setup(args: &Args) -> run::Setup {
    run::Setup {
        kernel: args.kernel.clone(),
        base_image: args.base.clone(),
        app_image: args.image.clone(),
        app: AppConfig {
            start: args.start.clone(),
            port: args.port,
            env: Default::default(),
            health_check_path: args.health_path.clone(),
            health_timeout_seconds: 60,
        },
        path: args.path.clone(),
        vcpus: args.vcpus,
        memory_mib: args.memory_mb,
        memory_restore: args.memory_restore,
        work: args.work.clone(),
    }
}

fn measure(args: &Args) -> Result<(), String> {
    let vmm = vmm(args);
    let setup = setup(args);
    std::fs::create_dir_all(&setup.work).map_err(|e| format!("{}: {e}", setup.work.display()))?;
    let label = format!(
        "{} {} vCPU {} MiB, memory restore {:?}",
        args.backend.name(),
        args.vcpus,
        args.memory_mb,
        args.memory_restore
    );
    match args.command {
        Command::ColdStart => {
            let boots = run::cold_boots(vmm.as_ref(), &setup, args.runs)?;
            let (snapshot, snapshot_time) = run::make_snapshot(vmm.as_ref(), &setup)?;
            let snapshot_bytes = dir_size(&snapshot.dir);
            let restores = run::cold_restores(vmm.as_ref(), &setup, &snapshot, args.runs)?;
            let boot = stats::summarize(&boots);
            let restore = stats::summarize(&restores);
            if args.json {
                let out = serde_json::json!({
                    "setup": label,
                    "boot": boot,
                    "restore": restore,
                    "snapshotMs": snapshot_time.as_secs_f64() * 1000.0,
                    "snapshotBytes": snapshot_bytes,
                });
                println!("{out}");
            } else {
                println!("cold start to first byte: {label}");
                println!(
                    "{:<10} {:>5} {:>9} {:>9} {:>9} {:>9} {:>9}",
                    "", "n", "min ms", "p50 ms", "p90 ms", "p99 ms", "max ms"
                );
                for (name, s) in [("boot", boot), ("restore", restore)] {
                    if let Some(s) = s {
                        println!(
                            "{name:<10} {:>5} {:>9.1} {:>9.1} {:>9.1} {:>9.1} {:>9.1}",
                            s.n, s.min_ms, s.p50_ms, s.p90_ms, s.p99_ms, s.max_ms
                        );
                    }
                }
                println!(
                    "snapshot: {:.1} ms from boot to snapshot written, {} MiB on disk",
                    snapshot_time.as_secs_f64() * 1000.0,
                    snapshot_bytes / (1024 * 1024)
                );
            }
        }
        Command::Density => {
            let (snapshot, _) = run::make_snapshot(vmm.as_ref(), &setup)?;
            let before = read_mem_available();
            let held = run::clones(vmm.as_ref(), &setup, &snapshot, args.clones);
            // Let page reclaim and the guests settle before reading.
            std::thread::sleep(Duration::from_secs(5));
            let after = read_mem_available();
            let mut pss = Vec::new();
            let mut rss = Vec::new();
            for machine in &held.machines {
                if let Some(pid) = machine.pid()
                    && let Ok(text) = std::fs::read_to_string(format!("/proc/{pid}/smaps_rollup"))
                {
                    pss.extend(stats::smaps_field_kib(&text, "Pss"));
                    rss.extend(stats::smaps_field_kib(&text, "Rss"));
                }
            }
            let n = held.machines.len();
            let mean = |v: &[u64]| {
                if v.is_empty() {
                    0.0
                } else {
                    v.iter().sum::<u64>() as f64 / v.len() as f64 / 1024.0
                }
            };
            let host_per_clone = match (before, after) {
                (Some(b), Some(a)) if n > 0 => Some(b.saturating_sub(a) as f64 / n as f64 / 1024.0),
                _ => None,
            };
            if args.json {
                let out = serde_json::json!({
                    "setup": label,
                    "clones": n,
                    "stopped": held.stopped,
                    "pssMibPerClone": mean(&pss),
                    "rssMibPerClone": mean(&rss),
                    "memAvailableMibPerClone": host_per_clone,
                });
                println!("{out}");
            } else {
                println!("idle clones: {label}");
                println!("clones held: {n} of {}", args.clones);
                if let Some(why) = &held.stopped {
                    println!("stopped early: {why}");
                }
                println!("PSS per clone (VMM process): {:.1} MiB", mean(&pss));
                println!("RSS per clone (VMM process): {:.1} MiB", mean(&rss));
                match host_per_clone {
                    Some(m) => println!("MemAvailable drop per clone: {m:.1} MiB"),
                    None => println!("MemAvailable drop per clone: unknown"),
                }
            }
            for machine in held.machines {
                let _ = machine.destroy();
            }
        }
    }
    Ok(())
}

fn read_mem_available() -> Option<u64> {
    std::fs::read_to_string("/proc/meminfo")
        .ok()
        .as_deref()
        .and_then(stats::mem_available_kib)
}

fn dir_size(dir: &Path) -> u64 {
    std::fs::read_dir(dir)
        .map(|entries| {
            entries
                .flatten()
                .filter_map(|e| e.metadata().ok())
                .map(|m| m.len())
                .sum()
        })
        .unwrap_or(0)
}

//! `iwh-agent --config /etc/iwh/agent.json`
//!
//! Secrets come from the environment: `IWH_FLEET_TOKEN`, `IWH_ROUTER_TOKEN`
//! and `IWH_INGEST_TOKEN` (see the README). SIGTERM drains: no new work,
//! requests in flight finish (up to `shutdownDrainSeconds`), a last usage
//! report goes out, then the machines stop.

use std::path::PathBuf;
use std::process::ExitCode;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use iwh_agent::config::{Config, Secrets};
use iwh_agent::control::{self, ControlApi};
use iwh_agent::fleet::{Fleet, NetworkOptions, Options};
use iwh_agent::http::UreqClient;
use iwh_agent::ingest::Reporter;
use iwh_agent::network::{Runner, SystemRunner};
use iwh_agent::proxy::Proxy;
use iwh_agent::{host, image};
use iwh_vmm::cloud_hypervisor::CloudHypervisor;
use iwh_vmm::firecracker::Firecracker;
use iwh_vmm::launcher::ProcessLauncher;
use iwh_vmm::{Backend, Vmm};

static STOP: AtomicBool = AtomicBool::new(false);
const SWEEP_EVERY: Duration = Duration::from_secs(600);

extern "C" fn on_signal(_: libc::c_int) {
    STOP.store(true, Ordering::SeqCst);
}

fn main() -> ExitCode {
    let mut args = std::env::args().skip(1);
    let mut config_path = PathBuf::from("/etc/iwh/agent.json");
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--config" => match args.next() {
                Some(p) => config_path = p.into(),
                None => return fail("--config needs a path"),
            },
            "--version" => {
                println!("iwh-agent {}", env!("CARGO_PKG_VERSION"));
                return ExitCode::SUCCESS;
            }
            other => return fail(&format!("unknown argument {other:?}")),
        }
    }
    let config = match Config::load(&config_path) {
        Ok(c) => c,
        Err(e) => return fail(&e),
    };
    let secrets = Secrets::from_env();
    if secrets.fleet_token.is_empty() || secrets.router_token.is_empty() {
        return fail("IWH_FLEET_TOKEN and IWH_ROUTER_TOKEN must be set");
    }
    if config.ingest_url.is_some() && secrets.ingest_token.is_empty() {
        return fail("ingestUrl is set but IWH_INGEST_TOKEN is not");
    }
    if !cfg!(target_os = "linux") {
        eprintln!("iwh-agent: machines need Linux with KVM; on this system every boot fails");
    }
    match run(config, secrets) {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => fail(&e),
    }
}

fn fail(message: &str) -> ExitCode {
    eprintln!("iwh-agent: {message}");
    ExitCode::FAILURE
}

fn run(config: Config, secrets: Secrets) -> Result<(), String> {
    let handler: extern "C" fn(libc::c_int) = on_signal;
    // SAFETY: the handler only stores to an atomic.
    unsafe {
        libc::signal(libc::SIGTERM, handler as libc::sighandler_t);
        libc::signal(libc::SIGINT, handler as libc::sighandler_t);
    }
    let runner: Arc<dyn Runner> = Arc::new(SystemRunner);
    for problem in host::reap_machines(
        &config.data_dir,
        config.cgroup_root.as_deref(),
        runner.as_ref(),
    ) {
        eprintln!("iwh-agent: cleaning up the last run: {problem}");
    }
    if config.network.enabled {
        host::apply_egress(runner.as_ref(), &config.network.blocked_ports)
            .map_err(|e| format!("installing the egress rules: {e}"))?;
    }
    if let Some(root) = &config.cgroup_root {
        host::prepare_cgroups(root).map_err(|e| format!("preparing cgroups: {e}"))?;
    }

    let launcher = Arc::new(ProcessLauncher {
        cloud_hypervisor: config
            .cloud_hypervisor_bin
            .clone()
            .unwrap_or_else(|| "/usr/local/bin/cloud-hypervisor".into()),
        firecracker: config
            .firecracker_bin
            .clone()
            .unwrap_or_else(|| "/usr/local/bin/firecracker".into()),
        ip: "/usr/sbin/ip".into(),
    });
    let vmm: Arc<dyn Vmm> = match Backend::parse(&config.vmm) {
        Some(Backend::Firecracker) => Arc::new(Firecracker::new(launcher)),
        _ => Arc::new(CloudHypervisor::new(launcher)),
    };
    let data_dir = config.data_dir.clone();
    let (max_bytes, allow_http) = (config.max_image_bytes, config.allow_http_images);
    let fetch = Box::new(move |img: &iwh_proto::control::ImageRef| {
        image::ensure(&data_dir, img, max_bytes, allow_http)
    });
    let fleet = Fleet::new(
        Options {
            site: config.site.clone(),
            data_dir: config.data_dir.clone(),
            kernel: config.kernel.clone(),
            base_image: config.base_image.clone(),
            memory_restore: config.memory_restore(),
            idle: Duration::from_secs(config.idle_seconds),
            cold_start_timeout: Duration::from_secs(config.cold_start_timeout_seconds),
            boot_connect_timeout: Duration::from_secs(60),
            network: config.network.enabled.then(|| NetworkOptions {
                dns: config.network.dns.clone(),
            }),
            cgroup_root: config.cgroup_root.clone(),
            default_drain: Duration::from_secs(u64::from(config.default_drain_seconds)),
        },
        vmm,
        runner,
        fetch,
    )
    .map_err(|e| format!("{}: {e}", config.data_dir.display()))?;
    for problem in fleet.resume() {
        eprintln!("iwh-agent: resuming: {problem}");
    }

    let ticker = {
        let fleet = fleet.clone();
        let data_dir = config.data_dir.clone();
        std::thread::spawn(move || {
            let mut last_sweep = Instant::now();
            while !STOP.load(Ordering::SeqCst) {
                fleet.tick();
                if last_sweep.elapsed() >= SWEEP_EVERY {
                    host::sweep_images(
                        &data_dir,
                        &fleet.image_digests(),
                        iwh_agent::time::now_ms(),
                    );
                    last_sweep = Instant::now();
                }
                std::thread::sleep(Duration::from_secs(1));
            }
        })
    };

    let reporter_stop = Arc::new(AtomicBool::new(false));
    let reporter = config.ingest_url.as_deref().map(|url| {
        let reporter = Reporter::new(
            fleet.clone(),
            url,
            secrets.ingest_token.clone(),
            Arc::new(UreqClient::new(Duration::from_secs(30))),
        );
        let stop = reporter_stop.clone();
        std::thread::spawn(move || reporter.run(&stop))
    });
    if reporter.is_none() {
        eprintln!("iwh-agent: no ingestUrl: usage and logs are not reported");
    }

    let control_server = Arc::new(
        tiny_http::Server::http(&config.control_listen)
            .map_err(|e| format!("listening on {}: {e}", config.control_listen))?,
    );
    let api = Arc::new(ControlApi {
        local: fleet.clone(),
        sites: config.sites.clone(),
        fleet_token: secrets.fleet_token.clone(),
        peers: Arc::new(UreqClient::new(control::PEER_TIMEOUT)),
    });
    let control_thread = {
        let server = control_server.clone();
        std::thread::spawn(move || control::serve(api, server))
    };
    let proxy_listener = std::net::TcpListener::bind(&config.proxy_listen)
        .map_err(|e| format!("listening on {}: {e}", config.proxy_listen))?;
    let proxy = Arc::new(Proxy {
        fleet: fleet.clone(),
        router_token: secrets.router_token.clone(),
    });
    std::thread::spawn(move || proxy.serve(proxy_listener));
    eprintln!(
        "iwh-agent: site {} up; control on {}, proxy on {}",
        config.site, config.control_listen, config.proxy_listen
    );

    while !STOP.load(Ordering::SeqCst) {
        std::thread::sleep(Duration::from_millis(200));
    }
    eprintln!("iwh-agent: draining");
    fleet.shutdown(Duration::from_secs(config.shutdown_drain_seconds));
    let _ = ticker.join();
    reporter_stop.store(true, Ordering::SeqCst);
    if let Some(reporter) = reporter {
        let _ = reporter.join();
    }
    control_server.unblock();
    let _ = control_thread.join();
    Ok(())
}

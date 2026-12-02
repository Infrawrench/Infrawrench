//! The whole host path on any OS: a release is booted and snapshotted on
//! the fake VMM with the real guest agent behind its vsock socket, then a
//! request through the proxy restores an instance from the snapshot and
//! reaches the app; usage is metered, a delete drains it to gone. A job
//! release boots nothing until a run asks, and each run is a machine of its
//! own that runs to its end or its timeout.
#![allow(clippy::unwrap_used)]

use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::Arc;
use std::sync::atomic::AtomicU32;
use std::time::{Duration, Instant};

use iwh_agent::fleet::{AcquireError, Fleet, FleetError, Options};
use iwh_agent::network::Runner;
use iwh_agent::proxy::Proxy;
use iwh_agent::store::ReleaseKey;
use iwh_guest::platform::NullPlatform;
use iwh_guest::server::Guest;
use iwh_proto::control::{
    ImageRef, ReleaseSpec, ReleaseState, RunRequest, RunState, Scaling, ScalingPolicy,
};
use iwh_vmm::cloud_hypervisor::CloudHypervisor;
use iwh_vmm::fake::{FakeLauncher, GuestFactory, temp_dir};
use iwh_vmm::{Launcher, MemoryRestore};

struct NoRunner;
impl Runner for NoRunner {
    fn run(&self, _: &[String], _: Option<&str>) -> Result<(), String> {
        Ok(())
    }
}

/// The app inside the guest: answers every request with "hello".
fn app() -> u16 {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { continue };
            std::thread::spawn(move || {
                let mut buf = [0u8; 4096];
                let _ = stream.read(&mut buf);
                let _ = stream.write_all(
                    b"HTTP/1.1 200 OK\r\nContent-Length: 5\r\nConnection: close\r\n\r\nhello",
                );
            });
        }
    });
    port
}

fn spec(port: u16) -> ReleaseSpec {
    ReleaseSpec {
        site: "lhr-1".into(),
        image: ImageRef {
            url: "https://images.example.net/a.img".into(),
            sha256: "ab".repeat(32),
            size_bytes: 1,
        },
        port,
        // The app is the listener above; the guest still runs a process.
        start: Some("sleep 20".into()),
        health_check_path: "/health".into(),
        health_timeout_seconds: 10,
        env: Default::default(),
        scaling: Scaling {
            policy: ScalingPolicy::Fluid,
            min_instances: 0,
            max_instances: 2,
            target_concurrency: 10,
            memory_mb: 256,
            cpus: 1.0,
        },
        environment_id: "8d0f5c62-2f43-4a8e-9a55-1f0b6a3c1e01".into(),
        organization_id: "org".into(),
        service_id: "svc".into(),
        service_name: Some("web".into()),
        release_id: Some("5b7c1c0e-8f0e-4b8a-9f43-0c7b8f0d2a11".into()),
        job: false,
    }
}

fn wait_for(what: &str, mut ok: impl FnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(20);
    while !ok() {
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(20));
    }
}

#[test]
fn boot_snapshot_restore_on_demand_then_drain() {
    let dir = temp_dir("e2e");
    let image = dir.join("image.img");
    std::fs::write(&image, b"x").unwrap();

    // One guest for the release: what the boot leaves running is what each
    // restored clone resumes, as with a real snapshot.
    let guest = Guest::new(
        Box::new(NullPlatform),
        "/".into(),
        Arc::new(AtomicU32::new(0)),
    );
    let factory: GuestFactory = Arc::new(move |_, _| {
        let guest = guest.clone();
        Arc::new(move |stream, port| guest.handle(Box::new(stream), port))
    });
    let launcher = Arc::new(FakeLauncher::new().with_guest(factory));
    let vmm = Arc::new(CloudHypervisor::new(launcher.clone() as Arc<dyn Launcher>));
    let fleet = Fleet::new(
        Options {
            site: "lhr-1".into(),
            data_dir: dir.join("data"),
            kernel: dir.join("vmlinux"),
            base_image: dir.join("base.erofs"),
            memory_restore: MemoryRestore::CopyOnWrite,
            idle: Duration::from_secs(300),
            cold_start_timeout: Duration::from_secs(15),
            boot_connect_timeout: Duration::from_secs(5),
            network: None,
            cgroup_root: None,
            default_drain: Duration::from_secs(1),
        },
        vmm,
        Arc::new(NoRunner),
        Box::new(move |_| Ok(image.clone())),
    )
    .unwrap();

    let key = ReleaseKey::new("iw-shop-main-web", "r1").unwrap();
    assert_eq!(
        fleet.put(key.clone(), spec(app())).unwrap(),
        ReleaseState::Booting
    );
    wait_for("ready", || {
        let s = fleet.status(&key).unwrap();
        if s.state != ReleaseState::Booting
            && s.state != ReleaseState::Snapshotting
            && s.state != ReleaseState::Ready
        {
            panic!(
                "{s:?} {:?} {:?}",
                launcher.calls().iter().map(|c| &c.path).collect::<Vec<_>>(),
                fleet.take_logs(100)
            );
        }
        s.state == ReleaseState::Ready
    });
    let status = fleet.status(&key).unwrap();
    assert!(status.snapshot_id.is_some());
    assert_eq!(status.instances, 0, "fluid releases idle at zero");
    let paths: Vec<String> = launcher.calls().into_iter().map(|c| c.path).collect();
    for call in [
        "/api/v1/vm.create",
        "/api/v1/vm.boot",
        "/api/v1/vm.pause",
        "/api/v1/vm.snapshot",
    ] {
        assert!(paths.iter().any(|p| p == call), "{call} in {paths:?}");
    }

    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    let proxy = Arc::new(Proxy {
        fleet: fleet.clone(),
        router_token: "router-secret".into(),
    });
    std::thread::spawn(move || proxy.serve(listener));

    let request = |token: &str| {
        let mut stream = TcpStream::connect(address).unwrap();
        write!(
            stream,
            "GET /hi HTTP/1.1\r\nHost: shop.example.app\r\nx-iw-service: iw-shop-main-web\r\nx-iw-release: r1\r\nx-iw-router-token: {token}\r\n\r\n"
        )
        .unwrap();
        let mut answer = String::new();
        stream.read_to_string(&mut answer).unwrap();
        answer
    };
    assert!(request("wrong").starts_with("HTTP/1.1 401"));
    let answer = request("router-secret");
    assert!(
        answer.starts_with("HTTP/1.1 200") && answer.ends_with("hello"),
        "{answer}"
    );
    assert!(
        launcher
            .calls()
            .iter()
            .any(|c| c.path == "/api/v1/vm.restore"),
        "a cold start restores"
    );
    assert_eq!(fleet.status(&key).unwrap().instances, 1);

    let usage = fleet.take_usage();
    assert_eq!(usage.len(), 1);
    assert_eq!(usage[0].release_id, "5b7c1c0e-8f0e-4b8a-9f43-0c7b8f0d2a11");
    assert_eq!(usage[0].instances, 1);

    assert_eq!(fleet.delete(&key, Some(0)).unwrap(), ReleaseState::Draining);
    wait_for("gone", || {
        fleet.tick();
        fleet.status(&key).unwrap().state == ReleaseState::Gone
    });
    assert!(request("router-secret").starts_with("HTTP/1.1 503"));
    fleet.shutdown(Duration::from_secs(1));
    let _ = std::fs::remove_dir_all(&dir);
}

fn options(dir: &std::path::Path) -> Options {
    Options {
        site: "lhr-1".into(),
        data_dir: dir.join("data"),
        kernel: dir.join("vmlinux"),
        base_image: dir.join("base.erofs"),
        memory_restore: MemoryRestore::CopyOnWrite,
        idle: Duration::from_secs(300),
        cold_start_timeout: Duration::from_secs(15),
        boot_connect_timeout: Duration::from_secs(5),
        network: None,
        cgroup_root: None,
        default_drain: Duration::from_secs(1),
    }
}

#[test]
fn a_job_release_runs_once_per_id_and_one_at_a_time() {
    let dir = temp_dir("job");
    let image = dir.join("image.img");
    std::fs::write(&image, b"x").unwrap();

    // Every machine is a fresh boot with a guest of its own.
    let factory: GuestFactory = Arc::new(|_, _| {
        let guest = Guest::new(
            Box::new(NullPlatform),
            "/".into(),
            Arc::new(AtomicU32::new(0)),
        );
        Arc::new(move |stream, port| guest.handle(Box::new(stream), port))
    });
    let launcher = Arc::new(FakeLauncher::new().with_guest(factory));
    let vmm = Arc::new(CloudHypervisor::new(launcher.clone() as Arc<dyn Launcher>));
    let fetch_image = image.clone();
    let fleet = Fleet::new(
        options(&dir),
        vmm.clone(),
        Arc::new(NoRunner),
        Box::new(move |_| Ok(fetch_image.clone())),
    )
    .unwrap();

    let key = ReleaseKey::new("iw-shop-main-nightly", "r1").unwrap();
    let job = ReleaseSpec {
        start: Some("echo the default command".into()),
        health_check_path: String::new(),
        job: true,
        ..spec(8080)
    };
    fleet.put(key.clone(), job).unwrap();
    wait_for("ready", || {
        fleet.status(&key).unwrap().state == ReleaseState::Ready
    });
    let status = fleet.status(&key).unwrap();
    assert_eq!((status.snapshot_id, status.instances), (None, 0));
    assert!(launcher.calls().is_empty(), "a job boots nothing at deploy");
    assert!(matches!(fleet.acquire(&key), Err(AcquireError::NotReady)));

    let run = |id: &str, command: &str, timeout_seconds: u32| {
        fleet.run(
            &key,
            RunRequest {
                run_id: id.into(),
                command: Some(command.into()),
                timeout_seconds,
            },
        )
    };
    let finished = |id: &str| {
        wait_for(id, || {
            fleet.run_status(&key, id).unwrap().state != RunState::Running
        });
        fleet.run_status(&key, id).unwrap()
    };

    let (first, started) = run("m1", "echo hello from the job; sleep 1", 60).unwrap();
    assert!(started);
    assert_eq!(first.state, RunState::Running);
    // Another run of the service while the first goes is skipped.
    let (second, started) = run("m2", "echo never", 60).unwrap();
    assert!(started);
    assert_eq!(second.state, RunState::Skipped);
    // The same id again starts nothing.
    let (again, started) = run("m1", "echo never", 60).unwrap();
    assert!(!started);
    assert_eq!(again.run_id, "m1");

    let done = finished("m1");
    assert_eq!((done.state, done.exit_code), (RunState::Succeeded, Some(0)));
    assert!(done.finished_at.is_some());
    let lines = fleet.take_logs(1000);
    assert!(
        lines
            .iter()
            .all(|l| l.line.service_name.as_deref() == Some("web")),
        "every line names its service, which the Logs tab filters by"
    );
    let logs: Vec<String> = lines.into_iter().map(|l| l.line.message).collect();
    assert!(logs.iter().any(|l| l == "hello from the job"), "{logs:?}");
    assert!(!logs.iter().any(|l| l == "never"), "{logs:?}");

    run("m3", "exit 4", 60).unwrap();
    let failed = finished("m3");
    assert_eq!(
        (failed.state, failed.exit_code),
        (RunState::Failed, Some(4))
    );

    run("m4", "sleep 5", 1).unwrap();
    assert_eq!(finished("m4").state, RunState::TimedOut);

    // Each run was a machine, billed to the release like an instance.
    let usage = fleet.take_usage();
    assert_eq!(usage.len(), 1);
    assert_eq!(usage[0].release_id, "5b7c1c0e-8f0e-4b8a-9f43-0c7b8f0d2a11");

    assert_eq!(
        fleet.run_status(&key, "unknown").unwrap_err(),
        FleetError::NoSuchRun
    );
    assert!(matches!(
        run("bad id", "true", 60),
        Err(FleetError::BadRequest(_))
    ));
    assert!(matches!(
        run("m5", "true", 0),
        Err(FleetError::BadRequest(_))
    ));

    // Run ids survive a restart: a seen id is answered, never run again.
    fleet.shutdown(Duration::from_secs(1));
    let restarted = Fleet::new(
        options(&dir),
        vmm,
        Arc::new(NoRunner),
        Box::new(move |_| Ok(image.clone())),
    )
    .unwrap();
    restarted.resume();
    let (seen, started) = restarted
        .run(
            &key,
            RunRequest {
                run_id: "m3".into(),
                command: None,
                timeout_seconds: 60,
            },
        )
        .unwrap();
    assert!(!started);
    assert_eq!(seen.exit_code, Some(4));
    restarted.shutdown(Duration::from_secs(1));
    let _ = std::fs::remove_dir_all(&dir);
}

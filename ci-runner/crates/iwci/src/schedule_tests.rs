use super::*;
use iwci_spec::Context;
use iwci_vfs::SnapshotBuilder;
use std::sync::atomic::{AtomicUsize, Ordering};

#[path = "schedule_split_tests.rs"]
mod split_tests;

#[path = "schedule_inflight_tests.rs"]
mod inflight_tests;

#[path = "schedule_machines_tests.rs"]
mod machines_tests;

struct FakeWorkspaces {
    builds: AtomicUsize,
    /// Builds that installed dependencies, not just checked out.
    installs: AtomicUsize,
    fail: bool,
    /// What the commit's `src/a.ts` holds.
    source: &'static str,
}

impl Workspaces for FakeWorkspaces {
    fn build(&self, spec: &WorkspaceSpec) -> Result<BuiltWorkspace, String> {
        self.builds.fetch_add(1, Ordering::SeqCst);
        if !spec.deps.is_empty() {
            self.installs.fetch_add(1, Ordering::SeqCst);
        }
        if self.fail {
            return Err("lockfile missing".into());
        }
        let b = SnapshotBuilder::new();
        if let Some(c) = &spec.clone {
            b.write(format!("{}/src/a.ts", c.into), self.source.as_bytes())
                .unwrap();
            b.write(
                format!("{}/node_modules/dep/index.js", c.into),
                b"installed",
            )
            .unwrap();
        }
        Ok(BuiltWorkspace {
            snapshot: b.freeze(),
            env: vec![("FROM_WS".into(), "1".into())],
            warnings: vec![],
            installs: vec![],
            path: vec![],
        })
    }
}

struct FakeTools;
impl Tools for FakeTools {
    type Tool = String;
    fn resolve(&self, tool: &ToolRef) -> Result<Arc<String>, String> {
        match tool {
            ToolRef::Repo { name, .. } if name == "missing" => Err("no such tool".into()),
            t => Ok(Arc::new(t.to_string())),
        }
    }
    /// Every range resolves to version `1.0.0` of its name.
    fn pin(&self, tool: &ToolRef) -> Result<String, String> {
        self.resolve(tool)?;
        Ok(format!("{}@1.0.0", tool.name()))
    }
    /// `native` tools put their job in a sandbox that takes 256 MiB.
    fn sandbox_overhead(&self, tool: &ToolRef) -> Option<u64> {
        tool.name().starts_with("native").then_some(256 << 20)
    }
    /// `envcache` tools have one environment cache, of 64 bytes at most.
    fn env_caches(&self, tool: &String) -> Vec<crate::env_cache::EnvCacheDecl> {
        if !tool.contains(":envcache") {
            return Vec::new();
        }
        vec![crate::env_cache::EnvCacheDecl {
            name: "build".into(),
            path: "/root/.cache/build".into(),
            max_bytes: 64,
            environment: "fake@1.0.0".into(),
        }]
    }
}

/// Behaves by tool name: `fail` exits 1, `write` changes a file, `slow`
/// sleeps, `out` writes its args to `$IWCI_OUTPUT` one per line; every
/// tool records the env it saw.
struct FakeExecutor {
    seen_env: Mutex<HashMap<String, Vec<(String, String)>>>,
    seen_tools: Mutex<HashMap<String, Vec<String>>>,
    order: Mutex<Vec<String>>,
    running: AtomicUsize,
    most_at_once: AtomicUsize,
}

impl Executor<String> for FakeExecutor {
    fn execute(
        &self,
        tool: &String,
        path_tools: &[Arc<String>],
        services: &[ServiceRun<'_, String>],
        _action: &Action,
        inv: Invocation<'_>,
    ) -> Result<Execution, String> {
        self.order.lock().unwrap().push(inv.job.id.clone());
        // Each service under `<job>/<service>`, in both maps.
        for run in services {
            let key = format!("{}/{}", inv.job.id, run.service.name);
            self.seen_env
                .lock()
                .unwrap()
                .insert(key.clone(), run.env.clone());
            self.seen_tools
                .lock()
                .unwrap()
                .insert(key, vec![run.tool.to_string()]);
        }
        // What the runtime reports for a service that never became ready:
        // the job did not start. It prints the service's environment, as a
        // service's own log lines might.
        if let Some(run) = services.iter().find(|s| s.tool.contains(":unready@")) {
            let env: Vec<String> = run.env.iter().map(|(k, v)| format!("{k}={v}")).collect();
            return Ok(Execution {
                exit_code: 1,
                stderr: format!("[service {}] {}\n", run.service.name, env.join(" ")),
                service_failure: Some(format!(
                    "service `{}` was not ready after 1s: {}",
                    run.service.name,
                    env.join(" ")
                )),
                ..Default::default()
            });
        }
        self.seen_tools.lock().unwrap().insert(
            inv.job.id.clone(),
            path_tools.iter().map(|t| t.to_string()).collect(),
        );
        let now = self.running.fetch_add(1, Ordering::SeqCst) + 1;
        self.most_at_once.fetch_max(now, Ordering::SeqCst);
        struct Done<'a>(&'a AtomicUsize);
        impl Drop for Done<'_> {
            fn drop(&mut self) {
                self.0.fetch_sub(1, Ordering::SeqCst);
            }
        }
        let _done = Done(&self.running);
        self.seen_env
            .lock()
            .unwrap()
            .insert(inv.job.id.clone(), inv.env.clone());
        let mut exit_code = 0;
        // `-fail` makes any tool exit 1 after doing its work.
        if tool.contains(":fail@") || tool.contains("-fail@") {
            exit_code = 1;
        }
        if tool.contains(":write@") {
            inv.fs.write("/app/src/a.ts", b"formatted").unwrap();
        }
        // What `git status` does to the clone's `.git`: refreshes its index.
        if tool.contains(":git-index@") {
            inv.fs.write("/app/.git/index", b"refreshed").unwrap();
        }
        if tool.contains(":slow@") {
            std::thread::sleep(Duration::from_millis(50));
        }
        // Cancels its own run, as `POST /v1/runs/{id}/cancel` would while it
        // runs, then waits to be stopped as the runtime would stop it.
        if tool.contains(":cancel-run@") {
            let cancel = inv.cancel.as_ref().expect("a cancellable run");
            cancel.cancel();
            let until = Instant::now() + Duration::from_secs(5);
            while !cancel.is_cancelled() && Instant::now() < until {
                std::thread::sleep(Duration::from_millis(5));
            }
            return Ok(Execution {
                exit_code: iwci_runtime::TIMEOUT_EXIT_CODE,
                cancelled: true,
                ..Default::default()
            });
        }
        // What the runtime reports for a job it stopped as hung.
        if tool.contains(":hang@") || tool.contains(":hang-oom@") {
            return Ok(Execution {
                exit_code: iwci_runtime::TIMEOUT_EXIT_CODE,
                stalled_after: Some(300),
                out_of_memory: tool.contains("-oom@"),
                ..Default::default()
            });
        }
        if tool.contains(":bigwrite@") {
            // One byte more than the job's memory: refused, as a full disk
            // would refuse it, and the program then fails.
            let size = usize::try_from(inv.job.memory_bytes).unwrap() + 1;
            if inv.fs.write("/app/huge.bin", &vec![0u8; size]).is_err() {
                exit_code = 1;
            }
        }
        if tool.contains(":out@") {
            let path = inv
                .env
                .iter()
                .find(|(k, _)| k == "IWCI_OUTPUT")
                .map(|(_, v)| v.clone())
                .unwrap();
            if let Action::Args { args } = _action {
                inv.fs.write(&path, args.join("\n").as_bytes()).unwrap();
            }
        }
        let mut stdout = String::new();
        if tool.contains(":print@") {
            for (k, v) in &inv.env {
                stdout.push_str(&format!("{k}={v}\n"));
            }
        }
        if tool.contains(":art-write") {
            let name: String = inv
                .job
                .id
                .chars()
                .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
                .collect();
            inv.fs
                .write(format!("/app/dist/{name}.txt"), inv.job.id.as_bytes())
                .unwrap();
        }
        if tool.contains(":src-write@") {
            inv.fs.write("/app/src/new.ts", b"new").unwrap();
        }
        if tool.contains(":src-list@") {
            let mut names: Vec<String> = inv
                .fs
                .entries_under(&["/app/src"])
                .into_iter()
                .filter_map(|e| match e {
                    iwci_vfs::Entry::File { path, .. } => {
                        Some(path.file_name().unwrap().to_string_lossy().into_owned())
                    }
                    _ => None,
                })
                .collect();
            names.sort();
            stdout.push_str(&names.join(","));
        }
        if tool.contains(":art-big@") {
            inv.fs
                .write("/app/dist/big.bin", &vec![1u8; 20 << 20])
                .unwrap();
        }
        if tool.contains(":art-read@") {
            let mut names: Vec<String> = inv
                .fs
                .entries_under(&["/app/dist"])
                .into_iter()
                .filter_map(|e| match e {
                    iwci_vfs::Entry::File { path, .. } => {
                        Some(path.file_name().unwrap().to_string_lossy().into_owned())
                    }
                    _ => None,
                })
                .collect();
            names.sort();
            stdout.push_str(&names.join(","));
        }
        // `dl-write` leaves a text report and a binary blob, both holding
        // the job's `TOKEN`, and a file the checkout already had untouched.
        if tool.contains(":dl-write") {
            let token = inv
                .env
                .iter()
                .find(|(k, _)| k == "TOKEN")
                .map(|(_, v)| v.clone())
                .unwrap_or_default();
            inv.fs
                .write(
                    "/app/out/report.txt",
                    format!("ok\ntoken={token}\n").as_bytes(),
                )
                .unwrap();
            let mut blob = vec![0u8, 159, 146, 150];
            blob.extend_from_slice(token.as_bytes());
            inv.fs.write("/app/out/blob.bin", &blob).unwrap();
            inv.fs.write("/tmp/core.txt", b"core").unwrap();
        }
        // `envcache` prints what its environment cache holds (`name=content`),
        // then writes `$CACHE_FILE` (default `a`) there with
        // `$CACHE_CONTENT` (default `built`).
        if tool.contains(":envcache") {
            let var = |name: &str, default: &str| {
                inv.env
                    .iter()
                    .find(|(k, _)| k == name)
                    .map_or(default.to_string(), |(_, v)| v.clone())
            };
            let mut held: Vec<String> = inv
                .fs
                .entries_under(&["/root/.cache/build"])
                .into_iter()
                .filter_map(|e| match e {
                    iwci_vfs::Entry::File { path, data } => Some(format!(
                        "{}={}",
                        path.file_name().unwrap().to_string_lossy(),
                        String::from_utf8_lossy(&data)
                    )),
                    _ => None,
                })
                .collect();
            held.sort();
            stdout.push_str(&held.join(","));
            inv.fs
                .write(
                    format!("/root/.cache/build/{}", var("CACHE_FILE", "a")),
                    var("CACHE_CONTENT", "built").as_bytes(),
                )
                .unwrap();
        }
        // `lent` prints its environment and the lent files it finds, with
        // their modes, then writes a file of its own beside them.
        if tool.contains(":lent@") {
            for (k, v) in &inv.env {
                stdout.push_str(&format!("{k}={v}\n"));
            }
            let modes = inv.fs.modes();
            for path in [
                "/root/.kube/config",
                "/root/.ssh/id_deploy",
                "/root/.ssh/config",
            ] {
                match inv.fs.read(path) {
                    Ok(bytes) => stdout.push_str(&format!(
                        "{path} {:o}\n{}\n",
                        modes.get(std::path::Path::new(path)).unwrap_or(0),
                        String::from_utf8_lossy(&bytes)
                    )),
                    Err(_) => stdout.push_str(&format!("{path} absent\n")),
                }
            }
            stdout.push_str(&format!(
                "/root/.ssh dir {:o}\n",
                modes.get(std::path::Path::new("/root/.ssh")).unwrap_or(0)
            ));
            inv.fs
                .write("/root/.ssh/job-note", b"written by the job")
                .unwrap();
        }
        if tool.contains(":scratch-write@") {
            inv.scratch
                .write("/shared.txt", inv.job.id.as_bytes())
                .unwrap();
        }
        if tool.contains(":scratch-read@") {
            match inv.scratch.read("/shared.txt") {
                Ok(bytes) => stdout.push_str(&String::from_utf8_lossy(&bytes)),
                Err(_) => exit_code = 1,
            }
        }
        // `peak` held 5 MiB of program memory and wrote a 2 MiB file.
        let mut peak_memory_bytes = 0;
        if tool.contains(":peak@") {
            inv.fs.write("/tmp/two.bin", &vec![0u8; 2 << 20]).unwrap();
            inv.fs.remove_file("/tmp/two.bin").unwrap();
            peak_memory_bytes = 5 << 20;
        }
        // `-oom` (outside `hang`) makes a tool end as the runtime ends one it
        // stopped for running out of memory, after doing its work.
        let out_of_memory = tool.contains("-oom@");
        if out_of_memory {
            exit_code = iwci_runtime::TIMEOUT_EXIT_CODE;
        }
        Ok(Execution {
            exit_code,
            stdout,
            out_of_memory,
            peak_memory_bytes,
            // Of its 5 MiB, 3 were room a heap had reserved and not used.
            held_memory_bytes: peak_memory_bytes.saturating_sub(3 << 20),
            ..Default::default()
        })
    }
}

struct FakeCommitter(Mutex<Vec<(String, usize, String)>>);
impl Committer for FakeCommitter {
    fn commit(&self, root: &str, changes: &[Change], message: &str) -> Result<String, String> {
        self.0
            .lock()
            .unwrap()
            .push((root.into(), changes.len(), message.into()));
        Ok("c0ffee".into())
    }
}

fn plan(yaml: &str) -> Plan {
    iwci_spec::parse(yaml, &Context::default()).unwrap()
}

fn ran(exec: &FakeExecutor) -> Vec<String> {
    exec.order.lock().unwrap().clone()
}

fn run_plan(
    plan: &Plan,
    changed: Option<Vec<String>>,
    fail_ws: bool,
) -> (RunReport, FakeExecutor, FakeCommitter, usize) {
    run_limited(plan, changed, fail_ws, None)
}

fn run_limited(
    plan: &Plan,
    changed: Option<Vec<String>>,
    fail_ws: bool,
    memory: Option<Arc<MemoryBudget>>,
) -> (RunReport, FakeExecutor, FakeCommitter, usize) {
    run_with(plan, changed, fail_ws, memory, None)
}

fn run_with(
    plan: &Plan,
    changed: Option<Vec<String>>,
    fail_ws: bool,
    memory: Option<Arc<MemoryBudget>>,
    caches: Option<Arc<dyn Caches>>,
) -> (RunReport, FakeExecutor, FakeCommitter, usize) {
    run_full(plan, changed, fail_ws, memory, caches, BTreeMap::new())
}

fn run_full(
    plan: &Plan,
    changed: Option<Vec<String>>,
    fail_ws: bool,
    memory: Option<Arc<MemoryBudget>>,
    caches: Option<Arc<dyn Caches>>,
    secrets: BTreeMap<String, String>,
) -> (RunReport, FakeExecutor, FakeCommitter, usize) {
    run_spilling(plan, changed, fail_ws, memory, caches, secrets, None)
}

fn run_spilling(
    plan: &Plan,
    changed: Option<Vec<String>>,
    fail_ws: bool,
    memory: Option<Arc<MemoryBudget>>,
    caches: Option<Arc<dyn Caches>>,
    secrets: BTreeMap<String, String>,
    spill: Option<Spill>,
) -> (RunReport, FakeExecutor, FakeCommitter, usize) {
    let ws = FakeWorkspaces {
        builds: AtomicUsize::new(0),
        installs: AtomicUsize::new(0),
        fail: fail_ws,
        source: "a",
    };
    let exec = FakeExecutor {
        seen_env: Mutex::default(),
        seen_tools: Mutex::default(),
        order: Mutex::default(),
        running: AtomicUsize::new(0),
        most_at_once: AtomicUsize::new(0),
    };
    let commits = FakeCommitter(Mutex::default());
    let options = Options {
        parallelism: 4,
        changed_paths: changed,
        base_env: vec![
            ("IWCI".into(), "1".into()),
            ("FROM_WS".into(), "base".into()),
        ],
        memory,
        caches,
        logs: None,
        slots: None,
        secrets,
        skip_task_cache: false,
        durations: None,
        split: None,
        helping: None,
        inflight: None,
        machines: None,
        spill,
        remote_cache: None,
        downloads: None,
        cancel: None,
        access: Default::default(),
    };
    let report = run(plan, &ws, &FakeTools, &exec, &commits, &options);
    let builds = ws.builds.load(Ordering::SeqCst);
    (report, exec, commits, builds)
}

fn status<'a>(report: &'a RunReport, id: &str) -> &'a Status {
    &report.jobs.iter().find(|j| j.id == id).unwrap().status
}

#[test]
fn needs_order_jobs_and_failures_skip_the_chain_below() {
    let p = plan(
        "name: x\njobs:\n  a:\n    using: builtin:slow@1\n  b:\n    using: builtin:fail@1\n    needs: [a]\n  c:\n    using: builtin:ok@1\n    needs: [b]\n  d:\n    using: builtin:ok@1\n    needs: [a]\n",
    );
    let (report, exec, _, _) = run_plan(&p, None, false);
    assert_eq!(status(&report, "a"), &Status::Passed);
    assert!(matches!(status(&report, "b"), Status::Failed { reason } if reason == "exited with 1"));
    assert!(
        matches!(status(&report, "c"), Status::Skipped { reason } if reason.contains("`b` did not pass"))
    );
    assert_eq!(status(&report, "d"), &Status::Passed);
    assert!(!report.passed());
    let order = exec.order.lock().unwrap().clone();
    assert!(order.iter().position(|j| j == "a") < order.iter().position(|j| j == "b"));
    assert!(!order.contains(&"c".to_string()));
}

#[test]
fn a_stalled_job_fails_naming_the_stall_and_blocks_its_dependents() {
    let p = plan(
        "name: x\njobs:\n  hang:\n    using: builtin:hang@1\n    timeout: 20m\n  after:\n    using: builtin:ok@1\n    needs: [hang]\n",
    );
    let (report, _, _, _) = run_plan(&p, None, false);
    let Status::Failed { reason } = status(&report, "hang") else {
        panic!("{:?}", status(&report, "hang"));
    };
    assert_eq!(
        reason,
        "stalled: no output and no CPU use for 5 minutes, so it was stopped before its 1200s timeout"
    );
    assert!(matches!(status(&report, "after"), Status::Skipped { .. }));
}

#[test]
fn a_report_says_the_most_memory_a_job_held() {
    let p = plan(
        "name: x\njobs:\n  big:\n    using: builtin:peak@1\n    memory: 1GiB\n  small:\n    using: builtin:ok@1\n",
    );
    let (report, _, _, _) = run_plan(&p, None, false);
    assert!(report.passed(), "{:#?}", report.jobs);
    let job = |id: &str| report.jobs.iter().find(|j| j.id == id).unwrap();
    // Its programs' 5 MiB and the 2 MiB file it had written, though the
    // file was gone by the end; what it reserved is beside it.
    let peak = job("big").peak_memory_mib;
    assert!((7..=8).contains(&peak), "{peak}");
    assert_eq!(job("big").memory_mib, 1024);
    let json = serde_json::to_value(job("big")).unwrap();
    assert_eq!(json["peak_memory_mib"], peak);
    // What it held of the runner's memory is less: the same file, and
    // only the part of its programs' memory that was in use.
    let held = job("big").held_memory_mib;
    assert!((4..=5).contains(&held), "{held}");
    assert_eq!(json["held_memory_mib"], held);
    let small = serde_json::to_value(job("small")).unwrap();
    assert!(small.get("held_memory_mib").is_none(), "{small}");
    // A job that held nothing to speak of leaves the field out.
    assert!(job("small").peak_memory_mib <= 1);
}

#[test]
fn a_job_that_hangs_after_running_out_of_memory_says_both() {
    let p = plan(
        "name: x\njobs:\n  hang:\n    using: builtin:hang-oom@1\n    memory: 1GiB\n    timeout: 20m\n",
    );
    let (report, _, _, _) = run_plan(&p, None, false);
    let Status::Failed { reason } = status(&report, "hang") else {
        panic!("{:?}", status(&report, "hang"));
    };
    assert_eq!(
        reason,
        "stalled: no output and no CPU use for 5 minutes, so it was stopped before its 1200s timeout, after it ran out of its 1024 MiB of memory"
    );
}

#[test]
fn paths_filters_skip_jobs_without_building_their_workspace_or_blocking_dependents() {
    let p = plan(
        "name: x\njobs:\n  docs:\n    using: builtin:ok@1\n    deps: [pnpm]\n    paths: [\"docs/**\"]\n  after:\n    using: builtin:ok@1\n    needs: [docs]\n",
    );
    let (report, _, _, builds) = run_plan(&p, Some(vec!["app/x.ts".into()]), false);
    assert!(matches!(status(&report, "docs"), Status::Skipped { .. }));
    assert_eq!(status(&report, "after"), &Status::Passed);
    assert_eq!(builds, 1, "only the workspace `after` uses was built");
    assert!(report.passed());
}

#[test]
fn each_workspace_builds_once_for_any_number_of_jobs() {
    let p = plan("name: x\njobs:\n  t:\n    using: builtin:ok@1\n    matrix: [a, b, c, d, e]\n");
    let (report, _, _, builds) = run_plan(&p, None, false);
    assert_eq!(builds, 1);
    assert_eq!(report.jobs.len(), 5);
    assert!(report.passed());
}

#[test]
fn change_policies() {
    let p = plan(
        "name: x\njobs:\n  ignore:\n    using: builtin:write@1\n  fail:\n    using: builtin:write@1\n    changes: fail\n  commit:\n    using: builtin:write@1\n    changes: { commit: \"style: format\" }\n  clean:\n    using: builtin:ok@1\n    changes: fail\n",
    );
    let (report, _, commits, _) = run_plan(&p, None, false);
    assert_eq!(status(&report, "ignore"), &Status::Passed);
    assert!(
        matches!(status(&report, "fail"), Status::Failed { reason } if reason.contains("changed 1 file"))
    );
    assert_eq!(status(&report, "commit"), &Status::Passed);
    assert_eq!(status(&report, "clean"), &Status::Passed);
    let commit = report.jobs.iter().find(|j| j.id == "commit").unwrap();
    assert_eq!(commit.commit.as_deref(), Some("c0ffee"));
    assert_eq!(commit.changes[0].path, "/app/src/a.ts");
    assert_eq!(
        commits.0.lock().unwrap().clone(),
        vec![("/app".to_string(), 1, "style: format".to_string())]
    );
}

#[test]
fn what_git_writes_in_the_clones_git_dir_is_no_change() {
    let p = plan("name: x\njobs:\n  status:\n    using: builtin:git-index@1\n    changes: fail\n");
    let (report, _, _, _) = run_plan(&p, None, false);
    assert_eq!(status(&report, "status"), &Status::Passed);
}

#[test]
fn hash_files_never_reads_the_clones_git_dir() {
    let with = SnapshotBuilder::new();
    let without = SnapshotBuilder::new();
    for b in [&with, &without] {
        b.write("/app/src/a.ts", b"a").unwrap();
    }
    with.write("/app/.git/HEAD", b"c0ffee\n").unwrap();
    let globs = ["**".to_string()];
    assert_eq!(
        hash_files(&with.freeze(), Some("/app"), &globs),
        hash_files(&without.freeze(), Some("/app"), &globs)
    );
}

#[test]
fn env_layers_job_over_workspace_over_runner() {
    let p = plan("name: x\njobs:\n  t:\n    using: builtin:ok@1\n    env: { FROM_JOB: yes }\n");
    let (_, exec, _, _) = run_plan(&p, None, false);
    let env = exec.seen_env.lock().unwrap()["t"].clone();
    let get = |k: &str| env.iter().find(|(key, _)| key == k).map(|(_, v)| v.clone());
    assert_eq!(get("IWCI").as_deref(), Some("1"));
    assert_eq!(
        get("FROM_WS").as_deref(),
        Some("1"),
        "workspace env overrides the runner's"
    );
    assert_eq!(get("FROM_JOB").as_deref(), Some("yes"));
    assert_eq!(get("IWCI_JOB").as_deref(), Some("t"));
}

#[test]
fn workspace_and_tool_errors_are_reported_per_job() {
    let p = plan("name: x\njobs:\n  a:\n    using: builtin:ok@1\n");
    let (report, _, _, _) = run_plan(&p, None, true);
    assert!(
        matches!(status(&report, "a"), Status::Error { message } if message.contains("lockfile missing"))
    );

    let p = plan(
        "name: x\njobs:\n  a:\n    using: repo:missing@1\n  b:\n    using: builtin:ok@1\n    needs: [a]\n",
    );
    let (report, _, _, _) = run_plan(&p, None, false);
    assert!(
        matches!(status(&report, "a"), Status::Error { message } if message.contains("no such tool"))
    );
    assert!(matches!(status(&report, "b"), Status::Skipped { .. }));
}

#[test]
fn a_job_sets_the_matrix_of_another() {
    let p = plan(
        r#"
name: x
jobs:
  detect:
    using: builtin:out@1
    outputs: [packages, run-docs]
    args: ['packages=["web","mobile"]', "run-docs=false"]
  check:
    needs: [detect]
    matrix: ${{ needs.detect.outputs.packages }}
    using: builtin:ok@1
    args: ["${{ matrix }}"]
  docs:
    needs: [detect]
    if: needs.detect.outputs.run-docs == 'true'
    using: builtin:ok@1
  after-docs:
    needs: [docs]
    using: builtin:ok@1
"#,
    );
    let (report, exec, _, _) = run_plan(&p, None, false);
    let ids: Vec<&str> = report.jobs.iter().map(|j| j.id.as_str()).collect();
    assert_eq!(
        ids,
        [
            "detect",
            "check[web]",
            "check[mobile]",
            "docs",
            "after-docs"
        ]
    );
    let detect = report.jobs.iter().find(|j| j.id == "detect").unwrap();
    assert_eq!(detect.outputs["packages"], r#"["web","mobile"]"#);
    assert_eq!(status(&report, "check[mobile]"), &Status::Passed);
    assert!(
        matches!(status(&report, "docs"), Status::Skipped { reason } if reason.contains("`if:` is false"))
    );
    assert_eq!(
        status(&report, "after-docs"),
        &Status::Passed,
        "a false `if:` does not block dependents"
    );
    assert!(report.passed());
    assert!(!ran(&exec).contains(&"docs".to_string()));
}

#[test]
fn an_empty_dynamic_matrix_runs_nothing_and_blocks_nothing() {
    let p = plan(
        "name: x\njobs:\n  d:\n    using: builtin:out@1\n    outputs: [list]\n    args: ['list=[]']\n  m:\n    needs: [d]\n    matrix: ${{ needs.d.outputs.list }}\n    using: builtin:ok@1\n  z:\n    needs: [m]\n    using: builtin:ok@1\n",
    );
    let (report, _, _, _) = run_plan(&p, None, false);
    assert!(
        matches!(status(&report, "m"), Status::Skipped { reason } if reason.contains("matrix is empty"))
    );
    assert_eq!(status(&report, "z"), &Status::Passed);
}

#[test]
fn a_bad_matrix_output_is_an_error_for_that_job() {
    let p = plan(
        "name: x\njobs:\n  d:\n    using: builtin:out@1\n    outputs: [list]\n    args: ['list=web']\n  m:\n    needs: [d]\n    matrix: ${{ needs.d.outputs.list }}\n    using: builtin:ok@1\n",
    );
    let (report, _, _, _) = run_plan(&p, None, false);
    assert!(
        matches!(status(&report, "m"), Status::Error { message } if message.contains("JSON list"))
    );
}

#[test]
fn status_functions_run_cleanup_after_a_failure() {
    let p = plan(
        "name: x\njobs:\n  a:\n    using: builtin:fail@1\n  cleanup:\n    needs: [a]\n    if: always()\n    using: builtin:ok@1\n  on-fail:\n    needs: [a]\n    if: failure() && needs.a.result == 'failure'\n    using: builtin:ok@1\n  normal:\n    needs: [a]\n    if: needs.a.result == 'failure'\n    using: builtin:ok@1\n",
    );
    let (report, _, _, _) = run_plan(&p, None, false);
    assert_eq!(status(&report, "cleanup"), &Status::Passed);
    assert_eq!(status(&report, "on-fail"), &Status::Passed);
    assert!(
        matches!(status(&report, "normal"), Status::Skipped { reason } if reason.contains("did not pass")),
        "without a status function an `if:` still needs success()"
    );
}

#[test]
fn undeclared_or_malformed_outputs_fail_the_job() {
    let p =
        plan("name: x\njobs:\n  d:\n    using: builtin:out@1\n    outputs: [a]\n    args: [b=1]\n");
    let (report, _, _, _) = run_plan(&p, None, false);
    assert!(
        matches!(status(&report, "d"), Status::Failed { reason } if reason.contains("`b` is not in the job's `outputs:`"))
    );
}

#[test]
fn outputs_parse_like_github_actions() {
    let declared = vec!["a".to_string(), "body".to_string()];
    let parsed =
        parse_outputs(b"a=1=2\nbody<<EOF\nline one\nline two\nEOF\n\n", &declared).unwrap();
    assert_eq!(parsed["a"], "1=2");
    assert_eq!(parsed["body"], "line one\nline two");
    assert!(
        parse_outputs(b"body<<EOF\nnever closed\n", &declared)
            .unwrap_err()
            .contains("never closed")
    );
    assert!(
        parse_outputs(b"just text\n", &declared)
            .unwrap_err()
            .contains("neither")
    );
    assert!(
        parse_outputs(&vec![b'a'; MAX_OUTPUT_BYTES + 1], &declared)
            .unwrap_err()
            .contains("limit")
    );
}

#[test]
fn skipped_jobs_never_build_their_workspace() {
    let p = plan(
        "name: x\njobs:\n  a:\n    using: builtin:ok@1\n    clone: false\n    if: false\n  b:\n    using: builtin:ok@1\n    deps: [pnpm]\n    if: \"commit.branch == 'nope'\"\n",
    );
    let (report, _, _, builds) = run_plan(&p, None, false);
    assert!(report.passed());
    assert_eq!(builds, 0);
}

#[test]
fn jobs_that_do_not_fit_the_runners_memory_together_run_one_after_another() {
    let p = plan(
        "name: x\njobs:\n  t:\n    using: builtin:slow@1\n    matrix: [a, b, c]\n    memory: 1GiB\n",
    );
    let budget = Arc::new(MemoryBudget::new(3 << 29)); // 1.5 GiB
    let (report, exec, _, _) = run_limited(&p, None, false, Some(budget.clone()));
    assert!(report.passed());
    assert_eq!(exec.most_at_once.load(Ordering::SeqCst), 1);
    assert_eq!(budget.used(), 0, "every reservation is given back");
    // The ones that waited for the first one's memory say for how long.
    let waited = report.jobs.iter().filter(|j| j.queued_ms > 0).count();
    assert!(
        waited >= 2,
        "{:?}",
        report.jobs.iter().map(|j| j.queued_ms).collect::<Vec<_>>()
    );

    // With room for all three, they run together.
    let budget = Arc::new(MemoryBudget::new(4 << 30));
    let (_, exec, _, _) = run_limited(&p, None, false, Some(budget));
    assert!(exec.most_at_once.load(Ordering::SeqCst) > 1);
}

#[test]
fn a_job_bigger_than_the_whole_budget_is_an_error_not_a_hang() {
    let p = plan(
        "name: x\njobs:\n  big:\n    using: builtin:ok@1\n    memory: 4GiB\n  after:\n    needs: [big]\n    using: builtin:ok@1\n    memory: 64MiB\n",
    );
    let (report, _, _, _) =
        run_limited(&p, None, false, Some(Arc::new(MemoryBudget::new(1 << 30))));
    assert!(
        matches!(status(&report, "big"), Status::Error { message } if message.contains("4096 MiB") && message.contains("1024 MiB"))
    );
    assert!(matches!(status(&report, "after"), Status::Skipped { .. }));

    // The same while another run holds memory: it can never fit, so it is
    // turned away at once rather than waiting for memory to come back.
    let budget = Arc::new(MemoryBudget::new(1 << 30));
    assert!(budget.try_take(1 << 29));
    let (report, exec, _, _) = run_limited(&p, None, false, Some(budget.clone()));
    assert!(ran(&exec).is_empty());
    assert!(
        matches!(status(&report, "big"), Status::Error { message } if message.contains("more than the runner's whole limit"))
    );
    assert_eq!(budget.used(), 1 << 29);
}

/// A job with a native tool reserves its sandbox's memory on top of its
/// own `memory:`, so two that fit by `memory:` alone run one after the
/// other, and one whose sandbox does not fit the runner is an error.
#[test]
fn a_job_with_a_native_tool_reserves_its_sandbox_too() {
    let p = plan(
        "name: x\njobs:\n  t:\n    using: env:slow@1\n    tools: [builtin:native-bun@1]\n    run: echo hi\n    matrix: [a, b]\n    memory: 600MiB\n",
    );
    let budget = Arc::new(MemoryBudget::new(3 << 29)); // 1.5 GiB
    let (report, exec, _, _) = run_limited(&p, None, false, Some(budget.clone()));
    assert!(report.passed(), "{report:?}");
    assert_eq!(exec.most_at_once.load(Ordering::SeqCst), 1);
    assert_eq!(budget.used(), 0, "every reservation is given back");
    // Without the native tool, both fit at once.
    let plain = plan(
        "name: x\njobs:\n  t:\n    using: env:slow@1\n    run: echo hi\n    matrix: [a, b]\n    memory: 600MiB\n",
    );
    let (_, exec, _, _) = run_limited(
        &plain,
        None,
        false,
        Some(Arc::new(MemoryBudget::new(3 << 29))),
    );
    assert_eq!(exec.most_at_once.load(Ordering::SeqCst), 2);

    let big = plan(
        "name: x\njobs:\n  t:\n    using: env:slow@1\n    tools: [builtin:native-bun@1]\n    run: echo hi\n    memory: 900MiB\n",
    );
    let (report, _, _, _) = run_limited(
        &big,
        None,
        false,
        Some(Arc::new(MemoryBudget::new(1 << 30))),
    );
    assert!(
        matches!(status(&report, "t"), Status::Error { message } if message.contains("1156 MiB")),
        "{report:?}"
    );
}

/// A gate jobs wait at until it is opened.
#[derive(Default)]
struct Gate {
    open: Mutex<bool>,
    opened: Condvar,
}

impl Gate {
    fn open(&self) {
        *self.open.lock().unwrap() = true;
        self.opened.notify_all();
    }

    fn wait(&self) {
        let mut open = self.open.lock().unwrap();
        while !*open {
            open = self.opened.wait(open).unwrap();
        }
    }
}

/// Runs every `builtin:gate@1` job only once [`Gated::open`] is called,
/// and every `builtin:latch@1` job only once [`Gated::let_through`] is.
/// The latch orders what a test sets up: a job that needs a `latch` job
/// becomes ready only when the test says, not when the threads happen to
/// get there.
struct Gated {
    inner: FakeExecutor,
    gate: Gate,
    latch: Gate,
}

impl Gated {
    fn new() -> Self {
        Self {
            inner: FakeExecutor {
                seen_env: Mutex::default(),
                seen_tools: Mutex::default(),
                order: Mutex::default(),
                running: AtomicUsize::new(0),
                most_at_once: AtomicUsize::new(0),
            },
            gate: Gate::default(),
            latch: Gate::default(),
        }
    }

    /// Opens the gate, and the latch with it, so that nothing is left
    /// waiting.
    fn open(&self) {
        self.latch.open();
        self.gate.open();
    }

    fn let_through(&self) {
        self.latch.open();
    }

    fn ran(&self) -> Vec<String> {
        ran(&self.inner)
    }
}

impl Executor<String> for Gated {
    fn execute(
        &self,
        tool: &String,
        path_tools: &[Arc<String>],
        services: &[ServiceRun<'_, String>],
        action: &Action,
        inv: Invocation<'_>,
    ) -> Result<Execution, String> {
        // `gate` waits for the gate; `gate-600` comes to hold 600 MiB
        // first, and says so as the runtime would.
        if let Some(rest) = tool.split_once(":gate").map(|(_, rest)| rest) {
            let held = rest
                .strip_prefix('-')
                .and_then(|r| r.split('@').next())
                .and_then(|mib| mib.parse::<u64>().ok())
                .map_or(0, |mib| mib << 20);
            // Recorded as started before it waits.
            self.inner.order.lock().unwrap().push(inv.job.id.clone());
            if let (Some(watch), true) = (&inv.memory_watch, held != 0) {
                watch(held);
            }
            self.gate.wait();
            return Ok(Execution {
                peak_memory_bytes: held,
                held_memory_bytes: held,
                ..Default::default()
            });
        }
        if tool.contains(":latch@") {
            self.inner.order.lock().unwrap().push(inv.job.id.clone());
            self.latch.wait();
            return Ok(Execution::default());
        }
        self.inner.execute(tool, path_tools, services, action, inv)
    }
}

/// One run of `plan` against `budget`, which other runs may share.
fn run_sharing(plan: &Plan, exec: &Gated, budget: &Arc<MemoryBudget>) -> RunReport {
    run_sharing_with(plan, exec, budget, None)
}

/// [`run_sharing`], with how long each job took last time.
fn run_sharing_with(
    plan: &Plan,
    exec: &Gated,
    budget: &Arc<MemoryBudget>,
    durations: Option<Arc<MemoryDurations>>,
) -> RunReport {
    let ws = FakeWorkspaces {
        builds: AtomicUsize::new(0),
        installs: AtomicUsize::new(0),
        fail: false,
        source: "a",
    };
    let options = Options {
        parallelism: 4,
        changed_paths: None,
        base_env: Vec::new(),
        memory: Some(budget.clone()),
        caches: None,
        logs: None,
        slots: None,
        secrets: BTreeMap::new(),
        skip_task_cache: false,
        durations: durations.map(|d| d as Arc<dyn Durations>),
        split: None,
        helping: None,
        inflight: None,
        machines: None,
        spill: None,
        remote_cache: None,
        downloads: None,
        cancel: None,
        access: Default::default(),
    };
    run(
        plan,
        &ws,
        &FakeTools,
        exec,
        &FakeCommitter(Mutex::default()),
        &options,
    )
}

/// Runs `0` when a test fails, so threads it left waiting on a gate or on
/// memory finish and the test reports its failure instead of hanging.
struct OnPanic<F: FnMut()>(F);

impl<F: FnMut()> Drop for OnPanic<F> {
    fn drop(&mut self) {
        if std::thread::panicking() {
            (self.0)();
        }
    }
}

/// Waits up to ten seconds for `done`.
fn eventually(what: &str, done: impl Fn() -> bool) {
    let until = Instant::now() + Duration::from_secs(10);
    while !done() {
        assert!(Instant::now() < until, "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(5));
    }
}

#[test]
fn a_run_waits_for_memory_another_run_holds() {
    // #975: the first run holds the whole budget; the second has nothing
    // of its own running and jobs that only fit once the first is done.
    let budget = Arc::new(MemoryBudget::new(1 << 30));
    let first = plan("name: first\njobs:\n  hog:\n    using: builtin:gate@1\n    memory: 1GiB\n");
    let second = plan(
        "name: second\njobs:\n  a:\n    using: builtin:ok@1\n    memory: 512MiB\n  b:\n    using: builtin:ok@1\n    memory: 512MiB\n    needs: [a]\n",
    );
    let first_exec = Gated::new();
    let second_exec = Gated::new();
    std::thread::scope(|scope| {
        let _unstick = OnPanic(|| {
            first_exec.open();
            budget.give(1 << 30);
        });
        let first_run = scope.spawn(|| run_sharing(&first, &first_exec, &budget));
        eventually("`hog` to start", || first_exec.ran() == ["hog"]);
        assert_eq!(budget.used(), 1 << 30);
        let second_run = scope.spawn(|| run_sharing(&second, &second_exec, &budget));
        // It waits rather than giving up on its jobs.
        std::thread::sleep(Duration::from_millis(200));
        assert!(!second_run.is_finished(), "the second run gave up");
        assert!(second_exec.ran().is_empty());

        // The first run finishing gives the memory back, which wakes the
        // second, though nothing of its own changed.
        first_exec.open();
        assert!(first_run.join().unwrap().passed());
        let report = second_run.join().unwrap();
        assert!(report.passed(), "{:#?}", report.jobs);
        assert_eq!(report.jobs.len(), 2);
        assert_eq!(status(&report, "a"), &Status::Passed);
        assert_eq!(status(&report, "b"), &Status::Passed);
        assert_eq!(second_exec.ran(), ["a", "b"]);
    });
    assert_eq!(budget.used(), 0, "every reservation is given back");
}

#[test]
fn queued_jobs_count_as_waiting_memory_until_they_start() {
    // #1089: `/v1/capacity`'s `memory_waiting` is what a runner has
    // admitted beyond what it holds, so the proxy can tell a runner whose
    // budget is spoken for from one with room.
    let budget = Arc::new(MemoryBudget::new(1 << 30));
    let first = plan("name: first\njobs:\n  hog:\n    using: builtin:gate@1\n    memory: 1GiB\n");
    let second = plan(
        "name: second\njobs:\n  a:\n    using: builtin:ok@1\n    memory: 512MiB\n  b:\n    using: builtin:ok@1\n    memory: 256MiB\n  c:\n    using: builtin:ok@1\n    memory: 128MiB\n    needs: [a]\n",
    );
    let first_exec = Gated::new();
    let second_exec = Gated::new();
    std::thread::scope(|scope| {
        let _unstick = OnPanic(|| {
            first_exec.open();
            budget.give(1 << 30);
        });
        let first_run = scope.spawn(|| run_sharing(&first, &first_exec, &budget));
        eventually("`hog` to start", || first_exec.ran() == ["hog"]);
        // Started: held, not waiting.
        assert_eq!(budget.waiting(), 0);
        let second_run = scope.spawn(|| run_sharing(&second, &second_exec, &budget));
        // `a` and `b` are ready and wait for memory; `c` is not ready yet,
        // so it asks for nothing until `a` is done.
        eventually("`a` and `b` to wait", || budget.waiting() == 768 << 20);
        first_exec.open();
        assert!(first_run.join().unwrap().passed());
        assert!(second_run.join().unwrap().passed());
    });
    assert_eq!(budget.waiting(), 0, "nothing is left waiting");
    assert_eq!(budget.used(), 0);
}

#[test]
fn a_cancelled_run_leaves_nothing_waiting() {
    let budget = Arc::new(MemoryBudget::new(1 << 30));
    assert!(budget.try_take(1 << 30)); // another run's
    let p = plan(
        "name: x\njobs:\n  a:\n    using: builtin:ok@1\n    memory: 512MiB\n  b:\n    using: builtin:ok@1\n    memory: 512MiB\n",
    );
    let cancel = iwci_runtime::Cancel::new();
    let ws = FakeWorkspaces {
        builds: AtomicUsize::new(0),
        installs: AtomicUsize::new(0),
        fail: false,
        source: "a",
    };
    let exec = Gated::new();
    std::thread::scope(|scope| {
        let _unstick = OnPanic(|| budget.give(1 << 30));
        let run = scope.spawn(|| {
            let options = Options {
                parallelism: 4,
                changed_paths: None,
                base_env: Vec::new(),
                memory: Some(budget.clone()),
                caches: None,
                logs: None,
                slots: None,
                secrets: BTreeMap::new(),
                skip_task_cache: false,
                durations: None,
                split: None,
                helping: None,
                inflight: None,
                machines: None,
                spill: None,
                remote_cache: None,
                downloads: None,
                cancel: Some(cancel.clone()),
                access: Default::default(),
            };
            run(
                &p,
                &ws,
                &FakeTools,
                &exec,
                &FakeCommitter(Mutex::default()),
                &options,
            )
        });
        eventually("`a` and `b` to wait", || budget.waiting() == 1 << 30);
        cancel.cancel();
        run.join().unwrap();
    });
    assert!(exec.ran().is_empty());
    assert_eq!(budget.waiting(), 0);
    assert_eq!(budget.used(), 1 << 30, "only the other run's is held");
}

#[test]
fn memory_another_run_gives_back_is_taken_while_the_run_is_busy() {
    // Memory given back while the run waits on work of its own (here a
    // small job that fits beside another run's) is used at once, not when
    // that job finishes.
    let budget = Arc::new(MemoryBudget::new((1 << 30) + (16 << 20)));
    assert!(budget.try_take(1 << 30)); // another run's
    let p = plan(
        "name: x\njobs:\n  long:\n    using: builtin:gate@1\n    memory: 16MiB\n  big:\n    using: builtin:ok@1\n    memory: 1GiB\n",
    );
    let exec = Gated::new();
    std::thread::scope(|scope| {
        let _unstick = OnPanic(|| {
            exec.open();
            budget.give(1 << 30);
        });
        let run = scope.spawn(|| run_sharing(&p, &exec, &budget));
        eventually("`long` to start", || exec.ran() == ["long"]);
        budget.give(1 << 30);
        eventually("`big` to run while `long` still runs", || {
            exec.ran() == ["long", "big"]
        });
        exec.open();
        let report = run.join().unwrap();
        assert!(report.passed(), "{:#?}", report.jobs);
    });
    assert_eq!(budget.used(), 0);
}

#[test]
fn a_needs_cycle_is_still_reported_once_nothing_else_can_run() {
    // Validation rules a cycle out, so make one by hand. `c` waits for
    // memory another run holds; the cycle is reported once `c` has run,
    // and not before, since until then something was still queued.
    let mut p = plan(
        "name: x\njobs:\n  c:\n    using: builtin:ok@1\n    memory: 512MiB\n  x:\n    using: builtin:ok@1\n  y:\n    using: builtin:ok@1\n",
    );
    for job in &mut p.jobs {
        match job.key.as_str() {
            "x" => job.needs = vec!["y".into()],
            "y" => job.needs = vec!["x".into()],
            _ => {}
        }
    }
    let budget = Arc::new(MemoryBudget::new(1 << 30));
    assert!(budget.try_take(1 << 30));
    let exec = Gated::new();
    std::thread::scope(|scope| {
        let _unstick = OnPanic(|| {
            exec.open();
            budget.give(1 << 30);
        });
        let run = scope.spawn(|| run_sharing(&p, &exec, &budget));
        std::thread::sleep(Duration::from_millis(200));
        assert!(!run.is_finished(), "`c` was given up on");
        budget.give(1 << 30);
        let report = run.join().unwrap();
        assert_eq!(exec.ran(), ["c"]);
        assert_eq!(report.jobs.len(), 3);
        assert_eq!(status(&report, "c"), &Status::Passed);
        for key in ["x", "y"] {
            assert!(
                matches!(status(&report, key), Status::Error { message } if message.contains("can never be satisfied")),
                "{key}: {:?}",
                status(&report, key)
            );
        }
    });

    // And without a budget, as soon as `c` is done.
    let (report, exec, _, _) = run_plan(&p, None, false);
    assert_eq!(ran(&exec), ["c"]);
    assert_eq!(report.jobs.len(), 3);
    assert!(matches!(status(&report, "x"), Status::Error { .. }));
}

#[test]
fn a_job_cannot_write_past_its_memory_and_its_bytes_are_given_back() {
    let p = plan("name: x\njobs:\n  w:\n    using: builtin:bigwrite@1\n    memory: 16MiB\n");
    let budget = Arc::new(MemoryBudget::new(1 << 30));
    let (report, _, _, _) = run_limited(&p, None, false, Some(budget.clone()));
    assert!(
        matches!(status(&report, "w"), Status::Failed { reason } if reason.contains("write was refused")),
        "{:?}",
        status(&report, "w")
    );
    assert_eq!(budget.used(), 0);

    // Without a runner budget the job's own limit still holds.
    let (report, _, _, _) = run_plan(&p, None, false);
    assert!(
        matches!(status(&report, "w"), Status::Failed { reason } if reason.contains("its 16 MiB memory limit"))
    );
}

#[test]
fn with_a_spill_disk_a_job_writes_past_its_memory_and_only_part_counts_as_held() {
    let dir = std::env::temp_dir().join(format!("iwci-sched-spill-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    // `bigwrite` writes one byte more than the job's memory.
    let p = plan("name: x\njobs:\n  w:\n    using: builtin:bigwrite@1\n    memory: 16MiB\n");
    let spill = Spill {
        dir: dir.clone(),
        disk_bytes: 64 << 20,
    };
    let (report, _, _, _) = run_spilling(&p, None, false, None, None, BTreeMap::new(), Some(spill));
    assert_eq!(status(&report, "w"), &Status::Passed);
    // What it held in memory counts half its `memory:` of files at most.
    let job = report.jobs.iter().find(|j| j.id == "w").unwrap();
    let held = job.peak_memory_mib;
    assert!(held <= 8 + 1, "{held} MiB");
    assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 0);

    // Past the disk allowance a write is still refused, and says so.
    let p = plan("name: x\njobs:\n  w:\n    using: builtin:bigwrite@1\n    memory: 64MiB\n");
    let spill = Spill {
        dir: dir.clone(),
        disk_bytes: 32 << 20,
    };
    let (report, _, _, _) = run_spilling(&p, None, false, None, None, BTreeMap::new(), Some(spill));
    assert!(
        matches!(status(&report, "w"), Status::Failed { reason } if reason.contains("MiB of disk")),
        "{:?}",
        status(&report, "w")
    );
    let _ = std::fs::remove_dir_all(&dir);
}

/// Caches in memory: key to entries and their modes, plus what was saved,
/// in order.
#[derive(Default)]
struct MemoryCaches {
    entries: Mutex<HashMap<String, Vec<iwci_vfs::Entry>>>,
    modes: Mutex<HashMap<String, iwci_vfs::archive::ModeList>>,
    saved: Mutex<Vec<String>>,
    /// Keys another job saves while this one runs: absent when first
    /// asked about, there from then on.
    late: Mutex<std::collections::HashSet<String>>,
    landed: Mutex<std::collections::HashSet<String>>,
    /// Keys with an entry no restore can read (another archive format).
    unreadable: Mutex<std::collections::HashSet<String>>,
}

impl Caches for MemoryCaches {
    fn restore(
        &self,
        key: &str,
        restore_keys: &[String],
        _max: u64,
    ) -> Result<Option<Restored>, String> {
        let entries = self.entries.lock().unwrap();
        let modes = |k: &str| {
            self.modes
                .lock()
                .unwrap()
                .get(k)
                .cloned()
                .unwrap_or_default()
        };
        if let Some(e) = entries.get(key) {
            return Ok(Some(Restored {
                key: key.into(),
                exact: true,
                entries: e.clone(),
                modes: modes(key),
            }));
        }
        for prefix in restore_keys {
            if let Some((k, e)) = entries.iter().find(|(k, _)| k.starts_with(prefix.as_str())) {
                return Ok(Some(Restored {
                    key: k.clone(),
                    exact: false,
                    entries: e.clone(),
                    modes: modes(k),
                }));
            }
        }
        Ok(None)
    }
    fn save_with_modes(
        &self,
        key: &str,
        _restore_keys: &[String],
        entries: &[iwci_vfs::Entry],
        modes: &[(std::path::PathBuf, u32)],
    ) -> Result<(), String> {
        self.entries
            .lock()
            .unwrap()
            .insert(key.into(), entries.to_vec());
        self.modes
            .lock()
            .unwrap()
            .insert(key.into(), modes.to_vec());
        self.saved.lock().unwrap().push(key.into());
        Ok(())
    }
    fn has(&self, key: &str) -> bool {
        if self.late.lock().unwrap().remove(key) {
            self.landed.lock().unwrap().insert(key.into());
            return false;
        }
        self.entries.lock().unwrap().contains_key(key)
            || self.landed.lock().unwrap().contains(key)
            || self.unreadable.lock().unwrap().contains(key)
    }
}

/// A key is saved once: when another job saved it while this one ran (a
/// matrix sharing a package store), this one does not compress and upload
/// the same files again. An entry under the key that no restore could read
/// is replaced, not kept.
#[test]
fn a_cache_another_job_saved_meanwhile_is_not_saved_again() {
    let p = plan(
        "name: x\njobs:\n  w:\n    using: builtin:write@1\n    cache: { key: shared, paths: [src] }\n",
    );
    let store: Arc<MemoryCaches> = Arc::new(MemoryCaches::default());
    store.late.lock().unwrap().insert("shared".into());
    let (report, _, _, _) = run_with(&p, None, false, None, Some(store.clone()));
    let job = report.jobs.iter().find(|j| j.id == "w").unwrap();
    assert_eq!(job.status, Status::Passed);
    assert!(
        job.caches
            .iter()
            .any(|l| l == "cache `shared`: already saved"),
        "{:?}",
        job.caches
    );
    assert!(store.saved.lock().unwrap().is_empty());

    let store: Arc<MemoryCaches> = Arc::new(MemoryCaches::default());
    store.unreadable.lock().unwrap().insert("shared".into());
    let (report, _, _, _) = run_with(&p, None, false, None, Some(store.clone()));
    let job = report.jobs.iter().find(|j| j.id == "w").unwrap();
    assert!(
        job.caches
            .iter()
            .any(|l| l.starts_with("cache `shared`: saved")),
        "{:?}",
        job.caches
    );
    assert_eq!(*store.saved.lock().unwrap(), vec!["shared".to_string()]);
}

#[test]
fn caches_restore_before_a_job_and_save_after_it_passes() {
    // `write` writes /app/src/a.ts; caching /app/src means the restored
    // and rewritten file is the cache's, not a change to the repository.
    let p = plan(
        "name: x\njobs:\n  w:\n    using: builtin:write@1\n    changes: fail\n    cache: { key: \"k-${{ hashFiles('src/**') }}\", restore-keys: [k-], paths: [src] }\n",
    );
    let store: Arc<MemoryCaches> = Arc::new(MemoryCaches::default());
    let (report, _, _, _) = run_with(&p, None, false, None, Some(store.clone()));
    let job = report.jobs.iter().find(|j| j.id == "w").unwrap();
    assert_eq!(job.status, Status::Passed, "{:?}", job.caches);
    assert!(
        job.caches.iter().any(|l| l.contains("miss"))
            && job.caches.iter().any(|l| l.contains("saved")),
        "{:?}",
        job.caches
    );
    let saved = store.saved.lock().unwrap().clone();
    assert_eq!(saved.len(), 1);
    assert!(
        saved[0].starts_with("k-") && saved[0].len() == 2 + 32,
        "the hash is filled in: {saved:?}"
    );

    // The second run is an exact hit: restored, not saved again.
    let (report, _, _, _) = run_with(&p, None, false, None, Some(store.clone()));
    let job = report.jobs.iter().find(|j| j.id == "w").unwrap();
    assert_eq!(job.status, Status::Passed);
    assert!(
        job.caches
            .iter()
            .any(|l| l.contains(": restored in ") && l.ends_with(" s")),
        "{:?}",
        job.caches
    );
    assert_eq!(store.saved.lock().unwrap().len(), 1);

    // A failing job saves nothing.
    let failing = plan(
        "name: x\njobs:\n  f:\n    using: builtin:fail@1\n    cache: { key: other, paths: [src] }\n",
    );
    run_with(&failing, None, false, None, Some(store.clone()));
    assert_eq!(store.saved.lock().unwrap().len(), 1);
}

/// Environment caches through the real store adapter: one cache per job
/// and environment version, restored on the next run. Environment caches
/// are saved after a failed job too, since they hold toolchains rather than
/// test results; only a job that never ran its script saves nothing.
fn env_cache_store(name: &str) -> (Arc<dyn iwci_store::ObjectStore>, std::path::PathBuf) {
    let dir = std::env::temp_dir().join(format!("iwci-env-cache-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    (Arc::new(iwci_store::LocalStore::new(&dir).unwrap()), dir)
}

fn env_caches_for(
    store: &Arc<dyn iwci_store::ObjectStore>,
    branch: &str,
    event: iwci_spec::Event,
) -> Arc<dyn Caches> {
    Arc::new(crate::adapters::caches::StoreCaches::new(
        store.clone(),
        &iwci_store::RepoId::new("github.com-acme").unwrap(),
        &iwci_store::RepoId::new("web").unwrap(),
        branch,
        "main",
        event,
        None,
    ))
}

fn env_cache_run(p: &Plan, caches: &Arc<dyn Caches>) -> (Status, String, Vec<String>) {
    let (report, _, _, _) = run_with(p, None, false, None, Some(caches.clone()));
    let job = &report.jobs[0];
    let stdout = job
        .execution
        .as_ref()
        .map(|e| e.stdout.clone())
        .unwrap_or_default();
    (job.status.clone(), stdout, job.caches.clone())
}

#[test]
fn environment_caches_come_back_on_the_next_run() {
    let (store, dir) = env_cache_store("next");
    let main = env_caches_for(&store, "main", iwci_spec::Event::Push);
    let p = plan("name: x\njobs:\n  g:\n    using: builtin:envcache@1\n    changes: fail\n");

    let (status, held, lines) = env_cache_run(&p, &main);
    assert_eq!(status, Status::Passed, "{lines:?}");
    assert_eq!(held, "");
    assert_eq!(
        lines,
        vec!["env cache `build`: miss", "env cache `build`: saved 1 KiB"]
    );

    // The next run starts with what the first one added, and saves
    // nothing when it leaves it as it was.
    let (status, held, lines) = env_cache_run(&p, &main);
    assert_eq!(status, Status::Passed, "{lines:?}");
    assert_eq!(held, "a=built");
    assert_eq!(
        lines,
        vec![
            "env cache `build`: restored 1 KiB",
            "env cache `build`: unchanged"
        ]
    );

    // A failing run still saves what it changed in its environment cache:
    // it holds toolchains and packages keyed by version, not the test
    // result. The next run starts with what the failing one installed.
    let failing = plan(
        "name: x\njobs:\n  g:\n    using: builtin:envcache-fail@1\n    env: { CACHE_CONTENT: broken }\n",
    );
    let (status, held, lines) = env_cache_run(&failing, &main);
    assert!(matches!(status, Status::Failed { .. }), "{status:?}");
    assert_eq!(held, "a=built");
    assert_eq!(
        lines,
        vec![
            "env cache `build`: restored 1 KiB",
            "env cache `build`: saved 1 KiB"
        ]
    );
    let (_, held, _) = env_cache_run(&p, &main);
    assert_eq!(held, "a=broken");

    // A job stopped mid-write (here, out of memory) saves nothing: what it
    // left may be half an install.
    let stopped = plan(
        "name: x\njobs:\n  g:\n    using: builtin:envcache-oom@1\n    env: { CACHE_CONTENT: half }\n",
    );
    let (status, held, lines) = env_cache_run(&stopped, &main);
    assert!(matches!(status, Status::Failed { .. }), "{status:?}");
    assert_eq!(held, "a=built");
    assert_eq!(lines, vec!["env cache `build`: restored 1 KiB"]);
    let (_, held, _) = env_cache_run(&p, &main);
    assert_eq!(held, "a=built");

    // `env-cache: false`, or the cache's name to `false`, turns it off.
    for off in ["false", "{ build: false }"] {
        let p = plan(&format!(
            "name: x\njobs:\n  g:\n    using: builtin:envcache@1\n    env-cache: {off}\n    env: {{ CACHE_CONTENT: off }}\n"
        ));
        let (status, held, lines) = env_cache_run(&p, &main);
        assert_eq!(status, Status::Passed, "{lines:?}");
        assert_eq!((held.as_str(), lines.len()), ("", 0), "{off}: {lines:?}");
    }
    let (_, held, _) = env_cache_run(&p, &main);
    assert_eq!(held, "a=built");
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn a_pull_request_never_writes_the_default_branchs_environment_cache() {
    let (store, dir) = env_cache_store("pr");
    let main = env_caches_for(&store, "main", iwci_spec::Event::Push);
    let pr = env_caches_for(&store, "main", iwci_spec::Event::PullRequest);
    let p = |content: &str| {
        plan(&format!(
            "name: x\njobs:\n  g:\n    using: builtin:envcache@1\n    env: {{ CACHE_CONTENT: {content} }}\n"
        ))
    };
    env_cache_run(&p("trusted"), &main);

    // The pull request starts from the default branch's cache and saves
    // what it changed into its own scope...
    let (status, held, lines) = env_cache_run(&p("poisoned"), &pr);
    assert_eq!(status, Status::Passed, "{lines:?}");
    assert_eq!(held, "a=trusted");
    assert!(
        lines[1].starts_with("env cache `build`: saved"),
        "{lines:?}"
    );
    let (_, held, _) = env_cache_run(&p("poisoned"), &pr);
    assert_eq!(held, "a=poisoned");

    // ...which the default branch never reads.
    let (_, held, _) = env_cache_run(&p("trusted"), &main);
    assert_eq!(held, "a=trusted");
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn an_environment_cache_past_its_size_keeps_only_what_the_last_run_wrote() {
    let (store, dir) = env_cache_store("size");
    let main = env_caches_for(&store, "main", iwci_spec::Event::Push);
    let p = |file: &str, content: &str| {
        plan(&format!(
            "name: x\njobs:\n  g:\n    using: builtin:envcache@1\n    env: {{ CACHE_FILE: {file}, CACHE_CONTENT: {content} }}\n"
        ))
    };
    let thirty = "x".repeat(30);
    env_cache_run(&p("a", &thirty), &main);
    let (_, held, _) = env_cache_run(&p("b", &thirty), &main);
    assert_eq!(held, format!("a={thirty}"));
    // a and b are 60 bytes together, within its 64.
    let (_, held, lines) = env_cache_run(&p("c", &thirty), &main);
    assert_eq!(held, format!("a={thirty},b={thirty}"));
    // With c it held 90: only c, which that run wrote, was kept.
    assert!(
        lines[1].contains("only what this run wrote was kept"),
        "{lines:?}"
    );
    let (_, held, _) = env_cache_run(&p("c", &thirty), &main);
    assert_eq!(held, format!("c={thirty}"));
    // One run that writes more than the whole cache may hold saves nothing.
    let big = "y".repeat(70);
    let (_, _, lines) = env_cache_run(&p("d", &big), &main);
    assert!(lines[1].contains("not saved"), "{lines:?}");
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn runs_share_the_runners_slots() {
    let slots = Arc::new(Slots::new(2));
    let p = plan("name: x\njobs:\n  t:\n    using: builtin:slow@1\n    matrix: [a, b, c, d]\n");
    let exec = FakeExecutor {
        seen_env: Mutex::default(),
        seen_tools: Mutex::default(),
        order: Mutex::default(),
        running: AtomicUsize::new(0),
        most_at_once: AtomicUsize::new(0),
    };
    let ws = FakeWorkspaces {
        builds: AtomicUsize::new(0),
        installs: AtomicUsize::new(0),
        fail: false,
        source: "a",
    };
    let commits = FakeCommitter(Mutex::default());
    let options = Options {
        parallelism: 8,
        changed_paths: None,
        base_env: vec![],
        memory: None,
        caches: None,
        logs: None,
        slots: Some(slots.clone()),
        secrets: BTreeMap::new(),
        skip_task_cache: false,
        durations: None,
        split: None,
        helping: None,
        inflight: None,
        machines: None,
        spill: None,
        remote_cache: None,
        downloads: None,
        cancel: None,
        access: Default::default(),
    };
    // Two runs at once, each wanting four jobs in parallel: together they
    // never exceed the two slots.
    std::thread::scope(|scope| {
        scope.spawn(|| run(&p, &ws, &FakeTools, &exec, &commits, &options));
        scope.spawn(|| run(&p, &ws, &FakeTools, &exec, &commits, &options));
    });
    assert_eq!(exec.most_at_once.load(Ordering::SeqCst), 2);
    assert_eq!(slots.in_use(), 0);
    let held = slots.try_acquire(1).unwrap();
    let _second = slots.try_acquire(1).unwrap();
    assert!(slots.try_acquire(1).is_none(), "full is full");
    drop(held);
    assert_eq!(slots.free(), 1);
}

/// Runs `p` on `slots`, a run at a time with room for every job.
fn run_on_slots(p: &Plan, slots: &Arc<Slots>) -> (RunReport, FakeExecutor) {
    let exec = FakeExecutor {
        seen_env: Mutex::default(),
        seen_tools: Mutex::default(),
        order: Mutex::default(),
        running: AtomicUsize::new(0),
        most_at_once: AtomicUsize::new(0),
    };
    let ws = FakeWorkspaces {
        builds: AtomicUsize::new(0),
        installs: AtomicUsize::new(0),
        fail: false,
        source: "a",
    };
    let commits = FakeCommitter(Mutex::default());
    let options = Options {
        parallelism: 8,
        changed_paths: None,
        base_env: vec![],
        memory: None,
        caches: None,
        logs: None,
        slots: Some(slots.clone()),
        secrets: BTreeMap::new(),
        skip_task_cache: false,
        durations: None,
        split: None,
        helping: None,
        inflight: None,
        machines: None,
        spill: None,
        remote_cache: None,
        downloads: None,
        cancel: None,
        access: Default::default(),
    };
    let report = run(p, &ws, &FakeTools, &exec, &commits, &options);
    (report, exec)
}

#[test]
fn a_job_with_cpus_holds_that_many_vcpus_of_slots() {
    // Two vCPUs, four jobs to each: eight slots. A job of `cpus: 1` holds
    // four of them, so two run at once where eight jobs of a share would.
    let slots = Arc::new(Slots::for_cpus(2, 4));
    let p = plan(
        "name: x\njobs:\n  t:\n    using: builtin:slow@1\n    matrix: [a, b, c, d]\n    cpus: 1\n",
    );
    let (report, exec) = run_on_slots(&p, &slots);
    assert!(report.passed(), "{:#?}", report.jobs);
    assert_eq!(exec.most_at_once.load(Ordering::SeqCst), 2);
    assert!(report.jobs.iter().all(|j| j.cpus == Some(1)));
    assert_eq!(slots.in_use(), 0);
    let env = exec.seen_env.lock().unwrap()["t[a]"].clone();
    assert!(env.contains(&("IWCI_CPUS".into(), "1".into())), "{env:?}");
}

#[test]
fn a_job_asking_for_more_vcpus_than_the_runner_has_gets_them_all() {
    let slots = Arc::new(Slots::for_cpus(2, 4));
    let p = plan(
        "name: x\njobs:\n  big:\n    using: builtin:ok@1\n    cpus: 8\n  small:\n    using: builtin:ok@1\n",
    );
    let (report, exec) = run_on_slots(&p, &slots);
    assert!(report.passed(), "{:#?}", report.jobs);
    let big = report.jobs.iter().find(|j| j.id == "big").unwrap();
    assert_eq!(big.cpus, Some(2), "told and billed what it held");
    let small = report.jobs.iter().find(|j| j.id == "small").unwrap();
    assert_eq!(small.cpus, None);
    let seen = exec.seen_env.lock().unwrap();
    assert!(seen["big"].contains(&("IWCI_CPUS".into(), "2".into())));
    assert!(!seen["small"].iter().any(|(k, _)| k == "IWCI_CPUS"));
    drop(seen);
    // Billed at the whole vCPUs it held, against a quarter of one.
    let usage = crate::runner::usage_of(&report, 4);
    let secs = |j: &JobReport| j.duration_ms as f64 / 1000.0;
    let want = secs(big) * 2.0 + secs(small) / 4.0;
    assert!((usage.vcpu_seconds - want).abs() < 1e-9, "{usage:?}");
}

#[test]
fn a_job_gathering_slots_is_not_passed_by_jobs_of_one() {
    let slots = Arc::new(Slots::for_cpus(2, 2));
    assert_eq!(slots.for_job(None), 1);
    assert_eq!(slots.for_job(Some(1)), 2);
    assert_eq!(slots.for_job(Some(9)), 4, "at most every slot");
    let one = slots.acquire(1);
    let waiting = slots.clone();
    let big = std::thread::spawn(move || waiting.acquire(4).held());
    while !slots.gathering() {
        std::thread::yield_now();
    }
    // Three slots are free, but they are the gathering job's to wait for.
    assert_eq!(slots.free(), 3);
    assert!(slots.try_acquire(1).is_none());
    let behind = slots.clone();
    let single = std::thread::spawn(move || behind.acquire(1).held());
    std::thread::sleep(Duration::from_millis(50));
    assert!(!single.is_finished(), "a job of one waits behind it");
    drop(one);
    assert_eq!(big.join().unwrap(), 4);
    assert_eq!(single.join().unwrap(), 1);
    assert_eq!(slots.in_use(), 0);
}

#[test]
fn logs_stream_lines_and_job_events_in_order() {
    struct Printing;
    impl Executor<String> for Printing {
        fn execute(
            &self,
            _tool: &String,
            _path_tools: &[Arc<String>],
            _services: &[ServiceRun<'_, String>],
            _action: &Action,
            inv: Invocation<'_>,
        ) -> Result<Execution, String> {
            let log = inv.log.expect("a log sink when logs are followed");
            log(false, b"hel");
            log(false, b"lo\nwor");
            log(true, b"oops\n");
            log(false, b"ld");
            Ok(Execution::default())
        }
    }
    let p = plan(
        "name: x\njobs:\n  a:\n    using: builtin:ok@1\n  b:\n    using: builtin:ok@1\n    needs: [a]\n    if: false\n",
    );
    let events: Arc<Mutex<Vec<LogEvent>>> = Arc::default();
    let sink = events.clone();
    let options = Options {
        parallelism: 1,
        changed_paths: None,
        base_env: vec![],
        memory: None,
        caches: None,
        logs: Some(Arc::new(move |e| sink.lock().unwrap().push(e))),
        slots: None,
        secrets: BTreeMap::new(),
        skip_task_cache: false,
        durations: None,
        split: None,
        helping: None,
        inflight: None,
        machines: None,
        spill: None,
        remote_cache: None,
        downloads: None,
        cancel: None,
        access: Default::default(),
    };
    let ws = FakeWorkspaces {
        builds: AtomicUsize::new(0),
        installs: AtomicUsize::new(0),
        fail: false,
        source: "a",
    };
    run(
        &p,
        &ws,
        &FakeTools,
        &Printing,
        &FakeCommitter(Mutex::default()),
        &options,
    );
    let lines: Vec<String> = events
        .lock()
        .unwrap()
        .iter()
        .map(|e| serde_json::to_string(e).unwrap())
        .collect();
    let text = lines.join("\n");
    assert_eq!(
        lines[0],
        r#"{"event":"pipeline-started","pipeline":"x","jobs":[{"key":"a","name":"a","needs":[],"ids":["a"]},{"key":"b","name":"b","needs":["a"],"ids":["b"]}]}"#,
        "the graph comes first, before any job"
    );
    let expected = [
        r#"{"event":"job-started","job":"a","name":"a"}"#,
        r#"{"event":"output","job":"a","stream":"stdout","line":"hello"}"#,
        r#"{"event":"output","job":"a","stream":"stderr","line":"oops"}"#,
        r#"{"event":"output","job":"a","stream":"stdout","line":"world"}"#,
    ];
    for want in expected {
        assert!(text.contains(want), "missing {want} in\n{text}");
    }
    assert!(
        text.contains(r#""event":"job-finished","job":"a","status":"passed""#),
        "{text}"
    );
    assert!(
        text.contains(r#""event":"job-finished","job":"b","status":"skipped""#),
        "a skipped job is reported too: {text}"
    );
}

#[test]
fn secrets_are_filled_late_and_masked_everywhere_output_goes() {
    let p = plan(
        "name: x\njobs:\n  a:\n    using: builtin:print@1\n    env:\n      TOKEN: ${{ secrets.TOKEN }}\n      AUTH: \"Bearer ${{ secrets.TOKEN }}\"\n      MISSING: ${{ secrets.NOPE }}\n",
    );
    // Nothing secret is in the plan.
    assert!(!serde_json::to_string(&p).unwrap().contains("hunter2-value"));
    let secrets = BTreeMap::from([("TOKEN".to_string(), "hunter2-value".to_string())]);
    let (report, exec, _, _) = run_full(&p, None, false, None, None, secrets);
    let env = exec.seen_env.lock().unwrap()["a"].clone();
    let get = |k: &str| env.iter().find(|(n, _)| n == k).map(|(_, v)| v.clone());
    assert_eq!(get("TOKEN").as_deref(), Some("hunter2-value"));
    assert_eq!(get("AUTH").as_deref(), Some("Bearer hunter2-value"));
    assert_eq!(get("MISSING").as_deref(), Some(""));
    let job = &report.jobs[0];
    let stdout = &job.execution.as_ref().unwrap().stdout;
    assert!(
        stdout.contains("TOKEN=***") && stdout.contains("AUTH=Bearer ***"),
        "{stdout}"
    );
    assert!(
        !serde_json::to_string(&report)
            .unwrap()
            .contains("hunter2-value")
    );
    assert_eq!(job.notes.len(), 1, "{:?}", job.notes);
    assert!(job.notes[0].contains("`NOPE`"));
}

#[test]
fn masking_covers_lines_of_multiline_secrets_and_skips_tiny_ones() {
    let mask = Masker::new(&[
        "line-one\nline-two".to_string(),
        "ab".to_string(),
        "abc-and-more".to_string(),
    ]);
    assert_eq!(mask.mask("x line-two y"), "x *** y");
    assert_eq!(mask.mask("ab abc-and-more"), "ab ***");
    assert_eq!(mask.mask("line-one\nline-two"), "***");
}

#[test]
fn every_job_of_a_run_shares_one_scratch() {
    let p = plan(
        "name: x\njobs:\n  w:\n    using: builtin:scratch-write@1\n  r:\n    using: builtin:scratch-read@1\n    needs: [w]\n",
    );
    let (report, exec, _, _) = run_plan(&p, None, false);
    assert!(matches!(status(&report, "r"), Status::Passed), "{report:?}");
    assert_eq!(report.jobs[1].execution.as_ref().unwrap().stdout, "w");
    let env = exec.seen_env.lock().unwrap()["r"].clone();
    assert!(env.contains(&("IWCI_SCRATCH".to_string(), "/tmp/workflow".to_string())));
    // A second run starts with an empty scratch.
    let p = plan("name: x\njobs:\n  r:\n    using: builtin:scratch-read@1\n");
    let (report, _, _, _) = run_plan(&p, None, false);
    assert!(matches!(status(&report, "r"), Status::Failed { .. }));
}

#[test]
fn tools_are_resolved_and_handed_to_the_executor() {
    let p = plan(
        "name: x\njobs:\n  a:\n    using: env:bash@5\n    tools: [builtin:gofmt@1, repo:lint@2]\n    run: gofmt\n  b:\n    using: env:bash@5\n    tools: [repo:missing@1]\n    run: x\n",
    );
    let (report, exec, _, _) = run_plan(&p, None, false);
    assert_eq!(
        exec.seen_tools.lock().unwrap()["a"],
        vec!["builtin:gofmt@1".to_string(), "repo:lint@2".to_string()]
    );
    assert!(
        matches!(status(&report, "b"), Status::Error { message } if message.contains("repo:missing@1"))
    );
}

fn stdout_of(report: &RunReport, id: &str) -> String {
    report
        .jobs
        .iter()
        .find(|j| j.id == id)
        .and_then(|j| j.execution.as_ref())
        .map(|e| e.stdout.clone())
        .unwrap_or_default()
}

fn notes_of(report: &RunReport, id: &str) -> Vec<String> {
    report
        .jobs
        .iter()
        .find(|j| j.id == id)
        .unwrap()
        .notes
        .clone()
}

#[test]
fn artifacts_reach_every_job_that_needs_them_and_are_not_its_changes() {
    let p = plan(
        "name: x\njobs:\n  lib:\n    matrix: [a, b]\n    using: builtin:art-write@1\n    artifacts: [dist]\n  mid:\n    using: builtin:art-write@1\n    needs: [lib]\n    artifacts: [dist]\n  check:\n    using: builtin:art-read@1\n    needs: [mid]\n    changes: fail\n  alone:\n    using: builtin:art-read@1\n",
    );
    let (report, _, _, _) = run_plan(&p, None, false);
    assert!(report.passed(), "{:#?}", report.jobs);
    // Through `mid`, `check` also gets `lib`'s files, both matrix entries'.
    assert_eq!(stdout_of(&report, "check"), "lib_a_.txt,lib_b_.txt,mid.txt");
    // And `mid` keeps only what it wrote, not what it was handed.
    assert!(notes_of(&report, "mid").contains(&"artifacts: kept 1 file(s), 1 KiB".to_string()));
    assert!(notes_of(&report, "check").contains(&"artifacts: 2 file(s) from `lib`".to_string()));
    // A job that needs nothing sees nothing.
    assert_eq!(stdout_of(&report, "alone"), "");
}

#[test]
fn a_failed_job_hands_on_nothing() {
    let p = plan(
        "name: x\njobs:\n  build:\n    using: builtin:art-write-fail@1\n    artifacts: [dist]\n  report:\n    using: builtin:art-read@1\n    needs: [build]\n    if: always()\n",
    );
    let (report, _, _, _) = run_plan(&p, None, false);
    assert!(matches!(status(&report, "build"), Status::Failed { .. }));
    assert_eq!(status(&report, "report"), &Status::Passed);
    assert_eq!(stdout_of(&report, "report"), "");
}

#[test]
fn artifacts_are_held_to_the_runs_scratch_limit() {
    let p = plan(
        "name: x\nscratch: 16MiB\njobs:\n  build:\n    using: builtin:art-big@1\n    artifacts: [dist]\n",
    );
    let (report, _, _, _) = run_plan(&p, None, false);
    assert!(
        matches!(status(&report, "build"), Status::Failed { reason } if reason.contains("past its `scratch:` limit of 16 MiB")),
        "{:?}",
        status(&report, "build")
    );
}

#[test]
fn a_job_keeps_only_the_files_it_wrote() {
    // `src/a.ts` is in the checkout under the artifact path; only the file
    // the job wrote there is handed on.
    let p = plan(
        "name: x\njobs:\n  gen:\n    using: builtin:src-write@1\n    artifacts: [src]\n  use:\n    using: builtin:src-list@1\n    needs: [gen]\n",
    );
    let (report, _, _, _) = run_plan(&p, None, false);
    assert!(report.passed(), "{:#?}", report.jobs);
    assert!(notes_of(&report, "gen").contains(&"artifacts: kept 1 file(s), 1 KiB".to_string()));
    assert!(notes_of(&report, "use").contains(&"artifacts: 1 file(s) from `gen`".to_string()));
    assert_eq!(stdout_of(&report, "use"), "a.ts,new.ts");
}

#[test]
fn an_artifact_path_can_name_a_single_file() {
    // `gen` writes src/new.ts; only that file is listed, and only it travels.
    let p = plan(
        "name: x\njobs:\n  gen:\n    using: builtin:src-write@1\n    artifacts: [src/new.ts]\n  use:\n    using: builtin:src-list@1\n    needs: [gen]\n",
    );
    let (report, _, _, _) = run_plan(&p, None, false);
    assert!(report.passed(), "{:#?}", report.jobs);
    assert!(notes_of(&report, "gen").contains(&"artifacts: kept 1 file(s), 1 KiB".to_string()));
    assert_eq!(stdout_of(&report, "use"), "a.ts,new.ts");
}

/// A run with caches and the commit's `src/a.ts` holding `source`.
fn run_cached(
    plan: &Plan,
    caches: &Arc<MemoryCaches>,
    source: &'static str,
) -> (RunReport, Vec<String>) {
    let (report, ran, _) = run_cached_installs(plan, caches, source);
    (report, ran)
}

/// [`run_cached`], plus how many workspace builds installed dependencies.
fn run_cached_installs(
    plan: &Plan,
    caches: &Arc<MemoryCaches>,
    source: &'static str,
) -> (RunReport, Vec<String>, usize) {
    run_cached_with(plan, caches, source, false)
}

/// [`run_cached_installs`], skipping the task cache's lookups when asked.
fn run_cached_with(
    plan: &Plan,
    caches: &Arc<MemoryCaches>,
    source: &'static str,
    skip_task_cache: bool,
) -> (RunReport, Vec<String>, usize) {
    run_cached_on(plan, caches, source, skip_task_cache, &FakeTools)
}

/// [`run_cached_with`], with the tools given.
fn run_cached_on(
    plan: &Plan,
    caches: &Arc<MemoryCaches>,
    source: &'static str,
    skip_task_cache: bool,
    tools: &impl Tools<Tool = String>,
) -> (RunReport, Vec<String>, usize) {
    let ws = FakeWorkspaces {
        builds: AtomicUsize::new(0),
        installs: AtomicUsize::new(0),
        fail: false,
        source,
    };
    let exec = FakeExecutor {
        seen_env: Mutex::default(),
        seen_tools: Mutex::default(),
        order: Mutex::default(),
        running: AtomicUsize::new(0),
        most_at_once: AtomicUsize::new(0),
    };
    let options = Options {
        parallelism: 4,
        changed_paths: None,
        base_env: Vec::new(),
        memory: None,
        caches: Some(caches.clone()),
        logs: None,
        slots: None,
        secrets: BTreeMap::new(),
        skip_task_cache,
        durations: None,
        split: None,
        helping: None,
        inflight: None,
        machines: None,
        spill: None,
        remote_cache: None,
        downloads: None,
        cancel: None,
        access: Default::default(),
    };
    let report = run(
        plan,
        &ws,
        tools,
        &exec,
        &FakeCommitter(Mutex::default()),
        &options,
    );
    let ran = ran(&exec);
    (report, ran, ws.installs.load(Ordering::SeqCst))
}

/// [`FakeTools`] where the store has `version` published for `name`, and
/// every other name at `1.0.0`.
struct Published {
    name: &'static str,
    version: &'static str,
}

impl Tools for Published {
    type Tool = String;
    fn resolve(&self, tool: &ToolRef) -> Result<Arc<String>, String> {
        FakeTools.resolve(tool)
    }
    fn pin(&self, tool: &ToolRef) -> Result<String, String> {
        if tool.name() == self.name {
            return Ok(format!("{}@{}", self.name, self.version));
        }
        FakeTools.pin(tool)
    }
}

/// #1112: a version published under a job's `using:`, `tools:` or service
/// range is a new key, so cached passes from the old version stop
/// replaying; the same version keeps hitting.
#[test]
fn the_task_cache_keys_on_what_each_tool_resolves_to() {
    let p = plan(
        "name: x\njobs:\n  t:\n    using: env:bash-node@24\n    run: echo\n    tools: [builtin:tsc@7]\n    task-cache: true\n    services: { db: { using: env:postgres@18, run: pglite } }\n",
    );
    for name in ["bash-node", "tsc", "postgres"] {
        let store = Arc::new(MemoryCaches::default());
        let at = |version| Published { name, version };
        let (first, ran, _) = run_cached_on(&p, &store, "a", false, &at("1.0.4"));
        assert!(first.passed(), "{:#?}", first.jobs);
        assert_eq!(ran, ["t"], "{name}");
        let (again, ran, _) = run_cached_on(&p, &store, "a", false, &at("1.0.4"));
        assert!(cached(&again, "t") && ran.is_empty(), "{name}: {ran:?}");
        let (newer, ran, _) = run_cached_on(&p, &store, "a", false, &at("1.0.5"));
        assert!(
            !cached(&newer, "t") && ran == ["t"],
            "{name}: a new version under the range must run, ran {ran:?}"
        );
        let (_, ran, _) = run_cached_on(&p, &store, "a", false, &at("1.0.5"));
        assert!(ran.is_empty(), "{name}: {ran:?}");
    }
}

/// A tool that does not resolve leaves the job unkeyed: it fails as it
/// would without the task cache, and nothing is read or saved.
#[test]
fn a_tool_that_does_not_resolve_is_not_looked_up() {
    let p = plan("name: x\njobs:\n  t:\n    using: repo:missing@1\n    task-cache: true\n");
    let store = Arc::new(MemoryCaches::default());
    let (report, ran) = run_cached(&p, &store, "a");
    assert!(ran.is_empty() && !report.passed(), "{ran:?}");
    assert!(
        matches!(status(&report, "t"), Status::Error { message } if message.contains("no such tool")),
        "{:#?}",
        report.jobs
    );
    assert!(store.saved.lock().unwrap().is_empty());
}

fn cached(report: &RunReport, id: &str) -> bool {
    report.jobs.iter().find(|j| j.id == id).unwrap().cached
}

#[test]
fn the_task_cache_skips_jobs_whose_inputs_have_not_changed() {
    let p = plan(
        "name: x\njobs:\n  lib:\n    using: builtin:art-write@1\n    artifacts: [dist]\n    task-cache: { inputs: [src/**] }\n  check:\n    using: builtin:art-read@1\n    needs: [lib]\n    task-cache: { inputs: [docs/**] }\n  other:\n    using: builtin:print@1\n",
    );
    let store = Arc::new(MemoryCaches::default());
    let (first, ran) = run_cached(&p, &store, "a");
    assert!(first.passed(), "{:#?}", first.jobs);
    assert_eq!(ran.len(), 3);
    assert!(!cached(&first, "lib") && !cached(&first, "check"));
    assert_eq!(stdout_of(&first, "check"), "lib.txt");
    assert_eq!(
        store.saved.lock().unwrap().len(),
        2,
        "one entry per task-cached job"
    );

    // Nothing changed: neither cached job runs, and `check` still gets
    // `lib`'s artifacts and shows the log of the run it stands for.
    let (second, ran) = run_cached(&p, &store, "a");
    assert!(second.passed(), "{:#?}", second.jobs);
    assert_eq!(ran, ["other"], "only the job without a task cache ran");
    assert!(cached(&second, "lib") && cached(&second, "check"));
    assert_eq!(stdout_of(&second, "check"), "lib.txt");
    let lib = second.jobs.iter().find(|j| j.id == "lib").unwrap();
    assert_eq!(
        lib.memory_mib, 0,
        "a job that did not run is not billed memory"
    );
    assert!(
        lib.caches.iter().any(|l| l.ends_with(": hit")),
        "{:?}",
        lib.caches
    );
    assert!(
        notes_of(&second, "lib")
            .iter()
            .any(|n| n.contains("from the task cache")),
        "{:?}",
        notes_of(&second, "lib")
    );

    // An input changes: `lib` runs again; its artifacts are the same bytes,
    // so `check`, which reads only them (and `docs/`), still does not.
    let (third, ran) = run_cached(&p, &store, "changed");
    assert!(third.passed(), "{:#?}", third.jobs);
    assert!(
        ran.contains(&"lib".to_string()) && !ran.contains(&"check".to_string()),
        "{ran:?}"
    );
}

#[test]
fn a_run_that_skips_the_task_cache_runs_every_job_and_still_saves() {
    let p = plan(
        "name: x\njobs:\n  lib:\n    using: builtin:art-write@1\n    artifacts: [dist]\n    task-cache: { inputs: [src/**] }\n  check:\n    using: builtin:art-read@1\n    needs: [lib]\n    task-cache: { inputs: [docs/**] }\n",
    );
    let store = Arc::new(MemoryCaches::default());
    let (first, _) = run_cached(&p, &store, "a");
    assert!(first.passed(), "{:#?}", first.jobs);
    assert_eq!(store.saved.lock().unwrap().len(), 2);

    // Nothing changed, but this run does not read the task cache: both
    // jobs run, and say why.
    let (fresh, ran, _) = run_cached_with(&p, &store, "a", true);
    assert!(fresh.passed(), "{:#?}", fresh.jobs);
    assert_eq!(ran, ["lib", "check"]);
    assert!(!cached(&fresh, "lib") && !cached(&fresh, "check"));
    let lib = fresh.jobs.iter().find(|j| j.id == "lib").unwrap();
    assert!(
        lib.caches
            .iter()
            .any(|l| l.ends_with("not read, this run skips the task cache")),
        "{:?}",
        lib.caches
    );
    // Its passes are saved again under the same keys.
    let saved = store.saved.lock().unwrap().clone();
    assert_eq!(saved.len(), 4, "{saved:?}");
    assert_eq!(
        saved[0..2].iter().collect::<HashSet<_>>(),
        saved[2..4].iter().collect::<HashSet<_>>()
    );

    // The next run that reads the task cache is cached again.
    let (after, ran) = run_cached(&p, &store, "a");
    assert!(after.passed(), "{:#?}", after.jobs);
    assert!(ran.is_empty(), "{ran:?}");
    assert!(cached(&after, "lib") && cached(&after, "check"));
}

#[test]
fn a_changed_artifact_reaches_the_jobs_downstream() {
    // `lib` writes its job id: a matrix entry renamed upstream changes
    // what `check` is handed, and so its key.
    let first = plan(
        "name: x\njobs:\n  lib:\n    using: builtin:art-write@1\n    matrix: [a]\n    artifacts: [dist]\n  check:\n    using: builtin:art-read@1\n    needs: [lib]\n    task-cache: true\n",
    );
    let second = plan(
        "name: x\njobs:\n  lib:\n    using: builtin:art-write@1\n    matrix: [b]\n    artifacts: [dist]\n  check:\n    using: builtin:art-read@1\n    needs: [lib]\n    task-cache: true\n",
    );
    let store = Arc::new(MemoryCaches::default());
    run_cached(&first, &store, "a");
    let (again, _) = run_cached(&first, &store, "a");
    assert!(cached(&again, "check"));
    let (changed, ran) = run_cached(&second, &store, "a");
    assert!(!cached(&changed, "check") && ran.contains(&"check".to_string()));
    assert_eq!(stdout_of(&changed, "check"), "lib_b_.txt");
}

#[test]
fn the_task_cache_keys_on_the_job_and_ignores_node_modules() {
    let store = Arc::new(MemoryCaches::default());
    let a = plan(
        "name: x\njobs:\n  t:\n    using: builtin:print@1\n    args: [one]\n    task-cache: true\n",
    );
    let b = plan(
        "name: x\njobs:\n  t:\n    using: builtin:print@1\n    args: [two]\n    task-cache: true\n",
    );
    run_cached(&a, &store, "a");
    let (again, _) = run_cached(&a, &store, "a");
    assert!(cached(&again, "t"));
    let (other, _) = run_cached(&b, &store, "a");
    assert!(
        !cached(&other, "t"),
        "different arguments are a different task"
    );
    let keys = store.saved.lock().unwrap().clone();
    assert!(keys.iter().all(|k| k.starts_with("task/t/")), "{keys:?}");
}

#[test]
fn failures_are_not_cached() {
    let store = Arc::new(MemoryCaches::default());
    let p = plan("name: x\njobs:\n  t:\n    using: builtin:fail@1\n    task-cache: true\n");
    run_cached(&p, &store, "a");
    let (again, ran) = run_cached(&p, &store, "a");
    assert_eq!(ran, ["t"]);
    assert!(!again.passed());
    assert!(store.saved.lock().unwrap().is_empty());
}

#[test]
fn a_run_whose_jobs_all_hit_installs_nothing() {
    let p = plan(
        "name: x\nworkspace:\n  deps: [pnpm]\njobs:\n  a:\n    using: builtin:print@1\n    task-cache: true\n  b:\n    using: builtin:print@1\n    needs: [a]\n    task-cache: true\n",
    );
    let store = Arc::new(MemoryCaches::default());
    let (_, _, installs) = run_cached_installs(&p, &store, "a");
    assert_eq!(installs, 1, "the first run installs once for both jobs");
    let (report, ran, installs) = run_cached_installs(&p, &store, "a");
    assert!(report.passed() && ran.is_empty(), "{ran:?}");
    assert_eq!(
        installs, 0,
        "every job hit, so the workspace was never built"
    );
    assert!(report.installs.is_empty());
}

#[test]
fn reports_say_what_each_job_needed() {
    let p = plan(
        "name: x\njobs:\n  a:\n    using: builtin:ok@1\n  b:\n    using: builtin:fail@1\n    needs: [a]\n  c:\n    using: builtin:ok@1\n    needs: [b]\n",
    );
    let (report, _, _, _) = run_plan(&p, None, false);
    let needs = |id: &str| {
        report
            .jobs
            .iter()
            .find(|j| j.id == id)
            .unwrap()
            .needs
            .clone()
    };
    assert!(needs("a").is_empty());
    assert_eq!(needs("b"), ["a"]);
    assert_eq!(
        needs("c"),
        ["b"],
        "a job skipped for a failure upstream says so too"
    );
}

/// [`MemoryCaches`] behind a store that takes a while to answer: counts
/// the lookups in flight at once and records every key asked for.
#[derive(Default)]
struct SlowCaches {
    inner: MemoryCaches,
    asked: Mutex<Vec<String>>,
    in_flight: AtomicUsize,
    most_at_once: AtomicUsize,
    /// A key containing this takes longer still.
    slowest: Mutex<Option<&'static str>>,
}

impl Caches for SlowCaches {
    fn restore(
        &self,
        key: &str,
        restore_keys: &[String],
        max: u64,
    ) -> Result<Option<Restored>, String> {
        self.asked.lock().unwrap().push(key.into());
        let now = self.in_flight.fetch_add(1, Ordering::SeqCst) + 1;
        self.most_at_once.fetch_max(now, Ordering::SeqCst);
        let slowest = *self.slowest.lock().unwrap();
        let extra = if slowest.is_some_and(|s| key.contains(s)) {
            150
        } else {
            0
        };
        std::thread::sleep(Duration::from_millis(50 + extra));
        self.in_flight.fetch_sub(1, Ordering::SeqCst);
        self.inner.restore(key, restore_keys, max)
    }
    fn save_with_modes(
        &self,
        key: &str,
        restore_keys: &[String],
        entries: &[iwci_vfs::Entry],
        modes: &[(std::path::PathBuf, u32)],
    ) -> Result<(), String> {
        self.inner
            .save_with_modes(key, restore_keys, entries, modes)
    }
}

/// A run against a slow store, with the runner's limits as given. Returns
/// the report, the jobs that ran and the most that ran at once.
fn run_looked_up(
    plan: &Plan,
    caches: &Arc<SlowCaches>,
    parallelism: usize,
    slots: Option<Arc<Slots>>,
    memory: Option<Arc<MemoryBudget>>,
) -> (RunReport, Vec<String>, usize) {
    let ws = FakeWorkspaces {
        builds: AtomicUsize::new(0),
        installs: AtomicUsize::new(0),
        fail: false,
        source: "a",
    };
    let exec = FakeExecutor {
        seen_env: Mutex::default(),
        seen_tools: Mutex::default(),
        order: Mutex::default(),
        running: AtomicUsize::new(0),
        most_at_once: AtomicUsize::new(0),
    };
    let options = Options {
        parallelism,
        changed_paths: None,
        base_env: Vec::new(),
        memory,
        caches: Some(caches.clone()),
        logs: None,
        slots,
        secrets: BTreeMap::new(),
        skip_task_cache: false,
        durations: None,
        split: None,
        helping: None,
        inflight: None,
        machines: None,
        spill: None,
        remote_cache: None,
        downloads: None,
        cancel: None,
        access: Default::default(),
    };
    let report = run(
        plan,
        &ws,
        &FakeTools,
        &exec,
        &FakeCommitter(Mutex::default()),
        &options,
    );
    let ran = ran(&exec);
    (report, ran, exec.most_at_once.load(Ordering::SeqCst))
}

const SIXTEEN: &str = "name: x\njobs:\n  t:\n    using: builtin:slow@1\n    matrix: [a, b, c, d, e, f, g, h, i, j, k, l, m, n, o, p]\n    task-cache: true\n";

#[test]
fn task_cache_lookups_overlap_beyond_the_jobs_that_may_run() {
    let p = plan(SIXTEEN);
    let store = Arc::new(SlowCaches::default());
    // Cold: sixteen misses looked up together, then run two at a time.
    let (first, ran, most_running) = run_looked_up(&p, &store, 2, None, None);
    assert!(first.passed(), "{:#?}", first.jobs);
    assert_eq!(ran.len(), 16);
    assert!(most_running <= 2, "{most_running} jobs ran at once");
    let looked_up = store.most_at_once.load(Ordering::SeqCst);
    assert!(
        looked_up > 2,
        "only {looked_up} lookups were in flight at once with parallelism 2"
    );
    assert!(looked_up <= LOOKUPS);

    // Warm: sixteen hits, as many at once, and nothing runs.
    store.most_at_once.store(0, Ordering::SeqCst);
    let (second, ran, _) = run_looked_up(&p, &store, 2, None, None);
    assert!(second.passed() && ran.is_empty(), "{ran:?}");
    assert!(second.jobs.iter().all(|j| j.cached));
    assert!(store.most_at_once.load(Ordering::SeqCst) > 2);
    // Matrix order, however the lookups finished.
    let ids: Vec<&str> = second.jobs.iter().map(|j| j.id.as_str()).collect();
    let mut sorted = ids.clone();
    sorted.sort();
    assert_eq!(ids, sorted);
}

#[test]
fn a_hit_takes_no_slot_and_no_memory() {
    let p = plan(
        "name: x\njobs:\n  lib:\n    using: builtin:art-write@1\n    matrix: [a, b, c]\n    artifacts: [dist]\n    memory: 1GiB\n    task-cache: true\n  check:\n    using: builtin:art-read@1\n    needs: [lib]\n    memory: 1GiB\n    task-cache: true\n",
    );
    let store = Arc::new(SlowCaches::default());
    let (first, ran, _) = run_looked_up(&p, &store, 4, None, None);
    assert!(first.passed(), "{:#?}", first.jobs);
    assert_eq!(ran.len(), 4);

    // Every slot of the runner is taken by other runs, and so is all of
    // its memory: a job that had to run would wait for ever. Hits do not.
    let slots = Arc::new(Slots::new(1));
    let _held = slots.acquire(1);
    let budget = Arc::new(MemoryBudget::new(1 << 30));
    assert!(budget.try_take(1 << 30));
    let (second, ran, _) = run_looked_up(&p, &store, 4, Some(slots.clone()), Some(budget.clone()));
    assert!(second.passed(), "{:#?}", second.jobs);
    assert!(ran.is_empty(), "{ran:?}");
    assert_eq!(second.jobs.len(), 4);
    assert!(second.jobs.iter().all(|j| j.cached && j.memory_mib == 0));
    assert_eq!(stdout_of(&second, "check"), stdout_of(&first, "check"));
    assert_eq!(slots.free(), 0, "the held slot is the only one in use");
    assert_eq!(budget.used(), 1 << 30, "nothing was taken or given back");
}

#[test]
fn a_miss_is_looked_up_once_runs_once_and_saves_under_the_key_it_looked_up() {
    // One worker, and `after` waits on a job whose lookup is in flight
    // with nothing queued and nothing running: that is not a stuck run.
    let p = plan(
        "name: x\njobs:\n  t:\n    using: builtin:print@1\n    task-cache: true\n  after:\n    using: builtin:ok@1\n    needs: [t]\n",
    );
    let store = Arc::new(SlowCaches::default());
    let (first, ran, _) = run_looked_up(&p, &store, 1, None, None);
    assert!(first.passed(), "{:#?}", first.jobs);
    assert_eq!(ran, ["t", "after"]);
    let asked = store.asked.lock().unwrap().clone();
    let saved = store.inner.saved.lock().unwrap().clone();
    assert_eq!(asked.len(), 1, "looked up once: {asked:?}");
    assert_eq!(saved, asked, "saved under the key that missed");
    let t = first.jobs.iter().find(|j| j.id == "t").unwrap();
    assert_eq!(t.caches.len(), 2, "{:?}", t.caches);
    assert!(t.caches[0].ends_with(": miss"), "{:?}", t.caches);
    assert!(t.caches[1].contains(": saved "), "{:?}", t.caches);
    assert!(!t.cached);

    // An entry that cannot be used: the same, with the line saying why.
    store
        .inner
        .entries
        .lock()
        .unwrap()
        .insert(asked[0].clone(), Vec::new());
    let (second, ran, _) = run_looked_up(&p, &store, 1, None, None);
    assert!(second.passed(), "{:#?}", second.jobs);
    assert_eq!(ran, ["t", "after"]);
    assert_eq!(
        *store.asked.lock().unwrap(),
        [asked[0].clone(), asked[0].clone()],
        "one more lookup, of the same key"
    );
    assert_eq!(
        *store.inner.saved.lock().unwrap(),
        [asked[0].clone(), asked[0].clone()]
    );
    let t = second.jobs.iter().find(|j| j.id == "t").unwrap();
    assert!(
        t.caches[0].contains("could not use the entry") && t.caches[1].contains(": saved "),
        "{:?}",
        t.caches
    );

    // And now it hits.
    let (third, ran, _) = run_looked_up(&p, &store, 1, None, None);
    assert_eq!(ran, ["after"]);
    assert!(cached(&third, "t"));
}

#[test]
fn a_downstream_key_reads_the_artifacts_its_upstream_replayed() {
    let p = plan(
        "name: x\njobs:\n  lib:\n    using: builtin:art-write@1\n    artifacts: [dist]\n    task-cache: true\n  check:\n    using: builtin:art-read@1\n    needs: [lib]\n    task-cache: true\n",
    );
    let store = Arc::new(SlowCaches::default());
    run_looked_up(&p, &store, 4, None, None);
    let keys = store.inner.saved.lock().unwrap().clone();
    let (lib_key, check_key) = (keys[0].clone(), keys[1].clone());
    assert!(lib_key.starts_with("task/lib/") && check_key.starts_with("task/check/"));

    // `lib` is replayed, and `check` asks for the key it saved under when
    // `lib` really ran: the replayed artifacts are in it, byte for byte.
    store.asked.lock().unwrap().clear();
    let (second, ran, _) = run_looked_up(&p, &store, 4, None, None);
    assert!(ran.is_empty(), "{ran:?}");
    assert!(cached(&second, "lib") && cached(&second, "check"));
    assert_eq!(
        *store.asked.lock().unwrap(),
        [lib_key.clone(), check_key.clone()]
    );

    // The entry `lib` replays now holds other bytes: `check` is handed
    // them, so it asks for another key, misses and runs.
    for entry in store
        .inner
        .entries
        .lock()
        .unwrap()
        .get_mut(&lib_key)
        .unwrap()
    {
        if let Entry::File { path, data } = entry
            && path.starts_with("/app/dist")
        {
            *data = b"rebuilt differently".to_vec().into();
        }
    }
    store.asked.lock().unwrap().clear();
    let (third, ran, _) = run_looked_up(&p, &store, 4, None, None);
    assert!(third.passed(), "{:#?}", third.jobs);
    assert_eq!(ran, ["check"]);
    let asked = store.asked.lock().unwrap().clone();
    assert_eq!(asked[0], lib_key);
    assert!(asked[1].starts_with("task/check/") && asked[1] != check_key);
}

#[test]
fn the_order_lookups_answer_in_does_not_reach_a_downstream_key() {
    let p = plan(
        "name: x\njobs:\n  lib:\n    using: builtin:art-write@1\n    matrix: [a, b, c]\n    artifacts: [dist]\n    task-cache: true\n  check:\n    using: builtin:art-read@1\n    needs: [lib]\n    task-cache: true\n",
    );
    let store = Arc::new(SlowCaches::default());
    let (first, _, _) = run_looked_up(&p, &store, 4, None, None);
    assert!(first.passed(), "{:#?}", first.jobs);
    let check_key = store.inner.saved.lock().unwrap()[3].clone();
    assert!(check_key.starts_with("task/check/"), "{check_key}");
    let lib_ids: Vec<String> = first.jobs[..3].iter().map(|j| j.id.clone()).collect();
    for last in [0, 2] {
        // The entry of `last` answers after the other two.
        let slow: &'static str = Box::leak(format!("task/{}/", lib_ids[last]).into_boxed_str());
        *store.slowest.lock().unwrap() = Some(slow);
        store.asked.lock().unwrap().clear();
        let (again, ran, _) = run_looked_up(&p, &store, 4, None, None);
        assert!(ran.is_empty(), "{ran:?}");
        assert!(cached(&again, "check"));
        assert_eq!(store.asked.lock().unwrap().last(), Some(&check_key));
    }
}

#[test]
fn a_checkout_that_fails_errors_every_task_cached_job_without_a_lookup() {
    let p = plan(SIXTEEN);
    let store = Arc::new(SlowCaches::default());
    let (report, exec, _, _) = run_with(&p, None, true, None, Some(store.clone()));
    assert_eq!(report.jobs.len(), 16);
    for job in &report.jobs {
        assert!(
            matches!(&job.status, Status::Error { message } if message == "workspace did not build: lockfile missing"),
            "{:?}",
            job.status
        );
    }
    assert!(ran(&exec).is_empty());
    assert!(store.asked.lock().unwrap().is_empty());
}

#[test]
fn services_get_their_own_env_and_secrets_and_a_failed_one_fails_the_job_masked() {
    let p = plan(
        r#"name: x
jobs:
  a:
    using: builtin:ok@1
    env: { JOB_ONLY: "1" }
    services:
      db:
        using: env:postgres@18
        run: pglite
        env:
          PASSWORD: ${{ secrets.DB_PASSWORD }}
          GONE: ${{ secrets.NOPE }}
  b:
    using: builtin:ok@1
    services:
      db:
        using: builtin:unready@1
        env: { PASSWORD: "${{ secrets.DB_PASSWORD }}" }
"#,
    );
    let secrets = BTreeMap::from([("DB_PASSWORD".to_string(), "s3cret-pass".to_string())]);
    let (report, exec, _, _) = run_full(&p, None, false, None, None, secrets);

    let seen = exec.seen_env.lock().unwrap();
    let env = &seen["a/db"];
    let get = |k: &str| env.iter().find(|(n, _)| n == k).map(|(_, v)| v.as_str());
    assert_eq!(get("PASSWORD"), Some("s3cret-pass"));
    assert_eq!(get("GONE"), Some(""));
    // The runner's variables, but nothing of the job's.
    assert_eq!(get("IWCI"), Some("1"));
    assert_eq!(get("IWCI_JOB"), Some("a"));
    assert_eq!(get("JOB_ONLY"), None);
    assert_eq!(get("IWCI_OUTPUT"), None);
    assert_eq!(
        exec.seen_tools.lock().unwrap()["a/db"],
        vec!["env:postgres@18".to_string()]
    );
    let a = report.jobs.iter().find(|j| j.id == "a").unwrap();
    assert_eq!(a.status, Status::Passed);
    assert!(
        a.notes
            .iter()
            .any(|n| n.contains("service `db`") && n.contains("`GONE`")),
        "{:?}",
        a.notes
    );

    // A service that is never ready fails the job, naming it, and the
    // secret in its environment is masked in the reason and the log.
    match status(&report, "b") {
        Status::Failed { reason } => {
            assert!(reason.starts_with("service `db` was not ready"), "{reason}");
            assert!(reason.contains("PASSWORD=***"), "{reason}");
        }
        other => panic!("{other:?}"),
    }
    let b = report.jobs.iter().find(|j| j.id == "b").unwrap();
    let execution = b.execution.as_ref().unwrap();
    assert!(execution.stderr.contains("[service db] "), "{execution:?}");
    assert!(
        !serde_json::to_string(&report)
            .unwrap()
            .contains("s3cret-pass"),
        "a secret reached the report: {}",
        serde_json::to_string(&report).unwrap()
    );
}

#[test]
fn a_service_is_part_of_a_task_cache_key() {
    let job = |services: &str| {
        plan(&format!(
            "name: x\njobs:\n  a:\n    using: builtin:ok@1\n    task-cache: true\n{services}"
        ))
    };
    let key = |p: &Plan| {
        let ws = &p.workspaces[0];
        let snapshot = SnapshotBuilder::new();
        snapshot
            .write(
                format!("{}/src/a.ts", ws.clone.as_ref().unwrap().into),
                b"a",
            )
            .unwrap();
        let locks = LockIndexes::new(ws);
        task_cache_key(p.job("a").unwrap(), p, &snapshot.freeze(), &locks, &[], &[]).unwrap()
    };
    let none = job("");
    let with = job("    services: { db: { using: env:postgres@18, run: pglite } }\n");
    let other = job("    services: { db: { using: env:postgres@18, run: 'pglite -x' } }\n");
    assert_ne!(key(&none), key(&with));
    assert_ne!(key(&with), key(&other));
    // A job without services keeps the key it had before they existed.
    assert_eq!(key(&none), key(&job("    services: false\n")));
}

/// Keeps what a run's jobs upload, as the store adapter would.
#[derive(Default)]
struct FakeDownloads {
    uploads: Mutex<Vec<(String, PendingDownload, u64)>>,
}

impl Downloads for FakeDownloads {
    fn upload(
        &self,
        job: &str,
        files: Vec<PendingDownload>,
        retention_secs: u64,
    ) -> (Vec<DownloadedFile>, Vec<String>) {
        let mut kept = Vec::new();
        for file in files {
            kept.push(DownloadedFile {
                path: file.path.clone(),
                size: file.data.len() as u64,
                sha256: String::new(),
                content_type: String::new(),
                expires_at: retention_secs,
                key: format!("artifacts/o/r/run/{}", kept.len()),
                masked: file.masked,
            });
            self.uploads
                .lock()
                .unwrap()
                .push((job.to_string(), file, retention_secs));
        }
        (kept, vec!["one more thing".into()])
    }
}

fn run_downloads(
    yaml: &str,
    secrets: BTreeMap<String, String>,
    store: Option<Arc<FakeDownloads>>,
) -> RunReport {
    let p = plan(yaml);
    let ws = FakeWorkspaces {
        builds: AtomicUsize::new(0),
        installs: AtomicUsize::new(0),
        fail: false,
        source: "a",
    };
    let exec = FakeExecutor {
        seen_env: Mutex::default(),
        seen_tools: Mutex::default(),
        order: Mutex::default(),
        running: AtomicUsize::new(0),
        most_at_once: AtomicUsize::new(0),
    };
    let options = Options {
        parallelism: 2,
        changed_paths: None,
        base_env: Vec::new(),
        memory: None,
        caches: None,
        logs: None,
        slots: None,
        secrets,
        skip_task_cache: false,
        durations: None,
        split: None,
        helping: None,
        inflight: None,
        machines: None,
        spill: None,
        remote_cache: None,
        downloads: store.map(|s| s as Arc<dyn Downloads>),
        cancel: None,
        access: Default::default(),
    };
    run(
        &p,
        &ws,
        &FakeTools,
        &exec,
        &FakeCommitter(Mutex::default()),
        &options,
    )
}

#[test]
fn downloads_are_masked_text_and_unmasked_binaries() {
    let store = Arc::new(FakeDownloads::default());
    let secret = "hunter2-download-value";
    let report = run_downloads(
        "name: x\njobs:\n  a:\n    using: builtin:dl-write@1\n    env: { TOKEN: \"${{ secrets.TOKEN }}\" }\n    downloads: { paths: [out, /tmp/core.txt, src], retention: 2d }\n",
        BTreeMap::from([("TOKEN".to_string(), secret.to_string())]),
        Some(store.clone()),
    );
    let job = &report.jobs[0];
    assert_eq!(job.status, Status::Passed, "{job:?}");
    let uploads = store.uploads.lock().unwrap();
    // Only what the job wrote: not the checkout's own `src/a.ts`.
    let mut paths: Vec<&str> = uploads.iter().map(|(_, f, _)| f.path.as_str()).collect();
    paths.sort_unstable();
    assert_eq!(paths, ["/tmp/core.txt", "out/blob.bin", "out/report.txt"]);
    assert!(uploads.iter().all(|(j, _, r)| j == "a" && *r == 2 * 86_400));
    let file = |p: &str| &uploads.iter().find(|(_, f, _)| f.path == p).unwrap().1;
    // The text file never reaches the store with the secret in it.
    let text = file("out/report.txt");
    assert!(text.masked);
    assert_eq!(text.data, b"ok\ntoken=***\n");
    assert!(
        !uploads
            .iter()
            .any(|(_, f, _)| f.masked && String::from_utf8_lossy(&f.data).contains(secret))
    );
    // A binary file is uploaded as it is, which the docs say plainly.
    let blob = file("out/blob.bin");
    assert!(!blob.masked);
    assert!(blob.data.ends_with(secret.as_bytes()));
    // The report lists them and never holds the secret.
    assert_eq!(job.downloads.len(), 3);
    assert!(!serde_json::to_string(&report).unwrap().contains(secret));
    assert!(
        job.notes
            .iter()
            .any(|n| n.starts_with("downloads: kept 3 of 3 file(s)")),
        "{:?}",
        job.notes
    );
    assert!(job.notes.iter().any(|n| n == "downloads: one more thing"));
}

#[test]
fn downloads_follow_when_and_say_when_nothing_keeps_them() {
    // A failure keeps nothing by default...
    let store = Arc::new(FakeDownloads::default());
    let report = run_downloads(
        "name: x\njobs:\n  a:\n    using: builtin:dl-write-fail@1\n    downloads: [out]\n",
        BTreeMap::new(),
        Some(store.clone()),
    );
    assert!(matches!(report.jobs[0].status, Status::Failed { .. }));
    assert!(store.uploads.lock().unwrap().is_empty());
    assert!(report.jobs[0].downloads.is_empty());
    // ...unless `when:` says so, and then a pass keeps nothing.
    let report = run_downloads(
        "name: x\njobs:\n  a:\n    using: builtin:dl-write-fail@1\n    downloads: { paths: [out], when: failure }\n  b:\n    using: builtin:dl-write@1\n    downloads: { paths: [out], when: failure }\n  c:\n    using: builtin:dl-write@1\n    downloads: { paths: [out], when: always }\n",
        BTreeMap::new(),
        Some(store.clone()),
    );
    let jobs: std::collections::BTreeSet<String> = store
        .uploads
        .lock()
        .unwrap()
        .iter()
        .map(|(j, _, _)| j.clone())
        .collect();
    assert_eq!(jobs.into_iter().collect::<Vec<_>>(), ["a", "c"]);
    assert!(
        report
            .jobs
            .iter()
            .find(|j| j.id == "b")
            .unwrap()
            .downloads
            .is_empty()
    );
    // A path the job wrote nothing under, and a runner with no store.
    let report = run_downloads(
        "name: x\njobs:\n  a:\n    using: builtin:ok@1\n    downloads: [out]\n  b:\n    using: builtin:dl-write@1\n    downloads: [out]\n",
        BTreeMap::new(),
        None,
    );
    let notes = |id: &str| {
        report
            .jobs
            .iter()
            .find(|j| j.id == id)
            .unwrap()
            .notes
            .clone()
    };
    assert!(notes("a").contains(&"downloads: nothing under its `downloads:` paths".to_string()));
    assert!(notes("b").contains(&"downloads: this runner keeps no downloads".to_string()));
}

#[test]
fn a_cancelled_run_stops_what_runs_and_starts_nothing_more() {
    // One job at a time: `a` heads the longest chain so it runs first, and
    // `b` is queued behind it when it cancels the run.
    let plan = iwci_spec::parse(
        "name: x\njobs:\n  b: { using: builtin:ok@1, args: [] }\n  a: { using: builtin:cancel-run@1, args: [] }\n  c: { using: builtin:ok@1, args: [], needs: [a] }\n  d: { using: builtin:ok@1, args: [], needs: [a], if: 'always()' }\n",
        &Context::default(),
    )
    .unwrap();
    let ws = FakeWorkspaces {
        builds: AtomicUsize::new(0),
        installs: AtomicUsize::new(0),
        fail: false,
        source: "a",
    };
    let exec = FakeExecutor {
        seen_env: Mutex::default(),
        seen_tools: Mutex::default(),
        order: Mutex::default(),
        running: AtomicUsize::new(0),
        most_at_once: AtomicUsize::new(0),
    };
    let events = Arc::new(Mutex::new(Vec::<LogEvent>::new()));
    let sink = events.clone();
    let memory = Arc::new(MemoryBudget::new(8 << 30));
    let options = Options {
        parallelism: 1,
        changed_paths: None,
        base_env: vec![],
        memory: Some(memory.clone()),
        caches: None,
        logs: Some(Arc::new(move |e| sink.lock().unwrap().push(e))),
        slots: None,
        secrets: BTreeMap::new(),
        skip_task_cache: false,
        durations: None,
        split: None,
        helping: None,
        inflight: None,
        machines: None,
        spill: None,
        remote_cache: None,
        downloads: None,
        cancel: Some(iwci_runtime::Cancel::new()),
        access: Default::default(),
    };
    let report = run(
        &plan,
        &ws,
        &FakeTools,
        &exec,
        &FakeCommitter(Mutex::default()),
        &options,
    );
    assert_eq!(*exec.order.lock().unwrap(), vec!["a".to_string()]);
    assert!(!report.passed());
    let cancelled = Status::Cancelled {
        reason: CANCELLED_REASON.into(),
    };
    for id in ["a", "b", "c", "d"] {
        assert_eq!(status(&report, id), &cancelled, "{id}");
    }
    let job = |id: &str| report.jobs.iter().find(|j| j.id == id).unwrap();
    assert!(job("a").execution.as_ref().unwrap().cancelled);
    assert!(job("b").execution.is_none(), "never started");
    assert!(job("c").execution.is_none() && job("d").execution.is_none());
    assert_eq!(memory.used(), 0, "every reservation is given back");
    let finished: Vec<String> = events
        .lock()
        .unwrap()
        .iter()
        .filter_map(|e| match e {
            LogEvent::JobFinished { job, status, .. } => Some(format!("{job}={status}")),
            _ => None,
        })
        .collect();
    assert_eq!(finished.len(), 4, "{finished:?}");
    assert!(
        finished.iter().all(|f| f.ends_with("=cancelled")),
        "{finished:?}"
    );
    let json = serde_json::to_value(job("b")).unwrap();
    assert_eq!(json["status"], "cancelled");
    assert_eq!(json["reason"], CANCELLED_REASON);
}

#[test]
fn a_held_budget_starts_no_more_jobs_and_lets_the_running_one_finish() {
    // One job at a time: `a` heads the longest chain so it runs first, `b`
    // waits behind it, and `c` needs `a`. The runner holds its budget to
    // restart while `a` runs (#1135): `a` finishes, nothing else starts,
    // and the run ends at once instead of waiting for the rest. `a` waits
    // at the gate until the budget is held: a job that ran for 50 ms could
    // start and end before the thread holding the budget saw it, and that
    // thread then waited for it forever.
    let plan = iwci_spec::parse(
        "name: x\njobs:\n  b: { using: builtin:ok@1, args: [] }\n  a: { using: builtin:gate@1, args: [] }\n  c: { using: builtin:ok@1, args: [], needs: [a] }\n",
        &Context::default(),
    )
    .unwrap();
    let ws = FakeWorkspaces {
        builds: AtomicUsize::new(0),
        installs: AtomicUsize::new(0),
        fail: false,
        source: "a",
    };
    let exec = Gated::new();
    let memory = Arc::new(MemoryBudget::new(8 << 30));
    let options = Options {
        parallelism: 1,
        changed_paths: None,
        base_env: vec![],
        memory: Some(memory.clone()),
        caches: None,
        logs: None,
        slots: None,
        secrets: BTreeMap::new(),
        skip_task_cache: false,
        durations: None,
        split: None,
        helping: None,
        inflight: None,
        machines: None,
        spill: None,
        remote_cache: None,
        downloads: None,
        cancel: Some(iwci_runtime::Cancel::new()),
        access: Default::default(),
    };
    let reason = "the runner is restarting (out-of-memory lost 3 V8 isolates); run it again";
    let report = std::thread::scope(|scope| {
        let _unstick = OnPanic(|| exec.open());
        let running = scope.spawn(|| {
            run(
                &plan,
                &ws,
                &FakeTools,
                &exec,
                &FakeCommitter(Mutex::default()),
                &options,
            )
        });
        eventually("`a` to start", || !exec.ran().is_empty());
        memory.hold(reason);
        exec.open();
        running.join().unwrap()
    });
    assert_eq!(exec.ran(), vec!["a".to_string()]);
    assert_eq!(status(&report, "a"), &Status::Passed);
    let held = Status::Cancelled {
        reason: reason.into(),
    };
    for id in ["b", "c"] {
        assert_eq!(status(&report, id), &held, "{id}");
        let job = report.jobs.iter().find(|j| j.id == id).unwrap();
        assert!(job.execution.is_none(), "{id} never started");
    }
    assert!(!report.passed());
    assert_eq!(memory.used(), 0, "every reservation is given back");
    assert_eq!(memory.waiting(), 0);
}

#[test]
fn a_run_on_a_held_budget_starts_nothing_and_says_why_when_cancelled() {
    // A run admitted before the hold, with nothing started yet: every job
    // reports the hold. A run the restart then cancels says the same.
    let plan = iwci_spec::parse(
        "name: x\njobs:\n  a: { using: builtin:ok@1, args: [] }\n  b: { using: builtin:ok@1, args: [], needs: [a] }\n",
        &Context::default(),
    )
    .unwrap();
    let exec = FakeExecutor {
        seen_env: Mutex::default(),
        seen_tools: Mutex::default(),
        order: Mutex::default(),
        running: AtomicUsize::new(0),
        most_at_once: AtomicUsize::new(0),
    };
    let memory = Arc::new(MemoryBudget::new(8 << 30));
    let reason = "the runner is restarting (out-of-memory lost 8 V8 isolates); run it again";
    memory.hold(reason);
    memory.hold("a later reason is not kept");
    let cancel = iwci_runtime::Cancel::new();
    cancel.cancel();
    let ws = FakeWorkspaces {
        builds: AtomicUsize::new(0),
        installs: AtomicUsize::new(0),
        fail: false,
        source: "a",
    };
    for cancel in [None, Some(cancel)] {
        let options = Options {
            parallelism: 2,
            changed_paths: None,
            base_env: vec![],
            memory: Some(memory.clone()),
            caches: None,
            logs: None,
            slots: None,
            secrets: BTreeMap::new(),
            skip_task_cache: false,
            durations: None,
            split: None,
            helping: None,
            inflight: None,
            machines: None,
            spill: None,
            remote_cache: None,
            downloads: None,
            cancel,
            access: Default::default(),
        };
        let report = run(
            &plan,
            &ws,
            &FakeTools,
            &exec,
            &FakeCommitter(Mutex::default()),
            &options,
        );
        for id in ["a", "b"] {
            assert_eq!(
                status(&report, id),
                &Status::Cancelled {
                    reason: reason.into()
                },
                "{id}"
            );
        }
    }
    assert!(exec.order.lock().unwrap().is_empty());
    assert_eq!(ws.builds.load(Ordering::SeqCst), 0, "no workspace built");
    assert_eq!(memory.used(), 0);
}

#[test]
fn a_run_cancelled_before_it_starts_runs_nothing() {
    let plan = iwci_spec::parse(
        "name: x\njobs:\n  a: { using: builtin:ok@1, args: [] }\n  b: { using: builtin:ok@1, args: [], needs: [a] }\n",
        &Context::default(),
    )
    .unwrap();
    let exec = FakeExecutor {
        seen_env: Mutex::default(),
        seen_tools: Mutex::default(),
        order: Mutex::default(),
        running: AtomicUsize::new(0),
        most_at_once: AtomicUsize::new(0),
    };
    let cancel = iwci_runtime::Cancel::new();
    cancel.cancel();
    let options = Options {
        parallelism: 2,
        changed_paths: None,
        base_env: vec![],
        memory: None,
        caches: None,
        logs: None,
        slots: None,
        secrets: BTreeMap::new(),
        skip_task_cache: false,
        durations: None,
        split: None,
        helping: None,
        inflight: None,
        machines: None,
        spill: None,
        remote_cache: None,
        downloads: None,
        cancel: Some(cancel),
        access: Default::default(),
    };
    let ws = FakeWorkspaces {
        builds: AtomicUsize::new(0),
        installs: AtomicUsize::new(0),
        fail: false,
        source: "a",
    };
    let report = run(
        &plan,
        &ws,
        &FakeTools,
        &exec,
        &FakeCommitter(Mutex::default()),
        &options,
    );
    assert!(exec.order.lock().unwrap().is_empty());
    assert_eq!(ws.builds.load(Ordering::SeqCst), 0);
    assert!(
        report
            .jobs
            .iter()
            .all(|j| matches!(j.status, Status::Cancelled { .. }))
    );
}

/// A run with what the app lends it, and where its cloud jobs go; the live
/// log's events are collected.
fn run_access(
    plan: &Plan,
    access: RunAccess,
    secrets: BTreeMap<String, String>,
    caches: Option<Arc<dyn Caches>>,
    cancel: Option<iwci_runtime::Cancel>,
) -> (RunReport, FakeExecutor, Vec<LogEvent>) {
    let ws = FakeWorkspaces {
        builds: AtomicUsize::new(0),
        installs: AtomicUsize::new(0),
        fail: false,
        source: "a",
    };
    let exec = FakeExecutor {
        seen_env: Mutex::default(),
        seen_tools: Mutex::default(),
        order: Mutex::default(),
        running: AtomicUsize::new(0),
        most_at_once: AtomicUsize::new(0),
    };
    let events = Arc::new(Mutex::new(Vec::new()));
    let sink = events.clone();
    let options = Options {
        parallelism: 4,
        changed_paths: None,
        base_env: vec![("IWCI".into(), "1".into())],
        memory: None,
        caches,
        logs: Some(Arc::new(move |e| sink.lock().unwrap().push(e))),
        slots: None,
        secrets,
        skip_task_cache: false,
        durations: None,
        split: None,
        helping: None,
        inflight: None,
        machines: None,
        spill: None,
        remote_cache: None,
        downloads: None,
        cancel,
        access,
    };
    let report = run(
        plan,
        &ws,
        &FakeTools,
        &exec,
        &FakeCommitter(Mutex::default()),
        &options,
    );
    let events = events.lock().unwrap().clone();
    (report, exec, events)
}

const KUBE_TOKEN: &str = "kube-token-hunter2";
const KEY_LINE: &str = "b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQ";
const DB_URL: &str = "postgres://ci:db-pass-hunter2@db.internal/app";
const R2_SECRET: &str = "r2-secret-hunter2";

fn lent() -> Arc<crate::lent::Lent> {
    let lent: crate::lent::Lent = serde_json::from_value(serde_json::json!({
        "connections": {
            "Production cluster": {
                "env": { "KUBECONFIG": [{ "text": "/root/.kube/config" }] },
                "files": [{ "path": "/root/.kube/config", "content": [
                    { "text": "apiVersion: v1\nusers:\n- user:\n    token: " },
                    { "secret": KUBE_TOKEN }
                ] }]
            },
            "staging": { "refused": "staging is not lent to CI for acme/web on feature/x" }
        },
        "ssh-keys": {
            "deploy": { "files": [
                { "path": "/root/.ssh/id_deploy", "content": format!(
                    "-----BEGIN OPENSSH PRIVATE KEY-----\n{KEY_LINE}\n-----END OPENSSH PRIVATE KEY-----\n"
                ) },
                { "path": "/root/.ssh/config", "mode": "644", "content": [{ "text": "Host *\n  IdentityFile /root/.ssh/id_deploy" }] }
            ] }
        },
        "resources": {
            "prod-db": { "outputs": { "url": DB_URL } },
            "r2": { "env": { "AWS_ACCESS_KEY_ID": "r2-id", "AWS_SECRET_ACCESS_KEY": R2_SECRET } }
        }
    }))
    .unwrap();
    lent.check().unwrap();
    Arc::new(lent)
}

fn trusted() -> RunAccess {
    RunAccess {
        lent: lent(),
        trusted: true,
        external: None,
    }
}

#[test]
fn lent_material_reaches_only_the_job_that_names_it_and_never_leaves_it() {
    let p = plan(
        r#"
name: x
jobs:
  deploy:
    using: builtin:lent@1
    connections: [Production cluster]
    ssh-keys: [deploy]
    env-from: [r2]
    env:
      DATABASE_URL: ${{ resources.prod-db.url }}
      AWS_ACCESS_KEY_ID: own-wins
    artifacts: [/root]
    cache: { key: root-ssh, paths: [/root/.ssh] }
    changes: fail
  after:
    using: builtin:lent@1
    needs: [deploy]
"#,
    );
    let caches = Arc::new(MemoryCaches::default());
    let (report, exec, events) =
        run_access(&p, trusted(), BTreeMap::new(), Some(caches.clone()), None);
    assert_eq!(status(&report, "deploy"), &Status::Passed, "{report:#?}");
    assert_eq!(status(&report, "after"), &Status::Passed);
    let env = exec.seen_env.lock().unwrap()["deploy"].clone();
    let get = |k: &str| env.iter().find(|(n, _)| n == k).map(|(_, v)| v.clone());
    assert_eq!(get("KUBECONFIG").as_deref(), Some("/root/.kube/config"));
    assert_eq!(get("DATABASE_URL").as_deref(), Some(DB_URL));
    assert_eq!(get("AWS_SECRET_ACCESS_KEY").as_deref(), Some(R2_SECRET));
    // The job's own `env:` wins over `env-from:`.
    assert_eq!(get("AWS_ACCESS_KEY_ID").as_deref(), Some("own-wins"));

    let deploy = report.jobs.iter().find(|j| j.id == "deploy").unwrap();
    let stdout = &deploy.execution.as_ref().unwrap().stdout;
    // The files are there with their modes; their secret parts are masked
    // in the log, their ordinary lines are not.
    assert!(
        stdout.contains("/root/.kube/config 600\napiVersion: v1"),
        "{stdout}"
    );
    assert!(stdout.contains("token: ***"), "{stdout}");
    // The key whole, as one value, before any of its lines alone.
    assert!(
        stdout.contains("/root/.ssh/id_deploy 600\n***\n"),
        "{stdout}"
    );
    assert!(stdout.contains("/root/.ssh/config 644\nHost *"), "{stdout}");
    assert!(!stdout.contains("PRIVATE KEY"), "{stdout}");
    assert!(stdout.contains("/root/.ssh dir 700"), "{stdout}");
    assert!(stdout.contains("DATABASE_URL=***") && stdout.contains("AWS_SECRET_ACCESS_KEY=***"));
    assert_eq!(deploy.access.connections[0].name, "Production cluster");

    // A job that names nothing gets nothing, not even as an artifact.
    let after = report.jobs.iter().find(|j| j.id == "after").unwrap();
    let after_out = &after.execution.as_ref().unwrap().stdout;
    assert!(
        after_out.contains("/root/.kube/config absent"),
        "{after_out}"
    );
    assert!(
        after_out.contains("/root/.ssh/id_deploy absent"),
        "{after_out}"
    );
    assert!(
        !exec.seen_env.lock().unwrap()["after"]
            .iter()
            .any(|(k, _)| k == "KUBECONFIG")
    );

    // Not a change, not an artifact, not in a cache: the job's own file
    // beside the key is.
    assert!(deploy.changes.is_empty());
    let saved = caches.entries.lock().unwrap()["root-ssh"].clone();
    let saved_paths: Vec<String> = saved
        .iter()
        .filter_map(|e| match e {
            iwci_vfs::Entry::File { path, .. } => Some(path.display().to_string()),
            _ => None,
        })
        .collect();
    assert_eq!(saved_paths, ["/root/.ssh/job-note"]);

    // Nothing secret anywhere a report or the live log goes.
    let everything = format!(
        "{}{}",
        serde_json::to_string(&report).unwrap(),
        serde_json::to_string(&events).unwrap()
    );
    for secret in [KUBE_TOKEN, KEY_LINE, DB_URL, R2_SECRET] {
        assert!(!everything.contains(secret), "{secret} leaked");
    }
}

const FILE_DB_URL: &str = "postgres://ci:file-db-hunter2@db.internal/app";
const FILE_STRIPE: &str = "stripe-file-hunter2";

#[test]
fn an_env_file_reaches_its_job_under_its_own_env_and_is_masked() {
    let p = plan(
        r#"
name: x
jobs:
  test:
    using: builtin:print@1
    env-file: { path: .infraenv, environment: staging }
    env:
      LOG_LEVEL: own-wins
  other:
    using: builtin:print@1
"#,
    );
    let key = p
        .template("test")
        .unwrap()
        .access
        .env_file
        .as_ref()
        .unwrap()
        .key();
    let lent: crate::lent::Lent = serde_json::from_value(serde_json::json!({
        "env-files": {
            key.clone(): {
                "env": {
                    "NODE_ENV": [{ "text": "staging" }],
                    "LOG_LEVEL": [{ "text": "debug" }],
                    "DATABASE_URL": FILE_DB_URL
                },
                "secrets": { "STRIPE_KEY": "STRIPE_SECRET_KEY" }
            }
        }
    }))
    .unwrap();
    lent.check().unwrap();
    let access = RunAccess {
        lent: Arc::new(lent),
        trusted: true,
        external: None,
    };
    let secrets = BTreeMap::from([("STRIPE_SECRET_KEY".to_string(), FILE_STRIPE.to_string())]);
    let (report, exec, events) = run_access(&p, access, secrets, None, None);
    assert_eq!(status(&report, "test"), &Status::Passed, "{report:#?}");
    let env = exec.seen_env.lock().unwrap()["test"].clone();
    let get = |k: &str| env.iter().find(|(n, _)| n == k).map(|(_, v)| v.clone());
    assert_eq!(get("NODE_ENV").as_deref(), Some("staging"));
    assert_eq!(get("DATABASE_URL").as_deref(), Some(FILE_DB_URL));
    assert_eq!(get("STRIPE_KEY").as_deref(), Some(FILE_STRIPE));
    // The job's own `env:` wins over the file.
    assert_eq!(get("LOG_LEVEL").as_deref(), Some("own-wins"));
    assert!(
        !exec.seen_env.lock().unwrap()["other"]
            .iter()
            .any(|(k, _)| k == "DATABASE_URL" || k == "STRIPE_KEY")
    );

    let test = report.jobs.iter().find(|j| j.id == "test").unwrap();
    let stdout = &test.execution.as_ref().unwrap().stdout;
    assert!(stdout.contains("DATABASE_URL=***"), "{stdout}");
    assert!(stdout.contains("STRIPE_KEY=***"), "{stdout}");
    assert!(stdout.contains("NODE_ENV=staging"), "{stdout}");
    assert_eq!(
        test.access.env_file.as_ref().map(|f| f.path.as_str()),
        Some(".infraenv")
    );
    // Nothing secret anywhere a report or the live log goes.
    let everything = format!(
        "{}{}",
        serde_json::to_string(&report).unwrap(),
        serde_json::to_string(&events).unwrap()
    );
    for secret in [FILE_DB_URL, FILE_STRIPE] {
        assert!(!everything.contains(secret), "{secret} leaked");
    }

    // A CI secret the run does not have fails the job before it starts,
    // rather than leave the variable empty.
    let lent: crate::lent::Lent = serde_json::from_value(serde_json::json!({
        "env-files": { key: { "secrets": { "STRIPE_KEY": "STRIPE_SECRET_KEY" } } }
    }))
    .unwrap();
    let access = RunAccess {
        lent: Arc::new(lent),
        trusted: true,
        external: None,
    };
    let (report, exec, _) = run_access(&p, access, BTreeMap::new(), None, None);
    match status(&report, "test") {
        Status::Failed { reason } => {
            assert!(reason.contains("not a CI secret"), "{reason}")
        }
        other => panic!("{other:?}"),
    }
    assert_eq!(ran(&exec), ["other"]);
}

/// What a secret file's plaintext holds, and its canary.
const SECRET_CANARY: &str = "pw-canary-1234";
const SECRET_YAML: &str = "database:\n  password: pw-canary-1234\n  port: 5432\n";
const SECRET_POINTER: &[u8] = b"iwsecret pointer v1\n";

/// A clone with the committed pointer of `config/prod.yaml`, and a
/// directory link the commit made out of the clone.
struct SecretWorkspace;

impl Workspaces for SecretWorkspace {
    fn build(&self, spec: &WorkspaceSpec) -> Result<BuiltWorkspace, String> {
        let b = SnapshotBuilder::new();
        if let Some(c) = &spec.clone {
            b.write(format!("{}/src/a.ts", c.into), b"a").unwrap();
            b.write(format!("{}/config/prod.yaml", c.into), SECRET_POINTER)
                .unwrap();
            b.symlink(format!("{}/linked", c.into), "/root").unwrap();
        }
        Ok(BuiltWorkspace {
            snapshot: b.freeze(),
            env: vec![],
            warnings: vec![],
            installs: vec![],
            path: vec![],
        })
    }
}

type SeenFile = (Vec<u8>, Option<u32>);

/// Reads `config/prod.yaml` and lets it out every way a job's text
/// leaves: the live log, stdout and stderr, `$IWCI_OUTPUT`, a text
/// download, and (`errs`) the runner's error. `commits` edits the file;
/// `after` only records what it sees.
#[derive(Default)]
struct SecretReader {
    /// By job: what `config/prod.yaml` held and its mode.
    seen: Mutex<HashMap<String, SeenFile>>,
    ran: Mutex<Vec<String>>,
}

impl Executor<String> for SecretReader {
    fn execute(
        &self,
        _tool: &String,
        _path_tools: &[Arc<String>],
        _services: &[ServiceRun<'_, String>],
        _action: &Action,
        inv: Invocation<'_>,
    ) -> Result<Execution, String> {
        let id = inv.job.id.clone();
        self.ran.lock().unwrap().push(id.clone());
        let path = "/app/config/prod.yaml";
        let data = inv.fs.read(path).unwrap_or_default();
        let mode = inv.fs.modes().get(std::path::Path::new(path));
        self.seen
            .lock()
            .unwrap()
            .insert(id.clone(), (data.clone(), mode));
        if id == "after" {
            return Ok(Execution::default());
        }
        let text = String::from_utf8_lossy(&data).into_owned();
        if let Some(log) = &inv.log {
            log(false, text.as_bytes());
            log(true, format!("cat: {text}").as_bytes());
        }
        if id == "errs" {
            return Err(format!("the tool crashed reading {text}"));
        }
        if id == "commits" {
            inv.fs
                .write(path, format!("{text}extra: line\n").as_bytes())
                .unwrap();
        }
        if id == "uses" {
            inv.fs
                .write(OUTPUT_PATH, format!("leak={SECRET_CANARY}\n").as_bytes())
                .unwrap();
        }
        inv.fs
            .write(
                "/tmp/report/report.txt",
                format!("read:\n{text}").as_bytes(),
            )
            .unwrap();
        Ok(Execution {
            exit_code: 0,
            stdout: text.clone(),
            stderr: format!("password was {SECRET_CANARY}\n"),
            ..Default::default()
        })
    }
}

fn secret_files_lent() -> crate::lent::Lent {
    use base64::Engine as _;
    let lent: crate::lent::Lent = serde_json::from_value(serde_json::json!({
        "secret-files": {
            "config/prod.yaml": {
                "content": base64::engine::general_purpose::STANDARD.encode(SECRET_YAML),
                "mode": "structured"
            },
            "linked/prod.yaml": {
                "content": base64::engine::general_purpose::STANDARD.encode(SECRET_YAML),
                "mode": "structured"
            },
            "config/refused.yaml": {
                "refused": "secret files are not lent to CI for acme/web on feature/x"
            }
        }
    }))
    .unwrap();
    lent.check().unwrap();
    lent
}

fn run_secret_files(
    yaml: &str,
    trusted: bool,
) -> (
    RunReport,
    SecretReader,
    Vec<LogEvent>,
    Arc<FakeDownloads>,
    FakeCommitter,
) {
    let p = plan(yaml);
    let exec = SecretReader::default();
    let events = Arc::new(Mutex::new(Vec::new()));
    let sink = events.clone();
    let downloads = Arc::new(FakeDownloads::default());
    let commits = FakeCommitter(Mutex::default());
    let options = Options {
        parallelism: 4,
        changed_paths: None,
        base_env: vec![],
        memory: None,
        caches: None,
        logs: Some(Arc::new(move |e| sink.lock().unwrap().push(e))),
        slots: None,
        secrets: BTreeMap::new(),
        skip_task_cache: false,
        durations: None,
        split: None,
        helping: None,
        inflight: None,
        machines: None,
        spill: None,
        remote_cache: None,
        downloads: Some(downloads.clone() as Arc<dyn Downloads>),
        cancel: None,
        access: RunAccess {
            lent: Arc::new(secret_files_lent()),
            trusted,
            external: None,
        },
    };
    let report = run(&p, &SecretWorkspace, &FakeTools, &exec, &commits, &options);
    let events = events.lock().unwrap().clone();
    (report, exec, events, downloads, commits)
}

const SECRET_FILES_PIPELINE: &str = r#"
name: x
jobs:
  uses:
    using: builtin:ok@1
    secret-files: [config/prod.yaml]
    changes: fail
    outputs: [leak]
    artifacts: [config]
    downloads: { paths: [/tmp/report, config], when: always }
  after:
    using: builtin:ok@1
    needs: [uses]
  commits:
    using: builtin:ok@1
    secret-files: [config/prod.yaml]
    changes: { commit: "chore: format" }
  errs:
    using: builtin:ok@1
    secret-files: [config/prod.yaml]
  unlent:
    using: builtin:ok@1
    secret-files: [config/missing.yaml]
  refused:
    using: builtin:ok@1
    secret-files: [config/refused.yaml]
  no-clone:
    using: builtin:ok@1
    clone: false
    secret-files: [config/prod.yaml]
  linked:
    using: builtin:ok@1
    secret-files: [linked/prod.yaml]
  plain:
    using: builtin:ok@1
"#;

#[test]
fn a_secret_file_reaches_its_job_in_the_clone_and_never_leaves_it() {
    let (report, exec, events, downloads, commits) = run_secret_files(SECRET_FILES_PIPELINE, true);
    let seen = exec.seen.lock().unwrap().clone();

    // The plaintext in place of the pointer, mode 0600, for the jobs that
    // name it; the pointer for every other job.
    assert_eq!(status(&report, "uses"), &Status::Passed, "{report:#?}");
    assert_eq!(seen["uses"], (SECRET_YAML.as_bytes().to_vec(), Some(0o600)));
    assert_eq!(seen["commits"].0, SECRET_YAML.as_bytes());
    assert_eq!(seen["plain"].0, SECRET_POINTER);
    // Not an artifact: the job after it gets the clone's pointer.
    assert_eq!(status(&report, "after"), &Status::Passed);
    assert_eq!(seen["after"].0, SECRET_POINTER);

    // Never a change, even rewritten: `changes: fail` passed above, and
    // there was nothing to commit.
    let uses = report.jobs.iter().find(|j| j.id == "uses").unwrap();
    assert!(uses.changes.is_empty(), "{:?}", uses.changes);
    let commit = report.jobs.iter().find(|j| j.id == "commits").unwrap();
    assert_eq!(commit.status, Status::Passed);
    assert!(commit.changes.is_empty() && commit.commit.is_none());
    assert!(commits.0.lock().unwrap().is_empty());

    // Downloads: only what the job wrote, masked; never the file itself.
    let uploads = downloads.uploads.lock().unwrap();
    let paths: Vec<&str> = uploads.iter().map(|(_, f, _)| f.path.as_str()).collect();
    assert_eq!(paths, ["/tmp/report/report.txt"]);
    let text = String::from_utf8_lossy(&uploads[0].1.data).into_owned();
    assert!(uploads[0].1.masked && text.contains("***"), "{text}");
    assert!(!text.contains(SECRET_CANARY), "{text}");

    // The runner's error is masked too.
    match status(&report, "errs") {
        Status::Error { message } => {
            assert!(message.contains("the tool crashed reading"), "{message}");
            assert!(!message.contains(SECRET_CANARY), "{message}");
        }
        other => panic!("{other:?}"),
    }
    assert_eq!(uses.outputs["leak"], "***");

    // A file the run was not lent, or was refused, fails its job before it
    // starts; so does one with no clone to write into, and one the commit
    // linked out of the clone.
    let reason = |id: &str| match status(&report, id) {
        Status::Failed { reason } => reason.clone(),
        other => panic!("{id}: {other:?}"),
    };
    assert_eq!(
        reason("unlent"),
        "secret file `config/missing.yaml` was not lent to this run"
    );
    assert_eq!(
        reason("refused"),
        "secret files are not lent to CI for acme/web on feature/x"
    );
    assert_eq!(
        reason("no-clone"),
        "secret files go into the repository's clone, and this job has none"
    );
    assert!(reason("linked").contains("behind a symbolic link"));
    let ran = exec.ran.lock().unwrap().clone();
    for id in ["unlent", "refused", "no-clone", "linked"] {
        assert!(!ran.contains(&id.to_string()), "{id} ran");
    }

    // Nothing of it anywhere a report or the live log goes: lines of the
    // file and its values, stdout, stderr, outputs and errors.
    let everything = format!(
        "{}{}",
        serde_json::to_string(&report).unwrap(),
        serde_json::to_string(&events).unwrap()
    );
    assert!(everything.contains("***"));
    for leaked in [SECRET_CANARY, "password: pw-canary"] {
        assert!(!everything.contains(leaked), "{leaked} leaked");
    }
    assert!(
        events.iter().any(|e| matches!(e, LogEvent::Output { .. })),
        "the live log was followed"
    );
}

#[test]
fn a_secret_file_is_never_lent_to_an_untrusted_run() {
    let (report, exec, _, downloads, _) = run_secret_files(SECRET_FILES_PIPELINE, false);
    for id in ["uses", "commits", "errs", "no-clone", "linked"] {
        match status(&report, id) {
            Status::Failed { reason } => assert_eq!(reason, crate::lent::UNTRUSTED, "{id}"),
            other => panic!("{id}: {other:?}"),
        }
    }
    assert_eq!(status(&report, "plain"), &Status::Passed);
    assert_eq!(exec.ran.lock().unwrap().clone(), ["plain"]);
    assert!(downloads.uploads.lock().unwrap().is_empty());
}

#[test]
fn a_name_the_app_refused_or_never_sent_fails_the_job_before_it_runs() {
    let p = plan(
        r#"
name: x
jobs:
  refused:
    using: builtin:lent@1
    connections: [staging]
  missing:
    using: builtin:lent@1
    ssh-keys: [nobody]
  output:
    using: builtin:lent@1
    env: { PW: "${{ resources.prod-db.password }}" }
  fine:
    using: builtin:lent@1
"#,
    );
    let (report, exec, _) = run_access(&p, trusted(), BTreeMap::new(), None, None);
    let reason = |id: &str| match status(&report, id) {
        Status::Failed { reason } => reason.clone(),
        other => panic!("{id}: {other:?}"),
    };
    assert_eq!(
        reason("refused"),
        "staging is not lent to CI for acme/web on feature/x"
    );
    assert_eq!(
        reason("missing"),
        "SSH key `nobody` was not lent to this run"
    );
    assert_eq!(
        reason("output"),
        "resource `prod-db` has no output `password` lent to this run"
    );
    assert_eq!(status(&report, "fine"), &Status::Passed);
    assert_eq!(ran(&exec), ["fine"]);
    for id in ["refused", "missing", "output"] {
        let job = report.jobs.iter().find(|j| j.id == id).unwrap();
        assert!(job.execution.is_none() && job.memory_mib == 0);
    }

    // An untrusted run is lent nothing, whatever it was sent.
    let p = plan(
        "name: x\njobs:\n  a: { using: builtin:lent@1, connections: [Production cluster] }\n  b: { using: builtin:lent@1, env: { U: \"${{ resources.prod-db.url }}\" } }\n",
    );
    let untrusted = RunAccess {
        trusted: false,
        ..trusted()
    };
    let (report, exec, _) = run_access(&p, untrusted, BTreeMap::new(), None, None);
    for id in ["a", "b"] {
        assert_eq!(
            status(&report, id),
            &Status::Failed {
                reason: crate::lent::UNTRUSTED.into()
            }
        );
    }
    assert!(ran(&exec).is_empty());
}

/// Drives a run's cloud jobs as the app would, through the registry the
/// server answers from.
fn executor(
    jobs: Arc<crate::external::ExternalJobs>,
    run: &'static str,
    act: impl FnOnce(&crate::external::ExternalJobs, serde_json::Value) + Send + 'static,
) -> std::thread::JoinHandle<()> {
    std::thread::spawn(move || {
        let until = Instant::now() + Duration::from_secs(20);
        let listed = loop {
            let list = jobs.list(run);
            if let Some(job) = list.into_iter().next() {
                break job;
            }
            assert!(Instant::now() < until, "no cloud job was handed over");
            std::thread::sleep(Duration::from_millis(10));
        };
        act(&jobs, listed);
    })
}

fn cloud_access(jobs: &Arc<crate::external::ExternalJobs>, run: &str) -> RunAccess {
    RunAccess {
        external: Some(Arc::new(crate::external::RunExternal {
            jobs: jobs.clone(),
            run: crate::external::RunInfo {
                run_id: run.into(),
                pipeline: ".infrawrench/ci/test.yml".into(),
                repo: "https://github.com/acme/web".into(),
                sha: "c0ffee".into(),
                branch: "main".into(),
                git_ref: "refs/heads/main".into(),
            },
        })),
        ..trusted()
    }
}

fn tar_of(files: &[(&str, &[u8])]) -> Vec<u8> {
    let mut tar = tar::Builder::new(Vec::new());
    for (path, data) in files {
        let mut header = tar::Header::new_gnu();
        header.set_size(data.len() as u64);
        header.set_mode(0o644);
        header.set_entry_type(tar::EntryType::Regular);
        tar.append_data(&mut header, path, *data).unwrap();
    }
    tar.into_inner().unwrap()
}

#[test]
fn a_cloud_job_is_claimed_logged_and_finished_by_its_executor_and_the_graph_carries_on() {
    let p = plan(
        r#"
name: x
jobs:
  build:
    using: builtin:art-write@1
    artifacts: [dist]
  image:
    cloud: { provider: gcp, kind: build, machine: e2-highcpu-8 }
    needs: [build]
    env:
      TOKEN: ${{ secrets.TOKEN }}
      DB: ${{ resources.prod-db.url }}
      PLAIN: plain-value
    run: docker build .
    outputs: [digest]
    artifacts: [dist/image]
    timeout: 20m
  after:
    using: builtin:art-read@1
    needs: [image]
"#,
    );
    let jobs = Arc::new(crate::external::ExternalJobs::new());
    let secret = "cloud-token-hunter2";
    let driver = executor(jobs.clone(), "r1", move |jobs, listed| {
        assert_eq!(listed["job"], "image");
        assert_eq!(listed["state"], "external");
        assert_eq!(listed["cloud"]["machine"], "e2-highcpu-8");
        assert_eq!(listed["commit"]["sha"], "c0ffee");
        assert_eq!(listed["pipeline"], ".infrawrench/ci/test.yml");
        // What anyone listing it sees holds no secret.
        let shown = listed.to_string();
        assert!(
            !shown.contains(secret) && !shown.contains(DB_URL),
            "{shown}"
        );
        let claim = jobs
            .claim("r1", "image", Some("aws ec2 i-0abc".into()))
            .unwrap();
        // A second executor cannot take it.
        assert_eq!(jobs.claim("r1", "image", None).unwrap_err().0, 409);
        assert_eq!(claim["env"]["TOKEN"], secret);
        assert_eq!(claim["env"]["DB"], DB_URL);
        assert_eq!(claim["env"]["PLAIN"], "plain-value");
        assert_eq!(claim["env"]["IWCI_JOB"], "image");
        let keys = claim["secret_env"].as_array().unwrap();
        assert!(keys.contains(&"TOKEN".into()) && keys.contains(&"DB".into()));
        assert!(!keys.contains(&"PLAIN".into()));
        assert_eq!(claim["clone"]["into"], "/app");
        assert_eq!(claim["timeout_secs"], 1200);
        let token = claim["claim"].as_str().unwrap().to_string();
        assert!(
            claim["inputs"]["url"]
                .as_str()
                .unwrap()
                .ends_with(&format!("/v1/runs/r1/jobs/image/inputs?claim={token}"))
        );
        // The inputs are the artifacts `build` kept, rooted at `/`.
        let inputs = jobs.inputs("r1", "image", &token).unwrap();
        let mut names = Vec::new();
        for entry in tar::Archive::new(&inputs[..]).entries().unwrap() {
            names.push(entry.unwrap().path().unwrap().display().to_string());
        }
        assert!(
            names.contains(&"app/dist/build.txt".to_string()),
            "{names:?}"
        );
        assert_eq!(jobs.inputs("r1", "image", "wrong").unwrap_err().0, 403);
        jobs.log(
            "r1",
            "image",
            &token,
            "stdout",
            &format!("token is {secret}\nhalf a "),
        )
        .unwrap();
        jobs.log("r1", "image", &token, "stdout", "line\n").unwrap();
        jobs.log("r1", "image", &token, "stderr", "").unwrap();
        // Outside its artifact paths, an upload is refused.
        let stray = tar_of(&[("root/.ssh/id_rsa", b"k")]);
        assert_eq!(
            jobs.upload("r1", "image", &token, &mut &stray[..])
                .unwrap_err()
                .0,
            400
        );
        let body = tar_of(&[("app/dist/image/sbom.json", b"{}")]);
        let up = jobs.upload("r1", "image", &token, &mut &body[..]).unwrap();
        assert_eq!(up["files"], 1);
        let finish: crate::external::Finish = serde_json::from_value(serde_json::json!({
            "claim": token,
            "status": "passed",
            "exit_code": 0,
            "output": format!("digest=sha256:{secret}"),
        }))
        .unwrap();
        jobs.finish("r1", "image", finish).unwrap();
        // Finished: the executor's next call says so, and it tears down.
        let (code, body) = jobs.log("r1", "image", &token, "stdout", "x").unwrap_err();
        assert_eq!((code, body["state"].as_str()), (409, Some("finished")));
    });
    let secrets = BTreeMap::from([("TOKEN".to_string(), secret.to_string())]);
    let (report, exec, events) = run_access(&p, cloud_access(&jobs, "r1"), secrets, None, None);
    driver.join().unwrap();
    assert!(report.passed(), "{report:#?}");
    let image = report.jobs.iter().find(|j| j.id == "image").unwrap();
    assert_eq!(image.tool, "cloud:gcp/build");
    assert_eq!(image.memory_mib, 0);
    let cloud = image.cloud.as_ref().unwrap();
    assert_eq!(cloud.executor.as_deref(), Some("aws ec2 i-0abc"));
    assert_eq!(image.outputs["digest"], "sha256:***");
    let execution = image.execution.as_ref().unwrap();
    assert_eq!(execution.stdout, "token is ***\nhalf a line\n");
    // The runner never ran it, and the job after it got its artifacts.
    assert_eq!(ran(&exec), ["build", "after"]);
    let after = report.jobs.iter().find(|j| j.id == "after").unwrap();
    assert_eq!(
        after.execution.as_ref().unwrap().stdout,
        "build.txt,sbom.json"
    );
    // The live log: handed over, then started on the claim, its lines
    // masked, then finished.
    let image_events: Vec<String> = events
        .iter()
        .filter_map(|e| match e {
            LogEvent::JobExternal { job, cloud, .. } if job == "image" => {
                Some(format!("external {}", cloud.provider))
            }
            LogEvent::JobStarted { job, .. } if job == "image" => Some("started".into()),
            LogEvent::Output { job, line, .. } if job == "image" => Some(format!("out {line}")),
            LogEvent::JobFinished { job, status, .. } if job == "image" => {
                Some(format!("finished {status}"))
            }
            _ => None,
        })
        .collect();
    assert_eq!(
        image_events,
        [
            "external gcp",
            "started",
            "out token is ***",
            "out half a line",
            "finished passed"
        ]
    );
    let everything = format!(
        "{}{}",
        serde_json::to_string(&report).unwrap(),
        serde_json::to_string(&events).unwrap()
    );
    assert!(!everything.contains(secret) && !everything.contains(DB_URL));
}

#[test]
fn a_cloud_job_fails_with_its_executor_is_cancelled_with_its_run_and_never_runs_untrusted() {
    let p = plan(
        "name: x\njobs:\n  a:\n    cloud: aws/vm\n    run: x\n  b:\n    using: builtin:ok@1\n    needs: [a]\n",
    );
    // No connection to run it on: the executor finishes it unclaimed.
    let jobs = Arc::new(crate::external::ExternalJobs::new());
    let driver = executor(jobs.clone(), "r2", |jobs, _| {
        let passed: crate::external::Finish =
            serde_json::from_value(serde_json::json!({ "status": "passed" })).unwrap();
        assert_eq!(jobs.finish("r2", "a", passed).unwrap_err().0, 400);
        let error: crate::external::Finish = serde_json::from_value(serde_json::json!({
            "status": "error",
            "error": "no connection for `aws` is opted in to cloud jobs for acme/web",
        }))
        .unwrap();
        jobs.finish("r2", "a", error).unwrap();
    });
    let (report, _, _) = run_access(&p, cloud_access(&jobs, "r2"), BTreeMap::new(), None, None);
    driver.join().unwrap();
    assert_eq!(
        status(&report, "a"),
        &Status::Error {
            message: "no connection for `aws` is opted in to cloud jobs for acme/web".into()
        }
    );
    assert!(matches!(status(&report, "b"), Status::Skipped { .. }));
    let a = report.jobs.iter().find(|j| j.id == "a").unwrap();
    assert!(a.execution.is_none());
    assert_eq!(a.cloud.as_ref().unwrap().claimed_ms, 0);

    // Claimed, then the run is cancelled: the job is, and its executor's
    // next call says so.
    let jobs = Arc::new(crate::external::ExternalJobs::new());
    let cancel = iwci_runtime::Cancel::new();
    let stop = cancel.clone();
    let driver = executor(jobs.clone(), "r3", move |jobs, _| {
        let claim = jobs.claim("r3", "a", None).unwrap();
        let token = claim["claim"].as_str().unwrap().to_string();
        jobs.log("r3", "a", &token, "stdout", "booting\n").unwrap();
        stop.cancel();
        let until = Instant::now() + Duration::from_secs(10);
        loop {
            match jobs.log("r3", "a", &token, "stdout", "") {
                Err((409, body)) => {
                    assert_eq!(body["state"], "cancelled");
                    break;
                }
                _ => assert!(Instant::now() < until, "never told it was cancelled"),
            }
            std::thread::sleep(Duration::from_millis(10));
        }
    });
    let (report, _, _) = run_access(
        &p,
        cloud_access(&jobs, "r3"),
        BTreeMap::new(),
        None,
        Some(cancel),
    );
    driver.join().unwrap();
    assert!(matches!(status(&report, "a"), Status::Cancelled { .. }));
    assert!(matches!(status(&report, "b"), Status::Cancelled { .. }));

    // Untrusted: fails at once and is never handed over.
    let jobs = Arc::new(crate::external::ExternalJobs::new());
    let access = RunAccess {
        trusted: false,
        ..cloud_access(&jobs, "r4")
    };
    let (report, _, events) = run_access(&p, access, BTreeMap::new(), None, None);
    assert_eq!(
        status(&report, "a"),
        &Status::Failed {
            reason: crate::external::UNTRUSTED.into()
        }
    );
    assert!(jobs.list("r4").is_empty());
    assert!(
        !events
            .iter()
            .any(|e| matches!(e, LogEvent::JobExternal { .. }))
    );

    // Without an executor (`iwci run`), it errors rather than waits.
    let (report, _, _) = run_access(&p, trusted(), BTreeMap::new(), None, None);
    assert!(
        matches!(status(&report, "a"), Status::Error { message } if message.contains("iwci serve"))
    );
}

// The start order: the longest chain of work first.

/// Durations in memory, per pipeline, with what each job held, and how
/// many times they were saved.
#[derive(Default)]
struct MemoryDurations {
    kept: Mutex<HashMap<String, BTreeMap<String, u64>>>,
    held: Mutex<HashMap<String, BTreeMap<String, u64>>>,
    saves: AtomicUsize,
}

impl MemoryDurations {
    fn with(pipeline: &str, jobs: &[(&str, u64)]) -> Arc<Self> {
        let d = Self::default();
        d.kept.lock().unwrap().insert(
            pipeline.into(),
            jobs.iter().map(|(k, v)| (k.to_string(), *v)).collect(),
        );
        Arc::new(d)
    }

    /// With what each job is remembered to have held, in MiB.
    fn holding(self: Arc<Self>, pipeline: &str, jobs: &[(&str, u64)]) -> Arc<Self> {
        self.held.lock().unwrap().insert(
            pipeline.into(),
            jobs.iter().map(|(k, v)| (k.to_string(), *v)).collect(),
        );
        self
    }

    fn of(&self, pipeline: &str) -> BTreeMap<String, u64> {
        self.kept
            .lock()
            .unwrap()
            .get(pipeline)
            .cloned()
            .unwrap_or_default()
    }

    fn held_of(&self, pipeline: &str) -> BTreeMap<String, u64> {
        self.held
            .lock()
            .unwrap()
            .get(pipeline)
            .cloned()
            .unwrap_or_default()
    }
}

impl Durations for MemoryDurations {
    fn load_history(&self, pipeline: &str) -> History {
        History {
            durations: self.of(pipeline),
            held: self.held_of(pipeline),
        }
    }

    fn save_history(&self, pipeline: &str, history: &History) {
        self.saves.fetch_add(1, Ordering::SeqCst);
        self.kept
            .lock()
            .unwrap()
            .insert(pipeline.into(), history.durations.clone());
        self.held
            .lock()
            .unwrap()
            .insert(pipeline.into(), history.held.clone());
    }
}

/// Runs `plan` one job at a time, and the order the jobs started in.
fn run_ordered(
    plan: &Plan,
    durations: Option<Arc<MemoryDurations>>,
    caches: Option<Arc<MemoryCaches>>,
    memory: Option<Arc<MemoryBudget>>,
) -> (RunReport, Vec<String>) {
    let ws = FakeWorkspaces {
        builds: AtomicUsize::new(0),
        installs: AtomicUsize::new(0),
        fail: false,
        source: "a",
    };
    let exec = FakeExecutor {
        seen_env: Mutex::default(),
        seen_tools: Mutex::default(),
        order: Mutex::default(),
        running: AtomicUsize::new(0),
        most_at_once: AtomicUsize::new(0),
    };
    let options = Options {
        parallelism: 1,
        changed_paths: None,
        base_env: Vec::new(),
        memory,
        caches: caches.map(|c| c as Arc<dyn Caches>),
        logs: None,
        slots: None,
        secrets: BTreeMap::new(),
        skip_task_cache: false,
        durations: durations.map(|d| d as Arc<dyn Durations>),
        split: None,
        helping: None,
        inflight: None,
        machines: None,
        spill: None,
        remote_cache: None,
        downloads: None,
        cancel: None,
        access: Default::default(),
    };
    let commits = FakeCommitter(Mutex::default());
    let report = run(plan, &ws, &FakeTools, &exec, &commits, &options);
    let order = ran(&exec);
    (report, order)
}

#[test]
fn the_longest_chain_starts_first_and_the_rest_in_file_order() {
    // Declared first, the chain would once have waited for every job
    // declared after it: the queue was a stack.
    let p = plan(
        "name: x\njobs:\n  a: { using: builtin:t@1, args: [] }\n  b: { using: builtin:t@1, args: [], needs: [a] }\n  c: { using: builtin:t@1, args: [], needs: [b] }\n  n1: { using: builtin:t@1, args: [] }\n  n2: { using: builtin:t@1, args: [] }\n  m: { using: builtin:t@1, args: [], matrix: [x, y, z] }\n  n3: { using: builtin:t@1, args: [] }\n",
    );
    let (report, order) = run_ordered(&p, None, None, None);
    assert!(report.passed(), "{:#?}", report.jobs);
    assert_eq!(
        order,
        ["a", "b", "c", "n1", "n2", "m[x]", "m[y]", "m[z]", "n3"],
        "with no history every job counts alike: the three-job chain first, then file and matrix order"
    );
    // The same plan starts the same way every time.
    for _ in 0..3 {
        assert_eq!(run_ordered(&p, None, None, None).1, order);
    }
}

#[test]
fn the_job_more_jobs_wait_on_goes_first_among_equal_chains() {
    let p = plan(
        "name: x\njobs:\n  lone: { using: builtin:t@1, args: [] }\n  lone-next: { using: builtin:t@1, args: [], needs: [lone] }\n  root: { using: builtin:t@1, args: [] }\n  leaf1: { using: builtin:t@1, args: [], needs: [root] }\n  leaf2: { using: builtin:t@1, args: [], needs: [root] }\n",
    );
    let (_, order) = run_ordered(&p, None, None, None);
    assert_eq!(order[0], "root", "{order:?}");
}

#[test]
fn last_runs_durations_decide_which_chain_is_longest() {
    let p = plan(
        "name: x\njobs:\n  short1: { using: builtin:t@1, args: [] }\n  short2: { using: builtin:t@1, args: [], needs: [short1] }\n  long: { using: builtin:t@1, args: [] }\n  new: { using: builtin:t@1, args: [] }\n",
    );
    // Without history the two-job chain looks longest.
    let (_, order) = run_ordered(&p, None, None, None);
    assert_eq!(order, ["short1", "short2", "long", "new"]);

    // `long` took a minute last time, the chain two tenths of a second.
    // `new` has no time yet and counts as the median of the others
    // (100 ms), behind the chain's 200 but ahead of nothing.
    let history = MemoryDurations::with("x", &[("short1", 100), ("short2", 100), ("long", 60_000)]);
    let (_, order) = run_ordered(&p, Some(history), None, None);
    assert_eq!(order, ["long", "short1", "short2", "new"]);
}

#[test]
fn with_a_memory_budget_jobs_still_start_in_rank_order() {
    let p = plan(
        "name: x\njobs:\n  small: { using: builtin:t@1, args: [], memory: 1GiB }\n  head: { using: builtin:t@1, args: [], memory: 3GiB }\n  tail: { using: builtin:t@1, args: [], needs: [head] }\n",
    );
    let budget = Arc::new(MemoryBudget::new(3 << 30));
    let (report, order) = run_ordered(&p, None, None, Some(budget.clone()));
    assert!(report.passed(), "{:#?}", report.jobs);
    assert_eq!(
        order,
        ["head", "small", "tail"],
        "`tail` and `small` tie, and `small` comes first in the file"
    );
    assert_eq!(budget.used(), 0);
}

const GIB: u64 = 1 << 30;

fn ask(gib: u64, secs: u64) -> Ask {
    Ask {
        bytes: gib * GIB,
        limit: gib * GIB,
        expected: Duration::from_secs(secs),
    }
}

/// The lease of the ask that started, which has to be the `nth`.
fn started(admission: Admission, nth: usize) -> Arc<Lease> {
    match admission {
        Admission::Start(pos, lease) if pos == nth => lease,
        other => panic!("expected ask {nth} to start, got {other:?}"),
    }
}

#[test]
fn the_first_job_waiting_for_memory_is_not_passed_over_by_jobs_that_would_delay_it() {
    // 8 GiB, two jobs of 4 running: one for a minute, one for ten seconds.
    let budget = MemoryBudget::new(8 * GIB);
    let minute = started(budget.admit([ask(4, 60)]), 0);
    let seconds = started(budget.admit([ask(4, 10)]), 0);
    assert!(matches!(
        budget.admit([ask(6, 60), ask(1, 1)]),
        Admission::Wait { held_back: false }
    ));

    // The short one ends. A job of 6 is first in the order and fits once
    // the other ends, in a minute, with 2 left over. A job of 4 that takes
    // two minutes would then hold what the first needs: taking the first
    // that fits, as the runner once did, started it and kept the first
    // waiting two minutes instead of one.
    budget.release(&seconds);
    assert!(matches!(
        budget.admit([ask(6, 60), ask(4, 120)]),
        Admission::Wait { held_back: true }
    ));
    assert_eq!(budget.used(), 4 * GIB, "the job held back took nothing");

    // One expected to be done before the first can start anyway does
    // start, and so does one that fits in what the first leaves over.
    let short = started(budget.admit([ask(6, 60), ask(4, 120), ask(4, 20)]), 2);
    budget.release(&short);
    let spare = started(budget.admit([ask(6, 60), ask(4, 120), ask(2, 600)]), 2);
    // What is left over is only left once: 2 of it are taken now.
    assert!(matches!(
        budget.admit([ask(6, 60), ask(2, 600)]),
        Admission::Wait { held_back: true }
    ));
    budget.release(&spare);

    // The first starts as soon as it fits, ahead of everything behind it.
    budget.release(&minute);
    let first = started(budget.admit([ask(6, 60), ask(4, 20)]), 0);
    budget.release(&first);
    assert_eq!(budget.used(), 0);

    // Memory nothing says the end of (taken outside `admit`) is not
    // waited for: the jobs behind start as they fit, as they always did.
    assert!(budget.try_take(4 * GIB));
    let behind = started(budget.admit([ask(6, 60), ask(4, 120)]), 1);
    budget.release(&behind);
    budget.give(4 * GIB);
    assert_eq!(budget.used(), 0);
}

#[test]
fn memory_given_back_is_never_seen_half_given_back() {
    // One thread starts and ends a job of 2 GiB over and over; another
    // asks for a job of 3 GiB first and one of 2 GiB behind it, which
    // takes longer than the first job would wait. The second may never
    // start: either the first fits, or it waits for the job of 2 GiB and
    // the second would keep it waiting. A lease once left the running
    // list before its memory came back, and a look in between saw memory
    // held that nothing would give back, so it let the second in (#1260).
    let budget = MemoryBudget::new(4 * GIB);
    let stop = AtomicBool::new(false);
    let passed_over = AtomicUsize::new(0);
    std::thread::scope(|scope| {
        scope.spawn(|| {
            while !stop.load(Ordering::SeqCst) {
                if let Admission::Start(_, lease) = budget.admit([ask(2, 60)]) {
                    budget.release(&lease);
                }
            }
        });
        let until = Instant::now() + Duration::from_secs(2);
        while Instant::now() < until {
            match budget.admit([ask(3, 60), ask(2, 600)]) {
                Admission::Start(0, lease) => budget.release(&lease),
                Admission::Start(_, lease) => {
                    passed_over.fetch_add(1, Ordering::SeqCst);
                    budget.release(&lease);
                }
                Admission::Wait { .. } => {}
            }
        }
        stop.store(true, Ordering::SeqCst);
    });
    assert_eq!(passed_over.load(Ordering::SeqCst), 0);
    assert_eq!(budget.used(), 0);
}

#[test]
fn a_job_that_outlasts_its_expected_time_is_expected_to_go_on_as_long_as_it_overran() {
    let taken = Instant::now();
    let running = Running {
        spare: false,
        id: 1,
        bytes: GIB,
        taken,
        expected: Duration::from_secs(10),
    };
    let after = |secs| taken + Duration::from_secs(secs);
    assert_eq!(running.ends(taken), after(10));
    assert_eq!(running.ends(after(4)), after(10));
    // Thirty seconds in, twenty past its time: twenty more.
    assert_eq!(running.ends(after(30)), after(50));
}

/// `hold` runs until the gate opens, on half of a 2 GiB budget. `big`
/// needs all of it and is first in the order; the three `small` jobs fit
/// beside `hold`. `seed` ends only once `hold` holds its gigabyte: ended
/// before, it left `big` the whole budget, which `big` rightly took (#1202).
const STARVED: &str = "name: x\njobs:\n  seed: { using: builtin:latch@1, memory: 16MiB }\n  hold: { using: builtin:gate@1, memory: 1GiB }\n  big: { using: builtin:ok@1, memory: 2GiB, needs: [seed] }\n  small: { using: builtin:ok@1, memory: 1GiB, needs: [seed], matrix: [a, b, c] }\n";

/// Runs [`STARVED`] with `small` jobs that took `small_ms` last time, and
/// says what had started while `hold` still ran and what started in all.
/// `settled` says when the jobs after `seed` are ready, or have started
/// as far as they will before `hold` ends.
fn run_starved(
    small_ms: u64,
    settled: impl Fn(&Gated, &MemoryBudget) -> bool,
) -> (Vec<String>, Vec<String>) {
    let p = plan(STARVED);
    let history = MemoryDurations::with(
        "x",
        &[
            ("hold", 3_600_000),
            ("big", 3 * 3_600_000),
            ("small[a]", small_ms),
            ("small[b]", small_ms),
            ("small[c]", small_ms),
        ],
    );
    let budget = Arc::new(MemoryBudget::new(2 * GIB));
    let exec = Gated::new();
    let mut before = Vec::new();
    std::thread::scope(|scope| {
        let _unstick = OnPanic(|| exec.open());
        let run = scope.spawn(|| run_sharing_with(&p, &exec, &budget, Some(history)));
        eventually("`seed` and `hold` to start", || {
            budget.used() == GIB + 16 * MIB
        });
        exec.let_through();
        eventually("the jobs after `seed` to be ready", || {
            settled(&exec, &budget)
        });
        // Long enough for a run that held jobs back to have looked again.
        std::thread::sleep(HELD_BACK_RECHECK * 2);
        before = exec.ran();
        exec.open();
        let report = run.join().unwrap();
        assert!(report.passed(), "{:#?}", report.jobs);
    });
    assert_eq!(budget.used(), 0, "every reservation is given back");
    assert_eq!(budget.waiting(), 0);
    before.sort();
    (before, exec.ran())
}

#[test]
fn a_large_job_at_the_head_of_the_order_is_not_starved_by_small_ones_that_fit() {
    // The small jobs took two hours each last time and `hold` has an hour
    // to go, so each would still hold its gigabyte when `big` could start:
    // they wait for `big`, which starts the moment `hold` ends. Started as
    // they fit, they ran one after another in the gigabyte `hold` left
    // and `big` waited for all three.
    // Settled once `big` asks for its memory, which it cannot have while
    // `hold` runs.
    let (before, order) = run_starved(2 * 3_600_000, |_, budget| budget.waiting() >= 2 * GIB);
    assert_eq!(before, ["hold", "seed"], "nothing passes `big` over");
    assert_eq!(order[2], "big", "{order:?}");
    assert_eq!(order.len(), 6);

    // Small jobs that take a second are done long before `hold` is, so
    // they cost `big` nothing and run in the memory it cannot use yet.
    let (before, order) = run_starved(1000, |exec, _| exec.ran().len() == 5);
    assert_eq!(
        before,
        ["hold", "seed", "small[a]", "small[b]", "small[c]"],
        "jobs that do not delay `big` still start"
    );
    assert_eq!(order[5], "big", "{order:?}");
}

#[test]
fn durations_are_kept_for_the_next_run() {
    let p = plan(
        "name: x\njobs:\n  a: { using: builtin:t@1, args: [], task-cache: true }\n  b: { using: builtin:slow@1, args: [], needs: [a], task-cache: true }\n  skipped: { using: builtin:t@1, args: [], if: \"commit.branch == 'nope'\" }\n",
    );
    // `skipped` keeps last time's; `removed` is gone from the file.
    let durations = MemoryDurations::with("x", &[("skipped", 9), ("removed", 7)]);
    let store = Arc::new(MemoryCaches::default());
    let (first, _) = run_ordered(&p, Some(durations.clone()), Some(store.clone()), None);
    assert!(first.passed(), "{:#?}", first.jobs);
    let kept = durations.of("x");
    assert_eq!(
        kept.keys().collect::<Vec<_>>(),
        ["a", "b", "skipped"],
        "{kept:?}"
    );
    assert_eq!(kept["skipped"], 9);
    assert!(kept["b"] >= 50, "`b` sleeps 50 ms: {kept:?}");
    assert_eq!(durations.saves.load(Ordering::SeqCst), 1);

    // Every job a hit: each counts as the run it replays, so nothing
    // changed and nothing is written.
    let (second, ran) = run_ordered(&p, Some(durations.clone()), Some(store), None);
    assert!(second.passed() && ran.is_empty(), "{ran:?}");
    assert_eq!(durations.of("x"), kept);
    assert_eq!(durations.saves.load(Ordering::SeqCst), 1);
}

#[test]
fn a_job_can_leave_what_it_is_handed_out_of_its_key() {
    let with = |value: &str, handed: bool| {
        plan(&format!(
            "name: x\njobs:\n  lib:\n    using: builtin:art-write@1\n    matrix: [{value}]\n    artifacts: [dist]\n  pass-on:\n    using: builtin:art-read@1\n    needs: [lib]\n    task-cache: {{ artifacts: {handed} }}\n"
        ))
    };
    let store = Arc::new(MemoryCaches::default());
    let (first, _) = run_cached(&with("a", false), &store, "a");
    assert_eq!(
        stdout_of(&first, "pass-on"),
        "lib_a_.txt",
        "it is still handed the artifacts"
    );
    // What it is handed changes; its key does not.
    let (second, ran) = run_cached(&with("b", false), &store, "a");
    assert!(cached(&second, "pass-on"), "{ran:?}");
    // The default keys on them, as before.
    let (third, ran) = run_cached(&with("b", true), &store, "a");
    assert!(!cached(&third, "pass-on"), "{ran:?}");
    assert_eq!(stdout_of(&third, "pass-on"), "lib_b_.txt");
}

// Admitting by what a job is expected to hold (`--memory-admission
// estimate`).

const MIB: u64 = 1 << 20;

/// Says the host is short of memory when told to.
#[derive(Debug, Default)]
struct FakePressure(AtomicBool);

impl Pressure for FakePressure {
    fn short(&self) -> bool {
        self.0.load(Ordering::SeqCst)
    }
}

fn estimating(total: u64) -> (MemoryBudget, Arc<FakePressure>) {
    let pressure = Arc::new(FakePressure::default());
    (
        MemoryBudget::new(total).admitting_by_estimate(pressure.clone()),
        pressure,
    )
}

/// A job with `limit_gib` of `memory:` that reserves `mib`.
fn estimate(mib: u64, limit_gib: u64, secs: u64) -> Ask {
    Ask {
        bytes: mib * MIB,
        limit: limit_gib * GIB,
        expected: Duration::from_secs(secs),
    }
}

#[test]
fn a_job_reserves_what_it_held_and_half_as_much_again() {
    let (budget, _) = estimating(8 * GIB);
    // 1 GiB held: 1.5 GiB reserved, of a `memory:` of 4.
    assert_eq!(budget.reserve(4 * GIB, Some(1024)), 1536 * MIB);
    // Never more than its `memory:`, which is still what it is held to.
    assert_eq!(budget.reserve(4 * GIB, Some(3500)), 4 * GIB);
    // Never less than the floor, however little it held.
    assert_eq!(budget.reserve(4 * GIB, Some(20)), MIN_RESERVE);
    assert_eq!(budget.reserve(4 * GIB, Some(0)), MIN_RESERVE);
    // Nor more than a `memory:` under the floor.
    assert_eq!(budget.reserve(64 * MIB, Some(20)), 64 * MIB);
    // A job nothing is remembered of reserves its `memory:`.
    assert_eq!(budget.reserve(4 * GIB, None), 4 * GIB);

    // A budget that does not admit by estimate reserves `memory:`, whatever
    // is remembered.
    let plain = MemoryBudget::new(8 * GIB);
    assert!(!plain.by_estimate());
    assert_eq!(plain.short(), None);
    assert_eq!(plain.reserve(4 * GIB, Some(1024)), 4 * GIB);
    assert_eq!(plain.reserve(4 * GIB, None), 4 * GIB);
}

#[test]
fn what_a_job_is_remembered_to_have_held_rises_at_once_and_falls_slowly() {
    assert_eq!(remembered(0, 800), 800, "nothing remembered");
    assert_eq!(remembered(800, 1200), 1200, "it held more");
    assert_eq!(remembered(800, 800), 800);
    // A quarter of the way down each time.
    assert_eq!(remembered(1200, 400), 1000);
    assert_eq!(remembered(1000, 400), 850);
    let mut kept = 1200;
    for _ in 0..40 {
        kept = remembered(kept, 400);
    }
    assert!((400..=403).contains(&kept), "{kept}");
}

#[test]
fn a_job_that_holds_more_than_it_reserved_is_topped_up_at_once() {
    let (budget, _) = estimating(4 * GIB);
    let job = started(budget.admit([estimate(1024, 4, 60)]), 0);
    assert_eq!(budget.used(), GIB);
    // Well inside what it reserved: nothing changes.
    budget.top_up(&job, 512 * MIB);
    assert_eq!(budget.used(), GIB);
    // Within an eighth of it: raised to what it holds and a quarter more.
    budget.top_up(&job, 960 * MIB);
    assert_eq!(budget.used(), 1200 * MIB);
    // Less than it has held before lowers nothing.
    budget.top_up(&job, 100 * MIB);
    assert_eq!(budget.used(), 1200 * MIB);
    // Never past its `memory:`, however much it is said to hold.
    budget.top_up(&job, 3900 * MIB);
    assert_eq!(budget.used(), 4 * GIB);
    budget.top_up(&job, 9 * GIB);
    assert_eq!(budget.used(), 4 * GIB);
    // All of it comes back, the top-ups included.
    budget.release(&job);
    assert_eq!(budget.used(), 0);

    // A top-up for a job that has ended takes nothing.
    let ended = started(budget.admit([estimate(1024, 4, 60)]), 0);
    budget.release(&ended);
    budget.top_up(&ended, 2 * GIB);
    assert_eq!(budget.used(), 0);

    // A job that reserved its `memory:` has nothing to raise, on either
    // kind of budget.
    let plain = MemoryBudget::new(4 * GIB);
    let whole = started(plain.admit([ask(2, 60)]), 0);
    plain.top_up(&whole, 3 * GIB);
    assert_eq!(plain.used(), 2 * GIB);
    plain.release(&whole);
    assert_eq!(plain.used(), 0);
}

#[test]
fn a_top_up_the_budget_cannot_cover_is_given_and_holds_the_next_jobs_back() {
    // 4 GiB: two jobs of 3 GiB `memory:` that each reserved 1.5.
    let (budget, _) = estimating(4 * GIB);
    let a = started(budget.admit([estimate(1536, 3, 60)]), 0);
    let b = started(budget.admit([estimate(1536, 3, 600)]), 0);
    assert_eq!(budget.used(), 3 * GIB);
    // Both come to hold 2.4 GiB, which their `memory:` allows: each has it
    // at once, and the budget is over by 2 GiB. Neither waits.
    budget.top_up(&a, 2458 * MIB);
    budget.top_up(&b, 2458 * MIB);
    assert_eq!(budget.used(), 2 * (3 * GIB), "each raised to its `memory:`");
    // Nothing starts while it is over, however small: the next job waits.
    assert!(matches!(
        budget.admit([estimate(256, 1, 5)]),
        Admission::Wait { .. }
    ));
    // One ending leaves 3 of 4 taken: a job that fits the rest starts, and
    // one that does not goes on waiting.
    budget.release(&a);
    assert_eq!(budget.used(), 3 * GIB);
    assert!(matches!(
        budget.admit([estimate(1536, 2, 5)]),
        Admission::Wait { .. }
    ));
    let small = started(budget.admit([estimate(256, 1, 5)]), 0);
    budget.release(&small);
    budget.release(&b);
    assert_eq!(budget.used(), 0);
}

#[test]
fn no_job_starts_while_the_host_is_short_of_memory_unless_nothing_is_running() {
    let (budget, pressure) = estimating(8 * GIB);
    pressure.0.store(true, Ordering::SeqCst);
    // Nothing running: the first job starts whatever the host says, or a
    // host kept short by something else would never run anything.
    let first = started(budget.admit([estimate(512, 4, 60)]), 0);
    // With one running, nothing more starts, though 7.5 GiB are free, and
    // the run is told to look again, since nothing wakes it.
    assert!(matches!(
        budget.admit([estimate(512, 4, 60), estimate(256, 1, 1)]),
        Admission::Wait { held_back: true }
    ));
    assert_eq!(budget.used(), 512 * MIB);
    // The host has memory again: they start.
    pressure.0.store(false, Ordering::SeqCst);
    let second = started(budget.admit([estimate(512, 4, 60)]), 0);
    budget.release(&first);
    budget.release(&second);

    // A budget that reserves `memory:` never asks the host.
    let plain = MemoryBudget::new(8 * GIB);
    let a = started(plain.admit([ask(4, 60)]), 0);
    let b = started(plain.admit([ask(4, 60)]), 0);
    plain.release(&a);
    plain.release(&b);
}

#[test]
fn a_helpers_job_is_admitted_by_estimate_and_still_counts_as_memory_that_is_back() {
    let (budget, pressure) = estimating(4 * GIB);
    // A helper's job starts on what it is expected to hold, and is topped
    // up like any other: 2 GiB held, 2.5 reserved.
    let (pos, helper) = budget.admit_spare([estimate(1024, 3, 600)]).unwrap();
    assert_eq!(pos, 0);
    assert_eq!(budget.used(), GIB);
    budget.top_up(&helper, 2 * GIB);
    assert_eq!(budget.used(), 2560 * MIB);
    // One of this runner's own runs: its first job reserves 3 GiB, which
    // does not fit. The helper's 2.5 GiB (what it has now, not what it
    // started with) count as back already, which leaves 1 GiB over once
    // the first job has them. A job behind it that needs more than that
    // is held back, though it fits now; one that fits in it starts.
    assert!(matches!(
        budget.admit([estimate(3072, 3, 60), estimate(1536, 2, 600)]),
        Admission::Wait { held_back: true }
    ));
    let behind = started(
        budget.admit([estimate(3072, 3, 60), estimate(1024, 1, 600)]),
        1,
    );
    budget.release(&behind);
    budget.release(&helper);
    assert_eq!(budget.used(), 0);

    // No helper job starts while the host is short of memory, even with
    // nothing running: it is a job this runner need not run.
    pressure.0.store(true, Ordering::SeqCst);
    assert!(budget.admit_spare([estimate(256, 1, 1)]).is_none());
    pressure.0.store(false, Ordering::SeqCst);
    let (_, again) = budget.admit_spare([estimate(256, 1, 1)]).unwrap();
    budget.release(&again);
    assert_eq!(budget.used(), 0);
}

/// Three jobs with 1 GiB of `memory:` each, which wait at the gate.
const THREE_GATED: &str = "name: x\njobs:\n  a: { using: builtin:gate@1, memory: 1GiB }\n  b: { using: builtin:gate@1, memory: 1GiB }\n  c: { using: builtin:gate@1, memory: 1GiB }\n";

/// Runs `plan` against `budget` with what its jobs held last time, and
/// says which jobs had started, and what the budget had lent and was
/// asked for, once `settled` held and while every job still waited at the
/// gate.
fn run_gated(
    plan: &Plan,
    budget: &Arc<MemoryBudget>,
    history: Arc<MemoryDurations>,
    settled: impl Fn(&Gated) -> bool,
) -> (Vec<String>, u64, u64, RunReport) {
    run_latched(plan, budget, history, |_| true, settled)
}

/// [`run_gated`], with its `builtin:latch@1` jobs let through once `ready`
/// holds.
fn run_latched(
    plan: &Plan,
    budget: &Arc<MemoryBudget>,
    history: Arc<MemoryDurations>,
    ready: impl Fn(&Gated) -> bool,
    settled: impl Fn(&Gated) -> bool,
) -> (Vec<String>, u64, u64, RunReport) {
    let exec = Gated::new();
    std::thread::scope(|scope| {
        let _unstick = OnPanic(|| exec.open());
        let run = scope.spawn(|| run_sharing_with(plan, &exec, budget, Some(history.clone())));
        eventually("the latched jobs' turn", || ready(&exec));
        exec.let_through();
        eventually("the jobs that fit to start", || settled(&exec));
        // Long enough for one that should not have started to have.
        std::thread::sleep(Duration::from_millis(100));
        let mut ran = exec.ran();
        ran.sort();
        let (used, waiting) = (budget.used(), budget.waiting());
        exec.open();
        let report = run.join().unwrap();
        assert!(report.passed(), "{:#?}", report.jobs);
        (ran, used, waiting, report)
    })
}

#[test]
fn jobs_admitted_by_estimate_run_beside_each_other_in_memory_their_limits_would_not_share() {
    let p = plan(THREE_GATED);
    // Each held 100 MiB last time, so each reserves the floor.
    let history =
        || MemoryDurations::with("x", &[]).holding("x", &[("a", 100), ("b", 100), ("c", 100)]);
    let (estimating, _) = estimating(GIB);
    let estimating = Arc::new(estimating);
    let (ran, used, waiting, _) =
        run_gated(&p, &estimating, history(), |exec| exec.ran().len() == 3);
    assert_eq!(ran, ["a", "b", "c"], "all three at once in 1 GiB");
    assert_eq!(used, 3 * MIN_RESERVE);
    assert_eq!(waiting, 0);
    assert_eq!(estimating.used(), 0, "every reservation is given back");

    // The same run and history on a budget that reserves `memory:`: one at
    // a time, the other two waiting for 1 GiB each, as before.
    let plain = Arc::new(MemoryBudget::new(GIB));
    let (ran, used, waiting, _) = run_gated(&p, &plain, history(), |exec| exec.ran().len() == 1);
    assert_eq!(ran.len(), 1, "{ran:?}");
    assert_eq!(used, GIB);
    assert_eq!(waiting, 2 * GIB);
    assert_eq!(plain.used(), 0);
}

#[test]
fn a_job_with_no_history_reserves_its_memory_when_others_are_admitted_by_estimate() {
    let p = plan(THREE_GATED);
    // `c` has never run: it reserves its 1 GiB, which the others'
    // reservations leave no room for.
    let history = MemoryDurations::with("x", &[]).holding("x", &[("a", 100), ("b", 100)]);
    let (budget, _) = estimating(GIB);
    let budget = Arc::new(budget);
    let (ran, used, waiting, _) = run_gated(&p, &budget, history, |exec| exec.ran().len() == 2);
    assert_eq!(ran, ["a", "b"]);
    assert_eq!(used, 2 * MIN_RESERVE);
    assert_eq!(waiting, GIB, "what `c` asks for is its `memory:`");
    assert_eq!(budget.used(), 0);
}

#[test]
fn a_running_jobs_reservation_follows_what_it_comes_to_hold() {
    // `grows` held 100 MiB last time and comes to hold 600 now; `next`
    // would fit beside what it reserved, not beside what it holds. `seed`
    // ends, and `next` is ready, only once `grows` has said what it holds:
    // ready before, `next` fit beside the 256 MiB `grows` had reserved
    // then, and rightly started (#1214).
    let p = plan(
        "name: x\njobs:\n  grows: { using: builtin:gate-600@1, memory: 1GiB }\n  next: { using: builtin:gate@1, memory: 512MiB, needs: [seed] }\n  seed: { using: builtin:latch@1, memory: 16MiB }\n",
    );
    let history = MemoryDurations::with("x", &[("grows", 60_000), ("next", 10)])
        .holding("x", &[("grows", 100), ("next", 400), ("seed", 1)]);
    let (budget, _) = estimating(GIB);
    let budget = Arc::new(budget);
    // `seed` goes once `grows` has its 750 MiB, beside `seed`'s 16; settled
    // once `seed` has ended and `next` is queued behind `grows`.
    let (ran, used, waiting, report) = run_latched(
        &p,
        &budget,
        history.clone(),
        |_| budget.used() == 766 * MIB,
        |exec| exec.ran().len() == 2 && budget.waiting() != 0 && budget.used() == 750 * MIB,
    );
    assert_eq!(ran, ["grows", "seed"], "`next` waits for the memory");
    assert_eq!(used, 750 * MIB, "600 MiB and a quarter more");
    assert_eq!(waiting, 512 * MIB, "`next` reserves 400 MiB x 1.5, capped");
    assert_eq!(budget.used(), 0, "the top-up is given back with the rest");
    // It is still billed and held to its `memory:`, and the next run
    // reserves from what it held this time.
    let grows = report.jobs.iter().find(|j| j.id == "grows").unwrap();
    assert_eq!(grows.memory_mib, 1024);
    assert!((600..=601).contains(&grows.held_memory_mib), "{grows:?}");
    let kept = history.held_of("x");
    assert_eq!(kept["grows"], grows.held_memory_mib, "{kept:?}");
    // `next` held next to nothing this time: at most a quarter of the way
    // down from 400.
    assert!((300..=400).contains(&kept["next"]), "{kept:?}");
}

#[test]
fn what_jobs_held_is_kept_for_the_next_run_and_a_task_cache_hit_carries_it() {
    let p = plan(
        "name: x\njobs:\n  big: { using: builtin:peak@1, memory: 1GiB, task-cache: true }\n  gone: { using: builtin:ok@1, if: \"commit.branch == 'nope'\" }\n",
    );
    // `gone` does not run and keeps what it had; `removed` left the file.
    let durations = MemoryDurations::with("x", &[]).holding("x", &[("gone", 9), ("removed", 7)]);
    let store = Arc::new(MemoryCaches::default());
    let (first, _) = run_ordered(&p, Some(durations.clone()), Some(store.clone()), None);
    assert!(first.passed(), "{:#?}", first.jobs);
    let kept = durations.held_of("x");
    assert_eq!(kept.keys().collect::<Vec<_>>(), ["big", "gone"], "{kept:?}");
    // Its programs' 2 MiB in use and the 2 MiB file it wrote.
    assert!((4..=5).contains(&kept["big"]), "{kept:?}");
    assert_eq!(kept["gone"], 9);

    // On a branch that has never run it, a hit says what the run it stands
    // for held, so the job has an estimate the first time it does run.
    let fresh = MemoryDurations::with("x", &[]);
    let (second, ran) = run_ordered(&p, Some(fresh.clone()), Some(store), None);
    assert!(second.passed() && ran.is_empty(), "{ran:?}");
    assert_eq!(fresh.held_of("x")["big"], kept["big"]);
}

/// A pnpm workspace of `app` and `other`, each depending on one package
/// (`name@version`).
fn pnpm_lockfile(app: &str, other: &str) -> String {
    let mut text = String::from("lockfileVersion: '9.0'\n\nimporters:\n\n  .: {}\n\n");
    for (dir, dep) in [("app", app), ("other", other)] {
        let (name, version) = dep.split_once('@').unwrap();
        text.push_str(&format!(
            "  {dir}:\n    dependencies:\n      {name}:\n        specifier: '*'\n        version: {version}\n\n"
        ));
    }
    text.push_str("packages:\n\n");
    for dep in [app, other] {
        text.push_str(&format!(
            "  {dep}:\n    resolution: {{integrity: sha512-AAAA}}\n\n"
        ));
    }
    text.push_str("snapshots:\n\n");
    for dep in [app, other] {
        text.push_str(&format!("  {dep}: {{}}\n\n"));
    }
    text
}

#[test]
fn a_package_job_is_keyed_on_its_part_of_a_pnpm_lockfile() {
    let pkg = |dir: &str| iwci_spec::workspace::Package {
        dir: dir.to_string(),
        name: dir.to_string(),
        scripts: BTreeMap::new(),
        deps: Vec::new(),
        entries: Default::default(),
    };
    let ctx = Context {
        packages: iwci_spec::PackagesSource::Found(Arc::new(
            iwci_spec::workspace::WorkspacePackages {
                packages: vec![pkg("app"), pkg("other")],
            },
        )),
        ..Context::default()
    };
    let p = iwci_spec::parse(
        "name: x\nworkspace:\n  deps: [pnpm]\njobs:\n  t:\n    using: builtin:ok@1\n    packages: true\n    task-cache: true\n  root:\n    using: builtin:ok@1\n    task-cache: true\n  moved:\n    using: builtin:ok@1\n    packages: true\n    cwd: /\n    task-cache: true\n",
        &ctx,
    )
    .unwrap();
    let key = |lockfile: &str, job: &str, dir: Option<&str>| {
        let ws = &p.workspaces[0];
        let root = ws.clone.as_ref().unwrap().into.clone();
        let snapshot = SnapshotBuilder::new();
        snapshot
            .write(format!("{root}/pnpm-lock.yaml"), lockfile.as_bytes())
            .unwrap();
        for dir in ["app", "other"] {
            snapshot
                .write(
                    format!("{root}/{dir}/package.json"),
                    format!(r#"{{"name":"{dir}"}}"#).as_bytes(),
                )
                .unwrap();
        }
        let job = p
            .static_jobs()
            // A package's job is keyed `<job>[<dir>]`; its `packages:` key
            // is on the package.
            .find(|j| match (&j.package, dir) {
                (Some(p), Some(dir)) => p.job == job && p.dir == dir,
                (None, None) => j.key == job,
                _ => false,
            })
            .unwrap();
        let locks = LockIndexes::new(ws);
        task_cache_key(job, &p, &snapshot.freeze(), &locks, &[], &[]).unwrap()
    };
    let before = pnpm_lockfile("left-pad@1.3.0", "chalk@5.0.0");
    let after = pnpm_lockfile("left-pad@1.3.0", "chalk@5.1.0");
    // `other`'s change reruns `other` and leaves `app` cached.
    assert_eq!(
        key(&before, "t", Some("app")),
        key(&after, "t", Some("app"))
    );
    assert_ne!(
        key(&before, "t", Some("other")),
        key(&after, "t", Some("other"))
    );
    // A job that is not a package's, or leaves its package, reads it all.
    assert_ne!(key(&before, "root", None), key(&after, "root", None));
    assert_ne!(
        key(&before, "moved", Some("app")),
        key(&after, "moved", Some("app"))
    );
    // A change to `app`'s own dependencies reruns it.
    let bumped = pnpm_lockfile("left-pad@1.3.1", "chalk@5.0.0");
    assert_ne!(
        key(&before, "t", Some("app")),
        key(&bumped, "t", Some("app"))
    );
    // A lockfile the index cannot read keys on the whole file, as before.
    assert_ne!(
        key("not: [a", "t", Some("app")),
        key("not: [b", "t", Some("app"))
    );
}

/// A list of artifacts carries its files' modes in a record beside them,
/// which a job they are handed to gets back, and which is not a file of
/// the list.
#[test]
fn artifacts_carry_their_modes() {
    let fs = SnapshotBuilder::new()
        .freeze()
        .fork_limited(Arc::new(JobBudget {
            cap: 1 << 20,
            used: AtomicU64::new(0),
            peak: AtomicU64::new(0),
            refused: AtomicBool::new(false),
            gauge: None,
            resident_cap: None,
        }));
    fs.write("/out/app", b"\x7fELF").unwrap();
    fs.write("/out/notes.txt", b"hi").unwrap();
    fs.modes().set(std::path::Path::new("/out/app"), 0o755);
    let entries = with_modes(&fs, fs.entries_under(&["/out"]));
    assert!(
        entries
            .iter()
            .any(|e| entry_path(e) == std::path::Path::new(ARTIFACT_MODES))
    );
    let (files, modes) = artifact_modes(&entries);
    assert!(
        files
            .iter()
            .all(|e| entry_path(e) != std::path::Path::new(ARTIFACT_MODES))
    );
    assert_eq!(modes, vec![(PathBuf::from("/out/app"), 0o755)]);
    // A list from before the record, or of files with no mode, has none.
    let (plain, none) = artifact_modes(&files);
    assert_eq!(plain.len(), files.len());
    assert!(none.is_empty());
}

/// [`MemoryCaches`] whose saves wait until `b` has finished (or 5 s), and
/// say whether it had.
#[derive(Default)]
struct GatedCaches {
    inner: MemoryCaches,
    b_finished: Arc<AtomicBool>,
    saved_after_b: AtomicBool,
}

impl Caches for GatedCaches {
    fn restore(
        &self,
        key: &str,
        restore_keys: &[String],
        max: u64,
    ) -> Result<Option<Restored>, String> {
        self.inner.restore(key, restore_keys, max)
    }
    fn save_with_modes(
        &self,
        key: &str,
        restore_keys: &[String],
        entries: &[iwci_vfs::Entry],
        modes: &[(std::path::PathBuf, u32)],
    ) -> Result<(), String> {
        let until = Instant::now() + Duration::from_secs(5);
        while !self.b_finished.load(Ordering::SeqCst) && Instant::now() < until {
            std::thread::sleep(Duration::from_millis(10));
        }
        self.saved_after_b
            .store(self.b_finished.load(Ordering::SeqCst), Ordering::SeqCst);
        self.inner
            .save_with_modes(key, restore_keys, entries, modes)
    }
}

/// A job's cache save is made after the job is reported: the job that
/// needs it runs while the upload is still going, and the run ends only
/// once the save has, with the save's line in the job's report.
#[test]
fn a_cache_save_does_not_hold_up_the_jobs_that_need_it() {
    let p = plan(
        "name: x\njobs:\n  a:\n    using: builtin:write@1\n    cache: { key: store, paths: [src] }\n  b:\n    using: builtin:ok@1\n    needs: [a]\n",
    );
    let caches = Arc::new(GatedCaches::default());
    let finished = caches.b_finished.clone();
    let ws = FakeWorkspaces {
        builds: AtomicUsize::new(0),
        installs: AtomicUsize::new(0),
        fail: false,
        source: "a",
    };
    let exec = FakeExecutor {
        seen_env: Mutex::default(),
        seen_tools: Mutex::default(),
        order: Mutex::default(),
        running: AtomicUsize::new(0),
        most_at_once: AtomicUsize::new(0),
    };
    let budget = Arc::new(MemoryBudget::new(64 << 30));
    let options = Options {
        parallelism: 4,
        changed_paths: None,
        base_env: Vec::new(),
        memory: Some(budget.clone()),
        caches: Some(caches.clone()),
        logs: Some(Arc::new(move |event| {
            if let LogEvent::JobFinished { job, .. } = event
                && job == "b"
            {
                finished.store(true, Ordering::SeqCst);
            }
        })),
        slots: None,
        secrets: BTreeMap::new(),
        skip_task_cache: false,
        durations: None,
        split: None,
        helping: None,
        inflight: None,
        machines: None,
        spill: None,
        remote_cache: None,
        downloads: None,
        cancel: None,
        access: Default::default(),
    };
    let report = run(
        &p,
        &ws,
        &FakeTools,
        &exec,
        &FakeCommitter(Mutex::default()),
        &options,
    );
    assert!(report.passed(), "{:#?}", report.jobs);
    assert!(
        caches.saved_after_b.load(Ordering::SeqCst),
        "the save held up the job that needs it"
    );
    assert_eq!(*caches.inner.saved.lock().unwrap(), ["store"]);
    let a = report.jobs.iter().find(|j| j.id == "a").unwrap();
    assert!(
        a.caches
            .iter()
            .any(|l| l.starts_with("cache `store`: saved ") && l.ends_with(" s")),
        "{:?}",
        a.caches
    );
    // Every reservation, the save's included, was given back.
    assert_eq!(budget.used(), 0);
}

/// A job whose cache saves are still being made keeps what they hold of
/// its reservation and gives the rest back at once; the rest goes when
/// they end.
#[test]
fn a_job_saving_its_caches_holds_only_what_the_saves_hold() {
    let budget = MemoryBudget::new(10 * GIB);
    let lease = started(budget.admit([ask(8, 60)]), 0);
    assert_eq!(budget.used(), 8 * GIB);
    budget.shrink(&lease, GIB);
    assert_eq!(budget.used(), GIB);
    // Never raised by it.
    budget.shrink(&lease, 4 * GIB);
    assert_eq!(budget.used(), GIB);
    // Room for a job that would not have fitted beside the whole lease.
    let next = started(budget.admit([ask(8, 60)]), 0);
    budget.release(&lease);
    budget.release(&next);
    assert_eq!(budget.used(), 0);
}

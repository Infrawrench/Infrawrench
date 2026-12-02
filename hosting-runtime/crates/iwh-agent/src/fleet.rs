//! Everything this host holds: releases, their instances, and the work that
//! moves them (boot and snapshot, restore on demand, scale, drain, meter).
//!
//! One lock guards the whole table; nothing slow (a VMM call, a guest
//! conversation, a download) ever runs under it. Work that is slow runs on
//! a thread of its own and comes back to the table to record its result.
//!
//! A job release (a cron service) holds no instances: its image is kept, and
//! each run (`run`) boots one machine of its own that runs the command to
//! the end or its timeout. Its output goes to the logs and its machine's
//! usage to the release's, like an instance's.

use std::collections::{BTreeSet, HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use iwh_proto::control::{
    ImageRef, ReleaseSpec, ReleaseState, ReleaseStatus, ReleaseSummary, RunRequest, RunState,
    RunStatus, Scaling, ScalingPolicy,
};
use iwh_proto::guest::{AppConfig, GuestMessage, HostMessage, Stream};
use iwh_proto::ingest::{IngestLog, InstanceReport, LogLevel, LogLine, LogSource};
use iwh_vmm::{Machine, MachineSpec, MemoryRestore, Placement, Snapshot, Vmm};

use crate::billing::{Meter, Usage};
use crate::guestlink::Control;
use crate::lifecycle::{self, Event, Resume};
use crate::network::{self, Runner};
use crate::scaling::{self, InstanceLoad, Route};
use crate::store::{self, Record, ReleaseKey, Store};
use crate::time::{now_ms, now_ns, rfc3339_ms};

/// Requests and instances refused while a release keeps failing to start.
const FAILURES_BEFORE_BACKOFF: u32 = 3;
const FAILURE_BACKOFF: Duration = Duration::from_secs(10);
/// How often instances' cgroups are read.
const SAMPLE_EVERY: Duration = Duration::from_secs(5);
/// Log lines held for the next report.
const LOG_LIMIT: usize = 5_000;
/// Memory a VMM needs beyond its guest's, in the instance's cgroup limit.
const VMM_OVERHEAD_MB: u64 = 128;
/// Runs remembered per release (finished ones are forgotten oldest first).
const RUN_HISTORY: usize = 100;
/// The longest a run may be given.
pub const MAX_RUN_TIMEOUT_SECONDS: u32 = 86_400;
/// The longest a run's command line may be.
const MAX_RUN_COMMAND: usize = 16 * 1024;
/// How often a run's thread looks up from its guest (timeout, shutdown,
/// metering).
const RUN_POLL: Duration = Duration::from_secs(1);

pub struct Options {
    pub site: String,
    pub data_dir: PathBuf,
    pub kernel: PathBuf,
    pub base_image: PathBuf,
    pub memory_restore: MemoryRestore,
    pub idle: Duration,
    pub cold_start_timeout: Duration,
    /// How long a booting guest has to answer on its control port.
    pub boot_connect_timeout: Duration,
    /// Machine networking (namespaces, tap); `None` gives machines none.
    pub network: Option<NetworkOptions>,
    pub cgroup_root: Option<PathBuf>,
    pub default_drain: Duration,
}

#[derive(Debug, Clone)]
pub struct NetworkOptions {
    pub dns: Vec<String>,
}

/// Turns an image reference into a local, verified file.
pub type ImageFetcher = Box<dyn Fn(&ImageRef) -> Result<PathBuf, String> + Send + Sync>;

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum FleetError {
    #[error("{0}")]
    BadRequest(String),
    #[error("{0}")]
    Conflict(String),
    #[error("no such release")]
    NotFound,
    /// The release is here; the run is not.
    #[error("no such run")]
    NoSuchRun,
    #[error("{0}")]
    Unavailable(String),
}

/// Why the proxy cannot have an instance.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AcquireError {
    NotFound,
    NotReady,
    /// No instance became free before the cold-start timeout.
    Busy,
    /// Recent starts failed; back off.
    Failing,
}

struct Instance {
    id: String,
    machine: Machine,
    resources: Resources,
    in_flight: u32,
    idle_since: Instant,
    meter: Meter,
    last_sample: Instant,
}

impl Instance {
    fn load(&self, now: Instant) -> InstanceLoad {
        InstanceLoad {
            ready: true,
            in_flight: self.in_flight,
            idle_for: if self.in_flight == 0 {
                now.saturating_duration_since(self.idle_since)
            } else {
                Duration::ZERO
            },
        }
    }

    fn sample(&mut self, now: Instant, epoch: Instant) {
        sample_meter(
            &mut self.meter,
            self.resources.cgroup.as_deref(),
            &mut self.last_sample,
            now,
            epoch,
        );
    }
}

/// Read a machine's cgroup into its meter; without a reading, time alive.
fn sample_meter(
    meter: &mut Meter,
    cgroup: Option<&Path>,
    last_sample: &mut Instant,
    now: Instant,
    epoch: Instant,
) {
    let reading =
        cgroup.and_then(|cg| crate::billing::read_cgroup(cg, now.saturating_duration_since(epoch)));
    match reading {
        Some(sample) => meter.observe(sample),
        None => meter.observe_alive(now.saturating_duration_since(*last_sample)),
    }
    *last_sample = now;
}

/// How a run ended: its state, exit code and why.
type RunOutcome = (RunState, Option<i32>, Option<String>);

fn run_failed(message: impl Into<String>) -> RunOutcome {
    (RunState::Failed, None, Some(message.into()))
}

fn running_runs(record: &Record) -> u32 {
    record
        .runs
        .iter()
        .filter(|r| r.state == RunState::Running)
        .count() as u32
}

/// Add a run, forgetting the oldest finished ones beyond [`RUN_HISTORY`].
fn push_run(record: &mut Record, run: RunStatus) {
    record.runs.push(run);
    while record.runs.len() > RUN_HISTORY {
        match record.runs.iter().position(|r| r.state.finished()) {
            Some(i) => {
                record.runs.remove(i);
            }
            None => break,
        }
    }
}

/// What a machine was given on this host, released when it goes.
#[derive(Debug, Clone, Default)]
struct Resources {
    workdir: PathBuf,
    slot: Option<u32>,
    netns: Option<String>,
    cgroup: Option<PathBuf>,
}

struct Release {
    record: Record,
    instances: Vec<Instance>,
    starting: u32,
    waiting: u32,
    /// The boot pipeline is running.
    booting: bool,
    failures: u32,
    last_failure: Option<Instant>,
    /// Usage of instances already gone, not yet reported.
    usage: Usage,
}

impl Release {
    fn new(record: Record) -> Self {
        Self {
            record,
            instances: Vec::new(),
            starting: 0,
            waiting: 0,
            booting: false,
            failures: 0,
            last_failure: None,
            usage: Usage::default(),
        }
    }

    fn backing_off(&self, now: Instant) -> bool {
        self.failures >= FAILURES_BEFORE_BACKOFF
            && self
                .last_failure
                .is_some_and(|t| now.saturating_duration_since(t) < FAILURE_BACKOFF)
    }
}

struct Table {
    releases: HashMap<ReleaseKey, Release>,
    slots: BTreeSet<u32>,
    last_sample: Instant,
}

pub struct Fleet {
    opts: Options,
    vmm: Arc<dyn Vmm>,
    store: Store,
    runner: Arc<dyn Runner>,
    fetch: ImageFetcher,
    table: Mutex<Table>,
    changed: Condvar,
    logs: Mutex<VecDeque<IngestLog>>,
    /// The host is shutting down: no new releases, no new instances.
    draining: AtomicBool,
    epoch: Instant,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

fn random_id() -> String {
    let mut bytes = [0u8; 8];
    iwh_vmm::identity::fill_random(&mut bytes);
    hex::encode(bytes)
}

/// A request's hold on an instance; dropping it gives the slot back.
pub struct Lease {
    fleet: Arc<Fleet>,
    key: ReleaseKey,
    instance: String,
    pub vsock: PathBuf,
}

impl Drop for Lease {
    fn drop(&mut self) {
        let mut table = lock(&self.fleet.table);
        if let Some(release) = table.releases.get_mut(&self.key)
            && let Some(instance) = release.instances.iter_mut().find(|i| i.id == self.instance)
        {
            instance.in_flight = instance.in_flight.saturating_sub(1);
            if instance.in_flight == 0 {
                instance.idle_since = Instant::now();
            }
        }
        drop(table);
        self.fleet.changed.notify_all();
    }
}

impl Fleet {
    pub fn new(
        opts: Options,
        vmm: Arc<dyn Vmm>,
        runner: Arc<dyn Runner>,
        fetch: ImageFetcher,
    ) -> std::io::Result<Arc<Self>> {
        let store = Store::open(&opts.data_dir)?;
        std::fs::create_dir_all(opts.data_dir.join("machines"))?;
        let epoch = Instant::now();
        Ok(Arc::new(Self {
            opts,
            vmm,
            store,
            runner,
            fetch,
            table: Mutex::new(Table {
                releases: HashMap::new(),
                slots: BTreeSet::new(),
                last_sample: epoch,
            }),
            changed: Condvar::new(),
            logs: Mutex::new(VecDeque::new()),
            draining: AtomicBool::new(false),
            epoch,
        }))
    }

    pub fn site(&self) -> &str {
        &self.opts.site
    }

    /// Load the records on disk and pick up where the last run stopped.
    /// Machines do not survive a restart: the caller has already cleaned up
    /// what they left (`reap_machines`).
    pub fn resume(self: &Arc<Self>) -> Vec<String> {
        let (records, mut problems) = self.store.load_all();
        let mut reboot = Vec::new();
        {
            let mut table = lock(&self.table);
            for mut record in records {
                let key = record.key();
                let mut interrupted = false;
                for run in record.runs.iter_mut().filter(|r| !r.state.finished()) {
                    // Its machine died with the agent.
                    run.state = RunState::Failed;
                    run.message = Some("the host agent restarted during the run".into());
                    run.finished_at = Some(rfc3339_ms(now_ms()));
                    interrupted = true;
                }
                if interrupted {
                    self.persist(&record);
                }
                match lifecycle::on_restart(record.state) {
                    Resume::Reboot => {
                        record.state = ReleaseState::Booting;
                        reboot.push(key.clone());
                    }
                    Resume::FinishDrain | Resume::Serve | Resume::Nothing => {}
                }
                table.releases.insert(key, Release::new(record));
            }
            for key in &reboot {
                if let Some(r) = table.releases.get_mut(key) {
                    r.booting = true;
                }
            }
        }
        for key in reboot {
            problems.push(format!("{key}: booting again after a restart"));
            let fleet = self.clone();
            std::thread::spawn(move || fleet.boot_release(key));
        }
        problems
    }

    // ------------------------------------------------------------------
    // The control API's operations
    // ------------------------------------------------------------------

    pub fn put(
        self: &Arc<Self>,
        key: ReleaseKey,
        spec: ReleaseSpec,
    ) -> Result<ReleaseState, FleetError> {
        validate_spec(&spec)?;
        if spec.site != self.opts.site {
            return Err(FleetError::BadRequest(format!(
                "this host is site {}",
                self.opts.site
            )));
        }
        let digest = store::spec_digest(&spec);
        let mut table = lock(&self.table);
        let boot = match table.releases.get_mut(&key) {
            Some(release) => {
                if release.record.spec_digest != digest {
                    return Err(FleetError::Conflict(
                        "a release is immutable: this one exists with another spec".into(),
                    ));
                }
                let before = release.record.state;
                let after = lifecycle::apply(before, &Event::Accepted)
                    .map_err(|e| FleetError::Conflict(e.to_string()))?;
                if after == before {
                    return Ok(after);
                }
                if self.draining.load(Ordering::SeqCst) {
                    return Err(FleetError::Unavailable("this host is shutting down".into()));
                }
                release.record.state = after;
                release.record.message = None;
                release.record.updated_ms = now_ms();
                release.record.drain_until_ms = None;
                release.failures = 0;
                self.persist(&release.record);
                !release.booting
            }
            None => {
                if self.draining.load(Ordering::SeqCst) {
                    return Err(FleetError::Unavailable("this host is shutting down".into()));
                }
                let now = now_ms();
                let record = Record {
                    service: key.service.clone(),
                    release: key.release.clone(),
                    scaling: spec.scaling.clone(),
                    spec,
                    spec_digest: digest,
                    state: ReleaseState::Booting,
                    message: None,
                    snapshot_id: None,
                    generation: 0,
                    created_ms: now,
                    updated_ms: now,
                    drain_until_ms: None,
                    runs: Vec::new(),
                };
                self.persist(&record);
                table.releases.insert(key.clone(), Release::new(record));
                true
            }
        };
        if boot && let Some(release) = table.releases.get_mut(&key) {
            release.booting = true;
            let fleet = self.clone();
            let k = key.clone();
            std::thread::spawn(move || fleet.boot_release(k));
        }
        Ok(ReleaseState::Booting)
    }

    pub fn status(&self, key: &ReleaseKey) -> Option<ReleaseStatus> {
        let table = lock(&self.table);
        let release = table.releases.get(key)?;
        Some(ReleaseStatus {
            state: release.record.state,
            message: release.record.message.clone(),
            snapshot_id: release.record.snapshot_id.clone(),
            instances: release.instances.len() as u32 + release.starting,
        })
    }

    pub fn scale(self: &Arc<Self>, key: &ReleaseKey, scaling: Scaling) -> Result<(), FleetError> {
        validate_scaling(&scaling)?;
        let mut table = lock(&self.table);
        let release = table.releases.get_mut(key).ok_or(FleetError::NotFound)?;
        let snapshot = &release.record.spec.scaling;
        // Memory and vCPUs are in the snapshot; only the policy and the
        // numbers around it change without a new release.
        if scaling.memory_mb != snapshot.memory_mb || scaling.cpus != snapshot.cpus {
            return Err(FleetError::Conflict(
                "memoryMb and cpus are fixed by the snapshot: deploy a new release to change them"
                    .into(),
            ));
        }
        release.record.scaling = scaling;
        release.record.updated_ms = now_ms();
        self.persist(&release.record);
        drop(table);
        self.changed.notify_all();
        Ok(())
    }

    pub fn delete(
        &self,
        key: &ReleaseKey,
        drain_seconds: Option<u32>,
    ) -> Result<ReleaseState, FleetError> {
        let mut table = lock(&self.table);
        let release = table.releases.get_mut(key).ok_or(FleetError::NotFound)?;
        let state = lifecycle::apply(release.record.state, &Event::DrainRequested)
            .map_err(|e| FleetError::Conflict(e.to_string()))?;
        if state == ReleaseState::Draining {
            let drain = drain_seconds
                .map(|s| Duration::from_secs(u64::from(s.min(3600))))
                .unwrap_or(self.opts.default_drain);
            let until = now_ms() + drain.as_millis() as u64;
            // A second DELETE may shorten a drain, never lengthen it.
            release.record.drain_until_ms = Some(
                release
                    .record
                    .drain_until_ms
                    .filter(|_| release.record.state == ReleaseState::Draining)
                    .map_or(until, |old| old.min(until)),
            );
        }
        release.record.state = state;
        release.record.updated_ms = now_ms();
        self.persist(&release.record);
        drop(table);
        self.changed.notify_all();
        Ok(state)
    }

    pub fn list(&self) -> Vec<ReleaseSummary> {
        let table = lock(&self.table);
        let mut out: Vec<ReleaseSummary> = table
            .releases
            .values()
            .map(|r| ReleaseSummary {
                service: r.record.service.clone(),
                release: r.record.release.clone(),
                site: r.record.spec.site.clone(),
                state: r.record.state,
            })
            .collect();
        out.sort_by(|a, b| (&a.service, &a.release).cmp(&(&b.service, &b.release)));
        out
    }

    // ------------------------------------------------------------------
    // Runs
    // ------------------------------------------------------------------

    /// Start a run of `key`, or answer the run `request.runId` names when
    /// this host has seen it (the flag is false then, and nothing starts).
    /// While another run of the same service is going, the run is recorded
    /// `skipped` and starts nothing, so a slow job never piles up.
    pub fn run(
        self: &Arc<Self>,
        key: &ReleaseKey,
        request: RunRequest,
    ) -> Result<(RunStatus, bool), FleetError> {
        validate_run(&request)?;
        let mut table = lock(&self.table);
        if let Some(seen) = table.releases.get(key).and_then(|r| {
            r.record
                .runs
                .iter()
                .find(|run| run.run_id == request.run_id)
        }) {
            return Ok((seen.clone(), false));
        }
        let going = table
            .releases
            .iter()
            .filter(|(k, _)| k.service == key.service)
            .flat_map(|(_, r)| r.record.runs.iter())
            .find(|run| run.state == RunState::Running)
            .map(|run| run.run_id.clone());
        let release = table.releases.get_mut(key).ok_or(FleetError::NotFound)?;
        if release.record.state != ReleaseState::Ready {
            return Err(FleetError::Conflict(format!(
                "the release is {}; a run starts only on a ready release",
                release.record.state.as_str()
            )));
        }
        if self.draining.load(Ordering::SeqCst) {
            return Err(FleetError::Unavailable("this host is shutting down".into()));
        }
        let at = rfc3339_ms(now_ms());
        let status = match going {
            Some(other) => RunStatus {
                run_id: request.run_id.clone(),
                state: RunState::Skipped,
                exit_code: None,
                message: Some(format!("run {other} of this service was still going")),
                started_at: at.clone(),
                finished_at: Some(at),
            },
            None => RunStatus {
                run_id: request.run_id.clone(),
                state: RunState::Running,
                exit_code: None,
                message: None,
                started_at: at,
                finished_at: None,
            },
        };
        push_run(&mut release.record, status.clone());
        record_updated(&mut release.record);
        let record = release.record.clone();
        drop(table);
        self.persist(&record);
        if status.state == RunState::Running {
            self.log(
                &record,
                LogLevel::Info,
                LogSource::Deploy,
                &format!("run {}: starting", status.run_id),
            );
            let fleet = self.clone();
            let key = key.clone();
            let run_id = status.run_id.clone();
            let timeout = Duration::from_secs(u64::from(request.timeout_seconds));
            std::thread::spawn(move || fleet.run_job(key, run_id, request.command, timeout));
        } else {
            self.log(
                &record,
                LogLevel::Warn,
                LogSource::Deploy,
                &format!(
                    "run {}: skipped, {}",
                    status.run_id,
                    status.message.as_deref().unwrap_or("")
                ),
            );
        }
        Ok((status, true))
    }

    pub fn run_status(&self, key: &ReleaseKey, run_id: &str) -> Result<RunStatus, FleetError> {
        let table = lock(&self.table);
        let release = table.releases.get(key).ok_or(FleetError::NotFound)?;
        release
            .record
            .runs
            .iter()
            .find(|r| r.run_id == run_id)
            .cloned()
            .ok_or(FleetError::NoSuchRun)
    }

    fn run_job(
        self: Arc<Self>,
        key: ReleaseKey,
        run_id: String,
        command: Option<String>,
        timeout: Duration,
    ) {
        let (state, exit_code, message) = self.run_machine(&key, command, timeout);
        let mut table = lock(&self.table);
        let Some(release) = table.releases.get_mut(&key) else {
            return;
        };
        let Some(run) = release.record.runs.iter_mut().find(|r| r.run_id == run_id) else {
            return;
        };
        run.state = state;
        run.exit_code = exit_code;
        run.message = message.clone();
        run.finished_at = Some(rfc3339_ms(now_ms()));
        record_updated(&mut release.record);
        let record = release.record.clone();
        drop(table);
        self.persist(&record);
        let level = if state == RunState::Succeeded {
            LogLevel::Info
        } else {
            LogLevel::Warn
        };
        let why = message.map(|m| format!(": {m}")).unwrap_or_default();
        self.log(
            &record,
            level,
            LogSource::Deploy,
            &format!("run {run_id}: {}{why}", state.as_str()),
        );
        self.changed.notify_all();
    }

    /// Boot one machine from the release's image, run the command in it to
    /// its end or the timeout, meter it into the release's usage, stop it.
    fn run_machine(
        &self,
        key: &ReleaseKey,
        command: Option<String>,
        timeout: Duration,
    ) -> RunOutcome {
        let Some(record) = self.record_of(key) else {
            return run_failed("the release is gone");
        };
        let image = match (self.fetch)(&record.spec.image) {
            Ok(image) => image,
            Err(e) => return run_failed(format!("fetching the image: {e}")),
        };
        let id = format!("run-{}", random_id());
        let resources = match self.prepare(&id, &record.spec.scaling) {
            Ok(resources) => resources,
            Err(e) => return run_failed(e),
        };
        let outcome = self.run_in_machine(key, &record, &image, &resources, command, timeout);
        self.release_resources(&resources);
        outcome
    }

    fn run_in_machine(
        &self,
        key: &ReleaseKey,
        record: &Record,
        image: &Path,
        resources: &Resources,
        command: Option<String>,
        timeout: Duration,
    ) -> RunOutcome {
        let deadline = Instant::now() + timeout;
        let spec = self.machine_spec(record, image);
        let machine = match self
            .vmm
            .boot(&resources.workdir, &placement(resources), &spec)
        {
            Ok(machine) => machine,
            Err(e) => return run_failed(format!("booting: {e}")),
        };
        let mut meter = Meter::default();
        let mut last_sample = Instant::now();
        self.bill_run(key, &mut meter, resources, &mut last_sample);
        let outcome = (|| -> Result<RunOutcome, RunOutcome> {
            let connect = (Instant::now() + self.opts.boot_connect_timeout).min(deadline);
            let (mut control, _hello) = Control::connect(&machine.vsock_socket(), connect)
                .map_err(|e| run_failed(format!("the guest agent did not answer: {e}")))?;
            let mut config = app_config(&record.spec);
            if command.is_some() {
                config.start = command;
            }
            control
                .send(&HostMessage::Run(config))
                .map_err(|e| run_failed(format!("starting the run: {e}")))?;
            loop {
                let now = Instant::now();
                if now >= deadline {
                    return Err((
                        RunState::TimedOut,
                        None,
                        Some(format!("stopped after {} s", timeout.as_secs())),
                    ));
                }
                if self.draining.load(Ordering::SeqCst) {
                    return Err(run_failed("the host is shutting down"));
                }
                if self
                    .record_of(key)
                    .is_none_or(|r| r.state == ReleaseState::Gone)
                {
                    return Err(run_failed("the release was removed"));
                }
                if now.saturating_duration_since(last_sample) >= SAMPLE_EVERY {
                    self.bill_run(key, &mut meter, resources, &mut last_sample);
                }
                let wait = deadline
                    .saturating_duration_since(now)
                    .clamp(Duration::from_millis(1), RUN_POLL);
                match control.next(Some(wait)) {
                    Ok(GuestMessage::Exited { code, signal }) => {
                        return Ok(match (code, signal) {
                            (Some(0), _) => (RunState::Succeeded, Some(0), None),
                            (code, Some(signal)) => (
                                RunState::Failed,
                                code,
                                Some(format!("ended by signal {signal}")),
                            ),
                            (Some(code), None) => (
                                RunState::Failed,
                                Some(code),
                                Some(format!("exited with code {code}")),
                            ),
                            (None, None) => run_failed("the command ended without a status"),
                        });
                    }
                    Ok(GuestMessage::Failed { message }) => return Err(run_failed(message)),
                    Ok(m @ GuestMessage::Log { .. }) => self.forward_log(record, &m),
                    Ok(_) => {}
                    Err(e)
                        if matches!(
                            e.kind(),
                            std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                        ) => {}
                    Err(e) => return Err(run_failed(format!("the machine stopped: {e}"))),
                }
            }
        })();
        self.bill_run(key, &mut meter, resources, &mut last_sample);
        let _ = machine.destroy();
        outcome.unwrap_or_else(|stopped| stopped)
    }

    /// Read a run's machine and add what it used to its release's usage,
    /// which the next report bills like an instance's.
    fn bill_run(
        &self,
        key: &ReleaseKey,
        meter: &mut Meter,
        resources: &Resources,
        last_sample: &mut Instant,
    ) {
        sample_meter(
            meter,
            resources.cgroup.as_deref(),
            last_sample,
            Instant::now(),
            self.epoch,
        );
        let usage = meter.take();
        if let Some(release) = lock(&self.table).releases.get_mut(key) {
            release.usage.add(usage);
        }
    }

    // ------------------------------------------------------------------
    // The proxy's side
    // ------------------------------------------------------------------

    /// An instance of `key` for one connection, starting one if the load
    /// asks for it and waiting at most the cold-start timeout.
    pub fn acquire(self: &Arc<Self>, key: &ReleaseKey) -> Result<Lease, AcquireError> {
        let deadline = Instant::now() + self.opts.cold_start_timeout;
        let mut table = lock(&self.table);
        let mut queued = false;
        loop {
            let now = Instant::now();
            let host_draining = self.draining.load(Ordering::SeqCst);
            let Some(release) = table.releases.get_mut(key) else {
                return Err(AcquireError::NotFound);
            };
            if !lifecycle::serves(release.record.state) || release.record.spec.job {
                if queued {
                    release.waiting = release.waiting.saturating_sub(1);
                }
                return Err(AcquireError::NotReady);
            }
            let draining = host_draining || release.record.state == ReleaseState::Draining;
            if draining && release.instances.is_empty() && release.starting == 0 {
                if queued {
                    release.waiting = release.waiting.saturating_sub(1);
                }
                return Err(AcquireError::NotReady);
            }
            if release.instances.is_empty() && release.starting == 0 && release.backing_off(now) {
                if queued {
                    release.waiting = release.waiting.saturating_sub(1);
                }
                return Err(AcquireError::Failing);
            }
            let loads: Vec<InstanceLoad> = release.instances.iter().map(|i| i.load(now)).collect();
            let others_waiting = release.waiting.saturating_sub(u32::from(queued));
            let route = scaling::route(
                &loads,
                release.starting,
                others_waiting,
                &release.record.scaling,
                draining,
            );
            let use_index = match route {
                Route::Use(i) => Some(i),
                Route::StartAndUse(i) => {
                    self.spawn_start(key, release);
                    Some(i)
                }
                Route::StartAndWait => {
                    self.spawn_start(key, release);
                    None
                }
                Route::Wait => None,
            };
            if let Some(index) = use_index {
                if queued {
                    release.waiting = release.waiting.saturating_sub(1);
                }
                let instance = &mut release.instances[index];
                instance.in_flight += 1;
                return Ok(Lease {
                    fleet: self.clone(),
                    key: key.clone(),
                    instance: instance.id.clone(),
                    vsock: instance.machine.vsock_socket(),
                });
            }
            if !queued {
                release.waiting += 1;
                queued = true;
            }
            let left = deadline.saturating_duration_since(now);
            if left.is_zero() {
                release.waiting = release.waiting.saturating_sub(1);
                return Err(AcquireError::Busy);
            }
            table = self
                .changed
                .wait_timeout(table, left)
                .map(|(t, _)| t)
                .unwrap_or_else(|e| e.into_inner().0);
        }
    }

    fn spawn_start(self: &Arc<Self>, key: &ReleaseKey, release: &mut Release) {
        release.starting += 1;
        let fleet = self.clone();
        let key = key.clone();
        std::thread::spawn(move || fleet.start_instance(key));
    }

    // ------------------------------------------------------------------
    // Boot, snapshot, restore
    // ------------------------------------------------------------------

    fn boot_release(self: Arc<Self>, key: ReleaseKey) {
        let job = self.record_of(&key).is_some_and(|r| r.spec.job);
        let result = if job {
            self.prepare_job(&key).map(|()| None)
        } else {
            self.boot_and_snapshot(&key).map(Some)
        };
        let mut table = lock(&self.table);
        let Some(release) = table.releases.get_mut(&key) else {
            return;
        };
        release.booting = false;
        let record = &mut release.record;
        match result {
            Ok(snapshot_id) => {
                let event = if snapshot_id.is_some() {
                    Event::SnapshotSaved
                } else {
                    Event::Prepared
                };
                if let Ok(state) = lifecycle::apply(record.state, &event) {
                    record.state = state;
                    record.snapshot_id = snapshot_id;
                    record.message = None;
                    record.generation = 0;
                }
            }
            Err(message) => {
                if let Ok(state) = lifecycle::apply(record.state, &Event::Failed(message.clone())) {
                    record.state = state;
                }
                record.message = Some(message.clone());
                let record = record.clone();
                self.log(
                    &record,
                    LogLevel::Error,
                    LogSource::Deploy,
                    &format!("boot failed: {message}"),
                );
            }
        }
        record_updated(&mut release.record);
        let record = release.record.clone();
        drop(table);
        self.persist(&record);
        self.changed.notify_all();
    }

    fn record_of(&self, key: &ReleaseKey) -> Option<Record> {
        lock(&self.table)
            .releases
            .get(key)
            .map(|r| r.record.clone())
    }

    fn still(&self, key: &ReleaseKey, state: ReleaseState) -> Result<(), String> {
        match self.record_of(key) {
            Some(r) if r.state == state => Ok(()),
            Some(r) => Err(format!("stopped: the release is now {}", r.state.as_str())),
            None => Err("stopped: the release is gone".into()),
        }
    }

    /// A job release: fetch its image, so a run does not wait for it and a
    /// bad image fails the deploy rather than the first run.
    fn prepare_job(&self, key: &ReleaseKey) -> Result<(), String> {
        let record = self.record_of(key).ok_or("the release is gone")?;
        self.log(
            &record,
            LogLevel::Info,
            LogSource::Deploy,
            "fetching the image",
        );
        (self.fetch)(&record.spec.image)?;
        self.still(key, ReleaseState::Booting)?;
        self.log(
            &record,
            LogLevel::Info,
            LogSource::Deploy,
            "ready; a scheduled job runs only when it is due",
        );
        Ok(())
    }

    /// Boot once, start the app, pass its health check, save memory and
    /// device state. Returns the snapshot's id.
    fn boot_and_snapshot(&self, key: &ReleaseKey) -> Result<String, String> {
        let record = self.record_of(key).ok_or("the release is gone")?;
        self.log(
            &record,
            LogLevel::Info,
            LogSource::Deploy,
            "fetching the image",
        );
        let image = (self.fetch)(&record.spec.image)?;
        self.still(key, ReleaseState::Booting)?;

        let id = format!("boot-{}", random_id());
        let resources = self.prepare(&id, &record.spec.scaling)?;
        let result = self.boot_inner(key, &record, &image, &resources);
        self.release_resources(&resources);
        result
    }

    fn boot_inner(
        &self,
        key: &ReleaseKey,
        record: &Record,
        image: &Path,
        resources: &Resources,
    ) -> Result<String, String> {
        let spec = self.machine_spec(record, image);
        self.log(record, LogLevel::Info, LogSource::Deploy, "booting");
        let machine = self
            .vmm
            .boot(&resources.workdir, &placement(resources), &spec)
            .map_err(|e| format!("booting: {e}"))?;
        let outcome = (|| {
            let deadline = Instant::now() + self.opts.boot_connect_timeout;
            let (mut control, _hello) = Control::connect(&machine.vsock_socket(), deadline)
                .map_err(|e| format!("the guest agent did not answer: {e}"))?;
            control
                .send(&HostMessage::Start(app_config(&record.spec)))
                .map_err(|e| format!("starting the app: {e}"))?;
            let health = Duration::from_secs(u64::from(record.spec.health_timeout_seconds) + 10);
            let mut forward = |m: &GuestMessage| self.forward_log(record, m);
            control.until(
                Instant::now() + health,
                |m| matches!(m, GuestMessage::Ready { .. }),
                &mut forward,
            )?;
            // The control connection closes here; the snapshot resets it in
            // the guest anyway.
            drop(control);
            self.set_state(key, Event::HealthPassed)?;
            self.log(
                record,
                LogLevel::Info,
                LogSource::Deploy,
                "healthy; snapshotting",
            );
            machine.pause().map_err(|e| format!("pausing: {e}"))?;
            let dir = self.store.snapshot_dir(key);
            let _ = std::fs::remove_dir_all(&dir);
            machine
                .snapshot(&dir)
                .map_err(|e| format!("snapshotting: {e}"))?;
            Ok::<_, String>(())
        })();
        let _ = machine.destroy();
        outcome?;
        self.still(key, ReleaseState::Snapshotting)?;
        self.log(record, LogLevel::Info, LogSource::Deploy, "ready");
        Ok(format!("snap-{}", random_id()))
    }

    fn set_state(&self, key: &ReleaseKey, event: Event) -> Result<(), String> {
        let mut table = lock(&self.table);
        let release = table.releases.get_mut(key).ok_or("the release is gone")?;
        let state = lifecycle::apply(release.record.state, &event).map_err(|e| e.to_string())?;
        release.record.state = state;
        record_updated(&mut release.record);
        let record = release.record.clone();
        drop(table);
        self.persist(&record);
        Ok(())
    }

    fn machine_spec(&self, record: &Record, image: &Path) -> MachineSpec {
        let scaling = &record.spec.scaling;
        let mut cmdline = String::from(
            "console=ttyS0 reboot=k panic=1 root=/dev/vda ro init=/sbin/iwh-guest iwh.app=/dev/vdb:erofs",
        );
        if let Some(net) = &self.opts.network {
            cmdline.push(' ');
            cmdline.push_str(&network::guest_cmdline(&net.dns));
        }
        let mut mac = [0u8; 6];
        iwh_vmm::identity::fill_random(&mut mac);
        MachineSpec {
            vcpus: (scaling.cpus.ceil() as u32).max(1),
            memory_mib: scaling.memory_mb,
            kernel: self.opts.kernel.clone(),
            cmdline,
            disks: vec![
                iwh_vmm::Disk {
                    path: self.opts.base_image.clone(),
                    read_only: true,
                },
                iwh_vmm::Disk {
                    path: image.to_path_buf(),
                    read_only: true,
                },
            ],
            tap: self
                .opts
                .network
                .as_ref()
                .map(|_| iwh_vmm::TAP_DEVICE.to_owned()),
            mac: iwh_vmm::identity::local_mac(mac),
            vsock_cid: iwh_vmm::GUEST_CID,
        }
    }

    fn start_instance(self: Arc<Self>, key: ReleaseKey) {
        let result = self.restore_instance(&key);
        let mut table = lock(&self.table);
        let Some(release) = table.releases.get_mut(&key) else {
            drop(table);
            if let Ok((instance, _)) = result {
                self.discard(instance);
            }
            return;
        };
        release.starting = release.starting.saturating_sub(1);
        let mut discard = None;
        match result {
            Ok((instance, control)) => {
                if lifecycle::serves(release.record.state) {
                    release.failures = 0;
                    let id = instance.id.clone();
                    release.instances.push(instance);
                    let fleet = self.clone();
                    let k = key.clone();
                    std::thread::spawn(move || fleet.watch(k, id, control));
                } else {
                    discard = Some(instance);
                }
            }
            Err(message) => {
                release.failures += 1;
                release.last_failure = Some(Instant::now());
                let record = release.record.clone();
                drop(table);
                self.log(
                    &record,
                    LogLevel::Error,
                    LogSource::Deploy,
                    &format!("an instance did not start: {message}"),
                );
                self.changed.notify_all();
                return;
            }
        }
        drop(table);
        if let Some(instance) = discard {
            self.discard(instance);
        }
        self.changed.notify_all();
    }

    fn restore_instance(&self, key: &ReleaseKey) -> Result<(Instance, Control), String> {
        let (record, generation) = {
            let mut table = lock(&self.table);
            let release = table.releases.get_mut(key).ok_or("the release is gone")?;
            release.record.generation += 1;
            (release.record.clone(), release.record.generation)
        };
        self.persist(&record);
        let id = random_id();
        let resources = self.prepare(&id, &record.spec.scaling)?;
        let snapshot = Snapshot {
            backend: self.vmm.backend(),
            dir: self.store.snapshot_dir(key),
        };
        let machine = match self.vmm.restore(
            &resources.workdir,
            &placement(&resources),
            &snapshot,
            self.opts.memory_restore,
        ) {
            Ok(m) => m,
            Err(e) => {
                self.release_resources(&resources);
                return Err(format!("restoring: {e}"));
            }
        };
        let handshake = (|| {
            let deadline = Instant::now() + Duration::from_secs(10);
            let (mut control, _hello) = Control::connect(&machine.vsock_socket(), deadline)
                .map_err(|e| format!("the restored guest did not answer: {e}"))?;
            let identity = iwh_vmm::identity::fresh_identity(
                generation,
                &id,
                now_ns(),
                &mut iwh_vmm::identity::fill_random,
            );
            control
                .send(&HostMessage::Restore(identity))
                .map_err(|e| format!("sending the restore identity: {e}"))?;
            let mut forward = |m: &GuestMessage| self.forward_log(&record, m);
            control.until(
                deadline,
                |m| matches!(m, GuestMessage::Restored { .. }),
                &mut forward,
            )?;
            Ok::<_, String>(control)
        })();
        match handshake {
            Ok(control) => {
                let now = Instant::now();
                Ok((
                    Instance {
                        id,
                        machine,
                        resources,
                        in_flight: 0,
                        idle_since: now,
                        meter: Meter::default(),
                        last_sample: now,
                    },
                    control,
                ))
            }
            Err(e) => {
                let _ = machine.destroy();
                self.release_resources(&resources);
                Err(e)
            }
        }
    }

    /// Read an instance's control connection for as long as it lives: app
    /// output to the logs, and an exit takes the instance away.
    fn watch(self: Arc<Self>, key: ReleaseKey, id: String, mut control: Control) {
        loop {
            match control.next(None) {
                Ok(GuestMessage::Exited { code, signal }) => {
                    if let Some(record) = self.record_of(&key) {
                        self.log(
                            &record,
                            LogLevel::Warn,
                            LogSource::App,
                            &format!("the app exited (code {code:?}, signal {signal:?}); its instance is removed"),
                        );
                    }
                    self.remove_instance(&key, &id);
                    return;
                }
                Ok(m @ GuestMessage::Log { .. }) => {
                    if let Some(record) = self.record_of(&key) {
                        self.forward_log(&record, &m);
                    }
                }
                Ok(_) => {}
                // The machine went away (destroyed, or crashed: the tick
                // notices a dead VMM).
                Err(_) => return,
            }
        }
    }

    fn remove_instance(&self, key: &ReleaseKey, id: &str) {
        let mut table = lock(&self.table);
        let now = Instant::now();
        let instance = table.releases.get_mut(key).and_then(|release| {
            let index = release.instances.iter().position(|i| i.id == id)?;
            let mut instance = release.instances.remove(index);
            instance.sample(now, self.epoch);
            release.usage.add(instance.meter.take());
            Some(instance)
        });
        drop(table);
        if let Some(instance) = instance {
            self.discard(instance);
        }
        self.changed.notify_all();
    }

    /// Stop an instance's machine and give back what it held.
    fn discard(&self, instance: Instance) {
        let _ = instance.machine.destroy();
        self.release_resources(&instance.resources);
    }

    // ------------------------------------------------------------------
    // Per-machine resources
    // ------------------------------------------------------------------

    fn prepare(&self, id: &str, scaling: &Scaling) -> Result<Resources, String> {
        let workdir = self.opts.data_dir.join("machines").join(id);
        std::fs::create_dir_all(&workdir).map_err(|e| format!("{}: {e}", workdir.display()))?;
        let mut resources = Resources {
            workdir,
            ..Resources::default()
        };
        if self.opts.network.is_some() {
            let slot = {
                let mut table = lock(&self.table);
                let slot = (0..network::SLOTS).find(|s| !table.slots.contains(s));
                if let Some(s) = slot {
                    table.slots.insert(s);
                }
                slot
            };
            let Some(slot) = slot else {
                self.release_resources(&resources);
                return Err("no network slots left on this host".into());
            };
            let ns = network::namespace(id);
            resources.slot = Some(slot);
            resources.netns = Some(ns.clone());
            for command in network::create_commands(slot, &ns).unwrap_or_default() {
                if let Err(e) = self.runner.run(&command, None) {
                    self.release_resources(&resources);
                    return Err(format!("network: {e}"));
                }
            }
        }
        if let Some(root) = &self.opts.cgroup_root {
            let cgroup = root.join(id);
            match std::fs::create_dir(&cgroup) {
                Ok(()) => {
                    let quota = (scaling.cpus.max(0.01) * 100_000.0).round() as u64;
                    let _ = std::fs::write(cgroup.join("cpu.max"), format!("{quota} 100000"));
                    let memory = (u64::from(scaling.memory_mb) + VMM_OVERHEAD_MB) * 1024 * 1024;
                    let _ = std::fs::write(cgroup.join("memory.max"), memory.to_string());
                    resources.cgroup = Some(cgroup);
                }
                Err(e) => {
                    // No cgroup: the machine runs unlimited and is billed on
                    // time alive only. Said loudly, never silently.
                    eprintln!("iwh-agent: cgroup {}: {e}", cgroup.display());
                }
            }
        }
        Ok(resources)
    }

    fn release_resources(&self, resources: &Resources) {
        if let Some(ns) = &resources.netns {
            for command in network::destroy_commands(ns) {
                let _ = self.runner.run(&command, None);
            }
        }
        if let Some(slot) = resources.slot {
            lock(&self.table).slots.remove(&slot);
        }
        if let Some(cgroup) = &resources.cgroup {
            remove_cgroup(cgroup);
        }
        let _ = std::fs::remove_dir_all(&resources.workdir);
    }

    // ------------------------------------------------------------------
    // The tick: floors, idleness, drains, dead machines, metering
    // ------------------------------------------------------------------

    pub fn tick(self: &Arc<Self>) {
        let now = Instant::now();
        let now_wall = now_ms();
        let host_draining = self.draining.load(Ordering::SeqCst);
        let mut discard = Vec::new();
        let mut starts = Vec::new();
        let mut persist = Vec::new();
        let mut gone = Vec::new();
        {
            let mut table = lock(&self.table);
            let sample = now.saturating_duration_since(table.last_sample) >= SAMPLE_EVERY;
            if sample {
                table.last_sample = now;
            }
            for (key, release) in table.releases.iter_mut() {
                // Machines whose VMM died.
                let mut i = 0;
                while i < release.instances.len() {
                    if release.instances[i].machine.alive() {
                        if sample {
                            release.instances[i].sample(now, self.epoch);
                        }
                        i += 1;
                    } else {
                        let mut dead = release.instances.remove(i);
                        dead.sample(now, self.epoch);
                        release.usage.add(dead.meter.take());
                        discard.push(dead);
                    }
                }
                match release.record.state {
                    // A job's machines are its runs', which end on their own.
                    ReleaseState::Ready if release.record.spec.job => {}
                    ReleaseState::Ready => {
                        let n = scaling::to_start(
                            release.instances.len() as u32,
                            release.starting,
                            &release.record.scaling,
                            host_draining || release.backing_off(now),
                        );
                        for _ in 0..n {
                            release.starting += 1;
                            starts.push(key.clone());
                        }
                        let loads: Vec<InstanceLoad> =
                            release.instances.iter().map(|i| i.load(now)).collect();
                        let mut stop =
                            scaling::to_stop(&loads, &release.record.scaling, self.opts.idle);
                        stop.sort_unstable_by(|a, b| b.cmp(a));
                        for index in stop {
                            let mut instance = release.instances.remove(index);
                            instance.sample(now, self.epoch);
                            release.usage.add(instance.meter.take());
                            discard.push(instance);
                        }
                    }
                    ReleaseState::Draining => {
                        let busy = release.instances.iter().any(|i| i.in_flight > 0)
                            || running_runs(&release.record) > 0;
                        let overdue = release.record.drain_until_ms.is_none_or(|t| now_wall >= t);
                        if (!busy || overdue) && release.starting == 0 && !release.booting {
                            for mut instance in release.instances.drain(..) {
                                instance.sample(now, self.epoch);
                                release.usage.add(instance.meter.take());
                                discard.push(instance);
                            }
                            release.record.state = ReleaseState::Gone;
                            record_updated(&mut release.record);
                            persist.push(release.record.clone());
                            gone.push(key.clone());
                        }
                    }
                    _ => {}
                }
            }
            // Forget releases gone long enough.
            let expired: Vec<ReleaseKey> = table
                .releases
                .iter()
                .filter(|(_, r)| {
                    r.record.state == ReleaseState::Gone
                        && now_wall.saturating_sub(r.record.updated_ms)
                            > crate::reaper::KEEP_GONE_MS
                        && r.usage == Usage::default()
                })
                .map(|(k, _)| k.clone())
                .collect();
            for key in expired {
                table.releases.remove(&key);
                let _ = self.store.remove(&key);
            }
        }
        for record in persist {
            self.persist(&record);
        }
        for key in gone {
            self.store.remove_snapshot(&key);
        }
        for instance in discard {
            let fleet = self.clone();
            std::thread::spawn(move || fleet.discard(instance));
        }
        for key in starts {
            let fleet = self.clone();
            std::thread::spawn(move || fleet.start_instance(key));
        }
        self.changed.notify_all();
    }

    /// Usage since the last call, one report per release that ran anything.
    pub fn take_usage(&self) -> Vec<InstanceReport> {
        let now = Instant::now();
        let at = rfc3339_ms(now_ms());
        let mut table = lock(&self.table);
        let mut out = Vec::new();
        for release in table.releases.values_mut() {
            let mut usage = std::mem::take(&mut release.usage);
            for instance in &mut release.instances {
                instance.sample(now, self.epoch);
                usage.add(instance.meter.take());
            }
            let running = running_runs(&release.record);
            if usage == Usage::default() && release.instances.is_empty() && running == 0 {
                continue;
            }
            let record = &release.record;
            let reserved = (record.scaling.policy == ScalingPolicy::Persistent)
                .then_some(record.spec.scaling.memory_mb);
            out.push(InstanceReport {
                environment_id: record.spec.environment_id.clone(),
                release_id: record.release_id().to_owned(),
                service_id: record.spec.service_id.clone(),
                site: record.spec.site.clone(),
                instances: release.instances.len() as u32 + running,
                cpu_ms: usage.cpu_ms(),
                memory_gb_seconds: usage.memory_gb_seconds(reserved),
                at: at.clone(),
            });
        }
        out
    }

    pub fn take_logs(&self, max: usize) -> Vec<IngestLog> {
        let mut logs = lock(&self.logs);
        let n = logs.len().min(max);
        logs.drain(..n).collect()
    }

    /// Put logs back after a failed report, oldest first, within the limit.
    pub fn return_logs(&self, lines: Vec<IngestLog>) {
        let mut logs = lock(&self.logs);
        for line in lines.into_iter().rev() {
            if logs.len() >= LOG_LIMIT {
                break;
            }
            logs.push_front(line);
        }
    }

    /// Instances in use right now, for a host drain.
    pub fn in_flight(&self) -> u32 {
        lock(&self.table)
            .releases
            .values()
            .flat_map(|r| r.instances.iter())
            .map(|i| i.in_flight)
            .sum()
    }

    /// Stop taking new work, wait for requests in flight (WebSockets
    /// included) until `timeout`, then stop every machine. Records stay:
    /// the next start brings ready releases back.
    pub fn shutdown(self: &Arc<Self>, timeout: Duration) {
        self.draining.store(true, Ordering::SeqCst);
        self.changed.notify_all();
        let deadline = Instant::now() + timeout;
        while self.in_flight() > 0 && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(100));
        }
        let instances: Vec<Instance> = {
            let now = Instant::now();
            let mut table = lock(&self.table);
            let mut out = Vec::new();
            for release in table.releases.values_mut() {
                for mut instance in release.instances.drain(..) {
                    // The last reading, so the final report bills it.
                    instance.sample(now, self.epoch);
                    release.usage.add(instance.meter.take());
                    out.push(instance);
                }
            }
            out
        };
        for instance in instances {
            self.discard(instance);
        }
    }

    /// The images (by digest) of releases that are not gone.
    pub fn image_digests(&self) -> BTreeSet<String> {
        lock(&self.table)
            .releases
            .values()
            .filter(|r| r.record.state != ReleaseState::Gone)
            .map(|r| r.record.spec.image.sha256.clone())
            .collect()
    }

    pub fn is_draining(&self) -> bool {
        self.draining.load(Ordering::SeqCst)
    }

    // ------------------------------------------------------------------
    // Records and logs
    // ------------------------------------------------------------------

    fn persist(&self, record: &Record) {
        if let Err(e) = self.store.save(record) {
            eprintln!("iwh-agent: saving {}: {e}", record.key());
        }
    }

    fn forward_log(&self, record: &Record, message: &GuestMessage) {
        if let GuestMessage::Log {
            stream,
            line,
            at_ms,
        } = message
        {
            let level = match stream {
                Stream::Stdout => LogLevel::Info,
                Stream::Stderr => LogLevel::Warn,
            };
            self.push_log(record, level, LogSource::App, line.clone(), *at_ms);
        }
    }

    fn log(&self, record: &Record, level: LogLevel, source: LogSource, message: &str) {
        self.push_log(record, level, source, message.to_owned(), now_ms());
    }

    fn push_log(
        &self,
        record: &Record,
        level: LogLevel,
        source: LogSource,
        message: String,
        at_ms: u64,
    ) {
        let mut logs = lock(&self.logs);
        if logs.len() >= LOG_LIMIT {
            logs.pop_front();
        }
        logs.push_back(IngestLog {
            environment_id: record.spec.environment_id.clone(),
            line: LogLine {
                at: rfc3339_ms(at_ms),
                release_id: Some(record.release_id().to_owned()),
                service_name: record.spec.service_name.clone(),
                placement_key: None,
                level,
                source,
                message,
            },
        });
    }
}

fn record_updated(record: &mut Record) {
    record.updated_ms = now_ms();
}

fn placement(resources: &Resources) -> Placement {
    Placement {
        netns: resources.netns.clone(),
        cgroup: resources.cgroup.clone(),
    }
}

fn app_config(spec: &ReleaseSpec) -> AppConfig {
    AppConfig {
        start: spec.start.clone(),
        port: spec.port,
        env: spec.env.clone(),
        health_check_path: spec.health_check_path.clone(),
        health_timeout_seconds: spec.health_timeout_seconds,
    }
}

/// Kill everything in a cgroup and remove it.
pub fn remove_cgroup(cgroup: &Path) {
    // `cgroup.kill` (Linux 5.14+) kills every process in it at once.
    let _ = std::fs::write(cgroup.join("cgroup.kill"), "1");
    for _ in 0..50 {
        if std::fs::remove_dir(cgroup).is_ok() || !cgroup.exists() {
            return;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}

pub fn validate_scaling(scaling: &Scaling) -> Result<(), FleetError> {
    let bad = |m: &str| Err(FleetError::BadRequest(m.to_owned()));
    if scaling.max_instances == 0 || scaling.max_instances > 1000 {
        return bad("maxInstances must be 1 to 1000");
    }
    if scaling.min_instances > scaling.max_instances {
        return bad("minInstances is above maxInstances");
    }
    if scaling.target_concurrency == 0 || scaling.target_concurrency > 10_000 {
        return bad("targetConcurrency must be 1 to 10000");
    }
    if !(64..=65_536).contains(&scaling.memory_mb) {
        return bad("memoryMb must be 64 to 65536");
    }
    if !(scaling.cpus.is_finite() && scaling.cpus > 0.0 && scaling.cpus <= 32.0) {
        return bad("cpus must be above 0 and at most 32");
    }
    Ok(())
}

pub fn validate_run(request: &RunRequest) -> Result<(), FleetError> {
    let bad = |m: String| Err(FleetError::BadRequest(m));
    if !store::valid_name(&request.run_id) {
        return bad(
            "runId must be 1 to 128 of A-Z, a-z, 0-9, '.', '_' and '-', not starting with a dot"
                .into(),
        );
    }
    if request.timeout_seconds == 0 || request.timeout_seconds > MAX_RUN_TIMEOUT_SECONDS {
        return bad(format!(
            "timeoutSeconds must be 1 to {MAX_RUN_TIMEOUT_SECONDS}"
        ));
    }
    if let Some(command) = &request.command
        && (command.trim().is_empty() || command.len() > MAX_RUN_COMMAND || command.contains('\0'))
    {
        return bad(format!(
            "command must be 1 to {MAX_RUN_COMMAND} bytes, without NUL"
        ));
    }
    Ok(())
}

pub fn validate_spec(spec: &ReleaseSpec) -> Result<(), FleetError> {
    validate_scaling(&spec.scaling)?;
    let bad = |m: &str| Err(FleetError::BadRequest(m.to_owned()));
    if spec.port == 0 {
        return bad("port must be 1 to 65535");
    }
    // Empty means no health check: a job is never checked, and any other
    // release is ready once its port listens or it has stayed up a while
    // (`iwh-guest`'s `health::wait_unchecked`), which is what a background
    // worker that never listens needs.
    if !spec.health_check_path.is_empty()
        && (!spec.health_check_path.starts_with('/') || spec.health_check_path.len() > 2048)
    {
        return bad("healthCheckPath must start with /");
    }
    if spec.health_timeout_seconds == 0 || spec.health_timeout_seconds > 600 {
        return bad("healthTimeoutSeconds must be 1 to 600");
    }
    if spec.env.len() > 1000
        || spec
            .env
            .iter()
            .any(|(k, v)| k.is_empty() || k.contains(['=', '\0']) || v.contains('\0'))
    {
        return bad("env has an invalid name or value");
    }
    if !crate::image::valid_sha256(&spec.image.sha256) {
        return bad("image.sha256 must be 64 lowercase hex digits");
    }
    Ok(())
}

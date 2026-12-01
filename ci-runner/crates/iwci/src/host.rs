//! What the host is, for deciding where work goes: how fast one of its
//! cores is, how many cores it has, and how many of them are busy now.
//!
//! The proxy places a run by these (`/v1/capacity`'s `core_speed`,
//! `cores` and `cpu_busy`), and a split run moves work to a helper when
//! the runner that has it is out of cores (`schedule_split.rs`). A single
//! slow core costs every single-threaded step of a job (a `tsc`, a bundler,
//! a linker), which no number of other cores wins back, so a faster core
//! is worth more than a larger machine until a run is wider than the
//! faster one.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

/// How fast one core of this host is: work units a millisecond of a fixed
/// single-threaded workload ([`measure_core_speed`]), the best of a few
/// tries. Only a ratio between hosts means anything. Measured once, at
/// start (`iwci serve`), when the host is idle.
pub fn measure_core_speed() -> f64 {
    // A few short tries, best of them: the first warms the caches and the
    // clock, and a busy moment on the host only ever makes one slower.
    (0..5).map(|_| core_speed_once()).fold(0.0, f64::max)
}

/// One timing of the workload: about 50 to 100 ms on a current core.
fn core_speed_once() -> f64 {
    const UNITS: u64 = 64;
    let started = Instant::now();
    let mut acc = 0u64;
    for unit in 0..UNITS {
        acc = acc.wrapping_add(work_unit(unit));
    }
    std::hint::black_box(acc);
    let ms = started.elapsed().as_secs_f64() * 1000.0;
    if ms <= 0.0 { 0.0 } else { UNITS as f64 / ms }
}

/// What compilers, bundlers and test runners spend a core on: branches
/// that depend on data, hashing, and memory reads a cache line apart in a
/// working set larger than the L2 cache, with no instruction a CPU has a
/// special unit for (no SIMD, no hardware hash).
fn work_unit(seed: u64) -> u64 {
    const LEN: usize = 1 << 17; // 128 Ki u64s: 1 MiB
    thread_local! {
        static TABLE: std::cell::RefCell<Vec<u64>> = const { std::cell::RefCell::new(Vec::new()) };
    }
    TABLE.with(|table| {
        let mut table = table.borrow_mut();
        if table.len() != LEN {
            let mut x = 0x9e37_79b9_7f4a_7c15u64;
            *table = (0..LEN)
                .map(|_| {
                    x ^= x << 13;
                    x ^= x >> 7;
                    x ^= x << 17;
                    x
                })
                .collect();
        }
        let mut h = seed ^ 0xcbf2_9ce4_8422_2325;
        let mut i = (seed as usize) % LEN;
        for _ in 0..40_000 {
            let v = table[i];
            // FNV-1a over the bytes of what was read, by hand.
            for b in v.to_le_bytes() {
                h = (h ^ u64::from(b)).wrapping_mul(0x0000_0100_0000_01b3);
            }
            // A branch the predictor cannot learn.
            i = if h & 1 == 0 {
                (i + (h as usize >> 7) % 4096 + 8) % LEN
            } else {
                (h as usize >> 3) % LEN
            };
        }
        h
    })
}

/// This host's physical cores (a core's hardware threads counted once),
/// read from `/sys`; `None` where that is not there.
pub fn physical_cores() -> Option<usize> {
    let entries = std::fs::read_dir("/sys/devices/system/cpu").ok()?;
    let mut cores = std::collections::HashSet::new();
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        let Some(n) = name.strip_prefix("cpu") else {
            continue;
        };
        if n.is_empty() || !n.bytes().all(|b| b.is_ascii_digit()) {
            continue;
        }
        let topology = entry.path().join("topology");
        let package = std::fs::read_to_string(topology.join("physical_package_id"))
            .ok()
            .map(|s| s.trim().to_string())
            .unwrap_or_default();
        // `core_cpus_list` names the hardware threads of one core; older
        // kernels call it `thread_siblings_list`.
        let siblings = std::fs::read_to_string(topology.join("core_cpus_list"))
            .or_else(|_| std::fs::read_to_string(topology.join("thread_siblings_list")))
            .ok()?;
        cores.insert((package, siblings.trim().to_string()));
    }
    (!cores.is_empty()).then_some(cores.len())
}

/// The cores a host's jobs can keep busy without slowing each other down:
/// its physical cores, and a quarter of a core for each further hardware
/// thread (two threads on one core get about 1.25 times what one does).
/// At most `cpus`, the runner's own limit.
pub fn core_budget(cpus: usize, physical: Option<usize>) -> f64 {
    let cpus = cpus.max(1) as f64;
    match physical {
        Some(p) if p > 0 && (p as f64) < cpus => p as f64 + (cpus - p as f64) * 0.25,
        _ => cpus,
    }
}

/// How many of the host's CPUs are busy, as a moving average over the
/// last few seconds: read from `/proc/stat` every half second by a thread
/// of its own ([`CpuLoad::start`]).
pub struct CpuLoad {
    /// Busy CPUs, as the bits of an `f64`.
    busy: AtomicU64,
    /// Set once a second sample has been taken.
    known: std::sync::atomic::AtomicBool,
}

/// How often the load is read.
const SAMPLE: Duration = Duration::from_millis(500);
/// How much a sample moves the average: about the last two seconds count.
const LOAD_WEIGHT: f64 = 0.25;

static LOAD: OnceLock<Option<Arc<CpuLoad>>> = OnceLock::new();

impl CpuLoad {
    /// The process's sampler, started the first time it is asked for;
    /// `None` on a host without `/proc/stat`.
    pub fn get() -> Option<Arc<CpuLoad>> {
        LOAD.get_or_init(Self::start).clone()
    }

    fn start() -> Option<Arc<CpuLoad>> {
        read_proc_stat()?;
        let load = Arc::new(CpuLoad {
            busy: AtomicU64::new(0f64.to_bits()),
            known: std::sync::atomic::AtomicBool::new(false),
        });
        let sampler = load.clone();
        std::thread::Builder::new()
            .name("iwci-cpu-load".into())
            .spawn(move || {
                let mut last = read_proc_stat();
                loop {
                    std::thread::sleep(SAMPLE);
                    let now = read_proc_stat();
                    if let (Some(a), Some(b)) = (last, now) {
                        let total = b.total.saturating_sub(a.total);
                        let idle = b.idle.saturating_sub(a.idle);
                        if total > 0 {
                            let busy = (total - idle) as f64 / total as f64 * b.cpus as f64;
                            sampler.record(busy);
                        }
                    }
                    last = now.or(last);
                }
            })
            .ok()?;
        Some(load)
    }

    fn record(&self, busy: f64) {
        let first = !self.known.swap(true, Ordering::SeqCst);
        let _ = self
            .busy
            .fetch_update(Ordering::Relaxed, Ordering::Relaxed, |old| {
                let old = f64::from_bits(old);
                let new = if first {
                    busy
                } else {
                    old + (busy - old) * LOAD_WEIGHT
                };
                Some(new.to_bits())
            });
    }

    /// Busy CPUs (hardware threads) now, averaged; `None` until measured.
    pub fn busy(&self) -> Option<f64> {
        self.known
            .load(Ordering::SeqCst)
            .then(|| f64::from_bits(self.busy.load(Ordering::Relaxed)))
    }

    #[cfg(test)]
    pub(crate) fn fixed(busy: f64) -> Arc<CpuLoad> {
        Arc::new(CpuLoad {
            busy: AtomicU64::new(busy.to_bits()),
            known: std::sync::atomic::AtomicBool::new(true),
        })
    }
}

/// The CPU time counters of `/proc/stat`'s first line, and how many CPUs
/// it counts.
#[derive(Clone, Copy)]
struct ProcStat {
    total: u64,
    idle: u64,
    cpus: usize,
}

fn read_proc_stat() -> Option<ProcStat> {
    let text = std::fs::read_to_string("/proc/stat").ok()?;
    parse_proc_stat(&text)
}

fn parse_proc_stat(text: &str) -> Option<ProcStat> {
    let mut lines = text.lines();
    let first = lines.next()?;
    let mut fields = first.split_whitespace();
    if fields.next()? != "cpu" {
        return None;
    }
    let values: Vec<u64> = fields.map_while(|f| f.parse().ok()).collect();
    if values.len() < 4 {
        return None;
    }
    // user nice system idle iowait irq softirq steal (guest time is in
    // user already). Waiting on I/O is idle for a CPU's purposes.
    let total: u64 = values.iter().take(8).sum();
    let idle = values[3] + values.get(4).copied().unwrap_or(0);
    let cpus = lines
        .filter(|l| {
            l.strip_prefix("cpu")
                .is_some_and(|r| r.starts_with(|c: char| c.is_ascii_digit()))
        })
        .count();
    Some(ProcStat {
        total,
        idle,
        cpus: cpus.max(1),
    })
}

/// What a runner knows of its own cores, for the scheduler and
/// `/v1/capacity`.
#[derive(Clone)]
pub struct Cores {
    /// The cores promised to jobs running now, in hundredths
    /// ([`Cores::claim`]): what a burst of jobs that all started a moment
    /// ago will keep busy, before the load says so.
    claimed: Arc<AtomicU64>,
    /// [`core_budget`] for the runner's `cpus`.
    pub budget: f64,
    /// [`physical_cores`].
    pub physical: Option<usize>,
    /// [`measure_core_speed`], when it was measured.
    pub speed: Option<f64>,
    /// The live load, where it can be read.
    pub load: Option<Arc<CpuLoad>>,
}

impl std::fmt::Debug for Cores {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Cores")
            .field("budget", &self.budget)
            .field("physical", &self.physical)
            .field("speed", &self.speed)
            .field("busy", &self.load.as_ref().and_then(|l| l.busy()))
            .finish()
    }
}

impl Cores {
    /// This host's, for a runner given `cpus`: its speed measured now,
    /// which takes about half a second of one core.
    pub fn of_host(cpus: usize) -> Self {
        let physical = physical_cores();
        Cores {
            claimed: Arc::default(),
            budget: core_budget(cpus, physical),
            physical,
            speed: Some(measure_core_speed()),
            load: CpuLoad::get(),
        }
    }

    /// Cores without a measurement, for tests and hosts that cannot say.
    pub fn new(budget: f64, load: Option<Arc<CpuLoad>>) -> Self {
        Cores {
            claimed: Arc::default(),
            budget,
            physical: None,
            speed: None,
            load,
        }
    }

    /// Promises `cores` to a job starting now, until the claim is dropped.
    pub fn claim(&self, cores: f64) -> CoreClaim {
        let amount = (cores.max(0.0) * 100.0).round() as u64;
        self.claimed.fetch_add(amount, Ordering::SeqCst);
        CoreClaim {
            claimed: self.claimed.clone(),
            amount,
        }
    }

    /// The cores promised to running jobs.
    pub fn claimed(&self) -> f64 {
        self.claimed.load(Ordering::SeqCst) as f64 / 100.0
    }

    /// Busy cores now, averaged; `None` where the load cannot be read.
    pub fn busy(&self) -> Option<f64> {
        self.load.as_ref().and_then(|l| l.busy())
    }

    /// Whether `more` busy cores would take the host past what its cores
    /// can run at full speed: the busier of the load measured and the
    /// cores promised to running jobs, since jobs that all started a
    /// moment ago have not shown in the load yet. `false` while the load
    /// is unknown: a host that cannot say is never counted out.
    pub fn saturated(&self, more: f64) -> bool {
        self.load
            .as_ref()
            .and_then(|l| l.busy())
            .is_some_and(|busy| busy.max(self.claimed()) + more > self.budget)
    }
}

/// Cores promised to one running job ([`Cores::claim`]), given back when
/// dropped.
pub struct CoreClaim {
    claimed: Arc<AtomicU64>,
    amount: u64,
}

impl Drop for CoreClaim {
    fn drop(&mut self) {
        self.claimed.fetch_sub(self.amount, Ordering::SeqCst);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn proc_stat_counts_busy_and_cpus() {
        let text = "cpu  100 0 50 800 50 0 0 0 0 0\ncpu0 50 0 25 400 25 0 0 0 0 0\ncpu1 50 0 25 400 25 0 0 0 0 0\nintr 1\n";
        let s = parse_proc_stat(text).unwrap();
        assert_eq!(s.cpus, 2);
        assert_eq!(s.total, 1000);
        assert_eq!(s.idle, 850);
        assert!(parse_proc_stat("intr 1\n").is_none());
    }

    #[test]
    fn budget_counts_hardware_threads_as_a_quarter() {
        // A 16-core, 32-thread host.
        assert_eq!(core_budget(32, Some(16)), 20.0);
        // No SMT, or not known.
        assert_eq!(core_budget(96, Some(96)), 96.0);
        assert_eq!(core_budget(8, None), 8.0);
        // The runner held to fewer CPUs than the host has cores.
        assert_eq!(core_budget(8, Some(16)), 8.0);
    }

    #[test]
    fn saturated_only_when_known() {
        let cores = Cores::new(20.0, None);
        assert!(!cores.saturated(100.0));
        let cores = Cores::new(20.0, Some(CpuLoad::fixed(18.0)));
        assert!(!cores.saturated(1.0));
        assert!(cores.saturated(4.0));
    }

    #[test]
    fn cores_promised_to_jobs_count_before_the_load_shows_them() {
        // Twelve jobs of two cores started a moment ago: the load is still
        // near nothing, the claims are not.
        let cores = Cores::new(20.0, Some(CpuLoad::fixed(0.5)));
        let claims: Vec<_> = (0..9).map(|_| cores.claim(2.0)).collect();
        assert_eq!(cores.claimed(), 18.0);
        assert!(cores.saturated(4.0));
        drop(claims);
        assert_eq!(cores.claimed(), 0.0);
        assert!(!cores.saturated(4.0));
    }

    #[test]
    fn core_speed_is_positive_and_repeatable() {
        let a = measure_core_speed();
        let b = measure_core_speed();
        assert!(a > 0.0 && b > 0.0);
        // Same machine, same order of magnitude.
        assert!(a / b < 3.0 && b / a < 3.0, "{a} vs {b}");
    }
}

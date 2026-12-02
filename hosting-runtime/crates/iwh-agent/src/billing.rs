//! Metering from cgroups v2.
//!
//! Every instance's VMM runs in a cgroup of its own, entered before exec
//! (`iwh_vmm::launcher`), so everything the machine does is counted:
//!
//! - **CPU**: `cpu.stat` `usage_usec`, a counter; we bill its increase.
//! - **Memory**: `memory.current`, sampled and integrated over time with the
//!   trapezoid rule into byte-seconds, reported as GiB-seconds. A fluid
//!   release is billed on what it held; a persistent one on its reserved
//!   size (`memoryMb`) for every second an instance existed, whatever it
//!   touched. `memory.peak` is read for the instance's own record only.
//!
//! A restored clone's untouched pages are the snapshot file's page cache,
//! shared by every clone and charged to whichever cgroup first read them
//! (cgroup v2 charges a page cache page to the first toucher). So
//! `memory.current` under-counts a clone that reads pages a sibling already
//! brought in. The difference is what lazy restore saves; we do not bill
//! it.

use std::path::Path;
use std::time::Duration;

/// `usage_usec` from a `cpu.stat`.
pub fn parse_cpu_usage_usec(cpu_stat: &str) -> Option<u64> {
    cpu_stat.lines().find_map(|line| {
        let mut parts = line.split_whitespace();
        (parts.next()? == "usage_usec").then(|| parts.next()?.parse().ok())?
    })
}

/// A single-number cgroup file (`memory.current`, `memory.peak`); `max` is
/// none.
pub fn parse_bytes(text: &str) -> Option<u64> {
    text.trim().parse().ok()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Sample {
    /// Since an arbitrary fixed point (a monotonic clock).
    pub at: Duration,
    pub cpu_usage_usec: u64,
    pub memory_bytes: u64,
}

/// Read one instance's cgroup. None when it is gone or unreadable.
pub fn read_cgroup(cgroup: &Path, at: Duration) -> Option<Sample> {
    let cpu = std::fs::read_to_string(cgroup.join("cpu.stat")).ok()?;
    let memory = std::fs::read_to_string(cgroup.join("memory.current")).ok()?;
    Some(Sample {
        at,
        cpu_usage_usec: parse_cpu_usage_usec(&cpu)?,
        memory_bytes: parse_bytes(&memory)?,
    })
}

pub fn read_peak(cgroup: &Path) -> Option<u64> {
    parse_bytes(&std::fs::read_to_string(cgroup.join("memory.peak")).ok()?)
}

/// What one instance used since the last [`Meter::take`].
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Usage {
    pub cpu_usec: u64,
    pub memory_byte_seconds: f64,
    /// Seconds the instance existed (for reserved-size billing).
    pub alive_seconds: f64,
}

impl Usage {
    pub fn add(&mut self, other: Usage) {
        self.cpu_usec += other.cpu_usec;
        self.memory_byte_seconds += other.memory_byte_seconds;
        self.alive_seconds += other.alive_seconds;
    }

    pub fn cpu_ms(&self) -> f64 {
        self.cpu_usec as f64 / 1000.0
    }

    /// GiB-seconds: measured for fluid releases, reserved for persistent.
    pub fn memory_gb_seconds(&self, persistent_reserved_mb: Option<u32>) -> f64 {
        match persistent_reserved_mb {
            Some(mb) => self.alive_seconds * f64::from(mb) / 1024.0,
            None => self.memory_byte_seconds / (1024.0 * 1024.0 * 1024.0),
        }
    }
}

/// Integrates one instance's samples.
#[derive(Debug, Clone, Default)]
pub struct Meter {
    last: Option<Sample>,
    pending: Usage,
}

impl Meter {
    pub fn observe(&mut self, sample: Sample) {
        if let Some(last) = self.last {
            let dt = sample.at.saturating_sub(last.at).as_secs_f64();
            // A counter that went backwards was reset (a new cgroup with the
            // same name): count from zero.
            let cpu = if sample.cpu_usage_usec >= last.cpu_usage_usec {
                sample.cpu_usage_usec - last.cpu_usage_usec
            } else {
                sample.cpu_usage_usec
            };
            self.pending.cpu_usec += cpu;
            self.pending.memory_byte_seconds +=
                (last.memory_bytes as f64 + sample.memory_bytes as f64) / 2.0 * dt;
            self.pending.alive_seconds += dt;
        }
        self.last = Some(sample);
    }

    /// Time passed with no reading (a host without cgroups, or a cgroup that
    /// failed to read): still counts toward reserved size.
    pub fn observe_alive(&mut self, dt: Duration) {
        self.pending.alive_seconds += dt.as_secs_f64();
    }

    pub fn take(&mut self) -> Usage {
        std::mem::take(&mut self.pending)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_cgroup_files() {
        let stat = "usage_usec 1234567\nuser_usec 1000000\nsystem_usec 234567\nnr_periods 0\n";
        assert_eq!(parse_cpu_usage_usec(stat), Some(1_234_567));
        assert_eq!(parse_cpu_usage_usec("user_usec 5\n"), None);
        assert_eq!(parse_bytes("536870912\n"), Some(536_870_912));
        assert_eq!(parse_bytes("max\n"), None);
    }

    fn at(secs: u64, cpu: u64, mem: u64) -> Sample {
        Sample {
            at: Duration::from_secs(secs),
            cpu_usage_usec: cpu,
            memory_bytes: mem,
        }
    }

    const GIB: u64 = 1024 * 1024 * 1024;

    #[test]
    fn integrates_cpu_deltas_and_memory_over_time() {
        let mut meter = Meter::default();
        meter.observe(at(0, 1_000_000, GIB));
        meter.observe(at(10, 1_500_000, GIB));
        // Memory doubles linearly over the next 10 s.
        meter.observe(at(20, 2_000_000, 2 * GIB));
        let usage = meter.take();
        assert_eq!(usage.cpu_usec, 1_000_000);
        assert_eq!(usage.cpu_ms(), 1000.0);
        // 10 s at 1 GiB + 10 s averaging 1.5 GiB.
        assert!((usage.memory_gb_seconds(None) - 25.0).abs() < 1e-9);
        assert_eq!(usage.alive_seconds, 20.0);
        // Reserved 512 MiB for 20 s.
        assert!((usage.memory_gb_seconds(Some(512)) - 10.0).abs() < 1e-9);
        // Taken: the next period starts empty, from the last sample.
        assert_eq!(meter.take(), Usage::default());
        meter.observe(at(30, 2_100_000, 2 * GIB));
        assert_eq!(meter.take().cpu_usec, 100_000);
    }

    #[test]
    fn a_reset_counter_counts_from_zero() {
        let mut meter = Meter::default();
        meter.observe(at(0, 9_000, 0));
        meter.observe(at(1, 500, 0));
        assert_eq!(meter.take().cpu_usec, 500);
    }
}

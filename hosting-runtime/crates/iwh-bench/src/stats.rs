//! Summaries of measured durations.

use std::time::Duration;

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub n: usize,
    pub min_ms: f64,
    pub p50_ms: f64,
    pub p90_ms: f64,
    pub p99_ms: f64,
    pub max_ms: f64,
    pub mean_ms: f64,
}

/// Nearest-rank percentile (`p` in 0..=100) of sorted values.
pub fn percentile(sorted: &[f64], p: f64) -> f64 {
    if sorted.is_empty() {
        return f64::NAN;
    }
    let rank = ((p / 100.0) * sorted.len() as f64).ceil() as usize;
    sorted[rank.clamp(1, sorted.len()) - 1]
}

pub fn summarize(samples: &[Duration]) -> Option<Summary> {
    if samples.is_empty() {
        return None;
    }
    let mut ms: Vec<f64> = samples.iter().map(|d| d.as_secs_f64() * 1000.0).collect();
    ms.sort_by(f64::total_cmp);
    Some(Summary {
        n: ms.len(),
        min_ms: ms[0],
        p50_ms: percentile(&ms, 50.0),
        p90_ms: percentile(&ms, 90.0),
        p99_ms: percentile(&ms, 99.0),
        max_ms: ms[ms.len() - 1],
        mean_ms: ms.iter().sum::<f64>() / ms.len() as f64,
    })
}

/// `Pss:` (or any `<field>:`) of `/proc/<pid>/smaps_rollup`, in KiB.
pub fn smaps_field_kib(text: &str, field: &str) -> Option<u64> {
    text.lines().find_map(|line| {
        let rest = line.strip_prefix(field)?.strip_prefix(':')?;
        rest.split_whitespace().next()?.parse().ok()
    })
}

/// `MemAvailable` of `/proc/meminfo`, in KiB.
pub fn mem_available_kib(meminfo: &str) -> Option<u64> {
    smaps_field_kib(meminfo, "MemAvailable")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nearest_rank_percentiles() {
        let samples: Vec<Duration> = (1..=10).map(Duration::from_millis).collect();
        let s = summarize(&samples).unwrap();
        assert_eq!((s.n, s.min_ms, s.max_ms), (10, 1.0, 10.0));
        assert_eq!((s.p50_ms, s.p90_ms, s.p99_ms), (5.0, 9.0, 10.0));
        assert!((s.mean_ms - 5.5).abs() < 1e-9);
        assert_eq!(percentile(&[7.0], 50.0), 7.0);
        assert!(summarize(&[]).is_none());
    }

    #[test]
    fn reads_proc_fields() {
        let rollup = "00400000-7ffd rw-p 00000000 00:00 0 [rollup]\nRss:              123456 kB\nPss:               65432 kB\nPss_Anon:          10 kB\n";
        assert_eq!(smaps_field_kib(rollup, "Pss"), Some(65432));
        assert_eq!(smaps_field_kib(rollup, "Rss"), Some(123456));
        assert_eq!(smaps_field_kib(rollup, "Swap"), None);
        assert_eq!(
            mem_available_kib("MemTotal: 10 kB\nMemAvailable:    2048 kB\n"),
            Some(2048)
        );
    }
}

//! Reporting to the control plane: `POST ${ingestUrl}/api/hosting-ingest`
//! with the ingest bearer (`HostingIngestBatch` in
//! `app/packages/api-contract/src/domains/hosting.ts`).
//!
//! Log lines go every few seconds, at most [`LOGS_PER_BATCH`] at a time;
//! instance reports (CPU milliseconds and GiB-seconds per release) once a
//! minute. A batch that fails is kept and sent again with the next one:
//! logs go back to the fleet's buffer (which drops the oldest past its
//! limit), reports wait here up to [`MAX_PENDING_REPORTS`], beyond which the
//! oldest are dropped and said to be. Usage is never invented to fill a gap.

use std::sync::Arc;
use std::time::{Duration, Instant};

use iwh_proto::ingest::{IngestBatch, IngestLog, InstanceReport};

use crate::fleet::Fleet;
use crate::http::HttpClient;

pub const PATH: &str = "/api/hosting-ingest";
pub const LOGS_PER_BATCH: usize = 1_000;
pub const LOG_EVERY: Duration = Duration::from_secs(5);
pub const REPORT_EVERY: Duration = Duration::from_secs(60);
pub const MAX_PENDING_REPORTS: usize = 10_000;

/// Where reports come from: the fleet, or a fake in tests.
pub trait Source: Send + Sync {
    fn take_usage(&self) -> Vec<InstanceReport>;
    fn take_logs(&self, max: usize) -> Vec<IngestLog>;
    fn return_logs(&self, lines: Vec<IngestLog>);
}

impl Source for Arc<Fleet> {
    fn take_usage(&self) -> Vec<InstanceReport> {
        Fleet::take_usage(self)
    }
    fn take_logs(&self, max: usize) -> Vec<IngestLog> {
        Fleet::take_logs(self, max)
    }
    fn return_logs(&self, lines: Vec<IngestLog>) {
        Fleet::return_logs(self, lines)
    }
}

pub struct Reporter<S: Source> {
    pub source: S,
    pub url: String,
    pub token: String,
    pub http: Arc<dyn HttpClient>,
    pending: Vec<InstanceReport>,
    last_report: Option<Instant>,
}

impl<S: Source> Reporter<S> {
    pub fn new(source: S, ingest_url: &str, token: String, http: Arc<dyn HttpClient>) -> Self {
        Self {
            source,
            url: format!("{}{PATH}", ingest_url.trim_end_matches('/')),
            token,
            http,
            pending: Vec::new(),
            last_report: None,
        }
    }

    /// One round: logs always, usage when a minute has passed (or `final`,
    /// on shutdown). Returns whether the post (if any) succeeded.
    pub fn round(&mut self, now: Instant, last: bool) -> bool {
        let due = last
            || self
                .last_report
                .is_none_or(|t| now.saturating_duration_since(t) >= REPORT_EVERY);
        if self.last_report.is_none() {
            // The first minute starts now; nothing to report yet.
            self.last_report = Some(now);
        } else if due {
            self.pending.extend(self.source.take_usage());
            self.last_report = Some(now);
        }
        let logs = self.source.take_logs(LOGS_PER_BATCH);
        let batch = IngestBatch {
            instances: (!self.pending.is_empty()).then(|| self.pending.clone()),
            logs: (!logs.is_empty()).then(|| logs.clone()),
        };
        if batch.is_empty() {
            return true;
        }
        if self.post(&batch) {
            self.pending.clear();
            true
        } else {
            self.source.return_logs(logs);
            if self.pending.len() > MAX_PENDING_REPORTS {
                let drop = self.pending.len() - MAX_PENDING_REPORTS;
                eprintln!("iwh-agent: dropping {drop} unsent usage reports");
                self.pending.drain(..drop);
            }
            false
        }
    }

    fn post(&self, batch: &IngestBatch) -> bool {
        let Ok(body) = serde_json::to_vec(batch) else {
            return false;
        };
        let bearer = format!("Bearer {}", self.token);
        match self
            .http
            .send("POST", &self.url, &[("authorization", &bearer)], Some(body))
        {
            Ok((status, _)) if (200..300).contains(&status) => true,
            Ok((status, _)) => {
                eprintln!("iwh-agent: ingest answered {status}");
                // A 400 will not get better by sending it again: the batch
                // is dropped rather than blocking every later one.
                status == 400
            }
            Err(e) => {
                eprintln!("iwh-agent: ingest: {e}");
                false
            }
        }
    }

    pub fn run(mut self, stop: &std::sync::atomic::AtomicBool) {
        use std::sync::atomic::Ordering;
        while !stop.load(Ordering::SeqCst) {
            std::thread::sleep(LOG_EVERY);
            self.round(Instant::now(), false);
        }
        self.round(Instant::now(), true);
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use iwh_proto::ingest::{LogLevel, LogLine, LogSource};

    use super::*;
    use crate::http::fake::FakeHttp;

    #[derive(Default)]
    struct Fake {
        logs: Mutex<Vec<IngestLog>>,
        usage_calls: Mutex<u32>,
    }

    impl Source for Arc<Fake> {
        fn take_usage(&self) -> Vec<InstanceReport> {
            *self.usage_calls.lock().unwrap() += 1;
            vec![InstanceReport {
                environment_id: "env".into(),
                release_id: "rel".into(),
                service_id: "svc".into(),
                site: "lhr-1".into(),
                instances: 1,
                cpu_ms: 12.5,
                memory_gb_seconds: 15.0,
                at: "2026-12-02T10:15:00.000Z".into(),
            }]
        }
        fn take_logs(&self, max: usize) -> Vec<IngestLog> {
            let mut logs = self.logs.lock().unwrap();
            let n = logs.len().min(max);
            logs.drain(..n).collect()
        }
        fn return_logs(&self, lines: Vec<IngestLog>) {
            let mut logs = self.logs.lock().unwrap();
            for line in lines.into_iter().rev() {
                logs.insert(0, line);
            }
        }
    }

    fn log(message: &str) -> IngestLog {
        IngestLog {
            environment_id: "env".into(),
            line: LogLine {
                at: "2026-12-02T10:15:00.000Z".into(),
                release_id: None,
                service_name: None,
                placement_key: None,
                level: LogLevel::Info,
                source: LogSource::App,
                message: message.into(),
            },
        }
    }

    #[test]
    fn usage_goes_once_a_minute_and_survives_a_failed_post() {
        let up = Arc::new(Mutex::new(false));
        let flag = up.clone();
        let http = Arc::new(FakeHttp::new(move |_, _, _| {
            if *flag.lock().unwrap() {
                Ok((204, Vec::new()))
            } else {
                Err("refused".into())
            }
        }));
        let fake = Arc::new(Fake::default());
        let mut reporter = Reporter::new(
            fake.clone(),
            "https://app.example.net/",
            "ingest-secret".into(),
            http.clone(),
        );
        assert_eq!(reporter.url, "https://app.example.net/api/hosting-ingest");
        let t0 = Instant::now();
        assert!(reporter.round(t0, false));
        assert!(http.sent().is_empty());

        fake.logs.lock().unwrap().push(log("hello"));
        assert!(!reporter.round(t0 + Duration::from_secs(5), false));
        assert_eq!(
            fake.logs.lock().unwrap().len(),
            1,
            "logs go back on failure"
        );

        assert!(!reporter.round(t0 + Duration::from_secs(61), false));
        assert_eq!(*fake.usage_calls.lock().unwrap(), 1);

        *up.lock().unwrap() = true;
        assert!(reporter.round(t0 + Duration::from_secs(66), false));
        let sent = http.sent();
        let (method, url, headers, body) = sent.last().unwrap().clone();
        assert_eq!(
            (method.as_str(), url.as_str()),
            ("POST", "https://app.example.net/api/hosting-ingest")
        );
        assert!(headers.contains(&("authorization".into(), "Bearer ingest-secret".into())));
        let batch: IngestBatch = serde_json::from_slice(&body.unwrap()).unwrap();
        assert_eq!(
            batch.instances.unwrap().len(),
            1,
            "the unsent report rides along"
        );
        assert_eq!(batch.logs.unwrap()[0].line.message, "hello");
        assert!(fake.logs.lock().unwrap().is_empty());
        assert_eq!(*fake.usage_calls.lock().unwrap(), 1);

        assert!(reporter.round(t0 + Duration::from_secs(70), true));
        assert_eq!(
            *fake.usage_calls.lock().unwrap(),
            2,
            "shutdown reports what is left"
        );
    }
}

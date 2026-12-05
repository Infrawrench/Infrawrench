//! The two vsock ports and the guest's state.

use std::collections::VecDeque;
use std::io::{self, Read, Write};
use std::net::{Ipv4Addr, Shutdown, SocketAddr, TcpStream};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use iwh_proto::guest::{
    AppConfig, CONTROL_PORT, GuestMessage, GuestPhase, HostMessage, MAX_LINE, PROTOCOL_VERSION,
    PROXY_GREETING, PROXY_PORT, RestoreIdentity, Stream, decode, encode,
};

use crate::platform::Platform;

/// A connection: both directions, and a way to end ours.
pub trait Duplex: Read + Write + Send + 'static {
    fn try_clone_box(&self) -> io::Result<Box<dyn Duplex>>;
    fn shutdown_write(&self);
}

impl Duplex for std::os::unix::net::UnixStream {
    fn try_clone_box(&self) -> io::Result<Box<dyn Duplex>> {
        Ok(Box::new(self.try_clone()?))
    }
    fn shutdown_write(&self) {
        let _ = self.shutdown(Shutdown::Write);
    }
}

impl Duplex for TcpStream {
    fn try_clone_box(&self) -> io::Result<Box<dyn Duplex>> {
        Ok(Box::new(self.try_clone()?))
    }
    fn shutdown_write(&self) {
        let _ = self.shutdown(Shutdown::Write);
    }
}

pub trait Listener: Send {
    fn accept(&self) -> io::Result<Box<dyn Duplex>>;
}

impl Listener for std::net::TcpListener {
    fn accept(&self) -> io::Result<Box<dyn Duplex>> {
        Ok(Box::new(std::net::TcpListener::accept(self)?.0))
    }
}

/// Lines held while no host is connected. Log lines are dropped oldest
/// first beyond this; state messages never are.
const OUTBOX_LIMIT: usize = 10_000;
/// How long an exit waits for the app's last output lines. Readers normally
/// finish at once; something the app left running can keep a pipe open.
const OUTPUT_DRAIN: Duration = Duration::from_secs(2);

struct State {
    phase: GuestPhase,
    generation: u64,
    config: Option<AppConfig>,
    pid: Option<u32>,
    /// Started by [`HostMessage::Run`]: a job, which takes no requests.
    job: bool,
}

struct Inner {
    state: Mutex<State>,
    outbox: Mutex<VecDeque<GuestMessage>>,
    wake: Condvar,
    /// The control connection allowed to write; older writers stop.
    current: AtomicU64,
    platform: Box<dyn Platform>,
    app_cwd: PathBuf,
    app_pid: Arc<AtomicU32>,
}

#[derive(Clone)]
pub struct Guest {
    inner: Arc<Inner>,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

impl Guest {
    /// `app_pid` is shared with the PID 1 reaper, which must leave the app's
    /// exit to us.
    pub fn new(platform: Box<dyn Platform>, app_cwd: PathBuf, app_pid: Arc<AtomicU32>) -> Self {
        Self {
            inner: Arc::new(Inner {
                state: Mutex::new(State {
                    phase: GuestPhase::Idle,
                    generation: 0,
                    config: None,
                    pid: None,
                    job: false,
                }),
                outbox: Mutex::new(VecDeque::new()),
                wake: Condvar::new(),
                current: AtomicU64::new(0),
                platform,
                app_cwd,
                app_pid,
            }),
        }
    }

    pub fn phase(&self) -> GuestPhase {
        lock(&self.inner.state).phase
    }

    /// Accept on `listener` forever, one thread per connection.
    pub fn serve(&self, listener: Box<dyn Listener>, port: u32) {
        loop {
            match listener.accept() {
                Ok(conn) => {
                    let guest = self.clone();
                    std::thread::spawn(move || guest.handle(conn, port));
                }
                Err(_) => std::thread::sleep(Duration::from_millis(10)),
            }
        }
    }

    pub fn handle(&self, conn: Box<dyn Duplex>, port: u32) {
        match port {
            CONTROL_PORT => self.control(conn),
            PROXY_PORT => self.proxy(conn),
            _ => {}
        }
    }

    fn push(&self, message: GuestMessage) {
        let mut outbox = lock(&self.inner.outbox);
        if outbox.len() >= OUTBOX_LIMIT
            && let Some(i) = outbox
                .iter()
                .position(|m| matches!(m, GuestMessage::Log { .. }))
        {
            outbox.remove(i);
        }
        outbox.push_back(message);
        self.inner.wake.notify_all();
    }

    fn log(&self, line: String) {
        self.push(GuestMessage::Log {
            stream: Stream::Stderr,
            line: format!("iwh-guest: {line}"),
            at_ms: now_ms(),
        });
    }

    fn control(&self, conn: Box<dyn Duplex>) {
        let seq = self.inner.current.fetch_add(1, Ordering::SeqCst) + 1;
        self.inner.wake.notify_all();
        let Ok(mut writer) = conn.try_clone_box() else {
            return;
        };
        let hello = {
            let state = lock(&self.inner.state);
            GuestMessage::Hello {
                version: PROTOCOL_VERSION,
                phase: state.phase,
                generation: state.generation,
            }
        };
        if writer.write_all(&encode(&hello)).is_err() {
            return;
        }
        let guest = self.clone();
        let writer_thread = std::thread::spawn(move || guest.write_loop(writer, seq));

        let mut reader = conn;
        while let Ok(line) = read_line(&mut reader) {
            match decode::<HostMessage>(line.as_bytes()) {
                Ok(message) => self.on_message(message),
                Err(e) => self.log(format!("ignoring a malformed control line: {e}")),
            }
        }
        // This connection is done: stop its writer if it is still current.
        let _ = self.inner.current.compare_exchange(
            seq,
            seq + 1_000_000,
            Ordering::SeqCst,
            Ordering::SeqCst,
        );
        self.inner.wake.notify_all();
        let _ = writer_thread.join();
    }

    fn write_loop(&self, mut writer: Box<dyn Duplex>, seq: u64) {
        loop {
            let message = {
                let mut outbox = lock(&self.inner.outbox);
                loop {
                    if self.inner.current.load(Ordering::SeqCst) != seq {
                        return;
                    }
                    if let Some(m) = outbox.pop_front() {
                        break m;
                    }
                    outbox = self
                        .inner
                        .wake
                        .wait_timeout(outbox, Duration::from_millis(500))
                        .map(|(g, _)| g)
                        .unwrap_or_else(|e| e.into_inner().0);
                }
            };
            if writer.write_all(&encode(&message)).is_err() {
                lock(&self.inner.outbox).push_front(message);
                return;
            }
        }
    }

    fn on_message(&self, message: HostMessage) {
        match message {
            HostMessage::Start(config) => self.start(config, false),
            HostMessage::Run(config) => self.start(config, true),
            HostMessage::Restore(identity) => self.restore(&identity),
            HostMessage::Stop { grace_seconds } => self.stop(grace_seconds),
            HostMessage::Ping => self.push(GuestMessage::Pong),
        }
    }

    /// Start the app; a `job` is not health checked and only its exit is
    /// reported.
    fn start(&self, config: AppConfig, job: bool) {
        let mut state = lock(&self.inner.state);
        if state.config.is_some() {
            // Already started (a host that reconnected): say where it is.
            let again = match state.phase {
                GuestPhase::Ready => Some(GuestMessage::Ready { start_ms: 0 }),
                GuestPhase::Exited => Some(GuestMessage::Exited {
                    code: None,
                    signal: None,
                }),
                _ => None,
            };
            drop(state);
            if let Some(m) = again {
                self.push(m);
            }
            return;
        }
        let sink_guest = self.clone();
        let sink: crate::app::LineSink = Arc::new(move |stream, line| {
            sink_guest.push(GuestMessage::Log {
                stream,
                line,
                at_ms: now_ms(),
            });
        });
        let started = Instant::now();
        let (mut child, drained) = match crate::app::spawn(&config, &self.inner.app_cwd, sink) {
            Ok(running) => running,
            Err(e) => {
                state.phase = GuestPhase::Exited;
                state.config = Some(config);
                state.job = job;
                drop(state);
                self.push(GuestMessage::Failed {
                    message: format!("could not start the app: {e}"),
                });
                return;
            }
        };
        let pid = child.id();
        self.inner.app_pid.store(pid, Ordering::SeqCst);
        state.pid = Some(pid);
        state.phase = GuestPhase::Starting;
        state.config = Some(config.clone());
        state.job = job;
        drop(state);

        let waiter = self.clone();
        std::thread::spawn(move || {
            let status = child.wait();
            // Its last lines go out before its exit does.
            drained.wait(OUTPUT_DRAIN);
            let (code, signal) = match status {
                Ok(s) => (s.code(), exit_signal(&s)),
                Err(_) => (None, None),
            };
            {
                let mut state = lock(&waiter.inner.state);
                state.phase = GuestPhase::Exited;
                state.pid = None;
            }
            waiter.inner.app_pid.store(0, Ordering::SeqCst);
            waiter.push(GuestMessage::Exited { code, signal });
        });

        if job {
            return;
        }
        let checker = self.clone();
        std::thread::spawn(move || {
            let deadline = started + Duration::from_secs(u64::from(config.health_timeout_seconds));
            let exited = || checker.phase() == GuestPhase::Exited;
            let healthy = if config.health_check_path.is_empty() {
                crate::health::wait_unchecked(
                    config.port,
                    started,
                    crate::health::UNCHECKED_GRACE,
                    &exited,
                )
            } else {
                crate::health::wait(config.port, &config.health_check_path, deadline, &exited)
            };
            if healthy {
                let mut state = lock(&checker.inner.state);
                if state.phase == GuestPhase::Starting {
                    state.phase = GuestPhase::Ready;
                    drop(state);
                    checker.push(GuestMessage::Ready {
                        start_ms: started.elapsed().as_millis() as u64,
                    });
                }
            } else if !exited() {
                checker.push(GuestMessage::Failed {
                    message: format!(
                        "the health check on port {} path {} did not pass within {} s",
                        config.port, config.health_check_path, config.health_timeout_seconds
                    ),
                });
            }
        });
    }

    fn restore(&self, identity: &RestoreIdentity) {
        for problem in self.inner.platform.restore(identity) {
            self.log(problem);
        }
        let (pid, signal) = {
            let mut state = lock(&self.inner.state);
            state.generation = identity.generation;
            let signal = state
                .config
                .as_ref()
                .and_then(|c| c.env.get(crate::app::RESTORE_SIGNAL_ENV))
                .and_then(|s| crate::app::parse_signal(s));
            (state.pid, signal)
        };
        if let (Some(pid), Some(signal)) = (pid, signal)
            && let Err(e) = crate::app::signal(pid, signal)
        {
            self.log(format!("signalling the app after a restore: {e}"));
        }
        self.push(GuestMessage::Restored {
            generation: identity.generation,
        });
    }

    fn stop(&self, grace_seconds: u32) {
        let Some(pid) = lock(&self.inner.state).pid else {
            return;
        };
        let _ = crate::app::signal(pid, 15);
        let guest = self.clone();
        std::thread::spawn(move || {
            let deadline = Instant::now() + Duration::from_secs(u64::from(grace_seconds));
            while Instant::now() < deadline {
                if lock(&guest.inner.state).pid != Some(pid) {
                    return;
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            if lock(&guest.inner.state).pid == Some(pid) {
                let _ = crate::app::signal(pid, 9);
            }
        });
    }

    fn proxy(&self, mut conn: Box<dyn Duplex>) {
        let port = {
            let state = lock(&self.inner.state);
            match (&state.config, state.phase) {
                (Some(c), GuestPhase::Starting | GuestPhase::Ready) if !state.job => c.port,
                _ => return,
            }
        };
        if conn
            .write_all(format!("{PROXY_GREETING}\n").as_bytes())
            .is_err()
        {
            return;
        }
        let Ok(app) = TcpStream::connect(SocketAddr::from((Ipv4Addr::LOCALHOST, port))) else {
            return;
        };
        let _ = app.set_nodelay(true);
        pipe(conn, Box::new(app));
    }
}

/// Copy both ways until both sides are done, passing each end-of-stream on.
pub fn pipe(a: Box<dyn Duplex>, b: Box<dyn Duplex>) {
    let (Ok(mut a_read), Ok(mut b_read)) = (a.try_clone_box(), b.try_clone_box()) else {
        return;
    };
    let mut a_write = a;
    let mut b_write = b;
    let forward = std::thread::spawn(move || {
        let _ = io::copy(&mut a_read, &mut b_write);
        b_write.shutdown_write();
    });
    let _ = io::copy(&mut b_read, &mut a_write);
    a_write.shutdown_write();
    let _ = forward.join();
}

fn read_line(reader: &mut impl Read) -> io::Result<String> {
    let mut line = Vec::new();
    let mut byte = [0u8; 1];
    loop {
        match reader.read(&mut byte) {
            Ok(0) => return Err(io::ErrorKind::UnexpectedEof.into()),
            Ok(_) if byte[0] == b'\n' => break,
            Ok(_) if line.len() >= MAX_LINE => return Err(io::ErrorKind::InvalidData.into()),
            Ok(_) => line.push(byte[0]),
            Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
            Err(e) => return Err(e),
        }
    }
    String::from_utf8(line).map_err(|_| io::ErrorKind::InvalidData.into())
}

#[cfg(unix)]
fn exit_signal(status: &std::process::ExitStatus) -> Option<i32> {
    use std::os::unix::process::ExitStatusExt;
    status.signal()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::platform::NullPlatform;
    use std::io::BufRead;
    use std::net::TcpListener;
    use std::os::unix::net::UnixStream;

    fn http_app() -> u16 {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let mut stream = stream.unwrap();
                std::thread::spawn(move || {
                    let mut buf = [0u8; 1024];
                    let n = stream.read(&mut buf).unwrap_or(0);
                    let body = if buf[..n].starts_with(b"GET /hello") {
                        "hello"
                    } else {
                        "ok"
                    };
                    let _ = write!(
                        stream,
                        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    );
                });
            }
        });
        port
    }

    fn connect(guest: &Guest, port: u32) -> UnixStream {
        let (host, guest_end) = UnixStream::pair().unwrap();
        let guest = guest.clone();
        std::thread::spawn(move || guest.handle(Box::new(guest_end), port));
        host
    }

    fn next(reader: &mut impl BufRead) -> GuestMessage {
        let mut line = String::new();
        reader.read_line(&mut line).unwrap();
        decode(line.as_bytes()).unwrap()
    }

    fn next_not_log(reader: &mut impl BufRead) -> GuestMessage {
        loop {
            match next(reader) {
                GuestMessage::Log { .. } => continue,
                other => return other,
            }
        }
    }

    #[test]
    fn start_reports_ready_then_restore_then_proxies() {
        let port = http_app();
        let guest = Guest::new(
            Box::new(NullPlatform),
            "/".into(),
            Arc::new(AtomicU32::new(0)),
        );

        let mut host = connect(&guest, CONTROL_PORT);
        let mut reader = io::BufReader::new(host.try_clone().unwrap());
        assert_eq!(
            next(&mut reader),
            GuestMessage::Hello {
                version: 1,
                phase: GuestPhase::Idle,
                generation: 0
            }
        );
        let config = AppConfig {
            start: Some("echo started; sleep 30".into()),
            port,
            env: Default::default(),
            health_check_path: "/health".into(),
            health_timeout_seconds: 10,
        };
        host.write_all(&encode(&HostMessage::Start(config)))
            .unwrap();
        assert!(matches!(
            next_not_log(&mut reader),
            GuestMessage::Ready { .. }
        ));

        // A snapshot resets the connection; the host dials again.
        drop(reader);
        drop(host);
        let mut host = connect(&guest, CONTROL_PORT);
        let mut reader = io::BufReader::new(host.try_clone().unwrap());
        assert_eq!(
            next(&mut reader),
            GuestMessage::Hello {
                version: 1,
                phase: GuestPhase::Ready,
                generation: 0
            }
        );
        let identity = iwh_proto::guest::RestoreIdentity {
            generation: 7,
            seed: "00".repeat(32),
            unix_time_ns: 1,
            instance_id: "i1".into(),
            hostname: "iwh-i1".into(),
            mac: "06:00:00:00:00:01".into(),
            drop_connections: true,
        };
        host.write_all(&encode(&HostMessage::Restore(identity)))
            .unwrap();
        assert_eq!(
            next_not_log(&mut reader),
            GuestMessage::Restored { generation: 7 }
        );

        let mut proxy = connect(&guest, PROXY_PORT);
        let mut greeting = [0u8; 5];
        proxy.read_exact(&mut greeting).unwrap();
        assert_eq!(&greeting, b"IWH1\n");
        proxy
            .write_all(b"GET /hello HTTP/1.1\r\nHost: x\r\n\r\n")
            .unwrap();
        let mut answer = String::new();
        proxy.read_to_string(&mut answer).unwrap();
        assert!(answer.ends_with("hello"), "{answer}");

        host.write_all(&encode(&HostMessage::Stop { grace_seconds: 1 }))
            .unwrap();
        assert!(matches!(
            next_not_log(&mut reader),
            GuestMessage::Exited { .. }
        ));
    }

    #[test]
    fn a_run_reports_its_output_and_exit_without_a_health_check() {
        let guest = Guest::new(
            Box::new(NullPlatform),
            "/".into(),
            Arc::new(AtomicU32::new(0)),
        );
        let mut host = connect(&guest, CONTROL_PORT);
        let mut reader = io::BufReader::new(host.try_clone().unwrap());
        let _hello = next(&mut reader);
        let closed = TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        let config = AppConfig {
            start: Some("echo working; exit 3".into()),
            port: closed,
            env: Default::default(),
            health_check_path: String::new(),
            health_timeout_seconds: 1,
        };
        host.write_all(&encode(&HostMessage::Run(config))).unwrap();
        let mut lines = Vec::new();
        let exited = loop {
            match next(&mut reader) {
                GuestMessage::Log { line, .. } => lines.push(line),
                other => break other,
            }
        };
        assert_eq!(
            exited,
            GuestMessage::Exited {
                code: Some(3),
                signal: None
            }
        );
        assert_eq!(lines, ["working"]);
        // A job takes no requests, even while it runs.
        let mut proxy = connect(&guest, PROXY_PORT);
        let mut rest = Vec::new();
        proxy.read_to_end(&mut rest).unwrap();
        assert!(rest.is_empty());
    }

    #[test]
    fn a_failing_health_check_is_reported() {
        let guest = Guest::new(
            Box::new(NullPlatform),
            "/".into(),
            Arc::new(AtomicU32::new(0)),
        );
        let mut host = connect(&guest, CONTROL_PORT);
        let mut reader = io::BufReader::new(host.try_clone().unwrap());
        let _hello = next(&mut reader);
        let closed = TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        let config = AppConfig {
            start: Some("sleep 30".into()),
            port: closed,
            env: Default::default(),
            health_check_path: "/".into(),
            health_timeout_seconds: 1,
        };
        host.write_all(&encode(&HostMessage::Start(config)))
            .unwrap();
        assert!(matches!(
            next_not_log(&mut reader),
            GuestMessage::Failed { .. }
        ));
        host.write_all(&encode(&HostMessage::Stop { grace_seconds: 0 }))
            .unwrap();
    }
}

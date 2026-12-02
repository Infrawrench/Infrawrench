//! A fake VMM for tests on any host: a thread per "process" that answers the
//! API socket with 204s (or a scripted failure), records every call, writes
//! snapshot files, and, once a machine is booted or restored, serves its
//! vsock socket to a guest handler the test supplies.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use crate::{Backend, Launcher, Placement, VmmProcess};

#[derive(Debug, Clone, PartialEq)]
pub struct Call {
    pub workdir: PathBuf,
    pub method: String,
    pub path: String,
    pub body: Option<serde_json::Value>,
}

/// How a machine came to be, for the guest handler.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Start {
    Boot,
    Restore { snapshot: PathBuf },
}

/// Called once per machine; returns the handler for that machine's vsock
/// connections, given the connection (after `CONNECT` was read and `OK`
/// written) and the guest port.
pub type GuestFactory =
    Arc<dyn Fn(&Path, Start) -> Arc<dyn Fn(UnixStream, u32) + Send + Sync> + Send + Sync>;

#[derive(Default)]
pub struct FakeLauncher {
    calls: Arc<Mutex<Vec<Call>>>,
    failures: Arc<Mutex<HashMap<String, (u16, String)>>>,
    guest: Mutex<Option<GuestFactory>>,
    launched: AtomicU64,
}

impl FakeLauncher {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn with_guest(self, guest: GuestFactory) -> Self {
        *lock(&self.guest) = Some(guest);
        self
    }

    /// Answer `path` with `status` and `body` from now on.
    pub fn fail(&self, path: &str, status: u16, body: &str) {
        lock(&self.failures).insert(path.to_owned(), (status, body.to_owned()));
    }

    pub fn calls(&self) -> Vec<Call> {
        lock(&self.calls).clone()
    }

    pub fn launched(&self) -> u64 {
        self.launched.load(Ordering::SeqCst)
    }
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

impl Launcher for FakeLauncher {
    fn launch(
        &self,
        _backend: Backend,
        workdir: &Path,
        _place: &Placement,
    ) -> std::io::Result<Box<dyn VmmProcess>> {
        self.launched.fetch_add(1, Ordering::SeqCst);
        let api = workdir.join(crate::API_SOCKET);
        let _ = std::fs::remove_file(&api);
        let listener = UnixListener::bind(&api)?;
        listener.set_nonblocking(true)?;
        let alive = Arc::new(AtomicBool::new(true));
        let state = Api {
            workdir: workdir.to_path_buf(),
            calls: self.calls.clone(),
            failures: self.failures.clone(),
            guest: lock(&self.guest).clone(),
            alive: alive.clone(),
        };
        std::thread::spawn(move || state.serve(listener));
        Ok(Box::new(FakeProcess { alive }))
    }
}

struct FakeProcess {
    alive: Arc<AtomicBool>,
}

impl VmmProcess for FakeProcess {
    fn pid(&self) -> Option<u32> {
        None
    }
    fn alive(&mut self) -> bool {
        self.alive.load(Ordering::SeqCst)
    }
    fn kill(&mut self) -> std::io::Result<()> {
        self.alive.store(false, Ordering::SeqCst);
        Ok(())
    }
}

impl Drop for FakeProcess {
    fn drop(&mut self) {
        self.alive.store(false, Ordering::SeqCst);
    }
}

struct Api {
    workdir: PathBuf,
    calls: Arc<Mutex<Vec<Call>>>,
    failures: Arc<Mutex<HashMap<String, (u16, String)>>>,
    guest: Option<GuestFactory>,
    alive: Arc<AtomicBool>,
}

impl Api {
    fn serve(self, listener: UnixListener) {
        while self.alive.load(Ordering::SeqCst) {
            match listener.accept() {
                Ok((stream, _)) => {
                    let _ = stream.set_nonblocking(false);
                    let _ = self.answer(stream);
                }
                Err(_) => std::thread::sleep(Duration::from_millis(1)),
            }
        }
    }

    fn answer(&self, stream: UnixStream) -> std::io::Result<()> {
        let mut reader = BufReader::new(stream.try_clone()?);
        let mut line = String::new();
        reader.read_line(&mut line)?;
        let mut parts = line.split_whitespace();
        let method = parts.next().unwrap_or_default().to_owned();
        let path = parts.next().unwrap_or_default().to_owned();
        if method.is_empty() {
            // A connection that only checked the socket is there.
            return Ok(());
        }
        let mut length = 0usize;
        loop {
            line.clear();
            reader.read_line(&mut line)?;
            let header = line.trim_end();
            if header.is_empty() {
                break;
            }
            if let Some((name, value)) = header.split_once(':')
                && name.eq_ignore_ascii_case("content-length")
            {
                length = value.trim().parse().unwrap_or(0);
            }
        }
        let mut body = vec![0u8; length];
        reader.read_exact(&mut body)?;
        let body: Option<serde_json::Value> = serde_json::from_slice(&body).ok();
        lock(&self.calls).push(Call {
            workdir: self.workdir.clone(),
            method: method.clone(),
            path: path.clone(),
            body: body.clone(),
        });
        let failure = lock(&self.failures).get(&path).cloned();
        let mut stream = stream;
        if let Some((status, text)) = failure {
            write!(
                stream,
                "HTTP/1.1 {status} Error\r\nContent-Length: {}\r\n\r\n{text}",
                text.len()
            )?;
            return Ok(());
        }
        self.effects(&path, body.as_ref());
        stream.write_all(b"HTTP/1.1 204 No Content\r\n\r\n")
    }

    fn effects(&self, path: &str, body: Option<&serde_json::Value>) {
        let text = |key: &str| {
            body.and_then(|b| b.get(key))
                .and_then(|v| v.as_str())
                .map(str::to_owned)
        };
        match path {
            "/api/v1/vm.boot" | "/actions" => self.start_guest(Start::Boot),
            "/api/v1/vm.snapshot" => {
                if let Some(url) = text("destination_url") {
                    let dir = PathBuf::from(url.trim_start_matches("file://"));
                    for name in ["config.json", "memory-ranges", "state.json"] {
                        let _ = std::fs::write(dir.join(name), b"fake");
                    }
                }
            }
            "/snapshot/create" => {
                for key in ["snapshot_path", "mem_file_path"] {
                    if let Some(p) = text(key) {
                        let _ = std::fs::write(p, b"fake");
                    }
                }
            }
            "/api/v1/vm.restore" => {
                let dir = text("source_url").unwrap_or_default();
                self.start_guest(Start::Restore {
                    snapshot: PathBuf::from(dir.trim_start_matches("file://")),
                });
            }
            "/snapshot/load" => {
                let state = PathBuf::from(text("snapshot_path").unwrap_or_default());
                let dir = state.parent().map(Path::to_path_buf).unwrap_or_default();
                self.start_guest(Start::Restore { snapshot: dir });
            }
            _ => {}
        }
    }

    fn start_guest(&self, start: Start) {
        let Some(factory) = &self.guest else {
            return;
        };
        let handler = factory(&self.workdir, start);
        let path = self.workdir.join(crate::VSOCK_SOCKET);
        let _ = std::fs::remove_file(&path);
        let Ok(listener) = UnixListener::bind(&path) else {
            return;
        };
        let _ = listener.set_nonblocking(true);
        let alive = self.alive.clone();
        std::thread::spawn(move || {
            while alive.load(Ordering::SeqCst) {
                match listener.accept() {
                    Ok((stream, _)) => {
                        let _ = stream.set_nonblocking(false);
                        let handler = handler.clone();
                        std::thread::spawn(move || {
                            let mut stream = stream;
                            let Ok(line) = crate::vsock::read_line(&mut stream, 64) else {
                                return;
                            };
                            let Some(port) = line
                                .strip_prefix("CONNECT ")
                                .and_then(|p| p.parse::<u32>().ok())
                            else {
                                return;
                            };
                            // Firecracker's acknowledgement, which the host
                            // must skip.
                            if stream.write_all(b"OK 1073741824\n").is_err() {
                                return;
                            }
                            handler(stream, port);
                        });
                    }
                    Err(_) => std::thread::sleep(Duration::from_millis(1)),
                }
            }
            let _ = std::fs::remove_file(&path);
        });
    }
}

/// A fresh directory under the system temp directory.
pub fn temp_dir(tag: &str) -> PathBuf {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    // Short: Unix socket paths are limited to 104 bytes on macOS and 108 on
    // Linux, and macOS's per-user temp directory alone takes about 50.
    let base = if Path::new("/tmp").is_dir() {
        PathBuf::from("/tmp")
    } else {
        std::env::temp_dir()
    };
    let dir = base.join(format!(
        "iwh-{tag}-{}-{}",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::SeqCst)
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::create_dir_all(&dir);
    dir
}

//! Starting the app and collecting its output.

use std::io::{BufRead, BufReader, Read};
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::Arc;
use std::sync::mpsc::{Receiver, Sender, channel};
use std::time::{Duration, Instant};

use iwh_proto::guest::{AppConfig, Stream, clip_log_line};

/// Where the app's image is mounted in the guest.
pub const APP_DIR: &str = "/app";
/// Run when the release names no start command.
pub const DEFAULT_START: &str = "/app/start";
/// The app's environment variable that names a signal to send it after a
/// restore (`SIGUSR2`, `USR2` or a number).
pub const RESTORE_SIGNAL_ENV: &str = "IWH_RESTORE_SIGNAL";

pub type LineSink = Arc<dyn Fn(Stream, String) + Send + Sync>;

/// The command for `config`, run in `cwd`.
pub fn command(config: &AppConfig, cwd: &Path) -> Command {
    let mut command = match &config.start {
        Some(line) => {
            let mut c = Command::new("/bin/sh");
            c.arg("-c").arg(line);
            c
        }
        None => Command::new(DEFAULT_START),
    };
    command
        .current_dir(cwd)
        .env_clear()
        .env(
            "PATH",
            "/app/node_modules/.bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
        )
        .env("HOME", "/tmp")
        .env("PORT", config.port.to_string())
        .envs(&config.env)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    command
}

/// The end of an app's output: its readers say when they have passed on
/// every line, so that its exit is reported after its last words.
pub struct Drained {
    done: Receiver<()>,
    pumps: usize,
}

impl Drained {
    /// Wait until both readers have finished, or `limit` has passed. Something
    /// the app left running can hold its pipes open after it exits, so this
    /// never waits longer than `limit`.
    pub fn wait(mut self, limit: Duration) {
        let deadline = Instant::now() + limit;
        while self.pumps > 0 {
            let left = deadline.saturating_duration_since(Instant::now());
            if self.done.recv_timeout(left).is_err() {
                return;
            }
            self.pumps -= 1;
        }
    }
}

/// Start the app; each output line goes to `sink`.
pub fn spawn(config: &AppConfig, cwd: &Path, sink: LineSink) -> std::io::Result<(Child, Drained)> {
    let mut child = command(config, cwd).spawn()?;
    let (tx, done) = channel();
    let mut pumps = 0;
    if let Some(out) = child.stdout.take() {
        pump(out, Stream::Stdout, sink.clone(), tx.clone());
        pumps += 1;
    }
    if let Some(err) = child.stderr.take() {
        pump(err, Stream::Stderr, sink, tx);
        pumps += 1;
    }
    Ok((child, Drained { done, pumps }))
}

fn pump(source: impl Read + Send + 'static, stream: Stream, sink: LineSink, done: Sender<()>) {
    std::thread::spawn(move || {
        let mut reader = BufReader::new(source);
        let mut buf = Vec::new();
        loop {
            buf.clear();
            // Lines longer than the limit are cut, never held whole.
            match (&mut reader)
                .take(iwh_proto::guest::MAX_LOG_LINE as u64 * 4)
                .read_until(b'\n', &mut buf)
            {
                Ok(0) | Err(_) => break,
                Ok(_) => {
                    let text = String::from_utf8_lossy(&buf);
                    let line = text.trim_end_matches(['\n', '\r']);
                    sink(stream, clip_log_line(line).to_owned());
                }
            }
        }
        let _ = done.send(());
    });
}

/// A signal by name (`SIGUSR2`, `USR2`) or number. Linux numbering, which
/// x86_64 and aarch64 share.
pub fn parse_signal(value: &str) -> Option<i32> {
    let value = value.trim();
    if let Ok(n) = value.parse::<i32>() {
        return (1..=64).contains(&n).then_some(n);
    }
    let name = value.strip_prefix("SIG").unwrap_or(value);
    Some(match name {
        "HUP" => 1,
        "INT" => 2,
        "QUIT" => 3,
        "USR1" => 10,
        "USR2" => 12,
        "ALRM" => 14,
        "TERM" => 15,
        "CONT" => 18,
        "WINCH" => 28,
        "PWR" => 30,
        _ => return None,
    })
}

/// Send `signal` to `pid`.
pub fn signal(pid: u32, signal: i32) -> std::io::Result<()> {
    #[cfg(target_os = "linux")]
    {
        let pid = libc::pid_t::try_from(pid).map_err(|_| {
            std::io::Error::new(std::io::ErrorKind::InvalidInput, "pid out of range")
        })?;
        // SAFETY: kill(2) takes plain integers.
        if unsafe { libc::kill(pid, signal) } != 0 {
            return Err(std::io::Error::last_os_error());
        }
        Ok(())
    }
    #[cfg(not(target_os = "linux"))]
    {
        let status = Command::new("kill")
            .arg(format!("-{signal}"))
            .arg(pid.to_string())
            .status()?;
        if status.success() {
            Ok(())
        } else {
            Err(std::io::Error::other("kill failed"))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    #[test]
    fn signals_parse_by_name_and_number() {
        assert_eq!(parse_signal("SIGUSR2"), Some(12));
        assert_eq!(parse_signal("usr2"), None);
        assert_eq!(parse_signal("USR1"), Some(10));
        assert_eq!(parse_signal("28"), Some(28));
        assert_eq!(parse_signal("0"), None);
        assert_eq!(parse_signal("SIGKILLALL"), None);
    }

    #[test]
    fn runs_the_start_command_with_only_its_environment() {
        // SAFETY of the test's assumption: `/bin/sh` exists on every Unix.
        let lines = Arc::new(Mutex::new(Vec::new()));
        let seen = lines.clone();
        let sink: LineSink =
            Arc::new(move |stream, line| seen.lock().unwrap().push((stream, line)));
        let config = AppConfig {
            start: Some("echo \"port=$PORT secret=$TOKEN home=$HOME\"; echo oops >&2".into()),
            port: 4321,
            env: [("TOKEN".to_owned(), "abc".to_owned())].into(),
            health_check_path: "/".into(),
            health_timeout_seconds: 1,
        };
        let (mut child, drained) = spawn(&config, Path::new("/"), sink).unwrap();
        child.wait().unwrap();
        drained.wait(Duration::from_secs(5));
        let mut got = lines.lock().unwrap().clone();
        got.sort_by_key(|(s, _)| *s == Stream::Stderr);
        assert_eq!(
            got,
            [
                (Stream::Stdout, "port=4321 secret=abc home=/tmp".to_owned()),
                (Stream::Stderr, "oops".to_owned()),
            ]
        );
    }

    #[test]
    fn the_output_is_drained_before_the_exit_is_known() {
        // A slow sink: the process is long gone before its line is handled,
        // so only waiting on the readers can see it.
        let lines = Arc::new(Mutex::new(Vec::new()));
        let seen = lines.clone();
        let sink: LineSink = Arc::new(move |_, line| {
            std::thread::sleep(Duration::from_millis(300));
            seen.lock().unwrap().push(line);
        });
        let config = AppConfig {
            start: Some("echo last; exit 3".into()),
            port: 4321,
            env: Default::default(),
            health_check_path: String::new(),
            health_timeout_seconds: 1,
        };
        let (mut child, drained) = spawn(&config, Path::new("/"), sink).unwrap();
        assert_eq!(child.wait().unwrap().code(), Some(3));
        drained.wait(Duration::from_secs(5));
        assert_eq!(*lines.lock().unwrap(), ["last"]);
    }

    #[test]
    fn draining_gives_up_when_a_pipe_stays_open() {
        // The shell exits; the sleep it left behind still holds stdout.
        let sink: LineSink = Arc::new(|_, _| {});
        let config = AppConfig {
            start: Some("sleep 5 & exit 0".into()),
            port: 4321,
            env: Default::default(),
            health_check_path: String::new(),
            health_timeout_seconds: 1,
        };
        let (mut child, drained) = spawn(&config, Path::new("/"), sink).unwrap();
        child.wait().unwrap();
        let started = Instant::now();
        drained.wait(Duration::from_millis(200));
        assert!(started.elapsed() < Duration::from_secs(2));
    }
}

//! The app's health check: `GET <path>` on its port, 2xx or 3xx is healthy.

use std::io::{Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::time::{Duration, Instant};

/// One attempt.
pub fn check(port: u16, path: &str, timeout: Duration) -> bool {
    let address = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
    let Ok(mut stream) = TcpStream::connect_timeout(&address, timeout) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(timeout));
    let _ = stream.set_write_timeout(Some(timeout));
    let request = format!(
        "GET {} HTTP/1.1\r\nHost: localhost\r\nUser-Agent: iwh-guest\r\nConnection: close\r\n\r\n",
        normalise_path(path)
    );
    if stream.write_all(request.as_bytes()).is_err() {
        return false;
    }
    let mut head = [0u8; 64];
    let mut read = 0;
    while read < head.len() {
        match stream.read(&mut head[read..]) {
            Ok(0) => break,
            Ok(n) => {
                read += n;
                if head[..read].contains(&b'\n') {
                    break;
                }
            }
            Err(_) => return false,
        }
    }
    status(&head[..read]).is_some_and(|s| (200..400).contains(&s))
}

/// How long an app with no health check must stay up before it counts as
/// ready when nothing listens on its port (a background worker).
pub const UNCHECKED_GRACE: Duration = Duration::from_secs(10);

/// Whether something accepts connections on the app's port.
pub fn listening(port: u16, timeout: Duration) -> bool {
    TcpStream::connect_timeout(&SocketAddr::from((Ipv4Addr::LOCALHOST, port)), timeout).is_ok()
}

/// For an app with no health check: ready as soon as its port accepts a
/// connection, or once it has stayed up for `grace` (it may never listen).
/// False only when `stop` says the app is gone first; there is no deadline,
/// because nothing here can fail but the app exiting.
pub fn wait_unchecked(
    port: u16,
    started: Instant,
    grace: Duration,
    stop: &dyn Fn() -> bool,
) -> bool {
    loop {
        if stop() {
            return false;
        }
        if listening(port, Duration::from_millis(500)) || started.elapsed() >= grace {
            return true;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// Retry until healthy or `deadline`. True when healthy.
pub fn wait(port: u16, path: &str, deadline: Instant, stop: &dyn Fn() -> bool) -> bool {
    loop {
        if stop() {
            return false;
        }
        if check(port, path, Duration::from_secs(2)) {
            return true;
        }
        if Instant::now() >= deadline {
            return false;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// The status code of an HTTP/1 status line.
pub fn status(head: &[u8]) -> Option<u16> {
    let line = head.split(|b| *b == b'\n').next()?;
    let line = std::str::from_utf8(line).ok()?;
    let mut parts = line.split_whitespace();
    if !parts.next()?.starts_with("HTTP/1.") {
        return None;
    }
    parts.next()?.parse().ok()
}

/// A path that is safe to put in a request line.
pub fn normalise_path(path: &str) -> String {
    let path: String = path
        .chars()
        .filter(|c| !c.is_control() && *c != ' ')
        .collect();
    if path.starts_with('/') {
        path
    } else {
        format!("/{path}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    #[test]
    fn status_lines_parse() {
        assert_eq!(status(b"HTTP/1.1 204 No Content\r\n"), Some(204));
        assert_eq!(status(b"HTTP/1.0 503 Busy\r\n"), Some(503));
        assert_eq!(status(b"SSH-2.0\r\n"), None);
        assert_eq!(normalise_path("health z\r\n"), "/healthz");
    }

    #[test]
    fn unchecked_apps_are_ready_when_listening_or_after_the_grace() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let open = listener.local_addr().unwrap().port();
        let started = Instant::now();
        assert!(wait_unchecked(
            open,
            started,
            Duration::from_secs(60),
            &|| false
        ));
        assert!(started.elapsed() < Duration::from_secs(5));

        let closed = TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        let started = Instant::now();
        assert!(wait_unchecked(
            closed,
            started,
            Duration::from_millis(200),
            &|| false
        ));
        assert!(started.elapsed() >= Duration::from_millis(200));
        assert!(!wait_unchecked(
            closed,
            Instant::now(),
            Duration::from_secs(60),
            &|| true
        ));
    }

    #[test]
    fn checks_a_real_server() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        std::thread::spawn(move || {
            for (i, stream) in listener.incoming().enumerate() {
                let mut stream = stream.unwrap();
                let mut buf = [0u8; 512];
                let _ = stream.read(&mut buf);
                let answer: &[u8] = if i == 0 {
                    b"HTTP/1.1 500 Starting\r\nContent-Length: 0\r\n\r\n"
                } else {
                    b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok"
                };
                let _ = stream.write_all(answer);
            }
        });
        assert!(!check(port, "/health", Duration::from_secs(1)));
        assert!(wait(
            port,
            "/health",
            Instant::now() + Duration::from_secs(5),
            &|| false
        ));
    }
}

//! Loopback transport for WorkOS. Pog owns the PKCE challenge, state check,
//! token exchange and response. Only start listening for a login command.
use super::{Json, value};
use std::cell::RefCell;
use std::io::{self, Read, Write};
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

struct Login {
    listener: TcpListener,
    expires: Instant,
    pending: Option<TcpStream>,
}
thread_local! {
    static LOGIN: RefCell<Option<Login>> = const { RefCell::new(None) };
}

fn send(mut stream: TcpStream, status: u16, text: &str) -> io::Result<()> {
    let (reason, kind) = match status {
        200 => ("OK", "text/html"),
        400 => ("Bad Request", "text/plain"),
        404 => ("Not Found", "text/plain"),
        _ => ("Internal Server Error", "text/plain"),
    };
    stream.set_write_timeout(Some(Duration::from_secs(3)))?;
    write!(
        stream,
        "HTTP/1.1 {status} {reason}\r\nContent-Type: {kind}; charset=utf-8\r\nCache-Control: no-store\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{text}",
        text.len()
    )
}

fn request(mut stream: &TcpStream, limit: Instant) -> Option<Json> {
    let mut message = Vec::new();
    let mut chunk = [0u8; 2048];
    while message.len() < 16384 {
        stream
            .set_read_timeout(Some(limit.checked_duration_since(Instant::now())?))
            .ok()?;
        let count = stream.read(&mut chunk).ok()?;
        if count == 0 {
            return None;
        }
        message.extend_from_slice(&chunk[..count]);
        if message.windows(4).any(|s| s == b"\r\n\r\n") {
            let text = std::str::from_utf8(&message).ok()?;
            let mut words = text.lines().next()?.split_ascii_whitespace();
            if words.next()? != "GET" {
                return None;
            }
            let path = words.next()?;
            if !path.starts_with('/') || path.starts_with("//") {
                return None;
            }
            let url = url::Url::parse(&format!("http://127.0.0.1:43117{path}")).ok()?;
            let field = |key: &str| {
                url.query_pairs()
                    .find(|(k, _)| k == key)
                    .map(|(_, v)| v.into_owned())
                    .unwrap_or_default()
            };
            return Some(Json::object(vec![
                ("path", url.path().to_owned().into()),
                ("code", field("code").into()),
                ("state", field("state").into()),
            ]));
        }
    }
    None
}

impl Login {
    fn start() -> io::Result<Self> {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 43117))?;
        listener.set_nonblocking(true)?;
        Ok(Self {
            listener,
            expires: Instant::now() + Duration::from_secs(300),
            pending: None,
        })
    }
    fn next(&mut self) -> io::Result<Json> {
        while Instant::now() < self.expires {
            match self.listener.accept() {
                Ok((stream, _)) => {
                    stream.set_nonblocking(false)?;
                    if let Some(fields) = request(
                        &stream,
                        self.expires.min(Instant::now() + Duration::from_secs(3)),
                    ) {
                        self.pending = Some(stream);
                        return Ok(fields);
                    }
                    let _ = send(stream, 400, "Invalid request.");
                }
                Err(e) if e.kind() == io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(30))
                }
                Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                Err(e) => return Err(e),
            }
        }
        Ok(Json::object(vec![("timeout", true.into())]))
    }
}

fn open(input: &Json) -> io::Result<()> {
    let mut command = Command::new(input.text("command"));
    command
        .args(input.get("args").list().iter().map(|item| item.asText()))
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let mut child = command.spawn()?;
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

pub fn dispatch(op: &str, input: &Json) -> io::Result<Json> {
    LOGIN.with(|slot| {
        let mut login = slot.borrow_mut();
        match op {
            "open" => open(input)?,
            "loginStart" => *login = Some(Login::start()?),
            "loginRequest" => {
                return login
                    .as_mut()
                    .ok_or_else(|| io::Error::other("No login pending"))?
                    .next();
            }
            "loginReply" => {
                if let Some(stream) = login.as_mut().and_then(|s| s.pending.take()) {
                    send(stream, input.num("status") as u16, &input.text("text"))?;
                }
            }
            "loginStop" => *login = None,
            _ => unreachable!(),
        }
        Ok(value(true))
    })
}

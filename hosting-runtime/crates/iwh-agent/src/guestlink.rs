//! The host end of a guest's control port.

use std::io::{self, BufRead, BufReader, Read, Write};
use std::os::unix::net::UnixStream;
use std::path::Path;
use std::time::{Duration, Instant};

use iwh_proto::guest::{CONTROL_PORT, GuestMessage, HostMessage, MAX_LINE, decode, encode};

pub struct Control {
    writer: UnixStream,
    reader: BufReader<UnixStream>,
}

impl Control {
    /// Dial until the guest answers with its hello or `deadline` passes (a
    /// booting guest is not listening yet; both VMMs close a connection to
    /// a port nobody listens on).
    pub fn connect(vsock: &Path, deadline: Instant) -> io::Result<(Self, GuestMessage)> {
        loop {
            let attempt = (|| {
                let mut stream = iwh_vmm::vsock::dial(vsock, CONTROL_PORT, Duration::from_secs(5))?;
                let line = iwh_vmm::vsock::read_line_skipping_ok(&mut stream, MAX_LINE)?;
                let hello: GuestMessage = decode(line.as_bytes())
                    .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
                if !matches!(hello, GuestMessage::Hello { .. }) {
                    return Err(io::Error::new(
                        io::ErrorKind::InvalidData,
                        "the guest did not greet",
                    ));
                }
                let reader = BufReader::new(stream.try_clone()?);
                Ok((
                    Self {
                        writer: stream,
                        reader,
                    },
                    hello,
                ))
            })();
            match attempt {
                Ok(done) => return Ok(done),
                Err(e) if Instant::now() >= deadline => return Err(e),
                Err(_) => std::thread::sleep(Duration::from_millis(20)),
            }
        }
    }

    pub fn send(&mut self, message: &HostMessage) -> io::Result<()> {
        self.writer.write_all(&encode(message))
    }

    /// The next message, waiting at most `timeout` (none: forever).
    pub fn next(&mut self, timeout: Option<Duration>) -> io::Result<GuestMessage> {
        self.reader.get_ref().set_read_timeout(timeout)?;
        let mut line = Vec::new();
        let n = (&mut self.reader)
            .take(MAX_LINE as u64 + 1)
            .read_until(b'\n', &mut line)?;
        if n == 0 {
            return Err(io::ErrorKind::UnexpectedEof.into());
        }
        if !line.ends_with(b"\n") {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "control line too long",
            ));
        }
        decode(&line).map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))
    }

    /// Wait for a message `want` accepts, passing every log line to `log`.
    /// Anything else the guest says first is an error.
    pub fn until(
        &mut self,
        deadline: Instant,
        want: impl Fn(&GuestMessage) -> bool,
        log: &mut dyn FnMut(&GuestMessage),
    ) -> Result<GuestMessage, String> {
        loop {
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Err("timed out waiting for the guest".into());
            }
            match self.next(Some(left)) {
                Ok(m @ GuestMessage::Log { .. }) => log(&m),
                Ok(GuestMessage::Pong) => {}
                Ok(m) if want(&m) => return Ok(m),
                Ok(GuestMessage::Failed { message }) => return Err(message),
                Ok(GuestMessage::Exited { code, signal }) => {
                    return Err(format!("the app exited (code {code:?}, signal {signal:?})"));
                }
                Ok(other) => return Err(format!("unexpected message from the guest: {other:?}")),
                Err(e)
                    if matches!(
                        e.kind(),
                        io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut
                    ) => {}
                Err(e) => return Err(format!("the guest's control connection: {e}")),
            }
        }
    }
}

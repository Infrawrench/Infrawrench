//! The host end of a guest's vsock: hybrid vsock over a Unix socket.
//!
//! Firecracker (docs/vsock.md): connect to `uds_path`, write
//! `CONNECT <port>\n`, read `OK <host port>\n`. Cloud Hypervisor
//! (docs/vsock.md): the same `CONNECT <port>` prefix; the `OK` line is
//! documented only for SEQPACKET sockets. So the guest speaks first on every
//! port (a JSON hello on the control port, a greeting on the proxy port) and
//! [`read_line_skipping_ok`] skips an `OK` line if one comes first.

use std::io::{self, Read, Write};
use std::os::unix::net::UnixStream;
use std::path::Path;
use std::time::Duration;

/// Connect to `port` in the guest behind `socket`.
pub fn dial(socket: &Path, port: u32, timeout: Duration) -> io::Result<UnixStream> {
    let mut stream = UnixStream::connect(socket)?;
    stream.set_read_timeout(Some(timeout))?;
    stream.set_write_timeout(Some(timeout))?;
    stream.write_all(format!("CONNECT {port}\n").as_bytes())?;
    Ok(stream)
}

/// Read one line a byte at a time (so nothing after it is consumed),
/// skipping the VMM's `OK <port>` acknowledgement.
pub fn read_line_skipping_ok(stream: &mut impl Read, max: usize) -> io::Result<String> {
    loop {
        let line = read_line(stream, max)?;
        if is_ack(&line) {
            continue;
        }
        return Ok(line);
    }
}

fn is_ack(line: &str) -> bool {
    line.strip_prefix("OK ")
        .is_some_and(|port| !port.is_empty() && port.bytes().all(|b| b.is_ascii_digit()))
}

/// One line without its terminator. EOF before a newline is an error: the
/// guest went away (or nothing listens on that port, which both VMMs answer
/// by closing).
pub fn read_line(stream: &mut impl Read, max: usize) -> io::Result<String> {
    let mut line = Vec::new();
    let mut byte = [0u8; 1];
    loop {
        match stream.read(&mut byte) {
            Ok(0) => {
                return Err(io::Error::new(
                    io::ErrorKind::UnexpectedEof,
                    "the guest closed the connection",
                ));
            }
            Ok(_) if byte[0] == b'\n' => break,
            Ok(_) => {
                if line.len() >= max {
                    return Err(io::Error::new(io::ErrorKind::InvalidData, "line too long"));
                }
                line.push(byte[0]);
            }
            Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
            Err(e) => return Err(e),
        }
    }
    if line.last() == Some(&b'\r') {
        line.pop();
    }
    String::from_utf8(line).map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "not UTF-8"))
}

/// Dial the guest's proxy port and wait for its greeting; the stream is
/// then a plain byte pipe to the app.
pub fn dial_proxy(socket: &Path, timeout: Duration) -> io::Result<UnixStream> {
    let mut stream = dial(socket, iwh_proto::guest::PROXY_PORT, timeout)?;
    let line = read_line_skipping_ok(&mut stream, 256)?;
    if line != iwh_proto::guest::PROXY_GREETING {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("unexpected proxy greeting {line:?}"),
        ));
    }
    // Requests can be slow; the proxy sets its own limits.
    stream.set_read_timeout(None)?;
    stream.set_write_timeout(None)?;
    Ok(stream)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn skips_the_firecracker_ack_but_not_lookalikes() {
        let mut input = &b"OK 1073741824\nIWH1\nrest"[..];
        assert_eq!(read_line_skipping_ok(&mut input, 64).unwrap(), "IWH1");
        assert_eq!(input, b"rest");

        let mut input = &b"OK then\n"[..];
        assert_eq!(read_line_skipping_ok(&mut input, 64).unwrap(), "OK then");
    }

    #[test]
    fn a_closed_or_endless_line_is_an_error() {
        assert!(read_line(&mut &b"no newline"[..], 64).is_err());
        assert!(read_line(&mut &[b'a'; 100][..], 10).is_err());
        assert_eq!(read_line(&mut &b"crlf\r\n"[..], 64).unwrap(), "crlf");
    }
}

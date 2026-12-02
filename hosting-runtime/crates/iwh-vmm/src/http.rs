//! A minimal HTTP/1.1 client over a Unix socket: one request per connection,
//! which is all a VMM's API needs.

use std::io::{BufRead, BufReader, Read, Write};
use std::os::unix::net::UnixStream;
use std::path::Path;
use std::time::Duration;

use crate::{Result, VmmError};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Response {
    pub status: u16,
    pub body: String,
}

/// Bodies a VMM answers with are small: an error message or a few fields.
const MAX_BODY: usize = 1024 * 1024;

pub fn request(
    socket: &Path,
    method: &str,
    path: &str,
    body: Option<&serde_json::Value>,
    timeout: Duration,
) -> std::io::Result<Response> {
    let mut stream = UnixStream::connect(socket)?;
    stream.set_read_timeout(Some(timeout))?;
    stream.set_write_timeout(Some(timeout))?;
    let payload = body.map(|b| b.to_string()).unwrap_or_default();
    let mut head =
        format!("{method} {path} HTTP/1.1\r\nHost: localhost\r\nAccept: application/json\r\n");
    if body.is_some() {
        head.push_str("Content-Type: application/json\r\n");
    }
    head.push_str(&format!("Content-Length: {}\r\n\r\n", payload.len()));
    stream.write_all(head.as_bytes())?;
    stream.write_all(payload.as_bytes())?;
    stream.flush()?;
    read_response(&mut BufReader::new(stream))
}

pub(crate) fn read_response(reader: &mut impl BufRead) -> std::io::Result<Response> {
    let bad = |why: &str| std::io::Error::new(std::io::ErrorKind::InvalidData, why.to_owned());
    let mut line = String::new();
    reader.read_line(&mut line)?;
    let mut parts = line.split_whitespace();
    let version = parts.next().ok_or_else(|| bad("empty status line"))?;
    if !version.starts_with("HTTP/1.") {
        return Err(bad("not an HTTP/1 answer"));
    }
    let status: u16 = parts
        .next()
        .and_then(|s| s.parse().ok())
        .ok_or_else(|| bad("no status code"))?;
    let mut length: Option<usize> = None;
    loop {
        line.clear();
        if reader.read_line(&mut line)? == 0 {
            return Err(bad("headers cut short"));
        }
        let header = line.trim_end();
        if header.is_empty() {
            break;
        }
        if let Some((name, value)) = header.split_once(':')
            && name.trim().eq_ignore_ascii_case("content-length")
        {
            length = Some(
                value
                    .trim()
                    .parse()
                    .map_err(|_| bad("bad content-length"))?,
            );
        }
    }
    let body = match length {
        Some(n) if n > MAX_BODY => return Err(bad("answer too large")),
        Some(n) => {
            let mut body = vec![0; n];
            reader.read_exact(&mut body)?;
            body
        }
        // 204 and 1xx carry none; anything else without a length is read to
        // the end of the connection.
        None if status == 204 || status < 200 => Vec::new(),
        None => {
            let mut body = Vec::new();
            reader.take(MAX_BODY as u64).read_to_end(&mut body)?;
            body
        }
    };
    Ok(Response {
        status,
        body: String::from_utf8_lossy(&body).into_owned(),
    })
}

/// A request whose answer must be 2xx.
pub(crate) fn call(
    backend: &'static str,
    socket: &Path,
    method: &'static str,
    path: &str,
    body: Option<&serde_json::Value>,
) -> Result<Response> {
    // Snapshots and restores of large machines write or map gigabytes.
    let response = request(socket, method, path, body, Duration::from_secs(300))?;
    if (200..300).contains(&response.status) {
        Ok(response)
    } else {
        Err(VmmError::Api {
            backend,
            method,
            path: path.to_owned(),
            status: response.status,
            body: response.body,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_a_body_by_length_and_none_for_204() {
        let raw = b"HTTP/1.1 400 Bad Request\r\nContent-Type: application/json\r\nContent-Length: 17\r\n\r\n{\"fault\":\"nope\"}\nEXTRA";
        let response = read_response(&mut &raw[..]).unwrap();
        assert_eq!(response.status, 400);
        assert_eq!(response.body, "{\"fault\":\"nope\"}\n");

        let raw = b"HTTP/1.1 204 No Content\r\nServer: Firecracker API\r\n\r\n";
        let response = read_response(&mut &raw[..]).unwrap();
        assert_eq!(
            response,
            Response {
                status: 204,
                body: String::new()
            }
        );
    }

    #[test]
    fn rejects_what_is_not_http() {
        assert!(read_response(&mut &b"SSH-2.0-OpenSSH\r\n"[..]).is_err());
        assert!(read_response(&mut &b"HTTP/1.1 200 OK\r\nContent-Length: 5\r\n"[..]).is_err());
    }
}

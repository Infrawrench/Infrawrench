//! The data plane: what the router reaches through the site's Cloudflare
//! Tunnel.
//!
//! The router sends `x-iw-service`, `x-iw-release` and `x-iw-router-token`
//! (and strips every `x-iw-*` header a user sent). Here, per connection:
//!
//! 1. read the request head (at most 64 KiB, 30 s);
//! 2. check the router token (constant time), then route by service and
//!    release;
//! 3. take an instance ([`Fleet::acquire`]): the least loaded, or one
//!    restored from the snapshot on a cold start, the request queued while
//!    it starts;
//! 4. dial the guest's proxy port over vsock, send the head without the
//!    `x-iw-*` headers and with `Connection: close` (or, for an upgrade,
//!    `Connection: Upgrade`), then pipe bytes both ways until both ends are
//!    done. A WebSocket is just a long pipe; its lease keeps the instance
//!    counted as busy, which is what makes a drain wait for it.
//!
//! One request per connection to the guest: the response's end is the
//! guest closing. cloudflared keeps its own pool towards us.

use std::io::{self, Read, Write};
use std::net::{Shutdown, TcpListener, TcpStream};
use std::sync::Arc;
use std::time::Duration;

use crate::auth::token_ok;
use crate::fleet::{AcquireError, Fleet};
use crate::store::ReleaseKey;

const MAX_HEAD: usize = 64 * 1024;
const MAX_HEADERS: usize = 128;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RequestHead {
    pub method: String,
    pub target: String,
    pub headers: Vec<(String, Vec<u8>)>,
}

impl RequestHead {
    pub fn header(&self, name: &str) -> Option<&[u8]> {
        self.headers
            .iter()
            .find(|(n, _)| n.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_slice())
    }

    /// `Connection: upgrade` with an `Upgrade` header.
    pub fn upgrade(&self) -> Option<&[u8]> {
        let connection = self.header("connection")?;
        let wants = String::from_utf8_lossy(connection)
            .split(',')
            .any(|t| t.trim().eq_ignore_ascii_case("upgrade"));
        if wants { self.header("upgrade") } else { None }
    }
}

/// Parse a complete head (through the blank line).
pub fn parse_head(bytes: &[u8]) -> Result<RequestHead, &'static str> {
    let mut headers = [httparse::EMPTY_HEADER; MAX_HEADERS];
    let mut request = httparse::Request::new(&mut headers);
    match request.parse(bytes) {
        Ok(httparse::Status::Complete(_)) => {}
        Ok(httparse::Status::Partial) => return Err("incomplete request head"),
        Err(_) => return Err("malformed request head"),
    }
    Ok(RequestHead {
        method: request.method.unwrap_or("GET").to_owned(),
        target: request.path.unwrap_or("/").to_owned(),
        headers: request
            .headers
            .iter()
            .map(|h| (h.name.to_owned(), h.value.to_vec()))
            .collect(),
    })
}

/// Who a request is for, or why it is refused.
pub fn route(head: &RequestHead, router_token: &str) -> Result<ReleaseKey, (u16, &'static str)> {
    if !token_ok(head.header("x-iw-router-token"), router_token) {
        return Err((401, "not from the router"));
    }
    let text = |name| head.header(name).and_then(|v| std::str::from_utf8(v).ok());
    let (Some(service), Some(release)) = (text("x-iw-service"), text("x-iw-release")) else {
        return Err((400, "no service or release named"));
    };
    ReleaseKey::new(service, release).ok_or((400, "invalid service or release"))
}

fn hop_by_hop(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    name.starts_with("x-iw-")
        || matches!(
            name.as_str(),
            "connection" | "keep-alive" | "proxy-connection" | "upgrade"
        )
}

/// The head the app receives.
pub fn rewrite(head: &RequestHead) -> Vec<u8> {
    let mut out = Vec::with_capacity(512);
    out.extend_from_slice(format!("{} {} HTTP/1.1\r\n", head.method, head.target).as_bytes());
    for (name, value) in &head.headers {
        if hop_by_hop(name) {
            continue;
        }
        out.extend_from_slice(name.as_bytes());
        out.extend_from_slice(b": ");
        out.extend_from_slice(value);
        out.extend_from_slice(b"\r\n");
    }
    match head.upgrade() {
        Some(protocol) => {
            out.extend_from_slice(b"Connection: Upgrade\r\nUpgrade: ");
            out.extend_from_slice(protocol);
            out.extend_from_slice(b"\r\n");
        }
        None => out.extend_from_slice(b"Connection: close\r\n"),
    }
    out.extend_from_slice(b"\r\n");
    out
}

/// Read until the end of the head. Returns the bytes read and where the
/// head ends; anything after it is the start of the body.
pub fn read_head(stream: &mut impl Read) -> io::Result<(Vec<u8>, usize)> {
    let mut buf = Vec::with_capacity(4096);
    let mut chunk = [0u8; 4096];
    loop {
        let n = stream.read(&mut chunk)?;
        if n == 0 {
            return Err(io::ErrorKind::UnexpectedEof.into());
        }
        let from = buf.len().saturating_sub(3);
        buf.extend_from_slice(&chunk[..n]);
        if let Some(at) = buf[from..].windows(4).position(|w| w == b"\r\n\r\n") {
            return Ok((buf, from + at + 4));
        }
        if buf.len() > MAX_HEAD {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "request head too large",
            ));
        }
    }
}

pub struct Proxy {
    pub fleet: Arc<Fleet>,
    pub router_token: String,
}

impl Proxy {
    pub fn serve(self: Arc<Self>, listener: TcpListener) {
        for stream in listener.incoming() {
            let Ok(stream) = stream else { continue };
            let proxy = self.clone();
            std::thread::spawn(move || {
                let _ = proxy.handle(stream);
            });
        }
    }

    fn handle(&self, mut client: TcpStream) -> io::Result<()> {
        let _ = client.set_nodelay(true);
        client.set_read_timeout(Some(Duration::from_secs(30)))?;
        let (buf, head_end) = match read_head(&mut client) {
            Ok(read) => read,
            Err(_) => return respond(&mut client, 400, "Bad Request", "bad request head"),
        };
        let head = match parse_head(&buf[..head_end]) {
            Ok(head) => head,
            Err(why) => return respond(&mut client, 400, "Bad Request", why),
        };
        let key = match route(&head, &self.router_token) {
            Ok(key) => key,
            Err((401, why)) => return respond(&mut client, 401, "Unauthorized", why),
            Err((_, why)) => return respond(&mut client, 400, "Bad Request", why),
        };
        let lease = match self.fleet.acquire(&key) {
            Ok(lease) => lease,
            Err(AcquireError::NotFound) => {
                return respond(
                    &mut client,
                    404,
                    "Not Found",
                    "no such release on this host",
                );
            }
            Err(AcquireError::NotReady) => {
                return respond(
                    &mut client,
                    503,
                    "Service Unavailable",
                    "release not serving",
                );
            }
            Err(AcquireError::Busy) => {
                return respond(
                    &mut client,
                    503,
                    "Service Unavailable",
                    "no instance free in time",
                );
            }
            Err(AcquireError::Failing) => {
                return respond(
                    &mut client,
                    503,
                    "Service Unavailable",
                    "instances are failing to start",
                );
            }
        };
        let mut upstream = match iwh_vmm::vsock::dial_proxy(&lease.vsock, Duration::from_secs(5)) {
            Ok(s) => s,
            Err(_) => {
                return respond(
                    &mut client,
                    502,
                    "Bad Gateway",
                    "the instance did not answer",
                );
            }
        };
        upstream.write_all(&rewrite(&head))?;
        upstream.write_all(&buf[head_end..])?;
        client.set_read_timeout(None)?;
        pipe(client, upstream);
        drop(lease);
        Ok(())
    }
}

fn respond(client: &mut TcpStream, status: u16, reason: &str, body: &str) -> io::Result<()> {
    let retry = if status == 503 {
        "Retry-After: 1\r\n"
    } else {
        ""
    };
    write!(
        client,
        "HTTP/1.1 {status} {reason}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {}\r\n{retry}Connection: close\r\nx-iw-fleet-error: 1\r\n\r\n{body}",
        body.len()
    )?;
    let _ = client.shutdown(Shutdown::Write);
    Ok(())
}

/// Copy both ways until both directions end, passing each end on.
fn pipe(client: TcpStream, upstream: std::os::unix::net::UnixStream) {
    let (Ok(mut client_read), Ok(mut upstream_write)) = (client.try_clone(), upstream.try_clone())
    else {
        return;
    };
    let forward = std::thread::spawn(move || {
        let _ = io::copy(&mut client_read, &mut upstream_write);
        let _ = upstream_write.shutdown(Shutdown::Write);
    });
    let mut upstream_read = upstream;
    let mut client_write = client;
    let _ = io::copy(&mut upstream_read, &mut client_write);
    let _ = client_write.shutdown(Shutdown::Write);
    let _ = forward.join();
}

#[cfg(test)]
mod tests {
    use super::*;

    const HEAD: &[u8] = b"GET /api/items?x=1 HTTP/1.1\r\nHost: shop.example.app\r\nx-iw-service: iw-shop-main-web\r\nx-iw-release: r1\r\nx-iw-router-token: t0ken\r\nConnection: keep-alive\r\nAccept: */*\r\n\r\n";

    #[test]
    fn routes_by_the_router_headers_after_checking_the_token() {
        let head = parse_head(HEAD).unwrap();
        assert_eq!(
            route(&head, "t0ken").unwrap(),
            ReleaseKey::new("iw-shop-main-web", "r1").unwrap()
        );
        assert_eq!(route(&head, "other").unwrap_err().0, 401);
        assert_eq!(route(&head, "").unwrap_err().0, 401);
        let traversal = parse_head(
            b"GET / HTTP/1.1\r\nx-iw-service: ..\r\nx-iw-release: r\r\nx-iw-router-token: t\r\n\r\n",
        )
        .unwrap();
        assert_eq!(route(&traversal, "t").unwrap_err().0, 400);
    }

    #[test]
    fn the_app_never_sees_fleet_headers_and_gets_one_request() {
        let rewritten = String::from_utf8(rewrite(&parse_head(HEAD).unwrap())).unwrap();
        assert_eq!(
            rewritten,
            "GET /api/items?x=1 HTTP/1.1\r\nHost: shop.example.app\r\nAccept: */*\r\nConnection: close\r\n\r\n"
        );
    }

    #[test]
    fn websocket_upgrades_pass_through() {
        let head = parse_head(
            b"GET /ws HTTP/1.1\r\nHost: a\r\nConnection: keep-alive, Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Key: abc\r\nSec-WebSocket-Version: 13\r\n\r\n",
        )
        .unwrap();
        let rewritten = String::from_utf8(rewrite(&head)).unwrap();
        assert!(rewritten.contains("Sec-WebSocket-Key: abc\r\n"));
        assert!(rewritten.ends_with("Connection: Upgrade\r\nUpgrade: websocket\r\n\r\n"));
        assert!(!rewritten.contains("keep-alive"));
    }

    #[test]
    fn reads_a_head_split_across_reads_and_keeps_the_body() {
        struct Trickle(Vec<u8>);
        impl Read for Trickle {
            fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
                if self.0.is_empty() {
                    return Ok(0);
                }
                let n = 3.min(self.0.len()).min(buf.len());
                buf[..n].copy_from_slice(&self.0[..n]);
                self.0.drain(..n);
                Ok(n)
            }
        }
        let raw = b"POST /x HTTP/1.1\r\nContent-Length: 4\r\n\r\nbody".to_vec();
        let (buf, end) = read_head(&mut Trickle(raw)).unwrap();
        assert_eq!(
            &buf[..end],
            b"POST /x HTTP/1.1\r\nContent-Length: 4\r\n\r\n"
        );
        assert!(b"body".starts_with(&buf[end..]));
        assert!(read_head(&mut &b"GET / HTTP/1.1\r\n"[..]).is_err());
    }
}

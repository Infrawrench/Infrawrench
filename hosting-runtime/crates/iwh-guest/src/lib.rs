//! The guest agent: the process inside each virtual machine.
//!
//! It listens on two vsock ports (`iwh_proto::guest`), and the host always
//! dials:
//!
//! - **Control** (1024): it greets with `hello`, then takes `start` (launch
//!   the app with its environment and health-check it on its port and path;
//!   answer `ready`, after which the host snapshots the machine), `restore`
//!   (make this clone unique: [`platform`]), `stop` and `ping`. The app's
//!   stdout and stderr travel back as `log` lines, held in a bounded queue
//!   while no host is connected (across a snapshot, for one).
//! - **Proxy** (1025): every connection is one HTTP connection to the app,
//!   piped to its port on the guest's loopback after a one-line greeting.
//!
//! Why vsock rather than virtio-serial: Firecracker has no virtio-serial,
//! and vsock gives many independent connections (one per proxied request)
//! where a serial port is one byte stream we would have to multiplex
//! ourselves. Both VMMs reset vsock connections at a snapshot while
//! listening sockets survive, which is exactly what a clone needs: no
//! connection from the boot that made the snapshot leaks into a clone.

pub mod app;
pub mod health;
pub mod init;
pub mod platform;
pub mod server;

pub use server::{Guest, Listener};

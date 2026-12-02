//! `iwh-guest`: the guest agent. In a guest it is PID 1 (`init=`); off
//! Linux it runs only with `--tcp <port>` for development, serving control
//! on that port and the proxy on the next.

use std::sync::Arc;
use std::sync::atomic::AtomicU32;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if let Some(i) = args.iter().position(|a| a == "--tcp") {
        let Some(base) = args.get(i + 1).and_then(|p| p.parse::<u16>().ok()) else {
            eprintln!("usage: iwh-guest --tcp <port>");
            std::process::exit(2);
        };
        dev(base);
        return;
    }
    #[cfg(target_os = "linux")]
    linux::run();
    #[cfg(not(target_os = "linux"))]
    {
        eprintln!("iwh-guest runs inside a Linux guest; use --tcp <port> to try it here");
        std::process::exit(2);
    }
}

fn dev(base: u16) {
    let guest = iwh_guest::Guest::new(
        Box::new(iwh_guest::platform::NullPlatform),
        std::env::current_dir().unwrap_or_else(|_| "/".into()),
        Arc::new(AtomicU32::new(0)),
    );
    let bind = |port: u16| match std::net::TcpListener::bind(("127.0.0.1", port)) {
        Ok(l) => l,
        Err(e) => {
            eprintln!("iwh-guest: binding 127.0.0.1:{port}: {e}");
            std::process::exit(1);
        }
    };
    let control = bind(base);
    let proxy = bind(base.saturating_add(1));
    let g = guest.clone();
    std::thread::spawn(move || g.serve(Box::new(proxy), iwh_proto::guest::PROXY_PORT));
    eprintln!(
        "iwh-guest: control on 127.0.0.1:{base}, proxy on 127.0.0.1:{}",
        base + 1
    );
    guest.serve(Box::new(control), iwh_proto::guest::CONTROL_PORT);
}

#[cfg(target_os = "linux")]
mod linux {
    use std::fs::File;
    use std::io;
    use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
    use std::sync::Arc;
    use std::sync::atomic::AtomicU32;

    use iwh_guest::server::{Duplex, Listener};
    use iwh_proto::guest::{CONTROL_PORT, PROXY_PORT};

    pub fn run() {
        let app_pid = Arc::new(AtomicU32::new(0));
        let pid1 = std::process::id() == 1;
        if pid1 {
            // The command line is read from /proc, which PID 1 mounts first.
            iwh_guest::init::mount_proc();
        }
        let cmdline = std::fs::read_to_string("/proc/cmdline").unwrap_or_default();
        let boot = iwh_guest::platform::parse_cmdline(&cmdline);
        let problems = if pid1 {
            iwh_guest::init::run(&boot, app_pid.clone())
        } else {
            Vec::new()
        };
        for p in &problems {
            eprintln!("iwh-guest: {p}");
        }
        let guest = iwh_guest::Guest::new(
            Box::new(iwh_guest::platform::LinuxPlatform {
                net: boot.net.clone(),
                run_dir: "/run/iwh".into(),
            }),
            iwh_guest::app::APP_DIR.into(),
            app_pid,
        );
        let (control, proxy) = match (
            VsockListener::bind(CONTROL_PORT),
            VsockListener::bind(PROXY_PORT),
        ) {
            (Ok(c), Ok(p)) => (c, p),
            (Err(e), _) | (_, Err(e)) => {
                eprintln!("iwh-guest: binding vsock: {e}");
                // As PID 1, exiting panics the kernel; stay up so the host
                // sees no hello and gives up on this machine.
                loop {
                    std::thread::park();
                }
            }
        };
        let g = guest.clone();
        std::thread::spawn(move || g.serve(Box::new(proxy), PROXY_PORT));
        guest.serve(Box::new(control), CONTROL_PORT);
    }

    struct VsockListener(OwnedFd);

    impl VsockListener {
        fn bind(port: u32) -> io::Result<Self> {
            // SAFETY: plain socket(2).
            let fd =
                unsafe { libc::socket(libc::AF_VSOCK, libc::SOCK_STREAM | libc::SOCK_CLOEXEC, 0) };
            if fd < 0 {
                return Err(io::Error::last_os_error());
            }
            // SAFETY: we own the new descriptor.
            let fd = unsafe { OwnedFd::from_raw_fd(fd) };
            // SAFETY: zeroed sockaddr_vm is valid; the fields set describe "any CID, this port".
            let mut addr: libc::sockaddr_vm = unsafe { std::mem::zeroed() };
            addr.svm_family = libc::AF_VSOCK as libc::sa_family_t;
            addr.svm_port = port;
            addr.svm_cid = libc::VMADDR_CID_ANY;
            // SAFETY: a valid sockaddr_vm and its size.
            let rc = unsafe {
                libc::bind(
                    fd.as_raw_fd(),
                    (&addr as *const libc::sockaddr_vm).cast(),
                    std::mem::size_of::<libc::sockaddr_vm>() as libc::socklen_t,
                )
            };
            if rc != 0 {
                return Err(io::Error::last_os_error());
            }
            // SAFETY: listen(2) on our socket.
            if unsafe { libc::listen(fd.as_raw_fd(), 128) } != 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(Self(fd))
        }
    }

    impl Listener for VsockListener {
        fn accept(&self) -> io::Result<Box<dyn Duplex>> {
            // SAFETY: accept4(2) without an address.
            let fd = unsafe {
                libc::accept4(
                    self.0.as_raw_fd(),
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    libc::SOCK_CLOEXEC,
                )
            };
            if fd < 0 {
                return Err(io::Error::last_os_error());
            }
            // SAFETY: we own the accepted descriptor.
            Ok(Box::new(VsockStream(File::from(unsafe {
                OwnedFd::from_raw_fd(fd)
            }))))
        }
    }

    struct VsockStream(File);

    impl io::Read for VsockStream {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            self.0.read(buf)
        }
    }

    impl io::Write for VsockStream {
        fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
            self.0.write(buf)
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    impl Duplex for VsockStream {
        fn try_clone_box(&self) -> io::Result<Box<dyn Duplex>> {
            Ok(Box::new(VsockStream(self.0.try_clone()?)))
        }
        fn shutdown_write(&self) {
            // SAFETY: shutdown(2) on our descriptor.
            unsafe { libc::shutdown(self.0.as_raw_fd(), libc::SHUT_WR) };
        }
    }
}

//! A userfaultfd page server for Firecracker's `Uffd` memory backend.
//!
//! Protocol (docs/snapshotting/handling-page-faults-on-snapshot-resume.md and
//! the example handler, src/firecracker/examples/uffd/uffd_utils.rs, checked
//! 2026-12-02): we listen on a Unix socket and name it as the `backend_path`
//! of `PUT /snapshot/load`. Firecracker connects once and sends one message:
//! a JSON array of [`GuestRegionMapping`] with the userfaultfd attached as
//! `SCM_RIGHTS` (and a memfd as a second descriptor for the `SharedMemfd`
//! backend, which we do not use). Nothing else crosses the socket. From then
//! on:
//!
//! - `UFFD_EVENT_PAGEFAULT`: `UFFDIO_COPY` the page from the snapshot's
//!   memory file, at `region.offset + (page - region.base_host_virt_addr)`.
//!   `EEXIST` (another fault already filled it) is fine; `EAGAIN` means a
//!   remove event is queued, so the fault is retried after it.
//! - `UFFD_EVENT_REMOVE` (the balloon gave pages back with `MADV_DONTNEED`):
//!   later faults in that range get zero pages, never the file's contents.
//!
//! The decision logic (which file offset, whether a page was removed, event
//! decoding, ioctl numbers) is plain code and tested everywhere; the loop
//! that drives the descriptor is Linux only.
//!
//! This is the skeleton the plan asked for: it serves every page from a
//! local file, on fault, one page per copy. Prefetching the pages a restore
//! touches first (recorded on an earlier restore) is where it would earn its
//! keep over the `File` backend; that is Phase 0 work (PHASE0.md).

use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::Result;

/// One region of guest memory, as Firecracker describes it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct GuestRegionMapping {
    /// Where the region is mapped in Firecracker's address space.
    pub base_host_virt_addr: u64,
    pub size: u64,
    /// Where the region's contents start in the memory file.
    pub offset: u64,
    /// In bytes (4096, or 2 MiB for huge pages).
    pub page_size: u64,
}

impl GuestRegionMapping {
    fn contains(&self, addr: u64) -> bool {
        addr >= self.base_host_virt_addr && addr - self.base_host_virt_addr < self.size
    }
}

pub fn parse_handshake(body: &[u8]) -> std::result::Result<Vec<GuestRegionMapping>, String> {
    let regions: Vec<GuestRegionMapping> =
        serde_json::from_slice(body).map_err(|e| format!("bad region list: {e}"))?;
    for r in &regions {
        if r.page_size == 0 || !r.page_size.is_power_of_two() {
            return Err(format!("page size {} is not a power of two", r.page_size));
        }
        if r.base_host_virt_addr % r.page_size != 0 || r.size % r.page_size != 0 {
            return Err("a region is not page aligned".to_owned());
        }
    }
    Ok(regions)
}

/// Where a faulting address's page comes from.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PageSource {
    /// The page's first address (the `dst` of the copy).
    pub page: u64,
    pub len: u64,
    /// The page's offset in the memory file.
    pub file_offset: u64,
}

pub fn locate(regions: &[GuestRegionMapping], addr: u64) -> Option<PageSource> {
    let region = regions.iter().find(|r| r.contains(addr))?;
    let page = addr & !(region.page_size - 1);
    Some(PageSource {
        page,
        len: region.page_size,
        file_offset: region.offset + (page - region.base_host_virt_addr),
    })
}

/// Ranges the guest gave back; a fault in one is served zeros.
#[derive(Debug, Default, Clone)]
pub struct Removed {
    ranges: Vec<(u64, u64)>,
}

impl Removed {
    pub fn add(&mut self, start: u64, end: u64) {
        if start < end {
            self.ranges.push((start, end));
        }
    }

    pub fn contains(&self, page: u64) -> bool {
        self.ranges.iter().any(|&(s, e)| page >= s && page < e)
    }
}

pub const UFFD_EVENT_PAGEFAULT: u8 = 0x12;
pub const UFFD_EVENT_REMOVE: u8 = 0x15;
/// `sizeof(struct uffd_msg)`.
pub const UFFD_MSG_SIZE: usize = 32;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Event {
    PageFault { address: u64 },
    Remove { start: u64, end: u64 },
    Other(u8),
}

/// Decode a `struct uffd_msg` (linux/userfaultfd.h): `__u8 event`, padding to
/// 8 bytes, then a union whose `pagefault` is `{ __u64 flags; __u64
/// address; ... }` and whose `remove` is `{ __u64 start; __u64 end; }`.
pub fn parse_event(msg: &[u8; UFFD_MSG_SIZE]) -> Event {
    let word = |at: usize| {
        let mut b = [0u8; 8];
        b.copy_from_slice(&msg[at..at + 8]);
        u64::from_ne_bytes(b)
    };
    match msg[0] {
        UFFD_EVENT_PAGEFAULT => Event::PageFault { address: word(16) },
        UFFD_EVENT_REMOVE => Event::Remove {
            start: word(8),
            end: word(16),
        },
        other => Event::Other(other),
    }
}

/// `_IOWR(type, nr, size)` in the generic ioctl encoding x86_64 and aarch64
/// share.
pub const fn iowr(ty: u32, nr: u32, size: u32) -> u32 {
    (3 << 30) | (size << 16) | (ty << 8) | nr
}

/// `UFFDIO_COPY`: `struct uffdio_copy { dst, src, len, mode; __s64 copy }`.
pub const UFFDIO_COPY: u32 = iowr(0xAA, 0x03, 40);
/// `UFFDIO_ZEROPAGE`: `struct uffdio_zeropage { range { start, len }, mode;
/// __s64 zeropage }`.
pub const UFFDIO_ZEROPAGE: u32 = iowr(0xAA, 0x04, 32);

/// A page server for one restored machine.
pub struct PageServer {
    #[cfg(target_os = "linux")]
    inner: linux::Server,
}

impl PageServer {
    /// Listen on `socket` and serve `memory` to the Firecracker that
    /// connects.
    pub fn start(socket: &Path, memory: &Path) -> Result<Self> {
        #[cfg(target_os = "linux")]
        {
            Ok(Self {
                inner: linux::Server::start(socket, memory)?,
            })
        }
        #[cfg(not(target_os = "linux"))]
        {
            let _ = (socket, memory);
            Err(crate::VmmError::Unsupported(
                "userfaultfd is Linux only".into(),
            ))
        }
    }

    pub fn stop(self) {
        #[cfg(target_os = "linux")]
        self.inner.stop();
    }
}

#[cfg(target_os = "linux")]
mod linux {
    use std::fs::File;
    use std::io;
    use std::os::fd::{AsRawFd, FromRawFd, OwnedFd, RawFd};
    use std::os::unix::net::{UnixListener, UnixStream};
    use std::path::{Path, PathBuf};
    use std::sync::Arc;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::thread::JoinHandle;
    use std::time::Duration;

    use super::*;

    pub(super) struct Server {
        stop: Arc<AtomicBool>,
        thread: Option<JoinHandle<()>>,
        socket: PathBuf,
    }

    impl Server {
        pub(super) fn start(socket: &Path, memory: &Path) -> io::Result<Self> {
            let _ = std::fs::remove_file(socket);
            let listener = UnixListener::bind(socket)?;
            listener.set_nonblocking(true)?;
            let file = File::open(memory)?;
            let stop = Arc::new(AtomicBool::new(false));
            let flag = stop.clone();
            let thread = std::thread::Builder::new()
                .name("iwh-uffd".into())
                .spawn(move || {
                    if let Err(e) = serve(&listener, &file, &flag) {
                        eprintln!("iwh-uffd: {e}");
                    }
                })?;
            Ok(Self {
                stop,
                thread: Some(thread),
                socket: socket.to_path_buf(),
            })
        }

        pub(super) fn stop(mut self) {
            self.stop.store(true, Ordering::SeqCst);
            if let Some(t) = self.thread.take() {
                let _ = t.join();
            }
            let _ = std::fs::remove_file(&self.socket);
        }
    }

    fn serve(listener: &UnixListener, memory: &File, stop: &AtomicBool) -> io::Result<()> {
        let stream = loop {
            match listener.accept() {
                Ok((s, _)) => break s,
                Err(e) if e.kind() == io::ErrorKind::WouldBlock => {
                    if stop.load(Ordering::SeqCst) {
                        return Ok(());
                    }
                    std::thread::sleep(Duration::from_millis(2));
                }
                Err(e) => return Err(e),
            }
        };
        stream.set_nonblocking(false)?;
        let (body, uffd) = receive(&stream)?;
        let regions =
            parse_handshake(&body).map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
        let len = memory.metadata()?.len() as usize;
        let map = Mapping::new(memory, len)?;
        let mut removed = Removed::default();
        let mut pending: Vec<u64> = Vec::new();
        let mut msg = [0u8; UFFD_MSG_SIZE];
        while !stop.load(Ordering::SeqCst) {
            let mut poll = libc::pollfd {
                fd: uffd.as_raw_fd(),
                events: libc::POLLIN,
                revents: 0,
            };
            // SAFETY: one valid pollfd for the length given.
            let ready = unsafe { libc::poll(&mut poll, 1, 100) };
            if ready < 0 {
                let e = io::Error::last_os_error();
                if e.kind() == io::ErrorKind::Interrupted {
                    continue;
                }
                return Err(e);
            }
            if ready == 0 {
                continue;
            }
            if poll.revents & (libc::POLLHUP | libc::POLLERR) != 0 {
                // Firecracker went away.
                return Ok(());
            }
            // SAFETY: reading at most the buffer's length into it.
            let n = unsafe { libc::read(uffd.as_raw_fd(), msg.as_mut_ptr().cast(), msg.len()) };
            if n < 0 {
                let e = io::Error::last_os_error();
                if matches!(
                    e.kind(),
                    io::ErrorKind::WouldBlock | io::ErrorKind::Interrupted
                ) {
                    continue;
                }
                return Err(e);
            }
            if n as usize != UFFD_MSG_SIZE {
                continue;
            }
            match parse_event(&msg) {
                Event::PageFault { address } => pending.push(address),
                Event::Remove { start, end } => removed.add(start, end),
                Event::Other(_) => {}
            }
            // Faults that hit EAGAIN wait until the queued remove is read.
            pending.retain(|&address| !fill(uffd.as_raw_fd(), &regions, &removed, &map, address));
        }
        Ok(())
    }

    /// Fill one fault. False when it must be retried.
    fn fill(
        uffd: RawFd,
        regions: &[GuestRegionMapping],
        removed: &Removed,
        map: &Mapping,
        address: u64,
    ) -> bool {
        let Some(page) = locate(regions, address) else {
            // Not guest memory: nothing we can do but let it be.
            return true;
        };
        let result = if removed.contains(page.page) {
            let mut zero = [0u64; 4];
            zero[0] = page.page;
            zero[1] = page.len;
            // SAFETY: a uffdio_zeropage-sized buffer for the ioctl to read and write.
            unsafe { libc::ioctl(uffd, UFFDIO_ZEROPAGE as _, zero.as_mut_ptr()) }
        } else {
            let end = page.file_offset + page.len;
            if end as usize > map.len {
                return true;
            }
            let mut copy = [0u64; 5];
            copy[0] = page.page;
            copy[1] = map.ptr as u64 + page.file_offset;
            copy[2] = page.len;
            // SAFETY: a uffdio_copy-sized buffer; `src` lies inside the mapping.
            unsafe { libc::ioctl(uffd, UFFDIO_COPY as _, copy.as_mut_ptr()) }
        };
        if result == 0 {
            return true;
        }
        match io::Error::last_os_error().raw_os_error() {
            Some(libc::EEXIST) => true,
            Some(libc::EAGAIN) => false,
            _ => true,
        }
    }

    struct Mapping {
        ptr: *mut libc::c_void,
        len: usize,
    }

    impl Mapping {
        fn new(file: &File, len: usize) -> io::Result<Self> {
            // SAFETY: a private read-only mapping of a file we keep open.
            let ptr = unsafe {
                libc::mmap(
                    std::ptr::null_mut(),
                    len,
                    libc::PROT_READ,
                    libc::MAP_PRIVATE,
                    file.as_raw_fd(),
                    0,
                )
            };
            if ptr == libc::MAP_FAILED {
                return Err(io::Error::last_os_error());
            }
            Ok(Self { ptr, len })
        }
    }

    impl Drop for Mapping {
        fn drop(&mut self) {
            // SAFETY: unmapping exactly what `new` mapped.
            unsafe {
                libc::munmap(self.ptr, self.len);
            }
        }
    }

    /// One message with up to two descriptors attached.
    fn receive(stream: &UnixStream) -> io::Result<(Vec<u8>, OwnedFd)> {
        let mut body = vec![0u8; 64 * 1024];
        let mut iov = libc::iovec {
            iov_base: body.as_mut_ptr().cast(),
            iov_len: body.len(),
        };
        // Room for two ints, aligned as cmsg wants.
        let mut control = [0u64; 8];
        // SAFETY: zeroed msghdr is valid; every pointer set below outlives the call.
        let mut msg: libc::msghdr = unsafe { std::mem::zeroed() };
        msg.msg_iov = &mut iov;
        msg.msg_iovlen = 1;
        msg.msg_control = control.as_mut_ptr().cast();
        msg.msg_controllen = std::mem::size_of_val(&control) as _;
        // SAFETY: msg points at live buffers.
        let n = unsafe { libc::recvmsg(stream.as_raw_fd(), &mut msg, libc::MSG_CMSG_CLOEXEC) };
        if n < 0 {
            return Err(io::Error::last_os_error());
        }
        body.truncate(n as usize);
        let mut fds = Vec::new();
        // SAFETY: walking the control buffer recvmsg filled, with libc's macros.
        unsafe {
            let mut cmsg = libc::CMSG_FIRSTHDR(&msg);
            while !cmsg.is_null() {
                if (*cmsg).cmsg_level == libc::SOL_SOCKET && (*cmsg).cmsg_type == libc::SCM_RIGHTS {
                    let data = libc::CMSG_DATA(cmsg).cast::<RawFd>();
                    let count = ((*cmsg).cmsg_len as usize - libc::CMSG_LEN(0) as usize)
                        / std::mem::size_of::<RawFd>();
                    for i in 0..count {
                        fds.push(OwnedFd::from_raw_fd(std::ptr::read_unaligned(data.add(i))));
                    }
                }
                cmsg = libc::CMSG_NXTHDR(&msg, cmsg);
            }
        }
        // The userfaultfd is the first descriptor; a memfd, if any, follows.
        let mut fds = fds.into_iter();
        let uffd = fds
            .next()
            .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "no userfaultfd attached"))?;
        Ok((body, uffd))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const REGIONS: &str = r#"[
        {"base_host_virt_addr": 139637976727552, "size": 2147483648, "offset": 0, "page_size": 4096},
        {"base_host_virt_addr": 140187732541440, "size": 1073741824, "offset": 2147483648, "page_size": 4096}
    ]"#;

    #[test]
    fn faults_map_to_file_offsets_per_region() {
        let regions = parse_handshake(REGIONS.as_bytes()).unwrap();
        let first = locate(&regions, 0x7f00_0000_0000 + 4096 * 3 + 17).unwrap();
        assert_eq!(
            first,
            PageSource {
                page: 0x7f00_0000_0000 + 4096 * 3,
                len: 4096,
                file_offset: 4096 * 3
            }
        );
        let second = locate(&regions, 0x7f80_0000_0000 + 5000).unwrap();
        assert_eq!(second.file_offset, 2_147_483_648 + 4096);
        assert!(locate(&regions, 1).is_none());
        assert!(locate(&regions, 0x7f00_0000_0000 + 2_147_483_648).is_none());
    }

    #[test]
    fn handshake_rejects_unaligned_regions() {
        let bad =
            r#"[{"base_host_virt_addr": 4097, "size": 4096, "offset": 0, "page_size": 4096}]"#;
        assert!(parse_handshake(bad.as_bytes()).is_err());
        let bad = r#"[{"base_host_virt_addr": 0, "size": 4096, "offset": 0, "page_size": 3000}]"#;
        assert!(parse_handshake(bad.as_bytes()).is_err());
    }

    #[test]
    fn removed_pages_are_tracked() {
        let mut removed = Removed::default();
        removed.add(8192, 16384);
        removed.add(5, 5);
        assert!(removed.contains(8192));
        assert!(removed.contains(12288));
        assert!(!removed.contains(16384));
        assert!(!removed.contains(4096));
    }

    #[test]
    fn events_decode_from_uffd_msg() {
        let mut msg = [0u8; UFFD_MSG_SIZE];
        msg[0] = UFFD_EVENT_PAGEFAULT;
        msg[16..24].copy_from_slice(&0xdead_b000u64.to_ne_bytes());
        assert_eq!(
            parse_event(&msg),
            Event::PageFault {
                address: 0xdead_b000
            }
        );
        msg[0] = UFFD_EVENT_REMOVE;
        msg[8..16].copy_from_slice(&4096u64.to_ne_bytes());
        msg[16..24].copy_from_slice(&8192u64.to_ne_bytes());
        assert_eq!(
            parse_event(&msg),
            Event::Remove {
                start: 4096,
                end: 8192
            }
        );
        msg[0] = 0x13;
        assert_eq!(parse_event(&msg), Event::Other(0x13));
    }

    #[test]
    fn ioctl_numbers_match_linux() {
        // From linux/userfaultfd.h on x86_64 and aarch64.
        assert_eq!(UFFDIO_COPY, 0xC028_AA03);
        assert_eq!(UFFDIO_ZEROPAGE, 0xC020_AA04);
    }
}

//! What the guest agent does as PID 1.
//!
//! The guest image contract (README.md, "Guest image"): the kernel boots a
//! read-only root (`/dev/vda`, our base image, holding this agent as
//! `/sbin/iwh-guest` and `init=` pointing at it); the release's image is
//! `/dev/vdb`, mounted read-only at `/app`; `/tmp` and `/run` are memory;
//! `/etc/resolv.conf` is a link to `/run/iwh/resolv.conf`.

use crate::platform::BootConfig;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Mount {
    pub source: String,
    pub target: String,
    pub fstype: String,
    pub read_only: bool,
    pub data: String,
}

pub fn mounts(boot: &BootConfig) -> Vec<Mount> {
    let m = |source: &str, target: &str, fstype: &str, read_only: bool, data: &str| Mount {
        source: source.into(),
        target: target.into(),
        fstype: fstype.into(),
        read_only,
        data: data.into(),
    };
    vec![
        m("proc", "/proc", "proc", false, ""),
        m("sysfs", "/sys", "sysfs", false, ""),
        m("devtmpfs", "/dev", "devtmpfs", false, ""),
        m("tmpfs", "/tmp", "tmpfs", false, "mode=1777"),
        m("tmpfs", "/run", "tmpfs", false, "mode=0755"),
        m(
            &boot.app_device,
            crate::app::APP_DIR,
            &boot.app_fs,
            true,
            "",
        ),
    ]
}

/// Mount everything, bring the network up and start reaping orphans. Errors
/// on mounts that already exist (`EBUSY`: a kernel that mounted `/dev`
/// itself) are ignored.
#[cfg(target_os = "linux")]
pub fn run(
    boot: &BootConfig,
    app_pid: std::sync::Arc<std::sync::atomic::AtomicU32>,
) -> Vec<String> {
    use std::ffi::CString;

    let mut problems = Vec::new();
    for mount in mounts(boot) {
        let _ = std::fs::create_dir_all(&mount.target);
        let (Ok(source), Ok(target), Ok(fstype), Ok(data)) = (
            CString::new(mount.source.clone()),
            CString::new(mount.target.clone()),
            CString::new(mount.fstype.clone()),
            CString::new(mount.data.clone()),
        ) else {
            continue;
        };
        let flags = if mount.read_only { libc::MS_RDONLY } else { 0 } | libc::MS_NOSUID;
        // SAFETY: NUL-terminated strings that outlive the call.
        let rc = unsafe {
            libc::mount(
                source.as_ptr(),
                target.as_ptr(),
                fstype.as_ptr(),
                flags,
                data.as_ptr().cast(),
            )
        };
        if rc != 0 {
            let e = std::io::Error::last_os_error();
            if e.raw_os_error() != Some(libc::EBUSY) {
                problems.push(format!("mounting {}: {e}", mount.target));
            }
        }
    }
    if let Some(net) = &boot.net {
        for command in crate::platform::network_commands(net, None) {
            if let Err(e) = crate::platform::run(&command) {
                problems.push(e);
            }
        }
        let _ = std::fs::create_dir_all("/run/iwh");
        if let Err(e) = std::fs::write("/run/iwh/resolv.conf", crate::platform::resolv_conf(net)) {
            problems.push(format!("writing resolv.conf: {e}"));
        }
    }
    std::thread::spawn(move || reap(&app_pid));
    problems
}

/// Mount `/proc` alone, so PID 1 can read its command line before the rest.
#[cfg(target_os = "linux")]
pub fn mount_proc() {
    let _ = std::fs::create_dir_all("/proc");
    // SAFETY: static NUL-terminated strings.
    unsafe {
        libc::mount(
            c"proc".as_ptr(),
            c"/proc".as_ptr(),
            c"proc".as_ptr(),
            libc::MS_NOSUID,
            std::ptr::null(),
        );
    }
}

/// PID 1 inherits every orphan. Reap them all except the app, whose exit
/// the agent waits for itself: peek with `WNOWAIT` and leave the app's.
#[cfg(target_os = "linux")]
fn reap(app_pid: &std::sync::atomic::AtomicU32) {
    use std::sync::atomic::Ordering;
    loop {
        // SAFETY: zeroed siginfo is valid for waitid to fill.
        let mut info: libc::siginfo_t = unsafe { std::mem::zeroed() };
        // SAFETY: valid out-pointer.
        let rc = unsafe { libc::waitid(libc::P_ALL, 0, &mut info, libc::WEXITED | libc::WNOWAIT) };
        if rc != 0 {
            // No children at all: wait for some.
            std::thread::sleep(std::time::Duration::from_millis(200));
            continue;
        }
        // SAFETY: waitid filled a SIGCHLD siginfo.
        let pid = unsafe { info.si_pid() };
        if pid > 0 && pid as u32 == app_pid.load(Ordering::SeqCst) {
            std::thread::sleep(std::time::Duration::from_millis(50));
            continue;
        }
        let mut status = 0;
        // SAFETY: reaping a child we were just told has exited.
        unsafe { libc::waitpid(pid, &mut status, libc::WNOHANG) };
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::platform::parse_cmdline;

    #[test]
    fn the_app_image_is_mounted_read_only_at_app() {
        let all = mounts(&parse_cmdline("iwh.app=/dev/vdc:ext4"));
        let app = all.iter().find(|m| m.target == "/app").unwrap();
        assert_eq!(
            (app.source.as_str(), app.fstype.as_str(), app.read_only),
            ("/dev/vdc", "ext4", true)
        );
        assert!(
            all.iter()
                .any(|m| m.target == "/run" && m.fstype == "tmpfs")
        );
    }
}

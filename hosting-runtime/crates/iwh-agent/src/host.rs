//! What the agent does to the host itself: clean up after a previous run,
//! sweep unused images, and install the egress rules.

use std::collections::BTreeSet;
use std::net::IpAddr;
use std::path::Path;

use crate::network::{self, Runner};

/// Named network namespaces live here (iproute2).
const NETNS_DIR: &str = "/run/netns";

/// Machines do not survive an agent restart (a VMM is a child of the agent
/// that started it, and its API socket and guest link are gone with it):
/// remove every machine directory, namespace and cgroup a previous run
/// left. Returns what could not be removed.
pub fn reap_machines(
    data_dir: &Path,
    cgroup_root: Option<&Path>,
    runner: &dyn Runner,
) -> Vec<String> {
    let mut problems = Vec::new();
    let machines = data_dir.join("machines");
    if let Ok(entries) = std::fs::read_dir(&machines) {
        for entry in entries.flatten() {
            if let Err(e) = std::fs::remove_dir_all(entry.path()) {
                problems.push(format!("{}: {e}", entry.path().display()));
            }
        }
    }
    if let Ok(entries) = std::fs::read_dir(NETNS_DIR) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with("iwh-") {
                for argv in network::destroy_commands(&name) {
                    if let Err(e) = runner.run(&argv, None) {
                        problems.push(e);
                    }
                }
            }
        }
    }
    if let Some(root) = cgroup_root
        && let Ok(entries) = std::fs::read_dir(root)
    {
        for entry in entries.flatten() {
            if entry.path().is_dir() {
                crate::fleet::remove_cgroup(&entry.path());
            }
        }
    }
    problems
}

/// Remove images no live release uses and nobody has touched for a day.
pub fn sweep_images(data_dir: &Path, referenced: &BTreeSet<String>, now_ms: u64) -> Vec<String> {
    let dir = crate::image::images_dir(data_dir);
    let Ok(entries) = std::fs::read_dir(&dir) else {
        return Vec::new();
    };
    let mut present = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let Some(digest) = name.strip_suffix(".img") else {
            continue;
        };
        if !crate::image::valid_sha256(digest) {
            continue;
        }
        let modified = entry
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map_or(0, |d| d.as_millis() as u64);
        present.push((digest.to_owned(), modified));
    }
    let mut removed = Vec::new();
    for digest in crate::reaper::unused_images(referenced, &present, now_ms) {
        if std::fs::remove_file(crate::image::image_path(data_dir, digest)).is_ok() {
            removed.push(digest.to_owned());
        }
    }
    removed
}

/// Every address assigned to one of this host's interfaces: machines may
/// never reach the host itself, whichever address they try.
pub fn host_addresses() -> BTreeSet<IpAddr> {
    let mut out = BTreeSet::new();
    let mut head: *mut libc::ifaddrs = std::ptr::null_mut();
    // SAFETY: getifaddrs fills `head` with a list we free below.
    if unsafe { libc::getifaddrs(&mut head) } != 0 {
        return out;
    }
    let mut cursor = head;
    while !cursor.is_null() {
        // SAFETY: `cursor` is a node of the list getifaddrs returned.
        let node = unsafe { &*cursor };
        if !node.ifa_addr.is_null() {
            // SAFETY: `ifa_addr` points at a sockaddr of the family it names.
            let family = i32::from(unsafe { (*node.ifa_addr).sa_family });
            if family == libc::AF_INET {
                // SAFETY: the family says this is a sockaddr_in.
                let sin = unsafe { &*(node.ifa_addr as *const libc::sockaddr_in) };
                out.insert(IpAddr::from(
                    u32::from_be(sin.sin_addr.s_addr).to_be_bytes(),
                ));
            } else if family == libc::AF_INET6 {
                // SAFETY: the family says this is a sockaddr_in6.
                let sin6 = unsafe { &*(node.ifa_addr as *const libc::sockaddr_in6) };
                out.insert(IpAddr::from(sin6.sin6_addr.s6_addr));
            }
        }
        cursor = node.ifa_next;
    }
    // SAFETY: `head` came from getifaddrs and is freed once.
    unsafe { libc::freeifaddrs(head) };
    out
}

/// Make `root` ready to hold instances' cgroups with the CPU and memory
/// controllers. cgroup v2 lets a cgroup enable controllers for its children
/// only while it has no processes of its own, so when `root` is inside the
/// agent's own cgroup (the unit's, delegated with `Delegate=yes`), the
/// agent first moves itself into a leaf, `agent/`, beside `root`.
pub fn prepare_cgroups(root: &Path) -> Result<(), String> {
    const CONTROLLERS: &str = "+cpu +memory";
    let fail = |what: &Path, e: std::io::Error| format!("{}: {e}", what.display());
    let own = std::fs::read_to_string("/proc/self/cgroup")
        .map_err(|e| format!("/proc/self/cgroup: {e}"))?;
    if let Some(own_dir) = own_cgroup_dir(&own)
        && root.starts_with(&own_dir)
        && root != own_dir
    {
        let leaf = own_dir.join("agent");
        std::fs::create_dir_all(&leaf).map_err(|e| fail(&leaf, e))?;
        let procs = leaf.join("cgroup.procs");
        std::fs::write(&procs, std::process::id().to_string()).map_err(|e| fail(&procs, e))?;
        let control = own_dir.join("cgroup.subtree_control");
        std::fs::write(&control, CONTROLLERS).map_err(|e| fail(&control, e))?;
    }
    std::fs::create_dir_all(root).map_err(|e| fail(root, e))?;
    let control = root.join("cgroup.subtree_control");
    std::fs::write(&control, CONTROLLERS).map_err(|e| fail(&control, e))
}

/// The cgroup v2 directory of `/proc/self/cgroup`'s unified line (`0::/x`).
pub fn own_cgroup_dir(proc_self_cgroup: &str) -> Option<std::path::PathBuf> {
    let path = proc_self_cgroup
        .lines()
        .find_map(|l| l.strip_prefix("0::"))?;
    Some(Path::new("/sys/fs/cgroup").join(path.trim().trim_start_matches('/')))
}

/// Install (replace) the `inet iwh` table.
pub fn apply_egress(runner: &dyn Runner, blocked_ports: &[u16]) -> Result<(), String> {
    let script = crate::egress::ruleset(&host_addresses(), blocked_ports, network::MACHINE_NET);
    runner.run(
        &["nft".to_owned(), "-f".to_owned(), "-".to_owned()],
        Some(&script),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_unified_cgroup() {
        assert_eq!(
            own_cgroup_dir("0::/system.slice/iwh-agent.service\n").unwrap(),
            Path::new("/sys/fs/cgroup/system.slice/iwh-agent.service")
        );
        assert!(own_cgroup_dir("1:name=systemd:/x\n").is_none());
    }

    #[test]
    fn this_host_has_a_loopback_address() {
        assert!(host_addresses().iter().any(IpAddr::is_loopback));
    }

    #[test]
    fn only_old_unreferenced_images_are_swept() {
        let dir = iwh_vmm::fake::temp_dir("sweep");
        let images = crate::image::images_dir(&dir);
        std::fs::create_dir_all(&images).unwrap();
        let (used, unused) = ("a".repeat(64), "b".repeat(64));
        for digest in [&used, &unused] {
            std::fs::write(crate::image::image_path(&dir, digest), b"x").unwrap();
        }
        std::fs::write(images.join("notes.txt"), b"x").unwrap();
        let referenced: BTreeSet<String> = [used.clone()].into();
        let now = crate::time::now_ms();
        assert!(
            sweep_images(&dir, &referenced, now).is_empty(),
            "too recent"
        );
        let later = now + crate::reaper::KEEP_IMAGE_MS + 60_000;
        assert_eq!(sweep_images(&dir, &referenced, later), [unused]);
        assert!(crate::image::image_path(&dir, &used).exists());
        assert!(images.join("notes.txt").exists());
        let _ = std::fs::remove_dir_all(&dir);
    }
}

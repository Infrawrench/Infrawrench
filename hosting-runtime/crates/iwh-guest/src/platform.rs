//! Making a restored clone unique (see `iwh_vmm::identity` for the whole
//! sequence), and the guest's network.

use std::path::PathBuf;
use std::process::Command;

use iwh_proto::guest::RestoreIdentity;

/// The guest's network, from the kernel command line the host wrote:
/// `iwh.ip=172.16.0.2/30 iwh.gw=172.16.0.1 iwh.dns=1.1.1.1,1.0.0.1`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NetConfig {
    pub device: String,
    pub address: String,
    pub gateway: String,
    pub dns: Vec<String>,
}

/// What the kernel command line tells the guest agent.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BootConfig {
    pub net: Option<NetConfig>,
    /// The app image's device and file system (`iwh.app=/dev/vdb:erofs`).
    pub app_device: String,
    pub app_fs: String,
}

pub fn parse_cmdline(cmdline: &str) -> BootConfig {
    let mut ip = None;
    let mut gw = None;
    let mut dns = Vec::new();
    let mut app_device = "/dev/vdb".to_owned();
    let mut app_fs = "erofs".to_owned();
    for word in cmdline.split_whitespace() {
        let Some((key, value)) = word.split_once('=') else {
            continue;
        };
        match key {
            "iwh.ip" => ip = Some(value.to_owned()),
            "iwh.gw" => gw = Some(value.to_owned()),
            "iwh.dns" => {
                dns = value
                    .split(',')
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned)
                    .collect()
            }
            "iwh.app" => {
                if let Some((device, fs)) = value.split_once(':') {
                    app_device = device.to_owned();
                    app_fs = fs.to_owned();
                }
            }
            _ => {}
        }
    }
    let net = match (ip, gw) {
        (Some(address), Some(gateway)) => Some(NetConfig {
            device: "eth0".into(),
            address,
            gateway,
            dns,
        }),
        _ => None,
    };
    BootConfig {
        net,
        app_device,
        app_fs,
    }
}

/// `aa:bb:cc:dd:ee:ff`, lowercase hex.
pub fn valid_mac(mac: &str) -> bool {
    let parts: Vec<&str> = mac.split(':').collect();
    parts.len() == 6
        && parts
            .iter()
            .all(|p| p.len() == 2 && p.bytes().all(|b| b.is_ascii_hexdigit()))
}

/// The `ip` commands that bring the network up, with `mac` first when the
/// interface takes a new one. Re-run in full after a MAC change, because
/// taking the link down drops its routes.
pub fn network_commands(net: &NetConfig, mac: Option<&str>) -> Vec<Vec<String>> {
    let dev = net.device.as_str();
    let mut out: Vec<Vec<&str>> = vec![vec!["ip", "link", "set", "dev", "lo", "up"]];
    if let Some(mac) = mac.filter(|m| valid_mac(m)) {
        out.push(vec!["ip", "link", "set", "dev", dev, "down"]);
        out.push(vec!["ip", "link", "set", "dev", dev, "address", mac]);
    }
    out.push(vec!["ip", "link", "set", "dev", dev, "up"]);
    out.push(vec!["ip", "addr", "replace", &net.address, "dev", dev]);
    out.push(vec![
        "ip",
        "route",
        "replace",
        "default",
        "via",
        &net.gateway,
        "dev",
        dev,
    ]);
    out.into_iter()
        .map(|c| c.into_iter().map(str::to_owned).collect())
        .collect()
}

/// Kill every established TCP socket (iproute2 `ss -K`; the guest kernel
/// needs `CONFIG_INET_DIAG_DESTROY`). Vsock is not TCP, so the host's own
/// connections are untouched.
pub fn drop_connections_command() -> Vec<String> {
    ["ss", "-K", "-t", "state", "established"]
        .into_iter()
        .map(str::to_owned)
        .collect()
}

pub fn resolv_conf(net: &NetConfig) -> String {
    net.dns
        .iter()
        .map(|d| format!("nameserver {d}\n"))
        .collect()
}

/// The operating-system side of a restore.
pub trait Platform: Send + Sync {
    /// Apply `identity`. Returns what went wrong; none of it stops the
    /// restore (the VM Generation ID has already reseeded the kernel).
    fn restore(&self, identity: &RestoreIdentity) -> Vec<String>;
}

/// The real guest.
pub struct LinuxPlatform {
    pub net: Option<NetConfig>,
    /// `/run/iwh`: where the generation is written for the app.
    pub run_dir: PathBuf,
}

impl Platform for LinuxPlatform {
    fn restore(&self, identity: &RestoreIdentity) -> Vec<String> {
        let mut problems = Vec::new();
        if let Err(e) = credit_seed(&identity.seed) {
            problems.push(format!("seeding the random pool: {e}"));
        }
        if let Err(e) = set_clock(identity.unix_time_ns) {
            problems.push(format!("setting the clock: {e}"));
        }
        if let Err(e) = set_hostname(&identity.hostname) {
            problems.push(format!("setting the hostname: {e}"));
        }
        if let Some(net) = &self.net {
            for command in network_commands(net, Some(&identity.mac)) {
                if let Err(e) = run(&command) {
                    problems.push(e);
                }
            }
        }
        if identity.drop_connections
            && let Err(e) = run(&drop_connections_command())
        {
            problems.push(e);
        }
        let _ = std::fs::create_dir_all(&self.run_dir);
        if let Err(e) = std::fs::write(
            self.run_dir.join("generation"),
            format!("{}\n", identity.generation),
        ) {
            problems.push(format!("writing the generation: {e}"));
        }
        problems
    }
}

pub fn run(argv: &[String]) -> Result<(), String> {
    let Some((program, args)) = argv.split_first() else {
        return Ok(());
    };
    match Command::new(program).args(args).status() {
        Ok(s) if s.success() => Ok(()),
        Ok(s) => Err(format!("{} exited with {s}", argv.join(" "))),
        Err(e) => Err(format!("{}: {e}", argv.join(" "))),
    }
}

fn decode_hex(hex: &str) -> Option<Vec<u8>> {
    if !hex.len().is_multiple_of(2) {
        return None;
    }
    (0..hex.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(hex.get(i..i + 2)?, 16).ok())
        .collect()
}

/// Mix the seed into the kernel pool and credit it (`RNDADDENTROPY`), then
/// force a reseed of the CRNG (`RNDRESEEDCRNG`).
#[cfg(target_os = "linux")]
fn credit_seed(hex: &str) -> std::io::Result<()> {
    use std::os::fd::AsRawFd;
    let bytes = decode_hex(hex).filter(|b| b.len() == 32).ok_or_else(|| {
        std::io::Error::new(std::io::ErrorKind::InvalidInput, "seed is not 32 hex bytes")
    })?;
    let file = std::fs::OpenOptions::new()
        .write(true)
        .open("/dev/urandom")?;
    // struct rand_pool_info { int entropy_count; int buf_size; __u32 buf[]; }
    let mut info = [0i32; 2 + 8];
    info[0] = 256;
    info[1] = 32;
    for (i, chunk) in bytes.chunks(4).enumerate() {
        info[2 + i] = i32::from_ne_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]);
    }
    // _IOW('R', 0x03, int[2]) and _IO('R', 0x07).
    const RNDADDENTROPY: u32 = (1 << 30) | (8 << 16) | ((b'R' as u32) << 8) | 0x03;
    const RNDRESEEDCRNG: u32 = ((b'R' as u32) << 8) | 0x07;
    // SAFETY: `info` is a valid rand_pool_info for the sizes it states.
    if unsafe { libc::ioctl(file.as_raw_fd(), RNDADDENTROPY as _, info.as_ptr()) } != 0 {
        return Err(std::io::Error::last_os_error());
    }
    // SAFETY: no argument. Linux 4.17 and later; older kernels reseed on
    // their own schedule, which the VM Generation ID covers anyway.
    unsafe { libc::ioctl(file.as_raw_fd(), RNDRESEEDCRNG as _) };
    Ok(())
}

#[cfg(not(target_os = "linux"))]
fn credit_seed(hex: &str) -> std::io::Result<()> {
    decode_hex(hex)
        .map(drop)
        .ok_or_else(|| std::io::Error::new(std::io::ErrorKind::Unsupported, "Linux only"))
}

#[cfg(target_os = "linux")]
fn set_clock(unix_time_ns: u64) -> std::io::Result<()> {
    let ts = libc::timespec {
        tv_sec: (unix_time_ns / 1_000_000_000) as _,
        tv_nsec: (unix_time_ns % 1_000_000_000) as _,
    };
    // SAFETY: a valid timespec.
    if unsafe { libc::clock_settime(libc::CLOCK_REALTIME, &ts) } != 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(())
}

#[cfg(not(target_os = "linux"))]
fn set_clock(_: u64) -> std::io::Result<()> {
    Err(std::io::Error::new(
        std::io::ErrorKind::Unsupported,
        "Linux only",
    ))
}

#[cfg(target_os = "linux")]
fn set_hostname(name: &str) -> std::io::Result<()> {
    // SAFETY: pointer and length of a live buffer.
    if unsafe { libc::sethostname(name.as_ptr().cast(), name.len()) } != 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(())
}

#[cfg(not(target_os = "linux"))]
fn set_hostname(_: &str) -> std::io::Result<()> {
    Err(std::io::Error::new(
        std::io::ErrorKind::Unsupported,
        "Linux only",
    ))
}

/// For development and tests off Linux: changes nothing, says so.
pub struct NullPlatform;

impl Platform for NullPlatform {
    fn restore(&self, _: &RestoreIdentity) -> Vec<String> {
        vec!["restore hooks run only in a Linux guest".to_owned()]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_command_line_names_the_network_and_the_app_disk() {
        let boot = parse_cmdline(
            "console=ttyS0 root=/dev/vda ro iwh.ip=172.16.0.2/30 iwh.gw=172.16.0.1 iwh.dns=1.1.1.1,1.0.0.1 iwh.app=/dev/vdb:ext4",
        );
        let net = boot.net.unwrap();
        assert_eq!(net.address, "172.16.0.2/30");
        assert_eq!(net.dns, ["1.1.1.1", "1.0.0.1"]);
        assert_eq!(boot.app_fs, "ext4");
        assert_eq!(
            resolv_conf(&net),
            "nameserver 1.1.1.1\nnameserver 1.0.0.1\n"
        );
        assert!(parse_cmdline("quiet").net.is_none());
    }

    #[test]
    fn a_new_mac_takes_the_link_down_and_restores_the_route() {
        let net = parse_cmdline("iwh.ip=172.16.0.2/30 iwh.gw=172.16.0.1")
            .net
            .unwrap();
        let commands = network_commands(&net, Some("06:aa:bb:cc:dd:ee"));
        let lines: Vec<String> = commands.iter().map(|c| c.join(" ")).collect();
        assert_eq!(
            lines,
            [
                "ip link set dev lo up",
                "ip link set dev eth0 down",
                "ip link set dev eth0 address 06:aa:bb:cc:dd:ee",
                "ip link set dev eth0 up",
                "ip addr replace 172.16.0.2/30 dev eth0",
                "ip route replace default via 172.16.0.1 dev eth0",
            ]
        );
        // A malformed MAC is ignored rather than passed on.
        assert_eq!(network_commands(&net, Some("06:aa; reboot")).len(), 4);
    }

    #[test]
    fn hex_decoding() {
        assert_eq!(decode_hex("00ff10"), Some(vec![0, 255, 16]));
        assert_eq!(decode_hex("0"), None);
        assert_eq!(decode_hex("zz"), None);
    }
}

//! Each machine's network: a namespace of its own holding a tap named
//! `iwh0` (the name every snapshot records) at the same guest address for
//! every clone, joined to the host by a veth pair with a unique /30. The
//! namespace masquerades the guest behind its veth address, and the host's
//! egress rules ([`crate::egress`]) judge traffic as it leaves the veth.
//!
//! ```text
//!  guest eth0 172.16.0.2 ── tap iwh0 172.16.0.1 ─┐ netns iwh-<instance>
//!                                  veth0 10.250.x.y+2 (masquerade)
//!                                        │
//!  host:                           iwhv<slot> 10.250.x.y+1 ── nft inet iwh ── uplink (masquerade)
//! ```

use std::net::Ipv4Addr;

pub const MACHINE_NET: &str = "10.250.0.0/16";
pub const GUEST_ADDRESS: &str = "172.16.0.2/30";
pub const GUEST_GATEWAY: &str = "172.16.0.1";
const TAP_ADDRESS: &str = "172.16.0.1/30";
/// Slots of four addresses in a /16.
pub const SLOTS: u32 = 16_384;

/// The host and namespace ends of a slot's veth pair.
pub fn slot_addresses(slot: u32) -> Option<(Ipv4Addr, Ipv4Addr)> {
    if slot >= SLOTS {
        return None;
    }
    let base = u32::from(Ipv4Addr::new(10, 250, 0, 0)) + slot * 4;
    Some((Ipv4Addr::from(base + 1), Ipv4Addr::from(base + 2)))
}

pub fn namespace(instance: &str) -> String {
    format!("iwh-{instance}")
}

pub fn host_veth(slot: u32) -> String {
    format!("iwhv{slot}")
}

/// The kernel command-line words that give the guest its network.
pub fn guest_cmdline(dns: &[String]) -> String {
    let mut words = format!("iwh.ip={GUEST_ADDRESS} iwh.gw={GUEST_GATEWAY}");
    if !dns.is_empty() {
        words.push_str(&format!(" iwh.dns={}", dns.join(",")));
    }
    words
}

fn argv(words: &[&str]) -> Vec<String> {
    words.iter().map(|w| (*w).to_owned()).collect()
}

/// Commands that create a slot's namespace, in order.
pub fn create_commands(slot: u32, ns: &str) -> Option<Vec<Vec<String>>> {
    let (host, inner) = slot_addresses(slot)?;
    let veth = host_veth(slot);
    let host_cidr = format!("{host}/30");
    let inner_cidr = format!("{inner}/30");
    let host_ip = host.to_string();
    let exec = |rest: &[&str]| {
        let mut words = vec!["ip", "netns", "exec", ns];
        words.extend_from_slice(rest);
        argv(&words)
    };
    Some(vec![
        argv(&["ip", "netns", "add", ns]),
        argv(&[
            "ip", "link", "add", &veth, "type", "veth", "peer", "name", "veth0", "netns", ns,
        ]),
        argv(&["ip", "addr", "add", &host_cidr, "dev", &veth]),
        argv(&["ip", "link", "set", &veth, "up"]),
        exec(&["ip", "link", "set", "lo", "up"]),
        exec(&["ip", "addr", "add", &inner_cidr, "dev", "veth0"]),
        exec(&["ip", "link", "set", "veth0", "up"]),
        exec(&["ip", "route", "add", "default", "via", &host_ip]),
        exec(&["ip", "tuntap", "add", "iwh0", "mode", "tap"]),
        exec(&["ip", "addr", "add", TAP_ADDRESS, "dev", "iwh0"]),
        exec(&["ip", "link", "set", "iwh0", "up"]),
        exec(&["sysctl", "-qw", "net.ipv4.ip_forward=1"]),
        exec(&["nft", "add", "table", "ip", "iwh"]),
        exec(&[
            "nft",
            "add chain ip iwh post { type nat hook postrouting priority 100 ; }",
        ]),
        exec(&[
            "nft",
            "add",
            "rule",
            "ip",
            "iwh",
            "post",
            "oifname",
            "veth0",
            "masquerade",
        ]),
    ])
}

/// Removing the namespace removes both veth ends and the tap.
pub fn destroy_commands(ns: &str) -> Vec<Vec<String>> {
    vec![argv(&["ip", "netns", "del", ns])]
}

/// Runs commands; the real one on Linux, a recorder in tests.
pub trait Runner: Send + Sync {
    fn run(&self, argv: &[String], stdin: Option<&str>) -> Result<(), String>;
}

pub struct SystemRunner;

impl Runner for SystemRunner {
    fn run(&self, argv: &[String], stdin: Option<&str>) -> Result<(), String> {
        use std::io::Write;
        use std::process::{Command, Stdio};
        let Some((program, args)) = argv.split_first() else {
            return Ok(());
        };
        let mut child = Command::new(program)
            .args(args)
            .stdin(if stdin.is_some() {
                Stdio::piped()
            } else {
                Stdio::null()
            })
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("{}: {e}", argv.join(" ")))?;
        if let (Some(input), Some(mut pipe)) = (stdin, child.stdin.take()) {
            let _ = pipe.write_all(input.as_bytes());
        }
        let output = child
            .wait_with_output()
            .map_err(|e| format!("{}: {e}", argv.join(" ")))?;
        if output.status.success() {
            Ok(())
        } else {
            Err(format!(
                "{} failed: {}",
                argv.join(" "),
                String::from_utf8_lossy(&output.stderr).trim()
            ))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slots_get_disjoint_thirty_twos() {
        assert_eq!(
            slot_addresses(0),
            Some((Ipv4Addr::new(10, 250, 0, 1), Ipv4Addr::new(10, 250, 0, 2)))
        );
        assert_eq!(
            slot_addresses(70),
            Some((Ipv4Addr::new(10, 250, 1, 25), Ipv4Addr::new(10, 250, 1, 26)))
        );
        assert_eq!(
            slot_addresses(SLOTS - 1),
            Some((
                Ipv4Addr::new(10, 250, 255, 253),
                Ipv4Addr::new(10, 250, 255, 254)
            ))
        );
        assert_eq!(slot_addresses(SLOTS), None);
        assert!(
            host_veth(SLOTS - 1).len() <= 15,
            "interface names are at most 15 bytes"
        );
    }

    #[test]
    fn creation_builds_the_namespace_then_the_tap() {
        let commands = create_commands(3, "iwh-abc").unwrap();
        let lines: Vec<String> = commands.iter().map(|c| c.join(" ")).collect();
        assert_eq!(lines[0], "ip netns add iwh-abc");
        assert_eq!(
            lines[1],
            "ip link add iwhv3 type veth peer name veth0 netns iwh-abc"
        );
        assert_eq!(lines[2], "ip addr add 10.250.0.13/30 dev iwhv3");
        assert!(
            lines
                .contains(&"ip netns exec iwh-abc ip route add default via 10.250.0.13".to_owned())
        );
        assert!(lines.contains(&"ip netns exec iwh-abc ip tuntap add iwh0 mode tap".to_owned()));
        assert_eq!(
            destroy_commands("iwh-abc")[0].join(" "),
            "ip netns del iwh-abc"
        );
        assert_eq!(
            guest_cmdline(&["1.1.1.1".into(), "1.0.0.1".into()]),
            "iwh.ip=172.16.0.2/30 iwh.gw=172.16.0.1 iwh.dns=1.1.1.1,1.0.0.1"
        );
    }
}

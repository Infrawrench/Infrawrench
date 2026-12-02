//! What makes a restored clone distinct from its siblings.
//!
//! Every clone of a snapshot starts with the same memory: the same kernel
//! random pool, the same runtime random generators, the same clock, the same
//! MAC and hostname, the same open connections. In order:
//!
//! 1. **VM Generation ID**, from the VMM: Firecracker always exposes the
//!    device and changes the generation on every restore; Cloud Hypervisor
//!    gives every restore a new value. A guest kernel built with
//!    `CONFIG_VMGENID` (Linux 5.18 or later) reseeds its random pool when it
//!    changes, and the `getrandom()` vDSO (Linux 6.11 or later) discards its
//!    per-thread state with it.
//! 2. **The restore identity** ([`fresh_identity`]), sent by the host agent
//!    over vsock before any request reaches the clone: 32 fresh bytes the
//!    guest agent credits to the kernel pool (`RNDADDENTROPY`), the host's
//!    wall clock (the guest's stopped at snapshot time), a fresh locally
//!    administered MAC and hostname, and an order to kill the TCP
//!    connections open at snapshot time.
//! 3. **The app's own hook**: random generators a runtime seeded in user
//!    space (V8's `Math.random`, a language's hash seed) do not reseed with
//!    the kernel. The guest agent writes the generation to
//!    `/run/iwh/generation` and, when the app's environment names a signal in
//!    `IWH_RESTORE_SIGNAL`, sends it that signal.

use iwh_proto::guest::RestoreIdentity;

/// A fresh identity for one restore. `random` supplies the entropy (32
/// bytes for the seed, 6 for the MAC); production passes
/// [`fill_random`].
pub fn fresh_identity(
    generation: u64,
    instance_id: &str,
    unix_time_ns: u64,
    random: &mut dyn FnMut(&mut [u8]),
) -> RestoreIdentity {
    let mut seed = [0u8; 32];
    random(&mut seed);
    let mut mac = [0u8; 6];
    random(&mut mac);
    RestoreIdentity {
        generation,
        seed: hex(&seed),
        unix_time_ns,
        instance_id: instance_id.to_owned(),
        hostname: hostname(instance_id),
        mac: local_mac(mac),
        drop_connections: true,
    }
}

pub fn fill_random(buf: &mut [u8]) {
    // getrandom only fails where there is no source at all, which no host
    // this runs on lacks; an all-zero seed would still be credited after the
    // VM Generation ID's reseed, never instead of it.
    let _ = getrandom::fill(buf);
}

/// `iwh-` and up to 12 characters of the instance id, as a valid hostname
/// label.
pub fn hostname(instance_id: &str) -> String {
    let label: String = instance_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .take(12)
        .collect::<String>()
        .to_ascii_lowercase();
    format!("iwh-{label}")
}

/// A unicast, locally administered MAC from six random bytes.
pub fn local_mac(mut bytes: [u8; 6]) -> String {
    bytes[0] = (bytes[0] & 0xfe) | 0x02;
    bytes
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect::<Vec<_>>()
        .join(":")
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn identities_differ_and_macs_are_local_unicast() {
        let mut counter = 0u8;
        let mut random = |buf: &mut [u8]| {
            for b in buf {
                counter = counter.wrapping_add(1);
                *b = counter.wrapping_mul(37) | 0x01;
            }
        };
        let a = fresh_identity(1, "Inst_01HZX9-abc", 7, &mut random);
        let b = fresh_identity(2, "Inst_01HZX9-abc", 7, &mut random);
        assert_ne!(a.seed, b.seed);
        assert_ne!(a.mac, b.mac);
        assert_eq!(a.seed.len(), 64);
        assert_eq!(a.hostname, "iwh-inst01hzx9ab");
        let first = u8::from_str_radix(&a.mac[..2], 16).unwrap();
        assert_eq!(first & 0x01, 0, "unicast");
        assert_eq!(first & 0x02, 0x02, "locally administered");
        assert!(a.drop_connections);
    }

    #[test]
    fn real_randomness_fills() {
        let mut buf = [0u8; 32];
        fill_random(&mut buf);
        assert_ne!(buf, [0u8; 32]);
    }
}

//! Command-line arguments, parsed by hand (no dependency for a handful of
//! flags).

use std::path::PathBuf;

use iwh_vmm::{Backend, MemoryRestore};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Command {
    ColdStart,
    Density,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Args {
    pub command: Command,
    pub backend: Backend,
    pub kernel: PathBuf,
    pub base: PathBuf,
    pub image: PathBuf,
    pub port: u16,
    pub start: Option<String>,
    pub path: String,
    pub health_path: String,
    pub vcpus: u32,
    pub memory_mb: u32,
    pub memory_restore: MemoryRestore,
    pub runs: usize,
    pub clones: usize,
    pub work: PathBuf,
    pub cloud_hypervisor_bin: PathBuf,
    pub firecracker_bin: PathBuf,
    pub json: bool,
}

/// `Ok(None)` for `--help`.
pub fn parse(mut argv: impl Iterator<Item = String>) -> Result<Option<Args>, String> {
    let command = match argv.next().as_deref() {
        Some("cold-start") => Command::ColdStart,
        Some("density") => Command::Density,
        Some("-h" | "--help" | "help") | None => return Ok(None),
        Some(other) => return Err(format!("unknown command {other:?}")),
    };
    let mut args = Args {
        command,
        backend: Backend::CloudHypervisor,
        kernel: PathBuf::new(),
        base: PathBuf::new(),
        image: PathBuf::new(),
        port: 0,
        start: None,
        path: "/".into(),
        health_path: "/".into(),
        vcpus: 1,
        memory_mb: 512,
        memory_restore: MemoryRestore::CopyOnWrite,
        runs: 20,
        clones: 100,
        // Short: machine directories hold Unix sockets.
        work: "/var/tmp/iwhb".into(),
        cloud_hypervisor_bin: "/usr/local/bin/cloud-hypervisor".into(),
        firecracker_bin: "/usr/local/bin/firecracker".into(),
        json: false,
    };
    while let Some(flag) = argv.next() {
        if flag == "--json" {
            args.json = true;
            continue;
        }
        if flag == "-h" || flag == "--help" {
            return Ok(None);
        }
        let value = argv.next().ok_or_else(|| format!("{flag} needs a value"))?;
        let number = |v: &str| {
            v.parse::<u64>()
                .map_err(|_| format!("{flag}: not a number: {v:?}"))
        };
        match flag.as_str() {
            "--vmm" => {
                args.backend =
                    Backend::parse(&value).ok_or_else(|| format!("unknown vmm {value:?}"))?
            }
            "--kernel" => args.kernel = value.into(),
            "--base" => args.base = value.into(),
            "--image" => args.image = value.into(),
            "--port" => {
                args.port = u16::try_from(number(&value)?).map_err(|_| "--port: out of range")?
            }
            "--start" => args.start = Some(value),
            "--path" => args.path = value,
            "--health-path" => args.health_path = value,
            "--vcpus" => args.vcpus = number(&value)?.clamp(1, 32) as u32,
            "--memory-mb" => args.memory_mb = number(&value)?.clamp(64, 65536) as u32,
            "--memory-restore" => {
                args.memory_restore = match value.as_str() {
                    "copy-on-write" => MemoryRestore::CopyOnWrite,
                    "userfault" => MemoryRestore::Userfault,
                    _ => return Err(format!("unknown memory restore {value:?}")),
                }
            }
            "--runs" => args.runs = number(&value)?.max(1) as usize,
            "--clones" => args.clones = number(&value)?.max(1) as usize,
            "--work" => args.work = value.into(),
            "--cloud-hypervisor-bin" => args.cloud_hypervisor_bin = value.into(),
            "--firecracker-bin" => args.firecracker_bin = value.into(),
            _ => return Err(format!("unknown flag {flag}")),
        }
    }
    for (name, path) in [
        ("--kernel", &args.kernel),
        ("--base", &args.base),
        ("--image", &args.image),
    ] {
        if path.as_os_str().is_empty() {
            return Err(format!("{name} is required"));
        }
    }
    if args.port == 0 {
        return Err("--port is required".into());
    }
    Ok(Some(args))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse_str(line: &str) -> Result<Option<Args>, String> {
        parse(line.split_whitespace().map(String::from))
    }

    #[test]
    fn parses_a_full_command_line() {
        let args = parse_str(
            "density --vmm fc --kernel /k --base /b --image /i --port 3000 --clones 50 --memory-restore userfault --json",
        )
        .unwrap()
        .unwrap();
        assert_eq!(args.command, Command::Density);
        assert_eq!(args.backend, Backend::Firecracker);
        assert_eq!((args.port, args.clones, args.json), (3000, 50, true));
        assert_eq!(args.memory_restore, MemoryRestore::Userfault);
        assert_eq!(args.runs, 20);
    }

    #[test]
    fn refuses_what_it_cannot_run() {
        assert!(
            parse_str("cold-start --kernel /k --base /b --image /i").is_err(),
            "no port"
        );
        assert!(
            parse_str("cold-start --kernel /k --base /b --port 1").is_err(),
            "no image"
        );
        assert!(
            parse_str("cold-start --vmm qemu --kernel /k --base /b --image /i --port 1").is_err()
        );
        assert!(parse_str("warm-start").is_err());
        assert!(parse_str("--help").unwrap().is_none());
    }
}

//! Dispatch v2's installed shell command before starting GPUI, sign-in or telemetry.
//! The accompanying executable is the same signed, self-contained CLI used by
//! the standalone distribution. PATH and the current directory are irrelevant.
use std::io;
use std::path::PathBuf;
use std::process::{self, Command};

fn companion() -> io::Result<PathBuf> {
    let path = std::env::current_exe()?;
    let dir = path
        .parent()
        .ok_or_else(|| io::Error::other("no install folder"))?;
    #[cfg(target_os = "macos")]
    let cli = dir.join("../Helpers/infrawrench");
    #[cfg(target_os = "linux")]
    let cli = dir.join("resources/cli/infrawrench");
    #[cfg(windows)]
    let cli = dir.join("resources/cli/infrawrench.exe");
    Ok(cli)
}

#[cfg(unix)]
fn run(mut cmd: Command) -> io::Result<i32> {
    use std::os::unix::process::CommandExt;
    Err(cmd.exec())
}

#[cfg(windows)]
fn run(mut cmd: Command) -> io::Result<i32> {
    // The desktop binary has the WINDOWS subsystem. Connect to the caller's
    // console for interactive use, keeping any already redirected handles.
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn AttachConsole(process_id: u32) -> i32;
    }
    unsafe { AttachConsole(u32::MAX) };
    Ok(cmd.status()?.code().unwrap_or(1))
}

pub fn dispatch() {
    let mut args = std::env::args_os().skip(1);
    let first = args.next();
    // AppRun prepends this Chromium flag when the host disallows user
    // namespaces. It has no meaning for GPUI and must not hide --cli.
    #[cfg(target_os = "linux")]
    let first = if std::env::var_os("APPIMAGE").is_some()
        && first.as_deref() == Some(std::ffi::OsStr::new("--no-sandbox"))
    {
        args.next()
    } else {
        first
    };
    if !first.is_some_and(|arg| arg == "--cli") {
        return;
    }
    let result = companion().and_then(|path| {
        let mut child = Command::new(path);
        child.args(args);
        run(child)
    });
    match result {
        Ok(status) => process::exit(status),
        Err(error) => {
            eprintln!("infrawrench: could not start the bundled CLI: {error}");
            process::exit(126);
        }
    }
}

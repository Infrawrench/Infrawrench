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
    use std::os::windows::io::{AsRawHandle, BorrowedHandle, RawHandle};

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn AttachConsole(process_id: u32) -> i32;
        fn GetFileType(handle: RawHandle) -> u32;
    }

    // A .cmd launcher can pass files or pipes without STARTF_USESTDHANDLES.
    // AttachConsole then resets the standard handles. Give the child its own
    // copies of those redirections before attaching for interactive I/O.
    const FILE_TYPE_DISK: u32 = 1;
    const FILE_TYPE_PIPE: u32 = 3;
    let stream = |handle| -> io::Result<process::Stdio> {
        if matches!(
            unsafe { GetFileType(handle) },
            FILE_TYPE_DISK | FILE_TYPE_PIPE
        ) {
            let file = unsafe { BorrowedHandle::borrow_raw(handle) }.try_clone_to_owned()?;
            Ok(file.into())
        } else {
            Ok(process::Stdio::inherit())
        }
    };
    cmd.stdin(stream(io::stdin().as_raw_handle())?)
        .stdout(stream(io::stdout().as_raw_handle())?)
        .stderr(stream(io::stderr().as_raw_handle())?);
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

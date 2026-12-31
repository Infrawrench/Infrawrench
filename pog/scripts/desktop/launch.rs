//! Both v2's installed command and new launchers pass --cli. Dispatch it
//! before GPUI, sign-in or telemetry, using the CLI linked into this binary.
#[path = "cli/mod.rs"]
mod cli;

#[cfg(windows)]
fn attach_console() -> std::io::Result<()> {
    use std::os::windows::io::{BorrowedHandle, IntoRawHandle, RawHandle};

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn AttachConsole(process_id: u32) -> i32;
        fn GetFileType(handle: RawHandle) -> u32;
        fn GetStdHandle(kind: u32) -> RawHandle;
        fn SetStdHandle(kind: u32, handle: RawHandle) -> i32;
    }

    // AttachConsole resets inherited handles. Preserve all redirected pipes
    // and files, including Git's binary filter streams and .cmd redirections.
    let mut redirected = Vec::new();
    for kind in [-10_i32, -11, -12] {
        let handle = unsafe { GetStdHandle(kind as u32) };
        if matches!(unsafe { GetFileType(handle) }, 1 | 3) {
            let copy = unsafe { BorrowedHandle::borrow_raw(handle) }.try_clone_to_owned()?;
            redirected.push((kind as u32, copy));
        }
    }
    if unsafe { AttachConsole(u32::MAX) } != 0 {
        for (kind, handle) in redirected {
            if unsafe { SetStdHandle(kind, handle.into_raw_handle()) } == 0 {
                return Err(std::io::Error::last_os_error());
            }
        }
    }
    Ok(())
}

pub fn dispatch() {
    let mut args = std::env::args_os().skip(1);
    let first = args.next();
    // AppRun may prepend this flag on hosts that disable user namespaces.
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
    #[cfg(windows)]
    if let Err(error) = attach_console() {
        eprintln!("infrawrench: cannot attach to the terminal: {error}");
        std::process::exit(126);
    }

    let status = {
        let _console = cli::Console;
        let argv = args.map(|a| a.to_string_lossy().into_owned()).collect();
        crate::__pkg_infrawrench_cli::embedded(
            argv,
            include_str!("cli.version").trim().into(),
            std::sync::Arc::new(cli::invoke),
        )
    };
    std::process::exit(status as i32);
}

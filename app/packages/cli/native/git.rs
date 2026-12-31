use super::{Json, bytes, encode_base64, files, value};
use std::io::{self, Read, Write};
use std::path::Path;
use std::process::{Command, Stdio};

const MAX_OUTPUT: u64 = 32 * 1024 * 1024;

fn read_output(pipe: impl Read) -> io::Result<Vec<u8>> {
    let mut data = Vec::new();
    pipe.take(MAX_OUTPUT + 1).read_to_end(&mut data)?;
    if data.len() as u64 > MAX_OUTPUT {
        return Err(io::Error::other("Git output too large"));
    }
    Ok(data)
}

fn run(
    cwd: &Path,
    args: &[String],
    input: Option<String>,
    quiet: bool,
    binary: bool,
) -> io::Result<Json> {
    let mut cmd = Command::new("git");
    if !cwd.as_os_str().is_empty() {
        cmd.current_dir(cwd);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    if quiet {
        cmd.env("GIT_TERMINAL_PROMPT", "0")
            .env("GIT_ASKPASS", "")
            .env("SSH_ASKPASS", "");
    }
    cmd.args(args)
        .stdin(if input.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = cmd.spawn()?;
    // Drain both pipes while writing. In particular, check-attr can produce
    // enough output to block before it has finished reading a large index.
    let stdout = child.stdout.take().unwrap();
    let stderr = child.stderr.take().unwrap();
    let stdin = child.stdin.take();
    let (out, err, write) = std::thread::scope(|scope| {
        let writer = scope.spawn(move || {
            if let (Some(mut pipe), Some(text)) = (stdin, input) {
                return pipe.write_all(text.as_bytes());
            }
            Ok(())
        });
        let errors = scope.spawn(|| read_output(stderr));
        (
            read_output(stdout),
            errors.join().unwrap(),
            writer.join().unwrap(),
        )
    });
    let status = child.wait()?;
    let (stdout, stderr) = (out?, err?);
    if status.success() {
        write?;
    }
    let output = if binary {
        ("base64", encode_base64(&stdout))
    } else {
        ("stdout", String::from_utf8_lossy(&stdout).into_owned())
    };
    Ok(Json::object(vec![
        (
            "status",
            status
                .code()
                .map_or(Json::Null, |n| Json::from(f64::from(n))),
        ),
        (
            "stderr",
            String::from_utf8_lossy(&stderr).into_owned().into(),
        ),
        (output.0, output.1.into()),
    ]))
}

fn merge(input: &Json) -> io::Result<Json> {
    let dir = tempfile::Builder::new()
        .prefix("iwsecret-merge-")
        .tempdir()?;
    let mut args = vec![
        "merge-file",
        "-p",
        "-L",
        "ours",
        "-L",
        "base",
        "-L",
        "theirs",
    ]
    .into_iter()
    .map(str::to_string)
    .collect::<Vec<_>>();
    for name in ["ours", "base", "theirs"] {
        let path = dir.path().join(name);
        let mut options = std::fs::OpenOptions::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        options
            .write(true)
            .create_new(true)
            .open(&path)?
            .write_all(&bytes(input, name)?)?;
        args.push(path.to_string_lossy().into_owned());
    }
    let result = run(Path::new(&input.text("cwd")), &args, None, false, true)?;
    dir.close()?;
    Ok(result)
}

fn refresh(input: &Json) -> io::Result<Json> {
    let root = input.text("root");
    let name = input.text("name");
    let dest = files::child(Path::new(&root), &name)?;
    let mut original = Vec::new();
    files::regular(&dest, false)?.read_to_end(&mut original)?;
    let dir = tempfile::Builder::new()
        .prefix(".iwsecret-")
        .tempdir_in(dest.parent().unwrap())?;
    let args = [
        "checkout-index".into(),
        format!("--prefix={}/", dir.path().display()),
        "--".into(),
        name.clone(),
    ];
    let result = run(Path::new(&root), &args, None, false, false)?;
    if !result.get("status").present() || result.num("status") != 0.0 {
        return Ok(value(false));
    }
    let staged = files::child(dir.path(), &name)?;
    files::regular(&staged, false)?;
    let mut current = Vec::new();
    files::regular(&dest, false)?.read_to_end(&mut current)?;
    if current != original {
        return Ok(value(false));
    }
    std::fs::rename(staged, dest)?;
    Ok(value(true))
}

fn remote(input: &Json) -> Json {
    let Ok(url) = url::Url::parse(&input.text("remote")) else {
        return Json::Null;
    };
    let Some(host) = url.host_str() else {
        return Json::Null;
    };
    Json::object(vec![
        ("protocol", format!("{}:", url.scheme()).into()),
        ("hostname", host.to_owned().into()),
        (
            "host",
            url[url::Position::BeforeHost..url::Position::AfterPort]
                .to_owned()
                .into(),
        ),
        ("pathname", url.path().to_owned().into()),
    ])
}

pub fn dispatch(operation: &str, input: &Json) -> io::Result<Json> {
    match operation {
        "git" => run(
            Path::new(&input.text("cwd")),
            &input
                .get("args")
                .list()
                .iter()
                .map(|arg| arg.asText())
                .collect::<Vec<_>>(),
            input.get("input").present().then(|| input.text("input")),
            input.flag("quiet"),
            input.flag("binary"),
        ),
        "merge" => merge(input),
        "refreshPointer" => refresh(input),
        "remote" => Ok(remote(input)),
        _ => unreachable!(),
    }
}

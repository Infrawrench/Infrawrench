use super::{Json, bytes, encode_base64, value};
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Component, Path, PathBuf};

#[cfg(unix)]
use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt};
#[cfg(windows)]
use std::os::windows::fs::{MetadataExt, OpenOptionsExt};

fn normalize(input: &Path) -> PathBuf {
    let mut result = PathBuf::new();
    for component in input.components() {
        match component {
            Component::CurDir => (),
            Component::ParentDir if result.file_name().is_some_and(|name| name != "..") => {
                result.pop();
            }
            Component::ParentDir if result.has_root() => (),
            _ => result.push(component),
        }
    }
    if result.as_os_str().is_empty() {
        result.push(".");
    }
    result
}

fn absolute(path: &Path) -> io::Result<PathBuf> {
    Ok(normalize(&std::path::absolute(path)?))
}

fn relative(from: &Path, to: &Path) -> io::Result<PathBuf> {
    let base = absolute(from)?;
    let target = absolute(to)?;
    let same = base
        .components()
        .zip(target.components())
        .take_while(|(a, b)| {
            if cfg!(windows) {
                a.as_os_str().eq_ignore_ascii_case(b.as_os_str())
            } else {
                a == b
            }
        })
        .count();
    if same == 0 {
        return Ok(target);
    }
    let mut out = PathBuf::new();
    for _ in base.components().skip(same) {
        out.push("..");
    }
    out.extend(target.components().skip(same));
    Ok(out)
}

fn path_text(path: PathBuf) -> Json {
    Json::from(path.to_string_lossy().into_owned())
}

// Profile files and files selected from an untrusted checkout must be regular
// files. Check the open descriptor before reading or changing permissions.
pub(super) fn regular(path: &Path, private: bool) -> io::Result<File> {
    let mut opts = OpenOptions::new();
    opts.read(true);
    #[cfg(unix)]
    opts.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    #[cfg(windows)]
    opts.custom_flags(0x0020_0000); // FILE_FLAG_OPEN_REPARSE_POINT
    let file = opts.open(path)?;
    let meta = file.metadata()?;
    if !meta.is_file() {
        return Err(io::Error::other("Expected a regular file"));
    }
    #[cfg(windows)]
    if meta.file_attributes() & 0x400 != 0 {
        // FILE_ATTRIBUTE_REPARSE_POINT
        return Err(io::Error::other("Unexpected reparse point"));
    }
    #[cfg(unix)]
    if private {
        if meta.uid() != unsafe { libc::geteuid() } || meta.nlink() != 1 {
            return Err(io::Error::other("Expected a private profile file"));
        }
        if meta.mode() & 0o777 != 0o600 {
            file.set_permissions(fs::Permissions::from_mode(0o600))?;
        }
    }
    Ok(file)
}

fn read(input: &Json, path: &Path) -> io::Result<Vec<u8>> {
    let file = if input.flag("private") || input.flag("regular") || input.get("limit").present() {
        regular(path, input.flag("private"))?
    } else {
        File::open(path)?
    };
    let mut buf = Vec::new();
    if input.get("limit").present() {
        let limit = input.num("limit") as u64;
        file.take(limit.saturating_add(1)).read_to_end(&mut buf)?;
        if buf.len() as u64 > limit {
            return Err(io::Error::other("File too large"));
        }
    } else {
        file.take(u64::MAX).read_to_end(&mut buf)?;
    }
    Ok(buf)
}

fn write(input: &Json, path: &Path) -> io::Result<()> {
    let data = if input.get("base64").present() {
        bytes(input, "base64")?
    } else {
        input.text("text").into_bytes()
    };
    let mut opts = OpenOptions::new();
    opts.write(true);
    match input.text("mode").as_str() {
        "a" => opts.create(true).append(true),
        "wx" => opts.create_new(true),
        "" | "w" => opts.create(true).truncate(true),
        _ => return Err(io::Error::other("Invalid file operation")),
    };
    #[cfg(unix)]
    if input.flag("private") {
        opts.mode(0o600);
    }
    opts.open(path)?.write_all(&data)
}

fn mkdir(input: &Json, path: &Path) -> io::Result<()> {
    let mut builder = fs::DirBuilder::new();
    // The checkout's cache starts immediately under the Git directory.
    // Its caller visits each level in order, without following symlinks.
    let secure = input.flag("secure");
    builder.recursive(!secure);
    #[cfg(unix)]
    if secure || input.flag("private") {
        builder.mode(0o700);
    }
    if let Err(err) = builder.create(path) {
        if !secure || err.kind() != io::ErrorKind::AlreadyExists {
            return Err(err);
        }
    }
    if secure {
        let meta = fs::symlink_metadata(path)?;
        if !meta.is_dir() {
            return Err(io::Error::other("Expected a directory"));
        }
        #[cfg(unix)]
        {
            let dir = OpenOptions::new()
                .read(true)
                .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW)
                .open(path)?;
            if dir.metadata()?.uid() != unsafe { libc::geteuid() } {
                return Err(io::Error::other("Expected a private directory"));
            }
            dir.set_permissions(fs::Permissions::from_mode(0o700))?;
        }
    }
    Ok(())
}

fn replace(path: &Path, data: &[u8], mode: u32, exclusive: bool) -> io::Result<()> {
    let mut tmp = tempfile::NamedTempFile::new_in(path.parent().unwrap_or(Path::new(".")))?;
    tmp.write_all(data)?;
    #[cfg(unix)]
    tmp.as_file()
        .set_permissions(fs::Permissions::from_mode(mode))?;
    tmp.as_file().sync_all()?;
    if exclusive {
        tmp.persist_noclobber(path)?;
    } else {
        tmp.persist(path)?;
    }
    Ok(())
}

fn hook(input: &Json, path: &Path) -> io::Result<()> {
    let previous = input.get("previous");
    let next = input.get("next");
    let mut mode = 0o755;
    if previous.present() {
        let mut file = regular(path, false)?;
        let mut old = String::new();
        file.read_to_string(&mut old)?;
        if old != previous.asText() {
            return Err(io::Error::other("The Git hook has changed"));
        }
        #[cfg(unix)]
        {
            mode = (file.metadata()?.mode() & 0o777) | 0o111;
        }
        if !next.present() {
            return fs::remove_file(path);
        }
        if next.asText() == old {
            #[cfg(unix)]
            file.set_permissions(fs::Permissions::from_mode(mode))?;
            return Ok(());
        }
    }
    if next.present() {
        replace(path, next.asText().as_bytes(), mode, !previous.present())?;
    }
    Ok(())
}

pub(super) fn child(root: &Path, name: &str) -> io::Result<PathBuf> {
    let relative = Path::new(name);
    if name.is_empty()
        || !relative
            .components()
            .all(|p| matches!(p, Component::Normal(_)))
    {
        return Err(io::Error::other("Invalid worktree path"));
    }
    let root = root.canonicalize()?;
    let path = root.join(relative);
    if !path.parent().unwrap().canonicalize()?.starts_with(root) {
        return Err(io::Error::other("File outside worktree"));
    }
    Ok(path)
}

fn preview(input: &Json) -> Json {
    let skip = || Json::object(vec![("skip", true.into())]);
    let path = match child(Path::new(&input.text("root")), &input.text("name")) {
        Ok(path) => path,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return value(Json::Null),
        Err(_) => return skip(),
    };
    match fs::symlink_metadata(&path) {
        Err(_) => return value(Json::Null),
        Ok(m) if !m.is_file() => return skip(),
        _ => (),
    }
    let mut data = Vec::new();
    match regular(&path, false).and_then(|mut f| f.read_to_end(&mut data)) {
        Ok(_) => value(String::from_utf8_lossy(&data).into_owned()),
        Err(_) => value(Json::Null),
    }
}

pub fn dispatch(op: &str, input: &Json) -> io::Result<Json> {
    let path = PathBuf::from(input.text("path"));
    let dir = PathBuf::from(input.text("dir"));
    match op {
        "cwd" => return Ok(path_text(std::env::current_dir()?)),
        "join" => return Ok(path_text(normalize(&dir.join(path)))),
        "resolve" => return Ok(path_text(absolute(&dir.join(path))?)),
        "relative" => return Ok(path_text(relative(&dir, &path)?)),
        "basename" => return Ok(path_text(path.file_name().unwrap_or_default().into())),
        "readText" => {
            return Ok(value(
                String::from_utf8_lossy(&read(input, &path)?).into_owned(),
            ));
        }
        "readBytes" => return Ok(value(encode_base64(&read(input, &path)?))),
        "mkdir" => mkdir(input, &path)?,
        "writeFile" => write(input, &path)?,
        "unlink" => {
            if let Err(e) = fs::remove_file(&path) {
                if !input.flag("force") || e.kind() != io::ErrorKind::NotFound {
                    return Err(e);
                }
            }
        }
        "private" => replace(&path, &bytes(input, "base64")?, 0o600, false)?,
        "hook" => hook(input, &path)?,
        "preview" => return Ok(preview(input)),
        _ => unreachable!(),
    }
    Ok(value(true))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hook_install_and_remove_check_the_previous_contents() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("pre-push");
        let create = Json::object(vec![("next", "managed".to_owned().into())]);
        let remove = Json::object(vec![("previous", "managed".to_owned().into())]);
        hook(&create, &path).unwrap();
        #[cfg(unix)]
        assert_ne!(fs::metadata(&path).unwrap().mode() & 0o111, 0);
        assert!(hook(&create, &path).is_err());
        fs::write(&path, "changed").unwrap();
        assert!(hook(&remove, &path).is_err());
        assert!(
            hook(
                &Json::object(vec![
                    ("previous", "managed".to_owned().into()),
                    ("next", "new".to_owned().into())
                ]),
                &path
            )
            .is_err()
        );
        assert_eq!(fs::read_to_string(&path).unwrap(), "changed");
        hook(
            &Json::object(vec![("previous", "changed".to_owned().into())]),
            &path,
        )
        .unwrap();
        assert!(!path.exists());
    }

    #[test]
    fn reads_are_bounded_and_private_replacements_are_complete() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("profile");
        let options = Json::object(vec![("private", true.into()), ("limit", 3.0.into())]);
        replace(&path, b"1234", 0o600, false).unwrap();
        assert!(read(&options, &path).is_err());
        replace(&path, b"xyz", 0o600, false).unwrap();
        assert_eq!(read(&options, &path).unwrap(), b"xyz");
        #[cfg(unix)]
        assert_eq!(fs::metadata(&path).unwrap().mode() & 0o777, 0o600);
    }

    #[cfg(unix)]
    #[test]
    fn checkout_and_profile_reads_refuse_redirected_files() {
        use std::os::unix::fs::symlink;
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("repo");
        fs::create_dir(&root).unwrap();
        let target = dir.path().join("outside");
        fs::write(&target, "unchanged").unwrap();
        symlink(&target, root.join("file")).unwrap();
        symlink(dir.path(), root.join("dir")).unwrap();
        fs::hard_link(&target, root.join("alias")).unwrap();
        for name in ["file", "alias"] {
            assert!(regular(&root.join(name), true).is_err());
        }
        for name in ["file", "dir/outside", "../outside", "/outside"] {
            let input = Json::object(vec![
                ("root", path_text(root.clone())),
                ("name", name.to_owned().into()),
            ]);
            assert!(preview(&input).flag("skip"), "{name}");
        }
        assert!(
            hook(
                &Json::object(vec![("previous", "unchanged".to_owned().into())]),
                &root.join("file")
            )
            .is_err()
        );
        assert!(
            mkdir(
                &Json::object(vec![("secure", true.into())]),
                &root.join("dir")
            )
            .is_err()
        );
        assert_eq!(fs::read_to_string(&target).unwrap(), "unchanged");
    }
}

//! Release images: downloaded once per host, checked against the SHA-256
//! and size the control plane sent, kept by digest.

use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;

use iwh_proto::control::ImageRef;
use sha2::{Digest, Sha256};

pub fn valid_sha256(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

pub fn images_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("images")
}

pub fn image_path(data_dir: &Path, sha256: &str) -> PathBuf {
    images_dir(data_dir).join(format!("{sha256}.img"))
}

/// Copy exactly `size` bytes whose SHA-256 is `sha256`, or fail.
pub fn copy_verified(
    reader: &mut impl Read,
    writer: &mut impl Write,
    size: u64,
    sha256: &str,
) -> Result<(), String> {
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 256 * 1024];
    let mut total = 0u64;
    loop {
        let n = reader
            .read(&mut buf)
            .map_err(|e| format!("reading the image: {e}"))?;
        if n == 0 {
            break;
        }
        total += n as u64;
        if total > size {
            return Err(format!(
                "the image is larger than the {size} bytes announced"
            ));
        }
        hasher.update(&buf[..n]);
        writer
            .write_all(&buf[..n])
            .map_err(|e| format!("writing the image: {e}"))?;
    }
    if total != size {
        return Err(format!("the image is {total} bytes, {size} were announced"));
    }
    let digest = hex::encode(hasher.finalize());
    if digest != sha256 {
        return Err(format!(
            "the image's SHA-256 is {digest}, {sha256} was announced"
        ));
    }
    Ok(())
}

/// The local path of `image`, downloading it first if it is not here.
pub fn ensure(
    data_dir: &Path,
    image: &ImageRef,
    max_bytes: u64,
    allow_http: bool,
) -> Result<PathBuf, String> {
    if !valid_sha256(&image.sha256) {
        return Err("the image's sha256 is not 64 lowercase hex digits".into());
    }
    if image.size_bytes == 0 || image.size_bytes > max_bytes {
        return Err(format!(
            "the image's size {} is outside 1..={max_bytes}",
            image.size_bytes
        ));
    }
    let https = image.url.starts_with("https://");
    if !https && !(allow_http && image.url.starts_with("http://")) {
        return Err("the image URL must be https".into());
    }
    let path = image_path(data_dir, &image.sha256);
    if fs::metadata(&path).is_ok_and(|m| m.len() == image.size_bytes) {
        // Verified when it was written; renamed into place only then.
        let _ = filetime_touch(&path);
        return Ok(path);
    }
    fs::create_dir_all(images_dir(data_dir)).map_err(|e| e.to_string())?;
    let tmp = path.with_extension(format!("part-{}", std::process::id()));
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(30 * 60)))
        .timeout_connect(Some(Duration::from_secs(15)))
        .build()
        .into();
    let response = agent
        .get(&image.url)
        .call()
        .map_err(|e| format!("downloading the image: {e}"))?;
    let mut reader = response.into_body().into_reader();
    let mut file = fs::File::create(&tmp).map_err(|e| e.to_string())?;
    let result = copy_verified(&mut reader, &mut file, image.size_bytes, &image.sha256)
        .and_then(|()| file.sync_all().map_err(|e| e.to_string()));
    if let Err(e) = result {
        let _ = fs::remove_file(&tmp);
        return Err(e);
    }
    fs::rename(&tmp, &path).map_err(|e| e.to_string())?;
    Ok(path)
}

/// Mark an image used now (the reaper keeps recently used ones).
fn filetime_touch(path: &Path) -> std::io::Result<()> {
    fs::File::options()
        .append(true)
        .open(path)?
        .set_modified(std::time::SystemTime::now())
}

#[cfg(test)]
mod tests {
    use super::*;

    const HELLO_SHA: &str = "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824";

    #[test]
    fn only_the_announced_bytes_pass() {
        let mut out = Vec::new();
        copy_verified(&mut &b"hello"[..], &mut out, 5, HELLO_SHA).unwrap();
        assert_eq!(out, b"hello");

        assert!(copy_verified(&mut &b"hello!"[..], &mut Vec::new(), 5, HELLO_SHA).is_err());
        assert!(copy_verified(&mut &b"hell"[..], &mut Vec::new(), 5, HELLO_SHA).is_err());
        assert!(copy_verified(&mut &b"jello"[..], &mut Vec::new(), 5, HELLO_SHA).is_err());
    }

    #[test]
    fn refuses_bad_references_before_any_network() {
        let dir = Path::new("/nonexistent");
        let mut image = ImageRef {
            url: "http://images.example.net/a.img".into(),
            sha256: HELLO_SHA.into(),
            size_bytes: 5,
        };
        assert!(
            ensure(dir, &image, 100, false)
                .unwrap_err()
                .contains("https")
        );
        image.url = "https://images.example.net/a.img".into();
        image.sha256 = "ABC".into();
        assert!(
            ensure(dir, &image, 100, false)
                .unwrap_err()
                .contains("sha256")
        );
        image.sha256 = HELLO_SHA.into();
        image.size_bytes = 1000;
        assert!(
            ensure(dir, &image, 100, false)
                .unwrap_err()
                .contains("size")
        );
        assert!(valid_sha256(HELLO_SHA));
    }
}

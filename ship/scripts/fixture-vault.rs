//! Native counterpart to fixture-vault.cjs. The comparison binary must have
//! no call path into the operating system's password store.
use std::{fs, path::PathBuf};

#[derive(Debug)]
pub struct Error(i32);
impl Error {
    pub fn code(&self) -> i32 { self.0 }
}

const REJECTED: Error = Error(-1);
const VALUES: [&str; 2] = ["first-test-value", "replacement-test-value"];

fn file(service: &str, key: &str) -> Result<PathBuf, Error> {
    let home = PathBuf::from(crate::ship_std::homeDir());
    if !home.join("test-vault").is_file() || key.len() != 36
        || !key.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-') {
        return Err(REJECTED);
    }
    let prefix = match service {
        "Infrawrench Ship local accounts" => "account",
        "Infrawrench Ship workflow secrets" => "version",
        _ => return Err(REJECTED),
    };
    fs::write(home.join("test-vault-ready"), "").map_err(|_| REJECTED)?;
    Ok(home.join(format!("{prefix}-{key}")))
}

pub fn get_generic_password(service: &str, key: &str) -> Result<Vec<u8>, Error> {
    let path = file(service, key)?;
    if service == "Infrawrench Ship local accounts" {
        fs::write(path.with_file_name("vault-read"), "").map_err(|_| REJECTED)?;
        return Err(REJECTED);
    }
    match fs::read_to_string(path) {
        Ok(text) => VALUES.get(text.parse::<usize>().map_err(|_| REJECTED)?)
            .map(|s| s.as_bytes().to_vec()).ok_or(REJECTED),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Err(Error(-25300)),
        _ => Err(REJECTED),
    }
}

pub fn set_generic_password(service: &str, key: &str, value: &[u8]) -> Result<(), Error> {
    let path = file(service, key)?;
    if service == "Infrawrench Ship local accounts" {
        let account = serde_json::from_slice::<serde_json::Value>(value).map_err(|_| REJECTED)?;
        if account != serde_json::json!({
            "id":format!("ship-local-{key}"), "pluginId":"aws", "version":1,
            "credentials":{"accessKeyId":"fixture-id","secretAccessKey":"fixture-only","region":"us-east-2"}
        }) { return Err(REJECTED); }
        return fs::write(path,"ok").map_err(|_| REJECTED);
    }
    let index = VALUES.iter().position(|s| s.as_bytes() == value).ok_or(REJECTED)?;
    fs::write(path,index.to_string()).map_err(|_| REJECTED)
}

pub fn delete_generic_password(service: &str, key: &str) -> Result<(), Error> {
    match fs::remove_file(file(service,key)?) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Err(Error(-25300)),
        _ => Err(REJECTED),
    }
}

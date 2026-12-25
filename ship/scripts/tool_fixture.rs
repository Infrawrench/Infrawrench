//! Shared, read-only example responses. Record only method and path.
//! Requests that do not belong to the tool fall through to the shell fixtures.
use serde_json::{Value, json};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::Path;

pub fn request(home: &str, uri: &str, method: &str) -> Option<String> {
    let root = Path::new(home);
    let path = uri.split('?').next()?;
    let method = match method {
        "PostWithTimeout" => "POST".to_owned(),
        other => other.to_uppercase(),
    };
    let values: Value = serde_json::from_slice(&fs::read(root.join("tools.json")).ok()?).ok()?;
    let key = format!("{method} {path}");
    let answer = values.get(format!("{method} {uri}"))
        .or_else(|| values.get(uri))
        .or_else(|| values.get(&key))
        .or_else(|| values.get(path));
    let mut log = OpenOptions::new()
        .create(true)
        .append(true)
        .open(root.join("requests.jsonl"))
        .unwrap();
    let record = json!({"method":method,"path":path,"known":answer.is_some()});
    log.write_all(format!("{record}\n").as_bytes()).unwrap();
    if path == "/custom-graphs/typings" {
        return answer?.as_str().map(str::to_owned);
    }
    answer.map(|v| v.to_string())
}

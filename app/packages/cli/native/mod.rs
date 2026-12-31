//! OS bindings for the packaged CLI. Command parsing, credentials, cloud
//! requests and the Git filter protocol stay in the shared Pog modules.
//! The GUI and network responses never have access to this dispatcher.
mod files;
mod git;
mod login;
mod parser;
mod terminal;

use crate::pog_std::{Json, decode_base64, encode_base64, readJson};
use std::io;

fn value(data: impl Into<Json>) -> Json {
    Json::object(vec![("value", data.into())])
}

fn bytes(data: &Json, name: &str) -> io::Result<Vec<u8>> {
    decode_base64(&data.text(name), usize::MAX)
        .ok_or_else(|| io::Error::other("Invalid binary payload"))
}

fn dispatch(operation: &str, input: &Json) -> io::Result<Json> {
    match operation {
        "terminal" | "write" | "rawMode" | "keypress" | "hidden" | "restore" | "stdin" | "take" => {
            terminal::dispatch(operation, input)
        }
        "cwd" | "join" | "resolve" | "relative" | "basename" | "readText" | "readBytes"
        | "writeFile" | "unlink" | "mkdir" | "private" | "hook" | "preview" => {
            files::dispatch(operation, input)
        }
        "git" | "merge" | "refreshPointer" | "remote" => git::dispatch(operation, input),
        "open" | "loginStart" | "loginRequest" | "loginReply" | "loginStop" => {
            login::dispatch(operation, input)
        }
        "findSpans" => Ok(parser::find_spans(input)),
        _ => Err(io::Error::other("Unknown CLI operation")),
    }
}

pub fn invoke(operation: String, input: Json) -> Json {
    dispatch(&operation, &input)
        .unwrap_or_else(|error| Json::object(vec![("error", Json::from(error.to_string()))]))
}

// Also restores the terminal if unwinding through a failed command.
pub struct Console;
impl Drop for Console {
    fn drop(&mut self) {
        let _ = terminal::restore();
    }
}

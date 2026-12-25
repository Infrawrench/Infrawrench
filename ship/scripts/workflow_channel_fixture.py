"""Replace the organization debug worker before enabling its synthetic ticket."""

import re

from comparison_inputs import replace_once


def isolate_workflow_channel(source):
    if "launchCloudDebugger" not in source:
        return source  # Older builds use only the existing isolated HTTP run.
    worker = re.findall(
        r'crate::ship_std::interact\("[^"]*/workflows/cloud\.launchCloudDebugger\.host\.ts", input, port, true\)',
        source,
    )
    if len(worker) != 1:
        raise ValueError("Cannot isolate the workflow debugger")
    source = replace_once(source, worker[0], "crate::ship_std::fixture_workflow(input, port)")
    if "cloud.launchCloudDebugger.host.ts" in source:
        raise ValueError("Workflow transport still reachable from the comparison")
    session = "pub struct Session<R, W> {"
    source = replace_once(source, session, CHANNEL + session)
    http = re.search(r"pub fn httpResponse\([^{]+\{", source)
    if not http:
        raise ValueError("Cannot locate the isolated workflow ticket endpoint")
    return source[: http.end()] + TICKET + source[http.end() :]


TICKET = r"""
        if std::env::var_os("CHECK_TRIGGERS").is_some()
            && method.as_ref() == "POST"
            && url.as_ref().ends_with("/api/org/fixture/ws-token") {
            return serde_json::json!({"status":200,"body":r#"{"token":"fixture-only"}"#}).to_string();
        }
"""

# This host has no WebSocket, subprocess, credential store or evaluator.
# Exercise the production editor handshake and event handlers in memory.
CHANNEL = r"""
pub fn fixture_workflow<R: FnMut(String) -> bool, W: FnMut() -> String>(
    input: Json, mut port: Session<R, W>
) -> String {
    assert!(std::env::var_os("CHECK_TRIGGERS").is_some());
    assert!(input.text("ticket") == "fixture-only");
    assert_eq!(input.text("id"), "cloud-one");
    assert_eq!(input.text("marks"), "");
    assert!((port.receive)(r#"{"type":"ready"}"#.to_owned()));
    assert!(readJson(&(port.reply)()).text("type") == "start");
    assert!((port.reply)().is_empty());
    assert!((port.receive)(r#"{"type":"log","level":"info","message":"42"}"#.to_owned()));
    let root = std::path::PathBuf::from(homeDir());
    assert!(!root.join("cloud-run").exists());
    std::fs::write(root.join("cloud-run"), "debug").unwrap();
    assert!(!(port.receive)(r#"{"type":"result","runId":"fixture","result":{"status":"success","logs":[{"message":"42"}],"durationMs":41}}"#.to_owned()));
    "Stopped.".into()
}
"""

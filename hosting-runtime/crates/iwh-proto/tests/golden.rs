//! Golden fixtures: the JSON the TypeScript side sends and receives, checked
//! in so a renamed field fails here rather than on a fleet host.
//!
//! Each fixture is decoded into its Rust type and encoded again; the result
//! must equal the fixture as a JSON value (key order and whitespace aside).
//! The ingest fixture is also checked key by key against the field names of
//! `HostingIngestBatch` in `app/packages/api-contract/src/domains/hosting.ts`,
//! copied below: change both together.

#![allow(clippy::unwrap_used)]

use std::collections::BTreeSet;
use std::path::Path;

use iwh_proto::control::{
    DeleteRequest, ReleaseSpec, ReleaseState, ReleaseStatus, RunRequest, RunState, RunStatus,
    ScaleRequest, ScalingPolicy, ServicesResponse, SitesResponse,
};
use iwh_proto::ingest::IngestBatch;
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::Value;

fn fixture(name: &str) -> Value {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures")
        .join(name);
    let text = std::fs::read_to_string(&path).unwrap();
    serde_json::from_str(&text).unwrap()
}

/// JSON has one number type: `1` and `1.0` are the same value to the
/// TypeScript side, so compare them as such.
fn numbers_as_f64(value: Value) -> Value {
    match value {
        Value::Number(n) => serde_json::json!(n.as_f64().unwrap()),
        Value::Array(items) => Value::Array(items.into_iter().map(numbers_as_f64).collect()),
        Value::Object(map) => Value::Object(
            map.into_iter()
                .map(|(k, v)| (k, numbers_as_f64(v)))
                .collect(),
        ),
        other => other,
    }
}

fn round_trip<T: DeserializeOwned + Serialize>(name: &str) -> T {
    let want = fixture(name);
    let typed: T = serde_json::from_value(want.clone()).unwrap();
    let got = serde_json::to_value(&typed).unwrap();
    assert_eq!(
        numbers_as_f64(got),
        numbers_as_f64(want),
        "{name} does not survive a round trip"
    );
    typed
}

#[test]
fn control_bodies_round_trip() {
    let sites: SitesResponse = round_trip("sites.json");
    assert_eq!(
        sites.sites[0].workers_placement.as_deref(),
        Some("aws:eu-west-2")
    );

    let spec: ReleaseSpec = round_trip("release-spec.json");
    assert_eq!(spec.scaling.policy, ScalingPolicy::Fluid);
    assert_eq!(spec.image.size_bytes, 73_400_320);

    let status: ReleaseStatus = round_trip("release-status.json");
    assert_eq!(status.state, ReleaseState::Ready);

    let scale: ScaleRequest = round_trip("scale.json");
    assert_eq!(scale.scaling.policy, ScalingPolicy::Persistent);

    let delete: DeleteRequest = round_trip("delete.json");
    assert_eq!(delete.drain_seconds, Some(120));

    let services: ServicesResponse = round_trip("services.json");
    assert_eq!(services.releases[1].state, ReleaseState::Draining);

    let run: RunRequest = round_trip("run-request.json");
    assert_eq!((run.command, run.timeout_seconds), (None, 3600));

    let status: RunStatus = round_trip("run-status.json");
    assert_eq!(status.state, RunState::TimedOut);
}

#[test]
fn a_release_spec_without_optional_fields_decodes() {
    let mut spec = fixture("release-spec.json");
    let object = spec.as_object_mut().unwrap();
    object.remove("env");
    object.insert("start".into(), Value::Null);
    let spec: ReleaseSpec = serde_json::from_value(spec).unwrap();
    assert!(spec.env.is_empty());
    assert!(spec.start.is_none());
}

fn keys(value: &Value) -> BTreeSet<String> {
    value.as_object().unwrap().keys().cloned().collect()
}

fn set(names: &[&str]) -> BTreeSet<String> {
    names.iter().map(|s| (*s).to_owned()).collect()
}

#[test]
fn ingest_batch_matches_the_typescript_schema() {
    let batch: IngestBatch = round_trip("ingest-batch.json");
    let value = serde_json::to_value(&batch).unwrap();

    // HostingIngestBatch.instances[] in hosting.ts.
    assert_eq!(
        keys(&value["instances"][0]),
        set(&[
            "environmentId",
            "releaseId",
            "serviceId",
            "site",
            "instances",
            "cpuMs",
            "memoryGbSeconds",
            "at",
        ])
    );
    // HostingIngestBatch.logs[] and HostingLogLine (without the optional
    // `request`, which only the router sends).
    assert_eq!(keys(&value["logs"][0]), set(&["environmentId", "line"]));
    assert_eq!(
        keys(&value["logs"][0]["line"]),
        set(&[
            "at",
            "releaseId",
            "serviceName",
            "placementKey",
            "level",
            "source",
            "message",
        ])
    );

    // Absent halves are left out, never sent as null (the schema's keys are
    // optional, not nullable).
    let empty = serde_json::to_value(IngestBatch::default()).unwrap();
    assert_eq!(empty, serde_json::json!({}));
    assert!(IngestBatch::default().is_empty());
}

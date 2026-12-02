//! The fleet control API (the protocol in the hosting plan's "Protocol:
//! control plane to VM fleet"), served on every host.
//!
//! The control plane has one `HOSTING_FLEET_URL`, which reaches any one
//! site's agent. That agent answers for its own site and forwards the rest:
//! a `PUT` to the site its body names, a `GET`/`POST`/`DELETE` of a release
//! it does not hold to each other site until one knows it, and
//! `GET /v1/services` gathers every site's list. Forwarded requests carry
//! `x-iwh-peer: 1` and the same bearer, and a request carrying it is never
//! forwarded again, so nothing loops.
//!
//! `GET /v1/services` answers 502 when any site cannot be asked: the control
//! plane's reaper deletes releases it does not know, and an incomplete list
//! must not look like a complete one.
//!
//! Runs follow their release: a `POST .../runs` or a `GET .../runs/:run` for
//! a release this host does not hold is asked of the other sites the same
//! way. A run of a release this host holds but whose id it has not seen is a
//! 404 answered here.

use std::io::Read;
use std::sync::Arc;
use std::time::Duration;

use iwh_proto::control::{
    Accepted, DeleteRequest, ErrorBody, ReleaseSpec, ReleaseState, ReleaseStatus, ReleaseSummary,
    RunRequest, RunStatus, ScaleRequest, Scaling, ServicesResponse, Site, SitesResponse,
};

use crate::auth::bearer_ok;
use crate::config::SiteConfig;
use crate::fleet::{Fleet, FleetError};
use crate::http::HttpClient;
use crate::store::ReleaseKey;

pub const PEER_HEADER: &str = "x-iwh-peer";
const MAX_BODY: u64 = 1024 * 1024;

/// What this host holds, as the control API sees it. [`Fleet`] in the
/// agent; a table in tests.
pub trait Releases: Send + Sync {
    fn site(&self) -> &str;
    fn put(&self, key: ReleaseKey, spec: ReleaseSpec) -> Result<ReleaseState, FleetError>;
    fn status(&self, key: &ReleaseKey) -> Option<ReleaseStatus>;
    fn scale(&self, key: &ReleaseKey, scaling: Scaling) -> Result<(), FleetError>;
    fn delete(
        &self,
        key: &ReleaseKey,
        drain_seconds: Option<u32>,
    ) -> Result<ReleaseState, FleetError>;
    fn list(&self) -> Vec<ReleaseSummary>;
    /// Start a run, or answer the one its id names (flag: started now).
    fn run(&self, key: &ReleaseKey, request: RunRequest) -> Result<(RunStatus, bool), FleetError>;
    fn run_status(&self, key: &ReleaseKey, run_id: &str) -> Result<RunStatus, FleetError>;
}

impl Releases for Arc<Fleet> {
    fn site(&self) -> &str {
        Fleet::site(self)
    }
    fn put(&self, key: ReleaseKey, spec: ReleaseSpec) -> Result<ReleaseState, FleetError> {
        Fleet::put(self, key, spec)
    }
    fn status(&self, key: &ReleaseKey) -> Option<ReleaseStatus> {
        Fleet::status(self, key)
    }
    fn scale(&self, key: &ReleaseKey, scaling: Scaling) -> Result<(), FleetError> {
        Fleet::scale(self, key, scaling)
    }
    fn delete(
        &self,
        key: &ReleaseKey,
        drain_seconds: Option<u32>,
    ) -> Result<ReleaseState, FleetError> {
        Fleet::delete(self, key, drain_seconds)
    }
    fn list(&self) -> Vec<ReleaseSummary> {
        Fleet::list(self)
    }
    fn run(&self, key: &ReleaseKey, request: RunRequest) -> Result<(RunStatus, bool), FleetError> {
        Fleet::run(self, key, request)
    }
    fn run_status(&self, key: &ReleaseKey, run_id: &str) -> Result<RunStatus, FleetError> {
        Fleet::run_status(self, key, run_id)
    }
}

/// An answer: status and a JSON body, if any.
#[derive(Debug, Clone, PartialEq)]
pub struct Answer {
    pub status: u16,
    pub body: Option<Vec<u8>>,
}

impl Answer {
    fn json(status: u16, value: &impl serde::Serialize) -> Self {
        Self {
            status,
            body: serde_json::to_vec(value).ok(),
        }
    }
    fn empty(status: u16) -> Self {
        Self { status, body: None }
    }
    fn error(status: u16, message: impl Into<String>) -> Self {
        Self::json(
            status,
            &ErrorBody {
                error: message.into(),
            },
        )
    }
    fn from_fleet(e: FleetError) -> Self {
        let status = match e {
            FleetError::BadRequest(_) => 400,
            FleetError::Conflict(_) => 409,
            FleetError::NotFound | FleetError::NoSuchRun => 404,
            FleetError::Unavailable(_) => 503,
        };
        Self::error(status, e.to_string())
    }
}

pub struct ControlApi<R: Releases> {
    pub local: R,
    pub sites: Vec<SiteConfig>,
    pub fleet_token: String,
    pub peers: Arc<dyn HttpClient>,
}

enum Route {
    Sites,
    Services,
    Release(ReleaseKey),
    Scale(ReleaseKey),
    Runs(ReleaseKey),
    Run(ReleaseKey, String),
}

fn route(path: &str) -> Option<Result<Route, ()>> {
    let path = path.split('?').next().unwrap_or(path);
    let parts: Vec<&str> = path.trim_end_matches('/').split('/').collect();
    let key = |service: &str, release: &str| ReleaseKey::new(service, release).ok_or(());
    Some(match parts.as_slice() {
        ["", "v1", "sites"] => Ok(Route::Sites),
        ["", "v1", "services"] => Ok(Route::Services),
        ["", "v1", "services", service, "releases", release] => {
            key(service, release).map(Route::Release)
        }
        ["", "v1", "services", service, "releases", release, "scale"] => {
            key(service, release).map(Route::Scale)
        }
        ["", "v1", "services", service, "releases", release, "runs"] => {
            key(service, release).map(Route::Runs)
        }
        [
            "",
            "v1",
            "services",
            service,
            "releases",
            release,
            "runs",
            run,
        ] => {
            if crate::store::valid_name(run) {
                key(service, release).map(|k| Route::Run(k, (*run).to_owned()))
            } else {
                Err(())
            }
        }
        _ => return None,
    })
}

fn parse<T: serde::de::DeserializeOwned>(body: &[u8]) -> Result<T, Answer> {
    serde_json::from_slice(body).map_err(|e| Answer::error(400, format!("invalid body: {e}")))
}

impl<R: Releases> ControlApi<R> {
    /// Handle one request. `authorization` is the raw header; `from_peer`
    /// says the request came from another site's agent.
    pub fn dispatch(
        &self,
        method: &str,
        path: &str,
        authorization: Option<&str>,
        from_peer: bool,
        body: &[u8],
    ) -> Answer {
        if !bearer_ok(authorization, &self.fleet_token) {
            return Answer::error(401, "unauthorized");
        }
        let route = match route(path) {
            None => return Answer::error(404, "not found"),
            Some(Err(())) => return Answer::error(400, "invalid service, release or run name"),
            Some(Ok(route)) => route,
        };
        let result = match (method, route) {
            ("GET", Route::Sites) => Ok(Answer::json(
                200,
                &SitesResponse {
                    sites: self
                        .sites
                        .iter()
                        .map(|s| s.site.clone())
                        .collect::<Vec<Site>>(),
                },
            )),
            ("GET", Route::Services) => Ok(self.services(from_peer)),
            ("PUT", Route::Release(key)) => self.put(key, path, from_peer, body),
            ("GET", Route::Release(key)) => Ok(match self.local.status(&key) {
                Some(status) => Answer::json(200, &status),
                None => self.find(method, path, from_peer, None),
            }),
            ("POST", Route::Scale(key)) => {
                parse::<ScaleRequest>(body).map(|req| match self.local.scale(&key, req.scaling) {
                    Ok(()) => Answer::empty(204),
                    Err(FleetError::NotFound) => self.find(method, path, from_peer, Some(body)),
                    Err(e) => Answer::from_fleet(e),
                })
            }
            ("DELETE", Route::Release(key)) => {
                let req = if body.iter().all(u8::is_ascii_whitespace) {
                    Ok(DeleteRequest::default())
                } else {
                    parse::<DeleteRequest>(body)
                };
                req.map(|req| match self.local.delete(&key, req.drain_seconds) {
                    Ok(state) => Answer::json(202, &Accepted { state }),
                    Err(FleetError::NotFound) => self.find(method, path, from_peer, Some(body)),
                    Err(e) => Answer::from_fleet(e),
                })
            }
            ("POST", Route::Runs(key)) => {
                parse::<RunRequest>(body).map(|req| match self.local.run(&key, req) {
                    Ok((status, started)) => Answer::json(if started { 202 } else { 200 }, &status),
                    Err(FleetError::NotFound) => self.find(method, path, from_peer, Some(body)),
                    Err(e) => Answer::from_fleet(e),
                })
            }
            ("GET", Route::Run(key, run_id)) => Ok(match self.local.run_status(&key, &run_id) {
                Ok(status) => Answer::json(200, &status),
                Err(FleetError::NotFound) => self.find(method, path, from_peer, None),
                Err(e) => Answer::from_fleet(e),
            }),
            _ => Ok(Answer::error(405, "method not allowed")),
        };
        result.unwrap_or_else(|answer| answer)
    }

    fn put(
        &self,
        key: ReleaseKey,
        path: &str,
        from_peer: bool,
        body: &[u8],
    ) -> Result<Answer, Answer> {
        let spec: ReleaseSpec = parse(body)?;
        if spec.site == self.local.site() {
            return Ok(match self.local.put(key, spec) {
                Ok(state) => Answer::json(202, &Accepted { state }),
                Err(e) => Answer::from_fleet(e),
            });
        }
        if from_peer {
            return Ok(Answer::error(
                400,
                format!("this host is site {}", self.local.site()),
            ));
        }
        let Some(peer) = self.peer_url(&spec.site) else {
            return Ok(Answer::error(400, format!("unknown site {:?}", spec.site)));
        };
        Ok(self.forward(&peer, "PUT", path, Some(body)))
    }

    fn peer_url(&self, site: &str) -> Option<String> {
        self.sites
            .iter()
            .find(|s| s.site.id == site && s.site.id != self.local.site())
            .and_then(|s| s.control_url.clone())
    }

    fn peers(&self) -> impl Iterator<Item = &str> {
        self.sites
            .iter()
            .filter(|s| s.site.id != self.local.site())
            .filter_map(|s| s.control_url.as_deref())
    }

    fn forward(&self, base: &str, method: &str, path: &str, body: Option<&[u8]>) -> Answer {
        let url = format!("{}{path}", base.trim_end_matches('/'));
        let bearer = format!("Bearer {}", self.fleet_token);
        let headers = [("authorization", bearer.as_str()), (PEER_HEADER, "1")];
        match self
            .peers
            .send(method, &url, &headers, body.map(<[u8]>::to_vec))
        {
            Ok((status, body)) => Answer {
                status,
                body: (!body.is_empty()).then_some(body),
            },
            Err(e) => Answer::error(502, format!("another site did not answer: {e}")),
        }
    }

    /// Ask each other site for a release this host does not hold.
    fn find(&self, method: &str, path: &str, from_peer: bool, body: Option<&[u8]>) -> Answer {
        if from_peer {
            return Answer::error(404, "no such release");
        }
        let mut unreachable = false;
        for peer in self.peers() {
            let answer = self.forward(peer, method, path, body);
            match answer.status {
                404 => {}
                502 => unreachable = true,
                _ => return answer,
            }
        }
        if unreachable {
            Answer::error(502, "a site that may hold this release did not answer")
        } else {
            Answer::error(404, "no such release")
        }
    }

    fn services(&self, from_peer: bool) -> Answer {
        let mut releases = self.local.list();
        if !from_peer {
            for peer in self.peers() {
                let answer = self.forward(peer, "GET", "/v1/services", None);
                let list = (answer.status == 200)
                    .then(|| {
                        answer
                            .body
                            .as_deref()
                            .and_then(|b| serde_json::from_slice::<ServicesResponse>(b).ok())
                    })
                    .flatten();
                match list {
                    Some(list) => releases.extend(list.releases),
                    None => {
                        return Answer::error(
                            502,
                            "a site did not answer; the list would be incomplete",
                        );
                    }
                }
            }
        }
        releases.sort_by(|a, b| {
            (&a.service, &a.release, &a.site).cmp(&(&b.service, &b.release, &b.site))
        });
        Answer::json(200, &ServicesResponse { releases })
    }
}

/// Serve the control API until the server is unblocked.
pub fn serve<R: Releases + 'static>(api: Arc<ControlApi<R>>, server: Arc<tiny_http::Server>) {
    for mut request in server.incoming_requests() {
        let api = api.clone();
        std::thread::spawn(move || {
            let header = |name: &'static str| {
                request
                    .headers()
                    .iter()
                    .find(|h| h.field.equiv(name))
                    .map(|h| h.value.as_str().to_owned())
            };
            let authorization = header("authorization");
            let from_peer = header(PEER_HEADER).as_deref() == Some("1");
            let method = request.method().as_str().to_owned();
            let path = request.url().to_owned();
            let mut body = Vec::new();
            let read = request
                .as_reader()
                .take(MAX_BODY + 1)
                .read_to_end(&mut body);
            let answer = if read.is_err() {
                Answer::error(400, "could not read the body")
            } else if body.len() as u64 > MAX_BODY {
                Answer::error(413, "body too large")
            } else {
                api.dispatch(&method, &path, authorization.as_deref(), from_peer, &body)
            };
            let data = answer.body.unwrap_or_default();
            let mut response = tiny_http::Response::from_data(data).with_status_code(answer.status);
            if let Ok(h) = tiny_http::Header::from_bytes("content-type", "application/json") {
                response.add_header(h);
            }
            let _ = request.respond(response);
        });
    }
}

/// How long a peer has to answer.
pub const PEER_TIMEOUT: Duration = Duration::from_secs(30);

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;
    use std::sync::Mutex;

    use super::*;
    use crate::http::fake::FakeHttp;
    use crate::store::tests::spec;
    use iwh_proto::control::RunState;

    #[derive(Default)]
    struct Table(
        Mutex<BTreeMap<ReleaseKey, (ReleaseSpec, ReleaseState)>>,
        Mutex<BTreeMap<(ReleaseKey, String), RunStatus>>,
    );

    impl Releases for Table {
        fn site(&self) -> &str {
            "lhr-1"
        }
        fn put(&self, key: ReleaseKey, spec: ReleaseSpec) -> Result<ReleaseState, FleetError> {
            self.0
                .lock()
                .unwrap()
                .insert(key, (spec, ReleaseState::Booting));
            Ok(ReleaseState::Booting)
        }
        fn status(&self, key: &ReleaseKey) -> Option<ReleaseStatus> {
            self.0
                .lock()
                .unwrap()
                .get(key)
                .map(|(_, state)| ReleaseStatus {
                    state: *state,
                    message: None,
                    snapshot_id: None,
                    instances: 0,
                })
        }
        fn scale(&self, key: &ReleaseKey, _: Scaling) -> Result<(), FleetError> {
            self.0
                .lock()
                .unwrap()
                .get(key)
                .map(|_| ())
                .ok_or(FleetError::NotFound)
        }
        fn delete(&self, key: &ReleaseKey, _: Option<u32>) -> Result<ReleaseState, FleetError> {
            let mut table = self.0.lock().unwrap();
            let entry = table.get_mut(key).ok_or(FleetError::NotFound)?;
            entry.1 = ReleaseState::Draining;
            Ok(ReleaseState::Draining)
        }
        fn list(&self) -> Vec<ReleaseSummary> {
            self.0
                .lock()
                .unwrap()
                .iter()
                .map(|(k, (s, state))| ReleaseSummary {
                    service: k.service.clone(),
                    release: k.release.clone(),
                    site: s.site.clone(),
                    state: *state,
                })
                .collect()
        }
        fn run(
            &self,
            key: &ReleaseKey,
            request: RunRequest,
        ) -> Result<(RunStatus, bool), FleetError> {
            if !self.0.lock().unwrap().contains_key(key) {
                return Err(FleetError::NotFound);
            }
            let mut runs = self.1.lock().unwrap();
            let id = (key.clone(), request.run_id.clone());
            if let Some(seen) = runs.get(&id) {
                return Ok((seen.clone(), false));
            }
            let status = RunStatus {
                run_id: request.run_id.clone(),
                state: if request.run_id.starts_with("busy") {
                    RunState::Skipped
                } else {
                    RunState::Running
                },
                exit_code: None,
                message: None,
                started_at: "2026-12-02T15:00:00.000Z".into(),
                finished_at: None,
            };
            runs.insert(id, status.clone());
            Ok((status, true))
        }
        fn run_status(&self, key: &ReleaseKey, run_id: &str) -> Result<RunStatus, FleetError> {
            if !self.0.lock().unwrap().contains_key(key) {
                return Err(FleetError::NotFound);
            }
            self.1
                .lock()
                .unwrap()
                .get(&(key.clone(), run_id.to_owned()))
                .cloned()
                .ok_or(FleetError::NoSuchRun)
        }
    }

    fn site(id: &str, control: Option<&str>) -> SiteConfig {
        SiteConfig {
            site: Site {
                id: id.into(),
                label: id.into(),
                country: "GB".into(),
                lat: 0.0,
                lon: 0.0,
                metro: None,
                workers_placement: None,
                origin: format!("https://{id}.fleet.example.net"),
            },
            control_url: control.map(Into::into),
        }
    }

    fn api(peers: FakeHttp) -> (ControlApi<Table>, Arc<FakeHttp>) {
        let peers = Arc::new(peers);
        (
            ControlApi {
                local: Table::default(),
                sites: vec![
                    site("lhr-1", None),
                    site("ams-1", Some("https://control-ams-1.example.net/")),
                ],
                fleet_token: "fleet-secret".into(),
                peers: peers.clone(),
            },
            peers,
        )
    }

    const AUTH: Option<&str> = Some("Bearer fleet-secret");

    fn body<T: serde::de::DeserializeOwned>(answer: &Answer) -> T {
        serde_json::from_slice(answer.body.as_deref().unwrap()).unwrap()
    }

    #[test]
    fn every_route_needs_the_bearer() {
        let (api, peers) = api(FakeHttp::new(|_, _, _| {
            Ok((200, b"{\"releases\":[]}".to_vec()))
        }));
        for (method, path) in [
            ("GET", "/v1/sites"),
            ("GET", "/v1/services"),
            ("DELETE", "/v1/services/a/releases/b"),
        ] {
            assert_eq!(api.dispatch(method, path, None, false, b"").status, 401);
            assert_eq!(
                api.dispatch(method, path, Some("Bearer nope"), false, b"")
                    .status,
                401
            );
        }
        assert!(peers.sent().is_empty());
        let sites: SitesResponse = body(&api.dispatch("GET", "/v1/sites", AUTH, false, b""));
        assert_eq!(sites.sites.len(), 2);
    }

    #[test]
    fn a_release_for_this_site_is_held_here() {
        let (api, peers) = api(FakeHttp::new(|_, _, _| Ok((404, Vec::new()))));
        let put = serde_json::to_vec(&spec("lhr-1")).unwrap();
        let path = "/v1/services/iw-shop-main-web/releases/r1";
        let answer = api.dispatch("PUT", path, AUTH, false, &put);
        assert_eq!(answer.status, 202);
        assert_eq!(body::<Accepted>(&answer).state, ReleaseState::Booting);
        assert_eq!(api.dispatch("GET", path, AUTH, false, b"").status, 200);
        let scale = format!(
            "{{\"scaling\":{}}}",
            serde_json::to_string(&spec("lhr-1").scaling).unwrap()
        );
        assert_eq!(
            api.dispatch(
                "POST",
                &format!("{path}/scale"),
                AUTH,
                false,
                scale.as_bytes()
            )
            .status,
            204
        );
        let answer = api.dispatch("DELETE", path, AUTH, false, b"");
        assert_eq!(
            (answer.status, body::<Accepted>(&answer).state),
            (202, ReleaseState::Draining)
        );
        assert_eq!(
            api.dispatch("DELETE", path, AUTH, false, b"{\"drainSeconds\":5}")
                .status,
            202
        );
        assert!(peers.sent().is_empty());
        assert_eq!(
            api.dispatch("GET", "/v1/services/../releases/r1", AUTH, false, b"")
                .status,
            400
        );
        assert_eq!(api.dispatch("PATCH", path, AUTH, false, b"").status, 405);
        assert_eq!(api.dispatch("PUT", path, AUTH, false, b"{").status, 400);
    }

    #[test]
    fn other_sites_are_reached_through_their_agent_once() {
        let (api, peers) = api(FakeHttp::new(|method, _, _| match method {
            "PUT" => Ok((202, b"{\"state\":\"booting\"}".to_vec())),
            "GET" => Ok((
                200,
                b"{\"state\":\"ready\",\"message\":null,\"snapshotId\":\"s\",\"instances\":1}"
                    .to_vec(),
            )),
            _ => Ok((404, Vec::new())),
        }));
        let put = serde_json::to_vec(&spec("ams-1")).unwrap();
        let path = "/v1/services/iw-shop-main-web/releases/r1";
        assert_eq!(api.dispatch("PUT", path, AUTH, false, &put).status, 202);
        assert_eq!(api.dispatch("GET", path, AUTH, false, b"").status, 200);
        assert_eq!(api.dispatch("DELETE", path, AUTH, false, b"").status, 404);
        let sent = peers.sent();
        assert_eq!(sent.len(), 3);
        assert_eq!(
            sent[0].1,
            "https://control-ams-1.example.net/v1/services/iw-shop-main-web/releases/r1"
        );
        assert!(sent[0].2.contains(&("x-iwh-peer".into(), "1".into())));
        assert!(
            sent[0]
                .2
                .contains(&("authorization".into(), "Bearer fleet-secret".into()))
        );

        // A peer's request is never forwarded again.
        assert_eq!(api.dispatch("PUT", path, AUTH, true, &put).status, 400);
        assert_eq!(api.dispatch("GET", path, AUTH, true, b"").status, 404);
        assert_eq!(peers.sent().len(), 3);
        let unknown = serde_json::to_vec(&spec("nowhere")).unwrap();
        assert_eq!(api.dispatch("PUT", path, AUTH, false, &unknown).status, 400);
    }

    #[test]
    fn the_service_list_covers_every_site_or_fails() {
        let (api, _) = api(FakeHttp::new(|_, _, _| {
            Ok((200, b"{\"releases\":[{\"service\":\"b\",\"release\":\"r\",\"site\":\"ams-1\",\"state\":\"ready\"}]}".to_vec()))
        }));
        api.local
            .put(ReleaseKey::new("a", "r").unwrap(), spec("lhr-1"))
            .unwrap();
        let list: ServicesResponse = body(&api.dispatch("GET", "/v1/services", AUTH, false, b""));
        let sites: Vec<&str> = list.releases.iter().map(|r| r.site.as_str()).collect();
        assert_eq!(sites, ["lhr-1", "ams-1"]);
        let local: ServicesResponse = body(&api.dispatch("GET", "/v1/services", AUTH, true, b""));
        assert_eq!(local.releases.len(), 1);

        let (down, _) = self::api(FakeHttp::new(|_, _, _| Err("connection refused".into())));
        assert_eq!(
            down.dispatch("GET", "/v1/services", AUTH, false, b"")
                .status,
            502
        );
    }

    #[test]
    fn runs_are_idempotent_by_id_and_follow_their_release() {
        let (api, peers) = api(FakeHttp::new(|method, _, _| {
            match method {
            "POST" => Ok((
                202,
                b"{\"runId\":\"m2\",\"state\":\"running\",\"exitCode\":null,\"message\":null,\"startedAt\":\"x\",\"finishedAt\":null}".to_vec(),
            )),
            _ => Ok((404, Vec::new())),
        }
        }));
        let put = serde_json::to_vec(&spec("lhr-1")).unwrap();
        let release = "/v1/services/iw-shop-main-nightly/releases/r1";
        assert_eq!(api.dispatch("PUT", release, AUTH, false, &put).status, 202);
        let runs = format!("{release}/runs");
        let run =
            |id: &str| format!("{{\"runId\":\"{id}\",\"command\":null,\"timeoutSeconds\":60}}");

        let first = api.dispatch("POST", &runs, AUTH, false, run("m1").as_bytes());
        assert_eq!(first.status, 202);
        assert_eq!(body::<RunStatus>(&first).state, RunState::Running);
        // The same id again starts nothing and answers the same run.
        let again = api.dispatch("POST", &runs, AUTH, false, run("m1").as_bytes());
        assert_eq!(again.status, 200);
        assert_eq!(body::<RunStatus>(&again).run_id, "m1");
        // A run refused for another still going is recorded skipped (a 409
        // would read as a refusal of the request, which it is not).
        let busy = api.dispatch("POST", &runs, AUTH, false, run("busy-m2").as_bytes());
        assert_eq!(busy.status, 202);
        assert_eq!(body::<RunStatus>(&busy).state, RunState::Skipped);

        assert_eq!(
            api.dispatch("GET", &format!("{runs}/m1"), AUTH, false, b"")
                .status,
            200
        );
        // An unknown run of a release held here is not asked of other sites.
        assert_eq!(
            api.dispatch("GET", &format!("{runs}/nope"), AUTH, false, b"")
                .status,
            404
        );
        assert!(peers.sent().is_empty());
        assert_eq!(
            api.dispatch("GET", &format!("{runs}/.hidden"), AUTH, false, b"")
                .status,
            400
        );
        assert_eq!(api.dispatch("POST", &runs, AUTH, false, b"{}").status, 400);
        assert_eq!(api.dispatch("POST", &runs, None, false, b"").status, 401);

        // A release held elsewhere: the run is asked of the other site.
        let elsewhere = "/v1/services/iw-shop-main-nightly/releases/r2/runs";
        let answer = api.dispatch("POST", elsewhere, AUTH, false, run("m2").as_bytes());
        assert_eq!(answer.status, 202);
        assert_eq!(peers.sent().len(), 1);
        assert_eq!(
            api.dispatch("POST", elsewhere, AUTH, true, run("m2").as_bytes())
                .status,
            404
        );
    }
}

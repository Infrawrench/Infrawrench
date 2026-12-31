"""Build the isolated GPUI desktop fixture from the generated application."""

import json
import os
import re
import shutil
import subprocess as sp

from comparison_inputs import HERE, ROOT, replace_once, unique_fields
from organization_settings_fixture import NATIVE_HTTP as ORGANIZATION_SETTINGS_HTTP
from workflow_channel_fixture import isolate_workflow_channel


def fixture(tmp, args, routes, *, preview=False):
    binary_name = "pog_preview" if preview else "pog_parity"
    # Compile a separate executable. Use isolated test data and a faster schedule poll in scene tests.
    compiler = args.compiler.resolve()
    runner = compiler / "target/pog_gpui_runner"
    generated = ROOT / "pog/dist/infrawrench__pog-desktop/main.rs"
    built = generated.stat().st_mtime_ns
    newer = [p for p in (ROOT / "pog/packages").rglob("*.pog") if p.stat().st_mtime_ns > built]
    if newer:
        print(f"Warning: {newer[0].relative_to(ROOT)} is newer than the desktop build. "
              "Rebuild before interpreting these captures.", flush=True)
    modules = tmp / "src/modules"
    shutil.copytree(generated.parent / "modules", modules)
    shutil.copytree(generated.parent / "js", tmp / "js")

    def edit_module(name, old, new):
        path = modules / f"infrawrench_pog_{name}.rs"
        path.write_text(replace_once(path.read_text(), old, new))

    src = generated.read_text()
    # Link only the synthetic store, including when testing local accounts.
    for operation in ("get", "set", "delete"):
        fn = operation + "_generic_password"
        src = replace_once(src, "security_framework::passwords::" + fn, "crate::fixture_vault::" + fn)
    if "security_framework::" in src:
        raise RuntimeError("Unisolated Keychain call in the comparison build")
    src += "\nmod fixture_vault;\n"
    if args.scene and "workflows" in routes:
        edit_module("ui_workspace_workflows", "sleep(30000f64);", "sleep(250f64);")
    src = replace_once(
        src,
        "fn main() {",
        """fn fixture_router() -> &'static pog_std::Router {
        static INSTANCE: std::sync::OnceLock<pog_std::Router> = std::sync::OnceLock::new();
        INSTANCE.get_or_init(|| pog_std::createRouter("Infrawrench"))
    }

fn main() {
    if std::env::var_os("CHECK_CHAT").is_some() {
        let data = __pkg_infrawrench_pog_ui_components_chat_model::readHistory("fixture".into(), "fixture".into(), "example".into());
        let result = __pkg_infrawrench_pog_ui_components_chat_model::conversationView(data,"example".into());
        let transcript: serde_json::Value = serde_json::from_str(&result).unwrap();
        assert_eq!(transcript["rows"].as_array().map(Vec::len), Some(2), "chat transcript: {transcript}");
        assert_eq!(transcript["rows"][0]["text"], "hai :3");
        assert_eq!(transcript["rows"][1]["parts"][1]["text"], "I can look through your infrastructure, query costs, or set up a workflow.");
        assert_eq!(transcript["rows"][1]["parts"][0]["text"], "Hai! :3 What can I help you with today?");
    }""",
    )
    # Keep link clicks in the synthetic process. Exercise URL validation and
    # all the actual button handlers up to the OS browser handoff.
    if args.scene:
        start = src.index('    let mut open = if cfg!(target_os = "macos") {', src.index("pub fn openExternalUrl("))
        src = src[:start] + """
    let path = std::path::Path::new(&homeDir()).join("browser-target");
    std::fs::write(path, url).is_ok()""" + src[src.index("\n}", start):]
    # Start the test instance without deep-link forwarding or telemetry.
    src = replace_once(src, "    crate::pog_std::web_auth::forward_callback();", "")
    src = replace_once(src, "    let mut _telemetry = { spawn_task(move || { reportTelemetry() }) };", "")
    src = replace_once(src, 'let mut router = createRouter(crate::pog_std::__text("Infrawrench"));',
                       "let router = fixture_router().clone();\n    router.replace(std::env::args().nth(1).unwrap());")
    edit_module("ui", "restoreDesktop(login.get())",
                'std::env::var("PARITY_FIXTURE").unwrap_or_default()')
    edit_module("ui_state_workspace", "{ loadSavedOrgId() }", '{ "fixture".to_string() }')
    edit_module("ui_state_workspace", "let mut choice = onboardingChoice();",
                'let choice = "local".to_string();')
    dashboards = "loadDashboards(crate::pog_std::__text(&initOrg[..]), crate::pog_std::__text(&initToken[..]))"
    edit_module("ui_workspace_session", dashboards,
                'if std::env::var_os("PARITY_DASHBOARD").is_some() { ' + dashboards + ' } else { vec![] }')

    # No requests to external services from fixture sessions.
    responses = json.loads(
        (HERE / "organization.json").read_text(), object_pairs_hook=unique_fields
    )
    # Only the loopback server may receive the fixture's streaming request.
    event_header = re.search(r"pub fn httpPostEvents\([^{]+\{", src)
    if not event_header:
        raise ValueError("Cannot isolate the chat transport")
    # No fixture subscription may reach a cloud runner.
    src = replace_once(src, 'http_events("GET", url.as_ref(), bearer.as_ref(), "", timeout, receive);',
        '''let mut receive = receive;
    receive("run-finished".into(), r#"{"passed":true}"#.into(), false, false);
    receive(String::new(), String::new(), true, false);''')
    src = src[:event_header.end()] + """
        let url = format!("http://127.0.0.1:{}/messages",
            std::env::var("CHAT_PORT").unwrap().parse::<u16>().unwrap());
        let url = url.as_str();
    """ + src[event_header.end():]
    src = replace_once(
        src,
        "let u = url.trim();",
        """if url == "fixture-avatar" {
            return std::sync::Arc::new(gpui::Image::from_bytes(gpui::ImageFormat::Svg,
                br#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 56 56"><circle cx="28" cy="28" r="28" fill="teal"/></svg>"#.to_vec()));
        }
        let u = url.trim();""",
    )
    # A typed status response uses the same closed fixture transport. No
    # headers, request bodies, outputs or real credentials enter the log.
    # The typed client and httpGet share the same synthetic GET routes.
    # An undeclared path must remain a 404, including on an isolated host.
    get_paths = "|".join(json.dumps(path) for path in responses if not path.startswith("/api/"))
    full = re.search(r"pub fn httpResponse\([^{]+\{", src)
    stop = src.index("\n}", full.end())
    orgs = """
        if method.as_ref() == "GET" && url.as_ref().ends_with("/api/auth/orgs") {
            let memberships = serde_json::json!([{"id":"fixture","displayName":"Example","role":"admin"}]);
            return serde_json::json!({"status":200, "body":memberships.to_string()}).to_string();
        }
    """
    src = src[:full.end()] + orgs + ORGANIZATION_SETTINGS_HTTP + """
        if let Some((_, route)) = url.as_ref().split_once("/api/") {
            let reply = match (method.as_ref(),route) {
                ("POST","org/fixture/team/roles" | "profile/email-change") => Some(httpPost(url.as_ref(),"",body.as_ref())),
                ("GET","org/fixture/agent-links" | "org/fixture/agent-registrations") => Some(httpGet(url.as_ref(),"")),
                ("GET","org/fixture/github/status" | "org/fixture/github/repos")
                    if std::env::var_os("CHECK_TRIGGERS").is_some() => Some(httpGet(url.as_ref(),"")),
                ("GET","org/fixture/products" | "org/fixture/change-freezes") => Some(httpGet(url.as_ref(),"")),
                ("POST","org/fixture/change-freezes" | "org/fixture/change-freezes/freeze-1/end") => Some(httpPost(url.as_ref(),"",body.as_ref())),
                ("DELETE","org/fixture/change-freezes/freeze-1") => Some(httpDelete(url.as_ref(),"")),
                ("GET","push/devices" | "org/fixture/push/recipients") => Some("[]".to_string()),
                ("PUT","org/fixture/alert-email/settings" | "org/fixture/push/preferences" |
                    "org/fixture/digest" | "org/fixture/quotas/settings") => Some(httpPut(url.as_ref(),"",body.as_ref())),
                ("POST","org/fixture/digest/recipients") => Some(httpPost(url.as_ref(),"",body.as_ref())),
                ("POST","org/fixture/ai-attribution/sources" | "org/fixture/ai-attribution/dimensions") => Some(httpPost(url.as_ref(),"",body.as_ref())),
                ("GET",path) if path.starts_with("org/fixture/config/export?sections=") => Some(httpGet(url.as_ref(),"")),
                ("POST","org/fixture/config/plan" | "org/fixture/config/apply") => Some(httpPost(url.as_ref(),"",body.as_ref())),
                ("PUT","org/fixture/hosting/settings" | "org/fixture/products" | "org/fixture/tag-keys/settings" | "org/fixture/git/namespace" | "org/fixture/git/settings") => Some(httpPut(url.as_ref(),"",body.as_ref())),
                ("PATCH","org/fixture/team/roles/role-reviewer" | "org/fixture/agent-registrations/agent-a" | "profile") => Some(httpPatch(url.as_ref(),"",body.as_ref())),
                ("DELETE","org/fixture/team/roles/role-reviewer") => Some(httpDelete(url.as_ref(),"")),
                _ => None,
            };
            if let Some(data) = reply {
                return serde_json::json!({"status":200,"body":data}).to_string();
            }
        }
        if method.as_ref() == "GET" && url.as_ref().ends_with("/team/invitations")
            && std::path::Path::new(&homeDir()).join("team-invitations-offline").exists() {
            let data = serde_json::json!({"error":"Could not load invitations"});
            return serde_json::json!({"status":503,"body":data.to_string()}).to_string();
        }
        if method.as_ref() == "GET" && url.as_ref().ends_with("/team/permissions")
            && std::path::Path::new(&homeDir()).join("role-catalog-offline").exists() {
            let data = serde_json::json!({"message":"Role permissions unavailable"});
            return serde_json::json!({"status":503,"body":data.to_string()}).to_string();
        }
        if method.as_ref() == "GET" && url.as_ref().ends_with("/dashboards/role-defaults")
            && std::path::Path::new(&homeDir()).join("role-dashboards-hidden").exists() {
            std::fs::write(std::path::Path::new(&homeDir()).join("role-dashboard-denied"),"").unwrap();
            return serde_json::json!({"status":403,"body":""}).to_string();
        }
        if url.as_ref().ends_with("/api/profile") && method.as_ref() == "GET" {
            let offline = std::path::Path::new(&homeDir()).join("offline").exists();
            let status = if offline { 503 } else { 200 };
            return serde_json::json!({"status":status,"body":httpGet(url.as_ref(),"")}).to_string();
        }
        if url.as_ref().ends_with("/api/profile") && method.as_ref() == "DELETE" {
            std::fs::write(std::path::Path::new(&homeDir()).join("unexpected-deletion"),"").unwrap();
            return serde_json::json!({"status":403,"body":""}).to_string();
        }
        if let Some((_, route)) = url.as_ref().split_once("/api/profile/") {
            match (method.as_ref(), route) {
                ("GET", "mfa" | "sessions" | "deletion-preview") => {
                    return serde_json::json!({"status":200,"body":httpGet(url.as_ref(),"")}).to_string();
                }
                ("POST", "email-change/confirm") => {
                    let code:serde_json::Value = serde_json::from_str(body.as_ref()).unwrap();
                    let dir = std::path::PathBuf::from(homeDir());
                    if code != serde_json::json!({"code":"012345"}) {
                        let error = serde_json::json!({"error":"Code rejected"});
                        return serde_json::json!({"status":400,"body":error.to_string()}).to_string();
                    }
                    let request:serde_json::Value = serde_json::from_str(&std::fs::read_to_string(dir.join("email.json")).unwrap()).unwrap();
                    let confirmed = serde_json::json!({"email":request["newEmail"]});
                    std::fs::write(dir.join("email-confirmed.json"),confirmed.to_string()).unwrap();
                    return serde_json::json!({"status":200,"body":confirmed.to_string()}).to_string();
                }
                ("POST", "mfa") => {
                    let factor = serde_json::json!({"factorId":"pending","challengeId":"challenge","secret":"EXAMPLEONLY","qrCode":null});
                    return serde_json::json!({"status":200,"body":factor.to_string()}).to_string();
                }
                ("DELETE", "mfa/pending") => {
                    std::fs::write(std::path::Path::new(&homeDir()).join("cancelled-setup"),"").unwrap();
                    return serde_json::json!({"status":204,"body":""}).to_string();
                }
                _ => {}
            }
        }
        if url.as_ref().ends_with("/api/org/fixture/cost-centres") && method.as_ref() == "POST" {
            let payload: serde_json::Value = serde_json::from_str(body.as_ref()).unwrap();
            if payload != serde_json::json!({"name":"Platform","parentId":null}) {
                return serde_json::json!({"status":400,"body":"Unexpected cost centre"}).to_string();
            }
            let row = serde_json::json!({"id":"dept","name":"Platform","parentId":null,"description":null});
            std::fs::write(std::path::Path::new(&homeDir()).join("created-centre.json"),row.to_string()).unwrap();
            return serde_json::json!({"status":201,"body":row.to_string()}).to_string();
        }
        if url.as_ref().ends_with("/api/org/fixture/budgets") && method.as_ref() == "POST" {
            std::fs::write(std::path::Path::new(&homeDir()).join("new-budget.json"),body.as_ref()).unwrap();
            return serde_json::json!({"status":200,"body":serde_json::json!({"id":"test-budget"}).to_string()}).to_string();
        }
        if let Ok(file) = std::env::var("PARITY_TOOLS")
            && let Some((_, uri)) = url.as_ref().split_once("/api/org/fixture")
            && let Some(result) = crate::tool_fixture::request(&file,uri,method.as_ref()) {
            return serde_json::json!({"status":200,"body":result}).to_string();
        }
        if method.as_ref()=="GET"
            && let Some((_, suffix)) = url.as_ref().split_once("/api/org/fixture")
            && matches!(suffix.split('?').next().unwrap_or(""), __KNOWN_ORG_GET__) {
            return serde_json::json!({"status":200,"body":httpGet(url.as_ref(),"")}).to_string();
        }
        if method.as_ref() == "POST" && (url.as_ref().ends_with("/api/org/fixture/costs/query")
            || url.as_ref().contains("/api/org/fixture/workflow-approvals/")) {
            return serde_json::json!({"status":200,"body":httpPost(url.as_ref(),"",body.as_ref())}).to_string();
        }
        serde_json::json!({"status":404,"body":""}).to_string()""".replace("__KNOWN_ORG_GET__", get_paths) + src[stop:]
    # Native provider requests (including notices and updates) and remote
    # image requests must not reach the network from a comparison build.
    for signature, result in (
        ("pub fn fetchOnce(input: Json) -> Json {", 'readJson("{}")'),
        ("fn start_public_image(url: &str) -> std::io::Result<std::process::Child> {",
         'Err(std::io::Error::other("fixture image"))'),
    ):
        start = src.index(signature) + len(signature)
        src = src[:start] + "\n    " + result + src[src.index("\n}", start):]
    src = isolate_workflow_channel(src, modules)
    for method in ["Get", "Post", "PostWithTimeout", "Put", "Patch", "Delete"]:
        match = re.search(r"pub fn http" + method + r"\([^{]+\{", src)
        end = src.index("\n}", match.end())
        response = "String::new()"
        if method == "Get":
            cases = []
            for path, data in responses.items():
                uri = path if path.startswith("/api/") else "/api/org/fixture" + path
                if path == "/tag-keys":
                    cases.append(
                        """path if path.ends_with("/tag-keys") => {
                            let mut tags = serde_json::json!(__TAGS__);
                            if let Ok(body) = std::fs::read_to_string(std::path::Path::new(&homeDir()).join("key-settings.json")) {
                                tags["settings"] = serde_json::from_str(&body).unwrap();
                            }
                            tags.to_string()
                        }""".replace("__TAGS__", json.dumps(data))
                    )
                    continue
                if path == "/tag-policy/compliance":
                    cases.append(
                        """path if path.ends_with("/tag-policy/compliance") => {
                            let mut report = serde_json::json!(__REPORT__);
                            if let Ok(body) = std::fs::read_to_string(std::path::Path::new(&homeDir()).join("tags.json")) {
                                report["policy"] = serde_json::from_str(&body).unwrap();
                                report["accounts"][0]["compliant"] = serde_json::json!(6);
                                report["accounts"][0]["score"] = serde_json::json!(60);
                            }
                            report.to_string()
                        }""".replace("__REPORT__", json.dumps(data))
                    )
                    continue
                if path == "/api/profile":
                    cases.append(
                        """path if path.ends_with("/api/profile") && (
                            std::path::Path::new(&homeDir()).join("profile.json").exists() ||
                            std::path::Path::new(&homeDir()).join("email-confirmed.json").exists()
                        ) => {
                            let dir = std::path::PathBuf::from(homeDir());
                            let mut profile:serde_json::Value = serde_json::from_str(r##"__PROFILE__"##).unwrap();
                            if let Ok(saved) = std::fs::read_to_string(dir.join("profile.json")) {
                                let patch:serde_json::Value = serde_json::from_str(&saved).unwrap();
                                profile["firstName"] = patch["firstName"].clone();
                                profile["lastName"] = patch["lastName"].clone();
                            }
                            if let Ok(confirmed) = std::fs::read_to_string(dir.join("email-confirmed.json")) {
                                let change:serde_json::Value = serde_json::from_str(&confirmed).unwrap();
                                profile["email"] = change["email"].clone();
                                profile["emailVerified"] = serde_json::json!(true);
                            }
                            profile.to_string()
                        }""".replace(
                            "__PROFILE__", json.dumps(data)
                        )
                    )
                cases.append(
                    f'path if path.ends_with("{uri}") => r##"{json.dumps(data)}"##.to_owned(),'
                )
            response = (
                """match url.as_ref().split('?').next().unwrap_or("") {
                path if path.ends_with("/cost-centres") && std::path::Path::new(&homeDir()).join("created-centre.json").exists() => {
                    let row = std::fs::read_to_string(std::path::Path::new(&homeDir()).join("created-centre.json")).unwrap();
                    format!("[{row}]")
                }
                path if path.ends_with("/team/me") && std::env::var_os("ALLOCATION_READER").is_some() =>
                    r#"{"permissions":["costs:read","org:settings:read"]}"#.into(),
                path if (path.ends_with("/cost-centres") || path.ends_with("/cost-centres/rules") || path.ends_with("/costs/dimensions")) && std::env::var_os("ALLOCATION").is_some() => {
                    let file = std::path::PathBuf::from(homeDir()).join("allocation.json");
                    let data: serde_json::Value = serde_json::from_slice(&std::fs::read(file).unwrap()).unwrap();
                    let key = url.as_ref().split_once("/api/org/fixture").unwrap().1;
                    data[key].to_string()
                }
                path if path.ends_with("/api/org/fixture/workflow-secrets") => {
                    let root = std::path::PathBuf::from(homeDir());
                    let mut rows = vec![serde_json::json!({"id":"existing","name":"API_TOKEN","hasValue":true})];
                    if root.join("secret-created").exists() && !root.join("secret-deleted").exists() {
                        rows.push(serde_json::json!({"id":"added","name":"stripe.apiKey","hasValue":root.join("secret-set").exists()}));
                    }
                    serde_json::to_string(&rows).unwrap()
                }
                path if path.ends_with("/api/org/fixture/workflows/cloud-one/secrets") =>
                    r#"{"secretIds":["existing"],"secrets":[]}"#.into(),
                path if path.ends_with("/api/org/fixture/workflows/cloud-one/runs") => {
                    let mut runs = vec![
                        serde_json::json!({"id":"older","triggerSource":"budget","status":"success","createdAt":"2026-01-01T00:00:00Z","durationMs":125000}),
                        serde_json::json!({"id":"push","triggerSource":"git","status":"failure","startedAt":"2026-01-02T00:00:00Z","finishedAt":"2026-01-02T00:00:03.400Z","logs":[{"level":"warn","message":"No changes found"}],"error":{"message":"No deployment"},"output":{"changed":false}})
                    ];
                    if std::path::Path::new(&homeDir()).join("cloud-run").exists() {
                        runs.push(serde_json::json!({"id":"fixture","triggerSource":"manual","status":"success","startedAt":"2026-01-03T00:00:00Z","durationMs":41,"logs":[{"message":"42"}]}));
                    }
                    serde_json::to_string(&runs).unwrap()
                }
                path if path.ends_with("/api/org/fixture/workflows") => {
                    let file = std::path::Path::new(&homeDir()).join("cloud-workflow.json");
                    let row = std::fs::read_to_string(file).unwrap_or_else(|_| r#"{"id":"cloud-one","name":"Cloud workflow","source":"infra.log(42)","trigger":{"kind":"manual"},"enabled":true}"#.into());
                    format!("[{}]",row)
                }
                path if path.ends_with("/github/status") && std::env::var_os("CHECK_TRIGGERS").is_some() =>
                    r#"{"configured":true}"#.into(),
                path if path.ends_with("/github/repos") && std::env::var_os("CHECK_TRIGGERS").is_some() =>
                    r#"{"repos":[{"fullName":"example/site","installationId":17,"defaultBranch":"trunk"}]}"#.into(),
                path if path.ends_with("/budgets") && std::env::var_os("CHECK_TRIGGERS").is_some() =>
                    r#"[{"id":"00000000-0000-4000-8000-000000000001","name":"Development","currency":"GBP","amountCents":120000},{"id":"00000000-0000-4000-8000-000000000002","name":"Production","currency":"USD","amountCents":500000}]"#.into(),
                path if path.ends_with("/chat/conversations") && std::path::Path::new(&homeDir()).join("chat-list.json").exists() =>
                    std::fs::read_to_string(std::path::Path::new(&homeDir()).join("chat-list.json")).unwrap(),
                path if path.ends_with("/chat/conversations/created") => r#"{"messages":[]}"#.into(),
                path if path.ends_with("/chat/conversations/example") && std::path::Path::new(&homeDir()).join("chat-history.json").exists() =>
                    std::fs::read_to_string(std::path::Path::new(&homeDir()).join("chat-history.json")).unwrap(),
                path if path.ends_with("/api/profile") && std::env::var_os("AVATAR").is_some() =>
                    r#"{"id":"test-profile","firstName":"Ada","lastName":"Example","email":"ada@example.test","emailVerified":true,"createdAt":"2026-01-01T00:00:00Z","profilePictureUrl":"fixture-avatar"}"#.into(),
                path if path.ends_with("/change-freezes") && std::path::Path::new(&homeDir()).join("freeze.json").exists() => {
                    let root = std::path::PathBuf::from(homeDir());
                    let mut row:serde_json::Value = serde_json::from_str(&std::fs::read_to_string(root.join("freeze.json")).unwrap()).unwrap();
                    row["id"] = serde_json::json!("freeze-1");
                    row["active"] = serde_json::json!(!root.join("ended").exists());
                    serde_json::json!([row]).to_string()
                }
                path if path.ends_with("/agent-links") && std::env::var_os("CHECK_AGENTS").is_some() =>
                    r#"[{"id":"platform-a","platform":"example","label":"Example","effectiveScopes":["accounts:read","resources:read"],"providers":[{"id":"aws","displayName":"AWS"}]}]"#.into(),
                path if path.ends_with("/agent-registrations") && std::env::var_os("CHECK_AGENTS").is_some() =>
                    r#"[{"id":"agent-a","label":"Reports","linkId":"platform-a","scopes":["accounts:read","resources:read"],"providers":[]},{"id":"agent-b","label":"Review"}]"#.into(),
                path if path.ends_with("/git") && std::path::Path::new(&homeDir()).join("git-saved.json").exists() => {
                    let file = std::path::Path::new(&homeDir()).join("git-saved.json");
                    let ns:serde_json::Value = serde_json::from_str(&std::fs::read_to_string(file).unwrap()).unwrap();
                    serde_json::json!({
                        "forgeUrl":"https://example.invalid","namespace":ns,"plan":"free",
                        "usage":{"publicRepositories":1,"privateRepositories":2,"privateStorageBytes":1610612736},
                        "limits":{"includedStorageBytes":1073741824,"privateStorageBytes":2147483648_u64,"privateRepositories":5}
                    }).to_string()
                }
                path if path.ends_with("/git/repositories") && std::path::Path::new(&homeDir()).join("git-saved.json").exists() =>
                    r#"{"repositories":[{"name":"site","visibility":"private","ci":{"status":"passed"},"openBranches":2,"sizeBytes":1048576}]}"#.to_owned(),
                path if path.ends_with("/cost-centres") && std::path::Path::new(&homeDir()).join("removed-scope").exists() => {
                    let file = std::path::Path::new(&homeDir()).join("allocation.json");
                    let data: serde_json::Value = serde_json::from_slice(&std::fs::read(file).unwrap()).unwrap();
                    data["/cost-centres"].to_string()
                }
                path if path.ends_with("/accounts") && std::path::Path::new(&homeDir()).join("removed-scope").exists() =>
                    r#"[{"id":"example","displayName":"Example services"}]"#.to_owned(),
                path if path.ends_with("/cost-visibility") && std::path::Path::new(&homeDir()).join("scope.json").exists() => {
                    let mut row:serde_json::Value = serde_json::from_str(&std::fs::read_to_string(std::path::Path::new(&homeDir()).join("scope.json")).unwrap()).unwrap();
                    row["principalLabel"] = serde_json::json!("Admin");
                    serde_json::json!({"scopes":[row]}).to_string()
                }
                path if path.ends_with("/saved-cost-filters") && std::env::var_os("BUDGET_EDITOR").is_some() => {
                    let file = std::path::PathBuf::from(homeDir()).join("saved-filter.json");
                    if file.exists() { format!("[{}]", std::fs::read_to_string(file).unwrap()) } else { "[]".into() }
                }
                path if path.ends_with("/saved-cost-filters") => r#"[{"id":"filter-a","name":"Production"}]"#.to_owned(),
                path if path.ends_with("/config/export") => {
                    std::fs::write(std::path::Path::new(&homeDir()).join("export-url"),url.as_ref()).unwrap();
                    r#"{"version":1,"budgets":[]}"#.to_string()
                }
                path if path.ends_with("/team/me") && std::env::var_os("READ_ONLY").is_some() => r#"{"permissions":["team:role:read","team:read"]}"#.into(),
                path if path.ends_with("/api/org/fixture/accounts") && std::env::var_os("CHECK_ADD").is_some() => {
                    let dir = std::path::PathBuf::from(homeDir());
                    if dir.join("account-created").exists() {
                        r#"[{"id":"cloud-account","displayName":"Example account","pluginId":"aws"}]"#.into()
                    } else { "[]".into() }
                }
                path if path.ends_with("/api/profile") && std::path::Path::new(&homeDir()).join("offline").exists() => r#"{"error":"Unavailable"}"#.to_string(),
                path if path.ends_with("/billing/status") && std::env::var_os("BILLING_PLAN").is_some() =>
                    std::env::var("BILLING_PLAN").unwrap(),
                path if path.ends_with("/alert-email") && std::path::Path::new(&homeDir()).join("member-picker").exists() =>
                    r#"{"emailAvailable":true,"members":[{"userId":"ada","email":"ada@example.test","name":"Ada"}],"settings":{"externalPolicy":"member-domains","allowedDomains":[]},"memberDomains":["example.test"]}"#.to_string(),
                path if path.ends_with("/workflow-approvals") && std::path::Path::new(&homeDir()).join("decision").exists() => {
                    if std::env::var_os("CHECK_TRIGGERS").is_some() {
                        std::fs::write(std::path::Path::new(&homeDir()).join("inbox-refresh-failed"),"ok").unwrap();
                        return r#"{"error":"Refresh unavailable"}"#.into();
                    }
                    "[]".to_string()
                },
                path if path.ends_with("/products") => std::fs::read_to_string(std::path::Path::new(&homeDir()).join("policy.json")).unwrap_or_else(|_| r#"{"disabled":[]}"#.to_string()),
                """
                + "\n".join(cases)
                + """
                _ => "[]".to_string()
            }"""
            )
        if method in ("Post", "PostWithTimeout"):
            response = """if url.as_ref().ends_with("/api/org/fixture/saved-cost-filters") {
                let mut filter: serde_json::Value = serde_json::from_str(body.as_ref()).unwrap();
                filter["id"] = serde_json::json!("saved-test");
                std::fs::write(std::path::PathBuf::from(homeDir()).join("saved-filter.json"),filter.to_string()).unwrap();
                filter.to_string()
            } else if url.as_ref().contains("/api/org/fixture/cost-centres/rules") {
                let root = std::path::PathBuf::from(homeDir());
                let file = root.join("allocation.json");
                let mut data: serde_json::Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
                let rules = data["/cost-centres/rules"].as_array_mut().unwrap();
                let mut body: serde_json::Value = serde_json::from_str(body.as_ref()).unwrap();
                let result = if url.as_ref().ends_with("/swap") {
                    std::fs::write(root.join("swap.json"),body.to_string()).unwrap();
                    assert_eq!(body,serde_json::json!({"aId":"first","bId":"second"}));
                    rules.swap(0,1);
                    rules[0]["priority"] = 2.into();
                    rules[1]["priority"] = 5.into();
                    serde_json::to_string(rules).unwrap()
                } else {
                    std::fs::write(root.join("add.json"),body.to_string()).unwrap();
                    body["id"] = "created".into();
                    rules.push(body.clone());
                    body.to_string()
                };
                std::fs::write(file,data.to_string()).unwrap();
                result
            } else if url.as_ref().ends_with("/api/org/fixture/accounts") && std::env::var_os("CHECK_ADD").is_some() {
                let data: serde_json::Value = serde_json::from_str(body.as_ref()).unwrap();
                assert!(data == serde_json::json!({"displayName":"Example account","pluginId":"aws","credentials":{
                  "accessKeyId":"fixture-id","secretAccessKey":"fixture-only","region":"us-east-2"
                },"products":["costs"]}), "Unexpected account payload");
                let root = std::path::PathBuf::from(homeDir());
                if !root.join("account-denied").exists() {
                    std::fs::write(root.join("account-denied"),"ok").unwrap();
                    r#"{"error":"Account creation failed"}"#.into()
                } else {
                    std::fs::write(root.join("account-created"),"ok").unwrap();
                    r#"{"id":"cloud-account"}"#.into()
                }
            } else if url.as_ref().ends_with("/api/org/fixture/chat/conversations") {
                let root = std::path::PathBuf::from(homeDir());
                let file = root.join("chat-list.json");
                let mut data: serde_json::Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
                let request: serde_json::Value = serde_json::from_str(body.as_ref()).unwrap();
                data["conversations"].as_array_mut().unwrap().insert(0, serde_json::json!({
                    "id":"created","title":"New chat","model":request["model"],"updatedAt":"2026-01-11T12:00:00Z"
                }));
                std::fs::write(file,data.to_string()).unwrap();
                std::fs::write(root.join("chat-created.json"),request.to_string()).unwrap();
                r#"{"id":"created"}"#.into()
            } else if url.as_ref().ends_with("/api/org/fixture/dashboards/spend/reorder") && std::env::var_os("PARITY_TOOLS").is_some() {
                let file = std::path::PathBuf::from(homeDir()).join("spend-order.json");
                assert!(!file.exists(), "Unexpected duplicate spend reorder");
                std::fs::write(file,body.as_ref()).unwrap();
                r#"{"ok":true}"#.into()
            } else if url.as_ref().ends_with("/api/org/fixture/workflow-secrets") {
                let request: serde_json::Value = serde_json::from_str(body.as_ref()).unwrap();
                if request == serde_json::json!({"name":"REFUSED"}) {
                    std::fs::write(std::path::PathBuf::from(homeDir()).join("secret-refused"),"ok").unwrap();
                    return r#"{"error":"Name taken"}"#.into();
                }
                assert_eq!(request, serde_json::json!({"name":"stripe.apiKey"}));
                std::fs::write(std::path::PathBuf::from(homeDir()).join("secret-created"),"ok").unwrap();
                r#"{"id":"added","name":"stripe.apiKey","hasValue":false}"#.into()
            } else if url.as_ref().ends_with("/api/org/fixture/workflows/cloud-one/run") {
                std::fs::write(std::path::Path::new(&homeDir()).join("cloud-run"),"ok").unwrap();
                r#"{"runId":"fixture","result":{"status":"success","logs":[{"message":"42"}]}}"#.into()
            } else if url.as_ref().ends_with("/change-freezes") {
                std::fs::write(std::path::Path::new(&homeDir()).join("freeze.json"),body.as_ref()).unwrap();
                r#"{"id":"freeze-1"}"#.to_owned()
            } else if url.as_ref().ends_with("/change-freezes/freeze-1/end") {
                std::fs::write(std::path::Path::new(&homeDir()).join("ended"),"").unwrap();
                r#"{"ok":true}"#.to_owned()
            } else if url.as_ref().ends_with("/config/plan") || url.as_ref().ends_with("/config/apply") {
                let applying = url.as_ref().ends_with("/config/apply");
                let path = std::path::PathBuf::from(homeDir());
                std::fs::write(path.join(if applying {"apply.json"} else {"plan.json"}),body.as_ref()).unwrap();
                let mode = jsonField(body.as_ref(),"mode");
                serde_json::json!({
                    "mode": mode, "applied": applying,
                    "changes":[{"section":"budgets","action":"create","key":"Monthly"}],
                    "counts":{"create":1,"update":0,"delete":0,"unchanged":0},
                    "unresolved":[]
                }).to_string()
            } else if url.as_ref().ends_with("/billing/checkout") || url.as_ref().ends_with("/billing/capacity/checkout") || url.as_ref().ends_with("/billing/portal") {
                let path = std::path::PathBuf::from(homeDir());
                std::fs::write(path.join("billing-body"),body.as_ref()).unwrap();
                std::fs::write(path.join("billing-url"),url.as_ref()).unwrap();
                if url.as_ref().ends_with("/billing/portal") {
                    r#"{"error":"Simulated portal stopped"}"#.to_owned()
                } else {
                    r#"{"error":"Simulated checkout stopped"}"#.to_owned()
                }
            } else if url.as_ref().ends_with("/digest/recipients") {
                std::fs::write(std::path::Path::new(&homeDir()).join("add-recipient.json"),body.as_ref()).unwrap();
                body.as_ref().to_owned()
            } else if url.as_ref().ends_with("/api/profile/email-change") {
                std::fs::write(std::path::Path::new(&homeDir()).join("email.json"),body.as_ref()).unwrap();
                r#"{"newEmail":"test@example.test","expiresAt":"2026-12-15T12:00:00Z"}"#.to_owned()
            } else if url.as_ref().ends_with("/ai-attribution/sources") {
                std::fs::write(std::path::Path::new(&homeDir()).join("source.json"),body.as_ref()).unwrap();
                r#"{"id":"proxy"}"#.to_owned()
            } else if url.as_ref().ends_with("/ai-attribution/dimensions") {
                std::fs::write(std::path::Path::new(&homeDir()).join("dimension.json"),body.as_ref()).unwrap();
                body.as_ref().to_owned()
            } else if url.as_ref().ends_with("/team/roles") {
                std::fs::write(std::path::Path::new(&homeDir()).join("created-role.json"),body.as_ref()).unwrap();
                r#"{"id":"created"}"#.to_string()
            } else if url.as_ref().contains("/workflow-approvals/") {
                std::fs::write(std::path::Path::new(&homeDir()).join("decision"),url.as_ref()).unwrap();
                r#"{"id":"review-17","status":"denied"}"#.to_owned()
            } else if url.as_ref().ends_with("/costs/query") {
                r#"__COST_QUERY__"#.to_owned()
            } else if url.as_ref().ends_with("/budgets") {
                std::fs::write(std::path::Path::new(&homeDir()).join("new-budget.json"),body.as_ref()).unwrap();
                r#"{"id":"test-budget"}"#.to_string()
            } else { String::new() }""".replace(
                "__COST_QUERY__", json.dumps(responses["/costs/query"])
            )
        if method == "Patch":
            response = """if url.as_ref().ends_with("/api/org/fixture/chat/conversations/created") {
                let root = std::path::PathBuf::from(homeDir());
                let file = root.join("chat-list.json");
                let mut data: serde_json::Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
                let request: serde_json::Value = serde_json::from_str(body.as_ref()).unwrap();
                data["conversations"][0]["model"] = request["model"].clone();
                std::fs::write(file,data.to_string()).unwrap();
                std::fs::write(root.join("chat-model.json"),request.to_string()).unwrap();
                r#"{"ok":true}"#.to_owned()
            } else if url.as_ref().ends_with("/agent-registrations/agent-a") {
                std::fs::write(std::path::Path::new(&homeDir()).join("agent-edit.json"),body.as_ref()).unwrap();
                r#"{"id":"agent-a"}"#.to_string()
            } else if url.as_ref().ends_with("/team/roles/role-reviewer") {
                std::fs::write(std::path::Path::new(&homeDir()).join("edited-role.json"),body.as_ref()).unwrap();
                r#"{"id":"role-reviewer"}"#.to_string()
            } else if url.as_ref().ends_with("/api/profile") {
                std::fs::write(std::path::Path::new(&homeDir()).join("profile.json"),body.as_ref()).unwrap();
                r#"{"id":"test-profile"}"#.to_string()
            } else { String::new() }"""
        if method == "Delete":
            response = """if url.as_ref().ends_with("/api/org/fixture/workflow-secrets/added") {
                std::fs::write(std::path::PathBuf::from(homeDir()).join("secret-deleted"),"ok").unwrap();
                r#"{"ok":true}"#.into()
            } else if url.as_ref().ends_with("/api/org/fixture/cost-centres/rules/created") {
                let root = std::path::PathBuf::from(homeDir());
                let file = root.join("allocation.json");
                let mut data: serde_json::Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
                let removed = data["/cost-centres/rules"].as_array_mut().unwrap().pop().unwrap();
                std::fs::write(root.join("removed.json"),removed.to_string()).unwrap();
                std::fs::write(file,data.to_string()).unwrap();
                r#"{"ok":true}"#.to_owned()
            } else if let Some((_,id)) = url.as_ref().split_once("/api/org/fixture/chat/conversations/") {
                let root = std::path::PathBuf::from(homeDir());
                let file = root.join("chat-list.json");
                let mut data: serde_json::Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
                data["conversations"].as_array_mut().unwrap().retain(|row| row["id"] != id);
                std::fs::write(file,data.to_string()).unwrap();
                std::fs::write(root.join("chat-archived"),id).unwrap();
                r#"{"ok":true}"#.to_owned()
            } else if url.as_ref().ends_with("/change-freezes/freeze-1") {
                std::fs::remove_file(std::path::Path::new(&homeDir()).join("freeze.json")).unwrap();
                r#"{"ok":true}"#.to_owned()
            } else if url.as_ref().contains("/cost-visibility/") {
                let root = std::path::PathBuf::from(homeDir());
                std::fs::write(root.join("removed-scope"),url.as_ref()).unwrap();
                std::fs::remove_file(root.join("scope.json")).unwrap();
                r#"{"ok":true}"#.to_owned()
            } else if url.as_ref().contains("/team/roles/") {
                std::fs::write(std::path::Path::new(&homeDir()).join("deleted-role"),url.as_ref()).unwrap();
                r#"{"ok":true}"#.to_string()
            } else { String::new() }"""
        if method == "Put":
            response = """if url.as_ref().ends_with("/api/org/fixture/workflow-secrets/added/value") {
                let root = std::path::PathBuf::from(homeDir());
                let request: serde_json::Value = serde_json::from_str(body.as_ref()).unwrap();
                let rotating = root.join("secret-set").exists();
                let expected = if rotating { "second-test-value" } else { "first-test-value" };
                assert!(request == serde_json::json!({"value":expected}));
                std::fs::write(root.join(if rotating { "secret-rotated" } else { "secret-set" }),"ok").unwrap();
                r#"{"id":"added","name":"stripe.apiKey","hasValue":true}"#.into()
            } else if url.as_ref().ends_with("/api/org/fixture/workflows/cloud-one") {
                let dir = std::path::PathBuf::from(homeDir());
                let file = dir.join("cloud-workflow.json");
                let mut body: serde_json::Value = serde_json::from_str(body.as_ref()).unwrap();
                let mut row: serde_json::Value = std::fs::read_to_string(&file).ok()
                    .and_then(|value| serde_json::from_str(&value).ok())
                    .unwrap_or_else(|| serde_json::json!({"id":"cloud-one","name":"Cloud workflow","source":"infra.log(42)","trigger":{"kind":"manual"},"enabled":true}));
                if let Some(value) = body.as_object_mut().unwrap().remove("webhookSecret") {
                    let action = match value.as_str() {
                        Some("first-fixture-signature") => "set",
                        Some("second-fixture-signature") => "rotate",
                        None if value.is_null() => "clear",
                        _ => panic!("Unexpected signing secret request"),
                    };
                    row["hasWebhookSecret"] = serde_json::json!(action != "clear");
                    std::fs::write(dir.join("signing-action"), action).unwrap();
                }
                std::fs::write(dir.join("cloud-save.json"),body.to_string()).unwrap();
                for key in ["source", "name", "trigger", "enabled"] {
                    if let Some(value) = body.get(key) { row[key] = value.clone(); }
                }
                if let Some(metrics) = body.get("metrics") { row["metricDefs"] = metrics.clone(); }
                std::fs::write(file, row.to_string()).unwrap();
                r#"{"id":"cloud-one"}"#.into()
            } else if url.as_ref().ends_with("/alert-email/settings") {
                std::fs::write(std::path::Path::new(&homeDir()).join("email-settings.json"),body.as_ref()).unwrap();
                body.as_ref().to_owned()
            } else if url.as_ref().ends_with("/cost-visibility") {
                let root = std::path::PathBuf::from(homeDir());
                if root.join("removed-scope").exists() && !root.join("scope-rejected.json").exists() {
                    std::fs::write(root.join("scope-rejected.json"),body.as_ref()).unwrap();
                    return r#"{"error":"Could not save scope"}"#.to_string();
                }
                std::fs::write(root.join("scope.json"),body.as_ref()).unwrap();
                body.as_ref().to_owned()
            } else if url.as_ref().ends_with("/git/namespace") || url.as_ref().ends_with("/git/settings") {
                let root = std::path::PathBuf::from(homeDir());
                let file = root.join("git-saved.json");
                let mut ns = if file.exists() {
                    serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap()
                } else { serde_json::json!({"defaultVisibility":"private"}) };
                let input:serde_json::Value = serde_json::from_str(body.as_ref()).unwrap();
                if url.as_ref().ends_with("/git/namespace") {
                    std::fs::write(root.join("git-claim.json"), body.as_ref()).unwrap();
                    ns["slug"] = input["slug"].clone();
                } else {
                    std::fs::write(root.join("git-visibility.json"), body.as_ref()).unwrap();
                    ns["defaultVisibility"] = input["defaultVisibility"].clone();
                }
                std::fs::write(file,ns.to_string()).unwrap();
                ns.to_string()
            } else if url.as_ref().ends_with("/tag-keys/settings") {
                std::fs::write(std::path::Path::new(&homeDir()).join("key-settings.json"),body.as_ref()).unwrap();
                body.as_ref().to_owned()
            } else if url.as_ref().ends_with("/tag-policy") {
                let policy: serde_json::Value = serde_json::from_str(body.as_ref()).unwrap();
                if policy["requiredTags"].as_array().unwrap().iter().any(|row| row["key"] == "rejected") {
                    return r#"{"error":"Tag policy update failed"}"#.to_owned();
                }
                std::fs::write(std::path::Path::new(&homeDir()).join("tags.json"),body.as_ref()).unwrap();
                body.as_ref().to_owned()
            } else if url.as_ref().ends_with("/quotas/settings") {
                std::fs::write(std::path::Path::new(&homeDir()).join("quota.json"),body.as_ref()).unwrap();
                body.as_ref().to_owned()
            } else if url.as_ref().ends_with("/digest") {
                std::fs::write(std::path::Path::new(&homeDir()).join("digest.json"),body.as_ref()).unwrap();
                body.as_ref().to_owned()
            } else if url.as_ref().ends_with("/push/preferences") {
                std::fs::write(std::path::Path::new(&homeDir()).join("push.json"),body.as_ref()).unwrap();
                body.as_ref().to_owned()
            } else if url.as_ref().ends_with("/hosting/settings") {
                let limits:serde_json::Value = serde_json::from_str(body.as_ref()).unwrap();
                let mut settings:serde_json::Value = serde_json::from_str(&httpGet(url.as_ref(),"")).unwrap();
                settings["limits"] = limits;
                std::fs::write(std::path::Path::new(&homeDir()).join("hosting.json"),body.as_ref()).unwrap();
                settings.to_string()
            } else if url.as_ref().ends_with("/products") {
                std::fs::write(std::path::Path::new(&homeDir()).join("policy.json"),body.as_ref()).unwrap();
                body.as_ref().to_owned()
            } else { String::new() }"""
        if method in ("Get", "Put", "Delete", "Post"):
            payload = '""' if method in ("Get", "Delete") else "body.as_ref()"
            response = f"""
            if std::env::var_os("PARITY_DASHBOARD").is_some()
                && let Some((_, path)) = url.as_ref().split_once("/api/org/fixture")
                && let Some(reply) = crate::dashboard_fixture::request(&homeDir(), path, "{method}", {payload}) {{
                return reply;
            }}
            if let Some((_, path)) = url.as_ref().split_once("/api/org/fixture")
                && path.starts_with("/currency") && std::path::Path::new(&homeDir()).join("fx.json").exists() {{
                return crate::currency_fixture::request(&homeDir(), path, "{method}", {payload});
            }}
            """ + response
        response = f"""
            if let Ok(file) = std::env::var("PARITY_TOOLS")
                && let Some((_, uri)) = url.as_ref().split_once("/api/org/fixture")
                && let Some(result) = crate::tool_fixture::request(&file,uri,"{method}") {{
                return result;
            }}
        """ + response
        src = src[: match.end()] + "\n        " + response + src[end:]
    src += "\nmod tool_fixture {\n" + (HERE / "tool_fixture.rs").read_text() + "\n}\n"
    src += "\nmod dashboard_fixture {\n" + (HERE / "dashboard_fixture.rs").read_text() + "\n}\n"
    src += "\nmod currency_fixture {\n" + (HERE / "currency_fixture.rs").read_text() + "\n}\n"
    pdf = "pub fn downloadPdf(url: impl AsRef<str>, bearer: impl AsRef<str>, name: impl AsRef<str>) -> bool {"
    src = replace_once(src, pdf, "#[allow(unreachable_code)]\n" + pdf + """
        if !url.as_ref().contains("/api/org/fixture/dashboards/ops/pdf?tz=") { return false; }
        let dir = std::path::PathBuf::from(homeDir());
        std::fs::write(dir.join("dashboard-download"), name.as_ref()).unwrap();
        return save_download(name.as_ref(), b"%PDF-1.6");
    """)
    picker = "pub fn chooseTextDocumentWithLimit(_accept: impl AsRef<str>, max_bytes: f64) -> Vec<String> {"
    src = replace_once(src, picker, picker + """
        let fixture = std::path::Path::new(&homeDir()).join("currency-fixture.json");
        if fixture.exists() {
            let fx: serde_json::Value = serde_json::from_slice(&std::fs::read(fixture).unwrap()).unwrap();
            return vec!["ok".to_string(), "rates.csv".to_string(), fx["csv"].as_str().unwrap().to_owned()];
        }
    """)
    native_sources = ("fields.m", "web_auth.m", "backdrop.c", "intl.m", "code_editor.m", "textarea.m", "menu.m", "notify.m", "ghostty.sh", "build.rs", "rust-toolchain.toml")
    for f in native_sources:
        source = generated.parent
        if not (source / f).is_file():
            raise RuntimeError(f"Missing {source / f}. Rebuild with the current Pog compiler.")
        shutil.copy(source / f, tmp / f)
    shutil.copy(ROOT / "pog/scripts/fixture-vault.rs", tmp / "src/fixture_vault.rs")
    if args.scene:
        # Centering on an odd-sized display can round the edges independently.
        # Scene tests draw explicitly and never need to activate the test app.
        src = replace_once(
            src,
            "Bounds::centered(None, size(px(1280.0), px(820.0)), cx)",
            "Bounds::new(point(px(40.0), px(40.0)), size(px(1280.0), px(820.0)))",
        )
        src = replace_once(
            src,
            "window_bounds: Some(WindowBounds::Windowed(bounds)),",
            "window_bounds: Some(WindowBounds::Windowed(bounds)), show: false, focus: false,",
        )
        src = src.replace("cx.activate(true);", "")
        with (tmp / "fields.m").open("a") as fields:
            fields.write("\n" + (HERE / "scene-fields.m").read_text())
        src = replace_once(
            src,
            "fn host(window: &Window) -> *mut c_void {",
            "pub(super) fn host(window: &Window) -> *mut c_void {",
        )
        # Test-only access to the slots of this surface. Keep inspection
        # out of the runtime and avoid retaining a second, global registry.
        # Rows and independently rendered components own nested slot tables.
        # Follow their real lifetimes without retaining hidden or closed views.
        slot_fields = "    counts: HashMap<String, usize>,"
        src = replace_once(src, slot_fields, slot_fields +
                           "\n    children: Vec<std::rc::Weak<RefCell<Slots>>>,")
        create = "    ComponentSlots(Rc::new(RefCell::new(Slots { row, ..Slots::default() })))"
        src = replace_once(src, create, """
    let child = ComponentSlots(Rc::new(RefCell::new(Slots { row, ..Slots::default() })));
    CURRENT.with_borrow(|parent| {
        let mut slots = parent.0.borrow_mut();
        slots.children.retain(|entry| entry.strong_count() != 0);
        slots.children.push(Rc::downgrade(&child.0));
    });
    child""")
        slots = "impl ComponentSlots {"
        src = replace_once(src, slots, slots + """
    pub(crate) fn parity_read<T: Clone + Send + 'static>(&self, site: &str) -> Option<T> {
        let slots = self.0.borrow();
        if let Some(signal) = slots.values.get(&(site.to_owned(), 0))
            .and_then(|cell| cell.downcast_ref::<Signal<T>>()) {
            return Some(signal.get());
        }
        slots.children.iter().filter_map(std::rc::Weak::upgrade)
            .find_map(|child| ComponentSlots(child).parity_read(site))
    }
""")
        marker = "        let _subscriptions = self.reads.begin();"
        shutil.copy(HERE / "scene.rs", tmp / "src/scene.rs")
        src = replace_once(
            src, marker, "        scene::install(_window, _cx, self.slots.clone());\n        scene::begin_render();\n" + marker
        )
        bar = "for (bar, hit) in geometry.into_iter().flatten() {"
        src = replace_once(src, bar, bar + "\nif bar.axis == Axis::Horizontal { crate::scene::horizontal_thumb(bar.thumb); }")
        now_fn = "pub fn now() -> f64 {"
        src = replace_once(src, now_fn, now_fn + "\n        if let Some(t) = crate::scene::instant() { return t; }")
        label_fn = "pub fn __pog_tr(s: &str) -> String {"
        src = replace_once(src, label_fn, label_fn + "\n        crate::scene::label(s);")
        src += "\nmod scene;\n"
    (tmp / "src/main.rs").write_text(src)
    (tmp / "Cargo.toml").write_text(
        (generated.parent / "Cargo.toml")
        .read_text()
        .replace("pog_gpui_app", binary_name)
        .replace('security-framework = "3"\n', '')  # The isolated vault replaces native Keychain calls.
        .replace('path = "main.rs"', 'path = "src/main.rs"')
        .replace(
            '["font-kit"]',
            '["font-kit", "test-support"]' if args.scene or preview else '["font-kit"]',
        )
        # The dev profile already disables debug info. Avoid a second full
        # executable copy from rust-objcopy when relinking the test app.
        + f'\n[profile.dev.package.{binary_name}]\nstrip = "none"\n'
    )
    target = runner / "target"
    # A different Cargo package path on each replay forces a relink. Keep
    # only generated inputs in the compiler target, never profiles or responses.
    if args.scene or preview:
        build = runner / ("parity-preview" if preview else "parity-scene")
        (build / "src").mkdir(parents=True, exist_ok=True)
        for part in tmp.rglob("*"):
            if not part.is_file():
                continue
            target_file = build / part.relative_to(tmp)
            target_file.parent.mkdir(exist_ok=True, parents=True)
            if not target_file.is_file() or target_file.read_bytes() != part.read_bytes():
                shutil.copyfile(part, target_file)
    else:
        build = tmp
    if not (build / "Cargo.lock").exists() and (runner / "Cargo.lock").exists():
        shutil.copy(runner / "Cargo.lock", build / "Cargo.lock")
    sp.run(["sh", "ghostty.sh", "build", "--offline", "--target-dir", target], cwd=build, check=True)
    binary = target / "debug" / binary_name
    if not binary.is_file() or not os.access(binary, os.X_OK):
        raise RuntimeError("Cargo did not produce an executable. Check linker output and available disk space.")
    return binary

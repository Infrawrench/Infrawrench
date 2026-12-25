//! Private, per-replay mutations for the hosted dashboard renderer.
use serde_json::{Value, json};
use std::{fs, path::Path};

pub fn request(home: &str, path: &str, method: &str, body: &str) -> Option<String> {
    let root = Path::new(home);
    let record = |name: &str| fs::write(root.join(name), body).unwrap();
    let data: Value = serde_json::from_str(body).unwrap_or(Value::Null);
    let response = match (method,path) {
        ("Get", path) if path.starts_with("/search?q=zzzzz&kinds=") => {
            assert!(path.contains("dashboard") && !path.contains("workflow"));
            json!([])
        }
        ("Get",path) if path.starts_with("/search?q=Operations&kinds=") => {
            assert!(path.contains("dashboard") && !path.contains("workflow"));
            json!([{"kind":"dashboard","id":"ops","displayName":"Operations"}])
        }
        ("Get","/dashboards") => {
            let mut rows = vec![json!({"id":"home","name":"Home","isDefault":true})];
            if !root.join("dashboard-destroyed").exists() {
                let name = fs::read_to_string(root.join("dashboard-rename.json")).ok()
                    .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
                    .map(|payload| payload["name"].clone()).unwrap_or(json!("Operations"));
                rows.push(json!({"id":"ops","name":name,"isDefault":false}));
            }
            if root.join("dashboard-created.json").exists() && !root.join("dashboard-removed").exists() {
                rows.push(json!({"id":"draft","name":"Platform","isDefault":false}));
            }
            json!(rows)
        }
        ("Post","/dashboards") => {
            record("dashboard-created.json");
            json!({"id":"draft","name":data["name"],"isDefault":false})
        }
        ("Delete","/dashboards/draft") => {
            record("dashboard-removed");
            json!({"ok":true})
        }
        ("Delete","/dashboards/ops") => {
            record("dashboard-destroyed");
            json!({"ok":true})
        }
        ("Put","/dashboards/default/me") => {
            record("dashboard-default.json");
            json!({"dashboardId":data["dashboardId"],"dashboardName":"Operations","source":"user",
                "userDefaultDashboardId":"ops","orgDefaultDashboardId":"home","roleDefault":null,"skipped":[]})
        }
        ("Delete","/dashboards/default/me") => {
            record("dashboard-clear");
            json!({"dashboardId":"home","dashboardName":"Home","source":"org",
                "userDefaultDashboardId":null,"orgDefaultDashboardId":"home","roleDefault":null,"skipped":[]})
        }
        ("Put","/starred/dashboard/ops") => {
            record("dashboard-star.json");
            json!({"item":{"id":"ops","kind":"dashboard","displayName":"Operations"}})
        }
        ("Delete","/starred/dashboard/ops") => {
            record("dashboard-unstar");
            json!({"ok":true})
        }
        ("Put","/sharing/dashboard/ops") => {
            record("dashboard-grants.json");
            json!({"objectType":"dashboard","objectId":"ops","orgAccess":data["orgAccess"],
                "callerLevel":"owner","grants":data["grants"]})
        }
        ("Get","/dashboards/ops/notifications") => {
            let list = root.join("dashboard-notifications.json");
            if !list.exists() { return None; }
            return Some(fs::read_to_string(list).unwrap());
        }
        ("Post","/dashboards/ops/notifications") | ("Put","/dashboards/ops/notifications/scheduled") => {
            record(if method == "Post" { "dashboard-create.json" } else { "dashboard-edit.json" });
            let mut schedule = data.clone();
            schedule["id"] = json!("scheduled");
            fs::write(root.join("dashboard-notifications.json"),json!([schedule]).to_string()).unwrap();
            schedule
        }
        ("Delete","/dashboards/ops/notifications/scheduled") => {
            record("dashboard-deleted");
            fs::write(root.join("dashboard-notifications.json"),"[]").unwrap();
            json!({"ok":true})
        }
        ("Post","/dashboards/ops/notifications/scheduled/send") => {
            record("dashboard-send.json");
            json!({"status":"succeeded","succeeded":4,"attempted":4,"pdfAttached":true,"slackFilesUploaded":1})
        }
        ("Post","/dashboards/ops/rename") => {
            record("dashboard-rename.json");
            json!({"ok":true})
        }
        _=>return None,
    };
    Some(response.to_string())
}

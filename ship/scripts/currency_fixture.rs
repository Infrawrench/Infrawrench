// Used only by the comparison executable in its disposable profile.
pub fn request(root: &str, path: &str, method: &str, input: &str) -> String {
    use serde_json::{Value, json};
    use std::{fs, path::Path};
    let root = Path::new(root);
    let store = root.join("fx.json");
    let mut config: Value = serde_json::from_slice(&fs::read(&store).unwrap()).unwrap();
    if method == "Get" {
        return config.to_string();
    }
    let body: Value = serde_json::from_str(input).unwrap_or(Value::Null);
    let mut result = json!({"ok":true});
    match (method, path) {
        ("Put", "/currency") => {
            fs::write(root.join("currency.json"), input).unwrap();
            for (field, value) in body.as_object().unwrap() {
                config[field] = value.clone();
            }
            result = config.clone();
        }
        ("Put", "/currency/rates") => {
            if body["rate"] == "99" {
                fs::write(root.join("rejected.json"), input).unwrap();
                return json!({"error":"Rate update failed"}).to_string();
            }
            let rows = config["rates"].as_array_mut().unwrap();
            result = body;
            result["id"] = json!(format!("rate-{}", rows.len() + 1));
            rows.push(result.clone());
        }
        ("Delete", path) => {
            let id = path.strip_prefix("/currency/rates/").unwrap();
            let rows = config["rates"].as_array_mut().unwrap();
            let index = rows.iter().position(|row| row["id"] == id).unwrap();
            if id == "rate-1" {
                assert_eq!(rows.len(), 2, "original removed before replacement");
            }
            rows.remove(index);
        }
        ("Post", "/currency/rates/import") => {
            let fixture: Value =
                serde_json::from_slice(&fs::read(root.join("currency-fixture.json")).unwrap())
                    .unwrap();
            assert_eq!(body["csv"], fixture["csv"]);
            result = fixture["preview"].clone();
            if body["dryRun"] == true {
                fs::write(root.join("dry-run.json"), input).unwrap();
                return result.to_string();
            }
            assert_eq!(body["skipInvalid"], true);
            assert!(root.join("dry-run.json").exists());
            fs::write(root.join("applied.json"), input).unwrap();
            result["applied"] = json!(true);
            let mut row = result["rows"][0]["rate"].clone();
            row["id"] = json!("imported");
            config["rates"].as_array_mut().unwrap().push(row);
        }
        _ => panic!("Unexpected currency request"),
    }
    fs::write(store, config.to_string()).unwrap();
    result.to_string()
}

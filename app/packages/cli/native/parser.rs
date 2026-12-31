//! Keep the source-range logic identical to the standalone Git filter. Only
//! the build-time parser runs here. Filenames and file contents are passed as
//! arguments, and this context has no modules, file access or network APIs.
use super::{Json, readJson};
use rquickjs::{Context, Function, Runtime};

fn load() -> rquickjs::Result<Context> {
    let runtime = Runtime::new()?;
    runtime.set_memory_limit(128 << 20);
    runtime.set_max_stack_size(1 << 20);
    let context = Context::full(&runtime)?;
    context.with(|ctx| ctx.eval::<(), _>(include_str!("parser.js")))?;
    Ok(context)
}

thread_local! {
    static PARSER: Option<Context> = load().ok();
}

pub fn find_spans(input: &Json) -> Json {
    let path = input.text("path");
    let lower = path.to_ascii_lowercase();
    if ![".yaml", ".yml", ".json"]
        .iter()
        .any(|ext| lower.ends_with(ext))
    {
        return Json::Null;
    }
    PARSER.with(|parser| {
        let Some(context) = parser else {
            return Json::Null;
        };
        context.with(|ctx| {
            let result = ctx
                .globals()
                .get::<_, Function>("inspectSource")
                .and_then(|find| find.call::<_, String>((path, input.text("source"))));
            match result {
                Ok(text) => readJson(text),
                Err(_) => {
                    // Unsupported syntax falls back to the whole-file format.
                    let _ = ctx.catch();
                    Json::Null
                }
            }
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spans(path: &str, source: &str) -> Json {
        find_spans(&Json::object(vec![
            ("path", path.to_owned().into()),
            ("source", source.to_owned().into()),
        ]))
    }

    #[test]
    fn structured_formats_keep_spelling_and_source_ranges() {
        for (path, source) in [
            ("config.JSON", r#"{"a/b": [ "🍋", 1.00 ]}"#),
            ("config.yml", "a/b: [\"🍋\", 1.00] # note\r\n"),
        ] {
            let result = spans(path, source);
            assert_eq!(result.list().len(), 2);
            assert_eq!(result.at(0.0).text("pointer"), "/a~1b/0");
            assert_eq!(result.at(0.0).text("raw"), "\"🍋\"");
            assert_eq!(result.at(1.0).text("raw"), "1.00");
        }
        for (path, source) in [
            ("config.yaml", "a: [1,\r\n  2]"),
            ("config.json", "{invalid}"),
            ("unknown.txt", "{}"),
        ] {
            assert!(!spans(path, source).present());
        }
    }
}

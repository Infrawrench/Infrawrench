// Included only in the comparison executable. AppKit fields are rasterized
// separately and composited onto the GPUI scene by compare.py.
use super::__POG_INPUT_HANDLERS;

// Restrict label collection to the synthetic tool replay. These are render
// candidates, including accessibility text and content outside the viewport.
thread_local! {
    static HORIZONTAL: std::cell::Cell<Option<[f32;4]>> = const { std::cell::Cell::new(None) };
    static WORDS: std::cell::RefCell<Option<Vec<String>>> = const { std::cell::RefCell::new(None) };
}
// The synthetic clock is opt-in. Other views still observe real time.
static CLOCK: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
pub(super) fn instant() -> Option<f64> {
    let ms = CLOCK.load(std::sync::atomic::Ordering::Relaxed);
    (ms != 0).then_some(ms as f64).or_else(|| std::env::var("PARITY_CLOCK").ok()?.parse().ok())
}

pub(super) fn horizontal_thumb(bounds: gpui::Bounds<gpui::Pixels>) {
    HORIZONTAL.set(Some([bounds.left().into(), bounds.top().into(), bounds.right().into(), bounds.bottom().into()]));
}

pub(super) fn begin_render(){
    HORIZONTAL.set(None);
    if std::env::var_os("PARITY_TOOLS").is_some() || std::env::var_os("PARITY_LABELS").is_some() {
        WORDS.with(|items| *items.borrow_mut()=Some(Vec::new()));
    }
}
pub(super) fn label(value:&str){
    WORDS.with(|items| {
        if let Some(list)=items.borrow_mut().as_mut() {
            let text=value.trim();
            if !text.is_empty(){list.push(text.to_owned());}
        }
    });
}

pub(super) fn install(window: &gpui::Window, cx: &gpui::App, slots: super::ComponentSlots) {
    static START: std::sync::Once = std::sync::Once::new();
    START.call_once(|| {
        use gpui::{MouseButton, MouseDownEvent, MouseUpEvent, PlatformInput, point, px};
        window
            .spawn(cx, async move |ctx| {
                let dir = std::path::PathBuf::from(std::env::var_os("HOME").unwrap());
                #[cfg(pog_appkit)]
                let accessibility = std::env::var_os("PARITY_ACCESSIBILITY").is_some();
                loop {
                    ctx.background_executor()
                        .timer(std::time::Duration::from_millis(60))
                        .await;
                    let Ok(command) = std::fs::read_to_string(dir.join("command")) else {
                        continue;
                    };
                    ctx.update(|window, cx| {
                        #[cfg(pog_appkit)]
                        if accessibility && !window.is_a11y_active() {
                            unsafe extern "C" {
                                fn parity_enable_accessibility(host: *mut std::ffi::c_void);
                            }
                            unsafe { parity_enable_accessibility(super::pog_fields::host(window)); }
                            window.refresh();
                        }
                        // The test window has no display link. Run deferred layout
                        // and focus callbacks once per frame, as the platform does.
                        window.simulate_next_frame(cx);
                        // Capture all labels, including those in otherwise reusable parts.
                        if matches!(command.as_str(),"snapshot"|"controls"|"horizontal-thumb"|"settle") {
                            crate::__pog_refresh(window);
                        }
                        window.draw(cx).clear(cx);
                        window.simulate_next_frame(cx);
                        window.draw(cx).clear(cx);
                        if let Some(coords) = command.strip_prefix("hover,") {
                            let (x,y) = coords.split_once(',').unwrap();
                            window.dispatch_event(PlatformInput::MouseMove(gpui::MouseMoveEvent {
                                position: point(px(x.parse().unwrap()),px(y.parse().unwrap())),
                                pressed_button: None, modifiers: Default::default(),
                            }),cx);
                            window.refresh();
                        } else if let Some(coords) = command
                            .strip_prefix("click,")
                            .or_else(|| command.strip_prefix("double,"))
                            .or_else(|| command.strip_prefix("drag,"))
                        {
                            let mut values = coords.split(',').map(|n| px(n.parse().unwrap()));
                            let mut position =
                                point(values.next().unwrap(), values.next().unwrap());
                            window.dispatch_event(
                                PlatformInput::MouseDown(MouseDownEvent {
                                    position,
                                    button: MouseButton::Left,
                                    modifiers: Default::default(),
                                    click_count: if command.starts_with("double,") {2} else {1},
                                    first_mouse: false,
                                }),
                                cx,
                            );
                            if command.starts_with("drag,") {
                                position = point(values.next().unwrap(), values.next().unwrap());
                                window.dispatch_event(
                                    PlatformInput::MouseMove(gpui::MouseMoveEvent {
                                        position,
                                        pressed_button: Some(MouseButton::Left),
                                        modifiers: Default::default(),
                                    }),
                                    cx,
                                );
                            }
                            window.dispatch_event(
                                PlatformInput::MouseUp(MouseUpEvent {
                                    position,
                                    button: MouseButton::Left,
                                    modifiers: Default::default(),
                                    click_count: if command.starts_with("double,") {2} else {1},
                                }),
                                cx,
                            );
                            // Keep hover feedback out of before/after comparisons.
                            window.dispatch_event(
                                PlatformInput::MouseMove(gpui::MouseMoveEvent {
                                    position: point(px(1.0), px(1.0)),
                                    pressed_button: None,
                                    modifiers: Default::default(),
                                }),
                                cx,
                            );
                        } else if let Some(spec) = command.strip_prefix("resize,") {
                            let (width,height)=spec.split_once(',').unwrap();
                            window.resize(gpui::size(px(width.parse().unwrap()),px(height.parse().unwrap())));
                            window.refresh();
                        } else if let Some(spec) = command.strip_prefix("size,") {
                            let (width,height)=spec.split_once(',').unwrap();
                            assert_eq!(window.viewport_size(),gpui::size(px(width.parse().unwrap()),px(height.parse().unwrap())));
                        } else if let Some(spec) = command.strip_prefix("visible,") {
                            #[cfg(pog_appkit)]
                            {
                                use std::ffi::{CString,c_void};
                                unsafe extern "C" { fn parity_visible(host:*mut c_void,id:*const i8)->bool; }
                                let (id,expected)=spec.split_once(',').unwrap();
                                let name = CString::new(id).unwrap();
                                let visible = unsafe {parity_visible(super::pog_fields::host(window),name.as_ptr())};
                                assert_eq!(visible,expected=="yes","Unexpected field visibility for {id}");
                            }
                        } else if let Some(path) = command.strip_prefix("route,") {
                            assert_eq!(super::fixture_router().path(), path, "Unexpected active route");
                        } else if let Some(key) = command.strip_prefix("key,") {
                            let keystroke = gpui::Keystroke::parse_with_os(key, gpui::OperatingSystem::Mac).unwrap();
                            window.dispatch_event(PlatformInput::KeyDown(gpui::KeyDownEvent {
                                keystroke: keystroke.clone(), is_held: false, prefer_character_input: false,
                            }), cx);
                            window.dispatch_event(PlatformInput::KeyUp(gpui::KeyUpEvent { keystroke }), cx);
                            window.refresh();
                        } else if command.starts_with("gutter:") {
                            let callback =
                                super::__POG_KEY_HANDLER.lock().unwrap().clone().unwrap();
                            callback(command.clone());
                            window.refresh();
                        } else if let Some(path) = command.strip_prefix("redirect,") {
                            assert_eq!(super::fixture_router().path(), path);
                            assert!(
                                !super::fixture_router().canGoBack(),
                                "redirect added a history entry"
                            );
                        } else if command == "budget-parse" {
                            let error = slots.parity_read::<String>("ScopeFields::queryError").expect("active cost filter editor");
                            std::fs::write(dir.join("budget-parse"), error).unwrap();
                        } else if let Some(id) = command.strip_prefix("suggest,") {
                            let entry=__POG_INPUT_HANDLERS.lock().unwrap()[id].clone();
                            let offset=(entry.get)().encode_utf16().count();
                            (entry.editor.unwrap())(serde_json::json!({"id":"editor-check","suggest":true,"offset":offset}).to_string());
                        } else if command=="check-suggestions" {
                            let result=slots.parity_read::<String>("WorkflowsPanel::feedback").unwrap();
                            let feedback:serde_json::Value=serde_json::from_str(&result).unwrap();
                            assert_eq!(feedback["id"],"editor-check");
                            assert!(feedback["completions"].as_array().unwrap().iter().any(|v|v=="aws"));
                        } else if command == "workflow-preview" {
                            // Only publish a result corresponding to the current draft.
                            let read = |field: &str| {
                                slots.parity_read::<String>(&format!("WorkflowsPanel::{field}")).unwrap()
                            };
                            let request = read("previewRequest");
                            if !request.is_empty() && read("previewFor") == request {
                                std::fs::write(dir.join("preview.json"), read("previewText"))
                                    .unwrap();
                            }
                        } else if let Some(args) = command.strip_prefix("field-key,") {
                            let (id, key) = args.split_once(',').unwrap();
                            let entry = __POG_INPUT_HANDLERS.lock().unwrap()
                                .get(id).unwrap_or_else(|| panic!("Missing field {id}")).clone();
                            assert!(!entry.disabled);
                            entry.key.expect("Field lacks a key handler")(key.into());
                            window.refresh();
                        } else if let Some(key) = command.strip_prefix("picker-key,") {
                            let entry = {
                                let inputs = __POG_INPUT_HANDLERS.lock().unwrap();
                                let mut matches = inputs.iter().filter(|(id, _)| id.starts_with("find-"));
                                let entry = matches.next().expect("No open filter picker").1.clone();
                                assert!(matches.next().is_none());
                                entry
                            };
                            if key == "enter" {
                                entry.submit.unwrap()();
                            } else {
                                entry.key.unwrap()(key.into());
                            }
                            window.refresh();
                        } else if let Some(id) = command.strip_prefix("check,") {
                            #[cfg(pog_appkit)]
                            {
                                use std::ffi::{CString, c_char, c_void};
                                unsafe extern "C" {
                                    fn parity_toggle_check(host: *mut c_void, id: *const c_char) -> bool;
                                }
                                let name = CString::new(id).unwrap();
                                let ok = unsafe { parity_toggle_check(super::pog_fields::host(window), name.as_ptr()) };
                                assert!(ok, "Missing or disabled checkbox {id}");
                            }
                            window.refresh();
                        } else if let Some(id) = command.strip_prefix("tab-from,").or_else(|| command.strip_prefix("backtab-from,")) {
                            #[cfg(pog_appkit)]
                            {
                                use std::ffi::{CString, c_char, c_void};
                                unsafe extern "C" {
                                    fn parity_tab_from(host: *mut c_void, id: *const c_char, backwards: bool) -> bool;
                                }
                                let name = CString::new(id).unwrap();
                                let ok = unsafe { parity_tab_from(super::pog_fields::host(window), name.as_ptr(), command.starts_with("backtab-from,")) };
                                assert!(ok, "Cannot tab from {id}");
                            }
                            window.refresh();
                        } else if let Some(text) = command.strip_prefix("edit,") {
                            #[cfg(pog_appkit)]
                            {
                                use std::ffi::{CString, c_char, c_void};
                                unsafe extern "C" {
                                    fn parity_edit(host: *mut c_void, id: *const c_char, operation: *const c_char, value: *const c_char) -> bool;
                                }
                                let (id, action) = text.split_once(',').unwrap();
                                let (op, payload) = action.split_once(',').unwrap_or((action, ""));
                                let name = CString::new(id).unwrap();
                                let operation = CString::new(op).unwrap();
                                let value = CString::new(payload).unwrap();
                                let ok = unsafe {
                                    parity_edit(super::pog_fields::host(window), name.as_ptr(), operation.as_ptr(), value.as_ptr())
                                };
                                assert!(ok, "Cannot perform {op} on {id}");
                            }
                            window.refresh();
                        } else if let Some(text) = command.strip_prefix("matches,") {
                            #[cfg(pog_appkit)]
                            {
                                use std::ffi::{CString, c_char, c_void};
                                unsafe extern "C" {
                                    fn parity_matches(host: *mut c_void, id: *const c_char, value: *const c_char) -> bool;
                                }
                                let (id, expected) = text.split_once(',').unwrap();
                                let name = CString::new(id).unwrap();
                                let value = CString::new(expected).unwrap();
                                let ok = unsafe {
                                    parity_matches(super::pog_fields::host(window), name.as_ptr(), value.as_ptr())
                                };
                                assert!(ok, "Unexpected display value for {id}");
                            }
                        } else if let Some(id) = command.strip_prefix("menu,") {
                            #[cfg(pog_appkit)]
                            {
                                use std::ffi::{CString, c_char, c_void};
                                unsafe extern "C" {
                                    fn parity_select_menu(host: *mut c_void, id: *const c_char, path: *const c_char) -> bool;
                                }
                                let name = CString::new(id).unwrap();
                                let path = CString::new(dir.join("menu.json").as_os_str().as_encoded_bytes()).unwrap();
                                let ok = unsafe {
                                    parity_select_menu(super::pog_fields::host(window), name.as_ptr(), path.as_ptr())
                                };
                                assert!(ok, "Missing or disabled menu {id}");
                            }
                        } else if let Some(text) = command.strip_prefix("select,") {
                            #[cfg(pog_appkit)]
                            {
                                use std::ffi::{CString, c_char, c_void};
                                unsafe extern "C" {
                                    fn parity_select_choice(host: *mut c_void, id: *const c_char, value: *const c_char) -> bool;
                                }
                                let (id, value) = text.split_once(',').unwrap();
                                let name = CString::new(id).unwrap();
                                let choice = CString::new(value).unwrap();
                                let ok = unsafe {
                                    parity_select_choice(super::pog_fields::host(window), name.as_ptr(), choice.as_ptr())
                                };
                                assert!(ok, "Missing or disabled selection in {id}");
                            }
                            window.refresh();
                        } else if let Some(id) = command.strip_prefix("submit,").or_else(|| command.strip_prefix("blur,")) {
                            let entry = __POG_INPUT_HANDLERS
                                .lock()
                                .unwrap()
                                .get(id)
                                .unwrap_or_else(|| panic!("Missing field {id}"))
                                .clone();
                            if command.starts_with("blur,") {
                                entry.blur.expect("Missing blur handler")();
                            } else {
                                entry.submit.expect("Missing submit handler")();
                            }
                            window.refresh();
                        } else if command == "horizontal-thumb" {
                            std::fs::write(dir.join("horizontal-thumb"), serde_json::to_vec(&HORIZONTAL.get()).unwrap()).unwrap();
                        } else if let Some(ms) = command.strip_prefix("clock,") {
                            CLOCK.store(ms.parse().expect("fixture time in ms"), std::sync::atomic::Ordering::Relaxed);
                            window.refresh();
                        } else if let Some(id) = command.strip_prefix("field-ready,") {
                            let ready = __POG_INPUT_HANDLERS.lock().unwrap().contains_key(id);
                            std::fs::write(dir.join("ready"), if ready { "yes" } else { "no" }).unwrap();
                        } else if let Some(slot) = command.strip_prefix("ready,") {
                            // Signal readiness only. Never write the value to the fixture log.
                            let ready = if let Some(key) = slot.strip_prefix("workspace:") {
                                type Workspace = super::__pkg_infrawrench_pog_ui_state_workspace::Workspace;
                                slots.parity_read::<Workspace>("WorkspaceView::app")
                                    .map(super::__pkg_infrawrench_pog_ui_state_workspace::currentPage)
                                    .is_some_and(|app| {
                                        match key {
                                            "settings" => !app.settings.loaded.get().is_empty() && !app.settings.loading.get(),
                                            "expanded-app" => !app.nav.expandedApps.get().is_empty(),
                                            "default-dashboard" => !app.dashboard.defaultId.get().is_empty(),
                                            "dialog" => !app.dialog.kind.get().is_empty(),
                                            "workflow-question" => !app.workflow.question.get().is_empty(),
                                            _ => panic!("Unknown readiness check {key}"),
                                        }
                                    })
                            } else {
                                slots.parity_read::<String>(slot).is_some_and(|value| !value.is_empty())
                            };
                            std::fs::write(dir.join("ready"), if ready { "yes" } else { "no" }).unwrap();
                        } else if let Some(text) = command.strip_prefix("expect,") {
                            let (id, expected) = text.split_once(',').unwrap();
                            let entry = __POG_INPUT_HANDLERS
                                .lock()
                                .unwrap()
                                .get(id)
                                .unwrap_or_else(|| panic!("Missing field {id}"))
                                .clone();
                            assert!((entry.get)() == expected, "Unexpected fixture value in {id}");
                        } else if let Some(text) = command.strip_prefix("input,") {
                            let (id, value) = text.split_once(',').unwrap();
                            let entry = __POG_INPUT_HANDLERS
                                .lock()
                                .unwrap()
                                .get(id)
                                .unwrap_or_else(|| panic!("Missing field {id}"))
                                .clone();
                            (entry.set)(value.to_string(), false);
                            window.refresh();
                        } else if let Some(args) = command.strip_prefix("scroll,") {
                            let (delta, x) = args.split_once(',').unwrap_or((args, "645"));
                            window.dispatch_event(
                                PlatformInput::Scroll(gpui::ScrollEvent {
                                    position: point(px(x.parse().unwrap()), px(425.0)),
                                    delta: gpui::ScrollDelta::Pixels(point(
                                        px(0.0),
                                        px(delta.parse().unwrap()),
                                    )),
                                    modifiers: Default::default(),
                                    touch_phase: Default::default(),
                                    source: Default::default(),
                                }),
                                cx,
                            );
                        } else {
                            assert!(matches!(command.as_str(),"snapshot"|"settle"|"controls"));
                            WORDS.with(|items| {
                                if let Some(labels)=items.borrow().as_ref() {
                                    std::fs::write(dir.join("route.txt"),super::fixture_router().path()).unwrap();
                                    std::fs::write(dir.join("rendered.json"),serde_json::to_vec(labels).unwrap()).unwrap();
                                }
                            });
                            if command != "snapshot" { return; }
                            #[cfg(pog_appkit)]
                            {
                                unsafe extern "C" {
                                    fn parity_render_fields(
                                        host: *mut std::ffi::c_void,
                                        dir: *const std::ffi::c_char,
                                    );
                                }
                                let path = std::ffi::CString::new(
                                    dir.join("fields").as_os_str().as_encoded_bytes(),
                                )
                                .unwrap();
                                // The host and its visible fields belong to the test window.
                                unsafe {
                                    parity_render_fields(
                                        super::pog_fields::host(window),
                                        path.as_ptr(),
                                    );
                                }
                            }
                            window.render_to_image().unwrap().save(dir.join("frame.png")).unwrap();
                        }
                    })
                    .unwrap();

                    // AppKit merges the native controls into the window after
                    // AccessKit publishes its tree. Inspect the completed frame
                    // on the next run-loop turn, just as VoiceOver would.
                    #[cfg(pog_appkit)]
                    if accessibility && matches!(command.as_str(), "snapshot" | "controls") {
                        ctx.background_executor().timer(std::time::Duration::from_millis(16)).await;
                        ctx.update(|window, _| {
                            assert!(window.is_a11y_active(), "AccessKit was not activated in the test window");
                            unsafe extern "C" {
                                fn parity_accessibility(host: *mut std::ffi::c_void, output: *const std::ffi::c_char);
                            }
                            let file = std::ffi::CString::new(dir.join("controls.json").as_os_str().as_encoded_bytes()).unwrap();
                            unsafe { parity_accessibility(super::pog_fields::host(window), file.as_ptr()); }
                        }).unwrap();
                    }
                    std::fs::remove_file(dir.join("command")).unwrap();
                }
            })
            .detach();
    });
}

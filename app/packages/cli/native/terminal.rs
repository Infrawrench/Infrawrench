use super::{Json, bytes, encode_base64, value};
use crossterm::{
    cursor::{Hide, Show},
    event::{self, Event, KeyCode, KeyEvent, KeyEventKind, KeyModifiers},
    execute,
    terminal::{self, EnterAlternateScreen, LeaveAlternateScreen},
};
use std::io::{self, IsTerminal, Read, Write};
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, Ordering},
};
use std::time::Duration;

// signal-hook keeps its handler installed after unregistration. Restore the
// default signal behavior between prompts (including during network I/O).
#[cfg(unix)]
fn signal_defaults() -> io::Result<&'static Arc<AtomicBool>> {
    use std::sync::OnceLock;
    static DEFAULTS: OnceLock<io::Result<Arc<AtomicBool>>> = OnceLock::new();
    DEFAULTS
        .get_or_init(|| {
            let enabled = Arc::new(AtomicBool::new(true));
            for sig in [libc::SIGINT, libc::SIGHUP, libc::SIGTERM] {
                signal_hook::flag::register_conditional_default(sig, enabled.clone())?;
            }
            Ok(enabled)
        })
        .as_ref()
        .map_err(|e| io::Error::new(e.kind(), e.to_string()))
}

struct Raw {
    mode: String,
    interrupted: Arc<AtomicBool>,
    #[cfg(unix)]
    signals: Vec<signal_hook::SigId>,
}

#[cfg(unix)]
impl Drop for Raw {
    fn drop(&mut self) {
        if let Ok(enabled) = signal_defaults() {
            enabled.store(true, Ordering::SeqCst);
        }
        for id in self.signals.drain(..) {
            signal_hook::low_level::unregister(id);
        }
    }
}

static RAW: Mutex<Option<Raw>> = Mutex::new(None);

fn enter(mode: String) -> io::Result<()> {
    if !io::stdin().is_terminal() {
        return Err(io::Error::other("Expected a terminal"));
    }
    let mut slot = RAW.lock().unwrap();
    if slot.is_some() {
        return Err(io::Error::other("Terminal already in use"));
    }
    let mut session = Raw {
        mode,
        interrupted: Arc::new(AtomicBool::new(false)),
        #[cfg(unix)]
        signals: Vec::new(),
    };
    #[cfg(unix)]
    for signal in [libc::SIGINT, libc::SIGHUP, libc::SIGTERM] {
        session.signals.push(signal_hook::flag::register(
            signal,
            session.interrupted.clone(),
        )?);
    }
    #[cfg(unix)]
    signal_defaults()?.store(false, Ordering::SeqCst);
    terminal::enable_raw_mode()?;
    *slot = Some(session);
    match slot.as_ref().unwrap().mode.as_str() {
        "dashboard" => execute!(io::stdout(), EnterAlternateScreen, Hide),
        "confirm" => execute!(io::stdout(), Hide),
        _ => Ok(()),
    }
}

pub fn restore() -> io::Result<()> {
    let Some(session) = RAW.lock().unwrap().take() else {
        return Ok(());
    };
    let result = terminal::disable_raw_mode();
    let screen = match session.mode.as_str() {
        "dashboard" => execute!(io::stdout(), Show, LeaveAlternateScreen),
        "confirm" => execute!(io::stdout(), Show),
        _ => Ok(()),
    };
    result.and(screen)
}

fn key() -> io::Result<Option<KeyEvent>> {
    let cancel = RAW
        .lock()
        .unwrap()
        .as_ref()
        .map(|s| s.interrupted.clone())
        .ok_or_else(|| io::Error::other("No terminal active"))?;
    loop {
        if cancel.load(Ordering::Relaxed) {
            return Err(io::Error::new(io::ErrorKind::Interrupted, "Canceled"));
        }
        if !event::poll(Duration::from_millis(100))? {
            continue;
        }
        match event::read()? {
            Event::Resize(..) => return Ok(None),
            Event::Key(k) if k.kind != KeyEventKind::Release => return Ok(Some(k)),
            _ => (),
        }
    }
}
fn name() -> io::Result<String> {
    loop {
        let Some(k) = key()? else {
            return Ok("resize".into());
        };
        let name = match k.code {
            KeyCode::Char(c) if k.modifiers.contains(KeyModifiers::CONTROL) => {
                match c.to_ascii_lowercase() {
                    'c' => "cancel",
                    'd' => "eof",
                    _ => continue,
                }
            }
            KeyCode::Char(c) => return Ok(c.to_lowercase().collect()),
            KeyCode::Enter => "enter",
            KeyCode::Esc => "escape",
            KeyCode::Tab => "tab",
            KeyCode::Up => "up",
            KeyCode::Down => "down",
            _ => continue,
        };
        return Ok(name.into());
    }
}
fn hidden() -> io::Result<Json> {
    let mut text = String::new();
    loop {
        let Some(k) = key()? else { continue };
        match k.code {
            KeyCode::Char(c) if k.modifiers.contains(KeyModifiers::CONTROL) => {
                match c.to_ascii_lowercase() {
                    'c' => return Ok(Json::Null),
                    'd' => break,
                    _ => (),
                }
            }
            KeyCode::Char(c) => text.push(c),
            KeyCode::Backspace => {
                text.pop();
            }
            KeyCode::Enter => break,
            _ => (),
        }
    }
    Ok(value(text))
}

fn write(input: &Json) -> io::Result<()> {
    let data = if input.get("base64").present() {
        bytes(input, "base64")?
    } else {
        input.text("text").into_bytes()
    };
    fn send(mut stream: impl Write, data: &[u8]) -> io::Result<()> {
        stream.write_all(data)?;
        stream.flush()
    }
    let result = if input.text("stream") == "stderr" {
        send(io::stderr().lock(), &data)
    } else {
        send(io::stdout().lock(), &data)
    };
    if result
        .as_ref()
        .is_err_and(|e| e.kind() == io::ErrorKind::BrokenPipe)
    {
        let _ = restore();
        std::process::exit(0);
    }
    result
}

fn take(n: usize) -> io::Result<Json> {
    if n > 65516 {
        return Err(io::Error::other("Invalid Git packet size"));
    }
    let mut buf = Vec::with_capacity(n);
    io::stdin().lock().take(n as u64).read_to_end(&mut buf)?;
    if buf.len() == n {
        return Ok(value(encode_base64(&buf)));
    }
    Ok(Json::object(vec![(
        if buf.is_empty() { "eof" } else { "truncated" },
        true.into(),
    )]))
}

pub fn dispatch(op: &str, input: &Json) -> io::Result<Json> {
    match op {
        "terminal" => {
            let tty = match input.text("stream").as_str() {
                "stdin" => io::stdin().is_terminal(),
                "stderr" => io::stderr().is_terminal(),
                _ => io::stdout().is_terminal(),
            };
            let (cols, rows) = if tty {
                terminal::size().unwrap_or_default()
            } else {
                (0, 0)
            };
            return Ok(Json::object(vec![
                ("isTTY", tty.into()),
                ("columns", f64::from(cols).into()),
                ("rows", f64::from(rows).into()),
            ]));
        }
        "write" => write(input)?,
        "stdin" => {
            let mut data = Vec::new();
            io::stdin().read_to_end(&mut data)?;
            return Ok(value(String::from_utf8_lossy(&data).into_owned()));
        }
        "take" => return take(input.num("n") as usize),
        "rawMode" => enter(input.text("mode"))?,
        "restore" => restore()?,
        "keypress" => return Ok(Json::object(vec![("name", name()?.into())])),
        "hidden" => return hidden(),
        _ => unreachable!(),
    }
    Ok(value(true))
}

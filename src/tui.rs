//! `vibefleet herdr-tui` — fullscreen gateway dashboard for the herdr plugin
//! pane: ratatui-kit runtime (state/events) + plain ratatui rendering.

use std::{net::SocketAddr, path::PathBuf};

use crate::{Backend, loopback_base, raw_http};
use ratatui_kit::prelude::*;
use ratatui_kit::{
    crossterm::event::{Event, KeyCode, KeyEventKind, KeyModifiers},
    ratatui::{
        layout::{Constraint, Direction, Flex, Layout, Rect},
        style::{Style, Stylize},
        text::Line,
        widgets::{Block, Paragraph, Tabs, Widget},
    },
};

fn log_dir() -> String {
    std::env::var("VIBEFLEET_LOG_DIR").unwrap_or_else(|_| {
        format!(
            "{}/.vibefleet/logs",
            std::env::var("HOME").unwrap_or_default()
        )
    })
}

/// The tail panel reads flexi_logger's current file inside the log dir.
fn log_tail_path() -> std::path::PathBuf {
    std::path::PathBuf::from(log_dir()).join("vibefleet_rCURRENT.log")
}

#[derive(Clone)]
struct Settings {
    bind: String,
    backend: Backend,
    vnc: Option<SocketAddr>,
}

impl Settings {
    fn backend_name(&self) -> &'static str {
        match self.backend {
            Backend::Herdr => "herdr",
            Backend::Hc => "hc",
        }
    }

    fn configure(&self, cmd: &mut std::process::Command) {
        cmd.args([
            "run",
            "-d",
            "--bind",
            &self.bind,
            "--backend",
            self.backend_name(),
        ]);
        // A cleared address must override an inherited VIBEFLEET_VNC.
        cmd.env_remove("VIBEFLEET_VNC");
        if let Some(addr) = self.vnc {
            cmd.arg("--vnc").arg(addr.to_string());
        }
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Field {
    Bind,
    Vnc,
}

#[derive(Clone)]
struct Editor {
    field: Field,
    text: String,
    invalid: bool,
}

impl Editor {
    fn apply(&self, settings: &mut Settings) -> bool {
        let text = self.text.trim();
        if self.field == Field::Vnc && text.is_empty() {
            settings.vnc = None;
            return true;
        }
        let Ok(addr) = text.parse::<SocketAddr>() else {
            return false;
        };
        if addr.port() == 0 {
            return false;
        }
        match self.field {
            Field::Bind => settings.bind = addr.to_string(),
            Field::Vnc => settings.vnc = Some(addr),
        }
        true
    }
}

fn start_daemon(settings: Settings, dir: String, herdr_socket: Option<PathBuf>) {
    if let Ok(exe) = std::env::current_exe() {
        let _ = std::thread::spawn(move || {
            use std::os::unix::process::CommandExt;
            // Stdio::null for stdout/stderr: `run -d` prints "started in
            // background" and would spray it over the fullscreen TUI.
            let mut cmd = std::process::Command::new(exe);
            settings.configure(&mut cmd);
            if let Some(sock) = herdr_socket {
                cmd.arg("--herdr-socket").arg(sock);
            }
            let _ = cmd
                .env("VIBEFLEET_LOG_DIR", dir)
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .process_group(0)
                .status();
        });
    }
}

fn stop_gateway_async(bind: String) {
    tokio::spawn(async move {
        let _ = raw_http(
            &bind,
            "POST /api/shutdown HTTP/1.1\r\nContent-Length: 0\r\n",
        )
        .await;
    });
}

/// Three box-styled "buttons"; the selected one is highlighted.
struct ButtonsWidget {
    selected: usize,
}

impl Widget for ButtonsWidget {
    fn render(self, area: Rect, buf: &mut ratatui::buffer::Buffer) {
        let labels = ["s · Start", "x · Stop", "q · Quit"];
        let chunks: [Rect; 3] = Layout::horizontal([
            Constraint::Percentage(33),
            Constraint::Percentage(33),
            Constraint::Percentage(34),
        ])
        .flex(Flex::SpaceBetween)
        .areas(area);
        for (i, chunk) in chunks.iter().enumerate() {
            let style = if i == self.selected {
                Style::new().cyan().bold()
            } else {
                Style::new().dark_gray()
            };
            let block = Block::bordered().border_style(style);
            let inner = block.inner(*chunk);
            block.render(*chunk, buf);
            // label as content, centered — not as the block title
            Paragraph::new(Line::from(labels[i]).style(style).centered()).render(inner, buf);
        }
    }
}

/// CLI values (flag, env or default) the TUI was started with — they drive
/// the probe, Stop, and what the Start button spawns.
#[derive(Default, Props)]
pub struct HerdrTuiProps {
    pub bind: String,
    pub backend: Backend,
    pub vnc: Option<SocketAddr>,
    pub herdr_socket: Option<PathBuf>,
}

/// Entry: run the dashboard fullscreen until the user quits.
pub async fn run(
    bind: String,
    backend: Backend,
    herdr_socket: Option<PathBuf>,
    vnc: Option<SocketAddr>,
) -> anyhow::Result<()> {
    ratatui_kit::element!(
        HerdrTui(bind: bind, backend: backend, herdr_socket: herdr_socket, vnc: vnc)
    )
    .fullscreen()
    .await
    .map_err(|e| anyhow::anyhow!("{e}"))
}

/// Overview and live log tabs.
#[derive(Clone)]
struct DashboardWidget {
    status: String,
    settings: Settings,
    editor: Option<Editor>,
    show_logs: bool,
    selected: usize,
}

impl Widget for DashboardWidget {
    fn render(self, area: Rect, buf: &mut ratatui::buffer::Buffer) {
        let [tabs, body] =
            Layout::vertical([Constraint::Length(1), Constraint::Min(0)]).areas(area);
        Tabs::new(["1 Overview", "2 Logs"])
            .select(usize::from(self.show_logs))
            .highlight_style(Style::new().cyan().bold().reversed())
            .render(tabs, buf);

        if self.show_logs {
            let path = log_tail_path();
            let block = Block::bordered()
                .title(Line::from(format!(" {} ", path.display())).cyan())
                .title_bottom(" Tab: overview   q: quit ");
            let inner = block.inner(body);
            block.render(body, buf);
            let content = std::fs::read_to_string(path).unwrap_or_else(|_| "(no log yet)".into());
            let mut lines: Vec<_> = content
                .lines()
                .rev()
                .take(inner.height as usize)
                .map(Line::from)
                .collect();
            lines.reverse();
            Paragraph::new(lines).render(inner, buf);
            return;
        }
        let [overview, buttons] =
            Layout::vertical([Constraint::Min(0), Constraint::Length(3)]).areas(body);

        let status_style = if self.status.starts_with("RUNNING") {
            Style::new().green()
        } else {
            Style::new().red()
        };
        let hblock = Block::bordered()
            .title(Line::from(" vibefleet tui ").cyan().bold())
            .border_style(Style::new().cyan());
        let hinner = hblock.inner(overview);
        hblock.render(overview, buf);
        let field = |key, label: &str, value: &str| {
            if let Some(edit) = self.editor.as_ref().filter(|e| e.field == key) {
                Line::from(format!(" {label} : {}▏", edit.text))
                    .cyan()
                    .bold()
            } else {
                Line::from(format!(" {label} : {value}"))
            }
        };
        let hint = match &self.editor {
            Some(e) if e.invalid => Line::from(" Invalid IP:PORT (port 1-65535)").red(),
            Some(_) => Line::from(" Enter: save  Esc: cancel  Ctrl+U: clear").cyan(),
            None => Line::from(" b/v: edit  k: switch backend  (next start)").dark_gray(),
        };
        let vnc = self
            .settings
            .vnc
            .map(|a| a.to_string())
            .unwrap_or_else(|| "off".into());
        Paragraph::new(vec![
            Line::styled(format!(" gateway      : {}", self.status), status_style),
            field(Field::Bind, "[b] bind    ", &self.settings.bind),
            Line::from(format!(" [k] backend  : {}", self.settings.backend_name())),
            field(Field::Vnc, "[v] vnc     ", &vnc),
            Line::from(" Tab: logs").cyan(),
            hint,
        ])
        .render(hinner, buf);

        ButtonsWidget {
            selected: self.selected,
        }
        .render(buttons, buf);
    }
}

#[component]
fn HerdrTui(props: &mut HerdrTuiProps, mut hooks: Hooks) -> impl Into<AnyElement<'static>> {
    let initial = Settings {
        bind: props
            .bind
            .trim_start_matches("http://")
            .trim_start_matches("https://")
            .to_string(),
        backend: props.backend,
        vnc: props.vnc,
    };
    let mut settings = hooks.use_state(move || initial);
    let mut editor = hooks.use_state(|| None::<Editor>);
    let log = log_dir();

    let mut status = hooks.use_state(|| "checking…".to_string());
    let mut selected = hooks.use_state(|| 0_usize);
    let mut show_logs = hooks.use_state(|| false);

    // Probe the gateway once a second; writes wake the render loop.
    // loopback_base maps a 0.0.0.0 listen address to 127.0.0.1 — the probe
    // is a client connection and must not dial 0.0.0.0.
    hooks.use_future(async move {
        loop {
            let probe_bind = loopback_base(&settings.read().bind);
            let line = match raw_http(&probe_bind, "GET /api/status HTTP/1.1\r\n").await {
                Ok(buf) => {
                    let body = buf.split("\r\n\r\n").nth(1).unwrap_or("");
                    let json = body
                        .trim_start_matches(|c: char| c != '{')
                        .trim_end_matches(|c: char| c != '}');
                    serde_json::from_str::<serde_json::Value>(json)
                        .map(|v| {
                            format!(
                                "RUNNING  {} v{}",
                                v["name"].as_str().unwrap_or("vibefleet"),
                                v["version"].as_str().unwrap_or("?")
                            )
                        })
                        .unwrap_or_else(|_| "NOT RUNNING".into())
                }
                Err(_) => "NOT RUNNING".into(),
            };
            if probe_bind == loopback_base(&settings.read().bind) {
                status.set(line);
            }
            tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        }
    });

    let mut exit = hooks.use_exit();
    // ←/→ + Enter drive the buttons; s / x / q stay as direct shortcuts.
    let ev_log = log.clone();
    let ev_sock = props.herdr_socket.clone();
    hooks.use_event_handler(EventScope::Current, EventPriority::Normal, move |event| {
        let Event::Key(key) = event else {
            return EventResult::Ignored;
        };
        if key.kind != KeyEventKind::Press {
            return EventResult::Ignored;
        }
        let mut current = settings.read().clone();
        let editing = editor.read().clone();
        if let Some(mut edit) = editing {
            edit.invalid = false;
            match key.code {
                KeyCode::Esc => {
                    editor.set(None);
                    return EventResult::Consumed;
                }
                KeyCode::Enter => {
                    if edit.apply(&mut current) {
                        if edit.field == Field::Bind {
                            status.set("checking…".into());
                        }
                        settings.set(current);
                        editor.set(None);
                        return EventResult::Consumed;
                    }
                    edit.invalid = true;
                }
                KeyCode::Backspace => {
                    edit.text.pop();
                }
                KeyCode::Char('u') if key.modifiers.contains(KeyModifiers::CONTROL) => {
                    edit.text.clear()
                }
                KeyCode::Char(c) if c.is_ascii_graphic() && edit.text.len() < 64 => {
                    edit.text.push(c)
                }
                _ => return EventResult::Consumed,
            }
            editor.set(Some(edit));
            return EventResult::Consumed;
        }
        match key.code {
            KeyCode::Tab | KeyCode::BackTab => {
                show_logs.set(!show_logs.get());
                return EventResult::Consumed;
            }
            KeyCode::Char('1' | '2') => {
                show_logs.set(key.code == KeyCode::Char('2'));
                return EventResult::Consumed;
            }
            KeyCode::Char('q') | KeyCode::Esc => {
                exit();
                return EventResult::Consumed;
            }
            _ if show_logs.get() => return EventResult::Ignored,
            _ => {}
        }
        let idx = selected.get();
        let action = match key.code {
            KeyCode::Enter => KeyCode::Char(['s', 'x', 'q'][idx]),
            other => other,
        };
        match action {
            KeyCode::Char('b' | 'v') => {
                let (field, text) = if key.code == KeyCode::Char('b') {
                    (Field::Bind, current.bind)
                } else {
                    (
                        Field::Vnc,
                        current.vnc.map(|a| a.to_string()).unwrap_or_default(),
                    )
                };
                editor.set(Some(Editor {
                    field,
                    text,
                    invalid: false,
                }));
                EventResult::Consumed
            }
            KeyCode::Char('k') => {
                current.backend = match current.backend {
                    Backend::Hc => Backend::Herdr,
                    Backend::Herdr => Backend::Hc,
                };
                settings.set(current);
                EventResult::Consumed
            }
            KeyCode::Left => {
                selected.set((idx + 2) % 3);
                EventResult::Consumed
            }
            KeyCode::Right => {
                selected.set((idx + 1) % 3);
                EventResult::Consumed
            }
            KeyCode::Char('s') => {
                start_daemon(current, ev_log.clone(), ev_sock.clone());
                EventResult::Consumed
            }
            KeyCode::Char('x') => {
                stop_gateway_async(loopback_base(&current.bind));
                EventResult::Consumed
            }
            KeyCode::Char('q') => {
                exit();
                EventResult::Consumed
            }
            _ => EventResult::Ignored,
        }
    });

    let status_value = status.read().clone();

    element!(
        View(flex_direction: Direction::Vertical, height: Constraint::Percentage(100)) {
            widget(DashboardWidget {
                status: status_value,
                settings: settings.read().clone(),
                editor: editor.read().clone(),
                show_logs: show_logs.get(),
                selected: selected.get(),
            })
        }
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use ratatui::buffer::Buffer;

    #[test]
    fn edited_settings_drive_start_and_allow_disabling_vnc() {
        let mut settings = Settings {
            bind: "127.0.0.1:8480".into(),
            backend: Backend::Hc,
            vnc: None,
        };
        let edit = |field, text: &str| Editor {
            field,
            text: text.into(),
            invalid: false,
        };
        assert!(!edit(Field::Bind, "").apply(&mut settings));
        assert!(edit(Field::Bind, "0.0.0.0:8585").apply(&mut settings));
        assert_eq!(loopback_base(&settings.bind), "http://127.0.0.1:8585");
        assert!(edit(Field::Vnc, "127.0.0.1:5900").apply(&mut settings));
        assert!(!edit(Field::Vnc, "127.0.0.1:99999").apply(&mut settings));
        let mut cmd = std::process::Command::new("vibefleet");
        settings.configure(&mut cmd);
        assert_eq!(
            cmd.get_args().collect::<Vec<_>>(),
            [
                "run",
                "-d",
                "--bind",
                "0.0.0.0:8585",
                "--backend",
                "hc",
                "--vnc",
                "127.0.0.1:5900"
            ]
        );
        assert!(edit(Field::Vnc, "").apply(&mut settings));
        let mut cmd = std::process::Command::new("vibefleet");
        settings.configure(&mut cmd);
        assert!(!cmd.get_args().any(|a| a == "--vnc"));
        assert!(
            cmd.get_envs()
                .any(|(key, value)| key == "VIBEFLEET_VNC" && value.is_none())
        );
    }

    #[test]
    fn button_label_is_centered_in_content() {
        let area = Rect::new(0, 0, 90, 3);
        let mut buf = Buffer::empty(area);
        ButtonsWidget { selected: 0 }.render(area, &mut buf);

        // content row (y=1): label centered inside the first button's inner area
        let row: String = (0..90).map(|x| buf[(x, 1)].symbol().to_string()).collect();
        println!("content row: {row:?}");
        assert!(row.contains("s · Start"), "label missing: {row:?}");
        let start = row.find('s').unwrap();
        // first chunk ≈ 29 wide, inner 27; (27 - 9) / 2 = 9 → label starts ≈ col 10
        assert!(start >= 8, "label not centered: starts at col {start}");
        // corners intact on the top border
        let top: String = (0..90).map(|x| buf[(x, 0)].symbol().to_string()).collect();
        assert!(
            top.starts_with('┌') && top.ends_with('┐'),
            "corners eaten: {top:?}"
        );
    }
}

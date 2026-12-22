//! The island's state: Claude Code sessions, permission requests waiting for an answer, history and settings.
use chrono::{Local, TimeZone};
use serde::Serialize;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_global_shortcut::GlobalShortcutExt;
use tauri_plugin_notification::NotificationExt;
use tokio::sync::oneshot;

use crate::config::Config;

const MAX_SESSIONS: usize = 8;
const MAX_STEPS: usize = 40;
const MAX_HISTORY: usize = 300;
const QUESTION_NOTIFICATIONS: [&str; 3] = ["elicitation_dialog", "elicitation_url_dialog", "agent_needs_input"];

// Keep every pending question/approval, even when the usual recent-session limit is full.
fn trim_sessions(list: &mut Vec<Session>) {
    list.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    let mut recent = 0;
    list.retain(|s| {
        recent += 1;
        recent <= MAX_SESSIONS || s.permission.is_some() || s.state == "question"
    });
}

fn codex_permission(ev: &Value) -> Permission {
    let (label, target) = crate::codex_activity::describe(ev);
    let input = &ev["tool_input"];
    // The approval must show the complete command/patch, not just an activity summary.
    let mut what = input["command"].as_str().or(input["cmd"].as_str())
        .map(str::to_string).unwrap_or_else(|| serde_json::to_string_pretty(input).unwrap_or_default());
    if let Some(reason) = input["description"].as_str().filter(|s| !s.is_empty()) {
        what = format!("{reason}\n\n{what}");
    }
    Permission {
        request_id: 0, kind: "tool".into(),
        tool: if target.is_empty() { label } else { format!("{label} {target}") },
        what, always: false,
    }
}

fn reply_target(session: &Session) -> Option<&str> {
    if session.agent != "codex" || session.state != "done" || session.ended_at <= 0 || session.last_message.trim().is_empty() {
        return None;
    }
    session.codex_turn.completed_id()
}

// A completed answer is a notification, even when its last sentence ends with a question mark.
fn finish_claude(session: &mut Session, message: &str, at: i64) {
    session.state = "done".into();
    session.ended_at = at;
    session.permission = None;
    session.suggestions.clear();
    session.question.clear();
    session.last_message = clip(message, 4000);
    session.detail = "Pronto".into();
    for step in session.steps.iter_mut().filter(|step| step.state == "running") { step.state = "done".into(); }
}

fn claude_notice(sessions: &[Session], agent: &str, event: &Value) -> Option<Session> {
    if !QUESTION_NOTIFICATIONS.contains(&event["notification_type"].as_str().unwrap_or("")) { return None; }
    let sid = event["session_id"].as_str().unwrap_or("");
    let mut notice = sessions.iter().find(|s| s.agent == agent && s.id == sid).cloned().unwrap_or_else(|| Session {
        agent: agent.into(), id: sid.into(), project: file_name(event["cwd"].as_str().unwrap_or("")), ..Default::default()
    });
    notice.question = clip(event["message"].as_str().unwrap_or("Claude precisa de você."), 400);
    Some(notice)
}

pub fn now() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

fn clip(text: &str, max: usize) -> String {
    let text = text.trim();
    if text.chars().count() <= max {
        return text.to_string();
    }
    text.chars().take(max).collect::<String>() + "…"
}

fn file_name(path: &str) -> String {
    Path::new(path)
        .file_name()
        .map(|f| f.to_string_lossy().to_string())
        .unwrap_or_else(|| path.to_string())
}

#[derive(Serialize, Clone, Default)]
pub struct Step {
    pub id: String,
    pub label: String,
    pub target: String,
    pub state: String,
}

#[derive(Serialize, Clone)]
pub struct Permission {
    pub request_id: u64,
    pub kind: String,
    pub tool: String,
    pub what: String,
    pub always: bool,
}

#[derive(Serialize, Clone, Default)]
pub struct Session {
    pub id: String,
    pub agent: String,
    pub project: String,
    pub cwd: String,
    /// idle | running | question | done | error
    pub state: String,
    pub detail: String,
    pub prompt: String,
    pub steps: Vec<Step>,
    pub files: Vec<String>,
    pub last_message: String,
    pub question: String,
    pub permission: Option<Permission>,
    #[serde(skip)]
    pub suggestions: Vec<Value>,
    pub started_at: i64,
    pub ended_at: i64,
    pub updated_at: i64,
    pub model: String,
    pub context: Option<i64>,
    pub can_reply: bool,
    pub reply_to: Option<String>,
    #[serde(skip)]
    pub codex_turn: crate::codex_lifecycle::Turn,
}

#[derive(Serialize, serde::Deserialize, Clone)]
pub struct HistoryItem {
    pub id: String,
    pub agent: String,
    pub project: String,
    pub prompt: String,
    pub result: String,
    pub message: String,
    pub files: usize,
    pub duration_s: i64,
    pub at: i64,
}

#[derive(Serialize, serde::Deserialize, Clone, Default)]
pub struct Limit {
    pub used: i64,
    pub resets_at: Value,
}

#[derive(Serialize, serde::Deserialize, Clone, Default)]
pub struct Usage {
    pub five_hour: Option<Limit>,
    pub seven_day: Option<Limit>,
    pub updated_at: i64,
}

#[derive(Serialize, Clone)]
pub struct Stats {
    pub total: usize,
    pub today: usize,
    pub streak: usize,
}

#[derive(Serialize, Clone)]
pub struct ClaudeInfo {
    pub found: bool,
    pub installed: bool,
    pub seen: bool,
}

#[derive(Serialize, Clone)]
pub struct Snapshot {
    pub reply_outbox: Vec<crate::codex_reply::Receipt>,
    pub sessions: Vec<Session>,
    pub usage: Usage,
    pub codex_usage: Usage,
    pub agent_presence: crate::agent_presence::AgentPresence,
    pub stats: Stats,
    pub history: Vec<HistoryItem>,
    pub cfg: Config,
    pub claude: ClaudeInfo,
    pub codex: ClaudeInfo,
    pub server_error: Option<String>,
    pub shortcut_error: Option<String>,
    pub usage_error: Option<String>,
    pub version: String,
}

#[derive(Clone, Copy, Default, serde::Deserialize)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

pub struct Core {
    replies: crate::codex_reply::Replies,
    pub app: AppHandle,
    pub token: String,
    data: PathBuf,
    cfg: Mutex<Config>,
    sessions: Mutex<Vec<Session>>,
    waiting: Mutex<crate::permissions::Permissions>,
    history: Mutex<Vec<HistoryItem>>,
    usage: Mutex<Usage>,
    codex_usage: Mutex<Usage>,
    agent_presence: Mutex<crate::agent_presence::AgentPresence>,
    claude_installed: Mutex<bool>,
    claude_seen: Mutex<bool>,
    codex_installed: Mutex<bool>,
    codex_seen: Mutex<bool>,
    pub server_error: Mutex<Option<String>>,
    shortcut_error: Mutex<Option<String>>,
    usage_error: Mutex<Option<String>>,
    limit_warned: Mutex<std::collections::HashSet<String>>,
    pub hit: Mutex<Vec<Rect>>,
}

impl Core {
    pub fn new(app: AppHandle, data: PathBuf) -> (Self, bool) {
        let token_path = data.join("token");
        let token = match std::fs::read_to_string(&token_path) {
            Ok(t) if t.trim().len() >= 16 => t.trim().to_string(),
            _ => {
                let t = uuid::Uuid::new_v4().simple().to_string();
                let _ = std::fs::write(&token_path, &t);
                t
            }
        };
        let (mut cfg, first_run) = Config::load(&data.join("config.json"));
        let installed = crate::claude::is_installed();
        cfg.claude = installed;
        cfg.save(&data.join("config.json"));
        let usage: Usage = std::fs::read_to_string(data.join("usage.json")).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
        let history = std::fs::read_to_string(data.join("history.json"))
            .ok()
            .and_then(|t| serde_json::from_str(&t).ok())
            .unwrap_or_default();
        (
            Self {
                replies: crate::codex_reply::Replies::new(),
                app,
                token,
                data,
                cfg: Mutex::new(cfg),
                sessions: Mutex::new(Vec::new()),
                waiting: Mutex::new(crate::permissions::Permissions::default()),
                history: Mutex::new(history),
                usage: Mutex::new(usage),
                codex_usage: Mutex::new(Usage::default()),
                agent_presence: Mutex::new(crate::agent_presence::read().unwrap_or_default()),
                claude_installed: Mutex::new(installed),
                claude_seen: Mutex::new(false),
                codex_installed: Mutex::new(crate::codex::is_installed()),
                codex_seen: Mutex::new(false),
                server_error: Mutex::new(None),
                shortcut_error: Mutex::new(None),
                usage_error: Mutex::new(None),
                limit_warned: Mutex::new(Default::default()),
                hit: Mutex::new(Vec::new()),
            },
            first_run,
        )
    }

    pub fn cfg(&self) -> Config {
        self.cfg.lock().unwrap().clone()
    }

    pub fn authorized(&self, token: Option<&str>) -> bool {
        token == Some(self.token.as_str())
    }

    // ---------- snapshot ----------

    fn stats(history: &[HistoryItem]) -> Stats {
        let day = |at: i64| Local.timestamp_millis_opt(at).single().map(|d| d.date_naive());
        let done: Vec<_> = history.iter().filter(|h| h.result == "done").collect();
        let today = Local::now().date_naive();
        let days: std::collections::BTreeSet<_> = done.iter().filter_map(|h| day(h.at)).collect();
        let mut streak = 0;
        let mut cursor = if days.contains(&today) { today } else { today.pred_opt().unwrap() };
        while days.contains(&cursor) {
            streak += 1;
            cursor = cursor.pred_opt().unwrap();
        }
        Stats {
            total: done.len(),
            today: done.iter().filter(|h| day(h.at) == Some(today)).count(),
            streak,
        }
    }

    /// A connection turned off: an agent already running keeps its old hooks, so the island ignores it instead.
    fn enabled(&self, agent: &str) -> bool {
        *(if agent == "codex" { &self.codex_installed } else { &self.claude_installed }).lock().unwrap()
    }

    pub fn snapshot(&self) -> Snapshot {
        let history = self.history.lock().unwrap();
        let (claude_on, codex_on) = (self.enabled("claude"), self.enabled("codex"));
        Snapshot {
            reply_outbox: self.replies.snapshot(),
            sessions: self.sessions.lock().unwrap().iter().filter(|s| self.enabled(&s.agent)).cloned().map(|mut s| {
                s.reply_to = reply_target(&s).map(str::to_string);
                s.can_reply = s.reply_to.as_ref().is_some_and(|answer| self.replies.can_reply(&s.id, answer))
                    && s.codex_turn.transcript_path().is_some() && self.replies.available();
                s
            }).collect(),
            usage: if claude_on { self.usage.lock().unwrap().clone() } else { Usage::default() },
            codex_usage: if codex_on { self.codex_usage.lock().unwrap().clone() } else { Usage::default() },
            agent_presence: *self.agent_presence.lock().unwrap(),
            stats: Self::stats(&history),
            history: history.iter().rev().take(150).cloned().collect(),
            cfg: self.cfg(),
            claude: ClaudeInfo {
                found: crate::claude::found(),
                installed: *self.claude_installed.lock().unwrap(),
                seen: *self.claude_seen.lock().unwrap(),
            },
            codex: ClaudeInfo {
                found: crate::codex::found(),
                installed: *self.codex_installed.lock().unwrap(),
                seen: *self.codex_seen.lock().unwrap(),
            },
            server_error: self.server_error.lock().unwrap().clone(),
            shortcut_error: self.shortcut_error.lock().unwrap().clone(),
            usage_error: self.usage_error.lock().unwrap().clone(),
            version: env!("CARGO_PKG_VERSION").into(),
        }
    }

    pub fn set_agent_presence(&self, presence: crate::agent_presence::AgentPresence) {
        {
            let mut current = self.agent_presence.lock().unwrap();
            if *current == presence { return; }
            *current = presence;
        }
        self.emit();
    }

    pub fn emit(&self) {
        let _ = self.app.emit("state", self.snapshot());
    }

    // ---------- hooks ----------

    fn describe(ev: &Value) -> (String, String) {
        let tool = ev["tool_name"].as_str().unwrap_or("");
        let input = &ev["tool_input"];
        let s = |k: &str| input[k].as_str().unwrap_or("").to_string();
        let (label, target) = match tool {
            "Read" => ("Lendo", file_name(&s("file_path"))),
            "Edit" | "MultiEdit" => ("Editando", file_name(&s("file_path"))),
            "Write" => ("Criando", file_name(&s("file_path"))),
            "NotebookEdit" => ("Editando", file_name(&s("notebook_path"))),
            "Bash" | "PowerShell" => ("Rodando", clip(&s("command"), 140)),
            "Grep" => ("Buscando", s("pattern")),
            "Glob" => ("Procurando", s("pattern")),
            "WebFetch" => ("Abrindo", s("url")),
            "WebSearch" => ("Pesquisando", s("query")),
            "Task" | "Agent" => ("Subagente", s("description")),
            "TodoWrite" => ("Planejando", String::new()),
            "AskUserQuestion" => ("Perguntando", String::new()),
            "ExitPlanMode" => ("Plano pronto", String::new()),
            t if t.starts_with("mcp__") => ("Ferramenta", t.rsplit("__").next().unwrap_or(t).to_string()),
            t => return (t.to_string(), String::new()),
        };
        (label.to_string(), target)
    }

    fn permission_detail(ev: &Value) -> String {
        let input = &ev["tool_input"];
        let s = |k: &str| input[k].as_str().unwrap_or("").to_string();
        match ev["tool_name"].as_str().unwrap_or("") {
            "Bash" | "PowerShell" => clip(&s("command"), 700),
            "Edit" | "MultiEdit" | "Write" | "Read" => s("file_path"),
            "WebFetch" => s("url"),
            _ => clip(&serde_json::to_string(input).unwrap_or_default(), 400),
        }
    }

    /// Handles one hook event. For a permission request it returns a receiver that gets the island's decision.
    pub fn on_hook(&self, agent: &str, ev: &Value) -> Option<(String, u64, oneshot::Receiver<Value>)> {
        if agent == "codex" {
            return self.on_codex_hook(ev);
        }
        let name = ev["hook_event_name"].as_str().unwrap_or("");
        let sid = ev["session_id"].as_str().unwrap_or("").to_string();
        if sid.is_empty() || !self.enabled(agent) {
            return None;
        }
        *(if agent == "codex" { &self.codex_seen } else { &self.claude_seen }).lock().unwrap() = true;
        let now = now();
        // any later event means an open permission question was answered elsewhere (e.g. in the terminal)
        if !matches!(name, "PermissionRequest" | "Notification" | "PreToolUse") {
            self.waiting.lock().unwrap().clear(agent, &sid);
        }
        if name == "SessionEnd" {
            self.sessions.lock().unwrap().retain(|s| s.id != sid);
            self.emit();
            return None;
        }

        // Notifications are transient cards, not pending input and not new/empty sessions.
        if name == "Notification" {
            let notice = claude_notice(&self.sessions.lock().unwrap(), agent, ev);
            if let Some(notice) = notice { self.finish("question", &notice, false); }
            self.emit();
            return None;
        }

        let mut result = None;
        let mut finished: Option<(&str, Session)> = None;
        {
            let mut list = self.sessions.lock().unwrap();
            let idx = match list.iter().position(|s| s.id == sid) {
                Some(i) => i,
                None => {
                    list.push(Session {
                        id: sid.clone(),
                        agent: agent.into(),
                        state: "idle".into(),
                        started_at: now,
                        ..Default::default()
                    });
                    list.len() - 1
                }
            };
            let s = &mut list[idx];
            if let Some(cwd) = ev["cwd"].as_str() {
                if s.cwd.is_empty() {
                    s.cwd = cwd.to_string();
                    s.project = file_name(cwd);
                }
            }
            s.updated_at = now;
            if agent == "codex" {
                if let Some(model) = ev["model"].as_str() { s.model = model.into(); }
            }
            let start_if_needed = |s: &mut Session| {
                if s.state != "running" && s.state != "question" {
                    s.state = "running".into();
                    s.started_at = now;
                    s.ended_at = 0;
                }
            };

            match name {
                "UserPromptSubmit" => {
                    s.state = "running".into();
                    s.started_at = now;
                    s.ended_at = 0;
                    s.steps.clear();
                    s.files.clear();
                    s.permission = None;
                    s.question.clear();
                    s.last_message.clear();
                    s.prompt = clip(ev["prompt"].as_str().unwrap_or(""), 300);
                    s.detail = "Pensando…".into();
                }
                "PreToolUse" => {
                    start_if_needed(s);
                    let (label, target) = Self::describe(ev);
                    s.detail = if target.is_empty() { label.clone() } else { format!("{label} {target}") };
                    if matches!(ev["tool_name"].as_str(), Some("Edit" | "MultiEdit" | "Write" | "NotebookEdit")) {
                        if !target.is_empty() && !s.files.contains(&target) {
                            s.files.push(target.clone());
                        }
                    }
                    s.steps.push(Step {
                        id: ev["tool_use_id"].as_str().unwrap_or("").into(),
                        label,
                        target,
                        state: "running".into(),
                    });
                    if s.steps.len() > MAX_STEPS {
                        s.steps.remove(0);
                    }
                }
                "PostToolUse" | "PostToolUseFailure" => {
                    let id = ev["tool_use_id"].as_str().unwrap_or("");
                    let failed = name == "PostToolUseFailure";
                    if let Some(step) = s.steps.iter_mut().rev().find(|st| st.id == id || (id.is_empty() && st.state == "running")) {
                        step.state = if failed { "failed" } else { "done" }.into();
                    }
                    s.permission = None;
                    s.suggestions.clear();
                    start_if_needed(s);
                    if s.state == "question" {
                        s.state = "running".into();
                    }
                    s.detail = "Pensando…".into();
                }
                "PermissionRequest" => {
                    let tool = ev["tool_name"].as_str().unwrap_or("");
                    if tool == "AskUserQuestion" {
                        // answered in Claude Code itself; the island only says it is waiting
                        let q = ev["tool_input"]["questions"][0]["question"].as_str().unwrap_or("Claude tem uma pergunta.");
                        s.state = "question".into();
                        s.detail = "Tem uma pergunta para você".into();
                        s.question = clip(q, 400);
                        finished = Some(("question", s.clone()));
                    } else {
                        s.suggestions = ev["permission_suggestions"]
                            .as_array()
                            .map(|a| {
                                a.iter()
                                    .filter(|u| {
                                        let t = u["type"].as_str().unwrap_or("");
                                        (t == "addRules" && u["behavior"] == "allow")
                                            || (t == "setMode" && u["mode"] != "bypassPermissions")
                                            || t == "addDirectories"
                                    })
                                    .take(6)
                                    .cloned()
                                    .collect()
                            })
                            .unwrap_or_default();
                        let (label, target) = Self::describe(ev);
                        let plan = tool == "ExitPlanMode";
                        let permission = Permission {
                            request_id: 0,
                            kind: if plan { "plan" } else { "tool" }.into(),
                            tool: if plan { "Plano pronto para aprovar".into() } else if target.is_empty() { label } else { format!("{label} {target}") },
                            what: if plan { clip(ev["tool_input"]["plan"].as_str().unwrap_or(""), 1500) } else { Self::permission_detail(ev) },
                            always: !s.suggestions.is_empty(),
                        };
                        s.state = "question".into();
                        s.detail = "Quer sua permissão".into();
                        let mut waiting = self.waiting.lock().unwrap();
                        let (req, rx) = waiting.push(s, ev, permission);
                        waiting.sync(s);
                        result = Some((sid.clone(), req, rx));
                        finished = Some(("permission", s.clone()));
                    }
                }
                "Stop" => {
                    let message = ev["last_assistant_message"].as_str().unwrap_or("").trim().to_string();
                    finish_claude(s, &message, now);
                    finished = Some(("done", s.clone()));
                }
                "StopFailure" => {
                    s.state = "error".into();
                    s.ended_at = now;
                    s.permission = None;
                    s.detail = clip(ev["error"].as_str().or(ev["message"].as_str()).unwrap_or("Algo deu errado"), 160);
                    finished = Some(("error", s.clone()));
                }
                _ => {}
            }
            trim_sessions(&mut list);
        }
        if let Some((kind, s)) = finished {
            self.finish(kind, &s, name == "Stop" || name == "StopFailure");
        }
        self.emit();
        result
    }

    fn on_codex_hook(&self, ev: &Value) -> Option<(String, u64, oneshot::Receiver<Value>)> {
        use crate::codex_lifecycle::{self as lifecycle, Effect, Origin};
        if !self.enabled("codex") || lifecycle::is_child_event(ev) { return None; }
        let sid = ev["session_id"].as_str().filter(|s| !s.is_empty())?;
        let origin = lifecycle::origin(ev);
        if matches!(origin, Origin::Background) { return None; }
        let name = ev["hook_event_name"].as_str().unwrap_or("");
        let at = now();
        let mut notices = Vec::new();
        let mut result = None;
        let changed;
        {
            let mut list = self.sessions.lock().unwrap();
            if name == "SessionEnd" {
                list.retain(|s| s.agent != "codex" || s.id != sid);
                self.waiting.lock().unwrap().clear("codex", sid);
                drop(list);
                self.emit();
                return None;
            }
            let index = match list.iter().position(|s| s.agent == "codex" && s.id == sid) {
                Some(i) => i,
                None if matches!(origin, Origin::Root(_))
                    && ev["turn_id"].as_str().is_some_and(|id| !id.is_empty())
                    && matches!(name, "UserPromptSubmit" | "PreToolUse" | "PermissionRequest") => {
                    list.push(Session { id: sid.into(), agent: "codex".into(), state: "idle".into(), ..Default::default() });
                    list.len() - 1
                }
                _ => return None, // An isolated Stop must never announce an old task.
            };
            let session = &mut list[index];
            if let Origin::Root(path) = origin { lifecycle::attach(session, path); }
            let before = lifecycle::reconcile(session, at);
            if before == Effect::Done { notices.push(("done", session.clone(), true)); }
            let effect = lifecycle::apply(session, ev, at);
            let mut waiting = self.waiting.lock().unwrap();
            if effect != Effect::Ignored {
                if let Some(cwd) = ev["cwd"].as_str() {
                    session.cwd = cwd.into();
                    session.project = file_name(cwd);
                }
                if effect == Effect::Question { notices.push(("question", session.clone(), false)); }
                if matches!(name, "Stop" | "Interrupt") { waiting.clear("codex", sid); }
                if name == "PostToolUse" { waiting.tool_finished(session, ev); }
                if name == "PermissionRequest" {
                    session.suggestions.clear();
                    let (req, rx) = waiting.push(session, ev, codex_permission(ev));
                    result = Some((sid.into(), req, rx));
                }
            }
            let permission_changed = waiting.sync(session);
            if result.is_some() { notices.push(("permission", session.clone(), false)); }
            changed = before != Effect::Ignored || effect != Effect::Ignored || permission_changed;
            trim_sessions(&mut list);
        }
        if changed {
            *self.codex_seen.lock().unwrap() = true;
            for (kind, session, ended) in notices { self.finish(kind, &session, ended); }
            self.emit();
        }
        result
    }

    pub fn reconcile_codex(&self) {
        use crate::codex_lifecycle::{self as lifecycle, Effect};
        if !self.enabled("codex") { return; }
        let mut notices = Vec::new();
        let mut changed = self.replies.refresh();
        {
            let mut list = self.sessions.lock().unwrap();
            for session in list.iter_mut().filter(|s| s.agent == "codex") {
                let effect = lifecycle::reconcile(session, now());
                changed |= effect != Effect::Ignored;
                changed |= self.waiting.lock().unwrap().sync(session);
                if effect == Effect::Done { notices.push(session.clone()); }
            }
        }
        for session in notices { self.finish("done", &session, true); }
        if changed { self.emit(); }
    }

    fn finish(&self, kind: &str, s: &Session, ended: bool) {
        let cfg = self.cfg();
        let project = if !s.project.is_empty() { s.project.clone() } else if s.agent == "codex" { "Codex".to_string() } else { "Claude Code".to_string() };
        if ended {
            let mut history = self.history.lock().unwrap();
            history.push(HistoryItem {
                id: s.id.clone(),
                agent: s.agent.clone(),
                project: project.clone(),
                prompt: s.prompt.clone(),
                result: if kind == "question" { "done".into() } else { kind.into() },
                message: clip(&s.last_message, 600),
                files: s.files.len(),
                duration_s: ((s.ended_at - s.started_at) / 1000).max(0),
                at: now(),
            });
            let excess = history.len().saturating_sub(MAX_HISTORY);
            history.drain(0..excess);
            if let Ok(text) = serde_json::to_string(&*history) {
                let _ = crate::write_atomic(&self.data.join("history.json"), &text);
            }
        }
        let _ = cfg;
        let agent = if s.agent == "codex" { "Codex" } else { "Claude Code" };
        // "project: what you asked" (or what it answered), like the card in the screenshot
        let about = |text: &str| clip(&format!("{project}: {}", text.replace('\n', " ")), 180);
        let (id, title, body) = match kind {
            "done" => ("ai_done", format!("{agent} terminou"), about(if s.prompt.is_empty() { &s.last_message } else { &s.prompt })),
            "error" => ("ai_error", format!("{agent}: erro"), about(&s.detail)),
            "permission" => (
                "ai_permission",
                format!("{agent} quer permissão"),
                about(&s.permission.as_ref().map(|p| format!("{} {}", p.tool, p.what)).unwrap_or_default()),
            ),
            _ => ("ai_question", format!("{agent} tem uma pergunta"), about(&s.question)),
        };
        self.notice(id, &title, &body);
        let _ = self.app.emit_to("island", "chime", if kind == "permission" { "question" } else { kind });
    }

    /// One notice, shown where you chose for its kind (Settings → Notifications): a card under the island,
    /// Windows' own notification, or nothing. A card falls back to Windows while the island is hidden (fullscreen).
    pub fn notice(&self, id: &str, title: &str, body: &str) {
        let mode = self.cfg().notices.get(id).cloned().unwrap_or_else(|| "card".into());
        if mode == "off" {
            return;
        }
        let visible = self
            .app
            .get_webview_window("island")
            .map_or(false, |w| w.is_visible().unwrap_or(false));
        if mode == "windows" || !visible {
            let _ = self.app.notification().builder().title(title).body(if body.is_empty() { " " } else { body }).show();
        } else {
            let _ = self.app.emit_to("island", "notice", json!({ "id": id, "title": title, "body": body, "at": now() }));
        }
    }

    /// "Limit almost full": once per window, when the 5-hour use crosses the level you chose.
    fn check_limit(&self, who: &str, five: &Option<Limit>) {
        let Some(l) = five else { return };
        if !self.enabled(if who == "Codex" { "codex" } else { "claude" }) {
            return;
        }
        let level = self.cfg().limit_warn as i64;
        if level <= 0 || l.used < level {
            return;
        }
        let key = format!("{who}|{}|{level}", l.resets_at);
        if !self.limit_warned.lock().unwrap().insert(key) {
            return;
        }
        let reset = match &l.resets_at {
            Value::Number(n) => n.as_i64().map(|s| if s < 1_000_000_000_000 { s * 1000 } else { s }),
            Value::String(s) => chrono::DateTime::parse_from_rfc3339(s).ok().map(|d| d.timestamp_millis()),
            _ => None,
        };
        let body = reset
            .and_then(|ms| Local.timestamp_millis_opt(ms).single())
            .map(|d| format!("Às {} ele volta a encher.", d.format("%H:%M")))
            .unwrap_or_default();
        self.notice("limit", &format!("Você usou {}% do limite de 5h do {who}", l.used), &body);
    }

    /// Send user text to the verified Codex conversation, without creating a new writer.
    pub fn send_reply(&self, sid: &str, id: &str, answer: &str, text: &str) -> Result<crate::codex_reply::Receipt, String> {
        if !self.enabled("codex") { return Err("A conexão com o Codex está desligada.".into()); }
        let (receipt, job) = {
            let sessions = self.sessions.lock().unwrap();
            let session = sessions.iter().find(|s| s.id == sid && s.agent == "codex")
                .ok_or("Esta conversa não está mais disponível na Ilha.")?;
            if reply_target(session) != Some(answer) {
                return Err("Esta resposta já mudou ou o Codex está trabalhando. Aguarde a próxima resposta.".into());
            }
            let path = session.codex_turn.transcript_path().ok_or("Esta conversa não tem um destino verificado.")?;
            if !matches!(crate::codex_lifecycle::origin(&json!({"session_id":sid,"transcript_path":path})), crate::codex_lifecycle::Origin::Root(_)) {
                return Err("Não consegui confirmar o destino desta conversa. Envie pelo Codex.".into());
            }
            self.replies.prepare(sid, id, answer, text, path)?
        };
        let Some(job) = job else { return Ok(receipt) };
        self.emit();
        let receipt = self.replies.send(job);
        self.emit();
        Ok(receipt)
    }

    /// The island answered a permission request.
    pub fn decide(&self, sid: &str, request: u64, behavior: &str) -> Result<(), String> {
        let result = {
            let mut list = self.sessions.lock().unwrap();
            let s = list.iter_mut().find(|s| s.id == sid && s.permission.as_ref().is_some_and(|p| p.request_id == request))
                .ok_or("Este pedido já mudou ou encerrou. Confira a IA.")?;
            let mut waiting = self.waiting.lock().unwrap();
            let result = waiting.decide(sid, request, behavior);
            waiting.sync(s);
            if result.is_ok() && s.permission.is_none() && s.state == "running" {
                s.detail = if behavior == "deny" { "Negado. Continuando…" } else { "Permitido. Continuando…" }.into();
            }
            result
        };
        self.emit();
        result
    }

    /// A permission request ended without an island answer (timeout, or answered in the terminal).
    pub fn cancel_permission(&self, sid: &str, req: u64) {
        let mut list = self.sessions.lock().unwrap();
        let mut waiting = self.waiting.lock().unwrap();
        if !waiting.cancel(sid, req) { return; }
        for s in list.iter_mut().filter(|s| s.id == sid) { waiting.sync(s); }
        drop(waiting);
        drop(list);
        self.emit();
    }

    /// An AI is working or waiting for you (an update waits for this to end).
    pub fn busy(&self) -> bool {
        self.sessions.lock().unwrap().iter().any(|s| s.permission.is_some() || s.state == "running" || (s.state == "question" && s.ended_at == 0))
    }

    pub fn dismiss(&self, sid: &str) {
        self.sessions.lock().unwrap().retain(|s| s.id != sid || s.permission.is_some() || s.state == "running");
        self.emit();
    }

    // ---------- status line ----------

    pub fn on_status(&self, data: &Value) -> String {
        let pct = |v: &Value| v.as_f64().map(|f| f.round() as i64);
        let limit = |v: &Value| {
            pct(&v["used_percentage"]).map(|used| Limit { used, resets_at: v["resets_at"].clone() })
        };
        let model = data["model"]["display_name"].as_str().or(data["model"]["id"].as_str()).unwrap_or("").to_string();
        let context = pct(&data["context_window"]["used_percentage"]);
        {
            let mut usage = self.usage.lock().unwrap();
            if let Some(l) = limit(&data["rate_limits"]["five_hour"]) {
                usage.five_hour = Some(l);
            }
            if let Some(l) = limit(&data["rate_limits"]["seven_day"]) {
                usage.seven_day = Some(l);
            }
            usage.updated_at = now();
            // keep the last numbers: the status line only runs in the terminal, not in the app's Code tab
            if let Ok(text) = serde_json::to_string(&*usage) {
                let _ = crate::write_atomic(&self.data.join("usage.json"), &text);
            }
        }
        let five_now = self.usage.lock().unwrap().five_hour.clone();
        self.check_limit("Claude", &five_now);
        if let Some(sid) = data["session_id"].as_str() {
            if let Some(s) = self.sessions.lock().unwrap().iter_mut().find(|s| s.id == sid) {
                s.model = model.clone();
                s.context = context;
            }
        }
        self.emit();
        let usage = self.usage.lock().unwrap();
        let mut parts = vec!["Ilha".to_string()];
        if !model.is_empty() {
            parts.push(model);
        }
        if let Some(l) = &usage.five_hour {
            parts.push(format!("5h: {}%", l.used));
        }
        if let Some(l) = &usage.seven_day {
            parts.push(format!("semana: {}%", l.used));
        }
        if let Some(c) = context {
            parts.push(format!("contexto: {c}%"));
        }
        parts.join(" · ")
    }

    /// New limit numbers from your account (account_usage.rs).
    pub fn apply_usage(&self, five: Option<Limit>, seven: Option<Limit>, error: Option<String>) {
        {
            let mut usage = self.usage.lock().unwrap();
            if five.is_some() {
                usage.five_hour = five;
            }
            if seven.is_some() {
                usage.seven_day = seven;
            }
            usage.updated_at = now();
            if let Ok(text) = serde_json::to_string(&*usage) {
                let _ = crate::write_atomic(&self.data.join("usage.json"), &text);
            }
        }
        *self.usage_error.lock().unwrap() = error;
        let five = self.usage.lock().unwrap().five_hour.clone();
        self.check_limit("Claude", &five);
        self.emit();
    }

    /// Codex's limits, read from its session files (codex_usage.rs). Only emits when something changed.
    pub fn apply_codex_usage(&self, five: Option<Limit>, seven: Option<Limit>) {
        {
            let mut usage = self.codex_usage.lock().unwrap();
            let same = |a: &Option<Limit>, b: &Option<Limit>| match (a, b) {
                (Some(a), Some(b)) => a.used == b.used && a.resets_at == b.resets_at,
                (None, None) => true,
                _ => false,
            };
            if same(&usage.five_hour, &five) && same(&usage.seven_day, &seven) {
                return;
            }
            usage.five_hour = five;
            usage.seven_day = seven;
            usage.updated_at = now();
        }
        let five = self.codex_usage.lock().unwrap().five_hour.clone();
        self.check_limit("Codex", &five);
        self.emit();
    }

    pub fn set_usage_error(&self, error: Option<String>) {
        *self.usage_error.lock().unwrap() = error;
        let five = self.usage.lock().unwrap().five_hour.clone();
        self.check_limit("Claude", &five);
        self.emit();
    }

    // ---------- settings ----------

    pub fn apply_shortcut(&self) {
        use tauri_plugin_global_shortcut::Shortcut;
        let cfg = self.cfg();
        let gs = self.app.global_shortcut();
        let _ = gs.unregister_all();
        let mut errors = Vec::new();
        let mut taken = std::collections::HashSet::new();
        for (_, keys) in cfg.shortcuts() {
            let keys = keys.trim();
            if keys.is_empty() {
                continue;
            }
            let Ok(shortcut) = keys.parse::<Shortcut>() else {
                errors.push(format!("Atalho inválido: {keys}"));
                continue;
            };
            if !taken.insert(shortcut.id()) {
                errors.push(format!("{keys} está em dois atalhos."));
                continue;
            }
            if let Err(e) = gs.register(shortcut) {
                errors.push(format!("Não consegui usar o atalho {keys}: {e}"));
            }
        }
        let error = if errors.is_empty() { None } else { Some(errors.join(" ")) };
        if let Some(e) = &error {
            self.notice("keys_taken", "Atalho ocupado", e);
        }
        *self.shortcut_error.lock().unwrap() = error;
    }

    /// Which action a pressed shortcut is ("toggle", "note", "join", "allow", "deny").
    pub fn shortcut_action(&self, pressed: &tauri_plugin_global_shortcut::Shortcut) -> Option<&'static str> {
        let cfg = self.cfg();
        let action = cfg
            .shortcuts()
            .into_iter()
            .find(|(_, keys)| keys.trim().parse::<tauri_plugin_global_shortcut::Shortcut>().map_or(false, |s| s.id() == pressed.id()))
            .map(|(action, _)| action);
        action
    }

    pub fn save_config(&self, new: Config) -> Result<(), String> {
        use tauri_plugin_autostart::ManagerExt;
        let old = self.cfg();
        if new.autostart != old.autostart {
            let launcher = self.app.autolaunch();
            let r = if new.autostart { launcher.enable() } else { launcher.disable() };
            r.map_err(|e| format!("Não consegui mudar a inicialização com o Windows: {e}"))?;
        }
        let mut new = new;
        new.links.truncate(4);
        for link in new.links.iter_mut() {
            link.target = crate::links::normalize(&link.target);
        }
        new.claude = *self.claude_installed.lock().unwrap();
        new.save(&self.data.join("config.json"));
        let shortcut_changed = new.shortcuts() != old.shortcuts();
        if new.usage_from_account && !old.usage_from_account {
            crate::account_usage::NOW.store(true, std::sync::atomic::Ordering::SeqCst);
        }
        if !new.usage_from_account {
            *self.usage_error.lock().unwrap() = None;
        }
        *self.cfg.lock().unwrap() = new;
        if shortcut_changed {
            self.apply_shortcut();
        }
        self.emit();
        Ok(())
    }

    pub fn set_claude(&self, on: bool) -> Result<(), String> {
        if on {
            crate::claude::install(&self.token)?;
        } else {
            crate::claude::uninstall()?;
        }
        let installed = crate::claude::is_installed();
        *self.claude_installed.lock().unwrap() = installed;
        if !installed {
            self.forget("claude");
        }
        {
            let mut cfg = self.cfg.lock().unwrap();
            cfg.claude = installed;
            cfg.save(&self.data.join("config.json"));
        }
        self.emit();
        Ok(())
    }

    pub fn set_codex(&self, on: bool) -> Result<(), String> {
        if on {
            crate::codex::install(&self.token)?;
        } else {
            crate::codex::uninstall()?;
        }
        let installed = crate::codex::is_installed();
        *self.codex_installed.lock().unwrap() = installed;
        if !installed {
            self.forget("codex");
        }
        self.emit();
        Ok(())
    }

    /// Drops a disconnected agent's sessions; its open permission requests fall back to the agent's own prompt.
    fn forget(&self, agent: &str) {
        let mut sessions = self.sessions.lock().unwrap();
        let mut waiting = self.waiting.lock().unwrap();
        sessions.retain(|s| {
            let keep = s.agent != agent;
            if !keep {
                waiting.clear(agent, &s.id);
            }
            keep
        });
    }

    pub fn clear_history(&self) {
        self.history.lock().unwrap().clear();
        let _ = std::fs::remove_file(self.data.join("history.json"));
        self.emit();
    }

    pub fn note_path(&self) -> PathBuf {
        self.data.join("note.txt")
    }

    pub fn notify(&self, title: &str, body: &str) {
        let _ = self.app.notification().builder().title(title).body(body).show();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recent_session_limit_never_evicts_an_older_approval_or_question() {
        let mut list: Vec<_> = (1..=12).map(|at| Session {
            id: at.to_string(), state: "running".into(), updated_at: at, ..Default::default()
        }).collect();
        list[0].permission = Some(codex_permission(&json!({"tool_name":"Bash","tool_input":{"command":"npm test"}})));
        list[1].state = "question".into();
        trim_sessions(&mut list);
        assert_eq!(list.len(), MAX_SESSIONS + 2);
        assert!(list.iter().any(|s| s.id == "1" && s.permission.is_some()));
        assert!(list.iter().any(|s| s.id == "2" && s.state == "question"));
        assert!(!list.iter().any(|s| s.id == "3" || s.id == "4"));
    }

    #[test]
    fn codex_approvals_display_full_commands_patches_and_reasons() {
        let command = format!("echo {} ; final-command", "x".repeat(1200));
        for tool in ["Bash", "apply_patch", "functions.exec_command"] {
            let permission = codex_permission(&json!({"tool_name":tool,"tool_input":{"command":command,"description":"Motivo da ação"}}));
            assert_eq!(permission.what, format!("Motivo da ação\n\n{command}"));
            assert!(!permission.always);
        }
        let input = json!({"path":"C:/projeto","option":true});
        let permission = codex_permission(&json!({"tool_name":"mcp__server__tool","tool_input":input}));
        assert_eq!(serde_json::from_str::<Value>(&permission.what).unwrap(), input);
    }

    #[test]
    fn claude_completion_clears_pending_input_even_with_question_punctuation_or_no_answer() {
        for message in ["Tarefa concluída.", "Tarefa concluída. Quer continuar?", ""] {
            let mut s = Session { agent: "claude".into(), state: "question".into(), question: "Uma pergunta antiga".into(),
                permission: Some(codex_permission(&json!({}))),
                steps: vec![Step { state: "running".into(), ..Default::default() }], ..Default::default() };
            finish_claude(&mut s, message, 123);
            assert_eq!(s.state, "done");
            assert_eq!(s.ended_at, 123);
            assert!(s.question.is_empty()); assert!(s.permission.is_none());
            assert_eq!(s.last_message, message);
            assert_eq!(s.steps[0].state, "done");
        }
    }

    #[test]
    fn claude_notifications_do_not_reopen_completed_sessions_or_create_permanent_empty_cards() {
        let sessions = vec![Session { id: "claude-chat".into(), agent: "claude".into(), state: "done".into(),
            ended_at: 12, last_message: "Pronto".into(), ..Default::default() }];
        let event = json!({"session_id":"claude-chat", "notification_type":"agent_needs_input", "message":"Aviso do Claude"});
        let notice = claude_notice(&sessions, "claude", &event).unwrap();
        assert_eq!(notice.question, "Aviso do Claude");
        assert_eq!(sessions[0].state, "done"); assert!(sessions[0].question.is_empty());
        assert_eq!(sessions[0].ended_at, 12);
        let empty = Vec::new();
        assert!(claude_notice(&empty, "claude", &event).is_some());
        assert!(empty.is_empty());
        assert!(claude_notice(&sessions, "claude", &json!({"notification_type":"other"})).is_none());
    }

    #[test]
    fn replying_requires_a_completed_codex_answer_and_a_new_turn_provides_a_new_target() {
        use crate::codex_lifecycle as life;
        let path = std::env::temp_dir().join(format!("ilha-reply-target-{}.jsonl", uuid::Uuid::new_v4()));
        let mut s = Session { agent: "codex".into(), ..Default::default() };
        for (turn, at) in [("answer-1", 1000), ("answer-2", 3000)] {
            life::apply(&mut s, &json!({"hook_event_name":"UserPromptSubmit", "turn_id":turn, "prompt":"Teste"}), at);
            assert!(reply_target(&s).is_none());
            std::fs::write(&path, format!("{}\n", json!({"type":"event_msg", "timestamp":chrono::DateTime::from_timestamp_millis(at + 1000).unwrap().to_rfc3339(),
                "payload":{"type":"task_complete", "turn_id":turn, "last_agent_message":"Resposta do Codex"}}))).unwrap();
            life::attach(&mut s, path.clone());
            life::reconcile(&mut s, at + 1001);
            assert_eq!(reply_target(&s), Some(turn));
            let mut empty = s.clone(); empty.last_message.clear();
            assert!(reply_target(&empty).is_none());
        }
        std::fs::remove_file(path).unwrap();
    }
}

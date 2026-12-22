//! Codex lifecycle, independent from Claude's hooks. A tool result is not a new
//! turn, and Stop is provisional when a local transcript can confirm completion.
use crate::{codex_activity, core::Session};
use serde_json::Value;
use std::{collections::VecDeque, fs::File, io::{BufRead, BufReader, Read, Seek, SeekFrom}, path::{Path, PathBuf}, sync::Arc, time::{Duration, SystemTime}};

const TAIL: u64 = 512 * 1024;
const LOST_AFTER: i64 = 120_000;

#[derive(Clone, Default)]
pub struct Turn {
    id: String,
    closed: bool,
    completed: VecDeque<String>,
    transcript: Option<PathBuf>,
    stamp: Option<(u64, SystemTime)>,
    observed_prompt: bool,
    pending_stop: Option<i64>,
}

impl Turn {
    pub fn completed_id(&self) -> Option<&str> {
        (self.closed && !self.id.is_empty()).then_some(self.id.as_str())
    }

    pub fn transcript_path(&self) -> Option<&Path> { self.transcript.as_deref() }

    pub fn active_id(&self) -> Option<&str> {
        (!self.closed && !self.id.is_empty()).then_some(self.id.as_str())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Effect { Ignored, Changed, Question, Done }

pub enum Origin { Root(PathBuf), Background, Unknown }

fn home() -> Option<PathBuf> {
    std::env::var_os("CODEX_HOME").map(PathBuf::from).or_else(|| dirs::home_dir().map(|p| p.join(".codex")))
}

fn background(meta: &Value) -> bool {
    meta["source"].get("subagent").is_some()
        || meta["source"].get("internal").is_some()
        || matches!(meta["thread_source"].as_str(), Some("guardian_review" | "memory_consolidation" | "subagent"))
}

/// Only the metadata header of a Codex-owned local transcript is read. No tool
/// output, instructions, or arbitrary hook-supplied filesystem path is executed.
pub fn origin(ev: &Value) -> Origin {
    let Some(home) = home() else { return Origin::Unknown };
    origin_in(ev, &home)
}

fn origin_in(ev: &Value, home: &Path) -> Origin {
    let Some(raw) = ev["transcript_path"].as_str().filter(|s| !s.is_empty()) else { return Origin::Unknown };
    let Ok(path) = Path::new(raw).canonicalize() else { return Origin::Unknown };
    if !["sessions", "archived_sessions"].iter().filter_map(|d| home.join(d).canonicalize().ok()).any(|root| path.starts_with(root)) {
        return Origin::Unknown;
    }
    let Ok(file) = File::open(&path) else { return Origin::Unknown };
    let mut first = String::new();
    if BufReader::new(file.take(256 * 1024)).read_line(&mut first).is_err() { return Origin::Unknown; }
    let Ok(record) = serde_json::from_str::<Value>(&first) else { return Origin::Unknown };
    if record["type"] != "session_meta" { return Origin::Unknown; }
    let meta = &record["payload"];
    if background(meta) { return Origin::Background; }
    let id = meta["id"].as_str().or(meta["session_id"].as_str());
    if id != ev["session_id"].as_str() { return Origin::Unknown; }
    Origin::Root(path)
}

pub fn is_child_event(ev: &Value) -> bool {
    ev["review_only"] == true || (ev["agent_id"].as_str().is_some_and(|s| !s.is_empty())
        && !matches!(ev["hook_event_name"].as_str(), Some("SubagentStart" | "SubagentStop")))
}

fn clip(text: &str, max: usize) -> String {
    let text = text.trim();
    if text.chars().count() > max { text.chars().take(max).collect::<String>() + "…" } else { text.to_string() }
}

fn begin(s: &mut Session, id: &str, at: i64, prompt: Option<&str>) {
    if !s.codex_turn.id.is_empty() && s.codex_turn.id != id {
        remember(&mut s.codex_turn);
    }
    s.codex_turn.id = id.into();
    s.codex_turn.closed = false;
    s.codex_turn.observed_prompt = prompt.is_some();
    s.codex_turn.pending_stop = None;
    s.codex_turn.stamp = None;
    s.state = "running".into();
    s.started_at = at;
    s.ended_at = 0;
    s.detail = "Pensando…".into();
    s.prompt = clip(prompt.unwrap_or(""), 300);
    s.last_message.clear();
    s.question.clear();
    s.permission = None;
    s.suggestions.clear();
    s.steps.clear();
    s.files.clear();
}

fn remember(turn: &mut Turn) {
    if !turn.id.is_empty() && !turn.completed.contains(&turn.id) {
        turn.completed.push_back(turn.id.clone());
        if turn.completed.len() > 32 { turn.completed.pop_front(); }
    }
}

fn complete(s: &mut Session, at: i64, message: &str) -> Effect {
    if s.codex_turn.closed { return Effect::Ignored; }
    // A buffered/retried prompt received after its recorded completion is not
    // a fresh completion to announce after restarting the island.
    let has_answer = !message.trim().is_empty();
    let notify = has_answer && s.codex_turn.observed_prompt && at >= s.started_at.saturating_sub(2_000);
    s.codex_turn.closed = true;
    s.codex_turn.pending_stop = None;
    remember(&mut s.codex_turn);
    s.state = if has_answer { "done" } else { "idle" }.into();
    s.detail = if has_answer { "Pronto" } else { "Tarefa encerrada sem resposta final" }.into();
    s.ended_at = at.max(s.started_at);
    s.updated_at = s.ended_at;
    s.last_message = clip(message, 4000);
    s.permission = None;
    s.question.clear();
    s.suggestions.clear();
    for step in s.steps.iter_mut().filter(|step| step.state == "running") {
        step.state = if has_answer { "done" } else { "cancelled" }.into();
    }
    if notify { Effect::Done } else { Effect::Changed }
}

pub fn apply(s: &mut Session, ev: &Value, at: i64) -> Effect {
    if is_child_event(ev) { return Effect::Ignored; }
    let event = ev["hook_event_name"].as_str().unwrap_or("");
    let id = ev["turn_id"].as_str().unwrap_or("");
    if id.is_empty() || s.codex_turn.completed.iter().any(|t| t == id) { return Effect::Ignored; }
    if event == "UserPromptSubmit" {
        if s.codex_turn.id == id {
            if s.codex_turn.observed_prompt { return Effect::Ignored; }
            // The transport can deliver the first tool before the prompt hook.
            s.codex_turn.observed_prompt = true;
            s.prompt = clip(ev["prompt"].as_str().unwrap_or(""), 300);
        } else {
            begin(s, id, at, ev["prompt"].as_str());
        }
    } else {
        if s.codex_turn.id.is_empty() && matches!(event, "PreToolUse" | "PermissionRequest") {
            // Reconnect mid-task: show activity, but never announce a historical completion.
            begin(s, id, at, None);
        }
        if s.codex_turn.id != id || s.codex_turn.closed { return Effect::Ignored; }
        match event {
            "PreToolUse" => {
                let call = ev["tool_use_id"].as_str().unwrap_or("");
                if !call.is_empty() && s.steps.iter().any(|step| step.id == call) { return Effect::Ignored; }
                s.codex_turn.pending_stop = None;
                s.ended_at = 0;
                codex_activity::pre(s, ev);
            }
            "PostToolUse" => {
                if s.codex_turn.pending_stop.is_some() { return Effect::Ignored; }
                let call = ev["tool_use_id"].as_str().unwrap_or("");
                if !call.is_empty() && s.steps.iter().any(|step| step.id == call && step.state != "running") { return Effect::Ignored; }
                codex_activity::post(s, ev);
            }
            "PermissionRequest" => codex_activity::permission_request(s),
            "SubagentStart" => codex_activity::subagent_start(s, ev),
            "SubagentStop" => codex_activity::subagent_stop(s, ev),
            "PreCompact" => s.detail = "Compactando contexto…".into(),
            "PostCompact" => s.detail = "Pensando…".into(),
            "Interrupt" => {
                codex_activity::interrupt(s, at);
                s.codex_turn.closed = true;
                remember(&mut s.codex_turn);
            }
            "Stop" => {
                if s.codex_turn.pending_stop.is_some() { return Effect::Ignored; }
                s.codex_turn.pending_stop = Some(at);
            }
            _ => return Effect::Ignored,
        }
    }
    s.updated_at = at;
    if let Some(model) = ev["model"].as_str() { s.model = model.into(); }
    if event == "PreToolUse" && s.state == "question" { Effect::Question } else { Effect::Changed }
}

pub fn attach(s: &mut Session, path: PathBuf) {
    if s.codex_turn.transcript.as_ref() != Some(&path) {
        s.codex_turn.transcript = Some(path);
        s.codex_turn.stamp = None;
    }
}

#[derive(Debug, PartialEq, Eq)]
struct End { at: i64, message: String, interrupted: bool }

fn last_end(text: &str, turn: &str) -> Option<End> {
    for line in text.lines().rev() {
        let Ok(record) = serde_json::from_str::<Value>(line) else { continue };
        if record["type"] != "event_msg" { continue; }
        let payload = &record["payload"];
        if payload["turn_id"].as_str() != Some(turn) { continue; }
        let interrupted = match payload["type"].as_str() {
            Some("task_complete") => false,
            Some("turn_aborted") => true,
            _ => continue,
        };
        let at = chrono::DateTime::parse_from_rfc3339(record["timestamp"].as_str()?).ok()?.timestamp_millis();
        return Some(End { at, message: payload["last_agent_message"].as_str().unwrap_or("").into(), interrupted });
    }
    None
}

pub fn reconcile(s: &mut Session, at: i64) -> Effect {
    if s.codex_turn.id.is_empty() || s.codex_turn.closed { return Effect::Ignored; }
    let read = || -> Option<((u64, SystemTime), String)> {
        let path = s.codex_turn.transcript.as_ref()?;
        let mut file = File::open(path).ok()?;
        let meta = file.metadata().ok()?;
        let stamp = (meta.len(), meta.modified().ok()?);
        if s.codex_turn.stamp == Some(stamp) { return None; }
        file.seek(SeekFrom::Start(meta.len().saturating_sub(TAIL))).ok()?;
        let mut bytes = Vec::new();
        file.take(TAIL).read_to_end(&mut bytes).ok()?;
        Some((stamp, String::from_utf8_lossy(&bytes).into_owned()))
    };
    if let Some((stamp, text)) = read() {
        s.codex_turn.stamp = Some(stamp);
        if let Some(end) = last_end(&text, &s.codex_turn.id) {
            if end.interrupted {
                codex_activity::interrupt(s, end.at.max(s.started_at));
                s.codex_turn.closed = true;
                remember(&mut s.codex_turn);
                return Effect::Changed;
            }
            return complete(s, end.at, &end.message);
        }
    }
    // Stop is a pre-completion hook: another hook can ask Codex to continue.
    // If confirmation is missing, stop the timer silently without claiming done.
    if s.codex_turn.pending_stop.is_some_and(|stop| at - stop >= 2_000)
        && matches!(s.state.as_str(), "running" | "question") {
        codex_activity::interrupt(s, at);
        s.detail = "Resposta recebida; aguardando confirmação de término".into();
        return Effect::Changed;
    }
    // A missing/unsupported transcript must not leave a perpetual "thinking"
    // timer or be relabelled as success. Long verified tasks have no time limit.
    let unavailable = s.codex_turn.transcript.as_ref().is_none_or(|p| !p.is_file());
    if unavailable && at - s.updated_at > LOST_AFTER && s.state == "running" {
        codex_activity::interrupt(s, at);
        s.detail = "Acompanhamento indisponível; confira o Codex".into();
        return Effect::Changed;
    }
    Effect::Ignored
}

pub fn spawn(core: Arc<crate::core::Core>) {
    std::thread::spawn(move || loop {
        core.reconcile_codex();
        std::thread::sleep(Duration::from_secs(1));
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::io::Write;

    const START: i64 = 1_796_755_578_000;
    struct Transcript { root: PathBuf, path: PathBuf }
    impl Transcript {
        fn new(meta: Value) -> Self {
            let root = std::env::temp_dir().join(format!("ilha-lifecycle-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(root.join("sessions")).unwrap();
            let path = root.join("sessions/rollout-test.jsonl");
            std::fs::write(&path, format!("{}\n", json!({"type":"session_meta", "payload":meta}))).unwrap();
            Self { root, path }
        }
        fn record(&self, kind: &str, turn: &str, at: i64) {
            self.append(&format!("{}\n", json!({
                "timestamp":chrono::DateTime::from_timestamp_millis(at).unwrap().to_rfc3339(),
                "type":"event_msg", "payload":{"type":kind,"turn_id":turn,"last_agent_message":"Tarefa concluída."}
            })));
        }
        fn append(&self, text: &str) {
            std::fs::OpenOptions::new().append(true).open(&self.path).unwrap().write_all(text.as_bytes()).unwrap();
        }
    }
    impl Drop for Transcript {
        fn drop(&mut self) {
            let _ = std::fs::remove_file(&self.path);
            let _ = std::fs::remove_dir(self.root.join("sessions"));
            let _ = std::fs::remove_dir(&self.root);
        }
    }
    fn ev(name: &str, turn: &str) -> Value {
        json!({"hook_event_name":name,"session_id":"root","turn_id":turn,"prompt":"Ajuste o projeto","tool_name":"Bash","tool_use_id":"call","tool_input":{"command":"npm run build"}})
    }
    fn root() -> Transcript {
        Transcript::new(json!({"id":"root","source":"vscode","thread_source":"user"}))
    }

    #[test]
    fn actual_end_stops_the_timer_once_and_late_tools_cannot_reopen_it() {
        let log = root();
        log.record("task_started", "a", START);
        let mut s = Session::default();
        attach(&mut s, log.path.clone());
        assert_eq!(apply(&mut s, &ev("UserPromptSubmit", "a"), START), Effect::Changed);
        apply(&mut s, &ev("PreToolUse", "a"), START + 1);
        apply(&mut s, &ev("PostToolUse", "a"), START + 1000);
        assert_eq!(apply(&mut s, &ev("Stop", "a"), START + 141_000), Effect::Changed);
        assert_ne!(reconcile(&mut s, START + 141_000), Effect::Done);
        log.record("task_complete", "a", START + 141_000);
        assert_eq!(reconcile(&mut s, START + 420_000), Effect::Done);
        assert_eq!(s.ended_at - s.started_at, 141_000);
        assert_eq!(s.state, "done");
        for name in ["Stop", "PreToolUse", "PostToolUse", "PermissionRequest", "Interrupt", "UserPromptSubmit"] {
            assert_eq!(apply(&mut s, &ev(name, "a"), START + 430_000), Effect::Ignored, "{name}");
        }
        assert_eq!(reconcile(&mut s, START + 440_000), Effect::Ignored);
        assert_eq!(s.state, "done");
    }

    #[test]
    fn missing_stop_hook_is_recovered_from_the_real_completion() {
        let log = root();
        let mut s = Session::default();
        attach(&mut s, log.path.clone());
        apply(&mut s, &ev("UserPromptSubmit", "a"), START);
        log.record("task_complete", "a", START + 30_000);
        assert_eq!(reconcile(&mut s, START + 31_000), Effect::Done);
        assert_eq!(s.last_message, "Tarefa concluída.");
    }

    #[test]
    fn stale_turns_and_background_tools_do_not_mutate_the_current_turn() {
        let mut s = Session::default();
        apply(&mut s, &ev("UserPromptSubmit", "a"), START);
        apply(&mut s, &ev("UserPromptSubmit", "b"), START + 1);
        for name in ["UserPromptSubmit", "Stop", "PostToolUse", "Interrupt"] {
            assert_eq!(apply(&mut s, &ev(name, "a"), START + 2), Effect::Ignored);
        }
        let mut child = ev("Stop", "b");
        child["agent_id"] = json!("worker");
        assert_eq!(apply(&mut s, &child, START + 3), Effect::Ignored);
        let mut review = ev("PreToolUse", "b");
        review["review_only"] = json!(true);
        assert_eq!(apply(&mut s, &review, START + 4), Effect::Ignored);
        assert_eq!(s.state, "running");
        assert_eq!(s.started_at, START + 1);
        assert!(s.steps.is_empty());
    }

    #[test]
    fn internal_review_sessions_and_external_paths_are_filtered() {
        let log = Transcript::new(json!({"id":"guardian","source":{"subagent":{"other":"guardian"}},"thread_source":"guardian_review"}));
        let event = json!({"session_id":"guardian","transcript_path":log.path});
        assert!(matches!(origin_in(&event, &log.root), Origin::Background));
        assert!(matches!(origin_in(&event, &log.root.join("unrelated")), Origin::Unknown));
        let log = root();
        let event = json!({"session_id":"root","transcript_path":log.path});
        assert!(matches!(origin_in(&event, &log.root), Origin::Root(_)));
        let wrong = json!({"session_id":"other","transcript_path":log.path});
        assert!(matches!(origin_in(&wrong, &log.root), Origin::Unknown));
        assert!(background(&json!({"source":{"internal":"guardian"}})));
        assert!(background(&json!({"source":{"internal":"memory_consolidation"}})));
    }

    #[test]
    fn unconfirmed_stop_is_silent_and_does_not_remain_thinking() {
        let mut s = Session::default();
        apply(&mut s, &ev("UserPromptSubmit", "a"), START);
        apply(&mut s, &ev("PreToolUse", "a"), START + 1);
        assert_eq!(apply(&mut s, &ev("Stop", "a"), START + 100), Effect::Changed);
        assert_eq!(apply(&mut s, &ev("Stop", "a"), START + 1000), Effect::Ignored);
        assert_eq!(reconcile(&mut s, START + 2101), Effect::Changed);
        assert_eq!(s.state, "idle");
        assert!(s.detail.contains("aguardando confirmação"));
        assert_eq!(apply(&mut s, &ev("PostToolUse", "a"), START + 3000), Effect::Ignored);
        assert_eq!(reconcile(&mut s, START + 5000), Effect::Ignored);
    }

    #[test]
    fn reconnects_and_orphan_stops_never_announce_historical_tasks() {
        let log = root();
        let mut s = Session::default();
        assert_eq!(apply(&mut s, &ev("Stop", "a"), START), Effect::Ignored);
        attach(&mut s, log.path.clone());
        apply(&mut s, &ev("PreToolUse", "a"), START);
        log.record("task_complete", "a", START + 1000);
        assert_eq!(reconcile(&mut s, START + 2000), Effect::Changed);
        assert_eq!(s.state, "done");
        let mut replay = Session::default();
        attach(&mut replay, log.path.clone());
        apply(&mut replay, &ev("UserPromptSubmit", "a"), START + 60_000);
        assert_eq!(reconcile(&mut replay, START + 61_000), Effect::Changed);
        assert_eq!(replay.state, "done");
    }

    #[test]
    fn incomplete_tail_and_other_turn_completions_do_not_finish_the_active_turn() {
        let log = root();
        let mut s = Session::default();
        attach(&mut s, log.path.clone());
        apply(&mut s, &ev("UserPromptSubmit", "a"), START);
        log.record("task_complete", "old", START + 1000);
        log.append("{\"type\":\"event_msg\"");
        assert_eq!(reconcile(&mut s, START + 20_000), Effect::Ignored);
        assert_eq!(s.state, "running");
        log.append("}\n");
        log.record("task_complete", "a", START + 30_000);
        assert_eq!(reconcile(&mut s, START + 31_000), Effect::Done);
    }

    #[test]
    fn long_verified_work_is_not_finished_by_a_timer_and_aborts_are_silent() {
        let log = root();
        let mut s = Session::default();
        attach(&mut s, log.path.clone());
        apply(&mut s, &ev("UserPromptSubmit", "a"), START);
        log.record("task_started", "a", START);
        assert_eq!(reconcile(&mut s, START + 900_000), Effect::Ignored);
        assert_eq!(s.state, "running");
        log.record("turn_aborted", "a", START + 910_000);
        assert_eq!(reconcile(&mut s, START + 911_000), Effect::Changed);
        assert_eq!(s.state, "idle");
        assert_eq!(apply(&mut s, &ev("PostToolUse", "a"), START + 912_000), Effect::Ignored);
    }

    #[test]
    fn duplicate_questions_do_not_notify_twice_and_late_prompt_keeps_the_steps() {
        let mut s = Session::default();
        apply(&mut s, &ev("PreToolUse", "a"), START);
        apply(&mut s, &ev("UserPromptSubmit", "a"), START + 1);
        assert_eq!(s.steps.len(), 1);
        assert_eq!(s.started_at, START);
        let mut question = ev("PreToolUse", "a");
        question["tool_name"] = json!("request_user_input");
        question["tool_use_id"] = json!("question");
        question["tool_input"] = json!({"questions":[{"question":"Qual ambiente?"}]});
        assert_eq!(apply(&mut s, &question, START + 2), Effect::Question);
        assert_eq!(apply(&mut s, &question, START + 3), Effect::Ignored);
        assert_eq!(s.question, "Qual ambiente?");
    }

    #[test]
    fn an_end_without_a_final_answer_does_not_announce_success() {
        let mut s = Session::default();
        apply(&mut s, &ev("UserPromptSubmit", "a"), START);
        assert_eq!(complete(&mut s, START + 1000, ""), Effect::Changed);
        assert_eq!(s.state, "idle");
        assert_ne!(s.detail, "Pronto");
    }
}

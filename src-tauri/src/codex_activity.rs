//! Translate Codex's hook payloads without relying on the unstable rollout format.
use serde_json::Value;

use crate::core::{Session, Step};

fn short(text: &str, max: usize) -> String {
    let text = text.trim();
    let result: String = text.chars().take(max).collect();
    if text.chars().count() > max { result + "…" } else { result }
}

fn name(path: &str) -> &str {
    path.trim_end_matches(['/', '\\']).rsplit(['/', '\\']).next().unwrap_or(path)
}

fn tool(ev: &Value) -> &str {
    ev["tool_name"].as_str().unwrap_or("").strip_prefix("functions.").unwrap_or_else(|| ev["tool_name"].as_str().unwrap_or(""))
}

fn input(ev: &Value) -> Value {
    let input = &ev["tool_input"];
    input.as_str().and_then(|s| serde_json::from_str(s).ok()).unwrap_or_else(|| input.clone())
}

/// Patch headers are the source of truth; never infer changed files from shell text.
pub fn patch_files(ev: &Value) -> Vec<String> {
    if tool(ev) != "apply_patch" { return Vec::new(); }
    let input = input(ev);
    let patch = input["command"].as_str().or(input["patch"].as_str()).or(input["input"].as_str()).or(input.as_str()).unwrap_or("");
    let mut files = Vec::new();
    for line in patch.lines() {
        for prefix in ["*** Add File: ", "*** Update File: ", "*** Delete File: ", "*** Move to: "] {
            if let Some(path) = line.strip_prefix(prefix) {
                let path = path.trim().to_string();
                if !path.is_empty() && !files.contains(&path) { files.push(path); }
            }
        }
    }
    files
}

pub fn describe(ev: &Value) -> (String, String) {
    let input = input(ev);
    let s = |key: &str| input[key].as_str().unwrap_or("");
    let (label, target) = match tool(ev) {
        "Bash" | "PowerShell" | "exec_command" | "shell_command" | "shell" => {
            let command = input["command"].as_str().or(input["cmd"].as_str()).map(str::to_string)
                .or_else(|| input["command"].as_array().map(|a| a.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(" "))).unwrap_or_default();
            let first = command.split_whitespace().next().unwrap_or("").to_ascii_lowercase();
            // Only classify simple reads; a script/pipeline remains a command.
            let label = if command.contains([';', '|', '\n', '&']) { "Rodando" } else {
                match first.as_str() {
                    "cat" | "get-content" | "type" | "head" | "tail" => "Lendo",
                    "rg" if command.split_whitespace().any(|arg| arg == "--files") => "Procurando",
                    "rg" | "grep" | "select-string" => "Buscando",
                    "ls" | "dir" | "get-childitem" => "Listando",
                    _ => "Rodando",
                }
            };
            (label, short(&command, 140))
        }
        "apply_patch" => {
            let files = patch_files(ev);
            let target = files.iter().map(|p| name(p)).collect::<Vec<_>>().join(", ");
            ("Editando", short(&target, 140))
        }
        "read_file" | "Read" => ("Lendo", name(input["file_path"].as_str().or(input["path"].as_str()).unwrap_or("")).to_string()),
        "update_plan" => ("Planejando", short(s("explanation"), 140)),
        "spawn_agent" | "Agent" => ("Criando subagente", short(input["message"].as_str().or(input["description"].as_str()).unwrap_or(""), 140)),
        "send_input" | "send_message" => ("Orientando subagente", short(s("message"), 140)),
        "wait_agent" => ("Esperando subagente", String::new()),
        "wait" | "write_stdin" => ("Aguardando ferramenta", String::new()),
        "request_user_input" => ("Perguntando", short(input["questions"][0]["question"].as_str().unwrap_or("Codex precisa de você."), 400)),
        "view_image" => ("Abrindo imagem", name(s("path")).to_string()),
        t if t.starts_with("mcp__") => ("Ferramenta", t.rsplit("__").next().unwrap_or(t).to_string()),
        t => ("Ferramenta", t.to_string()),
    };
    (label.into(), target)
}

/// The text inside a tool response: Codex sends local tools' model-facing output as a plain string.
fn response_text(response: &Value) -> String {
    match response {
        Value::String(s) => s.clone(),
        Value::Object(o) => o.get("output").and_then(Value::as_str).unwrap_or("").to_string(),
        Value::Array(a) => a.iter().filter_map(|c| c["text"].as_str()).collect::<Vec<_>>().join("
"),
        _ => String::new(),
    }
}

/// Codex reports nonzero exits through PostToolUse, not PostToolUseFailure. Its output is usually text:
/// apply_patch starts with "Exit code: N"; a Bash response is only the command's output and carries no exit code.
pub fn failed(ev: &Value) -> bool {
    let response = &ev["tool_response"];
    let response = response.as_str().and_then(|s| serde_json::from_str::<Value>(s).ok()).filter(Value::is_object).unwrap_or_else(|| response.clone());
    if response["isError"] == true || response["is_error"] == true || response["success"] == false
        || response["exit_code"].as_i64().or(response["metadata"]["exit_code"].as_i64()).is_some_and(|code| code != 0) {
        return true;
    }
    let text = response_text(&response);
    let first = text.lines().next().unwrap_or("").trim();
    let code = first.strip_prefix("Exit code:").or_else(|| first.strip_prefix("Process exited with code"))
        .and_then(|rest| rest.trim().parse::<i64>().ok());
    if code.is_some_and(|code| code != 0) { return true; }
    // A patch that did not apply may come back without an exit code.
    tool(ev) == "apply_patch" && code.is_none() && !text.trim().is_empty() && !text.contains("Success.")
}

pub fn pre(s: &mut Session, ev: &Value) {
    let (label, target) = describe(ev);
    s.permission = None;
    s.question.clear();
    s.state = if tool(ev) == "request_user_input" { "question" } else { "running" }.into();
    s.detail = if target.is_empty() { label.clone() } else { format!("{label} {target}") };
    if s.state == "question" { s.question = target.clone(); }
    let id = ev["tool_use_id"].as_str().unwrap_or("");
    // An HTTP retry must not duplicate the same invocation.
    if !id.is_empty() && s.steps.iter().any(|step| step.id == id) { return; }
    s.steps.push(Step { id: id.into(), label, target, state: "running".into() });
    if s.steps.len() > 40 { s.steps.remove(0); }
}

/// PermissionRequest also runs for automatic approval checks. It is not evidence
/// that Codex is asking the user a question, so it must not trigger a notice.
pub fn permission_request(s: &mut Session) {
    s.permission = None;
    s.suggestions.clear();
    if s.steps.iter().any(|step| step.state == "running" && step.label == "Perguntando") {
        return;
    }
    s.state = "running".into();
    s.question.clear();
    s.detail = "Verificando permissão no Codex…".into();
}

pub fn post(s: &mut Session, ev: &Value) {
    let id = ev["tool_use_id"].as_str().unwrap_or("");
    let failed = failed(ev);
    if let Some(step) = s.steps.iter_mut().rev().find(|step| if id.is_empty() { step.state == "running" } else { step.id == id }) {
        step.state = if failed { "failed" } else { "done" }.into();
    } else {
        // Covers reconnecting while a tool was already running.
        let (label, target) = describe(ev);
        s.steps.push(Step { id: id.into(), label, target, state: if failed { "failed" } else { "done" }.into() });
        if s.steps.len() > 40 { s.steps.remove(0); }
    }
    if !failed {
        for file in patch_files(ev) {
            if !s.files.contains(&file) { s.files.push(file); }
        }
    }
    s.permission = None;
    s.question.clear();
    s.state = "running".into();
    refresh(s, if failed { "A ferramenta falhou; Codex continua…" } else { "Pensando…" });
}

/// Shows the newest unfinished action, or `idle` when nothing is running; an open question stays on top.
fn refresh(s: &mut Session, idle: &str) {
    s.detail = s.steps.iter().rev().find(|step| step.state == "running")
        .map(|step| if step.target.is_empty() { step.label.clone() } else { format!("{} {}", step.label, step.target) })
        .unwrap_or_else(|| idle.into());
    if let Some(question) = s.steps.iter().rev().find(|step| step.state == "running" && step.label == "Perguntando") {
        s.state = "question".into();
        s.question = question.target.clone();
        s.detail = "Tem uma pergunta para você".into();
    }
}

fn agent_step(ev: &Value) -> String {
    format!("agent:{}", ev["agent_id"].as_str().unwrap_or(""))
}

/// A subagent is one step of its parent's session, running until SubagentStop; it never notifies on its own.
pub fn subagent_start(s: &mut Session, ev: &Value) {
    let id = agent_step(ev);
    if !s.steps.iter().any(|step| step.id == id) {
        let target = short(ev["agent_type"].as_str().unwrap_or(""), 60);
        s.steps.push(Step { id, label: "Subagente".into(), target, state: "running".into() });
        if s.steps.len() > 40 { s.steps.remove(0); }
    }
    if s.state == "running" { refresh(s, "Pensando…"); }
}

pub fn subagent_stop(s: &mut Session, ev: &Value) {
    let id = agent_step(ev);
    match s.steps.iter_mut().find(|step| step.id == id) {
        Some(step) => step.state = "done".into(),
        None => {
            let target = short(ev["agent_type"].as_str().unwrap_or(""), 60);
            s.steps.push(Step { id, label: "Subagente".into(), target, state: "done".into() });
            if s.steps.len() > 40 { s.steps.remove(0); }
        }
    }
    if s.state == "running" { refresh(s, "Pensando…"); }
}

pub fn interrupt(s: &mut Session, now: i64) {
    s.state = "idle".into();
    s.detail = "Interrompido".into();
    s.ended_at = now;
    s.permission = None;
    s.question.clear();
    s.suggestions.clear();
    for step in s.steps.iter_mut().filter(|step| step.state == "running") { step.state = "cancelled".into(); }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn automatic_permission_checks_are_activity_and_real_questions_still_wait() {
        let mut s = Session::default();
        let command = json!({"tool_name":"Bash","tool_use_id":"c","tool_input":{"command":"npm test"}});
        pre(&mut s, &command);
        permission_request(&mut s);
        assert_eq!(s.state, "running");
        assert!(s.question.is_empty());
        assert!(s.permission.is_none());
        post(&mut s, &command);
        assert_eq!(s.state, "running");
        let question = json!({"tool_name":"request_user_input","tool_use_id":"q","tool_input":{"questions":[{"question":"Qual opção?"}]}});
        pre(&mut s, &question);
        permission_request(&mut s);
        assert_eq!(s.state, "question");
        assert_eq!(s.question, "Qual opção?");
    }

    #[test]
    fn canonical_and_native_shell_inputs_are_described() {
        for (tool, input) in [("Bash", json!({"command":"cargo test"})), ("functions.exec_command", json!({"cmd":"cargo test"})), ("shell", json!({"command":["cargo","test"]}))] {
            assert_eq!(describe(&json!({"tool_name":tool,"tool_input":input})), ("Rodando".into(), "cargo test".into()));
        }
    }

    #[test]
    fn simple_shell_reads_and_searches_have_meaningful_labels() {
        for (command, label) in [("Get-Content src/main.rs", "Lendo"), ("rg --files src", "Procurando"), ("rg TODO src", "Buscando"), ("Get-ChildItem src", "Listando"), ("cat a; cargo test", "Rodando")] {
            assert_eq!(describe(&json!({"tool_name":"Bash","tool_input":{"command":command}})).0, label);
        }
    }

    #[test]
    fn parallel_completion_does_not_clear_an_open_question() {
        let mut s = Session::default();
        let question = json!({"tool_name":"request_user_input","tool_use_id":"q","tool_input":{"questions":[{"question":"Qual ambiente?"}]}});
        let command = json!({"tool_name":"Bash","tool_use_id":"c","tool_input":{"command":"cargo test"}});
        pre(&mut s, &command); pre(&mut s, &question);
        post(&mut s, &command);
        assert_eq!(s.state, "question");
        assert_eq!(s.question, "Qual ambiente?");
        post(&mut s, &question);
        assert_eq!(s.state, "running");
    }

    #[test]
    fn patches_track_all_paths_only_after_success() {
        let mut s = Session::default();
        let mut ev = json!({"tool_name":"apply_patch","tool_use_id":"p","tool_input":{"command":"*** Begin Patch\n*** Update File: src/a.rs\n*** Move to: src/b.rs\n*** Add File: tests/a.rs\n*** Delete File: old.rs\n*** End Patch"}});
        pre(&mut s, &ev);
        assert!(s.files.is_empty());
        ev["tool_response"] = json!({"exit_code":1});
        post(&mut s, &ev);
        assert_eq!(s.steps[0].state, "failed");
        assert!(s.files.is_empty());
        ev["tool_response"] = json!({"exit_code":0});
        post(&mut s, &ev);
        post(&mut s, &ev);
        assert_eq!(s.files, ["src/a.rs", "src/b.rs", "tests/a.rs", "old.rs"]);
        assert_eq!(s.steps.len(), 1);
    }

    #[test]
    fn overlapping_tools_keep_the_unfinished_action_visible() {
        let mut s = Session::default();
        let a = json!({"tool_name":"Bash","tool_use_id":"a","tool_input":{"command":"cargo test"}});
        let b = json!({"tool_name":"update_plan","tool_use_id":"b","tool_input":{}});
        pre(&mut s, &a); pre(&mut s, &b); pre(&mut s, &b);
        post(&mut s, &b);
        assert_eq!(s.steps.len(), 2);
        assert_eq!(s.detail, "Rodando cargo test");
        assert_eq!(s.steps[0].state, "running");
    }

    #[test]
    fn questions_resume_and_interrupts_cancel_running_steps() {
        let mut s = Session::default();
        let ev = json!({"tool_name":"request_user_input","tool_use_id":"q","tool_input":{"questions":[{"question":"Qual ambiente?"}]}});
        pre(&mut s, &ev);
        assert_eq!(s.state, "question");
        assert_eq!(s.question, "Qual ambiente?");
        post(&mut s, &ev);
        assert_eq!(s.state, "running");
        assert!(s.question.is_empty());
        pre(&mut s, &json!({"tool_name":"Bash","tool_use_id":"a"}));
        interrupt(&mut s, 42);
        assert_eq!(s.state, "idle");
        assert_eq!(s.ended_at, 42);
        assert_eq!(s.steps[1].state, "cancelled");
    }

    #[test]
    fn structured_errors_and_stringified_inputs_are_supported() {
        assert!(failed(&json!({"tool_response":{"metadata":{"exit_code":2}}})));
        assert!(failed(&json!({"tool_response":{"isError":true}})));
        assert!(!failed(&json!({"tool_response":{"exit_code":0}})));
        assert_eq!(describe(&json!({"tool_name":"exec_command","tool_input":"{\"cmd\":\"npm test\"}"})).1, "npm test");
        assert_eq!(describe(&json!({"tool_name":"read_file","tool_input":{"path":"C:\\repo\\a.rs"}})).1, "a.rs");
    }

    #[test]
    fn subagents_are_steps_of_the_parent_and_do_not_finish_it() {
        let mut s = Session::default();
        s.state = "running".into();
        let start = json!({"hook_event_name":"SubagentStart","session_id":"p","agent_id":"a1","agent_type":"explorer"});
        subagent_start(&mut s, &start); subagent_start(&mut s, &start);
        assert_eq!(s.steps.len(), 1);
        assert_eq!(s.detail, "Subagente explorer");
        subagent_stop(&mut s, &json!({"agent_id":"a1","agent_type":"explorer","last_assistant_message":"Pronto?"}));
        assert_eq!(s.state, "running");
        assert_eq!(s.steps[0].state, "done");
        assert_eq!(s.detail, "Pensando…");
    }

    #[test]
    fn text_responses_report_failures() {
        let patch = |out: &str| json!({"tool_name":"apply_patch","tool_response":out});
        assert!(!failed(&patch("Exit code: 0
Wall time: 0 seconds
Output:
Success. Updated the following files:
A a.txt")));
        assert!(failed(&patch("Exit code: 1
Output:
error: patch failed")));
        assert!(failed(&patch("apply_patch verification failed: Failed to find expected lines")));
        assert!(!failed(&json!({"tool_name":"Bash","tool_response":"error: something printed"})));
        assert!(failed(&json!({"tool_name":"Bash","tool_response":"Process exited with code 2
Output:
"})));
        assert!(failed(&json!({"tool_name":"mcp__fs__read","tool_response":{"isError":true,"content":[]}})));
    }
}

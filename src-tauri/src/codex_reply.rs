//! Text replies use Codex's queue command, addressed to an existing UUID. Never resume or fork a writer.
use serde::Serialize;
use serde_json::Value;
use std::{collections::{HashMap, HashSet}, fs::File, io::{BufReader, Read, Seek, SeekFrom}, path::{Path, PathBuf},
    process::{Command, Stdio}, sync::Mutex, time::{Duration, Instant}};

pub const MAX_TEXT: usize = 8000;
const MAX_PENDING: usize = 10;
const READ_LIMIT: u64 = 512 * 1024;

#[derive(Clone, Serialize)]
pub struct Receipt {
    pub id: String,
    pub session_id: String,
    pub reply_to: String,
    pub text: String,
    /// sending | queued | received | unknown | failed
    pub state: String,
    pub queue_id: Option<String>,
    pub error: Option<String>,
}

struct Delivery {
    receipt: Receipt,
    path: PathBuf,
    start: u64,
}

#[derive(Default)]
struct Outbox {
    used_answers: HashSet<(String, String)>,
    deliveries: Vec<Delivery>,
    cursors: HashMap<PathBuf, u64>,
}

pub struct Replies {
    executable: Option<PathBuf>,
    outbox: Mutex<Outbox>,
}

pub struct Job {
    pub receipt: Receipt,
    executable: PathBuf,
}

fn executable_in(dir: &Path) -> Option<PathBuf> {
    let direct = dir.join("codex.exe");
    if direct.is_file() { return Some(direct); }
    // Resolve npm's native executable without running a cmd/PowerShell shim with user text.
    for package in [dir.join("node_modules/@openai"), dir.join("node_modules/@openai/codex/node_modules/@openai")] {
        for (platform, triple) in [("codex-win32-x64", "x86_64-pc-windows-msvc"), ("codex-win32-arm64", "aarch64-pc-windows-msvc")] {
            for folder in ["bin", "codex"] {
                let path = package.join(platform).join("vendor").join(triple).join(folder).join("codex.exe");
                if path.is_file() { return Some(path); }
            }
        }
    }
    None
}

fn executable() -> Option<PathBuf> {
    if let Some(path) = std::env::var_os("CODEX_APP_RUNTIME_CLI_PATH").map(PathBuf::from).filter(|p| p.is_file()) {
        return Some(path);
    }
    let mut dirs: Vec<PathBuf> = std::env::var_os("PATH").map(|p| std::env::split_paths(&p).collect()).unwrap_or_default();
    if let Some(data) = dirs::data_dir() { dirs.push(data.join("npm")); }
    dirs.into_iter().find_map(|dir| executable_in(&dir))
}

fn live(state: &str) -> bool { matches!(state, "sending" | "queued" | "unknown") }

impl Replies {
    pub fn new() -> Self { Self { executable: executable(), outbox: Mutex::new(Outbox::default()) } }
    pub fn available(&self) -> bool { self.executable.as_ref().is_some_and(|p| p.is_file()) }
    pub fn can_reply(&self, session: &str, answer: &str) -> bool {
        !self.outbox.lock().unwrap().used_answers.contains(&(session.into(), answer.into()))
    }
    pub fn snapshot(&self) -> Vec<Receipt> {
        self.outbox.lock().unwrap().deliveries.iter().map(|d| d.receipt.clone()).collect()
    }

    pub fn prepare(&self, session: &str, id: &str, answer: &str, text: &str, path: &Path) -> Result<(Receipt, Option<Job>), String> {
        uuid::Uuid::parse_str(session).map_err(|_| "A conversa não tem um identificador válido.")?;
        uuid::Uuid::parse_str(id).map_err(|_| "O identificador da mensagem não é válido.")?;
        let text = text.trim();
        if text.is_empty() || text.encode_utf16().count() > MAX_TEXT {
            return Err(format!("Escreva uma mensagem com até {MAX_TEXT} caracteres."));
        }
        let mut outbox = self.outbox.lock().unwrap();
        if let Some(existing) = outbox.deliveries.iter().find(|d| d.receipt.id == id) {
            if existing.receipt.session_id != session || existing.receipt.reply_to != answer || existing.receipt.text != text {
                return Err("Este identificador já pertence a outra mensagem.".into());
            }
            return Ok((existing.receipt.clone(), None));
        }
        if answer.is_empty() { return Err("A resposta do Codex não está mais disponível.".into()); }
        let answer_key = (session.to_string(), answer.to_string());
        if outbox.used_answers.contains(&answer_key) {
            return Err("Você já respondeu a esta mensagem. Aguarde a próxima resposta do Codex.".into());
        }
        if outbox.deliveries.iter().filter(|d| d.receipt.session_id == session && live(&d.receipt.state)).count() >= MAX_PENDING
            || outbox.deliveries.iter().filter(|d| live(&d.receipt.state)).count() >= 100 {
            return Err("Há mensagens aguardando nesta conversa. Confira o Codex antes de enviar mais.".into());
        }
        let executable = self.executable.clone().filter(|p| p.is_file())
            .ok_or("Instale ou atualize o Codex CLI para enviar mensagens pela Ilha.")?;
        let start = path.metadata().map_err(|_| "O registro desta conversa não está disponível.")?.len();
        let receipt = Receipt { id: id.into(), session_id: session.into(), reply_to: answer.into(), text: text.into(), state: "sending".into(), queue_id: None, error: None };
        if outbox.deliveries.len() >= 100 {
            if let Some(index) = outbox.deliveries.iter().position(|d| !live(&d.receipt.state)) { outbox.deliveries.remove(index); }
        }
        outbox.cursors.entry(path.into()).or_insert(start);
        outbox.used_answers.insert(answer_key);
        outbox.deliveries.push(Delivery { receipt: receipt.clone(), path: path.into(), start });
        Ok((receipt.clone(), Some(Job { receipt, executable })))
    }

    pub fn send(&self, job: Job) -> Receipt {
        let result = enqueue(&job.executable, &job.receipt.session_id, &job.receipt.text);
        self.record_result(&job.receipt.id, result)
    }

    fn record_result(&self, id: &str, result: Result<String, (bool, String)>) -> Receipt {
        let mut outbox = self.outbox.lock().unwrap();
        let receipt = &mut outbox.deliveries.iter_mut().find(|d| d.receipt.id == id).unwrap().receipt;
        // The live conversation can consume input before the CLI finishes printing its receipt.
        if receipt.state != "received" {
            match result {
                Ok(id) => { receipt.state = "queued".into(); receipt.queue_id = Some(id); }
                Err((uncertain, error)) => {
                    receipt.state = if uncertain { "unknown" } else { "failed" }.into();
                    receipt.error = Some(error);
                }
            }
        }
        let receipt = receipt.clone();
        if receipt.state == "failed" {
            outbox.used_answers.remove(&(receipt.session_id.clone(), receipt.reply_to.clone()));
        }
        receipt
    }

    /// Confirmation comes from a new user-message record in this exact transcript, not from a successful CLI exit.
    pub fn refresh(&self) -> bool {
        let mut outbox = self.outbox.lock().unwrap();
        let paths: Vec<_> = outbox.cursors.keys().cloned().collect();
        let mut changed = false;
        for path in paths {
            if !outbox.deliveries.iter().any(|d| d.path == path && live(&d.receipt.state)) {
                outbox.cursors.remove(&path);
                continue;
            }
            let cursor = outbox.cursors[&path];
            let Ok((next, messages)) = new_messages(&path, cursor) else { continue };
            for (at, text) in messages {
                if let Some(d) = outbox.deliveries.iter_mut().find(|d| d.path == path && d.start <= at
                    && live(&d.receipt.state) && d.receipt.text == text.trim()) {
                    d.receipt.state = "received".into();
                    d.receipt.error = None;
                    changed = true;
                }
            }
            outbox.cursors.insert(path, next);
        }
        changed
    }
}

fn queue_id(output: &str, session: &str) -> Option<String> {
    output.lines().find_map(|line| {
        let words: Vec<_> = line.split_whitespace().collect();
        if words.len() != 6 || words[0] != "Queued" || words[1] != "message" || words[3] != "for" || words[4] != "thread"
            || words[5].trim_end_matches('.') != session { return None; }
        uuid::Uuid::parse_str(words[2]).ok().map(|id| id.to_string())
    })
}

fn enqueue(executable: &Path, session: &str, text: &str) -> Result<String, (bool, String)> {
    use std::os::windows::process::CommandExt;
    let mut child = Command::new(executable).args(["queue", "--thread", session, "--message", text])
        .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped())
        .creation_flags(0x08000000).spawn()
        .map_err(|_| (false, "Não consegui iniciar o Codex CLI. Confira a instalação.".into()))?;
    let stdout = child.stdout.take().unwrap();
    let stderr = child.stderr.take().unwrap();
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut output = Vec::new();
        let _ = stdout.take(65536).read_to_end(&mut output);
        let _ = tx.send(output);
    });
    // Drain diagnostics without storing user/account information or blocking the child on a full pipe.
    std::thread::spawn(move || { let _ = std::io::copy(&mut BufReader::new(stderr), &mut std::io::sink()); });
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                if status.success() {
                    if let Ok(bytes) = rx.recv_timeout(Duration::from_secs(1)) {
                        if let Some(id) = queue_id(&String::from_utf8_lossy(&bytes), session) { return Ok(id); }
                    }
                }
                break;
            }
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(25)),
            _ => { let _ = child.kill(); let _ = child.wait(); break; }
        }
    }
    Err((true, "Não foi possível confirmar o envio. Confira a conversa no Codex antes de reenviar.".into()))
}

fn new_messages(path: &Path, cursor: u64) -> std::io::Result<(u64, Vec<(u64, String)>)> {
    let mut file = File::open(path)?;
    if file.metadata()?.len() < cursor { return Ok((cursor, Vec::new())); }
    file.seek(SeekFrom::Start(cursor))?;
    let mut bytes = Vec::new();
    file.take(READ_LIMIT).read_to_end(&mut bytes)?;
    let mut next = cursor;
    let mut messages = Vec::new();
    for line in bytes.split_inclusive(|b| *b == b'\n') {
        if !line.ends_with(b"\n") {
            // Skip oversized tool-output lines in bounded chunks, without losing a normal user-message line at a chunk boundary.
            if line.len() as u64 == READ_LIMIT { next += line.len() as u64; }
            break;
        }
        if let Ok(record) = serde_json::from_slice::<Value>(line) {
            let payload = &record["payload"];
            // Queued input in current Codex is recorded as response_item/message, without a legacy user_message event.
            // Read only this canonical copy; event_msg and nested item_completed copies must not count again.
            if record["type"] == "response_item" && payload["type"] == "message" && payload["role"] == "user" {
                if let Some(content) = payload["content"].as_array() {
                    let text: String = content.iter().filter(|part| part["type"] == "input_text")
                        .filter_map(|part| part["text"].as_str()).collect();
                    if !text.is_empty() { messages.push((next, text)); }
                }
            }
        }
        next += line.len() as u64;
    }
    Ok((next, messages))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::io::Write;
    const SESSION: &str = "10000000-0000-4000-8000-000000000001";
    const OTHER: &str = "10000000-0000-4000-8000-000000000002";
    const QUEUE: &str = "10000000-0000-4000-8000-000000000003";
    struct Log(PathBuf);
    impl Log {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!("ilha-reply-{}.jsonl", uuid::Uuid::new_v4()));
            std::fs::write(&path, "").unwrap(); Self(path)
        }
        fn record(&self, record: Value) {
            let mut file = std::fs::OpenOptions::new().append(true).open(&self.0).unwrap();
            writeln!(file, "{record}").unwrap();
        }
        fn message(&self, text: &str) {
            self.record(json!({"type":"response_item","payload":{"type":"message","id":format!("msg_{}",id()),
                "role":"user","content":[{"type":"input_text","text":text}]}}));
        }
    }
    impl Drop for Log { fn drop(&mut self) { let _ = std::fs::remove_file(&self.0); } }
    fn replies() -> Replies { Replies { executable: Some(std::env::current_exe().unwrap()), outbox: Mutex::new(Outbox::default()) } }
    fn id() -> String { uuid::Uuid::new_v4().to_string() }

    #[test]
    fn validation_and_idempotency_bind_each_send_to_its_text_and_conversation() {
        let log = Log::new(); let replies = replies(); let message = id();
        for text in [" ".to_string(), "a".repeat(MAX_TEXT + 1), "🌴".repeat(MAX_TEXT / 2 + 1)] {
            assert!(replies.prepare(SESSION, &message, "answer-1", &text, &log.0).is_err());
        }
        assert!(replies.prepare("project-name", &message, "answer-1", "Olá", &log.0).is_err());
        assert!(replies.prepare(SESSION, "not-an-id", "answer-1", "Olá", &log.0).is_err());
        let (receipt, job) = replies.prepare(SESSION, &message, "answer-1", " Olá\nIlha ", &log.0).unwrap();
        assert!(job.is_some()); assert_eq!(receipt.text, "Olá\nIlha");
        let (_, second_job) = replies.prepare(SESSION, &message, "answer-1", "Olá\nIlha", &log.0).unwrap();
        assert!(second_job.is_none());
        assert!(replies.prepare(OTHER, &message, "answer-1", "Olá\nIlha", &log.0).is_err());
        assert!(replies.prepare(SESSION, &message, "answer-1", "Outra mensagem", &log.0).is_err());
        assert_eq!(replies.snapshot().len(), 1);
    }

    #[test]
    fn cli_receipts_require_a_valid_queue_id_and_the_exact_destination() {
        assert_eq!(queue_id(&format!("Queued message {QUEUE} for thread {SESSION}.\n"), SESSION).as_deref(), Some(QUEUE));
        assert!(queue_id(&format!("Queued message {QUEUE} for thread {OTHER}."), SESSION).is_none());
        assert!(queue_id(&format!("Queued message bad-id for thread {SESSION}."), SESSION).is_none());
        assert!(queue_id("Error: failed to enqueue", SESSION).is_none());
    }

    #[test]
    fn confirmation_ignores_old_messages_tool_output_and_legacy_event_duplicates() {
        let log = Log::new(); let replies = replies();
        log.message("Olá");
        let first = id(); let second = id();
        replies.prepare(SESSION, &first, "answer-1", "Olá", &log.0).unwrap();
        replies.prepare(SESSION, &second, "answer-2", "Olá", &log.0).unwrap();
        replies.record_result(&first, Ok(QUEUE.into()));
        replies.record_result(&second, Ok(QUEUE.into()));
        log.record(json!({"type":"response_item","payload":{"role":"assistant","content":[{"text":"Olá"}]}}));
        log.record(json!({"type":"event_msg","payload":{"type":"tool_output","message":"Olá"}}));
        assert!(!replies.refresh());
        assert_eq!(replies.snapshot()[0].state, "queued");
        log.message("Olá");
        log.record(json!({"type":"event_msg","payload":{"type":"user_message","message":"Olá"}}));
        assert!(replies.refresh());
        let states: Vec<_> = replies.snapshot().iter().map(|r| r.state.clone()).collect();
        assert_eq!(states, ["received", "queued"]);
        assert!(!replies.refresh());
        log.message("Olá");
        assert!(replies.refresh());
        assert!(replies.snapshot().iter().all(|r| r.state == "received"));
    }

    #[test]
    fn another_transcript_cannot_confirm_a_reply_and_late_cli_results_cannot_undo_confirmation() {
        let log = Log::new(); let other = Log::new(); let replies = replies(); let message = id();
        replies.prepare(SESSION, &message, "answer-1", "Mensagem", &log.0).unwrap();
        other.message("Mensagem");
        assert!(!replies.refresh());
        replies.record_result(&message, Err((true, "Sem confirmação".into())));
        assert_eq!(replies.snapshot()[0].state, "unknown");
        log.message("Mensagem");
        assert!(replies.refresh());
        let receipt = replies.record_result(&message, Ok(QUEUE.into()));
        assert_eq!(receipt.state, "received"); assert!(receipt.error.is_none());
    }

    #[test]
    fn incomplete_and_large_lines_do_not_stall_or_skip_subsequent_user_messages() {
        let log = Log::new();
        let user = json!({"type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"Olá"}]}}).to_string();
        std::fs::write(&log.0, &user[..10]).unwrap();
        assert_eq!(new_messages(&log.0, 0).unwrap().0, 0);
        std::fs::write(&log.0, format!("{user}\n")).unwrap();
        assert_eq!(new_messages(&log.0, 0).unwrap().1[0].1, "Olá");
        std::fs::write(&log.0, format!("{}\n{user}\n", "x".repeat(READ_LIMIT as usize + 123))).unwrap();
        let (next, messages) = new_messages(&log.0, 0).unwrap();
        assert!(messages.is_empty()); assert_eq!(next, READ_LIMIT);
        assert_eq!(new_messages(&log.0, next).unwrap().1[0].1, "Olá");
    }

    #[test]
    fn a_cli_launch_failure_is_distinct_from_an_uncertain_delivery_and_is_not_retried() {
        let log = Log::new(); let replies = replies(); let message = id();
        replies.prepare(SESSION, &message, "answer-1", "Teste", &log.0).unwrap();
        let receipt = replies.record_result(&message, Err((false, "CLI indisponível".into())));
        assert_eq!(receipt.state, "failed");
        assert!(replies.prepare(SESSION, &message, "answer-1", "Teste", &log.0).unwrap().1.is_none());
    }

    #[test]
    fn current_desktop_queue_record_confirms_unicode_text_without_a_user_message_event() {
        let log = Log::new(); let replies = replies(); let message = id();
        let text = "Teste técnico da Ilha.\nConfirme a implementação. 🌴";
        replies.prepare(SESSION, &message, "answer-1", text, &log.0).unwrap();
        replies.record_result(&message, Ok(QUEUE.into()));
        log.record(json!({"type":"response_item","payload":{
            "type":"message","id":"msg_current","role":"user",
            "content":[{"type":"input_text","text":text}],
            "internal_chat_message_metadata_passthrough":{"turn_id":"current-turn","content_item_kinds":["user.text"]}
        }}));
        assert!(replies.refresh());
        assert_eq!(replies.snapshot()[0].state, "received");
    }

    #[test]
    fn each_answer_accepts_only_one_message_even_after_delivery_and_then_allows_the_next_answer() {
        let log = Log::new(); let replies = replies(); let first = id();
        assert!(replies.can_reply(SESSION, "answer-1"));
        replies.prepare(SESSION, &first, "answer-1", "Primeira mensagem", &log.0).unwrap();
        assert!(!replies.can_reply(SESSION, "answer-1"));
        for state in ["sending", "queued", "received", "unknown"] {
            replies.outbox.lock().unwrap().deliveries[0].receipt.state = state.into();
            assert!(replies.prepare(SESSION, &id(), "answer-1", "Mensagem repetida", &log.0).is_err());
            assert!(!replies.can_reply(SESSION, "answer-1"));
        }
        assert!(replies.can_reply(SESSION, "answer-2"));
        assert!(replies.prepare(SESSION, &id(), "answer-2", "Próxima resposta", &log.0).unwrap().1.is_some());
    }

    #[test]
    fn a_failed_launch_unlocks_the_answer_but_pruning_receipts_cannot_unlock_a_sent_answer() {
        let log = Log::new(); let replies = replies(); let first = id();
        replies.prepare(SESSION, &first, "answer-1", "Teste", &log.0).unwrap();
        replies.record_result(&first, Err((false, "Não iniciou".into())));
        assert!(replies.can_reply(SESSION, "answer-1"));
        let retry = id();
        replies.prepare(SESSION, &retry, "answer-1", "Teste", &log.0).unwrap();
        replies.record_result(&retry, Ok(QUEUE.into()));
        replies.outbox.lock().unwrap().deliveries.clear();
        assert!(!replies.can_reply(SESSION, "answer-1"));
    }
}

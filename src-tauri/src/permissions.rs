//! Pending hook replies. Each button targets one request, even when tools run in parallel.
use crate::core::{Permission, Session};
use serde_json::{json, Value};
use tokio::sync::oneshot;

struct Pending {
    agent: String,
    session: String,
    turn: String,
    call: String,
    permission: Permission,
    suggestions: Vec<Value>,
    reply: oneshot::Sender<Value>,
}

#[derive(Default)]
pub struct Permissions {
    next: u64,
    pending: Vec<Pending>,
}

impl Permissions {
    pub fn push(&mut self, session: &Session, event: &Value, mut permission: Permission) -> (u64, oneshot::Receiver<Value>) {
        self.next += 1;
        permission.request_id = self.next;
        let (reply, rx) = oneshot::channel();
        self.pending.push(Pending {
            agent: session.agent.clone(), session: session.id.clone(),
            turn: event["turn_id"].as_str().unwrap_or("").into(),
            call: event["tool_use_id"].as_str().unwrap_or("").into(),
            permission, suggestions: session.suggestions.clone(), reply,
        });
        (self.next, rx)
    }

    pub fn clear(&mut self, agent: &str, session: &str) {
        self.pending.retain(|p| p.agent != agent || p.session != session);
    }

    pub fn cancel(&mut self, session: &str, request: u64) -> bool {
        let len = self.pending.len();
        self.pending.retain(|p| p.session != session || p.permission.request_id != request);
        len != self.pending.len()
    }

    pub fn tool_finished(&mut self, session: &Session, event: &Value) {
        let call = event["tool_use_id"].as_str().unwrap_or("");
        if call.is_empty() { return; }
        self.pending.retain(|p| p.agent != session.agent || p.session != session.id
            || p.turn != event["turn_id"].as_str().unwrap_or("") || p.call != call);
    }

    /// Activity from another tool must not hide an open approval. Old turns and closed HTTP replies expire.
    pub fn sync(&mut self, session: &mut Session) -> bool {
        self.pending.retain(|p| p.agent != session.agent || p.session != session.id
            || (!p.reply.is_closed() && (session.agent != "codex"
                || session.codex_turn.active_id() == Some(p.turn.as_str()))));
        let permission = self.pending.iter().find(|p| p.agent == session.agent && p.session == session.id);
        let before = session.permission.as_ref().map(|p| p.request_id);
        if let Some(p) = permission {
            session.permission = Some(p.permission.clone());
            session.suggestions = p.suggestions.clone();
            session.state = "question".into();
            session.detail = "Quer sua permissão".into();
        } else if session.permission.take().is_some() {
            session.suggestions.clear();
            if session.state == "question" && session.question.is_empty() {
                session.state = "running".into();
                session.detail = "Pedido encerrado; confira a IA".into();
            }
        }
        before != session.permission.as_ref().map(|p| p.request_id)
    }

    pub fn decide(&mut self, session: &str, request: u64, behavior: &str) -> Result<(), String> {
        let index = self.pending.iter().position(|p| p.session == session && p.permission.request_id == request)
            .ok_or("Este pedido já encerrou. Confira a IA.")?;
        let pending = &self.pending[index];
        let decision = match behavior {
            "allow" => json!({"behavior":"allow"}),
            "deny" => json!({"behavior":"deny", "message":"O usuário negou pela Ilha."}),
            "always" if pending.agent == "claude" && !pending.suggestions.is_empty() =>
                json!({"behavior":"allow", "updatedPermissions":pending.suggestions}),
            _ => return Err("Decisão inválida para este pedido.".into()),
        };
        self.pending.remove(index).reply.send(decision)
            .map_err(|_| "A IA não está mais esperando. Responda nela.".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::codex_lifecycle;

    fn session(agent: &str) -> Session {
        let mut s = Session { id: "chat".into(), agent: agent.into(), ..Default::default() };
        if agent == "codex" {
            codex_lifecycle::apply(&mut s, &json!({"hook_event_name":"UserPromptSubmit","turn_id":"turn1","prompt":"Teste"}), 1);
        }
        s
    }

    fn event(call: &str) -> Value { json!({"turn_id":"turn1","tool_use_id":call}) }
    fn permission() -> Permission {
        Permission { request_id: 0, kind: "tool".into(), tool: "Rodando".into(), what: "npm test".into(), always: false }
    }

    #[test]
    fn codex_decisions_reply_to_the_waiting_hook_with_only_supported_fields() {
        for behavior in ["allow", "deny"] {
            let mut pending = Permissions::default();
            let mut s = session("codex");
            let (id, mut rx) = pending.push(&s, &event("a"), permission());
            pending.sync(&mut s);
            assert_eq!(s.permission.as_ref().unwrap().request_id, id);
            assert!(!s.permission.as_ref().unwrap().always);
            assert_eq!(s.state, "question");
            pending.decide(&s.id, id, behavior).unwrap();
            let decision = rx.try_recv().unwrap();
            assert_eq!(decision["behavior"], behavior);
            assert!(decision.get("updatedPermissions").is_none());
            assert!(decision.get("interrupt").is_none());
            assert_eq!(decision.as_object().unwrap().len(), if behavior == "allow" { 1 } else { 2 });
            pending.sync(&mut s);
            assert!(s.permission.is_none());
            assert_eq!(s.state, "running");
        }
    }

    #[test]
    fn parallel_requests_advance_one_at_a_time_and_stale_clicks_cannot_approve_the_next() {
        let mut pending = Permissions::default();
        let mut s = session("codex");
        let (first, mut first_rx) = pending.push(&s, &event("a"), permission());
        let (second, mut second_rx) = pending.push(&s, &event("b"), permission());
        pending.sync(&mut s);
        assert_eq!(s.permission.as_ref().unwrap().request_id, first);
        // Another tool finishes while both approval hooks are waiting.
        let other = json!({"hook_event_name":"PostToolUse","turn_id":"turn1","tool_use_id":"other","tool_name":"Bash"});
        codex_lifecycle::apply(&mut s, &other, 2);
        pending.tool_finished(&s, &other);
        pending.sync(&mut s);
        assert_eq!(s.permission.as_ref().unwrap().request_id, first);
        pending.decide(&s.id, first, "allow").unwrap();
        assert_eq!(first_rx.try_recv().unwrap()["behavior"], "allow");
        pending.sync(&mut s);
        assert_eq!(s.permission.as_ref().unwrap().request_id, second);
        assert!(pending.decide(&s.id, first, "allow").is_err());
        assert!(pending.decide("another-chat", second, "allow").is_err());
        assert!(pending.decide(&s.id, second, "always").is_err());
        assert!(pending.decide(&s.id, second, "invalid").is_err());
        assert_eq!(second_rx.try_recv(), Err(oneshot::error::TryRecvError::Empty));
        pending.decide(&s.id, second, "deny").unwrap();
        assert_eq!(second_rx.try_recv().unwrap()["behavior"], "deny");
    }

    #[test]
    fn expiry_and_late_cancellation_only_remove_the_matching_request() {
        let mut pending = Permissions::default();
        let mut s = session("codex");
        let (first, mut first_rx) = pending.push(&s, &event("a"), permission());
        let (second, _second_rx) = pending.push(&s, &event("b"), permission());
        pending.sync(&mut s);
        assert!(pending.cancel(&s.id, first));
        assert_eq!(first_rx.try_recv(), Err(oneshot::error::TryRecvError::Closed));
        pending.sync(&mut s);
        assert_eq!(s.permission.as_ref().unwrap().request_id, second);
        assert!(!pending.cancel(&s.id, first));
        pending.tool_finished(&s, &event("a"));
        pending.sync(&mut s);
        assert_eq!(s.permission.as_ref().unwrap().request_id, second);
        pending.tool_finished(&s, &event("b"));
        pending.sync(&mut s);
        assert!(s.permission.is_none());
    }

    #[test]
    fn new_turns_interruptions_and_disconnections_release_the_hook_without_a_decision() {
        for hook in [json!({"hook_event_name":"UserPromptSubmit","turn_id":"turn2"}),
            json!({"hook_event_name":"Interrupt","turn_id":"turn1"})] {
            let mut pending = Permissions::default();
            let mut s = session("codex");
            let (id, mut rx) = pending.push(&s, &event("a"), permission());
            pending.sync(&mut s);
            codex_lifecycle::apply(&mut s, &hook, 2);
            pending.sync(&mut s);
            assert!(s.permission.is_none());
            assert_eq!(rx.try_recv(), Err(oneshot::error::TryRecvError::Closed));
            assert!(pending.decide(&s.id, id, "allow").is_err());
        }
        let mut pending = Permissions::default();
        let mut s = session("codex");
        let (id, rx) = pending.push(&s, &event("a"), permission());
        pending.sync(&mut s);
        drop(rx);
        pending.sync(&mut s);
        assert!(s.permission.is_none());
        assert!(pending.decide(&s.id, id, "allow").is_err());
    }

    #[test]
    fn clearing_a_connection_leaves_other_agents_and_sessions_waiting() {
        let mut pending = Permissions::default();
        let codex = session("codex");
        let claude = session("claude");
        let (id, mut rx) = pending.push(&codex, &event("a"), permission());
        let (other, mut other_rx) = pending.push(&claude, &event("a"), permission());
        pending.clear("codex", &codex.id);
        assert_eq!(rx.try_recv(), Err(oneshot::error::TryRecvError::Closed));
        assert!(pending.decide(&codex.id, id, "allow").is_err());
        pending.decide(&claude.id, other, "allow").unwrap();
        assert_eq!(other_rx.try_recv().unwrap()["behavior"], "allow");
    }

    #[test]
    fn only_claude_can_return_suggested_persistent_permissions() {
        for agent in ["claude", "codex"] {
            let mut pending = Permissions::default();
            let mut s = session(agent);
            s.suggestions = vec![json!({"type":"addRules","behavior":"allow"})];
            let (id, mut rx) = pending.push(&s, &event("a"), permission());
            if agent == "claude" {
                pending.decide(&s.id, id, "always").unwrap();
                assert_eq!(rx.try_recv().unwrap(), json!({"behavior":"allow", "updatedPermissions":s.suggestions}));
            } else {
                assert!(pending.decide(&s.id, id, "always").is_err());
                assert_eq!(rx.try_recv(), Err(oneshot::error::TryRecvError::Empty));
            }
        }
    }
}

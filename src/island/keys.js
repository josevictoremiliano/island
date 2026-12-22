'use strict';
// ---------- global shortcuts (Settings → General) ----------
// Rust sends "key" with the action. Allow / deny need a second press within 5 s: the first one opens
// the island on the request, so you always see what you approve. "Always allow" has no shortcut.
let keyArm = null; // { action, sid, request, until }
// a message where you can see it: in the open island, or as a card under the closed one
const say = text => island.classList.contains('expanded') ? toast(text) : showNotice({ id: 'key_info', title: text, body: '' });
function onKey(action) {
  if (action === 'note') return startQuickNote();
  if (action === 'join') {
    const now = Date.now();
    const ev = barEvent() || (CAL?.events || []).find(e => e.link && !e.all_day && e.start - now <= LOGIC.EV_BEFORE && e.end > now);
    if (ev?.link) joinMeeting(ev.id); else say('Nenhuma reunião com link agora');
    return;
  }
  if (action === 'allow' || action === 'deny') {
    const s = (S?.sessions || []).find(x => x.permission);
    if (!s) return say('Nenhuma IA pedindo permissão');
    const request = s.permission.request_id;
    if (keyArm && keyArm.action === action && keyArm.sid === s.id && keyArm.request === request && Date.now() < keyArm.until) {
      keyArm = null;
      invoke('decide', { sessionId: s.id, requestId: request, behavior: action })
        .then(() => say(action === 'allow' ? 'Permitido' : 'Negado'))
        .catch(err => { errors[s.id] = String(err); render(); });
      return;
    }
    keyArm = { action, sid: s.id, request, until: Date.now() + 5000 };
    if (tucked) setTucked(false);
    setTab('ai'); armed = true; render();
    toast(`Aperte de novo para ${action === 'allow' ? 'permitir' : 'negar'}: ${s.permission.tool}`);
  }
}
listen('key', e => onKey(e.payload));

'use strict';
// The composer stays outside the session cards: live snapshots must not replace a focused textarea.
const REPLY_MAX = 8000, replyDrafts = new Map(), replySending = new Set(), replyErrors = new Map(), replyReceipts = new Map();
let replyTarget = '', replyTo = '', replyOpen = false;
const replyKey = (id = replyTarget, answer = replyTo) => id + ':' + answer;
const replyLocked = state => ['sending', 'queued', 'received', 'unknown'].includes(state);
const replySessions = () => (S?.sessions || []).filter(s => replyAllowed(s));
const replyLabel = s => `${s.project || 'Codex'} · ${s.id.slice(0, 8)}`;
const replyState = state => ({ sending: 'Enviando…', queued: 'Na fila desta conversa no Codex.', received: 'Recebida pela conversa.',
  unknown: 'Envio sem confirmação. Confira o Codex antes de reenviar.', failed: 'Não foi possível enviar.' }[state] || '');

function replyHistory(id = replyTarget, answer = replyTo) {
  const all = new Map((S?.reply_outbox || []).map(r => [r.id, r]));
  const rank = state => ({ sending: 0, queued: 1, failed: 1, unknown: 2, received: 3 }[state] ?? -1);
  for (const [id, r] of replyReceipts) if (!all.has(id) || rank(r.state) > rank(all.get(id).state)) all.set(id, r);
  return [...all.values()].filter(r => r.session_id === id && r.reply_to === answer);
}

function replyAllowed(s) {
  return s.agent === 'codex' && s.can_reply && !!s.reply_to && !replySending.has(replyKey(s.id, s.reply_to))
    && !replyHistory(s.id, s.reply_to).some(r => replyLocked(r.state));
}

function hideReply() {
  replyOpen = false; replyEditing = false; armed = hover;
  $('#aiReply').hidden = true; $('#replyText').blur();
  invoke('release_keyboard').catch(() => {});
}

function renderReply() {
  const form = $('#aiReply'); if (!form) return;
  form.hidden = !replyOpen;
  if (!replyOpen) return;
  const key = replyKey(), sending = replySending.has(key);
  const history = replyHistory(), latest = history.at(-1);
  const selected = (S?.sessions || []).find(s => s.id === replyTarget && s.reply_to === replyTo);
  if (!selected || ['queued', 'received', 'unknown'].includes(latest?.state) || (!sending && !replyAllowed(selected))) {
    hideReply(); return;
  }
  const sessions = replySessions(), target = $('#replyTarget');
  if (!sessions.some(s => s.id === replyTarget)) sessions.unshift(selected);
  const options = sessions.map(s => `<option value="${esc(s.id)}">${esc(replyLabel(s))}</option>`).join('');
  if (target.dataset.options !== options) { target.innerHTML = options; target.dataset.options = options; }
  target.value = replyTarget;
  target.disabled = sending;
  const input = $('#replyText'), draft = replyDrafts.get(key) || '';
  if (input.value !== draft) input.value = draft;
  input.disabled = sending;
  $('#replySend').disabled = sending || !draft.trim() || draft.length > REPLY_MAX;
  $('#replySend').textContent = sending ? 'Enviando…' : 'Enviar';
  $('#replyCount').textContent = `${draft.length} / ${REPLY_MAX}`;
  $('#replyHint').textContent = 'Uma resposta para esta mensagem do Codex. Ctrl+Enter envia; Esc fecha.';
  const error = replyErrors.get(key);
  $('#replyStatus').textContent = error || (sending ? 'Enviando…' : '');
  $('#replyStatus').classList.toggle('err', !!error);
}

function openReply(id, answer) {
  const session = replySessions().find(s => s.id === id && (!answer || s.reply_to === answer));
  if (!session) return;
  replyTarget = id; replyTo = session.reply_to; replyOpen = true; replyEditing = true;
  armed = true; setTab('ai'); renderReply();
  invoke('acquire_keyboard').then(() => {
    if (replyOpen && replyTarget === id) $('#replyText').focus();
  }).catch(() => { if (replyOpen) $('#replyText').focus(); });
  $('#aiReply').scrollIntoView?.({ block: 'nearest' });
}

function closeReply() {
  hideReply(); render();
}

async function sendReply() {
  const id = replyTarget, answer = replyTo, key = replyKey(), text = (replyDrafts.get(key) || '').trim();
  if (!replyOpen || !replySessions().some(s => s.id === id && s.reply_to === answer) || !text || text.length > REPLY_MAX) return;
  const messageId = crypto.randomUUID();
  replySending.add(key); replyErrors.delete(key); renderReply(); renderSessions();
  try {
    const receipt = await invoke('send_reply', { sessionId: id, messageId, replyTo: answer, text });
    if (!receipt || receipt.id !== messageId || receipt.session_id !== id || receipt.reply_to !== answer) throw new Error('Não consegui confirmar o destino. Confira o Codex antes de reenviar.');
    replyReceipts.set(receipt.id, receipt);
    if (['queued', 'received'].includes(receipt.state)) {
      replyDrafts.delete(key);
      if (replyKey() === key) $('#replyText').value = '';
      if (replyOpen && replyKey() === key) hideReply();
    } else if (receipt.state === 'unknown') {
      if (replyOpen && replyKey() === key) hideReply();
      toast(receipt.error || replyState(receipt.state), true);
    } else if (receipt.error) replyErrors.set(key, receipt.error);
  } catch (err) { replyErrors.set(key, String(err)); }
  finally { replySending.delete(key); render(); }
}

if ($('#aiReply')) {
  $('#tab-ai').addEventListener('click', e => { const button = e.target.closest('[data-reply]'); if (button) openReply(button.dataset.reply, button.dataset.answer); });
  $('#replyTarget').addEventListener('change', e => { openReply(e.target.value); });
  $('#replyText').addEventListener('input', e => { if (replySending.has(replyKey())) return; replyDrafts.set(replyKey(), e.target.value); replyErrors.delete(replyKey()); renderReply(); });
  $('#replyText').addEventListener('keydown', e => {
    if (e.isComposing) return;
    if (e.key === 'Escape') { e.preventDefault(); closeReply(); }
    else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); sendReply(); }
  });
  $('#replyClose').addEventListener('click', closeReply);
  $('#aiReply').addEventListener('submit', e => { e.preventDefault(); sendReply(); });
}

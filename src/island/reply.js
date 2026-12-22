'use strict';
// The composer stays outside the session cards: live snapshots must not replace a focused textarea.
const REPLY_MAX = 8000, replyDrafts = new Map(), replySending = new Set(), replyErrors = new Map(), replyReceipts = new Map();
let replyTarget = '', replyOpen = false;
const replySessions = () => (S?.sessions || []).filter(s => s.agent === 'codex' && s.can_reply);
const replyLabel = s => `${s.project || 'Codex'} · ${s.id.slice(0, 8)}`;
const replyState = state => ({ sending: 'Enviando…', queued: 'Na fila desta conversa no Codex.', received: 'Recebida pela conversa.',
  unknown: 'Envio sem confirmação. Confira o Codex antes de reenviar.', failed: 'Não foi possível enviar.' }[state] || '');

function replyHistory() {
  const all = new Map((S?.reply_outbox || []).map(r => [r.id, r]));
  const rank = state => ({ sending: 0, queued: 1, failed: 1, unknown: 2, received: 3 }[state] ?? -1);
  for (const [id, r] of replyReceipts) if (!all.has(id) || rank(r.state) > rank(all.get(id).state)) all.set(id, r);
  return [...all.values()].filter(r => r.session_id === replyTarget).slice(-3);
}

function renderReply() {
  const form = $('#aiReply'); if (!form) return;
  form.hidden = !replyOpen;
  if (!replyOpen) return;
  const sessions = replySessions(), selected = sessions.find(s => s.id === replyTarget), target = $('#replyTarget');
  const options = (!selected ? `<option value="${esc(replyTarget)}">Conversa indisponível · ${esc(replyTarget.slice(0, 8))}</option>` : '')
    + sessions.map(s => `<option value="${esc(s.id)}">${esc(replyLabel(s))}</option>`).join('');
  if (target.dataset.options !== options) { target.innerHTML = options; target.dataset.options = options; }
  target.value = replyTarget;
  const input = $('#replyText'), draft = replyDrafts.get(replyTarget) || '';
  if (input.value !== draft) input.value = draft;
  input.disabled = !selected;
  const sending = replySending.has(replyTarget);
  $('#replySend').disabled = !selected || sending || !draft.trim() || draft.length > REPLY_MAX;
  $('#replySend').textContent = sending ? 'Enviando…' : 'Enviar';
  $('#replyCount').textContent = `${draft.length} / ${REPLY_MAX}`;
  $('#replyHint').textContent = !selected ? 'A conversa saiu da Ilha. O rascunho foi preservado; escolha o destino para continuar.'
    : selected.state === 'question' && !selected.ended_at && selected.question
      ? 'Esta conversa aguarda uma escolha no Codex. A mensagem ficará na fila até a pergunta ser resolvida.'
      : 'A mensagem entra na fila desta conversa no Codex. Ctrl+Enter envia; Esc fecha.';
  const history = replyHistory(), latest = history.at(-1), pendingError = replyErrors.get(replyTarget);
  const error = pendingError && !(latest?.id === pendingError.id && latest.state === 'received') ? pendingError.message : '';
  $('#replyStatus').textContent = error || (sending ? 'Enviando…' : latest ? latest.error || replyState(latest.state) : '');
  $('#replyStatus').classList.toggle('err', !!error || ['unknown', 'failed'].includes(latest?.state));
  $('#replyHistory').innerHTML = history.map(r => `<div class="reply-sent"><div>${esc(r.text)}</div><span>${esc(replyState(r.state))}</span></div>`).join('');
}

function openReply(id) {
  if (!replySessions().some(s => s.id === id)) return;
  replyTarget = id; replyOpen = true; replyEditing = true;
  armed = true; setTab('ai'); renderReply();
  invoke('acquire_keyboard').then(() => {
    if (replyOpen && replyTarget === id) $('#replyText').focus();
  }).catch(() => { if (replyOpen) $('#replyText').focus(); });
  $('#aiReply').scrollIntoView?.({ block: 'nearest' });
}

function closeReply() {
  replyOpen = false; replyEditing = false;
  $('#replyText').blur(); renderReply(); render();
  invoke('release_keyboard').catch(() => {});
}

async function sendReply() {
  const id = replyTarget, text = (replyDrafts.get(id) || '').trim();
  if (!replySessions().some(s => s.id === id) || replySending.has(id) || !text || text.length > REPLY_MAX) return;
  const messageId = crypto.randomUUID();
  replySending.add(id); replyErrors.delete(id); renderReply();
  try {
    const receipt = await invoke('send_reply', { sessionId: id, messageId, text });
    if (!receipt || receipt.id !== messageId || receipt.session_id !== id) throw new Error('Não consegui confirmar o destino. Confira o Codex antes de reenviar.');
    replyReceipts.set(receipt.id, receipt);
    if (['queued', 'received'].includes(receipt.state)) {
      // Preserve edits made while the previous text was being sent.
      if ((replyDrafts.get(id) || '').trim() === text) replyDrafts.set(id, '');
    } else if (receipt.error) replyErrors.set(id, { id: messageId, message: receipt.error });
  } catch (err) { replyErrors.set(id, { id: messageId, message: String(err) }); }
  finally { replySending.delete(id); renderReply(); }
}

if ($('#aiReply')) {
  $('#tab-ai').addEventListener('click', e => { const button = e.target.closest('[data-reply]'); if (button) openReply(button.dataset.reply); });
  $('#replyTarget').addEventListener('change', e => { replyTarget = e.target.value; renderReply(); $('#replyText').focus(); });
  $('#replyText').addEventListener('input', e => { replyDrafts.set(replyTarget, e.target.value); replyErrors.delete(replyTarget); renderReply(); });
  $('#replyText').addEventListener('keydown', e => {
    if (e.isComposing) return;
    if (e.key === 'Escape') { e.preventDefault(); closeReply(); }
    else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); sendReply(); }
  });
  $('#replyClose').addEventListener('click', closeReply);
  $('#aiReply').addEventListener('submit', e => { e.preventDefault(); sendReply(); });
}

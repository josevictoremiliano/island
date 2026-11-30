'use strict';
// ---------- notes ----------
// Several notes, each plain text. A line "- [ ] x" is a task: in the view you tick its box.
// Clicking the text edits it; leaving the box goes back to the view.
const NOTES_MAX = 12, { TASK } = LOGIC;
let NOTES = { list: [], cur: '' }, noteTimer = 0, noteEditing = false, delArmed = 0;
const newNote = (text = '') => ({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), text, updated: Date.now() });
const curNote = () => NOTES.list.find(n => n.id === NOTES.cur) || NOTES.list[0];
const noteTitle = n => LOGIC.noteTitle(n.text);
function saveNotes() {
  clearTimeout(noteTimer);
  noteTimer = setTimeout(() => invoke('set_notes', { json: JSON.stringify(NOTES) }).catch(err => toast(String(err), true)), 400);
}
// the island re-renders on every state change: rewriting the notes under the mouse would swallow a click
function setHtml(el, html) { if (el.dataset.h !== html) { el.dataset.h = html; el.innerHTML = html; } }
function setNoteText(n, text) { n.text = text; n.updated = Date.now(); saveNotes(); }
function renderNotes() {
  const n = curNote(); if (!n) return;
  NOTES.cur = n.id;
  setHtml($('#ntabs'), NOTES.list.map(x => `<button data-note="${x.id}"${x.id === n.id ? ' class="on"' : ''}>${esc(noteTitle(x))}</button>`).join('')
    + (NOTES.list.length < NOTES_MAX ? '<button data-note="+" title="Nova nota">+</button>' : ''));
  const ta = $('#note'), editing = noteEditing || !n.text.trim();
  ta.hidden = !editing; $('#nview').hidden = editing;
  if (ta.value !== n.text && document.activeElement !== ta) ta.value = n.text;
  if (!editing) {
    setHtml($('#nview'), n.text.split('\n').map((l, i) => {
      const m = l.match(TASK);
      if (m) return `<div class="task${m[2] !== ' ' ? ' done' : ''}" data-line="${i}" style="padding-left:${m[1].length * 6}px"><i data-tick="${i}"></i><span>${esc(m[3]) || '&nbsp;'}</span>${m[2] === ' ' && m[3].trim() && S?.cfg.apps.timer ? `<button class="tfocus" data-focus="${i}" title="Focar nesta tarefa (timer)">▶</button>` : ''}</div>`;
      return `<div data-line="${i}"${/^#+\s/.test(l) ? ' class="h"' : ''}>${esc(l.replace(/^#+\s*/, '')) || '&nbsp;'}</div>`;
    }).join(''));
  }
  const st = LOGIC.taskStats(n.text);
  $('#ninfo').textContent = st.total ? `${st.done} de ${st.total} feitas` : '';
  $('#nDel').textContent = Date.now() < delArmed ? 'Apagar mesmo?' : 'Apagar';
  $('#nDel').classList.toggle('deny', Date.now() < delArmed);
}
// edit, with the caret at the end of a line (or of the whole note)
function editNote(line) {
  noteEditing = true; renderNotes();
  const ta = $('#note'), lines = ta.value.split('\n');
  const at = line == null ? ta.value.length : lines.slice(0, line + 1).join('\n').length;
  ta.focus(); ta.setSelectionRange(at, at);
}
$('#note').addEventListener('input', e => { const n = curNote(); if (n) { setNoteText(n, e.target.value); renderNotes(); } });
// leaving a quick note for another window keeps it, and that window keeps the keyboard
$('#note').addEventListener('blur', () => { if (quickNote) return endQuickNote(true, false); noteEditing = false; renderNotes(); });
// Enter on a task line starts the next task; Enter on an empty task ends the list
$('#note').addEventListener('keydown', e => {
  // quick note: Enter keeps it, Esc throws it away; both give the keyboard back
  if (quickNote && (e.key === 'Escape' || (e.key === 'Enter' && !e.shiftKey))) { e.preventDefault(); return endQuickNote(e.key === 'Enter'); }
  if (e.key !== 'Enter' || e.shiftKey) return;
  const ta = e.target, pos = ta.selectionStart, start = ta.value.lastIndexOf('\n', pos - 1) + 1;
  const m = ta.value.slice(start, pos).match(TASK); if (!m) return;
  e.preventDefault();
  if (!m[3].trim()) ta.setRangeText('', start, pos, 'end');
  else ta.setRangeText(`\n${m[1]}- [ ] `, pos, ta.selectionEnd, 'end');
  ta.dispatchEvent(new Event('input'));
});
$('#nview').addEventListener('click', e => {
  const n = curNote(), tick = e.target.closest('[data-tick]');
  if (tick) {
    setNoteText(n, LOGIC.toggleTask(n.text, Number(tick.dataset.tick))); renderNotes();
    return;
  }
  const f = e.target.closest('[data-focus]');
  if (f) return focusOn(n.id, LOGIC.taskText(n.text, Number(f.dataset.focus)));
  const row = e.target.closest('[data-line]');
  editNote(row ? Number(row.dataset.line) : null);
});
$('#nview').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); editNote(); } });
$('#ntabs').addEventListener('click', e => {
  const b = e.target.closest('[data-note]'); if (!b) return;
  delArmed = 0;
  if (b.dataset.note === '+') { const n = newNote(); NOTES.list.push(n); NOTES.cur = n.id; saveNotes(); editNote(); return; }
  NOTES.cur = b.dataset.note; noteEditing = false; saveNotes(); renderNotes();
});
// footer buttons keep the caret where it is
document.querySelector('.nfoot').addEventListener('mousedown', e => { if (e.target.closest('button')) e.preventDefault(); });
$('#nTask').addEventListener('click', () => {
  const n = curNote(), ta = $('#note');
  if (!noteEditing) { setNoteText(n, n.text + (n.text && !n.text.endsWith('\n') ? '\n' : '') + '- [ ] '); return editNote(); }
  const pos = ta.selectionStart, start = ta.value.lastIndexOf('\n', pos - 1) + 1, end = ta.value.indexOf('\n', pos);
  const lineEnd = end < 0 ? ta.value.length : end, empty = !ta.value.slice(start, lineEnd).trim();
  ta.setRangeText(empty ? '- [ ] ' : '\n- [ ] ', empty ? start : lineEnd, lineEnd, 'end');
  ta.dispatchEvent(new Event('input'));
});
$('#nCopy').addEventListener('click', () => {
  const n = curNote(); if (!n?.text.trim()) return toast('A nota está vazia');
  navigator.clipboard.writeText(n.text).then(() => toast('Nota copiada'), () => toast('Não consegui copiar', true));
});
// deleting asks a second click within 3 s
$('#nDel').addEventListener('click', () => {
  const n = curNote(); if (!n) return;
  if (!n.text.trim() || Date.now() < delArmed) {
    delArmed = 0;
    NOTES.list = NOTES.list.filter(x => x.id !== n.id);
    if (!NOTES.list.length) NOTES.list.push(newNote());
    NOTES.cur = NOTES.list[Math.max(0, NOTES.list.length - 1)].id; noteEditing = false;
    saveNotes(); renderNotes();
    return;
  }
  delArmed = Date.now() + 3000; renderNotes();
  setTimeout(renderNotes, 3050);
});

// ---------- quick note (global shortcut) ----------
// The shortcut opens the island on a new task at the end of the note you were on; Enter saves it and closes,
// Esc cancels. Rust lent us the keyboard, so it goes back to your window either way.
let quickNote = false;
function startQuickNote() {
  const n = curNote(); if (!n || !S?.cfg.apps.note) return;
  if (tucked) setTucked(false);
  quickNote = true; pinned = true; delArmed = 0;
  setTab('note');
  setNoteText(n, LOGIC.addTask(n.text.replace(/\n+$/, ''), ''));
  render(); editNote();
  // if Windows did not hand us the keyboard, don't stay open waiting for an Enter that never comes
  setTimeout(() => {
    if (quickNote && (!document.hasFocus() || document.activeElement !== $('#note'))) {
      endQuickNote(false, false);
      say('Não consegui o teclado. Abra a nota e clique para escrever.');
    }
  }, 600);
}
function endQuickNote(keep, giveBack = true) {
  if (!quickNote) return;
  quickNote = false;
  const n = curNote();
  // an empty task (or Esc) leaves no trace
  const lines = n.text.split('\n'), last = lines[lines.length - 1];
  if (!keep || /^- \[ \]\s*$/.test(last)) setNoteText(n, lines.slice(0, -1).join('\n'));
  else toast('Anotado');
  pinned = false; armed = false; noteEditing = false;
  render();
  if (giveBack) invoke('release_keyboard');
}

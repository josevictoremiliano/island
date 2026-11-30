'use strict';
// ---------- timer ----------
const timer = {
  total: 25 * 60 * 1000, endAt: 0, rest: 25 * 60 * 1000, running: false,
  left() { return this.running ? Math.max(0, this.endAt - Date.now()) : this.rest; }
};
// A task from your notes you are focusing on (the ▶ on a task), and the one you just finished focusing on
let focusTask = null, finishedTask = null; // { note, text }
function renderTimer() {
  const box = $('#tTask'), html = focusTask ? `Focando em <b>${esc(focusTask.text)}</b>`
    : finishedTask ? `Terminou <b>${esc(finishedTask.text)}</b>? <button data-taskdone>Marcar como feita</button><button data-taskskip>Ainda não</button>` : '';
  box.hidden = !html;
  if (box.dataset.h !== html) { box.innerHTML = html; box.dataset.h = html; }
  $('#tDisplay').textContent = fmtDur(timer.left());
  $('#tStart').textContent = timer.running ? 'Pausar' : timer.rest < timer.total ? 'Continuar' : 'Iniciar';
}
$('#tStart').addEventListener('click', () => {
  if (timer.running) { timer.rest = timer.left(); timer.running = false; }
  else { timer.endAt = Date.now() + timer.rest; timer.running = true; }
  renderTimer(); renderBar();
});
$('#tReset').addEventListener('click', () => { timer.running = false; timer.rest = timer.total; focusTask = null; renderTimer(); renderBar(); });
// start focusing on a task from the notes
function focusOn(noteId, text) {
  focusTask = { note: noteId, text }; finishedTask = null;
  timer.rest = timer.total; timer.endAt = Date.now() + timer.rest; timer.running = true;
  setTab('timer'); renderTimer(); renderBar();
}
// the timer ran out
function timerFinished() {
  timer.running = false; timer.rest = timer.total; chime('done');
  const t = focusTask; finishedTask = focusTask; focusTask = null;
  invoke('notice', { id: 'focus_done', title: 'Foco concluído!', body: t ? `${fmtDur(timer.total)} em “${t.text}”. Marque como feita na aba do timer.` : `${fmtDur(timer.total)} de foco. Faça uma pausa.` });
  renderTimer();
}
$('#tTask').addEventListener('click', e => {
  if (e.target.closest('[data-taskdone]') && finishedTask) {
    const n = NOTES.list.find(x => x.id === finishedTask.note), i = n ? LOGIC.findTask(n.text, finishedTask.text) : -1;
    if (i >= 0) { setNoteText(n, LOGIC.toggleTask(n.text, i)); renderNotes(); toast('Feita!'); }
    else toast('Não achei essa tarefa na nota', true);
  }
  if (e.target.closest('[data-taskdone], [data-taskskip]')) { finishedTask = null; renderTimer(); }
});
document.querySelectorAll('.presets button').forEach(b => b.addEventListener('click', () => {
  document.querySelectorAll('.presets button').forEach(x => x.classList.toggle('on', x === b));
  timer.total = timer.rest = Number(b.dataset.min) * 60 * 1000; timer.running = false; renderTimer();
}));

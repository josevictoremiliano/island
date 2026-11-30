'use strict';
// ---------- timer ----------
const timer = {
  total: 25 * 60 * 1000, endAt: 0, rest: 25 * 60 * 1000, running: false,
  left() { return this.running ? Math.max(0, this.endAt - Date.now()) : this.rest; }
};
function renderTimer() {
  $('#tDisplay').textContent = fmtDur(timer.left());
  $('#tStart').textContent = timer.running ? 'Pausar' : timer.rest < timer.total ? 'Continuar' : 'Iniciar';
}
$('#tStart').addEventListener('click', () => {
  if (timer.running) { timer.rest = timer.left(); timer.running = false; }
  else { timer.endAt = Date.now() + timer.rest; timer.running = true; }
  renderTimer(); renderBar();
});
$('#tReset').addEventListener('click', () => { timer.running = false; timer.rest = timer.total; renderTimer(); renderBar(); });
document.querySelectorAll('.presets button').forEach(b => b.addEventListener('click', () => {
  document.querySelectorAll('.presets button').forEach(x => x.classList.toggle('on', x === b));
  timer.total = timer.rest = Number(b.dataset.min) * 60 * 1000; timer.running = false; renderTimer();
}));

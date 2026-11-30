'use strict';
// ---------- music ----------
const PLAY = '<svg viewBox="0 0 24 24"><path d="M7 4l13 8-13 8z"/></svg>';
const PAUSE = '<svg viewBox="0 0 24 24"><path d="M7 4h3v16H7zM14 4h3v16h-3z"/></svg>';
function mediaPos() {
  if (!M) return 0;
  const p = M.position_ms + (M.playing ? Date.now() - M.position_at : 0);
  return M.duration_ms > 0 ? Math.min(Math.max(0, p), M.duration_ms) : Math.max(0, p);
}
function renderMusic() {
  $('#player').hidden = !M; $('#mEmpty').hidden = !!M;
  if (!M) return;
  $('#mArt').style.backgroundImage = M.art ? `url('${M.art}')` : '';
  $('#mTitle').textContent = M.title;
  $('#mArtist').textContent = [M.artist, M.app].filter(Boolean).join(' · ');
  $('#mToggle').innerHTML = M.playing ? PAUSE : PLAY;
  document.querySelector('[data-media="next"]').disabled = !M.can_next;
  document.querySelector('[data-media="prev"]').disabled = !M.can_prev;
  renderProgress();
}
function renderProgress() {
  if (!M) return;
  const pos = mediaPos(), dur = M.duration_ms;
  $('#mPos').textContent = fmtDur(pos);
  $('#mDur').textContent = dur > 0 ? fmtDur(dur) : '';
  $('#mBar').style.width = dur > 0 ? (pos / dur * 100).toFixed(2) + '%' : '0%';
}
function renderSys() {
  const box = $('#sys');
  if (!S?.cfg.apps.system || !SYS) { box.innerHTML = ''; return; }
  const bat = SYS.battery != null ? `<span>Bateria <b>${SYS.battery}%</b>${SYS.charging ? ' ⚡' : ''}</span>` : '';
  box.innerHTML = `<span>CPU <b>${SYS.cpu}%</b></span><span>RAM <b>${SYS.ram}%</b></span>${bat}`;
}


// ---------- lyrics ----------
function renderLyrics() {
  const box = $('#lyrics');
  if (!S?.cfg.apps.lyrics || !M || !LY || LY.key !== `${M.title}|${M.artist}`) { box.innerHTML = ''; return; }
  if (!LY.found) { box.innerHTML = '<div class="none">Letra não encontrada para esta música.</div>'; return; }
  if (!LY.synced) {
    if (!box.querySelector('.plain')) box.innerHTML = `<div class="plain">${esc(LY.plain)}</div>`;
    return;
  }
  const pos = mediaPos();
  let i = LY.lines.findIndex(l => l.t > pos) - 1;
  if (i === -2) i = LY.lines.length - 1; // past the last stamp
  const line = k => (k >= 0 && k < LY.lines.length ? LY.lines[k].text : '') || '♪';
  const html = i < 0 ? `<p class="now">♪</p><p>${esc(line(0))}</p>` : `<p>${esc(i > 0 ? line(i - 1) : '')}</p><p class="now">${esc(line(i))}</p><p>${esc(line(i + 1))}</p>`;
  if (box.innerHTML !== html) box.innerHTML = html;
}

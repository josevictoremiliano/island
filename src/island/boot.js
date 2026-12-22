'use strict';
// start-up: listen to Rust, ask for what it already knows, and wire the buttons

invoke('get_notes').then(async json => {
  let d = null; try { d = JSON.parse(json); } catch {}
  if (d?.list?.length) NOTES = d;
  else NOTES = { list: [newNote((await invoke('get_note').catch(() => '')) || '')], cur: '' }; // from the old single note
  renderNotes();
});

// ---------- events ----------
document.querySelectorAll('#tabs button, #netBtn').forEach(b => b.addEventListener('click', () => setTab(b.dataset.tab)));

// file tray: open / reveal / remove, and drag a file out to another app
$('#tab-shelf').addEventListener('click', async e => {
  if (e.target.closest('[data-shelf-clear]')) return invoke('shelf_remove', { id: null });
  const act = e.target.closest('[data-fact]'), file = e.target.closest('[data-file]');
  if (!act || !file) return;
  const id = file.dataset.file;
  try {
    if (act.dataset.fact === 'open') await invoke('shelf_open', { id });
    else if (act.dataset.fact === 'reveal') await invoke('shelf_reveal', { id });
    else await invoke('shelf_remove', { id });
  } catch (err) { toast(String(err), true); }
});
let pressed = null;
$('#tab-shelf').addEventListener('mousedown', e => {
  const file = e.target.closest('[data-file]');
  if (file && !e.target.closest('[data-fact]') && e.button === 0) pressed = { id: file.dataset.file, x: e.clientX, y: e.clientY };
});
addEventListener('mouseup', () => { pressed = null; });
addEventListener('mousemove', e => {
  if (!pressed || Math.hypot(e.clientX - pressed.x, e.clientY - pressed.y) < 5) return;
  const id = pressed.id; pressed = null;
  pinned = true; // keep the island open while you drag
  invoke('shelf_drag', { ids: [id] }).catch(err => toast(String(err), true)).finally(() => { pinned = false; render(); });
});

// clipboard: click copies again
$('#tab-clips').addEventListener('click', async e => {
  if (e.target.closest('[data-clip-clear]')) return invoke('clip_remove', { id: null });
  const rm = e.target.closest('[data-clip-remove]');
  if (rm) return invoke('clip_remove', { id: Number(rm.dataset.clipRemove) });
  const clip = e.target.closest('[data-clip]');
  if (clip) {
    try { await invoke('clip_copy', { id: Number(clip.dataset.clip) }); toast('Copiado'); }
    catch (err) { toast(String(err), true); }
  }
});

// network: switches and Windows' own lists
$('#tab-net').addEventListener('change', async e => {
  const r = e.target.closest('[data-radio]'); if (!r) return;
  try { await invoke('net_set', { kind: r.dataset.radio, on: r.checked }); }
  catch (err) { r.checked = !r.checked; toast('O Windows não deixou. Abri as configurações.', true); }
});
$('#tab-net').addEventListener('click', e => {
  const b = e.target.closest('[data-netset]'); if (b) invoke('net_settings', { which: b.dataset.netset });
});
$('#gear').addEventListener('click', () => invoke('open_settings_cmd'));
$('#pin').addEventListener('click', () => { pinned = !pinned; render(); });
$('#tab-ai').addEventListener('click', async e => {
  const d = e.target.closest('[data-decide]');
  if (d) {
    delete errors[d.dataset.id];
    const buttons = [...d.closest('.btns').querySelectorAll('button')];
    buttons.forEach(b => { b.disabled = true; });
    try { await invoke('decide', { sessionId: d.dataset.id, requestId: Number(d.dataset.request), behavior: d.dataset.decide }); }
    catch (err) { errors[d.dataset.id] = String(err); render(); }
    finally { buttons.forEach(b => { b.disabled = false; }); }
    return;
  }
  const x = e.target.closest('[data-dismiss]');
  if (x) invoke('dismiss', { sessionId: x.dataset.dismiss });
});

document.querySelector('.ctl').addEventListener('click', async e => {
  const b = e.target.closest('[data-media]'); if (!b || !M) return;
  if (b.dataset.media === 'toggle') { // answer at once; Windows confirms a moment later
    M = { ...M, position_ms: mediaPos(), position_at: Date.now(), playing: !M.playing };
    renderMusic(); renderBar();
  }
  try { await invoke('media_control', { action: b.dataset.media }); } catch {}
});

listen('state', e => { S = e.payload; render(); });
listen('media', e => { M = cleanMedia(e.payload); if (S) { renderMusic(); renderBar(); applyLook(); } });
listen('sys', e => { SYS = e.payload; if (S) renderSys(); });
listen('shelf', e => { SHELF = e.payload || []; if (S) renderShelf(); });
listen('clips', e => { CLIPS = e.payload || []; if (S) renderClips(); });
listen('net', e => { NET = e.payload; if (S) renderNet(); });
listen('lyrics', e => { LY = e.payload; if (S) renderLyrics(); });
listen('weather', e => { W = e.payload; if (S) renderBar(); });
invoke('get_weather').then(v => { W = v; if (S) renderBar(); });
listen('volume', e => {
  VOL = e.payload; volUntil = Date.now() + 1600;
  if (!S) return;
  renderBar();
  setTimeout(() => { if (Date.now() >= volUntil) renderBar(); }, 1650);
});
listen('calendar', e => { CAL = e.payload && e.payload.updated_at ? e.payload : null; if (S) { renderCal(); renderBar(); } });
listen('distraction', e => {
  distraction = { ...e.payload, until: Date.now() + 20000 };
  chime('question');
  if (S) render();
});
invoke('get_lyrics').then(v => { LY = v; if (S) renderLyrics(); });
invoke('get_calendar').then(v => { CAL = v; if (S) renderCal(); });

// your own sites and programs
$('#links').addEventListener('click', async e => {
  const b = e.target.closest('[data-link]'); if (!b) return;
  const link = S?.cfg.links?.[Number(b.dataset.link)]; if (!link) return;
  try { await invoke('open_link', { target: link.target }); armed = false; render(); }
  catch (err) { toast(String(err), true); }
});
// focus guard
$('#guard').addEventListener('click', e => {
  const b = e.target.closest('[data-guard]'); if (!b) return;
  if (b.dataset.guard === 'leave') {
    invoke('focus_leave');
    invoke('notice', { id: 'guard_back', title: 'Boa! De volta ao foco', body: `Você voltou em vez de abrir ${distraction?.word || 'a distração'}.` });
  }
  else { invoke('focus_snooze', { minutes: 5 }); toast('Ok, 5 minutos'); }
  distraction = null; render();
});
// the guard needs to know whether the focus timer runs
let timerWas = null;
setInterval(() => { if (timer.running !== timerWas) { timerWas = timer.running; invoke('focus_timer', { running: timer.running }); } }, 500);
listen('dragging', e => {
  dragging = !!e.payload;
  if (dragging) { setTab('shelf'); armed = true; }
  if (S) render();
});
invoke('get_shelf').then(v => { SHELF = v || []; if (S) renderShelf(); });
invoke('get_clips').then(v => { CLIPS = v || []; if (S) renderClips(); });
invoke('get_net').then(v => { NET = v; if (S) renderNet(); });
invoke('get_media').then(m => { M = cleanMedia(m); if (S) render(); });
invoke('get_sys').then(s => { SYS = s; if (S) renderSys(); });
// Passing the mouse by does not open the island: it opens after resting on it a moment (or on a click).
listen('hover', e => {
  hover = e.payload;
  clearTimeout(collapseTimer); clearTimeout(intentTimer);
  if (hover) {
    if (island.classList.contains('expanded')) { armed = true; return; }
    if (S?.cfg.open_mode !== 'click' && !tucked) intentTimer = setTimeout(() => { if (hover) { armed = true; render(); } }, HOVER_DELAY);
  } else {
    collapseTimer = setTimeout(() => { armed = false; render(); }, 220);
  }
});
$('#bar').addEventListener('click', async e => {
  // a button in the bar acts without opening the island
  const act = e.target.closest('[data-baract]');
  if (act) {
    e.stopPropagation();
    if (act.dataset.baract === 'join') joinMeeting(act.dataset.id);
    return;
  }
  // clicking the bar opens the island on what it shows
  const main = BAR.main;
  if (main?.tab) setTab(main.tab);
  if (main?.kind === 'event') { openEv = main.ev.id; renderCal(); }
  armed = true; clearTimeout(intentTimer); render();
});
// calendar: a row opens its details; its buttons join the meeting, copy the link or take it off the bar
$('#calList').addEventListener('click', async e => {
  if (e.target.closest('[data-calrefresh]')) { invoke('calendar_refresh'); toast('Atualizando a agenda…'); return; }
  const go = e.target.closest('[data-evgo]'), copy = e.target.closest('[data-evcopy]'), hide = e.target.closest('[data-evhide]');
  if (go) return joinMeeting(go.dataset.evgo);
  if (copy) {
    const ev = CAL?.events.find(x => x.id === copy.dataset.evcopy);
    if (ev?.link) { await navigator.clipboard.writeText(ev.link).then(() => toast('Link copiado'), () => toast('Não consegui copiar', true)); }
    return;
  }
  if (hide) { hideFromBar(hide.dataset.evhide); renderCal(); renderBar(); return; }
  if (e.target.closest('.evmore')) return; // reading or selecting the notes keeps them open
  const row = e.target.closest('[data-ev]');
  if (row) { openEv = openEv === row.dataset.ev ? null : row.dataset.ev; renderCal(); }
});
$('#line').addEventListener('click', () => setTucked(false));
// No browser menu ("Inspect"…): right click folds / unfolds the island instead. Text fields keep their menu.
document.addEventListener('contextmenu', e => {
  if (e.target.closest('textarea, input')) return;
  e.preventDefault();
  setTucked(!tucked);
});
listen('toggle', () => { pinned = !pinned; render(); });
listen('chime', e => chime(e.payload));
listen('test', () => { testUntil = Date.now() + 4000; render(); setTimeout(render, 4100); });

setInterval(() => {
  if (!S) return;
  if (timer.running && timer.left() === 0) timerFinished();
  renderBar(); renderHeader(); renderTimer(); renderProgress(); renderLyrics(); renderGuard();
  if (shouldExpand() !== island.classList.contains('expanded')) layout();
  document.querySelectorAll('.sess .time').forEach(t => {
    const end = t.dataset.end ? Number(t.dataset.end) : Date.now();
    t.textContent = fmtDur(end - Number(t.dataset.start));
  });
}, 1000);

invoke('get_state').then(s => { S = s; render(); renderTimer(); firstTip(); });
// once, the gestures nobody finds alone
function firstTip() {
  if (localStorage.getItem('ilha.tip')) return;
  localStorage.setItem('ilha.tip', '1');
  const k = S.cfg;
  const keys = [k.shortcut && `${k.shortcut} fixa a ilha aberta`, k.key_note && `${k.key_note} anota uma tarefa`].filter(Boolean).join(' · ');
  setTimeout(() => showNotice({ id: 'tip', title: 'Dica da ilha', body: `Pare o mouse sobre ela para abrir. O botão direito recolhe numa linha fina (e traz de volta).${keys ? ' ' + keys + '.' : ''}` }), 2500);
}

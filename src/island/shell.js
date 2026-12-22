'use strict';
// ---------- focus guard ----------
function renderGuard() {
  const box = $('#guard');
  if (!distraction || Date.now() > distraction.until) { distraction = null; box.hidden = true; return; }
  box.hidden = false;
  const html = `<div class="tx"><b>Isso te distrai: ${esc(distraction.word)}</b><span>${esc(distraction.title || '')}</span></div>
    <div class="btns"><button class="btn" data-guard="snooze">5 min</button><button class="btn allow" data-guard="leave">Voltar ao foco</button></div>`;
  if (box.dataset.k !== distraction.word + distraction.title) { box.innerHTML = html; box.dataset.k = distraction.word + distraction.title; }
}

function renderHeader() {
  const now = new Date();
  $('#pDate').textContent = dateStr(now);
  $('#pTime').textContent = clock(now);
  document.querySelector('[data-tab="music"]').hidden = !S?.cfg.apps.music;
  document.querySelector('[data-tab="timer"]').hidden = !S?.cfg.apps.timer;
  document.querySelector('[data-tab="note"]').hidden = !S?.cfg.apps.note;
  document.querySelector('[data-tab="shelf"]').hidden = !S?.cfg.apps.shelf;
  document.querySelector('[data-tab="clips"]').hidden = !S?.cfg.apps.clipboard;
  $('#netBtn').hidden = !S?.cfg.apps.net;
  document.querySelector('[data-tab="cal"]').hidden = !S?.cfg.apps.calendar;
  const allowed = { music: 'music', timer: 'timer', note: 'note', shelf: 'shelf', clips: 'clipboard', net: 'net', cal: 'calendar' };
  if (allowed[tab] && !S?.cfg.apps[allowed[tab]]) setTab('ai');
  $('#pin').classList.toggle('on', pinned);
  $('#netBtn').classList.toggle('on', tab === 'net');
  orderTabs();
}
// your tab order (Settings → Apps); moving buttons only when it changed
let tabsOrdered = '';
function orderTabs() {
  const order = LOGIC.tabOrder(S?.cfg.tab_order), key = order.join();
  if (key === tabsOrdered) return;
  tabsOrdered = key;
  const nav = $('#tabs');
  for (const t of order) { const b = nav.querySelector(`[data-tab="${t}"]`); if (b) nav.appendChild(b); }
}

function applyColors() {
  const c = S?.cfg.colors; if (!c) return;
  for (const k of ['busy', 'question', 'done', 'error']) document.documentElement.style.setProperty('--' + k, c[k]);
  applyLook();
}

// ---------- look: size, attached / floating, black / glass, transparency, music tint ----------
let artColor = null, artFor = '';
function albumColor(src) {
  if (!src || src === artFor) return;
  artFor = src;
  const img = new Image();
  img.onload = () => {
    const cv = document.createElement('canvas'); cv.width = cv.height = 16;
    const ctx = cv.getContext('2d'); ctx.drawImage(img, 0, 0, 16, 16);
    const d = ctx.getImageData(0, 0, 16, 16).data;
    // the most colorful pixels say more about a cover than the plain average
    let r = 0, g = 0, b = 0, w = 0;
    for (let i = 0; i < d.length; i += 4) {
      const mx = Math.max(d[i], d[i + 1], d[i + 2]), mn = Math.min(d[i], d[i + 1], d[i + 2]);
      const weight = 1 + (mx - mn) * 4 / 255 + (mx > 30 ? 0.5 : 0);
      r += d[i] * weight; g += d[i + 1] * weight; b += d[i + 2] * weight; w += weight;
    }
    artColor = `rgb(${Math.round(r / w)}, ${Math.round(g / w)}, ${Math.round(b / w)})`;
    applyLook();
  };
  img.src = src;
}
function applyLook() {
  const c = S?.cfg; if (!c) return;
  const root = document.documentElement;
  root.dataset.size = c.size || 'normal';
  root.dataset.style = c.style || 'attached';
  root.dataset.material = c.material || 'black';
  root.style.setProperty('--alpha', String(1 - Math.min(80, c.transparency || 0) / 100));
  // glass tint: the album cover while music plays, else what the AI is doing
  const s = focusSession();
  const tint = c.music_tint && M?.playing && artColor && !s ? artColor : s ? color(s.state) : '#5b5b66';
  root.style.setProperty('--tint', tint);
  if (M?.art && c.music_tint) albumColor(M.art);
}

// ---------- expand / collapse ----------
function shouldExpand() {
  const guard = !!distraction && Date.now() < distraction.until;
  if (tucked) return replyEditing || pinned || dragging || guard || (S?.cfg.auto_expand && needsYou());
  return replyEditing || armed || pinned || dragging || guard || (S?.cfg.auto_expand && needsYou());
}

// ---------- tucked: right click folds the island into a thin line at the top ----------
let tucked = localStorage.getItem('ilha:tucked') === '1';
function setTucked(on) {
  tucked = on; localStorage.setItem('ilha:tucked', on ? '1' : '0');
  armed = false; pinned = false; clearTimeout(intentTimer);
  render();
}
function renderLine() {
  island.classList.toggle('tucked', tucked && !shouldExpand());
  if (!tucked) return;
  const s = focusSession();
  const used = Math.max(agentOpen('claude') ? limit(S?.usage.five_hour)?.used ?? -1 : -1, agentOpen('codex') ? limit(S?.codex_usage?.five_hour)?.used ?? -1 : -1);
  const active = s && (s.state === 'running' || s.state === 'question' || (s.state !== 'idle' && !seen.has(seenKey(s))));
  const fill = used >= 0 ? used : active ? 100 : 0;
  const c = active ? color(s.state) : used >= 0 ? limitColor(used) : '#555';
  $('#line').style.setProperty('--fill', Math.min(100, Math.max(fill, active ? 6 : 0)) + '%');
  $('#line').style.setProperty('--lc', c);
  $('#line').classList.toggle('busy', !!(s && s.state === 'running'));
}
function layout() {
  const open = shouldExpand();
  // opening by itself (hover, shortcut), not on a tab something just chose: show what is going on
  if (open && !wasOpen && Date.now() - tabSetAt > 400) {
    const main = BAR.main;
    if (main?.tab && main.kind !== 'music') {
      setTab(main.tab);
      if (main.kind === 'event') { openEv = main.ev.id; renderCal(); }
    }
    // music only takes over an empty AI tab (it plays for hours; your tab stays yours)
    else if (tab === 'ai' && !(S?.sessions || []).length && S?.cfg.apps.music && M) setTab('music');
  }
  wasOpen = open;
  island.classList.toggle('expanded', open);
  island.classList.toggle('collapsed', !open);
  if (open && armed) for (const s of S?.sessions || []) if (s.state === 'done' || s.state === 'error') seen.add(seenKey(s));
}
function render() {
  if (!S) return;
  applyColors();
  renderBar();
  renderHeader();
  renderSessions();
  renderUsage();
  renderMusic();
  renderSys();
  renderShelf();
  renderClips();
  renderNet();
  renderLinks();
  renderLyrics();
  renderCal();
  renderNotes();
  renderGuard();
  island.classList.toggle('dropping', dragging);
  layout();
  renderLine();
}

let tabSetAt = 0;
function setTab(name) {
  tab = name; tabSetAt = Date.now();
  // the AI's usage belongs to the AI tab
  $('#usage').hidden = name !== 'ai';
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === name));
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('on', t.id === 'tab-' + name));
  $('#netBtn').classList.toggle('on', name === 'net');
  if (name === 'note') { const n = curNote(); if (n && !n.text.trim()) setTimeout(() => editNote(), 50); }
}

// tell Rust which part of the window is the visible island, so clicks elsewhere pass through
let rectQueued = false;
function sendRect() {
  if (rectQueued) return; rectQueued = true;
  requestAnimationFrame(() => {
    rectQueued = false;
    const r = island.getBoundingClientRect();
    const rects = [{ x: r.x, y: r.y, w: r.width, h: r.height }];
    // the notice cards: clickable, but resting on them does not open the island
    const box = $('#notices');
    if (box.children.length) {
      box.style.top = (r.bottom + 10) + 'px';
      const n = box.getBoundingClientRect();
      rects.push({ x: n.x, y: n.y, w: n.width, h: n.height });
    }
    invoke('set_hit_rects', { rects });
  });
}
new ResizeObserver(sendRect).observe(island);
new ResizeObserver(sendRect).observe($('#notices'));
island.addEventListener('transitionend', sendRect);

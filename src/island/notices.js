'use strict';
// ---------- notice cards (Settings → Notifications chooses card / Windows / off per kind) ----------
const NOTICE = {
  ai_done:       { c: '#2b6cff', ic: 'check', stay: 7, tab: 'ai' },
  ai_permission: { c: '#ffb020', ic: 'ask', stay: 12, tab: 'ai' },
  ai_question:   { c: '#ffb020', ic: 'ask', stay: 10, tab: 'ai' },
  ai_error:      { c: '#ff4d4f', ic: 'warn', stay: 8, tab: 'ai' },
  limit:         { c: '#ffb020', ic: 'warn', stay: 8, sound: 'question' },
  focus_done:    { c: '#9b6bff', ic: 'timer', stay: 8, tab: 'timer' },
  guard_back:    { c: '#9b6bff', ic: 'shield', stay: 3 },
  calendar:      { c: '#3b82f6', ic: 'cal', stay: 10, tab: 'cal', sound: 'question' },
  battery:       { c: '#ff4d4f', ic: 'battery', stay: 8, sound: 'question' },
  keys_taken:    { c: '#8d8d96', ic: 'key', stay: 8 },
  update:        { c: '#3ddc97', ic: 'download', stay: 8 },
  tip:           { c: '#7fb2ff', ic: 'ask', stay: 16 },
  key_info:      { c: '#8d8d96', ic: 'key', stay: 4 }
};
const NIC = {
  check: '<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
  ask: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.7.3-1 1-1 1.7M12 17h.01"/></svg>',
  warn: '<svg viewBox="0 0 24 24"><path d="M12 3l10 18H2z"/><path d="M12 10v4M12 17.5v.5"/></svg>',
  timer: '<svg viewBox="0 0 24 24"><circle cx="12" cy="13" r="8"/><path d="M12 9v4l2 2M10 2h4"/></svg>',
  shield: '<svg viewBox="0 0 24 24"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>',
  cal: '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="17" rx="2.5"/><path d="M3 9h18M8 2v4M16 2v4"/></svg>',
  battery: '<svg viewBox="0 0 24 24"><rect x="2" y="7" width="17" height="10" rx="2"/><path d="M22 11v2M6 10v4"/></svg>',
  key: '<svg viewBox="0 0 24 24"><circle cx="7.5" cy="15.5" r="4.5"/><path d="M10.7 12.3L21 2M16 7l3 3M18 5l2 2"/></svg>',
  download: '<svg viewBox="0 0 24 24"><path d="M12 3v12M7 10l5 5 5-5M5 21h14"/></svg>'
};

// ---------- update download: a card with a progress bar under the island, while it downloads ----------
const mb = b => (b / 1048576).toFixed(1).replace('.', ',') + ' MB';
listen('update', e => {
  const u = e.payload, box = $('#notices');
  let card = document.getElementById('updCard');
  if (u.status !== 'downloading') { if (card) { card.classList.add('out'); setTimeout(() => { card.remove(); sendRect(); }, 240); } return; }
  if (!card) {
    card = document.createElement('div');
    card.id = 'updCard'; card.className = 'notice'; card.style.setProperty('--nc', '#3ddc97');
    card.innerHTML = `<div class="nic">${NIC.download}</div><div class="ntx"><div class="ntop"><b></b><time></time></div><div class="uprog"><i></i></div><p></p></div>`;
    box.appendChild(card); sendRect();
  }
  const pct = u.total ? Math.min(100, Math.round(u.downloaded / u.total * 100)) : 0;
  card.querySelector('b').textContent = `Baixando a versão v${u.version}`;
  card.querySelector('time').textContent = u.total ? pct + '%' : '';
  card.querySelector('.uprog i').style.width = pct + '%';
  card.querySelector('p').textContent = u.total ? `${mb(u.downloaded)} de ${mb(u.total)}` : 'Começando…';
});
let noticeSeq = 0;
function showNotice(n) {
  const kind = NOTICE[n.id] || { c: '#8d8d96', ic: 'check', stay: 6 };
  if (kind.sound) chime(kind.sound);
  // open island: everything is in view already
  if (island.classList.contains('expanded')) return;
  const box = $('#notices');
  while (box.children.length >= 3) box.firstElementChild.remove();
  const el = document.createElement('div');
  el.className = 'notice'; el.dataset.n = ++noticeSeq; el.style.setProperty('--nc', kind.c);
  el.innerHTML = `<div class="nic">${NIC[kind.ic] || NIC.check}</div>
    <div class="ntx"><div class="ntop"><b>${esc(n.title)}</b><time>${clock(new Date(n.at || Date.now()))}</time></div>${n.body ? '<div class="nbody"></div>' : ''}</div>
    <button class="nx" title="Fechar">${ICON.x}</button>`;
  if (n.body) IlhaMarkdown.renderInto(el.querySelector('.nbody'), n.body);
  const close = () => { el.classList.add('out'); setTimeout(() => { el.remove(); sendRect(); }, 240); };
  el.addEventListener('click', e => {
    close();
    if (e.target.closest('.nx')) return;
    if (kind.tab) setTab(kind.tab);
    if (tucked) setTucked(false);
    armed = true; render();
  });
  let timer = setTimeout(close, kind.stay * 1000);
  // resting the mouse on a card keeps it
  el.addEventListener('mouseenter', () => clearTimeout(timer));
  el.addEventListener('mouseleave', () => { timer = setTimeout(close, 2500); });
  box.appendChild(el);
  sendRect();
}
listen('notice', e => showNotice(e.payload));

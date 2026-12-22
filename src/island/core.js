'use strict';
const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;

const $ = s => document.querySelector(s);
const island = $('#island');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ICON = {
  check: '<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
  x: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  alert: '<svg viewBox="0 0 24 24"><path d="M12 8v5M12 16.5v.5"/><circle cx="12" cy="12" r="9"/></svg>'
};

let S = null;          // snapshot from Rust
let M = null;          // what is playing
let SYS = null;        // cpu, ram, battery
let SHELF = [];        // file tray
let CLIPS = [];        // last copies
let NET = null;        // wifi / bluetooth
let dragging = false;  // a file is being dragged over the island
let LY = null;         // lyrics of the song playing
let CAL = null;        // calendar events
let distraction = null; // focus guard: { word, title, until }
let W = null;          // weather
let wasOpen = false;
let hover = false;     // mouse is over the visible island
let armed = false;     // you meant to open it (rested the mouse on it, or clicked)
let intentTimer = 0;
const HOVER_DELAY = 380;
let pinned = false;
let replyEditing = false;
let tab = 'ai';
let collapseTimer = 0;
let testUntil = 0;
const seen = new Set(); // finished sessions you already looked at
const errors = {};      // session id → error text from a decision

// ---------- helpers ----------
const color = state => ({ running: 'var(--busy)', question: 'var(--question)', done: 'var(--done)', error: 'var(--error)' }[state] || '#555');
const seenKey = s => s.id + ':' + s.ended_at;
const fmtDur = ms => {
  const t = Math.max(0, Math.floor(ms / 1000)), h = Math.floor(t / 3600), m = Math.floor(t % 3600 / 60), s = t % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
};
// "auto" follows Windows' own clock format; "12" / "24" are fixed
const clock = d => {
  const mode = S?.cfg.clock_mode || (S?.cfg.hour12 ? '12' : 'auto');
  if (mode === '12') return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }).replace(/\s?[AP]M$/, '');
  if (mode === '24') return d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', hour12: false });
  return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }).replace(/\s?[AP]M$/i, '');
};
const dateStr = d => {
  const wd = d.toLocaleDateString('pt-BR', { weekday: 'short' }).replace(/\.|,/g, '');
  const mo = d.toLocaleDateString('pt-BR', { month: 'short' }).replace(/\./g, '');
  return `${wd} ${String(d.getDate()).padStart(2, '0')} ${mo}`;
};
const resetText = v => {
  if (v == null) return '';
  const ms = typeof v === 'number' ? (v < 1e12 ? v * 1000 : v) : Date.parse(v);
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms), sameDay = d.toDateString() === new Date().toDateString();
  return 'reinicia ' + (sameDay ? 'às ' + clock(d) : d.toLocaleDateString('pt-BR', { weekday: 'short' }).replace('.', '') + ' ' + clock(d));
};
const resetMs = v => v == null ? NaN : typeof v === 'number' ? (v < 1e12 ? v * 1000 : v) : Date.parse(v);
// the saved numbers may be old: once the window has reset, the use starts again at 0
const fmtAge = ms => { const m = Math.round(ms / 60000); return m < 60 ? `${m} min` : m < 1440 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} d`; };
function limit(l) {
  if (!l) return null;
  const ms = resetMs(l.resets_at);
  return Number.isFinite(ms) && Date.now() > ms ? { used: 0, resets_at: null, fresh: true } : l;
}
function ring(pct, c) {
  const r = 7.5, len = 2 * Math.PI * r, used = Math.min(100, Math.max(0, pct)) / 100 * len;
  return `<svg class="ring" viewBox="0 0 20 20"><circle class="bg" cx="10" cy="10" r="${r}"/><circle class="fg" cx="10" cy="10" r="${r}" style="stroke:${c};stroke-dasharray:${used} ${len}"/></svg>`;
}
const limitColor = p => p >= 90 ? 'var(--error)' : p >= 70 ? 'var(--busy)' : 'var(--done)';

// the session that matters most right now
function focusSession() {
  const list = S?.sessions || [];
  return list.find(s => s.permission) || list.find(s => s.state === 'question')
    || list.find(s => s.state === 'running') || list.find(s => s.state === 'error' && !seen.has(seenKey(s)))
    || list.find(s => s.state === 'done' && !seen.has(seenKey(s))) || null;
}
// album art comes from whatever app is playing: only a real image data URL may reach a style attribute
const cleanMedia = m => m && { ...m, art: /^data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/=]+$/i.test(m.art || '') ? m.art : '' };
const needsYou = () => (S?.sessions || []).some(s => s.permission || (s.state === 'question' && !s.ended_at && !!s.question));


// ---------- toast ----------
let toastTimer = 0;
function toast(text, bad) {
  const el = $('#toast'); el.textContent = text; el.classList.toggle('bad', !!bad); el.classList.add('on');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('on'), 1600);
}
const ago = at => {
  const s = (Date.now() - at) / 1000;
  return s < 60 ? 'agora' : s < 3600 ? `${Math.floor(s / 60)} min` : s < 86400 ? `${Math.floor(s / 3600)} h` : `${Math.floor(s / 86400)} d`;
};


// ---------- sound ----------
// sounds.js: the chosen pack, at the chosen volume
function chime(kind) {
  if (!S?.cfg.sound) return;
  window.playChime(kind, S.cfg.sound_pack, S.cfg.sound_volume);
}

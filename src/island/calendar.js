'use strict';
// ---------- calendar ----------
const dayLabel = ms => {
  const d = new Date(ms), t = new Date(), y = new Date(); y.setDate(t.getDate() + 1);
  if (d.toDateString() === t.toDateString()) return 'Hoje';
  if (d.toDateString() === y.toDateString()) return 'Amanhã';
  return d.toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: 'short' }).replace('.', '');
};
const hm = ms => clock(new Date(ms));
function nextEvent() {
  const now = Date.now();
  return (CAL?.events || []).find(e => !e.all_day && e.end > now) || null;
}
const { EV_BEFORE } = LOGIC;
let calHidden = new Set(JSON.parse(localStorage.getItem('ilha.calHidden') || '[]'));
let openEv = null; // the event whose details are open in the list
const barEvent = () => LOGIC.eventInBar(CAL?.events, calHidden, Date.now());
function hideFromBar(id) {
  calHidden.add(id);
  const alive = new Set((CAL?.events || []).map(e => e.id));
  calHidden = new Set([...calHidden].filter(x => alive.has(x)));
  localStorage.setItem('ilha.calHidden', JSON.stringify([...calHidden]));
}
const linkLabel = l => /meet\.google|zoom\.us|teams\.|webex|whereby|jit\.si/i.test(l) ? 'Entrar' : 'Abrir link';
function renderCal() {
  const box = $('#calList');
  if (!S?.cfg.calendar_url) { box.innerHTML = `<div class="empty"><b>Agenda não conectada</b>Cole o link iCal da sua agenda em Configurações → Apps → Agenda.</div>`; return; }
  if (!CAL) { box.innerHTML = '<div class="empty">Lendo sua agenda…</div>'; return; }
  const now = Date.now(), events = CAL.events.filter(e => e.end > now);
  let html = CAL.error ? `<div class="hint" style="margin-bottom:6px">${esc(CAL.error)}</div>` : '';
  if (!events.length) html += '<div class="empty"><b>Nada nos próximos 14 dias</b>Aproveite.</div>';
  let day = '';
  for (const e of events.slice(0, 25)) {
    const label = dayLabel(e.start);
    if (label !== day) { day = label; html += `<div class="day">${esc(label)}</div>`; }
    const live = e.start <= now && e.end > now, open = openEv === e.id;
    const when = e.all_day ? 'dia todo' : live ? `agora · até ${hm(e.end)}` : `${hm(e.start)}–${hm(e.end)}`;
    // a meeting about to start (or going on) gets its button right on the row
    const quick = e.link && !e.all_day && e.start - now <= EV_BEFORE ? `<button class="btn go" data-evgo="${esc(e.id)}">${linkLabel(e.link)}</button>` : '';
    let more = '';
    if (open) {
      const btns = [
        e.link ? `<button class="btn go" data-evgo="${esc(e.id)}">${linkLabel(e.link)}</button><button class="btn" data-evcopy="${esc(e.id)}">Copiar link</button>` : '',
        barEvent()?.id === e.id ? `<button class="btn" data-evhide="${esc(e.id)}">Tirar da barra</button>` : '',
      ].join('');
      more = `<div class="evmore">${e.description ? `<p>${esc(e.description)}</p>` : '<p class="muted">Sem descrição.</p>'}${btns ? `<div class="btns">${btns}</div>` : ''}</div>`;
    }
    html += `<div class="ev${live ? ' now' : ''}${open ? ' open' : ''}" data-ev="${esc(e.id)}"><i></i><div class="tx"><b>${esc(e.title)}</b>${e.location ? `<span>${esc(e.location)}</span>` : ''}${more}</div><div class="when">${when}${open ? '' : quick}</div></div>`;
  }
  // how fresh it is, and a way to ask now (Google itself can take hours to update the iCal link)
  const age = Date.now() - (CAL.updated_at || 0);
  const foot = `<div class="calfoot"><span>${age < 60000 ? 'Atualizada agora' : `Atualizada há ${fmtAge(age)}`}</span><button data-calrefresh>Atualizar</button></div>`;
  box.innerHTML = `<div class="cal">${html}</div>${foot}`;
}

async function joinMeeting(id) {
  try { await invoke('calendar_open', { id }); armed = false; render(); }
  catch (err) { toast(String(err), true); }
}

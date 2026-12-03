'use strict';
// ---------- compact bar ----------
// ---------- resting island: what goes left / right (Settings → Island) ----------
const WMO = c => c === 0 ? '☀️' : c <= 2 ? '🌤️' : c === 3 ? '☁️' : c <= 48 ? '🌫️' : c <= 67 ? '🌧️' : c <= 77 ? '❄️' : c <= 82 ? '🌦️' : c <= 86 ? '🌨️' : '⛈️';
function usageChips() {
  const five = agentOpen('claude') ? limit(S.usage.five_hour) : null, cx = codexActive() ? limit(S.codex_usage.five_hour) : null, both = five && cx, out = [];
  if (five) out.push(`<span class="chip" title="Claude · limite de 5 horas">${ring(five.used, limitColor(five.used))}${both ? '<small>C</small>' : ''}${five.used}%</span>`);
  if (cx) out.push(`<span class="chip" title="Codex · limite de 5 horas">${ring(cx.used, limitColor(cx.used))}${both || !five ? '<small>CX</small>' : ''}${cx.used}%</span>`);
  return out.join('');
}
function slot(kind, now) {
  switch (kind) {
    case 'date': return `<span class="date">${esc(dateStr(now).toUpperCase())}</span>`;
    case 'clock': return `<span class="clock">${clock(now)}</span>`;
    case 'weather': return W && W.temp != null ? `<span class="chip" title="${esc(W.city)}">${WMO(W.code)} ${Math.round(W.temp)}°</span>` : '';
    case 'battery': return SYS?.battery != null ? `<span class="chip">${SYS.charging ? '⚡' : '🔋'} ${SYS.battery}%</span>` : '';
    case 'cpu': return SYS ? `<span class="chip">CPU ${SYS.cpu}%</span>` : '';
    case 'ram': return SYS ? `<span class="chip">RAM ${SYS.ram}%</span>` : '';
    case 'net': return NET ? `<span class="chip net">${netIcon()}</span>` : '';
    case 'usage': return S.cfg.apps.usage ? usageChips() : '';
    default: return '';
  }
}

// volume bar: shown for a moment after the volume changes
let VOL = null, volUntil = 0;
const SPEAKER = m => m ? '<svg viewBox="0 0 24 24"><path d="M11 5L6 9H2v6h4l5 4zM23 9l-6 6M17 9l6 6"/></svg>' : '<svg viewBox="0 0 24 24"><path d="M11 5L6 9H2v6h4l5 4zM15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14"/></svg>';

// Everything going on now, as activities (see LOGIC.pick): the strongest takes the bar, the next one sits on the right.
function activities() {
  const now = Date.now(), list = [];
  if (now < testUntil) list.push({ kind: 'test', pri: LOGIC.PRI.test, glow: 'var(--done)', main: `<span class="check" style="--c:var(--done)">${ICON.check}</span><span class="txt"><b>Teste</b> · assim ela avisa</span>` });
  const s = focusSession(), pri = LOGIC.sessionPri(s);
  if (s && pri != null && !LOGIC.sessionStale(s, now)) {
    const c = color(s.state), name = `<b>${esc(s.project || (s.agent === 'codex' ? 'Codex' : 'Claude Code'))}</b>`;
    let main, side;
    if (s.permission) { main = `<i class="dot pulse" style="--c:${c}"></i><span class="txt">${name} quer permissão</span>`; side = `<i class="dot pulse" style="--c:${c}"></i>`; }
    else if (s.state === 'question') { main = `<i class="dot pulse" style="--c:${c}"></i><span class="txt">${name} precisa de você</span>`; side = `<i class="dot pulse" style="--c:${c}"></i>`; }
    else if (s.state === 'running') { main = `<i class="spin" style="--c:${c}"></i><span class="txt">${name} · ${esc(s.detail)}</span><span class="muted">${fmtDur(now - s.started_at)}</span>`; side = `<i class="spin" style="--c:${c}"></i><span class="muted">${fmtDur(now - s.started_at)}</span>`; }
    else if (s.state === 'error') { main = `<span class="check" style="--c:${c}">${ICON.alert}</span><span class="txt">${name}: erro</span>`; side = `<span class="check" style="--c:${c}">${ICON.alert}</span>`; }
    else { main = `<span class="check" style="--c:${c}">${ICON.check}</span><span class="txt">${name} pronto</span><span class="muted">${fmtDur(s.ended_at - s.started_at)}</span>`; side = `<span class="check" style="--c:${c}">${ICON.check}</span>`; }
    list.push({ kind: 'ai', pri, tab: 'ai', main, side, glow: c });
  }
  const e = S?.cfg.apps.calendar ? barEvent() : null;
  if (e) {
    const mins = Math.max(0, Math.round((e.start - now) / 60000)), when = e.start <= now ? 'Agora' : mins === 0 ? 'Começando' : `Em ${mins} min`;
    const dot = `<i class="dot${mins <= 5 ? ' pulse' : ''}" style="--c:#7fb2ff"></i>`;
    // the meeting's link is one click away, right in the bar
    const go = e.link ? `<button class="bact" data-baract="join" data-id="${esc(e.id)}">${linkLabel(e.link)}</button>` : '';
    list.push({ kind: 'event', pri: LOGIC.PRI.event, tab: 'cal', ev: e, main: `${dot}<span class="txt">${when} · <b>${esc(e.title)}</b></span>${go}`, side: `${dot}<span class="muted">${when === 'Agora' ? 'agora' : when === 'Começando' ? 'já' : mins + ' min'}</span>` });
  }
  if (S?.cfg.apps.music && M?.playing) {
    const art = `<i class="mini-art" style="${M.art ? `background-image:url('${M.art}')` : ''}"></i>`;
    list.push({ kind: 'music', pri: LOGIC.PRI.music, tab: 'music', main: `${art}<span class="txt"><b>${esc(M.title)}</b>${M.artist ? ' · ' + esc(M.artist) : ''}</span><span class="eq"><i></i><i></i><i></i></span>`, side: `${art}<span class="eq"><i></i><i></i><i></i></span>` });
  }
  if (S?.cfg.apps.timer && timer.running) list.push({ kind: 'timer', pri: LOGIC.PRI.timer, sidePri: 55, tab: 'timer', side: `<span class="chip">⏱ ${fmtDur(timer.left())}</span>` });
  return list;
}
let BAR = { main: null, side: null };

function renderBar() {
  const now = new Date();
  if (VOL && Date.now() < volUntil) {
    const lvl = VOL.muted ? 0 : VOL.level;
    setBar(`<span class="check" style="--c:#fff">${SPEAKER(VOL.muted || VOL.level === 0)}</span><span class="vol"><i style="width:${lvl}%"></i></span><span class="muted">${VOL.muted ? 'mudo' : VOL.level + '%'}</span>`);
    return;
  }
  if (!S) return;
  BAR = LOGIC.pick(activities());
  const { main, side } = BAR, parts = [];
  if (main) parts.push(main.main);
  else {
    // nothing going on: your chosen left · clock · right
    const left = slot(S.cfg.rest_left, now), right = slot(S.cfg.rest_right, now);
    const mid = S.cfg.rest_clock !== false && S.cfg.apps.clock !== false ? `<span class="clock">${clock(now)}</span>` : '';
    parts.push(left, mid, right);
    if (!left && !mid && !right && !side) parts.push(`<span class="eyes"><i></i><i></i></span>`);
  }
  if (side) parts.push(`<span class="side">${side.side}</span>`);
  // the usage rings go on the right while the AI works, or if you chose them as a resting item; a side item wins the room
  const s = focusSession(), wantUsage = s || S.cfg.rest_left === 'usage' || S.cfg.rest_right === 'usage';
  if (S.cfg.apps.usage && main && !side && wantUsage) parts.push(usageChips());
  setBar(parts.filter(Boolean).join(''));
  island.style.setProperty('--glow', main?.glow || 'transparent');
}
// only touch the bar when it changed: replacing it under the mouse would swallow a click on its button
let barHtml = '';
function setBar(html) { if (html !== barHtml) { barHtml = html; $('#bar').innerHTML = html; } }

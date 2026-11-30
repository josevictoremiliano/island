'use strict';
// ---------- compact bar ----------
// ---------- resting island: what goes left / right (Settings → Island) ----------
const WMO = c => c === 0 ? '☀️' : c <= 2 ? '🌤️' : c === 3 ? '☁️' : c <= 48 ? '🌫️' : c <= 67 ? '🌧️' : c <= 77 ? '❄️' : c <= 82 ? '🌦️' : c <= 86 ? '🌨️' : '⛈️';
function usageChips() {
  const five = limit(S.usage.five_hour), cx = codexActive() ? limit(S.codex_usage.five_hour) : null, both = five && cx, out = [];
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

function renderBar() {
  const s = focusSession(), now = new Date(), parts = [];
  let resting = false;
  if (VOL && Date.now() < volUntil) {
    const lvl = VOL.muted ? 0 : VOL.level;
    parts.push(`<span class="check" style="--c:#fff">${SPEAKER(VOL.muted || VOL.level === 0)}</span><span class="vol"><i style="width:${lvl}%"></i></span><span class="muted">${VOL.muted ? 'mudo' : VOL.level + '%'}</span>`);
    $('#bar').innerHTML = parts.join('');
    return;
  }
  if (Date.now() < testUntil) {
    parts.push(`<span class="check" style="--c:var(--done)">${ICON.check}</span><span class="txt"><b>Teste</b> · assim ela avisa</span>`);
  } else if (s) {
    const c = color(s.state), name = `<b>${esc(s.project || (s.agent === 'codex' ? 'Codex' : 'Claude Code'))}</b>`;
    if (s.permission) parts.push(`<i class="dot pulse" style="--c:${c}"></i><span class="txt">${name} quer permissão</span>`);
    else if (s.state === 'question') parts.push(`<i class="dot pulse" style="--c:${c}"></i><span class="txt">${name} precisa de você</span>`);
    else if (s.state === 'running') parts.push(`<i class="spin" style="--c:${c}"></i><span class="txt">${name} · ${esc(s.detail)}</span><span class="muted">${fmtDur(Date.now() - s.started_at)}</span>`);
    else if (s.state === 'error') parts.push(`<span class="check" style="--c:${c}">${ICON.alert}</span><span class="txt">${name}: erro</span>`);
    else parts.push(`<span class="check" style="--c:${c}">${ICON.check}</span><span class="txt">${name} pronto</span><span class="muted">${fmtDur(s.ended_at - s.started_at)}</span>`);
  } else if (S?.cfg.apps.calendar && barEvent()) {
    const e = barEvent(), mins = Math.max(0, Math.round((e.start - Date.now()) / 60000));
    parts.push(`<i class="dot${mins <= 5 ? ' pulse' : ''}" style="--c:#7fb2ff"></i><span class="txt">${e.start <= Date.now() ? 'Agora' : mins === 0 ? 'Começando' : `Em ${mins} min`} · <b>${esc(e.title)}</b></span>`);
  } else if (S?.cfg.apps.music && M?.playing) {
    parts.push(`<i class="mini-art" style="${M.art ? `background-image:url('${M.art}')` : ''}"></i><span class="txt"><b>${esc(M.title)}</b>${M.artist ? ' · ' + esc(M.artist) : ''}</span><span class="eq"><i></i><i></i><i></i></span>`);
  } else if (S) {
    // nothing going on: your chosen left · clock · right
    resting = true;
    const left = slot(S.cfg.rest_left, now), right = slot(S.cfg.rest_right, now);
    const mid = S.cfg.rest_clock !== false && S.cfg.apps.clock !== false ? `<span class="clock">${clock(now)}</span>` : '';
    parts.push(left, mid, right);
    if (!left && !mid && !right) parts.push(`<span class="eyes"><i></i><i></i></span>`);
  }
  if (S?.cfg.apps.timer && timer.running) parts.push(`<span class="chip">⏱ ${fmtDur(timer.left())}</span>`);
  // while the AI works, its usage rings stay on the right; otherwise (music, an event…) they only show
  // if you chose them as a resting item
  const wantUsage = s || S?.cfg.rest_left === 'usage' || S?.cfg.rest_right === 'usage';
  if (S?.cfg.apps.usage && !resting && wantUsage) parts.push(usageChips());
  $('#bar').innerHTML = parts.filter(Boolean).join('');
  const glow = s && Date.now() >= testUntil ? (s.state === 'done' || s.state === 'error' ? color(s.state) : color(s.state)) : Date.now() < testUntil ? 'var(--done)' : 'transparent';
  island.style.setProperty('--glow', s || Date.now() < testUntil ? glow : 'transparent');
}

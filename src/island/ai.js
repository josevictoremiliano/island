'use strict';
// ---------- AI tab ----------
function renderSessions() {
  const list = S?.sessions || [];
  if (!list.length) {
    $('#tab-ai').innerHTML = (S?.claude.installed || S?.codex?.installed)
      ? `<div class="empty"><b>Tudo calmo por aqui</b>Quando o Claude Code trabalhar, você acompanha aqui.</div>`
      : `<div class="empty"><b>Conecte sua IA</b>Abra as configurações → Conexões e ligue o Claude Code ou o Codex.</div>`;
    return;
  }
  $('#tab-ai').innerHTML = list.slice(0, 4).map(s => {
    const c = color(s.state), end = s.ended_at || Date.now();
    const finished = s.state === 'done' || s.state === 'error' || (s.state === 'question' && !s.permission && s.ended_at);
    let body = `<div class="detail">${esc(s.detail || '')}</div>`;
    if (s.prompt) body += `<div class="prompt">“${esc(s.prompt)}”</div>`;
    if (s.permission) {
      const p = s.permission;
      body += `<div class="perm"><div class="tool">${esc(p.tool)}</div>${p.what ? `<div class="what">${esc(p.what)}</div>` : ''}
        <div class="btns">
          <button class="btn deny" data-decide="deny" data-id="${esc(s.id)}">Negar</button>
          ${p.always ? `<button class="btn" data-decide="always" data-id="${esc(s.id)}">Sempre permitir</button>` : ''}
          <button class="btn allow" data-decide="allow" data-id="${esc(s.id)}">${p.kind === 'plan' ? 'Aprovar plano' : 'Permitir'}</button>
        </div></div>`;
      if (errors[s.id]) body += `<div class="err">${esc(errors[s.id])}</div>`;
    } else if (s.question && s.state === 'question') {
      body += `<div class="msg">${esc(s.question)}</div>`;
    } else if (finished && s.last_message) {
      body += `<div class="msg">${esc(s.last_message)}</div>`;
    }
    if (!finished && s.steps.length) {
      body += `<ul class="steps">${s.steps.slice(-4).map(st => `<li class="${esc(st.state)}"><i></i><span>${esc(st.label)} ${esc(st.target)}</span></li>`).join('')}</ul>`;
    }
    if (finished && s.files.length) body += `<div class="files">${s.files.length} arquivo${s.files.length > 1 ? 's' : ''} alterado${s.files.length > 1 ? 's' : ''}: ${esc(s.files.slice(0, 4).join(', '))}${s.files.length > 4 ? '…' : ''}</div>`;
    return `<div class="sess" style="--c:${c}">
      <div class="row"><i class="dot${s.state === 'question' ? ' pulse' : ''}" style="--c:${c}"></i><b>${esc(s.project || (s.agent === 'codex' ? 'Codex' : 'Claude Code'))}</b>
        ${s.agent === 'codex' ? '<span class="tag">Codex</span>' : ''}${s.model ? `<span class="tag">${esc(s.model)}</span>` : ''}${s.context != null ? `<span class="tag">contexto ${s.context}%</span>` : ''}
        <span class="time" data-start="${s.started_at}" data-end="${s.ended_at || ''}">${fmtDur(end - s.started_at)}</span>
        ${finished ? `<button class="x" data-dismiss="${esc(s.id)}" title="Dispensar">${ICON.x}</button>` : ''}
      </div>${body}</div>`;
  }).join('');
}

const hasUsage = u => !!(u && (u.five_hour || u.seven_day));
// Codex's numbers come from its last session file: once its 5-hour window has reset, Codex is not in use,
// so its numbers are only an old leftover and stay out of sight
const codexActive = () => { const l = limit(S?.codex_usage?.five_hour); return !!l && !l.fresh; };
function renderUsage() {
  const box = $('#usage');
  if (!S?.cfg.apps.usage) { box.innerHTML = ''; return; }
  const u = S.usage, cx = S.codex_usage, fromAccount = S.cfg.usage_from_account;
  const lim = (label, raw) => {
    const l = limit(raw); if (!l) return '';
    return `<div class="lim" style="--c:${limitColor(l.used)}"><div class="top"><span>${label} <b>${l.used}%</b></span><span>${l.fresh ? 'já reiniciou' : esc(resetText(l.resets_at))}</span></div><div class="bar"><i style="width:${Math.min(100, l.used)}%"></i></div></div>`;
  };
  const cxOn = codexActive();
  const both = hasUsage(u) && cxOn;
  let html = '';
  // Claude
  if (hasUsage(u)) {
    const age = Date.now() - (u.updated_at || 0);
    const note = fromAccount && S.usage_error ? esc(S.usage_error)
      : age > 10 * 60 * 1000 ? `Atualizado há ${fmtAge(age)}${fromAccount ? '' : ' · chega quando você usa o Claude Code no terminal'}` : '';
    html += `${both ? '<div class="who">Claude</div>' : ''}<div class="lims">${lim(both ? '5h' : 'Claude 5h', u.five_hour)}${lim('Semana', u.seven_day)}</div>${note ? `<div class="hint">${note}</div>` : ''}`;
  } else if (fromAccount && S.usage_error) {
    html += `<div class="hint">Claude: ${esc(S.usage_error)}</div>`;
  }
  // Codex (read from its own session files)
  if (cxOn) {
    html += `${both ? '<div class="who">Codex</div>' : ''}<div class="lims">${lim(both ? '5h' : 'Codex 5h', cx.five_hour)}${lim('Semana', cx.seven_day)}</div>`;
  }
  if (!html && S.claude.installed) {
    html = `<div class="hint">O uso do Claude aparece depois de usar o Claude Code no terminal (a aba Code do app não envia esses números).</div>`;
  }
  box.innerHTML = html;
}

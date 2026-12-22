'use strict';
// ---------- AI tab ----------
function renderSessions() {
  const box = $('#aiSessions') || $('#tab-ai');
  const priority = s => s.permission ? 2 : s.state === 'question' ? 1 : 0;
  const list = [...(S?.sessions || [])].sort((a, b) => priority(b) - priority(a));
  if (!list.length) {
    box.innerHTML = (S?.claude.installed || S?.codex?.installed)
      ? `<div class="empty"><b>Tudo calmo por aqui</b>Quando sua IA trabalhar, você acompanha aqui.</div>`
      : `<div class="empty"><b>Conecte sua IA</b>Abra as configurações → Conexões e ligue o Claude Code ou o Codex.</div>`;
    if (typeof renderReply === 'function') renderReply();
    return;
  }
  box.innerHTML = list.map(s => {
    const c = color(s.state), end = s.ended_at || Date.now();
    const finished = s.state === 'done' || s.state === 'error' || (s.state === 'question' && !s.permission && s.ended_at);
    let body = `<div class="detail">${esc(s.detail || '')}</div>`;
    if (s.prompt) body += `<div class="prompt">“${esc(s.prompt)}”</div>`;
    if (s.permission) {
      const p = s.permission;
      body += `<div class="perm"><div class="tool">${esc(p.tool)}</div>${p.what ? `<div class="what">${esc(p.what)}</div>` : ''}
        <div class="btns">
          <button class="btn deny" data-decide="deny" data-id="${esc(s.id)}" data-request="${esc(p.request_id)}">Negar</button>
          ${p.always ? `<button class="btn" data-decide="always" data-id="${esc(s.id)}" data-request="${esc(p.request_id)}">Sempre permitir</button>` : ''}
          <button class="btn allow" data-decide="allow" data-id="${esc(s.id)}" data-request="${esc(p.request_id)}">${p.kind === 'plan' ? 'Aprovar plano' : 'Permitir'}</button>
        </div></div>`;
      if (errors[s.id]) body += `<div class="err">${esc(errors[s.id])}</div>`;
    } else if (s.question && s.state === 'question') {
      body += `<div class="msg"></div>`;
    } else if (finished && s.last_message) {
      body += `<div class="msg"></div>`;
    }
    if (!finished && s.steps.length) {
      body += `<ul class="steps">${s.steps.slice(-4).map(st => `<li class="${esc(st.state)}"><i></i><span>${esc(st.label)} ${esc(st.target)}</span></li>`).join('')}</ul>`;
    }
    if (finished && s.files.length) body += `<div class="files">${s.files.length} arquivo${s.files.length > 1 ? 's' : ''} alterado${s.files.length > 1 ? 's' : ''}: ${esc(s.files.slice(0, 4).join(', '))}${s.files.length > 4 ? '…' : ''}</div>`;
    if (s.can_reply && typeof replyAllowed === 'function' && replyAllowed(s)) {
      body += `<div class="btns"><button type="button" class="btn" data-reply="${esc(s.id)}" data-answer="${esc(s.reply_to)}">Responder</button></div>`;
    }
    return `<div class="sess" style="--c:${c}">
      <div class="row"><i class="dot${s.state === 'question' ? ' pulse' : ''}" style="--c:${c}"></i><b>${esc(s.project || (s.agent === 'codex' ? 'Codex' : 'Claude Code'))}</b>
        ${s.agent === 'codex' ? '<span class="tag">Codex</span>' : ''}${s.model ? `<span class="tag">${esc(s.model)}</span>` : ''}${s.context != null ? `<span class="tag">contexto ${s.context}%</span>` : ''}
        <span class="time" data-start="${s.started_at}" data-end="${s.ended_at || ''}">${fmtDur(end - s.started_at)}</span>
        ${finished ? `<button class="x" data-dismiss="${esc(s.id)}" title="Dispensar">${ICON.x}</button>` : ''}
      </div>${body}</div>`;
  }).join('');
  box.querySelectorAll('.sess').forEach((card, i) => {
    const session = list[i], message = card.querySelector('.msg');
    if (message) IlhaMarkdown.renderInto(message, session.ended_at && session.last_message
      ? session.last_message : session.question || session.last_message);
    if (session.permission?.kind === 'plan') {
      const plan = card.querySelector('.what');
      if (plan) IlhaMarkdown.renderInto(plan, session.permission.what);
    }
  });
  if (typeof renderReply === 'function') renderReply();
}

const hasUsage = u => !!(u && (u.five_hour || u.seven_day));
// Usage visibility follows desktop windows, independently from retained sessions or plan resets.
const agentOpen = agent => !!(S?.[agent]?.installed && S?.agent_presence?.[agent]);
const codexActive = () => agentOpen('codex') && hasUsage(S?.codex_usage);
function renderUsage() {
  const box = $('#usage');
  if (!S?.cfg.apps.usage) { box.innerHTML = ''; return; }
  const u = S.usage, cx = S.codex_usage, fromAccount = S.cfg.usage_from_account;
  const lim = (label, raw) => {
    const l = limit(raw); if (!l) return '';
    return `<div class="lim" style="--c:${limitColor(l.used)}"><div class="top"><span>${label} <b>${l.used}%</b></span><span>${l.fresh ? 'já reiniciou' : esc(resetText(l.resets_at))}</span></div><div class="bar"><i style="width:${Math.min(100, l.used)}%"></i></div></div>`;
  };
  let html = '';
  // Keep the same ordering whether one or both applications are open.
  if (agentOpen('codex')) {
    const content = hasUsage(cx)
      ? `<div class="lims">${lim('Codex 5h', cx.five_hour)}${lim('Semana', cx.seven_day)}</div>`
      : '<div class="hint">Codex: aguardando os limites de uso da sessão.</div>';
    html += `<section class="usage-agent" aria-label="Uso do Codex">${content}</section>`;
  }
  if (agentOpen('claude')) {
    let content = '';
    if (hasUsage(u)) {
      const age = Date.now() - (u.updated_at || 0);
      const note = fromAccount && S.usage_error ? esc(S.usage_error)
        : age > 10 * 60 * 1000 ? `Atualizado há ${fmtAge(age)}${fromAccount ? '' : ' · para atualizar pelo app, ative a leitura pela conta em Conexões'}` : '';
      content = `<div class="lims">${lim('Claude 5h', u.five_hour)}${lim('Semana', u.seven_day)}</div>${note ? `<div class="hint">${note}</div>` : ''}`;
    } else {
      const note = fromAccount
        ? S.usage_error || 'Aguardando os limites de uso da conta.'
        : 'Para mostrar o uso do app, ative Configurações → Conexões → Ler o uso pela sua conta Claude, ou use o Claude Code no terminal.';
      content = `<div class="hint">Claude: ${esc(note)}</div>`;
    }
    html += `<section class="usage-agent" aria-label="Uso do Claude">${content}</section>`;
  }
  box.innerHTML = html;
}

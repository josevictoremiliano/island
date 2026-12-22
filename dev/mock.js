// The island in a plain browser: a fake window.__TAURI__ with ready-made scenarios.
//   /dev/mock.html?s=calm | ai | meeting | music | busy | notes
// In the console: __emit('state', __SNAP) re-sends the state, __emit(name, payload) any event,
// and every command the island calls is logged as "invoke <name> <args>".
'use strict';
(async () => {
  const MIN = 60000, now = Date.now();
  const scenario = new URLSearchParams(location.search).get('s') || 'calm';

  // the same CSP as the app (tauri.conf.json), plus fetching our own files
  const conf = await fetch('/src-tauri/tauri.conf.json').then(r => r.json());
  const meta = document.createElement('meta');
  meta.httpEquiv = 'Content-Security-Policy';
  meta.content = conf.app.security.csp.replace('connect-src', "connect-src 'self'");
  document.head.appendChild(meta);

  // ---------- data ----------
  const cfg = {
    name: 'Você', claude: true, notify: true, notify_question: true, sound: false, auto_expand: false, hour12: false,
    autostart: false, hide_fullscreen: true, usage_from_account: false, open_mode: 'hover', shortcut: 'Ctrl+Alt+I', key_note: 'Ctrl+Alt+N', key_join: 'Ctrl+Alt+J', key_allow: '', key_deny: '', tab_order: [],
    colors: { busy: '#ff9f43', question: '#ff5d8f', done: '#3ddc97', error: '#ff4d4f' },
    apps: { clock: true, usage: true, timer: true, note: true, music: true, system: true, clipboard: true, shelf: true, net: true, links: true, focus: false, lyrics: true, calendar: true },
    links: [], focus: { only_timer: true, words: [] }, calendar_url: 'https://example.com/agenda.ics', notices: {}, limit_warn: 80,
    size: 'normal', style: 'attached', material: 'black', transparency: 0, music_tint: true,
    rest_left: 'date', rest_right: 'usage', rest_clock: true, clock_mode: 'auto', volume_bar: true,
    sound_volume: 70, sound_pack: 'classic', auto_update: true, weather_city: ''
  };
  const session = (o) => ({ id: 's' + Math.random().toString(36).slice(2, 6), agent: 'claude', project: 'island', cwd: '', state: 'running', detail: 'Editando core.rs', prompt: 'Adicione testes', steps: [], files: [], last_message: '', question: '', permission: null, suggestions: [], started_at: now - 3 * MIN, ended_at: 0, updated_at: now, model: '', context: null, ...o });
  const SNAP = {
    sessions: [], usage: { five_hour: { used: 37, resets_at: Math.floor(now / 1000) + 7200 }, seven_day: { used: 64, resets_at: null }, updated_at: now },
    agent_presence: { codex: false, claude: true }, codex_usage: {}, stats: { total: 0, today: 0, streak: 0 }, history: [], cfg,
    claude: { found: true, installed: true, seen: true }, codex: { found: false, installed: false, seen: false },
    server_error: null, shortcut_error: null, usage_error: null, version: 'mock'
  };
  const meeting = (startIn, o) => ({ id: 'm1@1', title: 'Reunião de planejamento', start: now + startIn * MIN, end: now + (startIn + 60) * MIN, all_day: false, location: '', description: 'Pauta:\n- números do mês\n- próximos passos', link: 'https://meet.google.com/abc-defg-hij', ...o });
  let MEDIA = null, CAL = { updated_at: now, error: null, events: [] }, NOTES = '';
  const song = { title: 'Uma música com um nome bem comprido para testar', artist: 'Alguma Banda', app: 'Spotify', playing: true, position_ms: 60000, position_at: now, duration_ms: 200000, art: '', can_next: true, can_prev: true };

  switch (scenario) {
    case 'ai':
      SNAP.sessions = [
        session({ state: 'question', detail: 'Quer sua permissão', permission: { request_id: 1, kind: 'tool', tool: 'Rodando cargo test', what: 'cargo test --all', always: true } }),
        session({ project: 'site', detail: 'Editando checkout.tsx', steps: [{ id: '1', label: 'Editando', target: 'checkout.tsx', state: 'running' }] })
      ];
      break;
    case 'usage':
      SNAP.codex = { found: true, installed: true, seen: true };
      SNAP.agent_presence = { codex: true, claude: true };
      SNAP.codex_usage = { five_hour: { used: 23, resets_at: Math.floor(now / 1000) + 7200 }, seven_day: { used: 4, resets_at: null }, updated_at: now };
      break;
    case 'markdown':
      SNAP.codex = { found: true, installed: true, seen: false };
      SNAP.sessions = [session({ agent: 'codex', project: 'island', state: 'question', detail: 'Tem uma pergunta para você', ended_at: now, question: '**Resumo cortado', last_message: '# Resultado\n\n**O que mudou:**\n- **Editor colaborativo:** presença em tempo real.\n- Arquivo `use-collab.ts` atualizado.\n\n```js\nconst pronto = true;\n```\n\nContinuar com a próxima etapa?' })];
      break;
    case 'reply':
      SNAP.codex = { found: true, installed: true, seen: true };
      SNAP.agent_presence.codex = true;
      SNAP.sessions = [
        session({ id: '10000000-0000-4000-8000-000000000001', agent: 'codex', project: 'island', can_reply: true, reply_to: 'answer-1', state: 'done', ended_at: now, detail: 'Pronto', last_message: '**Alterações concluídas.** Pode me enviar a próxima etapa por aqui.' }),
        session({ id: '20000000-0000-4000-8000-000000000002', agent: 'codex', project: 'site', can_reply: false, state: 'running', detail: 'Lendo os componentes…' })
      ];
      SNAP.reply_outbox = [];
      break;
    case 'claude-notice':
      SNAP.cfg.auto_expand = true;
      SNAP.sessions = [session({ state: 'done', ended_at: now, detail: 'Pronto', question: '', last_message: 'Concluído. Quer continuar?' })];
      break;
    case 'codex': SNAP.codex = { found: true, installed: false, seen: false }; break;
    case 'meeting': CAL.events = [meeting(4)]; break;
    case 'music': MEDIA = song; break;
    case 'busy': MEDIA = song; CAL.events = [meeting(6, { title: 'Daily do time com um título longo' })]; break;
    case 'notes': NOTES = JSON.stringify({ list: [{ id: 'a', text: 'Hoje\n- [ ] revisar PR\n- [x] release\n- [ ] ligar pro João', updated: now }, { id: 'b', text: 'Ideias', updated: now }], cur: 'a' }); break;
  }
  window.__SNAP = SNAP;

  // ---------- fake Tauri ----------
  const handlers = {};
  window.__emit = (name, payload) => (handlers[name] || []).forEach(f => f({ payload }));
  const answers = {
    send_reply: a => {
      const receipt = { id: a.messageId, session_id: a.sessionId, reply_to: a.replyTo, text: a.text, state: 'queued' };
      const session = SNAP.sessions.find(s => s.id === a.sessionId);
      if (!session || session.reply_to !== a.replyTo || !session.can_reply) throw new Error('Esta resposta já foi enviada ou mudou.');
      session.can_reply = false;
      (SNAP.reply_outbox ||= []).push(receipt); window.__emit('state', SNAP);
      setTimeout(() => { receipt.state = 'received'; window.__emit('state', SNAP); }, 1200);
      return { ...receipt };
    },
    get_state: () => SNAP, get_media: () => MEDIA, get_calendar: () => CAL, get_sys: () => ({ cpu: 7, ram: 45, battery: 82, charging: true }),
    get_net: () => ({ online: true, wired: false, wifi: true, network: 'Casa', bluetooth: true, devices: [] }),
    get_weather: () => ({ city: 'São Paulo', temp: 24.6, code: 2, day: true, max: 28, min: 19 }),
    save_config: a => { SNAP.cfg = a.cfg; window.__emit('state', SNAP); return SNAP; },
    set_codex: a => { SNAP.codex.installed = a.on; SNAP.codex.seen = false; return SNAP; },
    get_notes: () => NOTES, get_note: () => '', set_notes: a => { NOTES = a.json; }, get_shelf: () => [], get_clips: () => [], get_lyrics: () => null
  };
  window.__TAURI__ = {
    core: { invoke: async (cmd, args) => { if (answers[cmd]) return answers[cmd](args || {}); console.log('invoke', cmd, JSON.stringify(args || {})); return null; } },
    event: { listen: async (name, f) => { (handlers[name] ||= []).push(f); return () => {}; } }
  };

  // ---------- the real page ----------
  // ?page= loads another copy of the island (to compare with an older version)
  const page = new URLSearchParams(location.search).get('page') || '/src/island.html', dir = page.replace(/[^/]*$/, '');
  const html = await fetch(page).then(r => r.text());
  const doc = new DOMParser().parseFromString(html, 'text/html');
  for (const link of doc.querySelectorAll('link[rel=stylesheet]')) {
    const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = dir + link.getAttribute('href') + '?v=' + now; document.head.appendChild(l);
  }
  const scripts = [...doc.querySelectorAll('script[src]')].map(s => dir + s.getAttribute('src') + '?v=' + now); // never a cached copy
  doc.querySelectorAll('script').forEach(s => s.remove());
  document.body.append(...doc.body.childNodes);

  // a scenario picker, outside the island
  const pick = document.createElement('select');
  pick.style.cssText = 'position:fixed;left:12px;bottom:12px;z-index:9;font:13px system-ui;padding:4px';
  for (const s of ['calm', 'ai', 'reply', 'claude-notice', 'markdown', 'codex', 'usage', 'meeting', 'music', 'busy', 'notes']) pick.add(new Option(s, s, false, s === scenario));
  pick.onchange = () => { const q = new URLSearchParams(location.search); q.set('s', pick.value); location.search = q; };
  document.body.appendChild(pick);

  // scripts added from code run in order only if each waits for the one before
  for (const src of scripts) {
    await new Promise((done, fail) => { const el = document.createElement('script'); el.src = src; el.onload = done; el.onerror = () => fail(src); document.body.appendChild(el); });
  }
  if (scenario === 'claude-notice') window.__emit('notice', { id: 'ai_done', title: 'Claude Code terminou', body: 'Concluído. Quer continuar?' });
})().catch(e => console.error('mock:', e));

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

function setup(t) {
  const dom = new JSDOM(read('src/island.html'), { runScripts: 'outside-only', url: 'http://localhost/' });
  t.after(() => dom.window.close());
  const w = dom.window;
  w.calls = [];
  w.__TAURI__ = {
    core: { invoke: (cmd, args) => {
      w.calls.push({ cmd, args });
      if (cmd === 'decide') return new Promise(resolve => { w.finishDecision = resolve; });
      if (cmd === 'send_reply') return new Promise((resolve, reject) => { w.finishReply = resolve; w.failReply = reject; });
      if (cmd === 'acquire_keyboard' || cmd === 'release_keyboard') return Promise.resolve();
      return new Promise(() => {});
    } },
    event: { listen: async () => {} }
  };
  w.ResizeObserver = class { observe() {} };
  w.setInterval = () => 0;
  w.IlhaMarkdown = { renderInto: (el, text) => { el.textContent = text; } };
  w.run = code => vm.runInContext(code, dom.getInternalVMContext());
  for (const name of ['logic', 'core', 'ai', 'shell', 'keys', 'reply']) w.run(read(`src/island/${name}.js`));
  w.run('render = () => renderSessions(); toast = () => {}; showNotice = () => {};');
  w.fixture = { cfg: { auto_expand: true }, sessions: [], claude: { installed: true }, codex: { installed: true } };
  w.run('S = fixture;');
  return w;
}

const session = (id, extra = {}) => ({ id, project: id, agent: 'codex', state: extra.can_reply ? 'done' : 'running',
  ended_at: extra.can_reply ? 2 : 0, last_message: extra.can_reply ? 'Resposta concluída' : '',
  reply_to: extra.can_reply ? 'answer-' + id : null, started_at: 1, steps: [], files: [], ...extra });
const permission = request_id => ({ request_id, kind: 'tool', tool: 'Rodando npm test', what: 'npm test', always: false });
const decisions = w => w.calls.filter(c => c.cmd === 'decide');

test('all sessions remain reachable and approvals and questions precede recent activity', t => {
  const w = setup(t);
  w.fixture.sessions = [
    ...Array.from({ length: 5 }, (_, i) => session(`busy${i}`)),
    session('question', { state: 'question', question: 'Qual ambiente?' }),
    session('approval', { state: 'question', permission: permission(42) })
  ];
  w.run('renderSessions();');
  const cards = [...w.document.querySelectorAll('.sess')];
  assert.equal(cards.length, 7);
  assert.equal(cards[0].querySelector('.row b').textContent, 'approval');
  assert.equal(cards[1].querySelector('.row b').textContent, 'question');
  assert.equal(cards[1].querySelector('.msg').textContent, 'Qual ambiente?');
  assert.equal(cards[0].querySelector('[data-decide="allow"]').dataset.request, '42');
  assert.equal(cards[0].querySelector('[data-decide="always"]'), null);
  assert.equal(w.fixture.sessions[0].id, 'busy0');
});

test('questions without permissions expand the island, including tucked mode, while respecting the setting', t => {
  const w = setup(t);
  w.fixture.sessions = [session('question', { state: 'question', question: 'Continuar?' })];
  assert.equal(w.run('shouldExpand()'), true);
  assert.equal(w.run('tucked = true; shouldExpand()'), true);
  w.fixture.cfg.auto_expand = false;
  assert.equal(w.run('shouldExpand()'), false);
  w.fixture.cfg.auto_expand = true;
  w.fixture.sessions[0].state = 'running';
  assert.equal(w.run('shouldExpand()'), false);
  w.fixture.sessions[0].state = 'done';
  assert.equal(w.run('shouldExpand()'), false);
});

test('completed or empty Claude questions never hold the island open while real pending input still opens it', t => {
  const w = setup(t);
  w.fixture.sessions = [session('claude', { agent: 'claude', state: 'question', ended_at: 123, question: 'Quer continuar?' })];
  assert.equal(w.run('shouldExpand()'), false);
  w.fixture.sessions[0].ended_at = 0;
  w.fixture.sessions[0].question = '';
  assert.equal(w.run('shouldExpand()'), false);
  w.fixture.sessions[0].question = 'Escolha uma opção';
  assert.equal(w.run('shouldExpand()'), true);
  w.fixture.sessions[0].state = 'done';
  assert.equal(w.run('shouldExpand()'), false);
});

test('Claude completion notices stay below the collapsed island and expire without opening the panel', t => {
  const w = setup(t);
  w.fixture.sessions = [session('claude', { agent: 'claude', state: 'done', ended_at: 123, last_message: 'Quer continuar?' })];
  w.run(read('src/island/notices.js'));
  w.run('sendRect = () => {};');
  const timers = [];
  w.setTimeout = (fn, delay) => { timers.push({ fn, delay }); return timers.length; };
  w.run('showNotice({ id: "ai_done", title: "Claude terminou", body: "Terminou a tarefa." });');
  assert.equal(w.document.querySelectorAll('.notice').length, 1);
  assert.equal(w.run('shouldExpand()'), false);
  assert.equal(w.document.querySelector('#island').classList.contains('expanded'), false);
  timers.find(t => t.delay === 7000).fn();
  timers.find(t => t.delay === 240).fn();
  assert.equal(w.document.querySelectorAll('.notice').length, 0);
});

test('approval buttons send the displayed request id and disable both decisions while submitting', async t => {
  const w = setup(t);
  w.run(read('src/island/boot.js'));
  w.fixture.sessions = [session('approval', { state: 'question', permission: permission(91) })];
  w.run('renderSessions();');
  const allow = w.document.querySelector('[data-decide="allow"]');
  allow.click();
  assert.equal(decisions(w).length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(decisions(w)[0].args)), { sessionId: 'approval', requestId: 91, behavior: 'allow' });
  assert.ok([...w.document.querySelectorAll('[data-decide]')].every(b => b.disabled));
  w.document.querySelector('[data-decide="deny"]').click();
  assert.equal(decisions(w).length, 1);
  w.finishDecision();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(allow.disabled, false);
});

test('the second shortcut press must confirm the same request, not a replacement in the same chat', async t => {
  const w = setup(t);
  w.fixture.sessions = [session('approval', { state: 'question', permission: permission(1) })];
  w.run('onKey("allow");');
  assert.equal(decisions(w).length, 0);
  w.fixture.sessions[0].permission = permission(2);
  w.run('onKey("allow");');
  assert.equal(decisions(w).length, 0);
  w.run('onKey("allow");');
  assert.equal(decisions(w).length, 1);
  assert.equal(decisions(w)[0].args.requestId, 2);
  w.finishDecision();
  await new Promise(resolve => setImmediate(resolve));
});

function writeReply(w, text) {
  const input = w.document.querySelector('#replyText');
  input.value = text; input.dispatchEvent(new w.Event('input', { bubbles: true }));
  return input;
}
const sends = w => w.calls.filter(c => c.cmd === 'send_reply');

test('live snapshots preserve the reply textarea, focus, selection and target even when sessions reorder', async t => {
  const w = setup(t);
  w.fixture.sessions = [session('one', { can_reply: true }), session('two', { can_reply: true })];
  w.run('renderSessions(); openReply("one");');
  await new Promise(resolve => setImmediate(resolve));
  const input = writeReply(w, 'Meu rascunho'); input.focus(); input.setSelectionRange(3, 6);
  w.fixture.sessions.reverse();
  w.run('renderSessions();');
  assert.equal(w.document.querySelector('#replyText'), input);
  assert.equal(w.document.activeElement, input);
  assert.equal(input.value, 'Meu rascunho');
  assert.equal(input.selectionStart, 3); assert.equal(input.selectionEnd, 6);
  assert.equal(w.document.querySelector('#replyTarget').value, 'one');
});

test('drafts stay separate and a vanished target cannot silently send to another conversation', t => {
  const w = setup(t);
  w.fixture.sessions = [session('one', { can_reply: true }), session('two', { can_reply: true })];
  w.run('openReply("one");'); writeReply(w, 'Primeira conversa');
  w.run('openReply("two");'); writeReply(w, 'Segunda conversa');
  w.run('openReply("one");');
  assert.equal(w.document.querySelector('#replyText').value, 'Primeira conversa');
  w.fixture.sessions.shift(); w.run('renderSessions(); sendReply();');
  assert.equal(w.document.querySelector('#aiReply').hidden, true);
  assert.equal(w.document.querySelector('#replyText').value, 'Primeira conversa');
  assert.equal(sends(w).length, 0);
  w.run('openReply("two");');
  assert.equal(w.document.querySelector('#replyText').value, 'Segunda conversa');
});

test('sending closes the composer and consumes exactly one assistant answer until a new answer arrives', async t => {
  const w = setup(t);
  w.fixture.sessions = [session('one', { can_reply: true }), session('two', { can_reply: true })];
  w.run('openReply("one");');
  const text = 'Olá "Ilha"\n$(comando) & <button data-decide="allow">teste</button>';
  writeReply(w, text);
  w.run('sendReply(); sendReply();');
  assert.equal(sends(w).length, 1);
  const args = sends(w)[0].args;
  assert.equal(args.sessionId, 'one'); assert.equal(args.text, text);
  assert.equal(args.replyTo, 'answer-one');
  assert.match(args.messageId, /^[\da-f-]{36}$/);
  assert.equal(w.document.querySelector('#replySend').disabled, true);
  assert.equal(w.document.querySelector('#replyText').disabled, true);
  assert.equal(w.document.querySelector('#replyTarget').disabled, true);
  assert.equal(w.document.querySelector('[data-reply="one"]'), null);
  w.finishReply({ id: args.messageId, session_id: 'one', reply_to: args.replyTo, text, state: 'queued' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(w.document.querySelector('#aiReply').hidden, true);
  assert.equal(w.document.querySelector('#replyText').value, '');
  assert.equal(w.run('shouldExpand()'), false);
  w.run('openReply("one"); sendReply(); renderSessions();');
  assert.equal(w.document.querySelector('#aiReply').hidden, true);
  assert.equal(w.document.querySelector('[data-reply="one"]'), null);
  assert.equal(sends(w).length, 1);
  w.fixture.sessions[0].reply_to = 'new-answer';
  w.fixture.sessions[0].last_message = 'Próxima resposta do Codex';
  w.run('renderSessions(); openReply("one", "answer-one");');
  assert.equal(w.document.querySelector('#aiReply').hidden, true);
  w.run('openReply("one", "new-answer");');
  assert.equal(w.document.querySelector('#aiReply').hidden, false);
  assert.equal(w.document.querySelector('#replyText').value, '');
});

test('definite failures retain an editable draft, while uncertain sends close and cannot be duplicated', async t => {
  const w = setup(t);
  w.fixture.sessions = [session('one', { can_reply: true })];
  w.run('openReply("one");'); writeReply(w, 'Mensagem'); w.run('sendReply();');
  const args = sends(w)[0].args;
  const receipt = { id: args.messageId, session_id: 'one', reply_to: args.replyTo, text: 'Mensagem', state: 'failed', error: 'Não consegui iniciar o Codex.' };
  w.finishReply(receipt);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(w.document.querySelector('#replyText').value, 'Mensagem');
  assert.match(w.document.querySelector('#replyStatus').textContent, /iniciar/);
  assert.equal(w.document.querySelector('#replyText').disabled, false);
  assert.equal(w.document.querySelector('#aiReply').hidden, false);
  w.run('sendReply();');
  const retry = sends(w)[1].args;
  w.finishReply({ ...receipt, id: retry.messageId, state: 'unknown', error: 'Confira a conversa antes de reenviar.' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(w.document.querySelector('#aiReply').hidden, true);
  w.run('openReply("one"); sendReply();');
  assert.equal(sends(w).length, 2);
  assert.equal(w.document.querySelector('#aiReply').hidden, true);
});

test('Ctrl+Enter sends, plain Enter preserves multiline input, and Esc keeps the draft for reopening', async t => {
  const w = setup(t);
  w.fixture.sessions = [session('one', { can_reply: true })];
  w.run('openReply("one");');
  const input = writeReply(w, 'Uma mensagem');
  assert.equal(w.run('armed = false; tucked = true; S.cfg.auto_expand = false; shouldExpand()'), true);
  input.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  input.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, isComposing: true, bubbles: true }));
  assert.equal(sends(w).length, 0);
  input.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(w.document.querySelector('#aiReply').hidden, true);
  assert.equal(w.run('shouldExpand()'), false);
  w.run('openReply("one");');
  assert.equal(input.value, 'Uma mensagem');
  input.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
  assert.equal(sends(w).length, 1);
  const args = sends(w)[0].args;
  w.finishReply({ id: args.messageId, session_id: 'one', reply_to: args.replyTo, text: args.text, state: 'queued' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(input.value, '');
});

test('the composer refuses empty or oversized messages and does not open for pending native questions', t => {
  const w = setup(t);
  w.fixture.sessions = [session('one', { can_reply: false, state: 'question', question: 'Qual ambiente?' })];
  w.run('renderSessions(); openReply("one");');
  assert.equal(w.document.querySelector('[data-reply]'), null);
  assert.equal(w.document.querySelector('#aiReply').hidden, true);
  w.fixture.sessions = [session('one', { can_reply: true })];
  w.run('openReply("one");');
  for (const text of ['  ', 'x'.repeat(8001)]) {
    writeReply(w, text); w.run('sendReply();');
    assert.equal(w.document.querySelector('#replySend').disabled, true);
  }
  assert.equal(sends(w).length, 0);
});

test('backend acceptance closes the old composer and a late receipt cannot close the next answer editor', async t => {
  const w = setup(t);
  w.fixture.sessions = [session('one', { can_reply: true })];
  w.run('openReply("one");'); writeReply(w, 'Uma resposta'); w.run('sendReply();');
  const args = sends(w)[0].args;
  w.fixture.reply_outbox = [{ id: args.messageId, session_id: 'one', reply_to: args.replyTo, state: 'queued' }];
  w.fixture.sessions[0].can_reply = false;
  w.run('renderSessions();');
  assert.equal(w.document.querySelector('#aiReply').hidden, true);
  assert.equal(w.run('shouldExpand()'), false);
  assert.equal(w.document.querySelector('[data-reply]'), null);
  w.fixture.sessions[0].can_reply = true;
  w.fixture.sessions[0].reply_to = 'answer-two';
  w.run('renderSessions(); openReply("one");'); writeReply(w, 'Rascunho da segunda resposta');
  w.fixture.sessions[0].reply_to = null;
  w.fixture.sessions[0].can_reply = false;
  w.fixture.sessions[0].state = 'running';
  w.run('renderSessions();');
  assert.equal(w.document.querySelector('#aiReply').hidden, true);
  assert.equal(w.run('shouldExpand()'), false);
  w.fixture.sessions[0] = session('one', { can_reply: true, reply_to: 'answer-three' });
  w.run('renderSessions(); openReply("one");');
  assert.equal(w.document.querySelector('#replyText').value, '');
  writeReply(w, 'Rascunho da resposta nova');
  w.finishReply({ id: args.messageId, session_id: 'one', reply_to: args.replyTo, text: args.text, state: 'received' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(w.document.querySelector('#aiReply').hidden, false);
  assert.equal(w.document.querySelector('#replyText').value, 'Rascunho da resposta nova');
});

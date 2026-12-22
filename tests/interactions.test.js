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

const session = (id, extra = {}) => ({ id, project: id, agent: 'codex', state: 'running', started_at: 1, steps: [], files: [], ...extra });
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
  assert.equal(w.document.querySelector('#replyText').disabled, true);
  assert.equal(w.document.querySelector('#replyText').value, 'Primeira conversa');
  assert.equal(sends(w).length, 0);
  w.run('openReply("two");');
  assert.equal(w.document.querySelector('#replyText').value, 'Segunda conversa');
});

test('sending binds literal text to its selected chat, prevents duplicates, and preserves edits made in flight', async t => {
  const w = setup(t);
  w.fixture.sessions = [session('one', { can_reply: true }), session('two', { can_reply: true })];
  w.run('openReply("one");');
  const text = 'Olá "Ilha"\n$(comando) & <button data-decide="allow">teste</button>';
  writeReply(w, text);
  w.run('sendReply(); sendReply();');
  assert.equal(sends(w).length, 1);
  const args = sends(w)[0].args;
  assert.equal(args.sessionId, 'one'); assert.equal(args.text, text);
  assert.match(args.messageId, /^[\da-f-]{36}$/);
  assert.equal(w.document.querySelector('#replySend').disabled, true);
  writeReply(w, 'Próxima mensagem');
  w.finishReply({ id: args.messageId, session_id: 'one', text, state: 'queued' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(w.document.querySelector('#replyText').value, 'Próxima mensagem');
  assert.equal(w.document.querySelector('#replyHistory button'), null);
  assert.equal(w.document.querySelector('.reply-sent div').textContent, text);
  assert.match(w.document.querySelector('#replyStatus').textContent, /Na fila/);
});

test('failures retain the draft and a later confirmed receipt clears the uncertainty', async t => {
  const w = setup(t);
  w.fixture.sessions = [session('one', { can_reply: true })];
  w.run('openReply("one");'); writeReply(w, 'Mensagem'); w.run('sendReply();');
  const args = sends(w)[0].args;
  const receipt = { id: args.messageId, session_id: 'one', text: 'Mensagem', state: 'unknown', error: 'Confira a conversa antes de reenviar.' };
  w.finishReply(receipt);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(w.document.querySelector('#replyText').value, 'Mensagem');
  assert.match(w.document.querySelector('#replyStatus').textContent, /Confira/);
  w.fixture.reply_outbox = [{ ...receipt, state: 'received', error: null }];
  w.run('renderReply();');
  assert.equal(w.document.querySelector('#replyStatus').textContent, 'Recebida pela conversa.');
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
  w.finishReply({ id: args.messageId, session_id: 'one', text: args.text, state: 'queued' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(input.value, '');
});

test('the composer refuses empty or oversized messages and keeps native input questions explicit', t => {
  const w = setup(t);
  w.fixture.sessions = [session('one', { can_reply: true, state: 'question', question: 'Qual ambiente?' })];
  w.run('openReply("one");');
  assert.match(w.document.querySelector('#replyHint').textContent, /aguarda uma escolha no Codex/);
  for (const text of ['  ', 'x'.repeat(8001)]) {
    writeReply(w, text); w.run('sendReply();');
    assert.equal(w.document.querySelector('#replySend').disabled, true);
  }
  assert.equal(sends(w).length, 0);
});

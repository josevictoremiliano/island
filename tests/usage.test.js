const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');

function setup(t) {
  const dom = new JSDOM('<div id="island"></div><div id="usage"></div>', { runScripts: 'outside-only' });
  t.after(() => dom.window.close());
  const w = dom.window;
  w.__TAURI__ = { core: { invoke: async () => {} }, event: { listen: async () => {} } };
  const run = source => vm.runInContext(source, dom.getInternalVMContext());
  for (const file of ['core.js', 'ai.js', 'bar.js']) run(fs.readFileSync(path.join(__dirname, '../src/island', file), 'utf8'));
  const usage = { five_hour: { used: 23, resets_at: Date.now() + 3600000 }, seven_day: { used: 4 }, updated_at: Date.now() };
  w.fixture = {
    cfg: { apps: { usage: true }, usage_from_account: false },
    claude: { installed: true }, codex: { installed: true },
    agent_presence: { codex: true, claude: true },
    usage: structuredClone(usage), codex_usage: structuredClone(usage),
    sessions: [{ agent: 'claude', state: 'running' }]
  };
  run('S = window.fixture;');
  return { w, run, box: w.document.querySelector('#usage') };
}

test('usage rows follow open apps, in Codex then Claude order, ignoring retained sessions and limits', t => {
  const { w, run, box } = setup(t);
  run('renderUsage();');
  assert.deepEqual([...box.querySelectorAll('section')].map(el => el.getAttribute('aria-label')), ['Uso do Codex', 'Uso do Claude']);
  assert.match(box.textContent, /Codex 5h 23%/);
  assert.match(box.textContent, /Claude 5h 23%/);
  w.fixture.agent_presence.codex = false;
  run('renderUsage();');
  assert.equal(box.querySelectorAll('section').length, 1);
  assert.doesNotMatch(box.textContent, /Codex/);
  assert.doesNotMatch(run('usageChips()'), /Codex/);
  w.fixture.agent_presence.claude = false;
  run('renderUsage();');
  assert.equal(box.children.length, 0);
  assert.equal(run('usageChips()'), '');
  w.fixture.agent_presence.codex = true;
  run('renderUsage();');
  assert.equal(box.querySelector('section').getAttribute('aria-label'), 'Uso do Codex');
  assert.doesNotMatch(box.textContent, /Claude/);
});

test('an expired short window and a weekly-only limit do not hide an open Codex', t => {
  const { w, run, box } = setup(t);
  w.fixture.codex_usage.five_hour.resets_at = Date.now() - 10000;
  run('renderUsage();');
  assert.match(box.textContent, /Codex 5h 0%/);
  assert.match(box.textContent, /já reiniciou/);
  w.fixture.codex_usage.five_hour = null;
  run('renderUsage();');
  assert.match(box.querySelector('section').textContent, /Semana 4%/);
});

test('missing Claude usage explains opt-in and errors without inventing a percentage', t => {
  const { w, run, box } = setup(t);
  w.fixture.usage = {};
  run('renderUsage();');
  let claude = box.querySelector('[aria-label="Uso do Claude"]');
  assert.match(claude.textContent, /Conexões → Ler o uso pela sua conta Claude/);
  assert.equal(claude.querySelector('.bar'), null);
  assert.equal(w.fixture.cfg.usage_from_account, false);
  w.fixture.cfg.usage_from_account = true;
  w.fixture.usage_error = 'Abra o Claude Code para renovar o login.';
  run('renderUsage();');
  assert.match(box.querySelector('[aria-label="Uso do Claude"]').textContent, /renovar o login/);
  w.fixture.agent_presence.claude = false;
  run('renderUsage();');
  assert.doesNotMatch(box.textContent, /renovar o login/);
});

test('turning off a connection or the usage feature hides its rows', t => {
  const { w, run, box } = setup(t);
  w.fixture.claude.installed = false;
  run('renderUsage();');
  assert.doesNotMatch(box.textContent, /Claude/);
  w.fixture.cfg.apps.usage = false;
  run('renderUsage();');
  assert.equal(box.children.length, 0);
});

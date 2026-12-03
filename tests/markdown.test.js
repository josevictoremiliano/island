const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const createPurifier = require('dompurify');
const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

function setup(t, html = '<div id="answer"></div>') {
  const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'http://localhost/' });
  t.after(() => dom.window.close());
  const w = dom.window;
  w.run = source => vm.runInContext(source, dom.getInternalVMContext());
  w.DOMPurify = createPurifier(w);
  w.run(read('src/vendor/marked.js'));
  w.run(read('src/markdown.js'));
  return w;
}

test('AI answers render Markdown structure and preserve code literally', async t => {
  const w = setup(t), el = w.document.querySelector('#answer');
  await w.IlhaMarkdown.renderInto(el, '# Resultado\n\n**O que mudou:**\n- **Editor** colaborativo\n- Arquivo `use-collab.ts`\n\n```js\nconst html = "<b>texto</b>";\n```\n\n> Observação\n\n| Item | Estado |\n| --- | --- |\n| Teste | pronto |');
  assert.equal(el.querySelector('h3').textContent, 'Resultado');
  assert.equal(el.querySelector('strong').textContent, 'O que mudou:');
  assert.equal(el.querySelectorAll('ul > li').length, 2);
  assert.match(el.querySelector('pre code').textContent, /<b>texto<\/b>/);
  assert.equal(el.querySelector('blockquote').textContent.trim(), 'Observação');
  assert.equal(el.querySelectorAll('table td').length, 2);
});

test('model output cannot create active HTML, links, images or app controls', async t => {
  const w = setup(t), el = w.document.querySelector('#answer');
  await w.IlhaMarkdown.renderInto(el, '<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>\n\n<button data-decide="allow">Autorizar</button>\n\n[executar](javascript:alert%281%29) ![imagem](https://example.com/tracker.png)\n\n- [x] pronto');
  assert.equal(el.querySelector('script, img, button, a, input, [data-decide], [onerror]'), null);
  assert.match(el.textContent, /<script>/);
  assert.match(el.textContent, /executar imagem/);
  assert.match(el.textContent, /☑ pronto/);
});

test('native sanitizer uses the same restrictive formatting allowlist', async t => {
  const w = setup(t), el = w.document.querySelector('#answer');
  let options;
  w.Element.prototype.setHTML = function (html, config) {
    options = config.sanitizer;
    this.replaceChildren(w.DOMPurify.sanitize(html, { ALLOWED_TAGS: [...options.elements, '#text'], ALLOWED_ATTR: options.attributes, RETURN_DOM_FRAGMENT: true }));
  };
  await w.IlhaMarkdown.renderInto(el, '**Pronto**\n\n<script>bad()</script>');
  assert.equal(el.querySelector('strong').textContent, 'Pronto');
  assert.equal(options.attributes.length, 0);
  assert.ok(!options.elements.includes('script') && !options.elements.includes('img'));
});

test('compact AI notices format their body without changing the close control', async t => {
  const w = setup(t, '<div id="island"></div><div id="notices"></div>');
  w.__TAURI__ = { core: { invoke: async () => {} }, event: { listen: async () => {} } };
  w.sendRect = () => {};
  w.run(read('src/island/core.js'));
  w.run(read('src/island/notices.js'));
  w.run('showNotice({id:"ai_done", title:"Codex terminou", body:"**Pronto:** arquivo `main.rs` atualizado."});');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(w.document.querySelector('.nbody strong').textContent, 'Pronto:');
  assert.equal(w.document.querySelector('.nbody code').textContent, 'main.rs');
  assert.equal(w.document.querySelectorAll('.notice button').length, 1);
  assert.equal(w.document.querySelector('.notice button').title, 'Fechar');
});

test('finished questions use the full answer and shell permissions retain literal text', async t => {
  const w = setup(t, '<div id="island"></div><div id="tab-ai"></div>');
  w.__TAURI__ = { core: { invoke: async () => {} }, event: { listen: async () => {} } };
  w.run(read('src/island/core.js'));
  w.run(read('src/island/ai.js'));
  const full = '**Resultado completo**\n\n- Alteração entregue\n\nContinuar?';
  w.fixture = { sessions: [
    { id: 's', state: 'question', question: '**Resumo cort', last_message: full, ended_at: 2, started_at: 1, steps: [], files: [], project: 'e2e' },
    { id: 'p', state: 'question', permission: { kind: 'tool', tool: 'Rodando', what: 'echo **literal**' }, steps: [], files: [], started_at: 1 }
  ] };
  w.run('S = window.fixture; renderSessions();');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(w.document.querySelector('.msg strong').textContent, 'Resultado completo');
  assert.match(w.document.querySelector('.msg').textContent, /Continuar\?/);
  assert.equal(w.document.querySelector('.what').textContent, 'echo **literal**');
  assert.equal(w.document.querySelector('.what strong'), null);
});

test('Codex activation instructions appear when configured and stay available after events arrive', t => {
  const w = setup(t, read('src/settings.html'));
  w.__TAURI__ = { core: { invoke: () => new Promise(() => {}) }, event: { listen: async () => {} } };
  w.run(read('src/settings.js'));
  w.fixture = { claude: { found: true }, codex: { found: true, installed: true, seen: false }, cfg: {} };
  w.run('S = window.fixture; document.querySelector("#page").innerHTML = connectPage();');
  const text = w.document.querySelector('#page').textContent;
  assert.match(text, /Autorize os hooks no Codex/);
  assert.match(text, /Configurações → Hooks/);
  assert.match(text, /\/hooks/);
  assert.match(text, /nova autorização/);
  w.fixture.codex.seen = true;
  w.run('document.querySelector("#page").innerHTML = connectPage();');
  assert.ok(w.document.querySelector('.codex-setup'));
  assert.match(w.document.querySelector('#page').textContent, /recebendo eventos/);
  w.fixture.codex.installed = false;
  w.run('document.querySelector("#page").innerHTML = connectPage();');
  assert.equal(w.document.querySelector('.codex-setup'), null);
});

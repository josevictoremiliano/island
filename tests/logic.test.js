// node --test tests/   (rules the island uses; see src/island/logic.js)
const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../src/island/logic.js');

const MIN = 60000, now = Date.parse('2026-11-30T14:00:00Z');
const act = (kind, extra) => ({ kind, pri: L.PRI[kind] ?? 0, main: kind, side: kind, ...extra });

test('the bar keeps the old order: AI, then a meeting, then music, then rest', () => {
  const ai = act('ai', { pri: L.PRI.running }), ev = act('event'), music = act('music');
  assert.equal(L.pick([music, ev, ai]).main, ai);
  assert.equal(L.pick([music, ev]).main, ev);
  assert.equal(L.pick([music]).main, music);
  assert.equal(L.pick([]).main, null);
  assert.equal(L.pick([act('test'), ai]).main.kind, 'test');
  assert.ok(L.PRI.permission > L.PRI.question && L.PRI.question > L.PRI.running && L.PRI.running > L.PRI.finished && L.PRI.finished > L.PRI.event);
});

test('the next thing goes on the right; the timer beats music there', () => {
  const ev = act('event'), music = act('music'), timer = { kind: 'timer', pri: L.PRI.timer, sidePri: 55, side: 't' };
  assert.equal(L.pick([ev, music]).side, music);
  assert.equal(L.pick([ev, music, timer]).side, timer);
  // the timer has no main view: alone, the island rests with the timer on the right
  const alone = L.pick([timer]);
  assert.equal(alone.main, null);
  assert.equal(alone.side, timer);
  // never the same kind twice
  assert.equal(L.pick([music]).side, null);
});

test('AI priority by state, and finished sessions leave the bar after 15 min', () => {
  assert.equal(L.sessionPri({ permission: {}, state: 'question' }), L.PRI.permission);
  assert.equal(L.sessionPri({ state: 'running' }), L.PRI.running);
  assert.equal(L.sessionPri({ state: 'idle' }), null);
  assert.equal(L.sessionPri(null), null);
  assert.equal(L.sessionStale({ state: 'done', ended_at: now - 16 * MIN }, now), true);
  assert.equal(L.sessionStale({ state: 'done', ended_at: now - 5 * MIN }, now), false);
  assert.equal(L.sessionStale({ state: 'running', ended_at: 0 }, now), false);
});

test('a meeting is in the bar from 15 min before to 10 min after it starts', () => {
  const ev = start => ({ id: 'e', all_day: false, start: now + start * MIN, end: now + (start + 60) * MIN });
  const none = new Set();
  assert.equal(L.eventInBar([ev(20)], none, now), null);
  assert.ok(L.eventInBar([ev(14)], none, now));
  assert.ok(L.eventInBar([ev(-9)], none, now));
  assert.equal(L.eventInBar([ev(-11)], none, now), null);
  assert.equal(L.eventInBar([ev(5)], new Set(['e']), now), null);
  assert.equal(L.eventInBar([{ ...ev(5), all_day: true }], none, now), null);
  // a 5-minute meeting leaves when it ends
  assert.equal(L.eventInBar([{ ...ev(-6), end: now - MIN }], none, now), null);
});

test('notes: tasks tick, count, find and get added', () => {
  const text = 'Hoje\n- [ ] revisar PR\n  - [x] release\nnada';
  assert.equal(L.toggleTask(text, 1), 'Hoje\n- [x] revisar PR\n  - [x] release\nnada');
  assert.equal(L.toggleTask(text, 2), 'Hoje\n- [ ] revisar PR\n  - [ ] release\nnada');
  assert.equal(L.toggleTask(text, 0), text, 'a plain line is not a task');
  assert.deepEqual(L.taskStats(text), { done: 1, total: 2 });
  assert.equal(L.noteTitle(text), 'Hoje');
  assert.equal(L.noteTitle('- [ ] uma tarefa bem comprida demais'), 'uma tarefa bem …');
  assert.equal(L.noteTitle('  \n'), 'Nova nota');
  assert.equal(L.taskText(text, 1), 'revisar PR');
  assert.equal(L.findTask('x\n- [ ] revisar PR', 'revisar PR'), 1);
  assert.equal(L.findTask('- [x] revisar PR', 'revisar PR'), -1, 'a done task is not found again');
  assert.equal(L.addTask('Hoje', 'café'), 'Hoje\n- [ ] café');
  assert.equal(L.addTask('', 'café'), '- [ ] café');
});

test('tabs: saved order, new tabs at the end, moving', () => {
  assert.deepEqual(L.tabOrder(['note', 'ai', 'bogus']), ['note', 'ai', 'music', 'shelf', 'clips', 'timer', 'cal']);
  assert.deepEqual(L.tabOrder(undefined), L.TABS);
  assert.deepEqual(L.moveTab([], 'music', -1).slice(0, 2), ['music', 'ai']);
  assert.deepEqual(L.moveTab([], 'ai', -1), L.TABS, 'the first one cannot go further left');
});

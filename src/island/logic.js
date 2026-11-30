'use strict';
// Rules with no screen in them, so they can be tested with `node --test` (tests/logic.test.js).
// In the island they are the global LOGIC; in Node, module.exports.
const LOGIC = (() => {
  // ---------- the bar ----------
  // Each thing going on is an "activity": { kind, pri, main?, side?, sidePri? }.
  // The highest one with a main view takes the bar; the next one (of another kind) with a compact view
  // goes on the right. With no main activity the island rests (your left · clock · right).
  const PRI = {
    test: 100,
    permission: 95, question: 90, running: 75, finished: 70, // the AI
    event: 60,     // a meeting about to start / just started
    music: 40,
    timer: 20      // only as a side item (its sidePri is higher than music's)
  };
  function pick(list) {
    const acts = list.filter(Boolean);
    const main = acts.filter(a => a.main).sort((a, b) => b.pri - a.pri)[0] || null;
    const side = acts.filter(a => a.side && a !== main && a.kind !== main?.kind)
      .sort((a, b) => (b.sidePri ?? b.pri) - (a.sidePri ?? a.pri))[0] || null;
    return { main, side };
  }
  // the AI's priority from its session (null: nothing to show)
  function sessionPri(s) {
    if (!s) return null;
    if (s.permission) return PRI.permission;
    if (s.state === 'question') return PRI.question;
    if (s.state === 'running') return PRI.running;
    if (s.state === 'done' || s.state === 'error') return PRI.finished;
    return null;
  }
  // a finished session leaves the bar after a while even if you never opened the island (it stays in the AI tab)
  const FINISHED_FOR = 15 * 60000;
  const sessionStale = (s, now) => (s.state === 'done' || s.state === 'error') && s.ended_at > 0 && now - s.ended_at > FINISHED_FOR;

  // ---------- calendar ----------
  // in the bar from 15 min before until 10 min after it starts (not the whole meeting), unless taken off it
  const EV_BEFORE = 15 * 60000, EV_AFTER = 10 * 60000;
  const eventInBar = (events, hidden, now) =>
    (events || []).find(e => !e.all_day && !hidden.has(e.id) && e.start - now <= EV_BEFORE && now < Math.min(e.end, e.start + EV_AFTER)) || null;

  // ---------- notes ----------
  const TASK = /^(\s*)[-*] \[( |x|X)\] ?(.*)$/;
  const toggleTask = (text, i) => text.split('\n').map((l, k) => k === i && TASK.test(l) ? l.replace(/\[( |x|X)\]/, m => m === '[ ]' ? '[x]' : '[ ]') : l).join('\n');
  function taskStats(text) {
    const tasks = text.split('\n').filter(l => TASK.test(l));
    return { done: tasks.filter(l => !/\[ \]/.test(l)).length, total: tasks.length };
  }
  function noteTitle(text) {
    const line = (text.split('\n').find(l => l.trim()) || '').replace(TASK, '$3').replace(/^#+\s*/, '').trim();
    return line ? (line.length > 16 ? line.slice(0, 15) + '…' : line) : 'Nova nota';
  }
  // the text of task line i (for the focus timer), or ''
  const taskText = (text, i) => { const m = (text.split('\n')[i] || '').match(TASK); return m ? m[3].trim() : ''; };
  // the line index of the first undone task whose text is `t` (lines move while you edit)
  const findTask = (text, t) => text.split('\n').findIndex(l => { const m = l.match(TASK); return m && m[2] === ' ' && m[3].trim() === t; });
  const addTask = (text, t) => text + (text && !text.endsWith('\n') ? '\n' : '') + '- [ ] ' + t;

  // ---------- tabs ----------
  const TABS = ['ai', 'music', 'shelf', 'clips', 'timer', 'cal', 'note'];
  // your saved order, with tabs it does not know yet at the end
  const tabOrder = saved => [...(saved || []).filter(t => TABS.includes(t)), ...TABS.filter(t => !(saved || []).includes(t))];
  const moveTab = (order, tab, dir) => {
    const o = tabOrder(order), i = o.indexOf(tab), j = i + dir;
    if (i < 0 || j < 0 || j >= o.length) return o;
    [o[i], o[j]] = [o[j], o[i]];
    return o;
  };

  return { PRI, pick, sessionPri, sessionStale, FINISHED_FOR, EV_BEFORE, EV_AFTER, eventInBar, TASK, toggleTask, taskStats, noteTitle, taskText, findTask, addTask, TABS, tabOrder, moveTab };
})();
if (typeof module !== 'undefined') module.exports = LOGIC;

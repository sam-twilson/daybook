// "Ask Daybook": questions about your schedule, and changes you confirm before they happen.
import {
  state, api, esc, toast, openModal, addItems, updateItem, deleteItem, getItem, blankItem, pad, todayYmd,
  fmtDateShort, fmtTime, money, asChange, undoChange,
} from './core.js';

const EXAMPLES = [
  "What's due this week?",
  'What should I work on tonight?',
  'When is my next exam?',
  "I'm sick today, push my work sessions to tomorrow",
  "What's overdue?",
];

let log = [];       // { role: 'user'|'assistant', text, actions?, applied? }
let busy = false;

export function openAsk() {
  if (!state.settings.ai_ready) {
    toast(state.settings.is_local ? 'Ask Daybook needs AI: add an API key in Settings → AI.' : 'Ask Daybook needs AI: add an API key on your computer.', 'error', 6000);
    return;
  }
  const { el, close } = openModal(`
    <div class="modal-head">
      <h2>💬 Ask Daybook</h2>
      <div class="row tight">
        <button class="btn btn-ghost btn-sm" data-a="new" title="Start a new conversation">New chat</button>
        <button class="icon-btn" data-a="close" aria-label="Close">✕</button>
      </div>
    </div>
    <div class="ask-log"></div>
    <form class="ask-form">
      <textarea name="q" rows="2" placeholder="Ask about your schedule, or tell it what to change…"></textarea>
      <button class="btn btn-primary" type="submit">Send</button>
    </form>
    <p class="muted tiny ask-foot">Changes are only made after you confirm them. Model: ${esc(modelLabel())}</p>`, { wide: true });

  const draw = () => {
    const box = el.querySelector('.ask-log');
    box.innerHTML = (log.length ? log.map(msgHtml).join('') : `
      <p class="muted">Ask anything about your schedule, or ask it to move things around. Try:</p>
      <div class="ask-chips">${EXAMPLES.map((x) => `<button class="chip ask-chip" data-q="${esc(x)}">${esc(x)}</button>`).join('')}</div>`)
      + (busy ? '<div class="ask-msg ask-bot"><span class="spinner"></span> Thinking…</div>' : '');
    box.scrollTop = box.scrollHeight;
    el.querySelector('.ask-form button').disabled = busy;
  };

  const send = async (q) => {
    q = q.trim();
    if (!q || busy) return;
    const history = log.map(({ role, text }) => ({ role, text }));
    log.push({ role: 'user', text: q });
    busy = true; draw();
    try {
      const now = new Date();
      const res = await api('/api/ask', {
        method: 'POST',
        body: { question: q, history, now: `${todayYmd()}T${pad(now.getHours())}:${pad(now.getMinutes())}` },
      });
      log.push({ role: 'assistant', text: res.reply, actions: res.actions.map((a) => ({ ...a, _on: true })), cost: res.usage?.est_cost_usd });
    } catch (err) {
      log.push({ role: 'assistant', text: `⚠️ ${err.message}`, error: true });
    }
    busy = false; draw();
  };

  el.addEventListener('submit', (e) => {
    e.preventDefault();
    const ta = el.querySelector('textarea');
    send(ta.value); ta.value = '';
  });
  el.querySelector('textarea').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); el.querySelector('.ask-form').requestSubmit(); }
  });
  el.addEventListener('change', (e) => {
    const cb = e.target.closest('[data-act]');
    if (!cb) return;
    const [m, i] = cb.dataset.act.split(':').map(Number);
    log[m].actions[i]._on = cb.checked;
    draw();
  });
  el.addEventListener('click', async (e) => {
    const chip = e.target.closest('[data-q]');
    if (chip) return send(chip.dataset.q);
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (a === 'close') close();
    if (a === 'new') { log = []; draw(); }
    if (a === 'undo') {
      const m = log[+e.target.closest('[data-m]').dataset.m];
      try {
        await undoChange(m.group);
        m.applied += ' · undone';
        m.undone = true;
        toast('Undone ✓', 'success');
      } catch (err) { toast(err.message, 'error'); }
      draw();
      return;
    }
    if (a === 'apply' || a === 'skip') {
      const m = log[+e.target.closest('[data-m]').dataset.m];
      if (a === 'skip') { m.applied = 'skipped'; draw(); return; }
      const chosen = m.actions.filter((x) => x._on);
      e.target.disabled = true;
      let ok = 0;
      const failed = [];
      await asChange('ask', async (group) => {
        m.group = group;
        for (const act of chosen) {
          try { await apply(act); ok++; } catch (err) { failed.push(`${act.label}: ${err.message}`); }
        }
      });
      m.applied = `✓ Made ${ok} change${ok === 1 ? '' : 's'}` + (failed.length ? ` · ${failed.length} failed` : '');
      if (failed.length) toast(failed.join('\n'), 'error', 8000); else toast(m.applied, 'success');
      draw();
    }
  });
  draw();
}

function modelLabel() {
  const m = state.settings.model_ask || state.settings.model;
  return { 'claude-opus-5-5': 'Opus 5.5', 'claude-sonnet-5-5': 'Sonnet 5.5', 'claude-haiku-5-5': 'Haiku 5.5' }[m] || m;
}

function msgHtml(m, mi) {
  if (m.role === 'user') return `<div class="ask-msg ask-me">${esc(m.text)}</div>`;
  const acts = m.actions || [];
  return `<div class="ask-msg ask-bot ${m.error ? 'error-text' : ''}">${esc(m.text).replace(/\n/g, '<br>')}
    ${acts.length ? `
      <div class="ask-actions" data-m="${mi}">
        <b class="small">Proposed changes</b>
        ${acts.map((x, i) => `<label class="check"><input type="checkbox" data-act="${mi}:${i}" ${x._on ? 'checked' : ''} ${m.applied ? 'disabled' : ''}> ${esc(x.label || describe(x))}</label>`).join('')}
        ${m.applied ? `<p class="small">${esc(m.applied)} ${m.group && !m.undone && !m.applied.startsWith('skipped') ? '<button class="linkish" data-a="undo">Undo</button>' : ''}</p>` : `
        <div class="btn-row">
          <button class="btn btn-primary btn-sm" data-a="apply" ${acts.some((x) => x._on) ? '' : 'disabled'}>Make ${acts.filter((x) => x._on).length} change${acts.filter((x) => x._on).length === 1 ? '' : 's'}</button>
          <button class="btn btn-ghost btn-sm" data-a="skip">No thanks</button>
        </div>`}
      </div>` : ''}
    ${m.cost != null ? `<div class="muted tiny">${money(m.cost)}</div>` : ''}
  </div>`;
}

function describe(a) {
  const it = getItem(a.item_id);
  const name = it ? `“${it.title}”` : `“${a.title}”`;
  const when = [a.date && fmtDateShort(a.date), a.start_time && a.start_time !== 'none' && fmtTime(a.start_time)].filter(Boolean).join(' ');
  return { add: `Add ${name} ${when}`, update: `Change ${name} ${when}`, delete: `Delete ${name}`, complete: `Mark ${name} done`,
    uncomplete: `Mark ${name} not done`, move_session: `Move a work session for ${name} to ${when}`,
    add_session: `Add work session “${a.title}” ${when}`, complete_session: `Mark a work session for ${name} done`,
    delete_session: `Remove a work session from ${name}` }[a.op] || a.op;
}

const clearable = (v) => (v === 'none' ? '' : v);

async function apply(a) {
  if (a.op === 'add') {
    const x = blankItem({
      title: a.title || 'Untitled', type: a.type || 'event', date: a.date || todayYmd(),
      start_time: clearable(a.start_time) || '', end_time: clearable(a.end_time) || '',
      location: a.location || '', description: a.note || '', source: 'ask',
    });
    x.all_day = !x.start_time;
    await addItems([x]);
    return;
  }
  const it = getItem(a.item_id);
  if (!it) throw new Error('That item no longer exists.');
  if (a.op === 'delete') { await deleteItem(it.id); return; }
  const x = structuredClone(it);
  if (a.op === 'complete' || a.op === 'uncomplete') x.done = a.op === 'complete';
  if (a.op === 'update') {
    if (a.title) x.title = a.title;
    if (a.type) x.type = a.type;
    if (a.date) x.date = a.date;
    if (a.start_time) { x.start_time = clearable(a.start_time); x.all_day = !x.start_time; if (!x.start_time) x.end_time = ''; }
    if (a.end_time) x.end_time = clearable(a.end_time);
    if (a.location) x.location = a.location;
    if (a.note) x.description = [x.description, a.note].filter(Boolean).join('\n\n');
  }
  if (a.op.endsWith('_session')) {
    x.subtasks = x.subtasks || [];
    if (a.op === 'add_session') {
      x.subtasks.push({ title: a.title || 'Work session', date: a.date || todayYmd(), time: clearable(a.start_time) || '',
        minutes: a.minutes || 60, details: a.note || '', done: false });
    } else {
      const s = x.subtasks.find((y) => y.id === a.session_id);
      if (!s) throw new Error('That work session no longer exists.');
      if (a.op === 'delete_session') x.subtasks = x.subtasks.filter((y) => y !== s);
      if (a.op === 'complete_session') s.done = true;
      if (a.op === 'move_session') {
        if (a.date) s.date = a.date;
        if (a.start_time) s.time = clearable(a.start_time);
        if (a.minutes) s.minutes = a.minutes;
      }
    }
  }
  await updateItem(x);
}

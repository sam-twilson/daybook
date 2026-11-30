// "Tracker" tab: everything you need to get done, grouped by urgency.
import {
  state, esc, todayYmd, addDays, diffDays, relDay, fmtDateShort, fmtTime, TYPES, DAY_SHORT, getItem, isRepeating,
  OVERDUE_TYPES, isPast, PLANNABLE,
} from './core.js';
import { openEditor, toggleDone } from './editor.js';
import { openPlanner } from './plan.js';

let filterType = localStorage.getItem('daybook.trackType') || 'tasks';
let query = '';
let showDone = false;
let root = null;

const FILTERS = [
  ['tasks', 'Tests, assignments & projects'],
  ['all', 'Everything'],
  ...Object.entries(TYPES).map(([k, t]) => [k, `${t.icon} ${t.plural}`]),
];

export function initTracker(el) {
  root = el;
  root.addEventListener('click', onClick);
  root.addEventListener('change', (e) => {
    if (e.target.dataset.done) {
      const it = getItem(e.target.dataset.done);
      if (it) toggleDone(it);
    }
    if (e.target.name === 'ftype') {
      filterType = e.target.value;
      localStorage.setItem('daybook.trackType', filterType);
      renderTracker();
    }
    if (e.target.name === 'showdone') { showDone = e.target.checked; renderTracker(); }
  });
  root.addEventListener('input', (e) => {
    if (e.target.name === 'q') {
      query = e.target.value.toLowerCase();
      const pos = e.target.selectionStart;
      renderTracker();
      const q = root.querySelector('input[name="q"]');
      q.focus(); q.setSelectionRange(pos, pos);
    }
  });
}

function matches(it) {
  if (filterType === 'tasks' && !['test', 'assignment', 'project'].includes(it.type)) return false;
  if (!['tasks', 'all'].includes(filterType) && it.type !== filterType) return false;
  if (query) {
    const hay = `${it.title} ${it.category} ${it.location} ${it.description}`.toLowerCase();
    if (!hay.includes(query)) return false;
  }
  return true;
}

export function renderTracker() {
  if (!root || root.hidden) return;
  const today = todayYmd();
  const weekEnd = addDays(today, 7);
  const all = state.items.filter(matches);
  const once = all.filter((it) => !isRepeating(it));
  const finished = (it) => it.done || (isPast(it, today) && !OVERDUE_TYPES.includes(it.type));
  const open = once.filter((it) => !finished(it));
  const groups = [
    ['Overdue', open.filter((it) => (it.end_date || it.date) < today), 'warn'],
    ['Today', open.filter((it) => it.date <= today && (it.end_date || it.date) >= today)],
    ['This week', open.filter((it) => it.date > today && it.date <= weekEnd)],
    ['Later', open.filter((it) => it.date > weekEnd)],
  ];
  const done = once.filter(finished).sort((a, b) => (a.date < b.date ? 1 : -1));
  const repeating = all.filter(isRepeating);
  const total = once.length;
  const pct = total ? Math.round((done.length / total) * 100) : 0;

  root.innerHTML = `
    <div class="page-head">
      <div>
        <h1>Tracker</h1>
        <p class="muted">${open.length} open · ${done.length} done${total ? ` · ${pct}% complete` : ''}</p>
      </div>
      <button class="btn btn-primary btn-sm" data-a="new">+ New</button>
    </div>
    <div class="filters">
      <select name="ftype" aria-label="Filter by type">
        ${FILTERS.map(([v, l]) => `<option value="${v}" ${filterType === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}
      </select>
      <input name="q" type="search" placeholder="Search…" value="${esc(query)}">
      <label class="check"><input type="checkbox" name="showdone" ${showDone ? 'checked' : ''}> Show completed</label>
    </div>
    ${groups.map(([name, list, cls]) => list.length ? `
      <div class="card track-group ${cls ? 'card-' + cls : ''}">
        <div class="card-head"><h2>${name}</h2><span class="muted small">${list.length}</span></div>
        ${sorted(list).map((it) => row(it)).join('')}
      </div>` : '').join('')}
    ${!open.length ? `<div class="card empty">${total ? 'All caught up. 🎉' : 'Nothing to track yet. <a href="#add">Add your first item</a> — try pasting a syllabus or an email.'}</div>` : ''}
    ${showDone && done.length ? `
      <div class="card track-group">
        <div class="card-head"><h2>Completed &amp; past</h2><span class="muted small">${done.length}</span></div>
        ${done.map((it) => row(it)).join('')}
      </div>` : ''}
    ${repeating.length ? `
      <div class="card track-group">
        <div class="card-head"><h2>Repeating</h2><span class="muted small">classes, routines & recurring events</span></div>
        ${repeating.map((it) => `
          <div class="track-row clickable" data-open="${it.id}">
            <span class="dot" style="--c:${TYPES[it.type]?.color}"></span>
            <div class="track-main"><div class="task-title">${esc(it.title)}</div>
              <div class="muted small">${esc(repeatText(it))}${it.start_time ? ' · ' + fmtTime(it.start_time) + (it.end_time ? '–' + fmtTime(it.end_time) : '') : ''}${it.location ? ' · ' + esc(it.location) : ''}</div></div>
          </div>`).join('')}
      </div>` : ''}`;
}

function sorted(list) {
  const pr = { high: 0, medium: 1, low: 2 };
  return [...list].sort((a, b) => (a.date === b.date ? pr[a.priority] - pr[b.priority] : a.date < b.date ? -1 : 1));
}

function repeatText(it) {
  if (it.repeat === 'daily') return 'Every day';
  if (it.repeat === 'monthly') return 'Monthly';
  const days = (it.repeat_days || []).map((d) => DAY_SHORT[d]).join(', ');
  return `Weekly${days ? ' on ' + days : ''}${it.repeat_until ? ' until ' + fmtDateShort(it.repeat_until) : ''}`;
}

function row(it) {
  const t = TYPES[it.type] || TYPES.other;
  const days = diffDays(todayYmd(), it.date);
  const subs = it.subtasks || [];
  const sd = subs.filter((s) => s.done).length;
  const pct = subs.length ? Math.round((sd / subs.length) * 100) : null;
  const nextStep = subs.find((s) => !s.done);
  return `
    <div class="track-row ${it.done ? 'is-done' : ''}">
      <input type="checkbox" class="big-check" data-done="${it.id}" ${it.done ? 'checked' : ''} aria-label="Mark done">
      <div class="track-main clickable" data-open="${it.id}">
        <div class="task-title">
          <span class="dot" style="--c:${t.color}"></span>${esc(it.title)}
          ${it.priority === 'high' && !it.done ? '<span class="pri">High</span>' : ''}
        </div>
        <div class="muted small">${it.source === 'canvas' ? '🎓 ' : ''}${t.label}${it.category ? ' · ' + esc(it.category) : ''} · ${esc(fmtDateShort(it.date))}${it.start_time ? ' · ' + fmtTime(it.start_time) : ''}
          ${nextStep && !it.done ? ` · next: ${esc(nextStep.title)}` : ''}</div>
        ${pct !== null ? `<div class="bar"><span style="width:${pct}%"></span></div>` : ''}
      </div>
      ${!it.done && PLANNABLE.includes(it.type) ? `<button class="btn btn-ghost btn-sm plan-btn" data-plan="${it.id}">✨ ${subs.length ? 'Re-plan' : 'Plan'}</button>` : ''}
      <span class="countdown ${!it.done && days <= 1 && days >= 0 ? 'urgent' : ''}">${it.done ? '✓' : days < 0 ? (OVERDUE_TYPES.includes(it.type) ? `${-days}d late` : 'past') : days === 0 ? 'today' : esc(relDay(it.date))}</span>
    </div>`;
}

function onClick(e) {
  const plan = e.target.closest('[data-plan]');
  if (plan) { openPlanner(plan.dataset.plan); return; }
  const open = e.target.closest('[data-open]');
  if (open) {
    const it = getItem(open.dataset.open);
    if (it) openEditor(it);
    return;
  }
  if (e.target.closest('[data-a="new"]')) {
    openEditor(null, { defaults: { type: filterType in TYPES ? filterType : 'assignment' } });
  }
}

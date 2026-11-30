// "Calendar" tab: month and week views.
import {
  state, esc, linkify, ymd, parseYmd, todayYmd, addDays, itemsOn, fmtTime, fmtDateLong, timeLabel, typeBadge,
  TYPES, MONTHS, DAY_SHORT, toMin, getItem, bringList, plusMinutes,
} from './core.js';
import { cachedWeather, dailyFor, wxInfo } from './weather.js';
import { openEditor } from './editor.js';

let view = localStorage.getItem('daybook.calView') || 'month';
let cursor = todayYmd();     // any date inside the visible month/week
let selected = todayYmd();
let root = null;

export function initCalendar(el) {
  root = el;
  root.addEventListener('click', onClick);
  root.addEventListener('dblclick', (e) => {
    const cell = e.target.closest('[data-day]');
    if (cell && !e.target.closest('[data-open]')) openEditor(null, { defaults: { date: cell.dataset.day } });
  });
}

const weekStart = (s) => {
  const startDow = state.settings.week_starts_monday ? 1 : 0;
  const d = parseYmd(s);
  const back = (d.getDay() - startDow + 7) % 7;
  return addDays(s, -back);
};

export function renderCalendar() {
  if (!root || root.hidden) return;
  const d = parseYmd(cursor);
  const title = view === 'month'
    ? `${MONTHS[d.getMonth()]} ${d.getFullYear()}`
    : weekTitle(weekStart(cursor));

  root.innerHTML = `
    <div class="page-head cal-head">
      <div class="cal-title">
        <h1>${esc(title)}</h1>
      </div>
      <div class="cal-controls">
        <div class="seg">
          <button data-move="-1" aria-label="Previous">‹</button>
          <button data-move="0">Today</button>
          <button data-move="1" aria-label="Next">›</button>
        </div>
        <div class="seg">
          <button data-view="month" class="${view === 'month' ? 'on' : ''}">Month</button>
          <button data-view="week" class="${view === 'week' ? 'on' : ''}">Week</button>
        </div>
        <button class="btn btn-primary btn-sm" data-a="new">+ New</button>
      </div>
    </div>
    <div class="cal-layout ${view}">
      <div class="cal-main">${view === 'month' ? monthGrid() : weekGrid()}</div>
      <aside class="card day-panel">${dayPanel()}</aside>
    </div>
    <div class="legend">${Object.values(TYPES).map((t) => `<span><i style="--c:${t.color}"></i>${t.label}</span>`).join('')}</div>`;

  if (view === 'week') {
    const body = root.querySelector('.wk-scroll');
    const first = root.querySelector('.wk-event');
    if (body) body.scrollTop = first ? Math.max(0, first.offsetTop - 40) : 8 * HOUR_PX - 20;
  }
}

function weekTitle(start) {
  const end = addDays(start, 6);
  const a = parseYmd(start), b = parseYmd(end);
  if (a.getMonth() === b.getMonth()) return `${MONTHS[a.getMonth()]} ${a.getDate()} – ${b.getDate()}, ${b.getFullYear()}`;
  return `${MONTHS[a.getMonth()].slice(0, 3)} ${a.getDate()} – ${MONTHS[b.getMonth()].slice(0, 3)} ${b.getDate()}, ${b.getFullYear()}`;
}

function dayHeaders() {
  const startDow = state.settings.week_starts_monday ? 1 : 0;
  return Array.from({ length: 7 }, (_, i) => DAY_SHORT[(i + startDow) % 7]);
}

function wxBadge(day) {
  const wx = cachedWeather();
  const d = wx && dailyFor(wx, day);
  if (!d) return '';
  return `<span class="cell-wx" title="${esc(wxInfo(d.code).label)}, ${d.hi}°/${d.lo}°, ${d.pop}% rain">${wxInfo(d.code).icon}<small>${d.hi}°</small></span>`;
}

function monthGrid() {
  const d = parseYmd(cursor);
  const first = ymd(new Date(d.getFullYear(), d.getMonth(), 1));
  const start = weekStart(first);
  const today = todayYmd();
  const month = d.getMonth();
  let cells = '';
  for (let i = 0; i < 42; i++) {
    const day = addDays(start, i);
    const pd = parseYmd(day);
    if (i === 35 && pd.getMonth() !== month) break; // drop an empty 6th row
    const items = itemsOn(day);
    const shown = items.slice(0, 3);
    cells += `
      <div class="m-cell ${pd.getMonth() !== month ? 'other' : ''} ${day === today ? 'today' : ''} ${day === selected ? 'sel' : ''}" data-day="${day}">
        <div class="m-cell-head"><span class="m-num">${pd.getDate()}</span>${wxBadge(day)}</div>
        ${shown.map((it) => `
          <button class="chip-ev ${it.done ? 'done' : ''}" style="--c:${TYPES[it.type]?.color}" data-open="${it.id}" title="${esc(it.title)}">
            ${it.all_day ? '' : `<b>${fmtTime(it.start_time).replace(/ (AM|PM)/, (m) => m.trim()[0].toLowerCase())}</b> `}${esc(it.title)}
          </button>`).join('')}
        ${items.length > 3 ? `<div class="more">+${items.length - 3} more</div>` : ''}
      </div>`;
  }
  return `<div class="month">
    <div class="m-head">${dayHeaders().map((n) => `<div>${n}</div>`).join('')}</div>
    <div class="m-grid">${cells}</div>
  </div>`;
}

const HOUR_PX = 48;

function lanes(events) {
  // assign side-by-side columns to overlapping timed events
  const sorted = [...events].sort((a, b) => a.s - b.s || b.e - a.e);
  const groups = [];
  let cur = [], curEnd = -1;
  for (const ev of sorted) {
    if (ev.s >= curEnd && cur.length) { groups.push(cur); cur = []; }
    cur.push(ev);
    curEnd = Math.max(curEnd, ev.e);
  }
  if (cur.length) groups.push(cur);
  for (const g of groups) {
    const colEnds = [];
    for (const ev of g) {
      let c = colEnds.findIndex((end) => end <= ev.s);
      if (c < 0) { c = colEnds.length; colEnds.push(0); }
      colEnds[c] = ev.e;
      ev.col = c;
    }
    g.forEach((ev) => { ev.cols = colEnds.length; });
  }
  return sorted;
}

function weekGrid() {
  const start = weekStart(cursor);
  const today = todayYmd();
  const days = Array.from({ length: 7 }, (_, i) => addDays(start, i));
  const heads = days.map((day) => {
    const pd = parseYmd(day);
    return `<div class="wk-dayhead ${day === today ? 'today' : ''} ${day === selected ? 'sel' : ''}" data-day="${day}">
      <span>${DAY_SHORT[pd.getDay()]}</span><b>${pd.getDate()}</b>${wxBadge(day)}</div>`;
  }).join('');
  const allDay = days.map((day) => `<div class="wk-allday-cell" data-day="${day}">${
    itemsOn(day).filter((it) => it.all_day).map((it) => `
      <button class="chip-ev ${it.done ? 'done' : ''}" style="--c:${TYPES[it.type]?.color}" data-open="${it.id}">${esc(it.title)}</button>`).join('')}</div>`).join('');
  const hours = Array.from({ length: 24 }, (_, h) => `<div class="wk-hour"><span>${h === 0 ? '' : fmtTime(`${h}:00`)}</span></div>`).join('');
  const cols = days.map((day) => {
    const sessions = [];
    for (const parent of state.items) {
      if (parent.done) continue;
      for (const st of parent.subtasks || []) {
        if (st.date === day && st.time && !st.done) {
          sessions.push({
            id: parent.id, type: parent.type, title: `📖 ${st.title}`, start_time: st.time,
            end_time: plusMinutes(st.time, st.minutes || 60), location: `for ${parent.title}`, step: true,
          });
        }
      }
    }
    const evs = lanes([...itemsOn(day).filter((it) => !it.all_day), ...sessions].map((it) => {
      const s = toMin(it.start_time);
      let e = toMin(it.end_time);
      if (e === null || e <= s) e = Math.min(s + 60, 24 * 60);
      return { it, s, e: Math.max(e, s + 25) };
    }));
    const nowLine = day === today ? `<div class="now-line" style="top:${(new Date().getHours() * 60 + new Date().getMinutes()) / 60 * HOUR_PX}px"></div>` : '';
    return `<div class="wk-col ${day === today ? 'today' : ''}" data-day="${day}">
      ${nowLine}
      ${evs.map(({ it, s, e, col, cols }) => `
        <button class="wk-event ${it.done ? 'done' : ''} ${it.step ? 'step' : ''}" data-open="${it.id}"
          style="--c:${TYPES[it.type]?.color};top:${s / 60 * HOUR_PX}px;height:${(e - s) / 60 * HOUR_PX - 2}px;left:calc(${(col / cols) * 100}% + 2px);width:calc(${100 / cols}% - 4px)">
          <b>${esc(it.title)}</b><span>${esc(timeLabel(it))}</span>${it.location ? `<span>${esc(it.location)}</span>` : ''}
        </button>`).join('')}
    </div>`;
  }).join('');
  return `<div class="week">
    <div class="wk-head"><div class="wk-gutter"></div>${heads}</div>
    <div class="wk-allday"><div class="wk-gutter small muted">all-day</div>${allDay}</div>
    <div class="wk-scroll"><div class="wk-body" style="height:${24 * HOUR_PX}px">
      <div class="wk-hours">${hours}</div>${cols}
    </div></div>
  </div>`;
}

function dayPanel() {
  const items = itemsOn(selected);
  return `
    <div class="card-head">
      <h2>${esc(fmtDateLong(selected))}</h2>
      <button class="btn btn-sm" data-a="new-day">+ Add</button>
    </div>
    ${items.length ? items.map((it) => {
      const bring = bringList(it);
      return `
      <div class="dp-item" style="--c:${TYPES[it.type]?.color}">
        <button class="linkish dp-title ${it.done ? 'strike' : ''}" data-open="${it.id}">${esc(it.title)}</button>
        <div class="muted small">${esc(timeLabel(it))}${it.location ? ` · 📍 ${linkify(esc(it.location))}` : ''}</div>
        <div class="tl-meta">${typeBadge(it.type)}${it.category ? `<span class="meta">${esc(it.category)}</span>` : ''}</div>
        ${bring.length ? `<div class="bring">${bring.map((b) => `<span class="chip">${linkify(esc(b))}</span>`).join('')}</div>` : ''}
      </div>`;
    }).join('') : '<div class="empty small">Nothing on this day.<br>Double-click a day to add something.</div>'}`;
}

function onClick(e) {
  const open = e.target.closest('[data-open]');
  if (open) {
    const it = getItem(open.dataset.open);
    if (it) openEditor(it);
    return;
  }
  const mv = e.target.closest('[data-move]');
  if (mv) {
    const n = +mv.dataset.move;
    if (n === 0) { cursor = todayYmd(); selected = cursor; }
    else if (view === 'month') {
      const d = parseYmd(cursor);
      cursor = ymd(new Date(d.getFullYear(), d.getMonth() + n, 1));
    } else cursor = addDays(cursor, 7 * n);
    renderCalendar();
    return;
  }
  const v = e.target.closest('[data-view]');
  if (v) {
    view = v.dataset.view;
    localStorage.setItem('daybook.calView', view);
    cursor = selected;
    renderCalendar();
    return;
  }
  const a = e.target.closest('[data-a]')?.dataset.a;
  if (a === 'new') return openEditor(null, { defaults: { date: selected } });
  if (a === 'new-day') return openEditor(null, { defaults: { date: selected } });
  const cell = e.target.closest('[data-day]');
  if (cell) {
    selected = cell.dataset.day;
    renderCalendar();
  }
}

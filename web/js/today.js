// "Today" tab: the daily digest.
import {
  state, api, esc, linkify, todayYmd, addDays, diffDays, fmtDateLong, fmtTime, relDay, nowHHMM, toMin, fmtDuration,
  itemsOn, openTasksBetween, overdueTasks, prepTasksFor, bringList, timeLabel, typeBadge, isRepeating,
  DEFAULT_BRING, TYPES, getItem, toast, money, TRACKABLE, saveSettings, relDayLower, PLANNABLE, plusMinutes,
} from './core.js';
import { openPlanner } from './plan.js';
import { getWeather, cachedWeather, wxInfo, dailyFor, hourlyFor, weatherTips, weatherForAI, currentPosition } from './weather.js';
import { openEditor, toggleDone, toggleSubtask } from './editor.js';

let viewDay = null;           // the day being shown (YYYY-MM-DD)
let digest = null;            // { data, stale, generated_at } for viewDay
let digestDay = null;
let digestLoading = false;
let digestError = '';
let weather = null;
let weatherError = '';
let root = null;
let week = null;          // { exists, data, range, generated_at }
let weekLoading = false;
let weekError = '';
let weekFetchedFor = '';

export function initToday(el) {
  root = el;
  root.addEventListener('click', onClick);
  root.addEventListener('change', onChangeEvt);
}

export async function renderToday() {
  if (!viewDay) viewDay = todayYmd();
  weather = weather || cachedWeather();
  draw();
  loadWeek();
  // refresh weather in the background
  if (state.settings.location) {
    getWeather().then((w) => { weather = w; weatherError = ''; draw(); loadDigest(); })
      .catch(() => { weatherError = 'Weather is unavailable right now.'; draw(); loadDigest(); });
  } else {
    loadDigest();
  }
}

// ------------------------------------------------------------------ data for the day

function dayData(day) {
  const today = todayYmd();
  const items = itemsOn(day);
  const prep = prepTasksFor(day).filter((p) => day === today || !p.late);
  const dueSoon = openTasksBetween(addDays(day, 1), addDays(day, 7));
  const overdue = day === today ? overdueTasks(today) : [];
  const tomorrowSessions = prepTasksFor(addDays(day, 1)).filter((p) => p.sub.date === addDays(day, 1));
  return { items, prep, dueSoon, overdue, tomorrow: itemsOn(addDays(day, 1)), tomorrowSessions };
}

function scheduleForAI(d) {
  const brief = (it) => ({
    id: it.id, title: it.title, type: it.type, category: it.category || undefined,
    time: it.all_day ? 'all day' : `${it.start_time}${it.end_time ? '-' + it.end_time : ''}`,
    location: it.location || undefined, notes: (it.description || '').slice(0, 400) || undefined,
    resources: it.resources?.length ? it.resources : undefined, done: it.done || undefined,
  });
  return {
    day_items: d.items.map(brief),
    planned_work_sessions: d.prep.map((p) => ({
      step: p.sub.title, for: p.item.title, planned_for: p.sub.date,
      at: p.sub.time || undefined, minutes: p.sub.minutes || undefined, details: p.sub.details || undefined,
    })),
    upcoming_next_7_days: d.dueSoon.map((it) => ({ title: it.title, type: it.type, date: it.date, open_prep_steps: (it.subtasks || []).filter((s) => !s.done).length })),
    overdue: d.overdue.map((it) => ({ title: it.title, type: it.type, was_due: it.date })),
  };
}

async function loadDigest(mode) {
  const s = state.settings;
  if (!s.ai_ready) { digest = null; draw(); return; }
  const day = viewDay;
  if (!mode) mode = s.auto_briefing && day === todayYmd() ? 'auto' : 'never';
  if (digestLoading && mode !== 'force') return;
  digestLoading = mode !== 'never';
  digestError = '';
  if (digestDay !== day) digest = null;
  draw();
  try {
    const d = dayData(day);
    const res = await api('/api/digest', {
      method: 'POST',
      body: { date: day, schedule: scheduleForAI(d), weather: weather ? weatherForAI(weather, day) : null, generate: mode },
    });
    if (day !== viewDay) return;
    digest = res.data ? res : null;
    digestDay = day;
    if (res.usage) toast(`Briefing ready (${money(res.usage.est_cost_usd)})`, 'success', 2500);
  } catch (e) {
    digestError = e.message;
  } finally {
    digestLoading = false;
    if (day === viewDay) draw();
  }
}

// ------------------------------------------------------------------ rendering

function greeting() {
  const h = new Date().getHours();
  const part = h < 5 ? 'Up late' : h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
  const name = state.settings.name ? `, ${esc(state.settings.name)}` : '';
  return `${part}${name}`;
}

function draw() {
  if (!root || root.hidden) return;
  const today = todayYmd();
  const isToday = viewDay === today;
  const d = dayData(viewDay);
  const n = d.items.length;
  const sub = [
    n ? `${n} thing${n === 1 ? '' : 's'} on the schedule` : 'Nothing scheduled',
    d.prep.length ? `${d.prep.length} prep step${d.prep.length === 1 ? '' : 's'}` : '',
    d.dueSoon.length ? `${d.dueSoon.length} due this week` : '',
    d.overdue.length ? `<span class="warn">${d.overdue.length} overdue</span>` : '',
  ].filter(Boolean).join(' · ');

  root.innerHTML = `
    <div class="page-head">
      <div>
        <div class="eyebrow">${isToday ? 'Today · ' : ''}${esc(fmtDateLong(viewDay))}</div>
        <h1>${isToday ? greeting() : esc(relDay(viewDay))}</h1>
        <p class="muted">${sub}</p>
      </div>
      <div class="seg">
        <button data-nav="-1" aria-label="Previous day">‹</button>
        <button data-nav="0" class="${isToday ? 'on' : ''}">Today</button>
        <button data-nav="1" aria-label="Next day">›</button>
      </div>
    </div>

    <div class="today-grid">
      <div class="col-main">
        ${briefingCard(d)}
        ${isToday ? weekCard() : ''}
        <div class="card">
          <div class="card-head"><h2>Schedule</h2>
            <button class="btn btn-ghost btn-sm" data-a="new">+ Add</button></div>
          ${n ? `<div class="timeline">${d.items.map((it) => scheduleRow(it, isToday)).join('')}</div>`
              : `<div class="empty">Nothing on the calendar${isToday ? ' today' : ''}. ${isToday ? 'Enjoy the open space — or ' : ''}<a href="#add">add something</a>.</div>`}
        </div>
        ${d.prep.length ? `
        <div class="card">
          <div class="card-head"><h2>Your plan${isToday ? ' for today' : ''}</h2><span class="muted small">${planSummary(d.prep)}</span></div>
          <ul class="checklist">${d.prep.map(prepRow).join('')}</ul>
        </div>` : ''}
      </div>

      <div class="col-side">
        ${weatherCard()}
        ${d.overdue.length ? `
        <div class="card card-warn">
          <div class="card-head"><h2>Overdue</h2></div>
          <ul class="mini-list">${d.overdue.map((it) => taskRow(it, true)).join('')}</ul>
        </div>` : ''}
        <div class="card">
          <div class="card-head"><h2>Coming up</h2><span class="muted small">next 7 days</span></div>
          ${d.dueSoon.length ? `<ul class="mini-list">${d.dueSoon.map((it) => taskRow(it)).join('')}</ul>`
                             : '<div class="empty small">No tests or deadlines in the next week. 🎉</div>'}
        </div>
        <div class="card">
          <div class="card-head"><h2>${isToday ? 'Tomorrow' : 'Next day'}</h2>
            <span class="muted small">${esc(fmtDateLong(addDays(viewDay, 1)))}</span></div>
          ${d.tomorrow.length ? `<ul class="mini-list">${d.tomorrow.map((it) => `
              <li data-open="${it.id}" class="clickable"><span class="dot" style="--c:${TYPES[it.type]?.color}"></span>
                <span class="mini-time">${esc(timeLabel(it))}</span><span class="mini-title">${esc(it.title)}</span></li>`).join('')}</ul>`
            : (d.tomorrowSessions.length ? '' : '<div class="empty small">Nothing scheduled yet.</div>')}
          ${d.tomorrowSessions.length ? `<p class="muted small">📖 ${d.tomorrowSessions.length} planned work session${d.tomorrowSessions.length === 1 ? '' : 's'}: ${d.tomorrowSessions.map((p) => esc(p.sub.title) + (p.sub.time ? ` (${fmtTime(p.sub.time)})` : '')).join(', ')}</p>` : ''}
        </div>
      </div>
    </div>`;
}

async function loadWeek(force = false) {
  const today = todayYmd();
  if (!force && weekFetchedFor === today) return;
  weekFetchedFor = today;
  try {
    week = force ? null : await api('/api/week');
    if (force) {
      weekLoading = true; weekError = ''; draw();
      const r = await api('/api/week', { method: 'POST', body: { force: true } });
      week = { ...r, exists: true, range: [r.start, r.end] };
      if (r.usage) toast(`Week planned (${money(r.usage.est_cost_usd)})`, 'success', 2500);
    }
  } catch (e) { weekError = e.message; }
  weekLoading = false;
  draw();
}

const LOAD_LABEL = { light: 'Light', moderate: 'Moderate', heavy: 'Heavy' };

function weekCard() {
  const s = state.settings;
  if (!s.ai_ready || !s.week_plan_on) return '';
  const sunday = new Date().getDay() === 0;
  if (weekLoading) return '<div class="card"><div class="loading"><span class="spinner"></span> Planning your week…</div></div>';
  if (!week || !week.exists || !week.data) {
    return `<div class="card week-card week-empty">
      <div class="card-head"><h2>📅 ${sunday ? 'Next week' : 'This week'}</h2>
        <button class="btn btn-sm" data-a="week-go">✨ Plan my week</button></div>
      <p class="muted small">${sunday ? "Preview next week: busy days, and what to start early." : `A quick look at the rest of the week. It's written automatically on Sundays at ${esc(fmtTime(s.week_plan_time || '18:00'))}.`}</p>
      ${weekError ? `<p class="error-text small">${esc(weekError)}</p>` : ''}
    </div>`;
  }
  const g = week.data;
  return `<div class="card week-card">
    <div class="card-head"><h2>📅 ${sunday ? 'Next week' : 'This week'}</h2>
      <button class="btn btn-ghost btn-sm" data-a="week-go" title="Write it again with your latest changes">↻</button></div>
    <p class="week-headline"><b>${esc(g.headline)}</b></p>
    <p class="small">${esc(g.overview)}</p>
    <div class="week-days">${(g.days || []).map((d) => `
      <div class="wd wd-${esc(d.load)}" title="${esc(d.summary)}">
        <div class="wd-name">${esc(DAY_SHORT_LOCAL(d.date))}</div><div class="wd-load">${esc(LOAD_LABEL[d.load] || d.load)}</div>
        <div class="wd-sum">${esc(d.summary)}</div></div>`).join('')}</div>
    ${g.start_early?.length ? `<div class="week-sec"><b class="small">Start early</b><ul class="mini-list">${g.start_early.map((x) => `
      <li class="clickable" data-open="${esc(x.item_id)}"><span class="mini-title"><b>${esc(x.title)}</b> — ${esc(x.next_step)}
        <span class="muted small">(${esc(x.why)})</span></span></li>`).join('')}</ul></div>` : ''}
    ${g.watch_out?.length ? `<div class="week-sec"><b class="small">Watch out</b><ul class="week-watch">${g.watch_out.map((w) => `<li>${esc(w)}</li>`).join('')}</ul></div>` : ''}
    ${weekError ? `<p class="error-text small">${esc(weekError)}</p>` : ''}
  </div>`;
}

const DAY_SHORT_LOCAL = (ymd) => new Date(`${ymd}T12:00`).toLocaleDateString(undefined, { weekday: 'short' });

function briefingCard(d) {
  const s = state.settings;
  if (!s.ai_ready) {
    // Offline summary built from rules
    const first = d.items.find((it) => !it.all_day);
    const lines = [];
    if (first) lines.push(`First up: <b>${esc(first.title)}</b> at ${fmtTime(first.start_time)}.`);
    const tests = d.items.filter((it) => it.type === 'test');
    if (tests.length) lines.push(`Test day: ${tests.map((t) => `<b>${esc(t.title)}</b>`).join(', ')}. You've got this.`);
    const due = d.items.filter((it) => ['assignment', 'project'].includes(it.type) && !it.done);
    if (due.length) lines.push(`Due today: ${due.map((t) => `<b>${esc(t.title)}</b>`).join(', ')}.`);
    const nextBig = d.dueSoon.find((it) => it.type !== 'reminder');
    if (nextBig) lines.push(`Next big deadline: <b>${esc(nextBig.title)}</b> (${esc(relDayLower(nextBig.date, viewDay))}).`);
    return `
      <div class="card briefing">
        <div class="card-head"><h2>Briefing</h2></div>
        ${lines.length ? `<p>${lines.join(' ')}</p>` : '<p>A clear day. Nothing urgent on the radar.</p>'}
        <p class="muted small">Want a smarter, personalized briefing with tips for each item? <a href="#settings">Add a Claude API key in Settings</a>.</p>
      </div>`;
  }
  if (digestLoading && !digest) {
    return `<div class="card briefing"><div class="card-head"><h2>Briefing</h2></div>
      <div class="loading"><span class="spinner"></span> Putting together your briefing…</div></div>`;
  }
  if (!digest) {
    return `<div class="card briefing"><div class="card-head"><h2>Briefing</h2>
        <button class="btn btn-sm btn-primary" data-a="gen">✨ Write my briefing</button></div>
      ${digestError ? `<p class="error-text">${esc(digestError)}</p>` : '<p class="muted">Get an AI summary of this day with tips and what to bring.</p>'}
    </div>`;
  }
  const g = digest.data;
  return `
    <div class="card briefing">
      <div class="card-head">
        <h2>✨ ${esc(g.headline || 'Briefing')}</h2>
        <button class="btn btn-ghost btn-sm" data-a="regen" ${digestLoading ? 'disabled' : ''}>${digestLoading ? '<span class="spinner"></span>' : '↻'} Refresh</button>
      </div>
      ${digest.stale ? '<div class="notice">Your schedule changed since this was written. <button class="linkish" data-a="regen">Update briefing</button></div>' : ''}
      ${digestError ? `<p class="error-text">${esc(digestError)}</p>` : ''}
      <p>${esc(g.overview)}</p>
      ${g.priorities?.length ? `<h3>Focus</h3><ol class="priorities">${g.priorities.map((p) => `<li>${esc(p)}</li>`).join('')}</ol>` : ''}
      ${g.look_ahead?.length ? `<h3>Looking ahead</h3><ul class="plain">${g.look_ahead.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>` : ''}
      ${g.closing ? `<p class="closing">${esc(g.closing)}</p>` : ''}
    </div>`;
}

function aiTipFor(id) {
  return digest?.data?.item_tips?.find((t) => t.id === id);
}

function scheduleRow(it, isToday) {
  const t = TYPES[it.type] || TYPES.other;
  const tip = aiTipFor(it.id);
  let bring = bringList(it, tip?.bring || []);
  if (!bring.length) bring = DEFAULT_BRING[it.type] || [];
  let status = '';
  if (isToday && !it.all_day && it.start_time) {
    const now = toMin(nowHHMM()), st = toMin(it.start_time), en = toMin(it.end_time) ?? st + 60;
    if (now < st) status = `<span class="pill">in ${fmtDuration(st - now)}</span>`;
    else if (now < en) status = '<span class="pill pill-live">happening now</span>';
    else status = '<span class="pill pill-past">earlier</span>';
  }
  const canCheck = !isRepeating(it) && TRACKABLE.includes(it.type);
  const subs = it.subtasks || [];
  const subsDone = subs.filter((s) => s.done).length;
  return `
    <div class="tl-row ${it.done ? 'is-done' : ''}" style="--c:${t.color}">
      <div class="tl-time">${esc(timeLabel(it))}</div>
      <div class="tl-body">
        <div class="tl-title">
          ${canCheck ? `<input type="checkbox" class="big-check" data-done="${it.id}" ${it.done ? 'checked' : ''} aria-label="Mark done">` : ''}
          <button class="linkish title-btn" data-open="${it.id}">${esc(it.title)}</button>
          ${status}
        </div>
        <div class="tl-meta">
          ${typeBadge(it.type)}
          ${it.category ? `<span class="meta">${esc(it.category)}</span>` : ''}
          ${it.location ? `<span class="meta">📍 ${linkify(esc(it.location))}</span>` : ''}
          ${it.priority === 'high' ? '<span class="meta hi">● High priority</span>' : ''}
          ${subs.length ? `<span class="meta">☑ ${subsDone}/${subs.length} steps</span>` : ''}
        </div>
        ${tip?.tip ? `<div class="tip">💡 ${esc(tip.tip)}</div>` : ''}
        ${bring.length ? `<div class="bring"><span class="bring-label">Bring / have ready:</span>${bring.map((b) => `<span class="chip">${linkify(esc(b))}</span>`).join('')}</div>` : ''}
        ${it.description ? `<details class="desc"><summary>Details</summary><div>${linkify(esc(it.description)).replace(/\n/g, '<br>')}</div></details>` : ''}
      </div>
    </div>`;
}

function planSummary(prep) {
  const mins = prep.reduce((a, p) => a + (+p.sub.minutes || 0), 0);
  return mins ? `about ${Math.round(mins / 6) / 10} h of work` : 'steps toward upcoming deadlines';
}

function prepRow({ item, sub, late }) {
  let status = '';
  if (sub.time && viewDay === todayYmd() && !late) {
    const now = toMin(nowHHMM()), st = toMin(sub.time), en = st + (+sub.minutes || 60);
    if (now >= st && now < en) status = '<span class="pill pill-live">now</span>';
    else if (now < st) status = `<span class="pill">in ${fmtDuration(st - now)}</span>`;
  }
  const when = sub.time ? `${fmtTime(sub.time)}${sub.minutes ? '–' + fmtTime(plusMinutes(sub.time, sub.minutes)) : ''}` : (sub.minutes ? `${sub.minutes} min` : '');
  return `<li class="plan-row">
    <span class="plan-time">${esc(when)}</span>
    <div class="plan-main">
      <label><input type="checkbox" data-sub="${item.id}:${sub.id}">
        <span>${esc(sub.title)}</span></label> ${status}
      <div class="muted small">for <button class="linkish" data-open="${item.id}">${esc(item.title)}</button>
        ${late ? `<span class="warn">· planned ${esc(relDayLower(sub.date))}</span>` : ''}</div>
      ${sub.details ? `<div class="small plan-details">${esc(sub.details)}</div>` : ''}
    </div>
  </li>`;
}

function taskRow(it, overdue = false) {
  const days = diffDays(viewDay, it.date);
  const subs = it.subtasks || [];
  const pct = subs.length ? Math.round((subs.filter((s) => s.done).length / subs.length) * 100) : null;
  return `<li class="task-row">
    <input type="checkbox" data-done="${it.id}" aria-label="Mark done">
    <div class="task-main clickable" data-open="${it.id}">
      <div class="task-title"><span class="dot" style="--c:${TYPES[it.type]?.color}"></span>${esc(it.title)}</div>
      <div class="muted small">${TYPES[it.type]?.label} · ${overdue ? `<span class="warn">was due ${esc(relDayLower(it.date))}</span>` : `${esc(relDay(it.date, viewDay))}${it.start_time ? ' · ' + fmtTime(it.start_time) : ''}`}
      ${pct !== null ? ` · ${pct}% prepped` : ''}</div>
      ${pct !== null ? `<div class="bar"><span style="width:${pct}%"></span></div>` : ''}
    </div>
    ${!overdue && !subs.length && PLANNABLE.includes(it.type) ? `<button class="btn btn-ghost btn-sm plan-btn" data-plan="${it.id}" title="Plan it with AI">✨ Plan</button>` : ''}
    <span class="countdown ${days <= 1 ? 'urgent' : ''}">${overdue ? '!' : days === 0 ? 'today' : `${days}d`}</span>
  </li>`;
}

function weatherCard() {
  const s = state.settings;
  if (!s.location) {
    return `<div class="card weather">
      <div class="card-head"><h2>Weather</h2></div>
      <p class="muted">Set your location to see the forecast here every morning.</p>
      <div class="btn-row"><button class="btn btn-sm btn-primary" data-a="locate">📍 Use my location</button>
      <a class="btn btn-sm" href="#settings">Type a city</a></div>
    </div>`;
  }
  if (!weather) {
    return `<div class="card weather"><div class="card-head"><h2>Weather</h2></div>
      ${weatherError ? `<p class="error-text">${esc(weatherError)}</p>` : '<div class="loading"><span class="spinner"></span> Loading forecast…</div>'}</div>`;
  }
  const u = weather._units;
  const day = dailyFor(weather, viewDay);
  const isToday = viewDay === todayYmd();
  if (!day) {
    return `<div class="card weather"><div class="card-head"><h2>Weather</h2></div>
      <p class="muted">No forecast this far out yet.</p></div>`;
  }
  const cur = weather.current;
  const main = isToday && cur
    ? { temp: Math.round(cur.temperature_2m), ...wxInfo(cur.weather_code, cur.is_day), feels: Math.round(cur.apparent_temperature) }
    : { temp: day.hi, ...wxInfo(day.code) };
  const hours = isToday ? hourlyFor(weather, viewDay, new Date().getHours(), 12) : hourlyFor(weather, viewDay, 7, 16).filter((_, i) => i % 2 === 0);
  return `
    <div class="card weather">
      <div class="card-head"><h2>Weather</h2><span class="muted small">${esc(s.location.name)}</span></div>
      <div class="wx-main">
        <div class="wx-icon">${main.icon}</div>
        <div>
          <div class="wx-temp">${main.temp}${u.temp}</div>
          <div class="wx-cond">${esc(main.label)}${main.feels !== undefined ? ` · feels ${main.feels}°` : ''}</div>
        </div>
      </div>
      <div class="wx-stats">
        <span>↑ ${day.hi}° ↓ ${day.lo}°</span><span>☔ ${day.pop}%</span><span>💨 ${day.wind} ${u.wind}</span>
        ${day.sunrise ? `<span>🌅 ${fmtTime(day.sunrise)}</span><span>🌇 ${fmtTime(day.sunset)}</span>` : ''}
      </div>
      ${hours.length ? `<div class="wx-hours">${hours.map((h) => `
        <div class="wx-hour"><div class="small muted">${h.hour === new Date().getHours() && isToday ? 'Now' : fmtTime(`${h.hour}:00`).replace(':00', '')}</div>
          <div>${wxInfo(h.code, h.isDay).icon}</div><div class="small">${h.temp}°</div>
          <div class="tiny ${h.pop >= 40 ? 'rain' : 'muted'}">${h.pop ? h.pop + '%' : ''}</div></div>`).join('')}</div>` : ''}
      <ul class="wx-tips">${weatherTips(weather, viewDay).map((t) => `<li>${esc(t)}</li>`).join('')}</ul>
      ${digest?.data?.weather_tip ? `<p class="tip">💡 ${esc(digest.data.weather_tip)}</p>` : ''}
    </div>`;
}

// ------------------------------------------------------------------ events

async function onClick(e) {
  const nav = e.target.closest('[data-nav]');
  if (nav) {
    const n = +nav.dataset.nav;
    viewDay = n === 0 ? todayYmd() : addDays(viewDay, n);
    digest = null; digestDay = null; digestError = '';
    draw();
    loadDigest();
    return;
  }
  const plan = e.target.closest('[data-plan]');
  if (plan) { openPlanner(plan.dataset.plan); return; }
  const open = e.target.closest('[data-open]');
  if (open && !e.target.matches('input')) {
    const it = getItem(open.dataset.open);
    if (it) openEditor(it);
    return;
  }
  const a = e.target.closest('[data-a]')?.dataset.a;
  if (a === 'new') openEditor(null, { defaults: { date: viewDay } });
  if (a === 'gen' || a === 'regen') loadDigest('force');
  if (a === 'week-go') loadWeek(true);
  if (a === 'locate') {
    try {
      const loc = await currentPosition();
      await saveSettings({ location: loc });
      weather = null;
      renderToday();
    } catch (err) { toast(err.message, 'error'); }
  }
}

function onChangeEvt(e) {
  const done = e.target.dataset.done;
  if (done) {
    const it = getItem(done);
    if (it) { toggleDone(it); if (!it.done) toast(`Nice work — "${it.title}" done ✓`, 'success', 2500); }
    return;
  }
  const sub = e.target.dataset.sub;
  if (sub) {
    const [id, sid] = sub.split(':');
    const it = getItem(id);
    if (it) toggleSubtask(it, sid);
  }
}

export function resetTodayToCurrentDay() {
  viewDay = todayYmd();
}

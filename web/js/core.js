// Shared state, API access, date helpers and small UI helpers.

export const TYPES = {
  event:       { label: 'Event',       plural: 'Events',       color: '#6366f1', icon: '📅' },
  appointment: { label: 'Appointment', plural: 'Appointments', color: '#0ea5e9', icon: '🩺' },
  class:       { label: 'Class',       plural: 'Classes',      color: '#14b8a6', icon: '📚' },
  test:        { label: 'Test',        plural: 'Tests',        color: '#ef4444', icon: '📝' },
  assignment:  { label: 'Assignment',  plural: 'Assignments',  color: '#f59e0b', icon: '✏️' },
  project:     { label: 'Project',     plural: 'Projects',     color: '#a855f7', icon: '🧩' },
  reminder:    { label: 'Reminder',    plural: 'Reminders',    color: '#64748b', icon: '🔔' },
  other:       { label: 'Other',       plural: 'Other',        color: '#94a3b8', icon: '📌' },
};
export const TRACKABLE = ['test', 'assignment', 'project', 'reminder'];
// Only things you hand in or do can be "overdue". A test or event in the past is simply over.
export const OVERDUE_TYPES = ['assignment', 'project', 'reminder'];
export const isPast = (it, today = todayYmd()) => (it.end_date || it.date) < today;

// Sensible "bring / have ready" defaults when nothing more specific is known.
export const DEFAULT_BRING = {
  test: ['Pencils / pens & eraser', 'Calculator (if allowed)', 'Student ID', 'Water'],
  class: ['Laptop or notebook', 'Charger'],
  appointment: ['Photo ID', 'Insurance card (if medical)', 'Arrive 10 min early'],
  assignment: ['Re-read the instructions / rubric', 'Submission link or printed copy'],
  project: ['Latest files & notes'],
  event: [],
  reminder: [],
  other: [],
};

export const state = {
  items: [],
  settings: {},
  offline: null,   // null when connected; otherwise when the saved copy was made (Date)
  changeSource: null, // who is making the current change (for the history / undo list)
  changeGroup: null,
  inbox: [],       // things shared from the iPhone, waiting for review
};

export const onThisComputer = () => ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);

const listeners = new Set();
export const onChange = (fn) => listeners.add(fn);
export const emit = (what = 'items') => listeners.forEach((fn) => fn(what));

// ---------------------------------------------------------------- API

const OFFLINE_MSG = "You're offline (your computer is off or can't be reached), so this is a saved copy. Changes need your computer on with Daybook running.";

export async function api(path, { method = 'GET', body } = {}) {
  if (state.offline && method !== 'GET' && path !== '/api/digest') throw new Error(OFFLINE_MSG);
  let res;
  try {
    res = await fetch(path, {
      method,
      headers: {
        'Content-Type': 'application/json', 'X-Daybook': '1',
        ...(state.changeSource ? { 'X-Daybook-Source': state.changeSource } : {}),
        ...(state.changeGroup ? { 'X-Daybook-Group': state.changeGroup } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new Error(onThisComputer()
      ? "Can't reach the Daybook server. Is the start.bat window still open?"
      : "Can't reach Daybook. Your computer may be off or asleep, or Tailscale is disconnected.");
  }
  const savedCopy = res.headers.get('X-Daybook-Offline') === '1';
  if (savedCopy && !state.offline) {
    const at = new Date(res.headers.get('X-Daybook-Saved') || '');
    state.offline = isNaN(at) ? new Date(0) : at;
    emit('offline');
  } else if (!savedCopy && state.offline && (path === '/api/items' || path === '/api/settings')) {
    state.offline = null;
    emit('offline');
  }
  if (res.status === 401 && !onThisComputer()) {
    location.href = '/login';
    throw new Error('Please sign in again.');
  }
  let data = null;
  try { data = await res.json(); } catch { /* empty */ }
  if (!res.ok) throw new Error((data && data.error) || `Request failed (${res.status})`);
  return data;
}

// Run some changes as one undoable group, labelled with who made them ('ask', 'plan', 'add').
export async function asChange(source, fn) {
  const prev = [state.changeSource, state.changeGroup];
  state.changeSource = source;
  state.changeGroup = Math.random().toString(36).slice(2, 12);
  try { return await fn(state.changeGroup); } finally { [state.changeSource, state.changeGroup] = prev; }
}

export async function undoChange(group) {
  const r = await api(`/api/history/${group}/undo`, { method: 'POST', body: {} });
  await loadAll();
  emit();
  return r;
}

export async function loadAll() {
  const [items, settings] = await Promise.all([api('/api/items'), api('/api/settings')]);
  state.items = items;
  state.settings = settings;
}

export async function refreshSettings() {
  state.settings = await api('/api/settings');
  emit('settings');
}

export async function saveSettings(patch) {
  state.settings = await api('/api/settings', { method: 'PUT', body: patch });
  emit('settings');
  return state.settings;
}

export async function addItems(list) {
  const { added } = await api('/api/items', { method: 'POST', body: { items: list } });
  state.items.push(...added);
  emit();
  return added;
}

export async function updateItem(item) {
  const { item: saved } = await api(`/api/items/${item.id}`, { method: 'PUT', body: item });
  const i = state.items.findIndex((x) => x.id === saved.id);
  if (i >= 0) state.items[i] = saved; else state.items.push(saved);
  emit();
  return saved;
}

export async function deleteItem(id) {
  await api(`/api/items/${id}`, { method: 'DELETE' });
  state.items = state.items.filter((x) => x.id !== id);
  emit();
}

export const getItem = (id) => state.items.find((x) => x.id === id);

// ---------------------------------------------------------------- dates

export const pad = (n) => String(n).padStart(2, '0');
export const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const parseYmd = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
export const todayYmd = () => ymd(new Date());
export const addDays = (s, n) => { const d = parseYmd(s); d.setDate(d.getDate() + n); return ymd(d); };
export const diffDays = (a, b) => Math.round((parseYmd(b) - parseYmd(a)) / 86400000); // b - a
export const nowHHMM = () => { const d = new Date(); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
export const toMin = (hhmm) => { if (!hhmm) return null; const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; };
export const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export function fmtTime(hhmm) {
  if (!hhmm || !/^([01]\d|2[0-3]):[0-5]\d$/.test(hhmm)) return '';
  let [h, m] = hhmm.split(':').map(Number);
  if (h === 23 && m === 59) return '11:59 PM';
  const ap = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return m ? `${h}:${pad(m)} ${ap}` : `${h} ${ap}`;
}
export const fmtDateLong = (s) => parseYmd(s).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
export const fmtDateShort = (s) => parseYmd(s).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
export const fmtDateFull = (s) => parseYmd(s).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });

export function relDay(s, from = todayYmd()) {
  const n = diffDays(from, s);
  if (n === 0) return 'Today';
  if (n === 1) return 'Tomorrow';
  if (n === -1) return 'Yesterday';
  if (n > 1 && n < 7) return DAY_NAMES[parseYmd(s).getDay()];
  if (n >= 7) return `in ${n} days`;
  return `${-n} days ago`;
}

// relDay for use mid-sentence: "tomorrow", "in 3 days", but weekday names stay capitalized
export const relDayLower = (s, from) => {
  const r = relDay(s, from);
  return DAY_NAMES.includes(r) ? `on ${r}` : r.toLowerCase();
};

export function fmtDuration(mins) {
  mins = Math.max(0, Math.round(mins));
  const h = Math.floor(mins / 60), m = mins % 60;
  if (!h) return `${m}m`;
  return m ? `${h}h ${m}m` : `${h}h`;
}

// ---------------------------------------------------------------- items & recurrence

export const isRepeating = (it) => it.repeat && it.repeat !== 'none';

export function occursOn(it, day) {
  if (isRepeating(it)) {
    if (day < it.date) return false;
    if (it.repeat_until && day > it.repeat_until) return false;
    const d = parseYmd(day);
    if (it.repeat === 'daily') return true;
    if (it.repeat === 'weekly') {
      const days = it.repeat_days && it.repeat_days.length ? it.repeat_days : [parseYmd(it.date).getDay()];
      return days.includes(d.getDay());
    }
    if (it.repeat === 'monthly') return d.getDate() === parseYmd(it.date).getDate();
    return false;
  }
  const end = it.end_date && it.end_date > it.date ? it.end_date : it.date;
  return day >= it.date && day <= end;
}

export function sortItems(a, b) {
  const ad = a.all_day ? -1 : toMin(a.start_time);
  const bd = b.all_day ? -1 : toMin(b.start_time);
  if (ad !== bd) return ad - bd;
  return (a.title || '').localeCompare(b.title || '');
}

export const itemsOn = (day) => state.items.filter((it) => occursOn(it, day)).sort(sortItems);

// Open trackable work (tests, assignments, projects, reminders) between two dates.
export function openTasksBetween(from, to) {
  return state.items
    .filter((it) => !isRepeating(it) && !it.done && TRACKABLE.includes(it.type) && it.date >= from && it.date <= to)
    .sort((a, b) => (a.date === b.date ? sortItems(a, b) : a.date < b.date ? -1 : 1));
}

export function overdueTasks(today = todayYmd()) {
  return state.items
    .filter((it) => !isRepeating(it) && !it.done && OVERDUE_TYPES.includes(it.type) && isPast(it, today))
    .sort((a, b) => (a.date < b.date ? -1 : 1));
}

export function prepTasksFor(day) {
  const out = [];
  for (const it of state.items) {
    if (it.done) continue;
    for (const s of it.subtasks || []) {
      if (!s.done && s.date && s.date <= day) out.push({ item: it, sub: s, late: s.date < day });
    }
  }
  return out.sort((a, b) => (a.sub.date + (a.sub.time || '99')).localeCompare(b.sub.date + (b.sub.time || '99')));
}

export function bringList(it, extra = []) {
  const seen = new Set();
  const out = [];
  for (const r of [...(it.resources || []), ...extra]) {
    const k = r.toLowerCase().trim();
    if (k && !seen.has(k)) { seen.add(k); out.push(r); }
  }
  return out;
}

export const PLANNABLE = ['test', 'assignment', 'project'];
export const plusMinutes = (hhmm, mins) => {
  const t = Math.min(toMin(hhmm) + (+mins || 0), 24 * 60 - 1);
  return `${pad(Math.floor(t / 60))}:${pad(t % 60)}`;
};

export function timeLabel(it) {
  if (it.all_day || !it.start_time) return it.type === 'assignment' || it.type === 'project' ? 'Due' : 'All day';
  if (it.type === 'assignment' || it.type === 'project') return `Due ${fmtTime(it.start_time)}`;
  return it.end_time ? `${fmtTime(it.start_time)} – ${fmtTime(it.end_time)}` : fmtTime(it.start_time);
}

export function blankItem(overrides = {}) {
  return {
    title: '', type: 'event', date: todayYmd(), end_date: '', all_day: true, start_time: '', end_time: '',
    location: '', category: '', description: '', resources: [], subtasks: [], priority: 'medium',
    repeat: 'none', repeat_days: [], repeat_until: '', done: false, source: 'manual',
    ...overrides,
  };
}

// ---------------------------------------------------------------- UI helpers

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Turn URLs in already-escaped text into links.
export function linkify(escaped) {
  return escaped.replace(/(https?:\/\/[^\s<]+[^\s<.,;:!?)\]'"])/g, '<a href="$1" target="_blank" rel="noopener">$1</a>');
}

export function typeBadge(type) {
  const t = TYPES[type] || TYPES.other;
  return `<span class="badge" style="--c:${t.color}">${t.icon} ${t.label}</span>`;
}

export function toast(msg, kind = 'info', ms = 4000) {
  const root = document.getElementById('toasts');
  const el = document.createElement('div');
  el.className = `toast toast-${kind}`;
  el.textContent = msg;
  root.appendChild(el);
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 300); }, ms);
}

export function openModal(html, { wide = false, onClose } = {}) {
  const root = document.getElementById('modal-root');
  const wrap = document.createElement('div');
  wrap.className = 'modal-backdrop';
  wrap.innerHTML = `<div class="modal ${wide ? 'modal-wide' : ''}" role="dialog" aria-modal="true">${html}</div>`;
  root.appendChild(wrap);
  const close = () => {
    wrap.remove();
    document.removeEventListener('keydown', onKey);
    onClose && onClose();
  };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  wrap.addEventListener('mousedown', (e) => { if (e.target === wrap) close(); });
  const first = wrap.querySelector('input, select, textarea');
  if (first) setTimeout(() => first.focus(), 30);
  return { el: wrap.querySelector('.modal'), close };
}

export function confirmDialog(message, okLabel = 'Delete') {
  return new Promise((resolve) => {
    const { el, close } = openModal(`
      <p class="confirm-msg">${esc(message)}</p>
      <div class="modal-actions">
        <button class="btn" data-a="no">Cancel</button>
        <button class="btn btn-danger" data-a="yes">${esc(okLabel)}</button>
      </div>`, { onClose: () => resolve(false) });
    el.addEventListener('click', (e) => {
      const a = e.target.closest('[data-a]')?.dataset.a;
      if (!a) return;
      resolve(a === 'yes');
      close();
    });
  });
}

export function downloadFile(name, text, type = 'application/json') {
  const blob = new Blob([text], { type });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
}

export const money = (n) => (n < 0.01 ? '<$0.01' : `~$${n.toFixed(2)}`);

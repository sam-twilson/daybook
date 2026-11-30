// App shell: tab routing and startup.
import { state, api, loadAll, onChange, emit, toast, todayYmd } from './core.js';
import { initToday, renderToday, resetTodayToCurrentDay } from './today.js';
import { initCalendar, renderCalendar } from './calendar.js';
import { initTracker, renderTracker } from './tracker.js';
import { initAdd, renderAdd, refreshAddMode } from './add.js';
import { initSettings, renderSettings } from './settings.js';

const VIEWS = {
  today: renderToday,
  calendar: renderCalendar,
  tracker: renderTracker,
  add: renderAdd,
  settings: renderSettings,
};
let current = null;
let lastDay = todayYmd();

function show(tab) {
  if (!VIEWS[tab]) tab = 'today';
  current = tab;
  for (const name of Object.keys(VIEWS)) {
    document.getElementById(`view-${name}`).hidden = name !== tab;
  }
  document.querySelectorAll('.tabs a').forEach((a) => a.classList.toggle('active', a.dataset.tab === tab));
  VIEWS[tab]();
  window.scrollTo({ top: 0 });
}

function drawAIStatus() {
  const el = document.getElementById('ai-status');
  const on = state.settings.ai_ready;
  el.className = `ai-status ${on ? 'on' : ''}`;
  el.innerHTML = `<a href="#settings">${on ? '✨ AI on' : 'AI off'}</a>`;
  el.title = on ? 'Claude is connected' : 'Add a Claude API key in Settings to read screenshots, emails and files';
}

async function start() {
  initToday(document.getElementById('view-today'));
  initCalendar(document.getElementById('view-calendar'));
  initTracker(document.getElementById('view-tracker'));
  initAdd(document.getElementById('view-add'));
  initSettings(document.getElementById('view-settings'));

  try {
    await loadAll();
  } catch (e) {
    document.querySelector('main').innerHTML = `<div class="card empty"><h2>Can't load your Daybook</h2><p>${e.message}</p></div>`;
    return;
  }
  drawAIStatus();

  onChange((what) => {
    if (what === 'settings') { drawAIStatus(); refreshAddMode(); }
    if (current === 'today' || current === 'calendar' || current === 'tracker') VIEWS[current]();
  });

  window.addEventListener('hashchange', () => show(location.hash.slice(1)));
  show(location.hash.slice(1) || 'today');

  syncCanvasIfStale();

  // First run: nudge toward settings
  if (!state.settings.location && !state.settings.name && !state.items.length) {
    toast('Welcome! Set your name and location in Settings to personalize your day.', 'info', 7000);
  }

  // Keep "Today" fresh if the app stays open (countdowns, new day)
  setInterval(() => {
    const day = todayYmd();
    if (day !== lastDay) { lastDay = day; resetTodayToCurrentDay(); }
    if (current === 'today' && !document.querySelector('.modal-backdrop')) renderToday();
  }, 5 * 60 * 1000);

  // Coming back to the tab in the morning -> refresh
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    const day = todayYmd();
    if (day !== lastDay) { lastDay = day; resetTodayToCurrentDay(); }
    if (current === 'today') renderToday();
    syncCanvasIfStale();
  });
}

// Pull fresh Canvas due dates when Daybook is opened (at most once an hour).
let canvasSyncing = false;
let canvasLastTry = 0;
let canvasLastError = '';
async function syncCanvasIfStale() {
  const s = state.settings;
  if (!s.canvas_connected || canvasSyncing) return;
  const last = s.canvas_last_sync ? new Date(s.canvas_last_sync).getTime() : 0;
  if (Date.now() - last < 60 * 60 * 1000) return;
  if (Date.now() - canvasLastTry < 15 * 60 * 1000) return; // failed recently: give it a break
  canvasLastTry = Date.now();
  canvasSyncing = true;
  try {
    const r = await api('/api/canvas/sync', { method: 'POST', body: {} });
    await loadAll();
    emit();
    emit('settings');
    canvasLastError = '';
    if (r.added || r.updated || r.removed) toast(`Canvas: ${r.added} new, ${r.updated} updated${r.removed ? `, ${r.removed} removed` : ''}`, 'success', 3500);
  } catch (e) {
    if (e.message !== canvasLastError) toast(`Canvas sync: ${e.message}`, 'error', 6000);
    canvasLastError = e.message;
  } finally {
    canvasSyncing = false;
  }
}

start();

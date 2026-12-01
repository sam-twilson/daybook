// "Settings" tab.
import { state, api, esc, toast, saveSettings, loadAll, emit, downloadFile, confirmDialog, money, todayYmd, isRepeating } from './core.js';
import { searchCity, currentPosition } from './weather.js';
import { attachFiles } from './add.js';
import { openHistory } from './history.js';

let root = null;

export function initSettings(el) {
  root = el;
  root.addEventListener('click', onClick);
  root.addEventListener('change', onChange);
  root.addEventListener('submit', onSubmit);
}

const MODELS = [
  ['claude-opus-5-5', 'Claude Opus 5.5 — best accuracy (~2–5¢ per screenshot)'],
  ['claude-sonnet-5-5', 'Claude Sonnet 5.5 — fast & about half the cost'],
  ['claude-haiku-5-5', 'Claude Haiku 5.5 — cheapest, fine for simple text'],
];

const SHORT = {
  'claude-opus-5-5': 'Opus 5.5 — smartest, priciest',
  'claude-sonnet-5-5': 'Sonnet 5.5 — smart, mid-price',
  'claude-haiku-5-5': 'Haiku 5.5 — cheapest',
};
// [setting, label, tip]
const TASKS = [
  ['model_extract', 'Reading (+ Add: screenshots, emails, files, text)', '— Haiku is usually fine; Sonnet for messy screenshots'],
  ['model_digest', 'Morning briefing', '— runs daily, so cheap adds up least'],
  ['model_plan', 'Plan it (work plans)', '— the hardest task; Sonnet or Opus plan best'],
  ['model_ask', 'Ask Daybook (chat)', '— Haiku handles questions; Sonnet is better at rearranging your week'],
  ['model_week', 'Sunday week plan', '— once a week, so Sonnet costs only a few cents'],
];

export function renderSettings() {
  if (!root) return;
  const s = state.settings;
  root.innerHTML = `
    <div class="page-head"><div><h1>Settings</h1><p class="muted">${s.is_local
      ? 'Everything is saved on this computer in the <code>data</code> folder.'
      : '📱 You\'re on your phone. Some settings can only be changed on your computer. <a href="/logout">Sign out of this phone</a>'}</p></div></div>

    <div class="settings-grid">
      <div class="card" id="health-card">
        <h2>🩺 Health</h2>
        <div class="health-body"><div class="loading"><span class="spinner"></span> Checking…</div></div>
      </div>

      <div class="card">
        <h2>🕘 Recent changes</h2>
        <p class="muted small">Everything that changed your items in the last 30 days (by you, Ask, Plan it, Canvas or your calendars), with <b>Undo</b>.
          Deleted items and their files are kept for 30 days so they can come back.</p>
        <button class="btn" data-a="history">View recent changes</button>
      </div>

      <form class="card" data-form="profile">
        <h2>You</h2>
        <label class="field"><span>Your first name (for the greeting)</span>
          <input name="name" value="${esc(s.name)}" placeholder="e.g. Sam"></label>
        <div class="row">
          <label class="field"><span>Temperature</span>
            <select name="units">
              <option value="fahrenheit" ${s.units !== 'celsius' ? 'selected' : ''}>°F (Fahrenheit)</option>
              <option value="celsius" ${s.units === 'celsius' ? 'selected' : ''}>°C (Celsius)</option>
            </select></label>
          <label class="field"><span>Week starts on</span>
            <select name="week_starts_monday">
              <option value="0" ${!s.week_starts_monday ? 'selected' : ''}>Sunday</option>
              <option value="1" ${s.week_starts_monday ? 'selected' : ''}>Monday</option>
            </select></label>
        </div>
        <button class="btn btn-primary" type="submit">Save</button>
      </form>

      <div class="card">
        <h2>Location (for weather)</h2>
        <p>${s.location ? `Current: <b>${esc(s.location.name)}</b> <span class="muted small">(${s.location.lat}, ${s.location.lon})</span>` : '<span class="muted">Not set yet.</span>'}</p>
        <form class="row" data-form="city">
          <label class="field grow"><span>Search for your city or town</span><input name="city" placeholder="e.g. Austin"></label>
          <button class="btn" type="submit">Search</button>
        </form>
        <div class="city-results"></div>
        <button class="btn btn-ghost" data-a="locate">📍 Use my current location instead</button>
      </div>

      <div class="card" id="phone-card">
        <h2>📱 Phone access</h2>
        <div class="phone-body">${s.is_local ? '<div class="loading"><span class="spinner"></span> Loading…</div>'
          : '<p>You\'re connected from another device. ✓</p><p class="muted small">Phone access is managed on your computer.</p>'}</div>
      </div>

      <div class="card" id="notify-card">
        <h2>🔔 Phone notifications</h2>
        <div class="notify-body">${s.is_local ? '<div class="loading"><span class="spinner"></span> Loading…</div>'
          : `<p>${s.notify_enabled ? 'On ✓ — morning summary and reminders arrive in the ntfy app.' : 'Off.'}</p><p class="muted small">Set these up on your computer.</p>`}</div>
      </div>

      <div class="card" id="calfeed-card">
        <h2>📅 iPhone calendar alerts</h2>
        <div class="calfeed-body">${s.is_local ? '<div class="loading"><span class="spinner"></span> Loading…</div>'
          : `<p>${s.cal_feed_on ? 'On ✓ — your iPhone Calendar has your Daybook and its alerts.' : 'Off.'}</p><p class="muted small">Set this up on your computer.</p>`}</div>
      </div>

      <div class="card" id="share-card">
        <h2>📤 Share from iPhone</h2>
        <div class="share-body">${s.is_local ? '<div class="loading"><span class="spinner"></span> Loading…</div>'
          : `<p>${s.share_on ? 'On ✓ — use Share → Daybook on screenshots, photos, PDFs and text.' : 'Off.'}</p><p class="muted small">Set this up on your computer.</p>`}</div>
      </div>

      ${canvasCard(s)}

      ${calendarsCard(s)}

      ${s.is_local ? `<div class="card" id="system-card">
        <h2>💻 This computer</h2>
        <div class="system-body"><div class="loading"><span class="spinner"></span> Loading…</div></div>
      </div>` : ''}

      <form class="card" data-form="ai">
        <h2>AI (Claude) ${s.ai_ready ? '<span class="pill pill-live">On</span>' : '<span class="pill">Off</span>'}</h2>
        <p class="muted small">AI reads screenshots, emails, PDFs and messy text, and writes your morning briefing.
          It uses your own Anthropic API key (pay-as-you-go). Everything else in the app works without it.</p>
        ${!s.ai_library ? '<div class="notice">The Claude library isn\'t installed. Close the app and run <b>start.bat</b> again — it installs it automatically.</div>' : ''}
        ${s.is_local ? `<label class="field"><span>Anthropic API key ${s.has_api_key ? `<em>(saved: ${esc(s.api_key_hint)})</em>` : s.env_api_key ? '<em>(using ANTHROPIC_API_KEY from your system)</em>' : ''}</span>
          <input name="api_key" type="password" autocomplete="off" placeholder="${s.has_api_key ? 'Paste a new key to replace it' : 'sk-ant-…'}"></label>
        <p class="hint">Get one at <a href="https://console.anthropic.com/settings/keys" target="_blank" rel="noopener">console.anthropic.com → API keys</a> (you'll need to add a few dollars of credit). The key is stored only in <code>data/settings.json</code> on this computer.</p>`
          : `<p class="small">API key: ${s.has_api_key || s.env_api_key ? 'saved on your computer ✓' : 'not set — add it on your computer.'}</p>`}
        <label class="field"><span>Main model</span>
          <select name="model">${MODELS.map(([v, l]) => `<option value="${v}" ${s.model === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
        <div class="sys-block">
          <b class="small">Model for each task</b>
          <p class="muted small">Use a cheaper model where it's good enough and a smarter one where it matters. "Same as main" follows the main model above.</p>
          ${TASKS.map(([k, label, tip]) => `
          <label class="field"><span>${label} <em class="muted">${tip}</em></span>
            <select name="${k}">
              <option value="" ${!s[k] ? 'selected' : ''}>Same as main model</option>
              ${MODELS.map(([v]) => `<option value="${v}" ${s[k] === v ? 'selected' : ''}>${SHORT[v]}</option>`).join('')}
            </select></label>`).join('')}
        </div>
        <div class="sys-block">
          <label class="check"><input type="checkbox" name="week_plan_on" ${s.week_plan_on ? 'checked' : ''}>
            <b>Sunday week plan</b>: every Sunday at <input type="time" name="week_plan_time" value="${esc(s.week_plan_time || '18:00')}">, preview the coming week
            (busy days, what to start early) on the Today tab${s.notify_enabled ? ' and in a notification' : ''}. About 1–5¢ a week.</label>
        </div>
        <div class="sys-block usage-block"><b class="small">💵 AI spending</b><div class="usage-body muted small">Loading…</div></div>
        <label class="check"><input type="checkbox" name="auto_briefing" ${s.auto_briefing ? 'checked' : ''}> Write my briefing automatically when I open the app each day (under 1¢/day with Haiku, about 1–3¢ with Opus)</label>
        <div class="btn-row">
          <button class="btn btn-primary" type="submit">Save</button>
          <button class="btn" type="button" data-a="test" ${s.ai_ready ? '' : 'disabled'}>Test connection</button>
          ${s.has_api_key && s.is_local ? '<button class="btn btn-danger-ghost" type="button" data-a="remove-key">Remove key</button>' : ''}
        </div>
      </form>

      <div class="card">
        <h2>Import & export</h2>
        <div class="stack">
          <div><b>Bring in another calendar</b>
            <p class="muted small">Export a .ics file from Google Calendar, Outlook, Canvas, Blackboard, etc. and import it here.</p>
            <button class="btn" data-a="import-ics">Import .ics file…</button></div>
          <div><b>Send your Daybook to another calendar</b>
            <p class="muted small">Download a .ics file you can import into Google Calendar, Apple Calendar or Outlook.</p>
            <button class="btn" data-a="export-ics">Export .ics</button></div>
          <div><b>Backup</b>
            <p class="muted small">Save everything to one file, or restore from a backup.</p>
            <div class="btn-row"><button class="btn" data-a="backup">Download backup</button>
            <button class="btn" data-a="restore">Restore from backup…</button></div></div>
          <div><b>Start over</b>
            <p class="muted small">Removes every item (a backup copy is saved in the data folder first).</p>
            <button class="btn btn-danger-ghost" data-a="wipe">Delete all items</button></div>
        </div>
        <input type="file" hidden data-file="ics" accept=".ics,text/calendar">
        <input type="file" hidden data-file="restore" accept=".json,application/json">
      </div>
    </div>`;
  if (s.is_local) { loadPhone(); loadSystem(); loadNotify(); loadFeed(); loadShare(); }
  loadUsage();
  loadHealth();
}

// ------------------------------------------------------------------ health check

const HEALTH_ICON = { ok: '✅', warn: '⚠️', error: '❌', off: '⚪' };

async function loadHealth() {
  const body = root.querySelector('.health-body');
  if (!body) return;
  try {
    const h = await api('/api/health');
    root.querySelector('#health-card h2').innerHTML = `🩺 Health ${h.problems
      ? `<span class="pill pill-warn">${h.problems} to look at</span>` : '<span class="pill pill-live">All good</span>'}`;
    body.innerHTML = `
      <ul class="health-list">${h.checks.map((c) => `
        <li class="health-${c.status}"><span class="hi">${HEALTH_ICON[c.status]}</span>
          <div><b>${esc(c.label)}</b> <span class="small">${esc(c.detail)}</span>
          ${c.fix && c.status !== 'ok' ? `<div class="muted small">→ ${esc(c.fix)}</div>` : ''}</div></li>`).join('')}</ul>
      <p class="muted tiny">${state.settings.notify_enabled ? 'If something important stays broken, Daybook sends one notification a day about it.' : 'Turn on Phone notifications to be told when something breaks.'}
        <button class="linkish" data-a="health-refresh">Check again</button></p>`;
  } catch (err) { body.innerHTML = `<p class="error-text">${esc(err.message)}</p>`; }
}

// ------------------------------------------------------------------ AI spending (estimate)

const usd = (n) => (n >= 1 ? `$${n.toFixed(2)}` : n >= 0.01 ? `${(n * 100).toFixed(1)}¢` : n > 0 ? '<0.1¢' : '$0');

async function loadUsage() {
  const body = root.querySelector('.usage-body');
  if (!body) return;
  try {
    const u = await api('/api/ai-usage');
    const m = u.this_month;
    const monthName = (k) => new Date(k + '-15T12:00').toLocaleDateString(undefined, { month: 'long' });
    body.classList.remove('muted');
    body.innerHTML = `
      <p><b>${usd(m.cost)}</b> so far in ${monthName(m.month)} (${m.calls} request${m.calls === 1 ? '' : 's'})${m.cost ? ` · on pace for about <b>${usd(m.projected)}</b>` : ''}.
        Last month: ${usd(u.last_month.cost)}.</p>
      ${m.tasks.length ? `<table class="usage-table">${m.tasks.map((r) => `
        <tr><td>${esc(r.label)}</td><td>${r.calls}×</td><td>${usd(r.cost)}</td>
        <td class="muted">${Object.keys(r.models).map((k) => esc(SHORT[k]?.split(' —')[0] || k)).join(', ')}</td></tr>`).join('')}</table>` : ''}
      <p class="muted tiny">An estimate from Daybook's own count. Your real bill is at console.anthropic.com → Usage (you can set a monthly limit there).</p>`;
  } catch (err) { body.textContent = err.message; }
}

// ------------------------------------------------------------------ Share from iPhone (Shortcut)

let share = null;

async function loadShare() {
  try {
    share = await api('/api/share');
    drawShare();
  } catch (err) {
    const body = root.querySelector('.share-body');
    if (body) body.innerHTML = `<p class="error-text">${esc(err.message)}</p>`;
  }
}

function drawShare() {
  const body = root.querySelector('.share-body');
  if (!body || !share) return;
  const sh = share;
  root.querySelector('#share-card h2').innerHTML = `📤 Share from iPhone ${sh.enabled ? '<span class="pill pill-live">On</span>' : '<span class="pill">Off</span>'}`;
  const about = `
    <details class="more-help"><summary>How this works</summary>
      <ul>
        <li>You make a small Shortcut on your iPhone (Daybook shows you exactly how). It adds <b>Daybook</b> to the Share button.</li>
        <li>Share a screenshot, photo (handouts, whiteboards), PDF or text. Your iPhone sends it to your computer through Tailscale, Claude reads it, and a few seconds later you see what it found.</li>
        <li>Nothing is added straight away: it waits in <b>+ Add</b> for you to review, edit and save. Each share costs about the same as reading it in + Add (around a tenth of a cent with Haiku).</li>
        <li>Your computer must be on with Daybook running. The link is secret: anyone with it could send things into your review list (but not see your data). You can switch to a new link any time.</li>
      </ul>
    </details>`;
  if (!sh.enabled) {
    const blocker = !sh.phone_access ? 'Turn on <b>Phone access</b> above first.' : !sh.ai_ready ? 'This needs AI: add your API key below first.' : '';
    body.innerHTML = `
      <p>Add <b>Daybook</b> to your iPhone's Share button. Share a screenshot, photo, PDF or text, and it's read and waiting for you in + Add.</p>
      ${about}
      ${blocker ? `<p class="hint">${blocker}</p>` : ''}
      <button class="btn btn-primary" data-a="share-on" ${blocker ? 'disabled' : ''}>Set up iPhone Share</button>`;
    return;
  }
  const links = sh.links.length ? sh.links.map((l, i) => `
      <div class="addr ${i ? 'addr-alt' : ''}">
        ${l.qr ? `<div class="qr">${l.qr}</div>` : ''}
        <div><div class="small muted">${esc(l.label)}${!i ? ' — <b>use this one</b>' : ''}</div>
          <div class="addr-url">${esc(l.page)}</div></div>
      </div>`).join('')
    : `<p class="error-text">Phone access is off, so your iPhone can't reach Daybook. Turn it on above.</p>`;
  body.innerHTML = `
    <ol class="steps">
      <li>On your iPhone (with Tailscale on), scan the code with the camera and open the page.</li>
      <li>Follow the steps on that page to make the <b>Daybook</b> shortcut (one time, about 2 minutes).</li>
      <li>Try it: screenshot something with a date → Share → <b>Daybook</b>. Then review it in <b>+ Add</b>.</li>
    </ol>
    <div class="addrs">${links}</div>
    ${sh.photo_support ? '' : '<p class="hint">To read iPhone photos (HEIC), close Daybook and run start.bat once so it can install the photo reader.</p>'}
    ${about}
    <div class="btn-row">
      <button class="btn btn-sm btn-ghost" data-a="share-newlink">Switch to a new link</button>
      <button class="btn btn-sm btn-danger-ghost" data-a="share-off">Turn off</button>
    </div>`;
}

async function setShare(patch, msg) {
  try {
    share = await api('/api/share', { method: 'POST', body: patch });
    if (msg) toast(msg, 'success');
  } catch (err) { toast(err.message, 'error'); }
  drawShare();
}

// ------------------------------------------------------------------ secure (https) address through Tailscale

let secureApproval = null;

async function setSecure(enabled, btn) {
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner"></span> Working…'; }
  try {
    const r = await api('/api/secure-address', { method: 'POST', body: { enabled } });
    if (r.approve_url) {
      secureApproval = r.approve_url;
      toast('Tailscale needs your OK once. See Phone access.', 'info', 7000);
    } else {
      secureApproval = null;
      toast(enabled ? 'Secure address is on 🔒' : 'Secure address is off', 'success');
    }
  } catch (err) { toast(err.message, 'error', 8000); }
  await loadPhone();
  loadFeed(); loadShare();
}

// ------------------------------------------------------------------ iPhone calendar subscription (alerts with the computer off)

let feed = null;

async function loadFeed() {
  try {
    feed = await api('/api/calfeed');
    drawFeed();
  } catch (err) {
    const body = root.querySelector('.calfeed-body');
    if (body) body.innerHTML = `<p class="error-text">${esc(err.message)}</p>`;
  }
}

function agoText(iso) {
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (mins < 2) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  if (mins < 48 * 60) return `${Math.round(mins / 60)} h ago`;
  return `${Math.round(mins / 1440)} days ago`;
}

function drawFeed() {
  const body = root.querySelector('.calfeed-body');
  if (!body || !feed) return;
  const f = feed;
  root.querySelector('#calfeed-card h2').innerHTML = `📅 iPhone calendar alerts ${f.enabled ? '<span class="pill pill-live">On</span>' : '<span class="pill">Off</span>'}`;
  const eve = fmtEvening(f.evening);
  const about = `
    <details class="more-help"><summary>How this works and what to expect</summary>
      <ul>
        <li>Your iPhone's Calendar app subscribes to a private Daybook link and keeps its own copy, with alerts built in. <b>The alerts go off even when this computer is off</b>, and even with no internet.</li>
        <li>Changes reach the phone when it checks the link again, usually within about an hour, but only while this computer is on and the phone can reach it (Tailscale). If you change something while the computer is off, the phone keeps the old version until then.</li>
        <li>Your classes, events, deadlines and planned work sessions appear as a "Daybook" calendar (2 weeks back to 4 months ahead). Finished items drop off. It's read-only on the phone: make changes in Daybook.</li>
        <li>The link is secret but has no passcode (the Calendar app can't type one). It only works through your Tailscale or home Wi-Fi, and you can switch to a new link any time.</li>
      </ul>
    </details>`;
  if (!f.enabled) {
    body.innerHTML = `
      <p>Put Daybook in your iPhone's Calendar app, with alerts before exams, appointments and deadlines and when work sessions start. These alerts <b>work even when this computer is off</b>.</p>
      ${about}
      ${f.phone_access ? '' : '<p class="hint">Turn on <b>Phone access</b> above first. Your iPhone fetches the calendar the same way it opens Daybook.</p>'}
      <button class="btn btn-primary" data-a="feed-on" ${f.phone_access ? '' : 'disabled'}>Set up iPhone calendar</button>`;
    return;
  }
  const links = f.links.length ? f.links.map((l, i) => `
      <div class="addr ${i ? 'addr-alt' : ''}">
        ${l.qr && !i ? `<div class="qr">${l.qr}</div>` : ''}
        <div><div class="small muted">${esc(l.label)}${!i ? ' — <b>use this one</b>' : ''}</div>
          <div class="addr-url">${esc(l.page)}</div></div>
      </div>`).join('')
    : `<p class="error-text">${f.reachable ? "Couldn't find this computer's network address." : 'Phone access is off, so your iPhone can\'t reach the calendar. Turn Phone access on above.'}</p>`;
  const status = f.last_fetch
    ? `<p class="small">✓ Your phone last updated ${agoText(f.last_fetch)} and has ${f.alarms} upcoming alert${f.alarms === 1 ? '' : 's'}.</p>`
    : '<p class="small muted">Waiting for your iPhone to subscribe…</p>';
  body.innerHTML = `
    <ol class="steps">
      <li>Make sure Tailscale is on on your iPhone.</li>
      <li>Point the iPhone camera at the code and open the link in Safari.</li>
      <li>Tap <b>Subscribe in Calendar</b> and follow the steps there. <b>Turn OFF "Remove Alerts"</b> or the alerts won't go off.</li>
    </ol>
    <div class="addrs">${links}</div>
    ${status}
    <div class="sys-block notify-prefs">
      <label class="check"><input type="checkbox" data-f="soon_on" ${f.soon_on ? 'checked' : ''}> Alert 1 hour before tests, appointments and events · 2 hours before timed deadlines</label>
      <label class="check"><input type="checkbox" data-f="daybefore_on" ${f.daybefore_on ? 'checked' : ''}> Alert the evening before (${eve}) for every exam, and for deadlines with no time</label>
      <label class="check"><input type="checkbox" data-f="sessions_on" ${f.sessions_on ? 'checked' : ''}> Alert when a planned work session starts</label>
      ${f.notify_enabled ? `<label class="check"><input type="checkbox" data-f="replaces_ntfy" ${f.replaces_ntfy ? 'checked' : ''}> <b>Avoid doubles:</b> skip ntfy reminders that my iPhone calendar already has
        <span class="muted small">(only once you've checked an alert shows on your iPhone. The morning and evening summaries still come through ntfy. Anything changed since the phone last updated still gets an ntfy reminder.)</span></label>` : ''}
    </div>
    <p class="hint">The evening-before time follows the evening time in Phone notifications.</p>
    ${about}
    <div class="btn-row">
      <button class="btn btn-sm btn-ghost" data-a="feed-newlink">Switch to a new link</button>
      <button class="btn btn-sm btn-danger-ghost" data-a="feed-off">Turn off</button>
    </div>`;
}

function fmtEvening(hhmm) {
  const [h, m] = (hhmm || '19:00').split(':').map(Number);
  return `${h % 12 || 12}${m ? ':' + String(m).padStart(2, '0') : ''} ${h >= 12 ? 'PM' : 'AM'}`;
}

async function setFeed(patch, msg) {
  try {
    feed = await api('/api/calfeed', { method: 'POST', body: patch });
    if (msg) toast(msg, 'success');
  } catch (err) { toast(err.message, 'error'); }
  drawFeed();
}

// ------------------------------------------------------------------ phone notifications (ntfy)

let notify = null;

async function loadNotify() {
  try {
    notify = await api('/api/notify');
    drawNotify();
  } catch (err) {
    const body = root.querySelector('.notify-body');
    if (body) body.innerHTML = `<p class="error-text">${esc(err.message)}</p>`;
  }
}

function drawNotify() {
  const body = root.querySelector('.notify-body');
  if (!body || !notify) return;
  const n = notify;
  root.querySelector('#notify-card h2').innerHTML = `🔔 Phone notifications ${n.notify_enabled ? '<span class="pill pill-live">On</span>' : '<span class="pill">Off</span>'}`;
  const about = `
    <details class="more-help"><summary>How this works and what it shares</summary>
      <ul>
        <li>Notifications are delivered by <b>ntfy</b>, a free notification app (iPhone and Android), through its public relay at ntfy.sh. They reach your phone anywhere, even on mobile data.</li>
        <li>Daybook sends to your own private channel with a long random name. Anyone who knew that name could read the messages, so don't share it. You can switch to a new channel any time.</li>
        <li>Normal mode includes titles, times and course names (for example "In 45 min: Exam #3 · ISE 4210"). <b>Private mode</b> sends only counts (for example "2 things today, 1 deadline soon"), with no titles.</li>
        <li>Your computer sends them, so it must be on and Daybook running (turn on auto-start in <i>This computer</i>). If it was asleep, reminders that are still relevant go out when it wakes.</li>
        <li>Nothing else is sent: no notes, files, API key or Canvas link.</li>
      </ul>
    </details>`;
  if (!n.notify_enabled) {
    body.innerHTML = `
      <p>Get a morning summary of your day, a heads-up the evening before tests and deadlines, and a nudge when it's time to start a planned work session.</p>
      ${about}
      <button class="btn btn-primary" data-a="notify-on">Set up notifications</button>`;
    return;
  }
  body.innerHTML = `
    <ol class="steps">
      <li>Install the free <b>ntfy</b> app:
        <a href="https://apps.apple.com/app/ntfy/id1625396347" target="_blank" rel="noopener">iPhone</a> ·
        <a href="https://play.google.com/store/apps/details?id=io.heckel.ntfy" target="_blank" rel="noopener">Android</a>. Allow notifications when it asks.</li>
      <li>In the app, tap <b>+</b> (Subscribe to topic) and enter this topic name exactly:
        <div class="topic"><code>${esc(n.notify_topic)}</code> <button class="btn btn-sm" data-a="copy-topic">Copy</button></div>
        <span class="muted small">Or scan the code with your phone's camera to open it.</span>
        ${n.qr ? `<div class="qr qr-small">${n.qr}</div>` : ''}</li>
      <li>Tap <b>Send a test</b> below. It should pop up on your phone within a few seconds.</li>
    </ol>
    <div class="btn-row">
      <button class="btn btn-primary btn-sm" data-a="notify-test" data-what="test">Send a test</button>
      <button class="btn btn-sm" data-a="notify-test" data-what="morning">Send today's summary now</button>
      <button class="btn btn-sm" data-a="notify-test" data-what="evening">Send tomorrow's heads-up now</button>
    </div>

    <div class="sys-block notify-prefs">
      <label class="check"><input type="checkbox" checked disabled> Morning summary at <input type="time" data-n="morning" value="${esc(n.notify_morning)}"></label>
      <label class="check"><input type="checkbox" data-n="evening_on" ${n.notify_evening_on ? 'checked' : ''}> Evening heads-up about tomorrow at <input type="time" data-n="evening" value="${esc(n.notify_evening)}"></label>
      <label class="check"><input type="checkbox" data-n="soon_on" ${n.notify_soon_on ? 'checked' : ''}> 1 hour before tests, appointments and events · 2 hours before timed deadlines</label>
      <label class="check"><input type="checkbox" data-n="sessions_on" ${n.notify_sessions_on ? 'checked' : ''}> When a planned work session starts</label>
      <label class="check"><input type="checkbox" data-n="private" ${n.notify_private ? 'checked' : ''}> <b>Private mode</b> — counts only, no titles</label>
    </div>
    ${n.click_url ? `<p class="hint">Tapping a notification opens Daybook at ${esc(n.click_url)}.</p>` : '<p class="hint">Tip: turn on Phone access so tapping a notification opens Daybook.</p>'}
    ${about}
    <div class="btn-row">
      <button class="btn btn-sm btn-ghost" data-a="notify-newtopic">Switch to a new private channel</button>
      <button class="btn btn-sm btn-danger-ghost" data-a="notify-off">Turn off notifications</button>
    </div>`;
}

async function setNotify(patch, msg) {
  try {
    notify = await api('/api/notify', { method: 'POST', body: patch });
    if (msg) toast(msg, 'success');
    await loadAll(); emit('settings');
  } catch (err) { toast(err.message, 'error'); }
  drawNotify();
  loadFeed();
}

// ------------------------------------------------------------------ this computer: auto-start, backups, stop

let system = null;

async function loadSystem() {
  try {
    system = await api('/api/system');
    drawSystem();
  } catch (err) {
    const body = root.querySelector('.system-body');
    if (body) body.innerHTML = `<p class="error-text">${esc(err.message)}</p>`;
  }
}

function drawSystem() {
  const body = root.querySelector('.system-body');
  if (!body || !system) return;
  const b = system.backups;
  const last = b.last ? new Date(b.last).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'not yet';
  body.innerHTML = `
    <p>${system.background
      ? '🟢 Running in the background (no window).'
      : '🟢 Running in the <b>start.bat</b> window. Closing that window stops Daybook.'}</p>

    ${system.windows ? `
    <div class="sys-block">
      <label class="check"><input type="checkbox" data-sys="autostart" ${system.autostart ? 'checked' : ''}>
        <b>Start Daybook automatically when I sign in to Windows</b></label>
      <details class="more-help" ${system.autostart ? '' : 'open'}><summary>What this does and what it changes</summary>
        <ul>
          <li>Adds a shortcut named <b>Daybook</b> to your Windows <i>Startup</i> folder. Each time you sign in, Daybook starts quietly in the background. No black window, and no need to run start.bat.</li>
          <li>Your phone, Canvas syncing, backups and notifications then work whenever this computer is on and you're signed in.</li>
          <li>It uses roughly 40–60 MB of memory and almost no processor time while idle, so sign-in isn't noticeably slower.</li>
          <li>If phone access is on, Daybook can be reached (with your passcode) over your Wi-Fi or Tailscale whenever the computer is on, not only when you've opened it.</li>
          <li>The computer still has to be awake. While it's asleep or off, nothing runs (reminders are sent when it wakes up, if still relevant).</li>
          <li>With no window, you stop or restart it from this card. Messages go to <code>data\\daybook.log</code>.</li>
          <li>To undo, untick this box. It's also listed in Task Manager → Startup apps (as "pythonw").</li>
        </ul>
      </details>
    </div>` : ''}

    <div class="sys-block">
      <b>Daily backups</b>
      <p class="small muted">Every day, Daybook copies your items, settings and attached files into <code>data\\backups\\&lt;date&gt;</code> and keeps the last 14 days.</p>
      <p class="small">Last backup: <b>${esc(last)}</b> · ${b.count} day${b.count === 1 ? '' : 's'} kept${b.oldest ? ` (since ${esc(b.oldest)})` : ''}</p>
      ${b.cloud_available ? `
        <label class="check"><input type="checkbox" data-sys="backup_cloud" ${b.cloud_enabled ? 'checked' : ''}> Also keep a copy of my items in <b>${esc(b.cloud_name)}</b></label>
        <p class="hint">Protects your planner if this computer breaks or is lost. Only your items go there, never your settings, API key, Canvas link or passcode. This is your school OneDrive, so move the copies somewhere else before you graduate.</p>` : ''}
      <div class="btn-row">
        <button class="btn btn-sm" data-a="sys-backup">Back up now</button>
        <button class="btn btn-sm" data-a="sys-open" data-which="backups">Open backups folder</button>
        ${b.cloud_enabled ? '<button class="btn btn-sm" data-a="sys-open" data-which="cloud">Open OneDrive copy</button>' : ''}
      </div>
      <p class="hint" style="margin-top:.5rem">To restore: <b>Import &amp; export → Restore from backup…</b> and pick <code>items.json</code> from a dated folder.</p>
    </div>

    <div class="btn-row">
      ${system.background ? '<button class="btn btn-sm" data-a="sys-restart">↻ Restart Daybook</button>' : ''}
      <button class="btn btn-sm btn-danger-ghost" data-a="sys-stop">Stop Daybook</button>
    </div>`;
}

async function setSystem(patch) {
  try {
    system = await api('/api/system', { method: 'POST', body: patch });
    if ('autostart' in patch) toast(patch.autostart ? 'Daybook will start automatically when you sign in ✓' : 'Auto-start turned off', 'success');
    if ('backup_cloud' in patch) toast(patch.backup_cloud ? 'Items will also be copied to OneDrive ✓' : 'OneDrive copy turned off', 'success');
  } catch (err) { toast(err.message, 'error', 7000); }
  drawSystem();
}

function showStopped(msg) {
  document.querySelector('main').innerHTML = `<div class="card empty"><h2>${msg}</h2>
    <p>Run <b>start.bat</b> (or sign out and back in, if auto-start is on) to start it again.</p></div>`;
}

async function restartDaybook() {
  await api('/api/restart', { method: 'POST', body: {} });
  document.querySelector('main').innerHTML = '<div class="card empty"><div class="loading" style="justify-content:center"><span class="spinner"></span> Restarting Daybook…</div></div>';
  const until = Date.now() + 40000;
  await new Promise((r) => setTimeout(r, 2500));
  while (Date.now() < until) {
    try { await api('/api/system'); location.reload(); return; } catch { /* not back yet */ }
    await new Promise((r) => setTimeout(r, 1000));
  }
  showStopped("Daybook didn't come back on its own");
}

// ------------------------------------------------------------------ Canvas

function canvasCard(s) {
  const last = s.canvas_last_sync ? new Date(s.canvas_last_sync).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' }) : 'never';
  if (s.canvas_connected) {
    return `<div class="card" id="canvas-card">
      <h2>🎓 Canvas <span class="pill pill-live">Connected</span></h2>
      <p>Your Canvas assignments, quizzes and due dates come in automatically from <b>${esc(s.canvas_feed_hint)}</b>.
        Daybook checks for changes every 3 hours and whenever you open it.</p>
      <p class="muted small">Last sync: ${esc(last)}${s.canvas_last_result ? ` — ${esc(s.canvas_last_result)}` : ''}</p>
      <p class="hint">Your checkmarks, prep steps and bring-lists are kept when Canvas changes a due date.</p>
      ${s.canvas_courses?.length ? `
      <div class="course-toggles">
        <div class="small"><b>Show these Canvas calendars</b> <span class="muted">(untick to hide one, like club or office calendars)</span></div>
        ${s.canvas_courses.map((c) => `<label class="check"><input type="checkbox" data-course="${esc(c)}" ${(s.canvas_hidden || []).includes(c) ? '' : 'checked'}> ${esc(c)}</label>`).join('')}
      </div>` : ''}
      <div class="btn-row">
        <button class="btn btn-primary" data-a="canvas-sync">↻ Sync now</button>
        ${s.is_local ? '<button class="btn btn-danger-ghost" data-a="canvas-disconnect">Disconnect</button>' : ''}
      </div>
    </div>`;
  }
  if (!s.is_local) {
    return `<div class="card" id="canvas-card"><h2>🎓 Canvas</h2>
      <p class="muted">Connect Canvas from Settings on your computer.</p></div>`;
  }
  return `<form class="card" id="canvas-card" data-form="canvas">
    <h2>🎓 Canvas</h2>
    <p>Pull in every assignment, quiz and due date from Canvas and keep them updated automatically. No AI needed.</p>
    <ol class="steps">
      <li>Log in to Canvas in your web browser (on a computer).</li>
      <li>Click <b>Calendar</b> in the left menu.</li>
      <li>At the bottom of the right-hand column, click <b>Calendar Feed</b>.</li>
      <li>Copy the link it shows and paste it below.</li>
    </ol>
    <label class="field"><span>Canvas Calendar Feed link</span>
      <input name="url" autocomplete="off" placeholder="https://yourschool.instructure.com/feeds/calendars/user_….ics"></label>
    <p class="hint">Treat this link like a password: anyone with it can see your Canvas calendar. It's stored only on this computer.</p>
    <button class="btn btn-primary" type="submit">Connect Canvas</button>
  </form>`;
}

// ------------------------------------------------------------------ other calendars (Outlook, Google, ...)

function calendarsCard(s) {
  const cals = s.calendars || [];
  const when = (iso) => (iso ? new Date(iso).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' }) : 'never');
  const list = cals.map((c) => `
    <div class="sys-block" data-cal="${esc(c.id)}">
      <div class="row tight" style="justify-content:space-between;align-items:center">
        <b>📆 ${esc(c.name)}</b> <span class="muted small">${esc(c.host)}</span>
      </div>
      <p class="muted small">Last sync: ${esc(when(c.last_sync))}${c.last_result ? ` — ${esc(c.last_result)}` : ''}</p>
      ${c.last_error ? `<p class="error-text small">⚠️ ${esc(c.last_error)}</p>` : ''}
      ${s.is_local ? `
      <label class="check"><input type="checkbox" data-calremind="${esc(c.id)}" ${c.remind ? 'checked' : ''}>
        Remind me about these too (ntfy and iPhone calendar alerts)
        <span class="muted small">— leave off if ${esc(c.name)} already reminds you on your phone</span></label>` : ''}
      <div class="btn-row">
        <button class="btn btn-sm" data-a="cal-sync">↻ Sync now</button>
        ${s.is_local ? '<button class="btn btn-sm btn-ghost" data-a="cal-rename">Rename</button><button class="btn btn-sm btn-danger-ghost" data-a="cal-remove">Remove</button>' : ''}
      </div>
    </div>`).join('');
  const help = `
    <details class="more-help"><summary>How to get the link from Outlook (Mizzou email)</summary>
      <ol>
        <li>Go to <a href="https://outlook.office.com/calendar" target="_blank" rel="noopener">outlook.office.com</a> and sign in.</li>
        <li>⚙️ Settings → <b>Calendar</b> → <b>Shared calendars</b> → <b>Publish a calendar</b>.</li>
        <li>Choose <b>Calendar</b> and <b>Can view all details</b>, click <b>Publish</b>, and copy the <b>ICS</b> link.</li>
      </ol>
    </details>
    <details class="more-help"><summary>Google Calendar, work schedules and others</summary>
      <ul>
        <li><b>Google:</b> calendar.google.com → ⚙️ Settings → click the calendar on the left → <b>Integrate calendar</b> → copy <b>Secret address in iCal format</b>.</li>
        <li><b>Apple iCloud:</b> Calendar app → right-click the calendar → <b>Share</b> → <b>Public calendar</b> → copy the link.</li>
        <li>Anything else that offers an "ICS", "iCal" or "subscribe" link works too (work schedules, sports teams, campus events).</li>
      </ul>
    </details>`;
  return `<div class="card" id="cals-card">
    <h2>📆 Other calendars ${cals.length ? `<span class="pill pill-live">${cals.length} connected</span>` : ''}</h2>
    <p>Bring in Outlook, Google or any calendar with an ICS link. Daybook checks it every hour, keeps the next 6 months in sync,
      and counts those events as busy time when <b>Plan it</b> and <b>Ask</b> schedule your work. It's read-only: changes are made in that calendar.</p>
    ${list}
    ${s.is_local ? `
    <form data-form="calendar" class="stack">
      <div class="row">
        <label class="field" style="max-width:10rem"><span>Name</span><input name="name" placeholder="Outlook" maxlength="60"></label>
        <label class="field grow"><span>Calendar link (ICS)</span><input name="url" autocomplete="off" placeholder="https://outlook.office365.com/owa/calendar/…/calendar.ics"></label>
      </div>
      <button class="btn btn-primary" type="submit">Connect calendar</button>
    </form>
    <p class="hint">Treat the link like a password: anyone with it can see that calendar. It's stored only on this computer.</p>
    ${help}` : '<p class="muted small">Connect calendars from Settings on your computer.</p>'}
  </div>`;
}

async function calendarAction(id, body, okMsg) {
  try {
    const r = await api(`/api/calendars/${id}`, { method: 'POST', body });
    await loadAll(); emit(); emit('settings');
    const x = r.result;
    if (okMsg) toast(typeof okMsg === 'function' ? okMsg(x) : okMsg, 'success');
  } catch (err) { toast(err.message, 'error', 7000); }
  renderSettings();
}

async function canvasSync(btn) {
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner"></span> Syncing…'; }
  try {
    const r = await api('/api/canvas/sync', { method: 'POST', body: {} });
    await loadAll(); emit(); emit('settings');
    toast(r.added || r.updated || r.removed ? `Canvas: ${r.added} new, ${r.updated} updated${r.removed ? `, ${r.removed} removed` : ''}` : 'Canvas is up to date ✓', 'success');
  } catch (err) { toast(err.message, 'error', 7000); }
  renderSettings();
}

// ------------------------------------------------------------------ phone access

let phone = null;

async function loadPhone() {
  try {
    phone = await api('/api/phone');
    drawPhone();
  } catch (err) {
    const body = root.querySelector('.phone-body');
    if (body) body.innerHTML = `<p class="error-text">${esc(err.message)}</p>`;
  }
}

function drawPhone(switching = false) {
  const body = root.querySelector('.phone-body');
  if (!body || !phone) return;
  const p = phone;
  root.querySelector('#phone-card h2').innerHTML =
    `📱 Phone access ${p.enabled ? '<span class="pill pill-live">On</span>' : '<span class="pill">Off</span>'}`;
  if (switching) {
    body.innerHTML = '<div class="loading"><span class="spinner"></span> Switching… If Windows asks whether to allow Python on your network, click <b>Allow</b>.</div>';
    return;
  }
  const passForm = `
    <form data-form="passcode" class="row">
      <label class="field grow"><span>${p.has_passcode ? 'Change passcode' : 'Choose a passcode (at least 6 characters)'}</span>
        <input name="passcode" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="${p.has_passcode ? 'New passcode' : 'Something you will remember'}"></label>
      <button class="btn" type="submit">${p.has_passcode ? 'Change' : 'Save passcode'}</button>
    </form>`;
  if (!p.enabled) {
    body.innerHTML = `
      <p>Open Daybook on your phone. Your computer needs to be on, with Daybook running.</p>
      ${p.has_passcode ? '<p class="small">Passcode is set ✓</p>' : ''}
      ${passForm}
      <button class="btn btn-primary" data-a="phone-on" ${p.has_passcode ? '' : 'disabled'}>Turn on phone access</button>
      ${p.has_passcode ? '' : '<p class="hint" style="margin-top:.5rem">Set a passcode first, so only you can get in.</p>'}`;
    return;
  }
  const addrs = p.addresses.length ? p.addresses.map((a, i) => `
      <div class="addr ${i ? 'addr-alt' : ''}">
        ${a.qr ? `<div class="qr">${a.qr}</div>` : ''}
        <div>
          <div class="small muted">${esc(a.label)}</div>
          <div class="addr-url">${esc(a.url)}</div>
        </div>
      </div>`).join('')
    : '<p class="error-text">Couldn\'t find this computer\'s network address. Is it connected to Wi-Fi?</p>';
  const ts = p.tailscale || {};
  const secure = !ts.installed ? '' : ts.url ? `
    <div class="sys-block">
      <b>🔒 Secure address is on</b>
      <p class="small">Use <b>${esc(ts.url)}</b> (the top code below) on your iPhone. Because it's https, your phone keeps a saved copy of Daybook,
        so it still opens and shows your schedule when this computer is off (view only). If your Home Screen icon uses an older
        <code>http://</code> address, delete it and add Daybook to the Home Screen again from this one. You'll need to sign in once more.</p>
      <button class="btn btn-sm btn-ghost" data-a="secure-off">Turn off secure address</button>
    </div>` : `
    <div class="sys-block">
      <b>🔒 Recommended: turn on the secure address</b>
      <p class="small">Gives Daybook a private https address on your Tailscale (<code>https://${esc(ts.dns || 'your-computer')}</code>). With it, Daybook on your
        phone <b>opens even when this computer is off</b> (a saved copy, view only), and your iPhone stops warning about SSL.
        Only your own Tailscale devices can reach it, and you still need your passcode.</p>
      <details class="more-help"><summary>What this changes</summary><ul>
        <li>It runs <code>tailscale serve</code>, which tells the Tailscale app on this computer to pass https requests for this address to Daybook. It stays on after restarts. Turn it off here any time.</li>
        <li>The first time, Tailscale asks you to allow "HTTPS certificates" for your account (one click on their website). This puts your computer's Tailscale name in public certificate records (just the name, nothing else).</li>
        <li>Nothing is opened to the internet. Only devices signed in to your Tailscale can connect.</li>
      </ul></details>
      ${secureApproval ? `<div class="notice">Tailscale needs your OK once: <a href="${esc(secureApproval)}" target="_blank" rel="noopener">open this Tailscale page</a>, click <b>Enable</b>, then press the button below again.</div>` : ''}
      <button class="btn btn-sm btn-primary" data-a="secure-on">${secureApproval ? 'I enabled it, try again' : 'Turn on secure address'}</button>
    </div>`;
  body.innerHTML = `
    ${secure}
    <ol class="steps">
      <li>Connect your phone to the <b>same Wi-Fi</b> as this computer (or turn on Tailscale on your phone).</li>
      <li>Point your phone's camera at the code (or type the address into Safari or Chrome).</li>
      <li>Enter your passcode.</li>
      <li>Put it on your home screen. iPhone: Share → <b>Add to Home Screen</b>. Android: ⋮ menu → <b>Add to Home screen</b>.</li>
    </ol>
    <div class="addrs">${addrs}</div>
    <details class="more-help"><summary>Phone won't connect?</summary>
      <ul>
        <li>Make sure the phone is on the same Wi-Fi (not mobile data).</li>
        <li>Windows may be blocking it. Open <b>Windows Security → Firewall &amp; network protection → Allow an app through firewall</b>, find <b>Python</b>, and tick <b>Private</b>.</li>
        <li>Your Wi-Fi must be a <b>Private network</b> in Windows (Settings → Network &amp; internet → Wi-Fi → your network).</li>
        <li>School and public Wi-Fi often block devices from reaching each other. Use Tailscale (below) instead.</li>
      </ul>
    </details>
    <details class="more-help"><summary>Use it away from home (school, mobile data)</summary>
      <p class="small">Install the free <b>Tailscale</b> app on this computer and on your phone, and sign in to the same account on both.
        A "Tailscale" address will then appear above. It works from anywhere and is encrypted. Your computer still needs to be on.</p>
    </details>
    ${passForm}
    <div class="btn-row">
      <button class="btn btn-danger-ghost" data-a="phone-off">Turn off phone access</button>
      ${p.phones_signed_in ? `<button class="btn btn-ghost" data-a="phone-signout">Sign out all phones (${p.phones_signed_in})</button>` : ''}
    </div>`;
}

const pause = (ms) => new Promise((res) => setTimeout(res, ms));

async function setPhone(enabled) {
  try {
    phone = await api('/api/phone', { method: 'POST', body: { enabled } });
    if (phone.restarting) {
      drawPhone(true);
      // Daybook is re-opening itself on the network. Wait until it's back.
      const until = Date.now() + 40000;
      await pause(1500);
      while (Date.now() < until) {
        try {
          phone = await api('/api/phone');
          if (phone.listening_all === enabled) break;
        } catch { /* still restarting */ }
        await pause(1000);
      }
      if (enabled && !phone.listening_all) {
        toast("Couldn't open the network connection. Close Daybook and run start.bat again.", 'error', 8000);
      }
    }
    toast(enabled ? 'Phone access is on 📱' : 'Phone access is off', 'success');
  } catch (err) { toast(err.message, 'error'); }
  drawPhone();
  loadFeed();
}

async function onSubmit(e) {
  e.preventDefault();
  const form = e.target;
  const kind = form.dataset.form;
  try {
    if (kind === 'profile') {
      await saveSettings({
        name: form.elements.namedItem('name').value.trim(), units: form.units.value,
        week_starts_monday: form.week_starts_monday.value === '1',
      });
      localStorage.removeItem('daybook.weather');
      toast('Saved', 'success');
      renderSettings();
    }
    if (kind === 'ai') {
      const patch = { model: form.model.value, auto_briefing: form.auto_briefing.checked,
        week_plan_on: form.week_plan_on.checked, week_plan_time: form.week_plan_time.value || '18:00' };
      for (const [k] of TASKS) patch[k] = form.elements.namedItem(k).value;
      const key = (form.elements.namedItem('api_key')?.value || '').trim();
      if (key) {
        if (!key.startsWith('sk-ant-')) return toast("That doesn't look like an Anthropic API key (they start with sk-ant-).", 'error');
        patch.api_key = key;
      }
      await saveSettings(patch);
      renderSettings();
      if (key) await testKey(); else toast('Saved', 'success');
    }
    if (kind === 'calendar') {
      const btn = form.querySelector('button[type="submit"]');
      btn.disabled = true; btn.innerHTML = '<span class="spinner"></span> Connecting…';
      try {
        const r = await api('/api/calendars', { method: 'POST', body: { url: form.url.value, name: form.elements.namedItem('name').value } });
        await loadAll(); emit(); emit('settings');
        const x = r.result;
        toast(`Connected: ${x.added} events added${x.duplicates ? `, ${x.duplicates} you already had` : ''}`, 'success', 5000);
        renderSettings();
      } catch (err) { toast(err.message, 'error', 7000); btn.disabled = false; btn.textContent = 'Connect calendar'; }
      return;
    }
    if (kind === 'passcode') {
      const code = form.passcode.value.trim();
      if (code.length < 6) return toast('Use at least 6 characters.', 'error');
      phone = await api('/api/phone', { method: 'POST', body: { passcode: code } });
      toast(phone.enabled ? 'Passcode changed. Phones will need to sign in again.' : 'Passcode saved ✓', 'success');
      drawPhone();
    }
    if (kind === 'canvas') {
      const btn = form.querySelector('button[type="submit"]');
      btn.disabled = true; btn.innerHTML = '<span class="spinner"></span> Connecting…';
      try {
        const r = await api('/api/canvas', { method: 'POST', body: { url: form.url.value.trim() } });
        await loadAll(); emit(); emit('settings');
        toast(`Canvas connected ✓ ${r.added} item${r.added === 1 ? '' : 's'} added`, 'success', 5000);
        renderSettings();
      } catch (err) {
        btn.disabled = false; btn.textContent = 'Connect Canvas';
        throw err;
      }
    }
    if (kind === 'city') {
      const q = form.city.value.trim();
      if (!q) return;
      const box = root.querySelector('.city-results');
      box.innerHTML = '<div class="loading"><span class="spinner"></span> Searching…</div>';
      const results = await searchCity(q);
      box.innerHTML = results.length
        ? results.map((r, i) => `<button class="city" data-city="${i}">${esc(r.name)}</button>`).join('')
        : '<p class="muted small">No matches. Try just the city name.</p>';
      box._results = results;
    }
  } catch (err) { toast(err.message, 'error'); }
}

async function testKey() {
  const btn = root.querySelector('[data-a="test"]');
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner"></span> Testing…'; }
  try {
    const r = await api('/api/test-key', { method: 'POST', body: {} });
    toast(`Connected to Claude ✓ (test cost ${money(r.usage.est_cost_usd)})`, 'success');
  } catch (err) {
    toast(err.message, 'error', 8000);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Test connection'; }
  }
}

async function setHiddenCourses() {
  const boxes = [...root.querySelectorAll('[data-course]')];
  boxes.forEach((b) => { b.disabled = true; });
  const hidden = boxes.filter((b) => !b.checked).map((b) => b.dataset.course);
  try {
    const r = await api('/api/canvas/courses', { method: 'POST', body: { hidden } });
    await loadAll(); emit(); emit('settings');
    toast(`Updated: ${r.added} added, ${r.removed} hidden`, 'success');
  } catch (err) { toast(err.message, 'error'); }
  renderSettings();
}

function onChange(e) {
  if (e.target.dataset.course !== undefined) { setHiddenCourses(); return; }
  if (e.target.dataset.n) {
    const k = e.target.dataset.n;
    setNotify({ [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }, 'Saved');
    return;
  }
  if (e.target.dataset.calremind) {
    calendarAction(e.target.dataset.calremind, { remind: e.target.checked },
      e.target.checked ? 'Reminders on for this calendar' : 'Reminders off for this calendar');
    return;
  }
  if (e.target.dataset.sys) { setSystem({ [e.target.dataset.sys]: e.target.checked }); return; }
  if (e.target.dataset.f) { setFeed({ [e.target.dataset.f]: e.target.checked }, 'Saved. Your iPhone picks this up next time it updates.'); return; }
  const which = e.target.dataset.file;
  if (!which || !e.target.files.length) return;
  const file = e.target.files[0];
  e.target.value = '';
  if (which === 'ics') {
    location.hash = '#add';
    attachFiles([file]).then(() => toast('Calendar file attached — press Understand to review it.', 'info'));
  }
  if (which === 'restore') restore(file);
}

async function restore(file) {
  try {
    const data = JSON.parse(await file.text());
    const items = Array.isArray(data) ? data : data.items;
    if (!(await confirmDialog(`Restore ${items?.length ?? 0} items from this backup? Items with the same ID will be overwritten.`, 'Restore'))) return;
    const r = await api('/api/restore', { method: 'POST', body: { items } });
    await loadAll(); emit();
    toast(`Restored ${r.count} items`, 'success');
  } catch (err) { toast(err.message || "Couldn't read that file.", 'error'); }
}

async function onClick(e) {
  const city = e.target.closest('[data-city]');
  if (city) {
    const loc = root.querySelector('.city-results')._results[+city.dataset.city];
    await saveSettings({ location: loc });
    localStorage.removeItem('daybook.weather');
    toast(`Weather location set to ${loc.name}`, 'success');
    renderSettings();
    return;
  }
  const a = e.target.closest('[data-a]')?.dataset.a;
  if (!a) return;
  try {
    if (a === 'locate') {
      const loc = await currentPosition();
      await saveSettings({ location: loc });
      localStorage.removeItem('daybook.weather');
      toast('Using your current location for weather', 'success');
      renderSettings();
    }
    if (a === 'test') await testKey();
    if (a === 'notify-on') await setNotify({ enabled: true }, 'Notifications on. Now set up the ntfy app on your phone.');
    if (a === 'notify-off') {
      if (await confirmDialog('Turn off phone notifications?', 'Turn off')) await setNotify({ enabled: false }, 'Notifications off');
    }
    if (a === 'notify-newtopic') {
      if (await confirmDialog("Switch to a new private channel? You'll need to subscribe to the new topic name in the ntfy app (and can delete the old one).", 'Switch')) {
        await setNotify({ new_topic: true }, 'New channel created. Subscribe to it in the ntfy app.');
      }
    }
    if (a === 'copy-topic') {
      try { await navigator.clipboard.writeText(notify.notify_topic); toast('Copied', 'success', 1500); } catch { toast('Select the topic name and copy it.', 'info'); }
    }
    if (a === 'notify-test') {
      const btn = e.target.closest('button');
      btn.disabled = true;
      try {
        await api('/api/notify/test', { method: 'POST', body: { what: btn.dataset.what } });
        toast('Sent! Check your phone.', 'success');
      } catch (err) { toast(err.message, 'error', 7000); }
      btn.disabled = false;
    }
    if (a === 'sys-backup') {
      system = await api('/api/backup-now', { method: 'POST', body: {} });
      drawSystem();
      toast('Backed up ✓', 'success');
    }
    if (a === 'sys-open') await api('/api/open-folder', { method: 'POST', body: { which: e.target.closest('[data-which]').dataset.which } });
    if (a === 'sys-restart') await restartDaybook();
    if (a === 'sys-stop') {
      if (await confirmDialog("Stop Daybook? Your phone, Canvas syncing and reminders won't work until it's started again.", 'Stop')) {
        await api('/api/quit', { method: 'POST', body: {} });
        showStopped('Daybook is stopped');
      }
    }
    const calId = e.target.closest('[data-cal]')?.dataset.cal;
    if (a === 'cal-sync') {
      const btn = e.target.closest('button'); btn.disabled = true; btn.innerHTML = '<span class="spinner"></span> Syncing…';
      await calendarAction(calId, { sync: true }, (x) => `Synced: ${x.added} new, ${x.updated} updated${x.removed ? `, ${x.removed} removed` : ''}`);
    }
    if (a === 'cal-rename') {
      const cur = (state.settings.calendars || []).find((c) => c.id === calId);
      const name = prompt('Name for this calendar (shown as the category on its events):', cur?.name || '');
      if (name && name.trim()) await calendarAction(calId, { name: name.trim() }, 'Renamed');
    }
    if (a === 'cal-remove') {
      if (await confirmDialog('Remove this calendar? Its events are taken out of Daybook (except ones you added work sessions to). Nothing changes in the calendar itself.', 'Remove')) {
        await calendarAction(calId, { remove: true }, (x) => `Removed (${x.removed} events taken out)`);
      }
    }
    if (a === 'history') openHistory();
    if (a === 'health-refresh') loadHealth();
    if (a === 'share-on') await setShare({ enabled: true }, 'Share link ready. Scan the code with your iPhone.');
    if (a === 'share-off') {
      if (await confirmDialog('Turn off iPhone Share? The Daybook shortcut on your phone will stop working (you can delete it in the Shortcuts app).', 'Turn off')) {
        await setShare({ enabled: false }, 'iPhone Share turned off');
      }
    }
    if (a === 'share-newlink') {
      if (await confirmDialog('Make a new link? The old one stops working. Open the new page on your iPhone and paste the new link into the Daybook shortcut.', 'New link')) {
        await setShare({ new_link: true }, 'New link ready. Update it in your shortcut.');
      }
    }
    if (a === 'secure-on') await setSecure(true, e.target.closest('button'));
    if (a === 'secure-off') {
      if (await confirmDialog('Turn off the secure address? Phones using the https address will stop connecting until you turn it back on.', 'Turn off')) await setSecure(false);
    }
    if (a === 'feed-on') await setFeed({ enabled: true }, 'Calendar link ready. Scan the code with your iPhone.');
    if (a === 'feed-off') {
      if (await confirmDialog('Turn off the iPhone calendar? The link stops working. Also delete the "Daybook" calendar on your iPhone (Settings → Apps → Calendar → Calendar Accounts → Subscribed Calendars) so old alerts don\'t go off.', 'Turn off')) {
        await setFeed({ enabled: false }, 'iPhone calendar link turned off');
      }
    }
    if (a === 'feed-newlink') {
      if (await confirmDialog('Make a new link? The old one stops working. Delete the old "Daybook" calendar on your iPhone, then subscribe again with the new code.', 'New link')) {
        await setFeed({ new_link: true }, 'New link ready. Subscribe again on your iPhone.');
      }
    }
    if (a === 'phone-on') await setPhone(true);
    if (a === 'phone-off') {
      if (await confirmDialog("Turn off phone access? Your phone won't be able to open Daybook until you turn it back on.", 'Turn off')) await setPhone(false);
    }
    if (a === 'phone-signout') {
      if (await confirmDialog("Sign out every phone? They'll need the passcode again.", 'Sign out')) {
        phone = await api('/api/phone/signout-all', { method: 'POST', body: {} });
        drawPhone();
        toast('All phones signed out', 'success');
      }
    }
    if (a === 'canvas-sync') await canvasSync(e.target.closest('button'));
    if (a === 'canvas-disconnect') {
      if (await confirmDialog('Disconnect Canvas? Items already brought in stay in your Daybook.', 'Disconnect')) {
        await api('/api/canvas/disconnect', { method: 'POST', body: {} });
        await loadAll(); emit('settings');
        toast('Canvas disconnected', 'success');
        renderSettings();
      }
    }
    if (a === 'remove-key') {
      if (await confirmDialog('Remove your saved API key? AI features will turn off.', 'Remove')) {
        await saveSettings({ api_key: '' });
        renderSettings();
      }
    }
    if (a === 'import-ics') root.querySelector('[data-file="ics"]').click();
    if (a === 'restore') root.querySelector('[data-file="restore"]').click();
    if (a === 'backup') {
      const data = await api('/api/backup');
      downloadFile(`daybook-backup-${todayYmd()}.json`, JSON.stringify(data, null, 2));
    }
    if (a === 'export-ics') {
      downloadFile(`daybook-${todayYmd()}.ics`, toICS(state.items), 'text/calendar');
    }
    if (a === 'wipe') {
      if (await confirmDialog(`Delete all ${state.items.length} items? A backup copy is kept in the data folder.`, 'Delete everything')) {
        await api('/api/items/delete-all', { method: 'POST', body: {} });
        await loadAll(); emit();
        toast('All items deleted', 'success');
      }
    }
  } catch (err) { toast(err.message, 'error'); }
}

// ------------------------------------------------------------------ .ics export

function icsEsc(s) {
  return String(s || '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
}
function fold(line) {
  const out = [];
  while (line.length > 74) { out.push(line.slice(0, 74)); line = ' ' + line.slice(74); }
  out.push(line);
  return out.join('\r\n');
}
const d8 = (s) => s.replace(/-/g, '');
const t6 = (s) => s.replace(':', '') + '00';
const ICS_DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

function toICS(items) {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Daybook//Planner//EN', 'CALSCALE:GREGORIAN'];
  for (const it of items) {
    lines.push('BEGIN:VEVENT', `UID:${it.id}@daybook`, `DTSTAMP:${stamp}`);
    if (it.all_day || !it.start_time) {
      const last = it.end_date || it.date;
      const end = new Date(+last.slice(0, 4), +last.slice(5, 7) - 1, +last.slice(8, 10) + 1);
      const endStr = `${end.getFullYear()}${String(end.getMonth() + 1).padStart(2, '0')}${String(end.getDate()).padStart(2, '0')}`;
      lines.push(`DTSTART;VALUE=DATE:${d8(it.date)}`, `DTEND;VALUE=DATE:${endStr}`);
    } else {
      lines.push(`DTSTART:${d8(it.date)}T${t6(it.start_time)}`);
      if (it.end_time || it.end_date) lines.push(`DTEND:${d8(it.end_date || it.date)}T${t6(it.end_time || it.start_time)}`);
    }
    if (isRepeating(it)) {
      let rule = `RRULE:FREQ=${it.repeat.toUpperCase()}`;
      if (it.repeat === 'weekly' && it.repeat_days?.length) rule += `;BYDAY=${it.repeat_days.map((d) => ICS_DAYS[d]).join(',')}`;
      if (it.repeat_until) rule += `;UNTIL=${d8(it.repeat_until)}T235959`;
      lines.push(rule);
    }
    const prefix = it.type === 'assignment' || it.type === 'project' ? 'Due: ' : '';
    lines.push(fold(`SUMMARY:${icsEsc(prefix + it.title)}`));
    if (it.location) lines.push(fold(`LOCATION:${icsEsc(it.location)}`));
    const desc = [it.description, it.resources?.length ? `Bring: ${it.resources.join(', ')}` : ''].filter(Boolean).join('\n\n');
    if (desc) lines.push(fold(`DESCRIPTION:${icsEsc(desc)}`));
    if (it.category) lines.push(fold(`CATEGORIES:${icsEsc(it.category)}`));
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.join('\r\n');
}

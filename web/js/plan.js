// "✨ Plan it": AI reads the assignment + your notes + your files + your calendar,
// explains what's being asked, and fits work sessions into your free time.
import {
  state, api, esc, toast, openModal, getItem, updateItem, emit, asChange, fmtDateFull, fmtTime, diffDays, todayYmd, pad,
  money, TYPES, linkify, DAY_SHORT, parseYmd,
} from './core.js';
import { readAsBase64, maybeShrinkImage } from './add.js';

const PREFS_KEY = 'daybook.planPrefs';
const FILE_ACCEPT = 'image/*,.pdf,.eml,.docx,.txt,.md,.csv,.html,.htm';
let n = 0;

function loadPrefs() {
  try { return { day_start: '08:00', day_end: '22:00', max_minutes: '', ...JSON.parse(localStorage.getItem(PREFS_KEY) || '{}') }; }
  catch { return { day_start: '08:00', day_end: '22:00', max_minutes: '' }; }
}

const fmtSize = (b) => (b > 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
const fileIcon = (name) => ({ pdf: '📄', eml: '✉️', docx: '📝', png: '🖼️', jpg: '🖼️', jpeg: '🖼️', webp: '🖼️', gif: '🖼️' }[name.split('.').pop().toLowerCase()] || '📎');

export function openPlanner(itemOrId) {
  let it = getItem(typeof itemOrId === 'string' ? itemOrId : itemOrId.id);
  if (!it) return;
  const prefs = loadPrefs();
  let pending = [];   // new files not yet sent: { k, name, type, size, data }
  let result = null;  // { plan, usage }
  let busy = false;

  const t = TYPES[it.type] || TYPES.other;
  const days = diffDays(todayYmd(), it.date);
  const when = `${fmtDateFull(it.date)}${it.start_time ? ` at ${fmtTime(it.start_time)}` : ''}`;
  const dueWord = ['assignment', 'project'].includes(it.type) ? 'Due' : 'On';

  const { el, close } = openModal(`
    <div class="planner">
      <div class="modal-head">
        <h2>✨ Plan it</h2>
        <button type="button" class="icon-btn" data-a="close" aria-label="Close">✕</button>
      </div>
      <div class="plan-item" style="--c:${t.color}">
        <b>${esc(it.title)}</b>
        <div class="muted small">${it.category ? esc(it.category) + ' · ' : ''}${dueWord} ${esc(when)} · ${days < 0 ? 'already past' : days === 0 ? 'today' : `${days} day${days === 1 ? '' : 's'} left`}</div>
      </div>
      ${state.settings.ai_ready ? '' : '<div class="notice">Planning uses AI. Add a Claude API key in <a href="#settings">Settings</a> first. Anything you type or attach here is still saved on the item.</div>'}

      <label class="field full"><span>Tell Daybook about it <em>(the more you share, the better the plan)</em></span>
        <textarea name="context" rows="6" placeholder="Paste the instructions or rubric, or describe it in your own words. For example:
• It's a 6-page report on our digital twin model, team of 3, I'm doing sections 2–3
• Exam covers ch. 4–7, open notes, I'm weak on queueing theory
• I'm busy Friday night and want it done by Sunday">${esc(it.plan_context || '')}</textarea></label>

      <div class="field full"><span>Files <em>(instructions, rubric, study guide, slides, screenshots of Canvas…)</em></span>
        <div class="plan-files"></div>
        <div class="btn-row">
          <button type="button" class="btn btn-sm" data-a="pick">📎 Add files</button>
          <button type="button" class="btn btn-sm touch-only-inline" data-a="camera">📷 Take a photo</button>
          <span class="muted small desk-only-inline">or paste a screenshot here (Ctrl+V)</span>
        </div>
        <input type="file" hidden multiple data-plan-file accept="${FILE_ACCEPT}">
        <input type="file" hidden accept="image/*" capture="environment" data-plan-cam>
      </div>

      ${it.description ? `<details class="desc"><summary>Also included automatically: the details already on this item${it.source === 'canvas' ? ' (from Canvas)' : ''}</summary>
        <div>${linkify(esc(it.description.slice(0, 4000))).replace(/\n/g, '<br>')}</div></details>` : ''}

      <div class="row plan-prefs">
        <label class="field"><span>I can work from</span><input type="time" name="day_start" value="${esc(prefs.day_start)}"></label>
        <label class="field"><span>until</span><input type="time" name="day_end" value="${esc(prefs.day_end)}"></label>
        <label class="field"><span>Max minutes a day <em>(optional)</em></span><input type="number" name="max_minutes" min="0" step="15" value="${esc(prefs.max_minutes)}" placeholder="No limit"></label>
      </div>
      <p class="hint">Daybook looks at your classes, events and other deadlines and only schedules work in your free time.</p>

      <div class="modal-actions">
        <span class="spacer"></span>
        <button type="button" class="btn btn-primary" data-a="go">✨ ${it.plan ? 'Make a new plan' : 'Make my plan'}</button>
      </div>
      <div class="plan-result"></div>
    </div>`, { wide: true, onClose: () => document.removeEventListener('paste', onPaste) });

  const $ = (sel) => el.querySelector(sel);

  // ---------------------------------------------------------- files
  function drawFiles() {
    const saved = (it.files || []).map((f) => `
      <span class="file-chip" title="${esc(f.name)}">${fileIcon(f.name)} ${esc(f.name)} <small>${fmtSize(f.size)}</small>
        <button type="button" class="icon-btn" data-rm-saved="${f.id}" aria-label="Remove">✕</button></span>`);
    const fresh = pending.map((f) => `
      <span class="file-chip new" title="${esc(f.name)}">${fileIcon(f.name)} ${esc(f.name)} <small>new</small>
        <button type="button" class="icon-btn" data-rm-new="${f.k}" aria-label="Remove">✕</button></span>`);
    $('.plan-files').innerHTML = [...saved, ...fresh].join('') || '<span class="muted small">No files yet.</span>';
  }

  async function addFiles(list) {
    for (let f of list) {
      f = await maybeShrinkImage(f);
      if (f.size > 25 * 1024 * 1024) { toast(`${f.name} is too large (max 25 MB).`, 'error'); continue; }
      const name = f.name && f.name !== 'image.png' ? f.name : `screenshot-${new Date().toTimeString().slice(0, 8).replace(/:/g, '')}.png`;
      pending.push({ k: ++n, name, type: f.type || '', size: f.size, data: await readAsBase64(f) });
    }
    drawFiles();
  }

  function onPaste(e) {
    const files = [...(e.clipboardData?.files || [])];
    if (!files.length || !document.body.contains(el)) return;
    e.preventDefault();
    addFiles(files);
  }
  document.addEventListener('paste', onPaste);
  drawFiles();

  // ---------------------------------------------------------- run the planner
  const savePrefs = () => {
    const p = { day_start: $('[name="day_start"]').value || '08:00', day_end: $('[name="day_end"]').value || '22:00', max_minutes: $('[name="max_minutes"]').value };
    localStorage.setItem(PREFS_KEY, JSON.stringify(p));
    return p;
  };

  async function run() {
    if (busy) return;
    busy = true;
    const btn = $('[data-a="go"]');
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner"></span> Reading everything and planning…';
    const p = savePrefs();
    const now = new Date();
    try {
      const res = await api('/api/plan', {
        method: 'POST',
        body: {
          item_id: it.id,
          context: $('[name="context"]').value,
          files: pending.map(({ name, type, data }) => ({ name, type, data })),
          prefs: { day_start: p.day_start, day_end: p.day_end, max_minutes: +p.max_minutes || 0 },
          now: `${todayYmd()}T${pad(now.getHours())}:${pad(now.getMinutes())}`,
        },
      });
      pending = [];
      syncItem(res.item);
      result = res;
      result.plan.steps.forEach((s) => { s._k = ++n; s._inc = true; });
      drawResult();
      if (res.usage) toast(`Plan ready (${money(res.usage.est_cost_usd)})`, 'success', 2500);
    } catch (err) {
      // Your notes and files were saved even if the AI part failed.
      try { syncItem((await api('/api/items')).find((x) => x.id === it.id)); pending = []; } catch { /* ignore */ }
      toast(err.message, 'error', 7000);
    } finally {
      busy = false;
      btn.disabled = false;
      btn.textContent = '✨ Make a new plan';
      drawFiles();
    }
  }

  function syncItem(fresh) {
    if (!fresh) return;
    it = fresh;
    const i = state.items.findIndex((x) => x.id === fresh.id);
    if (i >= 0) state.items[i] = fresh;
    emit();
  }

  // ---------------------------------------------------------- show the plan
  function drawResult() {
    const pl = result.plan;
    const openSteps = (it.subtasks || []).filter((s) => !s.done).length;
    const total = pl.steps.filter((s) => s._inc).reduce((a, s) => a + (+s.minutes || 0), 0);
    $('.plan-result').innerHTML = `
      <div class="plan-out">
        <h3>What it's asking</h3>
        <p>${esc(pl.understanding)}</p>
        ${pl.requirements.length ? `<h3>Checklist</h3><ul class="req">${pl.requirements.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>` : ''}
        ${pl.notes_for_user ? `<div class="notice">⚠️ ${esc(pl.notes_for_user).replace(/\n/g, '<br>')}</div>` : ''}
        <h3>Your work sessions <span class="muted">· about ${Math.round(pl.estimated_hours * 10) / 10 || Math.round(total / 6) / 10} hours total · ${Math.round(total / 6) / 10} h scheduled</span></h3>
        <div class="plan-steps">${pl.steps.map(stepRow).join('') || '<p class="muted">No sessions suggested.</p>'}</div>
        ${pl.resources.length ? `<h3>Have ready</h3><div>${pl.resources.map((r) => `<span class="chip">${linkify(esc(r))}</span>`).join('')}</div>` : ''}
        ${pl.tips.length ? `<h3>Tips</h3><ul class="plain">${pl.tips.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
        ${pl.questions.length ? `<h3>Worth asking your instructor</h3><ul class="plain">${pl.questions.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
        ${openSteps ? `
        <div class="plan-mode">
          <label class="check"><input type="radio" name="mode" value="replace" checked> Replace my ${openSteps} unfinished step${openSteps === 1 ? '' : 's'}</label>
          <label class="check"><input type="radio" name="mode" value="add"> Add to them</label>
        </div>` : ''}
        <div class="modal-actions">
          <span class="spacer"></span>
          <button type="button" class="btn" data-a="close">Cancel</button>
          <button type="button" class="btn btn-primary" data-a="save">Save plan</button>
        </div>
      </div>`;
    $('.plan-result').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function stepRow(s) {
    const d = s.date ? parseYmd(s.date) : null;
    return `
      <div class="plan-step ${s._inc ? '' : 'excluded'}" data-k="${s._k}">
        <input type="checkbox" data-f="_inc" ${s._inc ? 'checked' : ''} aria-label="Include">
        <div class="plan-step-main">
          <input class="plan-step-title" data-f="title" value="${esc(s.title)}" aria-label="Session">
          <div class="plan-step-when">
            <span class="muted small">${d ? DAY_SHORT[d.getDay()] : ''}</span>
            <input type="date" data-f="date" value="${esc(s.date)}" aria-label="Date">
            <input type="time" data-f="start_time" value="${esc(s.start_time)}" aria-label="Start">
            <input type="number" data-f="minutes" value="${esc(s.minutes)}" min="5" step="5" aria-label="Minutes"><span class="muted small">min</span>
          </div>
          ${s.details ? `<div class="muted small">${esc(s.details)}</div>` : ''}
        </div>
      </div>`;
  }

  // ---------------------------------------------------------- save
  async function save() {
    const pl = result.plan;
    const mode = el.querySelector('input[name="mode"]:checked')?.value || 'replace';
    const fresh = getItem(it.id) || it;
    const chosen = pl.steps.filter((s) => s._inc && s.title.trim()).map((s) => ({
      title: s.title.trim(), date: s.date, time: s.start_time || '', minutes: +s.minutes || 0, details: s.details || '', done: false,
    }));
    const kept = mode === 'add' ? (fresh.subtasks || []) : (fresh.subtasks || []).filter((s) => s.done);
    const seen = new Set((fresh.resources || []).map((r) => r.toLowerCase()));
    const resources = [...(fresh.resources || []), ...pl.resources.filter((r) => !seen.has(r.toLowerCase()))];
    try {
      await asChange('plan', () => updateItem({
        ...fresh,
        subtasks: [...kept, ...chosen],
        resources,
        plan: {
          understanding: pl.understanding, requirements: pl.requirements, tips: pl.tips, questions: pl.questions,
          estimated_hours: pl.estimated_hours, generated_at: new Date().toISOString().slice(0, 16),
        },
      }));
      toast(`Plan saved: ${chosen.length} session${chosen.length === 1 ? '' : 's'} on your calendar ✓`, 'success');
      close();
    } catch (err) { toast(err.message, 'error'); }
  }

  // ---------------------------------------------------------- events
  el.addEventListener('click', async (e) => {
    if (e.target.type === 'file') return;
    const rmNew = e.target.closest('[data-rm-new]');
    if (rmNew) { pending = pending.filter((f) => f.k !== +rmNew.dataset.rmNew); drawFiles(); return; }
    const rmSaved = e.target.closest('[data-rm-saved]');
    if (rmSaved) {
      try {
        const r = await api(`/api/items/${it.id}/files/${rmSaved.dataset.rmSaved}`, { method: 'DELETE' });
        syncItem(r.item);
        drawFiles();
      } catch (err) { toast(err.message, 'error'); }
      return;
    }
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (a === 'close') close();
    if (a === 'pick') $('[data-plan-file]').click();
    if (a === 'camera') $('[data-plan-cam]').click();
    if (a === 'go') run();
    if (a === 'save') save();
  });
  el.addEventListener('change', (e) => {
    if (e.target.type === 'file') { addFiles([...e.target.files]); e.target.value = ''; return; }
    stepEdit(e);
    if (e.target.dataset.f === '_inc' || e.target.dataset.f === 'minutes') drawResult();
  });
  el.addEventListener('input', stepEdit);

  function stepEdit(e) {
    const row = e.target.closest('.plan-step');
    const f = e.target.dataset.f;
    if (!row || !f || !result) return;
    const s = result.plan.steps.find((x) => x._k === +row.dataset.k);
    if (!s) return;
    s[f] = f === '_inc' ? e.target.checked : e.target.value;
  }
}

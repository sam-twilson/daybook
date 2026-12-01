// Full item editor (modal). Used for new items, existing items, and AI drafts.
import {
  TYPES, DAY_SHORT, esc, openModal, blankItem, addItems, updateItem, deleteItem, confirmDialog, toast, parseYmd, PLANNABLE,
} from './core.js';
import { openPlanner } from './plan.js';

let uid = 0;
const tmpId = () => `tmp${Date.now().toString(36)}${uid++}`;

/**
 * openEditor(item, opts)
 *  item: existing item, a draft, or null for a new one
 *  opts.draft: true -> don't save to server, call opts.onSave(updatedItem) instead
 *  opts.defaults: fields for a new item (e.g. { date })
 */
export function openEditor(item, opts = {}) {
  const isNew = !item || (!item.id && !opts.draft);
  const it = structuredClone(item || blankItem(opts.defaults || {}));
  it.subtasks = (it.subtasks || []).map((s) => ({ ...s, _k: s.id || tmpId() }));
  it.repeat_days = it.repeat_days || [];

  const typeOpts = Object.entries(TYPES)
    .map(([k, t]) => `<option value="${k}" ${it.type === k ? 'selected' : ''}>${t.icon} ${t.label}</option>`).join('');
  const title = opts.draft ? 'Review details' : isNew ? 'New item' : 'Edit item';

  const { el, close } = openModal(`
    <form class="editor" autocomplete="off">
      <div class="modal-head">
        <h2>${title}</h2>
        <button type="button" class="icon-btn" data-a="close" aria-label="Close">✕</button>
      </div>

      ${it.source === 'canvas' ? '<div class="notice">🎓 From Canvas. If the due date or title changes in Canvas, Daybook updates it. Your checkmarks, steps and bring-list stay.</div>' : ''}
      ${it.source === 'calendar' ? `<div class="notice">📆 From your ${esc(it.category || 'other')} calendar. Changes there show up here within an hour (and would replace edits to the time or title made here). Your checkmarks, steps and bring-list stay.</div>` : ''}
      <label class="field full"><span>Title</span>
        <input name="title" required value="${esc(it.title)}" placeholder="e.g. Chem 210 midterm"></label>

      <div class="row">
        <label class="field"><span>Type</span><select name="type">${typeOpts}</select></label>
        <label class="field"><span>Priority</span>
          <select name="priority">
            ${['low', 'medium', 'high'].map((p) => `<option ${it.priority === p ? 'selected' : ''} value="${p}">${p[0].toUpperCase() + p.slice(1)}</option>`).join('')}
          </select></label>
        <label class="field"><span>Class / category</span>
          <input name="category" value="${esc(it.category)}" placeholder="e.g. CHEM 210, Work"></label>
      </div>

      <div class="row">
        <label class="field"><span data-date-label>Date</span><input type="date" name="date" required value="${esc(it.date)}"></label>
        <label class="field"><span data-time-label>Start time</span><input type="time" name="start_time" value="${esc(it.start_time)}"></label>
        <label class="field"><span>End time</span><input type="time" name="end_time" value="${esc(it.end_time)}"></label>
        <label class="field"><span>Ends on (multi-day)</span><input type="date" name="end_date" value="${esc(it.end_date)}"></label>
      </div>
      <p class="hint">Leave the start time empty for all-day items. For assignments, the start time is the due time.</p>

      <div class="row">
        <label class="field"><span>Repeats</span>
          <select name="repeat">
            ${[['none', 'Does not repeat'], ['daily', 'Every day'], ['weekly', 'Weekly'], ['monthly', 'Monthly']]
              .map(([v, l]) => `<option value="${v}" ${it.repeat === v ? 'selected' : ''}>${l}</option>`).join('')}
          </select></label>
        <div class="field repeat-days" ${it.repeat === 'weekly' ? '' : 'hidden'}><span>On</span>
          <div class="daypick">${DAY_SHORT.map((d, i) => `<button type="button" data-day="${i}" class="${it.repeat_days.includes(i) ? 'on' : ''}">${d[0]}${d[1]}</button>`).join('')}</div>
        </div>
        <label class="field repeat-until" ${it.repeat !== 'none' ? '' : 'hidden'}><span>Until</span>
          <input type="date" name="repeat_until" value="${esc(it.repeat_until)}"></label>
      </div>

      <label class="field full"><span>Location</span>
        <input name="location" value="${esc(it.location)}" placeholder="Room, address, or link"></label>

      <label class="field full"><span>Details / notes</span>
        <textarea name="description" rows="4" placeholder="Topics, instructions, links, phone numbers…">${esc(it.description)}</textarea></label>

      <label class="field full"><span>Bring / resources <em>(one per line)</em></span>
        <textarea name="resources" rows="3" placeholder="Calculator&#10;Study guide&#10;Photo ID">${esc((it.resources || []).join('\n'))}</textarea></label>

      ${!isNew && !opts.draft ? `
      <div class="plan-box">
        ${it.plan?.understanding ? `
          <div class="small"><b>✨ What it's asking:</b> ${esc(it.plan.understanding)}</div>
          ${it.plan.requirements?.length ? `<ul class="req small">${it.plan.requirements.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>` : ''}` : ''}
        <div class="btn-row">
          <button type="button" class="btn btn-sm ${PLANNABLE.includes(it.type) ? 'btn-primary' : ''}" data-a="plan">✨ ${it.plan ? 'Re-plan / add context' : 'Plan it with AI'}</button>
          ${(it.files || []).length || it.plan_context ? `<span class="muted small">${it.plan_context ? '📝 your notes' : ''}${it.plan_context && (it.files || []).length ? ' · ' : ''}${(it.files || []).length ? `📎 ${it.files.length} file${it.files.length === 1 ? '' : 's'}` : ''} saved</span>` : ''}
        </div>
      </div>` : ''}

      <div class="field full"><span>Prep steps / work sessions</span>
        <div class="subtasks"></div>
        <button type="button" class="btn btn-ghost btn-sm" data-a="add-sub">+ Add step</button>
      </div>

      <label class="check"><input type="checkbox" name="done" ${it.done ? 'checked' : ''}> Completed</label>

      <div class="modal-actions">
        ${!isNew && !opts.draft ? '<button type="button" class="btn btn-danger-ghost" data-a="delete">Delete</button>' : ''}
        <span class="spacer"></span>
        <button type="button" class="btn" data-a="close">Cancel</button>
        <button type="submit" class="btn btn-primary">${opts.draft ? 'Done' : 'Save'}</button>
      </div>
    </form>`, { wide: true });

  const form = el.querySelector('form');
  const subsEl = el.querySelector('.subtasks');

  const renderSubs = () => {
    subsEl.innerHTML = it.subtasks.length ? it.subtasks.map((s) => `
      <div class="subtask-row" data-k="${s._k}">
        <input type="checkbox" ${s.done ? 'checked' : ''} data-f="done" aria-label="Done">
        <input data-f="title" value="${esc(s.title)}" placeholder="Step">
        <input type="date" data-f="date" value="${esc(s.date)}" aria-label="Do on">
        <input type="time" data-f="time" value="${esc(s.time || '')}" aria-label="At">
        <button type="button" class="icon-btn" data-a="rm-sub" aria-label="Remove">✕</button>
      </div>`).join('') : '<p class="hint">No steps yet. Break big things into small dated steps and they\'ll show up on your Today page.</p>';
  };
  renderSubs();

  subsEl.addEventListener('input', (e) => {
    const row = e.target.closest('.subtask-row');
    if (!row) return;
    const s = it.subtasks.find((x) => x._k === row.dataset.k);
    const f = e.target.dataset.f;
    s[f] = f === 'done' ? e.target.checked : e.target.value;
  });

  const syncRepeatUI = () => {
    const r = form.repeat.value;
    el.querySelector('.repeat-days').hidden = r !== 'weekly';
    el.querySelector('.repeat-until').hidden = r === 'none';
    if (r === 'weekly' && !it.repeat_days.length && form.date.value) {
      it.repeat_days = [parseYmd(form.date.value).getDay()];
      el.querySelectorAll('.daypick button').forEach((b) => b.classList.toggle('on', it.repeat_days.includes(+b.dataset.day)));
    }
  };
  form.repeat.addEventListener('change', syncRepeatUI);

  const syncDateLabel = () => {
    const due = ['assignment', 'project'].includes(form.type.value);
    el.querySelector('[data-date-label]').textContent = due ? 'Due date' : 'Date';
    el.querySelector('[data-time-label]').textContent = due ? 'Due time' : 'Start time';
  };
  form.type.addEventListener('change', syncDateLabel);
  syncDateLabel();

  el.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-a], [data-day]');
    if (!btn) return;
    if (btn.dataset.day !== undefined) {
      const d = +btn.dataset.day;
      it.repeat_days = it.repeat_days.includes(d) ? it.repeat_days.filter((x) => x !== d) : [...it.repeat_days, d].sort();
      btn.classList.toggle('on');
      return;
    }
    const a = btn.dataset.a;
    if (a === 'close') close();
    if (a === 'plan') { close(); openPlanner(it.id); return; }
    if (a === 'add-sub') {
      it.subtasks.push({ _k: tmpId(), title: '', date: '', done: false });
      renderSubs();
      subsEl.querySelector('.subtask-row:last-child input[data-f="title"]').focus();
    }
    if (a === 'rm-sub') {
      const k = btn.closest('.subtask-row').dataset.k;
      it.subtasks = it.subtasks.filter((x) => x._k !== k);
      renderSubs();
    }
    if (a === 'delete') {
      if (await confirmDialog(`Delete "${it.title}"? This can't be undone.`)) {
        try { await deleteItem(it.id); toast('Deleted'); close(); } catch (err) { toast(err.message, 'error'); }
      }
    }
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = form.elements;
    const out = {
      ...it,
      title: f.title.value.trim(),
      type: f.type.value,
      priority: f.priority.value,
      category: f.category.value.trim(),
      date: f.date.value,
      start_time: f.start_time.value,
      end_time: f.start_time.value ? f.end_time.value : '',
      end_date: f.end_date.value > f.date.value ? f.end_date.value : '',
      all_day: !f.start_time.value,
      repeat: f.repeat.value,
      repeat_days: f.repeat.value === 'weekly' ? it.repeat_days : [],
      repeat_until: f.repeat.value === 'none' ? '' : f.repeat_until.value,
      location: f.location.value.trim(),
      description: f.description.value.trim(),
      resources: f.resources.value.split('\n').map((s) => s.trim()).filter(Boolean),
      subtasks: it.subtasks.filter((s) => s.title.trim()).map(({ _k, ...s }) => ({ ...s, title: s.title.trim() })),
      done: f.done.checked,
    };
    if (!out.title) return toast('Give it a title first.', 'error');
    if (!out.date) return toast('Pick a date.', 'error');
    try {
      if (opts.draft) {
        opts.onSave && opts.onSave(out);
      } else if (isNew) {
        await addItems([out]);
        toast('Added to your calendar', 'success');
      } else {
        await updateItem(out);
        toast('Saved', 'success');
      }
      close();
    } catch (err) {
      toast(err.message, 'error');
    }
  });
}

// Quick toggles used by lists
export async function toggleDone(item) {
  try {
    await updateItem({ ...item, done: !item.done });
  } catch (err) { toast(err.message, 'error'); }
}

export async function toggleSubtask(item, subId) {
  const subtasks = item.subtasks.map((s) => (s.id === subId ? { ...s, done: !s.done } : s));
  try { await updateItem({ ...item, subtasks }); } catch (err) { toast(err.message, 'error'); }
}

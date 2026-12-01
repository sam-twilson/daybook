// "Add" tab: describe things, paste screenshots, drop emails/files -> review -> save.
import {
  state, api, esc, toast, addItems, asChange, TYPES, fmtDateShort, fmtTime, DAY_SHORT, pad, money, blankItem,
} from './core.js';
import { parseText } from './parser.js';
import { openEditor } from './editor.js';
import { refreshInbox } from './app.js';

const MAX_FILE = 25 * 1024 * 1024;
let root = null;
let attachments = [];   // { id, name, type, size, data (base64), preview }
let drafts = [];        // proposed items awaiting review
let result = null;      // { summary, notes_for_user, usage }
let busy = false;
let inboxId = null;      // the iPhone share being reviewed, if any
let rendered = false;
let n = 0;

export function initAdd(el) {
  root = el;
  root.addEventListener('click', onClick);
  root.addEventListener('change', onChange);
  root.addEventListener('input', onInput);
  root.addEventListener('dragover', (e) => { e.preventDefault(); root.querySelector('.dropzone')?.classList.add('over'); });
  root.addEventListener('dragleave', (e) => { if (!root.contains(e.relatedTarget)) root.querySelector('.dropzone')?.classList.remove('over'); });
  root.addEventListener('drop', (e) => {
    e.preventDefault();
    root.querySelector('.dropzone')?.classList.remove('over');
    if (e.dataTransfer.files.length) attachFiles(e.dataTransfer.files);
    else {
      const txt = e.dataTransfer.getData('text/plain');
      if (txt) { const ta = root.querySelector('textarea[name="text"]'); ta.value += (ta.value ? '\n' : '') + txt; }
    }
  });
  // Paste a screenshot anywhere in the app -> attach it here
  document.addEventListener('paste', (e) => {
    const files = [...(e.clipboardData?.files || [])];
    if (!files.length) return;
    const inField = e.target.closest?.('input:not([type="file"])');
    if (inField) return;
    if (document.querySelector('.modal-backdrop')) return; // a window (like Plan it) handles its own pastes
    e.preventDefault();
    if (location.hash !== '#add') location.hash = '#add';
    attachFiles(files);
    toast('Screenshot attached — add a note if you like, then hit Understand.', 'info', 3000);
  });
}

export function renderAdd() {
  if (!root) return;
  if (!rendered) { root.innerHTML = shell(); rendered = true; }
  drawAttachments();
  drawReview();
  drawButtons();
  refreshInbox().then(drawInbox);
}

function drawInbox() {
  const el = root.querySelector('.inbox');
  if (!el) return;
  const list = state.inbox || [];
  if (!list.length) { el.innerHTML = ''; return; }
  el.innerHTML = `
    <div class="card inbox-card">
      <h2>📥 Shared from your iPhone <span class="pill">${list.length}</span></h2>
      ${list.map((e) => `
        <div class="inbox-row ${e.id === inboxId ? 'active' : ''}">
          <div class="grow"><b>${esc(e.summary || e.what)}</b>
            <div class="muted small">${e.items.length} found · ${esc(e.what)} · ${new Date(e.at).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}</div></div>
          <button class="btn btn-sm btn-primary" data-inbox="${esc(e.id)}">Review</button>
          <button class="btn btn-sm btn-ghost" data-inbox-x="${esc(e.id)}">Dismiss</button>
        </div>`).join('')}
    </div>`;
}

async function closeInboxEntry(id) {
  if (!id) return;
  try { await api(`/api/inbox/${id}`, { method: 'DELETE' }); } catch { /* ignore */ }
  if (inboxId === id) inboxId = null;
  await refreshInbox();
  drawInbox();
}

function shell() {
  return `
    <div class="page-head">
      <div>
        <h1>Add to your Daybook</h1>
        <p class="muted">Type it the way you'd text a friend, paste an email, <span class="desk-only-inline">drop a syllabus PDF, or paste a screenshot (Ctrl+V).</span><span class="touch-only-inline">or add a screenshot, photo or file.</span></p>
      </div>
      <button class="btn btn-sm" data-a="manual">Add manually</button>
    </div>
    <div class="card add-card">
      <textarea name="text" rows="6" placeholder="Examples:
• Bio quiz Friday 10am, chapters 4-5
• Dentist next Tuesday 3:30pm at Smile Dental
• Essay for English due Dec 12 by 11:59pm — 5 pages on The Great Gatsby
• Paste a whole email or a class schedule here…"></textarea>
      <div class="dropzone" data-a="pick">
        <div class="desk-only">📎 <b>Drop files here</b>, click to choose, or <b>paste a screenshot</b> (Ctrl+V)</div>
        <div class="touch-only">📎 <b>Tap to choose</b> screenshots, photos or files</div>
        <div class="muted small">Images, PDFs, emails (.eml), Word (.docx), text, or calendar files (.ics)</div>
        <input type="file" multiple hidden accept="image/*,.pdf,.eml,.msg,.docx,.txt,.md,.csv,.html,.htm,.ics">
      </div>
      <button class="btn camera-btn touch-only" data-a="camera">📷 Take a photo of a handout, flyer or whiteboard</button>
      <input type="file" hidden accept="image/*" capture="environment" data-camera>
      <div class="attachments"></div>
      <div class="add-actions">
        <span class="mode-note muted small"></span>
        <span class="spacer"></span>
        <button class="btn btn-ghost" data-a="clear">Clear</button>
        <button class="btn btn-primary" data-a="go">✨ Understand</button>
      </div>
    </div>
    <div class="inbox"></div>
    <div class="review"></div>`;
}

// ------------------------------------------------------------------ attachments

export function readAsBase64(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] || '');
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

// Shrink very large screenshots so uploads stay fast and cheap.
export async function maybeShrinkImage(file) {
  if (!file.type.startsWith('image/') || file.type === 'image/gif' || file.size < 1.5 * 1024 * 1024) return file;
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 2000 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.88));
    return new File([blob], file.name.replace(/\.\w+$/, '') + '.jpg', { type: 'image/jpeg' });
  } catch { return file; }
}

export async function attachFiles(fileList) {
  renderAdd();
  for (let f of fileList) {
    if (f.name.toLowerCase().endsWith('.msg')) {
      toast(`${f.name}: Outlook .msg files can't be read. In Outlook use File → Save As → .eml, or copy the email text and paste it.`, 'error', 7000);
      continue;
    }
    f = await maybeShrinkImage(f);
    if (f.size > MAX_FILE) { toast(`${f.name} is too large (max 25 MB).`, 'error'); continue; }
    const name = f.name && f.name !== 'image.png' ? f.name : `screenshot-${new Date().toTimeString().slice(0, 8).replace(/:/g, '')}.png`;
    const data = await readAsBase64(f);
    attachments.push({
      id: ++n, name, type: f.type || '', size: f.size, data,
      preview: f.type.startsWith('image/') ? `data:${f.type};base64,${data}` : null,
    });
  }
  drawAttachments();
  drawButtons();
}

function drawAttachments() {
  const el = root.querySelector('.attachments');
  if (!el) return;
  el.innerHTML = attachments.map((a) => `
    <div class="attach">
      ${a.preview ? `<img src="${a.preview}" alt="">` : `<span class="file-ico">${fileIcon(a.name)}</span>`}
      <div class="attach-name" title="${esc(a.name)}">${esc(a.name)}<div class="muted tiny">${(a.size / 1024).toFixed(0)} KB</div></div>
      <button class="icon-btn" data-rm="${a.id}" aria-label="Remove">✕</button>
    </div>`).join('');
}

function fileIcon(name) {
  const ext = name.split('.').pop().toLowerCase();
  return { pdf: '📄', eml: '✉️', docx: '📝', ics: '📅', txt: '📃', md: '📃', csv: '📊', html: '🌐', htm: '🌐' }[ext] || '📎';
}

function drawButtons() {
  const go = root.querySelector('[data-a="go"]');
  const note = root.querySelector('.mode-note');
  if (!go) return;
  const ai = state.settings.ai_ready;
  const onlyIcs = attachments.length && attachments.every((a) => a.name.toLowerCase().endsWith('.ics'));
  go.disabled = busy;
  go.innerHTML = busy ? '<span class="spinner"></span> Reading…' : ai || onlyIcs ? '✨ Understand' : 'Add from text';
  note.innerHTML = ai ? `AI: ${esc(modelName(state.settings.model_extract || state.settings.model))}` : 'Basic mode (no AI key). <a href="#settings">Turn on AI</a> to read screenshots, emails & files.';
}

const modelName = (m) => ({ 'claude-opus-5-5': 'Claude Opus 5.5', 'claude-sonnet-5-5': 'Claude Sonnet 5.5', 'claude-haiku-5-5': 'Claude Haiku 5.5' }[m] || m);

// ------------------------------------------------------------------ extract

async function run() {
  const text = root.querySelector('textarea[name="text"]').value.trim();
  if (!text && !attachments.length) return toast('Type something or attach a file first.', 'error');
  const ai = state.settings.ai_ready;
  const nonIcs = attachments.filter((a) => !a.name.toLowerCase().endsWith('.ics'));

  if (!ai && nonIcs.length) {
    return toast('Reading screenshots, emails and files needs an AI key — add one in Settings. (Calendar .ics files work without it.)', 'error', 7000);
  }
  busy = true; drawButtons();
  inboxId = null; drawInbox();
  try {
    let res = { items: [], summary: '', notes_for_user: '' };
    if (ai || attachments.length) {
      const now = new Date();
      res = await api('/api/extract', {
        method: 'POST',
        body: {
          text: ai ? text : '',
          files: (ai ? attachments : attachments.filter((a) => !nonIcs.includes(a))).map(({ name, type, data }) => ({ name, type, data })),
          now: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}`,
          tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
        },
      });
    }
    if (!ai && text) {
      const p = parseText(text);
      res.items = [...res.items, ...p.items];
      res.summary = [res.summary, p.summary].filter(Boolean).join(' ');
      res.notes_for_user = [res.notes_for_user, p.notes_for_user].filter(Boolean).join('\n');
    }
    drafts = res.items.map((it) => ({ ...blankItem(), ...it, _k: ++n, _include: true }));
    markDuplicates();
    result = res;
    if (!drafts.length) toast("Didn't find anything to schedule.", 'info');
    if (res.usage) toast(`Read with ${modelName(res.usage.model)} (${money(res.usage.est_cost_usd)})`, 'success', 3000);
  } catch (e) {
    toast(e.message, 'error', 7000);
  } finally {
    busy = false;
    drawButtons();
    drawReview();
    root.querySelector('.review')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

const norm = (s) => (s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

function markDuplicates() {
  for (const d of drafts) {
    const t = norm(d.title);
    const dup = state.items.find((x) => x.date === d.date && (norm(x.title) === t || (t.length > 5 && (norm(x.title).includes(t) || t.includes(norm(x.title))))));
    if (dup) { d._dup = dup.title; d._include = false; }
  }
}

// ------------------------------------------------------------------ review

function drawReview() {
  const el = root.querySelector('.review');
  if (!el) return;
  if (!result) { el.innerHTML = ''; return; }
  const count = drafts.filter((d) => d._include).length;
  el.innerHTML = `
    <div class="card review-card">
      <div class="card-head">
        <h2>Review ${drafts.length ? `(${drafts.length} found)` : ''}</h2>
        ${drafts.length ? '<span class="muted small">Edit anything, uncheck what you don\'t want, then add.</span>' : ''}
      </div>
      ${result.summary ? `<p>${esc(result.summary)}</p>` : ''}
      ${result.notes_for_user ? `<div class="notice">⚠️ ${esc(result.notes_for_user).replace(/\n/g, '<br>')}</div>` : ''}
      <div class="drafts">${drafts.map(draftCard).join('')}</div>
      ${drafts.length ? `
      <div class="add-actions">
        <button class="btn btn-ghost" data-a="discard">Discard</button>
        <span class="spacer"></span>
        <button class="btn btn-primary" data-a="save" ${count ? '' : 'disabled'}>Add ${count} to calendar</button>
      </div>` : ''}
    </div>`;
}

function draftCard(d) {
  const t = TYPES[d.type] || TYPES.other;
  const rep = d.repeat && d.repeat !== 'none'
    ? `🔁 ${d.repeat === 'weekly' ? `Weekly${d.repeat_days?.length ? ' on ' + d.repeat_days.map((x) => DAY_SHORT[x]).join(', ') : ''}` : d.repeat}${d.repeat_until ? ' until ' + fmtDateShort(d.repeat_until) : ''}`
    : '';
  return `
    <div class="draft ${d._include ? '' : 'excluded'}" data-k="${d._k}" style="--c:${t.color}">
      <label class="draft-check"><input type="checkbox" data-f="_include" ${d._include ? 'checked' : ''} aria-label="Include"></label>
      <div class="draft-body">
        <div class="row tight">
          <input class="draft-title" data-f="title" value="${esc(d.title)}" aria-label="Title">
          <select data-f="type" aria-label="Type">${Object.entries(TYPES).map(([k, x]) => `<option value="${k}" ${d.type === k ? 'selected' : ''}>${x.icon} ${x.label}</option>`).join('')}</select>
        </div>
        <div class="row tight">
          <label class="mini-field">Date <input type="date" data-f="date" value="${esc(d.date)}"></label>
          <label class="mini-field">Start <input type="time" data-f="start_time" value="${esc(d.start_time)}"></label>
          <label class="mini-field">End <input type="time" data-f="end_time" value="${esc(d.end_time)}"></label>
          <label class="mini-field grow">Where <input data-f="location" value="${esc(d.location)}" placeholder="—"></label>
        </div>
        <div class="draft-extra muted small">
          ${d.category ? `<span>🏷️ ${esc(d.category)}</span>` : ''}
          ${rep ? `<span>${esc(rep)}</span>` : ''}
          ${d.end_date ? `<span>→ until ${esc(fmtDateShort(d.end_date))}</span>` : ''}
          ${d.resources?.length ? `<span>🎒 ${d.resources.length} to bring</span>` : ''}
          ${d.subtasks?.length ? `<span>☑ ${d.subtasks.length} prep steps</span>` : ''}
          ${d.description ? `<span title="${esc(d.description)}">📝 notes</span>` : ''}
          <button class="linkish" data-a="details">Edit all details…</button>
        </div>
        ${d._dup ? `<div class="dup">Looks like you already have “${esc(d._dup)}” on this date — unchecked so it isn't added twice.</div>` : ''}
      </div>
    </div>`;
}

const draftOf = (el) => drafts.find((d) => d._k === +el.closest('.draft')?.dataset.k);

function onInput(e) {
  const f = e.target.dataset.f;
  if (!f || f === '_include') return;
  const d = draftOf(e.target);
  if (!d) return;
  d[f] = e.target.value;
  if (f === 'start_time') d.all_day = !e.target.value;
}

function onChange(e) {
  if (e.target.type === 'file') {
    attachFiles(e.target.files);
    e.target.value = '';
    return;
  }
  const f = e.target.dataset.f;
  const d = f && draftOf(e.target);
  if (!d) return;
  if (f === '_include') d._include = e.target.checked;
  else d[f] = e.target.value;
  drawReview();
}

async function onClick(e) {
  if (e.target.type === 'file') return;
  const ib = e.target.closest('[data-inbox]');
  if (ib) {
    const entry = state.inbox.find((x) => x.id === ib.dataset.inbox);
    if (!entry) return;
    inboxId = entry.id;
    drafts = entry.items.map((it) => ({ ...blankItem(), ...it, _k: ++n, _include: true }));
    markDuplicates();
    result = { summary: entry.summary, notes_for_user: entry.notes_for_user };
    drawInbox(); drawReview();
    root.querySelector('.review')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    return;
  }
  const ibx = e.target.closest('[data-inbox-x]');
  if (ibx) {
    if (inboxId === ibx.dataset.inboxX) { drafts = []; result = null; drawReview(); }
    await closeInboxEntry(ibx.dataset.inboxX);
    return;
  }
  const rm = e.target.closest('[data-rm]');
  if (rm) {
    attachments = attachments.filter((a) => a.id !== +rm.dataset.rm);
    drawAttachments(); drawButtons();
    return;
  }
  const a = e.target.closest('[data-a]')?.dataset.a;
  if (!a) return;
  if (a === 'pick') root.querySelector('input[type="file"]:not([data-camera])').click();
  if (a === 'camera') root.querySelector('input[data-camera]').click();
  if (a === 'manual') openEditor(null);
  if (a === 'go') run();
  if (a === 'clear') {
    root.querySelector('textarea[name="text"]').value = '';
    attachments = [];
    drawAttachments(); drawButtons();
  }
  if (a === 'discard') { drafts = []; result = null; drawReview(); if (inboxId) await closeInboxEntry(inboxId); }
  if (a === 'details') {
    const d = draftOf(e.target);
    openEditor(d, {
      draft: true,
      onSave: (out) => { Object.assign(d, out); drawReview(); },
    });
  }
  if (a === 'save') {
    const chosen = drafts.filter((d) => d._include).map(({ _k, _include, _dup, ...it }) => {
      it.all_day = !it.start_time;
      if (it.all_day) it.end_time = '';
      return it;
    });
    if (!chosen.length) return;
    try {
      await asChange(inboxId ? 'share' : 'add', () => addItems(chosen));
      toast(`Added ${chosen.length} item${chosen.length === 1 ? '' : 's'} ✓`, 'success');
      drafts = []; result = null;
      if (inboxId) await closeInboxEntry(inboxId);
      root.querySelector('textarea[name="text"]').value = '';
      attachments = [];
      renderAdd();
    } catch (err) { toast(err.message, 'error'); }
  }
}

export function refreshAddMode() { if (rendered) drawButtons(); }

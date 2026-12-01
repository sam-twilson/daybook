// "Recent changes": everything that changed your items in the last 30 days, with Undo.
import { api, esc, toast, openModal, confirmDialog, undoChange, fmtDateShort } from './core.js';

const SOURCES = {
  you: ['✏️', 'You'], ask: ['💬', 'Ask Daybook'], plan: ['✨', 'Plan it'], add: ['➕', '+ Add'],
  share: ['📤', 'Shared from iPhone'], canvas: ['🎓', 'Canvas'], calendar: ['📆', 'Calendar sync'], undo: ['↩️', 'Undo'],
};

function ago(iso) {
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  if (mins < 24 * 60) return `${Math.round(mins / 60)} h ago`;
  return new Date(iso).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
}

function describe(e) {
  const t = `“${esc(e.title)}”`;
  if (e.op === 'add') return `Added ${t}${e.when ? ` (${esc(fmtDateShort(e.when))})` : ''}`;
  if (e.op === 'delete') return `Deleted ${t}`;
  return `Changed ${t}${e.fields.length ? `: ${esc(e.fields.join(', '))}` : ''}`;
}

function groupHtml(g) {
  const [icon, who] = SOURCES[g.source] || ['•', g.source];
  const n = g.entries.length;
  const shown = g.entries.slice(0, 4);
  return `
    <div class="hist-group ${g.undone ? 'undone' : ''}" data-g="${esc(g.group)}">
      <div class="hist-head">
        <span>${icon} <b>${esc(g.label || who)}</b> <span class="muted small">· ${esc(ago(g.at))}${n > 1 ? ` · ${n} changes` : ''}</span></span>
        ${g.undone ? '<span class="pill">Undone</span>' : g.can_undo ? `<button class="btn btn-sm btn-ghost" data-undo="${esc(g.group)}" data-changed="${g.changed_since ? 1 : 0}">↩ Undo</button>` : ''}
      </div>
      <ul class="hist-list">${shown.map((e) => `<li>${describe(e)}</li>`).join('')}${n > shown.length ? `<li class="muted">…and ${n - shown.length} more</li>` : ''}</ul>
    </div>`;
}

export async function openHistory() {
  const { el, close } = openModal(`
    <div class="modal-head"><h2>🕘 Recent changes</h2><button class="icon-btn" data-close aria-label="Close">✕</button></div>
    <p class="muted small">Everything that changed your items in the last 30 days. Undo puts things back the way they were.
      Canvas and calendar syncs are listed for reference; change those in Canvas or the calendar itself.</p>
    <div class="hist-body"><div class="loading"><span class="spinner"></span> Loading…</div></div>`, { wide: true });

  const load = async () => {
    const body = el.querySelector('.hist-body');
    try {
      const groups = await api('/api/history');
      body.innerHTML = groups.length ? groups.map(groupHtml).join('') : '<p class="muted">No changes yet.</p>';
    } catch (err) { body.innerHTML = `<p class="error-text">${esc(err.message)}</p>`; }
  };

  el.addEventListener('click', async (e) => {
    if (e.target.closest('[data-close]')) { close(); return; }
    const b = e.target.closest('[data-undo]');
    if (!b) return;
    if (b.dataset.changed === '1'
        && !(await confirmDialog('Some of these items have changed since. Undoing puts them back exactly as they were before this change, so those later edits are replaced too.', 'Undo anyway'))) return;
    b.disabled = true;
    try {
      const r = await undoChange(b.dataset.undo);
      toast(`Undone (${r.changes} change${r.changes === 1 ? '' : 's'}) ✓`, 'success');
    } catch (err) { toast(err.message, 'error'); }
    load();
  });
  load();
}

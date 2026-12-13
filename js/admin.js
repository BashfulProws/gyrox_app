import {
  sb, configured, createStore, syncClock, getProfile, signOut, loginForm, notConfiguredHtml, now, rankViews,
  penCell, penTypes, penTypesText, SEQS, POSTS, STATION_CODES, seqForPost, laneOfPost, fmt, fmtClock, segLabel, $, $$, esc, toast, errMsg, modal, prompt2, brandBar, watchSession, PENALTY_SEC,
} from './core.js';
import { renderRace, startLoop, extraTables, offerTighten } from './racecontrol.js';
import { renderProjector } from './projector.js';
import { renderControl } from './control.js';
import { startNotify, alertBarHtml, bindAlertBar, renderAlerts } from './notify.js';
import { cfgOf } from './sched.js';
import { startAutoPush, backupNow } from './backup.js';

const app = $('#app');
const bar = $('#bar');
let me = null;
let store = null;
// Old tab names from earlier versions map onto the new layout.
const OLD_TABS = { control: 'live', race: 'live', alerts: 'setup', settings: 'setup', audit: 'setup', queue: 'live' };
let tab = localStorage.getItem('gyrox.admin.tab') || 'live';
if (OLD_TABS[tab]) tab = OLD_TABS[tab];
let sub = localStorage.getItem('gyrox.admin.sub') || 'teams';   // Setup tab section
let day = localStorage.getItem('gyrox.admin.day') || '1';
let teamFilter = '';
let openTeamId = null;
let auditFilter = '';

async function boot() {
  document.body.classList.add('admin');
  if (!configured) { app.innerHTML = notConfiguredHtml(); return; }
  me = await getProfile();
  if (!me) { bar.innerHTML = brandBar(); app.classList.add('narrow'); loginForm(app, boot, { title: 'Admin sign in' }); return; }
  app.classList.remove('narrow');
  if (me.role !== 'admin' || !me.active) {
    app.innerHTML = `<div class="panel"><h2 class="display">Admins only</h2><p class="muted mono">You are signed in as ${esc(me.username)} (${esc(me.role)}).</p>
      <div class="row"><a class="btn primary" href="volunteer.html">Go to volunteer app</a><button id="so">Sign out</button></div></div>`;
    $('#so').onclick = signOut;
    return;
  }
  watchSession();
  await syncClock();
  store = createStore({ onChange: () => render(), extra: [...extraTables, 'events', 'station_presence', 'penalty_types'] });
  startLoop({ store, me, render, openTeam });
  startNotify({ store, me, render, openTeam });
  startAutoPush(store);
  await store.loadAll().catch((e) => toast(errMsg(e), true));
  render();
  setInterval(tick, 200);
}

function renderBar() {
  bar.innerHTML = brandBar(`<span class="conn ${store?.connected ? 'ok' : ''}" title="Live connection"></span>
    <span class="chip lime">Admin</span>
    <a class="chip" href="volunteer.html#desk" target="_blank">Registration desk ↗</a>
    <a class="chip" href="board.html" target="_blank">Projector ↗</a>
    <a class="chip" id="ask" href="https://claude.ai/code/project/chan_01DU8vqq37kV4PmMk33PBQzG?thread=cmsg_01DU8vqq37kV4PmMk33PBQzG94aKJk5kTr6mWtXsGumrpy" target="_blank" rel="noopener" title="Open the chat with Claude to ask for a change or help">Ask Claude ↗</a>
    <button class="chip" id="bk" style="padding:6px 10px" title="Download every race record as one Excel file">Backup now</button>
    <button class="chip" id="so" style="padding:6px 10px">${esc(me.full_name || me.username)} · Sign out</button>`);
  $('#so').onclick = signOut;
  $('#bk').onclick = () => toast(`Saved ${backupNow(store)} to your downloads`);
}

// Six tabs. Live = what is happening now. Teams = every team. Results = ranking and full timings.
// Volunteers = sign-out. Projector = screen and music. Setup = everything done before or after the event.
const TABS = [['live', 'Live'], ['teams', 'Teams'], ['results', 'Results'], ['staff', 'Volunteers'], ['proj', 'Projector'], ['setup', 'Setup']];
const SUBS = [['teams', 'Import schedule'], ['timing', 'Timing'], ['pens', 'Penalty types'], ['backup', 'Backup and reset'], ['alerts', 'Alert history'], ['audit', 'Audit log']];

// Live updates re-draw the page every few seconds. Carry over anything the admin has typed or
// picked but not saved yet (e.g. the Category dropdown in "Register a team"), so it is not reset.
function ctlKey(el) {
  const scope = el.closest('form')?.id || el.closest('[data-user]')?.dataset.user || el.closest('[data-team]')?.dataset.team || el.closest('[data-msg]')?.dataset.msg || el.closest('[data-row]')?.dataset.row || '';
  return `${scope}|${el.name || el.id || Object.keys(el.dataset).join(',')}`;
}
function isDirty(el) {
  if (el.tagName === 'SELECT') return [...el.options].some((o) => o.selected !== o.defaultSelected);
  if (el.type === 'checkbox' || el.type === 'radio') return el.checked !== el.defaultChecked;
  return el.value !== el.defaultValue;
}
function keepDrafts() {
  const saved = new Map();
  for (const el of document.querySelectorAll('#pane input, #pane select, #pane textarea')) {
    if (isDirty(el)) saved.set(ctlKey(el), el.type === 'checkbox' || el.type === 'radio' ? el.checked : el.value);
  }
  const open = [...document.querySelectorAll('#pane details')].map((d) => d.open);
  return () => {
    document.querySelectorAll('#pane details').forEach((d, i) => { if (open[i]) d.open = true; });
    if (!saved.size) return;
    for (const el of document.querySelectorAll('#pane input, #pane select, #pane textarea')) {
      const k = ctlKey(el);
      if (!saved.has(k)) continue;
      if (el.type === 'checkbox' || el.type === 'radio') el.checked = saved.get(k); else el.value = saved.get(k);
    }
  };
}

function render() {
  if (!store) return;
  renderBar();
  // Don't wipe a form the admin is typing into.
  const active = document.activeElement;
  if (active && app.contains(active) && ['INPUT', 'SELECT', 'TEXTAREA'].includes(active.tagName) && active.closest('[data-keep]')) {
    refreshTeamModal();
    return;
  }
  const kept = keepDrafts();
  if (!TABS.some(([k]) => k === tab)) tab = 'live';
  const openCrit = [...(store.events?.values() || [])].filter((e) => e.tier === 'critical' && !e.ack_at).length;
  app.innerHTML = `${alertBarHtml(store)}<nav class="tabs">${TABS.map(([k, l]) => `<button data-tab="${k}" class="${tab === k ? 'active' : ''}">${l}${k === 'live' && openCrit ? ` <span class="chip red">${openCrit}</span>` : ''}</button>`).join('')}</nav><div id="pane"></div>`;
  if ($('#alertbar')) bindAlertBar($('#alertbar'));
  $$('[data-tab]').forEach((b) => b.addEventListener('click', () => { tab = b.dataset.tab; localStorage.setItem('gyrox.admin.tab', tab); render(); }));
  const pane = $('#pane');
  ({ live: renderLive, teams: (p) => renderTeams(p), results: renderResults, staff: renderStaff, proj: (p) => renderProjector(p, { store }), setup: renderSetup })[tab](pane);
  $$('[data-goto]', pane).forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); tab = a.dataset.goto; localStorage.setItem('gyrox.admin.tab', tab); render(); }));
  kept();
  refreshTeamModal();
  tick();
}

function tick() {
  if (!store) return;
  const t = now();
  const cache = new Map();
  $$('[data-tid]').forEach((el) => {
    const id = el.dataset.tid;
    let v = cache.get(id);
    if (!v) { const tm = store.teams.get(id); if (!tm) return; v = store.view(tm, t); cache.set(id, v); }
    const k = el.dataset.k;
    let val = null;
    if (k === 'parent') val = v.parentMs;
    else if (k === 'seg') val = v.current ? v.segTimes[v.current.seq].ms : null;
    else if (k === 'trans') { const last = v.segs[v.segs.length - 1]; val = last ? v.transitions[last.seq]?.ms ?? null : null; }
    else if (k === 'total') val = v.totalMs;
    el.textContent = fmt(val);
  });
  $$('[data-ago]').forEach((el) => {
    const s = Math.max(0, Math.round((t - new Date(el.dataset.ago)) / 1000));
    el.textContent = s < 60 ? `${s}s ago` : `${Math.floor(s / 60)}m ${s % 60}s ago`;
  });
}

async function rpc(name, args, okMsg) {
  const { data, error } = await sb.rpc(name, args);
  if (error) { toast(errMsg(error), true); return null; }
  if (okMsg) toast(okMsg);
  await store.loadAll().catch(() => {});
  return data ?? true;
}
async function q(promise, okMsg) {
  const { data, error } = await promise;
  if (error) { toast(errMsg(error), true); return null; }
  if (okMsg) toast(okMsg);
  await store.loadAll().catch(() => {});
  return data ?? true;
}

const teamTag = (v) => `<span class="display" style="font-size:16px">${esc(v.team.name)}</span>`;
const pauseTag = (v) => (v.openPause ? ' <span class="chip amber pulse">Paused</span>' : '');

// ---------------------------------------------------------------------------
// LIVE: counts and what needs you, next start, then every station.
// ---------------------------------------------------------------------------
function renderLive(pane) {
  pane.innerHTML = '<div id="l-top"></div><div id="l-race"></div><div id="l-posts"></div>';
  const c = { store, me, render, openTeam };
  renderControl($('#l-top', pane), c, 'top');
  renderRace($('#l-race', pane), c, 'live');
  renderControl($('#l-posts', pane), c, 'stations');
}

// ---------------------------------------------------------------------------
// TEAMS
// ---------------------------------------------------------------------------
function statusText(v) {
  if (v.dnf) return '<span class="chip red">DNF</span>';
  if (v.dq) return '<span class="chip red">DQ</span>';
  if (v.openPause) return '<span class="chip amber">Paused</span>';
  if (v.status === 'finished') return '<span class="chip cyan">Finished</span>';
  if (v.status === 'on') return `<span class="chip lime">On ${v.current.post}</span>`;
  if (v.status === 'transition') return `<span class="chip">→ ${segLabel(v.nextSeq)}</span>`;
  return '<span class="chip">Waiting</span>';
}

function renderTeams(pane) {
  renderRace(pane, { store, me, render, openTeam }, 'teams');
  pane.insertAdjacentHTML('beforeend', '<div class="row" style="margin-top:10px"><button class="sm" id="csv">Export all teams (CSV)</button></div>');
  $('#csv').addEventListener('click', () => exportCsv(store.views()));
}

// Setup > Import schedule. The 47 teams are final: no team registration, only day and report times.
function renderAddTeams(pane) {
  pane.innerHTML = `
    <div class="panel" data-keep>
      <h3 class="display">Import the schedule (day + report time for existing teams)</h3>
      <p class="muted mono" style="font-size:12px">Paste from the sheet, one team per line: <b>team name, day (1 or 2), report time (e.g. 18:30 or 6:30 PM)</b>, optional slot #. Teams are matched by name; nothing else changes. The desk, live screen and volunteers update at once.</p>
      <textarea id="sched" rows="8" placeholder="Iron Lungs, 1, 18:00, 1&#10;Cardio Crew, 1, 18:00, 2&#10;Beast Mode, 2, 18:16, 3"></textarea>
      <button id="schedgo" style="margin-top:8px">Check and import</button>
    </div>`;
  $('#schedgo').addEventListener('click', importSchedule);
}

function exportCsv(views) {
  const head = ['team', 'day', 'members', 'status', 'dq', 'race_time', 'paused', 'penalties', 'penalty_types', 'penalty_s', 'final_time', ...SEQS.map((s) => s.short), ...SEQS.slice(0, 7).map((s) => `T${s.short}`)];
  const lines = [head.join(',')];
  for (const v of views) {
    const cells = [v.team.name, v.team.day, v.team.members, v.status, v.dq ? 'yes' : '', fmt(v.parentMs), fmt(v.pausedMs), v.penaltyCount, penTypesText(v), v.penaltySec, fmt(v.totalMs),
      ...SEQS.map((s) => (v.segTimes[s.seq] ? fmt(v.segTimes[s.seq].ms) : '')),
      ...SEQS.slice(0, 7).map((s) => (v.transitions[s.seq] ? fmt(v.transitions[s.seq].ms) : ''))];
    lines.push(cells.map((c) => `"${String(c ?? '').replace(/"/g, '""')}"`).join(','));
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/csv' }));
  a.download = `gyrox-results-${new Date().toISOString().slice(0, 16).replace(':', '')}.csv`;
  a.click();
}

// ---------------------------------------------------------------------------
// TEAM DETAIL (full edit rights)
// ---------------------------------------------------------------------------
const toLocal = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};
const fromLocal = (s) => (s ? new Date(s).toISOString() : null);

let modalEl = null;
let closeModal = null;
function openTeam(id) {
  openTeamId = id;
  closeModal = modal('<div id="td"></div>', { onMount: (el) => { modalEl = el; } });
  const obs = new MutationObserver(() => { if (!document.body.contains(modalEl)) { openTeamId = null; modalEl = null; obs.disconnect(); } });
  obs.observe(document.body, { childList: true });
  refreshTeamModal(true);
}

function refreshTeamModal(force = false) {
  if (!openTeamId || !modalEl) return;
  const a = document.activeElement;
  if (!force && a && modalEl.contains(a) && ['INPUT', 'SELECT', 'TEXTAREA'].includes(a.tagName)) return;
  const tm = store.teams.get(openTeamId);
  const box = $('#td', modalEl);
  if (!tm) { box.innerHTML = '<p>Team deleted.</p><button data-x>Close</button>'; $('[data-x]', box).onclick = closeModal; return; }
  const v = store.view(tm);
  const allPens = [...store.penalties.values()].filter((p) => p.team_id === tm.id).sort((x, y) => new Date(x.created_at) - new Date(y.created_at));
  box.innerHTML = `
    <div class="row between"><div><div class="label lime">Team · ${tm.day ? "Day " + tm.day : "Test"}</div>
      <div class="row"><span class="display" style="font-size:34px">${esc(tm.name)}</span>${statusText(v)}</div></div>
      <button class="ghost sm" data-x>Close</button></div>
    <div class="timers"><div class="timer parent"><div class="label">Race time (net)</div><div class="t" data-tid="${tm.id}" data-k="parent"></div></div>
      <div class="timer"><div class="label">${v.status === 'finished' ? `Final time (race + ${v.penaltyCount} × ${PENALTY_SEC}s)` : `Race time so far · ${v.penaltyCount} penalt${v.penaltyCount === 1 ? 'y' : 'ies'}`}</div><div class="t" data-tid="${tm.id}" data-k="total"></div></div></div>
    <div class="mono muted" style="font-size:12px;margin-bottom:12px">Paused time excluded: ${fmt(v.pausedMs)}</div>

    <form id="tform" class="row" style="align-items:flex-end">
      <label class="f grow"><span class="label">Name</span><input name="name" value="${esc(tm.name)}" required></label>
      <label class="f" style="width:80px"><span class="label">Day</span><select name="day"><option value="">Test</option><option ${tm.day === 1 ? 'selected' : ''}>1</option><option ${tm.day === 2 ? 'selected' : ''}>2</option></select></label>
      <label class="f" style="width:90px"><span class="label">Queue #</span><input name="queue_no" type="number" value="${tm.queue_no ?? ''}"></label>
      <label class="f" style="width:80px"><span class="label">Lane</span><select name="lane"><option value="">—</option>${['A', 'B'].map((l) => `<option ${tm.lane === l ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label class="f" style="width:200px"><span class="label">Report at</span><input name="report_at" type="datetime-local" value="${toLocal(tm.report_at).slice(0, 16)}"></label>
      <label class="f" style="width:90px"><span class="label">Team size</span><select name="size"><option value="">auto</option>${[2, 3].map((n) => `<option value="${n}" ${tm.size === n ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
      <label class="f grow"><span class="label">Members</span><input name="members" value="${esc(tm.members)}"></label>
      <label class="f grow"><span class="label">Notes</span><input name="notes" value="${esc(tm.notes)}"></label>
      <button class="primary">Save team</button>
    </form>

    ${tm.dq || tm.no_show || v.status === 'finished' ? '' : `<div class="panel plain" style="margin-top:14px;border-color:${tm.dnf ? 'var(--red)' : 'var(--line)'}">
      <div class="row between"><div><h3 class="display">Quit midway (DNF)</h3>
        <div class="mono muted" style="font-size:12px">${tm.dnf ? `Marked DNF at ${fmtClock(tm.dnf_at)}${tm.dnf_note ? ': ' + esc(tm.dnf_note) : ''}. Its lane is free.` : 'Use when a team stops. Its lane is freed at once and the next team can be called.'}</div></div>
        ${tm.dnf ? '<button data-undnf>Undo DNF</button>' : v.raceStart ? '<button class="danger" data-dnf>Mark DNF</button>' : '<span class="muted mono" style="font-size:12px">Not started yet. Use No-show.</span>'}</div>
    </div>`}
    <div class="panel plain" style="margin-top:14px;border-color:${tm.dq ? 'var(--red)' : 'var(--line)'}">
      <div class="row between"><div><h3 class="display">Disqualification</h3>
        <div class="mono muted" style="font-size:12px">${tm.dq ? `DQ by ${esc(store.name(tm.dq_by))} at ${fmtClock(tm.dq_at)}: ${esc(tm.dq_reason || '')}` : 'Team is in the race.'}</div></div>
        ${tm.dq ? '<button data-undq>Reinstate</button>' : '<button class="danger" data-dq>Disqualify</button>'}</div>
    </div>

    <h3 class="display" style="margin:16px 0 8px">Stations & runs</h3>
    <div class="scroll-x"><table><thead><tr><th>Seg</th><th>Post</th><th>Start</th><th>End</th><th class="num">Time</th><th>By</th><th></th></tr></thead><tbody>
      ${v.segs.map((s) => `<tr data-seg="${s.id}">
        <td class="display">${segLabel(s.seq)}</td>
        <td><select name="post" style="width:80px;padding:6px">${SEQS[s.seq - 1].posts.map((p) => `<option ${s.post === p ? 'selected' : ''}>${p}</option>`).join('')}</select></td>
        <td><input name="started_at" type="datetime-local" step="1" value="${toLocal(s.started_at)}" data-orig="${toLocal(s.started_at)}" style="padding:6px"></td>
        <td><input name="ended_at" type="datetime-local" step="1" value="${toLocal(s.ended_at)}" data-orig="${toLocal(s.ended_at)}" style="padding:6px"></td>
        <td class="num">${fmt(v.segTimes[s.seq].ms)}${v.transitions[s.seq] ? `<div class="muted" style="font-size:11px">then ${fmt(v.transitions[s.seq].ms)} transition</div>` : ''}</td>
        <td class="muted" style="font-size:11px">${esc(store.name(s.started_by))}${s.ended_by ? ' / ' + esc(store.name(s.ended_by)) : ''}</td>
        <td class="num"><button class="sm" data-saveseg>Save</button> <button class="sm ghost" data-delseg>✕</button></td></tr>`).join('') || '<tr><td colspan="7" class="empty">Not started.</td></tr>'}
    </tbody></table></div>
    ${v.nextSeq && v.nextSeq <= 8 && !v.current ? `<button class="sm" data-addseg style="margin-top:8px">+ Add ${segLabel(v.nextSeq)} manually</button>` : ''}

    <h3 class="display" style="margin:16px 0 8px">Discrepancy pauses</h3>
    <div class="scroll-x"><table><thead><tr><th>Scope</th><th>Reason</th><th>Paused</th><th>Resumed</th><th>By</th><th></th></tr></thead><tbody>
      ${v.pauses.map((p) => `<tr data-pause="${p.id}">
        <td><select name="scope" style="padding:6px"><option value="both" ${p.scope === 'both' ? 'selected' : ''}>Station+race</option><option value="parent" ${p.scope === 'parent' ? 'selected' : ''}>Race only</option></select></td>
        <td><input name="reason" value="${esc(p.reason)}" style="padding:6px"></td>
        <td><input name="paused_at" type="datetime-local" step="1" value="${toLocal(p.paused_at)}" data-orig="${toLocal(p.paused_at)}" style="padding:6px"></td>
        <td><input name="resumed_at" type="datetime-local" step="1" value="${toLocal(p.resumed_at)}" data-orig="${toLocal(p.resumed_at)}" style="padding:6px"></td>
        <td class="muted" style="font-size:11px">${esc(store.name(p.paused_by))}${p.resumed_by ? ' / ' + esc(store.name(p.resumed_by)) : ''} · ${p.post || ''}</td>
        <td class="num"><button class="sm" data-savepause>Save</button> <button class="sm ghost" data-delpause>✕</button></td></tr>`).join('') || '<tr><td colspan="6" class="empty">No pauses.</td></tr>'}
    </tbody></table></div>

    <div class="row between" style="margin:16px 0 8px"><h3 class="display">Penalties</h3><button class="sm primary" data-addpen>+ Add penalty</button></div>
    <div class="scroll-x"><table><thead><tr><th>When</th><th>Seg</th><th class="num">Sec</th><th>Reason</th><th>By</th><th></th></tr></thead><tbody>
      ${allPens.map((p) => `<tr style="${p.deleted_at ? 'opacity:.45;text-decoration:line-through' : ''}">
        <td>${fmtClock(p.created_at)}</td><td>${segLabel(p.seq)} ${p.post ? `<span class="muted">${p.post}</span>` : ''}</td><td class="num red">+${p.seconds}</td><td>${esc(p.reason)}${p.deleted_at ? `<div class="muted" style="font-size:11px;text-decoration:none">deleted by ${esc(store.name(p.deleted_by))}: ${esc(p.delete_reason || '')}</div>` : ''}</td>
        <td class="muted" style="font-size:11px">${esc(store.name(p.created_by))}</td>
        <td class="num">${p.deleted_at ? `<button class="sm ghost" data-restorepen="${p.id}">Restore</button>` : `<button class="sm ghost" data-delpen="${p.id}">Delete</button>`}</td></tr>`).join('') || '<tr><td colspan="6" class="empty">No penalties.</td></tr>'}
    </tbody></table></div>

    <div class="row between" style="margin-top:20px"><button class="sm ghost" data-history>View change history</button><button class="sm danger" data-delteam>Delete team</button></div>`;

  $('[data-x]', box).onclick = closeModal;
  $('#tform', box).addEventListener('submit', (e) => {
    e.preventDefault();
    const fd = Object.fromEntries(new FormData(e.target));
    q(sb.from('teams').update({ name: fd.name.trim(), day: fd.day ? +fd.day : null, lane: fd.lane || null, report_at: fromLocal(fd.report_at), queue_no: fd.queue_no ? +fd.queue_no : null, members: fd.members, notes: fd.notes, ...(fd.size || tm.size ? { size: fd.size ? +fd.size : null } : {}) }).eq('id', tm.id), 'Team saved');
  });
  $('[data-dq]', box)?.addEventListener('click', async () => {
    const r = await prompt2({ title: `Disqualify ${tm.name}?`, fields: [{ name: 'reason', label: 'Reason' }], submit: 'Disqualify', danger: true });
    if (r) rpc('admin_set_dq', { p_team: tm.id, p_dq: true, p_reason: r.reason }, `${tm.name} disqualified`);
  });
  $('[data-dnf]', box)?.addEventListener('click', async () => {
    const r = await prompt2({ title: `Mark ${tm.name} as DNF (quit)?`, fields: [{ name: 'note', label: 'Note (optional)' }], submit: 'Mark DNF', danger: true });
    if (!r) return;
    const done = await rpc('admin_set_dnf', { p_team: tm.id, p_dnf: true, p_note: r.note || null }, `${tm.name} marked DNF. Lane freed.`);
    if (done) { closeModal(); offerTighten(tm); }
  });
  $('[data-undnf]', box)?.addEventListener('click', () => { if (confirm(`Undo DNF for ${tm.name}?`)) rpc('admin_set_dnf', { p_team: tm.id, p_dnf: false, p_note: null }, 'DNF undone'); });
  $('[data-undq]', box)?.addEventListener('click', () => { if (confirm(`Reinstate ${tm.name}?`)) rpc('admin_set_dq', { p_team: tm.id, p_dq: false, p_reason: null }, 'Reinstated'); });
  $$('[data-seg]', box).forEach((tr) => {
    const id = tr.dataset.seg;
    $('[data-saveseg]', tr).addEventListener('click', () => {
      const patch = { post: $('[name=post]', tr).value };
      for (const k of ['started_at', 'ended_at']) { const inp = $(`[name=${k}]`, tr); if (inp.value !== inp.dataset.orig) patch[k] = fromLocal(inp.value); }
      if (patch.started_at === null) return toast('Start time is required', true);
      q(sb.from('segments').update(patch).eq('id', id), 'Segment saved');
    });
    $('[data-delseg]', tr).addEventListener('click', () => { if (confirm('Delete this segment? This removes its times.')) q(sb.from('segments').delete().eq('id', id), 'Segment deleted'); });
  });
  $('[data-addseg]', box)?.addEventListener('click', async () => {
    const s = SEQS[v.nextSeq - 1];
    const r = await prompt2({ title: `Add ${s.short} for ${tm.name}`, fields: [
      { name: 'post', label: 'Post', type: 'select', options: s.posts.map((p) => [p, p]) },
      { name: 'started_at', label: 'Start', type: 'datetime-local', step: 1, value: toLocal(new Date(now()).toISOString()) },
      { name: 'ended_at', label: 'End (leave empty if still going)', type: 'datetime-local', step: 1, required: false },
    ] });
    if (r) q(sb.from('segments').insert({ team_id: tm.id, seq: s.seq, post: r.post, started_at: fromLocal(r.started_at), ended_at: fromLocal(r.ended_at), started_by: me.id, ended_by: r.ended_at ? me.id : null }), 'Segment added');
  });
  $$('[data-pause]', box).forEach((tr) => {
    const id = tr.dataset.pause;
    $('[data-savepause]', tr).addEventListener('click', () => {
      const patch = { scope: $('[name=scope]', tr).value, reason: $('[name=reason]', tr).value };
      for (const k of ['paused_at', 'resumed_at']) { const inp = $(`[name=${k}]`, tr); if (inp.value !== inp.dataset.orig) patch[k] = fromLocal(inp.value); }
      if (patch.paused_at === null) return toast('Pause time is required', true);
      if ('resumed_at' in patch && patch.resumed_at && !store.pauses.get(id).resumed_by) patch.resumed_by = me.id;
      q(sb.from('pauses').update(patch).eq('id', id), 'Pause saved');
    });
    $('[data-delpause]', tr).addEventListener('click', () => { if (confirm('Delete this pause? Its time will count again.')) q(sb.from('pauses').delete().eq('id', id), 'Pause deleted'); });
  });
  $('[data-addpen]', box).addEventListener('click', async () => {
    const r = await prompt2({ title: `Penalty for ${tm.name}`, fields: [
      { name: 'r', label: `Reason (every penalty is +${PENALTY_SEC} s)` }], submit: `Add +${PENALTY_SEC} s` });
    if (r) rpc('add_penalty', { p_code: tm.code, p_seconds: PENALTY_SEC, p_reason: r.r, p_post: 'ADMIN' }, `+${PENALTY_SEC} s penalty added`);
  });
  $$('[data-delpen]', box).forEach((b) => b.addEventListener('click', async () => {
    const r = await prompt2({ title: 'Delete penalty', fields: [{ name: 'r', label: 'Why?' }], submit: 'Delete', danger: true });
    if (r) rpc('admin_delete_penalty', { p_id: b.dataset.delpen, p_reason: r.r }, 'Penalty deleted');
  }));
  $$('[data-restorepen]', box).forEach((b) => b.addEventListener('click', () => q(sb.from('penalties').update({ deleted_at: null, deleted_by: null, delete_reason: null }).eq('id', b.dataset.restorepen), 'Penalty restored')));
  $('[data-history]', box).addEventListener('click', () => { auditFilter = tm.code; tab = 'setup'; sub = 'audit'; localStorage.setItem('gyrox.admin.tab', tab); localStorage.setItem('gyrox.admin.sub', sub); closeModal(); render(); });
  $('[data-delteam]', box).addEventListener('click', async () => {
    const r = await prompt2({ title: `Delete ${tm.name} and all its timings?`, fields: [{ name: 'c', label: `Type the team name to confirm` }], submit: 'Delete forever', danger: true });
    if (r && r.c.trim().toLowerCase() === tm.name.trim().toLowerCase()) { await q(sb.from('teams').delete().eq('id', tm.id), 'Team deleted'); closeModal(); }
  });
  tick();
}

// ---------------------------------------------------------------------------
// LEADERBOARD (admin view; projector is board.html)
// ---------------------------------------------------------------------------
function renderResults(pane) {
  const { finished, onCourse, dq } = rankViews(store.views());
  const row = (v, rank) => `<tr class="click" data-team="${v.team.id}">
    <td class="rk ${rank && rank <= 3 ? 'top' : ''}">${rank || ''}</td><td class="tn">${esc(v.team.name)}</td>
    <td>${rank ? '<span class="chip cyan">Finished</span>' : v.dq ? '<span class="chip red">Out</span>' : `${statusText(v)} <span class="muted mono" style="font-size:12px">${v.current ? SEQS[v.current.seq - 1].name : ''}</span>`}</td>
    <td class="num" data-tid="${v.team.id}" data-k="parent"></td><td class="num red">${penCell(v)}</td>
    <td class="num ${rank ? 'lime' : ''}">${rank ? `<b>${fmt(v.totalMs)}</b>` : `<span data-tid="${v.team.id}" data-k="total"></span>`}</td></tr>`;
  pane.innerHTML = `
    <div class="row between" style="margin-bottom:14px">
      <div><h3 class="display">Leaderboard</h3><div class="muted" style="font-size:13px;margin-top:2px">All teams, both days. ${finished.length} finished · ${onCourse.length} racing${dq.length ? ` · ${dq.length} out` : ''}</div></div>
      <div class="row"><a class="btn sm primary" href="board.html" target="_blank">Open on projector ↗</a><button class="sm" id="csv2">Export CSV</button></div>
    </div>
    <div class="panel plain scroll-x"><table class="lbt">
      <thead><tr><th>#</th><th>Team</th><th>Status</th><th class="num">Race time</th><th class="num">Penalties</th><th class="num">Final time</th></tr></thead>
      <tbody>${[...finished.map((v, i) => row(v, i + 1)), ...onCourse.map((v) => row(v, 0)), ...dq.map((v) => row(v, 0))].join('') || '<tr><td colspan="6" class="empty">No team has started yet.</td></tr>'}</tbody>
    </table></div>`;
  $$('[data-team]', pane).forEach((r) => r.addEventListener('click', () => openTeam(r.dataset.team)));
  $('#csv2').addEventListener('click', () => exportCsv([...finished, ...onCourse, ...dq]));
  pane.insertAdjacentHTML('beforeend', '<div id="timings" style="margin-top:14px"></div>');
  renderControl($('#timings', pane), { store, me, render, openTeam }, 'timings');
}

// ---------------------------------------------------------------------------
// SETUP: things done before or after the event, plus history.
// ---------------------------------------------------------------------------
function renderSetup(pane) {
  if (!SUBS.some(([k]) => k === sub)) sub = 'teams';
  pane.innerHTML = `<div class="seg-ctl" style="max-width:100%;overflow-x:auto;margin-bottom:12px">${SUBS.map(([k, l]) => `<button data-sub="${k}" class="${sub === k ? 'active' : ''}">${l}</button>`).join('')}</div><div id="subpane"></div>`;
  $$('[data-sub]', pane).forEach((b) => b.addEventListener('click', () => { sub = b.dataset.sub; localStorage.setItem('gyrox.admin.sub', sub); render(); }));
  const sp = $('#subpane', pane);
  const c = { store, me, render, openTeam };
  if (sub === 'teams') renderAddTeams(sp);
  else if (sub === 'timing') renderRace(sp, c, 'setup');
  else if (sub === 'pens') renderPenaltyTypes(sp);
  else if (sub === 'backup') renderControl(sp, c, 'backup');
  else if (sub === 'alerts') renderAlerts(sp);
  else renderAudit(sp);
}

// ---------------------------------------------------------------------------
// SETUP > Penalty types: name + seconds. No delete (turn off instead). Each penalty keeps the
// seconds it had when it was given, so changing a type never rewrites past results.
// ---------------------------------------------------------------------------
function renderPenaltyTypes(sp) {
  const types = [...(store.penalty_types?.values() || [])].sort((a, b) => (a.sort - b.sort) || a.name.localeCompare(b.name));
  const used = (id) => [...store.penalties.values()].filter((p) => p.type_id === id && !p.deleted_at).length;
  sp.innerHTML = `<div class="panel" data-keep>
    <h3 class="display">Penalty types</h3>
    <p class="muted" style="margin:4px 0 12px">The volunteer taps Add penalty and picks one of these. Each penalty adds its seconds to the team's final time when it finishes. Changing a type only affects penalties given afterwards.</p>
    <table><thead><tr><th>Name</th><th class="num">Seconds</th><th>Shown to volunteers</th><th class="num">Given</th></tr></thead><tbody>
      ${types.map((t) => `<tr data-pt="${t.id}"><td><input data-f="name" value="${esc(t.name)}" style="max-width:260px"></td>
        <td class="num"><input data-f="seconds" type="number" min="1" step="0.5" value="${t.seconds}" style="width:90px"></td>
        <td><button class="sm ${t.active ? 'primary' : 'ghost'}" data-toggle>${t.active ? 'On' : 'Off'}</button></td><td class="num">${used(t.id)}</td></tr>`).join('') || '<tr><td colspan="4" class="empty">No penalty types yet.</td></tr>'}
    </tbody></table>
    <h3 class="display" style="margin-top:18px">Add a type</h3>
    <div class="row" style="gap:8px;flex-wrap:wrap"><input id="ptn" placeholder="Name, e.g. Dropped weight" style="max-width:260px"><input id="pts" type="number" min="1" step="0.5" placeholder="Seconds" style="width:110px"><button class="primary" id="pta">Add type</button></div>
  </div>`;
  const save = async (id, patch, okMsg) => {
    const { error } = await sb.from('penalty_types').update(patch).eq('id', id);
    if (error) toast(errMsg(error), true); else toast(okMsg);
  };
  $$('tr[data-pt]', sp).forEach((tr) => {
    const id = tr.dataset.pt; const t = store.penalty_types.get(id);
    $('[data-f=name]', tr).addEventListener('change', (e) => { const v = e.target.value.trim(); if (!v) { e.target.value = t.name; return; } save(id, { name: v }, 'Name saved'); });
    $('[data-f=seconds]', tr).addEventListener('change', (e) => { const n = Number(e.target.value); if (!(n > 0)) { e.target.value = t.seconds; toast('Seconds must be more than 0', true); return; } save(id, { seconds: n }, 'Seconds saved'); });
    $('[data-toggle]', tr).addEventListener('click', () => save(id, { active: !t.active }, t.active ? 'Hidden from volunteers' : 'Shown to volunteers'));
  });
  $('#pta', sp).addEventListener('click', async () => {
    const name = $('#ptn', sp).value.trim(); const n = Number($('#pts', sp).value);
    if (!name || !(n > 0)) { toast('Give a name and seconds', true); return; }
    const { error } = await sb.from('penalty_types').insert({ name, seconds: n, sort: types.length + 1 });
    if (error) toast(errMsg(error), true); else toast(`${name} added`);
  });
}

// ---------------------------------------------------------------------------
// SCHEDULE IMPORT: "name, day, time[, slot]" per line, matched by team name.
// ---------------------------------------------------------------------------
function parseTime(str) {
  const m = String(str || '').trim().toLowerCase().replace(/\s+/g, ' ').match(/^(\d{1,2})(?:[:.](\d{2}))?\s?(am|pm)?$/);
  if (!m) return null;
  let h = +m[1]; const mi = m[2] ? +m[2] : 0;
  if (m[3] === 'pm' && h < 12) h += 12;
  if (m[3] === 'am' && h === 12) h = 0;
  if (h > 23 || mi > 59) return null;
  return `${String(h).padStart(2, '0')}:${String(mi).padStart(2, '0')}`;
}
async function importSchedule() {
  const cfg = cfgOf(store);
  const real = cfg.real_day_dates || cfg.day_dates;
  const lines = $('#sched').value.split('\n').map((l) => l.trim()).filter(Boolean);
  const teams = [...store.teams.values()];
  const norm = (x) => x.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const ok = []; const bad = [];
  for (const l of lines) {
    const parts = l.split(/\t|,/).map((x) => x.trim());
    if (/^team/i.test(parts[0]) && /day/i.test(parts[1] || '')) continue; // header row
    const [name, d, tm, slot] = parts;
    const team = teams.find((x) => norm(x.name) === norm(name || ''));
    const hhmmv = parseTime(tm);
    const date = real?.[d];
    if (!team || !['1', '2'].includes(d) || !hhmmv || !date) { bad.push(`${l}  ← ${!team ? 'no team with this name' : !['1', '2'].includes(d) ? 'day must be 1 or 2' : !hhmmv ? 'time not understood' : 'no date for that day'}`); continue; }
    ok.push({ team, day: +d, report_at: new Date(`${date}T${hhmmv}:00`).toISOString(), queue_no: slot ? +slot : team.queue_no, label: `${team.name}: Day ${d} ${hhmmv}` });
  }
  const missing = teams.filter((x) => !ok.some((o) => o.team.id === x.id)).map((x) => x.name);
  if (!ok.length) return toast(bad.length ? `Nothing matched. First problem: ${bad[0]}` : 'Paste the schedule first', true);
  if (!confirm(`Import ${ok.length} teams?${bad.length ? `\n\n${bad.length} lines skipped:\n${bad.slice(0, 8).join('\n')}` : ''}${missing.length ? `\n\n${missing.length} teams not in the paste keep their current day/time.` : ''}`)) return;
  for (const o of ok) {
    const { error } = await sb.from('teams').update({ day: o.day, report_at: o.report_at, queue_no: o.queue_no }).eq('id', o.team.id);
    if (error) return toast(`${o.team.name}: ${errMsg(error)}`, true);
  }
  toast(`Schedule imported for ${ok.length} teams`);
  $('#sched').value = '';
  store.loadAll();
}

// ---------------------------------------------------------------------------
// VOLUNTEERS
// ---------------------------------------------------------------------------
// Volunteers log in first; the admin then allots a station to each one. The phone shows
// "waiting" until then, and the station as soon as it is allotted. One volunteer per station.
let volAll = false;
const stationLabel = (c) => (c === 'DESK' ? 'Registration desk' : `${SEQS[seqForPost(c) - 1].name}, lane ${laneOfPost(c)}`);
function renderStaff(pane) {
  const t = now();
  const num = (p) => parseInt(p.username.replace(/\D/g, ''), 10) || 0;
  const vols = [...store.profiles.values()].filter((p) => p.role === 'volunteer').sort((a, b) => num(a) - num(b) || a.username.localeCompare(b.username));
  const duty = (id) => [...(store.station_presence?.values() || [])].filter((r) => r.user_id === id && !r.signed_out_at)
    .sort((a, b) => new Date(b.signed_in_at) - new Date(a.signed_in_at))[0];
  const holder = new Map(vols.filter((p) => p.station && p.station !== 'DESK').map((p) => [p.station, p]));
  const logged = vols.filter((p) => duty(p.id));
  const waiting = logged.filter((p) => !p.station);
  const rank = (p) => (duty(p.id) ? (p.station ? 1 : 0) : p.station ? 2 : 3);
  const rows = (volAll ? vols : vols.filter((p) => rank(p) < 3)).sort((a, b) => rank(a) - rank(b) || num(a) - num(b));
  const opt = (c, p) => { const h = holder.get(c); const taken = h && h.id !== p.id; return `<option value="${c}" ${p.station === c ? 'selected' : ''} ${taken ? 'disabled' : ''}>${c} · ${esc(stationLabel(c))}${taken ? ` (${esc(h.username)})` : ''}</option>`; };
  const group = (label, codes, p) => `<optgroup label="${label}">${codes.map((c) => opt(c, p)).join('')}</optgroup>`;
  const tile = (c) => { const h = holder.get(c); const on = h && duty(h.id); return `<div class="cc-post ${on ? 'busy' : h ? 'warn' : ''}"><div class="row between"><span class="pn">${c}</span>${h ? (on ? '<span class="chip lime">Allotted</span>' : '<span class="chip amber">Offline</span>') : '<span class="chip red">Free</span>'}</div>
    <div class="sub">${esc(stationLabel(c))}</div><div style="margin-top:4px;font-size:13px">${h ? `<b>${esc(h.username)}</b>` : '<span class="amber">No volunteer yet</span>'}</div></div>`; };
  pane.innerHTML = `
    <div class="panel">
      <div class="row between"><h3 class="display">Stations · ${holder.size} of 16 allotted</h3>
        <button class="sm ghost" id="clearall" ${holder.size || vols.some((p) => p.station) ? '' : 'disabled'}>Clear all allotments</button></div>
      <div class="cc-grid" style="margin-top:10px">${STATION_CODES.map(tile).join('')}</div>
    </div>
    <div class="panel plain scroll-x" data-keep>
      <div class="row between"><h3 class="display">Volunteers · ${logged.length} logged in${waiting.length ? ` · <span class="amber">${waiting.length} waiting for a station</span>` : ''}</h3>
        <button class="sm ghost" id="volall">${volAll ? 'Show only logged in' : `Show all ${vols.length} accounts`}</button></div>
      <p class="mono muted" style="font-size:12px;margin:6px 0 0">Volunteers sign in on their phones. Pick a station for each one; it appears on their phone within a few seconds. Sign out ends their login on every device and keeps the station allotted until you clear it.</p>
      <table style="margin-top:8px"><thead><tr><th>Username</th><th>Logged in</th><th>Station</th><th></th></tr></thead><tbody>
      ${rows.map((p) => { const d = duty(p.id); const quiet = d && t - new Date(d.last_seen).getTime() > 2 * 60000; return `<tr data-user="${p.id}">
        <td class="mono">${esc(p.username)}</td>
        <td>${d ? `<span class="chip lime">Logged in</span> <span class="mono muted" style="font-size:11px">since ${fmtClock(d.signed_in_at)}${quiet ? ' · <span class="amber">no signal</span>' : ''}</span>` : '<span class="chip">Not logged in</span>'}</td>
        <td><select data-station style="min-width:230px;${d && !p.station ? 'border-color:var(--amber)' : ''}"><option value="">— no station —</option>
          ${group('Lane A stations', ['A1', 'A2', 'A3', 'A4'], p)}${group('Lane A 1 km runs', ['AR1', 'AR2', 'AR3', 'AR4'], p)}
          ${group('Lane B stations', ['B1', 'B2', 'B3', 'B4'], p)}${group('Lane B 1 km runs', ['BR1', 'BR2', 'BR3', 'BR4'], p)}
          <optgroup label="Other"><option value="DESK" ${p.station === 'DESK' ? 'selected' : ''}>DESK · Registration desk</option></optgroup></select></td>
        <td class="num"><button class="sm ${d ? 'danger' : 'ghost'}" data-signout>Sign out</button></td></tr>`; }).join('') || '<tr><td colspan="4" class="empty">Nobody has logged in yet.</td></tr>'}
      </tbody></table></div>`;
  $('#volall', pane).addEventListener('click', () => { volAll = !volAll; render(); });
  $('#clearall', pane).addEventListener('click', async () => {
    if (!confirm('Clear every station allotment? All phones go back to the waiting screen.')) return;
    const r = await rpc('admin_clear_stations', {});
    if (r !== null) toast('All allotments cleared');
  });
  $$('[data-station]', pane).forEach((sel) => sel.addEventListener('change', async () => {
    const id = sel.closest('[data-user]').dataset.user;
    const p = store.profiles.get(id);
    sel.blur();
    const r = await rpc('admin_set_station', { p_user: id, p_station: sel.value });
    if (r && r !== true) toast(r.station ? `${r.username} → ${r.station}. Their phone updates in a few seconds.` : `${r.username}: station cleared`);
    else if (r === null) render();
    void p;
  }));
  $$('[data-signout]', pane).forEach((b) => b.addEventListener('click', async () => {
    const id = b.closest('[data-user]').dataset.user;
    const p = store.profiles.get(id);
    if (!confirm(`Sign ${p.username} out? Their phone goes back to the sign-in page.`)) return;
    const r = await rpc('admin_sign_out', { p_user: id });
    if (r) toast(`${p.username} signed out (${r.sessions} login${r.sessions === 1 ? '' : 's'} ended)`);
  }));
}

// ---------------------------------------------------------------------------
// AUDIT LOG
// ---------------------------------------------------------------------------
const OPS = { INSERT: 'added', UPDATE: 'changed', DELETE: 'deleted' };
function describe(e) {
  const r = e.new_row || e.old_row || {};
  const changed = e.op === 'UPDATE' ? Object.keys(e.new_row).filter((k) => JSON.stringify(e.new_row[k]) !== JSON.stringify(e.old_row[k])) : [];
  const fmtv = (k, val) => (/_at$/.test(k) && val ? fmtClock(val) : val === null ? '∅' : String(val));
  let what = '';
  if (e.tbl === 'segments') what = `${segLabel(r.seq)} on ${r.post}`;
  else if (e.tbl === 'pauses') what = `pause (${r.scope}) “${r.reason}”`;
  else if (e.tbl === 'penalty_types') what = `penalty type ${r.name} = ${r.seconds}s${r.active === false ? ' (off)' : ''}`;
  else if (e.tbl === 'penalties') what = `penalty +${r.seconds}s “${r.reason}”`;
  else if (e.tbl === 'teams') what = `team ${r.name}`;
  else if (e.tbl === 'profiles') what = `login @${r.username}`;
  const ch = changed.map((k) => `${k}: ${fmtv(k, e.old_row[k])} → ${fmtv(k, e.new_row[k])}`).join('; ');
  return `${OPS[e.op]} ${esc(what)}${ch ? ` <span class="muted">(${esc(ch)})</span>` : ''}`;
}

async function renderAudit(pane) {
  pane.innerHTML = `<div class="row between" style="margin-bottom:10px"><select id="af" style="max-width:340px"><option value="">All teams</option>${[...store.teams.values()].sort((a, b) => a.name.localeCompare(b.name)).map((t) => `<option value="${esc(t.code)}" ${t.code === auditFilter ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select><button class="sm" id="ar">Refresh</button></div>
    <div class="panel plain scroll-x" id="alist"><div class="empty pulse">Loading…</div></div>`;
  $('#ar').onclick = () => renderAudit(pane);
  $('#af').addEventListener('change', (e) => { auditFilter = e.target.value.trim().toUpperCase(); renderAudit(pane); });
  let query = sb.from('audit_log').select('*').order('at', { ascending: false }).limit(400);
  if (auditFilter) {
    const tm = store.teamByCode(auditFilter);
    if (!tm) { $('#alist').innerHTML = '<div class="empty">No team with that code.</div>'; return; }
    query = query.eq('team_id', tm.id);
  }
  const { data, error } = await query;
  if (!$('#alist')) return;
  if (error) { $('#alist').innerHTML = `<div class="empty red">${esc(errMsg(error))}</div>`; return; }
  $('#alist').innerHTML = `<table><thead><tr><th>Time</th><th>Who</th><th>Team</th><th>What</th></tr></thead><tbody>
    ${data.map((e) => `<tr><td class="mono" style="white-space:nowrap">${new Date(e.at).toLocaleDateString([], { day: '2-digit', month: 'short' })} ${fmtClock(e.at)}</td>
      <td>${esc(e.actor_name || store.name(e.actor))}</td><td class="display">${esc(store.teams.get(e.team_id)?.code || '')}</td><td style="font-size:12px">${describe(e)}</td></tr>`).join('') || '<tr><td colspan="4" class="empty">Nothing logged yet.</td></tr>'}
  </tbody></table>`;
}

boot();

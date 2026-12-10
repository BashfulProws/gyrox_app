import {
  sb, configured, createStore, syncClock, getProfile, signOut, loginForm, notConfiguredHtml, now, rankViews,
  SEQS, POSTS, seqForPost, CATS, fmt, fmtClock, segLabel, $, $$, esc, toast, errMsg, modal, prompt2, brandBar,
} from './core.js';

const app = $('#app');
const bar = $('#bar');
let me = null;
let store = null;
let tab = localStorage.getItem('gyrox.admin.tab') || 'queue';
let day = localStorage.getItem('gyrox.admin.day') || '1';
let resCat = 'all';
let resDay = 'all';
let teamFilter = '';
let openTeamId = null;
let auditFilter = '';

async function boot() {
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
  await syncClock();
  store = createStore({ onChange: () => render() });
  await store.loadAll().catch((e) => toast(errMsg(e), true));
  render();
  setInterval(tick, 200);
}

function renderBar() {
  bar.innerHTML = brandBar(`<span class="conn ${store?.connected ? 'ok' : ''}" title="Live connection"></span>
    <span class="chip lime">Admin</span>
    <a class="chip" href="volunteer.html">Volunteer app</a>
    <a class="chip" href="board.html" target="_blank">Projector ↗</a>
    <button class="chip" id="so" style="padding:6px 10px">${esc(me.full_name || me.username)} · Sign out</button>`);
  $('#so').onclick = signOut;
}

const TABS = [['queue', 'Queue'], ['teams', 'Teams'], ['results', 'Leaderboard'], ['staff', 'Volunteers'], ['audit', 'Audit log']];

// Live updates re-draw the page every few seconds. Carry over anything the admin has typed or
// picked but not saved yet (e.g. the Category dropdown in "Register a team"), so it is not reset.
function ctlKey(el) {
  const scope = el.closest('form')?.id || el.closest('[data-user]')?.dataset.user || el.closest('[data-team]')?.dataset.team || '';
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
  app.innerHTML = `<nav class="tabs">${TABS.map(([k, l]) => `<button data-tab="${k}" class="${tab === k ? 'active' : ''}">${l}</button>`).join('')}</nav><div id="pane"></div>`;
  $$('[data-tab]').forEach((b) => b.addEventListener('click', () => { tab = b.dataset.tab; localStorage.setItem('gyrox.admin.tab', tab); render(); }));
  const pane = $('#pane');
  ({ queue: renderQueue, teams: renderTeams, results: renderResults, staff: renderStaff, audit: renderAudit })[tab](pane);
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

const teamTag = (v) => `<span class="display" style="font-size:16px">${esc(v.team.code)}</span> <span class="muted">${esc(v.team.name)}</span>`;
const pauseTag = (v) => (v.openPause ? ' <span class="chip amber pulse">Paused</span>' : '');

// ---------------------------------------------------------------------------
// QUEUE: who is on which lane/station, who is waiting, who to call next.
// ---------------------------------------------------------------------------
function renderQueue(pane) {
  const t = now();
  const views = store.views(t).filter((v) => String(v.team.day) === day);
  const onCourse = views.filter((v) => (v.status === 'on' || v.status === 'transition') && !v.dq);
  const waiting = views.filter((v) => v.status === 'waiting' && !v.dq)
    .sort((a, b) => (a.team.queue_no ?? 1e9) - (b.team.queue_no ?? 1e9) || new Date(a.team.created_at) - new Date(b.team.created_at));
  const finished = views.filter((v) => v.status === 'finished');
  const laneOcc = (p) => onCourse.find((v) => v.current?.post === p);
  const startFree = ['A1', 'B1'].filter((p) => !laneOcc(p));
  const called = waiting.filter((v) => v.team.called_at);
  const nextUp = waiting.find((v) => !v.team.called_at);

  const rows = SEQS.map((s) => {
    const occ = s.run ? onCourse.filter((v) => v.current?.seq === s.seq) : s.posts.map((p) => [p, laneOcc(p)]);
    const queued = onCourse.filter((v) => v.status === 'transition' && v.nextSeq === s.seq);
    const jam = !s.run && queued.length && s.posts.every((p) => laneOcc(p));
    return `<tr>
      <td style="width:150px"><div class="display" style="font-size:20px">${s.short}</div><div class="label">${esc(s.name)}</div></td>
      <td>${s.run
        ? (occ.length ? occ.map((v) => `<div class="row" style="margin:3px 0">${teamTag(v)}${pauseTag(v)} <span class="mono lime" data-tid="${v.team.id}" data-k="seg"></span></div>`).join('') : '<span class="muted">—</span>')
        : occ.map(([p, v]) => `<div class="row" style="margin:3px 0"><span class="chip ${v ? 'lime' : ''}">${p}</span>
            ${v ? `${teamTag(v)}${pauseTag(v)} <span class="mono lime" data-tid="${v.team.id}" data-k="seg"></span>` : '<span class="mono muted">FREE</span>'}</div>`).join('')}</td>
      <td>${queued.length ? queued.map((v) => `<div class="row" style="margin:3px 0">${teamTag(v)}${pauseTag(v)} <span class="mono ${jam ? 'red' : 'muted'}">waiting <span data-tid="${v.team.id}" data-k="trans"></span></span></div>`).join('') : '<span class="muted">—</span>'}
        ${jam ? '<div class="label red" style="margin-top:4px">Both lanes busy</div>' : ''}</td>
    </tr>`;
  }).join('');

  pane.innerHTML = `
    <div class="row between" style="margin-bottom:14px">
      <div class="seg-ctl">${['1', '2'].map((d) => `<button data-day="${d}" class="${day === d ? 'active' : ''}">Day ${d}</button>`).join('')}</div>
      <div class="row mono" style="font-size:13px"><span class="chip lime">${onCourse.length} on course</span><span class="chip">${waiting.length} waiting</span><span class="chip cyan">${finished.length} finished</span></div>
    </div>
    <div class="panel" style="border-top-color:${startFree.length ? 'var(--lime)' : 'var(--line)'}">
      <div class="row between">
        <div><div class="label">${startFree.length ? 'Start lane free' : 'Start lanes busy'}</div>
          <h2 class="display" style="margin-top:4px">${startFree.length ? `${startFree.join(' + ')} free → call the next team` : 'Hold. A1 and B1 are both in use.'}</h2></div>
        ${nextUp ? `<button class="primary" data-call="${nextUp.team.id}">Call ${esc(nextUp.team.code)} · ${esc(nextUp.team.name)}</button>` : ''}
      </div>
      ${called.length ? `<div class="mono" style="margin-top:10px;font-size:13px">Called, not started yet: ${called.map((v) => `<b>${esc(v.team.code)}</b> <span class="muted" data-ago="${v.team.called_at}"></span>`).join(' · ')}</div>` : ''}
    </div>
    <div class="panel plain scroll-x"><table>
      <thead><tr><th>Segment</th><th>On it now (segment time)</th><th>Waiting to start it (transition time)</th></tr></thead>
      <tbody>${rows}</tbody></table></div>
    <div class="panel plain">
      <div class="row between"><h3 class="display">Start queue · Day ${day}</h3><span class="label">Set order with “Queue #” in Teams</span></div>
      ${waiting.length ? `<table style="margin-top:8px"><thead><tr><th>#</th><th>Team</th><th>Cat</th><th>Status</th><th></th></tr></thead><tbody>
        ${waiting.map((v) => `<tr><td class="mono">${v.team.queue_no ?? '—'}</td><td>${teamTag(v)}</td><td>${CATS[v.team.category]}</td>
          <td>${v.team.called_at ? `<span class="chip amber">Called</span> <span class="muted mono" data-ago="${v.team.called_at}"></span>` : '<span class="muted">Not called</span>'}</td>
          <td class="num">${v.team.called_at ? `<button class="sm ghost" data-uncall="${v.team.id}">Uncall</button>` : `<button class="sm" data-call="${v.team.id}">Call</button>`}</td></tr>`).join('')}
      </tbody></table>` : '<div class="empty">No teams waiting for this day.</div>'}
    </div>`;
  $$('[data-day]', pane).forEach((b) => b.addEventListener('click', () => { day = b.dataset.day; localStorage.setItem('gyrox.admin.day', day); render(); }));
  $$('[data-call]', pane).forEach((b) => b.addEventListener('click', () => q(sb.from('teams').update({ called_at: new Date(now()).toISOString() }).eq('id', b.dataset.call), 'Team called')));
  $$('[data-uncall]', pane).forEach((b) => b.addEventListener('click', () => q(sb.from('teams').update({ called_at: null }).eq('id', b.dataset.uncall))));
}

// ---------------------------------------------------------------------------
// TEAMS
// ---------------------------------------------------------------------------
function statusText(v) {
  if (v.dq) return '<span class="chip red">DQ</span>';
  if (v.openPause) return '<span class="chip amber">Paused</span>';
  if (v.status === 'finished') return '<span class="chip cyan">Finished</span>';
  if (v.status === 'on') return `<span class="chip lime">On ${v.current.post}</span>`;
  if (v.status === 'transition') return `<span class="chip">→ ${segLabel(v.nextSeq)}</span>`;
  return '<span class="chip">Waiting</span>';
}

function renderTeams(pane) {
  const views = store.views().filter((v) => {
    const f = teamFilter.trim().toLowerCase();
    return !f || v.team.code.toLowerCase().includes(f) || v.team.name.toLowerCase().includes(f) || v.team.members.toLowerCase().includes(f);
  }).sort((a, b) => a.team.day - b.team.day || (a.team.queue_no ?? 1e9) - (b.team.queue_no ?? 1e9) || a.team.name.localeCompare(b.team.name));
  pane.innerHTML = `
    <div class="panel" data-keep>
      <h3 class="display">Register a team</h3>
      <form id="addt" class="row" style="margin-top:12px;align-items:flex-end">
        <label class="f grow" style="min-width:180px"><span class="label">Team name</span><input name="name" required></label>
        <label class="f" style="width:130px"><span class="label">Category</span><select name="category"><option value="men">Men</option><option value="women">Women</option><option value="mixed">Mixed</option></select></label>
        <label class="f" style="width:100px"><span class="label">Day</span><select name="day"><option>1</option><option>2</option></select></label>
        <label class="f" style="width:100px"><span class="label">Queue #</span><input name="queue_no" type="number" inputmode="numeric"></label>
        <label class="f grow" style="min-width:200px"><span class="label">Members (optional)</span><input name="members" placeholder="Asha, Rohan, Kiran"></label>
        <button class="primary">Add · get code</button>
      </form>
      <details style="margin-top:12px"><summary class="label" style="cursor:pointer">Bulk add (paste from a sheet)</summary>
        <p class="muted mono" style="font-size:12px">One team per line: <b>name, category (men/women/mixed), day (1/2), queue #, members</b>. Tabs work too.</p>
        <textarea id="bulk" rows="5" placeholder="Iron Lungs, men, 1, 1, Asha; Rohan"></textarea>
        <button id="bulkgo" style="margin-top:8px">Add all</button></details>
    </div>
    <div class="row between" style="margin-bottom:10px">
      <input id="tf" placeholder="Search code, name or member" value="${esc(teamFilter)}" style="max-width:320px" data-keep>
      <div class="row"><span class="label">${store.teams.size} teams</span><button id="codes" class="sm">Print code slips</button><button id="csv" class="sm">Export CSV</button></div>
    </div>
    <div class="panel plain scroll-x"><table>
      <thead><tr><th>Code</th><th>Team</th><th>Cat</th><th>Day</th><th>Q#</th><th>Status</th><th class="num">Race</th><th class="num">Pen.</th><th class="num">Total</th></tr></thead>
      <tbody>${views.map((v) => `<tr class="click" data-team="${v.team.id}">
        <td class="display" style="font-size:16px">${esc(v.team.code)}</td><td>${esc(v.team.name)}<div class="muted" style="font-size:11px">${esc(v.team.members)}</div></td>
        <td>${CATS[v.team.category]}</td><td>${v.team.day}</td><td>${v.team.queue_no ?? ''}</td><td>${statusText(v)}</td>
        <td class="num" data-tid="${v.team.id}" data-k="parent"></td><td class="num">${v.penaltySec ? '+' + v.penaltySec + 's' : ''}</td>
        <td class="num lime" data-tid="${v.team.id}" data-k="total"></td></tr>`).join('') || '<tr><td colspan="9" class="empty">No teams yet.</td></tr>'}</tbody>
    </table></div>`;
  $('#tf').addEventListener('input', (e) => { teamFilter = e.target.value; clearTimeout(renderTeams.t); renderTeams.t = setTimeout(() => { render(); $('#tf')?.focus(); $('#tf')?.setSelectionRange(99, 99); }, 250); });
  $('#addt').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = Object.fromEntries(new FormData(e.target));
    const row = { name: fd.name.trim(), category: fd.category, day: +fd.day, members: fd.members.trim(), queue_no: fd.queue_no ? +fd.queue_no : null };
    const { data, error } = await sb.from('teams').insert(row).select().single();
    if (error) return toast(errMsg(error), true);
    toast(`${data.name} registered · code ${data.code}`);
    e.target.reset();
    await store.loadAll();
    modal(`<div class="label lime">Team code</div><div class="display" style="font-size:72px;letter-spacing:.1em;margin:10px 0">${esc(data.code)}</div>
      <p class="mono">${esc(data.name)} · ${CATS[data.category]} · Day ${data.day}</p><button data-close class="primary">Done</button>`);
  });
  $('#bulkgo').addEventListener('click', async () => {
    const lines = $('#bulk').value.split('\n').map((l) => l.trim()).filter(Boolean);
    const rows = [];
    for (const l of lines) {
      const [name, cat, d, qn, ...rest] = l.split(/\t|,/).map((x) => x.trim());
      const category = (cat || '').toLowerCase();
      if (!name || !CATS[category] || !['1', '2'].includes(d)) { toast(`Skipped: "${l}" (check category/day)`, true); continue; }
      rows.push({ name, category, day: +d, queue_no: qn ? +qn : null, members: rest.join(', ') });
    }
    if (!rows.length) return;
    const ok = await q(sb.from('teams').insert(rows), `${rows.length} teams added`);
    if (ok) $('#bulk').value = '';
  });
  $('#csv').addEventListener('click', () => exportCsv(store.views()));
  $('#codes').addEventListener('click', printCodes);
  $$('[data-team]', pane).forEach((r) => r.addEventListener('click', () => openTeam(r.dataset.team)));
}

function printCodes() {
  const teams = [...store.teams.values()].sort((a, b) => a.day - b.day || (a.queue_no ?? 1e9) - (b.queue_no ?? 1e9));
  const w = window.open('', '_blank');
  w.document.write(`<html><head><title>GYROX team codes</title><style>
    body{font-family:Arial,sans-serif;margin:0} .g{display:grid;grid-template-columns:1fr 1fr 1fr;gap:0}
    .s{border:1px dashed #999;padding:14px;text-align:center;page-break-inside:avoid}
    .c{font-size:44px;font-weight:900;letter-spacing:.12em;margin:6px 0} .m{font-size:12px;color:#444}
    </style></head><body><div class="g">${teams.map((t) => `<div class="s"><div class="m">GYROX · TEAM CODE</div><div class="c">${esc(t.code)}</div>
    <div><b>${esc(t.name)}</b></div><div class="m">${CATS[t.category]} · Day ${t.day}${t.queue_no ? ' · Queue #' + t.queue_no : ''}</div>
    <div class="m">Check your timings: ${esc(location.origin + location.pathname.replace(/admin\.html$/, ''))}team.html</div></div>`).join('')}</div>
    <script>print()<\/script></body></html>`);
  w.document.close();
}

function exportCsv(views) {
  const head = ['code', 'team', 'category', 'day', 'members', 'status', 'dq', 'race_time', 'paused', 'penalty_s', 'total', ...SEQS.map((s) => s.short), ...SEQS.slice(0, 7).map((s) => `T${s.short}`)];
  const lines = [head.join(',')];
  for (const v of views) {
    const cells = [v.team.code, v.team.name, v.team.category, v.team.day, v.team.members, v.status, v.dq ? 'yes' : '', fmt(v.parentMs), fmt(v.pausedMs), v.penaltySec, fmt(v.totalMs),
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
    <div class="row between"><div><div class="label lime">Team · ${CATS[tm.category]} · Day ${tm.day}</div>
      <div class="row"><span class="display" style="font-size:40px">${esc(tm.code)}</span>${statusText(v)}</div></div>
      <button class="ghost sm" data-x>Close</button></div>
    <div class="timers"><div class="timer parent"><div class="label">Race time (net)</div><div class="t" data-tid="${tm.id}" data-k="parent"></div></div>
      <div class="timer"><div class="label">Total incl. +${v.penaltySec}s</div><div class="t" data-tid="${tm.id}" data-k="total"></div></div></div>
    <div class="mono muted" style="font-size:12px;margin-bottom:12px">Paused time excluded: ${fmt(v.pausedMs)}</div>

    <form id="tform" class="row" style="align-items:flex-end">
      <label class="f grow"><span class="label">Name</span><input name="name" value="${esc(tm.name)}" required></label>
      <label class="f" style="width:120px"><span class="label">Category</span><select name="category">${Object.entries(CATS).map(([k, l]) => `<option value="${k}" ${tm.category === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label class="f" style="width:80px"><span class="label">Day</span><select name="day"><option ${tm.day === 1 ? 'selected' : ''}>1</option><option ${tm.day === 2 ? 'selected' : ''}>2</option></select></label>
      <label class="f" style="width:90px"><span class="label">Queue #</span><input name="queue_no" type="number" value="${tm.queue_no ?? ''}"></label>
      <label class="f grow"><span class="label">Members</span><input name="members" value="${esc(tm.members)}"></label>
      <label class="f grow"><span class="label">Notes</span><input name="notes" value="${esc(tm.notes)}"></label>
      <button class="primary">Save team</button>
    </form>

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
    q(sb.from('teams').update({ name: fd.name.trim(), category: fd.category, day: +fd.day, queue_no: fd.queue_no ? +fd.queue_no : null, members: fd.members, notes: fd.notes }).eq('id', tm.id), 'Team saved');
  });
  $('[data-dq]', box)?.addEventListener('click', async () => {
    const r = await prompt2({ title: `Disqualify ${tm.code}?`, fields: [{ name: 'reason', label: 'Reason' }], submit: 'Disqualify', danger: true });
    if (r) rpc('admin_set_dq', { p_team: tm.id, p_dq: true, p_reason: r.reason }, `${tm.code} disqualified`);
  });
  $('[data-undq]', box)?.addEventListener('click', () => { if (confirm(`Reinstate ${tm.code}?`)) rpc('admin_set_dq', { p_team: tm.id, p_dq: false, p_reason: null }, 'Reinstated'); });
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
    const r = await prompt2({ title: `Add ${s.short} for ${tm.code}`, fields: [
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
    const r = await prompt2({ title: `Penalty for ${tm.code}`, fields: [
      { name: 's', label: 'Seconds', type: 'number', step: '0.1', inputmode: 'decimal' }, { name: 'r', label: 'Reason' }] });
    if (r) rpc('add_penalty', { p_code: tm.code, p_seconds: Number(r.s), p_reason: r.r, p_post: 'ADMIN' }, 'Penalty added');
  });
  $$('[data-delpen]', box).forEach((b) => b.addEventListener('click', async () => {
    const r = await prompt2({ title: 'Delete penalty', fields: [{ name: 'r', label: 'Why?' }], submit: 'Delete', danger: true });
    if (r) rpc('admin_delete_penalty', { p_id: b.dataset.delpen, p_reason: r.r }, 'Penalty deleted');
  }));
  $$('[data-restorepen]', box).forEach((b) => b.addEventListener('click', () => q(sb.from('penalties').update({ deleted_at: null, deleted_by: null, delete_reason: null }).eq('id', b.dataset.restorepen), 'Penalty restored')));
  $('[data-history]', box).addEventListener('click', () => { auditFilter = tm.code; tab = 'audit'; closeModal(); render(); });
  $('[data-delteam]', box).addEventListener('click', async () => {
    const r = await prompt2({ title: `Delete ${tm.code} and all its timings?`, fields: [{ name: 'c', label: `Type ${tm.code} to confirm` }], submit: 'Delete forever', danger: true });
    if (r && r.c.trim().toUpperCase() === tm.code) { await q(sb.from('teams').delete().eq('id', tm.id), 'Team deleted'); closeModal(); }
  });
  tick();
}

// ---------------------------------------------------------------------------
// LEADERBOARD (admin view; projector is board.html)
// ---------------------------------------------------------------------------
function renderResults(pane) {
  const { finished, onCourse, dq } = rankViews(store.views(), { cat: resCat, day: resDay });
  pane.innerHTML = `
    <div class="row between" style="margin-bottom:14px">
      <div class="row">
        <div class="seg-ctl">${[['all', 'All'], ...Object.entries(CATS)].map(([k, l]) => `<button data-cat="${k}" class="${resCat === k ? 'active' : ''}">${l}</button>`).join('')}</div>
        <div class="seg-ctl">${[['all', 'Both days'], ['1', 'Day 1'], ['2', 'Day 2']].map(([k, l]) => `<button data-rday="${k}" class="${resDay === k ? 'active' : ''}">${l}</button>`).join('')}</div>
      </div>
      <div class="row"><a class="btn sm primary" href="board.html?cat=${resCat}&day=${resDay}" target="_blank">Open on projector ↗</a><button class="sm" id="csv2">Export CSV</button></div>
    </div>
    <div class="panel plain scroll-x"><table>
      <thead><tr><th>#</th><th>Team</th><th>Cat</th><th>Day</th>${SEQS.map((s) => `<th class="num">${s.short}</th>`).join('')}<th class="num">Race</th><th class="num">Pen.</th><th class="num">Total</th></tr></thead>
      <tbody>${finished.map((v, i) => `<tr class="click" data-team="${v.team.id}"><td class="display lime">${i + 1}</td><td>${teamTag(v)}</td><td>${CATS[v.team.category]}</td><td>D${v.team.day}</td>
        ${SEQS.map((s) => `<td class="num">${v.segTimes[s.seq] ? fmt(v.segTimes[s.seq].ms, { tenths: false }) : ''}</td>`).join('')}
        <td class="num">${fmt(v.parentMs)}</td><td class="num red">${v.penaltySec ? '+' + v.penaltySec : ''}</td><td class="num lime"><b>${fmt(v.totalMs)}</b></td></tr>`).join('') || '<tr><td colspan="15" class="empty">No finishers yet.</td></tr>'}</tbody>
    </table></div>
    <div class="panel plain"><h3 class="display">On course · ${onCourse.length}</h3>
      ${onCourse.map((v) => `<div class="row between mono" style="padding:6px 0;border-bottom:1px solid var(--line)"><span>${teamTag(v)} ${statusText(v)}</span><span class="lime" data-tid="${v.team.id}" data-k="parent"></span></div>`).join('') || '<div class="empty">Nobody on course.</div>'}
    </div>
    ${dq.length ? `<div class="panel plain"><h3 class="display red">Disqualified</h3>${dq.map((v) => `<div class="mono" style="padding:4px 0">${teamTag(v)} <span class="muted">${esc(v.team.dq_reason || '')}</span></div>`).join('')}</div>` : ''}`;
  $$('[data-cat]', pane).forEach((b) => b.addEventListener('click', () => { resCat = b.dataset.cat; render(); }));
  $$('[data-rday]', pane).forEach((b) => b.addEventListener('click', () => { resDay = b.dataset.rday; render(); }));
  $$('[data-team]', pane).forEach((r) => r.addEventListener('click', () => openTeam(r.dataset.team)));
  $('#csv2').addEventListener('click', () => exportCsv([...finished, ...onCourse, ...dq]));
}

// ---------------------------------------------------------------------------
// VOLUNTEERS
// ---------------------------------------------------------------------------
function renderStaff(pane) {
  const staff = [...store.profiles.values()].sort((a, b) => (a.role === b.role ? a.username.localeCompare(b.username) : a.role === 'admin' ? -1 : 1));
  const counts = {};
  for (const s of store.segments.values()) { counts[s.started_by] = (counts[s.started_by] || 0) + 1; }
  pane.innerHTML = `
    <div class="panel" data-keep>
      <h3 class="display">Add a volunteer login</h3>
      <p class="muted mono" style="font-size:12px">Volunteers sign in with username + password. No email needed. Share the login in person.</p>
      <form id="addu" class="row" style="margin-top:12px;align-items:flex-end">
        <label class="f grow"><span class="label">Username</span><input name="u" required autocapitalize="none" placeholder="e.g. riya"></label>
        <label class="f grow"><span class="label">Full name</span><input name="n" required></label>
        <label class="f grow"><span class="label">Password (min 6)</span><input name="p" required minlength="6"></label>
        <label class="f" style="width:140px"><span class="label">Role</span><select name="r"><option value="volunteer">Volunteer</option><option value="admin">Admin</option></select></label>
        <button class="primary">Create</button>
      </form>
    </div>
    <div class="panel plain scroll-x" data-keep><table>
      <thead><tr><th>Username</th><th>Assigned to (edit, then tap away)</th><th>Role</th><th>Status</th><th class="num">Starts logged</th><th></th></tr></thead>
      <tbody>${staff.map((p) => `<tr data-user="${p.id}"><td class="mono">@${esc(p.username)}</td><td><input data-name value="${esc(p.full_name)}" placeholder="Volunteer's name" style="padding:6px;min-width:160px"></td>
        <td><select data-role style="padding:6px;width:130px" ${p.id === me.id ? 'disabled' : ''}><option value="volunteer" ${p.role === 'volunteer' ? 'selected' : ''}>Volunteer</option><option value="admin" ${p.role === 'admin' ? 'selected' : ''}>Admin</option></select></td>
        <td>${p.active ? '<span class="chip lime">Active</span>' : '<span class="chip red">Blocked</span>'}</td><td class="num">${counts[p.id] || 0}</td>
        <td class="num">${p.id === me.id ? '<span class="muted">you</span>' : `<button class="sm ghost" data-pw>Reset password</button> <button class="sm ghost" data-toggle>${p.active ? 'Block' : 'Unblock'}</button>`}</td></tr>`).join('')}</tbody>
    </table></div>`;
  $('#addu').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = Object.fromEntries(new FormData(e.target));
    const ok = await rpc('admin_create_user', { p_username: fd.u, p_password: fd.p, p_full_name: fd.n, p_role: fd.r }, `Login created: ${fd.u.trim().toLowerCase()}`);
    if (ok) e.target.reset();
  });
  $$('[data-user]', pane).forEach((tr) => {
    const id = tr.dataset.user;
    const p = store.profiles.get(id);
    $('[data-name]', tr).addEventListener('change', (e) => q(sb.from('profiles').update({ full_name: e.target.value.trim() }).eq('id', id), 'Name saved'));
    $('[data-role]', tr).addEventListener('change', (e) => q(sb.from('profiles').update({ role: e.target.value }).eq('id', id), 'Role updated'));
    $('[data-toggle]', tr)?.addEventListener('click', () => q(sb.from('profiles').update({ active: !p.active }).eq('id', id), p.active ? 'Blocked' : 'Unblocked'));
    $('[data-pw]', tr)?.addEventListener('click', async () => {
      const r = await prompt2({ title: `New password for @${p.username}`, fields: [{ name: 'p', label: 'Password (min 6)' }] });
      if (r) rpc('admin_set_password', { p_user: id, p_password: r.p }, 'Password changed');
    });
  });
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
  else if (e.tbl === 'penalties') what = `penalty +${r.seconds}s “${r.reason}”`;
  else if (e.tbl === 'teams') what = `team ${r.name}`;
  else if (e.tbl === 'profiles') what = `login @${r.username}`;
  const ch = changed.map((k) => `${k}: ${fmtv(k, e.old_row[k])} → ${fmtv(k, e.new_row[k])}`).join('; ');
  return `${OPS[e.op]} ${esc(what)}${ch ? ` <span class="muted">(${esc(ch)})</span>` : ''}`;
}

async function renderAudit(pane) {
  pane.innerHTML = `<div class="row between" style="margin-bottom:10px"><select id="af" style="max-width:340px"><option value="">All teams</option>${[...store.teams.values()].sort((a, b) => a.name.localeCompare(b.name)).map((t) => `<option value="${esc(t.code)}" ${t.code === auditFilter ? 'selected' : ''}>${esc(t.code)} · ${esc(t.name)}</option>`).join('')}</select><button class="sm" id="ar">Refresh</button></div>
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

sb.auth.onAuthStateChange((ev) => { if (ev === 'SIGNED_OUT') location.reload(); });
boot();

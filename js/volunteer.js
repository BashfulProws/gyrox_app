import {
  sb, configured, createStore, syncClock, getProfile, signOut, loginForm, notConfiguredHtml, now,
  POSTS, SEQS, seqForPost, fmt, segLabel, $, $$, esc, toast, errMsg, modal, brandBar, simBanner, beep, prompt2,
} from './core.js';
import { laneOf, hhmm } from './sched.js';
import { postPlan, closedPosts, onDuty } from './alloc.js';
import { postClear } from './rotation.js';

const app = $('#app');
const bar = $('#bar');
let me = null;
let store = null;
let post = localStorage.getItem('gyrox.post') || '';
let focusId = null; // team looked up by code
let mode = localStorage.getItem('gyrox.mode') || 'simple'; // 'simple' (default) or 'advanced'

const PENALTY_REASONS = [
  'Early tag', 'Tag/switch at Farmer\'s Carry or run', 'No arm band', 'Incomplete laps or reps',
  'Technique not followed', 'Left the marked route', 'Lighter load', 'Unsafe handling of weights', 'Interfering with other teams',
];

async function boot() {
  if (!configured) { app.innerHTML = notConfiguredHtml(); return; }
  me = await getProfile();
  if (!me) { bar.innerHTML = brandBar(); loginForm(app, boot); return; }
  if (!me.active) { app.innerHTML = `<div class="panel"><h2 class="display">Account inactive</h2><p class="muted">Ask an admin to activate your account.</p><button id="so">Sign out</button></div>`; $('#so').onclick = signOut; return; }
  await syncClock();
  store = createStore({ onChange: render, extra: ['event_config', 'station_presence', 'rotations'] });
  await store.loadAll().catch((e) => toast(errMsg(e), true));
  if (post) await ensureSignedIn(post);
  render();
  setInterval(tick, 100);
  setInterval(heartbeat, 30000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) heartbeat(); });
}

// ---------------------------------------------------------------------------
// Station sign-in (shift handover). The admin sees who is at which post.
// ---------------------------------------------------------------------------
let presence = JSON.parse(localStorage.getItem('gyrox.presence') || 'null'); // { id, post, name }
const savePresence = (p) => { presence = p; localStorage.setItem('gyrox.presence', JSON.stringify(p)); };

async function signOutPost() {
  if (!presence) return;
  const id = presence.id;
  savePresence(null);
  await sb.from('station_presence').update({ signed_out_at: new Date(now()).toISOString() }).eq('id', id).is('signed_out_at', null);
}

async function ensureSignedIn(p) {
  const row = presence && store.station_presence?.get(presence.id);
  if (presence && presence.post === p && row && !row.signed_out_at) return true;
  if (presence) await signOutPost();
  const others = onDuty(store, p).map((r) => r.name);
  const r = await prompt2({ title: `Sign in at ${p}`, submit: 'Sign in', fields: [
    { name: 'n', label: others.length ? `Your name (now at ${p}: ${others.join(', ')})` : 'Your name', value: localStorage.getItem('gyrox.myname') || me.full_name || '' },
  ] });
  if (!r || !r.n.trim()) { toast('Not signed in: the admin cannot see you at this post', true); return false; }
  const name = r.n.trim();
  localStorage.setItem('gyrox.myname', name);
  const { data, error } = await sb.from('station_presence').insert({ post: p, name, user_id: me.id }).select().single();
  if (error) { toast(errMsg(error), true); return false; }
  savePresence({ id: data.id, post: p, name });
  toast(`Signed in at ${p} as ${name}`);
  store.loadAll().catch(() => {});
  return true;
}

async function heartbeat() {
  if (!presence || document.hidden) return;
  const { data } = await sb.from('station_presence').update({ last_seen: new Date(now()).toISOString() }).eq('id', presence.id).is('signed_out_at', null).select();
  if (data && !data.length) { await store.loadAll().catch(() => {}); render(); } // signed out elsewhere: render() sends the phone back to the post list
}

function setPost(p, keepFocus = false) {
  post = p;
  localStorage.setItem('gyrox.post', p);
  if (!keepFocus) focusId = null;
  render();
  if (keepFocus) window.scrollTo({ top: 0, behavior: 'smooth' });
  if (p) ensureSignedIn(p).then(() => render());
  else signOutPost().then(() => render());
}

// A team keeps one lane (A or B) for the whole race. Runs are shared.
const laneOk = (v, p) => p[0] === 'R' || !laneOf(v) || laneOf(v) === p[0];
const postFor = (v, seq) => { const s = SEQS[seq - 1]; return s.run ? s.posts[0] : (laneOf(v) ? laneOf(v) + s.n : null); };
const postsFor = (v, seq) => { const p = postFor(v, seq); return p ? [p] : SEQS[seq - 1].posts; };

// Which station/run lanes are occupied right now (post -> team name).
function busyLanes() {
  const m = {};
  for (const sg of store.segments.values()) {
    if (!sg.ended_at && sg.post[0] !== 'R') m[sg.post] = store.teams.get(sg.team_id)?.name || '?';
  }
  return m;
}

function renderBar() {
  bar.innerHTML = brandBar(`
    <span class="conn ${store?.connected ? 'ok' : ''}" title="Live connection"></span>
    ${post ? `<button class="chip lime" id="chpost" style="padding:6px 10px">${post}</button>` : ''}
    <button class="chip ${presence ? '' : 'amber'}" id="me" style="padding:6px 10px">${esc(presence?.name || me.full_name || me.username)}${post && !presence ? ' · not signed in' : ''}</button>`);
  $('#chpost')?.addEventListener('click', () => setPost(''));
  $('#me').addEventListener('click', () => modal(`<h3 class="display">${esc(me.full_name || me.username)}</h3>
    <p class="label" style="margin:8px 0 16px">${esc(me.role)} · @${esc(me.username)}</p>
    <div class="stack">${me.role === 'admin' ? '<a class="btn primary" href="admin.html">Open admin panel</a>' : ''}
    ${presence ? `<button id="handover" class="warn">End my shift at ${esc(presence.post)} (hand over)</button>` : post ? `<button id="signin" class="primary">Sign in at ${esc(post)}</button>` : ''}
    <button id="mode">${mode === 'simple' ? 'Switch to advanced view' : 'Switch to simple view'}</button>
    <button id="so" class="danger">Sign out</button><button data-close class="ghost">Close</button></div>`, {
    onMount: (el, close) => {
      $('#so', el).addEventListener('click', async () => { await signOutPost(); signOut(); });
      $('#handover', el)?.addEventListener('click', async () => { close(); await signOutPost(); toast('Signed out. The next volunteer signs in on their phone.'); setPost(''); });
      $('#signin', el)?.addEventListener('click', async () => { close(); await ensureSignedIn(post); render(); });
      $('#mode', el).addEventListener('click', () => { close(); setMode(mode === 'simple' ? 'advanced' : 'simple'); });
    },
  }));
}

function postPicker() {
  app.dataset.shell = '';
  const row = (letter, title) => `<div class="label" style="margin:16px 0 8px">${title}</div><div class="posts">${[1, 2, 3, 4].map((n) => `<button data-post="${letter}${n}">${letter}${n}</button>`).join('')}</div>`;
  app.innerHTML = `<div class="panel"><div class="label lime">Step 1</div><h2 class="display" style="margin:6px 0 4px">Where are you posted?</h2>
    <p class="muted mono" style="font-size:13px">A and B are the two lanes of each station. R1–R4 are the 1 km runs (shared route).</p>
    ${row('A', 'Lane A · stations 1–4')}${row('B', 'Lane B · stations 1–4')}${row('R', 'Runs · after each station')}
    <div class="label" style="margin-top:16px">${SEQS.filter((s) => !s.run).map((s) => `${s.n} ${esc(s.name)}`).join(' · ')}</div></div>`;
  $$('button[data-post]', app).forEach((b) => b.addEventListener('click', () => setPost(b.dataset.post)));
}

let moving = false;
function render() {
  if (!store) return;
  simBanner(store);
  // Signed out by the admin (or on another device): back to the post list.
  const mine = presence && store.station_presence?.get(presence.id);
  if (mine && mine.signed_out_at && !moving) {
    const was = presence.post;
    savePresence(null);
    post = ''; localStorage.setItem('gyrox.post', ''); focusId = null; app.dataset.shell = '';
    toast(`You were signed out of ${was}. Pick your post to sign in again.`, true);
  }
  renderBar();
  if (!post) { postPicker(); return; }
  const mySeq = seqForPost(post);
  const t = now();
  const views = store.views(t);
  const here = views.filter((v) => v.current && v.current.post === post);
  const coming = views.filter((v) => !v.dq && !here.includes(v) && laneOk(v, post) && (
    (v.status === 'transition' && v.nextSeq === mySeq) || (v.current && v.current.seq === mySeq - 1)
  )).sort((a, b) => (a.status === 'transition' ? -1 : 1) - (b.status === 'transition' ? -1 : 1));
  const recent = views.filter((v) => !here.includes(v) && !coming.includes(v) && v.segs.some((s) => s.post === post && s.ended_at && t - new Date(s.ended_at) < 10 * 60000) && v.status !== 'finished');
  const finishedHere = []; // finished teams leave the volunteer lists (admin handles any later change)
  const focus = focusId ? views.find((v) => v.team.id === focusId && v.status !== 'finished') : null;
  const sq = SEQS[mySeq - 1];

  if (mode === 'simple') { renderSimple(views, here, coming, t); return; }
  if (app.dataset.shell !== post) {
    app.dataset.shell = post;
    app.innerHTML = `
    <div class="panel">
      <div class="row between"><div><div class="label lime">${post[0] === 'R' ? 'Run' : 'Lane ' + post[0]} · ${sq.short}</div>
      <h2 class="display" style="margin-top:4px">${esc(sq.name)}</h2></div><div class="display lime" style="font-size:44px">${post}</div></div>
      <div class="postbar" id="postbar">${POSTS.slice().sort((a, b) => seqForPost(a) - seqForPost(b) || a.localeCompare(b)).map((p) => `<button type="button" data-jump="${p}" class="${p === post ? 'sel' : ''}">${p}</button>`).join('')}</div>
      <form id="cf" class="row" style="margin-top:14px">
        <input id="code" class="grow" list="tnames" placeholder="Team name" autocomplete="off" spellcheck="false" style="font-size:20px"><datalist id="tnames"></datalist>
        <button class="primary" style="padding:18px">Find</button>
      </form>
      <select id="pick" class="pick" aria-label="Pick a team"></select>
    </div><div id="lists"></div>`;
    $$('[data-jump]').forEach((b) => b.addEventListener('click', () => setPost(b.dataset.jump, true)));
    $('#postbar [data-jump].sel')?.scrollIntoView({ inline: 'center', block: 'nearest' });
    $('#cf').addEventListener('submit', (e) => {
      e.preventDefault();
      const q = $('#code').value.trim();
      if (!q) return;
      const tm = store.teamByName(q);
      if (!tm) { toast(`No single team matches "${q}". Pick it from the list.`, true); return; }
      if (store.view(tm).status === 'finished') { toast(`${tm.name} has finished. Ask the admin if its times need a change.`, true); return; }
      focusId = tm.id;
      $('#code').value = '';
      $('#code').blur();
      render();
    });
    $('#pick').addEventListener('change', (e) => {
      if (!e.target.value) return;
      focusId = e.target.value;
      e.target.value = '';
      e.target.blur();
      render();
    });
  }
  fillPicker(views, coming, here);
  // Show each team once: if the team you looked up is already on your post, open it in place
  // instead of repeating it in a separate "Team found" card.
  const focusHere = !!focus && here.includes(focus);
  const lists = $('#lists');
  lists.innerHTML = `${rotationHtml(views, t)}${incomingHtml(views, t)}
    ${focus && !focusHere ? `<div class="label" style="margin:4px 0 8px">Team found</div>${card(focus, true)}` : ''}
    <div class="label" style="margin:18px 0 8px">On ${post} now · ${here.length}</div>
    ${here.length ? here.map((v) => card(v, focusHere && v.team.id === focus.team.id)).join('') : `<div class="empty">No team on ${post}. Find the team by name above to start one.</div>`}
    <div class="label" style="margin:18px 0 8px">Coming to ${sq.short} · ${coming.length}</div>
    ${coming.length ? coming.filter((v) => v !== focus).map((v) => mini(v)).join('') : '<div class="empty">Nobody on the way yet.</div>'}
    ${recent.length || finishedHere.length ? `<div class="label" style="margin:18px 0 8px">Left ${post} recently</div>${[...recent, ...finishedHere].filter((v) => v !== focus).map((v) => mini(v)).join('')}` : ''}
  `;
  bindRotation();
  $$('[data-open]', lists).forEach((b) => b.addEventListener('click', () => { focusId = b.dataset.open; render(); window.scrollTo({ top: 0, behavior: 'smooth' }); }));
  $$('[data-act]', lists).forEach((b) => b.addEventListener('click', () => act(b.dataset.act, b.dataset.code, b.dataset.seg, b.dataset.post)));
  $$('[data-goto]', lists).forEach((b) => b.addEventListener('click', () => { focusId = b.dataset.team; setPost(b.dataset.goto, true); }));
  tick();
}

// Dropdown of team names, as an alternative to typing.
// Teams on or heading to this post come first, then every other team by name.
function fillPicker(views, coming, here) {
  const sel = $('#pick');
  if (!sel || document.activeElement === sel) return; // don't rebuild while someone is picking
  const opt = (v) => `<option value="${v.team.id}">${esc(v.team.name)}</option>`;
  const dl = $('#tnames');
  if (dl) { const h = views.filter((v) => v.status !== 'finished' && !v.dq).map((v) => `<option value="${esc(v.team.name)}">`).join(''); if (dl.dataset.sig !== h) { dl.innerHTML = h; dl.dataset.sig = h; } }
  // At the start lanes, teams the desk has called (but not started) count as coming.
  const called = seqForPost(post) === 1 ? views.filter((v) => v.status === 'waiting' && !v.dq && v.team.called_at && laneOk(v, post)) : [];
  const near = [...here, ...coming, ...called];
  const rest = views.filter((v) => !near.includes(v) && !v.dq && v.status !== 'finished')
    .sort((a, b) => a.team.day - b.team.day || a.team.name.localeCompare(b.team.name));
  const html = `<option value="">or pick a team from the list ▾</option>`
    + (near.length ? `<optgroup label="On or coming to ${post}">${near.map(opt).join('')}</optgroup>` : '')
    + (rest.length ? `<optgroup label="All other teams">${rest.map(opt).join('')}</optgroup>` : '');
  if (sel.dataset.sig !== html) { sel.innerHTML = html; sel.dataset.sig = html; }
}

function statusChip(v) {
  if (v.dq) return '<span class="chip red">DQ</span>';
  if (v.openPause) return `<span class="chip amber pulse">Paused</span>`;
  if (v.status === 'finished') return '<span class="chip cyan">Finished</span>';
  if (v.status === 'on') return `<span class="chip lime">On ${v.current.post}</span>`;
  if (v.status === 'transition') return `<span class="chip">Moving to ${segLabel(v.nextSeq)}</span>`;
  return '<span class="chip">Not started</span>';
}

function strip(v) {
  return `<div class="strip">${SEQS.map((s) => {
    const seg = v.segs.find((x) => x.seq === s.seq);
    let c = '';
    if (seg?.ended_at) c = 'done';
    else if (seg) c = v.openPause ? 'paused' : 'on';
    return `<div class="${c} ${s.run ? 'run' : ''}" title="${s.short}"></div>`;
  }).join('')}</div>`;
}

function mini(v) {
  return `<div class="card ${v.openPause ? 'paused' : ''}" data-open="${v.team.id}" style="cursor:pointer">
    <div class="row between"><div><span class="display" style="font-size:18px">${esc(v.team.name)}</span></div>${statusChip(v)}</div>
    <div class="row between mono" style="margin-top:8px;font-size:13px"><span class="muted">Race</span>
    <span data-tid="${v.team.id}" data-k="parent">${fmt(v.parentMs)}</span></div>
    <div style="margin-top:8px">${strip(v)}</div></div>`;
}

function card(v, isFocus = false) {
  const mySeq = seqForPost(post);
  const code = esc(v.team.code);
  const t = now();
  const onMine = v.current && v.current.post === post;
  const dueHere = !v.current && v.nextSeq === mySeq && v.status !== 'finished';
  const lastEnded = [...v.segs].reverse().find((s) => s.ended_at);
  const canUndoStart = onMine && v.current.started_by === me.id && t - new Date(v.current.started_at) < 120000 && !v.openPause;
  const canUndoStop = !v.current && lastEnded && lastEnded.post === post && lastEnded.ended_by === me.id && t - new Date(lastEnded.ended_at) < 120000 && !v.openPause;

  let main = '';
  let note = '';
  if (v.dq) note = `<span class="red">Disqualified${v.team.dq_reason ? ': ' + esc(v.team.dq_reason) : ''}</span>`;
  else if (v.openPause) main = `<button class="warn big" data-act="resume" data-code="${code}">Resume</button>`;
  else if (onMine) main = `<button class="danger big" data-act="stop" data-code="${code}">Stop ${post}</button>`;
  else if (dueHere && !laneOk(v, post)) {
    const p = postFor(v, mySeq);
    note = `<span class="amber">${esc(v.team.name)} races in lane ${laneOf(v)}. It must start on <b>${p}</b>, not ${post}.</span>`;
    main = `<button class="primary" data-goto="${p}" data-team="${v.team.id}">Go to ${p} →</button>`;
  }
  else if (dueHere) {
    const busy = busyLanes();
    if (post[0] === 'R' || !busy[post]) {
      main = `<button class="primary big" data-act="start" data-code="${code}" data-post="${post}">Start ${post}</button>`;
    } else {
      note = `<span class="amber">${post} is busy with team ${esc(busy[post])}. This team must wait for ${post} (it stays in lane ${post[0]}).</span>`;
      if (v.raceStart) main = `<button class="warn big" data-act="pausebusy" data-code="${code}">Pause clock · station busy</button>`;
    }
  }
  else if (v.status === 'finished') note = 'Race finished.';
  else if (v.current) note = `Team is on <b>${v.current.post}</b> right now.`;
  else {
    note = `Team is due at <b>${segLabel(v.nextSeq)}</b> next.`;
    const busy = busyLanes();
    main = `<div class="btns">${postsFor(v, v.nextSeq).map((p) => `<button class="${busy[p] ? 'ghost' : 'primary'}" data-goto="${p}" data-team="${v.team.id}">Go to ${p}${busy[p] ? ` (busy: ${esc(busy[p])})` : ' →'}</button>`).join('')}</div>`;
  }

  const segK = v.current ? 'seg' : 'trans';
  const segTitle = v.current ? `${v.current.post} · ${SEQS[v.current.seq - 1].name}` : v.status === 'transition' ? `Transition → ${segLabel(v.nextSeq)}` : 'Station';

  return `<div class="card ${isFocus ? 'picked' : ''} ${v.dq ? 'dq' : v.openPause ? 'paused' : v.current ? 'on' : v.status === 'finished' ? 'done' : ''}">
    <div class="row between"><div><span class="display" style="font-size:28px">${esc(v.team.name)}</span>
      <div class="muted" style="margin-top:2px">${esc(v.team.members || '')}${laneOf(v) ? ` · Lane ${laneOf(v)}` : ''}</div></div>
      <div class="stack" style="text-align:right">${statusChip(v)}${isFocus ? `<button class="sm ghost" data-open="">Close</button>` : ''}</div></div>
    <div class="timers">
      <div class="timer parent ${v.openPause ? 'paused' : ''}"><div class="label">Race (parent)</div><div class="t" data-tid="${v.team.id}" data-k="parent">${fmt(v.parentMs)}</div></div>
      <div class="timer ${v.openPause && v.openPause.scope === 'both' ? 'paused' : ''}"><div class="label">${esc(segTitle)}</div><div class="t" data-tid="${v.team.id}" data-k="${segK}">--:--</div></div>
    </div>
    ${v.openPause ? `<div class="mono amber" style="font-size:13px;margin-bottom:10px">⏸ Paused (${v.openPause.scope === 'both' ? 'station + race clock' : 'race clock'}) by ${esc(store.name(v.openPause.paused_by))}: ${esc(v.openPause.reason)}</div>` : ''}
    ${note ? `<div class="mono" style="font-size:13px;margin-bottom:10px">${note}</div>` : ''}
    ${main}
    <div class="btns three" style="margin-top:8px">
      ${!v.dq && !v.openPause && v.raceStart && v.status !== 'finished' ? `<button class="ghost sm" data-act="pause" data-code="${code}">Pause</button>` : '<span></span>'}
      ${!v.dq ? `<button class="ghost sm" data-act="penalty" data-code="${code}">+ Penalty</button>` : '<span></span>'}
      ${canUndoStart ? `<button class="ghost sm" data-act="undo" data-code="${code}" data-seg="${v.current.id}">Undo start</button>`
        : canUndoStop ? `<button class="ghost sm" data-act="undo" data-code="${code}" data-seg="${lastEnded.id}">Undo stop</button>` : '<span></span>'}
    </div>
    <div style="margin-top:12px">${strip(v)}</div>
    ${v.pens.length ? `<div class="mono" style="font-size:12px;margin-top:10px"><span class="red">+${v.penaltySec}s penalties</span> <span class="muted">· ${v.pens.map((p) => `${p.seconds}s ${esc(p.reason)}`).join(' · ')}</span></div>` : ''}
  </div>`;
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
    else if (k === 'seg' && v.current) val = v.segTimes[v.current.seq].ms;
    else if (k === 'trans') { const last = v.segs[v.segs.length - 1]; val = last ? v.transitions[last.seq]?.ms ?? null : null; }
    el.textContent = fmt(val);
  });
}

async function rpc(name, args, okMsg) {
  const { data, error } = await sb.rpc(name, args);
  if (error) { toast(errMsg(error), true); return null; }
  if (okMsg) toast(okMsg);
  await store.loadAll().catch(() => {});
  return data ?? true;
}

function askReason({ title, withSeconds = false }) {
  return new Promise((resolve) => {
    let done = false;
    modal(`<h3 class="display" style="margin-bottom:14px">${esc(title)}</h3>
      <form class="stack">
        ${withSeconds ? `<label class="f"><span class="label">Seconds to add</span><input name="s" type="number" inputmode="decimal" step="0.1" min="0.1" required></label>
          <div class="row">${[10, 15, 30, 60].map((s) => `<button type="button" class="sm" data-s="${s}">+${s}s</button>`).join('')}</div>` : ''}
        <label class="f"><span class="label">Reason</span><input name="r" list="reasons" required autocomplete="off"></label>
        <div class="reasons">${(withSeconds ? PENALTY_REASONS.slice(0, 6) : ['Station busy', 'Course blocked', 'Equipment issue', 'Medical check']).map((r) => `<button type="button" class="sm ghost" data-r="${esc(r)}">${esc(r)}</button>`).join('')}</div>
        <datalist id="reasons">${(withSeconds ? PENALTY_REASONS : ['Station busy', 'Equipment issue', 'Medical check', 'Course blocked', 'Referee review', 'Weather']).map((r) => `<option value="${esc(r)}">`).join('')}</datalist>
        <div class="btns"><button type="button" data-close class="ghost">Cancel</button><button class="primary">Confirm</button></div>
      </form>`, {
      onMount(el, close) {
        const f = $('form', el);
        $$('[data-s]', el).forEach((b) => b.addEventListener('click', () => { f.s.value = b.dataset.s; }));
        $$('[data-r]', el).forEach((b) => b.addEventListener('click', () => { f.r.value = b.dataset.r; $$('[data-r]', el).forEach((x) => x.classList.toggle('sel', x === b)); }));
        if (withSeconds) f.s.focus();
        f.addEventListener('submit', (e) => { e.preventDefault(); done = true; resolve({ s: f.s?.value, r: f.r.value }); close(); });
        $('[data-close]', el).addEventListener('click', () => { if (!done) resolve(null); });
      },
    });
  });
}

const busy = new Set();
async function act(kind, code, segId, atPost) {
  const key = kind + code;
  const nm = store.teamByCode(code)?.name || code;
  if (busy.has(key)) return;
  busy.add(key);
  try {
    if (kind === 'start') {
      const p = atPost || post;
      const ok = await rpc('start_segment', { p_code: code, p_post: p }, `${nm} started on ${p}`);
      if (ok && p !== post) setPost(p, true);
    } else if (kind === 'stop') {
      const ok = await rpc('end_segment', { p_code: code, p_post: post }, mode === 'simple' ? `${nm} stopped on ${post}` : `${nm} stopped on ${post}. Tap “Go to” to follow it.`);
      if (ok) {
        const tm = store.teamByCode(code);
        if (tm) { if (mode === 'simple') { doneId = tm.id; focusId = null; } else focusId = tm.id; render(); }
      }
    }
    else if (kind === 'resume') await rpc('resume_team', { p_code: code }, `${nm} resumed`);
    else if (kind === 'pausebusy') await rpc('pause_team', { p_code: code, p_post: post, p_reason: 'Station busy' }, `${nm} paused: station busy. Resume when ${post} frees.`);
    else if (kind === 'pause') {
      // Stop the clock first, then ask why. The reason is added to the pause afterwards.
      const ok = await rpc('pause_team', { p_code: code, p_post: post, p_reason: 'Reason not given yet' }, `${nm} paused`);
      if (ok) {
        const r = await askReason({ title: `${nm} is paused. Why?` });
        if (r && r.r.trim()) await rpc('set_pause_reason', { p_code: code, p_reason: r.r });
      }
    } else if (kind === 'penalty') {
      const r = await askReason({ title: `Penalty for ${nm}`, withSeconds: true });
      if (r) await rpc('add_penalty', { p_code: code, p_seconds: Number(r.s), p_reason: r.r, p_post: post }, `+${r.s}s logged for ${nm}`);
    } else if (kind === 'undo') {
      if (confirm('Undo your last tap for this team?')) await rpc('undo_segment', { p_segment: segId }, 'Undone');
    }
  } finally {
    busy.delete(key);
  }
}

// ---------------------------------------------------------------------------
// SIMPLE MODE (default): one team at a time, one big button.
// The full view ("Advanced") is one tap away for station leads.
// ---------------------------------------------------------------------------
let doneId = null; // team this volunteer just stopped, shown as "Done" until "Next team"

function stationName(p) { const s = SEQS[seqForPost(p) - 1]; return s.run ? `1 km Run ${s.n}` : s.name; }

function renderSimple(views, here, coming, t) {
  const mySeq = seqForPost(post);
  // Teams waiting for this post: on the way, plus (at the start lanes) teams the desk has called.
  const called = mySeq === 1 ? views.filter((v) => v.status === 'waiting' && !v.dq && v.team.called_at && laneOk(v, post))
    .sort((a, b) => new Date(a.team.called_at) - new Date(b.team.called_at)) : [];
  const waiting = [...coming, ...called];
  const byId = (id) => views.find((v) => v.team.id === id && v.status !== 'finished');
  // Teams still on an earlier post show in the incoming alert, not as the main card.
  const main = (focusId && byId(focusId)) || (doneId && byId(doneId)) || here[0] || waiting.find((v) => !v.current) || null;
  if (main && main.team.id === doneId && main.current?.post === post) doneId = null;

  if (app.dataset.shell !== 'simple:' + post) {
    app.dataset.shell = 'simple:' + post;
    app.innerHTML = `
    <div class="s-head">
      <span class="display lime" style="font-size:34px">${post}</span>
      <span class="display grow" style="font-size:16px">${esc(stationName(post))}</span>
      <button class="sm ghost" id="chg">Change post</button>
    </div>
    <div id="smain"></div>
    <details class="s-find"><summary class="label">Find a team by name</summary>
      <form id="cf" class="row" style="margin-top:10px">
        <input id="code" class="grow" list="tnames" placeholder="Team name" autocomplete="off" spellcheck="false" style="font-size:20px"><datalist id="tnames"></datalist>
        <button class="primary" style="padding:18px">Find</button>
      </form>
      <select id="pick" class="pick" aria-label="Pick a team"></select>
    </details>
    <div id="slist"></div>
    <div class="s-foot"><button class="sm ghost" id="adv">Switch to advanced view</button></div>`;
    $('#chg').addEventListener('click', () => setPost(''));
    $('#adv').addEventListener('click', () => setMode('advanced'));
    $('#cf').addEventListener('submit', (e) => {
      e.preventDefault();
      const q = $('#code').value.trim();
      if (!q) return;
      const tm = store.teamByName(q);
      if (!tm) { toast(`No single team matches "${q}". Pick it from the list.`, true); return; }
      if (store.view(tm).status === 'finished') { toast(`${tm.name} has finished. Ask the admin if its times need a change.`, true); return; }
      focusId = tm.id; doneId = null;
      $('#code').value = ''; $('#code').blur();
      $('.s-find').open = false;
      render(); window.scrollTo({ top: 0, behavior: 'smooth' });
    });
    $('#pick').addEventListener('change', (e) => {
      if (!e.target.value) return;
      focusId = e.target.value; doneId = null;
      e.target.value = ''; e.target.blur();
      $('.s-find').open = false;
      render(); window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  }
  fillPicker(views, coming, here);

  $('#smain').innerHTML = rotationHtml(views, t) + incomingHtml(views, t, main?.team.id) + (main ? bigCard(main, t) : `<div class="s-card idle"><div class="s-state">Waiting for a team</div>
    <p class="mono muted" style="margin:8px 0 0">The next team for ${post} will show here by itself. You can also find a team by name below.</p></div>`);

  const others = here.filter((v) => v !== main);
  const plan = postPlan(store, post, views, t);
  const queue = plan.expected.filter((x) => x.v !== main);
  $('#slist').innerHTML = `
    ${others.length ? `<div class="label" style="margin:18px 0 8px">Also on ${post} now</div>${others.map((v) => `
      <div class="s-row on"><div class="grow" data-open="${v.team.id}"><b class="display">${esc(v.team.name)}</b>
        <div class="mono lime" data-tid="${v.team.id}" data-k="seg"></div></div>
        ${v.openPause ? '<span class="chip amber">Paused</span>' : `<button class="danger" data-act="stop" data-code="${esc(v.team.code)}">Stop</button>`}</div>`).join('')}` : ''}
    <div class="label" style="margin:18px 0 8px">Coming to ${post} · ${queue.length}</div>
    ${queue.length ? queue.map((x) => `<div class="s-row" data-open="${x.v.team.id}"><div class="grow"><b class="display">${esc(x.v.team.name)}</b>
        <div class="mono muted" style="font-size:11px">${x.state === 'arriving' ? 'arriving now' : x.v.current ? 'on ' + x.v.current.post + ' · ~' + hhmm(x.eta) : '~' + hhmm(x.eta)}${x.paused ? ' · paused' : ''}</div></div>
      <span class="pill ${x.confirmed ? 'conf' : ''}">${x.confirmed ? 'confirmed' : 'proposed'}</span></div>`).join('')
      : '<div class="empty">No other team on the way.</div>'}
    <div class="btns" style="margin-top:16px"><button class="ghost" id="issue">Report a problem at ${post}</button></div>`;
  $('#issue', app)?.addEventListener('click', reportIssue);

  $$('[data-open]', app).forEach((b) => b.addEventListener('click', () => { focusId = b.dataset.open; doneId = null; render(); window.scrollTo({ top: 0, behavior: 'smooth' }); }));
  $$('[data-act]', app).forEach((b) => b.addEventListener('click', () => act(b.dataset.act, b.dataset.code, b.dataset.seg, b.dataset.post)));
  $$('[data-lanereq]', app).forEach((b) => b.addEventListener('click', () => laneRequest(b.dataset.lanereq)));
  bindRotation();
  $$('[data-goto]', app).forEach((b) => b.addEventListener('click', () => { focusId = b.dataset.team; doneId = null; setPost(b.dataset.goto, true); }));
  $('[data-next]', app)?.addEventListener('click', () => { focusId = null; doneId = null; render(); });
  tick();
}

function bigCard(v, t) {
  const mySeq = seqForPost(post);
  const code = esc(v.team.code);
  const head = (state, cls = '') => `<div class="s-state ${cls}">${state}</div>
    <div class="row between" style="margin-top:6px"><div><div class="display" style="font-size:40px">${esc(v.team.name)}</div>
    <div class="muted">${esc(v.team.members || '')}${laneOf(v) ? ` · Lane ${laneOf(v)}` : ''}</div></div>
    ${focusId === v.team.id ? '<button class="sm ghost" data-next>Close</button>' : ''}</div>`;
  const total = `<div class="s-total">Total time <span data-tid="${v.team.id}" data-k="parent">${fmt(v.parentMs)}</span></div>`;
  const pen = v.pens.length ? `<div class="mono red" style="font-size:13px;margin-top:8px">+${v.penaltySec}s penalties</div>` : '';
  const extras = `<div class="btns" style="margin-top:10px"><button class="ghost" data-act="penalty" data-code="${code}">+ Penalty</button>
    ${v.raceStart && v.status !== 'finished' ? `<button class="ghost pz" data-act="pause" data-code="${code}">Pause</button>` : '<span></span>'}</div>`;
  const lastEnded = [...v.segs].reverse().find((s) => s.ended_at);

  if (v.dq) return `<div class="s-card dq">${head('Disqualified', 'red')}<p class="mono">${esc(v.team.dq_reason || '')}</p></div>`;

  if (v.openPause) {
    return `<div class="s-card paused">${head('Paused', 'amber')}
      <div class="s-clock amber" data-tid="${v.team.id}" data-k="${v.current ? 'seg' : 'parent'}">--:--</div>
      <p class="mono amber" style="font-size:13px">${esc(v.openPause.reason)}</p>
      <button class="warn huge" data-act="resume" data-code="${code}">Resume</button>${total}</div>`;
  }

  if (v.current && v.current.post === post) {
    return `<div class="s-card on">${head(`On ${post} · tap Stop when they finish`, 'lime')}
      <div class="s-clock" data-tid="${v.team.id}" data-k="seg">--:--</div>${total}
      <button class="danger huge" data-act="stop" data-code="${code}">Stop</button>${extras}${pen}</div>`;
  }

  if (!v.current && v.status !== 'finished' && lastEnded && lastEnded.post === post) {
    const next = v.nextSeq ? SEQS[v.nextSeq - 1] : null;
    const busy = busyLanes();
    return `<div class="s-card done">${head('Done ✓', 'cyan')}
      <div class="s-clock cyan">${fmt(v.segTimes[mySeq]?.ms)}</div>
      <div class="s-total">Time on ${post}</div>
      <button class="primary huge" data-next>Next team</button>
      ${next ? `<div class="mono muted" style="font-size:13px;margin-top:12px">Moving with this team? ${postsFor(v, next.seq).map((p) => `<button class="sm ghost" data-goto="${p}" data-team="${v.team.id}">Go to ${p}${busy[p] ? ' (busy)' : ''}</button>`).join(' ')}</div>` : ''}
      ${extras}</div>`;
  }
  if (v.status === 'finished') {
    return `<div class="s-card done">${head('Race finished ✓', 'cyan')}<div class="s-total">Final time ${fmt(v.totalMs)}</div>
      <button class="primary huge" data-next>Next team</button></div>`;
  }

  if (!v.current && v.nextSeq === mySeq) {
    const busy = busyLanes();
    let btn;
    if (!laneOk(v, post)) {
      const p = postFor(v, mySeq);
      return `<div class="s-card idle">${head('Wrong lane', 'amber')}<p class="mono" style="font-size:14px">This team races in lane ${laneOf(v)}. It starts on <b>${p}</b>, not ${post}.</p>
        <button class="ghost huge" data-goto="${p}" data-team="${v.team.id}">Go to ${p}</button></div>`;
    }
    if (post[0] === 'R' || !busy[post]) btn = `<button class="go huge" data-act="start" data-code="${code}" data-post="${post}">Start</button>`;
    else btn = `<p class="mono amber" style="font-size:14px">${post} is busy with ${esc(busy[post])}. This team stays in lane ${post[0]} and waits for ${post}.</p>
      ${v.raceStart ? `<button class="warn huge" data-act="pausebusy" data-code="${code}">Pause clock · station busy</button>` : ''}
      <button class="ghost" style="margin-top:8px;width:100%" data-lanereq="${v.team.id}">Ask admin: switch to lane ${post[0] === 'A' ? 'B' : 'A'}</button>`;
    return `<div class="s-card ready">${head(`Up next · tap Start on the signal`, 'green')}
      ${v.raceStart ? total : ''}${btn}</div>`;
  }

  // Team is somewhere else.
  const where = v.current ? `This team is on <b>${v.current.post}</b> right now.` : `This team is due at <b>${segLabel(v.nextSeq)}</b> next.`;
  return `<div class="s-card idle">${head('Not at your post', 'muted')}<p class="mono" style="font-size:14px">${where}</p>
    <button class="ghost huge" data-next>Back</button></div>`;
}

function setMode(m) {
  mode = m;
  localStorage.setItem('gyrox.mode', m);
  app.dataset.shell = '';
  render();
  window.scrollTo({ top: 0 });
}

sb.auth.onAuthStateChange((ev) => { if (ev === 'SIGNED_OUT') location.reload(); });
boot();

// ---------------------------------------------------------------------------
// Incoming-team alert: who is expected next at my post (proposed or confirmed).
// Vibrates and beeps when a new team is expected, when it is arriving now,
// and flashes "Changed" when the expected team is replaced by another.
// ---------------------------------------------------------------------------
const lastNext = {}; // post -> { id, state, name }
let changed = null;  // { post, from, until }

function incomingHtml(views, t, mainId = null) {
  const plan = postPlan(store, post, views, t);
  const closed = closedPosts(store).has(post);
  const nx = plan.next;
  const prev = lastNext[post];
  const curId = nx?.v.team.id || null;
  if (prev !== undefined) {
    const prevGone = prev && prev.id !== curId && !plan.here.some((v) => v.team.id === prev.id);
    if (curId && prevGone) { changed = { post, from: prev.name, until: Date.now() + 20000 }; alertMe('high'); }
    else if (curId && !prev) alertMe('normal');
    else if (curId && prev && prev.id === curId && prev.state !== 'arriving' && nx.state === 'arriving') alertMe('high');
  }
  lastNext[post] = nx ? { id: curId, state: nx.state, name: nx.v.team.name } : null;
  const showChanged = changed && changed.post === post && Date.now() < changed.until && nx;
  let html = '';
  if (closed) html += `<div class="al-crit"><b>${post} is CLOSED by the admin.</b> <span class="mono" style="font-size:13px">Do not start teams here. Teams due here wait for the admin's decision.</span></div>`;
  if (nx && (nx.v.team.id !== mainId || showChanged)) {
    const what = nx.state === 'arriving' ? 'Arriving now · get ready to start' : nx.state === 'onway' ? `On the way · ~${hhmm(nx.eta)}` : `Expected later · ~${hhmm(nx.eta)}`;
    html += `<div class="v-alert ${showChanged ? 'changed' : ''}">
      <div class="label ${showChanged ? 'amber' : 'lime'}">${showChanged ? `Changed · was ${esc(changed.from)}` : 'Next team for ' + post}</div>
      <div class="row between"><span class="big">${esc(nx.v.team.name)}</span><span class="pill ${nx.confirmed ? 'conf' : ''}">${nx.confirmed ? 'confirmed' : 'proposed'}</span></div>
      <div class="mono" style="font-size:13px">${what}${nx.paused ? ' · team is paused' : ''}${laneOf(nx.v) ? ` · lane ${laneOf(nx.v)}` : ''}${nx.v.team.members ? ` · ${esc(nx.v.team.members)}` : ''}</div></div>`;
  }
  return html;
}

function alertMe(kind) {
  if (navigator.vibrate) navigator.vibrate(kind === 'high' ? [200, 100, 200, 100, 200] : [150]);
  beep(kind);
}

async function laneRequest(teamId) {
  const tm = store.teams.get(teamId);
  if (!tm) return;
  const to = post[0] === 'A' ? 'B' : 'A';
  const target = to + post[1];
  if (!confirm(`Ask the admin to move ${tm.name} to lane ${to} (${target})? The team keeps waiting until the admin approves.`)) return;
  const { error } = await sb.rpc('staff_event', { p_kind: 'lane_req', p_post: post, p_team: teamId,
    p_title: `Lane switch request: ${tm.name} → ${target}`, p_body: `${post} is busy · asked by ${presence?.name || me.full_name || me.username}`, p_data: { team_id: teamId, to_lane: to, from_post: post } });
  if (error) return toast(errMsg(error), true);
  toast('Request sent to the admin');
}

async function reportIssue() {
  const r = await prompt2({ title: `Problem at ${post}`, submit: 'Send to admin', danger: true, fields: [
    { name: 'k', label: 'What happened', type: 'select', value: 'Equipment broken', options: [['Equipment broken', 'Equipment broken'], ['Station cannot be used', 'Station cannot be used'], ['Injury / medical', 'Injury / medical'], ['Need help at this post', 'Need help at this post'], ['Other', 'Other']] },
    { name: 'd', label: 'Details (optional)', required: false },
  ] });
  if (!r) return;
  const { error } = await sb.rpc('staff_event', { p_kind: r.k === 'Need help at this post' ? 'help' : 'issue', p_post: post, p_team: null,
    p_title: `${post}: ${r.k}`, p_body: `${r.d || ''}${r.d ? ' · ' : ''}from ${presence?.name || me.full_name || me.username}` });
  if (error) return toast(errMsg(error), true);
  toast('Sent. The admin gets an alarm.');
}

// ---------------------------------------------------------------------------
// Rotation: "Your new posting" banner. The move button unlocks only when this
// post has no team on it and none confirmed on the way.
// ---------------------------------------------------------------------------
let rotSeen = null;
function myMove() {
  if (!presence) return null;
  return [...(store.rotations?.values() || [])].find((r) => r.status === 'approved' && r.from_post === post && r.name === presence.name) || null;
}
function rotationHtml(views, t) {
  const m = myMove();
  if (!m) return '';
  if (rotSeen !== m.id) { rotSeen = m.id; alertMe('high'); }
  const clear = postClear(store, post, views, t);
  const pl = postPlan(store, post, views, t);
  const busyWith = pl.here[0]?.team.name || pl.expected.find((x) => x.confirmed)?.v.team.name;
  return `<div class="v-alert changed">
    <div class="label amber">Rotation · round ${m.round}</div>
    <div class="big">Your new posting: ${esc(m.to_post)}</div>
    <div class="mono" style="font-size:13px;margin:4px 0 10px">${esc(m.swap_with || 'Another volunteer')} takes over ${esc(post)}. ${clear ? 'Your post is clear: move now.' : `Finish with ${esc(busyWith || 'the current team')} first. The button unlocks when ${esc(post)} has no team on it or on the way.`}</div>
    <button class="${clear ? 'primary' : 'ghost'} big" data-rotmove="${m.id}" ${clear ? '' : 'disabled'} style="width:100%">${clear ? `Move now → ${esc(m.to_post)}` : 'Waiting for a clear post'}</button></div>`;
}
function bindRotation() {
  $$('[data-rotmove]', app).forEach((b) => b.addEventListener('click', async () => {
    const m = store.rotations.get(b.dataset.rotmove);
    if (!m || !presence) return;
    if (!postClear(store, post, store.views(now()), now())) { toast(`${post} is not clear yet`, true); return; }
    b.disabled = true;
    moving = true;
    const { data, error } = await sb.rpc('rotation_move', { p_id: m.id, p_presence: presence.id });
    if (error) { toast(errMsg(error), true); b.disabled = false; moving = false; return; }
    savePresence({ id: data, post: m.to_post, name: presence.name });
    moving = false;
    post = m.to_post; localStorage.setItem('gyrox.post', post); focusId = null;
    app.dataset.shell = '';
    toast(`You are now at ${post}`);
    await store.loadAll().catch(() => {});
    render(); window.scrollTo({ top: 0 });
  }));
}

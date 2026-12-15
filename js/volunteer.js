// ---------------------------------------------------------------------------
// VOLUNTEER PAGE: one simple screen.
//   Sign in -> straight to the account's fixed station (on duty automatically).
//   Station · big timer · Start · Stop · Penalty counter (taps only; 10 s each is added at the finish).
// The team at the post is picked automatically, as before (the team the desk sent
// to this lane, or the team that just left the previous post); team identification
// by the volunteer is still to be decided and is not part of this page.
// ---------------------------------------------------------------------------
import {
  sb, configured, createStore, syncClock, getProfile, signOut, loginForm, notConfiguredHtml, now,
  SEQS, seqForPost, isRun, laneOfPost, fmt, $, $$, esc, toast, errMsg, brandBar, watchSession, checkSession,
} from './core.js';
import { laneOf } from './sched.js';

const app = $('#app');
const bar = $('#bar');
let me = null;
let store = null;
let post = '';
let presenceId = null;
let last = null; // { name, ms } of the last team this post stopped

// Leftovers of the old page (post picker, simple/advanced view): not used any more.
['gyrox.post', 'gyrox.presence', 'gyrox.mode', 'gyrox.myname'].forEach((k) => localStorage.removeItem(k));

async function boot() {
  if (!configured) { app.innerHTML = notConfiguredHtml(); return; }
  me = await getProfile();
  if (!me) { bar.innerHTML = brandBar(); loginForm(app, boot); return; }
  watchSession();
  if (!me.active) return blocked('Account inactive', 'Ask the admin to activate your account.');
  if (me.role === 'admin') {
    if (location.hash === '#desk') { await import('./desk.js'); return; } // admin looking at the desk screen
    location.replace('admin.html'); return;
  }
  // Logged in = on duty. The admin allots the station; until then this is a waiting screen.
  const { data, error } = await sb.rpc('go_on_duty');
  if (error) toast(errMsg(error), true);
  presenceId = data?.id || null;
  if (data?.post === 'DESK') { await import('./desk.js'); return; } // the registration desk screen, same page
  if (!data?.post) return waiting();
  post = data.post;
  await syncClock();
  store = createStore({ onChange: render, withProfiles: false, extra: ['station_presence', 'penalty_types'] });
  await store.loadAll().catch((e) => toast(errMsg(e), true));
  render();
  setInterval(tick, 100);
  setInterval(dutyTick, 12000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) dutyTick(); });
}

function blocked(title, text) {
  bar.innerHTML = brandBar('<button class="chip" id="so" style="padding:6px 10px">Sign out</button>');
  app.innerHTML = `<div class="panel"><h2 class="display">${esc(title)}</h2><p class="muted">${esc(text)}</p></div>`;
  $('#so').onclick = signOut;
}

// Waiting screen: signed in, no station yet. Checks every 3 s; the station appears by itself.
function waiting() {
  bar.innerHTML = brandBar('<button class="chip" id="so" style="padding:6px 10px">Sign out</button>');
  app.innerHTML = `<div class="v1-wait"><div class="v1-code">Signed in</div><div class="v1-sub">${esc(me.username)}</div>
    <p>Wait for the admin to give you a station. This screen changes by itself.</p><div class="v1-dots pulse">●  ●  ●</div></div>`;
  $('#so').onclick = signOut;
  const poll = async () => {
    const { data } = await sb.rpc('go_on_duty');
    if (data?.post) location.reload();
  };
  setInterval(poll, 8000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); });
}

// Every few seconds: stay on duty, and notice when the admin changes or clears the station.
async function dutyTick() {
  if (document.hidden) return;
  const { data } = await sb.rpc('go_on_duty');
  if (data && data.post !== post) location.reload();
  if (data?.id) presenceId = data.id;
}

const stationName = (p) => { const s = SEQS[seqForPost(p) - 1]; return s.run ? `1 km run ${s.n}, lane ${laneOfPost(p)}` : `${s.name}, lane ${laneOfPost(p)}`; };

// Teams for this post: on it now (oldest first), and the team due here next.
function teamsHere(views) {
  const mySeq = seqForPost(post);
  const lane = laneOfPost(post);
  const here = views.filter((v) => v.current?.post === post).sort((a, b) => new Date(a.current.started_at) - new Date(b.current.started_at));
  const due = views.filter((v) => !v.dq && !v.team.no_show && v.status !== 'finished' && !v.current && v.nextSeq === mySeq && (
    mySeq === 1 ? v.status === 'waiting' && v.team.called_at && v.team.lane === lane : laneOf(v) === lane))
    .sort((a, b) => dueSince(a) - dueSince(b));
  return { here, next: due[0] || null };
}
const dueSince = (v) => { const e = v.segs.at(-1)?.ended_at || v.team.called_at; return e ? new Date(e).getTime() : 0; };
const busyWith = () => { // a station takes one team at a time; a run takes several
  if (isRun(post)) return null;
  const s = [...store.segments.values()].find((x) => x.post === post && !x.ended_at);
  return s ? store.teams.get(s.team_id)?.name || 'another team' : null;
};

function render() {
  if (!store) return;
  const mine = presenceId && store.station_presence?.get(presenceId);
  if (mine?.signed_out_at) checkSession(); // the admin signed this phone out: go to sign-in now
  bar.innerHTML = brandBar(`<span class="conn ${store.connected ? 'ok' : ''}" title="Live connection"></span>
    <span class="mono muted" style="font-size:12px">${esc(me.username)}</span>
    <button class="chip" id="so" style="padding:6px 10px">Sign out</button>`);
  $('#so').onclick = () => { if (confirm('Sign out? You go off duty and back to the sign-in page.')) signOut(); };

  const views = store.views(now());
  const { here, next } = teamsHere(views);
  const main = here[0] || null;
  const busy = busyWith();
  const canStart = !!next && !next.openPause && (!busy || isRun(post));
  const extra = here.slice(1); // more than one team on a run at once: each keeps its own timer

  // Penalties are only counted here (no time is added on this phone); the 10 s each are added at the finish.
  const myPens = main?.current ? [...store.penalties.values()].filter((x) => x.segment_id === main.current.id && !x.deleted_at) : [];
  const pens = myPens.length;
  const byType = new Map(); for (const x of myPens) byType.set(x.type_name || x.reason, (byType.get(x.type_name || x.reason) || 0) + 1);
  const penList = byType.size > 1 ? [...byType].map(([k, n]) => `${k} ${n}`).join(' · ') : '';
  let line = 'Waiting for the next team';
  if (main) line = main.openPause ? `${main.team.name} · paused by the admin` : main.team.name;
  else if (next) line = `Next: ${next.team.name}${next.openPause ? ' (paused by the admin)' : ''}`;

  app.innerHTML = `
    <div class="v1">
      <div class="v1-post"><span class="v1-code">${esc(post)}</span><span class="v1-name">${esc(stationName(post))}</span></div>
      <div class="v1-clock ${main ? (main.openPause ? 'paused' : 'on') : ''}" ${main ? `data-tid="${main.team.id}"` : ''}>${main ? '' : '0:00.0'}</div>
      <div class="v1-team">${esc(line)}</div>
      ${extra.map((v) => `<div class="v1-row"><b>${esc(v.team.name)}</b><span class="mono" data-tid="${v.team.id}"></span>
        <button class="danger sm" data-stop="${esc(v.team.code)}" ${v.openPause ? 'disabled' : ''}>Stop</button></div>`).join('')}
      ${busy && next && !main ? `<p class="mono amber v1-note">${esc(post)} is busy with ${esc(busy)}.</p>` : ''}
      ${last ? `<p class="mono muted v1-note">Last: ${esc(last.name)} ${fmt(last.ms)}</p>` : ''}
      <div class="v1-pen">
        <div class="v1-pc"><span class="v1-pl">Penalty</span><b class="v1-pn">${pens ? pens : '–'}</b>${penList ? `<span class="v1-pt">${esc(penList)}</span>` : ''}</div>
        <button class="v1-pbtn" id="pen" ${main && !main.openPause ? '' : 'disabled'}>Add penalty</button>
        <button class="ghost v1-pundo" id="penundo" ${main && pens ? '' : 'disabled'}>Undo</button>
      </div>
    </div>
    <div class="v1-btns">
      <button class="go" id="start" ${canStart && (!main || isRun(post)) ? '' : 'disabled'}>Start</button>
      <button class="danger" id="stop" ${main && !main.openPause ? '' : 'disabled'}>Stop</button>
    </div>`;
  $('#start').addEventListener('click', () => next && act('start', next));
  $('#stop').addEventListener('click', () => main && act('stop', main));
  $('#pen').addEventListener('click', () => main && pickPenalty(main));
  $('#penundo').addEventListener('click', () => main && penalty('penalty_undo', main));
  $$('[data-stop]', app).forEach((b) => b.addEventListener('click', () => act('stop', views.find((v) => v.team.code === b.dataset.stop))));
  tick();
}

function tick() {
  if (!store) return;
  const t = now();
  $$('[data-tid]').forEach((el) => {
    const tm = store.teams.get(el.dataset.tid);
    if (!tm) return;
    const v = store.view(tm, t);
    el.textContent = fmt(v.current ? v.segTimes[v.current.seq].ms : null);
  });
}

const activeTypes = () => [...(store.penalty_types?.values() || [])].filter((t) => t.active).sort((a, b) => (a.sort - b.sort) || a.name.localeCompare(b.name));
// One active type: tap records it straight away. Several: a thumb-sized list to pick from.
function pickPenalty(v) {
  const types = activeTypes();
  if (!types.length) { toast('No penalty types yet. Ask the admin.', true); return; }
  if (types.length === 1) { penalty('penalty_tap', v, types[0].id); return; }
  const el = document.createElement('div');
  el.className = 'v1-pick';
  el.innerHTML = `<div class="v1-pick-box"><b>Which penalty?</b>${types.map((t) => `<button data-type="${t.id}">${esc(t.name)}</button>`).join('')}<button class="ghost" data-x>Cancel</button></div>`;
  document.body.appendChild(el);
  el.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (e.target === el || b?.dataset.x !== undefined) { el.remove(); return; }
    if (b?.dataset.type) { el.remove(); penalty('penalty_tap', v, b.dataset.type); }
  });
}

async function penalty(fn, v, typeId) {
  if (!v || working.has('pen' + v.team.id)) return;
  working.add('pen' + v.team.id);
  try {
    const { data, error } = await sb.rpc(fn, { p_code: v.team.code, p_post: post, ...(typeId ? { p_type: typeId } : {}) });
    if (error) { toast(errMsg(error), true); checkSession(); return; }
    toast(fn === 'penalty_tap' ? `Penalty ${data} for ${v.team.name}` : `Penalty undone (${data} left)`);
    await store.loadAll().catch(() => {});
    render();
  } finally { working.delete('pen' + v.team.id); }
}

const working = new Set();
async function act(kind, v) {
  if (!v || working.has(v.team.id)) return;
  working.add(v.team.id);
  try {
    const { error } = await sb.rpc(kind === 'start' ? 'start_segment' : 'end_segment', { p_code: v.team.code, p_post: post });
    if (error) { toast(errMsg(error), true); checkSession(); return; }
    if (kind === 'stop') {
      const seg = v.current;
      last = { name: v.team.name, ms: seg ? v.segTimes[seg.seq].ms : null };
      toast(`${v.team.name}: ${post} stopped`);
    } else toast(`${v.team.name}: ${post} started`);
    await store.loadAll().catch(() => {});
    if (kind === 'stop' && last) { const nv = store.view(v.team, now()); const done = nv.segTimes[seqForPost(post)]; if (done && !done.live) last.ms = done.ms; render(); }
  } finally {
    working.delete(v.team.id);
  }
}

boot();

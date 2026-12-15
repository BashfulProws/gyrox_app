import { createClient } from './vendor/supabase.js'; // @supabase/supabase-js 2.120.0, bundled so event day has no CDN dependency
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';

export const configured = !SUPABASE_URL.includes('YOUR-PROJECT');
export const sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: { persistSession: true, autoRefreshToken: true },
  realtime: { params: { eventsPerSecond: 20 } },
});

// ---------------------------------------------------------------------------
// Course definition. seq 1..8 = S1 Run1 S2 Run2 S3 Run3 S4 Run4.
// ---------------------------------------------------------------------------
export const STATIONS = ['Burpee Broad Jumps', 'Weighted Lunges', "Farmer's Carry", 'Spider-Man Crawl'];
export const SEQS = [1, 2, 3, 4, 5, 6, 7, 8].map((seq) => {
  const n = Math.ceil(seq / 2);
  const run = seq % 2 === 0;
  return { seq, n, run, short: run ? `Run ${n}` : `S${n}`, name: run ? `1 km Run ${n}` : STATIONS[n - 1], posts: run ? [`AR${n}`, `BR${n}`] : [`A${n}`, `B${n}`] };
});
// Per type: [{ name, count, sec }]. The seconds were stored on each penalty when it was given.
export const penTypes = (v) => {
  const m = new Map();
  for (const p of v.pens || []) { const k = p.type_name || p.reason || 'Penalty'; const o = m.get(k) || { name: k, count: 0, sec: 0 }; o.count++; o.sec += Number(p.seconds); m.set(k, o); }
  return [...m.values()];
};
export const penTypesText = (v) => penTypes(v).map((t) => `${t.name} x${t.count} (+${t.sec}s)`).join('; ');
export const penCell = (v) => (v.penaltyCount ? `${v.penaltyCount} (+${v.penaltySec}s)` : '');
export const PENALTY_SEC = 10; // every penalty is 10 seconds (Goutam, 12 Dec)
// Two lanes, each with its own stations and its own 1 km runs: lane A = A1-A4 + AR1-AR4,
// lane B = B1-B4 + BR1-BR4. Every station or run a team does is its own record
// (segments row, unique id) with its own timer, so both lanes run side by side.
export const STATION_CODES = ['A1', 'A2', 'A3', 'A4', 'B1', 'B2', 'B3', 'B4', 'AR1', 'AR2', 'AR3', 'AR4', 'BR1', 'BR2', 'BR3', 'BR4'];
export const POSTS = ['A1', 'A2', 'A3', 'A4', 'B1', 'B2', 'B3', 'B4', 'AR1', 'AR2', 'AR3', 'AR4', 'BR1', 'BR2', 'BR3', 'BR4'];
export const isRun = (p) => /R/.test(p || '');
export const laneOfPost = (p) => p?.[0];   // A1, AR1 = lane A; B1, BR1 = lane B
export const runPost = (lane, n) => `${lane === 'B' ? 'B' : 'A'}R${n}`;
export const seqForPost = (p) => (p[1] === 'R' ? +p[2] * 2 : +p[1] * 2 - 1);
export const CATS = { men: 'Men', women: 'Women', mixed: 'Mixed' };
// Category and day can be blank until a team's details are filled in: show a dash, not "undefined".
Object.defineProperty(CATS, 'null', { value: '—', enumerable: false });
Object.defineProperty(CATS, 'undefined', { value: '—', enumerable: false });
Object.defineProperty(CATS, '', { value: '—', enumerable: false });

// ---------------------------------------------------------------------------
// Server clock. Every timestamp is written by the database (now()); screens only
// display server time differences, corrected for this device's clock offset.
// ---------------------------------------------------------------------------
let offset = 0;
export const now = () => Date.now() + offset;
export async function syncClock() {
  let best = null;
  for (let i = 0; i < 3; i++) {
    const t0 = Date.now();
    const { data, error } = await sb.rpc('server_now');
    const t1 = Date.now();
    if (error) continue;
    const rtt = t1 - t0;
    if (!best || rtt < best.rtt) best = { rtt, off: new Date(data).getTime() - (t0 + rtt / 2) };
  }
  if (best) offset = best.off;
  return best;
}
export function setOffsetFromServer(serverIso, t0, t1) {
  offset = new Date(serverIso).getTime() - (t0 + (t1 - t0) / 2);
}

// ---------------------------------------------------------------------------
// Timing maths (shared by every screen, so they always agree).
// ---------------------------------------------------------------------------
const ms = (iso) => (iso ? new Date(iso).getTime() : null);
function overlap(pauses, from, to, t) {
  let sum = 0;
  for (const p of pauses) {
    const a = Math.max(ms(p.paused_at), from);
    const b = Math.min(p.resumed_at ? ms(p.resumed_at) : t, to);
    if (b > a) sum += b - a;
  }
  return sum;
}

export function computeTeam(team, segs = [], pauses = [], pens = [], t = now()) {
  const s = [...segs].sort((a, b) => a.seq - b.seq);
  const ps = [...pauses].sort((a, b) => ms(a.paused_at) - ms(b.paused_at));
  const activePens = pens.filter((p) => !p.deleted_at);
  const openPause = ps.find((p) => !p.resumed_at) || null;
  const first = s.find((x) => x.seq === 1);
  const last = s[s.length - 1];
  const finishSeg = s.find((x) => x.seq === 8 && x.ended_at);
  const raceStart = first ? ms(first.started_at) : null;
  const finish = finishSeg ? ms(finishSeg.ended_at) : null;
  const end = finish ?? t;
  const current = s.find((x) => !x.ended_at) || null;

  const parentMs = raceStart ? Math.max(0, end - raceStart - overlap(ps, raceStart, end, t)) : 0;
  const pausedMs = raceStart ? overlap(ps, raceStart, end, t) : 0;
  const segTimes = {};
  for (const x of s) {
    const a = ms(x.started_at);
    const b = x.ended_at ? ms(x.ended_at) : t;
    segTimes[x.seq] = { ms: Math.max(0, b - a - overlap(ps, a, b, t)), live: !x.ended_at, post: x.post, seg: x };
  }
  // Transition = time between the end of one segment and the start of the next.
  const transitions = {};
  for (let i = 1; i <= 7; i++) {
    const a = s.find((x) => x.seq === i);
    if (!a || !a.ended_at) continue;
    const b = s.find((x) => x.seq === i + 1);
    const from = ms(a.ended_at);
    const to = b ? ms(b.started_at) : finish ?? t;
    transitions[i] = { ms: Math.max(0, to - from - overlap(ps, from, to, t)), live: !b };
  }
  const penaltySec = activePens.reduce((acc, p) => acc + Number(p.seconds), 0);
  let status = 'waiting';
  if (finish) status = 'finished';
  else if (current) status = 'on';
  else if (raceStart) status = 'transition';
  const nextSeq = finish ? null : current ? current.seq : (last ? last.seq + 1 : 1);
  return {
    team, segs: s, pauses: ps, pens: activePens, status, current, openPause, raceStart, finish,
    parentMs, pausedMs, segTimes, transitions, penaltySec, penaltyCount: activePens.length, rawMs: parentMs,
    // Penalties are added to the final time only once the team has finished.
    totalMs: finish ? parentMs + penaltySec * 1000 : parentMs,
    nextSeq, doneCount: s.filter((x) => x.ended_at).length,
    // A DNF team is out of the race like a DQ one (no lane, no queue); dnf tells the two apart for labels.
    dq: !!team?.dq || !!team?.dnf, dnf: !!team?.dnf && !team?.dq,
  };
}

export function fmt(msv, { tenths = true } = {}) {
  if (msv == null || isNaN(msv)) return '--:--';
  const neg = msv < 0;
  msv = Math.abs(msv);
  const h = Math.floor(msv / 3600000);
  const m = Math.floor((msv % 3600000) / 60000);
  const s = Math.floor((msv % 60000) / 1000);
  const d = Math.floor((msv % 1000) / 100);
  const mm = h ? String(m).padStart(2, '0') : String(m);
  const base = `${h ? h + ':' : ''}${mm}:${String(s).padStart(2, '0')}`;
  return (neg ? '-' : '') + base + (tenths ? `.${d}` : '');
}
export const fmtClock = (iso) => (iso ? new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '—');
export const segLabel = (seq) => (seq ? SEQS[seq - 1].short : '—');

// ---------------------------------------------------------------------------
// Auth. Volunteers sign in with a username; it maps to a hidden email.
// ---------------------------------------------------------------------------
export const usernameToEmail = (u) => (u.includes('@') ? u.trim() : `${u.trim().toLowerCase()}@gyrox.app`);
export async function signIn(username, password) {
  const { error } = await sb.auth.signInWithPassword({ email: usernameToEmail(username), password });
  if (error) throw new Error(error.message === 'Invalid login credentials' ? 'Wrong username or password. Type both again: a phone can fill in an old saved password.' : error.message);
}
// Sign-out is real: the server deletes this login (auth session) and its refresh
// token, so the token left in this browser stops working for every read and write.
export async function signOut() {
  try { await sb.rpc('sign_me_out'); } catch { /* offline: the local copy is still removed */ }
  await dropLocal();
  location.replace(location.pathname);
}
async function dropLocal() { try { await sb.auth.signOut({ scope: 'local' }); } catch { /* ignore */ } }

// A session stored in this browser proves nothing by itself: ask the server.
export async function getProfile() {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) return null;
  const { data: u, error: ue } = await sb.auth.getUser();
  if (ue && ue.status && ue.status < 500) { await dropLocal(); return null; } // login deleted or expired
  const { data: alive, error: ae } = await sb.rpc('session_alive');
  if (!ae && alive === false) { await dropLocal(); return null; }
  const uid = u?.user?.id || session.user.id;
  const { data } = await sb.from('profiles').select('*').eq('id', uid).maybeSingle();
  return data;
}

// Every few seconds (and when the screen wakes up) check that this login still
// exists. If the admin signed it out, or it was signed out on another device,
// drop the local copy and go back to the sign-in page. A refresh cannot restore it.
let watching = false;
export async function checkSession() {
  const { data, error } = await sb.rpc('session_alive');
  if (!error && data === false) await forcedOut();
}
async function forcedOut() {
  await dropLocal();
  sessionStorage.setItem('gyrox.signedout', '1');
  location.replace(location.pathname);
}
export function watchSession() {
  if (watching) return;
  watching = true;
  setInterval(checkSession, 20000);   // lighter on the database during the event (was 8 s)
  document.addEventListener('visibilitychange', () => { if (!document.hidden) checkSession(); });
  sb.auth.onAuthStateChange((ev) => { if (ev === 'SIGNED_OUT') location.replace(location.pathname); });
}

// ---------------------------------------------------------------------------
// Live data store: initial load + realtime changes + periodic safety reload.
// ---------------------------------------------------------------------------
export function createStore({ onChange, withProfiles = true, extra = [] } = {}) {
  const st = { teams: new Map(), segments: new Map(), pauses: new Map(), penalties: new Map(), profiles: new Map(), connected: false };
  for (const x of extra) st[x] = new Map();
  let pending = null;
  const notify = () => { clearTimeout(pending); pending = setTimeout(() => onChange?.(st), 60); };

  async function loadAll() {
    const qs = [
      sb.from('teams').select('*'), sb.from('segments').select('*'),
      sb.from('pauses').select('*'), sb.from('penalties').select('*'),
    ];
    if (withProfiles) qs.push(sb.from('profiles').select('id,username,full_name,role,active,station,created_at'));
    else qs.push(Promise.resolve({ data: [] }));
    for (const x of extra) qs.push(sb.from(x).select('*'));
    const res = await Promise.all(qs);
    const err = res.find((r) => r.error);
    if (err) throw err.error;
    const keys = ['teams', 'segments', 'pauses', 'penalties', 'profiles', ...extra];
    res.forEach((r, i) => { st[keys[i]] = new Map(r.data.map((x) => [x.id, x])); });
    notify();
  }

  const ch = sb.channel('gyrox-live');
  for (const table of ['teams', 'segments', 'pauses', 'penalties', ...(withProfiles ? ['profiles'] : []), ...extra]) {
    ch.on('postgres_changes', { event: '*', schema: 'public', table }, (p) => {
      if (p.eventType === 'DELETE') st[table].delete(p.old.id);
      else st[table].set(p.new.id, p.new);
      notify();
    });
  }
  ch.subscribe((status) => {
    const was = st.connected;
    st.connected = status === 'SUBSCRIBED';
    if (st.connected && !was) loadAll().catch(() => {});
    notify();
  });

  // safety reload; slower and de-synchronised so 50 phones never hit the database in the same second (was 20 s)
  const safety = () => setTimeout(() => { loadAll().catch(() => {}).finally(safety); }, 40000 + Math.random() * 20000);
  safety();
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { loadAll().catch(() => {}); syncClock(); } });
  setInterval(syncClock, 5 * 60000);

  st.loadAll = loadAll;
  st.teamByCode = (code) => [...st.teams.values()].find((t) => t.code === code.trim().toUpperCase());
  // Teams are found by name. Exact name first, else the only team whose name contains the text.
  st.teamByName = (q) => {
    const k = q.trim().toLowerCase(); if (!k) return null;
    const all = [...st.teams.values()];
    const exact = all.find((t) => t.name.trim() === q.trim());
    if (exact) return exact;
    const same = all.filter((t) => t.name.trim().toLowerCase() === k);
    if (same.length > 1) return null;
    const hit = same[0];
    if (hit) return hit;
    const part = all.filter((t) => t.name.toLowerCase().includes(k));
    return part.length === 1 ? part[0] : null;
  };
  st.view = (team, t) => computeTeam(
    team,
    [...st.segments.values()].filter((x) => x.team_id === team.id),
    [...st.pauses.values()].filter((x) => x.team_id === team.id),
    [...st.penalties.values()].filter((x) => x.team_id === team.id),
    t,
  );
  st.views = (t = now()) => [...st.teams.values()].map((tm) => st.view(tm, t));
  st.name = (id) => { const p = st.profiles.get(id); return p ? (p.full_name || p.username) : (id ? '…' + String(id).slice(-4) : '—'); };
  return st;
}

// Rank finished, non-DQ teams by total (parent time + penalties). One leaderboard for
// all teams of both days: no categories, no day split.
export function rankViews(views) {
  const f = views;
  const finished = f.filter((v) => v.status === 'finished' && !v.dq).sort((a, b) => a.totalMs - b.totalMs);
  const onCourse = f.filter((v) => (v.status === 'on' || v.status === 'transition') && !v.dq)
    .sort((a, b) => b.doneCount - a.doneCount || a.parentMs - b.parentMs);
  const dq = f.filter((v) => v.dq);
  const waiting = f.filter((v) => v.status === 'waiting' && !v.dq);
  return { finished, onCourse, dq, waiting };
}

// ---------------------------------------------------------------------------
// Small UI helpers
// ---------------------------------------------------------------------------
export const $ = (sel, el = document) => el.querySelector(sel);
export const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function toast(msg, err = false) {
  let box = $('#toasts');
  if (!box) { box = document.createElement('div'); box.id = 'toasts'; document.body.append(box); }
  const el = document.createElement('div');
  el.className = 'toast' + (err ? ' err' : '');
  el.textContent = msg;
  box.append(el);
  if (navigator.vibrate) navigator.vibrate(err ? [80, 60, 80] : 40);
  setTimeout(() => el.remove(), err ? 6000 : 3000);
}

export function errMsg(e) {
  return (e?.message || String(e)).replace(/^.*?ERROR:\s*/, '');
}

export function modal(html, { onMount } = {}) {
  const back = document.createElement('div');
  back.className = 'modal-back';
  back.innerHTML = `<div class="modal">${html}</div>`;
  const close = () => back.remove();
  back.addEventListener('click', (e) => { if (e.target === back) close(); });
  document.body.append(back);
  back.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', close));
  onMount?.(back.firstElementChild, close);
  return close;
}

export function prompt2({ title, fields, submit = 'Save', danger = false }) {
  return new Promise((resolve) => {
    const html = `<h3 class="display" style="margin-bottom:14px">${esc(title)}</h3>
      <form class="stack">${fields.map((f) => `<label class="f"><span class="label">${esc(f.label)}</span>
        ${f.type === 'select'
          ? `<select name="${f.name}">${f.options.map(([v, l]) => `<option value="${esc(v)}" ${String(v) === String(f.value ?? '') ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`
          : `<input name="${f.name}" type="${f.type || 'text'}" ${f.step ? `step="${f.step}"` : ''} ${f.required === false ? '' : 'required'} value="${esc(f.value ?? '')}" placeholder="${esc(f.placeholder || '')}" ${f.inputmode ? `inputmode="${f.inputmode}"` : ''} autocomplete="off">`}
        </label>`).join('')}
        <div class="btns"><button type="button" data-close class="ghost">Cancel</button><button class="${danger ? 'danger' : 'primary'}">${esc(submit)}</button></div>
      </form>`;
    let done = false;
    const close = modal(html, {
      onMount(el, closeFn) {
        const form = el.querySelector('form');
        el.querySelector('input,select')?.focus();
        form.addEventListener('submit', (e) => {
          e.preventDefault();
          done = true;
          resolve(Object.fromEntries(new FormData(form)));
          closeFn();
        });
        el.querySelector('[data-close]').addEventListener('click', () => { if (!done) resolve(null); });
      },
    });
    void close;
  });
}

export function beep(kind = 'normal') {
  try {
    beep.ctx = beep.ctx || new (window.AudioContext || window.webkitAudioContext)();
    const a = beep.ctx;
    if (a.state === 'suspended') a.resume();
    const tones = kind === 'critical' ? [988, 740, 988, 740] : kind === 'high' ? [880, 1320] : [1046];
    tones.forEach((f, i) => {
      const o = a.createOscillator(); const g = a.createGain();
      o.connect(g); g.connect(a.destination);
      o.frequency.value = f; g.gain.value = 0.18;
      const t0 = a.currentTime + i * 0.18;
      o.start(t0); o.stop(t0 + 0.15);
    });
  } catch { /* no audio */ }
}
document.addEventListener('click', () => { try { beep.ctx = beep.ctx || new (window.AudioContext || window.webkitAudioContext)(); if (beep.ctx.state === 'suspended') beep.ctx.resume(); } catch { /* ignore */ } }, { capture: true });

export function brandBar(right = '') {
  return `<a class="brand" href="./">GYRO<b>X</b></a><span class="spacer"></span>${right}`;
}

export function notConfiguredHtml() {
  return `<div class="panel"><h2 class="display">Setup needed</h2><p class="muted mono">Add your Supabase URL and key in <b>js/config.js</b>. See SETUP.md.</p></div>`;
}

export function loginForm(el, onDone, { title = 'Volunteer sign in' } = {}) {
  const was = sessionStorage.getItem('gyrox.signedout');
  sessionStorage.removeItem('gyrox.signedout');
  el.innerHTML = `<div class="panel"><div class="label lime">GYROX · The Health Club</div>
    <h2 class="display" style="margin:8px 0 16px">${esc(title)}</h2>
    ${was ? '<p class="mono amber" style="font-size:13px;margin:-6px 0 12px">You were signed out. Sign in again to continue.</p>' : ''}
    <form class="stack" id="lf">
      <label class="f"><span class="label">Username</span><input name="u" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" required></label>
      <label class="f"><span class="label">Password</span><input name="p" type="password" autocomplete="current-password" autocapitalize="none" autocorrect="off" required></label>
      <button class="primary big">Sign in</button>
    </form></div>`;
  $('#lf', el).addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const btn = e.target.querySelector('button');
    btn.disabled = true;
    try { await signIn(fd.get('u'), fd.get('p')); onDone(); } catch (er) { toast(errMsg(er), true); btn.disabled = false; }
  });
}

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}

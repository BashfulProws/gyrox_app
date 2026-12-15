// ---------------------------------------------------------------------------
// RACE CONTROL (admin): arrival desk, smart release into lanes, schedule drift,
// and closing gaps after a DNF or no-show. Nothing is sent from the app: the admin tells teams by phone.
// ---------------------------------------------------------------------------
import { sb, now, penCell, fmt, $, $$, esc, toast, errMsg, prompt2 } from './core.js';
import { DEFAULT_CFG, cfgOf, calibrate, memberCount, canRelease, preferredLane, chooseLane, pickNext, deskState, laneOf, plannedReport, plannedStart, todayDay, hhmm, dayStart } from './sched.js';

const MIN = 60000;
let ctx = null;          // { store, me, render, openTeam }
let rcDay = '1';        // the concrete day this render works on ('1', '2', 'all' or '—' = Test group)
let tQuery = '';
let tState = 'all';
// One day choice for the whole admin page: 'today' | '1' | '2' | 'all' | 'none' (= Test teams).
export const dayState = { get: () => localStorage.getItem('gyrox.live.day') || 'today', set: (d) => localStorage.setItem('gyrox.live.day', d) };
export function dayBarHtml(cfg, t, opts = {}) {
  const sel = dayState.get(); const td = todayDay(cfg, t);
  const items = [['1', 'Day 1'], ['2', 'Day 2'], ...(opts.all ? [['all', 'All days']] : []), ['none', 'Test']];
  const cur = items.some(([k]) => k === sel) ? sel : (td || '1'); // no separate Today button: the day that is today is simply selected
  return `<div class="seg-ctl">${items.map(([k, l]) => `<button data-lday="${k}" class="${cur === k ? 'active' : ''}">${l}</button>`).join('')}</div>`;
}
export function bindDayBar(pane, render) { $$('[data-lday]', pane).forEach((b) => b.addEventListener('click', () => { dayState.set(b.dataset.lday); render(); })); }
// The concrete day ('1' or '2') the live screens work on.
export function liveDay(cfg, t) { const s = dayState.get(); return s === 'none' ? '—' : s === '1' || s === '2' ? s : (todayDay(cfg, t) || '1'); }
let driver = localStorage.getItem('gyrox.rc.driver') !== '0'; // this screen runs auto-release
const releasing = new Set();
let qcDrag = false, qcDirty = false;

export const extraTables = ['event_config', 'board_state'];

export const STATE = {
  expected: ['Expected', ''], late: ['Late', 'red'], warming: ['Warming up', 'amber'], ready: ['Ready', 'lime'], held: ['Held', 'amber'],
  released: ['Sent to start', 'cyan'], racing: ['Racing', 'lime'], finished: ['Finished', 'cyan'], noshow: ['No-show', 'red'], dq: ['DQ', 'red'], dnf: ['DNF', 'red'],
};
const iso = (ms) => new Date(ms).toISOString();
// "+12 min late" / "5 min early" / "on time" for an arrival against its report time.
export function lateTag(tm, t = null) {
  if (!tm.report_at) return '';
  const at = tm.arrived_at ? new Date(tm.arrived_at).getTime() : t;
  if (at == null) return '';
  const m = Math.round((at - new Date(tm.report_at).getTime()) / MIN);
  if (m > 2) return `<span class="red mono" style="font-size:11px">+${m} min late</span>`;
  if (m < -2) return `<span class="cyan mono" style="font-size:11px">${-m} min early</span>`;
  return '<span class="lime mono" style="font-size:11px">on time</span>';
}
const ts = (x) => (x ? new Date(x).getTime() : null);

function dayViews(store, d, t) {
  return store.views(t).filter((v) => (d === '—' ? v.team.day == null : String(v.team.day) === String(d)))
    .sort((a, b) => (ts(a.team.report_at) ?? 9e15) - (ts(b.team.report_at) ?? 9e15) || (a.team.queue_no ?? 1e9) - (b.team.queue_no ?? 1e9) || a.team.name.localeCompare(b.team.name));
}

// Ready teams in schedule order (pickNext puts teams of 3 first and chooses the lane).
function readyTeams(views, t, cfg) {
  return views.filter((v) => deskState(v, t, cfg) === 'ready');
}

async function upd(table, patch, match, okMsg) {
  let qy = sb.from(table).update(patch);
  for (const [k, v] of Object.entries(match)) qy = v === null ? qy.is(k, null) : qy.eq(k, v);
  const { data, error } = await qy.select();
  if (error) { toast(errMsg(error), true); return null; }
  if (okMsg && data?.length) toast(okMsg);
  await ctx.store.loadAll().catch(() => {});
  return data;
}

async function release(v, lane, auto = false) {
  if (releasing.has(v.team.id)) return;
  releasing.add(v.team.id);
  try {
    await upd('teams', { called_at: iso(now()), lane, lane_pin: null, release_rank: null, ...(v.team.hold ? { hold: false } : {}) }, { id: v.team.id, called_at: null }, `${v.team.name} → ${lane}1${auto ? ' (auto)' : ''}`);
  } finally { releasing.delete(v.team.id); }
}

// ---------------------------------------------------------------------------
// Background loop on the driving screen: auto-release.
// ---------------------------------------------------------------------------
export function startLoop(c) {
  ctx = c;
  qcBindOnce();
  setInterval(loop, 5000);
  keepAwake();
}
// Ask the browser not to dim or sleep this screen while it runs auto-release (works on https, where supported).
let wakeLock = null;
async function keepAwake() {
  const get = async () => { try { if (driver && navigator.wakeLock && !wakeLock) { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); } } catch { /* not allowed: ignore */ } };
  get();
  document.addEventListener('visibilitychange', () => { if (!document.hidden) get(); });
}

async function loop() {
  const { store } = ctx;
  if (!store || !driver || !store.connected) return;
  const cfg = cfgOf(store);
  const t = now();
  const d = todayDay(cfg, t);
  if (!d) return;
  if (cfg.go_live_at && Date.parse(cfg.go_live_at) > t) return;   // nothing auto-starts before the go-live time
  const views = dayViews(store, d, t);
  // Auto-release
  if (cfg.auto_release) {
    const ready = readyTeams(views, t, cfg);
    if (ready.length) {
      const all = store.views(t);
      const pk = pickNext(ready, all, t, cfg, calibrate(all));
      if (pk.team && pk.ok) await release(pk.team, pk.lane, true);
    }
  }
}

// ---------------------------------------------------------------------------
// QUEUE CONSOLE: waiting queue, lane A and lane B. Drag a team row to reorder it or into another lane.
// A team dragged into a lane is pinned to it (lane_pin); the position is release_rank. Which team goes
// when is still decided by the safe-start rule (canRelease) and the database guards.
// ---------------------------------------------------------------------------
const sizeOf = (v) => { const n = String(v.team.members || '').split(/,|\n|&|;|\band\b/i).map((x) => x.trim()).filter(Boolean).length; return v.team.size || (n === 2 || n === 3 ? n : null); };
const rankSort = (a, b) => (a.team.release_rank ?? 1e9) - (b.team.release_rank ?? 1e9) || ((sizeOf(b) === 3) - (sizeOf(a) === 3));
const memList = (v) => esc(String(v.team.members || '').split(/,|\n|;/).map((x) => x.trim()).filter(Boolean).join(', ') || 'no members listed');
function qcRow(v, col, i, free, tt, cfg, firstId) {
  const size = sizeOf(v);
  const warm = v.team.arrived_at && !v.team.ready_at && tt - ts(v.team.arrived_at) < cfg.warmup_min * MIN && !v.team.called_at && !v.team.hold;
  const first = !warm && v.team.id === firstId;
  const mism = col !== 'wait' && size && size !== (col === 'A' ? 3 : 2) ? `<span class="chip amber">team of ${size} in ${col}</span>` : '';
  let tag = '';
  if (warm) tag = `<span class="chip amber">Warming up · ${Math.max(1, Math.ceil((ts(v.team.arrived_at) + cfg.warmup_min * MIN - tt) / MIN))} min left</span>`;
  else if (first) tag = col === 'wait' ? '' : (free[col] ? `<span class="chip cc">next → ${col}1</span>` : '<span class="chip amber">waiting for a safe start</span>');
  return `<div class="qteam ${first ? 'first' : ''}" data-id="${v.team.id}"><span class="qrank">${i + 1}</span>
    <div class="qsp"><b>${esc(v.team.name)}</b><small>${memList(v)}${v.team.report_at ? ' · reports ' + hhmm(ts(v.team.report_at)) : ''}</small></div>${mism}${tag}
    <div class="qacts"><button class="sm hold" data-qhold="${v.team.id}">Hold</button><button class="sm ghost" data-finish="${v.team.id}">Finish…</button><button class="sm qsend ${first && (col === 'wait' || free[col]) ? '' : 'no'}" ${warm ? 'data-warm="1" ' : ''}data-qsend="${v.team.id}">Send now</button></div></div>`;
}
function consoleHtml(views, all, t, cfg, st, seg) {
  const ready = views.filter((v) => ['ready', 'warming'].includes(st(v)));   // warming teams are listed (and can be ordered) but never auto-released
  const free = { A: canRelease(all, 'A', t, cfg, seg), B: canRelease(all, 'B', t, cfg, seg) };
  const fr = { A: free.A.ok, B: free.B.ok };
  const wait = ready.filter((v) => !v.team.lane_pin).sort(rankSort);
  const lq = { A: ready.filter((v) => v.team.lane_pin === 'A').sort(rankSort), B: ready.filter((v) => v.team.lane_pin === 'B').sort(rankSort) };
  const locked = (L) => {
    const racing = views.filter((v) => v.raceStart && !v.dq && v.status !== 'finished' && laneOf(v) === L);
    const sent = views.filter((v) => st(v) === 'released' && v.team.lane === L);
    return racing.map((v) => `<div class="qlock"><div class="qsp"><b>${esc(v.team.name)}</b> on course${v.current ? ' · ' + esc(v.current.post) : ''}</div><button class="sm ghost" data-finish="${v.team.id}">Finish…</button><span class="chip">🔒 started</span></div>`).join('')
      + sent.map((v) => `<div class="qlock"><div class="qsp"><b>${esc(v.team.name)}</b> sent to ${L}1, not started</div><button class="sm" data-qtake="${v.team.id}">Take back</button></div>`).join('');
  };
  const held = views.filter((v) => st(v) === 'held');
  const arriving = views.filter((v) => ['expected', 'late'].includes(st(v))).length;
  const lanehint = (L) => (fr[L] ? `Lane ${L} is clear: the top team can go now.` : esc(free[L].reason ? `${free[L].reason}.` : 'Not clear yet.'));
  const status = !driver ? '<span class="chip red">Auto-release OFF on this screen</span>' : ctx.store.connected ? '<span class="chip lime">Auto-release running on this screen</span>' : '<span class="chip amber">Reconnecting… auto-release paused</span>';
  const col = (c, title, sub, list, hint, lockedHtml) => `<div class="qcol" data-c="${c}"><h3>${title} ${sub}</h3><div class="qhint">${hint}</div>${lockedHtml || ''}<div class="qlist" data-qlist="${c}">${list.map((v, i) => qcRow(v, c, i, fr, t, cfg, (list.find((x) => st(x) === 'ready') || {team: {}}).team.id)).join('') || '<div class="qempty">Drop a team here</div>'}</div></div>`;
  return `<div class="panel qc"><div class="row between"><h2 class="display">Queue console</h2>${status}</div>
    <div class="mono muted" style="font-size:12px;margin:4px 0 10px">Press and drag a team (on a phone, press and hold first) to reorder it or move it to another lane. ${arriving ? arriving + ' more still to arrive. ' : ''}Teams still warming up are listed too but are never sent until ready. Teams already started cannot be moved.</div>
    <div class="qgrid">
      ${col('wait', 'Waiting queue', `<span class="chip">${wait.length}</span>`, wait, 'No lane chosen: the top team takes the first safe lane, its own size first.', '')}
      ${col('A', 'Lane A', '<span class="chip">suits 3</span>', lq.A, lanehint('A'), locked('A'))}
      ${col('B', 'Lane B', '<span class="chip">suits 2</span>', lq.B, lanehint('B'), locked('B'))}
    </div>
    ${held.length ? `<div class="qhold mono"><b>On hold</b> ${held.map((v) => `${esc(v.team.name)} <button class="sm" data-qunhold="${v.team.id}">Back in queue</button> <button class="sm ghost" data-finish="${v.team.id}">Finish…</button>`).join(' · ')}</div>` : ''}</div>`;
}
let qcInit = false;
function qcBindOnce() {
  if (qcInit) return; qcInit = true;
  const $q = (sel, r = document) => r.querySelector(sel), $$q = (sel, r = document) => [...r.querySelectorAll(sel)];
  let pend = null, drag = null;
  const rectsQ = () => { const m = new Map(); $$q('.qteam').forEach((e) => m.set(e.dataset.id, e.getBoundingClientRect())); return m; };
  const glide = (before, skip) => $$q('.qteam').forEach((el) => { if (el === skip) return; const b = before.get(el.dataset.id); if (!b) return; const a = el.getBoundingClientRect(); const dx = b.left - a.left, dy = b.top - a.top; if (dx || dy) el.animate([{ transform: `translate(${dx}px,${dy}px)` }, { transform: 'none' }], { duration: 200, easing: 'cubic-bezier(.2,.8,.2,1)' }); });
  const nearest = (x, y) => { let best = null, bd = 1e9; for (const c of $$q('.qcol')) { const r = c.getBoundingClientRect(); const dx = x < r.left ? r.left - x : x > r.right ? x - r.right : 0, dy = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0; const d = Math.hypot(dx, dy); if (d < bd) { bd = d; best = c; } } return best; };
  const renumber = () => $$q('.qcol').forEach((c) => $$q('.qteam', c).forEach((r, i) => { r.querySelector('.qrank').textContent = i + 1; r.classList.toggle('first', i === 0); }));
  const begin = (row, x, y) => {
    const r = row.getBoundingClientRect(), g = row.cloneNode(true);
    g.classList.add('qghost'); g.style.width = r.width + 'px'; g.style.left = r.left + 'px'; g.style.top = r.top + 'px';
    const c = row.closest('.qcol'); if (c) { const cs = getComputedStyle(c); g.style.setProperty('--cc', cs.getPropertyValue('--cc')); g.style.setProperty('--ccr', cs.getPropertyValue('--ccr')); }
    document.body.append(g); row.classList.add('qph'); drag = { row, g, dx: x - r.left, dy: y - r.top }; qcDrag = true;
    try { navigator.vibrate?.(12); } catch { /* ignore */ }
  };
  document.addEventListener('pointerdown', (e) => {
    const row = e.target.closest?.('.qc .qteam'); if (!row || e.target.closest('button') || drag) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    pend = { row, x: e.clientX, y: e.clientY, mouse: e.pointerType === 'mouse' }; qcDrag = true;   // freeze re-renders from the first press, or the row under the pointer gets replaced
    if (!pend.mouse) pend.timer = setTimeout(() => { if (pend) { begin(pend.row, pend.x, pend.y); pend = null; } }, 250);
  });
  document.addEventListener('pointermove', (e) => {
    if (pend) { const d = Math.hypot(e.clientX - pend.x, e.clientY - pend.y); if (pend.mouse && d > 4) { begin(pend.row, e.clientX, e.clientY); pend = null; } else if (!pend.mouse && d > 8) { clearTimeout(pend.timer); pend = null; unfreeze(); } }
    if (!drag) return;
    const { g, row } = drag; g.style.left = e.clientX - drag.dx + 'px'; g.style.top = e.clientY - drag.dy + 'px';
    drag.x = e.clientX; drag.y = e.clientY; edgeScroll(e.clientY);
    place(e.clientX, e.clientY);
  }, true);
  // Where the dragged row goes. Uses each row's layout position (not its on-screen box) so the glide animation cannot make the order flip back and forth.
  const place = (px, py) => {
    if (!drag) return; const { row } = drag;
    const col = nearest(px, py); $$q('.qcol').forEach((c) => c.classList.toggle('over', c === col));
    const list = $q('.qlist', col); const lt = list.getBoundingClientRect().top; const rows = $$q('.qteam', list).filter((r) => r !== row); let before = null;
    for (const r of rows) { const mid = lt + (r.offsetTop - list.offsetTop) + r.offsetHeight / 2; if (py < mid) { before = r; break; } }
    $q('.qempty', list)?.remove();
    if (row.parentElement !== list || row.nextElementSibling !== before) { const bf = rectsQ(); list.insertBefore(row, before); glide(bf, row); renumber(); }
  };
  // Scroll the page while dragging near the top or bottom edge.
  let scrollRaf = 0, scrollV = 0;
  const stopScroll = () => { cancelAnimationFrame(scrollRaf); scrollRaf = 0; scrollV = 0; };
  const edgeScroll = (y) => {
    const m = 70, h = window.innerHeight; scrollV = y < m ? -Math.ceil((m - y) / 4) : y > h - m ? Math.ceil((y - (h - m)) / 4) : 0;
    if (scrollV && !scrollRaf) { const step = () => { if (!drag || !scrollV) { scrollRaf = 0; return; } window.scrollBy(0, scrollV); place(drag.x, drag.y); scrollRaf = requestAnimationFrame(step); }; scrollRaf = requestAnimationFrame(step); }
  };
  document.addEventListener('touchmove', (e) => { if (drag) e.preventDefault(); }, { passive: false });
  document.addEventListener('selectstart', (e) => { if (drag || pend) e.preventDefault(); });
  const unfreeze = () => { if (drag || pend) return; qcDrag = false; if (qcDirty) { qcDirty = false; ctx.render(); } };
  const end = () => {
    if (pend) { clearTimeout(pend.timer); pend = null; unfreeze(); }
    if (!drag) return;
    stopScroll();
    const { row, g } = drag; drag = null; $$q('.qcol').forEach((c) => c.classList.remove('over'));
    const r = row.getBoundingClientRect(); g.classList.add('land'); g.style.left = r.left + 'px'; g.style.top = r.top + 'px';
    setTimeout(async () => {
      g.remove();
      const store = ctx.store;
      const writes = [];
      for (const c of ['wait', 'A', 'B']) {
        $$q(`[data-qlist=${c}] .qteam`).forEach((el, i) => {
          const tm = store.teams.get(el.dataset.id); if (!tm) return;
          const pin = c === 'wait' ? null : c, rank = i + 1;
          if ((tm.lane_pin || null) !== pin || Number(tm.release_rank) !== rank) writes.push(sb.from('teams').update({ lane_pin: pin, release_rank: rank }).eq('id', tm.id).is('called_at', null));
        });
      }
      const res = await Promise.all(writes);
      const bad = res.find((x) => x.error);
      if (bad) toast(errMsg(bad.error), true); else if (writes.length) toast('Queue saved');
      qcDrag = false; qcDirty = false;
      await ctx.store.loadAll().catch(() => {}); ctx.render();
    }, 230);
  };
  document.addEventListener('pointerup', end, true); document.addEventListener('pointercancel', end, true);
  // buttons
  document.addEventListener('click', async (e) => {
    const b = e.target.closest?.('.qc button'); if (!b) return;
    const store = ctx.store, t = now(), cfg = cfgOf(store), all = store.views(t), seg = calibrate(all);
    const byId = (id) => all.find((v) => v.team.id === id);
    const st0 = (v) => deskState(v, t, cfg);
    if (b.dataset.qhold) { const v = byId(b.dataset.qhold); return upd('teams', { hold: true, lane_pin: null, release_rank: null }, { id: b.dataset.qhold, called_at: null }, `${v?.team.name || 'Team'} on hold`); }
    if (b.dataset.qunhold) return upd('teams', { hold: false }, { id: b.dataset.qunhold }, 'Back in the queue');
    if (b.dataset.qtake) return upd('teams', { called_at: null, lane: null }, { id: b.dataset.qtake }, 'Taken back');
    if (b.dataset.qsend) {
      const v = byId(b.dataset.qsend); if (!v) return;
      const L = v.team.lane_pin || ((c) => c.lane)(chooseLane(all, t, cfg, seg));
      const own = preferredLane(sizeOf(v));
      const lane = v.team.lane_pin || (own && canRelease(all, own, t, cfg, seg).ok ? own : L);
      if (st0(v) === 'warming' && !confirm(`${v.team.name} is still warming up. Send anyway?`)) return;
      const ok = canRelease(all, lane, t, cfg, seg);
      if (!ok.ok && !confirm(`${ok.reason || 'Lane ' + lane + ' is not clear yet'}. Send ${v.team.name} to ${lane}1 anyway?`)) return;
      release(v, lane);
    }
  });
}

// ---------------------------------------------------------------------------
// The tab
// ---------------------------------------------------------------------------
// End run: finish a racing team now (or N minutes ago) from anywhere on the admin page. The open station is stopped at that
// time and any stations the team did not reach get a zero-length entry, so the team shows as finished. Penalties still count.
let endRunBound = false;
function endRunBind() {
  if (endRunBound) return; endRunBound = true;
  document.addEventListener('click', async (e) => {
    const b = e.target.closest?.('[data-finish]'); if (!b) return;
    const store = ctx.store, t = now();
    const v = store.views(t).find((x) => x.team.id === b.dataset.finish);
    if (!v || !v.raceStart || v.finish) return;   // not racing: the Enter result handler takes it
    e.stopPropagation();
    const cur = v.current, segs = [...v.segs].sort((a, c) => a.seq - c.seq), last = segs[segs.length - 1];
    const r = await prompt2({ title: `End the run for ${v.team.name}`, fields: [{ name: 'ago', label: `Finished how many minutes ago? (0 = just now)${last.seq < 8 ? '. Stations after ' + last.post + ' get no time.' : ''}`, value: '0' }], submit: 'End run' });
    if (!r) return;
    const end = t - Math.max(0, Number(r.ago) || 0) * MIN;
    const floor = Math.max(...segs.map((x) => ts(x.ended_at) || ts(x.started_at)));
    if (end <= floor) return toast('That is before the last station started or stopped', true);
    const { data: ses } = await sb.auth.getSession();
    const uid = ses?.session?.user?.id;
    if (v.openPause) await sb.from('pauses').update({ resumed_at: iso(Math.max(end, ts(v.openPause.paused_at))), resumed_by: uid }).eq('id', v.openPause.id).is('resumed_at', null);
    if (cur) {
      const { error } = await sb.from('segments').update({ ended_at: iso(end), ended_by: uid }).eq('id', cur.id).is('ended_at', null);
      if (error) return toast(errMsg(error), true);
    }
    const L = segs[0].post[0], rows = [];
    for (let n = last.seq + 1; n <= 8; n++) rows.push({ team_id: v.team.id, seq: n, post: n % 2 ? `${L}${(n + 1) / 2}` : `${L}R${n / 2}`, started_at: iso(end), ended_at: iso(end), started_by: uid, ended_by: uid });
    if (rows.length) {
      const { error } = await sb.from('segments').insert(rows);
      if (error) return toast(`Stopped ${last.post}, but could not finish the team: ${errMsg(error)}`, true);
    }
    toast(`${v.team.name} finished`);
    await store.loadAll().catch(() => {}); ctx.render?.();
  }, true);
}

// Enter result: for a team timed by hand. Takes the final time and finishes the team as of now: the time is spread over the
// 8 stations equally, so the leaderboard total is exactly what was typed. Works for a team that has not started yet.
let manualBound = false;
function parseTime(x) {
  const m = String(x || '').trim().replace(',', '.').match(/^(?:(\d+):)?(\d+(?:\.\d+)?)$/);
  if (!m) return null;
  const sec = (m[1] ? Number(m[1]) * 60 : 0) + Number(m[2]);
  return sec >= 60 && sec <= 3 * 3600 ? sec : null;
}
function manualBind() {
  if (manualBound) return; manualBound = true;
  document.addEventListener('click', async (e) => {
    const b = e.target.closest?.('[data-finish]'); if (!b) return;
    const store = ctx.store, t = now();
    const v = store.views(t).find((x) => x.team.id === b.dataset.finish);
    if (!v || v.raceStart) return;   // racing: the End run handler takes it
    e.stopPropagation();
    if (v.finish || v.dq || v.team.no_show) return toast('This team is already finished or out', true);
    const lane0 = v.team.lane || v.team.lane_pin || preferredLane(sizeOf(v)) || 'A';
    const r = await prompt2({ title: `Enter the result for ${v.team.name}`, fields: [
      { name: 'time', label: 'Final time, like 26:35 (minutes:seconds). Include any penalties.', value: '' },
      { name: 'lane', label: 'Lane they ran in', type: 'select', options: [['A', 'Lane A'], ['B', 'Lane B']], value: lane0 }], submit: 'Finish team' });
    if (!r) return;
    const sec = parseTime(r.time);
    if (!sec) return toast('Type the time as minutes:seconds, like 26:35', true);
    const L = r.lane === 'B' ? 'B' : 'A';
    const { data: ses } = await sb.auth.getSession(); const uid = ses?.session?.user?.id;
    const total = Math.round(sec * 1000), end = t, step = total / 8;
    const rows = [];
    for (let n = 1; n <= 8; n++) rows.push({ team_id: v.team.id, seq: n, post: n % 2 ? `${L}${(n + 1) / 2}` : `${L}R${n / 2}`, started_at: iso(end - total + (n - 1) * step), ended_at: iso(end - total + n * step), started_by: uid, ended_by: uid });
    const { error } = await sb.from('segments').insert(rows);
    if (error) return toast(errMsg(error), true);
    toast(`${v.team.name} finished: ${r.time}`);
    await store.loadAll().catch(() => {}); ctx.render?.();
  }, true);
}

export function renderRace(pane, c, mode = 'live') {
  ctx = { ...ctx, ...c };
  endRunBind(); manualBind();
  if (qcDrag && mode === 'live') { qcDirty = true; return; }   // never rebuild the page under a drag
  const { store } = ctx;
  const t = now();
  const cfg = cfgOf(store);
  const all = store.views(t);
  const seg = calibrate(all);
  const sel = dayState.get();
  rcDay = mode === 'teams' && sel === 'all' ? 'all' : liveDay(cfg, t);
  const byQueue = (a, b) => (a.team.day ?? 9) - (b.team.day ?? 9) || (ts(a.team.report_at) ?? 9e15) - (ts(b.team.report_at) ?? 9e15) || (a.team.queue_no ?? 1e9) - (b.team.queue_no ?? 1e9) || a.team.name.localeCompare(b.team.name);
  const views = rcDay === '—' ? all.filter((v) => v.team.day == null).sort(byQueue) : rcDay === 'all' ? [...all].sort(byQueue) : dayViews(store, rcDay, t);
  const concrete = rcDay === '1' || rcDay === '2' || rcDay === '—'; // '—' = the Test group
  const st = (v) => deskState(v, t, cfg);
  const count = (s) => views.filter((v) => st(v) === s).length;
  const isToday = todayDay(cfg, t) === rcDay;
  const pk = concrete ? pickNext(readyTeams(views, t, cfg), all, t, cfg, seg) : { team: null, ...chooseLane(all, t, cfg, seg) };
  const nx = pk.team;
  const ch = pk;
  const released = views.filter((v) => st(v) === 'released');
  const unassigned = all.filter((v) => v.team.day == null).length;

  // Drift: how far the next start is behind its planned slot.
  let drift = 0;
  const order = views.filter((v) => !v.team.no_show && !v.dq);
  const nextIdx = order.findIndex((v) => ['expected', 'late', 'warming', 'ready'].includes(st(v)));
  if (isToday && concrete && nextIdx >= 0 && dayStart(cfg, rcDay)) {
    const eta = ch.ok ? t : (ch.eta ?? t);
    drift = Math.round((eta - plannedStart(cfg, rcDay, nextIdx)) / MIN);
  }

  const atDesk = views.filter((v) => ['warming', 'ready'].includes(st(v)));
  const nextArr = views.filter((v) => ['expected', 'late'].includes(st(v)))[0];
  const deskHtml = `<div class="mono" style="font-size:13px;margin-top:10px">At the desk: ${atDesk.length ? atDesk.map((v) => `<b>${esc(v.team.name)}</b> <span class="${st(v) === 'ready' ? 'lime' : 'amber'}">${st(v) === 'ready' ? 'ready' : 'ready ' + hhmm(ts(v.team.arrived_at) + cfg.warmup_min * MIN)}</span> <button class="sm ghost" data-finish="${v.team.id}" style="padding:1px 8px;font-size:11px">Finish…</button>`).join(' · ') : '<span class="muted">nobody</span>'}${nextArr ? ` · Next to arrive: <b>${esc(nextArr.team.name)}</b>${nextArr.team.report_at ? ' ' + hhmm(ts(nextArr.team.report_at)) : ''}` : ''} · <a href="volunteer.html#desk" target="_blank">Registration desk ↗</a></div>`;
  const nextHtml = !concrete ? '' : `
    <div class="panel" style="border-top-color:${nx && ch.ok ? 'var(--lime)' : 'var(--line)'}">
      <div class="row between">
        <div><div class="label">Next start${cfg.auto_release ? ' · auto-release on' : ''}</div>
          <h2 class="display" style="margin-top:4px">${nx
            ? (ch.ok ? `${esc(nx.team.name)} → ${ch.lane}1 now` : `${esc(nx.team.name)} · hold`)
            : 'No team ready yet'}</h2>
          <div class="mono muted" style="font-size:13px;margin-top:4px">${nx
            ? (ch.ok ? `Lane ${ch.lane} is clear all the way round.` : `${esc(ch.reason || '')}. Safe at about ${hhmm(ch.eta)} in lane ${ch.lane}.`)
            : (ch.ok ? 'A lane is free. Tick teams as they arrive; they are Ready after warm-up.' : `Next safe start about ${hhmm(ch.eta)} (lane ${ch.lane}).`)}</div></div>
        <div class="row">${nx ? `${ch.ok ? `<button class="primary big" data-rel="${nx.team.id}" data-lane="${ch.lane}">Send to ${ch.lane}1</button>` : ''}
          <button class="sm ghost" data-relforce="${nx.team.id}">Send anyway…</button>
          <button class="sm ghost" data-finish="${nx.team.id}">Finish…</button>` : ''}</div>
      </div>
      ${released.length ? `<div class="mono" style="margin-top:10px;font-size:13px">Sent to start, not started yet: ${released.map((v) => `<b>${esc(v.team.name)}</b> → ${v.team.lane}1 <span class="${t - ts(v.team.called_at) > 3 * MIN ? 'red' : 'muted'}" data-ago="${v.team.called_at}"></span> <button class="sm ghost" data-act="${v.team.id}">Actions…</button> <button class="sm ghost" data-finish="${v.team.id}">Finish…</button>`).join(' · ')}</div>` : ''}
      ${deskHtml}
      ${isToday && drift >= 10 ? `<div class="mono amber" style="margin-top:10px;font-size:13px;padding:8px;border:1px solid var(--amber);border-radius:8px">Running about ${drift} min behind the plan. Tell late teams by phone; their printed times stay as they are.</div>` : ''}
    </div>`;

  const OUT = ['noshow', 'dq', 'dnf'];
  const fview = views.filter((v) => {
    const q = tQuery.trim().toLowerCase();
    if (q && !(v.team.name.toLowerCase().includes(q) || (v.team.members || '').toLowerCase().includes(q))) return false;
    const sx = st(v);
    return tState === 'all' || sx === tState || (tState === 'out' && OUT.includes(sx));
  });
  // Group the list into report waves (day + report time), like the desk page.
  const wkey = (v) => (v.team.report_at ? `${v.team.day ?? '-'}|${hhmm(ts(v.team.report_at))}` : `${v.team.day ?? '-'}|none`);
  const wkeys = [...new Set(fview.map(wkey))];
  const wbyday = new Map(); wkeys.forEach((k) => { const d = k.split('|')[0]; wbyday.set(d, [...(wbyday.get(d) || []), k]); });
  const wcls = (k) => `w${Math.min((wbyday.get(k.split('|')[0]) || []).indexOf(k), 2)}`;
  const showWaves = !tQuery.trim() && tState === 'all';
  let lastW = null;
  const rows = fview.map((v) => {
    const wk = wkey(v), wc = wcls(wk);
    let whead = '';
    if (showWaves && wk !== lastW) {
      lastW = wk;
      const g = fview.filter((x) => wkey(x) === wk);
      const arrived = g.filter((x) => x.team.arrived_at || x.raceStart || x.team.called_at).length;
      const out = g.filter((x) => x.team.no_show || x.dnf).length;
      const [dd, tt] = wk.split('|');
      whead = `<tr class="slot-h ${wc}"><td colspan="10"><span class="slot-t">${tt === 'none' ? 'No report time' : tt}</span><span class="slot-m">${dd === '-' ? 'Test' : 'Day ' + dd} · ${g.length} teams · <b>${arrived} arrived</b>${out ? ` · ${out} out` : ''}</span></td></tr>`;
    }
    const s = st(v);
    const [lbl, col] = STATE[s];
    const lane = laneOf(v);
    return whead + `<tr class="click slot-r ${wc}" data-row="${v.team.id}" data-open="${v.team.id}">
      <td class="mono">${v.team.queue_no ?? ''}</td>
      <td><b>${esc(v.team.name)}</b><div class="muted" style="font-size:11px">${esc(v.team.members) || 'No members yet'} <button class="sm ghost" data-members="${v.team.id}" style="padding:1px 8px;font-size:11px">Edit members</button></div></td>
      <td class="num mono mbrs">${memberCount(v.team) || '<span class="muted">0</span>'}</td>
      <td class="mono">${v.team.report_at ? hhmm(ts(v.team.report_at)) : '—'}</td>
      <td class="mono">${v.team.arrived_at ? `<span class="lime">✓</span> <span class="muted" style="font-size:11px">${hhmm(ts(v.team.arrived_at))}</span> ${lateTag(v.team)}` : '<span class="muted">—</span>'}</td>
      <td><span class="chip ${col}">${lbl}${lane && ['released', 'racing'].includes(s) ? ' · ' + lane : ''}</span>${v.openPause ? ' <span class="chip amber">Paused</span>' : ''}
        ${v.current ? `<span class="mono muted" style="font-size:11px">${esc(v.current.post)}</span>` : ''}
        ${s === 'warming' ? `<span class="mono muted" style="font-size:11px">ready ${hhmm(ts(v.team.arrived_at) + cfg.warmup_min * MIN)}</span>` : ''}
        ${['warming', 'ready', 'held', 'released'].includes(s) ? `<button class="sm" data-act="${v.team.id}">Actions…</button>` : ''}
        ${['racing', 'finished'].includes(s) ? `<button class="sm ghost" data-trim="${v.team.id}">Adjust time…</button>` : ''}
        ${s === 'racing' ? (v.openPause ? `<button class="sm" data-resume="${v.team.id}">Resume timer</button>` : `<button class="sm ghost" data-pausetimer="${v.team.id}">Pause timer</button>`) : ''}
        ${['expected', 'late'].includes(s) ? `<button class="sm ghost" data-act="${v.team.id}">Actions…</button>` : ''}
        ${['expected', 'late', 'warming', 'ready', 'held', 'released', 'racing'].includes(s) ? `<button class="sm ghost" data-finish="${v.team.id}">Finish…</button>` : ''}</td>
      <td class="num" data-tid="${v.team.id}" data-k="parent"></td>
      <td class="num red">${penCell(v)}</td>
      <td class="num lime" data-tid="${v.team.id}" data-k="total"></td>
      ${rcDay === '—' ? `<td class="num" style="white-space:nowrap"><button class="sm" data-setday="${v.team.id}" data-d="1">Day 1</button> <button class="sm" data-setday="${v.team.id}" data-d="2">Day 2</button></td>` : ''}</tr>`;
  }).join('');

  const settings = `<div style="margin-top:8px">
    <form id="cfgf" class="row" style="margin-top:10px;align-items:flex-end" data-keep>
      ${[['d1', 'Day 1 date', cfg.day_dates?.[1], 'date'], ['d2', 'Day 2 date', cfg.day_dates?.[2], 'date'], ['start_time', 'First report', cfg.start_time, 'time'],
        ['pair_every_min', 'Pair every (min)', cfg.pair_every_min], ['first_start_after_min', 'First start after (min)', cfg.first_start_after_min],
        ['warmup_min', 'Warm-up (min)', cfg.warmup_min], ['late_after_min', 'Late alert after (min)', cfg.late_after_min],
        ['min_gap_sec', 'Min gap between starts (s)', cfg.min_gap_sec], ['walkup_sec', 'Walk to start (s)', cfg.walkup_sec]]
        .map(([k, l, val, type]) => `<label class="f" style="width:150px"><span class="label">${l}</span><input name="${k}" type="${type || 'number'}" value="${esc(val ?? '')}"></label>`).join('')}
      ${[['auto_release', 'Auto-release']].map(([k, l]) => `<label class="row" style="gap:6px"><input type="checkbox" name="${k}" ${cfg[k] ? 'checked' : ''}> ${l}</label>`).join('')}
      <button class="primary">Save settings</button></form>
    <label class="row" style="gap:6px;margin-top:8px"><input type="checkbox" id="driver" ${driver ? 'checked' : ''}> This screen runs auto-release (leave on for the desk PC only)</label></div>`;

  const nNone = all.filter((v) => v.team.day == null).length;
  const FILTERS = [['all', 'All'], ['expected', 'Expected'], ['late', 'Late'], ['warming', 'Warming up'], ['ready', 'Ready'], ['held', 'Held'], ['released', 'Sent to start'], ['racing', 'Racing'], ['finished', 'Finished'], ['out', 'No-show / DNF / DQ']];
  const fcount = (k) => (k === 'all' ? views.length : views.filter((v) => (k === 'out' ? OUT.includes(st(v)) : st(v) === k)).length);
  const teamsHtml = `
    <div class="row between" style="margin-bottom:10px">${dayBarHtml(cfg, t, { all: true, none: true })}
      <span class="label">${store.teams.size} teams in total${nNone ? ` · ${nNone} in Test` : ''}</span></div>
    <div class="row between" style="margin-bottom:10px">
      <input id="tq" placeholder="Search team or member name" value="${esc(tQuery)}" style="max-width:320px" data-keep>
      <div class="seg-ctl" style="max-width:100%;overflow-x:auto">${FILTERS.map(([k, l]) => `<button data-tstate="${k}" class="${tState === k ? 'active' : ''}">${l} ${fcount(k)}</button>`).join('')}</div>
    </div>
    <div class="panel plain scroll-x"><table class="wave-t">
      <thead><tr><th>Q#</th><th>Team</th><th class="num">Mbrs</th><th>Report</th><th>Arrived</th><th>Where</th><th class="num">Race</th><th class="num">Pen.</th><th class="num">Total</th>${rcDay === '—' ? '<th>Set day</th>' : ''}</tr></thead>
      <tbody>${rows || `<tr><td colspan="10" class="empty">No teams match.</td></tr>`}</tbody></table>
      <p class="muted mono" style="font-size:12px">Tap a team to see and fix every time, pause and penalty, or to disqualify. Arrivals are ticked on the <a href="volunteer.html#desk" target="_blank">registration desk page ↗</a>.</p></div>`;

  const setupHtml = `
    <div class="panel"><h3 class="display">Report times</h3>
      <p class="muted mono" style="font-size:12px">Sets each team's report time by Queue #: pairs every ${cfg.pair_every_min} min from ${esc(cfg.start_time)}. Overwrites existing report times for that day.</p>
      <div class="row"><button data-plan="1">Plan Day 1 report times</button><button data-plan="2">Plan Day 2 report times</button></div></div>
    <div class="panel plain"><h3 class="display">Timing</h3>${settings}</div>`;

  pane.innerHTML = mode === 'teams' ? teamsHtml : mode === 'setup' ? setupHtml : `${nextHtml}${concrete ? consoleHtml(views, all, t, cfg, st, seg) : ''}`;

  const store_ = store;
  bindDayBar(pane, () => ctx.render());
  $$('[data-tstate]', pane).forEach((b) => b.addEventListener('click', () => { tState = b.dataset.tstate; ctx.render(); }));
  $('#tq', pane)?.addEventListener('input', (e) => { tQuery = e.target.value; clearTimeout(renderRace.t); renderRace.t = setTimeout(() => { ctx.render(); const f = $('#tq'); f?.focus(); f?.setSelectionRange(99, 99); }, 250); });
  $$('[data-members]', pane).forEach((b) => b.addEventListener('click', async (e) => {
    e.stopPropagation();
    const tm = store_.teams.get(b.dataset.members); if (!tm) return;
    const r = await prompt2({ title: `Members of ${tm.name}`, fields: [{ name: 'members', label: 'Names, separated by commas (team size follows the count unless you set it in the team editor)', value: tm.members || '', required: false }], submit: 'Save members' });
    if (!r) return;
    const names = String(r.members).split(/,|\n|;/).map((x) => x.trim()).filter(Boolean).join(', ');
    const { error } = await sb.from('teams').update({ members: names }).eq('id', tm.id);
    if (error) return toast(errMsg(error), true);
    toast('Members saved');
    await ctx.store.loadAll().catch(() => {});
  }));
  $$('[data-open]', pane).forEach((r) => r.addEventListener('click', () => ctx.openTeam(r.dataset.open)));
  $$('[data-rel]', pane).forEach((b) => b.addEventListener('click', () => release(store_.views().find((v) => v.team.id === b.dataset.rel), b.dataset.lane)));
  $$('[data-relforce]', pane).forEach((b) => b.addEventListener('click', async () => {
    const v = store_.views().find((x) => x.team.id === b.dataset.relforce);
    const r = await prompt2({ title: `Send ${v.team.name} now, before the safe time?`, fields: [{ name: 'lane', label: 'Lane', type: 'select', options: [['A', 'Lane A (A1)'], ['B', 'Lane B (B1)']], value: ch.lane }], submit: 'Send to start' });
    if (r) release(v, r.lane);
  }));
  $$('[data-trim]', pane).forEach((b) => b.addEventListener('click', async (e) => {
    e.stopPropagation();
    const v = store_.views().find((x) => x.team.id === b.dataset.trim);
    const r = await prompt2({ title: `Adjust time for ${v.team.name}`, fields: [{ name: 'sec', label: 'Seconds: minus to take off (-45), plus to add (+20)', value: '-30' }, { name: 'why', label: 'Reason', value: 'Time adjustment' }], submit: 'Apply' });
    if (!r) return;
    const sec = Math.round(Number(String(r.sec).replace('+', '')));
    const why = String(r.why || 'Time adjustment').slice(0, 120);
    if (!sec || Math.abs(sec) > 1800) return toast('Enter seconds, like -45 or +20 (max 1800)', true);
    if (sec > 0) {
      const { error } = await sb.rpc('add_penalty', { p_code: v.team.code, p_seconds: sec, p_reason: why, p_post: 'ADMIN' });
      if (error) return toast(errMsg(error), true);
      toast(`Added ${sec} s`);
    } else {
      const n = -sec;
      if (v.parentMs && n * 1000 > v.parentMs) return toast('That is more than the race time', true);
      const { data: ses } = await sb.auth.getSession();
      const end = v.finish || now();
      const { error } = await sb.from('pauses').insert({ team_id: v.team.id, scope: 'parent', reason: why, paused_at: iso(end - n * 1000), resumed_at: iso(end), paused_by: ses?.session?.user?.id, resumed_by: ses?.session?.user?.id });
      if (error) return toast(errMsg(error), true);
      toast(`Took ${n} s off`);
    }
    await ctx.store.loadAll().catch(() => {});
  }));
  $$('[data-pausetimer]', pane).forEach((b) => b.addEventListener('click', async (e) => {
    e.stopPropagation();
    const { data: ses } = await sb.auth.getSession();
    const { error } = await sb.from('pauses').insert({ team_id: b.dataset.pausetimer, scope: 'parent', reason: 'Waiting: two teams at one station', paused_by: ses?.session?.user?.id });
    if (error) return toast(errMsg(error), true);
    toast('Timer paused');
    await ctx.store.loadAll().catch(() => {});
  }));
  $$('[data-resume]', pane).forEach((b) => b.addEventListener('click', async (e) => {
    e.stopPropagation();
    const { data: ses } = await sb.auth.getSession();
    const { error } = await sb.from('pauses').update({ resumed_at: iso(now()), resumed_by: ses?.session?.user?.id }).eq('team_id', b.dataset.resume).is('resumed_at', null);
    if (error) return toast(errMsg(error), true);
    toast('Timer running');
    await ctx.store.loadAll().catch(() => {});
  }));
  $$('[data-act]', pane).forEach((b) => b.addEventListener('click', async (e) => {
    e.stopPropagation();
    const v = store_.views().find((x) => x.team.id === b.dataset.act);
    if (!v) return;
    const s = st(v), L = v.team.lane;
    const opts = [];
    if (s === 'warming') opts.push(['ready', 'Ready now']);
    if (s === 'held') opts.push(['unhold', 'Release hold (back in the queue)']);
    if (s === 'released') { opts.push(['chlane', `Change lane to ${L === 'A' ? 'B' : 'A'}`]); opts.push(['takeback', 'Take back (un-send)']); }
    if (s !== 'released') { opts.push(['sendA', 'Send to start: lane A (A1)'], ['sendB', 'Send to start: lane B (B1)']); }
    if (['warming', 'ready', 'released'].includes(s)) opts.push(['hold', s === 'released' ? 'Take back and hold' : 'Hold (skip for now)']);
    const r = await prompt2({ title: `${v.team.name}: ${STATE[s][0]}`, fields: [{ name: 'act', label: 'Action', type: 'select', options: opts, value: opts[0][0] }], submit: 'Do it' });
    if (!r) return;
    const id = v.team.id;
    if (r.act === 'ready') {
      const { error } = await sb.rpc('desk_set', { p_team: id, p_action: 'ready' });
      if (error) return toast(errMsg(error), true);
      toast('Ready'); await ctx.store.loadAll().catch(() => {});
    } else if (r.act === 'sendA' || r.act === 'sendB') release(v, r.act.slice(-1));
    else if (r.act === 'chlane') upd('teams', { lane: L === 'A' ? 'B' : 'A' }, { id }, `${v.team.name} → ${L === 'A' ? 'B' : 'A'}1`);
    else if (r.act === 'takeback') upd('teams', { called_at: null, lane: null }, { id }, 'Undone');
    else if (r.act === 'hold') upd('teams', { hold: true, called_at: null, lane: null, lane_pin: null, release_rank: null }, { id }, `${v.team.name} on hold`);
    else if (r.act === 'unhold') upd('teams', { hold: false }, { id }, `${v.team.name} back in the queue`);
  }));
  $$('[data-setday]', pane).forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); upd('teams', { day: +b.dataset.d }, { id: b.dataset.setday }, `Moved to Day ${b.dataset.d}`); }));
  $$('[data-plan]', pane).forEach((b) => b.addEventListener('click', () => planDay(b.dataset.plan)));
  $('#driver', pane)?.addEventListener('change', (e) => { driver = e.target.checked; localStorage.setItem('gyrox.rc.driver', driver ? '1' : '0'); });
  $('#cfgf', pane)?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    const n = {};
    for (const k of ['pair_every_min', 'first_start_after_min', 'warmup_min', 'late_after_min', 'min_gap_sec', 'walkup_sec']) n[k] = Number(f[k].value);
    const raw = ctx.store.event_config?.get(1)?.cfg || {};
    const next = { ...DEFAULT_CFG, ...raw, ...n, start_time: f.start_time.value,
      day_dates: { 1: f.d1.value, 2: f.d2.value },
      auto_release: f.auto_release.checked };
    await upd('event_config', { cfg: next, updated_at: iso(now()) }, { id: 1 }, 'Settings saved');
  });
}

async function planDay(day) {
  const cfg = cfgOf(ctx.store);
  const list = dayViews(ctx.store, day, now()).filter((v) => !v.raceStart && !v.dq && !v.team.no_show)
    .sort((a, b) => (a.team.queue_no ?? 1e9) - (b.team.queue_no ?? 1e9) || a.team.name.localeCompare(b.team.name));
  if (!list.length) return toast(`No teams on Day ${day} yet`, true);
  const last = plannedReport(cfg, day, list.length - 1);
  if (!confirm(`Set report times for ${list.length} Day ${day} teams by Queue #: pairs every ${cfg.pair_every_min} min from ${cfg.start_time}, last pair ${hhmm(last)}. This overwrites existing report times. Continue?`)) return;
  for (let i = 0; i < list.length; i++) {
    const { error } = await sb.from('teams').update({ report_at: iso(plannedReport(cfg, day, i)) }).eq('id', list[i].team.id);
    if (error) return toast(errMsg(error), true);
  }
  toast(`Report times set · last pair ${hhmm(last)}`);
  ctx.store.loadAll();
}

export { fmt };

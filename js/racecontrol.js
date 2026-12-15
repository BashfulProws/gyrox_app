// ---------------------------------------------------------------------------
// RACE CONTROL (admin): arrival desk, smart release into lanes, schedule drift,
// and closing gaps after a DNF or no-show. Nothing is sent from the app: the admin tells teams by phone.
// ---------------------------------------------------------------------------
import { sb, now, penCell, fmt, $, $$, esc, toast, errMsg, prompt2 } from './core.js';
import { DEFAULT_CFG, cfgOf, calibrate, chooseLane, pickNext, deskState, laneOf, plannedReport, plannedStart, todayDay, hhmm, dayStart } from './sched.js';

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
    await upd('teams', { called_at: iso(now()), lane, ...(v.team.hold ? { hold: false } : {}) }, { id: v.team.id, called_at: null }, `${v.team.name} → ${lane}1${auto ? ' (auto)' : ''}`);
  } finally { releasing.delete(v.team.id); }
}

// ---------------------------------------------------------------------------
// Background loop on the driving screen: auto-release.
// ---------------------------------------------------------------------------
export function startLoop(c) {
  ctx = c;
  setInterval(loop, 5000);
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
// The tab
// ---------------------------------------------------------------------------
export function renderRace(pane, c, mode = 'live') {
  ctx = { ...ctx, ...c };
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
  const deskHtml = `<div class="mono" style="font-size:13px;margin-top:10px">At the desk: ${atDesk.length ? atDesk.map((v) => `<b>${esc(v.team.name)}</b> <span class="${st(v) === 'ready' ? 'lime' : 'amber'}">${st(v) === 'ready' ? 'ready' : 'ready ' + hhmm(ts(v.team.arrived_at) + cfg.warmup_min * MIN)}</span>`).join(' · ') : '<span class="muted">nobody</span>'}${nextArr ? ` · Next to arrive: <b>${esc(nextArr.team.name)}</b>${nextArr.team.report_at ? ' ' + hhmm(ts(nextArr.team.report_at)) : ''}` : ''} · <a href="volunteer.html#desk" target="_blank">Registration desk ↗</a></div>`;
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
          <button class="sm ghost" data-relforce="${nx.team.id}">Send anyway…</button>` : ''}</div>
      </div>
      ${released.length ? `<div class="mono" style="margin-top:10px;font-size:13px">Sent to start, not started yet: ${released.map((v) => `<b>${esc(v.team.name)}</b> → ${v.team.lane}1 <span class="${t - ts(v.team.called_at) > 3 * MIN ? 'red' : 'muted'}" data-ago="${v.team.called_at}"></span> <button class="sm ghost" data-act="${v.team.id}">Actions…</button>`).join(' · ')}</div>` : ''}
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
  const rows = fview.map((v) => {
    const s = st(v);
    const [lbl, col] = STATE[s];
    const lane = laneOf(v);
    return `<tr class="click" data-row="${v.team.id}" data-open="${v.team.id}">
      <td class="mono">${v.team.queue_no ?? ''}</td>
      <td><b>${esc(v.team.name)}</b><div class="muted" style="font-size:11px">${esc(v.team.members) || 'No members yet'} <button class="sm ghost" data-members="${v.team.id}" style="padding:1px 8px;font-size:11px">Edit members</button></div></td>
      <td>${v.team.day ?? 'Test'}</td>
      <td class="mono">${v.team.report_at ? hhmm(ts(v.team.report_at)) : '—'}</td>
      <td class="mono">${v.team.arrived_at ? `<span class="lime">✓</span> <span class="muted" style="font-size:11px">${hhmm(ts(v.team.arrived_at))}</span> ${lateTag(v.team)}` : '<span class="muted">—</span>'}</td>
      <td><span class="chip ${col}">${lbl}${lane && ['released', 'racing'].includes(s) ? ' · ' + lane : ''}</span>${v.openPause ? ' <span class="chip amber">Paused</span>' : ''}
        ${v.current ? `<span class="mono muted" style="font-size:11px">${esc(v.current.post)}</span>` : ''}
        ${s === 'warming' ? `<span class="mono muted" style="font-size:11px">ready ${hhmm(ts(v.team.arrived_at) + cfg.warmup_min * MIN)}</span>` : ''}
        ${['warming', 'ready', 'held', 'released'].includes(s) ? `<button class="sm" data-act="${v.team.id}">Actions…</button>` : ''}
        ${['racing', 'finished'].includes(s) ? `<button class="sm ghost" data-trim="${v.team.id}">Adjust time…</button>` : ''}
        ${s === 'racing' ? (v.openPause ? `<button class="sm" data-resume="${v.team.id}">Resume timer</button>` : `<button class="sm ghost" data-pausetimer="${v.team.id}">Pause timer</button>`) : ''}
        ${['expected', 'late'].includes(s) ? `<button class="sm ghost" data-act="${v.team.id}">Actions…</button>` : ''}</td>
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
    <div class="panel plain scroll-x"><table>
      <thead><tr><th>Q#</th><th>Team</th><th>Day</th><th>Report</th><th>Arrived</th><th>Where</th><th class="num">Race</th><th class="num">Pen.</th><th class="num">Total</th>${rcDay === '—' ? '<th>Set day</th>' : ''}</tr></thead>
      <tbody>${rows || `<tr><td colspan="10" class="empty">No teams match.</td></tr>`}</tbody></table>
      <p class="muted mono" style="font-size:12px">Tap a team to see and fix every time, pause and penalty, or to disqualify. Arrivals are ticked on the <a href="volunteer.html#desk" target="_blank">registration desk page ↗</a>.</p></div>`;

  const setupHtml = `
    <div class="panel"><h3 class="display">Report times</h3>
      <p class="muted mono" style="font-size:12px">Sets each team's report time by Queue #: pairs every ${cfg.pair_every_min} min from ${esc(cfg.start_time)}. Overwrites existing report times for that day.</p>
      <div class="row"><button data-plan="1">Plan Day 1 report times</button><button data-plan="2">Plan Day 2 report times</button></div></div>
    <div class="panel plain"><h3 class="display">Timing</h3>${settings}</div>`;

  pane.innerHTML = mode === 'teams' ? teamsHtml : mode === 'setup' ? setupHtml : `${nextHtml}`;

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
    else if (r.act === 'hold') upd('teams', { hold: true, called_at: null, lane: null }, { id }, `${v.team.name} on hold`);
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

// ---------------------------------------------------------------------------
// CONTROL CENTRE (admin): one screen for the whole event.
//   Simulation panel · live counts · station map (on it now, expected next,
//   volunteer on duty, open/closed) · volunteers · needs attention · all-team timings.
// ---------------------------------------------------------------------------
import { sb, now, SEQS, POSTS, fmt, fmtClock, segLabel, $, $$, esc, toast, errMsg, simOn, prompt2 } from './core.js';
import { cfgOf, deskState, hhmm, todayDay } from './sched.js';
import { allPlans, onDuty, staleDuty, closedPosts } from './alloc.js';
import { setClosed } from './notify.js';
import { autoplayState, toggleAutoplay } from './autoplay.js';

const MIN = 60000;
let ctx = null;
let tFilter = localStorage.getItem('gyrox.cc.tf') || 'all';
let tDay = localStorage.getItem('gyrox.cc.day') || 'all';
const ts = (x) => (x ? new Date(x).getTime() : null);

function phase(v, t, cfg) {
  if (v.dq) return 'dq';
  if (v.team.no_show) return 'noshow';
  if (v.status === 'finished') return 'finished';
  if (v.openPause) return 'paused';
  if (v.raceStart) return 'racing';
  return 'notstarted';
}
const PH = { notstarted: ['Yet to start', ''], racing: ['Racing', 'lime'], paused: ['Paused', 'amber'], finished: ['Finished', 'cyan'], dq: ['DQ', 'red'], noshow: ['No-show', 'red'] };

async function saveCfg(patch, msg) {
  const raw = ctx.store.event_config?.get(1)?.cfg || {};
  const { error } = await sb.from('event_config').update({ cfg: { ...raw, ...patch }, updated_at: new Date(now()).toISOString() }).eq('id', 1);
  if (error) return toast(errMsg(error), true);
  if (msg) toast(msg);
  await ctx.store.loadAll().catch(() => {});
}

function simPanel(store, cfg) {
  const on = simOn(store);
  const raw = store.event_config?.get(1)?.cfg || {};
  const ap = autoplayState();
  const d = new Date(now());
  const todayIso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return `<div class="panel" style="border-top-color:${on ? '#ff7a00' : 'var(--line)'}">
    <div class="row between"><div><h3 class="display">Simulation ${on ? '<span class="chip amber">ON</span>' : '<span class="chip">off</span>'}</h3>
      <div class="mono muted" style="font-size:12px;margin-top:4px">${on
        ? `Practice run with the real ${store.teams.size} teams. Every WhatsApp message is blocked (marked "Simulation: not sent"). Day ${esc(raw.sim_day || '?')} runs today from ${esc(raw.sim_start || cfg.start_time)}${Number(raw.sim_speed) > 1 ? `, ${Number(raw.sim_speed)}x faster (a station takes about ${Math.round(240 / raw.sim_speed)} s, a run about ${Math.round(320 / raw.sim_speed)} s)` : ''}.`
        : 'Off: the app is in normal mode. Turn on for the volunteer practice run. WhatsApp is blocked while it is on.'}</div></div>
      <div class="row">${on
        ? `<button class="danger" id="simreset">Reset simulation</button><button id="simoff">Turn simulation off</button>`
        : `<button class="primary" id="simon">Turn simulation on</button>`}</div></div>
    ${on ? `<form id="simf" class="row" style="margin-top:12px;align-items:flex-end" data-keep>
      <label class="f" style="width:150px"><span class="label">Practise which day</span><select name="day"><option value="1" ${String(raw.sim_day) === '1' ? 'selected' : ''}>Day 1 teams</option><option value="2" ${String(raw.sim_day) === '2' ? 'selected' : ''}>Day 2 teams</option></select></label>
      <label class="f" style="width:150px"><span class="label">First report time today</span><input name="start" type="time" value="${esc(raw.sim_start || '')}"></label>
      <label class="f" style="width:170px"><span class="label">Practice speed</span><select name="speed">${[[1, 'Real speed'], [4, '4x faster'], [6, '6x faster (15-min practice)'], [8, '8x faster']].map(([v, l]) => `<option value="${v}" ${Number(raw.sim_speed || 1) === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <button>Save</button>
      <span class="mono muted" style="font-size:12px;max-width:440px">Then Race control → Plan report times for that day (teams without a day: give them one in Race control or import the schedule in Teams).</span>
    </form>
    <div class="row" style="margin-top:10px">
      <button class="${ap.on ? 'warn' : ''}" id="autoplay">${ap.on ? `Stop auto-play (${esc(ap.status)})` : 'Auto-play: move teams through by themselves'}</button>
      <span class="mono muted" style="font-size:12px">Auto-play ticks arrivals, starts and stops for teams with no volunteer at their post, at the practice speed, with one late team, one pause and one penalty. Volunteers' taps still work.</span>
    </div>` : ''}
    <p class="mono muted" style="font-size:11px;margin:8px 0 0">Reset wipes only simulation timings, check-ins, pauses, penalties, notifications, sign-ins and messages. Teams, report times and the audit log stay. Go live = Reset, turn simulation off, then switch the board to Live (Projector tab) and turn on auto-release / timed messages (Race control → Timing settings).</p>
  </div>`;
}

// Beta-only full reset. Shown only while the board is not live; the RPC refuses too.
function isBeta(store) {
  const row = store.board_state?.get(1);
  return !!row && !row.state?.live;
}
function betaPanel(store) {
  if (!isBeta(store)) return '';
  return `<div class="panel" style="border-top-color:#ff3b3b">
    <div class="row between"><div><h3 class="display">Beta reset <span class="chip amber">BETA ONLY</span></h3>
      <div class="mono muted" style="font-size:12px;margin-top:4px">Wipes ALL progress on every page: timings, check-ins, lanes, pauses, penalties, no-shows, DQs, alerts, volunteer sign-ins and unsent messages. Teams, report times, logins, settings and the audit log stay. This button disappears and is blocked once the board is switched to Live.</div></div>
      <button class="danger" id="betareset">Reset everything</button></div>
  </div>`;
}

// section: 'live' (Control centre), 'duty' (Volunteers tab: who is on duty, Move, Sign out), 'settings' (Test & reset tab).
export function renderControl(pane, c, section = 'live') {
  ctx = c;
  const { store } = ctx;
  const t = now();
  const cfg = cfgOf(store);
  const views = store.views(t);
  const today = todayDay(cfg, t);
  const plans = allPlans(store, views, t);
  const closed = closedPosts(store);
  const ph = (v) => phase(v, t, cfg);
  const dayTeams = views.filter((v) => (tDay === 'all' ? true : tDay === 'today' ? String(v.team.day) === String(today) : String(v.team.day) === tDay));
  const ds = (v) => deskState(v, t, cfg);
  const cnt = {
    expected: dayTeams.filter((v) => ['expected', 'late'].includes(ds(v))).length,
    late: dayTeams.filter((v) => ds(v) === 'late').length,
    arrived: dayTeams.filter((v) => ['warming', 'ready', 'released'].includes(ds(v))).length,
    racing: dayTeams.filter((v) => ph(v) === 'racing').length,
    paused: dayTeams.filter((v) => ph(v) === 'paused').length,
    finished: dayTeams.filter((v) => ph(v) === 'finished').length,
    noshow: dayTeams.filter((v) => ph(v) === 'noshow' || ph(v) === 'dq').length,
  };
  const stat = (n, l, col = '') => `<div class="cc-stat"><b class="${col}">${n}</b><span>${l}</span></div>`;

  const postCard = (p) => {
    const pl = plans[p];
    const duty = onDuty(store, p, t);
    const stale = staleDuty(store, p, t);
    const isClosed = closed.has(p);
    const busy = pl.here.length > 0;
    const warn = !isClosed && (pl.expected.some((x) => x.confirmed) || busy) && !duty.length;
    const nxt = pl.expected.slice(0, p[0] === 'R' ? 3 : 2);
    return `<div class="cc-post ${isClosed ? 'closed' : warn ? 'warn' : busy ? 'busy' : ''}">
      <div class="row between"><span class="pn">${p}</span>
        ${isClosed ? '<span class="chip red">Closed</span>' : busy ? '<span class="chip lime">Busy</span>' : '<span class="chip">Free</span>'}</div>
      <div class="sub">${esc(SEQS[(p[0] === 'R' ? +p[1] * 2 : +p[1] * 2 - 1) - 1].name)}</div>
      <div style="margin-top:6px">${pl.here.map((v) => `<div><b>${esc(v.team.name)}</b> <span class="mono lime" data-tid="${v.team.id}" data-k="seg"></span>${v.openPause ? ' <span class="chip amber">Paused</span>' : ''}</div>`).join('') || '<div class="muted mono" style="font-size:12px">Nobody on it</div>'}</div>
      <div style="margin-top:6px">${nxt.map((x) => `<div class="mono" style="font-size:12px"><span class="pill ${x.confirmed ? 'conf' : ''}">${x.state === 'arriving' ? 'next · arriving' : x.confirmed ? 'next · on the way' : 'proposed'}</span>
          ${esc(x.v.team.name)} <span class="muted">${x.state === 'arriving' ? 'now' : '~' + hhmm(x.eta)}</span>${x.paused ? ' <span class="amber">paused</span>' : ''}</div>`).join('') || '<div class="mono muted" style="font-size:12px">No team expected</div>'}</div>
      <div class="sub" style="margin-top:6px">${duty.length ? `👤 ${duty.map((r) => esc(r.name)).join(', ')}` : '<span class="amber">No volunteer signed in</span>'}${stale.length ? ` · <span class="amber">${stale.map((r) => esc(r.name)).join(', ')} not responding</span>` : ''}</div>
      ${p[0] !== 'R' ? `<div style="margin-top:6px"><button class="sm ghost" data-close="${p}" data-c="${isClosed ? 0 : 1}">${isClosed ? 'Reopen' : 'Close post'}</button></div>` : ''}
    </div>`;
  };

  const roster = [...(store.station_presence?.values() || [])].filter((r) => !r.signed_out_at)
    .sort((a, b) => a.post.localeCompare(b.post) || ts(a.signed_in_at) - ts(b.signed_in_at));
  const recentOut = [...(store.station_presence?.values() || [])].filter((r) => r.signed_out_at && t - ts(r.signed_out_at) < 60 * MIN)
    .sort((a, b) => ts(b.signed_out_at) - ts(a.signed_out_at)).slice(0, 6);

  const attention = [
    ...views.filter((v) => v.openPause).map((v) => `<div class="mono amber" style="font-size:13px">⏸ ${esc(v.team.name)} paused at ${esc(v.openPause.post || '?')} · ${esc(v.openPause.reason)} · since ${fmtClock(v.openPause.paused_at)}</div>`),
    ...views.filter((v) => ds(v) === 'late' && (!today || String(v.team.day) === String(today))).map((v) => `<div class="mono red" style="font-size:13px">⏰ ${esc(v.team.name)} not arrived · due ${hhmm(ts(v.team.report_at))}</div>`),
    ...[...closed].map((p) => `<div class="mono red" style="font-size:13px">⛔ ${p} closed</div>`),
  ];

  // All-team timings
  const tv = views.filter((v) => (tDay === 'all' ? true : tDay === 'today' ? String(v.team.day) === String(today) : String(v.team.day) === tDay))
    .filter((v) => tFilter === 'all' || ph(v) === tFilter)
    .sort((a, b) => (a.team.day ?? 9) - (b.team.day ?? 9) || (ts(a.team.report_at) ?? 9e15) - (ts(b.team.report_at) ?? 9e15) || (a.team.queue_no ?? 1e9) - (b.team.queue_no ?? 1e9) || a.team.name.localeCompare(b.team.name));

  const parts = {
    settings: `${simPanel(store, cfg)}${betaPanel(store) || '<div class="panel plain"><h3 class="display">Beta reset</h3><p class="mono muted" style="font-size:12px">Hidden: the event is live.</p></div>'}`,
    duty: `    <div class="panel plain" style="margin-top:0"><div class="row between"><h3 class="display">On duty now · ${roster.length}</h3><span class="mono muted" style="font-size:12px">Volunteers pick their post once when they sign in. Only you move them (Move); their phone follows. Handover = you ask them to sign out, the next person signs in at that post.</span></div>
      <table style="margin-top:8px"><thead><tr><th>Post</th><th>Name</th><th>Since</th><th>Last seen</th><th>Handling now</th><th></th></tr></thead><tbody>
      ${roster.map((r) => { const pl = plans[r.post]; const live = t - ts(r.last_seen) < 2 * MIN; return `<tr><td class="display">${esc(r.post)}</td><td>${esc(r.name)}</td><td class="mono">${fmtClock(r.signed_in_at)}</td>
        <td class="mono ${live ? '' : 'amber'}" data-ago="${r.last_seen}"></td><td>${pl ? (pl.here.map((v) => esc(v.team.name)).join(', ') || (pl.next ? `<span class="muted">next: ${esc(pl.next.v.team.name)}</span>` : '<span class="muted">—</span>')) : '—'}</td>
        <td class="num" style="white-space:nowrap">${r.post !== 'DESK' ? `<button class="sm" data-volmove="${r.id}">Move</button> ` : ''}<button class="sm ghost" data-volout="${r.id}">Sign out</button></td></tr>`; }).join('') || '<tr><td colspan="6" class="empty">Nobody signed in yet.</td></tr>'}
      </tbody></table>
      ${recentOut.length ? `<div class="mono muted" style="font-size:12px;margin-top:6px">Signed out: ${recentOut.map((r) => `${esc(r.name)} (${esc(r.post)}, ${fmtClock(r.signed_out_at)})`).join(' · ')}</div>` : ''}
      ${POSTS.filter((p) => !closed.has(p) && !onDuty(store, p, t).length).length ? `<div class="mono amber" style="font-size:12px;margin-top:6px">No volunteer at: ${POSTS.filter((p) => !closed.has(p) && !onDuty(store, p, t).length).join(', ')}</div>` : ''}
    </div>`,
    live: `    <div class="row between" style="margin-bottom:10px">
      <div class="row cc-stats">${stat(cnt.expected, 'Not arrived')}${stat(cnt.late, 'Late', 'red')}${stat(cnt.arrived, 'Arrived, waiting', 'amber')}${stat(cnt.racing, 'Racing', 'lime')}${stat(cnt.paused, 'Paused', 'amber')}${stat(cnt.finished, 'Finished', 'cyan')}${stat(cnt.noshow, 'No-show / DQ', 'red')}</div>
      <div class="seg-ctl">${[['today', `Today${today ? ' (Day ' + today + ')' : ''}`], ['1', 'Day 1'], ['2', 'Day 2'], ['all', 'All']].map(([k, l]) => `<button data-ccday="${k}" class="${tDay === k ? 'active' : ''}">${l}</button>`).join('')}</div>
    </div>
    ${attention.length ? `<div class="panel plain" style="border-color:var(--amber)"><div class="label amber" style="margin-bottom:6px">Needs attention</div>${attention.join('')}</div>` : ''}
    <h3 class="display" style="margin:6px 0 8px">Stations · lane A</h3><div class="cc-grid">${['A1', 'A2', 'A3', 'A4'].map(postCard).join('')}</div>
    <h3 class="display" style="margin:14px 0 8px">Stations · lane B</h3><div class="cc-grid">${['B1', 'B2', 'B3', 'B4'].map(postCard).join('')}</div>
    <h3 class="display" style="margin:14px 0 8px">Runs (volunteer goes with the team)</h3><div class="cc-grid">${['R1', 'R2', 'R3', 'R4'].map(postCard).join('')}</div>
    <p class="mono muted" style="font-size:11px">Next · arriving = left the previous post, start now. Next · on the way = on the run that leads here. Proposed = predicted from live pace, can change. A team stays in its lane; a lane switch is only by your approval.</p>

    <div class="panel plain scroll-x"><div class="row between"><h3 class="display">All teams · timings · ${tv.length}</h3>
      <div class="seg-ctl">${[['all', 'All'], ['notstarted', 'Yet to start'], ['racing', 'Racing'], ['paused', 'Paused'], ['finished', 'Finished'], ['noshow', 'No-show'], ['dq', 'DQ']].map(([k, l]) => `<button data-tf="${k}" class="${tFilter === k ? 'active' : ''}">${l}</button>`).join('')}</div></div>
      <table style="margin-top:8px;font-size:13px"><thead><tr><th>Team</th><th>Day</th><th>Report</th><th>Arrived</th><th>Start</th>${SEQS.map((s) => `<th class="num">${s.short}</th>`).join('')}<th class="num">Paused</th><th class="num">Pen.</th><th>Finish</th><th class="num">Total</th><th>Status</th></tr></thead><tbody>
      ${tv.map((v) => { const [l, col] = PH[ph(v)]; return `<tr class="click" data-team="${v.team.id}">
        <td><b>${esc(v.team.name)}</b>${v.team.queue_no ? ` <span class="muted mono" style="font-size:11px">#${v.team.queue_no}</span>` : ''}</td>
        <td>${v.team.day ?? '—'}</td><td class="mono">${v.team.report_at ? hhmm(ts(v.team.report_at)) : '—'}</td>
        <td class="mono">${v.team.arrived_at ? hhmm(ts(v.team.arrived_at)) : '—'}</td>
        <td class="mono">${v.raceStart ? fmtClock(new Date(v.raceStart).toISOString()) : '—'}</td>
        ${SEQS.map((s) => { const st = v.segTimes[s.seq]; return `<td class="num ${st?.live ? 'lime' : ''}">${st ? (st.live ? `<span data-tid="${v.team.id}" data-k="seg"></span>` : fmt(st.ms, { tenths: false })) : ''}${st && s.seq % 2 ? `<div class="muted" style="font-size:10px">${esc(st.post)}</div>` : ''}</td>`; }).join('')}
        <td class="num">${v.pausedMs ? fmt(v.pausedMs, { tenths: false }) : ''}</td><td class="num red">${v.penaltySec ? '+' + v.penaltySec + 's' : ''}</td>
        <td class="mono">${v.finish ? fmtClock(new Date(v.finish).toISOString()) : '—'}</td>
        <td class="num lime">${v.raceStart ? `<span data-tid="${v.team.id}" data-k="total"></span>` : ''}</td>
        <td><span class="chip ${col}">${l}</span>${v.current ? ` <span class="mono muted" style="font-size:11px">${esc(v.current.post)}</span>` : v.status === 'transition' ? ` <span class="mono muted" style="font-size:11px">→ ${segLabel(v.nextSeq)}</span>` : ''}</td></tr>`; }).join('') || `<tr><td colspan="${SEQS.length + 10}" class="empty">No teams.</td></tr>`}
      </tbody></table>
      <p class="mono muted" style="font-size:11px">Total = race time − paused time + penalties. Click a team for every time, pause and penalty (all editable).</p></div>`
  };
  pane.innerHTML = parts[section] || parts.live;


  $$('[data-ccday]', pane).forEach((b) => b.addEventListener('click', () => { tDay = b.dataset.ccday; localStorage.setItem('gyrox.cc.day', tDay); ctx.render(); }));
  $$('[data-tf]', pane).forEach((b) => b.addEventListener('click', () => { tFilter = b.dataset.tf; localStorage.setItem('gyrox.cc.tf', tFilter); ctx.render(); }));
  $$('[data-team]', pane).forEach((r) => r.addEventListener('click', () => ctx.openTeam(r.dataset.team)));
  $$('[data-close]', pane).forEach((b) => b.addEventListener('click', () => {
    const p = b.dataset.close; const c2 = b.dataset.c === '1';
    if (c2 && !confirm(`Close ${p}? Teams due there will need a lane switch (your approval) or must wait.`)) return;
    setClosed(p, c2);
  }));
  $('#simon', pane)?.addEventListener('click', async () => {
    if (!confirm('Turn simulation on? WhatsApp is blocked while it is on, and everything recorded can be wiped with Reset simulation.')) return;
    const d = new Date(now());
    const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const raw = store.event_config?.get(1)?.cfg || {};
    await saveCfg({ sandbox: true, sim_date: iso, sim_day: raw.sim_day || '1', sim_start: raw.sim_start || `${String(d.getHours()).padStart(2, '0')}:${String(Math.ceil(d.getMinutes() / 15) * 15 % 60).padStart(2, '0')}` }, 'Simulation on. WhatsApp blocked.');
  });
  $('#simoff', pane)?.addEventListener('click', async () => {
    const hasData = [...store.segments.values()].some((s) => s.simulation) || [...store.teams.values()].some((x) => x.arrived_at);
    if (!confirm(hasData ? 'Simulation data is still there (times, check-ins). Usually you Reset first. Turn simulation off anyway?' : 'Turn simulation off (back to normal mode)?')) return;
    if (autoplayState().on) toggleAutoplay(ctx);
    await saveCfg({ sandbox: false }, 'Simulation off');
  });
  $('#simreset', pane)?.addEventListener('click', async () => {
    const r = prompt('Reset wipes all simulation times, check-ins, pauses, penalties, notifications, sign-ins and messages. Teams and report times stay. Type RESET to confirm.');
    if (r !== 'RESET') return;
    if (autoplayState().on) toggleAutoplay(ctx);
    const { data, error } = await sb.rpc('admin_sim_reset');
    if (error) return toast(errMsg(error), true);
    toast(`Simulation reset: ${data.segments} times wiped, ${data.teams} teams cleared`);
    store.loadAll();
  });
  $('#betareset', pane)?.addEventListener('click', async () => {
    if (!isBeta(store)) return toast('The event is live: reset is disabled', true);
    const r = prompt('BETA RESET: wipes all progress on every page (times, check-ins, lanes, penalties, alerts, sign-ins). Teams and logins stay. Type RESET to confirm.');
    if (r !== 'RESET') return;
    if (autoplayState().on) toggleAutoplay(ctx);
    const { data, error } = await sb.rpc('admin_beta_reset');
    if (error) return toast(errMsg(error), true);
    toast(`Reset done: ${data.segments} times wiped, ${data.presence} volunteers signed out`);
    store.loadAll();
  });
  $('#simf', pane)?.addEventListener('submit', (e) => {
    e.preventDefault();
    const d = new Date(now());
    const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    saveCfg({ sim_day: e.target.day.value, sim_start: e.target.start.value || null, sim_date: iso, sim_speed: Number(e.target.speed.value) || 1 }, 'Saved');
  });
  $('#autoplay', pane)?.addEventListener('click', () => toggleAutoplay(ctx));
  // Only the admin moves a volunteer to another post. Their phone follows by itself.
  $$('[data-volmove]', pane).forEach((b) => b.addEventListener('click', async () => {
    const r = store.station_presence.get(b.dataset.volmove);
    if (!r || r.signed_out_at) return;
    const opts = POSTS.filter((p) => p !== r.post).map((p) => { const on = onDuty(store, p, now()).map((x) => x.name); return [p, `${p} · ${on.length ? on.join(', ') : 'nobody there'}`]; });
    const a = await prompt2({ title: `Move ${r.name} (now at ${r.post})`, submit: 'Move', fields: [{ name: 'p', label: 'New post', type: 'select', value: opts[0][0], options: opts }] });
    if (!a || !a.p) return;
    const pl = allPlans(store, store.views(now()), now())[r.post];
    if (pl?.here.length && !confirm(`${r.post} has ${pl.here.map((v) => v.team.name).join(', ')} on it right now. Move ${r.name} anyway?`)) return;
    const { error } = await sb.rpc('admin_move_volunteer', { p_presence: r.id, p_post: a.p });
    if (error) return toast(errMsg(error), true);
    toast(`${r.name} moved ${r.post} → ${a.p}. Their phone switches by itself.`);
    store.loadAll();
  }));
  $$('[data-volout]', pane).forEach((b) => b.addEventListener('click', async () => {
    const r = store.station_presence.get(b.dataset.volout);
    if (!r || !confirm(`Sign ${r.name} out of ${r.post}? Their phone goes back to the post list.`)) return;
    const { error } = await sb.from('station_presence').update({ signed_out_at: new Date(now()).toISOString() }).eq('id', r.id).is('signed_out_at', null);
    if (error) return toast(errMsg(error), true);
    toast(`${r.name} signed out of ${r.post}`);
    store.loadAll();
  }));
  void todayDay; void fmtClock;
}

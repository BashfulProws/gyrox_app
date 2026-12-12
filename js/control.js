// ---------------------------------------------------------------------------
// CONTROL CENTRE (admin): one screen for the whole event.
//   Live counts · station map (on it now, expected next,
//   volunteer on duty, open/closed) · volunteers · needs attention · all-team timings.
// ---------------------------------------------------------------------------
import { sb, now, SEQS, seqForPost, fmt, fmtClock, segLabel, $, $$, esc, toast, errMsg } from './core.js';
import { cfgOf, deskState, hhmm, todayDay } from './sched.js';
import { allPlans, onDuty, staleDuty, closedPosts } from './alloc.js';
import { setClosed } from './notify.js';
import { backupNow, sheetUrl, setSheetUrl, lastSent, pushToSheet } from './backup.js';
import { dayBarHtml, bindDayBar, liveDay } from './racecontrol.js';

let ctx = null;
let tFilter = localStorage.getItem('gyrox.cc.tf') || 'all';
let tDay = localStorage.getItem('gyrox.cc.day') || 'all';   // day filter of the full timings table only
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

function backupPanel() {
  const url = sheetUrl();
  const ls = lastSent();
  return `<div class="panel">
    <h3 class="display">Backup</h3>
    <p class="mono muted" style="font-size:12px;margin:6px 0 10px">Download every race record (runs with their own IDs, results, penalties, pauses, teams, volunteers) as one Excel file. Opens offline. Do it before the event, at the break and at the end.</p>
    <div class="row"><button class="primary" id="backupnow">Backup now (Excel)</button>
      <a class="btn" href="paper-fallback.html" target="_blank">Paper sheet to print</a></div>
    <div style="margin-top:14px"><div class="label">Copy to a Google Sheet every 3 minutes</div>
      <p class="mono muted" style="font-size:12px;margin:6px 0 8px">Needs internet and this admin page open on this PC. It is a copy to read from, not a second live system. The address is kept only in this browser. Setup: tools/backup-sheet/Code.gs.</p>
      <form id="sheetf" class="row" style="align-items:flex-end" data-keep>
        <label class="f grow"><span class="label">Sheet address</span><input name="u" value="${esc(url)}" placeholder="https://script.google.com/macros/s/…/exec?key=…" autocomplete="off"></label>
        <button>Save</button><button type="button" id="sheetnow" ${url ? '' : 'disabled'}>Send now</button></form>
      <div class="mono muted" style="font-size:12px;margin-top:6px">${url ? (ls ? `Last sent ${fmtClock(new Date(ls).toISOString())} (handed to Google; the sheet's Info tab shows when it arrived)` : 'Not sent yet') : 'Off'}</div></div>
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

// section: 'top' (counts + attention), 'stations' (the 16 posts), 'timings' (every team, every station) or 'backup' (Backup + Beta reset).
export function renderControl(pane, c, section = 'top') {
  ctx = c;
  const { store } = ctx;
  const t = now();
  const cfg = cfgOf(store);
  const views = store.views(t);
  const today = todayDay(cfg, t);
  const plans = allPlans(store, views, t);
  const closed = closedPosts(store);
  const ph = (v) => phase(v, t, cfg);
  const day = liveDay(cfg, t);
  const dayTeams = views.filter((v) => String(v.team.day) === day);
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
  const openDuty = new Set([...(store.station_presence?.values() || [])].filter((r) => !r.signed_out_at).map((r) => r.user_id));
  const onN = openDuty.size;
  const atStn = [...(store.station_presence?.values() || [])].filter((r) => !r.signed_out_at && r.post).length;
  const uncovered = ['A1', 'A2', 'A3', 'A4', 'B1', 'B2', 'B3', 'B4', 'AR1', 'AR2', 'AR3', 'AR4', 'BR1', 'BR2', 'BR3', 'BR4'].filter((p) => !closed.has(p) && !onDuty(store, p, t).length);
  const stat = (n, l, col = '') => `<div class="cc-stat"><b class="${col}">${n}</b><span>${l}</span></div>`;

  const postCard = (p) => {
    const pl = plans[p];
    const duty = onDuty(store, p, t);
    const stale = staleDuty(store, p, t);
    const isClosed = closed.has(p);
    const busy = pl.here.length > 0;
    const warn = !isClosed && (pl.expected.some((x) => x.confirmed) || busy) && !duty.length;
    const nxt = pl.expected.slice(0, /R/.test(p) ? 3 : 2);
    return `<div class="cc-post ${isClosed ? 'closed' : warn ? 'warn' : busy ? 'busy' : ''}">
      <div class="row between"><span class="pn">${p}</span>
        ${isClosed ? '<span class="chip red">Closed</span>' : busy ? '<span class="chip lime">Busy</span>' : '<span class="chip">Free</span>'}</div>
      <div class="sub">${esc(SEQS[seqForPost(p) - 1].name)}</div>
      <div style="margin-top:6px">${pl.here.map((v) => `<div><b>${esc(v.team.name)}</b> <span class="mono lime" data-tid="${v.team.id}" data-k="seg"></span>${v.openPause ? ' <span class="chip amber">Paused</span>' : ''}</div>`).join('') || '<div class="muted mono" style="font-size:12px">Nobody on it</div>'}</div>
      <div style="margin-top:6px">${nxt.map((x) => `<div class="mono" style="font-size:12px"><span class="pill ${x.confirmed ? 'conf' : ''}">${x.state === 'arriving' ? 'next · arriving' : x.confirmed ? 'next · on the way' : 'proposed'}</span>
          ${esc(x.v.team.name)} <span class="muted">${x.state === 'arriving' ? 'now' : '~' + hhmm(x.eta)}</span>${x.paused ? ' <span class="amber">paused</span>' : ''}</div>`).join('') || '<div class="mono muted" style="font-size:12px">No team expected</div>'}</div>
      <div class="sub" style="margin-top:6px">${duty.length ? `👤 ${duty.map((r) => esc(r.name)).join(', ')}` : '<span class="amber">No volunteer signed in</span>'}${stale.length ? ` · <span class="amber">${stale.map((r) => esc(r.name)).join(', ')} not responding</span>` : ''}</div>
      ${!/R/.test(p) ? `<div style="margin-top:6px"><button class="sm ghost" data-close="${p}" data-c="${isClosed ? 0 : 1}">${isClosed ? 'Reopen' : 'Close post'}</button></div>` : ''}
    </div>`;
  };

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
    backup: `${backupPanel()}${betaPanel(store) || '<div class="panel plain"><h3 class="display">Beta reset</h3><p class="mono muted" style="font-size:12px">Hidden: the event is live.</p></div>'}`,
    top: `    <div class="row between" style="margin-bottom:10px">
      <div class="row cc-stats">${stat(cnt.expected, 'Not arrived')}${stat(cnt.late, 'Late', 'red')}${stat(cnt.arrived, 'At the desk', 'amber')}${stat(cnt.racing, 'Racing', 'lime')}${stat(cnt.paused, 'Paused', 'amber')}${stat(cnt.finished, 'Finished', 'cyan')}${stat(cnt.noshow, 'No-show / DQ', 'red')}</div>
      ${dayBarHtml(cfg, t)}
    </div>
    <div class="mono" style="font-size:13px;margin-bottom:10px">Volunteers: <b class="${onN ? 'lime' : 'red'}">${onN} logged in</b> · ${atStn} at a station${uncovered.length ? ` · <span class="amber">${uncovered.length > 5 ? `${uncovered.length} of 16 stations have nobody signed in` : `nobody at ${uncovered.join(', ')}`}</span>` : ' · every station covered'} · <a href="#" data-goto="staff">Allot stations</a></div>
    ${attention.length ? `<div class="panel plain" style="border-color:var(--amber)"><div class="label amber" style="margin-bottom:6px">Needs attention</div>${attention.join('')}</div>` : ''}`,
    stations: `    <h3 class="display" style="margin:6px 0 8px">Stations · lane A</h3><div class="cc-grid">${['A1', 'A2', 'A3', 'A4'].map(postCard).join('')}</div>
    <h3 class="display" style="margin:14px 0 8px">Stations · lane B</h3><div class="cc-grid">${['B1', 'B2', 'B3', 'B4'].map(postCard).join('')}</div>
    <h3 class="display" style="margin:14px 0 8px">Runs · lane A (AR1-AR4)</h3><div class="cc-grid">${['AR1', 'AR2', 'AR3', 'AR4'].map(postCard).join('')}</div>
    <h3 class="display" style="margin:14px 0 8px">Runs · lane B (BR1-BR4)</h3><div class="cc-grid">${['BR1', 'BR2', 'BR3', 'BR4'].map(postCard).join('')}</div>
    <p class="mono muted" style="font-size:11px">Next · arriving = left the previous post, start now. Next · on the way = on the run that leads here. Proposed = predicted from live pace, can change. A team stays in its lane; a lane switch is only by your approval.</p>`,
    timings: `    <div class="panel plain scroll-x"><div class="row between"><h3 class="display">Every team, every station time · ${tv.length}</h3>
      <div class="seg-ctl">${[['all', 'All days'], ['1', 'Day 1'], ['2', 'Day 2']].map(([k, l]) => `<button data-ccday="${k}" class="${tDay === k ? 'active' : ''}">${l}</button>`).join('')}</div>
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
  pane.innerHTML = parts[section] || parts.top;
  bindDayBar(pane, () => ctx.render());


  $$('[data-ccday]', pane).forEach((b) => b.addEventListener('click', () => { tDay = b.dataset.ccday; localStorage.setItem('gyrox.cc.day', tDay); ctx.render(); }));
  $$('[data-tf]', pane).forEach((b) => b.addEventListener('click', () => { tFilter = b.dataset.tf; localStorage.setItem('gyrox.cc.tf', tFilter); ctx.render(); }));
  $$('[data-team]', pane).forEach((r) => r.addEventListener('click', () => ctx.openTeam(r.dataset.team)));
  $$('[data-close]', pane).forEach((b) => b.addEventListener('click', () => {
    const p = b.dataset.close; const c2 = b.dataset.c === '1';
    if (c2 && !confirm(`Close ${p}? Teams due there will need a lane switch (your approval) or must wait.`)) return;
    setClosed(p, c2);
  }));
  $('#backupnow', pane)?.addEventListener('click', () => toast(`Saved ${backupNow(store)} to your downloads`));
  $('#sheetf', pane)?.addEventListener('submit', (e) => {
    e.preventDefault();
    const u = e.target.u.value.trim();
    if (u && !/^https:\/\/script\.google\.com\//.test(u)) return toast('That is not a Google Apps Script address', true);
    setSheetUrl(u); toast(u ? 'Saved on this PC' : 'Sheet copy off'); ctx.render();
  });
  $('#sheetnow', pane)?.addEventListener('click', async () => {
    try { await pushToSheet(store); toast('Sent to Google'); ctx.render(); } catch (e) { toast('Could not send: ' + errMsg(e), true); }
  });
  $('#betareset', pane)?.addEventListener('click', async () => {
    if (!isBeta(store)) return toast('The event is live: reset is disabled', true);
    const r = prompt('BETA RESET: wipes all progress on every page (times, check-ins, lanes, penalties, alerts, sign-ins). Teams and logins stay. Type RESET to confirm.');
    if (r !== 'RESET') return;
    const { data, error } = await sb.rpc('admin_beta_reset');
    if (error) return toast(errMsg(error), true);
    toast(`Reset done: ${data.segments} times wiped, ${data.presence} volunteers signed out`);
    store.loadAll();
  });
  void todayDay; void fmtClock;
}

// ---------------------------------------------------------------------------
// RACE CONTROL (admin): arrival desk, smart release into lanes, schedule drift,
// and the WhatsApp outbox (every message waits for an admin's Send tap).
// ---------------------------------------------------------------------------
import { sb, now, CATS, fmt, $, $$, esc, toast, errMsg, prompt2 } from './core.js';
import { cfgOf, calibrate, chooseLane, deskState, laneOf, plannedReport, plannedStart, todayDay, hhmm, dayStart } from './sched.js';

const MIN = 60000;
let ctx = null;          // { store, me, render, openTeam }
let rcDay = localStorage.getItem('gyrox.rc.day') || '1';
let driver = localStorage.getItem('gyrox.rc.driver') !== '0'; // this screen runs auto-release + message timing
let soundOn = false;
let audio = null;
const seenDue = new Set();
const releasing = new Set();

export const extraTables = ['outbox', 'event_config'];

const STATE = {
  expected: ['Expected', ''], late: ['Late', 'red'], warming: ['Warming up', 'amber'], ready: ['Ready', 'lime'],
  released: ['Sent to start', 'cyan'], racing: ['Racing', 'lime'], finished: ['Finished', 'cyan'], noshow: ['No-show', 'red'], dq: ['DQ', 'red'],
};
const iso = (ms) => new Date(ms).toISOString();
const ts = (x) => (x ? new Date(x).getTime() : null);

function dayViews(store, d, t) {
  return store.views(t).filter((v) => String(v.team.day) === String(d))
    .sort((a, b) => (ts(a.team.report_at) ?? 9e15) - (ts(b.team.report_at) ?? 9e15) || (a.team.queue_no ?? 1e9) - (b.team.queue_no ?? 1e9) || a.team.name.localeCompare(b.team.name));
}

// Next team to send to the start: first Ready team in report order.
function nextUp(views, t, cfg) {
  return views.find((v) => deskState(v, t, cfg) === 'ready') || null;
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
    const rows = await upd('teams', { called_at: iso(now()), lane }, { id: v.team.id, called_at: null }, `${v.team.name} → ${lane}1${auto ? ' (auto)' : ''}`);
    const cfg = cfgOf(ctx.store);
    if (rows?.length && cfg.msg_release) {
      await queueMsg(`rel:${v.team.id}`, 'release', `GYROX: ${v.team.name}, go to start lane ${lane} (${lane}1) now. You race in lane ${lane} all the way (${lane}1 → R1 → ${lane}2 …).`, now());
    }
  } finally { releasing.delete(v.team.id); }
}

async function queueMsg(ref, kind, body, dueMs) {
  const { error } = await sb.from('outbox').upsert({ ref, kind, body, due_at: iso(dueMs) }, { onConflict: 'ref', ignoreDuplicates: true });
  if (error) console.warn('outbox', error.message);
}

// ---------------------------------------------------------------------------
// Background loop on the driving screen: auto-release and timed messages.
// ---------------------------------------------------------------------------
export function startLoop(c) {
  ctx = c;
  setInterval(loop, 5000);
  setInterval(alertTick, 1000);
  document.addEventListener('click', () => { if (audio?.state === 'suspended') audio.resume(); }, { capture: true });
}

async function loop() {
  const { store } = ctx;
  if (!store || !driver || !store.connected) return;
  const cfg = cfgOf(store);
  const t = now();
  const d = todayDay(cfg, t);
  if (!d) return;
  const views = dayViews(store, d, t);
  // Auto-release
  if (cfg.auto_release) {
    const nx = nextUp(views, t, cfg);
    if (nx) {
      const all = store.views(t);
      const ch = chooseLane(all, t, cfg, calibrate(all));
      if (ch.ok) await release(nx, ch.lane, true);
    }
  }
  // Timed group messages
  if (!cfg.auto_msgs) return;
  const groups = new Map();
  for (const v of views) {
    if (!v.team.report_at || v.dq || v.team.no_show) continue;
    const k = v.team.report_at;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(v);
  }
  for (const [rIso, vs] of groups) {
    const R = ts(rIso);
    const due = R - cfg.call_before_min * MIN;
    const notIn = vs.filter((v) => !v.team.arrived_at && !v.raceStart);
    if (t >= due - MIN && t < R && notIn.length) {
      const names = notIn.map((v) => v.team.name);
      await queueMsg(`call:${d}:${rIso}`, 'call',
        `GYROX Day ${d} 📣\n${names.join(' and ')}: please report to the MPH desk by ${hhmm(R)}.\nAfter check-in, warm up nearby. The desk will send you to your start lane.`, due);
    }
    for (const v of notIn) {
      const lateAt = R + cfg.late_after_min * MIN;
      if (t >= lateAt && t < R + 60 * MIN) {
        await queueMsg(`late:${v.team.id}`, 'late', `GYROX: ${v.team.name}, you were due at the MPH desk at ${hhmm(R)}. Please come now, or reply here if you can't make it.`, lateAt);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Alerts: sound, browser notification and tab title while a message waits for approval.
// ---------------------------------------------------------------------------
function dueMsgs(store, t = now()) {
  return [...(store.outbox?.values() || [])].filter((m) => m.status === 'pending' && ts(m.due_at) <= t + 30000).sort((a, b) => ts(a.due_at) - ts(b.due_at));
}
let lastBeep = 0;
function alertTick() {
  const store = ctx?.store;
  if (!store) return;
  const due = dueMsgs(store);
  const base = document.title.replace(/^\(\d+\) /, '');
  document.title = due.length ? `(${due.length}) ${base}` : base;
  const fresh = due.filter((m) => !seenDue.has(m.id));
  fresh.forEach((m) => seenDue.add(m.id));
  if (fresh.length && 'Notification' in window && Notification.permission === 'granted') {
    try { new Notification('GYROX: message ready to send', { body: fresh[0].body.slice(0, 140), tag: 'gyrox-outbox', requireInteraction: true }); } catch { /* ignore */ }
  }
  if (due.length && soundOn && (fresh.length || Date.now() - lastBeep > 30000)) { beep(); lastBeep = Date.now(); }
}
function beep() {
  try {
    audio = audio || new (window.AudioContext || window.webkitAudioContext)();
    const o = audio.createOscillator(); const g = audio.createGain();
    o.connect(g); g.connect(audio.destination);
    o.frequency.value = 880; g.gain.value = 0.15;
    const t0 = audio.currentTime;
    o.start(t0); o.frequency.setValueAtTime(1320, t0 + 0.15); o.stop(t0 + 0.35);
  } catch { /* ignore */ }
}
async function enableAlerts() {
  soundOn = true;
  beep();
  if ('Notification' in window && Notification.permission === 'default') await Notification.requestPermission();
  toast('Sound and pop-up alerts on for this screen');
  ctx.render();
}

// ---------------------------------------------------------------------------
// The tab
// ---------------------------------------------------------------------------
export function renderRace(pane, c) {
  ctx = { ...ctx, ...c };
  const { store } = ctx;
  const t = now();
  const cfg = cfgOf(store);
  const all = store.views(t);
  const seg = calibrate(all);
  const views = rcDay === '—' ? all.filter((v) => v.team.day == null) : dayViews(store, rcDay, t);
  const st = (v) => deskState(v, t, cfg);
  const count = (s) => views.filter((v) => st(v) === s).length;
  const isToday = todayDay(cfg, t) === rcDay;
  const nx = rcDay === '—' ? null : nextUp(views, t, cfg);
  const ch = chooseLane(all, t, cfg, seg);
  const released = views.filter((v) => st(v) === 'released');
  const unassigned = all.filter((v) => v.team.day == null).length;

  // Drift: how far the next start is behind its planned slot.
  let drift = 0;
  const order = views.filter((v) => !v.team.no_show && !v.dq);
  const nextIdx = order.findIndex((v) => ['expected', 'late', 'warming', 'ready'].includes(st(v)));
  if (isToday && nextIdx >= 0 && dayStart(cfg, rcDay)) {
    const eta = ch.ok ? t : (ch.eta ?? t);
    drift = Math.round((eta - plannedStart(cfg, rcDay, nextIdx)) / MIN);
  }

  const sender = store.event_config?.get(1);
  const senderOk = sender?.sender_seen_at && t - ts(sender.sender_seen_at) < 45000;
  const msgs = [...(store.outbox?.values() || [])];
  const due = dueMsgs(store, t);
  const upcoming = msgs.filter((m) => m.status === 'pending' && ts(m.due_at) > t + 30000).sort((a, b) => ts(a.due_at) - ts(b.due_at));
  const stuck = msgs.filter((m) => (m.status === 'approved' || m.status === 'sending') && t - ts(m.approved_at) > 60000);
  const failed = msgs.filter((m) => m.status === 'failed');
  const recent = msgs.filter((m) => ['sent', 'skipped'].includes(m.status)).sort((a, b) => ts(b.sent_at || b.approved_at || b.created_at) - ts(a.sent_at || a.approved_at || a.created_at)).slice(0, 6);
  const waLink = (m) => `https://wa.me/?text=${encodeURIComponent(m.body)}`;

  const msgCard = (m, editable) => `<div class="card" data-msg="${m.id}" style="border-left:4px solid var(--${m.status === 'failed' ? 'red' : 'amber'})">
    <div class="row between"><span class="label">${esc(m.kind)} · due ${hhmm(ts(m.due_at))}${m.status !== 'pending' ? ' · ' + esc(m.status) : ''}</span>
      <span class="label">to group “${esc(cfg.group_name)}”</span></div>
    ${editable ? `<textarea name="body" rows="3" style="margin-top:6px">${esc(m.body)}</textarea>` : `<pre class="mono" style="white-space:pre-wrap;margin:6px 0">${esc(m.body)}</pre>`}
    ${m.error ? `<div class="mono red" style="font-size:12px">${esc(m.error)}</div>` : ''}
    <div class="row" style="margin-top:6px">
      ${editable ? `<button class="primary" data-send="${m.id}">Send to group</button><button class="ghost sm" data-skip="${m.id}">Skip</button>` : ''}
      ${m.status === 'failed' ? `<button class="sm" data-retry="${m.id}">Retry</button><button class="ghost sm" data-skip="${m.id}">Skip</button>` : ''}
      ${!editable ? `<button class="sm ghost" data-copy="${m.id}">Copy text</button><a class="btn sm ghost" target="_blank" href="${waLink(m)}">Open in WhatsApp ↗</a>` : ''}
    </div></div>`;

  const outboxHtml = `
    <div class="panel" style="border-top-color:${due.length ? 'var(--amber)' : 'var(--line)'}">
      <div class="row between"><h3 class="display">WhatsApp messages ${due.length ? `<span class="chip amber pulse">${due.length} to approve</span>` : ''}</h3>
        <div class="row"><span class="chip ${senderOk ? 'lime' : 'red'}" title="The sender script on the admin PC">${senderOk ? `Sender on · ${esc(sender.sender_mode || '')}` : 'Sender off'}</span>
        ${soundOn ? '<span class="chip lime">Alerts on</span>' : '<button class="sm primary" id="alerts">Turn on sound + pop-ups</button>'}</div></div>
      ${due.map((m) => msgCard(m, true)).join('') || '<div class="muted mono" style="font-size:13px;margin-top:6px">Nothing waiting. Messages appear here when they are due, with a beep.</div>'}
      ${stuck.length ? `<div class="label red" style="margin-top:10px">Approved but not sent after 1 min. Is the sender running? Send by hand:</div>${stuck.map((m) => msgCard(m, false)).join('')}` : ''}
      ${failed.map((m) => msgCard(m, false)).join('')}
      <details style="margin-top:10px"><summary class="label" style="cursor:pointer">Write a message · ${upcoming.length} scheduled · recent</summary>
        <form id="compose" class="stack" style="margin-top:8px" data-keep><textarea name="body" rows="3" placeholder="Announcement to the group"></textarea>
          <button class="primary">Send to group</button></form>
        ${upcoming.length ? `<div class="label" style="margin-top:10px">Coming up</div>${upcoming.slice(0, 8).map((m) => `<div class="mono" style="font-size:12px;padding:3px 0">${hhmm(ts(m.due_at))} · ${esc(m.body.split('\n').slice(0, 2).join(' '))}</div>`).join('')}` : ''}
        ${recent.length ? `<div class="label" style="margin-top:10px">Recent</div>${recent.map((m) => `<div class="mono" style="font-size:12px;padding:3px 0">${esc(m.status)} ${hhmm(ts(m.sent_at || m.approved_at))} · ${esc(m.body.split('\n')[0])}${m.error ? ` <span class="muted">(${esc(m.error)})</span>` : ''}</div>`).join('')}` : ''}
      </details>
    </div>`;

  const nextHtml = rcDay === '—' ? '' : `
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
      ${released.length ? `<div class="mono" style="margin-top:10px;font-size:13px">Sent to start, not started yet: ${released.map((v) => `<b>${esc(v.team.name)}</b> → ${v.team.lane}1 <span class="${t - ts(v.team.called_at) > 3 * MIN ? 'red' : 'muted'}" data-ago="${v.team.called_at}"></span> <button class="sm ghost" data-unrel="${v.team.id}">Undo</button>`).join(' · ')}</div>` : ''}
      ${isToday && drift >= 10 ? `<div class="row between" style="margin-top:10px;padding:8px;border:1px solid var(--amber);border-radius:8px">
        <span class="amber mono">Running about ${drift} min behind the plan.</span><button class="sm" data-push="${drift}">Push later report times by ${drift} min + tell the group</button></div>` : ''}
    </div>`;

  const rows = views.map((v, i) => {
    const s = st(v);
    const [lbl, col] = STATE[s];
    const lane = laneOf(v);
    return `<tr data-row="${v.team.id}">
      <td class="mono">${v.team.queue_no ?? ''}</td>
      <td><b>${esc(v.team.name)}</b> <span class="muted mono" style="font-size:11px">${esc(v.team.code)}</span><div class="muted" style="font-size:11px">${esc(v.team.members)}</div></td>
      <td>${CATS[v.team.category]}</td>
      <td class="mono">${v.team.report_at ? hhmm(ts(v.team.report_at)) : '—'}</td>
      <td><label class="row" style="gap:6px;cursor:pointer"><input type="checkbox" data-arr="${v.team.id}" ${v.team.arrived_at ? 'checked' : ''} ${v.raceStart ? 'disabled' : ''} style="width:22px;height:22px">
        <span class="mono muted" style="font-size:11px">${v.team.arrived_at ? hhmm(ts(v.team.arrived_at)) : ''}</span></label></td>
      <td><span class="chip ${col}">${lbl}${lane && ['released', 'racing'].includes(s) ? ' · ' + lane : ''}</span>
        ${s === 'warming' ? `<span class="mono muted" style="font-size:11px">ready ${hhmm(ts(v.team.arrived_at) + cfg.warmup_min * MIN)}</span>` : ''}
        ${s === 'racing' ? `<span class="mono lime" data-tid="${v.team.id}" data-k="parent"></span>` : ''}</td>
      <td class="num" style="white-space:nowrap">
        ${s === 'warming' ? `<button class="sm ghost" data-ready="${v.team.id}">Ready now</button>` : ''}
        ${['expected', 'late', 'warming', 'ready'].includes(s) ? `<button class="sm ghost" data-noshow="${v.team.id}">No-show</button>` : ''}
        ${s === 'noshow' ? `<button class="sm ghost" data-unnoshow="${v.team.id}">Undo no-show</button>` : ''}
        ${rcDay === '—' ? `<button class="sm" data-setday="${v.team.id}" data-d="1">Day 1</button><button class="sm" data-setday="${v.team.id}" data-d="2">Day 2</button>` : ''}
        <button class="sm ghost" data-edit="${v.team.id}">…</button></td></tr>`;
  }).join('');

  const settings = `<details style="margin-top:8px"><summary class="label" style="cursor:pointer">Timing settings</summary>
    <form id="cfgf" class="row" style="margin-top:10px;align-items:flex-end" data-keep>
      ${[['d1', 'Day 1 date', cfg.day_dates?.[1], 'date'], ['d2', 'Day 2 date', cfg.day_dates?.[2], 'date'], ['start_time', 'First report', cfg.start_time, 'time'],
        ['pair_every_min', 'Pair every (min)', cfg.pair_every_min], ['first_start_after_min', 'First start after (min)', cfg.first_start_after_min],
        ['warmup_min', 'Warm-up (min)', cfg.warmup_min], ['call_before_min', 'Call-up msg before (min)', cfg.call_before_min], ['late_after_min', 'Late msg after (min)', cfg.late_after_min],
        ['min_gap_sec', 'Min gap between starts (s)', cfg.min_gap_sec], ['walkup_sec', 'Walk to start (s)', cfg.walkup_sec], ['group_name', 'WhatsApp group', cfg.group_name, 'text']]
        .map(([k, l, val, type]) => `<label class="f" style="width:150px"><span class="label">${l}</span><input name="${k}" type="${type || 'number'}" value="${esc(val ?? '')}"></label>`).join('')}
      ${[['auto_release', 'Auto-release'], ['auto_msgs', 'Timed messages'], ['msg_release', 'Message on release']].map(([k, l]) => `<label class="row" style="gap:6px"><input type="checkbox" name="${k}" ${cfg[k] ? 'checked' : ''}> ${l}</label>`).join('')}
      <button class="primary">Save settings</button></form>
    <label class="row" style="gap:6px;margin-top:8px"><input type="checkbox" id="driver" ${driver ? 'checked' : ''}> This screen runs auto-release and message timing (leave on for the desk PC only)</label></details>`;

  pane.innerHTML = `
    <div class="row between" style="margin-bottom:14px">
      <div class="seg-ctl">${['1', '2'].map((d) => `<button data-rcday="${d}" class="${rcDay === d ? 'active' : ''}">Day ${d}${todayDay(cfg, t) === d ? ' · today' : ''}</button>`).join('')}
        <button data-rcday="—" class="${rcDay === '—' ? 'active' : ''}">No day yet (${unassigned})</button></div>
      <div class="row mono" style="font-size:13px">${['expected', 'late', 'warming', 'ready', 'released', 'racing', 'finished'].map((s) => `<span class="chip ${STATE[s][1]}">${count(s)} ${STATE[s][0].toLowerCase()}</span>`).join('')}</div>
    </div>
    ${outboxHtml}
    ${nextHtml}
    <div class="panel plain scroll-x">
      <div class="row between"><h3 class="display">Arrival desk · ${rcDay === '—' ? 'teams without a day' : 'Day ' + rcDay}</h3>
        ${rcDay !== '—' ? `<button class="sm" id="plan">Plan report times (pairs every ${cfg.pair_every_min} min from ${esc(cfg.start_time)})</button>` : ''}</div>
      <p class="muted mono" style="font-size:12px">Tick a team when it reaches the desk. It turns Ready after ${cfg.warmup_min} min of warm-up, then the desk sends it to the lane that is clear all the way round. Lane is fixed for the whole race.</p>
      <table style="margin-top:8px"><thead><tr><th>Q#</th><th>Team</th><th>Cat</th><th>Report</th><th>Arrived</th><th>Status</th><th></th></tr></thead>
        <tbody>${rows || '<tr><td colspan="7" class="empty">No teams here. Set a day for teams in the “No day yet” list or in Teams.</td></tr>'}</tbody></table>
      ${settings}
    </div>`;

  const store_ = store;
  $$('[data-rcday]', pane).forEach((b) => b.addEventListener('click', () => { rcDay = b.dataset.rcday; localStorage.setItem('gyrox.rc.day', rcDay); ctx.render(); }));
  $('#alerts', pane)?.addEventListener('click', enableAlerts);
  $$('[data-send]', pane).forEach((b) => b.addEventListener('click', async () => {
    const card = b.closest('[data-msg]');
    const body = $('textarea', card).value.trim();
    if (!body) return toast('Message is empty', true);
    b.disabled = true;
    await upd('outbox', { body, status: 'approved', approved_at: iso(now()), approved_by: ctx.me.id }, { id: b.dataset.send, status: 'pending' }, 'Approved. Sending to the group…');
  }));
  $$('[data-skip]', pane).forEach((b) => b.addEventListener('click', () => upd('outbox', { status: 'skipped', approved_at: iso(now()), approved_by: ctx.me.id }, { id: b.dataset.skip }, 'Skipped')));
  $$('[data-retry]', pane).forEach((b) => b.addEventListener('click', () => upd('outbox', { status: 'approved', approved_at: iso(now()), error: null }, { id: b.dataset.retry }, 'Retrying')));
  $$('[data-copy]', pane).forEach((b) => b.addEventListener('click', async () => {
    const m = store_.outbox.get(b.dataset.copy);
    try { await navigator.clipboard.writeText(m.body); toast('Copied. Paste it in the group, then tap “Mark sent”.'); } catch { toast('Copy failed', true); }
    if (confirm('Did you paste and send it in WhatsApp yourself? OK marks it sent.')) upd('outbox', { status: 'sent', sent_at: iso(now()), error: 'sent by hand' }, { id: m.id });
  }));
  $('#compose', pane)?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = e.target.body.value.trim();
    if (!body) return;
    const { error } = await sb.from('outbox').insert({ ref: `manual:${Date.now()}`, kind: 'manual', body, status: 'approved', approved_at: iso(now()), approved_by: ctx.me.id });
    if (error) return toast(errMsg(error), true);
    e.target.reset();
    toast('Approved. Sending to the group…');
    store_.loadAll();
  });
  $$('[data-rel]', pane).forEach((b) => b.addEventListener('click', () => release(store_.views().find((v) => v.team.id === b.dataset.rel), b.dataset.lane)));
  $$('[data-relforce]', pane).forEach((b) => b.addEventListener('click', async () => {
    const v = store_.views().find((x) => x.team.id === b.dataset.relforce);
    const r = await prompt2({ title: `Send ${v.team.name} now, before the safe time?`, fields: [{ name: 'lane', label: 'Lane', type: 'select', options: [['A', 'Lane A (A1)'], ['B', 'Lane B (B1)']], value: ch.lane }], submit: 'Send to start' });
    if (r) release(v, r.lane);
  }));
  $$('[data-unrel]', pane).forEach((b) => b.addEventListener('click', () => upd('teams', { called_at: null, lane: null }, { id: b.dataset.unrel }, 'Undone')));
  $$('[data-arr]', pane).forEach((b) => b.addEventListener('change', () => upd('teams', b.checked ? { arrived_at: iso(now()), no_show: false } : { arrived_at: null, ready_at: null }, { id: b.dataset.arr }, b.checked ? 'Arrived ✓' : 'Arrival cleared')));
  $$('[data-ready]', pane).forEach((b) => b.addEventListener('click', () => upd('teams', { ready_at: iso(now()) }, { id: b.dataset.ready }, 'Ready')));
  $$('[data-noshow]', pane).forEach((b) => b.addEventListener('click', () => { if (confirm('Mark this team as a no-show?')) upd('teams', { no_show: true, called_at: null, lane: null }, { id: b.dataset.noshow }, 'Marked no-show'); }));
  $$('[data-unnoshow]', pane).forEach((b) => b.addEventListener('click', () => upd('teams', { no_show: false }, { id: b.dataset.unnoshow }, 'No-show cleared')));
  $$('[data-setday]', pane).forEach((b) => b.addEventListener('click', () => upd('teams', { day: +b.dataset.d }, { id: b.dataset.setday }, `Moved to Day ${b.dataset.d}`)));
  $$('[data-edit]', pane).forEach((b) => b.addEventListener('click', () => ctx.openTeam(b.dataset.edit)));
  $('#plan', pane)?.addEventListener('click', () => planDay(views, cfg));
  $$('[data-push]', pane).forEach((b) => b.addEventListener('click', () => pushLater(views, +b.dataset.push, cfg)));
  $('#driver', pane)?.addEventListener('change', (e) => { driver = e.target.checked; localStorage.setItem('gyrox.rc.driver', driver ? '1' : '0'); });
  $('#cfgf', pane)?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    const n = {};
    for (const k of ['pair_every_min', 'first_start_after_min', 'warmup_min', 'call_before_min', 'late_after_min', 'min_gap_sec', 'walkup_sec']) n[k] = Number(f[k].value);
    const next = { ...cfg, ...n, start_time: f.start_time.value, group_name: f.group_name.value.trim(), day_dates: { 1: f.d1.value, 2: f.d2.value },
      auto_release: f.auto_release.checked, auto_msgs: f.auto_msgs.checked, msg_release: f.msg_release.checked };
    await upd('event_config', { cfg: next, updated_at: iso(now()) }, { id: 1 }, 'Settings saved');
  });
}

async function planDay(views, cfg) {
  const list = views.filter((v) => !v.raceStart && !v.dq && !v.team.no_show)
    .sort((a, b) => (a.team.queue_no ?? 1e9) - (b.team.queue_no ?? 1e9) || a.team.name.localeCompare(b.team.name));
  if (!list.length) return toast('No teams on this day yet', true);
  const last = plannedReport(cfg, rcDay, list.length - 1);
  if (!confirm(`Set report times for ${list.length} teams by Queue #: pairs every ${cfg.pair_every_min} min from ${cfg.start_time}, last pair ${hhmm(last)}. This overwrites existing report times. Continue?`)) return;
  for (let i = 0; i < list.length; i++) {
    const { error } = await sb.from('teams').update({ report_at: iso(plannedReport(cfg, rcDay, i)) }).eq('id', list[i].team.id);
    if (error) return toast(errMsg(error), true);
  }
  toast(`Report times set · last pair ${hhmm(last)}`);
  ctx.store.loadAll();
}

async function pushLater(views, mins, cfg) {
  const t = now();
  const later = views.filter((v) => v.team.report_at && ts(v.team.report_at) > t && !v.team.arrived_at && !v.team.no_show);
  if (!later.length) return toast('No later report times to move', true);
  if (!confirm(`Move ${later.length} report times ${mins} min later and queue a group message (you still approve it)?`)) return;
  for (const v of later) await sb.from('teams').update({ report_at: iso(ts(v.team.report_at) + mins * MIN) }).eq('id', v.team.id);
  const groups = new Map();
  for (const v of later) { const k = ts(v.team.report_at) + mins * MIN; groups.set(k, [...(groups.get(k) || []), v.team.name]); }
  const lines = [...groups.entries()].sort((a, b) => a[0] - b[0]).map(([k, n]) => `${hhmm(k)} · ${n.join(', ')}`);
  await queueMsg(`drift:${rcDay}:${Date.now()}`, 'update', `GYROX Day ${rcDay} update: we are running about ${mins} min behind. New report times at the MPH desk:\n${lines.join('\n')}`, t);
  toast('Report times moved. Approve the message above.');
  ctx.store.loadAll();
}

export { fmt };

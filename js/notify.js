// ---------------------------------------------------------------------------
// ADMIN NOTIFICATIONS: live feed with priority tiers, sound, acknowledge, history,
// and the monitor that raises alerts the database cannot see by itself
// (late teams, queues, uncovered posts, overdue runs, closed posts).
//
// Tiers
//   critical  red banner at the top, alarm repeats until acknowledged
//   high      amber banner, one beep, stays until dismissed
//   normal    feed + history, no sound
//   info      history only
// ---------------------------------------------------------------------------
import { sb, now, fmtClock, $, $$, esc, toast, errMsg, beep, simOn, SEQS } from './core.js';
import { cfgOf, deskState, hhmm, todayDay, calibrate } from './sched.js';
import { allPlans, onDuty, staleDuty, closedPosts } from './alloc.js';
import { approveRound, nextDue, openMoves, lastRound, proposal, rotOn } from './rotation.js';

const MIN = 60000;
export const TIERS = { critical: 'Critical', high: 'High', normal: 'Normal', info: 'Info' };
const RANK = { critical: 0, high: 1, normal: 2, info: 3 };
let ctx = null;
let soundOn = localStorage.getItem('gyrox.alerts.sound') === '1';
const seen = new Set();
let firstLoad = true;
let lastAlarm = 0;
let feedTier = 'normal';
let feedSearch = '';

const ts = (x) => (x ? new Date(x).getTime() : 0);
const driver = () => localStorage.getItem('gyrox.rc.driver') !== '0';

export function events(store) {
  return [...(store.events?.values() || [])].sort((a, b) => ts(b.at) - ts(a.at));
}
const openOf = (store, tier) => events(store).filter((e) => e.tier === tier && !e.ack_at);

export function startNotify(c) {
  ctx = c;
  setInterval(soundTick, 1000);
  setInterval(() => monitor().catch((e) => console.warn('monitor', e)), 10000);
}

// New events beep (critical keeps ringing until acknowledged).
function soundTick() {
  const store = ctx?.store;
  if (!store?.events) return;
  const all = events(store);
  const fresh = all.filter((e) => !seen.has(e.id));
  fresh.forEach((e) => seen.add(e.id));
  if (firstLoad) { firstLoad = false; return; }
  const crit = openOf(store, 'critical');
  const newHigh = fresh.filter((e) => e.tier === 'high' && !e.ack_at);
  const newCrit = fresh.filter((e) => e.tier === 'critical' && !e.ack_at);
  if (soundOn && (newCrit.length || (crit.length && Date.now() - lastAlarm > 8000))) { beep('critical'); lastAlarm = Date.now(); }
  else if (soundOn && newHigh.length) beep('high');
  if ((newCrit.length || newHigh.length) && 'Notification' in window && Notification.permission === 'granted') {
    const e = newCrit[0] || newHigh[0];
    try { new Notification(`GYROX ${TIERS[e.tier]}: ${e.title}`, { body: e.body || '', tag: 'gyrox-' + e.id }); } catch { /* ignore */ }
  }
  const base = document.title.replace(/^\(\d+!?\) /, '');
  const n = crit.length + openOf(store, 'high').length;
  document.title = n ? `(${n}${crit.length ? '!' : ''}) ${base}` : base;
}

async function ack(id, resolution = null) {
  const { error } = await sb.from('events').update({ ack_at: new Date(now()).toISOString(), ack_by: ctx.me.id, resolution }).eq('id', id);
  if (error) toast(errMsg(error), true);
  await ctx.store.loadAll().catch(() => {});
}
async function emit(row) {
  const { error } = await sb.from('events').upsert({ actor_name: ctx.me.full_name || ctx.me.username, ...row }, { onConflict: 'ref', ignoreDuplicates: true });
  if (error) console.warn('emit', error.message);
}

// ---------------------------------------------------------------------------
// Alert bar (top of every admin tab)
// ---------------------------------------------------------------------------
function actions(e) {
  const b = [];
  if (e.kind === 'lane_req' && e.data?.team_id) b.push(`<button class="sm primary" data-ev-lane="${e.id}">Approve lane ${esc(e.data.to_lane)}</button>`, `<button class="sm ghost" data-ev-ack="${e.id}" data-res="declined">Decline</button>`);
  if ((e.kind === 'late' || e.kind === 'replan') && e.team_id) b.push(`<button class="sm" data-ev-back="${e.id}">Move to end of day</button>`, `<button class="sm ghost" data-ev-noshow="${e.id}">No-show</button>`, `<button class="sm ghost" data-ev-ack="${e.id}" data-res="keep waiting">Keep waiting</button>`);
  if (e.kind === 'rotation_due') b.push('<button class="sm primary" data-ev-rot="1">Approve rotation</button>');
  if (e.kind === 'issue' && e.post && /^[AB]\d$/.test(e.post)) b.push(`<button class="sm danger" data-ev-close="${e.id}">Close ${esc(e.post)}</button>`);
  if (e.team_id) b.push(`<button class="sm ghost" data-ev-team="${e.team_id}">Team…</button>`);
  if (!b.some((x) => x.includes('data-ev-ack'))) b.push(`<button class="sm ghost" data-ev-ack="${e.id}">${e.tier === 'critical' ? 'Acknowledge' : 'Dismiss'}</button>`);
  return b.join('');
}

export function alertBarHtml(store) {
  if (!store.events) return '';
  const crit = openOf(store, 'critical');
  const high = openOf(store, 'high');
  const row = (e) => `<div class="${e.tier === 'critical' ? 'al-crit' : 'al-high'}"><div class="row between">
      <div><span class="tier ${e.tier}">${TIERS[e.tier]}</span> <b>${esc(e.title)}</b> ${e.body ? `<span class="mono" style="font-size:13px">· ${esc(e.body)}</span>` : ''}
        <span class="mono muted" style="font-size:11px"> ${fmtClock(e.at)}${e.actor_name ? ' · ' + esc(e.actor_name) : ''}</span></div>
      <div class="row">${actions(e)}</div></div></div>`;
  return `<div id="alertbar" style="margin-bottom:10px">
    <div class="row between" style="margin-bottom:6px">
      <div class="row mono" style="font-size:12px">
        <span class="tier critical">${crit.length} critical</span><span class="tier high">${high.length} high</span>
        <span class="tier normal">${events(store).filter((e) => e.tier === 'normal' && ts(e.at) > now() - 10 * MIN).length} normal · 10 min</span>
      </div>
      <div class="row">${soundOn ? '<button class="sm ghost" id="snd-off">Sound on · mute</button>' : '<button class="sm primary" id="snd-on">Turn on alert sound</button>'}</div>
    </div>
    ${crit.map(row).join('')}
    ${high.slice(0, 4).map(row).join('')}
    ${high.length > 4 ? `<div class="mono amber" style="font-size:12px">+${high.length - 4} more high alerts in the Alerts tab</div>` : ''}
  </div>`;
}

export function bindAlertBar(el) {
  $('#snd-on', el)?.addEventListener('click', async () => {
    soundOn = true; localStorage.setItem('gyrox.alerts.sound', '1'); beep('high');
    if ('Notification' in window && Notification.permission === 'default') await Notification.requestPermission();
    ctx.render();
  });
  $('#snd-off', el)?.addEventListener('click', () => { soundOn = false; localStorage.setItem('gyrox.alerts.sound', '0'); ctx.render(); });
  bindActions(el);
}

function bindActions(el) {
  const store = ctx.store;
  const ev = (id) => store.events.get(id);
  $$('[data-ev-ack]', el).forEach((b) => b.addEventListener('click', () => ack(b.dataset.evAck, b.dataset.res || null)));
  $$('[data-ev-team]', el).forEach((b) => b.addEventListener('click', () => ctx.openTeam(b.dataset.evTeam)));
  $$('[data-ev-rot]', el).forEach((b) => b.addEventListener('click', () => approveRound(store, ctx.me)));
  $$('[data-ev-lane]', el).forEach((b) => b.addEventListener('click', async () => {
    const e = ev(b.dataset.evLane);
    const tm = store.teams.get(e.data.team_id);
    if (!tm || !confirm(`Switch ${tm.name} to lane ${e.data.to_lane}? It then races ${e.data.to_lane}-stations from here on.`)) return;
    const { error } = await sb.from('teams').update({ lane: e.data.to_lane }).eq('id', tm.id);
    if (error) return toast(errMsg(error), true);
    await ack(e.id, `approved: lane ${e.data.to_lane}`);
    toast(`${tm.name} now in lane ${e.data.to_lane}. Volunteers see it at once.`);
  }));
  $$('[data-ev-back]', el).forEach((b) => b.addEventListener('click', async () => {
    const e = ev(b.dataset.evBack);
    const tm = store.teams.get(e.team_id);
    if (!tm) return;
    const cfg = cfgOf(store);
    const sameDay = [...store.teams.values()].filter((x) => String(x.day) === String(tm.day) && x.report_at);
    const last = Math.max(now(), ...sameDay.map((x) => ts(x.report_at)));
    const at = last + cfg.pair_every_min * MIN;
    if (!confirm(`Move ${tm.name} to the end of Day ${tm.day ?? '?'}: new report time ${hhmm(at)}. Other teams keep their times. Continue?`)) return;
    const maxQ = Math.max(0, ...sameDay.map((x) => x.queue_no || 0));
    const { error } = await sb.from('teams').update({ report_at: new Date(at).toISOString(), queue_no: maxQ + 1 }).eq('id', tm.id);
    if (error) return toast(errMsg(error), true);
    await ack(e.id, `moved to ${hhmm(at)}`);
    await emit({ tier: 'normal', kind: 'replan_ok', team_id: tm.id, post: 'DESK', title: `Re-plan confirmed: ${tm.name} moved to ${hhmm(at)}`, body: 'Desk and volunteers updated; WhatsApp message waiting for your Send' });
    await sb.from('outbox').upsert({ ref: `moved:${tm.id}:${at}`, kind: 'update', body: `GYROX: ${tm.name}, your new report time at the MPH desk is ${hhmm(at)}. See you then!`, due_at: new Date(now()).toISOString() }, { onConflict: 'ref', ignoreDuplicates: true });
    toast(`${tm.name} moved to ${hhmm(at)}. Approve the WhatsApp message in Race control.`);
  }));
  $$('[data-ev-noshow]', el).forEach((b) => b.addEventListener('click', async () => {
    const e = ev(b.dataset.evNoshow);
    const tm = store.teams.get(e.team_id);
    if (!tm || !confirm(`Mark ${tm.name} as no-show?`)) return;
    const { error } = await sb.rpc('desk_set', { p_team: tm.id, p_action: 'noshow' });
    if (error) return toast(errMsg(error), true);
    await ack(e.id, 'no-show');
  }));
  $$('[data-ev-close]', el).forEach((b) => b.addEventListener('click', async () => {
    const e = ev(b.dataset.evClose);
    await setClosed(e.post, true);
    await ack(e.id, `closed ${e.post}`);
  }));
}

export async function setClosed(post, closed) {
  const store = ctx.store;
  const row = store.event_config.get(1);
  const cfg = { ...(row?.cfg || {}) };
  const set = new Set(cfg.closed || []);
  if (closed) set.add(post); else set.delete(post);
  cfg.closed = [...set].sort();
  const { error } = await sb.from('event_config').update({ cfg, updated_at: new Date(now()).toISOString() }).eq('id', 1);
  if (error) return toast(errMsg(error), true);
  await emit({ tier: closed ? 'critical' : 'normal', kind: closed ? 'post_closed' : 'post_open', post, title: closed ? `${post} closed` : `${post} reopened`, body: closed ? `Teams due at ${post} need a lane switch or must wait` : '' });
  await store.loadAll().catch(() => {});
  toast(closed ? `${post} closed` : `${post} open again`);
}

// ---------------------------------------------------------------------------
// Alerts tab: full history with filters
// ---------------------------------------------------------------------------
export function renderAlerts(pane) {
  const store = ctx.store;
  const all = events(store);
  const q = feedSearch.trim().toLowerCase();
  const list = all.filter((e) => RANK[e.tier] <= RANK[feedTier] && (!q || `${e.title} ${e.body} ${e.post || ''}`.toLowerCase().includes(q)));
  pane.innerHTML = `
    <div class="row between" style="margin-bottom:10px">
      <div class="seg-ctl">${[['critical', 'Critical'], ['high', '+ High'], ['normal', '+ Normal'], ['info', 'Everything']].map(([k, l]) => `<button data-ft="${k}" class="${feedTier === k ? 'active' : ''}">${l}</button>`).join('')}</div>
      <div class="row"><input id="fsearch" placeholder="Search team, post…" value="${esc(feedSearch)}" style="max-width:220px" data-keep>
        <button class="sm ghost" id="ackall">Dismiss all normal + info</button></div>
    </div>
    <div class="panel plain">
      <p class="muted mono" style="font-size:12px;margin-top:0">Live, newest first. ${all.length} notifications${simOn(store) ? ' (simulation ones are wiped by Reset simulation)' : ''}.
        Critical: red banner + repeating alarm until acknowledged. High: amber banner + beep. Normal: here and in the counter. Info: here only.</p>
      ${list.slice(0, 400).map((e) => `<div class="feed-row ${e.ack_at ? 'acked' : ''}">
        <span class="tm">${fmtClock(e.at)}</span><span class="tier ${e.tier}">${TIERS[e.tier]}</span>
        <span class="grow"><b>${esc(e.title)}</b>${e.body ? ` <span class="muted">· ${esc(e.body)}</span>` : ''}
          ${e.ack_at ? `<span class="mono muted" style="font-size:11px"> ✓ ${fmtClock(e.ack_at)}${e.resolution ? ' · ' + esc(e.resolution) : ''}</span>` : ''}</span>
        <span class="row">${e.ack_at ? (e.team_id ? `<button class="sm ghost" data-ev-team="${e.team_id}">Team…</button>` : '') : actions(e)}</span></div>`).join('') || '<div class="empty">No notifications yet.</div>'}
    </div>`;
  $$('[data-ft]', pane).forEach((b) => b.addEventListener('click', () => { feedTier = b.dataset.ft; ctx.render(); }));
  $('#fsearch', pane).addEventListener('input', (e) => { feedSearch = e.target.value; clearTimeout(renderAlerts.t); renderAlerts.t = setTimeout(() => { ctx.render(); const f = $('#fsearch'); f?.focus(); f?.setSelectionRange(99, 99); }, 300); });
  $('#ackall', pane).addEventListener('click', async () => {
    const ids = all.filter((e) => !e.ack_at && (e.tier === 'normal' || e.tier === 'info')).map((e) => e.id);
    if (!ids.length) return;
    const { error } = await sb.from('events').update({ ack_at: new Date(now()).toISOString(), ack_by: ctx.me.id }).in('id', ids);
    if (error) toast(errMsg(error), true);
    store.loadAll();
  });
  bindActions(pane);
}

// ---------------------------------------------------------------------------
// Monitor (runs on the desk PC screen that drives race control).
// ---------------------------------------------------------------------------
async function monitor() {
  const store = ctx?.store;
  if (!store?.connected || !driver() || !store.events) return;
  const cfg = cfgOf(store);
  const t = now();
  const views = store.views(t);
  const d = todayDay(cfg, t);
  const seg = calibrate(views);
  const raceOn = views.some((v) => v.raceStart && t - v.raceStart < 12 * 3600000);

  // 1. Teams not arrived after their report time (+ late window), and badly late ones (re-plan).
  if (d) {
    for (const v of views) {
      if (String(v.team.day) !== String(d) || !v.team.report_at) continue;
      if (deskState(v, t, cfg) !== 'late') continue;
      const lateMin = Math.round((t - ts(v.team.report_at)) / MIN);
      if (lateMin >= 10) {
        await emit({ tier: 'high', kind: 'replan', team_id: v.team.id, post: 'DESK', ref: `replan:${v.team.id}:${v.team.report_at}`,
          title: `${v.team.name} is ${lateMin} min late`, body: `Due ${hhmm(ts(v.team.report_at))}. Next ready team goes first; move it to the end of the day, mark no-show or keep waiting` });
      } else {
        await emit({ tier: 'high', kind: 'late', team_id: v.team.id, post: 'DESK', ref: `late:${v.team.id}:${v.team.report_at}`,
          title: `${v.team.name} not arrived`, body: `Due ${hhmm(ts(v.team.report_at))} · call the team` });
      }
    }
  }

  // 2. Posts: uncovered, closed, queues.
  const plans = allPlans(store, views, t);
  const closed = closedPosts(store);
  const anyDuty = [...(store.station_presence?.values() || [])].some((r) => !r.signed_out_at);
  for (const [post, pl] of Object.entries(plans)) {
    const conf = pl.expected.filter((x) => x.confirmed);
    if (closed.has(post) && pl.next) {
      await emit({ tier: 'critical', kind: 'closed_due', team_id: pl.next.v.team.id, post, ref: `closeddue:${post}:${pl.next.v.team.id}`,
        title: `${pl.next.v.team.name} is due at closed post ${post}`, body: 'Approve a lane switch (Team… > Lane) or reopen the post' });
    }
    if (raceOn && anyDuty && (conf.length || pl.here.length) && !onDuty(store, post, t).length) {
      const who = (pl.here[0] || conf[0].v).team;
      await emit({ tier: 'critical', kind: 'nocover', team_id: who.id, post, ref: `nocover:${post}:${who.id}`,
        title: `${post} has no volunteer`, body: `${who.name} is ${pl.here.length ? 'on' : 'due at'} ${post}` });
    }
    if (post[0] !== 'R') {
      const waiting = pl.expected.filter((x) => x.state === 'arriving');
      const stuck = waiting.filter((x) => pl.here.length && t - (x.v.segs.at(-1)?.ended_at ? ts(x.v.segs.at(-1).ended_at) : t) > 90000);
      if (waiting.length >= 2 || stuck.length) {
        await emit({ tier: 'high', kind: 'queue', post, ref: `queue:${post}:${Math.floor(t / (5 * MIN))}`,
          title: `Queue building at ${post}`, body: `${waiting.map((x) => x.v.team.name).join(', ')} waiting${pl.here.length ? ` · ${post} busy with ${pl.here[0].team.name}` : ''}` });
      }
    }
  }

  // 3. Runs far beyond the slow estimate (team lost or hurt?).
  for (const v of views) {
    if (!v.current || v.dq) continue;
    const slow = seg[v.current.seq - 1][2] * MIN;
    if (v.segTimes[v.current.seq].ms > slow * 1.3 && !v.openPause) {
      await emit({ tier: 'critical', kind: 'overdue', team_id: v.team.id, post: v.current.post, ref: `overdue:${v.current.id}`,
        title: `${v.team.name} overdue on ${v.current.post}`, body: `${SEQS[v.current.seq - 1].name} taking much longer than expected · check on the team` });
    }
  }

  // 4. Rotation due (admin approves the round in one tap).
  const due = nextDue(store);
  if (rotOn(store) && due && t >= due && !openMoves(store).length) {
    const pairs = proposal(store, t);
    if (pairs.length) {
      await emit({ tier: 'high', kind: 'rotation_due', ref: `rotdue:${lastRound(store) + 1}`, title: `Volunteer rotation due (round ${lastRound(store) + 1})`,
        body: pairs.map((p) => `${p.run.name} ${p.run.post} ⇄ ${p.station.name} ${p.station.post}`).join(' · ') });
    }
  }

  // 5. Volunteers whose phone stopped reporting (screen off or no signal).
  for (const p of Object.keys(plans)) {
    for (const r of staleDuty(store, p, t)) {
      await emit({ tier: 'high', kind: 'vol_stale', post: p, ref: `stale:${r.id}:${Math.floor(ts(r.last_seen) / MIN)}`,
        title: `${r.name} at ${p} not responding`, body: 'Phone off, screen locked or no signal for 2 min' });
    }
  }
}

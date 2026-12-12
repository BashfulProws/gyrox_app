// ---------------------------------------------------------------------------
// AUTO-PLAY (simulation only): moves the real teams through the course by itself
// so a practice run looks like the real night. It only acts at posts where no
// volunteer is signed in, so volunteers practise their own posts and the robot
// fills the gaps. Runs at real speed (the database clock times everything).
// Scripted disruptions: one team arrives 12 min late, one unexpected pause
// (60 s, "Equipment issue"), one +10 s penalty.
// ---------------------------------------------------------------------------
import { sb, now, simOn, toast, errMsg, SEQS } from './core.js';
import { cfgOf, deskState, todayDay, calibrate, chooseLane, simSpeed } from './sched.js';
import { allPlans, onDuty } from './alloc.js';

const MIN = 60000;
let timer = null;
let status = 'idle';
let ctx = null;
const pace = new Map();     // team id -> speed factor
const seenAt = new Map();   // key -> first time a condition was seen
let lateTeam = null, pausedTeam = null, penTeam = null;
let busy = false;

export const autoplayState = () => ({ on: !!timer, status });

export function toggleAutoplay(c) {
  ctx = c;
  if (timer) { clearInterval(timer); timer = null; status = 'idle'; toast('Auto-play stopped'); ctx.render(); return; }
  if (!simOn(ctx.store)) return toast('Turn simulation on first', true);
  timer = setInterval(() => step().catch((e) => { status = errMsg(e); }), 4000);
  status = 'starting';
  toast('Auto-play on: teams move by themselves where no volunteer is signed in');
  ctx.render();
}

const factor = (id) => { if (!pace.has(id)) pace.set(id, 0.75 + Math.random() * 0.55); return pace.get(id); };
const since = (key, t) => { if (!seenAt.has(key)) seenAt.set(key, t); return t - seenAt.get(key); };
async function rpc(name, args) { const { error } = await sb.rpc(name, args); if (error) throw error; }

async function step() {
  const store = ctx?.store;
  if (busy || !store?.connected) return;
  if (!simOn(store)) { clearInterval(timer); timer = null; status = 'idle'; return; }
  busy = true;
  try {
    const cfg = cfgOf(store);
    const t = now();
    const d = todayDay(cfg, t);
    const views = store.views(t);
    const seg = calibrate(views);
    const free = (post) => !onDuty(store, post, t).length;
    let acted = 0;

    // Desk: arrivals at report time (one team arrives 12 min late), ready after warm-up.
    const dayViews = views.filter((v) => d && String(v.team.day) === String(d) && v.team.report_at && !v.dq && !v.team.no_show);
    if (!lateTeam && dayViews.length > 3) lateTeam = dayViews.sort((a, b) => new Date(a.team.report_at) - new Date(b.team.report_at))[3].team.id;
    if (free('DESK')) {
      for (const v of dayViews) {
        const due = new Date(v.team.report_at).getTime() + (v.team.id === lateTeam ? (12 * MIN) / simSpeed() : (-Math.random() * 3 * MIN) / simSpeed());
        if (!v.team.arrived_at && !v.raceStart && t >= due) { await rpc('desk_set', { p_team: v.team.id, p_action: 'arrive' }); acted++; }
      }
    }
    // Release the next ready team when a lane is safe (what auto-release does on the night).
    const ready = dayViews.filter((v) => deskState(v, t, cfg) === 'ready').sort((a, b) => new Date(a.team.report_at) - new Date(b.team.report_at));
    if (ready.length && !cfg.auto_release) {
      const ch = chooseLane(views, t, cfg, seg);
      if (ch.ok) {
        const { error } = await sb.from('teams').update({ called_at: new Date(t).toISOString(), lane: ch.lane }).eq('id', ready[0].team.id).is('called_at', null);
        if (error) throw error;
        acted++;
      }
    }

    // Course: start teams that have arrived at an unstaffed, free post; stop them after a realistic time.
    const plans = allPlans(store, views, t);
    for (const [post, pl] of Object.entries(plans)) {
      if (!free(post)) continue;
      for (const v of pl.here) {
        if (v.openPause) continue;
        const typ = seg[v.current.seq - 1][0] * MIN * factor(v.team.id);
        if (v.segTimes[v.current.seq].ms >= typ) { await rpc('end_segment', { p_code: v.team.code, p_post: post }); acted++; }
      }
      const arriving = pl.expected.filter((x) => x.state === 'arriving' && !x.paused);
      const first = arriving[0];
      if (first && (post[0] === 'R' || !pl.here.length)) {
        const wait = (SEQS[pl.seq - 1].run ? 15000 : pl.seq === 1 ? 60000 : 30000) / simSpeed(); // walk to the post
        if (since(`go:${first.v.team.id}:${pl.seq}`, t) >= wait) {
          await rpc('start_segment', { p_code: first.v.team.code, p_post: post }); acted++;
        }
      }
    }

    // Scripted disruptions.
    const onS2 = views.find((v) => v.current?.seq === 3 && !v.openPause && free(v.current.post));
    if (!pausedTeam && onS2) { pausedTeam = onS2.team.id; await rpc('pause_team', { p_code: onS2.team.code, p_post: onS2.current.post, p_reason: 'Equipment issue (auto-play)' }); acted++; }
    const pv = pausedTeam && views.find((v) => v.team.id === pausedTeam && v.openPause && free(v.openPause.post || ''));
    if (pv && t - new Date(pv.openPause.paused_at).getTime() > 60000 / simSpeed()) { await rpc('resume_team', { p_code: pv.team.code }); acted++; }
    const onS3 = views.find((v) => v.current?.seq === 5 && free(v.current.post));
    if (!penTeam && onS3) { penTeam = onS3.team.id; await rpc('add_penalty', { p_code: onS3.team.code, p_seconds: 10, /* = PENALTY_SEC */ p_reason: 'Incomplete laps or reps (auto-play)', p_post: onS3.current.post }); acted++; }

    status = `${views.filter((v) => v.raceStart && v.status !== 'finished').length} on course`;
    if (acted) await store.loadAll().catch(() => {});
  } finally { busy = false; }
}

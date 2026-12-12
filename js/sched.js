// ---------------------------------------------------------------------------
// GYROX scheduling engine: predicts when each team will reach each station and
// decides when the desk can safely release the next team into a lane.
// Port of the Monte Carlo policy that tested best (dynamic admission, fixed lanes):
// 0 station waits in simulation, about 8 min between starts.
// All times in ms. A team keeps one lane (A or B) for the whole race.
// ---------------------------------------------------------------------------
import { now } from './core.js';

const MIN = 60000;
// seq 1..8 = S1 R1 S2 R2 S3 R3 S4 R4 : [typical, best, slow] minutes (provisional, re-learned live)
export const SEG0 = [[4.5, 3.0, 7.5], [5.0, 3.8, 8.0], [4.0, 2.5, 6.5], [5.3, 4.0, 8.5], [3.5, 2.3, 6.0], [5.6, 4.1, 9.0], [1.0, 0.5, 2.0], [5.8, 4.2, 9.5]];
const WALK = [0.5, 0.3, 1.0];            // MPH door -> next station start (typ, lo, hi)
const RESET = [0.5, 0.5, 0.5, 0.3];      // changeover after a team leaves a station
const SIG_F = 0.18, SIG_N = 0.10;        // team-to-team spread, segment noise (log scale)
const isStation = (seq) => seq % 2 === 1;
// Practice speed (simulation only): cfg.sim_speed = 6 makes every expected time 6x shorter,
// so a short practice run predicts, releases and alerts at the pace volunteers actually tap.
let speed = 1;
export const simSpeed = () => speed;

export const DEFAULT_CFG = {
  day_dates: { 1: '2026-12-14', 2: '2026-12-15' }, start_time: '18:00', first_start_after_min: 30,
  pair_every_min: 16, warmup_min: 15, call_before_min: 45, late_after_min: 5, min_gap_sec: 90,
  walkup_sec: 120, z: 1.645, auto_release: true, auto_msgs: true, msg_release: false, group_name: 'Gyrox 2026',
};
export function cfgOf(store) {
  const cfg = { ...DEFAULT_CFG, ...(store.event_config?.get(1)?.cfg || {}) };
  // Simulation: the chosen day runs TODAY (sim_date) from sim_start, so the real 47 teams
  // can be practised on any date. Nothing about the real dates is changed.
  if (cfg.sandbox && cfg.sim_day && cfg.sim_date) {
    cfg.real_day_dates = cfg.day_dates;
    cfg.day_dates = { ...cfg.day_dates, [cfg.sim_day]: cfg.sim_date };
    for (const k of Object.keys(cfg.day_dates)) if (k !== String(cfg.sim_day) && cfg.day_dates[k] === cfg.sim_date) cfg.day_dates[k] = null;
    if (cfg.sim_start) cfg.start_time = cfg.sim_start;
  }
  speed = cfg.sandbox && Number(cfg.sim_speed) > 1 ? Number(cfg.sim_speed) : 1;
  if (speed > 1) {
    // Only the in-memory copy changes; the saved settings stay real.
    for (const k of ['walkup_sec', 'min_gap_sec']) cfg[k] = Math.round(cfg[k] / speed);
    for (const k of ['pair_every_min', 'first_start_after_min', 'warmup_min', 'call_before_min', 'late_after_min']) cfg[k] = Math.round((cfg[k] / speed) * 10) / 10;
  }
  return cfg;
}

// Segment times learned from today's finished segments (blended with the estimates).
export function calibrate(views) {
  const k0 = 1 / speed;
  return SEG0.map(([typ0, best0, slow0], i) => {
    const typ = typ0 * k0, best = best0 * k0, slow = slow0 * k0;
    const xs = views.filter((v) => !v.dq && v.segTimes[i + 1] && !v.segTimes[i + 1].live).map((v) => v.segTimes[i + 1].ms / MIN).sort((a, b) => a - b);
    if (!xs.length) return [typ, best, slow];
    const med = xs[Math.floor(xs.length / 2)];
    const k = xs.length;
    const t = Math.min(Math.max((k * med + 3 * typ) / (k + 3), best * 0.8), slow * 1.2);
    return [t, best * t / typ, slow * t / typ];
  });
}

export function laneOf(v) {
  if (v.team.lane) return v.team.lane;
  const s = v.segs.find((x) => isStation(x.seq));
  return s ? s.post[0] : null;
}

// Window per station n (1..4): [earliest arrival, latest departure incl. reset], for stations still ahead.
// opts.start = [lo, hi] for a team that has not started yet (released or a candidate).
export function windows(v, t, z, seg = SEG0, opts = {}) {
  const done = v ? v.segs.filter((x) => x.ended_at).map((x) => [x.seq, v.segTimes[x.seq].ms / MIN]) : [];
  const obs = { s: [], r: [] };
  for (const [seq, d] of done) (isStation(seq) ? obs.s : obs.r).push(Math.log(d / seg[seq - 1][0]));
  const band = (o) => {
    const n = o.length;
    const pv = (SIG_F ** 2 * SIG_N ** 2) / (SIG_N ** 2 + n * SIG_F ** 2);
    const mean = (SIG_F ** 2 * o.reduce((a, b) => a + b, 0)) / (SIG_N ** 2 + n * SIG_F ** 2);
    const s = Math.sqrt(pv + SIG_N ** 2);
    return [Math.exp(mean - z * s), Math.exp(mean + z * s)];
  };
  const bs = band(obs.s), br = band(obs.r);
  const T = t / MIN;
  const k = done.length; // index of the next/current segment (0-based)
  let segStart = null;   // effective start (minutes) of the current segment
  let walking = false;
  if (opts.start) segStart = null;
  else if (v.current) segStart = T - v.segTimes[v.current.seq].ms / MIN;
  else if (k > 0 && k < 8) {
    if (isStation(k + 1)) walking = true;
    else segStart = T - (v.transitions[k]?.ms || 0) / MIN; // runs start as the runner leaves the station
  }
  let loT = T, hiT = T;
  const win = {};
  for (let i = k; i < 8; i++) {
    const [typ, best, slow] = seg[i];
    const b = isStation(i + 1) ? bs : br;
    const dlo = Math.max(typ * b[0], best * 0.9), dhi = Math.min(typ * b[1], slow * 1.1);
    if (isStation(i + 1)) {
      let aLo, aHi;
      if (i === k && opts.start) { aLo = opts.start[0] / MIN; aHi = opts.start[1] / MIN; loT = aLo + dlo; hiT = aHi + dhi; }
      else if (i === k && segStart != null) { aLo = aHi = segStart; loT = Math.max(aLo + dlo, T + 0.05); hiT = Math.max(aHi + dhi, T + 0.3); }
      else {
        if (i === k && walking) { aLo = T; aHi = T + WALK[2] / speed; } else { aLo = loT + WALK[1] / speed; aHi = hiT + WALK[2] / speed; }
        loT = aLo + dlo; hiT = aHi + dhi;
      }
      win[(i >> 1) + 1] = [aLo * MIN, (hiT + RESET[i >> 1] / speed) * MIN];
    } else if (i === k && segStart != null) { loT = Math.max(segStart + dlo, T); hiT = Math.max(segStart + dhi, T + 0.3); }
    else { loT += dlo; hiT += dhi; }
  }
  win.finish = [loT * MIN, hiT * MIN];
  return win;
}

// Where every team on the day stands at the MPH desk.
export function deskState(v, t, cfg) {
  const tm = v.team;
  if (v.dq) return 'dq';
  if (tm.no_show) return 'noshow';
  if (v.status === 'finished') return 'finished';
  if (v.raceStart) return 'racing';
  if (tm.called_at) return 'released';
  if (tm.arrived_at) {
    if (tm.ready_at || t - new Date(tm.arrived_at) >= cfg.warmup_min * MIN) return 'ready';
    return 'warming';
  }
  if (tm.report_at && t > new Date(tm.report_at).getTime() + cfg.late_after_min * MIN) return 'late';
  return 'expected';
}

const overlaps = (a, b) => a[0] < b[1] && b[0] < a[1];

// Can a new team start in `lane` at time `startAt`? Checks every station against the
// same-lane teams already out there (and teams released to that lane but not started).
function clashAt(lane, startAt, others, z, seg) {
  const mine = windows(null, startAt, z, seg, { start: [startAt, startAt + 0.5 * MIN] });
  for (const o of others) {
    for (let n = 1; n <= 4; n++) {
      if (o.win[n] && mine[n] && overlaps(mine[n], o.win[n])) return { n, team: o.v.team, until: o.win[n][1] };
    }
  }
  return null;
}

export function laneOthers(views, lane, t, cfg, seg) {
  const out = [];
  for (const v of views) {
    if (v.dq || v.status === 'finished' || v.team.no_show) continue;
    if (v.raceStart) {
      if (laneOf(v) === lane) out.push({ v, win: windows(v, t, cfg.z, seg) });
    } else if (v.team.called_at && v.team.lane === lane) {
      const s = Math.max(t, new Date(v.team.called_at).getTime() + cfg.walkup_sec * 1000);
      out.push({ v, pending: true, win: windows(null, s, cfg.z, seg, { start: [s, s + 3 * MIN] }) });
    }
  }
  return out;
}

// Returns { ok, reason, eta } for releasing the next team into `lane` now.
export function canRelease(views, lane, t = now(), cfg, seg = SEG0) {
  const others = laneOthers(views, lane, t, cfg, seg);
  const lastRel = Math.max(0, ...views.filter((v) => v.team.called_at || v.raceStart).map((v) => Math.max(v.team.called_at ? new Date(v.team.called_at).getTime() : 0, v.raceStart || 0)));
  const gapOk = (x) => x - lastRel >= cfg.min_gap_sec * 1000;
  const walk = cfg.walkup_sec * 1000;
  const onS1 = views.find((v) => v.current?.post === lane + '1');
  const pend = others.find((o) => o.pending);
  // Search forward for the earliest safe release (15 s steps, up to 40 min).
  let eta = null, why = null;
  for (let d = 0; d <= 40 * MIN; d += 15000) {
    const x = t + d;
    const c = clashAt(lane, x + walk, others, cfg.z, seg);
    if (!c && gapOk(x) && !(d === 0 && (onS1 || pend))) { eta = x; break; }
    if (d === 0) why = c ? { kind: 'clash', ...c } : onS1 ? { kind: 'busy', team: onS1.team } : pend ? { kind: 'pending', team: pend.v.team } : { kind: 'gap' };
  }
  if (eta === t) return { ok: true, eta, lane };
  let reason = 'Waiting';
  if (why?.kind === 'clash') reason = `${why.team.name} would still be on ${lane}${why.n} when this team got there`;
  else if (why?.kind === 'busy') reason = `${lane}1 is busy with ${why.team.name}`;
  else if (why?.kind === 'pending') reason = `${why.team.name} is released to ${lane}1 and has not started yet`;
  else if (why?.kind === 'gap') reason = `Keeping ${Math.round(cfg.min_gap_sec / 60 * 10) / 10} min between starts`;
  return { ok: false, eta, lane, reason };
}

// Smarter lane choice: of the lanes that are safe now, use the one idle longest.
// If neither is safe, report the one that frees first.
export function chooseLane(views, t = now(), cfg, seg = SEG0) {
  const res = ['A', 'B'].map((L) => {
    const r = canRelease(views, L, t, cfg, seg);
    const last = Math.max(0, ...views.filter((v) => (v.team.lane || laneOf(v)) === L).map((v) => (v.team.called_at ? new Date(v.team.called_at).getTime() : 0)));
    return { ...r, last };
  });
  const ok = res.filter((r) => r.ok).sort((a, b) => a.last - b.last);
  if (ok.length) return ok[0];
  return res.sort((a, b) => (a.eta ?? Infinity) - (b.eta ?? Infinity))[0];
}

// Planned report time for the i-th team of a day (pairs every pair_every_min from start_time).
export function dayStart(cfg, day) {
  const d = cfg.day_dates?.[day];
  return d ? new Date(`${d}T${cfg.start_time || '18:00'}:00`).getTime() : null;
}
export const plannedReport = (cfg, day, i) => dayStart(cfg, day) + Math.floor(i / 2) * cfg.pair_every_min * MIN;
export const plannedStart = (cfg, day, i) => dayStart(cfg, day) + cfg.first_start_after_min * MIN + i * (cfg.pair_every_min / 2) * MIN;

export function todayDay(cfg, t = now()) {
  const d = new Date(t);
  const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const hit = Object.entries(cfg.day_dates || {}).find(([, v]) => v === iso);
  return hit ? hit[0] : null;
}

export const hhmm = (ms) => (ms == null ? '—' : new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }));

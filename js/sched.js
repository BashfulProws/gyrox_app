// ---------------------------------------------------------------------------
// GYROX scheduling engine: predicts when each team will reach each station and
// decides when the desk can safely release the next team into a lane.
// Port of the Monte Carlo policy that tested best (dynamic admission, fixed lanes):
// 0 station waits in the Monte Carlo model, about 8 min between starts.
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
export const DEFAULT_CFG = {
  day_dates: { 1: '2026-12-14', 2: '2026-12-15' }, start_time: '18:00', first_start_after_min: 30,
  pair_every_min: 16, warmup_min: 15, call_before_min: 45, late_after_min: 5, min_gap_sec: 90,
  walkup_sec: 120, z: 1.645, auto_release: true, auto_msgs: true, msg_release: false, group_name: 'Gyrox 2026',
};
export function cfgOf(store) {
  return { ...DEFAULT_CFG, ...(store.event_config?.get(1)?.cfg || {}) };
}

// Segment times learned from today's finished segments (blended with the estimates).
export function calibrate(views) {
  return SEG0.map(([typ, best, slow], i) => {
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
        if (i === k && walking) { aLo = T; aHi = T + WALK[2]; } else { aLo = loT + WALK[1]; aHi = hiT + WALK[2]; }
        loT = aLo + dlo; hiT = aHi + dhi;
      }
      win[(i >> 1) + 1] = [aLo * MIN, (hiT + RESET[i >> 1]) * MIN];
    } else if (i === k && segStart != null) { loT = Math.max(segStart + dlo, T); hiT = Math.max(segStart + dhi, T + 0.3); }
    else { loT += dlo; hiT += dhi; }
  }
  win.finish = [loT * MIN, hiT * MIN];
  return win;
}

// Where every team on the day stands at the MPH desk.
export function deskState(v, t, cfg) {
  const tm = v.team;
  if (v.dnf) return 'dnf';
  if (v.dq) return 'dq';
  if (tm.no_show) return 'noshow';
  if (v.status === 'finished') return 'finished';
  if (v.raceStart) return 'racing';
  if (tm.called_at) return 'released';
  if (tm.hold && tm.arrived_at) return 'held';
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

// Number of names listed in Members (separated by commas, & or 'and').
export const memberCount = (tm) => String(tm?.members || '').split(/,|\n|&|;|\band\b/i).map((x) => x.trim()).filter(Boolean).length;

// Team size: the Size field (2 or 3), else counted from the names in Members; null if unknown.
export function teamSize(tm) {
  if (tm?.size === 2 || tm?.size === 3) return tm.size;
  const n = String(tm?.members || '').split(/,|\n|&|;|\band\b/i).map((x) => x.trim()).filter(Boolean).length;
  return n === 2 || n === 3 ? n : null;
}
// Lane A is for teams of 3, lane B for teams of 2 (the other lane is used when it is free).
export const preferredLane = (size) => (size === 3 ? 'A' : size === 2 ? 'B' : null);

// Simple release rule: the next team goes into a lane only when
//  - nobody released to that lane is still waiting to start, and
//  - the team before it in that lane has finished its first station AND its first 1 km run, and
//  - the minimum gap since the last start has passed.
// Returns { ok, reason, eta, lane }. eta is an estimate when the lane is not free yet.
export function canRelease(views, lane, t = now(), cfg, seg = SEG0) {
  const walk = cfg.walkup_sec * 1000;
  const lastRel = Math.max(0, ...views.filter((v) => v.team.called_at || v.raceStart).map((v) => Math.max(v.team.called_at ? new Date(v.team.called_at).getTime() : 0, v.raceStart || 0)));
  const gapAt = lastRel + cfg.min_gap_sec * 1000;
  const inLane = views.filter((v) => !v.dq && !v.team.no_show && v.status !== 'finished' && (v.team.lane || laneOf(v)) === lane);
  const pend = inLane.find((v) => !v.raceStart && v.team.called_at);
  const early = inLane.filter((v) => v.raceStart && v.doneCount < 2);
  let eta = Math.max(t, gapAt - walk), reason = null;
  if (pend) {
    reason = `${pend.team.name} is sent to ${lane}1 and has not started yet`;
    eta = Math.max(eta, new Date(pend.team.called_at).getTime() + walk + (seg[0][0] + seg[1][0]) * MIN);
  } else if (early.length) {
    const e = early[0];
    reason = `${e.team.name} has not finished ${lane}1 and the first run yet`;
    eta = Math.max(eta, e.raceStart + (seg[0][0] + seg[1][0]) * MIN, t + 30000);
  } else if (gapAt - walk > t) {
    reason = `Keeping ${Math.round(cfg.min_gap_sec / 60 * 10) / 10} min between starts`;
  }
  if (!reason) return { ok: true, eta: t, lane };
  return { ok: false, eta, lane, reason };
}

// Smarter lane choice: of the lanes that are free now, use the one idle longest.
// If neither is free, report the one that frees first.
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

// Who goes next, and into which lane. `ready` = Ready teams in schedule order.
// Teams of 3 are called before teams of 2. Lane A suits 3s, lane B suits 2s; a free lane with
// no team of its own size waiting takes the other size. Returns { team, lane, ok, reason, eta }.
export function pickNext(ready, allViews, t, cfg, seg = SEG0) {
  if (!ready.length) return { team: null, ...chooseLane(allViews, t, cfg, seg) };
  // Order: teams you dragged into place (release_rank) first, in that order; the rest by the usual rule (3s first).
  const order = [...ready].sort((a, b) => (a.team.release_rank ?? 1e9) - (b.team.release_rank ?? 1e9) || (teamSize(b.team) === 3) - (teamSize(a.team) === 3));
  const free = ['B', 'A'].map((L) => canRelease(allViews, L, t, cfg, seg)).filter((r) => r.ok);
  const fits = (v, L) => !preferredLane(teamSize(v.team)) || preferredLane(teamSize(v.team)) === L;
  // A team dragged into a lane (lane_pin) only ever goes to that lane; each free lane takes the first team pinned to it.
  for (const r of free) { const pinned = order.find((v) => v.team.lane_pin === r.lane); if (pinned) return { team: pinned, ...r }; }
  const loose = order.filter((v) => !v.team.lane_pin);
  // A team you dragged to the top of the waiting queue goes first, into its own lane if free, else any free lane.
  const top = loose[0];
  if (top && top.team.release_rank != null && free.length) { const own = preferredLane(teamSize(top.team)); return { team: top, ...(free.find((x) => x.lane === own) || free[0]) }; }
  // Otherwise an unpinned team of the lane's own size, then spill into any free lane.
  for (const r of free) { const mine = loose.find((v) => fits(v, r.lane)); if (mine) return { team: mine, ...r }; }
  if (free.length && loose.length) return { team: loose[0], ...free[0] };
  const ch = chooseLane(allViews, t, cfg, seg);
  if (free.length) return { team: null, ...ch };   // a lane is free but only teams pinned to the busy lane are waiting
  const mine = order.find((v) => v.team.lane_pin === ch.lane) || loose.find((v) => fits(v, ch.lane)) || loose[0] || order[0];
  return { team: mine, ...ch };
}

// Close the gap after a DNF, no-show or early finish: re-pack the later report times of ONE day.
// Never moves a team earlier than the lanes can safely take it (uses the live timers of the
// teams already out there), never later than planned, never earlier than 10 min from now,
// and never touches a team that has arrived or started. Returns [{ v, from, to }].
export function tightenPlan(views, day, allViews, t, cfg, seg = SEG0) {
  const later = views.filter((v) => String(v.team.day) === String(day) && !v.dq && !v.team.no_show && v.team.report_at
    && !v.team.arrived_at && !v.raceStart && !v.team.called_at && new Date(v.team.report_at).getTime() > t)
    .sort((a, b) => new Date(a.team.report_at) - new Date(b.team.report_at) || (a.team.queue_no ?? 1e9) - (b.team.queue_no ?? 1e9));
  if (!later.length || !dayStart(cfg, day)) return [];
  const taken = views.filter((v) => String(v.team.day) === String(day) && !v.dq && !v.team.no_show && (v.team.arrived_at || v.raceStart || v.team.called_at)).length;
  const first = chooseLane(allViews, t, cfg, seg);
  const s0 = first.ok ? t : (first.eta ?? t);
  const gap = (cfg.pair_every_min / 2) * MIN;
  const out = [];
  later.forEach((v, i) => {
    const from = new Date(v.team.report_at).getTime();
    const packed = plannedReport(cfg, day, taken + i);
    const floor = Math.max(t + 10 * MIN, s0 + i * gap - (cfg.warmup_min + 2) * MIN);
    const to = Math.min(from, Math.max(packed, floor));
    if (from - to >= MIN) out.push({ v, from, to: Math.round(to / MIN) * MIN });
  });
  return out;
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

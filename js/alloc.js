// ---------------------------------------------------------------------------
// Station allocation: who is on each post, who is expected next (proposed or
// confirmed), closed posts and volunteers on duty. Shared by the volunteer
// phones and the admin control centre, so both always agree.
//
// Lanes are fixed: a team that starts on A1 does A1 > R1 > A2 > R2 > A3 > R3 > A4 > R4;
// a team that starts on B1 does B1 > BR1 > B2 > BR2 > B3 > BR3 > B4 > BR4.
// Switching lane is only ever a request the admin approves (it sets teams.lane).
//   CONFIRMED = the team has left its previous post and must come here next
//               (it stopped the previous segment, is on the run that leads here,
//               or the desk sent it to this start post).
//   PROPOSED  = the team is still one step earlier and is predicted to come here.
// ---------------------------------------------------------------------------
import { SEQS, POSTS, seqForPost, isRun, runPost, now } from './core.js';
import { laneOf, calibrate, SEG0 } from './sched.js';

const MIN = 60000;
export const closedPosts = (store) => new Set(store.event_config?.get(1)?.cfg?.closed || []);

// Post a team uses for segment seq (null if its lane is not decided yet).
export function postFor(v, seq) {
  const s = SEQS[seq - 1];
  if (!s) return null;
  const L = laneOf(v);
  if (!L) return null;
  return s.run ? runPost(L, s.n) : L + s.n;
}

// Minutes until the team can start segment `seq` (typical pace, learned live).
export function etaMs(v, seq, t, seg) {
  if (v.status === 'transition' && v.nextSeq === seq) return t;
  let at = t;
  let from = v.nextSeq;
  if (v.current) {
    const typ = seg[v.current.seq - 1][0] * MIN;
    at = t + Math.max(0, typ - v.segTimes[v.current.seq].ms);
    from = v.current.seq + 1;
  } else if (v.status === 'waiting') {
    from = 1;
  }
  for (let q = from; q < seq; q++) at += seg[q - 1][0] * MIN;
  return at;
}

// For one post: occupants, then teams expected there in order of ETA.
export function postPlan(store, post, views, t = now(), seg = null) {
  seg = seg || calibrate(views);
  const s = seqForPost(post);
  const live = views.filter((v) => !v.dq && !v.team.no_show && v.status !== 'finished');
  const here = live.filter((v) => v.current?.post === post);
  const fits = (v) => {
    const p = postFor(v, s);
    return p ? p === post : seqForPost(post) === 1; // lane not chosen yet: either start post
  };
  const exp = [];
  for (const v of live) {
    if (here.includes(v) || !fits(v)) continue;
    let state = null;
    if (v.status === 'transition' && v.nextSeq === s) state = 'arriving';             // left the previous post
    else if (v.current && v.current.seq === s - 1 && !isRun(post)) state = 'onway'; // on the run that leads here
    else if (v.current && v.current.seq === s - 1) state = 'proposed';                 // still on the station before this run
    else if (v.current && v.current.seq === s - 2 && !isRun(post)) state = 'proposed';
    else if (s === 1 && v.status === 'waiting' && v.team.called_at && v.team.lane === post[0]) state = 'arriving';
    if (!state) continue;
    exp.push({ v, state, confirmed: state !== 'proposed', eta: etaMs(v, s, t, seg), paused: !!v.openPause });
  }
  exp.sort((a, b) => (b.confirmed - a.confirmed) || a.eta - b.eta);
  return { post, seq: s, here, expected: exp, next: exp[0] || null };
}

export function allPlans(store, views, t = now()) {
  const seg = calibrate(views);
  return Object.fromEntries(POSTS.map((p) => [p, postPlan(store, p, views, t, seg)]));
}

// Volunteers signed in at a post (seen in the last 2 minutes).
export function onDuty(store, post, t = now()) {
  return [...(store.station_presence?.values() || [])]
    .filter((r) => r.post === post && !r.signed_out_at && t - new Date(r.last_seen).getTime() < 2 * MIN)
    .sort((a, b) => new Date(a.signed_in_at) - new Date(b.signed_in_at));
}
export function staleDuty(store, post, t = now()) {
  return [...(store.station_presence?.values() || [])]
    .filter((r) => r.post === post && !r.signed_out_at && t - new Date(r.last_seen).getTime() >= 2 * MIN);
}

export { SEG0 };

// ---------------------------------------------------------------------------
// VOLUNTEER ROTATION. Run volunteers (R1-R4) tire most, so every round each run
// volunteer swaps with the station volunteer who has run least so far. The admin
// approves a round in one tap; each volunteer then moves from their own phone,
// only when their post has no team on it and none confirmed on the way, so a
// rotation never touches a team's timing or escort.
// ---------------------------------------------------------------------------
import { sb, now, POSTS, $, $$, esc, toast, errMsg, fmtClock } from './core.js';
import { onDuty, postPlan } from './alloc.js';

const MIN = 60000;
const ts = (x) => (x ? new Date(x).getTime() : 0);
export const ROT_DEFAULT_MIN = 75;

export const rotEvery = (store) => Number(store.event_config?.get(1)?.cfg?.rot_every_min) || ROT_DEFAULT_MIN;
export const rotOn = (store) => store.event_config?.get(1)?.cfg?.rot_on !== false;
const rows = (store) => [...(store.rotations?.values() || [])];
export const lastRound = (store) => Math.max(0, ...rows(store).map((r) => r.round));
export const openMoves = (store) => rows(store).filter((r) => r.status === 'approved');

// Minutes each volunteer (by name) has spent on run posts.
function runMinutes(store, t) {
  const m = {};
  for (const r of store.station_presence?.values() || []) {
    if (r.post[0] !== 'R') continue;
    const end = r.signed_out_at ? ts(r.signed_out_at) : t;
    m[r.name] = (m[r.name] || 0) + Math.max(0, end - ts(r.signed_in_at)) / MIN;
  }
  return m;
}

// Whether a post is clear: nobody on it and nobody confirmed on the way.
export function postClear(store, post, views, t = now()) {
  const pl = postPlan(store, post, views, t);
  return !pl.here.length && !pl.expected.some((x) => x.confirmed);
}

// Proposed swaps for the next round: [{ run: presenceRow, station: presenceRow }]
export function proposal(store, t = now()) {
  const duty = (p) => onDuty(store, p, t)[0];
  const runs = POSTS.filter((p) => p[0] === 'R').map(duty).filter(Boolean);
  const stations = POSTS.filter((p) => p[0] !== 'R').map(duty).filter(Boolean);
  const rm = runMinutes(store, t);
  const used = new Set();
  const out = [];
  for (const r of runs) {
    const pick = stations.filter((s) => !used.has(s.id))
      .sort((a, b) => (rm[a.name] || 0) - (rm[b.name] || 0) || ts(a.signed_in_at) - ts(b.signed_in_at))[0];
    if (!pick) break;
    used.add(pick.id);
    out.push({ run: r, station: pick });
  }
  return out;
}

// When the next round is due (ms), counting from the last round or the first sign-in.
export function nextDue(store) {
  const last = rows(store).filter((r) => r.round === lastRound(store)).map((r) => ts(r.created_at));
  const first = Math.min(...[...(store.station_presence?.values() || [])].filter((r) => !r.signed_out_at).map((r) => ts(r.signed_in_at)));
  const base = last.length ? Math.max(...last) : first;
  return Number.isFinite(base) ? base + rotEvery(store) * MIN : null;
}

export async function approveRound(store, me) {
  if (openMoves(store).length) return toast('The last rotation is not finished yet. Cancel open moves first.', true);
  const pairs = proposal(store);
  if (!pairs.length) return toast('Nobody to rotate: need volunteers signed in at runs and stations', true);
  const list = pairs.map((p) => `${p.run.name} (${p.run.post}) ⇄ ${p.station.name} (${p.station.post})`).join('\n');
  if (!confirm(`Approve rotation round ${lastRound(store) + 1}?\n\n${list}\n\nEach volunteer moves when their post is clear (no team on it or on the way).`)) return;
  const round = lastRound(store) + 1;
  const ins = pairs.flatMap((p) => [
    { round, name: p.run.name, from_post: p.run.post, to_post: p.station.post, swap_with: p.station.name },
    { round, name: p.station.name, from_post: p.station.post, to_post: p.run.post, swap_with: p.run.name },
  ]);
  const { error } = await sb.from('rotations').insert(ins);
  if (error) return toast(errMsg(error), true);
  await sb.from('events').update({ ack_at: new Date(now()).toISOString(), ack_by: me.id, resolution: 'approved' }).eq('kind', 'rotation_due').is('ack_at', null);
  await sb.from('events').insert({ tier: 'normal', kind: 'rotation', title: `Rotation round ${round} approved`, body: list.replace(/\n/g, ' · '), actor_name: me.full_name || me.username });
  toast(`Rotation round ${round} sent to ${ins.length} phones`);
  store.loadAll();
}

export function rotationPanelHtml(store) {
  const t = now();
  const due = nextDue(store);
  const open = openMoves(store);
  const pairs = proposal(store, t);
  const rm = runMinutes(store, t);
  const recent = rows(store).filter((r) => r.round === lastRound(store));
  return `<div class="panel plain" id="rotp" data-keep>
    <div class="row between"><h3 class="display">Volunteer rotation ${rotOn(store) ? '' : '<span class="chip">off</span>'}</h3>
      <div class="row">
        <label class="row mono" style="font-size:12px;gap:6px">Every <input id="rotmin" type="number" min="15" max="240" value="${rotEvery(store)}" style="width:70px;padding:6px"> min</label>
        <label class="row mono" style="font-size:12px;gap:6px"><input type="checkbox" id="roton" ${rotOn(store) ? 'checked' : ''}> remind me</label>
        <button class="sm primary" id="rotgo" ${open.length || !pairs.length ? 'disabled' : ''}>Approve rotation now</button></div></div>
    <div class="mono muted" style="font-size:12px;margin-top:4px">Each run volunteer swaps with the station volunteer who has run least. Volunteers move only when their post has no team on it and none on the way.
      ${due ? `Next round due ${fmtClock(new Date(due).toISOString())}.` : ''}</div>
    ${open.length ? `<div class="label amber" style="margin-top:10px">Round ${lastRound(store)} · moving</div>
      ${recent.map((r) => `<div class="row mono" style="font-size:13px;padding:3px 0"><span>${esc(r.name)}: ${esc(r.from_post)} → <b>${esc(r.to_post)}</b></span>
        ${r.status === 'done' ? `<span class="lime">✓ ${fmtClock(r.done_at)}</span>` : r.status === 'cancelled' ? '<span class="muted">cancelled</span>' : `<span class="amber">waiting for a clear post</span> <button class="sm ghost" data-rotcancel="${r.id}">Cancel</button>`}</div>`).join('')}`
      : pairs.length ? `<div class="label" style="margin-top:10px">Next round would be</div>${pairs.map((p) => `<div class="mono" style="font-size:13px;padding:2px 0">${esc(p.run.name)} (${esc(p.run.post)}, ${Math.round(rm[p.run.name] || 0)} min running) ⇄ ${esc(p.station.name)} (${esc(p.station.post)}, ${Math.round(rm[p.station.name] || 0)} min running)</div>`).join('')}`
      : '<div class="mono muted" style="font-size:12px;margin-top:8px">Rotation starts once volunteers are signed in at runs and stations.</div>'}
  </div>`;
}

export function bindRotationPanel(el, ctx) {
  const store = ctx.store;
  const saveCfg = async (patch) => {
    const raw = store.event_config?.get(1)?.cfg || {};
    const { error } = await sb.from('event_config').update({ cfg: { ...raw, ...patch }, updated_at: new Date(now()).toISOString() }).eq('id', 1);
    if (error) toast(errMsg(error), true); else store.loadAll();
  };
  $('#rotmin', el)?.addEventListener('change', (e) => saveCfg({ rot_every_min: Math.max(15, Math.min(240, +e.target.value || ROT_DEFAULT_MIN)) }));
  $('#roton', el)?.addEventListener('change', (e) => saveCfg({ rot_on: e.target.checked }));
  $('#rotgo', el)?.addEventListener('click', () => approveRound(store, ctx.me));
  $$('[data-rotcancel]', el).forEach((b) => b.addEventListener('click', async () => {
    const { error } = await sb.from('rotations').update({ status: 'cancelled' }).eq('id', b.dataset.rotcancel).eq('status', 'approved');
    if (error) toast(errMsg(error), true); else store.loadAll();
  }));
}

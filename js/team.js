import { sb, configured, notConfiguredHtml, computeTeam, setOffsetFromServer, now, SEQS, fmt, fmtClock, $, esc, brandBar, errMsg } from './core.js';

const app = $('#app');
$('#bar').innerHTML = brandBar('<span class="chip">Team view</span>');
const qs = new URLSearchParams(location.search);
let code = qs.get('code') || localStorage.getItem('gyrox.mycode') || '';
let names = [];
let data = null;
let timer = null;

async function form() {
  app.innerHTML = `<div class="panel"><div class="label lime">GYROX · Your team</div>
    <h2 class="display" style="margin:8px 0 6px">Check your timings</h2>
    <p class="muted mono" style="font-size:13px">Type or pick your team name.</p>
    <form id="f" class="stack" style="margin-top:14px">
      <input id="c" list="tn" placeholder="Team name" autocomplete="off" spellcheck="false" style="font-size:20px"><datalist id="tn"></datalist>
      <button class="primary big">Show my timings</button>
    </form></div>`;
  $('#f').addEventListener('submit', (e) => {
    e.preventDefault();
    const k = $('#c').value.trim().toLowerCase();
    if (!k) return;
    const raw = $('#c').value.trim();
    const hit = names.find((n) => n.name.trim() === raw) || (names.filter((n) => n.name.trim().toLowerCase() === k).length === 1 && names.find((n) => n.name.trim().toLowerCase() === k)) || (() => { const p = names.filter((n) => n.name.toLowerCase().includes(k)); return p.length === 1 ? p[0] : null; })();
    if (!hit) { app.querySelector('.err')?.remove(); app.insertAdjacentHTML('beforeend', `<p class="red mono err">No single team matches "${esc($('#c').value)}". Pick it from the list.</p>`); return; }
    code = hit.code; load(true);
  });
  const { data } = await sb.rpc('team_names');
  names = data || [];
  $('#tn').innerHTML = names.map((n) => `<option value="${esc(n.name)}">`).join('');
}

async function load(first = false) {
  const t0 = Date.now();
  const { data: d, error } = await sb.rpc('team_public', { p_code: code });
  const t1 = Date.now();
  if (error) { if (first) { form(); app.insertAdjacentHTML('beforeend', `<p class="red mono">${esc(errMsg(error))}</p>`); } return; }
  if (!d) { if (first) { form(); app.insertAdjacentHTML('beforeend', `<p class="red mono">Team not found.</p>`); } return; }
  setOffsetFromServer(d.server_now, t0, t1);
  data = d;
  localStorage.setItem('gyrox.mycode', code);
  history.replaceState(null, '', 'team.html');
  draw();
  if (!timer) { timer = setInterval(tick, 200); setInterval(() => load(), 5000); }
}

function draw() {
  if (!data) return;
  const v = computeTeam(data.team, data.segments, data.pauses, data.penalties, now());
  const tm = data.team;
  const statusLine = tm.dq ? `<span class="chip red">Disqualified</span>`
    : v.openPause ? '<span class="chip amber pulse">Paused by referee</span>'
    : v.status === 'finished' ? '<span class="chip cyan">Finished</span>'
    : v.status === 'on' ? `<span class="chip lime">On ${SEQS[v.current.seq - 1].short} · ${esc(SEQS[v.current.seq - 1].name)}</span>`
    : v.status === 'transition' ? `<span class="chip">Head to ${SEQS[v.nextSeq - 1].short}</span>` : '<span class="chip">Not started</span>';
  const rows = SEQS.map((s) => {
    const st = v.segTimes[s.seq];
    const tr = v.transitions[s.seq];
    return `<tr><td><span class="display">${s.short}</span> <span class="muted">${esc(s.name)}</span>${st ? ` <span class="muted mono" style="font-size:11px">${st.post}</span>` : ''}</td>
      <td class="num ${st?.live ? 'lime' : ''}" ${st?.live ? 'id="tl"' : ''}>${st ? fmt(st.ms) : '—'}</td></tr>
      ${tr && s.seq < 8 ? `<tr><td class="muted" style="padding-left:18px;font-size:12px">↳ transition</td><td class="num muted" style="font-size:12px">${fmt(tr.ms)}</td></tr>` : ''}`;
  }).join('');
  app.innerHTML = `
    <div class="panel">
      <div class="row between"><div><div class="label lime">GYROX 26${tm.report_at ? ` · report ${new Date(tm.report_at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : ""}</div>
        <h2 class="display" style="margin-top:6px">${esc(tm.name)}</h2><div class="mono muted" style="font-size:12px;margin-top:4px">${esc(tm.members || '')}</div></div>
</div>
      <div style="margin-top:12px">${statusLine}</div>
      ${!v.raceStart && !tm.dq && tm.called_at ? `<div class="panel" style="margin:12px 0 0;border-top-color:var(--lime)"><div class="display lime" style="font-size:28px">GO to ${esc(tm.lane || '')}1 now</div>
        <div class="mono" style="font-size:13px;margin-top:4px">Your start is lane ${esc(tm.lane || '')}. You stay in lane ${esc(tm.lane || '')} all race: ${esc(tm.lane || '')}1 → R1 → ${esc(tm.lane || '')}2 → R2 → ${esc(tm.lane || '')}3 → R3 → ${esc(tm.lane || '')}4 → R4.</div></div>` : ''}
      ${!v.raceStart && !tm.dq && !tm.called_at ? `<div class="mono" style="font-size:13px;margin-top:10px">${tm.report_at ? `Report to the MPH desk by <b>${new Date(tm.report_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</b>. ` : ''}${tm.arrived_at ? '<span class="lime">Checked in ✓</span> Warm up nearby; this page turns green when it is your turn.' : 'Check in at the desk when you arrive.'}</div>` : ''}
      ${v.raceStart && tm.lane ? `<div class="mono muted" style="font-size:12px;margin-top:6px">Lane ${esc(tm.lane)} · stay in it for every station</div>` : ''}
      <div class="timers">
        <div class="timer parent ${v.openPause ? 'paused' : ''}"><div class="label">Race time</div><div class="t" id="tp">${fmt(v.parentMs)}</div></div>
        <div class="timer"><div class="label">${v.status === 'finished' ? 'Final time' : 'Race time + penalties'}</div><div class="t" id="tt">${fmt(v.totalMs)}</div></div>
      </div>
      ${tm.dq && tm.dq_reason ? `<p class="red mono">${esc(tm.dq_reason)}</p>` : ''}
      ${v.pausedMs ? `<div class="mono muted" style="font-size:12px">Paused time not counted: ${fmt(v.pausedMs)}</div>` : ''}
    </div>
    <div class="panel plain"><h3 class="display" style="margin-bottom:8px">Splits</h3><table><tbody>${rows}</tbody></table></div>
    ${v.pens.length ? `<div class="panel plain"><h3 class="display" style="margin-bottom:8px">Penalties · <span class="red">+${v.penaltySec}s</span></h3>
      <table><tbody>${v.pens.map((p) => `<tr><td>${fmtClock(p.created_at)}</td><td>${p.seq ? SEQS[p.seq - 1].short : ''}</td><td>${esc(p.reason)}</td><td class="num red">+${p.seconds}s</td></tr>`).join('')}</tbody></table></div>` : ''}
    <div class="row between"><span class="label">Updates every 5 s</span><button class="sm ghost" id="other">Another team</button></div>`;
  $('#other').onclick = () => { localStorage.removeItem('gyrox.mycode'); location.href = 'team.html'; };
}

function tick() {
  if (!data || !$('#tp')) return;
  const v = computeTeam(data.team, data.segments, data.pauses, data.penalties, now());
  $('#tp').textContent = fmt(v.parentMs);
  $('#tt').textContent = fmt(v.totalMs);
  if ($('#tl') && v.current) $('#tl').textContent = fmt(v.segTimes[v.current.seq].ms);
}

if (!configured) app.innerHTML = notConfiguredHtml();
else if (code) load(true);
else form();

// Registration desk screen: tick teams in as they reach the MPH desk. Shown inside volunteer.html for the login allotted to DESK (and for the admin at volunteer.html#desk).
import { sb, configured, createStore, syncClock, getProfile, signOut, loginForm, notConfiguredHtml, now, $, $$, esc, toast, errMsg, brandBar, prompt2, watchSession } from './core.js';
import { cfgOf, deskState, hhmm, todayDay, memberCount } from './sched.js';
import { lateTag } from './racecontrol.js';

const app = $('#app');
const bar = $('#bar');
let store = null;
let me = null;
let day = localStorage.getItem('gyrox.desk.day') || 'all';
let filter = '';
const MIN = 60000;
const STATE = {
  expected: ['Expected', ''], late: ['Late', 'red'], warming: ['Warming up', 'amber'], ready: ['Ready', 'lime'], held: ['Held', 'amber'],
  released: ['Sent to start', 'cyan'], racing: ['Racing', 'lime'], finished: ['Finished', 'cyan'], noshow: ['No-show', 'red'], dq: ['DQ', 'red'], dnf: ['DNF', 'red'],
};

async function boot() {
  if (!configured) { app.innerHTML = notConfiguredHtml(); return; }
  me = await getProfile();
  // One sign-in page for everyone (volunteer.html). This page is only for the admin and the login
  // the admin allotted to DESK; anyone else goes to the volunteer page.
  if (!me || (me.role !== 'admin' && me.station !== 'DESK')) { location.replace('volunteer.html'); return; }
  app.classList.remove('narrow');
  watchSession();
  // The desk login shows as on duty while this page is open; if the admin moves it, leave the desk.
  if (me.role === 'volunteer') {
    const duty = async () => { const { data } = await sb.rpc('go_on_duty'); if (data && data.post !== 'DESK') location.reload(); };
    duty(); setInterval(duty, 15000);
  }
  await syncClock();
  store = createStore({ onChange: render, withProfiles: false, extra: ['event_config'] });
  await store.loadAll().catch((e) => toast(errMsg(e), true));
  render();
  setInterval(() => { if (document.activeElement?.id !== 'q') render(); }, 15000);
}

async function act(id, action, msg) {
  const { error } = await sb.rpc('desk_set', { p_team: id, p_action: action });
  if (error) { toast(errMsg(error), true); store.loadAll(); return; }
  toast(msg);
  store.loadAll();
}

function render() {
  if (!store) return;
  const cfg = cfgOf(store);
  const t = now();
  if (!day) day = 'all';

  const today = todayDay(cfg, t);
  bar.innerHTML = brandBar(`<span class="conn ${store.connected ? 'ok' : ''}"></span><span class="chip lime">Desk</span>
    ${me.role === 'admin' ? '<a class="chip" href="admin.html">Admin</a>' : ''}
    <button class="chip" id="so" style="padding:6px 10px"><span class="wide-only">${esc(me.full_name || me.username)} · </span>Sign out</button>`);
  $('#so').onclick = signOut;
  const f = filter.trim().toLowerCase();
  const all = store.views(t);
  const inDay = (v, d) => d === 'all' || (d === '—' ? v.team.day == null : String(v.team.day) === d);
  const views = all
    .filter((v) => f || inDay(v, day)) // a search looks through every team
    .filter((v) => !f || v.team.name.toLowerCase().includes(f) || (v.team.members || '').toLowerCase().includes(f))
    .sort((a, b) => (new Date(a.team.report_at || 0) - new Date(b.team.report_at || 0)) || (a.team.queue_no ?? 1e9) - (b.team.queue_no ?? 1e9));
  const count = (s) => views.filter((v) => deskState(v, t, cfg) === s).length;
  const hadFocus = document.activeElement?.id === 'q';
  app.innerHTML = `
    <div class="row between" style="margin-bottom:12px">
      <div class="seg-ctl">${['all', '1', '2', '—'].map((d) => `<button data-day="${d}" class="${day === d ? 'active' : ''}">${d === 'all' ? 'All' : d === '—' ? 'Test' : 'Day ' + d + (today === d ? ' · today' : '')} <span class="muted">${all.filter((v) => inDay(v, d)).length}</span></button>`).join('')}</div>
      ${me.role === 'admin' ? '<button class="sm" id="addt">+ Add team</button>' : ''}
      <div class="row mono" style="font-size:12px">${['expected', 'late', 'warming', 'ready', 'racing'].map((s) => `<span class="chip ${STATE[s][1]}">${count(s)} ${STATE[s][0].toLowerCase()}</span>`).join('')}</div>
    </div>
    <input id="q" placeholder="Search team or player name" value="${esc(filter)}" style="margin-bottom:12px;font-size:18px">
    <div class="panel plain scroll-x"><table class="desk-t wave-t">
      <thead><tr><th>Slot</th><th>Team</th><th class="num">Mbrs</th><th>Report</th><th>Arrived</th><th>Status</th><th></th></tr></thead>
      <tbody>${(() => {
        // Group the rows into report waves (same day + report time) so 6:15 PM and 7:30 PM are easy to tell apart.
        const key = (v) => (v.team.report_at ? `${v.team.day ?? '-'}|${hhmm(new Date(v.team.report_at).getTime())}` : `${v.team.day ?? '-'}|none`);
        const waves = [...new Set(views.map(key))];
        const dayWaves = new Map();   // day -> keys in order, for the colour of each wave
        waves.forEach((k) => { const d = k.split('|')[0]; dayWaves.set(d, [...(dayWaves.get(d) || []), k]); });
        const colorOf = (k) => `w${Math.min((dayWaves.get(k.split('|')[0]) || []).indexOf(k), 2)}`;
        const showHead = !f && waves.length > 0;
        let last = null;
        return views.map((v) => {
        const k = key(v), cls = colorOf(k);
        let head = '';
        if (showHead && k !== last) {
          last = k;
          const g = views.filter((x) => key(x) === k);
          const arrived = g.filter((x) => x.team.arrived_at || x.raceStart || x.team.called_at).length;
          const out = g.filter((x) => x.team.no_show || x.dnf).length;
          const [dd, tt] = k.split('|');
          head = `<tr class="slot-h ${cls}"><td colspan="7"><span class="slot-t">${tt === 'none' ? 'No report time' : tt}</span><span class="slot-m">${dd === '-' ? 'Test' : 'Day ' + dd} · ${g.length} teams · <b>${arrived} arrived</b>${out ? ` · ${out} out` : ''}</span></td></tr>`;
        }
        const s = deskState(v, t, cfg);
        const [lbl, col] = STATE[s];
        const overdue = s === 'late' ? Math.round((t - new Date(v.team.report_at).getTime()) / MIN) : 0;
        return head + `<tr class="slot-r ${cls} ${s === 'late' ? 'late-row' : ''}">
          <td class="mono dt-q">${v.team.queue_no ? '#' + v.team.queue_no : ''}</td>
          <td class="dt-name"><b class="display" style="font-size:17px">${esc(v.team.name)}</b><div class="muted" style="font-size:12px">${esc(v.team.members)}</div></td>
          <td class="dt-mem num mono mbrs">${memberCount(v.team) || 0}<span class="m-only muted"> members</span></td>
          <td class="mono dt-rep"><span class="m-only muted">Report </span>${v.team.report_at ? hhmm(new Date(v.team.report_at).getTime()) : '—'}${overdue ? `<div class="red mono" style="font-size:11px">${overdue} min overdue</div>` : ''}</td>
          <td class="dt-arr"><label class="row" style="gap:6px;cursor:pointer"><input type="checkbox" data-arr="${v.team.id}" ${v.team.arrived_at ? 'checked' : ''} ${v.team.called_at || v.raceStart ? 'disabled' : ''} style="width:28px;height:28px">
            <span class="mono muted" style="font-size:11px"><span class="m-only">${v.team.arrived_at ? '' : 'Arrived?'}</span>${v.team.arrived_at ? hhmm(new Date(v.team.arrived_at).getTime()) : ''}</span></label>${v.team.arrived_at ? lateTag(v.team) : ''}</td>
          <td class="dt-st"><span class="chip ${col}">${lbl}${v.team.lane && ['released', 'racing'].includes(s) ? ' · ' + v.team.lane : ''}</span>
            ${s === 'warming' ? `<div class="mono muted" style="font-size:11px">ready ${hhmm(new Date(v.team.arrived_at).getTime() + cfg.warmup_min * MIN)}</div>` : ''}</td>
          <td class="num dt-act" style="white-space:nowrap">
            ${['expected', 'late', 'warming', 'ready', 'released'].includes(s) ? `<button class="sm ghost" data-ns="${v.team.id}">No-show</button>` : ''}
            ${s === 'noshow' ? `<button class="sm ghost" data-uns="${v.team.id}">Undo no-show</button>` : ''}</td></tr>`;
      }).join('') || '<tr><td colspan="7" class="empty">No teams here.</td></tr>';
      })()}</tbody></table></div>
    <p class="muted mono" style="font-size:12px">Slot = running order (Queue #). Report = planned time; Arrived = actual check-in time from the server clock, with how early or late. Tick a team when it reaches the desk. It turns Ready after ${cfg.warmup_min} min. Race control then sends Ready teams to their start lane.</p>`;
  $$('[data-day]').forEach((b) => b.addEventListener('click', () => { day = b.dataset.day; localStorage.setItem('gyrox.desk.day', day); render(); }));
  $('#addt')?.addEventListener('click', addTeam);
  const q = $('#q');
  q.addEventListener('input', () => { filter = q.value; clearTimeout(render.t); render.t = setTimeout(render, 250); });
  if (hadFocus) { q.focus(); q.setSelectionRange(99, 99); }
  $$('[data-arr]').forEach((b) => b.addEventListener('change', async () => {
    if (!b.checked) return act(b.dataset.arr, 'unarrive', 'Arrival cleared');
    const t = store.teams.get(b.dataset.arr);
    const r = await prompt2({ title: `${t?.name || 'Team'}: are all members here?`, fields: [{ name: 'all', label: `Members: ${t?.members || '—'}`, type: 'select', options: [['yes', 'Yes, everyone is here'], ['no', 'Not everyone yet, tick arrival anyway']], value: 'yes' }], submit: 'Tick arrival' });
    if (!r) { b.checked = false; return; }
    act(b.dataset.arr, 'arrive', r.all === 'no' ? 'Arrived ✓ (not everyone yet)' : 'Arrived ✓');
  }));
  $$('[data-ns]').forEach((b) => b.addEventListener('click', () => { if (confirm('Mark this team as a no-show?')) act(b.dataset.ns, 'noshow', 'Marked no-show'); }));
  $$('[data-uns]').forEach((b) => b.addEventListener('click', () => act(b.dataset.uns, 'unnoshow', 'No-show cleared')));
}

boot();

async function addTeam() {
  const r = await prompt2({ title: 'Add a team', submit: 'Add team', fields: [
    { name: 'name', label: 'Team name' },
    { name: 'members', label: 'Players (comma separated)', required: false },
    { name: 'day', label: 'Day', type: 'select', value: ['1', '2'].includes(day) ? day : '', options: [['', 'Test'], ['1', 'Day 1'], ['2', 'Day 2']] },
  ] });
  if (!r || !r.name.trim()) return;
  const name = r.name.trim();
  if ([...store.teams.values()].some((x) => x.name.trim().toLowerCase() === name.toLowerCase()) && !confirm(`A team called "${name}" already exists. Add another?`)) return;
  const maxQ = Math.max(0, ...[...store.teams.values()].map((x) => x.queue_no || 0));
  const { error } = await sb.from('teams').insert({ name, members: r.members.trim(), day: r.day ? +r.day : null, queue_no: maxQ + 1 });
  if (error) return toast(errMsg(error), true);
  toast(`${name} added`); store.loadAll();
}

import {
  sb, configured, createStore, syncClock, getProfile, notConfiguredHtml, now, rankViews, computeTeam, setOffsetFromServer,
  SEQS, CATS, fmt, segLabel, $, $$, esc,
} from './core.js';

const app = $('#app');
const params = new URLSearchParams(location.search);
let cat = params.get('cat') || 'all';
let day = params.get('day') || 'all';
let rotate = params.get('rotate') === '1';
let store = null;
let isPublic = false;
const CYCLE = ['all', 'men', 'women', 'mixed'];
const DEFAULT_VIDEO = 'media/gyrox-loop.mp4'; // GYROX loop made with Remotion (video-src/)
let video = params.get('video') ?? localStorage.getItem('gyrox.board.video') ?? DEFAULT_VIDEO;
let seenFinish = null;   // team ids already finished when the page loaded (no celebration for those)
let lastLeader = null;
const celebQ = [];

async function boot() {
  if (!configured) { app.innerHTML = `<main class="narrow">${notConfiguredHtml()}</main>`; return; }
  // Admins get the realtime feed. Everyone else (the shared public link) gets a read-only
  // summary that refreshes every few seconds, with no codes or member names.
  const me = await getProfile().catch(() => null);
  isPublic = !(me && me.role === 'admin' && me.active);
  document.body.classList.add('board');
  await syncClock();
  app.innerHTML = `<div class="b-wrap">
    <header class="b-head">
      <div><div class="label lime" style="font-size:.85vw;white-space:nowrap">GIM's own fitness race · The Health Club</div><div class="b-logo">GYRO<b>X</b></div></div>
      <div class="b-title">Live<br><span class="lime">Leaderboard</span></div>
      <span class="spacer"></span>
      <div class="b-filters" id="filters"></div>
      <div class="b-clock" id="clock"></div>
    </header>
    <section class="b-main">
      <div class="b-col"><h2><span id="lbtitle"></span><span id="lbcount"></span></h2><div class="b-list" id="lb"></div></div>
      <div class="b-col"><div id="vid"></div><h2><span>On course · live</span><span id="occount"></span></h2><div class="b-list" id="oc"></div></div>
    </section>
    <footer class="b-foot"><div class="b-ticker" id="foot"></div></footer>
  </div><div class="b-bg" aria-hidden="true"></div><div id="celeb"></div>
  <div class="b-help">${isPublic ? 'Live · updates every few seconds' : '1–4 category · D day · R rotate · F full screen · V video · M hide video'}</div>`;
  drawVideo();
  if (isPublic) {
    store = publicStore();
    const ok = await store.loadAll().then(() => true, () => false);
    if (!ok) { app.innerHTML = '<main class="narrow"><div class="panel"><h2 class="display">Leaderboard opens soon</h2><p class="muted mono">Check back in a bit.</p></div></main>'; document.body.classList.remove('board'); return; }
    setInterval(() => store.loadAll().catch(() => {}), 4000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) store.loadAll().catch(() => {}); });
  } else {
    store = createStore({ onChange: draw, withProfiles: false });
    await store.loadAll().catch(() => {});
  }
  draw();
  setInterval(tickTimes, 100);
  setInterval(() => { if (rotate) { cat = CYCLE[(CYCLE.indexOf(cat) + 1) % CYCLE.length]; draw(); } }, 15000);
}

function publicStore() {
  const st = { teams: new Map(), segments: [], pauses: [], penalties: [] };
  st.loadAll = async () => {
    const t0 = Date.now();
    const { data, error } = await sb.rpc('board_public');
    const t1 = Date.now();
    if (error || !data) throw error || new Error('no data');
    setOffsetFromServer(data.server_now, t0, t1);
    st.teams = new Map(data.teams.map((x) => [x.id, x]));
    st.segments = data.segments; st.pauses = data.pauses; st.penalties = data.penalties;
    draw();
  };
  const by = (arr, id) => arr.filter((x) => x.team_id === id);
  st.view = (tm, t) => computeTeam(tm, by(st.segments, tm.id), by(st.pauses, tm.id), by(st.penalties, tm.id), t);
  st.views = (t = now()) => [...st.teams.values()].map((tm) => st.view(tm, t));
  return st;
}

function filters() {
  $('#filters').innerHTML = `
    <div class="seg-ctl">${CYCLE.map((k) => `<button data-c="${k}" class="${cat === k ? 'active' : ''}">${k === 'all' ? 'All' : CATS[k]}</button>`).join('')}</div>
    <div class="seg-ctl">${[['all', 'Both days'], ['1', 'Day 1'], ['2', 'Day 2']].map(([k, l]) => `<button data-d="${k}" class="${day === k ? 'active' : ''}">${l}</button>`).join('')}</div>`;
  $$('[data-c]').forEach((b) => b.addEventListener('click', () => { cat = b.dataset.c; draw(); }));
  $$('[data-d]').forEach((b) => b.addEventListener('click', () => { day = b.dataset.d; draw(); }));
}

function strip(v) {
  return `<div class="strip">${SEQS.map((s) => {
    const seg = v.segs.find((x) => x.seq === s.seq);
    return `<div class="${seg?.ended_at ? 'done' : seg ? (v.openPause ? 'paused' : 'on') : ''} ${s.run ? 'run' : ''}"></div>`;
  }).join('')}</div>`;
}

function draw() {
  if (!store) return;
  filters();
  const { finished, onCourse } = rankViews(store.views(), { cat, day });
  $('#lbtitle').textContent = `Standings · ${cat === 'all' ? 'All categories' : CATS[cat]} · ${day === 'all' ? 'Both days' : 'Day ' + day}`;
  $('#lbcount').textContent = `${finished.length} finished`;
  $('#occount').textContent = `${onCourse.length} racing`;
  const small = matchMedia('(max-width: 820px), (orientation: portrait)').matches;
  detectFinishes(finished);
  const before = new Map($$('#lb [data-row]').map((el) => [el.dataset.row, el.getBoundingClientRect().top]));
  const maxRows = small ? 100 : Math.max(5, Math.floor((window.innerHeight * 0.68) / (window.innerHeight * 0.085)));
  $('#lb').innerHTML = finished.slice(0, maxRows).map((v, i) => `
    <div class="lb-row p${i + 1}" data-row="${v.team.id}">
      <div class="lb-rank">${String(i + 1).padStart(2, '0')}</div>
      <div style="min-width:0"><div class="lb-name">${esc(v.team.name)}</div>
        <div class="lb-meta">${isPublic ? '' : esc(v.team.code) + ' '}<span class="tag">${CATS[v.team.category]}</span><span class="tag d">Day ${v.team.day ?? "?"}</span></div></div>
      <div><div class="lb-time">${fmt(v.totalMs)}</div>${v.penaltySec ? `<div class="lb-pen">incl. +${v.penaltySec}s penalty</div>` : ''}</div>
    </div>`).join('') || '<div class="b-empty">No finishers yet. First team across the line takes the top spot.</div>';
  flip(before);
  const ocMax = small ? 60 : Math.max(4, Math.floor((window.innerHeight * 0.68) / (window.innerHeight * 0.095)));
  $('#oc').innerHTML = onCourse.slice(0, ocMax).map((v) => `
    <div class="oc-row">
      <div class="oc-top"><div class="oc-name">${esc(v.team.name)} <span class="tag">${CATS[v.team.category]}</span><span class="tag d">D${v.team.day ?? "?"}</span></div>
        <div class="oc-time" data-tid="${v.team.id}"></div></div>
      <div class="oc-where">${v.openPause ? '<span class="amber">Paused</span>' : v.current ? `${segLabel(v.current.seq)} · ${esc(SEQS[v.current.seq - 1].name)} · ${v.current.post}` : `Heading to ${segLabel(v.nextSeq)}`}
        ${v.penaltySec ? ` · <span class="red">+${v.penaltySec}s</span>` : ''}</div>
      ${strip(v)}
    </div>`).join('') + (onCourse.length > ocMax ? `<div class="b-empty">+${onCourse.length - ocMax} more on course</div>` : '')
    || '<div class="b-empty">No team on course right now.</div>';
  const leader = finished[0];
  const latest = [...finished].sort((a, b) => b.finish - a.finish).slice(0, 3);
  const items = [
    `<span class="big">${leader ? `Leader · ${esc(leader.team.name)} · ${fmt(leader.totalMs)}` : 'Run to the finish'}</span>`,
    ...latest.map((v) => `<span>Just finished · ${esc(v.team.name)} · ${fmt(v.totalMs)}</span>`),
    `<span>${onCourse.length} on course</span>`,
    '<span>Burpee Broad Jumps ▸ 1 km ▸ Weighted Lunges ▸ 1 km ▸ Farmer\'s Carry ▸ 1 km ▸ Spider-Man Crawl ▸ 1 km ▸ Clock stops</span>',
    '<span>14–15 Dec 2026 · MPH · GIM</span>',
  ].join('<span class="dot">◆</span>');
  const html = `<div class="b-tk">${items}<span class="dot">◆</span></div><div class="b-tk" aria-hidden="true">${items}<span class="dot">◆</span></div>`;
  const foot = $('#foot');
  if (foot.dataset.sig !== html) { foot.innerHTML = html; foot.dataset.sig = html; }
  tickTimes();
}

function tickTimes() {
  if (!store) return;
  const t = now();
  $('#clock').textContent = new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  $$('[data-tid]').forEach((el) => {
    const tm = store.teams.get(el.dataset.tid);
    if (tm) el.textContent = fmt(store.view(tm, t).parentMs);
  });
}

// Rows glide to their new place when the order changes; new rows slide in.
function flip(before) {
  if (!before.size && seenFinish === null) return;
  for (const el of $$('#lb [data-row]')) {
    const was = before.get(el.dataset.row);
    const nowTop = el.getBoundingClientRect().top;
    if (was == null) el.animate([{ transform: 'translateX(-40px)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 700, easing: 'cubic-bezier(.2,.8,.2,1)' });
    else if (Math.abs(was - nowTop) > 2) el.animate([{ transform: `translateY(${was - nowTop}px)` }, { transform: 'none' }], { duration: 900, easing: 'cubic-bezier(.2,.8,.2,1)' });
  }
}

// Big full-screen moment when a team crosses the line (only for finishes after the page opened).
function detectFinishes(finished) {
  const ids = finished.map((v) => v.team.id);
  if (seenFinish === null) { seenFinish = new Set(ids); lastLeader = ids[0] || null; return; }
  finished.forEach((v, i) => {
    if (seenFinish.has(v.team.id)) return;
    seenFinish.add(v.team.id);
    celebQ.push({ name: v.team.name, time: fmt(v.totalMs), rank: i + 1, leader: i === 0 });
  });
  lastLeader = ids[0] || null;
  if (celebQ.length && !$('#celeb').childElementCount) nextCeleb();
}
function nextCeleb() {
  const c = celebQ.shift();
  if (!c) return;
  const box = $('#celeb');
  box.innerHTML = `<div class="cb ${c.leader ? 'leader' : ''}"><canvas></canvas>
    <div class="cb-in"><div class="cb-k">${c.leader ? 'New leader' : 'Finished'}</div>
    <div class="cb-name">${esc(c.name)}</div>
    <div class="cb-row"><span class="cb-time">${c.time}</span><span class="cb-rank">#${c.rank}</span></div></div></div>`;
  confetti($('canvas', box), c.leader ? 260 : 140);
  setTimeout(() => { box.firstElementChild?.classList.add('out'); setTimeout(() => { box.innerHTML = ''; nextCeleb(); }, 600); }, c.leader ? 8000 : 6000);
}
function confetti(cv, n) {
  const ctx = cv.getContext('2d');
  const W = (cv.width = innerWidth), H = (cv.height = innerHeight);
  const cols = ['#dcff1e', '#ffffff', '#4fd8ff', '#9bb515'];
  const ps = Array.from({ length: n }, () => ({ x: W / 2, y: H * 0.55, vx: (Math.random() - 0.5) * 26, vy: -Math.random() * 24 - 6, s: 6 + Math.random() * 10, r: Math.random() * 6, vr: (Math.random() - 0.5) * 0.4, c: cols[(Math.random() * cols.length) | 0] }));
  const t0 = performance.now();
  (function frame(t) {
    if (!cv.isConnected || t - t0 > 7000) return;
    ctx.clearRect(0, 0, W, H);
    for (const p of ps) {
      p.vy += 0.5; p.vx *= 0.99; p.x += p.vx; p.y += p.vy; p.r += p.vr;
      ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.r); ctx.fillStyle = p.c; ctx.fillRect(-p.s / 2, -p.s / 4, p.s, p.s / 2); ctx.restore();
    }
    requestAnimationFrame(frame);
  })(t0);
}

// Optional video panel: a YouTube video or playlist link, or a direct .mp4 link.
function embedFor(u) {
  if (!u || u === 'off') return null;
  if (/^[\w./-]+\.(mp4|webm)$/i.test(u)) return { file: u };
  try {
    const x = new URL(u);
    const list = x.searchParams.get('list');
    let id = x.hostname.includes('youtu.be') ? x.pathname.slice(1) : x.searchParams.get('v') || (x.pathname.match(/\/(embed|shorts|live)\/([\w-]+)/) || [])[2];
    const q = 'autoplay=1&loop=1&rel=0&modestbranding=1&playsinline=1';
    if (list) return { yt: `https://www.youtube.com/embed/videoseries?list=${encodeURIComponent(list)}&${q}` };
    if (id) return { yt: `https://www.youtube.com/embed/${encodeURIComponent(id)}?${q}&playlist=${encodeURIComponent(id)}` };
    if (/\.(mp4|webm|mov)(\?|$)/i.test(x.pathname)) return { file: u };
  } catch { /* not a URL */ }
  return null;
}
function drawVideo() {
  const box = $('#vid');
  if (!box) return;
  const e = embedFor(video);
  document.body.classList.toggle('has-vid', !!e);
  box.innerHTML = !e ? '' : `<div class="b-vid">${e.yt
    ? `<iframe src="${esc(e.yt)}" allow="autoplay; encrypted-media; fullscreen" allowfullscreen title="Video"></iframe>`
    : `<video src="${esc(e.file)}" autoplay loop muted playsinline></video>`}</div>`;
}

document.addEventListener('keydown', (e) => {
  if (e.key >= '1' && e.key <= '4') { cat = CYCLE[+e.key - 1]; draw(); }
  else if (e.key.toLowerCase() === 'd') { day = day === 'all' ? '1' : day === '1' ? '2' : 'all'; draw(); }
  else if (e.key.toLowerCase() === 'r') { rotate = !rotate; }
  else if (e.key.toLowerCase() === 'v') {
    const u = window.prompt('Paste a YouTube video or playlist link (or an .mp4 link). Empty = the GYROX loop, off = no video.', video || '');
    if (u !== null) { video = u.trim() || DEFAULT_VIDEO; localStorage.setItem('gyrox.board.video', video); drawVideo(); draw(); }
  } else if (e.key.toLowerCase() === 'm') { const v = $('#vid'); v.hidden = !v.hidden; document.body.classList.toggle('has-vid', !v.hidden && !!embedFor(video)); draw(); }
  else if (e.key.toLowerCase() === 'f') { document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen(); }
});
window.addEventListener('resize', () => draw());
boot();

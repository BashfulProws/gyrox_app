import {
  sb, configured, createStore, syncClock, getProfile, notConfiguredHtml, now, rankViews, computeTeam, setOffsetFromServer,
  SEQS, fmt, segLabel, $, $$, esc,
} from './core.js';

const app = $('#app');
const params = new URLSearchParams(location.search);
let store = null;
let isPublic = false;
// One link for everyone: board.html. The projector PC taps "Use this screen as the projector" once
  // (remembered on that browser). It needs NO login:
// it reads the admin's music settings through the public board function and plays them.
// Plain board.html stays a pure leaderboard for everyone else.
const projector = localStorage.getItem('gyrox.projector') === '1';
const LOOP_SRC = 'media/gyrox-loop.mp4'; // GYROX loop made with Remotion (video-src/)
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
      <div class="b-title"><span id="btlive">Live</span><br><span class="lime">Leaderboard</span></div>
      <span class="spacer"></span>
      <div class="b-clock" id="clock"></div>
    </header>
    <section class="b-main">
      <div class="b-col"><h2><span id="lbtitle"></span><span id="lbcount"></span></h2><div class="b-list" id="lb"></div></div>
      <div class="b-col"><div id="vid"></div><div class="b-side" id="side"></div></div>
    </section>
    <footer class="b-foot"><div class="b-ticker" id="foot"></div></footer>
  </div><div class="b-bg" aria-hidden="true"></div><div id="celeb"></div>
  <div class="b-help">${projector ? 'F full screen · music and video: admin → Projector · <a href="#" id="pstop">Leaderboard only</a>' : 'Live · updates every few seconds · <a href="#" id="pstart">Use this screen as the projector</a>'}</div>
  ${projector ? '' : '<button id="pstart2" class="b-pbtn">Use this screen as the projector<small>Tap once on the venue screen. Phones: ignore this.</small></button>'}`;
  const flip = (on) => (e) => { e.preventDefault(); if (on) localStorage.setItem('gyrox.projector', '1'); else localStorage.removeItem('gyrox.projector'); location.reload(); };
  $('#pstart')?.addEventListener('click', flip(true));
  $('#pstart2')?.addEventListener('click', flip(true));
  $('#pstop')?.addEventListener('click', flip(false));
  initMedia();
  if (isPublic) {
    store = publicStore();
    const ok = await store.loadAll().then(() => true, (e) => { console.error("board load", e); return false; });
    if (!ok) { app.innerHTML = '<main class="narrow"><div class="panel"><h2 class="display">Leaderboard opens soon</h2><p class="muted mono">Check back in a bit.</p></div></main>'; document.body.classList.remove('board'); return; }
    setInterval(() => store.loadAll().catch(() => {}), 6000 + Math.floor(Math.random() * 2000));
    document.addEventListener('visibilitychange', () => { if (!document.hidden) store.loadAll().catch(() => {}); });
  } else {
    store = createStore({ onChange: () => { draw(); applyBoard(); }, withProfiles: false, extra: ['board_state', 'event_config'] });
    await store.loadAll().catch(() => {});
  }
  draw();
  startReel();
  setInterval(tickTimes, 100);
  setInterval(() => { pageIdx++; draw(); }, 10000);   // Leaderboard and Still racing take turns; long lists page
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
    st.go_live_at = data.go_live_at || null;
    st.board_state = new Map(data.board ? [[1, { id: 1, state: data.board }]] : []);
    draw(); try { applyBoard(); } catch (e) { console.error("applyBoard", e); }
  };
  const by = (arr, id) => arr.filter((x) => x.team_id === id);
  st.view = (tm, t) => computeTeam(tm, by(st.segments, tm.id), by(st.pauses, tm.id), by(st.penalties, tm.id), t);
  st.views = (t = now()) => [...st.teams.values()].map((tm) => st.view(tm, t));
  return st;
}

function strip(v) {
  return `<div class="strip">${SEQS.map((s) => {
    const seg = v.segs.find((x) => x.seq === s.seq);
    return `<div class="${seg?.ended_at ? 'done' : seg ? (v.openPause ? 'paused' : 'on') : ''} ${s.run ? 'run' : ''}"></div>`;
  }).join('')}</div>`;
}

let pageIdx = 0;
// Background reel: plays media/bg/1.mp4, 2.mp4 ... in order, forever, dark and muted. Silent no-op if none exist.
function startReel() {
  const bg = $('.b-bg'); if (!bg) return;
  const v = document.createElement('video');
  v.muted = true; v.playsInline = true; v.preload = 'auto'; v.setAttribute('aria-hidden', 'true');
  bg.prepend(v); bg.insertAdjacentHTML('afterbegin', '<div class="reel-shade"></div>');
  let i = 1, found = 0;
  const load = () => { v.classList.remove('on'); v.src = `media/bg/${i}.mp4?v=3`; v.play().catch(() => {}); };
  v.addEventListener('playing', () => { found = Math.max(found, i); v.classList.add('on'); });
  v.addEventListener('ended', () => { i = i >= 8 ? 1 : i + 1; load(); });
  v.addEventListener('error', () => {
    if (!found) { v.remove(); bg.querySelector('.reel-shade')?.remove(); return; }   // no clips uploaded
    i = i > found ? 1 : i + 1; load();
  });
  load();
}
// Team members: stored as one text field ("A, B, C"). Shown as a quiet second line under the team name.
const memberNames = (tm) => String(tm.members || '').split(/,|\n|&|;|\band\b/i).map((x) => x.trim()).filter(Boolean);
const membersLine = (tm) => { const n = memberNames(tm); return n.length ? `<div class="lb-mem">${n.map((x) => `<span>${esc(x)}</span>`).join('')}</div>` : ''; };
const where = (v) => (v.openPause ? '<span class="amber">Paused</span>' : v.current ? `${esc(SEQS[v.current.seq - 1].name)} · ${v.current.post}` : `Heading to ${segLabel(v.nextSeq)}`);

// Before the go-live time (event_config.go_live_at) the header badge says WAITING; the rest of the board shows as normal.
const goLiveMs = () => { const v = store?.go_live_at || store?.event_config?.get(1)?.cfg?.go_live_at; const t = v ? Date.parse(v) : NaN; return Number.isFinite(t) ? t : 0; };
const isWaiting = () => goLiveMs() > now();
// Spotlight: the admin can put chosen teams' results full-screen for a set time (board_state.spotlight = { ids, until }).
// It removes itself when the time is up, so the screen goes back to whatever it was showing.
let spotKey = '';
function renderSpot() {
  const sp = store?.board_state?.get(1)?.state?.spotlight;
  const on = sp && Array.isArray(sp.ids) && sp.ids.length && now() < Number(sp.until);
  let el = $('#spot');
  if (!on) { el?.remove(); spotKey = ''; return; }
  const { finished } = rankViews(store.views());
  const key = sp.ids.join(',') + '|' + sp.until + '|' + finished.map((v) => v.team.id + v.totalMs).join();
  if (key === spotKey && el) return;
  spotKey = key;
  const rows = finished.map((v, i) => ({ v, rank: i + 1 })).filter((x) => sp.ids.includes(x.v.team.id));
  if (!el) { el = document.createElement('div'); el.id = 'spot'; document.body.append(el); }
  el.innerHTML = `<div class="sp-in">${rows.map(({ v, rank }) => `<div class="sp-card"><div class="sp-rank">${rank}</div><div class="sp-name">${esc(v.team.name)}</div><div class="sp-mem">${esc(memberNames(v.team).join(", "))}</div><div class="sp-time">${fmt(v.totalMs)}</div>${v.penaltyCount ? `<div class="sp-pen">incl. ${v.penaltyCount} penalt${v.penaltyCount === 1 ? 'y' : 'ies'} · +${v.penaltySec}s</div>` : ''}</div>`).join('')}</div>`;
}

function draw() {
  if (!store) return;
  renderSpot();
  const over = !!readBs().over;   // event over: final results only
  const { finished, onCourse: onCourse0, dq, waiting } = rankViews(store.views());
  const onCourse = over ? [] : onCourse0;
  const small = matchMedia('(max-width: 820px), (orientation: portrait)').matches;
  detectFinishes(finished);
  // Two full-screen views that take turns every 10 s: the ranked Leaderboard and Still racing.
  // A view with many rows pages inside its turn. An empty view is skipped. Phones show both, stacked.
  const PER = 7;
  const fin = finished.map((v, i) => ({ kind: 'fin', v, rank: i + 1 }));
  const race = onCourse.map((v) => ({ kind: 'race', v }));
  const seq = [];
  if (small) seq.push({ view: 'both', pg: 0, pages: 1 });
  else {
    for (const [view, list] of [['lb', fin], ['race', race]]) {
      if (over && view === 'race') continue;
      const pages = Math.max(1, Math.ceil(list.length / PER));
      if (list.length) for (let p = 0; p < pages; p++) seq.push({ view, pg: p, pages });
    }
  }
  const cur = seq.length ? seq[pageIdx % seq.length] : { view: 'lb', pg: 0, pages: 1 };
  document.body.classList.toggle('final', over);
  const list = cur.view === 'both' ? [...fin, ...race] : cur.view === 'race' ? race : fin;
  const shown = cur.view === 'both' ? list : list.slice(cur.pg * PER, cur.pg * PER + PER);
  const pageNote = cur.pages > 1 ? `<div class="lb-page">Page ${cur.pg + 1} of ${cur.pages}</div>` : '';
  $('#lbtitle').textContent = cur.view === 'race' ? 'Still racing' : 'Leaderboard';
  $('#lbcount').innerHTML = `<span class="b-tabs"><i class="${cur.view !== 'race' ? 'on' : ''}">Leaderboard ${finished.length}</i>${over ? '' : `<i class="${cur.view === 'race' ? 'on' : ''}">Still racing ${onCourse.length}</i>`}</span>`;
  const before = new Map($$('#lb [data-row]').map((el) => [el.dataset.row, el.getBoundingClientRect().top]));
  $('#lb').innerHTML = shown.map((it) => {
    const v = it.v;
    if (it.kind === 'fin') return `
    <div class="lb-row p${it.rank}" data-row="${v.team.id}">
      <div class="lb-rank">${String(it.rank).padStart(2, "0")}</div>
      <div class="lb-main"><div class="lb-name">${esc(v.team.name)}</div>${membersLine(v.team)}</div>
      <div><div class="lb-time">${fmt(v.totalMs)}</div>${v.penaltyCount ? `<div class="lb-pen">incl. ${v.penaltyCount} penalt${v.penaltyCount === 1 ? 'y' : 'ies'} · +${v.penaltySec}s</div>` : ''}</div>
    </div>`;
    return `<div class="lb-row racing" data-row="${v.team.id}">
      <div class="lb-rank run">${v.current ? v.current.post : '…'}</div>
      <div class="lb-main"><div class="lb-name">${esc(v.team.name)}</div>${membersLine(v.team)}<div class="lb-where">${where(v)}${v.penaltySec ? ` · <span class="red">+${v.penaltySec}s</span>` : ''}</div>${strip(v)}</div>
      <div class="lb-time live" data-tid="${v.team.id}"></div>
    </div>`;
  }).join('') + pageNote || '<div class="b-empty">No team on course yet. The first team across the line takes the top spot.</div>';
  flip(before);
  // Highlights next to the video
  const leader0 = finished[0]; const second = finished[1];
  const lastFin = [...finished].sort((a, b) => b.finish - a.finish)[0];
  $('#side').innerHTML = `
    <div class="sd-card lead"><div class="sd-k">Leader</div>
      ${leader0 ? `<div class="sd-v">${esc(leader0.team.name)}</div><div class="sd-t">${fmt(leader0.totalMs)}${second ? `<span class="sd-gap">+${fmt(second.totalMs - leader0.totalMs, { tenths: false })} ahead</span>` : ''}</div>` : '<div class="sd-v dim">Waiting for the first finisher</div>'}</div>
    <div class="sd-row">
      <div class="sd-card"><div class="sd-k">Just finished</div>${lastFin ? `<div class="sd-v sm">${esc(lastFin.team.name)}</div><div class="sd-t sm">${fmt(lastFin.totalMs)}</div>` : '<div class="sd-v sm dim">-</div>'}</div>
      <div class="sd-card"><div class="sd-k">Teams</div><div class="sd-n"><b>${finished.length}</b> finished${over ? '' : `<br><b class="lime">${onCourse.length}</b> racing<br><b>${waiting.length}</b> to start`}${dq.length ? `<br><b class="red">${dq.length}</b> out` : ''}</div></div>
    </div>`;
  const leader = finished[0];
  const latest = [...finished].sort((a, b) => b.finish - a.finish).slice(0, 3);
  const tkItems = [
    `<span class="big">${over ? (leader ? `Final results · Winner · ${esc(leader.team.name)} · ${fmt(leader.totalMs)}` : 'Final results') : leader ? `Leader · ${esc(leader.team.name)} · ${fmt(leader.totalMs)}` : 'Run to the finish'}</span>`,
    ...(over ? [] : latest.map((v) => `<span>Just finished · ${esc(v.team.name)} · ${fmt(v.totalMs)}</span>`)),
    ...(over ? [`<span>${finished.length} teams finished</span>`] : [`<span>${onCourse.length} on course</span>`]),
    '<span>Burpee Broad Jumps ▸ 1 km ▸ Weighted Lunges ▸ 1 km ▸ Farmer\'s Carry ▸ 1 km ▸ Spider-Man Crawl ▸ 1 km ▸ Clock stops</span>',
    '<span>14–15 Dec 2026 · MPH · GIM</span>',
  ].join('<span class="dot">◆</span>');
  const html = `<div class="b-tk">${tkItems}<span class="dot">◆</span></div><div class="b-tk" aria-hidden="true">${tkItems}<span class="dot">◆</span></div>`;
  const foot = $('#foot');
  if (foot.dataset.sig !== html) { foot.innerHTML = html; foot.dataset.sig = html; }
  tickTimes();
}

function tickTimes() {
  if (spotKey) renderSpot();   // lets an expired spotlight disappear on time

  if (!store) return;
  const t = now();
  // Beta: no running clock until admin turns on Live mode (Projector tab).
  const waiting = isWaiting();
  const live = !!readBs().live && !waiting;
  const over = !!readBs().over;
  const ck = over ? 'FINAL' : waiting ? 'WAITING' : live ? new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : 'BETA · TEST';
  if ($('#clock').textContent !== ck) { $('#clock').textContent = ck; $('#clock').classList.toggle('beta', !live && !over); }
  const lt = over ? 'Final' : live ? 'Live' : 'GYROX 26';
  if ($('#btlive').textContent !== lt) $('#btlive').textContent = lt;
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

// ---------------------------------------------------------------------------
// Video panel + music. The GYROX loop plays; the admin's YouTube playlist gives
// music all the time (hidden player) and cuts in as video on the admin's cue.
// Controlled from admin → Projector (table board_state).
// ---------------------------------------------------------------------------
const BS = { mode: 'auto', live: false, clip_sec: 30, playlist: [], idx: 0, playing: true, muted: false, volume: 80 };
let bs = { ...BS };
let clipUntil = 0;
let yt = null, ytReady = false, ytKey = '', ytState = -1, gesture = false, showing = 'loop', lastNow = '', lastBeat = 0;

export function ytParse(u) {
  try {
    const x = new URL(u.trim());
    const list = x.searchParams.get('list');
    const v = x.hostname.includes('youtu.be') ? x.pathname.slice(1) : x.searchParams.get('v') || (x.pathname.match(/\/(embed|shorts|live)\/([\w-]+)/) || [])[2];
    if (v) return { video: v, list };
    if (list) return { list };
  } catch { /* not a link */ }
  return null;
}

function initMedia() {
  const box = $('#vid');
  if (!box) return;
  document.body.classList.add('has-vid');
  box.innerHTML = `<div class="b-vid show-loop" id="bvid">
    <video id="loopv" src="${LOOP_SRC}" autoplay muted playsinline></video>
    <div id="ytwrap"><div id="ytp"></div></div>
    ${projector ? '<button id="snd" class="b-snd">Click once anywhere on this screen to start the music</button><div id="bnp" class="b-np"></div>' : ''}</div>`;
  // Auto: the GYROX loop plays once, then the music video for clip_sec, then the loop again.
  $('#loopv').addEventListener('ended', () => {
    const has = (bs.playlist || []).length > 0 && ytReady && projector && status === 'playing';
    if (has && bs.mode === 'auto') { clipUntil = Date.now() + Math.max(5, +bs.clip_sec || 30) * 1000; phaseTick(); }
    else restartLoop();
  });
  if (!projector) return;
  // Browsers only allow sound after one click or key press on the page.
  const go = () => {
    gesture = true; $('#snd')?.remove();
    try { if (bs.playing && (bs.playlist || []).length) yt?.playVideo(); } catch { /* ignore */ }
    applyBoard();
  };
  document.addEventListener('click', go, { once: true });
  document.addEventListener('keydown', go, { once: true });
  window.onYouTubeIframeAPIReady = () => {
    yt = new window.YT.Player('ytp', {
      width: '100%', height: '100%',
      playerVars: { autoplay: 1, mute: 1, controls: 0, rel: 0, modestbranding: 1, playsinline: 1, iv_load_policy: 3, disablekb: 1 },
      events: {
        onReady: () => { ytReady = true; applyBoard(); },
        onStateChange: (e) => {
          ytState = e.data;
          if (e.data === 1) { errRun = 0; setStatus('playing'); applyShuffle(); }
          if (e.data === 0) trackEnded();
          reportNow();
        },
        onError: (e) => onYtError(e.data),
      },
    });
  };
  const sc = document.createElement('script');
  sc.src = 'https://www.youtube.com/iframe_api';
  sc.onerror = () => setStatus('no_youtube');
  document.head.append(sc);
  setInterval(phaseTick, 1000);
  setInterval(watchdog, 2000);
}

// Music status shown on the board and sent to the admin:
// waiting · loading · playing · paused · needs_click · blocked · list_failed · no_list · no_youtube
let status = 'waiting', statusInfo = '', loadAt = 0, errRun = 0, lastPlayReq = null;
function setStatus(st, info = '') {
  status = st; statusInfo = info;
  const el = $('#bnp');
  if (el) {
    let title = '';
    try { title = yt?.getVideoData?.()?.title || ''; } catch { /* ignore */ }
    const txt = { playing: `♪ ${title || 'Music playing'}`, loading: '♪ Loading music…', paused: '♪ Music paused', needs_click: '♪ Click once on this screen to start the music', needs_click_player: '♪ Click the video once to start the music',
      blocked: '♪ This video cannot be played here (skipping)', list_failed: '♪ YouTube refused this playlist: add another link', no_list: '', waiting: '', no_youtube: '♪ YouTube could not load (no internet?)' }[st] || '';
    el.textContent = txt; el.className = 'b-np' + (st === 'playing' ? '' : ' warn') + (txt ? '' : ' off');
  }
  reportNow();
}

function readBs() { return { ...BS, ...(store?.board_state?.get(1)?.state || {}) }; }

function loadItem(idx) {
  const list = bs.playlist || [];
  const e = ytParse(list[idx]?.url || '');
  ytKey = `${idx}|${list[idx]?.url}|${bs.play_req || 0}`;
  errRun = 0; loadAt = Date.now();
  if (!e) { setStatus('blocked', 'not a YouTube link'); return; }
  setStatus('loading');
  if (e.list) yt.loadPlaylist({ list: e.list, listType: 'playlist', index: 0 });
  else yt.loadVideoById(e.video);
  wantedList = !!e.list; wantedVideo = e.video || null;
}
let wantedList = false, wantedVideo = null;

function applyBoard() {
  if (!projector || !store?.board_state) return;
  bs = readBs();
  phaseTick();
  if (!ytReady) return;
  const list = bs.playlist || [];
  if (!list.length) { if (ytState === 1) yt.pauseVideo(); setStatus('no_list'); return; }
  const idx = ((bs.idx % list.length) + list.length) % list.length;
  const key = `${idx}|${list[idx].url}|${bs.play_req || 0}`;
  if (key !== ytKey) loadItem(idx);
  if (gesture && !bs.muted) { yt.unMute(); yt.setVolume(Number(bs.volume) || 80); } else yt.mute();
  if (ytState === 1) applyShuffle();
  if (bs.playing && ytState !== 1 && ytState !== 3) yt.playVideo();
  if (!bs.playing && ytState === 1) { yt.pauseVideo(); setStatus('paused'); }
  // Admin pressed "Next song": skip within a YouTube playlist, else move to the next item.
  const sk = Number(bs.skip) || 0;
  if (lastSkip === null) lastSkip = sk;
  else if (sk !== lastSkip) { lastSkip = sk; skipSong(); }
}
let lastSkip = null;
// Shuffle: inside a YouTube playlist the player shuffles itself; across several links in our list a random link is picked.
let shufKey = '';
function applyShuffle() {
  const k = `${ytKey}|${bs.shuffle ? 1 : 0}`;
  if (k === shufKey) return;
  try { if ((yt.getPlaylist?.() || []).length > 1) { yt.setShuffle(!!bs.shuffle); shufKey = k; } else shufKey = k; } catch { /* ignore */ }
}

// Checks every 2 s what YouTube is really doing, so the admin never sees "playing" when it is not.
function watchdog() {
  if (!ytReady || !projector || !(bs.playlist || []).length) return;
  if (!bs.playing) { if (status !== 'paused') setStatus('paused'); return; }
  if (ytState === 1) { setStatus('playing'); return; } // also refreshes the song title
  const since = Date.now() - loadAt;
  // A YouTube playlist that never loads (YouTube refuses some lists in embedded players).
  if (wantedList && since > 7000) {
    let n = 0;
    try { n = (yt.getPlaylist?.() || []).length; } catch { /* ignore */ }
    if (!n) {
      if (wantedVideo) { wantedList = false; yt.loadVideoById(wantedVideo); loadAt = Date.now(); return; }
      setStatus('list_failed'); nextItem(); return;
    }
  }
  // Loaded but not moving: the browser blocked autoplay until someone clicks.
  if (since > 6000 && (ytState === -1 || ytState === 5 || ytState === 2)) {
    if (!gesture) setStatus('needs_click');
    else {
      try { yt.playVideo(); } catch { /* ignore */ }
      // Still stuck after a click on the page: show the YouTube player itself so one click on it starts it.
      if (since > 12000) setStatus('needs_click_player');
    }
  }
}

// A video the owner does not allow on other sites (101/150), removed (100) or broken (2/5/153).
function onYtError(code) {
  errRun++;
  setStatus('blocked', String(code));
  let inList = false;
  try { inList = (yt.getPlaylist?.() || []).length > 1; } catch { /* ignore */ }
  if (inList && errRun < 25) { setTimeout(() => { try { yt.nextVideo(); loadAt = Date.now(); } catch { /* ignore */ } }, 400); return; }
  nextItem();
}

function nextItem() {
  const list = bs.playlist || [];
  if (list.length < 2) return; // nothing else to try: status stays visible for the admin
  let next = (bs.idx + 1) % list.length;
  if (bs.shuffle && list.length > 2) { do { next = Math.floor(Math.random() * list.length); } while (next === bs.idx % list.length); }
  sb.rpc('board_set_idx', { p_idx: next }).then(() => store.loadAll(), () => {});
}

function skipSong() {
  const list = bs.playlist || [];
  if (bs.mode === 'auto') { clipUntil = Date.now() + Math.max(5, +bs.clip_sec || 30) * 1000; phaseTick(); }
  try {
    const pl = yt.getPlaylist?.();
    if (pl && pl.length > 1) { yt.nextVideo(); loadAt = Date.now(); return; } // YouTube wraps to the start at the end
  } catch { /* ignore */ }
  if (list.length > 1) nextItem(); else { try { yt.seekTo(0); yt.playVideo(); } catch { /* ignore */ } }
}

// At the end of a video (or a whole YouTube playlist), move to the next item.
function trackEnded() {
  const list = bs.playlist || [];
  if (!list.length) return;
  try {
    const pl = yt.getPlaylist?.();
    if (pl && pl.length && yt.getPlaylistIndex() < pl.length - 1) return; // YouTube moves on by itself
  } catch { /* ignore */ }
  if (list.length === 1) { ytKey = ''; applyBoard(); return; }
  nextItem();
}

// Which one is on screen: the GYROX loop or the music video (only while music really plays).
function phaseTick() {
  const has = (bs.playlist || []).length > 0 && ytReady && status === 'playing';
  let want = 'loop';
  if (status === 'needs_click_player') want = 'clips';
  if (has && bs.mode === 'clips') want = 'clips';
  else if (has && bs.mode === 'auto' && Date.now() < clipUntil) want = 'clips';
  if (want !== showing) {
    if (want === 'loop') restartLoop();
    showing = want;
    const v = $('#bvid');
    if (v) { v.classList.toggle('show-loop', want === 'loop'); v.classList.toggle('show-clips', want === 'clips'); }
  }
  $('#bvid')?.classList.toggle('tap-yt', status === 'needs_click_player');
  reportNow();
}

function restartLoop() {
  const v = $('#loopv');
  if (!v) return;
  v.currentTime = 0;
  v.play().catch(() => {});
}

// Tell the admin page what is on screen and what the music is doing (and that the projector is on).
function reportNow() {
  if (!projector || !store?.board_state) return;
  let title = '';
  try { title = yt?.getVideoData?.()?.title || ''; } catch { /* ignore */ }
  const now = { showing, title, playing: ytState === 1, sound: gesture && !bs.muted, idx: bs.idx, status, info: statusInfo, click: gesture };
  const sig = JSON.stringify(now);
  if (sig === lastNow && Date.now() - lastBeat < 20000) return;
  lastNow = sig; lastBeat = Date.now();
  sb.rpc('board_report', { p_now: now }).then(() => {}, () => {});
}

document.addEventListener('keydown', (e) => {
  if (e.key.toLowerCase() === 'f') { document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen(); }
});
window.addEventListener('resize', () => draw());
boot();

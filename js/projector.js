// ---------------------------------------------------------------------------
// PROJECTOR (admin): what the board's video panel shows and plays.
// The GYROX loop is always there; a YouTube playlist gives music all the time
// and cuts in as video (auto every few minutes, or on your tap).
// ---------------------------------------------------------------------------
import { sb, now, $, $$, esc, toast, errMsg } from './core.js';

const BS = { mode: 'auto', live: false, clip_sec: 30, playlist: [], idx: 0, playing: true, muted: false, volume: 80 };

function ytOk(u) {
  try {
    const x = new URL(u.trim());
    return /youtu\.?be/.test(x.hostname) && !!(x.searchParams.get('v') || x.searchParams.get('list') || x.hostname.includes('youtu.be') || /\/(embed|shorts|live)\//.test(x.pathname));
  } catch { return false; }
}

function musicLine(nw, n) {
  if (!n) return 'no music (add a YouTube link below)';
  const st = nw.status || (nw.playing ? 'playing' : 'loading');
  if (st === 'playing') return `<span class="lime">♪ now playing: <b>${esc(nw.title || '…')}</b></span>`;
  if (st === 'paused') return 'music paused';
  if (st === 'loading' || st === 'waiting') return 'loading music…';
  if (st === 'needs_click') return '<span class="amber">music is ready but needs one click on the projector screen</span>';
  if (st === 'needs_click_player') return '<span class="amber">the browser still blocks the music: click once on the video itself on the projector screen</span>';
  if (st === 'blocked') return `<span class="amber">this video can't be played on other sites (YouTube error ${esc(nw.info || '')}), skipping…</span>`;
  if (st === 'list_failed') return '<span class="red">YouTube refused to load this playlist in the board. Try another playlist link (YouTube refuses some lists, often very long ones) or add single video links.</span>';
  if (st === 'no_youtube') return '<span class="red">YouTube could not load on the projector PC (internet?)</span>';
  return esc(st);
}

export function renderProjector(pane, { store }) {
  const row = store.board_state?.get(1);
  const bs = { ...BS, ...(row?.state || {}) };
  const nw = row?.now || {};
  const online = nw.t && now() - new Date(nw.t).getTime() < 45000;
  const list = bs.playlist || [];
  const cur = list.length ? ((bs.idx % list.length) + list.length) % list.length : -1;

  const save = async (patch, msg) => {
    const latest = { ...BS, ...(store.board_state?.get(1)?.state || {}) };
    const { error } = await sb.from('board_state').update({ state: { ...latest, ...patch }, updated_at: new Date(now()).toISOString() }).eq('id', 1);
    if (error) return toast(errMsg(error), true);
    if (msg) toast(msg);
    store.loadAll();
  };

  pane.innerHTML = `
    <div class="panel">
      <div class="row between"><h3 class="display">On the projector</h3>
        <span class="chip ${online ? 'lime' : 'red'}">${online ? 'Projector on' : 'Projector not open'}</span></div>
      <p class="mono" style="font-size:14px;margin-top:8px">${online
        ? `Showing <b>${nw.showing === 'clips' ? 'music video' : 'GYROX loop'}</b> · ${musicLine(nw, list.length)}${nw.status === 'playing' && !nw.click ? ' · <span class="amber">sound off: click once on the projector screen</span>' : ''}`
        : `No projector page is open. On the projector PC open the leaderboard link <b>${location.origin}${location.pathname.replace(/[^/]*$/, '')}board.html</b> (or Open on projector in Results), tap <b>Use this screen as the projector</b> at the bottom right once. No sign-in is needed. Click once on the screen to allow sound.`}</p>
      <div class="row" style="margin-top:12px;gap:8px">
        <div class="seg-ctl">${[['auto', 'Auto switch'], ['loop', 'GYROX loop only'], ['clips', 'Music video only']].map(([k, l]) => `<button data-mode="${k}" class="${bs.mode === k ? 'active' : ''}">${l}</button>`).join('')}</div>
      </div>
      <div class="row" style="margin-top:12px;gap:8px">
        <button data-prev>⏮ Previous link</button>
        <button class="primary" data-play>${bs.playing ? '⏸ Pause music' : '▶ Play music'}</button>
        <button data-skip class="primary">Next song ⏭</button>
        <button data-shuffle class="${bs.shuffle ? 'primary' : ''}" title="Play the playlist in random order">${bs.shuffle ? '🔀 Shuffle on' : '🔀 Shuffle off'}</button>
        <button data-next title="Next link in the list below">Next link</button>
        <button data-over class="${bs.over ? 'primary' : ''}" title="Final results only: FINAL badge, no Still racing, no counts">${bs.over ? '🏁 Event over: on' : '🏁 Event over: off'}</button>
        <button data-live class="${bs.live ? 'primary' : ''}">${bs.live ? '● Live mode on' : '○ Beta (no clock)'}</button>
        <button data-mute>${bs.muted ? '🔇 Unmute' : '🔊 Mute'}</button>
        <label class="row" style="gap:8px" data-keep><span class="label">Volume</span><input type="range" min="0" max="100" step="5" value="${bs.volume}" id="vol" style="width:160px;padding:0"></label>
      </div>
      <form id="timing" class="row" style="margin-top:12px;align-items:flex-end" data-keep>
        <label class="f" style="width:220px"><span class="label">Music video for (sec)</span><input name="clip_sec" type="number" min="5" value="${bs.clip_sec}"></label>
        <button>Save timing</button>
        <span class="muted mono" style="font-size:12px">Auto: the GYROX loop plays once (32 s), then the music video for this long, then the loop again. Music never stops.</span>
      </form>
    </div>
    <div class="panel plain">
      <h3 class="display">Playlist · ${list.length}</h3>
      <form id="addv" class="row" style="margin-top:10px;align-items:flex-end" data-keep>
        <label class="f grow"><span class="label">YouTube link (a video, or a whole YouTube playlist)</span><input name="url" placeholder="https://www.youtube.com/watch?v=…" required></label>
        <label class="f" style="width:220px"><span class="label">Label (optional)</span><input name="label" placeholder="Song / artist"></label>
        <button class="primary">Add</button>
      </form>
      <table style="margin-top:10px"><tbody>
        ${list.map((x, i) => `<tr style="${i === cur ? 'background:rgba(220,255,30,.08)' : ''}">
          <td class="mono" style="width:30px">${i === cur ? '▶' : i + 1}</td>
          <td>${esc(x.label || '')}<div class="muted mono" style="font-size:11px;word-break:break-all">${esc(x.url)}</div></td>
          <td class="num" style="white-space:nowrap"><button class="sm" data-playi="${i}">Play now</button>
            <button class="sm ghost" data-up="${i}" ${i ? '' : 'disabled'}>↑</button>
            <button class="sm ghost" data-del="${i}">✕</button></td></tr>`).join('') || '<tr><td class="empty">No songs yet. Add YouTube links above; until then the GYROX loop plays without music.</td></tr>'}
      </tbody></table>
      <p class="muted mono" style="font-size:12px;margin-top:8px">Playing music on a public screen at the venue follows the venue's usual music rules.</p>
    </div>`;

  $$('[data-mode]', pane).forEach((b) => b.addEventListener('click', () => save({ mode: b.dataset.mode })));
  $('[data-play]', pane).addEventListener('click', () => save({ playing: !bs.playing }));
  $('[data-shuffle]', pane).addEventListener('click', () => save({ shuffle: !bs.shuffle }, bs.shuffle ? 'Shuffle off' : 'Shuffle on'));
  $('[data-over]', pane).addEventListener('click', () => save({ over: !bs.over }, bs.over ? 'Back to live board' : 'Board now shows final results'));
  $('[data-mute]', pane).addEventListener('click', () => save({ muted: !bs.muted }));
  $('[data-skip]', pane).addEventListener('click', () => { if (!list.length) return toast('Add a playlist link first', true); const latest = store.board_state?.get(1)?.state || {}; save({ skip: (Number(latest.skip) || 0) + 1, playing: true }, 'Skipping to the next song'); });
  $('[data-next]', pane).addEventListener('click', () => list.length && save({ idx: (cur + 1) % list.length, playing: true }));
  $('[data-prev]', pane).addEventListener('click', () => list.length && save({ idx: (cur - 1 + list.length) % list.length, playing: true }));
  $('#vol', pane).addEventListener('change', (e) => save({ volume: +e.target.value }));
  $('[data-live]', pane)?.addEventListener('click', () => { const on = !(store.board_state?.get(1)?.state || {}).live; save({ live: on }, on ? 'Live mode on' : 'Back to beta'); });
  $('#timing', pane).addEventListener('submit', (e) => { e.preventDefault(); save({ clip_sec: +e.target.clip_sec.value }, 'Timing saved'); });
  $('#addv', pane).addEventListener('submit', (e) => {
    e.preventDefault();
    const url = e.target.url.value.trim();
    if (!ytOk(url)) return toast('That is not a YouTube video or playlist link', true);
    save({ playlist: [...list, { url, label: e.target.label.value.trim() }] }, 'Added');
    e.target.reset();
  });
  $$('[data-playi]', pane).forEach((b) => b.addEventListener('click', () => { const latest = store.board_state?.get(1)?.state || {}; save({ idx: +b.dataset.playi, playing: true, play_req: (Number(latest.play_req) || 0) + 1, mode: bs.mode === 'loop' ? 'auto' : bs.mode }, 'Sent to the projector'); }));
  $$('[data-del]', pane).forEach((b) => b.addEventListener('click', () => {
    const i = +b.dataset.del;
    const pl = list.filter((_, j) => j !== i);
    save({ playlist: pl, idx: i < cur ? cur - 1 : Math.min(cur, Math.max(0, pl.length - 1)) });
  }));
  $$('[data-up]', pane).forEach((b) => b.addEventListener('click', () => {
    const i = +b.dataset.up; const pl = [...list]; [pl[i - 1], pl[i]] = [pl[i], pl[i - 1]];
    save({ playlist: pl, idx: cur === i ? i - 1 : cur === i - 1 ? i : cur });
  }));
}

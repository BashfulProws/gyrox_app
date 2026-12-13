// ---------------------------------------------------------------------------
// BACKUP: one tap downloads every race record as an Excel file (works offline once
// downloaded), and, if a Google Sheet address is set on this PC, a copy of the same
// tables is sent to that sheet every few minutes while the admin page is open.
//
// Honest limits: the Google copy needs internet and this page open; it is a copy to
// read from, not a second live system. Nothing secret is stored in the app or the
// repo: the sheet address (with its own secret word) lives only in this browser.
// ---------------------------------------------------------------------------
import { now, SEQS, penTypesText } from './core.js';

const KEY = 'gyrox.backup.url';
const SENT = 'gyrox.backup.sent';
export const sheetUrl = () => localStorage.getItem(KEY) || '';
export const setSheetUrl = (u) => { if (u) localStorage.setItem(KEY, u.trim()); else localStorage.removeItem(KEY); };
export const lastSent = () => Number(localStorage.getItem(SENT) || 0);

const iso = (x) => (x ? new Date(x).toISOString().replace('T', ' ').slice(0, 19) : '');
const sec = (ms) => (ms == null ? '' : Math.round(ms / 100) / 10);

// All tables, as arrays of rows (first row = headings).
export function collect(store) {
  const t = now();
  const user = (id) => store.profiles.get(id)?.username || '';
  const team = (id) => store.teams.get(id);
  const views = new Map(store.views(t).map((v) => [v.team.id, v]));

  const runs = [['run_id', 'team', 'lane', 'step', 'station', 'post', 'started_at', 'ended_at', 'seconds_excl_pauses', 'status', 'started_by', 'ended_by', 'team_penalty_seconds']];
  [...store.segments.values()].sort((a, b) => new Date(a.started_at) - new Date(b.started_at)).forEach((s) => {
    const v = views.get(s.team_id);
    const st = v?.segTimes[s.seq];
    runs.push([s.id, team(s.team_id)?.name || '', team(s.team_id)?.lane || '', s.seq, SEQS[s.seq - 1]?.name || '', s.post, iso(s.started_at), iso(s.ended_at), sec(st?.ms), s.ended_at ? 'stopped' : 'running', user(s.started_by), user(s.ended_by), v?.penaltySec ?? 0]);
  });

  const results = [['team', 'lane', 'day', 'started', 'finished', 'race_seconds', 'paused_seconds', 'penalty_count', 'penalty_seconds', 'penalty_types', 'final_seconds', 'steps_done', 'status']];
  [...views.values()].filter((v) => v.raceStart).sort((a, b) => a.raceStart - b.raceStart).forEach((v) => {
    results.push([v.team.name, v.team.lane || '', v.team.day ?? '', iso(v.raceStart), v.finish ? iso(v.finish) : '', sec(v.parentMs), sec(v.pausedMs), v.penaltyCount, v.penaltySec, penTypesText(v), sec(v.totalMs), v.doneCount, v.dq ? 'DQ' : v.status]);
  });

  const pens = [['penalty_id', 'team', 'post', 'step', 'type', 'seconds', 'reason', 'added_at', 'added_by', 'removed_at']];
  [...store.penalties.values()].forEach((p) => pens.push([p.id, team(p.team_id)?.name || '', p.post || '', p.seq ?? '', p.type_name || '', Number(p.seconds), p.reason || '', iso(p.created_at), user(p.created_by), iso(p.deleted_at)]));

  const pauses = [['pause_id', 'team', 'post', 'scope', 'reason', 'paused_at', 'resumed_at', 'paused_by']];
  [...store.pauses.values()].forEach((p) => pauses.push([p.id, team(p.team_id)?.name || '', p.post || '', p.scope, p.reason || '', iso(p.paused_at), iso(p.resumed_at), user(p.paused_by)]));

  const teams = [['team', 'category', 'day', 'members', 'report_at', 'arrived_at', 'ready_at', 'released_at', 'lane', 'no_show', 'dnf', 'dnf_note', 'dq', 'dq_reason']];
  [...store.teams.values()].sort((a, b) => (a.queue_no ?? 1e9) - (b.queue_no ?? 1e9) || a.name.localeCompare(b.name)).forEach((x) => {
    teams.push([x.name, x.category || '', x.day ?? '', x.members || '', iso(x.report_at), iso(x.arrived_at), iso(x.ready_at), iso(x.called_at), x.lane || '', x.no_show ? 'yes' : '', x.dnf ? 'yes' : '', x.dnf_note || '', x.dq ? 'yes' : '', x.dq_reason || '']);
  });

  const vols = [['username', 'station', 'duty', 'on_duty_since', 'last_seen']];
  [...store.profiles.values()].filter((p) => p.role === 'volunteer').sort((a, b) => (parseInt(a.username.replace(/\D/g, ''), 10) || 0) - (parseInt(b.username.replace(/\D/g, ''), 10) || 0)).forEach((p) => {
    const d = [...(store.station_presence?.values() || [])].find((r) => r.user_id === p.id && !r.signed_out_at);
    vols.push([p.username, p.station || '', d ? 'on duty' : 'off duty', iso(d?.signed_in_at), iso(d?.last_seen)]);
  });

  return { Runs: runs, Results: results, Penalties: pens, Pauses: pauses, Teams: teams, Volunteers: vols, Info: [['backup_taken_at', iso(t)], ['teams', store.teams.size], ['runs_recorded', runs.length - 1]] };
}

// --- minimal .xlsx writer (zip with stored entries, inline strings) --------------
const enc = new TextEncoder();
const crcT = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (b) => { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = crcT[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function zip(files) {
  const d = new Date(); const dt = ((d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1)) & 0xffff; const dd = (((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()) & 0xffff;
  const parts = []; const central = []; let off = 0;
  for (const [name, text] of files) {
    const nb = enc.encode(name); const data = enc.encode(text); const crc = crc32(data);
    const h = new DataView(new ArrayBuffer(30)); h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, 0, true); h.setUint16(10, dt, true); h.setUint16(12, dd, true); h.setUint32(14, crc, true); h.setUint32(18, data.length, true); h.setUint32(22, data.length, true); h.setUint16(26, nb.length, true); h.setUint16(28, 0, true);
    parts.push(new Uint8Array(h.buffer), nb, data);
    const c = new DataView(new ArrayBuffer(46)); c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true); c.setUint16(10, 0, true); c.setUint16(12, dt, true); c.setUint16(14, dd, true); c.setUint32(16, crc, true); c.setUint32(20, data.length, true); c.setUint32(24, data.length, true); c.setUint16(28, nb.length, true); c.setUint32(42, off, true);
    central.push(new Uint8Array(c.buffer), nb);
    off += 30 + nb.length + data.length;
  }
  const csz = central.reduce((a, b) => a + b.length, 0);
  const e = new DataView(new ArrayBuffer(22)); e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true); e.setUint32(12, csz, true); e.setUint32(16, off, true);
  return new Blob([...parts, ...central, new Uint8Array(e.buffer)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}
const X = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
const col = (n) => { let s = ''; for (n++; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; };
function sheetXml(rows) {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><sheetData>${rows.map((r, i) => `<row r="${i + 1}">${r.map((v, j) => (typeof v === 'number' && isFinite(v) ? `<c r="${col(j)}${i + 1}"><v>${v}</v></c>` : v === '' || v == null ? '' : `<c r="${col(j)}${i + 1}" t="inlineStr"><is><t xml:space="preserve">${X(v)}</t></is></c>`)).join('')}</row>`).join('')}</sheetData></worksheet>`;
}
export function toXlsx(tables) {
  const names = Object.keys(tables);
  const files = [
    ['[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${names.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`],
    ['_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ['xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${names.map((n, i) => `<sheet name="${X(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${names.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}</Relationships>`],
    ...names.map((n, i) => [`xl/worksheets/sheet${i + 1}.xml`, sheetXml(tables[n])]),
  ];
  return zip(files);
}

export function backupNow(store) {
  const d = new Date(now());
  const p = (n) => String(n).padStart(2, '0');
  const name = `gyrox-backup-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}.xlsx`;
  const url = URL.createObjectURL(toXlsx(collect(store)));
  const a = document.createElement('a'); a.href = url; a.download = name; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  return name;
}

// --- copy to a Google Sheet (Apps Script web address, see tools/backup-sheet/) ------
export async function pushToSheet(store) {
  const url = sheetUrl();
  if (!url) return false;
  // text/plain + no-cors: Apps Script web apps accept this from any page; the reply cannot be read,
  // so "sent" means the browser handed it over, not that the sheet confirmed it.
  await fetch(url, { method: 'POST', mode: 'no-cors', headers: { 'content-type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ tables: collect(store) }) });
  localStorage.setItem(SENT, String(Date.now()));
  return true;
}
// Near-real-time copy: look every second for a change in the race data; send about 2 s after the
// last change (never later than 6 s after the first), one request at a time, never more often than
// every 3 s. A 20 s safety push covers anything the check missed.
let timer = null;
const DEBOUNCE = 2000, MAX_WAIT = 6000, MIN_GAP = 3000, SAFETY = 20000;
const raceSig = (store) => ['teams', 'segments', 'pauses', 'penalties', 'penalty_types', 'profiles'].map((k) => JSON.stringify([...(store[k]?.values() || [])])).join('|');
export function startAutoPush(store, onSent) {
  if (timer) return;
  let sig = '', dirtySince = 0, lastChange = 0, lastStart = Date.now(), busy = false;
  const send = async () => {
    busy = true; lastStart = Date.now(); dirtySince = 0;
    try { if (await pushToSheet(store)) onSent?.(); } catch { dirtySince = dirtySince || Date.now(); /* offline: try again soon */ }
    busy = false;
  };
  timer = setInterval(() => {
    if (!sheetUrl() || !store.connected || busy) return;
    const t = Date.now();
    const now = raceSig(store);
    if (now !== sig) { if (sig) { dirtySince = dirtySince || t; lastChange = t; } sig = now; }
    const due = dirtySince && t - lastChange >= DEBOUNCE || dirtySince && t - dirtySince >= MAX_WAIT;
    if ((due && t - lastStart >= MIN_GAP) || t - lastStart >= SAFETY) send();
  }, 1000);
}

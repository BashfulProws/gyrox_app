/**
 * GYROX backup sheet (Google Apps Script). The sheet has these tabs:
 *   Day 1 (14 Dec), Day 2 (15 Dec) - the schedule order and report times, one row per team,
 *                one cell per step (minutes:seconds), penalty seconds, total.
 *   Volunteer stations - who is at which station.
 * The admin page sends the app's data here every 3 minutes. This script only FILLS IN:
 * it writes the app's value into a cell when the cell is empty or still holds what the
 * app wrote last time. A cell someone typed by hand is never overwritten. So if the app
 * fails halfway, everything recorded so far is already in Times and volunteers carry on
 * typing in the same cells.
 *
 * Setup: Extensions > Apps Script, paste this file over the old one, keep the Script
 * property KEY, then Deploy > Manage deployments > pencil > Version: New version > Deploy.
 * Admin page > Setup > Backup: <web app URL>?key=<KEY> (unchanged when you edit the deployment).
 */
var DAYS = { 1: 'Day 1 (14 Dec)', 2: 'Day 2 (15 Dec)' }, VOLS = 'Volunteer stations';
// Tabs the old version of this script made; removed so the sheet has one place per job.
var OLD_TABS = ['Times', 'Runs', 'Results', 'Penalties', 'Pauses', 'Teams', 'Volunteers', 'Info'];
var LANE_COL = 3, STEP_COL = 4, PEN_COL = 12; // A team, B report time, C lane, D..K the 8 steps, L penalty seconds
var TZ = 'Asia/Kolkata';

function doPost(e) {
  var key = PropertiesService.getScriptProperties().getProperty('KEY');
  if (!key || !e || !e.parameter || e.parameter.key !== key) return ContentService.createTextOutput('no');
  var lock = LockService.getDocumentLock();
  lock.waitLock(20000);
  try {
    apply(SpreadsheetApp.getActiveSpreadsheet(), JSON.parse(e.postData.contents).tables || {}, PropertiesService.getDocumentProperties());
  } finally { lock.releaseLock(); }
  return ContentService.createTextOutput('ok');
}

function mmss(sec) {
  if (sec === '' || sec == null || isNaN(Number(sec))) return '';
  var s = Math.round(Number(sec)); return Math.floor(s / 60) + ':' + ('0' + (s % 60)).slice(-2);
}
function clock(iso) {
  if (!iso) return '';
  return Utilities.formatDate(new Date(String(iso).replace(' ', 'T') + 'Z'), TZ, 'HH:mm:ss');
}
function headerRow(sh, first) {
  var a = sh.getRange(1, 1, Math.min(10, sh.getMaxRows()), 1).getValues();
  for (var i = 0; i < a.length; i++) if (String(a[i][0]).trim() === first) return i + 1;
  return 0;
}
function rowsOf(table) { // [[headings], ...rows] -> objects
  if (!table || table.length < 2) return [];
  var h = table[0];
  return table.slice(1).map(function (r) { var o = {}; h.forEach(function (k, i) { o[k] = r[i]; }); return o; });
}
// Write `val` if the cell is empty or still equals what the app wrote last time;
// otherwise it was typed by hand, so keep it.
function fill(cur, val, last, k) {
  var c = String(cur), v = val == null ? '' : String(val);
  if (c === '' || (k in last && c === String(last[k]))) { last[k] = v; return v; }
  return cur;
}

function apply(ss, t, props) {
  OLD_TABS.forEach(function (n) { var o = ss.getSheetByName(n); if (o && ss.getSheets().length > 1) ss.deleteSheet(o); });
  var lastOf = function (k) { var v = props.getProperty(k); return v ? JSON.parse(v) : {}; };

  // ---- Day tabs ---------------------------------------------------------------------
  var app = {}, dayOf = {}; // team -> { lane, steps[8], running[8], pen }; team -> day
  (function () {
    var T = function (n) { return app[n] || (app[n] = { lane: '', steps: ['', '', '', '', '', '', '', ''], running: ['', '', '', '', '', '', '', ''], pen: '' }); };
    rowsOf(t.Teams).forEach(function (x) { if (x.team) { T(x.team).lane = x.lane || ''; dayOf[x.team] = String(x.day); } });
    rowsOf(t.Runs).forEach(function (r) { // sorted by start, so a re-run replaces an older one
      var i = Number(r.step) - 1; if (!r.team || !(i >= 0 && i <= 7)) return;
      var a = T(r.team); if (r.lane) a.lane = r.lane;
      if (r.status === 'stopped') { a.steps[i] = mmss(r.seconds_excl_pauses); a.running[i] = ''; }
      else a.running[i] = clock(r.started_at);
    });
    rowsOf(t.Results).forEach(function (x) { if (x.team && Number(x.penalty_seconds)) T(x.team).pen = Number(x.penalty_seconds); });

  })();
  Object.keys(DAYS).forEach(function (d) {
    var sh = ss.getSheetByName(DAYS[d]);
    var hr = sh ? headerRow(sh, 'Team Name') : 0;
    if (!sh || !hr) return;
    var n = Math.max(sh.getLastRow() - hr, 0);
    var names = n ? sh.getRange(hr + 1, 1, n, 1).getValues().map(function (r) { return String(r[0]); }) : [];
    Object.keys(app).forEach(function (name) { // a team of this day that the sheet does not list yet gets a row
      if (dayOf[name] === d && names.indexOf(name) < 0) { names.push(name); sh.getRange(hr + names.length, 1).setValue(name); }
    });
    n = names.length;
    if (n) {
      var rng = sh.getRange(hr + 1, LANE_COL, n, PEN_COL - LANE_COL + 1);
      var nrng = sh.getRange(hr + 1, STEP_COL, n, 8);
      var vals = rng.getValues(), notes = nrng.getNotes();
      names.forEach(function (name, r) {
        var a = app[name]; if (!a) return;
        var k = 'T:' + name, last = lastOf(k), row = vals[r];
        row[0] = fill(row[0], a.lane, last, 'lane');
        for (var i = 0; i < 8; i++) {
          row[1 + i] = fill(row[1 + i], a.steps[i], last, 's' + i);
          notes[r][i] = a.running[i] && String(row[1 + i]) === '' ? 'Running in the app, started ' + a.running[i] : '';
        }
        row[9] = fill(row[9], a.pen, last, 'pen');
        props.setProperty(k, JSON.stringify(last));
      });
      rng.setValues(vals);
      nrng.setNotes(notes);
    }
    sh.getRange(1, 13).setValue('App copy ' + Utilities.formatDate(new Date(), TZ, 'HH:mm'));
  });

  // ---- Volunteers -------------------------------------------------------------------
  var vs = ss.getSheetByName(VOLS);
  var vh = vs ? headerRow(vs, 'Volunteer') : 0;
  if (vs && vh) {
    var vols = rowsOf(t.Volunteers);
    var vn = Math.max(vs.getLastRow() - vh, 0);
    var users = vn ? vs.getRange(vh + 1, 1, vn, 1).getValues().map(function (r) { return String(r[0]); }) : [];
    vols.forEach(function (v) { if (v.username && users.indexOf(String(v.username)) < 0) { users.push(String(v.username)); vs.getRange(vh + users.length, 1).setValue(v.username); } });
    if (users.length) {
      var vr = vs.getRange(vh + 1, 2, users.length, 2), vv = vr.getValues();
      var vlast = lastOf('V'), byU = {};
      vols.forEach(function (v) { byU[v.username] = v; });
      users.forEach(function (u, r) {
        var v = byU[u]; if (!v) return;
        vv[r][0] = fill(vv[r][0], v.station || '', vlast, u + '|st');
        vv[r][1] = fill(vv[r][1], v.duty === 'on duty' ? 'On duty' : '', vlast, u + '|duty');
      });
      vr.setValues(vv);
      props.setProperty('V', JSON.stringify(vlast));
    }
  }
}

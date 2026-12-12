/**
 * GYROX backup sheet receiver (Google Apps Script).
 * Paste into a Google Sheet: Extensions > Apps Script. Set the Script property
 * KEY (Project settings > Script properties) to a long random word, then
 * Deploy > New deployment > Web app (Execute as: Me, Who has access: Anyone).
 * Put   <web app URL>?key=<your KEY>   into the admin page > Backup & reset.
 * Each push replaces the tabs Runs, Results, Penalties, Pauses, Teams, Volunteers, Info
 * with the app's current data, so the sheet always shows the latest copy.
 */
function doPost(e) {
  var key = PropertiesService.getScriptProperties().getProperty('KEY');
  if (!key || !e || !e.parameter || e.parameter.key !== key) return ContentService.createTextOutput('no');
  var data = JSON.parse(e.postData.contents);
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  Object.keys(data.tables).forEach(function (name) {
    var rows = data.tables[name];
    if (!rows.length) return;
    var sh = ss.getSheetByName(name) || ss.insertSheet(name);
    sh.clearContents();
    var w = Math.max.apply(null, rows.map(function (r) { return r.length; }));
    var grid = rows.map(function (r) { var x = r.slice(); while (x.length < w) x.push(''); return x; });
    sh.getRange(1, 1, grid.length, w).setValues(grid);
    sh.setFrozenRows(1);
  });
  ss.getSheetByName('Info') && ss.getSheetByName('Info').getRange('D1').setValue('last push: ' + new Date());
  return ContentService.createTextOutput('ok');
}

/**
 * Geek CRM <-> "Holiday and Birthday Tracker" Google Sheet (the company calendar), both ways.
 * Paste this into the calendar sheet once: Extensions > Apps Script > Code.gs (replace everything), save,
 * reload the sheet and use the menu "Geek CRM > Set up" (the same CRM address and SHEET_SYNC_SECRET as the Team Sheet).
 *
 * - Tab "Calendar", columns: Month | Date | Day | Category | Holiday / event / employee | Notes (keep these names).
 *   Category is one of: Main Holiday, Optional Holiday, Birthday, UN Observance, Owned Days, Special Days.
 * - Every 5 minutes: a row added here goes into the CRM; a row deleted here is taken off the CRM; a day added or removed
 *   in the CRM (Employees > Calendar) is added to / removed from this tab. Notes typed here win.
 * - Birthday: write the person's first name (e.g. Atul); it is matched to the employee in the CRM.
 * - Main holidays: nobody needs to check in and nobody is marked absent in the CRM.
 * - Extra columns you add at the right are never touched. Other tabs (e.g. Holiday List 2027) are never touched.
 */

var TAB = 'Calendar';
var TZ = 'Asia/Kolkata';

function onOpen() {
  SpreadsheetApp.getUi().createMenu('Geek CRM')
    .addItem('Set up', 'setup')
    .addItem('Sync now', 'syncNow')
    .addItem('Sync status', 'showStatus')
    .addToUi();
}

function setup() {
  var ui = SpreadsheetApp.getUi();
  var props = PropertiesService.getScriptProperties();
  var url = ui.prompt('Geek CRM address', 'For example https://crm.geekcreativeagency.com\n(leave empty to keep: ' + (props.getProperty('CRM_URL') || 'not set') + ')', ui.ButtonSet.OK_CANCEL);
  if (url.getSelectedButton() !== ui.Button.OK) return;
  var secret = ui.prompt('Sheet sync secret', 'The SHEET_SYNC_SECRET value from the CRM server .env file (the same one as the Team Sheet)\n(leave empty to keep the saved one)', ui.ButtonSet.OK_CANCEL);
  if (secret.getSelectedButton() !== ui.Button.OK) return;
  if (url.getResponseText().trim()) props.setProperty('CRM_URL', url.getResponseText().trim().replace(/\/+$/, ''));
  if (secret.getResponseText().trim()) props.setProperty('SECRET', secret.getResponseText().trim());
  if (!props.getProperty('CRM_URL') || !props.getProperty('SECRET')) return ui.alert('The CRM address and the secret are both needed.');
  ScriptApp.getProjectTriggers().forEach(function (tr) { ScriptApp.deleteTrigger(tr); });
  ScriptApp.newTrigger('sync').timeBased().everyMinutes(5).create();
  ui.alert('Set up done. The calendar now syncs with the Geek CRM every 5 minutes, both ways. Starting the first sync now.');
  syncNow();
}

function showStatus() {
  var p = PropertiesService.getScriptProperties();
  SpreadsheetApp.getUi().alert('Last sync: ' + (p.getProperty('LAST_RUN') || 'never') + '\n\n' + (p.getProperty('LAST_RESULT') || ''));
}
function syncNow() {
  sync();
  showStatus();
}

/** the header row (the one with "Category") and where each column is */
function columns_(sh) {
  var top = sh.getRange(1, 1, Math.min(15, sh.getLastRow() || 1), sh.getLastColumn() || 1).getValues();
  for (var i = 0; i < top.length; i++) {
    var row = top[i].map(function (c) { return String(c).trim().toLowerCase(); });
    var cat = row.indexOf('category');
    if (cat < 0) continue;
    var find = function (re) { for (var j = 0; j < row.length; j++) if (re.test(row[j])) return j; return -1; };
    return { header: i + 1, month: find(/^month$/), date: find(/^date$/), day: find(/^day$/), cat: cat, title: find(/holiday|event|employee|name/), notes: find(/^notes?$/), width: row.length };
  }
  throw new Error('No "Category" column in the Calendar tab');
}

function ymd_(v) {
  if (v instanceof Date && !isNaN(v)) return Utilities.formatDate(v, TZ, 'yyyy-MM-dd');
  var s = String(v || '').trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  var m = s.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})$/);
  return m ? m[3] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[1]).slice(-2) : '';
}

function sync() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return;
  var props = PropertiesService.getScriptProperties();
  try {
    if (!props.getProperty('CRM_URL') || !props.getProperty('SECRET')) throw new Error('Not set up: use Geek CRM > Set up');
    var sh = SpreadsheetApp.getActive().getSheetByName(TAB);
    if (!sh) throw new Error('No tab called "' + TAB + '"');
    var c = columns_(sh);
    var last = sh.getLastRow();
    var values = last > c.header ? sh.getRange(c.header + 1, 1, last - c.header, c.width).getValues() : [];
    var rows = [];
    values.forEach(function (v, i) {
      var title = String(v[c.title] || '').trim();
      var cat = String(v[c.cat] || '').trim();
      if (!title || !cat) return;
      rows.push({ r: c.header + 1 + i, day: ymd_(v[c.date]), category: cat, title: title, notes: c.notes >= 0 ? String(v[c.notes] || '') : '' });
    });
    var res = UrlFetchApp.fetch(props.getProperty('CRM_URL') + '/api/public/calendar-sync/sync', {
      method: 'post', contentType: 'application/json', muteHttpExceptions: true,
      headers: { 'x-sheet-secret': props.getProperty('SECRET') },
      payload: JSON.stringify({ rows: rows }),
    });
    var out = JSON.parse(res.getContentText() || '{}');
    if (res.getResponseCode() >= 400) throw new Error(out.error || ('CRM answered ' + res.getResponseCode()));
    // deleted in the CRM: remove those rows (from the bottom, so row numbers stay right)
    (out.removeRows || []).sort(function (a, b) { return b - a; }).forEach(function (r) { sh.deleteRow(r); });
    // added in the CRM: append, then keep the tab in date order
    (out.append || []).forEach(function (a) {
      var d = Utilities.parseDate(a.day + ' 12:00', TZ, 'yyyy-MM-dd HH:mm'); // midday India time, so the day never slips
      var row = [];
      for (var k = 0; k < c.width; k++) row.push('');
      if (c.month >= 0) row[c.month] = Utilities.formatDate(d, TZ, 'MMMM');
      if (c.date >= 0) row[c.date] = d;
      if (c.day >= 0) row[c.day] = Utilities.formatDate(d, TZ, 'EEEE');
      row[c.cat] = a.category;
      row[c.title] = a.title;
      if (c.notes >= 0) row[c.notes] = a.notes || '';
      sh.appendRow(row);
      if (c.date >= 0) sh.getRange(sh.getLastRow(), c.date + 1).setNumberFormat('dd MMM yyyy'); // same look as the other rows
    });
    if ((out.append || []).length && c.date >= 0 && sh.getLastRow() > c.header + 1) {
      sh.getRange(c.header + 1, 1, sh.getLastRow() - c.header, sh.getLastColumn()).sort({ column: c.date + 1, ascending: true });
    }
    props.setProperty('LAST_RUN', new Date().toString());
    props.setProperty('LAST_RESULT', 'OK. Sent ' + rows.length + ' rows. Into the CRM: ' + (out.added || 0) + ' added, ' + (out.deleted || 0) + ' removed. From the CRM: ' + (out.append || []).length + ' added here, ' + (out.removeRows || []).length + ' removed here.' + ((out.noDate || []).length ? '\nNo date yet (skipped): ' + out.noDate.join(', ') : ''));
  } catch (e) {
    props.setProperty('LAST_RUN', new Date().toString());
    props.setProperty('LAST_RESULT', 'Failed: ' + e.message);
    throw e;
  } finally {
    lock.releaseLock();
  }
}
